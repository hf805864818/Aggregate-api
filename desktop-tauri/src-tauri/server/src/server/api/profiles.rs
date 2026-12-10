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
/// 删除 / 激活是「会话持有人或**不受限**网关 Key」。判定都在这一个 guard
/// 里，避免各 handler 各写一份后逐渐分叉。
///
/// ── S6-07：写权限为什么不能只认会话 ────────────────────────
/// 老口径是「写 = 会话」，把**兼容模式**打断了：那种部署由
/// `AGENT2API_PROXY_API_KEY` 预置一把环境变量 Key、不注册管理员，脚本与
/// 桌面壳都拿这把 Key 调管理面（`http::require_api_key` 明确把它算作这类
/// 部署的管理凭证，见那里「未注册闸门」的例外说明）。只认会话时这些脚本
/// 一改接入方式就 403，而它们根本没有会话可拿。
///
/// 新口径与 `api::plugin_store` 的角色模型对齐（同一份「人比 Key 更可信」）：
///   · 面板管理员会话 / 桌面壳本机会话 → owner，读写全通；
///   · **不受限**网关 Key（`KeyScope::is_restricted` 为假，含环境变量 Key
///     这种 `scope == None` 的形态）→ admin，读写全通；
///   · 受限 Key → 只能读。受限 Key 的设计意图就是「能调模型、不能改管理面」，
///     `http::require_api_key` 那条 403 与这里同一口径。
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
///   `x-panel-token`）或桌面壳进程内签发的本机会话 —— 与 `api::panel`
///   依赖的会话判定同源（`access::session_valid`），不另立一套身份。
/// - [`ProfileActor::Authenticated`]：**不受限**的网关 Key（`KeyScope` 为空或
///   未设任何限制）。Key 是「程序」的凭证，兼容模式下它同时是管理凭证。
/// - [`ProfileActor::Restricted`]：受限 Key —— 能调模型、能读接入方式，
///   不能改写。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProfileActor {
    OwnerOrAdmin,
    Authenticated,
    Restricted,
}

/// 解析本轮调用者的角色。`None` = 没有可识别的凭证。
pub(crate) fn resolve_actor(headers: &HeaderMap) -> Option<ProfileActor> {
    if access::session_valid(headers) || access::local_session_valid(headers) {
        return Some(ProfileActor::OwnerOrAdmin);
    }
    model_access::authenticate(headers, "")
        .ok()
        .map(|access| match access.scope.as_ref() {
            Some(scope) if scope.is_restricted() => ProfileActor::Restricted,
            _ => ProfileActor::Authenticated,
        })
}

/// 纯判据：角色 + 是否写请求 → 是否放行。
///
/// 抽出来是为了能脱离 HTTP 直接单测（判据本身的正确性不该依赖起一个 router）。
fn may_proceed(actor: ProfileActor, write: bool) -> bool {
    match actor {
        ProfileActor::OwnerOrAdmin | ProfileActor::Authenticated => true,
        ProfileActor::Restricted => !write,
    }
}

/// 写权限不足时的 403 文案。区分「受限 Key」与「没凭证」，否则用户拿着
/// 一把受限 Key 只会看到「请登录」，而登录并不是他要的答案。
fn denied_message(actor: ProfileActor) -> &'static str {
    match actor {
        ProfileActor::Restricted => {
            "受限 API Key 不能新增、修改、删除或激活接入方式；请使用管理员会话或不受限的网关 Key"
        }
        _ => "需要管理员会话或不受限的网关 Key 才能改写接入方式",
    }
}

/// S-32 / S6-07 的判定本体：读=任意已认证，写=会话或不受限 Key。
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

    /// S6-07：写权限的判据矩阵。
    ///
    /// 关键的一行是 `Authenticated`（不受限 Key）**能写** —— 兼容模式下没有
    /// 管理员会话，脚本拿的就是这把 Key。老口径把它和受限 Key 一起挡掉，
    /// 等于兼容模式改不了接入方式。
    #[test]
    fn may_proceed_matrix() {
        // 面板 / 本机会话：读写全通
        assert!(may_proceed(ProfileActor::OwnerOrAdmin, false), "会话应可读");
        assert!(may_proceed(ProfileActor::OwnerOrAdmin, true), "会话应可写");
        // 不受限网关 Key：读写全通（兼容模式 / 桌面壳脚本）
        assert!(may_proceed(ProfileActor::Authenticated, false), "不受限 Key 应可读");
        assert!(may_proceed(ProfileActor::Authenticated, true), "不受限 Key 应可写");
        // 受限 Key：只能读
        assert!(may_proceed(ProfileActor::Restricted, false), "受限 Key 仍应可读");
        assert!(!may_proceed(ProfileActor::Restricted, true), "受限 Key 不得写接入方式");
    }

    /// 403 文案要指出「Key 受限」而不是「没登录」——用户该做的事完全不同。
    #[test]
    fn restricted_denial_mentions_the_key_not_the_login() {
        let message = denied_message(ProfileActor::Restricted);
        assert!(message.contains("受限"), "应说明是 Key 受限: {message}");
        assert!(!message.contains("登录"), "不该把人引到登录页: {message}");
    }
}
