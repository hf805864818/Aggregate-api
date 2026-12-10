//! 插件商店（`/api/plugin-store/*`）：目录浏览、安装、更新、回滚、卸载。
//!
//! ```text
//! GET    /api/plugin-store/catalog        → { items: [{ id, name, version, summary, installed,
//!                                                installedVersion, updateAvailable, verified, source,
//!                                                permissions, permissionsUnverified }] }
//! GET    /api/plugin-store/{id}           → { id, name, version, summary, readme, installed,
//!                                                installedVersion, updateAvailable, verified,
//!                                                permissions, permissionsUnverified }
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
//! ── 角色校验：为什么是「owner / admin / restricted / anonymous」──
//! 本仓库没有多用户角色表（唯一的管理员账号在 `access` 里，单人 owner），但有
//! 四种请求形态。**写操作只认会话**（S3-01）：
//!   · 面板管理员会话（`access::session_valid`）与桌面壳进程内签发的本机会话
//!     （`local_session_valid`）—— 唯一的管理员账号，即 **owner**，可写；
//!   · 网关 Key（`model_access::authenticate`）：只服务模型入口。`KeyScope::
//!     is_restricted` 为假的是**不受限 Key**（admin），为真的是受限 Key
//!     （restricted）；两者写插件都 = 403 —— 「有 Key」不等于「有管理面会话」，
//!     不能用一把能调模型的 Key 换到宿主代码执行；
//!   · 什么凭据都没有（未注册管理员、也没有任何 Key 的纯本机形态）：
//!     `require_api_key` 可能因为请求来自回环而放行**读**，但写一律 403。
//!     这里**不再**把匿名请求升级成 owner —— 桌面形态下本机任意进程都能伪造
//!     回环来源，那条升级等于把「装插件 = 宿主代码执行」开放给本机任何进程。
//! 读（catalog / detail）不做这一层：`require_api_key` 已经挡掉了匿名。
//! 写（install / update / rollback / delete）只认 owner。
//!
//! ── 错误码 ──────────────────────────────────────────────────
//! 404 目录里没有这个插件；409 状态冲突（已装同版本 / 无更新 / 无回滚点 /
//! 安装记录过期 / 回滚归档无法核对 / 卸载时入口文件缺失）；400 校验失败
//! （sha256、签名、归档损坏、版本断言不符、归档超限、目录权限少报）；403 无写权限；
//! 500 安装管线中断。码与整句由 `core::plugin_host::store::StoreError` 给出，
//! 这里只负责翻译成管理面的错误信封。
//!
//! ── permissions 以包内清单为准（S3-04）──────────────────────
//! 两个读接口的 `permissions` 都由 `store` 解析：已安装时取已安装版本目录里
//! `wasm.json` 的 `requires`，未安装时才退回目录条目。包内清单读不出来时空数组
//! 会配 `permissionsUnverified: true` —— 那是「没核对」，不是「没权限」，界面
//! 不能把两者画成一样。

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

/// 一次请求在这条路由上的身份。`Anonymous` 是「中间件放行了，但两种会话凭据
/// 都没有」的缺失态：它在读路径上可以存在（回环来源、无 Key 的本机形态），在
/// 写路径上必须 403。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Role {
    /// 面板管理员会话或本机壳会话（唯一管理员账号 = owner）。
    Owner,
    /// 不受限的网关 Key：能调模型，不能写管理面。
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

/// 只有面板 / 本机会话（owner）能写。网关 Key 一律不算写权限：Key 是给模型
/// 调用方的，写插件会落到宿主代码执行，两者不是同一个信任级别。
fn may_write(role: Role) -> bool {
    matches!(role, Role::Owner)
}

fn denied_message(role: Role) -> &'static str {
    match role {
        // 不受限 Key 也走这里：它有模型面权限，但没有管理面会话。
        Role::Admin => {
            "网关 API Key 不能写入插件商店：写操作只认面板管理员会话或本机壳会话，请先登录面板再操作。"
        }
        // Restricted 不是死分支：没带会话、只带受限 Key 的请求仍会被 `resolve`
        // 识别成 Restricted，用这条文案告诉用户是「Key 受限」而不是「没登录」。
        Role::Restricted => {
            "受限 API Key 不能写入插件商店：安装 / 更新 / 卸载需要面板管理员会话或本机壳会话。"
        }
        // Owner 永远不会走到拒绝分支；这里覆盖 Owner 与 Anonymous，给匿名请求
        // 一条不区分内部角色的通用文案。
        _ => "插件商店的写入需要面板管理员会话或本机壳会话：请用管理员账号登录后再操作。",
    }
}

/// 把当前请求的凭据解析成角色（判据见模块头的「角色校验」）。
fn resolve(headers: &HeaderMap) -> Role {
    let session = access::session_valid(headers);
    let local_session = access::local_session_valid(headers);
    let restricted = api::model_access::authenticate(headers, "")
        .ok()
        .map(|access| access.scope.as_ref().is_some_and(KeyScope::is_restricted));
    classify(session, local_session, restricted)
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

    /// 与四个写处理器同样的用法：过闸门后返回成功信封，否则原样返回 403。
    async fn write_probe(headers: HeaderMap) -> Response {
        match write_gate(&headers) {
            Ok(_) => ok_json(serde_json::json!({ "ok": true })),
            Err(response) => response,
        }
    }

    fn bearer_headers(token: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {token}")
                .parse::<axum::http::HeaderValue>()
                .expect("Authorization 头应可构造"),
        );
        headers
    }

    // ── ① 匿名写入被拒（S3-01 回归）──────────────────────────

    #[test]
    fn anonymous_write_is_forbidden() {
        // 空请求 = 「无 Key、未登录」的本机请求：中间件可能因回环放行，但写闸门
        // 不能把它升级成 owner。
        let role = resolve(&HeaderMap::new());
        assert_eq!(role, Role::Anonymous, "没有任何凭据就是 Anonymous");
        assert!(!may_write(role), "没有任何凭据不能写");

        let response = crate::test_support::runtime().block_on(write_probe(HeaderMap::new()));
        assert_eq!(response.status().as_u16(), 403, "匿名写必须 403");
        assert!(
            denied_message(role).contains("面板"),
            "403 文案要说清楚需要面板 / 本机会话: {}",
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
    fn gateway_key_is_not_a_write_credential() {
        // 不受限 Key 能调模型，但不是管理面会话：写插件同样 403。
        let role = classify(false, false, Some(false));
        assert_eq!(role, Role::Admin);
        assert!(!may_write(role), "网关 Key 不能写插件商店");
        assert_eq!(denied(role).status().as_u16(), 403);
        assert!(
            denied_message(role).contains("Key"),
            "管理员 Key 的 403 要说明是 Key 不是会话: {}",
            denied_message(role)
        );
    }

    // ── ② 会话写入放行 ────────────────────────────────────────

    #[test]
    fn session_write_is_allowed() {
        // 面板会话（等价于 `session_valid == true`）可写。
        assert!(may_write(classify(true, false, None)), "管理员会话应可写");
        // 桌面壳的进程内会话同样是 owner。
        assert!(may_write(classify(false, true, None)), "本机会话应可写");
        // 会话 + 受限 Key 同时出现时，会话优先（人比 Key 更可信）。
        assert_eq!(classify(true, false, Some(true)), Role::Owner);

        // 真的走一遍闸门：本机会话请求应拿到 200 信封，而不是 403。
        let session = access::local_session::issue().expect("应能签发本机会话");
        let headers = bearer_headers(&session.access_token);
        assert_eq!(resolve(&headers), Role::Owner, "Bearer 本机会话应被识别成 owner");
        let response = crate::test_support::runtime().block_on(write_probe(headers));
        assert_eq!(response.status().as_u16(), 200, "会话写应通过闸门（处理器回 200）");
    }
}
