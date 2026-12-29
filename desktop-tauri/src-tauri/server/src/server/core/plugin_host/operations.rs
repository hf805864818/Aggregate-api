//! 插件下载任务在服务端执行，进度按包 id 隔离；下载后自动验签、安装并热加载。

use std::collections::{BTreeMap, HashMap};
use std::sync::{atomic::{AtomicU64, Ordering}, Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{Mutex as AsyncMutex, MutexGuard};

use super::{catalog, packages, update};
use crate::server::core::task_state::{self, Claim, ManualBackoff};
use crate::server::logging;

mod activation;
mod management;
mod policy;
pub use management::{change, PackChange};
use policy::InstallPolicy;

static OPERATION_SEQUENCE: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchTimeout {
    pub running_version: Option<String>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Operation {
    pub id: String,
    pub operation_id: String,
    pub action: String,
    pub stage: String,
    pub active: bool,
    pub done: bool,
    pub received: u64,
    pub total: u64,
    pub percent: Option<f64>,
    pub version: String,
    pub required: bool,
    pub required_version: Option<String>,
    pub error: Option<String>,
    pub host_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub switch_timeout: Option<SwitchTimeout>,
    pub updated_at: i64,
    pub result: Option<Value>,
}

fn tasks() -> &'static Mutex<BTreeMap<String, Operation>> {
    static TASKS: OnceLock<Mutex<BTreeMap<String, Operation>>> = OnceLock::new();
    TASKS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn mutation_lock() -> &'static AsyncMutex<()> {
    static LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| AsyncMutex::new(()))
}

pub async fn mutation_guard() -> MutexGuard<'static, ()> {
    mutation_lock().lock().await
}

fn record_key(id: &str) -> String {
    format!("pluginOperation:{id}")
}

fn operation_id() -> String {
    format!("{}-{}-{}", std::process::id(), logging::now_ms(), OPERATION_SEQUENCE.fetch_add(1, Ordering::Relaxed))
}

pub struct OperationGuard {
    id: String,
    operation_id: String,
    guard: Option<task_state::RunGuard>,
    policy: InstallPolicy,
}

impl OperationGuard {
    pub fn finish(mut self, result: Result<&Value, &String>) {
        if let Some(guard) = self.guard.take() {
            finish_operation(&self.id, result, guard, self.policy);
        }
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        let current = tasks().lock().ok().is_some_and(|tasks| tasks.get(&self.id)
            .is_some_and(|operation| operation.active && operation.operation_id == self.operation_id));
        if current {
            if let Some(guard) = self.guard.take() {
                let error = "插件安装任务中断，请刷新后查看插件状态再重试".to_string();
                finish_operation(&self.id, Err(&error), guard, self.policy);
            }
        }
    }
}

fn mutate(id: &str, update: impl FnOnce(&mut Operation)) {
    if let Ok(mut tasks) = tasks().lock() {
        if let Some(task) = tasks.get_mut(id) {
            task.updated_at = logging::now_ms();
            update(task);
        }
    }
}

fn persist(id: &str) {
    let operation = tasks().lock().ok().and_then(|tasks| tasks.get(id).cloned());
    if let Some(operation) = operation {
        if let Ok(value) = serde_json::to_value(operation) {
            let _ = task_state::store_value(&record_key(id), value);
        }
    }
}

pub(super) fn set_stage(id: &str, stage: &str) {
    let changed = tasks().lock().map(|mut tasks| {
        let Some(task) = tasks.get_mut(id) else { return false };
        if task.stage == stage { return false; }
        task.stage = stage.to_string();
        task.percent = None;
        task.updated_at = logging::now_ms();
        true
    }).unwrap_or(false);
    if changed { persist(id); }
}

pub fn active(id: &str) -> bool {
    tasks()
        .lock()
        .ok()
        .and_then(|tasks| tasks.get(id).map(|task| task.active))
        .unwrap_or(false)
}

pub(crate) fn active_for_provider(provider: &str) -> bool {
    super::provider_pack(provider).is_some_and(|id| active(&id))
}

pub fn snapshot() -> Value {
    snapshot_with_states(&task_state::read_all().unwrap_or_default())
}

/// 精简操作结果中缓存的包摘要，剔除体积庞大的内联图标与清单冗余字段，
/// 仅保留界面提示与状态同步需要的核心元数据，避免把几十 KB 图标重复写进数据库和列表响应。
fn slim_operation_pack(pack: &Value) -> Value {
    let Some(obj) = pack.as_object() else {
        return pack.clone();
    };
    let mut slim = serde_json::Map::new();
    for key in ["id", "name", "version", "enabled", "signed", "providers"] {
        if let Some(val) = obj.get(key) {
            slim.insert(key.to_string(), val.clone());
        }
    }
    Value::Object(slim)
}

fn slim_operation_result(result: Option<&Value>) -> Option<Value> {
    let result = result?;
    let Some(obj) = result.as_object() else {
        return Some(result.clone());
    };
    let mut out = serde_json::Map::new();
    if let Some(notice) = obj.get("installNotice") {
        out.insert("installNotice".to_string(), notice.clone());
    }
    if let Some(pack) = obj.get("pack") {
        if !pack.is_null() {
            out.insert("pack".to_string(), slim_operation_pack(pack));
        }
    }
    Some(Value::Object(out))
}

pub fn snapshot_with_states(states: &HashMap<String, task_state::TaskState>) -> Value {
    let mut operations = tasks()
        .lock()
        .map(|tasks| tasks.clone())
        .unwrap_or_default();
    for operation in operations.values_mut() {
        operation.result = slim_operation_result(operation.result.as_ref());
    }
    for (key, state) in states {
        let Some(id) = key.strip_prefix("pluginOperation:") else {
            continue;
        };
        if operations.contains_key(id) {
            continue;
        }
        let Some(value) = &state.value else {
            continue;
        };
        let Ok(mut operation) = serde_json::from_value::<Operation>(value.clone()) else {
            continue;
        };
        if operation.active {
            operation.active = false;
            operation.stage = "failed".to_string();
            operation.error = Some("上次插件安装中断，请重试".to_string());
        } else {
            // 旧记录里的 updatedAt 是最后一次进度的时间，任务排期另存了真正的结束时间。
            operation.updated_at = operation.updated_at.max(state.last_run_at);
        }
        operation.result = None;
        operations.insert(id.to_string(), operation);
    }
    json!({ "operations": operations.into_values().collect::<Vec<_>>() })
}

pub async fn install_prepared(prepared: packages::PreparedPack) -> Result<Value, String> {
    let (_, task) = spawn_prepared(prepared)?;
    task.await.map_err(|error| format!("插件安装任务中断：{error}"))?
}

pub fn start_prepared(prepared: packages::PreparedPack) -> Result<Operation, String> {
    spawn_prepared(prepared).map(|(operation, _)| operation)
}

fn spawn_prepared(prepared: packages::PreparedPack) -> Result<(Operation, tokio::task::JoinHandle<Result<Value, String>>), String> {
    let id = prepared.id().to_string();
    let guard = claim_operation(&id, InstallPolicy::Manual)?;
    let operation = Operation {
        id: id.clone(), operation_id: operation_id(), action: "install".to_string(), stage: "waiting".to_string(), active: true,
        version: prepared.record(&super::PackRegistry::load()).version,
        updated_at: logging::now_ms(), ..Default::default()
    };
    tasks().lock().map_err(|_| "插件任务状态不可用".to_string())?.insert(id.clone(), operation.clone());
    persist(&id);
    let guard = OperationGuard { id, operation_id: operation.operation_id.clone(), guard: Some(guard), policy: InstallPolicy::Manual };
    let task = crate::spawn_task(async move {
        let result = activation::install(prepared, None).await;
        guard.finish(result.as_ref());
        result
    });
    Ok((operation, task))
}

pub fn start_cached(
    id: &str,
    action: &str,
    target: &str,
    version: &str,
    platform: &Value,
    automatic: bool,
) -> Result<Operation, String> {
    start_cached_with_wait(id, action, target, version, platform, automatic).map(|(operation, _)| operation)
}

pub(crate) fn start_cached_with_wait(
    id: &str,
    action: &str,
    target: &str,
    version: &str,
    platform: &Value,
    automatic: bool,
) -> Result<(Operation, tokio::task::JoinHandle<Result<Value, String>>), String> {
    if target != super::host_target() && target != super::wasm::manifest::TARGET {
        return Err("只能安装当前网关平台的插件包".to_string());
    }
    if platform["target"] != super::wasm::manifest::TARGET {
        return Err(super::support::LEGACY_REASON.to_string());
    }
    let asset = update::PackAsset {
        version: version.to_string(),
        name: update::asset_name(id, version, platform["target"].as_str().unwrap_or(target)),
        url: platform["url"].as_str().unwrap_or("").to_string(),
        size: platform["size"].as_u64().unwrap_or(0),
        page: String::new(),
        require_signed: true,
        sha256: platform["sha256"].as_str().map(str::to_string),
    };
    let policy = if automatic {
        InstallPolicy::Automatic(super::settings::current().channels())
    } else {
        InstallPolicy::Manual
    };
    start_asset_with_wait(id, action, asset, policy)
}

fn claim_operation(id: &str, policy: InstallPolicy) -> Result<task_state::RunGuard, String> {
    if active(id) { return Err("这个插件正在下载或安装".to_string()); }
    match task_state::claim(
        &record_key(id), 60_000, true,
        if policy.automatic() { ManualBackoff::Respect } else { ManualBackoff::Bypass },
        0,
    )? {
        Claim::Acquired(guard) => Ok(guard),
        Claim::Deferred(state) => Err(state.waiting_message()),
    }
}

/// 开始一次**不启宿主**的手动操作（定时任务脚本包的安装就是这一类）。
///
/// ── 为什么单独开这个口子 ──────────────────────────────────────
/// 这类包不落 `plugins/`、也不进宿主（见 `store::install_task_entry`），所以用不上
/// [`spawn_prepared`] / [`start_asset_with_wait`]。但它和宿主包共用同一条判据：
/// **同一个包 id 同时只允许一个安装任务**。以前这类安装既不 claim 也不记
/// operation，于是并发上传同一个包时谁最后写完谁赢，`/api/plugins/progress`
/// 里也完全看不到这条安装。这里把 [`claim_operation`] 的租约（默认 60 秒间隔、
/// 心跳续租）与 `Operation` 记录一起交给调用方，收尾统一走
/// [`OperationGuard::finish`]，中途被丢弃时由 `Drop` 记成「中断」。
pub fn begin(id: &str, action: &str, version: &str) -> Result<OperationGuard, String> {
    let guard = claim_operation(id, InstallPolicy::Manual)?;
    let operation = Operation {
        id: id.to_string(),
        operation_id: operation_id(),
        action: action.to_string(),
        stage: "installing".to_string(),
        active: true,
        version: version.to_string(),
        updated_at: logging::now_ms(),
        ..Default::default()
    };
    let operation_id = operation.operation_id.clone();
    tasks()
        .lock()
        .map_err(|_| "插件任务状态不可用".to_string())?
        .insert(id.to_string(), operation);
    persist(id);
    Ok(OperationGuard {
        id: id.to_string(),
        operation_id,
        guard: Some(guard),
        policy: InstallPolicy::Manual,
    })
}


fn finish_operation(
    id: &str,
    result: Result<&Value, &String>,
    guard: task_state::RunGuard,
    _policy: InstallPolicy,
) {
    let success = result.is_ok_and(|result| result["hostError"].is_null());
    let mut value = Value::Null;
    mutate(id, |operation| {
        operation.active = false;
        operation.done = success;
        operation.stage = if success { "done" } else { "failed" }.to_string();
        operation.percent = success.then_some(100.0);
        match result {
            Ok(result) => operation.host_error = result["hostError"].as_str().map(str::to_string),
            Err(error) => operation.error = Some(error.clone()),
        }
        operation.result = result.ok().map(|result| {
            let mut out = serde_json::Map::new();
            out.insert("installNotice".to_string(), result["installNotice"].clone());
            if !result["pack"].is_null() {
                out.insert("pack".to_string(), slim_operation_pack(&result["pack"]));
            }
            Value::Object(out)
        });
        value = serde_json::to_value(&*operation).unwrap_or(Value::Null);
    });
    let message = value["error"].as_str().or_else(|| value["hostError"].as_str())
        .unwrap_or("插件安装完成").to_string();
    if !success { logging::log("[Plugin]", &message); }
    let _ = guard.finish(success, message, Some(value), 0, 60_000);
}

fn start_asset(
    id: &str,
    action: &str,
    asset: update::PackAsset,
    policy: InstallPolicy,
) -> Result<Operation, String> {
    start_asset_with_wait(id, action, asset, policy).map(|(operation, _)| operation)
}

fn start_asset_with_wait(
    id: &str,
    action: &str,
    asset: update::PackAsset,
    policy: InstallPolicy,
) -> Result<(Operation, tokio::task::JoinHandle<Result<Value, String>>), String> {
    policy.validate(id, &asset)?;
    // 官方包只认官网受控下载路径；「目录没有版本、按仓库 Release 解析出来」的那条
    // 资产在 GitHub 上，按第三方公网 HTTPS 那一套校验（禁私网 / 禁明文 / 限跳转）。
    if crate::server::core::update::website::plugin_download_url(&asset.url) {
        crate::server::core::update::assert_downloadable(&asset.url).map_err(|error| error.message)?;
    } else {
        super::third_party::net::validate_public_https_url(&asset.url)?;
    }
    let guard = claim_operation(id, policy)?;
    let operation = Operation {
        id: id.to_string(),
        operation_id: operation_id(),
        action: action.to_string(),
        stage: "downloading".to_string(),
        active: true,
        version: asset.version.clone(),
        required: false,
        required_version: None,
        updated_at: logging::now_ms(),
        ..Default::default()
    };
    tasks()
        .lock()
        .map_err(|_| "插件任务状态不可用".to_string())?
        .insert(id.to_string(), operation.clone());
    persist(id);
    let id = id.to_string();
    let guard = OperationGuard { id: id.clone(), operation_id: operation.operation_id.clone(), guard: Some(guard), policy };
    let handle = crate::spawn_task(async move {
        let result = run(&id, &asset, policy).await;
        guard.finish(result.as_ref());
        result
    });
    Ok((operation, handle))
}

/// 下载插件包：官方包走官网受控路径，按仓库 Release 解析出来的资产走第三方公网读取。
///
/// ── 为什么允许后一种（B）──────────────────────────────────────
/// 那条路径的资产直接来自 GitHub Releases（`browser_download_url`），构造不出官网
/// 镜像地址；而它的真实性不由「下载域名」保证，由后面的可信签名校验保证 ——
/// `start_cached` 一直按 `require_signed = true` 准备包，这一点一个字没动。
/// 这里只把**地址校验**换成第三方那套（强制 HTTPS、禁私网、限大小、限跳转）。
/// `progress` 要带 `Send`：官网那条分支把回调转手给 `update::download`，而它在 main 上
/// 的签名是 `impl FnMut(u64, u64) + Send`（镜像兜底要把下载跑在可跨线程的 future 里）。
/// 调用点 `run()` 传的闭包只捕获 `&str`，本来就满足；这里只是把要求写进类型。
async fn download_asset(
    asset: &update::PackAsset,
    progress: impl FnMut(u64, u64) + Send,
) -> Result<Vec<u8>, String> {
    download_asset_with_limit(asset, packages::MAX_PACK_BYTES as u64, progress).await
}

/// 官方定时任务包的下载：与 [`download_asset`] 同一条判据，体积上限换成任务
/// 脚本包的 2 MiB（与 `third_party::catalog::MAX_TASK_ZIP_BYTES` 同值）。
pub(crate) async fn download_task_asset(
    asset: &update::PackAsset,
    progress: impl FnMut(u64, u64) + Send,
) -> Result<Vec<u8>, String> {
    download_asset_with_limit(asset, 2 * 1024 * 1024, progress).await
}

async fn download_asset_with_limit(
    asset: &update::PackAsset,
    max_bytes: u64,
    mut progress: impl FnMut(u64, u64) + Send,
) -> Result<Vec<u8>, String> {
    if crate::server::core::update::website::plugin_download_url(&asset.url) {
        return update::download(asset, progress).await;
    }
    if asset.size > max_bytes {
        return Err(format!(
            "插件包超过 {} MiB 上限",
            max_bytes / (1024 * 1024)
        ));
    }
    progress(0, asset.size);
    let (bytes, _) = super::third_party::net::fetch_public_bytes(
        &asset.url,
        "application/octet-stream",
        max_bytes as usize,
        90_000,
    )
    .await?;
    progress(bytes.len() as u64, asset.size.max(bytes.len() as u64));
    if let Some(expected) = asset.sha256.as_ref() {
        if !super::install::sha256_hex(&bytes).eq_ignore_ascii_case(expected) {
            return Err("下载到的插件包 SHA-256 与 Release 记录不一致，已拒绝使用".to_string());
        }
    }
    Ok(bytes)
}

async fn run(
    id: &str,
    asset: &update::PackAsset,
    policy: InstallPolicy,
) -> Result<Value, String> {
    let bytes = download_asset(asset, |received, total| {
        mutate(id, |task| {
            task.received = received;
            task.total = total;
            task.percent = if total > 0 {
                Some((received as f64 / total as f64 * 100.0).min(100.0))
            } else {
                None
            };
        });
    })
    .await?;
    mutate(id, |task| {
        task.stage = "verifying".to_string();
        task.percent = None;
    });
    persist(id);
    let expected_id = id.to_string();
    let version = asset.version.clone();
    let require_signed = policy.signed() || asset.require_signed;
    let prepared = tokio::task::spawn_blocking(move || {
        packages::prepare(&bytes, Some(&expected_id), Some(&version), require_signed)
    })
    .await
    .map_err(|error| format!("插件校验任务中断：{error}"))??;
    policy.validate(id, asset)?;
    set_stage(id, "waiting");
    activation::install(prepared, Some((policy, asset.clone()))).await
}

/// 用「已解析好的目录条目」开始一次安装 / 更新。
///
/// `entry` 来自 [`catalog::resolve_install_entry`]：调用方（`api::plugins`）先把 id
/// 在**全部**已缓存目录里解析成具体条目，再把官方目录命中的那一条交到这里。
///
/// ── 为什么版本可以晚一步解析（B）───────────────────────────────
/// 官网目录 `catalog.json` 现在 51 条全部 `version: null`（版本只在各自 GitHub
/// Releases 里）。旧代码在这一格直接报「当前通道暂无可安装的版本」，手机端详情页
/// 就永久显示「这个插件在目录里没有版本，暂时无法安装」。现在改成：目录没给版本
/// 时按 `repository` 现查一次 releases，解析失败才报错，且报的是解析失败的原因
/// （GitHub 不可达 / 没有本平台资产）。
pub(crate) async fn start_with_entry(
    id: &str,
    action: &str,
    target: &str,
    entry: Value,
) -> Result<Operation, String> {
    if target != super::host_target() && target != super::wasm::manifest::TARGET {
        return Err("只能安装当前网关平台的插件包".to_string());
    }
    let packs = super::list_packs();
    let pack = packs.iter().find(|pack| pack.id == id);
    if action == "update" && pack.is_none() {
        return Err("还没有安装这个插件包".to_string());
    }
    if action == "update" && pack.is_some_and(|pack| pack.support_state == super::PackSupportState::LegacyUnsupported) {
        return Err(super::support::LEGACY_REASON.to_string());
    }
    let version_in_entry = entry["version"].as_str().filter(|version| !version.is_empty());
    // 目录明确报错**且给了版本号**时才直接拒（典型的协议 / ABI 不兼容）。
    // 没有版本的那一样不走这里 —— 见下面 `resolve_release_platform` 的说明。
    // OEM 三层安装：entry 由调用方（api::plugins / resolve_install_entry）解析传入，
    // 上游 v3.6.9 在这里补的目录 TTL 刷新由调用方的 catalog::refresh 覆盖，不重复做。
    if entry["error"] == true && version_in_entry.is_some() {
        return Err(entry["reason"]
            .as_str()
            .unwrap_or("插件更新检查失败")
            .to_string());
    }
    if entry["hostCompatible"] == false || entry["upgradeAppRequired"] == true {
        return Err(entry["compatibilityReason"]
            .as_str()
            .filter(|text| !text.is_empty())
            .unwrap_or("当前主程序版本过低，请升级主程序后再安装")
            .to_string());
    }
    let (version, platform) = match version_in_entry {
        Some(version) => (
            version.to_string(),
            entry["platforms"]
                .as_array()
                .and_then(|items| items.iter().find(|item| item["target"] == super::wasm::manifest::TARGET))
                .ok_or_else(|| "当前平台暂无安装包".to_string())?
                .clone(),
        ),
        None => match catalog::resolve_release_platform(id, &entry).await {
            Ok(resolved) => resolved,
            Err(error) => {
                // 目录自己也报过错时，它的原因（协议 / 附件格式 / 通道）比「解析不出来」
                // 更具体，优先把它还给界面。
                return Err(
                    entry["reason"]
                        .as_str()
                        .filter(|reason| entry["error"] == true && !reason.is_empty())
                        .map(str::to_string)
                        .unwrap_or(error),
                );
            }
        },
    };
    if action == "update"
        && pack.is_some_and(|pack| {
            crate::server::core::update::compare_versions(&version, &pack.version) != Some(1)
        })
    {
        return Err("已经是最新版本".to_string());
    }
    start_cached(id, action, target, &version, &platform, false)
}

pub async fn start(id: &str, action: &str, target: &str) -> Result<Operation, String> {
    // 旧入口：只解析官方目录（社区 / 自定义源由 `api::plugins::start_operation` 分流
    // 到第三方安装管线）。错误文案仍然写清查过哪几层，不再谎称「索引里没有」。
    let lookup = catalog::resolve_install_entry(id, Some("official")).await?;
    let entry = lookup
        .hit
        .map(|hit| hit.entry().clone())
        .ok_or_else(|| {
            catalog::missing_entry_message(id, &catalog::SearchedCatalogs::official_only())
        })?;
    start_with_entry(id, action, target, entry).await
}
