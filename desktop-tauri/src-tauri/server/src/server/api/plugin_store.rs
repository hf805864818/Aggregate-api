//! 插件商店（`/api/plugin-store/*`）：目录浏览、安装、更新、回滚、卸载。
//!
//! ```text
//! GET    /api/plugin-store/catalog        → { items: [{ id, name, version, summary, installed,
//!                                                installedVersion, updateAvailable, verified, source }] }
//! GET    /api/plugin-store/{id}           → { id, name, version, summary, readme, installed,
//!                                                installedVersion, updateAvailable, verified, permissions }
//! POST   /api/plugin-store/{id}/install   body { version? } → { ok, installedVersion }
//! POST   /api/plugin-store/{id}/update    → { ok, installedVersion }
//! POST   /api/plugin-store/{id}/rollback  → { ok, installedVersion }
//! DELETE /api/plugin-store/{id}           → { ok }
//! ```
//!
//! ── 外壳 ────────────────────────────────────────────────────
//! 六条都挂在 `protected`（`http::router` 的 `require_api_key` 之后），响应走
//! 管理面统一信封：成功 `{ success: true, data: <上面那块> }`，失败
//! `{ success: false, error: "…" }`（`errors::management_error`）—— 与
//! `api::panel` / `api::sidebar_layout` 同一形状，前端照既有 `apiFetch` 解包即可。
//!
//! ── 角色校验：为什么是「owner / admin」而仓库里没有 role 字段 ────
//! 本仓库的身份模型只有三种凭据，没有多用户角色表（唯一的管理员账号在
//! `access` 里，单人 owner）：
//!   · 面板管理员会话（`access::session_valid`，桌面壳另外还有进程内签发的
//!     `local_session_valid`）—— 唯一的管理员账号，即 **owner**；
//!   · 网关 Key（`model_access::authenticate`）：`KeyScope::is_restricted`
//!     为假的是**不受限 Key**，等同 **admin**；为真的是受限 Key，只能走模型
//!     入口，写插件 = 403；
//!   · 什么凭据都没有（未注册管理员、也没有任何 Key 的纯本机形态）：
//!     `require_api_key` 已经把它限制在**回环来源**上，这里跟随同一判据放行，
//!     否则「刚装好、还没设密码」的本机会连插件商店都打不开。
//! 读（catalog / detail）不做这一层：`require_api_key` 已经挡掉了匿名。
//! 写（install / update / rollback / delete）必须 owner 或 admin。
//!
//! ── 错误码 ──────────────────────────────────────────────────
//! 404 目录里没有这个插件；409 版本冲突（已装同版本 / 无更新 / 无回滚点）；
//! 400 校验失败（sha256、签名、归档损坏、版本断言不符）；403 无写权限；
//! 500 安装管线中断。码与整句由 `core::plugin_host::store::StoreError` 给出，
//! 这里只负责翻译成管理面的错误信封。

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::Response;

use crate::server::core::key_scope::KeyScope;
use crate::server::core::plugin_host::store::{self, ApplyMode, StoreError};
use crate::server::errors;
use crate::server::http::{ok_json, parse_body};
use crate::server::{access, api, ServerState};

// ─── 角色 ───────────────────────────────────────────────────

/// 一次请求在这条路由上的身份。`Anonymous` 只可能出现在「不在 protected 上」
/// 的极端情况下（中间件已放行但两种凭据都没有），保留它是为了让判据是**完整**的
/// 三态 + 缺失态，而不是「非 owner 即 admin」这种把未知归到允许里的写法。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Role {
    /// 面板管理员会话（唯一管理员账号 = owner）。
    Owner,
    /// 不受限的网关 Key。
    Admin,
    /// 受限网关 Key：能调模型，不能改管理面。
    Restricted,
    /// 没有任何可识别的写权限凭据。
    Anonymous,
}

/// 纯判据：凭据 → 角色。不读环境、不碰全局状态，因此可以直接单测。
fn classify(has_session: bool, has_local_session: bool, restricted_key: Option<bool>) -> Role {
    if has_session || has_local_session {
        return Role::Owner;
    }
    match restricted_key {
        Some(true) => Role::Restricted,
        Some(false) => Role::Admin,
        None => Role::Anonymous,
    }
}

/// 只有 owner 与不受限 Key（admin）能写。
fn may_write(role: Role) -> bool {
    matches!(role, Role::Owner | Role::Admin)
}

fn denied_message(role: Role) -> &'static str {
    match role {
        Role::Restricted => {
            "受限 API Key 不能写入插件商店：安装 / 更新 / 卸载需要 owner 或 admin 权限。"
        }
        _ => "插件商店的写入需要 owner / admin 权限：请用管理员账号登录，或使用不受限的网关 Key。",
    }
}

/// 把当前请求的凭据解析成角色（判据见模块头的「角色校验」）。
fn resolve(headers: &HeaderMap) -> Role {
    let session = access::session_valid(headers);
    let local_session = access::local_session_valid(headers);
    let restricted = api::model_access::authenticate(headers, "")
        .ok()
        .map(|access| access.scope.as_ref().is_some_and(KeyScope::is_restricted));
    let role = classify(session, local_session, restricted);
    if role == Role::Anonymous
        && crate::server::config::current().active_api_keys().is_empty()
    {
        // 与 `require_api_key` 的「无 Key 时只放行回环来源」同一依据：中间件已经
        // 判过来源，这里不再要求第二张不存在的凭证。
        return Role::Owner;
    }
    role
}

fn denied(role: Role) -> Response {
    errors::management_error(403, denied_message(role))
}

/// 写入口的统一闸门：过了返回 200 的角色，没过返回 403 响应。
fn write_gate(headers: &HeaderMap) -> Result<Role, Response> {
    let role = resolve(headers);
    if may_write(role) {
        Ok(role)
    } else {
        Err(denied(role))
    }
}

// ─── 错误翻译 ───────────────────────────────────────────────

fn failure(error: StoreError) -> Response {
    errors::management_error(error.status, error.message)
}

// ─── 处理器 ─────────────────────────────────────────────────

/// GET /api/plugin-store/catalog
pub async fn catalog(State(_state): State<ServerState>) -> Response {
    ok_json(store::catalog_json())
}

/// GET /api/plugin-store/{id}
pub async fn detail(State(_state): State<ServerState>, Path(id): Path<String>) -> Response {
    match store::detail_json(&id) {
        Ok(data) => ok_json(data),
        Err(error) => failure(error),
    }
}

/// POST /api/plugin-store/{id}/install —— body `{ version? }`
pub async fn install(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    if let Err(response) = write_gate(&headers) {
        return response;
    }
    let payload = match parse_body(&body) {
        Ok(value) => value,
        Err(error) => return errors::management_error(400, error.message),
    };
    let requested = payload
        .get("version")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    match store::install(&id, requested.as_deref(), state.db(), ApplyMode::Activate).await {
        Ok(installed) => ok_json(serde_json::json!({ "ok": true, "installedVersion": installed })),
        Err(error) => failure(error),
    }
}

/// POST /api/plugin-store/{id}/update
pub async fn update(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(response) = write_gate(&headers) {
        return response;
    }
    match store::update(&id, state.db(), ApplyMode::Activate).await {
        Ok(installed) => ok_json(serde_json::json!({ "ok": true, "installedVersion": installed })),
        Err(error) => failure(error),
    }
}

/// POST /api/plugin-store/{id}/rollback
pub async fn rollback(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(response) = write_gate(&headers) {
        return response;
    }
    match store::rollback(&id, state.db(), ApplyMode::Activate).await {
        Ok(installed) => ok_json(serde_json::json!({ "ok": true, "installedVersion": installed })),
        Err(error) => failure(error),
    }
}

/// DELETE /api/plugin-store/{id}
pub async fn remove(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(response) = write_gate(&headers) {
        return response;
    }
    match store::remove(&id, state.db()).await {
        Ok(()) => ok_json(serde_json::json!({ "ok": true })),
        Err(error) => failure(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── ① 未授权写入被拒 ──────────────────────────────────────

    #[test]
    fn anonymous_cannot_write() {
        let role = classify(false, false, None);
        assert_eq!(role, Role::Anonymous);
        assert!(!may_write(role), "没有任何凭据不能写");
        let response = denied(role);
        assert_eq!(response.status().as_u16(), 403, "无写权限必须是 403");
        assert!(
            denied_message(role).contains("owner"),
            "403 文案要说清楚需要什么权限: {}",
            denied_message(role)
        );
    }

    #[test]
    fn restricted_key_cannot_write() {
        // 受限 Key：能调模型，不能改管理面（与 `require_api_key` 里那条 403 同一口径）
        let role = classify(false, false, Some(true));
        assert_eq!(role, Role::Restricted);
        assert!(!may_write(role), "受限 Key 不能写插件商店");
        assert_eq!(denied(role).status().as_u16(), 403);
        assert!(
            denied_message(role).contains("受限"),
            "受限 Key 的 403 要指出是 Key 受限，而不是没登录: {}",
            denied_message(role)
        );
    }

    #[test]
    fn owner_and_admin_can_write() {
        // 面板管理员会话 = owner
        assert!(may_write(classify(true, false, None)), "管理员会话应可写");
        // 桌面壳的进程内会话同样是 owner
        assert!(may_write(classify(false, true, None)), "本机会话应可写");
        // 不受限的网关 Key = admin
        assert!(may_write(classify(false, false, Some(false))), "不受限 Key 应可写");
        // 会话 + 受限 Key 同时出现时，会话优先（人比 Key 更可信）
        assert_eq!(classify(true, false, Some(true)), Role::Owner);
    }
}
