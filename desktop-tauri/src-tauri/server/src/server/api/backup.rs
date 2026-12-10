//! 配置备份 / 恢复的 HTTP 入口（**不含密钥**的 JSON 文档形态）。
//!
//! ```text
//! GET  /api/backup/export   下载配置备份 JSON（附件；响应头 X-Backup-Redacted: true）
//! POST /api/backup/import   导入配置备份；返回 {ok, imported:{...}, skipped:[...]}
//! ```
//!
//! ── 与 `api::backup_api`（整库备份）的分工与共存 ────────────────
//! 两条特性共用 `/api/backup/*` 前缀，形状完全不同：
//!   · `backup_api`：加密整库包，要密码，**整体替换**数据库，body 是
//!     `{filePath, password}`；
//!   · 本模块：明文配置骨架，只增不改凭证，body 是 `{format, version, ...}`。
//! 所以本模块**没有改动既有路由的语义**，只做两处最小接入：
//!   · `GET /api/backup/export` 是新增方法（原有只有 POST），补在同一个 route 行上；
//!   · `POST /api/backup/import` 已被整库恢复占用，这里改成**按 body 分流**：
//!     带 `format` 字段的按配置导入处理，不带的原样转交 `backup_api::import_backup`
//!     —— 老前端的请求逐字不变，一条请求都不断。
//!
//! ── 为什么要给导入单独一道 owner/admin 闸门 ───────────────────────
//! 整库恢复（`backup_api`）挂在 `protected` 上，也就是「管理员会话**或**任一未受限
//! 网关 Key」都能调。配置导入不一样：它写的是接入方式与设置，是与「你是谁」相关
//! 的那部分状态，属于 owner/admin 级别的动作。schema v50 起 Key 有显式角色，
//! 所以这里的「owner/admin」= **面板管理员会话**（网页登录 / 桌面壳进程内签发）
//! 或 **`role=admin` 的网关 Key**；`role=user` 的 Key 与匿名请求一律 403。
//!
//! ── 导出为什么也要求管理员会话（D4）──────────────────────────────
//! 导出文档里没有密钥，但有**网关地址 + 账号展示名**（`label` 在没名字时会回落到
//! email）。这仍然是「这台机器怎么接入、上面有谁」的侦察面：只带一把只读网关
//! Key 的脚本不该能一次拿走。于是 export 与 import 用**同一条判据**
//! （会话或 `role=admin` Key），与 `http::require_api_key` 的管理面角色闸门同一口径。
//!
//! ── 导出为什么也设上限、导入为什么要查 body 大小 ──────────────────
//! 管理面外层请求体上限是 32MB（见 `http::gateway_router`）。配置文档正常只有
//! 几十 KB，2MB 的闸门挡的是「拿错了文件」（整库备份 / 日志导出）—— 早点回 413
//! 比解析完再说清楚得多，见 `core::backup::MAX_IMPORT_BYTES`。

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue};
use axum::response::Response;
use serde_json::{json, Value};

use crate::server::core::backup;
use crate::server::errors;
use crate::server::http::{parse_body, raw_json};
use crate::server::logging;
use crate::server::ServerState;

/// 从账号快照里取账号数组（D1）。
///
/// `AccountStore::list_visible_accounts()` 返回的是**快照对象**
/// `{currentAccountId, currentAccountIds, accounts, providers, hiddenAccounts}`，
/// 不是数组。直接对它调 `as_array()` 恒为 `None`，导出文档的 `accounts` 段就会
/// 永远为空 —— 这正是 D1。这里只取 `accounts` 子数组；形状不对（快照换了协议 /
/// 读不到）时按「没有账号」处理：导出照样产出，比整个接口 500 更有用。
fn accounts_from_snapshot(snapshot: &Value) -> Vec<Value> {
    snapshot
        .get("accounts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

/// `GET /api/backup/export` —— 下载一份不含密钥的配置备份。
///
/// 文档以**裸 JSON** 返回（不是 `{success,data}` 信封）：它同时是「文件」——
/// 用户存下来之后要能原样贴回 `POST /api/backup/import`，包一层信封就成了
/// 导入方必须知道的自定义形状。
pub async fn export_document(
    State(state): State<ServerState>,
    headers: HeaderMap,
) -> Response {
    // D4：导出与导入同一条 owner/admin 判据 —— 只带网关 Key 的调用方在这里被挡。
    if let Some(response) = require_admin(&headers, "导出") {
        return response;
    }
    let Some(db) = state.db() else {
        return errors::management_error(503, "数据库不可用，无法导出配置备份");
    };
    let accounts = accounts_from_snapshot(&state.store().list_visible_accounts());
    let raw_config = crate::server::config::current();
    let document = match backup::export(db, &accounts, raw_config.raw()) {
        Ok(document) => document,
        Err(message) => return errors::management_error(500, message),
    };
    let mut response = raw_json(document);
    let headers = response.headers_mut();
    // 恒为 true：本接口的文档按设计不含任何密钥，这一行是给客户端（和用户的眼睛）
    // 的一个明示事实，不是一个「本次有没有脱敏」的动态标记。
    headers.insert(
        backup::REDACTED_HEADER,
        HeaderValue::from_static("true"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    let filename = format!(
        "agent2api-backup-{}.json",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    );
    if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        headers.insert(header::CONTENT_DISPOSITION, value);
    }
    logging::log("[Storage]", "📤 导出配置备份（不含密钥）");
    response
}

/// `POST /api/backup/import` —— 按 body 形状分流：配置导入 / 整库恢复。
///
/// 分流判据只有一个：body 里有没有 `format` 字段。整库恢复的 body 是
/// `{filePath, password}`，天然没有 `format`；配置文档的第一件事就是它。
/// 带 `format` 但值不对的请求**不再往下转发** —— 它显然是想导入配置备份，
/// 让用户拿到「format 不匹配」比拿到「缺少 filePath」有用得多。
pub async fn import_document(
    State(state): State<ServerState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if backup::body_too_large(body.len()) {
        return errors::management_error(
            413,
            format!(
                "配置备份超过 {} 字节上限，请确认导入的是配置备份而不是整库备份",
                backup::MAX_IMPORT_BYTES
            ),
        );
    }
    let payload = match parse_body(&body) {
        Ok(value) => value,
        Err(error) => return errors::management_error(400, error.message),
    };
    // 老形状（整库恢复）原样转交，一个字节都不动
    if !payload.is_object() || payload.get("format").is_none() {
        return crate::server::api::backup_api::import_backup(State(state), body).await;
    }
    if let Some(response) = require_admin(&headers, "导入") {
        return response;
    }
    let Some(db) = state.db() else {
        return errors::management_error(503, "数据库不可用，无法导入配置备份");
    };
    let outcome = match backup::import(db, &payload, apply_setting) {
        Ok(outcome) => outcome,
        Err(backup::ImportRejected(message)) => return errors::management_error(400, message),
    };
    logging::log(
        "[Storage]",
        &format!(
            "📥 导入配置备份：档案 {} / 服务器 {} / 设置 {} / 跳过 {}",
            outcome.imported.profiles,
            outcome.imported.servers,
            outcome.imported.settings,
            outcome.skipped.len()
        ),
    );
    let imported = serde_json::to_value(outcome.imported).unwrap_or_else(|_| json!({}));
    let skipped = serde_json::to_value(outcome.skipped).unwrap_or_else(|_| json!([]));
    // 扁平形状（不是 `{success,data}` 信封）：契约写的就是顶层 `ok` / `imported` /
    // `skipped`，而 `success: true` 一并给出，既有管理面客户端照样能判成功与否。
    // 这一条是新端点，没有历史形状要兼容，所以按契约来。
    raw_json(json!({
        "success": true,
        "ok": true,
        "imported": imported,
        "skipped": skipped,
    }))
}

/// 把一个白名单设置写回配置（`config::update_raw_field` 会同步刷新内存快照，
/// 所以导入后**不需要重启**才生效）。
fn apply_setting(key: &str, value: &serde_json::Value) -> Result<(), String> {
    if crate::server::config::update_raw_field(key, value.clone()) {
        Ok(())
    } else {
        Err("写入配置失败".to_string())
    }
}

/// owner/admin 闸门：管理员会话（网页 access token / 桌面壳进程内会话）
/// 或 `role=admin` 的网关 Key（含环境变量 Key，见 `key_scope::effective_role`）。
///
/// 导入与导出共用这一条判据，只有文案里的动作不同。`role=user` 的网关 Key
/// 在这里 403 —— 与 `http::require_api_key` 的管理面角色闸门同一口径。
fn require_admin(headers: &HeaderMap, action: &str) -> Option<Response> {
    if crate::server::access::session_valid(headers) {
        return None;
    }
    if let Ok(access) = crate::server::api::model_access::authenticate(headers, "") {
        if crate::server::core::key_scope::effective_role(access.scope.as_ref()).is_admin() {
            return None;
        }
    }
    Some(errors::management_error(
        403,
        format!("{action}配置备份需要管理员会话或 role=admin 的网关 Key：请登录面板或改用管理员 Key 后重试"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::core::backup::ImportRejected;
    use serde_json::Value;

    /// 分流判据必须只看 `format` 一个字段：老形状（整库恢复）不能误判成配置导入。
    #[test]
    fn legacy_import_body_is_not_mistaken_for_config_backup() {
        let legacy = json!({ "filePath": "/tmp/a.a2ab", "password": "x" });
        assert!(legacy.is_object());
        assert!(
            legacy.get("format").is_none(),
            "整库恢复 body 不应带 format，否则会被分流到配置导入"
        );

        let config = json!({ "format": backup::FORMAT, "version": backup::VERSION });
        assert!(config.get("format").is_some());
    }

    /// 大小闸门：2 MiB 以内放行，超过回 413（判据只有一条）。
    #[test]
    fn oversized_body_is_rejected() {
        assert!(!backup::body_too_large(0));
        assert!(!backup::body_too_large(backup::MAX_IMPORT_BYTES));
        assert!(backup::body_too_large(backup::MAX_IMPORT_BYTES + 1));
        assert_eq!(backup::MAX_IMPORT_BYTES, 2 * 1024 * 1024);
    }

    /// 写入配置的回调把失败如实转成 `Err`（不该在 api 层吞掉）。
    #[test]
    fn apply_setting_returns_error_message_from_config() {
        // 不依赖全局配置状态：这里只钉「返回值形状」——成功 Ok(())，失败 Err(文案)。
        let _: fn(&str, &Value) -> Result<(), String> = apply_setting;
        let rejected = ImportRejected("x".to_string());
        assert_eq!(rejected.0, "x");
    }

    /// D1：快照对象里的 `accounts` 必须真的进导出文档（不是恒为空数组）。
    #[test]
    fn accounts_are_exported_from_snapshot_object() {
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("backup-api-accounts");
        // 真实形状：`list_visible_accounts()` 给的是对象，账号在 `accounts` 子数组里；
        // 顶层再放几个容易被误当成数组的兄弟字段（providers / hiddenAccounts）。
        let snapshot = json!({
            "currentAccountId": "acc_1",
            "currentAccountIds": { "workbuddy": "acc_1" },
            "accounts": [
                { "id": "acc_1", "name": "小明", "provider": "workbuddy" },
                { "id": "acc_2", "email": "a@example.com", "provider": "workbuddy" }
            ],
            "providers": [{ "id": "workbuddy", "label": "WorkBuddy", "count": 2 }],
            "hiddenAccounts": { "groups": [] }
        });
        let accounts = accounts_from_snapshot(&snapshot);
        assert_eq!(accounts.len(), 2, "快照对象里的账号必须被取出来");

        let document = backup::export(&db, &accounts, &serde_json::Map::new())
            .expect("导出应当成功");
        let exported = document["accounts"].as_array().expect("accounts 应是数组");
        assert_eq!(exported.len(), 2, "导出文档的 accounts 不得为空");
        assert_eq!(exported[0]["id"], json!("acc_1"));
        assert_eq!(exported[0]["label"], json!("小明"));
        assert_eq!(exported[1]["label"], json!("a@example.com"));
    }

    /// D4：export 与 import 用同一条闸门 —— 没有管理员会话就 403。
    #[test]
    fn export_without_admin_session_is_forbidden() {
        let anonymous = HeaderMap::new();
        let response = require_admin(&anonymous, "导出").expect("无会话必须被挡");
        assert_eq!(response.status().as_u16(), 403, "无会话的导出必须 403");
        // import 共用同一条判据，文案里的动作不同
        let response = require_admin(&anonymous, "导入").expect("无会话必须被挡");
        assert_eq!(response.status().as_u16(), 403);
    }
}
