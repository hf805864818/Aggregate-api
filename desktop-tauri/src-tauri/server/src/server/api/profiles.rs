//! `/api/profiles*`：双形态档案的增删改查与激活。
//!
//! A2A-PLATFORM S2
//! 列表只回 `hasKey`，不回密钥；密钥只在 `create` / `update` 的入参里出现一次。

use axum::body::Bytes;
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, Method};
use axum::middleware::Next;
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use serde_json::{json, Value};

use crate::server::api::model_access;
use crate::server::core::profiles;
use crate::server::db::Db;
use crate::server::errors;
use crate::server::http::{ok_json, parse_body};
use crate::server::{access, ServerState};

fn db_of(state: &ServerState) -> Result<&Db, Response> {
    state
        .db()
        .ok_or_else(|| errors::management_error(503, "数据库不可用，无法管理接入方式"))
}

fn text(payload: &Value, field: &str) -> Option<String> {
    payload
        .get(field)
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
}

/// `/api/profiles*` 的路由：读写共用一套认证，写路径再按角色收紧。
///
/// A2A-PLATFORM S-32：列表与详情是「任意已认证即可读」，新增 / 修改 /
/// 删除 / 激活是「会话持有人或**管理员**网关 Key」。判定都在这一个 guard
/// 里，避免各 handler 各写一份后逐渐分叉。
///
/// ── S6-07 / S-40：写权限为什么不能只认会话 ────────────────
/// 老口径是「写 = 会话」，把**兼容模式**打断了：那种部署由
/// `AGENT2API_PROXY_API_KEY` 预置一把环境变量 Key、不注册管理员，脚本与
/// 桌面壳都拿这把 Key 调管理面（`http::require_api_key` 明确把它算作这类
/// 部署的管理凭证，见那里「未注册闸门」的例外说明）。只认会话时这些脚本
/// 一改接入方式就 403，而它们根本没有会话可拿。
///
/// 新口径按**显式角色**（schema v50）：
///   · 面板管理员会话 / 桌面壳本机会话 → OwnerOrAdmin，读写全通；
///   · `role=admin` 网关 Key（含环境变量 Key 这种 `scope == None` 的形态）
///     → OwnerOrAdmin，读写全通；
///   · `role=user` → 只能读。它本来就是「只用来调模型」的凭证，不再因为
///     「恰好没设白名单 / 限额」而拿到写权限（S-40 修的就是这条推导）。
pub fn router() -> Router<ServerState> {
    Router::new()
        .route("/api/profiles", get(list_profiles).post(create_profile))
        .route(
            "/api/profiles/{id}",
            post(update_profile).delete(delete_profile),
        )
        .route("/api/profiles/{id}/activate", post(activate_profile))
        .route_layer(axum::middleware::from_fn(guard))
}

/// 调用者在 `/api/profiles*` 上的角色。
///
/// - [`ProfileActor::OwnerOrAdmin`]：面板管理员会话（网页登录 cookie /
///   `x-panel-token`）、桌面壳进程内签发的本机会话，或 `role=admin` 的网关 Key
///   （含 `scope = None` 的环境变量 Key，见 `key_scope::effective_role`）。
///   读写全通。
/// - [`ProfileActor::UserKey`]：`role=user` 的网关 Key —— 只能调模型、读接入方式，
///   不能改写。写请求在 `http::require_api_key` 已先拦一次，这里再判一次，
///   保证单独挂载 `profiles::router()` 的测试 / 内部调用也拿到同一结论。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProfileActor {
    OwnerOrAdmin,
    UserKey,
}

/// 解析本轮调用者的角色。`None` = 没有可识别的凭证。
pub(crate) fn resolve_actor(headers: &HeaderMap) -> Option<ProfileActor> {
    if access::session_valid(headers) || access::local_session_valid(headers) {
        return Some(ProfileActor::OwnerOrAdmin);
    }
    model_access::authenticate(headers, "")
        .ok()
        .map(|access| {
            // 环境变量 Key 的 scope 是 None → effective_role 判 admin；
            // 显式角色只看 entry.role，不再参考白名单 / 限额（S-40）。
            if crate::server::core::key_scope::effective_role(access.scope.as_ref()).is_admin() {
                ProfileActor::OwnerOrAdmin
            } else {
                ProfileActor::UserKey
            }
        })
}

/// 纯判据：角色 + 是否写请求 → 是否放行。
///
/// 抽出来是为了能脱离 HTTP 直接单测（判据本身的正确性不该依赖起一个 router）。
fn may_proceed(actor: ProfileActor, write: bool) -> bool {
    match actor {
        ProfileActor::OwnerOrAdmin => true,
        ProfileActor::UserKey => !write,
    }
}

/// 写权限不足时的 403 文案。区分「只读 Key」与「没凭证」，否则用户拿着一把
/// 只读 Key 只会看到「请登录」，而登录并不是他要的答案。
fn denied_message(actor: ProfileActor) -> &'static str {
    match actor {
        ProfileActor::UserKey => {
            "只读 API Key（role=user）不能新增、修改、删除或激活接入方式；请使用管理员会话或 role=admin 的网关 Key"
        }
        ProfileActor::OwnerOrAdmin => "需要管理员会话或 role=admin 的网关 Key 才能改写接入方式",
    }
}

/// S-32 / S6-07 / S-40 的判定本体：读=任意已认证，写=会话或 `role=admin` Key。
///
/// 按 HTTP 方法分级而不是按路径分级：新增路由时只要挂在 [`router`] 上就
/// 自动继承同一套规则，不会出现「新加的写接口忘了加校验」。
pub(crate) async fn guard(request: Request, next: Next) -> Response {
    let write = !matches!(
        request.method(),
        &Method::GET | &Method::HEAD | &Method::OPTIONS
    );
    let Some(actor) = resolve_actor(request.headers()) else {
        return errors::panel_login_required_response(request.headers());
    };
    if !may_proceed(actor, write) {
        return errors::management_error(403, denied_message(actor));
    }
    next.run(request).await
}

pub async fn list_profiles(State(state): State<ServerState>) -> Response {
    let db = match db_of(&state) {
        Ok(db) => db,
        Err(response) => return response,
    };
    ok_json(json!({
        "profiles": profiles::list(db),
        "activeId": profiles::active_id(db),
        "generation": profiles::generation(db),
    }))
}

pub async fn create_profile(State(state): State<ServerState>, body: Bytes) -> Response {
    let db = match db_of(&state) {
        Ok(db) => db,
        Err(response) => return response,
    };
    let payload = parse_body(&body).unwrap_or(Value::Null);
    let kind = text(&payload, "kind").unwrap_or_else(|| profiles::KIND_GATEWAY.to_string());
    let label = text(&payload, "label").unwrap_or_default();
    let url = text(&payload, "gatewayUrl").unwrap_or_default();
    let key = text(&payload, "gatewayKey").unwrap_or_default();
    // 字段长度上限：这几条路由没有 DefaultBodyLimit，字段不设限时一个请求就能
    // 往 kv 里塞进 MB 级的 key_sealed（axum 默认 2 MiB 只兜住总量，不兜住语义）。
    if label.chars().count() > 64 {
        return errors::management_error(400, "备注名最多 64 个字符");
    }
    if url.chars().count() > 2048 {
        return errors::management_error(400, "网关地址过长（上限 2048）");
    }
    if key.chars().count() > 4096 {
        return errors::management_error(400, "网关密钥过长（上限 4096）");
    }
    match profiles::create(db, &kind, &label, &url, &key) {
        Ok(profile) => ok_json(json!({ "profile": profile })),
        Err(reason) => errors::management_error(400, reason),
    }
}

pub async fn update_profile(
    State(state): State<ServerState>,
    Path(id): Path<String>,
    body: Bytes,
) -> Response {
    let db = match db_of(&state) {
        Ok(db) => db,
        Err(response) => return response,
    };
    let payload = parse_body(&body).unwrap_or(Value::Null);
    let label = text(&payload, "label");
    let url = text(&payload, "gatewayUrl");
    let key = payload
        .get("gatewayKey")
        .and_then(Value::as_str)
        .map(str::to_string);
    match profiles::update(
        db,
        &id,
        label.as_deref(),
        url.as_deref(),
        key.as_deref(),
    ) {
        Ok(profile) => ok_json(json!({ "profile": profile })),
        Err(reason) => errors::management_error(400, reason),
    }
}

pub async fn delete_profile(
    State(state): State<ServerState>,
    Path(id): Path<String>,
) -> Response {
    let db = match db_of(&state) {
        Ok(db) => db,
        Err(response) => return response,
    };
    match profiles::remove(db, &id) {
        Ok(()) => ok_json(json!({ "deleted": id })),
        Err(reason) => errors::management_error(400, reason),
    }
}

pub async fn activate_profile(
    State(state): State<ServerState>,
    Path(id): Path<String>,
) -> Response {
    let db = match db_of(&state) {
        Ok(db) => db,
        Err(response) => return response,
    };
    match profiles::activate(db, &id) {
        Ok(profile) => ok_json(json!({
            "profile": profile,
            "generation": profile.generation,
        })),
        Err(reason) => errors::management_error(400, reason),
    }
}

#[cfg(test)]
mod tests {
    use super::{denied_message, may_proceed, ProfileActor};

    /// S6-07 / S-40：写权限的判据矩阵。
    ///
    /// 关键的一行是 `OwnerOrAdmin`（会话或 `role=admin` Key）**能写** ——
    /// 兼容模式下没有管理员会话，脚本拿的就是那把预置 Key。老口径把
    /// 「没有限制的 Key」也当管理员，S-40 起改成显式角色，`role=user` 只读。
    #[test]
    fn may_proceed_matrix() {
        // 面板 / 本机会话 / role=admin Key：读写全通
        assert!(may_proceed(ProfileActor::OwnerOrAdmin, false), "管理员应可读");
        assert!(may_proceed(ProfileActor::OwnerOrAdmin, true), "管理员应可写");
        // role=user：只能读
        assert!(may_proceed(ProfileActor::UserKey, false), "只读 Key 仍应可读");
        assert!(!may_proceed(ProfileActor::UserKey, true), "只读 Key 不得写接入方式");
    }

    /// 403 文案要指出「Key 只读」而不是「没登录」——用户该做的事完全不同。
    #[test]
    fn user_key_denial_mentions_the_key_not_the_login() {
        let message = denied_message(ProfileActor::UserKey);
        assert!(message.contains("role=user"), "应说明是 Key 角色受限: {message}");
        assert!(!message.contains("登录"), "不该把人引到登录页: {message}");
    }
}
