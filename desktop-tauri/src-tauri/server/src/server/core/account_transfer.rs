//! 账号导入 / 导出（对照 src/workbuddy-account-transfer.mjs）。
//!
//! 这里是**纯逻辑模块**：不碰磁盘、不持状态，读盘/落盘/号段分配全部由 store 提供
//! （`AccountStore` 的 load_locked / save_locked / with_lock）。
//!
//! 导出形态刻意保留 accessToken / refreshToken：换机器后靠它们直接沿用登录态，
//! 不必再走一遍登录流程。反之 rateLimits 是本机的运行时限额标记、下划线开头的是
//! 内部字段，换机器都没有意义，一律不导出。
//!
//! ── 导入的隔离规则（多提供商）────────────────────────────────
//!   1. **匹配必须同 provider**：identity 为「provider + 业务身份」（WorkBuddy
//!      uid / CatPaw uid|loginName / raccoon、AutoClaw userId / Qoder 地区+userId /
//!      Cline account / 自定义家 apiKey）。跨家绝不合并，也绝不改写他人
//!      provider —— 各家的 id 与 uid 空间互相独立，只按 uid 匹配会把别家记录
//!      整条覆写（连凭证一起丢）。
//!   2. 导入文件**显式**写了 provider 时原样沿用：注册表未知的 id（尚未安装的
//!      插件 / 自定义源 wasm / Magpie 脚本插件声明的 provider）不拒绝，按该 id
//!      落库并归入「未显示的账号（未安装插件）」，装好对应插件后自动恢复显示；
//!      `custom-` 前缀的自定义提供商仍要求定义真实存在（见下）；缺 provider
//!      （旧导出文件）按 WorkBuddy 兼容，不继承命中记录的 provider。
//!   3. **id 与业务身份在本机一一对应**：更新按身份命中后保留本机 id（导出文件里
//!      的 id 只是新增时的取名建议，本机可能因全局冲突改过名）；新增时若 id 已被
//!      同 provider 的另一身份占用则该条失败（不覆盖、不静默改名），被别家
//!      占用则视为全局 id 冲突，分配真正唯一的新 id。
//!   4. **priority 与 addedAt 一律取本机值**：本机的转发顺序由本机决定，回灌一份
//!      导出文件不该把别人的顺序搬过来。新账号的优先级排在**全局队列末尾**
//!      （优先级唯一性的作用域是全部账号共用的一条队列，与添加路径的
//!      `next_free_priority` 同口径；满号段明确失败，不回落默认值造成冲突）。
//!   5. **桌面端实时登录态**（`desktop: true` 或各家的固定桌面 id）不导入：它的
//!      凭证按设计不落账号文件，通用导入若凭空建一条「有身份无凭证」的账号只会
//!      得到 401。这类记录计 skipped 并说明改走已有的 importDesktop 入口。
//!
//! ── 自定义提供商（`custom-` 前缀）───────────────────────────
//! 定义与账号是**两层数据**：账号的 `provider` 字段指向提供商定义（外键）。
//! v2 起导出文件多一段 `customProviders`（提供商定义，不含凭证 —— apiKey 在
//! 账号记录里），导入时**先合并定义、再导账号**，外键才不悬空。自定义账号
//! 的凭证是 apiKey（可空，与添加路径同口径）、身份是 apiKey（缺则账号 id）；
//! 文件里有定义但本机合并后仍不存在的（理论上只有「文件被手改删了定义」），
//! 对应账号逐条失败并说明原因。
//!
//! 单条坏数据只记一条 failed / skipped 并继续，不让一条脏数据毁掉整批导入。
//! 返回 `{ total, added, updated, skipped, failed, errors, customProviders }`。
//!
//! 子模块：identity.rs 身份判定与 id 分配；normalize.rs 字段归一。

mod export;
mod identity;
mod normalize;

pub use export::{export_account_files, ExportSelection, ACCOUNT_FILE_FORMAT};
pub(crate) use identity::resolve_provider;

use serde_json::{json, Map, Value};

use crate::server::core::account_store::state::StoredAccount;
use crate::server::core::account_store::store::{AccountStore, AccountStoreError};
use crate::server::core::account_store::MAX_TOKEN_LENGTH;
use crate::server::core::providers::kind_id;
use crate::server::core::providers::ProviderKind;

use identity::{
    allocate_priority, allocate_unique_id, identity_of_item,
    is_desktop_item, is_reserved_desktop_id, CREDENTIAL_KEYS,
};
use normalize::normalize_imported;

/// 导出文件格式版本（导入端据此兼容后续格式变化）。
///
/// v2：新增 `customProviders` 段（自定义提供商定义）。v1 文件没有这一段，
/// 导入端按「没有定义可合并」处理 —— 自定义账号在 v1 文件里本就导不回，
/// 不存在兼容负担。
pub const EXPORT_VERSION: i64 = 2;

/// 单条导入的处理结果
enum ImportOutcome {
    Updated(String),
    Added(String),
    Skipped(String),
}

/// 导入统计。
///
/// 跳过（桌面端引用等）与失败（坏数据）分开记：结果里的 `failed` 只数真正的
/// 失败，`errors` 先列失败、再列跳过（跳过项带 `skipped: true` 标记），
/// 于是前端「失败明细」不会把跳过原因当成失败展示。
#[derive(Default)]
struct ImportStats {
    added: usize,
    updated: usize,
    skipped: usize,
    failures: Vec<Value>,
    skipped_items: Vec<Value>,
    imported_ids: Vec<String>,
}

fn export_tokens(record: &StoredAccount) -> (String, String) {
    if let Some(secret) = record.get("pluginSecret").and_then(Value::as_object) {
        let access = crate::server::core::account_store::raccoon_accounts::first_non_empty(
            secret,
            &["accessToken", "access_token", "token", "access", "session", "oauth_access_token"],
        );
        let refresh_keys: &[&str] = if record.provider() == "copilot-subscription" {
            &["refreshToken", "refresh_token"]
        } else {
            &["refreshToken", "refresh_token", "refresh"]
        };
        let refresh = crate::server::core::account_store::raccoon_accounts::first_non_empty(
            secret,
            refresh_keys,
        );
        (access, refresh)
    } else {
        (record.access_token(), record.refresh_token())
    }
}

/// 单条账号记录 → 导出形态：原样输出全部业务字段，剔除 rateLimits（本机运行时
/// 限额标记）与下划线内部字段。
fn to_export_record(record: &StoredAccount) -> Value {
    let mut cleaned;
    let record = if record.provider() == crate::server::core::account_store::RACCOON_PROVIDER_ID {
        cleaned = record.clone();
        crate::server::core::account_store::raccoon_accounts::sanitize_record(&mut cleaned);
        &cleaned
    } else {
        record
    };
    let mut item = Map::new();
    for (key, value) in record.fields() {
        if key.starts_with('_') || key == "rateLimits" {
            continue;
        }
        // `value === undefined ? null : value`：JSON 里不存在 undefined，
        // 因此这里只需原样搬运（缺键就是缺键）
        item.insert(key.clone(), value.clone());
    }
    // 统一形状：token 与代理即使缺失也显式给出，方便导入端与用户核对；
    // 插件账号以 pluginSecret 为权威副本，避免顶层仍输出空串或陈旧镜像。
    let (access_token, refresh_token) = export_tokens(record);
    item.insert("accessToken".to_string(), Value::String(access_token));
    item.insert("refreshToken".to_string(), Value::String(refresh_token));
    item.insert("proxy".to_string(), record.proxy());
    // provider 是匹配身份的一部分：显式写出，且以记录的实际归属为准
    // （字段缺失的历史记录按 provider() 的兜底口径写出 WorkBuddy）
    item.insert("provider".to_string(), Value::String(record.provider()));
    Value::Object(item)
}

/// 导出全部账号（换机器后导入继续用），并附上自定义提供商的定义。
///
/// 定义在账号锁**外**读取：`custom_providers::list()` 走 config 自己的锁，
/// 两把锁绝不嵌套（与导入端「先并定义、后进账号锁」同一纪律）。
/// 定义不含任何凭证 —— apiKey 是账号的属性，已随账号记录导出。
pub fn export_accounts(store: &AccountStore) -> Value {
    let (accounts, providers) = store.with_lock(|guard| {
        let state = store.load_locked(guard);
        let mut providers = std::collections::HashSet::new();
        let accounts = state
            .accounts
            .iter()
            .map(|record| {
                providers.insert(record.provider());
                to_export_record(record)
            })
            .collect::<Vec<_>>();
        (accounts, providers)
    });
    let mut payload = json!({
        "version": EXPORT_VERSION,
        "exportedAt": crate::server::logging::now_ms(),
        "customProviders": crate::server::core::custom_providers::list(),
        "accounts": accounts,
    });
    if let Some(identities) =
        crate::server::core::plugin_host::script::identities::export_for_providers(&providers)
    {
        payload["scriptPluginIdentities"] = identities;
    }
    payload
}

/// 把 `from` 提供商下的全部账号重映射到 `to`（已安装插件声明的 provider id）。
///
/// 用于「关联恢复」：备份从装有插件的机器导来，目标机器未安装对应插件时账号
/// 落在旧 id 下成为隐藏账号；用户装好插件（或本来就装了同源插件，只是 provider
/// 声明名不同，如 `phanthycode-plugin` 与 `phanthy`）后，通过
/// `POST /api/plugins/provider-alias` 把账号归属改到已安装插件的 provider id。
///
/// - 只改 `provider` 与 `updatedAt`，凭证、身份字段、优先级、id 一概不动；
/// - 目标 provider 下已有同 `id` 或同业务身份的账号时**整批拒绝**（不合并、不覆盖、
///   不静默去重），避免把两个账号合成一个或覆盖凭证；
/// - 调用方负责校验 `to` 确实由某个已安装插件提供（见 `api::plugins`）。
pub fn remap_provider_accounts(
    store: &AccountStore,
    from: &str,
    to: &str,
) -> Result<Value, String> {
    let from = from.trim();
    let to = to.trim();
    if from.is_empty() || to.is_empty() {
        return Err("缺少源提供商 id 或目标提供商 id".to_string());
    }
    if from == to {
        return Err("源与目标提供商相同，无需绑定别名".to_string());
    }
    store.with_lock(|guard| -> Result<Value, String> {
        let mut state = store.load_locked(guard);
        let indices: Vec<usize> = state
            .accounts
            .iter()
            .enumerate()
            .filter(|(_, record)| record.provider() == from)
            .map(|(index, _)| index)
            .collect();
        if indices.is_empty() {
            return Err(format!("账号库中没有等待恢复的「{from}」提供商账号"));
        }
        let targets: Vec<StoredAccount> = state
            .accounts
            .iter()
            .filter(|record| record.provider() == to)
            .cloned()
            .collect();
        for &index in &indices {
            let source = &state.accounts[index];
            if let Some(existing) = targets.iter().find(|existing| {
                existing.id() == source.id()
                    || crate::server::core::account_store::account_identity::same(
                        to,
                        existing.fields(),
                        source.fields(),
                    )
            }) {
                return Err(format!(
                    "目标提供商「{to}」已有同身份账号「{}」，未执行重映射（请先处理重复账号）",
                    existing.id()
                ));
            }
        }
        let now = crate::server::logging::now_ms();
        let mut moved_ids = Vec::with_capacity(indices.len());
        for index in &indices {
            let record = &mut state.accounts[*index];
            record.set_provider(to);
            record.set("updatedAt", Value::from(now));
            moved_ids.push(record.id().to_string());
        }
        store
            .save_locked(&state, guard)
            .map_err(|error| error.message)?;
        Ok(json!({
            "from": from,
            "to": to,
            "provider": to,
            "moved": moved_ids.len(),
            "accounts": moved_ids,
            "updatedAt": now,
        }))
    })
}

/// 导入账号（导出文件的回流），merge 语义见文件头。
///
/// 返回 `{ total, added, updated, skipped, failed, errors, customProviders }`。
pub fn import_accounts(store: &AccountStore, payload: &Value) -> Result<Value, AccountStoreError> {
    let Some(root) = payload.as_object() else {
        return Err(AccountStoreError::new("导入内容必须是 JSON 对象", 400));
    };
    let Some(items) = root.get("accounts").and_then(Value::as_array) else {
        return Err(AccountStoreError::new("缺少 accounts 数组", 400));
    };
    if items.is_empty() {
        return Err(AccountStoreError::new("accounts 为空，没有可导入的账号", 400));
    }

    // 定义段的逐条警告（坏条目跳过不毁整批），最后并进 errors 给前端展示
    let mut definition_warnings: Vec<Value> = Vec::new();
    // ── 自定义提供商定义先于账号合并 ──
    // 账号记录的 provider 字段指向这些定义（外键）；且合并动作只写 config、
    // 不碰账号锁 —— 放在 with_lock 之前，两把锁绝不嵌套。带了这个键但不是
    // 数组按整体 400（显式性：坏形状不该被静默吞掉）。
    let (providers_added, providers_updated) = match root.get("customProviders") {
        Some(Value::Array(definitions)) => {
            let report = crate::server::core::custom_providers::transfer::merge_imported(
                definitions,
            )
            .map_err(|message| AccountStoreError::new(message, 500))?;
            definition_warnings.extend(report.warnings.into_iter().map(|warning| {
                json!({
                    "id": warning.id,
                    "message": warning.message,
                    "customProvider": true,
                })
            }));
            (report.added, report.updated)
        }
        Some(_) => {
            return Err(AccountStoreError::new("customProviders 必须是数组", 400));
        }
        None => (0, 0),
    };

    // 脚本插件跨机身份映射同样在账号锁外预处理：同包已装则重映射到本机当前 ID，
    // 未装则无冲突预登记，确保导入后可直接通过「补全缺失的插件」一键恢复。
    let script_provider_remap = match root.get("scriptPluginIdentities") {
        Some(identities) => {
            let imported_providers: std::collections::HashSet<String> = items
                .iter()
                .filter_map(|item| item.get("provider").and_then(Value::as_str))
                .map(str::trim)
                .filter(|provider| !provider.is_empty())
                .map(str::to_string)
                .collect();
            crate::server::core::plugin_host::script::identities::prepare_import(
                identities,
                &imported_providers,
            )
            .map_err(|message| AccountStoreError::new(message, 400))?
        }
        None => std::collections::HashMap::new(),
    };

    let (result, catpaw_invalidations) = store.with_lock(|guard| {
        let mut state = store.load_locked(guard);
        let mut stats = ImportStats::default();
        let mut taken_ids: Vec<String> = state
            .accounts
            .iter()
            .map(|item| item.id().to_string())
            .collect();
        // 需要作废会话的 CatPaw 账号（锁内只收集，落盘并释放锁后再调用注册表）
        let mut catpaw_invalidations: Vec<String> = Vec::new();

        for item in items {
            let remapped;
            let item_ref = if !script_provider_remap.is_empty() {
                if let Some(target) = item
                    .get("provider")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .and_then(|provider| script_provider_remap.get(provider))
                {
                    let mut cloned = item.clone();
                    if let Some(object) = cloned.as_object_mut() {
                        object.insert("provider".to_string(), Value::String(target.clone()));
                    }
                    remapped = cloned;
                    &remapped
                } else {
                    item
                }
            } else {
                item
            };
            let outcome = import_one_item(
                &mut state,
                item_ref,
                &mut taken_ids,
                &mut catpaw_invalidations,
            );
            match outcome {
                Ok(ImportOutcome::Updated(id)) => {
                    stats.updated += 1;
                    stats.imported_ids.push(id);
                }
                Ok(ImportOutcome::Added(id)) => {
                    stats.added += 1;
                    stats.imported_ids.push(id);
                }
                Ok(ImportOutcome::Skipped(reason)) => {
                    let id = error_id_of(item);
                    stats.skipped += 1;
                    stats
                        .skipped_items
                        .push(json!({ "id": id, "message": reason, "skipped": true }));
                }
                Err(message) => {
                    let id = error_id_of(item);
                    stats.failures.push(json!({ "id": id, "message": message }));
                }
            }
        }

        crate::server::core::account_store::codearts_accounts::migrate_limiters(&mut state.accounts);
        crate::server::core::account_store::raccoon_accounts::clean_dirty_refresh_tokens(&mut state.accounts);
        store.save_locked(&state, guard)?;
        let failed = stats.failures.len();
        // errors 顺序：失败 → 跳过 → 定义警告（跳过项带 skipped 标记、定义警告带
        // customProvider 标记，前端可区分展示）
        let mut errors = stats.failures.clone();
        errors.extend(stats.skipped_items.iter().cloned());
        errors.extend(definition_warnings.iter().cloned());
        // 级别按**结果**给，不靠文案推断：`失败 {failed} 条` 是无条件拼接的，
        // 于是「失败 0 条」这种完全成功的导入也含「失败」二字，会被
        // infer_level 判成 error —— 面板导航徽标只统计 error，等于每导入一次
        // 就亮红标。（与 scheduled_tasks.rs 的凭证维护汇总同一处理。）
        crate::server::logging::log_with_level(
            "[Accounts]",
            &format!(
                "📥 账号导入完成: 共 {} 条，新增 {} 个，更新 {} 个，跳过 {} 条，失败 {failed} 条\
                 （自定义提供商定义：新增 {} 家、更新 {} 家）",
                items.len(),
                stats.added,
                stats.updated,
                stats.skipped,
                providers_added,
                providers_updated,
            ),
            if failed > 0 { "error" } else { "info" },
        );
        let result = json!({
            "total": items.len(),
            "added": stats.added,
            "updated": stats.updated,
            "skipped": stats.skipped,
            "failed": failed,
            "errors": errors,
            "importedIds": stats.imported_ids,
            "customProviders": {
                "added": providers_added,
                "updated": providers_updated,
            },
        });
        Ok::<_, AccountStoreError>((result, catpaw_invalidations))
    })?;

    // 落盘已完成、账号锁已释放：再作废 CatPaw 会话映射（两把锁不嵌套，
    // 与 store_crud 的 remove_account / update_account 同一纪律）
    for id in catpaw_invalidations {
        store.invalidate_catpaw_sessions(&id, kind_id(ProviderKind::CatPaw));
    }
    Ok(result)
}

/// 失败条目回显用的标识：优先 id，其次 uid / userId
fn error_id_of(item: &Value) -> String {
    let text = |key: &str| {
        item.get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string()
    };
    for key in ["id", "uid", "userId", "loginName"] {
        let value = text(key);
        if !value.is_empty() {
            return value;
        }
    }
    String::new()
}

/// 处理单条导入记录。
///
/// 返回 `Ok(Updated/Added/Skipped)` 或 `Err(原因)`（该条失败，批次继续）。
fn import_one_item(
    state: &mut crate::server::core::account_store::state::AccountState,
    item: &Value,
    taken_ids: &mut Vec<String>,
    catpaw_invalidations: &mut Vec<String>,
) -> Result<ImportOutcome, String> {
    let Some(object) = item.as_object() else {
        return Err("账号记录必须是 JSON 对象".to_string());
    };
    let item_id = object
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if item_id.is_empty() {
        return Err("缺少 id".to_string());
    }

    // ── 桌面端实时登录态的引用：不导入（见文件头第 5 条）──
    // 这道判定放在 provider 校验之前：桌面引用本来就不是可迁移账号，
    // 无论它的 provider 写的是什么，都按「跳过」而不是「失败」处理。
    if is_desktop_item(object) || is_reserved_desktop_id(&item_id) {
        return Ok(ImportOutcome::Skipped(
            "桌面端实时登录态账号不随导出文件迁移（凭证在本机客户端存储，不落账号文件）；\
             请在目标机器用「导入桌面端登录态」重新读取"
                .to_string(),
        ));
    }

    // ── provider 解析：返回声明值（未知 id 保留为待补全插件；自定义家下面再校验存在性）──
    let provider = resolve_provider(object)?;

    // 自定义提供商的**存在性**校验（注册表不认识它，校验只能在这里做）：
    // 定义段的合并在进账号循环之前已完成，文件里带定义的到这里必然存在；
    // 仍找不到 = 文件没有该定义、本机也没建过 —— 账号收进来就是个孤儿
    // （界面挂着、转发必然失败），明确失败比静默埋雷好。
    if provider.starts_with(crate::server::core::custom_providers::ID_PREFIX)
        && crate::server::core::custom_providers::get(&provider).is_none()
    {
        return Err(format!(
            "自定义提供商「{provider}」不存在：导出文件里没有它的定义，本机也没有创建过"
        ));
    }

    // ── 凭证：至少要有一个可用的凭证字段（只有引用字段的记录不构成可迁移账号）──
    //
    // ── 为什么不能只认 accessToken / refreshToken ─────────────────
    // 各家的凭证键不同：自定义账号是 `apiKey`（且可空 —— 与添加路径同口径，
    // 部分上游不需要 key）、OfficeAce 是 `modelAppKey` + `modelAppSecret` 那一对、
    // ZCode 还带 `jwt`、Command Code 把 key 落在 `accessToken`。旧实现只认
    // 前两个键，于是 OfficeAce 的账号**导得出去、导不回来**（每条都报
    // 「缺少 accessToken 与 refreshToken」）—— 每加一家就要回来补一次，正是
    // 这套逻辑要根治的维护负担。
    //
    // 现在按「记录里有没有**任何**一个已知凭证键」判：判据来自同一张表
    // （`CREDENTIAL_KEYS`），新增一家时只要凭证落在这几个键上就不用改这里。
    let is_custom_provider =
        provider.starts_with(crate::server::core::custom_providers::ID_PREFIX);
    let access_token = object
        .get("accessToken")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let refresh_token = object
        .get("refreshToken")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let plugin_secret = object.get("pluginSecret").filter(|value| !value.is_null());
    let has_any_credential = plugin_secret.is_some()
        || CREDENTIAL_KEYS.iter().any(|key| {
            object
                .get(*key)
                .and_then(Value::as_str)
                .is_some_and(|value| !value.trim().is_empty())
        });
    // 自定义账号的 apiKey 可空（`noAuth` 形态），不强制要求凭证
    if !is_custom_provider && !has_any_credential {
        return Err("缺少凭证（accessToken / refreshToken / apiKey / modelAppKey 等均为空）"
            .to_string());
    }
    if access_token.chars().count() > MAX_TOKEN_LENGTH
        || refresh_token.chars().count() > MAX_TOKEN_LENGTH
    {
        return Err("token 过长".to_string());
    }

    // ── 身份：provider + 业务身份（四家字段不同，见 identity.rs）──
    identity_of_item(&provider, object)?;

    // 本机 id 撞上桌面端实时登录态时跳过：固定桌面 id 不可被普通导入记录顶替
    // （它的凭证在客户端存储，改写只会把实时登录态变成一份过期副本）
    if state
        .accounts
        .iter()
        .any(|record| record.id() == item_id && is_desktop_item(record.fields()))
    {
        return Ok(ImportOutcome::Skipped(format!(
            "账号 id「{item_id}」在本机是桌面端实时登录态（凭证在客户端存储），\
             通用导入不改写它；如需刷新请在目标机器用「导入桌面端登录态」"
        )));
    }

    // 同 provider 内业务身份匹配（带 provider 作用域：跨家同 uid 不会相遇）。
    // 桌面端记录不参与匹配：它与普通账号可以是同一个人的两份记录，
    // 拿它当合并目标就会把「实时登录态」改写掉。
    let matched = state.accounts.iter().position(|record| {
        !is_desktop_item(record.fields())
            && record.provider() == provider
            && crate::server::core::account_store::account_identity::same(&provider, record.fields(), object)
    }).or_else(|| state.accounts.iter().position(|record| {
        !is_desktop_item(record.fields())
            && record.provider() == provider
            && record.id() == item_id
            && !crate::server::core::account_store::account_identity::conflicts(&provider, record.fields(), object)
    }));
    if let Some(index) = matched {
        // 同 provider 内「id ↔ 业务身份」必须一致：导入 id 若已指向本 provider 的
        // 另一条身份，说明导出文件与本地状态自相矛盾 —— 该条失败，不覆盖也不改名
        if state.accounts[index].id() != item_id {
            let points_elsewhere = state.accounts.iter().any(|record| {
                record.id() == item_id
                    && record.provider() == provider
                    && crate::server::core::account_store::account_identity::conflicts(&provider, record.fields(), object)
            });
            if points_elsewhere {
                return Err("导入的账号 ID 在本提供商内指向另一条业务身份，未覆盖原账号".to_string());
            }
        }
        // 同 provider + 同业务身份 → 合并到本机记录，**保留本机 id**：
        // 导出文件里的 id 只是新增时的取名建议（本机可能因全局冲突改过名），
        // 按它去改写本机 id 会破坏「id 全局唯一」与重导的幂等性。
        let before = state.accounts[index].clone();
        let normalized = normalize_imported(object, &provider, Some(&before))?;
        {
            let target = state.accounts[index].fields_mut();
            for (key, value) in normalized {
                target.insert(key, value);
            }
        }
        // 非 WorkBuddy 记录不该带腾讯端点字段：旧版导入曾把它们注入别家记录。
        // 判据只问「是不是 WorkBuddy 系」，**不枚举别家** —— 新增一家 provider
        // 时不需要回来加一行（这正是旧实现最费维护的地方）。
        if !crate::server::core::providers::workbuddy::is_workbuddy_family(&provider) {
            for key in ["edition", "prefixPath", "endpoint", "platform"] {
                state.accounts[index].remove(key);
            }
        }
        state.accounts[index].set("updatedAt", Value::from(crate::server::logging::now_ms()));
        if provider == kind_id(ProviderKind::CatPaw) {
            // 凭证被更新：该账号的 CatPaw 会话映射必须在锁外作废
            catpaw_invalidations.push(state.accounts[index].id().to_string());
        }
        return Ok(ImportOutcome::Updated(state.accounts[index].id().to_string()));
    }

    // ── 新增 ──
    // 走到这里说明本 provider 没有同身份的普通账号：若该 id 仍被本 provider 的
    // 别的身份占用，就是导出文件自相矛盾 —— 失败而不是覆盖，也不静默改名
    if let Some(existing) = state.accounts.iter().find(|record| record.id() == item_id) {
        if existing.provider() == provider {
            return Err("导入的账号 ID 在本提供商内已属于另一条业务身份，未覆盖原账号".to_string());
        }
    }
    // 本机 id 空间是**全局**的（四家共用一份列表）：导入原值被别家记录占用时，
    // 分配一个真正唯一的 id（绝不覆盖他人，也不回落成同样可能冲突的派生值）
    let taken: std::collections::HashSet<String> = taken_ids.iter().cloned().collect();
    let Some(new_id) = allocate_unique_id(&item_id, &taken) else {
        return Err("导入账号 ID 冲突，无法分配独立 ID，未覆盖原账号".to_string());
    };

    let normalized = normalize_imported(object, &provider, None)?;
    let now = crate::server::logging::now_ms();
    let mut record = Map::new();
    record.insert("id".to_string(), Value::String(new_id.clone()));
    // provider 与身份字段（uid / loginName / userId）已由 normalize 保留
    for (key, value) in normalized {
        record.insert(key, value);
    }
    // priority 排在**全局队列末尾**：优先级唯一性的作用域是全部账号共用的一条
    // 队列（见 `priority.rs` 模块头），号段计算必须把所有账号都传进来 ——
    // 只取同 provider 的优先级会算出与别家冲突的值（转发顺序悄悄串号）。
    // 满号段明确失败（不冲突不覆盖，也不回落默认值）
    let used: Vec<i64> = state.accounts.iter().map(StoredAccount::priority).collect();
    let Some(priority) = allocate_priority(&used) else {
        return Err("优先级号段（0-9999）已用满，无法为新账号分配优先级".to_string());
    };
    record.insert("priority".to_string(), Value::from(priority));
    record.insert("addedAt".to_string(), Value::from(now));
    record.insert("updatedAt".to_string(), Value::from(now));
    // 导入的普通账号没有桌面端标记：避免被当成本机实时登录态
    record.remove("desktop");
    let mut saved = StoredAccount::from_map(record);
    if saved.name().is_empty() {
        let fallback = {
            let nickname = saved.nickname();
            if nickname.is_empty() {
                format!("账号 {}", state.accounts.len() + 1)
            } else {
                nickname
            }
        };
        saved.set("name", Value::String(fallback));
    }
    state.accounts.push(saved);
    // id 记入占用集合：同批后续记录不会分到同一个 id
    taken_ids.push(new_id.clone());
    Ok(ImportOutcome::Added(new_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn test_store(name: &str) -> (AccountStore, crate::server::db::test_temp::TempDb) {
        let (db, guard) = crate::server::db::test_temp::TempDb::open(name);
        crate::server::config::init(Some(db.clone()));
        (AccountStore::with_db(Some(db)), guard)
    }

    fn exported_account<'a>(payload: &'a Value, id: &str) -> Option<&'a Value> {
        payload["accounts"]
            .as_array()?
            .iter()
            .find(|item| item["id"].as_str() == Some(id))
    }

    /// 未安装插件声明的 provider id 导入成功、可导出、往返幂等，并且被
    /// 「未显示的账号」按 `not_installed` 统计。
    #[test]
    fn unknown_plugin_provider_import_export_roundtrip_and_hidden_not_installed() {
        crate::test_support::isolated(
            concat!(
                module_path!(),
                "::unknown_plugin_provider_import_export_roundtrip_and_hidden_not_installed"
            ),
            || {
                let (store, _guard) = test_store("import-unknown-provider");
                let payload = json!({
                    "accounts": [
                        {
                            "id": "phanthy-1",
                            "provider": "phanthycode-plugin",
                            "name": "Phanthy",
                            "uid": "u-1",
                            "accessToken": "tok-1",
                            "refreshToken": "ref-1"
                        },
                        {
                            "id": "phanthy-2",
                            "provider": "phanthy",
                            "name": "Phanthy Work",
                            "uid": "u-2",
                            "pluginSecret": { "refreshToken": "secret-ref-2" },
                            "pluginPublic": { "label": "PhanthyWork" }
                        }
                    ]
                });
                let result = import_accounts(&store, &payload).expect("导入不应因未知 provider 失败");
                assert_eq!(result["failed"], 0, "errors={}", result["errors"]);
                assert_eq!(result["added"], 2);
                assert_eq!(result["updated"], 0);

                // 落库并保留原 provider，不混进 WorkBuddy
                let exported = export_accounts(&store);
                let first = exported_account(&exported, "phanthy-1").expect("应能导出");
                assert_eq!(first["provider"], json!("phanthycode-plugin"));
                assert_eq!(first["accessToken"], json!("tok-1"));
                let second = exported_account(&exported, "phanthy-2").expect("应能导出");
                assert_eq!(second["provider"], json!("phanthy"));

                // hidden 统计：两个未知 provider 都是 not_installed
                let summary = store.plugin_account_summary();
                assert_eq!(summary["counts"]["phanthycode-plugin"], 1);
                assert_eq!(summary["counts"]["phanthy"], 1);
                assert_eq!(summary["hidden"]["total"], 2);
                assert_eq!(summary["hidden"]["byProvider"]["phanthycode-plugin"], 1);
                assert_eq!(summary["hidden"]["byProvider"]["phanthy"], 1);
                let providers = summary["hidden"]["providers"].as_array().expect("providers 数组");
                let old = providers
                    .iter()
                    .find(|row| row["id"] == "phanthycode-plugin")
                    .expect("旧别名应在 hidden 列表");
                assert_eq!(old["reason"], "not_installed");
                assert_eq!(old["count"], 1);
                let target = providers
                    .iter()
                    .find(|row| row["id"] == "phanthy")
                    .expect("未安装插件 provider 应在 hidden 列表");
                assert_eq!(target["reason"], "not_installed");

                // 导出再导入到空库：新增；同一份再导一次：按身份更新，不重复
                let (store2, _guard2) = test_store("import-unknown-provider-2");
                let first_import = import_accounts(&store2, &exported).expect("往返导入应成功");
                assert_eq!(first_import["failed"], 0, "errors={}", first_import["errors"]);
                assert_eq!(first_import["added"], 2);
                let second_import = import_accounts(&store2, &exported).expect("重复导入应成功");
                assert_eq!(second_import["failed"], 0, "errors={}", second_import["errors"]);
                assert_eq!(second_import["added"], 0);
                assert_eq!(second_import["updated"], 2);
                let reexported = export_accounts(&store2);
                assert_eq!(exported_account(&reexported, "phanthy-1").unwrap()["provider"], json!("phanthycode-plugin"));
            },
        );
    }

    /// 别名绑定：把旧 provider 下的隐藏账号重映射到已安装插件的 provider id；
    /// 目标下已有同身份账号时整批拒绝且不改动任何账号。
    #[test]
    fn remap_provider_accounts_moves_accounts_and_rejects_identity_conflict() {
        crate::test_support::isolated(
            concat!(
                module_path!(),
                "::remap_provider_accounts_moves_accounts_and_rejects_identity_conflict"
            ),
            || {
                let (store, _guard) = test_store("provider-alias-remap");
                let payload = json!({
                    "accounts": [
                        { "id": "old-1", "provider": "phanthycode-plugin", "uid": "u-1", "accessToken": "tok-a", "name": "A" },
                        { "id": "old-2", "provider": "phanthycode-plugin", "uid": "u-2", "accessToken": "tok-b", "name": "B" },
                        { "id": "new-1", "provider": "phanthy", "uid": "u-9", "accessToken": "tok-c", "name": "C" }
                    ]
                });
                let imported = import_accounts(&store, &payload).expect("导入应成功");
                assert_eq!(imported["added"], 3, "errors={}", imported["errors"]);

                let result = remap_provider_accounts(&store, "phanthycode-plugin", "phanthy")
                    .expect("无冲突时应允许重映射");
                assert_eq!(result["moved"], 2);
                assert_eq!(result["from"], json!("phanthycode-plugin"));
                assert_eq!(result["provider"], json!("phanthy"));
                let moved = result["accounts"].as_array().expect("账号 id 数组");
                assert!(moved.iter().any(|id| id == "old-1"));
                assert!(moved.iter().any(|id| id == "old-2"));

                let exported = export_accounts(&store);
                for (id, token) in [("old-1", "tok-a"), ("old-2", "tok-b")] {
                    let record = exported_account(&exported, id).expect("账号仍在");
                    assert_eq!(record["provider"], json!("phanthy"), "归属应改为目标 provider");
                    assert_eq!(record["accessToken"], json!(token), "凭证不得改动");
                }
                let summary = store.plugin_account_summary();
                assert!(summary["hidden"]["byProvider"].get("phanthycode-plugin").is_none());
                assert_eq!(summary["hidden"]["byProvider"]["phanthy"], 3);

                // 再次重映射：源下已无账号 → 明确报错
                assert!(remap_provider_accounts(&store, "phanthycode-plugin", "phanthy").is_err());
                // 同源同目标 → 报错
                assert!(remap_provider_accounts(&store, "phanthy", "phanthy").is_err());

                // 冲突：目标 provider 下已有同业务身份账号（同 uid）
                let (conflict_store, _guard2) = test_store("provider-alias-conflict");
                let conflict_payload = json!({
                    "accounts": [
                        { "id": "dup-old", "provider": "phanthycode-plugin", "uid": "same-u", "accessToken": "tok-old" },
                        { "id": "dup-new", "provider": "phanthy", "uid": "same-u", "accessToken": "tok-new" }
                    ]
                });
                assert_eq!(
                    import_accounts(&conflict_store, &conflict_payload).unwrap()["added"],
                    2
                );
                let error = remap_provider_accounts(&conflict_store, "phanthycode-plugin", "phanthy")
                    .expect_err("同身份冲突必须拒绝");
                assert!(error.contains("同身份"), "错误应说明冲突：{error}");
                let unchanged = export_accounts(&conflict_store);
                assert_eq!(
                    exported_account(&unchanged, "dup-old").unwrap()["provider"],
                    json!("phanthycode-plugin"),
                    "冲突时不得改动原账号"
                );
            },
        );
    }
}
