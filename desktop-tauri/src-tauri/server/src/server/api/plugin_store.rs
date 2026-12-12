//! 插件商店（`/api/plugin-store/*`）：目录浏览、安装、更新、回滚、卸载。
//!
//! ```text
//! GET    /api/plugin-store/catalog        → { items: [{ id, name, version, summary, installed,
//!                                                installedVersion, updateAvailable, verified, source,
//!                                                permissions, permissionsUnverified, canRollback }],
//!                                            remoteUrl?, remoteError?, remotePartial?, localError? }
//! GET    /api/plugin-store/{id}           → { id, name, version, summary, readme, installed,
//!                                                installedVersion, updateAvailable, verified, source,
//!                                                permissions, permissionsUnverified, canRollback }
//! POST   /api/plugin-store/{id}/install   body { version? } → { ok, installedVersion }
//! POST   /api/plugin-store/{id}/update    → { ok, installedVersion }
//! POST   /api/plugin-store/{id}/rollback  → { ok, installedVersion }
//! DELETE /api/plugin-store/{id}           → { ok }
//! ```
//!
//! ── 目录从哪来（tag + main + 本地 + 内置）─────────────────────
//! `catalog` 合并四层目录，条目带 `source`（`tag` / `branch` / `remote` / `local` /
//! `builtin`；默认生产配置下就是「版本 tag 目录 ∪ `main` 分支目录」这两层远端，
//! 再叠本机 `index.json` 与内置兜底）。远端那一跳失败时**不是错误响应**：仍是
//! 200，条目退到本地 / 内置 / 上次成功的缓存，失败原因放在 `remoteError` 里供界面
//! 提示一行；只有**一个候选都没成功**时界面才说「远端源不可用」，部分候选失败
//! 走 `remotePartial: true`（那轮列出的条目正是远端来的）。协议与配置见
//! `platform/plugin-store/README.md` 的「远端源」一节。
//!
//! ── `canRollback`（回滚点）────────────────────────────────────
//! 判据只有一个：`plugin_store_installs` 里这一行的 `previous_version` 非空。没有
//! 回滚点时回滚接口回 409，界面据此把按钮置灰，而不是让用户点一次白跑一回。
//! 两个读接口同口径：列表一次 `SELECT` 取全表、详情只读那一行。
//!
//! ── `localError`（本地目录坏在哪）──────────────────────────────
//! 本机 `{store_dir}/index.json` **不存在**时是「没配置」（回落内置目录，不带
//! `localError`）；文件在但读不到 / 不是合法 JSON / 缺 `plugins` 数组时带
//! `localError` 说明原因。两者文案必须分开：前者让用户放文件，后者让用户修内容。
//!
//! ── 外壳 ────────────────────────────────────────────────────
//! 六条都挂在 `protected`（`http::router` 的 `require_api_key` 之后），响应走
//! 管理面统一信封：成功 `{ success: true, data: <上面那块> }`，失败
//! `{ success: false, error: "…" }`（`errors::management_error`）—— 与
//! `api::panel` / `api::sidebar_layout` 同一形状，前端照既有 `apiFetch` 解包即可。
//!
//! ── 角色校验：owner / admin / user / anonymous ────────────────
//! 本仓库没有多用户角色表（唯一的管理员账号在 `access` 里，单人 owner），但有
//! 四种请求形态。**写操作只认会话或 `role=admin` Key**：
//!   · 面板管理员会话（`access::session_valid`）与桌面壳进程内签发的本机会话
//!     （`local_session_valid`）—— 唯一的管理员账号，即 **owner**，可写；
//!   · 网关 Key（`model_access::authenticate`）：按显式角色（schema v50）分。
//!     `role=admin`（含 `scope = None` 的环境变量 Key）是 **admin**，可写；
//!     `role=user` 是 **user**，只读 —— 它本来就是「只用来调模型」的凭证，
//!     不再因为「没设限制」而被当成管理员（S-40）；
//!   · 什么凭据都没有（未注册管理员、也没有任何 Key 的纯本机形态）：
//!     `require_api_key` 可能因为请求来自回环而放行**读**，但写一律 403。
//!     这里**不再**把匿名请求升级成 owner —— 桌面形态下本机任意进程都能伪造
//!     回环来源，那条升级等于把「装插件 = 宿主代码执行」开放给本机任何进程。
//! 读（catalog / detail）不做这一层：`require_api_key` 已经挡掉了匿名。
//!
//! ── 为什么 admin Key 现在可以写（与旧版不同）────────────────
//! 旧版写插件只认会话；本轮权限矩阵明确「`role=admin` 或会话 → 管理面读写
//! 全通」，插件商店属于管理面。这是**显式取舍**：`role=admin` 的 Key 与管理员
//! 会话同级，运维必须把它当管理员凭证保管（写插件 = 宿主代码执行）。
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

use crate::server::core::key_scope::KeyRole;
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
    /// `role=admin` 的网关 Key（含环境变量 Key）：可写，与 owner 同级。
    Admin,
    /// `role=user` 的网关 Key：只读。
    User,
    /// 没有任何可识别的写权限凭据。
    Anonymous,
}

/// 纯判据：凭据 → 角色。不读环境、不碰全局状态，因此可以直接单测。
fn classify(has_session: bool, has_local_session: bool, key_role: Option<KeyRole>) -> Role {
    if has_session || has_local_session {
        return Role::Owner;
    }
    match key_role {
        Some(KeyRole::Admin) => Role::Admin,
        Some(KeyRole::User) => Role::User,
        None => Role::Anonymous,
    }
}

/// 会话或 `role=admin` Key 能写；`role=user` 与匿名不能。
fn may_write(role: Role) -> bool {
    matches!(role, Role::Owner | Role::Admin)
}

fn denied_message(role: Role) -> &'static str {
    match role {
        Role::User => {
            "只读 API Key（role=user）不能写入插件商店：安装 / 更新 / 卸载需要管理员会话或 role=admin 的网关 Key。"
        }
        Role::Anonymous => "插件商店的写入需要面板管理员会话或本机壳会话：请用管理员账号登录后再操作。",
        // Owner / Admin 永远不会走到拒绝分支；这两条覆盖编译器的穷举。
        Role::Owner | Role::Admin => "当前凭据不能被识别为插件商店的写入身份。",
    }
}

/// 把当前请求的凭据解析成角色（判据见模块头的「角色校验」）。
fn resolve(headers: &HeaderMap) -> Role {
    let session = access::session_valid(headers);
    let local_session = access::local_session_valid(headers);
    let key_role = api::model_access::authenticate(headers, "")
        .ok()
        .map(|access| crate::server::core::key_scope::effective_role(access.scope.as_ref()));
    classify(session, local_session, key_role)
}

fn denied(role: Role) -> Response {
    errors::management_error(403, denied_message(role))
}

/// 写入口的统一闸门：过了返回 200 的角色，没过返回 403 响应。
///
/// `pub(crate)`：`api::plugins`（提供商插件 `/api/plugins/*`）的写处理器复用同一条
/// 判据 —— 手机端插件商店把两类插件放在同一页，写权限口径必须一致，各写一份迟早会漂。
pub(crate) fn write_gate(headers: &HeaderMap) -> Result<Role, Response> {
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
///
/// 远端目录源让这一跳变成异步（详见 `core::plugin_host::store` 的模块头）：
/// 打开商店时先合并 tag → main → 本地 → 内置四层，远端失败只会带一行
/// `remoteError`，**不会**把这一发变成 5xx。`db` 用来取回滚点（`canRollback`）。
pub async fn catalog(State(state): State<ServerState>) -> Response {
    ok_json(store::catalog_json(state.db()).await)
}

/// GET /api/plugin-store/{id}
pub async fn detail(State(state): State<ServerState>, Path(id): Path<String>) -> Response {
    match store::detail_json(&id, state.db()).await {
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
    fn user_key_cannot_write() {
        // role=user：能调模型，不能改管理面（与 `require_api_key` 里那条 403 同一口径）
        let role = classify(false, false, Some(KeyRole::User));
        assert_eq!(role, Role::User);
        assert!(!may_write(role), "只读 Key 不能写插件商店");
        assert_eq!(denied(role).status().as_u16(), 403);
        assert!(
            denied_message(role).contains("role=user"),
            "只读 Key 的 403 要指出是 Key 角色受限，而不是没登录: {}",
            denied_message(role)
        );
    }

    #[test]
    fn admin_key_is_a_write_credential() {
        // role=admin 的 Key 与管理员会话同级：管理面读写全通（S-40 的显式取舍）。
        let role = classify(false, false, Some(KeyRole::Admin));
        assert_eq!(role, Role::Admin);
        assert!(may_write(role), "管理员 Key 应可写插件商店");
    }

    // ── ② 会话写入放行 ────────────────────────────────────────

    #[test]
    fn session_write_is_allowed() {
        // 面板会话（等价于 `session_valid == true`）可写。
        assert!(may_write(classify(true, false, None)), "管理员会话应可写");
        // 桌面壳的进程内会话同样是 owner。
        assert!(may_write(classify(false, true, None)), "本机会话应可写");
        // 会话 + 只读 Key 同时出现时，会话优先（人比 Key 更可信）。
        assert_eq!(classify(true, false, Some(KeyRole::User)), Role::Owner);

        // 真的走一遍闸门：本机会话请求应拿到 200 信封，而不是 403。
        let session = access::local_session::issue().expect("应能签发本机会话");
        let headers = bearer_headers(&session.access_token);
        assert_eq!(resolve(&headers), Role::Owner, "Bearer 本机会话应被识别成 owner");
        let response = crate::test_support::runtime().block_on(write_probe(headers));
        assert_eq!(response.status().as_u16(), 200, "会话写应通过闸门（处理器回 200）");
    }
}
