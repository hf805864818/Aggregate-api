//! 插件商店（**本地目录**来源）：目录索引、归档校验、安装 / 更新 / 回滚。
//!
//! ── 这一层不另写安装实现 ──────────────────────────────────────
//! 写盘与登记的唯一实现仍是 [`super::packages`]（解包 → 验签 → 版本目录 →
//! `plugins.json`）与 [`super::operations::install_prepared`]（宿主切换 +
//! 新版本起不来时的事务性回滚）。本模块只做三件它不做的事：
//!   1. **来源**：从 `{config_dir}/plugin-store/index.json` 读出「有什么包、哪个
//!      归档、期望的 sha256」；
//!   2. **装前校验**：归档字节的 sha256 必须等于目录登记值，不等就**连解包都
//!      不做**（`packages::prepare` 根本不会被调用，磁盘上不会出现任何新文件）；
//!   3. **权限对账**：`prepare` 之后、落盘之前比一次「目录声明的 `permissions`
//!      ⊇ 包内 `wasm.json` 的 `requires`」（S3-04）—— 目录可以多报，不能少报；
//!   4. **回滚点**：装完之后记一行 `plugin_store_installs`，回滚时按它把
//!      `previous_version` 装回来，并删掉被回滚掉的那个版本目录。
//!
//! ── 为什么 sha256 要在 `prepare` 之前自己算 ────────────────
//! `packages::prepare` 算出的摘要记在注册表里供展示，但它**不拿它和任何外部
//! 期望值比**（下载链路是 `update::download` 自己校验摘要）。商店的期望值来自
//! `index.json`，所以这一跳只能在这里补。放在 `prepare` 之前还有个实际好处：
//! 校验失败的请求连 `.staging/` 都不会创建。
//!
//! ── 已装清单以磁盘为准，表只记回滚点 ────────────────────────
//! `installed` / `installedVersion` 一律取自 [`super::list_packs`]（它读
//! `plugins.json` + 版本目录 + 入口文件是否真的在），**不读** `plugin_store_installs`。
//! 理由：用户在文件系统里删掉一个包目录之后，界面不能继续显示「已安装」。
//! 表里那行只在回滚时被读，装完/回滚完/卸载完才写。
//!
//! ── 回滚为什么需要归档缓存 ──────────────────────────────────
//! `packages` 提交成功后会删掉 `.previous-*` 备份目录（只保留多版本目录本身），
//! 而不带 zip 的版本目录**没有签名可复原**（见 `provenance` 模块头「冷启动不能
//! 从目录重建原归档真实性」）。所以这里在**验过 sha256、准备充分之后**把归档
//! 复制一份到 `{config_dir}/plugin-store/archives/{id}/{version}.zip`。回滚用这份
//! 缓存重新走完整的 `prepare`（内容与签名**重验一遍**）。缓存字节拿什么当基准
//! 有三档（见 `rollback` 里的注释）：**安装记录里的 `archive_sha256`**（装那一版
//! 时算的，目录升级 / 下架之后仍然有效）→ 目录条目摘要（记录是 v48 及更早写
//! 的、没有摘要时才用，且只在条目正好是回滚目标版本时可比）→ 都没有就要求
//! 归档带有效签名，不静默放行未签名的缓存。缓存没了就明确报「回滚点归档
//! 不可用」，而不是从目录反推一个包出来。
//!
//! ── 目录缺失时回落内置目录 ──────────────────────────────────
//! `{store_dir}/index.json` 不存在时，[`catalog`] 返回编译进二进制的
//! [`BUILTIN_CATALOG_JSON`]（`server/assets/plugin-store/index.json`，与
//! `platform/plugin-store/example/index.json` 同形）。这个回落只解决「商店页
//! 有没有内容」：内置条目的 `archive` 指向 `packs/`，包不在那儿就装不上，
//! 说明写在 `summary` / `readme` 里。**文件存在但 `plugins` 为空不回落** ——
//! 那是用户的明确配置，不能被示例覆盖。
//!
//! ── 目录索引的损坏口径 ──────────────────────────────────────
//! 缺字段的条目**跳过并记日志**，不影响同目录里其它条目（照
//! `PackRegistry::load` 的既有取向：配置坏了不该让整页不可用）；`index.json`
//! 本身不是合法 JSON 时按空目录处理，同样只记日志。这条口径让「文件被手改坏」
//! 退化成一个空商店，而不是一次 500。——`skipped` 计数会带进目录响应的日志行，
//! 排障时能看出「不是真的没有插件」。

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::{json, Value};

use crate::server::db::Db;
use crate::server::logging;

use super::install::PackSummary;

/// 目录索引的文件名（相对商店目录）。
const INDEX_FILE: &str = "index.json";
/// 内置目录：`{store_dir}/index.json` **不存在**时回落到这一份。
///
/// ── 为什么需要内置目录 ─────────────────────────────────────
/// 手机端（内嵌网关）没有「桌面端手工装示例」那条路：`{config_dir}` 落在应用
/// 沙箱里，用户不会预先放一份 `index.json`，于是商店页只能拿到空列表 / 报错，
/// 功能等于没做完。内置目录补的是**可读的条目与安装说明**，不是可安装的包：
/// `archive` 指向商店目录内的 `packs/`，包不在那儿就装不上，`summary` / `readme`
/// 写明要放到哪里（见 §7 的用例）。
///
/// ── 为什么用 include_str! 而不是常量字符串 ──────────────────
/// 内容与 `platform/plugin-store/example/index.json` 同形，放在 `server/assets`
/// 下便于对照与校验；文件被删时编译期就报错，不会等到运行期才发现「内置目录
/// 是空的」。JSON 只有一份来源，`catalog` 与单测解析的是同一份字节。
const BUILTIN_CATALOG_JSON: &str = include_str!("../../../../assets/plugin-store/index.json");
/// 归档缓存目录名（相对商店目录）。
const ARCHIVES_DIR: &str = "archives";
/// 覆盖商店目录的环境变量（与 `AGENT2API_PROXY_HOME` 同一取向：只做整体覆盖）。
const STORE_DIR_ENV: &str = "AGENT2API_PLUGIN_STORE_DIR";

/// 商店错误：`status` 直接对应 HTTP 码（404 / 409 / 400 / 403 / 500）。
///
/// ── 为什么是一条扁平结构而不是 enum ────────────────────────
/// 每条错误都同时需要「给界面看的整句」与「该回哪个码」，enum 的每个变体都要
/// 再带一份同样的 String；扁平结构让 api 层只写一处 `error.status`。
// Debug 是测试与错误链需要：单测里 `unwrap()` / `assert_eq!` 都要求 Err: Debug。
#[derive(Debug)]
pub(crate) struct StoreError {
    pub status: i32,
    pub message: String,
}

impl StoreError {
    fn not_found(message: impl Into<String>) -> Self {
        Self { status: 404, message: message.into() }
    }
    fn conflict(message: impl Into<String>) -> Self {
        Self { status: 409, message: message.into() }
    }
    fn invalid(message: impl Into<String>) -> Self {
        Self { status: 400, message: message.into() }
    }
    fn internal(message: impl Into<String>) -> Self {
        Self { status: 500, message: message.into() }
    }
}

/// 安装动作落到磁盘的那一步走哪条实现。
///
/// 生产只有 [`ApplyMode::Activate`]；`RegistryOnly` 是给单测用的同一份写盘 +
/// 登记实现（`PreparedPack::install`），它不起宿主进程，因此在没有账号库的
/// 测试进程里也能跑完整的「版本目录 + 注册表」事务。两者共用
/// `packages::install_pending_inner`，差别只在「起不起宿主、启动失败要不要回滚」。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ApplyMode {
    Activate,
    #[cfg(test)]
    RegistryOnly,
}

// ─── 路径 ───────────────────────────────────────────────────

/// 商店目录：`AGENT2API_PLUGIN_STORE_DIR` 覆盖，否则 `{config_dir}/plugin-store`。
pub(crate) fn store_dir() -> PathBuf {
    match std::env::var(STORE_DIR_ENV) {
        Ok(value) if !value.trim().is_empty() => PathBuf::from(value.trim()),
        _ => crate::paths::config_dir().join("plugin-store"),
    }
}

fn index_path() -> PathBuf {
    store_dir().join(INDEX_FILE)
}

fn archives_dir(id: &str) -> PathBuf {
    store_dir().join(ARCHIVES_DIR).join(id)
}

/// 把目录里的 `archive` 字段解析成**商店目录内**的绝对路径。
///
/// ── 为什么必须挡越界 ────────────────────────────────────────
/// `index.json` 是本机文件，但它同样可能在同步盘/共享目录里被换掉。放行任意
/// 绝对路径等于「商店可以把机器上任何 zip 当成插件装进来」，而安装动作会
/// 起子进程 —— 这个边界不该由一条字符串决定。所以只接受商店目录内的路径
/// （相对写法按商店目录解析，绝对写法也必须落在里面）。
fn archive_path(archive: &str) -> Result<PathBuf, StoreError> {
    if archive.trim().is_empty() {
        return Err(StoreError::invalid("目录条目的 archive 为空"));
    }
    let raw = Path::new(archive);
    if raw.components().any(|part| matches!(part, Component::ParentDir)) {
        return Err(StoreError::invalid(format!(
            "归档路径不能包含 ..（{archive}）：插件商店只认商店目录内的归档"
        )));
    }
    let root = absolutely(store_dir());
    let candidate = if raw.is_absolute() { raw.to_path_buf() } else { store_dir().join(raw) };
    let candidate = absolutely(candidate);
    if !candidate.starts_with(&root) {
        return Err(StoreError::invalid(format!(
            "归档路径不在插件商店目录内（{archive}）：请把归档放在 {} 下",
            root.display()
        )));
    }
    Ok(candidate)
}

/// `std::path::absolute` 的薄封装：失败时退回原路径（后续 `starts_with` 自会拒绝）。
fn absolutely(path: PathBuf) -> PathBuf {
    std::path::absolute(&path).unwrap_or(path)
}

// ─── 目录索引 ───────────────────────────────────────────────

/// 目录里的一个条目（已通过字段校验）。
#[derive(Clone, Debug)]
pub(crate) struct CatalogEntry {
    pub id: String,
    pub name: String,
    pub version: String,
    pub summary: String,
    pub readme: String,
    /// 相对（或落在商店目录内的绝对）归档路径，未经 `archive_path` 解析。
    pub archive: String,
    /// 期望的归档 sha256（小写 64 位十六进制）。
    pub sha256: String,
    /// 条目自带的签名声明：有值就要求归档里的 `pack.json` 验签通过。
    pub signature: Option<String>,
    pub permissions: Vec<String>,
}

fn text_field(object: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    object.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// 一条目录条目 → 结构；缺必需字段返回 `None`（调用方跳过，不 panic）。
///
/// 必需字段：`id` / `version` / `archive` / `sha256`。其余（name / summary /
/// readme / signature / permissions）缺失时取安全默认值。
fn entry_from_value(value: &Value) -> Option<CatalogEntry> {
    let object = value.as_object()?;
    let id = text_field(object, "id")?;
    let version = text_field(object, "version")?;
    let archive = text_field(object, "archive")?;
    let sha256 = text_field(object, "sha256")?.to_ascii_lowercase();
    if !is_sha256_hex(&sha256) {
        logging::log(
            "PluginStore",
            &format!("目录条目「{id}」的 sha256 不是 64 位十六进制，已跳过"),
        );
        return None;
    }
    // 包 id 的字符集与 `packages::prepare` 的判据一致：先把明显不合法的挡在目录层，
    // 免得用户点「安装」才看到错误。
    if id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    {
        logging::log("PluginStore", &format!("目录条目 id「{id}」不合法（只允许小写字母/数字/连字符），已跳过"));
        return None;
    }
    let permissions = object
        .get("permissions")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    Some(CatalogEntry {
        name: text_field(object, "name").unwrap_or_else(|| id.clone()),
        summary: text_field(object, "summary").unwrap_or_default(),
        readme: object.get("readme").and_then(Value::as_str).unwrap_or_default().to_string(),
        signature: text_field(object, "signature"),
        permissions,
        id,
        version,
        archive,
        sha256,
    })
}

/// 内置目录回落只记一次日志。
///
/// 目录接口每次刷新都会被重读；文件不存在是**稳定的配置事实**，不是每 5 秒一条
/// 的新事件。逐次刷日志只会把 `PluginStore` 的排障信息淹掉。
static BUILTIN_FALLBACK_LOGGED: AtomicBool = AtomicBool::new(false);

/// 解析一份目录 JSON 文本。损坏 / 缺 `plugins` 一律按空目录处理（只记日志）。
///
/// `origin` 只用于日志：文件路径与「内置目录」在这里的区分对调用方没意义，
/// 但排障时要知道读的是哪一份。
fn parse_catalog(text: &str, origin: &str) -> Vec<CatalogEntry> {
    let value: Value = match serde_json::from_str(text) {
        Ok(value) => value,
        Err(error) => {
            logging::log("PluginStore", &format!("{origin}不是合法 JSON，按空目录处理：{error}"));
            return Vec::new();
        }
    };
    let Some(items) = value.get("plugins").and_then(Value::as_array) else {
        logging::log("PluginStore", &format!("{origin}缺少 plugins 数组，按空目录处理"));
        return Vec::new();
    };
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let mut skipped = 0usize;
    for item in items {
        match entry_from_value(item) {
            Some(entry) if seen.insert(entry.id.clone()) => out.push(entry),
            Some(entry) => {
                skipped += 1;
                logging::log("PluginStore", &format!("目录里 id「{}」重复，后一条已跳过", entry.id));
            }
            None => skipped += 1,
        }
    }
    if skipped > 0 {
        logging::log("PluginStore", &format!("目录里有 {skipped} 条条目缺字段或不合法，已跳过"));
    }
    out
}

/// 内置目录的条目（`{store_dir}/index.json` 不存在时用）。
///
/// 内置 JSON 解析失败只可能是编译产物坏了（单测 `builtin_entries_parse_like_a_real_catalog`
/// 守这条），但这里仍按「空目录 + 日志」处理 —— 目录解析的老口径。
fn builtin_catalog() -> Vec<CatalogEntry> {
    parse_catalog(BUILTIN_CATALOG_JSON, "内置目录")
}

/// 读整个目录。
///
/// 三态（**顺序就是优先级**）：
///   1. `index.json` 不存在 → **内置目录**（手机端第一次打开商店靠这一档）；
///   2. 文件存在但为空目录（`plugins: []`）→ 如实返回空列表，**不**回落内置；
///   3. 文件损坏 / 缺 `plugins` / 读失败 → 空目录 + 日志（既有口径，不变）。
///
/// 第 2 条是必须的：用户明确写了「没有插件」时，塞一份示例条目进去等于改写他的
/// 配置；内置目录只在**没有配置**时兜底。
pub(crate) fn catalog() -> Vec<CatalogEntry> {
    let path = index_path();
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if !BUILTIN_FALLBACK_LOGGED.swap(true, Ordering::Relaxed) {
                logging::log(
                    "PluginStore",
                    &format!(
                        "目录索引不存在（{}），回落到内置目录：只展示示例条目，装包需放进 {}/packs/",
                        path.display(),
                        store_dir().display()
                    ),
                );
            }
            return builtin_catalog();
        }
        Err(error) => {
            logging::log("PluginStore", &format!("读不到目录索引（{}）：{error}", path.display()));
            return Vec::new();
        }
    };
    parse_catalog(&text, &format!("目录索引（{}）", path.display()))
}

/// 按 id 找一条。找不到即 404（**目录里没有**这个包）。
pub(crate) fn find(id: &str) -> Option<CatalogEntry> {
    catalog().into_iter().find(|entry| entry.id == id)
}

// ─── 已装状态（以磁盘为准）──────────────────────────────────

struct InstalledStatus {
    installed: bool,
    version: String,
    verified: bool,
}

fn status_of(packs: &[PackSummary], id: &str) -> InstalledStatus {
    match packs.iter().find(|pack| pack.id == id) {
        Some(pack) if pack.entry_present => InstalledStatus {
            installed: true,
            version: pack.version.clone(),
            verified: pack.signed,
        },
        _ => InstalledStatus { installed: false, version: String::new(), verified: false },
    }
}

fn installed_status(id: &str) -> InstalledStatus {
    status_of(&super::list_packs(), id)
}

fn update_available(catalog_version: &str, installed_version: &str) -> bool {
    crate::server::core::update::compare_versions(catalog_version, installed_version) == Some(1)
}

/// 权限解析结果：`(权限列表, 是否未能核对)`。
///
/// 第二个字段对应响应里的 `permissionsUnverified`。`true` 的含义是「包内清单读
/// 不出来，这个空数组只表示读不到」，不是「这个插件不要权限」—— 两者界面必须
/// 分得开，否则角标会把「没核对」画成「没权限」，和安全默认值正好相反。
type ResolvedPermissions = (Vec<String>, bool);

/// 已安装版本目录里的真实能力声明（`plugins/<id>/<version>/wasm.json`）。
///
/// ── 为什么不直接用 `PackSummary::wasm_requires` ─────────────
/// 那个字段在 `wasm.json` 读不出来时退化成空数组，与「包真的没声明能力」同形；
/// 这里要回答的恰恰是「读不出来」这一态，所以按版本目录现读一次。两个元数据
/// 文件都很小（`pack.json` ≤64 KiB、`wasm.json` ≤32 KiB），详情页一次、目录页
/// 每个已装条目一次，不值得为此加一层缓存。
fn installed_permissions(id: &str, version: &str) -> ResolvedPermissions {
    if version.trim().is_empty() {
        return (Vec::new(), true);
    }
    let dir = super::install::plugins_dir().join(id).join(version);
    let parsed = std::fs::read_to_string(dir.join("pack.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<agent2api_provider_protocol::PackManifest>(&text).ok());
    let Some(manifest) = parsed else {
        return (Vec::new(), true);
    };
    match super::wasm::manifest::read(&dir, &manifest) {
        // 非 Wasm 包没有 `requires` 这回事：空集合是确定的事实，不是核对失败。
        Ok(None) => (Vec::new(), false),
        Ok(Some(options)) => (options.manifest.requires, false),
        Err(_) => (Vec::new(), true),
    }
}

/// 一条目录条目的权限：**已安装就以包内清单为准**，没装才退回目录条目。
///
/// 目录条目是声明（本机文件，可被替换），包内 `wasm.json` 才是这台机器上真正
/// 会拿到的能力。已装却仍按目录显示，等于让角标继续替目录背书（S3-04）。
fn permissions_for(entry: &CatalogEntry, status: &InstalledStatus) -> ResolvedPermissions {
    if status.installed {
        installed_permissions(&entry.id, &status.version)
    } else {
        (entry.permissions.clone(), false)
    }
}

fn item_json(entry: &CatalogEntry, packs: &[PackSummary]) -> Value {
    let status = status_of(packs, &entry.id);
    let has_update = status.installed && update_available(&entry.version, &status.version);
    let (permissions, unverified) = permissions_for(entry, &status);
    json!({
        "id": entry.id,
        "name": entry.name,
        "version": entry.version,
        "summary": entry.summary,
        "installed": status.installed,
        // 未安装时是空串而不是 null：与 `plugin_store_installs` 各列的空串口径
        // 一致，界面判 `installed` 决定要不要读它。
        "installedVersion": status.version,
        "updateAvailable": has_update,
        "verified": status.verified,
        // 本切片只有 local 目录来源；将来加远端源时这里会出现其它取值。
        "source": "local",
        // 已安装时来自包内清单，未安装时退目录条目；`permissionsUnverified` 见
        // [`installed_permissions`] 的说明。
        "permissions": permissions,
        "permissionsUnverified": unverified,
    })
}

/// `GET /api/plugin-store/catalog` 的 data：`{ items: [...] }`。
pub(crate) fn catalog_json() -> Value {
    let packs = super::list_packs();
    let items: Vec<Value> = catalog().iter().map(|entry| item_json(entry, &packs)).collect();
    json!({ "items": items })
}

/// `GET /api/plugin-store/{id}` 的 data。目录里没有 → 404。
pub(crate) fn detail_json(id: &str) -> Result<Value, StoreError> {
    let entry = find(id).ok_or_else(|| {
        StoreError::not_found(format!("插件商店里没有这个插件：{id}"))
    })?;
    let packs = super::list_packs();
    let status = status_of(&packs, &entry.id);
    let has_update = status.installed && update_available(&entry.version, &status.version);
    let (permissions, unverified) = permissions_for(&entry, &status);
    Ok(json!({
        "id": entry.id,
        "name": entry.name,
        "version": entry.version,
        "summary": entry.summary,
        "readme": entry.readme,
        "installed": status.installed,
        "installedVersion": status.version,
        "updateAvailable": has_update,
        "verified": status.verified,
        // 权限以包内清单为准（S3-04）：目录条目可以低报，界面角标不能跟着低报。
        "permissions": permissions,
        "permissionsUnverified": unverified,
    }))
}

// ─── 安装记录（`plugin_store_installs`）─────────────────────

/// 一行安装记录。`previous_version` 是**当前版本的回滚点**；空串表示没有。
///
/// 字段与 `plugin_store_installs` 的列一一对应。回滚路径读 `version` /
/// `previous_version` / `archive_sha256` 三列，其余四列只写不读（它们是这张表
/// 的可观测性字段：`installed_at` / `verified` / `source` 供排障与将来界面展示，
/// 现在没有消费方）—— 所以整体放行 `dead_code`，而不是删列。
///
/// ── `archive_sha256` 的语义：回滚点归档的摘要 ─────────────────
/// 回滚要装的是 `previous_version`，所以这一列记的是**那一版归档**的 sha256
/// （不是本行 `version` 那一版的）：`update` 从 A 升到 B 时，写进来的必须是 A
/// 的摘要，回滚才拿它比对 `archives/{id}/A.zip`。没有回滚点（首装 / 刚回滚完）
/// 时写本次装上的归档摘要 —— 下一次更新时它正好成为新回滚点的基准。空串 =
/// v48 及更早写下的老行，没有摘要可用。
#[allow(dead_code)]
#[derive(Clone, Debug, Default)]
pub(crate) struct InstallRecord {
    pub id: String,
    pub version: String,
    pub previous_version: String,
    pub installed_at: i64,
    pub verified: bool,
    pub source: String,
    pub archive_sha256: String,
}

/// 读一行。库不可用 → `None`（解不出回滚点，不是致命错误）。
pub(crate) fn record(db: Option<&Db>, id: &str) -> Option<InstallRecord> {
    let db = db?;
    let queried = db.with(|conn| {
        use rusqlite::OptionalExtension;
        conn.query_row(
            "SELECT id, version, previous_version, installed_at, verified, source, archive_sha256 \
             FROM plugin_store_installs WHERE id = ?1",
            [id],
            |row| {
                Ok(InstallRecord {
                    id: row.get(0)?,
                    version: row.get(1)?,
                    previous_version: row.get(2)?,
                    installed_at: row.get(3)?,
                    verified: row.get::<_, i64>(4)? != 0,
                    source: row.get(5)?,
                    archive_sha256: row.get(6)?,
                })
            },
        )
        .optional()
    });
    match queried {
        Some(Ok(Some(record))) => Some(record),
        Some(Err(error)) => {
            logging::log("PluginStore", &format!("读安装记录失败（{id}）：{error}"));
            None
        }
        _ => None,
    }
}

/// 写一行（覆盖）。库不可用只记日志 —— 包已经装好了，丢的只是一次回滚点，
/// 不该因此把成功的安装报成失败。
fn save_record(db: Option<&Db>, record: &InstallRecord) {
    let Some(db) = db else {
        logging::log("PluginStore", &format!("数据库不可用，未记录「{}」的回滚点", record.id));
        return;
    };
    let written = db.with(|conn| {
        conn.execute(
            "INSERT INTO plugin_store_installs \
                (id, version, previous_version, installed_at, verified, source, archive_sha256) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
             ON CONFLICT(id) DO UPDATE SET \
                version = excluded.version, \
                previous_version = excluded.previous_version, \
                installed_at = excluded.installed_at, \
                verified = excluded.verified, \
                source = excluded.source, \
                archive_sha256 = excluded.archive_sha256",
            rusqlite::params![
                record.id,
                record.version,
                record.previous_version,
                record.installed_at,
                i64::from(record.verified),
                record.source,
                record.archive_sha256,
            ],
        )
    });
    if let Some(Err(error)) = written {
        logging::log("PluginStore", &format!("写安装记录失败（{}）：{error}", record.id));
    }
}

fn delete_record(db: Option<&Db>, id: &str) {
    let Some(db) = db else { return };
    let deleted = db.with(|conn| {
        conn.execute("DELETE FROM plugin_store_installs WHERE id = ?1", [id])
    });
    if let Some(Err(error)) = deleted {
        logging::log("PluginStore", &format!("删安装记录失败（{id}）：{error}"));
    }
}

// ─── 归档读取与缓存 ─────────────────────────────────────────

/// 有上限地读归档：先 `metadata().len()` 判 `MAX_PACK_BYTES`，再 `fs::read`。
///
/// 为什么不能在 `fs::read` 之后才判：`fs::read` 会按文件大小一次性分配并读入
/// 内存，一个被换掉/超大的归档会在校验之前先把进程的内存打满（S3-07）。
fn read_archive_file(path: &Path) -> Result<Vec<u8>, StoreError> {
    let metadata = std::fs::metadata(path).map_err(|error| {
        StoreError::invalid(format!("读不到归档（{}）：{error}", path.display()))
    })?;
    if metadata.len() > super::packages::MAX_PACK_BYTES as u64 {
        return Err(StoreError::invalid(format!(
            "归档超过 {} MiB 上限（{} 字节）：{}。已拒绝读取。",
            super::packages::MAX_PACK_BYTES / (1024 * 1024),
            metadata.len(),
            path.display()
        )));
    }
    std::fs::read(path).map_err(|error| {
        StoreError::invalid(format!("读不到归档（{}）：{error}", path.display()))
    })
}

fn read_archive(entry: &CatalogEntry) -> Result<Vec<u8>, StoreError> {
    let path = archive_path(&entry.archive)?;
    let bytes = read_archive_file(&path)?;
    let actual = super::install::sha256_hex(&bytes);
    if actual != entry.sha256 {
        return Err(StoreError::invalid(format!(
            "归档 sha256 与目录登记不一致：目录登记 {}，实际 {}。已拒绝安装，磁盘上没有写入任何文件。",
            entry.sha256, actual
        )));
    }
    Ok(bytes)
}

/// 把**已验过摘要**的归档复制一份到缓存目录，供回滚使用。失败只记日志。
fn cache_archive(id: &str, version: &str, bytes: &[u8]) {
    let dir = archives_dir(id);
    let path = dir.join(format!("{version}.zip"));
    let write = || -> std::io::Result<()> {
        std::fs::create_dir_all(&dir)?;
        let tmp = dir.join(format!("{version}.zip.tmp"));
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, &path)
    };
    if let Err(error) = write() {
        logging::log(
            "PluginStore",
            &format!("归档缓存写入失败（{id} {version}）：{error}；该版本将无法回滚"),
        );
    }
}

/// 取回滚用的归档字节：先看缓存，再看目录里有没有同版本的条目。
///
/// 缓存与目录两条路都走 [`read_archive_file`] 的上限检查：回滚归档和安装归档
/// 一样是外部可写的文件，不能在 `fs::read` 里先吃满内存。
fn rollback_archive(id: &str, version: &str) -> Option<Vec<u8>> {
    let cached = archives_dir(id).join(format!("{version}.zip"));
    if let Ok(bytes) = read_archive_file(&cached) {
        return Some(bytes);
    }
    let entry = find(id)?;
    if entry.version == version {
        return read_archive(&entry).ok();
    }
    None
}

/// 取「回滚点归档」（`previous` 那一版）的 sha256，供新写的安装记录当基准。
///
/// 两个来源，按可信度排序：
///   1. **旧记录里的 `archive_sha256`** —— 但只有它描述的正好是 `previous` 才
///      能用：`previous_version` 为空的行存的就是自己那一版的摘要（见
///      [`InstallRecord::archive_sha256`]）；连续更新（A→B→C）时旧记录存的是
///      更早一版（A）的摘要，不能拿来当 B 的基准；
///   2. **缓存里的 `archives/{id}/{previous}.zip`** —— 归档是本模块在装
///      `previous` 时从验过的字节复制过来的，读回来现算一份（连续更新时只能
///      走这条；此时缓存若已被换过，基准会跟着变，但这一版装完之后的任何篡改
///      仍会被下一次回滚抓到）。
/// 两条都拿不到（缓存被清理 / 这一版根本不是商店装的）就返回 `None`：这次
/// 更新照做，只是这一版的回滚点将来要退回「目录条目摘要 / 要求签名」。
fn previous_archive_digest(db: Option<&Db>, id: &str, previous: &str) -> Option<String> {
    if let Some(older) = record(db, id) {
        if older.version == previous && older.previous_version.trim().is_empty() {
            let digest = older.archive_sha256.trim();
            if !digest.is_empty() {
                return Some(digest.to_string());
            }
        }
    }
    let cached = archives_dir(id).join(format!("{previous}.zip"));
    let bytes = read_archive_file(&cached).ok()?;
    Some(super::install::sha256_hex(&bytes))
}

// ─── 安装 / 更新 / 回滚 ─────────────────────────────────────

/// 校验归档字节并让 `packages` 完成解包 + 验签，**还没落盘到 `plugins/`**。
fn prepare_bytes(
    id: &str,
    version: &str,
    bytes: &[u8],
    require_signed: bool,
) -> Result<super::packages::PreparedPack, StoreError> {
    super::packages::prepare(bytes, Some(id), Some(version), require_signed).map_err(|error| {
        // 目录里声明了签名时，失败原因多半就在验签这一跳（`provenance` 的错误
        // 文案是通用的「包不完整/超限/路径歧义」）。这里把那一层说清楚，用户
        // 才知道该找发布者重签，而不是去怀疑自己的网络。
        if require_signed {
            StoreError::invalid(format!(
                "签名校验未通过：包内容与签名不匹配，或签名算法 / key_id 不在本版本信任列表里（{error}）"
            ))
        } else {
            StoreError::invalid(format!("插件包校验未通过：{error}"))
        }
    })
}

/// 目录条目声明的权限是否覆盖包内实际能力（S3-04）。
///
/// ── 方向：目录 ⊇ 包内，只允许目录多报 ────────────────────────
/// 目录条目是**声明**（本机的 `index.json`，同步盘 / 共享目录里都可能被换掉），
/// `wasm.json` 才是包真正会拿到的能力。少报会让界面角标跟着低报 ——「这插件只
/// 联网」而它其实能读账号、改设置；多报只是显示得更谨慎，不拦。
///
/// ── 比哪一份清单 ────────────────────────────────────────────
/// 比 `wasm.json` 的 `requires`（能力名，与目录 `permissions` 同一套取值）。
/// `origins` 不参与：目录 `permissions` 历来是能力名清单，联网域名另有
/// `wasmOrigins` 字段单独展示，要目录逐条列出 URL 等于改目录格式。
///
/// ── 为什么放在这一层 ────────────────────────────────────────
/// `packages` 只认 ZIP 字节，不认识目录条目；只有商店同时握着「声明」与「现实」
/// 两边。调用点固定在 `prepare_bytes` 之后、任何落盘动作之前：拒绝时 `plugins/`
/// 与 `archives/` 均无写入，暂存目录由 `PreparedPack::drop` 清掉。
///
/// `prepare_bytes` 已经用同一个解析器验过 `wasm.json`（`Extracted::validate` →
/// `manifest::read_bytes`），所以 `wasm_permissions()` 这里读不到只可能是两次
/// 调用之间磁盘被换过，那种情况由落盘前的 `artifact.recheck` 兜住。
fn ensure_catalog_covers_pack(
    entry: &CatalogEntry,
    prepared: &super::packages::PreparedPack,
) -> Result<(), StoreError> {
    let (_, requires, _) = prepared.wasm_permissions();
    let declared: BTreeSet<&str> = entry
        .permissions
        .iter()
        .map(|item| item.trim())
        .filter(|item| !item.is_empty())
        .collect();
    let actual: BTreeSet<&str> = requires
        .iter()
        .map(|item| item.trim())
        .filter(|item| !item.is_empty())
        .collect();
    let missing: Vec<&str> = actual
        .iter()
        .copied()
        .filter(|item| !declared.contains(*item))
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    Err(StoreError::invalid(format!(
        "目录里的权限声明少于包内实际能力（{} {}）：目录声明 {} 项，包内实际 {} 项，缺少：{}。\
         已拒绝安装，磁盘上没有写入任何文件。",
        entry.id,
        entry.version,
        declared.len(),
        actual.len(),
        missing.join("、")
    )))
}

async fn apply_pack(
    prepared: super::packages::PreparedPack,
    mode: ApplyMode,
) -> Result<(), StoreError> {
    let outcome = match mode {
        ApplyMode::Activate => super::operations::install_prepared(prepared).await.map(|_| ()),
        #[cfg(test)]
        ApplyMode::RegistryOnly => prepared.install().map(|_| ()),
    };
    outcome.map_err(StoreError::invalid)
}

/// 装一个已经解析好的目录条目；`previous` 是要记下的回滚点。
async fn install_entry(
    entry: &CatalogEntry,
    previous: String,
    db: Option<&Db>,
    mode: ApplyMode,
) -> Result<String, StoreError> {
    let bytes = read_archive(entry)?;
    // `read_archive` 内部已经算过一次 sha256（用来比对目录登记值），这里再算
    // 一次留给安装记录：一次安装只多一次内存哈希，换来回滚时**不必**依赖目录
    // 条目 —— 目录升级 / 下架之后，记录里的这份摘要就是唯一的基准。
    let archive_digest = super::install::sha256_hex(&bytes);
    let previous = previous.trim().to_string();
    // 记录里存回滚点归档的摘要（回滚要装的是上一版）；首装没有回滚点，存
    // 本次装上的归档摘要，下一次更新接续成新回滚点的基准。
    let rollback_digest = if previous.is_empty() {
        archive_digest
    } else {
        previous_archive_digest(db, &entry.id, &previous).unwrap_or_default()
    };
    let require_signed = entry.signature.is_some();
    let prepared = prepare_bytes(&entry.id, &entry.version, &bytes, require_signed)?;
    // 目录低报能力：在缓存与落盘之前拒（S3-04）。这里失败时 `plugins/` 与
    // `archives/` 都没有写入 —— 不给被拒的包留下回滚点。
    ensure_catalog_covers_pack(entry, &prepared)?;
    let signed = prepared.signed();
    // 先缓存再落盘：落盘成功之后这份归档就是回滚的唯一来源。
    cache_archive(&entry.id, &entry.version, &bytes);
    apply_pack(prepared, mode).await?;
    save_record(
        db,
        &InstallRecord {
            id: entry.id.clone(),
            version: entry.version.clone(),
            previous_version: previous,
            installed_at: logging::now_ms(),
            verified: signed,
            source: "local".to_string(),
            archive_sha256: rollback_digest,
        },
    );
    Ok(entry.version.clone())
}

/// `POST /api/plugin-store/{id}/install`，body 可带 `{ version }`。
///
/// `version` 是**断言**而不是选择：本切片的目录一个包只有一个版本，断言与登记
/// 不一致就 409（让「界面看的是旧目录」立刻暴露，而不是静默装成另一个版本）。
pub(crate) async fn install(
    id: &str,
    requested_version: Option<&str>,
    db: Option<&Db>,
    mode: ApplyMode,
) -> Result<String, StoreError> {
    let entry = find(id).ok_or_else(|| StoreError::not_found(format!("插件商店里没有这个插件：{id}")))?;
    if let Some(version) = requested_version.map(str::trim).filter(|v| !v.is_empty()) {
        if version != entry.version {
            return Err(StoreError::conflict(format!(
                "目录里只有 {} 的 {} 版本，不能安装 {version}。请刷新目录后重试。",
                entry.id, entry.version
            )));
        }
    }
    let status = installed_status(id);
    if status.installed && status.version == entry.version {
        return Err(StoreError::conflict(format!(
            "已安装 {} 的 {} 版本；要换版本请用更新（升级）或先卸载。",
            entry.id, entry.version
        )));
    }
    let previous = if status.installed { status.version.clone() } else { String::new() };
    install_entry(&entry, previous, db, mode).await
}

/// `POST /api/plugin-store/{id}/update`：只接受**严格更新**的版本。
pub(crate) async fn update(id: &str, db: Option<&Db>, mode: ApplyMode) -> Result<String, StoreError> {
    let entry = find(id).ok_or_else(|| StoreError::not_found(format!("插件商店里没有这个插件：{id}")))?;
    let status = installed_status(id);
    if !status.installed {
        return Err(StoreError::conflict(format!(
            "还没有安装 {}：请先安装，再谈更新。",
            entry.id
        )));
    }
    if !update_available(&entry.version, &status.version) {
        return Err(StoreError::conflict(format!(
            "已是最新版本（{}）：目录里没有比它更新的版本（当前目录登记 {}）。",
            status.version, entry.version
        )));
    }
    install_entry(&entry, status.version.clone(), db, mode).await
}

/// `POST /api/plugin-store/{id}/rollback`：装回 `previous_version`，清掉新版本目录。
pub(crate) async fn rollback(id: &str, db: Option<&Db>, mode: ApplyMode) -> Result<String, StoreError> {
    let saved = record(db, id).ok_or_else(|| {
        StoreError::conflict(format!(
            "没有「{id}」的安装记录：只能回滚由插件商店装过的版本。"
        ))
    })?;
    // ── 记录是否还配得上磁盘现状（S3-09）────────────────────
    // 记录只是回滚点，不是事实来源：用户在文件系统里换过版本 / 删过入口之后，
    // 拿一条过期记录去回滚会把「另一版」覆盖掉。先对一次 disk 上的版本。
    let current = installed_status(id);
    if !current.installed || saved.version != current.version {
        let on_disk = if current.installed { current.version.as_str() } else { "未安装或入口文件缺失" };
        return Err(StoreError::conflict(format!(
            "安装记录已过期（{id}）：记录里的当前版本是 {}，磁盘上是 {on_disk}。请重新安装或更新后再回滚。",
            if saved.version.trim().is_empty() { "（空）" } else { saved.version.trim() }
        )));
    }
    let target = saved.previous_version.trim().to_string();
    if target.is_empty() {
        return Err(StoreError::conflict(format!(
            "「{id}」当前版本（{}）没有可回滚的上一版。",
            saved.version
        )));
    }
    let bytes = rollback_archive(id, &target).ok_or_else(|| {
        StoreError::conflict(format!(
            "回滚点归档不可用（{id} {target}）：缓存已被清理，请重新安装该版本。"
        ))
    })?;
    // ── 回滚同样走完整校验，不因为「以前装过」放行（S3-03）────
    // 要回答的只有一个问题：「缓存里这份字节，是不是当初装的那份」。基准按
    // 可信度与可用性排三档：
    //   1. **安装记录里的 `archive_sha256`**：本机装上一版时算出来的摘要，与
    //      目录是否还登记这个包无关 —— 目录升级（只剩新版本）或整个下架之后
    //      它仍然有效。上一轮缺的就是这一档，未签名的包因此只能重装。
    //   2. **目录条目摘要**：记录里没有摘要（v48 及更早写的行）时才退回它，
    //      而且只有条目正好是回滚目标版本时才有可比的值。
    //   3. 两者都没有：没有可核对的外部期望值，只能要求归档带有效签名
    //      （校验不过就 409，不静默放行未签名包）。
    let actual = super::install::sha256_hex(&bytes);
    let entry = find(id);
    let target_entry = entry.as_ref().filter(|entry| entry.version == target);
    let recorded = saved.archive_sha256.trim();
    let baseline = if !recorded.is_empty() {
        Some(("安装记录", recorded.to_string()))
    } else {
        target_entry.map(|entry| ("目录条目", entry.sha256.clone()))
    };
    if let Some((origin, expected)) = &baseline {
        let origin = *origin;
        if actual != *expected {
            return Err(StoreError::conflict(format!(
                "回滚归档与{origin}里的 sha256 不一致（{id} {target}）：{origin} {expected}，缓存 {actual}。已拒绝回滚。"
            )));
        }
    }
    // 是否需要验签：目录里登记着回滚目标版本、且它声明了签名 → 按更强的那个
    // 要求验签（S3-03，既有用例）；有摘要基准 → 字节已经对上，未签名包照装
    // （这正是本版要恢复的能力）；一个基准都没有 → 只能要求签名。
    let require_signed = match target_entry {
        Some(entry) => entry.signature.is_some(),
        None => baseline.is_none(),
    };
    let catalog_missing = entry.is_none();
    let prepared = prepare_bytes(id, &target, &bytes, require_signed).map_err(|error| {
        if require_signed && catalog_missing {
            StoreError::conflict(format!(
                "回滚点归档无法通过真实性校验（{id} {target}）：目录里已没有该插件的条目，\
                 无法核对摘要，按安全口径要求归档带有效签名。{}",
                error.message
            ))
        } else {
            error
        }
    })?;
    let signed = prepared.signed();
    // 回滚同样要过对账（S3-04）：只有目录正好登记着**回滚目标版本**时才有可比
    // 的声明（`target_entry`）；目录已经越过这一版、或者整个下架时没有声明可比，
    // 这一跳的真实性由上面的摘要基准 / 验签决定。
    if let Some(entry) = target_entry {
        ensure_catalog_covers_pack(entry, &prepared)?;
    }
    apply_pack(prepared, mode).await?;
    // ── 清理新版本 ───────────────────────────────────────────
    // 这一步必须在登记指向 target **之后**做：先删后装的话，装失败就只剩一个
    // 半成品状态（目录没了、注册表还指着它）。
    let superseded = saved.version.trim().to_string();
    if !superseded.is_empty() && superseded != target {
        let dir = super::install::plugins_dir().join(id).join(&superseded);
        if dir.exists() {
            if let Err(error) = super::install::remove_dir_retrying(&dir) {
                logging::log(
                    "PluginStore",
                    &format!("回滚成功，但清理旧版本目录 {} 失败：{error}", dir.display()),
                );
            }
        }
    }
    // 回滚点被消费掉：再回滚一次没有意义（会朝反方向走），所以清空。
    // `archive_sha256` 记这次装上的归档摘要（就是刚比对过的那份），下一次更新
    // 会把它接续成新回滚点的基准。
    save_record(
        db,
        &InstallRecord {
            id: id.to_string(),
            version: target.clone(),
            previous_version: String::new(),
            installed_at: logging::now_ms(),
            verified: signed,
            source: "local".to_string(),
            archive_sha256: actual,
        },
    );
    Ok(target)
}

/// `DELETE /api/plugin-store/{id}`：卸载并清掉记录与归档缓存。
pub(crate) async fn remove(id: &str, db: Option<&Db>) -> Result<(), StoreError> {
    let in_catalog = find(id).is_some();
    // 卸载判据是**注册表**，不是 `installed`（后者还要求入口文件存在）。否则
    // 入口文件被外部删掉时，`installed == false` 会让卸载变成「返回 200 但
    // 注册表原样留着」的静默空操作（S3-06）。
    let packs = super::list_packs();
    let pack = packs.iter().find(|pack| pack.id == id);
    if !in_catalog && pack.is_none() {
        return Err(StoreError::not_found(format!("插件商店里没有这个插件：{id}")));
    }
    // 先把判据拷出来，避免把 `&PackSummary` 带过下面的 await。
    let entry_present = pack.map(|pack| pack.entry_present);
    let installed_version = pack.map(|pack| pack.version.clone());
    if entry_present == Some(false) {
        let dir = super::install::plugins_dir().join(id);
        return Err(StoreError::conflict(format!(
            "卸载未执行（{id}）：注册表里仍登记着 {} {}，但入口文件不在磁盘上（残留目录 {}）。\
             包可能被外部删除或移动；请检查该目录，或在处理残留后再重试。",
            id,
            installed_version.unwrap_or_default(),
            dir.display()
        )));
    }
    if entry_present == Some(true) {
        // 卸载同样走既有的 `operations::change`（先停宿主再删目录，见 api::plugins）
        super::operations::change(id.to_string(), super::operations::PackChange::Uninstall)
            .await
            .map_err(gateway_error)?;
    }
    delete_record(db, id);
    let cache = archives_dir(id);
    if cache.exists() {
        if let Err(error) = std::fs::remove_dir_all(&cache) {
            logging::log("PluginStore", &format!("清理归档缓存失败（{id}）：{error}"));
        }
    }
    Ok(())
}

/// `GatewayError` → `StoreError`：保留它的状态码与整句。
fn gateway_error(error: crate::server::errors::GatewayError) -> StoreError {
    let status = error.status_code;
    let message = error.message;
    match status {
        404 => StoreError::not_found(message),
        409 => StoreError::conflict(message),
        400 => StoreError::invalid(message),
        403 => StoreError { status: 403, message },
        _ => StoreError::internal(message),
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use agent2api_provider_protocol as proto;
    use serde_json::json;

    use super::*;

    // ── 测试脚手架 ─────────────────────────────────────────────

    /// 造一个**能通过 `packages::prepare` 的最小 Wasm 包**。
    ///
    /// 必须是 Wasm：`validate_manifest` 只放行 `wasm32-unknown-unknown` 入口
    /// （旧式本地原生包一律 `LEGACY_REASON` 拒绝）。
    fn pack_zip(id: &str, version: &str) -> Vec<u8> {
        pack_zip_requires(id, version, &[])
    }

    /// 同上，但 `wasm.json` 声明 `requires`：用来构造「包内实际能力」与目录
    /// `permissions` 不一致的对账用例。
    fn pack_zip_requires(id: &str, version: &str, requires: &[&str]) -> Vec<u8> {
        let manifest = proto::PackManifest {
            id: id.to_string(),
            name: format!("商店测试包 {id}"),
            version: version.to_string(),
            protocol: proto::PROTOCOL_VERSION,
            providers: vec![proto::PackProvider {
                id: proto::ProviderId::new("demo-store"),
                label: "Demo".to_string(),
                order: 0,
                default_enabled: true,
            }],
            entry: std::collections::BTreeMap::from([(
                crate::server::core::plugin_host::wasm::manifest::TARGET.to_string(),
                "plugin.wasm".to_string(),
            )]),
            icons: None,
            ui: Vec::new(),
            homepage: None,
            signature: None,
        };
        let pack_json = serde_json::to_string(&manifest).expect("清单应可序列化");
        let wasm_json = json!({ "abi": 1, "requires": requires, "origins": [] }).to_string();

        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, body) in [
            ("pack.json", pack_json.as_bytes()),
            ("wasm.json", wasm_json.as_bytes()),
            ("plugin.wasm", b"\0asm\x01\0\0\0".as_slice()),
        ] {
            // 每个条目现造 options：不依赖 `SimpleFileOptions` 是否 `Copy`
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            writer.start_file(name, options).expect("写包文件");
            writer.write_all(body).expect("写包内容");
        }
        writer.finish().expect("收尾").into_inner()
    }

    fn sha256(bytes: &[u8]) -> String {
        super::super::install::sha256_hex(bytes)
    }

    /// 把归档落进商店目录，并写一份 index.json（`archive` 用相对路径）。
    ///
    /// `tamper` 是「目录里登记的错误摘要」：给出时就用它当 `sha256`，
    /// 用来构造「归档被换过」的用例。
    fn seed_store(entries: &[(&str, &str, Option<&str>)]) {
        let root = store_dir();
        std::fs::create_dir_all(root.join(ARCHIVES_DIR)).expect("建商店目录");
        let mut plugins = Vec::new();
        for &(id, version, tamper) in entries {
            let bytes = pack_zip(id, version);
            let digest = match tamper {
                Some(fake) => fake.to_string(),
                None => sha256(&bytes),
            };
            let relative = format!("{ARCHIVES_DIR}/{id}-{version}.zip");
            let path = root.join(&relative);
            std::fs::write(&path, &bytes).expect("写归档");
            plugins.push(json!({
                "id": id,
                "name": format!("{id} 包"),
                "version": version,
                "summary": "测试条目",
                "readme": "# 测试",
                "archive": relative,
                "sha256": digest,
                "permissions": ["http.v1"],
            }));
        }
        let index = json!({ "plugins": plugins });
        std::fs::write(index_path(), serde_json::to_string_pretty(&index).unwrap()).expect("写索引");
    }

    fn plugin_dir(id: &str) -> PathBuf {
        super::super::install::plugins_dir().join(id)
    }

    /// 种一个包：包内 `wasm.json` 声明 `requires`，目录条目声明 `permissions`。
    ///
    /// 两者分开传才能构造「目录少报 / 多报」两种对账用例（`seed_store` 两者固定，
    /// 只用于与权限无关的既有用例）。
    fn seed_permissions_store(id: &str, version: &str, requires: &[&str], permissions: &[&str]) {
        let root = store_dir();
        std::fs::create_dir_all(root.join(ARCHIVES_DIR)).expect("建商店目录");
        let bytes = pack_zip_requires(id, version, requires);
        let relative = format!("{ARCHIVES_DIR}/{id}-{version}.zip");
        std::fs::write(root.join(&relative), &bytes).expect("写归档");
        let index = json!({ "plugins": [{
            "id": id,
            "name": format!("{id} 包"),
            "version": version,
            "summary": "权限对账用例",
            "readme": "# 测试",
            "archive": relative,
            "sha256": sha256(&bytes),
            "permissions": permissions,
        }] });
        std::fs::write(index_path(), serde_json::to_string_pretty(&index).unwrap()).expect("写索引");
    }

    // ── ② sha256 不匹配 ────────────────────────────────────────

    #[test]
    fn sha256_mismatch_is_rejected_and_nothing_is_written() {
        let fake = "0".repeat(64);
        seed_store(&[("store-bad-digest", "1.0.0", Some(fake.as_str()))]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-digest");

        let outcome = crate::test_support::runtime().block_on(async {
            install("store-bad-digest", None, Some(&db), ApplyMode::RegistryOnly).await
        });

        let error = outcome.expect_err("sha256 不一致必须被拒");
        assert_eq!(error.status, 400, "校验失败要回 400");
        assert!(error.message.contains("sha256"), "错误里要写清楚是摘要不一致: {}", error.message);

        // 不落盘：没有版本目录、没有暂存目录残留、注册表里也没有这一条
        assert!(!plugin_dir("store-bad-digest").exists(), "校验失败不能创建插件目录");
        assert!(
            !super::super::install::plugins_dir().join(".staging").exists(),
            "校验失败不能留下暂存目录"
        );
        assert!(
            super::super::list_packs().iter().all(|pack| pack.id != "store-bad-digest"),
            "校验失败不能出现在注册表里"
        );
        assert!(record(Some(&db), "store-bad-digest").is_none(), "校验失败不能写安装记录");
    }

    // ── ③ 安装 → 更新 → 回滚 ───────────────────────────────────

    #[test]
    fn install_update_rollback_moves_installed_version() {
        let id = "store-cycle";
        // 目录里先只有 1.0.0，装完之后把目录换成 2.0.0 模拟「发布新版本」。
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-cycle");
        let runtime = crate::test_support::runtime();

        let installed = runtime.block_on(async {
            install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await
        });
        assert_eq!(installed.expect("安装应成功"), "1.0.0");
        assert_eq!(installed_status(id).version, "1.0.0", "磁盘上应装的是 1.0.0");
        assert!(installed_status(id).installed, "安装后应算已装");
        let cached_v1 = std::fs::read(archives_dir(id).join("1.0.0.zip")).expect("首装应缓存归档");
        let first = record(Some(&db), id).expect("应记下安装记录");
        assert_eq!(first.version, "1.0.0");
        assert_eq!(first.previous_version, "", "首装没有回滚点");
        assert_eq!(first.archive_sha256, sha256(&cached_v1), "首装要把归档 sha256 写进记录");

        // 换目录：2.0.0 就位
        seed_store(&[(id, "2.0.0", None)]);
        let updated = runtime.block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(updated.expect("更新应成功"), "2.0.0");
        assert_eq!(installed_status(id).version, "2.0.0", "更新后磁盘上应是 2.0.0");
        let second = record(Some(&db), id).expect("更新后应刷新安装记录");
        assert_eq!(second.version, "2.0.0");
        assert_eq!(second.previous_version, "1.0.0", "回滚点应是上一版");
        assert_eq!(
            second.archive_sha256,
            sha256(&cached_v1),
            "记录里的摘要必须是回滚点（1.0.0）归档的，而不是刚装上的 2.0.0"
        );

        // 再更新一次：目录还是 2.0.0 → 409（不是「静默成功」）
        let again = runtime.block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(again.expect_err("没有更新版本必须 409").status, 409);

        // 回滚：装回 1.0.0，并清掉 2.0.0 的版本目录。**目录不需要指回 1.0.0**：
        // 基准来自安装记录，目录里只有 2.0.0 也照样能回滚。
        let rolled = runtime.block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(rolled.expect("回滚应成功"), "1.0.0");
        assert_eq!(installed_status(id).version, "1.0.0", "回滚后 installedVersion 必须是 1.0.0");
        assert!(!plugin_dir(id).join("2.0.0").exists(), "回滚要清掉新版本的版本目录");
        assert!(plugin_dir(id).join("1.0.0").exists(), "回滚要保留目标版本的版本目录");
        let third = record(Some(&db), id).expect("回滚后应刷新安装记录");
        assert_eq!(third.version, "1.0.0");
        assert_eq!(third.previous_version, "", "回滚点已被消费");
        assert_eq!(third.archive_sha256, sha256(&cached_v1), "回滚后记录里仍是这份归档的摘要");

        // 再回滚一次：没有回滚点 → 409
        let twice = runtime.block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(twice.expect_err("没有回滚点必须 409").status, 409);
    }

    // ── ⑤ 回滚基准：记录摘要 / 目录摘要 / 签名（S3-03 / S3-09）──────

    #[test]
    fn rollback_restores_unsigned_pack_after_catalog_advances() {
        let id = "store-rollback-digest";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-rollback-digest");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        // 测试包不带签名：这正是「目录升级后必须仍能回滚」的那类包。
        let cached_v1 = std::fs::read(archives_dir(id).join("1.0.0.zip")).expect("首装应缓存归档");
        let archive_digest = sha256(&cached_v1);
        let first = record(Some(&db), id).expect("首装应留下安装记录");
        assert_eq!(first.archive_sha256, archive_digest, "首装要把归档 sha256 写进记录");

        // 目录前进到 2.0.0：这个包在目录里只剩新版本，1.0.0 的摘要再也无从核对。
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");
        let second = record(Some(&db), id).expect("更新后应刷新安装记录");
        assert_eq!(second.version, "2.0.0");
        assert_eq!(second.previous_version, "1.0.0");
        assert_eq!(
            second.archive_sha256, archive_digest,
            "回滚基准必须是回滚点归档的摘要，而不是刚装上的 2.0.0"
        );

        // 回滚必须成功：基准来自安装记录，与目录里是否还登记 1.0.0 无关。
        let rolled = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(rolled.expect("未签名包在目录升级后必须仍能回滚"), "1.0.0");
        assert_eq!(installed_status(id).version, "1.0.0", "回滚后应装回 1.0.0");
        assert!(!plugin_dir(id).join("2.0.0").exists(), "回滚要清掉新版本目录");
        let third = record(Some(&db), id).expect("回滚后应刷新安装记录");
        assert_eq!(third.version, "1.0.0");
        assert_eq!(third.previous_version, "", "回滚点已被消费");
        assert_eq!(third.archive_sha256, archive_digest, "回滚后记录仍指向这份归档");

        // 再攒一个回滚点，然后篡改缓存：摘要对不上，必须 409（记录摘要这条路径）。
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("再次更新应成功");
        let cache_path = archives_dir(id).join("1.0.0.zip");
        let mut tampered = std::fs::read(&cache_path).expect("回滚缓存应存在");
        tampered.push(0); // 末尾多一个字节：与当初装的那份不同
        std::fs::write(&cache_path, &tampered).expect("篡改回滚缓存");
        let error = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("篡改过的回滚缓存必须被拒");
        assert_eq!(error.status, 409, "摘要不一致要用 409: {}", error.message);
        assert!(
            error.message.contains("安装记录") && error.message.contains("sha256"),
            "错误要说清楚是安装记录里的摘要对不上: {}",
            error.message
        );
        assert_eq!(installed_status(id).version, "2.0.0", "被拒的回滚不能改动已装版本");
    }

    #[test]
    fn rollback_restores_unsigned_archive_when_catalog_entry_is_gone() {
        let id = "store-rollback-catalog-gone";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-catalog-gone");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");

        // 目录整个下架：没有条目可核对摘要，但安装记录里记着回滚点归档的摘要。
        seed_store(&[]);
        let rolled = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(rolled.expect("记录里有摘要时，未签名包仍可回滚"), "1.0.0");
        assert_eq!(installed_status(id).version, "1.0.0", "回滚后应装回 1.0.0");
    }

    #[test]
    fn rollback_rejects_unsigned_archive_without_any_digest_baseline() {
        let id = "store-rollback-unsigned";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-rollback-unsigned");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");

        // 模拟 v48 及更早写下的老记录：没有归档摘要。目录也清空 —— 记录摘要与
        // 目录条目摘要同时缺席，缓存里的未签名包（测试包不带签名）无从核对，
        // 只能要求签名。这条是「两者都没有才要求签名」的守卫。
        db.with(|conn| {
            conn.execute(
                "UPDATE plugin_store_installs SET archive_sha256 = '' WHERE id = ?1",
                [id],
            )
        })
        .expect("数据库应可用")
        .expect("清空安装记录摘要应成功");
        seed_store(&[]);
        let error = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("没有摘要基准时，未签名归档必须被拒");
        assert_eq!(error.status, 409, "拒绝回滚要用 409 说明状态冲突: {}", error.message);
        assert!(
            error.message.contains("签名") && error.message.contains("目录里已没有"),
            "错误要说明是目录缺条目导致无法核对签名: {}",
            error.message
        );
        assert_eq!(installed_status(id).version, "2.0.0", "被拒的回滚不能改动已装版本");
    }

    #[test]
    fn rollback_rejects_unsigned_archive_when_catalog_requires_signature() {
        let id = "store-rollback-declared-signature";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-rollback-declared-signature");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");

        // 目录条目声明了签名（归档本身仍是未签名测试包）：回滚必须要求验签，
        // 不能因为缓存里是「以前装过的包」就跳过。
        let cached = std::fs::read(archives_dir(id).join("1.0.0.zip")).expect("回滚缓存应存在");
        let index = json!({ "plugins": [{
            "id": id,
            "name": id,
            "version": "1.0.0",
            "summary": "声明签名的测试条目",
            "readme": "# 测试",
            "archive": format!("{ARCHIVES_DIR}/{id}-1.0.0.zip"),
            "sha256": sha256(&cached),
            "signature": "ed25519:official-2026:deadbeef",
            "permissions": ["http.v1"],
        }] });
        std::fs::write(index_path(), serde_json::to_string_pretty(&index).unwrap()).expect("写索引");

        let error = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("目录声明签名时，未签名归档必须被拒");
        assert_eq!(error.status, 400, "签名校验失败属于 400: {}", error.message);
        assert!(error.message.contains("签名"), "错误要指出签名校验失败: {}", error.message);
        assert_eq!(installed_status(id).version, "2.0.0", "被拒的回滚不能改动已装版本");
    }

    #[test]
    fn rollback_rejects_stale_install_record() {
        let id = "store-stale-record";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-stale-record");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");

        // 模拟记录与磁盘脱节：记录声称当前是 9.9.9，磁盘上是 2.0.0。
        // 摘要留空：过期检查发生在摘要比对之前，这一列不参与本断言。
        save_record(
            Some(&db),
            &InstallRecord {
                id: id.to_string(),
                version: "9.9.9".to_string(),
                previous_version: "1.0.0".to_string(),
                installed_at: crate::server::logging::now_ms(),
                verified: false,
                source: "local".to_string(),
                archive_sha256: String::new(),
            },
        );
        let error = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("记录与磁盘版本不一致必须 409");
        assert_eq!(error.status, 409, "过期记录要回 409: {}", error.message);
        assert!(error.message.contains("过期"), "错误要指出安装记录已过期: {}", error.message);
        assert_eq!(installed_status(id).version, "2.0.0", "被拒的回滚不能改动已装版本");
    }

    // ── ⑥ 卸载不能静默空操作（S3-06）──────────────────────────

    #[test]
    fn uninstall_with_missing_entry_is_a_conflict() {
        let id = "store-missing-entry";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-missing-entry");
        let runtime = crate::test_support::runtime();
        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");

        let entry = plugin_dir(id).join("1.0.0").join("plugin.wasm");
        assert!(entry.exists(), "安装后入口文件应在磁盘上");
        std::fs::remove_file(&entry).expect("删掉入口文件，模拟包被外部破坏");

        let error = runtime
            .block_on(async { remove(id, Some(&db)).await })
            .expect_err("入口文件缺失时卸载必须报 409，而不是 200");
        assert_eq!(error.status, 409, "残留状态要用 409: {}", error.message);
        assert!(
            error.message.contains("入口文件") && error.message.contains("残留"),
            "错误要说明入口缺失与残留: {}",
            error.message
        );
        assert!(
            super::super::list_packs().iter().any(|pack| pack.id == id),
            "被拒的卸载不能静默清掉注册表登记"
        );
    }

    // ── ⑦ 先判大小再读归档（S3-07）────────────────────────────

    #[test]
    fn archive_larger_than_limit_is_rejected_before_read() {
        let relative = "archives/oversize.zip";
        let path = store_dir().join(relative);
        std::fs::create_dir_all(path.parent().expect("归档路径应有父目录")).expect("建归档目录");
        let file = std::fs::File::create(&path).expect("建超限归档");
        file.set_len(crate::server::core::plugin_host::packages::MAX_PACK_BYTES as u64 + 1)
            .expect("把归档扩到超限");
        drop(file);

        let entry = CatalogEntry {
            id: "oversize".into(),
            name: "oversize".into(),
            version: "1.0.0".into(),
            summary: String::new(),
            readme: String::new(),
            archive: relative.into(),
            sha256: "0".repeat(64),
            signature: None,
            permissions: Vec::new(),
        };
        let error = read_archive(&entry).expect_err("超过上限的归档必须在读入前被拒");
        assert_eq!(error.status, 400, "超限属于校验失败: {}", error.message);
        assert!(error.message.contains("上限"), "错误要说明大小上限: {}", error.message);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn install_when_requested_version_is_stale_is_a_conflict() {
        seed_store(&[("store-version-pin", "2.0.0", None)]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-pin");
        let outcome = crate::test_support::runtime().block_on(async {
            install("store-version-pin", Some("1.5.0"), Some(&db), ApplyMode::RegistryOnly).await
        });
        assert_eq!(outcome.expect_err("版本对不上必须 409").status, 409);
        assert!(!plugin_dir("store-version-pin").exists(), "版本冲突不能落盘");
    }

    #[test]
    fn unknown_id_is_not_found() {
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-missing");
        let detail = detail_json("no-such-plugin");
        assert_eq!(detail.expect_err("目录里没有必须 404").status, 404);
        let outcome = crate::test_support::runtime().block_on(async {
            install("no-such-plugin", None, Some(&db), ApplyMode::RegistryOnly).await
        });
        assert_eq!(outcome.expect_err("目录里没有必须 404").status, 404);
    }

    // ── ④ 目录条目损坏 ────────────────────────────────────────

    #[test]
    fn corrupt_catalog_entries_are_skipped_without_panicking() {
        let root = store_dir();
        std::fs::create_dir_all(&root).expect("建商店目录");
        let index = json!({
            "plugins": [
                // 缺 archive / sha256
                { "id": "broken-missing", "name": "缺字段", "version": "1.0.0" },
                // 缺 id
                { "version": "1.0.0", "archive": "a.zip", "sha256": "00" },
                // sha256 不是 64 位十六进制
                { "id": "broken-digest", "version": "1.0.0", "archive": "b.zip", "sha256": "zz" },
                // id 字符集非法
                { "id": "Broken/Id", "version": "1.0.0", "archive": "c.zip", "sha256": "00" },
                // 完全不是对象
                "not-an-object",
                // 一条好的
                {
                    "id": "fine",
                    "name": "正常条目",
                    "version": "1.0.0",
                    "summary": "ok",
                    "archive": "archives/fine.zip",
                    "sha256": "1111111111111111111111111111111111111111111111111111111111111111"
                }
            ]
        });
        std::fs::write(index_path(), serde_json::to_string(&index).unwrap()).expect("写索引");

        let entries = catalog();
        assert_eq!(entries.len(), 1, "只应留下一条合法条目");
        assert_eq!(entries[0].id, "fine");
        assert!(find("broken-missing").is_none(), "缺字段的条目不能被当成存在");
        assert!(detail_json("broken-missing").is_err(), "缺字段条目的详情要 404 而不是 panic");
        // 目录响应照样能出（空 items 也是合法响应）
        let body = catalog_json();
        assert!(body["items"].is_array());
    }

    #[test]
    fn unreadable_or_malformed_index_is_an_empty_catalog() {
        let root = store_dir();
        std::fs::create_dir_all(&root).expect("建商店目录");
        // 「索引不存在」走内置目录，见 catalog_falls_back_to_builtin_when_file_is_missing；
        // 这条只守「文件在但读不懂」的老口径：坏配置退化成空商店，不是 500。
        std::fs::write(index_path(), "{ this is not json").expect("写坏索引");
        assert!(catalog().is_empty(), "坏索引 = 空目录（不是 panic / 500）");
        std::fs::write(index_path(), "{\"plugins\": 42}").expect("写错形状");
        assert!(catalog().is_empty(), "plugins 不是数组 = 空目录");
    }

    #[test]
    fn archive_outside_the_store_is_rejected() {
        let entry = CatalogEntry {
            id: "escape".into(),
            name: "escape".into(),
            version: "1.0.0".into(),
            summary: String::new(),
            readme: String::new(),
            archive: "../../etc/passwd".into(),
            sha256: "0".repeat(64),
            signature: None,
            permissions: Vec::new(),
        };
        let error = read_archive(&entry).expect_err("越界归档必须被拒");
        assert_eq!(error.status, 400);
        assert!(error.message.contains(".."), "错误要指出越界: {}", error.message);
    }

    // ── ⑧ 目录权限必须覆盖包内能力（S3-04）──────────────────────

    #[test]
    fn catalog_under_reporting_permissions_is_rejected_without_writing() {
        let id = "store-perm-under";
        seed_permissions_store(id, "1.0.0", &["http.v1", "settings.v1"], &["http.v1"]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-perm-under");

        let outcome = crate::test_support::runtime().block_on(async {
            install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await
        });

        let error = outcome.expect_err("目录少报权限必须拒绝安装");
        assert_eq!(error.status, 400, "少报属于校验失败: {}", error.message);
        assert!(
            error.message.contains("目录声明 1 项") && error.message.contains("包内实际 2 项"),
            "文案要写清目录声明几项、包内实际几项: {}",
            error.message
        );
        assert!(
            error.message.contains("settings.v1"),
            "缺少的能力要逐条列出来: {}",
            error.message
        );
        // 不落盘：`plugins/` 下没有包目录、没有暂存包目录、没有归档缓存、没有登记
        assert!(!plugin_dir(id).exists(), "被拒的安装不能在 plugins/ 下留任何文件");
        let staging = super::super::install::plugins_dir().join(".staging");
        let leftovers = std::fs::read_dir(&staging).map(|entries| entries.count()).unwrap_or(0);
        assert_eq!(leftovers, 0, "被拒的安装不能留下暂存包目录");
        assert!(!archives_dir(id).exists(), "被拒的安装不能留下归档缓存");
        assert!(
            super::super::list_packs().iter().all(|pack| pack.id != id),
            "被拒的安装不能进注册表"
        );
        assert!(record(Some(&db), id).is_none(), "被拒的安装不能写安装记录");
    }

    #[test]
    fn catalog_over_reporting_permissions_still_installs() {
        let id = "store-perm-over";
        seed_permissions_store(id, "1.0.0", &["http.v1"], &["http.v1", "settings.v1"]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-perm-over");

        let installed = crate::test_support::runtime().block_on(async {
            install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await
        });

        assert_eq!(installed.expect("目录多报只是显示得更谨慎，不能拦安装"), "1.0.0");
        assert!(installed_status(id).installed, "多报的包应真的装上");
        assert!(
            plugin_dir(id).join("1.0.0").join("plugin.wasm").exists(),
            "多报的包要真的落盘"
        );
    }

    #[test]
    fn detail_permissions_come_from_catalog_before_install() {
        let id = "store-perm-detail-catalog";
        seed_permissions_store(id, "1.0.0", &["http.v1"], &["http.v1", "settings.v1"]);

        let detail = detail_json(id).expect("目录里有条目，详情应可读");

        assert_eq!(detail["installed"], json!(false));
        assert_eq!(
            detail["permissions"],
            json!(["http.v1", "settings.v1"]),
            "没装时包内清单还不存在，只能转述目录条目"
        );
        assert_eq!(detail["permissionsUnverified"], json!(false), "没装不算核对失败");
    }

    #[test]
    fn detail_permissions_come_from_package_after_install() {
        let id = "store-perm-detail-pack";
        // 目录多报：装得进去；装完之后详情必须以包内清单为准，而不是目录那份。
        seed_permissions_store(id, "1.0.0", &["http.v1"], &["http.v1", "settings.v1"]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-perm-detail-pack");
        crate::test_support::runtime()
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("多报应允许安装");

        let detail = detail_json(id).expect("装完之后详情应可读");

        assert_eq!(detail["installed"], json!(true));
        assert_eq!(
            detail["permissions"],
            json!(["http.v1"]),
            "已安装时权限必须来自包内 wasm.json，而不是目录那份多报的"
        );
        assert_eq!(detail["permissionsUnverified"], json!(false), "包内清单可解析，不该标未核对");
    }

    #[test]
    fn detail_marks_permissions_unverified_when_package_manifest_is_broken() {
        let id = "store-perm-broken";
        seed_permissions_store(id, "1.0.0", &["http.v1"], &["http.v1"]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-perm-broken");
        crate::test_support::runtime()
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        // 装完之后把包内清单改成非法 JSON：模拟「装了但读不出来」。
        std::fs::write(plugin_dir(id).join("1.0.0").join("wasm.json"), "{ not json")
            .expect("破坏包内清单");

        let detail = detail_json(id).expect("详情本身仍应可读");

        assert_eq!(detail["permissions"], json!([]), "读不到时给空数组");
        assert_eq!(
            detail["permissionsUnverified"],
            json!(true),
            "必须显式标出未核对 —— 静默当「无权限」正好是这次要修的毛病"
        );
    }

    // ── ⑨ 目录缺失 → 内置目录（手机端第一次打开商店）───────────────

    #[test]
    fn catalog_falls_back_to_builtin_when_file_is_missing() {
        let root = store_dir();
        std::fs::create_dir_all(&root).expect("建商店目录");
        // 前一条用例可能留下索引；这里要的是「文件不存在」这一档。
        let _ = std::fs::remove_file(index_path());

        let entries = catalog();

        assert!(!entries.is_empty(), "缺 index.json 时应回落到内置目录，而不是空列表");
        assert!(
            entries.iter().any(|entry| entry.id == "example-hello"),
            "内置目录要有 example-hello：{:?}",
            entries.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>()
        );
        assert!(
            entries.iter().any(|entry| entry.id == "example-echo"),
            "内置目录要有 example-echo"
        );
        // 详情也走同一份目录：否则列表点得进去、详情却 404。
        assert!(detail_json("example-hello").is_ok(), "内置条目的详情应可读");
    }

    #[test]
    fn empty_catalog_file_is_not_replaced_by_builtin() {
        let root = store_dir();
        std::fs::create_dir_all(&root).expect("建商店目录");
        std::fs::write(index_path(), "{\"plugins\": []}").expect("写空目录");

        let entries = catalog();

        assert!(
            entries.is_empty(),
            "文件存在且 plugins 为空 = 用户明确说「没有插件」，不能塞内置条目：{:?}",
            entries.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>()
        );
    }

    #[test]
    fn builtin_entries_parse_like_a_real_catalog() {
        let entries = builtin_catalog();

        assert_eq!(entries.len(), 2, "内置目录保持与 example/index.json 同形的两条示例");
        let mut ids = BTreeSet::new();
        for entry in &entries {
            assert!(ids.insert(entry.id.clone()), "内置目录 id 不能重复：{}", entry.id);
            assert_eq!(entry.id, entry.id.to_ascii_lowercase(), "id 必须是小写");
            assert!(is_sha256_hex(&entry.sha256), "sha256 必须是 64 位十六进制：{}", entry.sha256);
            assert!(entry.archive.starts_with("packs/"), "内置归档放在 packs/ 下：{}", entry.archive);
            // 内置目录**不伪造可安装的包**：归档必须落在商店目录内、且此刻不存在，
            // 这样「安装」会明确失败，用户会去读 readme 里「把包放到 packs/」那段。
            let archive = archive_path(&entry.archive).expect("内置 archive 必须是商店目录内的路径");
            assert!(
                !archive.exists(),
                "内置目录不能声称归档已存在（会让人以为点一下就能装）：{}",
                archive.display()
            );
            assert!(
                entry.summary.contains("示例条目"),
                "summary 要写明这是示例条目：{}",
                entry.summary
            );
            assert!(
                entry.readme.contains("packs/"),
                "readme 要写清把包放到 packs/ 才能装：{}",
                entry.readme
            );
        }
    }
}
