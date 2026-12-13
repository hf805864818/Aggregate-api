//! 插件商店和更新检查共用官网目录与持久化缓存。

use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::{json, Value};
use futures::{stream, StreamExt};
use tokio::sync::Notify;

use super::{settings, update};
use crate::server::core::task_state::{self, Claim, ManualBackoff};
use crate::server::core::update::UpdateError;
use crate::server::logging;

const GATEWAY_VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn key() -> String {
    key_for(settings::current().channels())
}

fn key_for(channels: crate::server::config::UpdateChannels) -> String {
    format!("pluginCatalog:{}:{}", update::INDEX_SOURCE, channels.key())
}

fn signal() -> &'static Notify {
    static SIGNAL: OnceLock<Notify> = OnceLock::new();
    SIGNAL.get_or_init(Notify::new)
}

pub fn wake() {
    signal().notify_one();
}

pub fn clear_cooldown() {
    for channel in ["stable", "beta", "both"] {
        let _ =
            task_state::clear_cooldown(&format!("pluginCatalog:{}:{channel}", update::INDEX_SOURCE));
    }
    wake();
}

pub fn invalidate_channel() {
    let _ = task_state::store_value(&key(), json!({ "plugins": [], "invalidated": true }));
}

pub fn schedule_now() {
    let _ = task_state::schedule_now(&key());
    wake();
}

pub fn reschedule(interval_ms: i64) {
    for channel in ["stable", "beta", "both"] {
        let _ = task_state::reschedule(
            &format!("pluginCatalog:{}:{channel}", update::INDEX_SOURCE),
            interval_ms,
        );
    }
    wake();
}

pub fn snapshot() -> Value {
    snapshot_for(settings::current().channels())
}

fn snapshot_for(channels: crate::server::config::UpdateChannels) -> Value {
    let state = task_state::read(&key_for(channels)).unwrap_or_default();
    snapshot_from_state(channels, &state)
}

pub fn snapshot_with_states(states: &HashMap<String, task_state::TaskState>) -> Value {
    let channels = settings::current().channels();
    let default = task_state::TaskState::default();
    let state = states.get(&key_for(channels)).unwrap_or(&default);
    snapshot_from_state(channels, state)
}

fn retain_wasm_platforms(item: &mut Value) {
    let expected = if item["category"].as_str() == Some("scheduled_task") {
        crate::server::core::task_plugins::types::TASK_SCRIPT_TARGET
    } else {
        super::wasm::manifest::TARGET
    };
    if let Some(platforms) = item["platforms"].as_array_mut() {
        let had_assets = !platforms.is_empty();
        platforms.retain(|platform| platform["target"] == expected);
        if had_assets && platforms.is_empty() && item["error"] != true {
            item["reason"] = json!(super::support::LEGACY_REASON);
        }
    }
}

/// 官方条目没有发布版本时，标注成「安装时按仓库最新 Release 解析」（B）。
///
/// ── 为什么不是「暂时无法安装」──────────────────────────────────
/// `catalog.json` 现在 51 条全部 `version: null`：官网不在目录里写版本，版本只
/// 存在于各自的 GitHub Releases。旧文案把这件事说成「当前通道暂无可安装的版本」，
/// 界面据此画成死路（手机端详情页那颗灰按钮）。这里把状态改成可区分的标记：
/// `installMode: "latest_release"` + `latestRelease: null`（真正解析发生在安装
/// 时，见 [`resolve_release_platform`]），界面就能把按钮画成「安装最新版」。
fn mark_unversioned_official(item: &mut Value) {
    if item["version"].as_str().is_some_and(|version| !version.is_empty()) {
        return;
    }
    // 注意这里**不看** `error`：官方目录「解析失败且没有可回退的旧版本」恰好就是
    // `error: true` + `version: null` 这一格（`fetch_catalog` 的 `Err` 分支只回填
    // 旧版本字段，没有旧版本就什么都不填）。它正是「没有版本」这条死路本身 ——
    // 只要还留着 `repository`，安装时就还能按仓库的 Release 现查一次。
    if item["repository"].as_str().is_none_or(str::is_empty) {
        return;
    }
    let Some(object) = item.as_object_mut() else { return };
    object.insert("installMode".to_string(), json!("latest_release"));
    object.insert("latestRelease".to_string(), Value::Null);
    // 旧缓存里带着这句「当前通道暂无可安装的版本」；留着它会让界面把可安装的条目
    // 说成不可安装，与 installMode 自相矛盾。
    if object.get("reason").and_then(Value::as_str) == Some("当前通道暂无可安装的版本") {
        object.insert("reason".to_string(), Value::Null);
    }
}

fn snapshot_from_state(channels: crate::server::config::UpdateChannels, state: &task_state::TaskState) -> Value {
    let mut result = state
        .value
        .clone()
        .unwrap_or_else(|| json!({ "plugins": [] }));
    let invalidated = result["invalidated"] == true || result.get("channels") != Some(&json!(channels));
    if invalidated {
        result["plugins"] = json!([]);
    }
    if let Some(object) = result.as_object_mut() {
        object.remove("gatewayVersion");
    }
    result["channels"] = json!(channels);
    if let Some(items) = result["plugins"].as_array_mut() {
        for item in items.iter_mut() {
            retain_wasm_platforms(item);
            mark_unversioned_official(item);
            if let Some(object) = item.as_object_mut() {
                object.remove("official");
                if let Some(Value::String(name)) = object.get_mut("name") {
                    *name = super::pack_view::display_name(name).to_string();
                }
                if let Some(Value::String(icon)) = object.get_mut("icon") {
                    *icon = super::icon_store::shrink_data_uri(icon);
                }
            }
        }
        items.sort_by(|left, right| left["order"].as_u64().unwrap_or(100).cmp(&right["order"].as_u64().unwrap_or(100))
            .then_with(|| left["id"].as_str().cmp(&right["id"].as_str())));
    }
    let stale = state.last_error.is_some() || invalidated;
    result["checked"] = json!(state.last_success_at > 0 && !invalidated);
    result["checkedAt"] = json!(state.last_success_at);
    result["lastAttemptAt"] = json!(state.last_attempt_at);
    result["retryAt"] = json!(state.retry_at);
    result["checking"] = json!(state.running());
    result["stale"] = json!(stale);
    result["current"] = json!(super::host_target());
    result["reason"] = json!(state.last_error);
    result["error"] = json!(state.last_error.is_some());
    result["available"] = json!(result["plugins"]
        .as_array()
        .is_some_and(|items| !items.is_empty()));
    let failure = result["plugins"].as_array().and_then(|items| items.iter().find(|item| item["error"] == true)).cloned();
    if let Some(failure) = failure.filter(|_| !stale) {
        result["error"] = json!(true);
        result["reason"] = failure.get("reason").cloned().unwrap_or(Value::Null);
    }
    result
}

/// 冷启动重试的底：缓存空且从未成功过时，两轮之间至少隔这么久。
///
/// 不设这个底，「空缓存就立刻跑」会在上游不可用时变成每 10 秒打一次 CDN
/// （`spawn` 的循环间隔）。60 秒够把「网关刚起来、网还没通」那种几秒级抖动
/// 抹平，又不至于让界面等一个完整的 20 分钟间隔。
const COLD_START_MIN_GAP_MS: i64 = 60_000;

/// 这一份缓存里到底有没有目录条目。
///
/// 只认 `plugins` 数组：`value` 存在但 `plugins` 为空（刷新成功、官网真的
/// 一条都没有）也算「空」—— 对界面来说这两种没有区别。
fn cache_is_empty(state: &task_state::TaskState) -> bool {
    state
        .value
        .as_ref()
        .and_then(|value| value["plugins"].as_array())
        .is_none_or(|items| items.is_empty())
}

pub(crate) fn claim_refresh(
    manual: bool,
) -> Result<(String, crate::server::config::UpdateChannels, Claim), String> {
    let settings = settings::current();
    let channels = settings.channels();
    let channel_key = key_for(channels);
    let interval = settings.interval * 60_000;
    // ── 空缓存 + 从未成功过 → 这一轮立刻跑（C2）────────────────────
    // 刚装好 / 刚升级的机器上这个键还没有值，而 `next_run_at` 可能已经落在
    // 未来：上一轮失败留下的冷却，或者 `reschedule()` 把排期推到了下一个
    // 间隔。那时后台循环每 10 秒拿一次 `Deferred` 空转，界面看到的就是
    // 「目录一直是空的」。这里把它当成手动触发（跳过普通排期与失败冷却），
    // 但**留 60 秒底** —— 上游真挂了仍然要退避，不能拿空缓存当免死金牌。
    let cold = !manual
        && task_state::read(&channel_key)
            .is_ok_and(|state| state.last_success_at == 0 && cache_is_empty(&state));
    let backoff = if manual || cold {
        ManualBackoff::Bypass
    } else {
        ManualBackoff::Respect
    };
    let min_gap = if cold { COLD_START_MIN_GAP_MS } else { 0 };
    let claim = task_state::claim(&channel_key, interval, manual || cold, backoff, min_gap)?;
    Ok((channel_key, channels, claim))
}

fn channel_label(channels: crate::server::config::UpdateChannels) -> &'static str {
    match (channels.stable, channels.beta) {
        (true, true) => "正式版 + beta 版",
        (false, true) => "仅 beta 版",
        _ => "仅正式版",
    }
}

pub(crate) async fn run_claimed_refresh(
    channel_key: String,
    channels: crate::server::config::UpdateChannels,
    manual: bool,
    guard: task_state::RunGuard,
    recorder: Option<crate::server::core::maintenance::storage::Recorder>,
) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let outcome = fetch_catalog(channels).await;
    let current_settings = settings::current();
    let interval = current_settings.interval * 60_000;
    if channel_key != key() {
        drop(guard);
        schedule_now();
        if let Some(recorder) = recorder {
            let raw = json!({
                "provider": "pluginCatalog",
                "providerLabel": "官网社区插件目录",
                "accountName": channel_label(channels),
                "status": "skipped",
                "changeLabel": "已切换通道",
                "message": "更新通道已切换，即将按新通道重新检查",
                "durationMs": started.elapsed().as_millis().min(i64::MAX as u128) as i64,
            });
            let item = crate::server::core::maintenance::types::item(&raw, 0, &HashMap::new());
            let _ = recorder.finish(vec![item], None);
        }
        return Ok(snapshot());
    }
    match outcome {
        Ok(mut value) => {
            value["channels"] = json!(channels);
            value["gatewayVersion"] = json!(GATEWAY_VERSION);
            let _ = task_state::store_value(&channel_key, value.clone());
            let upgrades = if !manual && current_settings.auto_check && current_settings.auto_update {
                apply_automatic_tracked(&value, channels).await
            } else {
                HashMap::new()
            };
            let partial = value["plugins"].as_array().is_some_and(|items| items.iter().any(|item| item["error"] == true));
            let summary = if partial { "插件列表已刷新，部分版本查询失败" } else { "插件检查完成" };
            guard.finish(true, summary.to_string(), Some(value.clone()), 0, interval)?;
            if let Some(recorder) = recorder {
                finish_maintenance_success(recorder, &value, channels, current_settings.auto_update, manual, &upgrades, started);
            }
            Ok(snapshot())
        }
        Err(error) => {
            let value = task_state::read(&channel_key)?.value.filter(Value::is_object)
                .unwrap_or_else(|| json!({ "plugins": [] }));
            let state = guard.finish(false, error.message.clone(), Some(value), 0, interval)?;
            if let Some(recorder) = recorder {
                let raw = json!({
                    "provider": "pluginCatalog",
                    "providerLabel": "官网社区插件目录",
                    "accountName": channel_label(channels),
                    "status": "failed",
                    "changeLabel": "检查失败",
                    "message": error.message,
                    "retryAt": state.retry_at,
                    "durationMs": started.elapsed().as_millis().min(i64::MAX as u128) as i64,
                });
                let item = crate::server::core::maintenance::types::item(&raw, 0, &HashMap::new());
                let _ = recorder.finish(vec![item], None);
            }
            Err(error.message)
        }
    }
}

pub async fn refresh(manual: bool) -> Result<Value, String> {
    let (channel_key, channels, claim) = claim_refresh(manual)?;
    let guard = match claim {
        Claim::Acquired(guard) => guard,
        Claim::Deferred(mut state) => {
            let started = logging::now_ms();
            while state.running() && logging::now_ms() - started < 75_000 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                state = task_state::read(&channel_key)?;
            }
            if state.running() { return Err(update::waiting_message(&state)); }
            if state.last_run_at > 0 { return Ok(snapshot()); }
            return Err(update::waiting_message(&state));
        }
    };
    let recorder = crate::server::core::maintenance::storage::Recorder::start(
        crate::server::core::maintenance::PLUGIN_CATALOG,
        if manual { "manual" } else { "automatic" },
        None,
    )
    .ok();
    run_claimed_refresh(channel_key, channels, manual, guard, recorder).await
}

async fn fetch_catalog(channels: crate::server::config::UpdateChannels) -> Result<Value, UpdateError> {
    let fallback_url = format!("{}/catalog?stable={}&beta={}", update::INDEX_SOURCE, u8::from(channels.stable), u8::from(channels.beta));
    let response = crate::server::core::update::website::fetch_json_with_fallback(
        crate::server::core::update::website::CDN_PLUGIN_CATALOG_URL,
        &fallback_url,
        30_000,
    ).await?;
    if !response.status.is_success() || response.value["schema"] != 1 {
        return Err(UpdateError::new("官网插件目录暂不可用"));
    }
    let entries = response.value["plugins"].as_array().filter(|items| items.len() <= 200)
        .ok_or_else(|| UpdateError::new("官网插件目录格式无效"))?;
    let cached = snapshot_for(channels);
    let mut icons = HashMap::new();
    let icon_jobs: Vec<_> = entries.iter().filter_map(|entry| {
        let id = entry["id"].as_str()?;
        let icon = entry["icon"].as_str().unwrap_or("");
        let old = cached["plugins"].as_array().and_then(|items| items.iter().find(|item| item["id"] == id));
        (old.is_none_or(|item| item["iconSource"] != entry["icon"] || item["icon"].is_null()))
            .then(|| (id.to_string(), icon.to_string()))
    }).collect();
    let mut fetched = stream::iter(icon_jobs.into_iter().map(|(id, icon)| async move {
        (id, update::read_store_icon(&icon).await)
    })).buffer_unordered(6);
    while let Some((id, icon)) = fetched.next().await { icons.insert(id, json!(icon)); }
    let current = super::host_target();
    let mut plugins = Vec::new();
    for entry in entries {
        let Some(id) = entry["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 64
            && id.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')) else { continue; };
        let text = |key: &str| entry[key].as_str().unwrap_or("");
        let detail = update::PluginDetail {
            protocol: entry["detail"]["protocol"].as_u64().unwrap_or(0) as u32,
            repo: entry["detail"]["release"]["repo"].as_str().unwrap_or("").to_string(),
            tag_template: entry["detail"]["release"]["tag"].as_str().unwrap_or("v{version}").to_string(),
            asset_template: entry["detail"]["release"]["asset"].as_str().unwrap_or("{id}-{version}-{target}.zip").to_string(),
            homepage: entry["detail"]["homepage"].as_str().unwrap_or("").to_string(),
            require_signed: true,
        };
        let repo = &detail.repo;
        let old = cached["plugins"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["id"] == id));
        let icon = old
            .and_then(|item| item.get("icon"))
            .filter(|value| !value.is_null())
            .cloned()
            .unwrap_or_else(|| Value::Null);
        let icon = icons.remove(id).unwrap_or(icon);
        let icon = match icon {
            Value::String(raw) => Value::String(super::icon_store::shrink_data_uri(&raw)),
            other => other,
        };
        let downloads = entry["downloads"].as_u64().unwrap_or(0);
        let mut value = json!({
            "id": id, "name": super::pack_view::display_name(text("name")), "description": text("description"),
            "order": entry["order"], "category": entry["category"],
            "downloads": downloads,
            "providers": entry.get("providers").cloned().unwrap_or_else(|| json!([])),
            "repository": repo,
            "homepage": detail.homepage,
            "protocol": detail.protocol, "icon": icon, "iconSource": entry["icon"],
            "requireSigned": true,
            "version": Value::Null, "page": Value::Null, "notes": "", "prerelease": false,
            "platforms": [], "error": false, "reason": Value::Null,
        });
        let selected = if let Some(items) = entry["releases"].as_array() {
            let mut matched: Option<update::ReleaseAssets> = None;
            let mut parse_error: Option<UpdateError> = None;
            for release in items {
                if release.is_null() { continue; }
                let mut assets = match update::pick_release_assets(release, id, Some(&detail)) {
                    Some(assets) => assets,
                    None => {
                        parse_error = Some(UpdateError::new("官网插件版本或附件格式无效"));
                        continue;
                    }
                };
                if !channels.accepts(assets.prerelease) { continue; }
                if let Err(error) = update::validate_release_urls(release, &assets, id) {
                    parse_error = Some(error);
                    continue;
                }
                assets.require_signed = true;
                if matched.as_ref().is_none_or(|best| {
                    crate::server::core::update::compare_versions(&assets.version, &best.version) == Some(1)
                }) {
                    matched = Some(assets);
                }
            }
            if matched.is_some() { Ok(matched) }
            else if let Some(error) = parse_error { Err(error) }
            else { Ok(None) }
        } else {
            let release = &entry["release"];
            if release.is_null() { Ok(None) } else {
                update::pick_release_assets(release, id, Some(&detail))
                    .ok_or_else(|| UpdateError::new("官网插件版本或附件格式无效"))
                    .and_then(|mut assets| {
                        update::validate_release_urls(release, &assets, id)?;
                        if !channels.accepts(assets.prerelease) { return Err(UpdateError::new("官网插件版本不属于当前通道")); }
                        assets.require_signed = true;
                        Ok(Some(assets))
                    })
            }
        };
        match selected {
            Ok(Some(release)) => {
                let compatibility_error = (detail.protocol != agent2api_provider_protocol::PROTOCOL_VERSION)
                    .then(|| format!("插件要求协议 {}，当前网关支持 {}", detail.protocol, agent2api_provider_protocol::PROTOCOL_VERSION));
                let require_signed = value["requireSigned"] == true || release.require_signed;
                value["requireSigned"] = json!(require_signed);
                value["version"] = json!(release.version);
                value["page"] = json!(release.page);
                value["notes"] = json!(release.notes);
                value["publishedAt"] = json!(release.published_at);
                value["prerelease"] = json!(release.prerelease);
                let digests = release.digests.clone();
                value["platforms"] = json!(release.platforms.into_iter().map(|(target, url, size)| {
                    let digest = digests.get(&url).cloned();
                    json!({ "current": target == current || target == super::wasm::manifest::TARGET, "target": target, "url": url, "size": size, "requireSigned": true, "sha256": digest })
                }).collect::<Vec<_>>());
                if let Some(reason) = compatibility_error {
                    value["error"] = json!(true);
                    value["reason"] = json!(reason);
                }
            }
            Ok(None) => value["reason"] = json!("当前通道暂无可安装的版本"),
            Err(error) => {
                // 失败保留上次发行版，但必须标明不是本轮取得的新结果。
                if let Some(old) = old {
                    for field in [
                        "version",
                        "page",
                        "notes",
                        "publishedAt",
                        "prerelease",
                        "platforms",
                    ] {
                        if let Some(previous) = old.get(field) {
                            value[field] = previous.clone();
                        }
                    }
                }
                value["error"] = json!(true);
                value["reason"] = json!(error.message);
                }
        }
        retain_wasm_platforms(&mut value);
        value["checkedAt"] = json!(logging::now_ms());
        plugins.push(value);
    }
    plugins.sort_by(|left, right| left["order"].as_u64().unwrap_or(100).cmp(&right["order"].as_u64().unwrap_or(100))
        .then_with(|| left["id"].as_str().cmp(&right["id"].as_str())));
    Ok(json!({ "plugins": plugins }))
}

// ─── 安装来源解析（A / B）────────────────────────────────────────
//
// 线上现象：手机端点「安装」只带一个 id 打到 `/api/plugins/install-from-release`，
// 而这条路径过去**只在官网目录里**按 id 找包（`operations::start`）。于是社区目录
// （`community-wasm.json`，实测 5 条）里的条目一律得到「插件索引里没有这个包」——
// 条目明明来自社区商店，报的却是「索引里没有」。桌面端没有这个坑：它按条目的
// `sourceKind` 分流到 `/api/plugins/third-party/prepare`。手机端没有那条分流，
// 服务端也没有兜底，两头都只认官方目录。
//
// 这里把「按 id 找安装来源」收敛成一个函数：官方 → 社区 → 自定义源，命中哪层就
// 按哪层的资产走；一层都没命中时，错误文案写清查过哪几层（否则用户看到的仍是那句
// 「索引里没有」，而他就站在社区商店里）。

/// 一次「按 id 找安装来源」命中的目录层。
#[derive(Clone, Debug)]
pub(crate) enum InstallEntry {
    /// 官方目录（`catalog.json`）。
    Official(Value),
    /// 社区目录（`community-wasm.json` / `community-plugins.json`）。
    Community(Value),
    /// 用户自定义插件源。
    Custom {
        source_id: String,
        source_name: String,
        entry: Value,
    },
}

impl InstallEntry {
    /// 目录层名，与 `PackInstallSource` / `sourceKind` 同名同义。
    pub(crate) fn source_kind(&self) -> &'static str {
        match self {
            Self::Official(_) => "official",
            Self::Community(_) => "community_wasm",
            Self::Custom { .. } => "custom_source",
        }
    }

    pub(crate) fn entry(&self) -> &Value {
        match self {
            Self::Official(entry) | Self::Community(entry) => entry,
            Self::Custom { entry, .. } => entry,
        }
    }

    pub(crate) fn source_id(&self) -> Option<&str> {
        match self {
            Self::Custom { source_id, .. } => Some(source_id.as_str()),
            _ => None,
        }
    }

    pub(crate) fn source_name(&self) -> Option<&str> {
        match self {
            Self::Custom { source_name, .. } => Some(source_name.as_str()),
            _ => None,
        }
    }

    /// 官方层才算「官方包」（要过可信签名）；社区 / 自定义源按条目自己的平台声明。
    pub(crate) fn is_official(&self) -> bool {
        matches!(self, Self::Official(_))
    }
}

/// 这一轮查过哪几层目录。错误文案要把这几层写全。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct SearchedCatalogs {
    pub official: bool,
    pub community: bool,
    pub custom_sources: usize,
}

impl SearchedCatalogs {
    /// 只查了官方目录（`operations::start` 的旧入口用得上）。
    pub(crate) fn official_only() -> Self {
        Self { official: true, community: false, custom_sources: 0 }
    }

    pub(crate) fn label(&self) -> String {
        let mut parts = Vec::new();
        if self.official {
            parts.push("官方目录".to_string());
        }
        if self.community {
            parts.push("社区目录".to_string());
        }
        if self.custom_sources > 0 {
            parts.push(format!("{} 个自定义源", self.custom_sources));
        }
        if parts.is_empty() {
            "已缓存目录".to_string()
        } else {
            parts.join("、")
        }
    }
}

/// 「索引里没有这个包」的完整说法：哪个 id、查了哪几层。
pub(crate) fn missing_entry_message(id: &str, searched: &SearchedCatalogs) -> String {
    format!("插件索引里没有这个包：{id}（已查 {}）", searched.label())
}

fn entry_by_id<'a>(snapshot: &'a Value, id: &str) -> Option<&'a Value> {
    snapshot
        .get("plugins")
        .and_then(Value::as_array)
        .and_then(|items| items.iter().find(|item| item["id"].as_str() == Some(id)))
}

/// 纯函数：在已加载的三层目录快照里按 id 找安装来源。
///
/// 输入是**快照**而不是全局状态，冒烟测试因此可以直接喂假缓存（不打公网）。
pub(crate) fn pick_install_entry(
    official: &Value,
    community: &Value,
    custom_sources: &Value,
    id: &str,
) -> (Option<InstallEntry>, SearchedCatalogs) {
    let community_enabled = community["enabled"] != false;
    let sources: Vec<&Value> = custom_sources
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[])
        .iter()
        .filter(|source| source["enabled"] != false)
        .collect();
    let searched = SearchedCatalogs {
        official: true,
        community: community_enabled,
        custom_sources: sources.len(),
    };
    if let Some(entry) = entry_by_id(official, id) {
        return (Some(InstallEntry::Official(entry.clone())), searched);
    }
    if community_enabled {
        if let Some(entry) = entry_by_id(community, id) {
            return (Some(InstallEntry::Community(entry.clone())), searched);
        }
    }
    for source in sources {
        if let Some(entry) = entry_by_id(source, id) {
            return (
                Some(InstallEntry::Custom {
                    source_id: source["id"].as_str().unwrap_or_default().to_string(),
                    source_name: source["name"].as_str().unwrap_or_default().to_string(),
                    entry: entry.clone(),
                }),
                searched,
            );
        }
    }
    (None, searched)
}

/// 一次查找的结果：命中哪层（可能没有）+ 查过哪几层。
pub(crate) struct InstallLookup {
    pub hit: Option<InstallEntry>,
    pub searched: SearchedCatalogs,
}

/// 按 id 在**全部**已缓存目录里找安装来源（官方 → 社区 → 自定义源）。
///
/// 缓存没就绪的那一层会按需刷一次（安装是用户动作，代价可接受；这里只刷「从未
/// 成功过」的层，已有的缓存不会被一轮安装请求无谓改写）。刷新失败不抛错：退回
/// 缓存继续找，找完仍然没有才由调用方报「索引里没有」。
///
/// `only` 可以把查找限制在某一层（接口可显式指定 `source`）。
pub(crate) async fn resolve_install_entry(
    id: &str,
    only: Option<&str>,
) -> Result<InstallLookup, String> {
    let official_wanted = matches!(only, None | Some("official"));
    let community_wanted = matches!(only, None | Some("community_wasm"));
    let custom_wanted = matches!(only, None | Some("custom_source"));
    if !official_wanted && !community_wanted && !custom_wanted {
        return Err(format!(
            "不支持的插件来源：{only:?}（应为 official / community_wasm / custom_source）"
        ));
    }
    let official = if official_wanted {
        official_snapshot_ready().await?
    } else {
        json!({ "plugins": [] })
    };
    let community = if community_wanted {
        community_snapshot_ready().await
    } else {
        json!({ "enabled": false, "plugins": [] })
    };
    let custom = if custom_wanted {
        custom_sources_ready().await
    } else {
        json!([])
    };
    let (hit, searched) = pick_install_entry(&official, &community, &custom, id);
    Ok(InstallLookup { hit, searched })
}

async fn official_snapshot_ready() -> Result<Value, String> {
    let cached = snapshot();
    if cached["checked"] == true && cached["stale"] != true {
        return Ok(cached);
    }
    match refresh(true).await {
        Ok(value) => Ok(value),
        // 目录刷新失败：缓存里一条都没有时把刷新失败原样抛上去（「官网插件目录暂不可用」
        // 比「索引里没有这个包」更接近真相）；有缓存则退回缓存继续找。
        Err(error) if cached["plugins"].as_array().is_none_or(|items| items.is_empty()) => Err(error),
        Err(_) => Ok(cached),
    }
}

async fn community_snapshot_ready() -> Value {
    let cached = super::third_party::catalog::community_snapshot();
    if cached["enabled"] == false || cached["checked"] == true {
        return cached;
    }
    let _ = super::third_party::catalog::refresh_community_wasm(true).await;
    super::third_party::catalog::community_snapshot()
}

async fn custom_sources_ready() -> Value {
    let sources = super::third_party::sources::list();
    let pending: Vec<_> = {
        let states = task_state::read_all_shared().unwrap_or_default();
        let snapshot = super::third_party::catalog::custom_sources_snapshot_with_states(&states);
        sources
            .iter()
            .filter(|source| source.enabled)
            .filter(|source| {
                snapshot
                    .as_array()
                    .and_then(|items| items.iter().find(|item| item["id"] == source.id.as_str()))
                    .is_none_or(|item| item["checked"] != true)
            })
            .cloned()
            .collect()
    };
    for source in &pending {
        let _ = super::third_party::catalog::refresh_custom_source(source, true).await;
    }
    let states = task_state::read_all_shared().unwrap_or_default();
    super::third_party::catalog::custom_sources_snapshot_with_states(&states)
}

/// 官方条目没有版本时的兜底（B）：从 GitHub Releases 里挑本平台那一版。
///
/// 纯函数版本：输入已经取回来的 `/releases` 列表，测试可以直接喂假 JSON。
pub(crate) fn release_platform_from(
    id: &str,
    entry: &Value,
    releases: &Value,
    channels: crate::server::config::UpdateChannels,
) -> Result<(String, Value), String> {
    if entry["repository"].as_str().is_none_or(str::is_empty) {
        return Err("目录没有给出发布版本，也没有可用于解析的插件仓库".to_string());
    }
    // 按**包 id** 挑：官方插件构建仓库是批量发布，一个 tag 里挂着几十个插件的包，
    // 版本也要取资产名里的那一段而不是 tag（见 `pick_plugin_release`）。
    let release = super::third_party::catalog::pick_plugin_release(releases, id, channels)?;
    if release.target != super::wasm::manifest::TARGET {
        return Err(format!(
            "该仓库的 Release 里没有 {id} 的 {} 平台安装包（只找到 {}）",
            super::wasm::manifest::TARGET,
            release.target
        ));
    }
    Ok((
        release.version.clone(),
        json!({
            "current": true,
            "target": release.target,
            "name": release.name,
            "url": release.url,
            "size": release.size,
            "sha256": release.sha256,
            // 官方包必须过可信签名校验；这一格决定下载后是否允许未签名包。
            "requireSigned": true,
        }),
    ))
}

/// [`release_platform_from`] 的定时任务版：资产目标必须是 `task-script`。
///
/// 官方目录的 `scheduled_task` 条目发的是任务脚本包
/// （`<id>-<version>-task-script.zip`），不是 wasm 提供商包；
/// `pick_plugin_release` 两种后缀都认，这里按目标收口 —— 认错了平台等于把
/// wasm 包塞进 `task_plugins` 表，`looks_like_task_plugin_zip` 那一关会拦住它，
/// 但报错会晚一跳、还浪费一次下载。
pub(crate) fn release_task_platform_from(
    id: &str,
    entry: &Value,
    releases: &Value,
    channels: crate::server::config::UpdateChannels,
) -> Result<(String, Value), String> {
    if entry["repository"].as_str().is_none_or(str::is_empty) {
        return Err("目录没有给出发布版本，也没有可用于解析的插件仓库".to_string());
    }
    let task_target = crate::server::core::task_plugins::types::TASK_SCRIPT_TARGET;
    // 生成端按目标过滤：批量发布仓库同一 tag 里 wasm 包与任务脚本包混着挂，
    // `release_candidates` 的 find_map 会把排在前面的 wasm 包认走，生成后过滤
    // 拿到的必然是空集 —— 必须在资产匹配那一段就只认 task-script 后缀。
    let release = super::third_party::catalog::pick_plugin_release_for_target(
        releases,
        id,
        task_target,
        channels,
    )?;
    if release.target != task_target {
        return Err(format!(
            "该仓库的 Release 里没有 {id} 的 {task_target} 安装包（只找到 {}）",
            release.target
        ));
    }
    Ok((
        release.version.clone(),
        json!({
            "current": true,
            "target": release.target,
            "name": release.name,
            "url": release.url,
            "size": release.size,
            "sha256": release.sha256,
            // 官方包必须过可信签名校验；这一格决定下载后是否允许未签名包。
            "requireSigned": true,
        }),
    ))
}

/// 按条目自带的 `repository` 现查一次 GitHub Releases（B）。
///
/// 目录里 51 条全部 `version: null`，版本只在各自仓库的 Release 里。在这里现查
/// 一次，比在每轮目录刷新里打 51 发包（还要吃 GitHub 限速）现实得多。
pub(crate) async fn resolve_release_platform(
    id: &str,
    entry: &Value,
) -> Result<(String, Value), String> {
    let repository = entry["repository"].as_str().map(str::trim).unwrap_or("");
    if repository.is_empty() {
        return Err("目录没有给出发布版本，也没有可用于解析的插件仓库".to_string());
    }
    let repo = super::third_party::catalog::parse_github_repo(repository)?;
    // 100 条：批量发布仓库里每个插件自己的 release 会被后续批次挤到后面，窗口太小
    // 就只能看到批次版本。体积上限与超时按第三方公网读取的同一档设置。
    let releases = super::third_party::net::fetch_public_json(
        &format!("https://api.github.com/repos/{repo}/releases?per_page=100"),
        2 * 1024 * 1024,
        45_000,
    )
    .await
    .map_err(|error| {
        format!("解析 {repo} 的最新 Release 失败（GitHub 不可达或该仓库不支持）：{error}")
    })?;
    release_platform_from(id, entry, &releases, settings::current().channels())
        .map_err(|error| format!("{error}（仓库 {repo}）"))
}

/// 按条目自带的 `repository` 现查一次 GitHub Releases，解析 `task-script` 平台。
///
/// 与 [`resolve_release_platform`] 同一套读取（2 MiB / 45 s / GitHub `/releases`
/// 列表），只是平台目标不同：官方定时任务条目的安装包是任务脚本 zip。官方层
/// 条目（`version: null`）装进 `task_plugins` 表前靠它解析出版本与资产。
pub(crate) async fn resolve_task_release_platform(
    id: &str,
    entry: &Value,
) -> Result<(String, Value), String> {
    let repository = entry["repository"].as_str().map(str::trim).unwrap_or("");
    if repository.is_empty() {
        return Err("目录没有给出发布版本，也没有可用于解析的插件仓库".to_string());
    }
    let repo = super::third_party::catalog::parse_github_repo(repository)?;
    // 100 条：批量发布仓库里每个插件自己的 release 会被后续批次挤到后面，窗口太小
    // 就只能看到批次版本。体积上限与超时按第三方公网读取的同一档设置。
    let releases = super::third_party::net::fetch_public_json(
        &format!("https://api.github.com/repos/{repo}/releases?per_page=100"),
        2 * 1024 * 1024,
        45_000,
    )
    .await
    .map_err(|error| {
        format!("解析 {repo} 的最新 Release 失败（GitHub 不可达或该仓库不支持）：{error}")
    })?;
    release_task_platform_from(id, entry, &releases, settings::current().channels())
        .map_err(|error| format!("{error}（仓库 {repo}）"))
}

pub fn updates() -> Value {
    let catalog = snapshot();
    updates_with_packs(&super::list_packs(), &catalog)
}

pub fn updates_with_packs(packs: &[super::PackSummary], catalog: &Value) -> Value {
    let items = catalog["plugins"].as_array();
    let updates: Vec<Value> = packs.iter().map(|pack| {
        let entry = items.and_then(|items| items.iter().find(|entry| entry["id"] == pack.id));
        let platform = entry.and_then(|entry| entry["platforms"].as_array())
            .and_then(|items| items.iter().find(|item| item["target"] == super::wasm::manifest::TARGET));
        let version = entry.and_then(|item| item["version"].as_str());
        let supported = pack.support_state == super::PackSupportState::Supported;
        let available = supported && version.is_some_and(|version| {
            crate::server::core::update::compare_versions(version, &pack.version) == Some(1)
        }) && platform.is_some();
        let catalog_error = catalog["stale"] == true;
        let item_error = entry.and_then(|item| item["error"].as_bool()).unwrap_or(false);
        let error = item_error || catalog_error;
        let failure = if catalog_error { catalog }
            else { entry.filter(|item| item["error"] == true).unwrap_or(catalog) };
        json!({
            "id": pack.id, "current": pack.version, "latest": version,
            "available": available, "checked": catalog["checked"], "checkedAt": catalog["checkedAt"],
            "notes": entry.map(|entry| &entry["notes"]), "page": entry.map(|entry| &entry["page"]),
            "publishedAt": entry.map(|entry| &entry["publishedAt"]),
            "prerelease": entry.map(|entry| entry["prerelease"] == true).unwrap_or(false),
            "asset": platform, "error": error, "catalogError": catalog_error,
            "reason": if !supported { Some(super::support::LEGACY_REASON.to_string()) }
            else if error {
                failure["reason"].as_str().map(str::to_string)
            } else if entry.is_none() && catalog["checked"] == true {
                Some("插件不在官网目录中，暂无可用更新".to_string())
            } else if available { None }
            else if catalog["checked"] != true { Some("尚未检查更新".to_string()) }
            else if version.is_none() || platform.is_none() { Some("当前通道暂无可安装的版本".to_string()) }
            else { Some("已经是最新版本".to_string()) },
        })
    }).collect();
    json!({ "updates": updates, "checkedAt": catalog["checkedAt"],
        "checking": catalog["checking"], "error": catalog["error"], "reason": catalog["reason"] })
}

fn finish_maintenance_success(
    recorder: crate::server::core::maintenance::storage::Recorder,
    catalog: &Value,
    channels: crate::server::config::UpdateChannels,
    auto_update: bool,
    manual: bool,
    upgrades: &HashMap<String, Result<String, String>>,
    started: std::time::Instant,
) {
    let packs = super::list_packs();
    let entries = catalog["plugins"].as_array();
    let total_plugins = entries.map(Vec::len).unwrap_or(0);
    let empty_snapshots = HashMap::new();
    let items: Vec<_> = packs
        .iter()
        .enumerate()
        .map(|(index, pack)| {
            let entry = entries.and_then(|list| list.iter().find(|item| item["id"] == pack.id));
            let platform = entry
                .and_then(|item| item["platforms"].as_array())
                .and_then(|list| list.iter().find(|item| item["target"] == super::wasm::manifest::TARGET));
            let latest = entry.and_then(|item| item["version"].as_str());
            let supported = pack.support_state == super::PackSupportState::Supported;
            let available = supported
                && latest.is_some_and(|version| {
                    crate::server::core::update::compare_versions(version, &pack.version) == Some(1)
                })
                && platform.is_some();
            let display = super::pack_view::display_name(&pack.name);
            let (status, change_label, message, latest_version) = match upgrades.get(&pack.id) {
                Some(Ok(version)) => (
                    "refreshed",
                    format!("已升至 v{version}"),
                    format!("已自动更新到 v{version}"),
                    Some(version.clone()),
                ),
                Some(Err(error)) => (
                    "failed",
                    "自动更新失败".to_string(),
                    format!("自动更新失败：{error}"),
                    latest.map(str::to_string),
                ),
                None if !supported => (
                    "skipped",
                    "已停止支持".to_string(),
                    super::support::LEGACY_REASON.to_string(),
                    latest.map(str::to_string),
                ),
                None if entry.is_some_and(|item| item["error"] == true) => (
                    "failed",
                    "信息异常".to_string(),
                    entry.and_then(|item| item["reason"].as_str()).unwrap_or("插件更新检查失败").to_string(),
                    latest.map(str::to_string),
                ),
                None if available => {
                    let next = latest.unwrap_or("");
                    let reason = if manual {
                        "发现新版本，手动检查不自动升级"
                    } else if !auto_update {
                        "发现新版本，未开启自动更新"
                    } else if !pack.enabled {
                        "发现新版本，插件当前已停用"
                    } else if !pack.signed {
                        "发现新版本，未签名插件需手动更新"
                    } else {
                        "发现新版本，可前往插件页更新"
                    };
                    ("skipped", format!("可更新 v{next}"), reason.to_string(), Some(next.to_string()))
                }
                None if entry.is_none() => (
                    "skipped",
                    "未在目录中".to_string(),
                    "插件不在官网目录中，暂无可用更新".to_string(),
                    None,
                ),
                None => (
                    "skipped",
                    "已是最新".to_string(),
                    "已经是最新版本".to_string(),
                    latest.map(str::to_string),
                ),
            };
            let raw = json!({
                "provider": pack.id,
                "providerLabel": display,
                "accountName": format!("v{}", pack.version),
                "status": status,
                "message": message,
                "currentVersion": format!("v{}", pack.version),
                "latestVersion": latest_version.map(|v| format!("v{v}")),
                "changeLabel": change_label,
            });
            crate::server::core::maintenance::types::item(&raw, index, &empty_snapshots)
        })
        .collect();
    let partial = entries.is_some_and(|list| list.iter().any(|item| item["error"] == true));
    let meta_raw = json!({
        "provider": "pluginCatalog",
        "providerLabel": "官网社区插件目录",
        "accountName": channel_label(channels),
        "status": "refreshed",
        "count": total_plugins as u64,
        "message": if partial {
            format!("目录已刷新（{total_plugins} 个插件），部分条目存在异常")
        } else {
            format!("目录已刷新（共 {total_plugins} 个插件）")
        },
        "durationMs": started.elapsed().as_millis().min(i64::MAX as u128) as i64,
    });
    let metadata = crate::server::core::maintenance::types::item(&meta_raw, 0, &empty_snapshots);
    let _ = recorder.finish(items, Some(metadata));
}

async fn apply_automatic_tracked(
    catalog: &Value,
    channels: crate::server::config::UpdateChannels,
) -> HashMap<String, Result<String, String>> {
    let mut outcomes = HashMap::new();
    let Some(items) = catalog["plugins"].as_array() else {
        return outcomes;
    };
    for entry in items {
        let settings = settings::current();
        if !settings.auto_check || !settings.auto_update || settings.channels() != channels {
            return outcomes;
        }
        let Some(id) = entry["id"].as_str() else {
            continue;
        };
        if entry["error"] == true
            || super::operations::active(id)
            || entry["version"].as_str().is_none()
        {
            continue;
        }
        if entry["category"].as_str() == Some("scheduled_task") {
            let should_update = crate::server::core::task_plugins::store::get_plugin(id)
                .ok()
                .flatten()
                .is_some_and(|pack| {
                    pack.enabled
                        && pack.signed
                        && matches!(pack.effective_source(), super::install::PackInstallSource::Official)
                        && entry["version"].as_str().is_some_and(|version| {
                            crate::server::core::update::compare_versions(version, &pack.version) == Some(1)
                        })
                });
            if should_update {
                let version = entry["version"].as_str().unwrap_or("").to_string();
                let outcome = match crate::server::core::task_plugins::store_remote::install_from_store(id).await {
                    Ok(_) => Ok(version),
                    Err(error) => Err(error),
                };
                outcomes.insert(id.to_string(), outcome);
            }
            continue;
        }
        if entry["protocol"].as_u64().is_some_and(|protocol| {
            protocol != agent2api_provider_protocol::PROTOCOL_VERSION as u64
        }) {
            continue;
        }
        let packs = super::list_packs();
        let installed = packs.iter().find(|pack| pack.id == id);
        let should_update = installed.is_some_and(|pack| {
            pack.support_state == super::PackSupportState::Supported
                && pack.enabled
                && pack.signed
                && matches!(pack.source, super::install::PackInstallSource::Official)
                && entry["version"].as_str().is_some_and(|version| {
                    crate::server::core::update::compare_versions(version, &pack.version) == Some(1)
                })
        });
        if !should_update {
            continue;
        }
        let target = super::host_target();
        let Some(asset) = entry["platforms"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["target"] == super::wasm::manifest::TARGET))
        else {
            continue;
        };
        let version = entry["version"].as_str().unwrap_or("").to_string();
        match super::operations::start_cached_with_wait(id, "update", &target, &version, asset, true) {
            Ok((_, handle)) => {
                let outcome = match handle.await {
                    Ok(Ok(value)) => match value["hostError"].as_str() {
                        Some(host_err) if !host_err.is_empty() => Err(host_err.to_string()),
                        _ => Ok(version),
                    },
                    Ok(Err(error)) => Err(error),
                    Err(error) => Err(format!("自动更新任务中断：{error}")),
                };
                outcomes.insert(id.to_string(), outcome);
            }
            Err(error) => {
                logging::verbose("[Plugin]", &format!("自动处理 {id}：{error}"));
                outcomes.insert(id.to_string(), Err(error));
            }
        }
    }
    outcomes
}

/// 主程序升级后首次启动时，若存在因接口不兼容而无法加载的已启用插件，
/// 立即排期检查插件目录（开启自动更新时会直接升级到兼容版本），避免等到下一轮周期。
fn schedule_for_incompatible_packs() {
    if !settings::current().auto_check {
        return;
    }
    let incompatible: Vec<_> = super::list_packs()
        .into_iter()
        .filter(|pack| {
            pack.enabled
                && pack.support_state == super::PackSupportState::Supported
                && pack.update_required
        })
        .collect();
    if incompatible.is_empty() {
        return;
    }
    let state = task_state::read(&key()).unwrap_or_default();
    let checked_on_current_gateway = state
        .value
        .as_ref()
        .and_then(|value| value["gatewayVersion"].as_str())
        == Some(GATEWAY_VERSION);
    if checked_on_current_gateway {
        return;
    }
    logging::log(
        "[Plugin]",
        &format!(
            "检测到 {} 个已启用插件与当前软件版本不兼容，立即检查插件更新",
            incompatible.len()
        ),
    );
    schedule_now();
    for pack in &incompatible {
        super::third_party::catalog::schedule_now_for_source(&pack.source);
    }
}

pub fn spawn() {
    crate::spawn_task(async move {
        reschedule(settings::current().interval * 60_000);
        schedule_for_incompatible_packs();
        loop {
            let settings = settings::current();
            let state = task_state::read(&key()).unwrap_or_default();
            let network_enabled = settings.auto_check;
            // 冷启动（缓存空 + 从未成功过）不受排期挡：上一轮失败留下的冷却会把
            // `due_at()` 推到未来，而这时界面上一行目录都还没有。真正的节流由
            // `claim_refresh` 里的 60 秒底负责。
            let cold = state.last_success_at == 0 && cache_is_empty(&state);
            if network_enabled && !state.running() && (cold || logging::now_ms() >= state.due_at()) {
                if let Err(error) = refresh(false).await {
                    logging::verbose("[Plugin]", &format!("插件自动检查：{error}"));
                }
            }
            // 社区 / 自定义源目录不在这一轮里了：它们有自己的排期键与循环
            // （`third_party::catalog::spawn`），官网目录是否到期不该决定它们跑不跑。
            tokio::select! {
                _ = signal().notified() => {},
                _ = tokio::time::sleep(Duration::from_secs(10)) => {},
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn channels() -> crate::server::config::UpdateChannels {
        crate::server::config::UpdateChannels { stable: true, beta: false }
    }

    /// 官方目录快照：一条「没有版本」的条目 —— 与实测的 `catalog.json` 同形
    /// （51 条全部 `version: null`，版本只在各自 GitHub Releases 里）。
    fn official_snapshot() -> Value {
        json!({
            "plugins": [{
                "id": "agent2api-wasm-officeace",
                "name": "OfficeAce",
                "category": "agent",
                "repository": "agent2builder/officeace",
                "version": Value::Null,
                "platforms": [],
                "error": false,
                "reason": "当前通道暂无可安装的版本",
            }]
        })
    }

    /// 社区目录快照：形状取自实测的 `community-wasm.json`（5 条，含 scnet）。
    fn community_snapshot() -> Value {
        json!({
            "enabled": true,
            "plugins": [{
                "id": "scnet-agent2api",
                "name": "SCNet",
                "category": "agent",
                "repository": "hf805864818/scnet-agent2api",
                "version": "0.1.0",
                "platforms": [{
                    "target": super::super::wasm::manifest::TARGET,
                    "url": "https://agent2api.dev/api/plugins/community-plugins/download?repo=hf805864818%2Fscnet-agent2api&tag=v0.1.0&asset=scnet-agent2api-0.1.0-wasm32-unknown-unknown.zip",
                    "size": 2048,
                    "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                    "current": true,
                    "requireSigned": false,
                }],
                "error": false,
            }]
        })
    }

    fn custom_sources_snapshot() -> Value {
        json!([
            { "id": "src-a", "name": "内网源", "enabled": true, "plugins": [] },
            { "id": "src-b", "name": "备用源", "enabled": true, "plugins": [] },
            { "id": "src-off", "name": "停用源", "enabled": false, "plugins": [] },
        ])
    }

    // ── ⓪ 官方定时任务条目的 Release 解析（task-script 平台）────────

    /// 官方 scheduled_task 条目的 Release 里挂的是任务脚本包；解析必须挑
    /// `task-script` 资产而不是 wasm 资产。
    #[test]
    fn official_task_release_resolves_the_task_script_platform() {
        let entry = json!({
            "id": "task-daily",
            "repository": "Agent2Builder/agent2api-task-plugins",
        });
        let releases = json!([
            {
                "tag_name": "v1.2.0",
                "draft": false,
                "prerelease": false,
                "assets": [
                    {
                        "name": "task-daily-1.2.0-wasm32-unknown-unknown.zip",
                        "size": 4096,
                        "browser_download_url": "https://github.com/Agent2Builder/agent2api-task-plugins/releases/download/v1.2.0/task-daily-1.2.0-wasm32-unknown-unknown.zip",
                    },
                    {
                        "name": "task-daily-1.2.0-task-script.zip",
                        "size": 2048,
                        "browser_download_url": "https://github.com/Agent2Builder/agent2api-task-plugins/releases/download/v1.2.0/task-daily-1.2.0-task-script.zip",
                        "digest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                    },
                ],
            }
        ]);
        let (version, platform) = release_task_platform_from("task-daily", &entry, &releases, channels())
            .expect("要解析出 task-script 资产");
        assert_eq!(version, "1.2.0", "版本取资产名里的那一段，不是 tag");
        assert_eq!(platform["target"], "task-script", "平台目标必须是 task-script");
        assert_eq!(platform["url"], "https://github.com/Agent2Builder/agent2api-task-plugins/releases/download/v1.2.0/task-daily-1.2.0-task-script.zip");
        assert_eq!(platform["sha256"], "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
        assert_eq!(platform["requireSigned"], true, "官方包必须过可信签名校验");

        // 只有 wasm 资产时：明确报错，而不是把 wasm 包当任务脚本装。
        let wasm_only = json!([
            {
                "tag_name": "v1.2.0", "draft": false, "prerelease": false,
                "assets": [{
                    "name": "task-daily-1.2.0-wasm32-unknown-unknown.zip",
                    "size": 4096,
                    "browser_download_url": "https://github.com/Agent2Builder/agent2api-task-plugins/releases/download/v1.2.0/task-daily-1.2.0-wasm32-unknown-unknown.zip",
                }],
            }
        ]);
        let error = release_task_platform_from("task-daily", &entry, &wasm_only, channels())
            .expect_err("没有 task-script 资产必须报错");
        assert!(error.contains("task-script"), "报错要指出缺的是 task-script 平台：{error}");
    }

    // ── ① 社区条目必须从社区目录解析出来（A）────────────────────

    /// 现象 1 的回归：点社区商店里的 SCNet → 「插件索引里没有这个包」。
    /// 根因是安装只查了官方目录，而这条来自 `community-wasm.json`。
    #[test]
    fn installing_a_community_catalog_entry_resolves_from_the_community_catalog() {
        let official = official_snapshot();
        let community = community_snapshot();

        // 旧行为：只查官方目录 → 必然返回 None（用户看到的就是那句「索引里没有」）。
        let (official_only, _) = pick_install_entry(
            &official,
            &json!({ "enabled": true, "plugins": [] }),
            &json!([]),
            "scnet-agent2api",
        );
        assert!(official_only.is_none(), "官方目录里没有 scnet-agent2api —— 这正是旧实现报错的场景");

        // 新行为：按 id 查三层目录，命中社区目录那一条。
        let (hit, searched) = pick_install_entry(
            &official,
            &community,
            &custom_sources_snapshot(),
            "scnet-agent2api",
        );
        let hit = hit.expect("社区目录里应当命中 scnet-agent2api");
        assert_eq!(hit.source_kind(), "community_wasm", "来源必须记成社区，而不是官方");
        assert!(!hit.is_official());
        assert_eq!(hit.source_id(), None, "社区层没有自定义源 id");

        let entry = hit.entry();
        assert_eq!(entry["version"].as_str(), Some("0.1.0"));
        assert_eq!(
            entry["repository"].as_str(),
            Some("hf805864818/scnet-agent2api"),
            "命中后要按这条自己的 repository / 资产走"
        );
        let platform = entry["platforms"]
            .as_array()
            .and_then(|items| items.first())
            .expect("社区条目自带下载资产");
        assert_eq!(platform["target"], super::super::wasm::manifest::TARGET);
        assert!(
            platform["url"]
                .as_str()
                .is_some_and(|url| url.starts_with("https://agent2api.dev/api/plugins/community-plugins/download")),
            "下载地址必须来自社区受控分发路径"
        );
        assert!(searched.community);
    }

    // ── ② 官方条目没有版本 → 用仓库最新 Release 解析（B）──────────

    /// 现象 2 的回归：OfficeAce 详情页「这个插件在目录里没有版本，暂时无法安装」。
    #[test]
    fn installing_an_official_entry_without_version_resolves_the_latest_release() {
        let entry = official_snapshot()["plugins"][0].clone();
        assert!(entry["version"].is_null(), "官方目录给的版本就是 null");

        // 目录快照要把这种条目标成「安装时按最新 Release 解析」，而不是死路。
        let mut marked = entry.clone();
        mark_unversioned_official(&mut marked);
        assert_eq!(marked["installMode"].as_str(), Some("latest_release"));
        assert!(marked["reason"].is_null(), "不能留着让人以为装不了的旧原因");

        // 「解析失败且没有可回退的旧版本」= `error: true` + `version: null`，恰恰就是
        // 线上那条「没有版本」死路本身（`fetch_catalog` 的 `Err` 分支只回填旧版本字段）。
        // 只要还留着 `repository`，安装时仍能按仓库现查一次 —— 所以这里也要标。
        let mut failed = entry.clone();
        failed["error"] = json!(true);
        failed["reason"] = json!("官网插件版本或附件格式无效");
        mark_unversioned_official(&mut failed);
        assert_eq!(failed["installMode"].as_str(), Some("latest_release"));
        assert_eq!(
            failed["reason"].as_str(),
            Some("官网插件版本或附件格式无效"),
            "目录自己的原因（协议 / 附件格式）不能被这条标记抹掉"
        );

        // 假的 GitHub `/repos/{repo}/releases` 响应，按**真实形态**造：
        //  · 一条批量发布（`v3.6.2` 一个 tag 挂着几十个插件的包，含别的高版本插件）；
        //  · 一条本插件自己的发布（版本更新）；
        //  · 一条 draft（不能被选中）。
        // 官方插件构建仓库就是这样混排的，所以「挑哪一份」必须按包 id 过滤资产、
        // 版本取资产名里的那一段 —— 拿 tag 当版本会装到别的插件、或装回旧版本。
        let wasm = super::super::wasm::manifest::TARGET;
        let releases = json!([
            {
                "tag_name": "v3.6.2",
                "draft": false,
                "prerelease": false,
                "html_url": "https://github.com/agent2builder/officeace/releases/tag/v3.6.2",
                "body": "整批构建",
                "assets": [
                    {
                        "name": format!("agent2api-other-9.9.9-{wasm}.zip"),
                        "size": 2048,
                        "browser_download_url": "https://github.com/agent2builder/officeace/releases/download/v3.6.2/agent2api-other-9.9.9-wasm32-unknown-unknown.zip",
                    },
                    {
                        "name": format!("agent2api-wasm-officeace-0.1.2-{wasm}.zip"),
                        "size": 4096,
                        "browser_download_url": "https://github.com/agent2builder/officeace/releases/download/v3.6.2/agent2api-wasm-officeace-0.1.2-wasm32-unknown-unknown.zip",
                    }
                ],
            },
            {
                "tag_name": "wasm-officeace-v0.1.3",
                "draft": false,
                "prerelease": false,
                "html_url": "https://github.com/agent2builder/officeace/releases/tag/wasm-officeace-v0.1.3",
                "body": "新版",
                "assets": [{
                    "name": format!("agent2api-wasm-officeace-0.1.3-{wasm}.zip"),
                    "size": 8192,
                    "digest": "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
                    "browser_download_url": "https://github.com/agent2builder/officeace/releases/download/wasm-officeace-v0.1.3/agent2api-wasm-officeace-0.1.3-wasm32-unknown-unknown.zip",
                }],
            },
            {
                "tag_name": "wasm-officeace-v0.4.0",
                "draft": true,
                "prerelease": false,
                "assets": [],
            },
        ]);

        let (version, platform) = release_platform_from(
            entry["id"].as_str().unwrap_or_default(),
            &entry,
            &releases,
            channels(),
        )
        .expect("应按仓库解析出最新版");
        assert_eq!(version, "0.1.3", "版本取资产名里的那一段（批量 tag 是整批的版本）");
        assert_eq!(platform["target"], wasm);
        assert_eq!(platform["size"].as_u64(), Some(8192));
        assert_eq!(
            platform["requireSigned"], true,
            "官方包仍要过可信签名校验，这一步不能因为换了解析路径而放宽"
        );
        assert!(
            platform["sha256"].as_str().is_some_and(|digest| digest.len() == 64),
            "release 的 digest 要带下来，下载前按它比对"
        );
        assert!(
            platform["url"]
                .as_str()
                .is_some_and(|url| url.contains("wasm-officeace-v0.1.3")),
            "资产要来自这个插件自己的发布，而不是同批里别的插件：{}",
            platform["url"]
        );

        // 仓库里没有这个包（只有别的插件）时，原因要说清是哪个包没有安装包，
        // 而不是回到「暂时无法安装」。
        let others = json!([{
            "tag_name": "v3.6.2",
            "draft": false,
            "assets": [{
                "name": format!("agent2api-other-9.9.9-{wasm}.zip"),
                "size": 2048,
                "browser_download_url": "https://github.com/agent2builder/officeace/releases/download/v3.6.2/agent2api-other-9.9.9-wasm32-unknown-unknown.zip",
            }],
        }]);
        let error = release_platform_from(
            entry["id"].as_str().unwrap_or_default(),
            &entry,
            &others,
            channels(),
        )
        .expect_err("没有本包的资产要报错");
        assert!(
            error.contains("agent2api-wasm-officeace"),
            "错误文案要指出是哪个包找不到安装包：{error}"
        );
    }

    // ── ③ 找不到时必须说清查过哪几层（D）─────────────────────────

    #[test]
    fn missing_id_reports_which_catalogs_were_searched() {
        let (hit, searched) = pick_install_entry(
            &official_snapshot(),
            &community_snapshot(),
            &custom_sources_snapshot(),
            "no-such-plugin",
        );
        assert!(hit.is_none());
        assert_eq!(
            searched,
            SearchedCatalogs { official: true, community: true, custom_sources: 2 },
            "停用的自定义源不算查过"
        );

        let message = missing_entry_message("no-such-plugin", &searched);
        assert!(message.contains("no-such-plugin"), "文案要带上 id：{message}");
        for needle in ["官方目录", "社区目录", "2 个自定义源"] {
            assert!(
                message.contains(needle),
                "错误文案要说清查过哪几层，缺「{needle}」；实际：{message}"
            );
        }

        // 只查官方目录的那条旧入口同样不能含糊。
        let official_only = missing_entry_message("no-such-plugin", &SearchedCatalogs::official_only());
        assert!(official_only.contains("官方目录"));
        assert!(!official_only.contains("社区目录"));
    }
}
