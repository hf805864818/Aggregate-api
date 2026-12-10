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

/// `/api/profiles*` 的路由：读写共用同一套认证，写路径再按角色收紧。
///
/// A2A-PLATFORM S-32：列表与详情是「任意已认证即可读」，新增 / 修改 /
/// 删除 / 激活是「只有 owner/admin 可写」。两条判定都在这一个 guard 里，
/// 避免各 handler 各写一份后逐渐分叉。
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
/// - [`ProfileActor::Authenticated`]：任意有效网关 Key。Key 是「程序」的
///   凭证，能读接入方式（列表只回 `hasKey`，不回密钥），但不能改写。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProfileActor {
    OwnerOrAdmin,
    Authenticated,
}

/// 解析本轮调用者的角色。`None` = 没有可识别的凭证。
pub(crate) fn resolve_actor(headers: &HeaderMap) -> Option<ProfileActor> {
    if access::session_valid(headers) || access::local_session_valid(headers) {
        return Some(ProfileActor::OwnerOrAdmin);
    }
    model_access::authenticate(headers, "")
        .ok()
        .map(|_| ProfileActor::Authenticated)
}

/// S-32 的判定本体：读=任意已认证，写=owner/admin。
///
/// 按 HTTP 方法分级而不是按路径分级：新增路由时只要挂在 [`router`] 上就
/// 自动继承同一套规则，不会出现「新加的写接口忘了加校验」。
pub(crate) async fn guard(request: Request, next: Next) -> Response {
    let write = !matches!(
        request.method(),
        &Method::GET | &Method::HEAD | &Method::OPTIONS
    );
    match resolve_actor(request.headers()) {
        Some(ProfileActor::OwnerOrAdmin) => next.run(request).await,
        Some(ProfileActor::Authenticated) if !write => next.run(request).await,
        Some(ProfileActor::Authenticated) => {
            errors::management_error(403, "仅 owner/admin 可新增、修改、删除或激活接入方式")
        }
        None => errors::panel_login_required_response(request.headers()),
    }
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
