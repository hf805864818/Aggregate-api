//! 配置备份 / 恢复：把「接入方式 + 服务器地址 + 非敏感设置 + 账号清单」搬去另一台
//! 设备，**绝不携带任何密钥 / 令牌 / cookie**。
//!
//! ── 为什么要有它（与整库备份的分工）────────────────────────────
//! `db::backup` 是**整库**备份：加密包、要密码、整体替换、只为「同一台机器回滚
//! 或完整搬家」服务。跨设备 / 跨人交接时它太重也太危险 —— 包里装着全部账号密文
//! 和网关 Key，收下它就等于收下别人的全部凭证。
//! 本模块是另一条通道：一份可读的 JSON 文档，能贴进聊天框、能进 git 做版本对比，
//! 收下它只得到「这台设备怎么接入」的配置骨架，凭证仍然要各自重填。两条通道互不
//! 覆盖（`api::backup_api` 是整库，`api::backup` 是本模块），路由前缀相同但是
//! 不同方法 / 不同 body 形状，取舍见 `api::backup` 的模块头。
//!
//! ── 导出面（字段名就是 HTTP 契约，改名等于换协议）──────────────
//! ```text
//! { format: "agent2api-backup", version: 1, createdAt: <RFC3339 秒级 UTC>,
//!   profiles: [{ id, kind, label, gatewayUrl, generation, active, hasKey,
//!                createdAt, updatedAt }],
//!   servers:  [{ name, baseUrl }],
//!   settings: { <白名单键>: <值> },
//!   accounts: [{ id, label, provider }],
//!   warnings: [<字符串>] }
//! ```
//!
//! ── 三条不变量（改这个文件前先读）──────────────────────────────
//!   · **密钥绝不出库**：`profiles.key_sealed` 只用来算 `hasKey`（布尔），原文
//!     不进入文档；`accounts.data`（`enc1:` 信封）整列不读，账号条目只由调用方
//!     给的**公开投影**里挑 `id` / `label` / `provider` 三个字段。
//!   · **设置是白名单**（[`SETTINGS_WHITELIST`]），不是黑名单：配置的顶层键是
//!     开放集合（`apiKeys` 这种带 Key 的就在里面），黑名单漏一个就是一次泄露。
//!     白名单之外即便传进来也不导出。
//!   · **导入只增不改凭证**：新建档案时 `key_sealed` 写空串（备份里本来就没有
//!     密钥）；文档里标记为 `{"redacted": true}` 的值一律跳过，不覆盖本机原值。
//!
//! ── 为什么 `servers` 是档案的投影，而不是第二张表 ────────────────
//! 库里没有「服务器」这张表：一台远端服务器在 `profiles` 里就是一条
//! `kind = "gateway"` 的档案（`label` 是备注名、`gateway_url` 是地址）。
//! 文档里单列 `servers: [{name, baseUrl}]` 是为了让别的工具（脚本、别的客户端）
//! 不必理解 `profiles` 的完整形状就能拿到「这台机器连过哪些网关」。
//! 导入时它**写回同一批行**（不会出现「档案 + 服务器」两份重复数据），去重键与
//! 档案一致，所以同一份文档导入两次不会翻倍 —— 见 [`import`] 的去重口径。
//!
//! ── URL 凭据（D12）────────────────────────────────────────────
//! `profiles.gatewayUrl` 与 `servers.baseUrl` 跟设置里的 URL 值走**同一条判据**
//! `has_url_credentials`：带 `user:pass@` 的整条换成 `{"redacted": true}`，
//! 连主机名一起丢。备份文档只需要说明「这里原本有个带凭据的地址」，不需要让
//! 收件人知道它连到哪；导入侧见到这个占位对象按「缺地址」跳过，不会造出一行
//! 指向空地址的档案。选「整条替换」而不是「去掉 userinfo 保留主机名」，与
//! 设置值脱敏（`redact_value`）保持同一取舍。
//!
//! ── 计数口径：为什么「本模块导出的文档」首次导入会看到 `imported.servers = 0` ──
//! 同一台网关在文档里出现两次（`profiles` 里一条 `kind = "gateway"` 的档案、
//! `servers` 里一条同名同地址的服务器），而库里只有一行。导入顺序是**先档案、
//! 后服务器**：前者把行建出来，后者按同一个去重键判「已在」，于是进 `skipped`
//! （理由逐条写着「同名同地址的档案已存在」）。`imported` 记的是**本段真正新建
//! 的行数**，不是「文档里有几条」—— 所以首次导入 `imported.servers = 0` 不代表
//! 服务器没进来，只代表那几行已经在档案段建好了；`skipped` 里能逐条对上。
//! 反过来，如果文档只带 `servers` 不带 `profiles`（外部工具拼的文档，常见），
//! 那几行就由服务器段建出来、`imported.servers` 如实计数。
//!
//! ── 账号只对账、不创建 ──────────────────────────────────────────
//! `accounts` 条目只有 `id` / `label` / `provider`：没有凭证就没有可用的账号。
//! 凭空插一行「没有凭证的账号」会让路由选到一个必然失败的账号，比不导入更糟。
//! 所以账号段一律进 `skipped`（已存在的报「已存在」、不存在的报「缺凭据」），
//! `imported.accounts` 恒为 0。要真正搬账号请用整库备份（`db::backup`）。

use rusqlite::params;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::server::db::Db;

/// 文档格式标识。导入时**逐字**比对：换名字等于换协议。
pub const FORMAT: &str = "agent2api-backup";

/// 文档版本。形状一改就 +1，旧版本走各自的迁移分支（当前只有 1）。
pub const VERSION: i64 = 1;

/// 导入请求体上限（2 MiB）。配置文档是纯文本骨架，正常只有几十 KB；
/// 超过这个量级只可能是拿错了文件（整库备份 / 日志导出），早点拒绝比解析完再说更好。
pub const MAX_IMPORT_BYTES: usize = 2 * 1024 * 1024;

/// 响应头：本接口导出的文档**永远**不含密钥（值恒为 `true`，见 api 层）。
pub const REDACTED_HEADER: &str = "X-Backup-Redacted";

/// 可导出的设置键（白名单，默认拒绝）。
///
/// 入选标准：**纯偏好值，不含任何凭证，也不含本机路径**。
/// 逐条核对过 —— `apiKeys` / `modelRules` / `scheduledTasks`（内含插件加密仓库）
/// / `autoCheckin`（内含登录态）都在配置顶层，但一律**不在**这里：白名单之外的
/// 东西永远不导出，这正是「漏一个就泄露」的解。
/// `promptFile` 也不在：它的值是**本机路径**（用户名常常就在路径里），换台机器
/// 还用不了 —— 搬设备时这一类值应当各自重设，而不是跟着备份走。
pub const SETTINGS_WHITELIST: &[&str] = &[
    // 数据保留与日志
    "logRetentionDays",
    "debugMode",
    // 系统提示词模式（只导出「要不要替换」这一档，导出的不是正文）
    "promptMode",
    // 界面语言与上次使用的模型
    "locale",
    "lastRequestModel",
    // 路由偏好（只有优先级顺序，不含任何 Key）
    "providerRoute",
    // 更新通道（代理地址在导出时会被脱敏，见 `has_url_credentials`）
    "updateProxy",
    "updateBeta",
];

/// 仅供测试与排障：这个键在不在白名单里。
pub fn is_whitelisted_setting(key: &str) -> bool {
    SETTINGS_WHITELIST.contains(&key)
}

/// 文档里**永不允许**出现的字段名（导出侧最后一道自查，测试用它做正则断言）。
///
/// 这不是过滤逻辑（导出根本不读这些字段），而是把「哪些名字算机密」写成一份
/// 可被测试引用的清单 —— 将来有人往 `profiles` 条目里加一个 `gatewayKey`
/// 字段，`export_never_contains_secret_fields` 会当场红。
pub const SECRET_FIELD_NAMES: &[&str] = &[
    "key",
    "keySealed",
    "key_sealed",
    "gatewayKey",
    "apiKey",
    "apiKeys",
    "secret",
    "token",
    "accessToken",
    "refreshToken",
    "password",
    "cookie",
    "authorization",
    "credential",
    "credentials",
    "hash",
];

/// 导入结果计数（与响应里的 `imported` 一一对应）。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub profiles: usize,
    pub servers: usize,
    pub settings: usize,
    pub accounts: usize,
}

/// 一条被跳过的条目。`item` 形如 `profiles:pf_1` / `settings:locale`，
/// `reason` 是给人看的一句话（会原样出现在响应里）。
#[derive(Debug, Clone, Serialize)]
pub struct Skipped {
    pub item: String,
    pub reason: String,
}

/// 导入结果。
#[derive(Debug, Default)]
pub struct ImportOutcome {
    pub imported: Counts,
    pub skipped: Vec<Skipped>,
}

/// 导入失败：只有「整份文档不可用」才走这里（缺 format / 版本不符 / 顶层不是对象）。
/// 单条坏数据一律进 `skipped`，函数仍然 `Ok` —— 这是「整体不 500」的落点。
#[derive(Debug, PartialEq, Eq)]
pub struct ImportRejected(pub String);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn new_profile_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("bk_{:x}{:04x}", nanos, std::process::id() & 0xffff)
}

fn created_at_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// 请求体是否超过 [`MAX_IMPORT_BYTES`]（api 层据此回 413）。
pub fn body_too_large(len: usize) -> bool {
    len > MAX_IMPORT_BYTES
}

// ─── 导出 ────────────────────────────────────────────────────

/// 组装一份备份文档。
///
/// `accounts` 由调用方给（`AccountStore` 的公开投影），本模块只从里面挑三个字段
/// —— 传进来的值里就算混着 `token` 也不会被写出去，这条由
/// `export_never_contains_secret_fields` 钉住。
/// `raw_config` 是 `config::current().raw()`，本模块按白名单取键并逐值脱敏。
pub fn export(
    db: &Db,
    accounts: &[Value],
    raw_config: &Map<String, Value>,
) -> Result<Value, String> {
    let (profiles, failed_profiles) = export_profiles(db)?;
    let servers = servers_from_profiles(&profiles);
    let settings = export_settings(raw_config);
    let accounts = accounts.iter().map(account_entry).collect::<Vec<_>>();
    // D13：读失败的行不静默消失，计数后写进文档的 `warnings`。导出仍然成功
    // （部分交付优于不交付），但收件人能看见「少了几条」，不会把残缺当完整。
    let mut warnings: Vec<String> = Vec::new();
    if failed_profiles > 0 {
        warnings.push(format!(
            "{failed_profiles} 条档案读取失败，已从导出中略去"
        ));
    }
    Ok(json!({
        "format": FORMAT,
        "version": VERSION,
        "createdAt": created_at_rfc3339(),
        "profiles": profiles,
        "servers": servers,
        "settings": settings,
        "accounts": accounts,
        "warnings": warnings,
    }))
}

/// 读档案列表。**只读 `key_sealed` 的存在性**（转成 `hasKey`），原文不进入返回值。
///
/// `gatewayUrl` 在投影时就过 `redacted_url`（D12）。第二个返回值是**读失败的
/// 行数**：单行坏数据（列类型不符 / 读不出来）不能让整份导出 500，但也不能像
/// `filter_map(Result::ok)` 那样静默消失（D13）—— 调用方据此写 `warnings`。
fn export_profiles(db: &Db) -> Result<(Vec<Value>, usize), String> {
    db.with(|conn| {
        let Ok(mut statement) = conn.prepare(
            "SELECT id, kind, label, gateway_url, generation, active, key_sealed, created_at, updated_at
               FROM profiles ORDER BY created_at ASC",
        ) else {
            return Err("读取接入方式失败".to_string());
        };
        let Ok(rows) = statement.query_map([], |row| {
            let gateway_url: String = row.get(3)?;
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "kind": row.get::<_, String>(1)?,
                "label": row.get::<_, String>(2)?,
                "gatewayUrl": redacted_url(&gateway_url),
                "generation": row.get::<_, i64>(4)?,
                "active": row.get::<_, i64>(5)? != 0,
                // 只有布尔：密钥本体绝不进文档
                "hasKey": !row.get::<_, String>(6)?.is_empty(),
                "createdAt": row.get::<_, i64>(7)?,
                "updatedAt": row.get::<_, i64>(8)?,
            }))
        }) else {
            return Err("读取接入方式失败".to_string());
        };
        let mut profiles = Vec::new();
        let mut failed = 0usize;
        for row in rows {
            match row {
                Ok(profile) => profiles.push(profile),
                // 单行坏数据：计数，交给 `export` 写进 `warnings`，其余行照常导出
                Err(_) => failed += 1,
            }
        }
        Ok((profiles, failed))
    })
    .unwrap_or_else(|| Err("数据库不可用，无法导出接入方式".to_string()))
}

/// 从档案投影出 `servers`：网关形态的那几条就是「连过的服务器」。
///
/// `baseUrl` 与档案的 `gatewayUrl` 是**同一个值**，脱敏也必须一致：档案里已经是
/// `{"redacted": true}` 时这里照样给占位对象（D12）。不能因为取不出字符串就把
/// 这条服务器整个丢掉 —— 丢掉会让收件人以为「没有这台网关」，而事实是「有，
/// 但地址里的凭据已脱敏」。
fn servers_from_profiles(profiles: &[Value]) -> Vec<Value> {
    profiles
        .iter()
        .filter(|profile| profile.get("kind").and_then(Value::as_str) == Some("gateway"))
        .filter_map(|profile| {
            let name = profile.get("label").and_then(Value::as_str).unwrap_or("");
            let url = profile.get("gatewayUrl")?;
            if let Some(text) = url.as_str() {
                if text.is_empty() {
                    return None;
                }
                return Some(json!({ "name": name, "baseUrl": text }));
            }
            if is_redacted(url) {
                return Some(json!({ "name": name, "baseUrl": url.clone() }));
            }
            None
        })
        .collect()
}

/// 按白名单取设置，并对每个值做一次脱敏（对象里的机密键 → `{"redacted":true}`，
/// URL 里的账号密码 → `***`）。
fn export_settings(raw_config: &Map<String, Value>) -> Map<String, Value> {
    let mut settings = Map::new();
    for key in SETTINGS_WHITELIST {
        let Some(value) = raw_config.get(*key) else {
            continue;
        };
        settings.insert((*key).to_string(), redact_value(value));
    }
    settings
}

/// 账号条目：只挑 `id` / `label` / `provider`，其余字段一律不带走。
///
/// `label` 的取值顺序与账号列表页的搜索键一致（`name` → `nickname` →
/// `displayName` → `email` → `id`），省得导出的名字和界面上看到的名字对不上。
fn account_entry(account: &Value) -> Value {
    let text = |field: &str| {
        account
            .get(field)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let id = text("id").unwrap_or_default();
    let label = text("name")
        .or_else(|| text("nickname"))
        .or_else(|| text("displayName"))
        .or_else(|| text("email"))
        .unwrap_or_else(|| id.clone());
    json!({
        "id": id,
        "label": label,
        "provider": text("provider").unwrap_or_default(),
    })
}

/// 递归脱敏：机密键名 → `{"redacted":true}`，URL 里的 `user:pass@` → `***@`。
fn redact_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = Map::new();
            for (key, inner) in map {
                if is_secret_name(key) {
                    out.insert(key.clone(), json!({ "redacted": true }));
                } else {
                    out.insert(key.clone(), redact_value(inner));
                }
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(redact_value).collect()),
        Value::String(text) => {
            // URL 里带 `user:pass@`：整条换掉，连主机名一起丢 —— 备份文档不需要知道
            // 代理具体连到哪，只需要知道「这里原本有个带凭据的地址」。
            if has_url_credentials(text) {
                json!({ "redacted": true })
            } else {
                value.clone()
            }
        }
        _ => value.clone(),
    }
}

/// 键名是不是机密。判据是「名字里出现机密的词形」，宁可错杀（丢掉一个非机密的
/// 值只是信息损失，放过一个机密就是泄露）。
fn is_secret_name(name: &str) -> bool {
    let lowered = name.to_ascii_lowercase();
    let normalized: String = lowered
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect();
    const WORDS: &[&str] = &[
        "key",
        "keys",
        "token",
        "tokens",
        "secret",
        "secrets",
        "password",
        "passwd",
        "cookie",
        "cookies",
        "credential",
        "credentials",
        "authorization",
        "hash",
        "privatekey",
    ];
    WORDS
        .iter()
        .any(|word| normalized == *word || normalized.ends_with(word))
}

/// URL 里是否带 userinfo（`scheme://user:pass@host` 里 `@` 之前那段非空）。
///
/// 只回答「要不要脱敏」，不返回改写后的 URL —— 带凭据的地址整条换成
/// `{"redacted": true}`（连主机名一起丢：备份文档不必知道代理具体连到哪）。
fn has_url_credentials(text: &str) -> bool {
    let Some((_, rest)) = text.split_once("://") else {
        return false;
    };
    match rest.find('@') {
        Some(at) => !rest[..at].is_empty(),
        None => false,
    }
}

/// 导出侧的 URL 字段脱敏（`profiles.gatewayUrl`；设置里的 URL 值走
/// `redact_value` 的同一分支）。
///
/// 命中时**整条**换成 `{"redacted": true}`，而不是去掉 userinfo 后保留主机名：
/// 备份文档不需要知道代理 / 网关具体连到哪，只需要知道「这里原本有个带凭据的
/// 地址」。导入侧见到这个占位对象按「缺地址」跳过，不会造出一行指向空地址的档案。
fn redacted_url(url: &str) -> Value {
    if !url.is_empty() && has_url_credentials(url) {
        json!({ "redacted": true })
    } else {
        json!(url)
    }
}

// ─── 导入 ────────────────────────────────────────────────────

/// 导入一份文档。
///
/// `apply_setting` 由 api 层注入（它才知道该走 `config::update_raw_field` 还是
/// 别的写入路径）；返回 `Err` 的键进 `skipped`，不影响其余条目。测试用闭包收口，
/// 于是本模块不必依赖全局配置快照 —— 这也是它能被单测覆盖的原因。
pub fn import(
    db: &Db,
    payload: &Value,
    mut apply_setting: impl FnMut(&str, &Value) -> Result<(), String>,
) -> Result<ImportOutcome, ImportRejected> {
    let object = payload
        .as_object()
        .ok_or_else(|| ImportRejected("请求体必须是 JSON 对象".to_string()))?;

    // ── 整份文档的闸门：format 与 version 不匹配一律 400 ──
    let format = object.get("format").and_then(Value::as_str).unwrap_or("");
    if format != FORMAT {
        return Err(ImportRejected(format!(
            "备份格式不匹配：期望 format=\"{FORMAT}\"，实际 \"{format}\""
        )));
    }
    let version = object.get("version").and_then(Value::as_i64);
    if version != Some(VERSION) {
        return Err(ImportRejected(format!(
            "备份版本不受支持：期望 version={VERSION}，实际 {}",
            version
                .map(|value| value.to_string())
                .unwrap_or_else(|| "缺失".to_string())
        )));
    }

    let mut outcome = ImportOutcome::default();

    // ── 档案 ──
    for (index, entry) in section(object, "profiles").into_iter().enumerate() {
        let item = entry_label("profiles", entry, index);
        match import_profile(db, entry) {
            Ok(()) => outcome.imported.profiles += 1,
            Err(reason) => outcome.skipped.push(Skipped { item, reason }),
        }
    }

    // ── 服务器（写回同一张档案表，去重键与档案一致）──
    for (index, entry) in section(object, "servers").into_iter().enumerate() {
        let item = entry_label("servers", entry, index);
        match import_server(db, entry) {
            Ok(()) => outcome.imported.servers += 1,
            Err(reason) => outcome.skipped.push(Skipped { item, reason }),
        }
    }

    // ── 设置（白名单 + 脱敏占位不覆盖）──
    if let Some(settings) = object.get("settings").and_then(Value::as_object) {
        for (key, value) in settings {
            let item = format!("settings:{key}");
            if !is_whitelisted_setting(key) {
                outcome.skipped.push(Skipped {
                    item,
                    reason: "不在可导入的设置白名单内".to_string(),
                });
                continue;
            }
            if is_redacted(value) {
                outcome.skipped.push(Skipped {
                    item,
                    reason: "该值在导出时已脱敏，保留本机原值".to_string(),
                });
                continue;
            }
            match apply_setting(key, value) {
                Ok(()) => outcome.imported.settings += 1,
                Err(reason) => outcome.skipped.push(Skipped { item, reason }),
            }
        }
    }

    // ── 账号（只对账，不创建：没有凭据的账号行比不导入更糟）──
    for (index, entry) in section(object, "accounts").into_iter().enumerate() {
        let item = entry_label("accounts", entry, index);
        let id = entry.get("id").and_then(Value::as_str).unwrap_or("").trim();
        if id.is_empty() {
            outcome.skipped.push(Skipped {
                item,
                reason: "账号条目缺少 id".to_string(),
            });
            continue;
        }
        outcome.skipped.push(Skipped {
            item,
            reason: if account_exists(db, id) {
                "账号已存在，未做改动".to_string()
            } else {
                "备份不含凭据，无法创建账号".to_string()
            },
        });
    }

    Ok(outcome)
}

/// 取某一段的条目；缺失 / 不是数组 → 空。非对象的条目也会被交给下游，
/// 由它们各自报「条目不是对象」—— 这样错在第几条第几段在 `skipped` 里看得见。
fn section<'a>(object: &'a Map<String, Value>, key: &str) -> Vec<&'a Value> {
    object
        .get(key)
        .and_then(Value::as_array)
        .map(|items| items.iter().collect())
        .unwrap_or_default()
}

/// `skipped` 里的条目标识：优先用条目自带的名字（id / label / name），
/// 否则退化成下标 —— 目的只是让人能在文档里定位到那一条。
fn entry_label(section_name: &str, entry: &Value, index: usize) -> String {
    for field in ["id", "label", "name"] {
        if let Some(value) = entry.get(field).and_then(Value::as_str) {
            let value = value.trim();
            if !value.is_empty() {
                return format!("{section_name}:{value}");
            }
        }
    }
    format!("{section_name}#{index}")
}

fn is_redacted(value: &Value) -> bool {
    value
        .as_object()
        .and_then(|map| map.get("redacted"))
        .and_then(Value::as_bool)
        == Some(true)
}

fn import_profile(db: &Db, entry: &Value) -> Result<(), String> {
    let object = entry
        .as_object()
        .ok_or_else(|| "条目不是对象".to_string())?;
    let kind = object
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if kind != "local" && kind != "gateway" {
        return Err(format!("kind 只能是 local 或 gateway（实际 \"{kind}\"）"));
    }
    let url = object
        .get("gatewayUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if kind == "gateway" && url.is_empty() {
        return Err("网关形态必须带 gatewayUrl".to_string());
    }
    if url.chars().count() > 2048 {
        return Err("gatewayUrl 过长（上限 2048）".to_string());
    }
    let mut label = object
        .get("label")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if label.is_empty() {
        label = if kind == "local" { "本机" } else { "网关" }.to_string();
    }
    if label.chars().count() > 64 {
        return Err("label 过长（上限 64）".to_string());
    }
    create_profile_if_absent(db, &kind, &label, &url)
}

fn import_server(db: &Db, entry: &Value) -> Result<(), String> {
    let object = entry
        .as_object()
        .ok_or_else(|| "条目不是对象".to_string())?;
    let name = object
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let url = object
        .get("baseUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if url.is_empty() {
        return Err("服务器条目缺少 baseUrl".to_string());
    }
    if url.chars().count() > 2048 {
        return Err("baseUrl 过长（上限 2048）".to_string());
    }
    let mut label = name;
    if label.is_empty() {
        label = "网关".to_string();
    }
    if label.chars().count() > 64 {
        return Err("name 过长（上限 64）".to_string());
    }
    create_profile_if_absent(db, "gateway", &label, &url)
}

/// 幂等的落点：同名同地址已经在了就不再建（**唯一的去重口径**）。
///
/// 为什么键是 `(kind, label, gateway_url)` 而不是 `id`：`id` 是本机随机生成的
/// 内部标识，同一份配置导到两台机器本来就该有不同的 id —— 用 id 判重会让「同一份
/// 文档导入两次」变成两条同地址的档案，用户界面上出现两个一模一样的网关。
fn create_profile_if_absent(
    db: &Db,
    kind: &str,
    label: &str,
    gateway_url: &str,
) -> Result<(), String> {
    if profile_exists(db, kind, label, gateway_url) {
        return Err("同名同地址的档案已存在，未重复创建".to_string());
    }
    let id = new_profile_id();
    let ts = now_ms();
    let inserted = db
        .with(|conn| {
            conn.execute(
                "INSERT INTO profiles
                   (id, kind, label, gateway_url, key_sealed, generation, active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, '', 1, 0, ?5, ?5)",
                params![id, kind, label, gateway_url, ts],
            )
            .is_ok()
        })
        .unwrap_or(false);
    if inserted {
        Ok(())
    } else {
        Err("写入档案失败".to_string())
    }
}

fn profile_exists(db: &Db, kind: &str, label: &str, gateway_url: &str) -> bool {
    db.with(|conn| {
        conn.query_row(
            "SELECT 1 FROM profiles
              WHERE kind = ?1 AND label = ?2 AND gateway_url = ?3 LIMIT 1",
            params![kind, label, gateway_url],
            |_| Ok(()),
        )
        .is_ok()
    })
    .unwrap_or(false)
}

fn account_exists(db: &Db, id: &str) -> bool {
    db.with(|conn| {
        conn.query_row("SELECT 1 FROM accounts WHERE id = ?1 LIMIT 1", params![id], |_| {
            Ok(())
        })
        .is_ok()
    })
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::db::test_temp::TempDb;
    use regex::Regex;

    /// 把一条档案直接写进库（带一份假的 `enc1:` 信封），绕开 crypto ——
    /// 这里要验的是「信封绝不进导出文档」，不该被「测试环境能不能写密钥文件」影响。
    fn seed_profile(db: &Db, id: &str, kind: &str, label: &str, url: &str, sealed: &str) {
        db.with(|conn| {
            conn.execute(
                "INSERT INTO profiles
                   (id, kind, label, gateway_url, key_sealed, generation, active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 1, 0, 1, 1)",
                params![id, kind, label, url, sealed],
            )
            .expect("应能写入测试档案")
        })
        .expect("数据库句柄应可用");
    }

    fn seed_account(db: &Db, id: &str, provider: &str) {
        db.with(|conn| {
            conn.execute(
                "INSERT INTO accounts (id, provider, priority, enabled, added_at, data)
                 VALUES (?1, ?2, 1, 1, 0, ?3)",
                params![id, provider, format!("{{\"id\":\"{id}\"}}")],
            )
            .expect("应能写入测试账号")
        })
        .expect("数据库句柄应可用");
    }

    fn profile_count(db: &Db) -> i64 {
        db.with(|conn| {
            conn.query_row("SELECT COUNT(*) FROM profiles", [], |row| row.get::<_, i64>(0))
                .unwrap_or(0)
        })
        .unwrap_or(0)
    }

    fn payload(profiles: Value, servers: Value, settings: Value, accounts: Value) -> Value {
        json!({
            "format": FORMAT,
            "version": VERSION,
            "createdAt": "2026-12-10T00:00:00Z",
            "profiles": profiles,
            "servers": servers,
            "settings": settings,
            "accounts": accounts,
        })
    }

    /// ① 导出文档里不含任何密钥字段（正则断言）+ 不带 `enc1:` 信封。
    #[test]
    fn export_never_contains_secret_fields() {
        let (db, _guard) = TempDb::open("backup-export-redaction");
        seed_profile(&db, "pf_1", "gateway", "公司网关", "http://10.0.0.2:3065", "enc1:QUJDREVGRw==");
        seed_profile(&db, "pf_2", "local", "本机", "", "");
        seed_account(&db, "acc_1", "workbuddy");

        // 账号投影故意塞满机密字段：导出只挑 id/label/provider，多出来的必须被丢掉
        let accounts = vec![json!({
            "id": "acc_1",
            "name": "小明",
            "provider": "workbuddy",
            "token": "sk-live-should-never-leak",
            "apiKey": "gw-should-never-leak",
            "cookie": "session=should-never-leak",
        })];

        let mut raw = Map::new();
        raw.insert("logRetentionDays".to_string(), json!(30));
        raw.insert("locale".to_string(), json!("zh-CN"));
        // 白名单外的密钥类配置：一个都不许出现
        raw.insert("apiKeys".to_string(), json!(["sk-should-never-leak"]));
        raw.insert("apiKey".to_string(), json!("sk-legacy-should-never-leak"));
        // 白名单内但值里带账号密码：必须脱敏
        raw.insert(
            "updateProxy".to_string(),
            json!("http://user:pass@127.0.0.1:7890"),
        );

        let doc = export(&db, &accounts, &raw).expect("导出应当成功");
        let text = serde_json::to_string(&doc).expect("文档应能序列化");

        // 机密字段名一律不得作为 JSON 键出现（`"名字":` 的形态）
        for name in SECRET_FIELD_NAMES {
            let pattern = format!("\"{}\"\\s*:", regex::escape(name));
            let hit = Regex::new(&pattern).expect("测试正则应当合法");
            assert!(
                !hit.is_match(&text),
                "导出文档里出现了机密字段 {name}：{text}"
            );
        }
        // 值层面的泄露也要挡住
        for needle in [
            "enc1:",
            "sk-live-should-never-leak",
            "sk-should-never-leak",
            "gw-should-never-leak",
            "should-never-leak",
            "user:pass",
        ] {
            assert!(!text.contains(needle), "导出文档里出现了机密值 {needle}：{text}");
        }

        assert_eq!(doc["format"], json!(FORMAT));
        assert_eq!(doc["version"], json!(VERSION));
        // 密钥本体没了，但「有没有配密钥」这个事实要保留
        let profiles = doc["profiles"].as_array().expect("profiles 应是数组");
        assert_eq!(profiles.len(), 2);
        let gateway = profiles
            .iter()
            .find(|item| item["kind"] == json!("gateway"))
            .expect("应导出网关档案");
        assert_eq!(gateway["hasKey"], json!(true), "配了密钥的档案 hasKey 应为 true");
        // servers 是网关档案的投影
        let servers = doc["servers"].as_array().expect("servers 应是数组");
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0]["name"], json!("公司网关"));
        assert_eq!(servers[0]["baseUrl"], json!("http://10.0.0.2:3065"));
        // 账号只有三个字段
        let accounts = doc["accounts"].as_array().expect("accounts 应是数组");
        assert_eq!(accounts.len(), 1);
        assert_eq!(accounts[0]["label"], json!("小明"));
        assert_eq!(accounts[0]["provider"], json!("workbuddy"));
        // 白名单外一个都不导出，白名单内的脱敏保留可用信息
        assert_eq!(doc["settings"]["logRetentionDays"], json!(30));
        assert_eq!(doc["settings"]["locale"], json!("zh-CN"));
        assert!(doc["settings"].get("apiKeys").is_none(), "白名单外的键不得导出");
        assert_eq!(doc["settings"]["updateProxy"]["redacted"], json!(true));
    }

    /// ② 缺 format → 400（`ImportRejected` 由 api 层映射成 400）。
    #[test]
    fn import_rejects_missing_format() {
        let (db, _guard) = TempDb::open("backup-import-no-format");
        let body = json!({
            "version": VERSION,
            "profiles": [],
        });
        let error = import(&db, &body, |_, _| Ok(())).expect_err("缺 format 必须被拒绝");
        assert!(error.0.contains("format"), "错误文案应点明 format：{}", error.0);

        // 版本不符同样拒绝（同一闸门，顺手钉住）
        let wrong_version = json!({ "format": FORMAT, "version": 99 });
        let error = import(&db, &wrong_version, |_, _| Ok(())).expect_err("版本不符必须被拒绝");
        assert!(error.0.contains("version"), "错误文案应点明 version：{}", error.0);
    }

    /// ③ 幂等：同一份文档导入两次，档案数量不变。
    #[test]
    fn import_is_idempotent() {
        let (db, _guard) = TempDb::open("backup-import-idempotent");
        let doc = payload(
            json!([
                { "id": "pf_1", "kind": "gateway", "label": "公司", "gatewayUrl": "http://10.0.0.2:3065" },
                { "id": "pf_2", "kind": "local", "label": "本机", "gatewayUrl": "" }
            ]),
            json!([{ "name": "家里", "baseUrl": "http://192.168.1.9:3065" }]),
            json!({ "locale": "zh-CN" }),
            json!([{ "id": "acc_1", "label": "小明", "provider": "workbuddy" }]),
        );

        let first = import(&db, &doc, |_, _| Ok(())).expect("首次导入应当成功");
        assert_eq!(first.imported.profiles, 2);
        assert_eq!(first.imported.servers, 1);
        assert_eq!(first.imported.settings, 1);
        assert_eq!(first.imported.accounts, 0, "账号只对账、不创建");
        let after_first = profile_count(&db);
        assert_eq!(after_first, 3, "2 条档案 + 1 条服务器");

        let second = import(&db, &doc, |_, _| Ok(())).expect("重复导入不应报错");
        assert_eq!(second.imported.profiles, 0, "第二次不该新建档案");
        assert_eq!(second.imported.servers, 0, "第二次不该新建服务器");
        assert_eq!(profile_count(&db), after_first, "重复导入不得让档案翻倍");
        assert!(
            second
                .skipped
                .iter()
                .any(|skipped| skipped.reason.contains("已存在")),
            "重复条目应作为 skipped 报出来：{:?}",
            second.skipped
        );
    }

    /// ④ 单条坏数据进 skipped，其余照常导入（整体不 500）。
    #[test]
    fn damaged_item_is_skipped_and_rest_succeeds() {
        let (db, _guard) = TempDb::open("backup-import-partial");
        let doc = payload(
            json!([
                { "id": "pf_ok", "kind": "gateway", "label": "好档案", "gatewayUrl": "http://10.0.0.9:3065" },
                { "id": "pf_bad", "kind": "weird", "label": "坏档案", "gatewayUrl": "" },
                "根本不是对象"
            ]),
            json!([
                { "name": "好服务器", "baseUrl": "http://10.0.0.8:3065" },
                { "name": "缺地址", "baseUrl": "" }
            ]),
            json!({ "locale": "zh-CN" }),
            json!([]),
        );

        let outcome = import(&db, &doc, |_, _| Ok(())).expect("单条坏数据不应让整次导入失败");
        assert_eq!(outcome.imported.profiles, 1, "好档案应导入");
        assert_eq!(outcome.imported.servers, 1, "好服务器应导入");
        assert_eq!(outcome.imported.settings, 1);
        assert_eq!(outcome.skipped.len(), 3, "坏档案 + 非对象条目 + 缺地址服务器");
        assert!(
            outcome
                .skipped
                .iter()
                .any(|skipped| skipped.item == "profiles:pf_bad" && skipped.reason.contains("kind")),
            "坏档案应指名道姓进 skipped：{:?}",
            outcome.skipped
        );
        assert_eq!(profile_count(&db), 2, "只是好档案 + 好服务器两行");
    }

    /// ⑤ 脱敏占位不覆盖已有值；写入失败也只进 skipped。
    #[test]
    fn redacted_setting_keeps_local_value() {
        let (db, _guard) = TempDb::open("backup-import-redacted");
        let doc = payload(
            json!([]),
            json!([]),
            json!({
                "locale": { "redacted": true },
                "debugMode": true,
                "apiKeys": ["sk-should-not-apply"],
            }),
            json!([]),
        );

        let mut applied: Vec<(String, Value)> = Vec::new();
        let outcome = import(&db, &doc, |key, value| {
            applied.push((key.to_string(), value.clone()));
            Ok(())
        })
        .expect("导入应当成功");

        assert_eq!(outcome.imported.settings, 1, "只有 debugMode 应被写入");
        assert_eq!(
            applied,
            vec![("debugMode".to_string(), json!(true))],
            "脱敏占位与白名单外的键都不许落到写入路径"
        );
        assert!(
            outcome
                .skipped
                .iter()
                .any(|skipped| skipped.item == "settings:locale"
                    && skipped.reason.contains("保留本机原值")),
            "脱敏键应作为 skipped 报出来：{:?}",
            outcome.skipped
        );
        assert!(
            outcome
                .skipped
                .iter()
                .any(|skipped| skipped.item == "settings:apiKeys"),
            "白名单外的键应被拒绝：{:?}",
            outcome.skipped
        );

        // 写入方报错时同样只进 skipped
        let failing = payload(json!([]), json!([]), json!({ "locale": "en-US" }), json!([]));
        let outcome = import(&db, &failing, |_, _| Err("写配置失败".to_string()))
            .expect("写入失败不应让整次导入失败");
        assert_eq!(outcome.imported.settings, 0);
        assert_eq!(outcome.skipped.len(), 1);
        assert_eq!(outcome.skipped[0].reason, "写配置失败");
    }

    /// ⑥ D12：`profiles.gatewayUrl` / `servers.baseUrl` 里的 userinfo 必须脱敏。
    #[test]
    fn export_redacts_url_credentials_in_profiles_and_servers() {
        let (db, _guard) = TempDb::open("backup-url-redaction");
        seed_profile(
            &db,
            "pf_cred",
            "gateway",
            "带凭据的网关",
            "http://user:pass@10.0.0.2:3065",
            "",
        );
        let doc = export(&db, &[], &Map::new()).expect("导出应当成功");
        let text = serde_json::to_string(&doc).expect("文档应能序列化");

        let profile = &doc["profiles"][0];
        assert_eq!(
            profile["gatewayUrl"]["redacted"],
            json!(true),
            "带凭据的 gatewayUrl 应整条换成占位对象：{text}"
        );
        let servers = doc["servers"].as_array().expect("servers 应是数组");
        assert_eq!(servers.len(), 1, "服务器条目不因脱敏而丢失");
        assert_eq!(servers[0]["baseUrl"]["redacted"], json!(true));
        // 整条替换：userinfo 与主机名都不留
        assert!(!text.contains("user:pass"), "文档里不得出现 URL 凭据：{text}");
        assert!(!text.contains("10.0.0.2"), "脱敏后不得保留主机名：{text}");
    }

    /// ⑦ D13：单行坏档案不得被静默吞掉，必须计数并写进 `warnings`。
    #[test]
    fn damaged_profile_row_is_reported_in_warnings() {
        let (db, _guard) = TempDb::open("backup-bad-row");
        seed_profile(&db, "pf_ok", "local", "本机", "", "");
        // `label` 是 TEXT 列，塞 BLOB 进去照样能落库，但按 String 读会失败 ——
        // 这正是「坏行」在真实库里的一种形态（手改库 / 旧版本写入的类型漂移）。
        db.with(|conn| {
            conn.execute(
                "INSERT INTO profiles
                   (id, kind, label, gateway_url, key_sealed, generation, active, created_at, updated_at)
                 VALUES (?1, 'gateway', ?2, 'http://10.0.0.3:3065', '', 1, 0, 2, 2)",
                params!["pf_bad", vec![0_u8, 1_u8]],
            )
            .expect("应能写入坏行")
        })
        .expect("数据库句柄应可用");

        let doc = export(&db, &[], &Map::new()).expect("坏行不应让整份导出失败");
        let profiles = doc["profiles"].as_array().expect("profiles 应是数组");
        assert_eq!(profiles.len(), 1, "好档案照常导出，坏行被略去");
        assert_eq!(profiles[0]["id"], json!("pf_ok"));
        let warnings = doc["warnings"].as_array().expect("warnings 应是数组");
        assert!(
            warnings.iter().any(|warning| warning
                .as_str()
                .is_some_and(|text| text.contains("1 条档案读取失败"))),
            "坏行应计数进 warnings：{warnings:?}"
        );
    }
}
