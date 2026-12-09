//! `/api/profiles*`：双形态档案的增删改查与激活。
//!
//! A2A-PLATFORM S2
//! 列表只回 `hasKey`，不回密钥；密钥只在 `create` / `update` 的入参里出现一次。

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::response::Response;
use serde_json::{json, Value};

use crate::server::core::profiles;
use crate::server::db::Db;
use crate::server::errors;
use crate::server::http::{ok_json, parse_body};
use crate::server::ServerState;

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
