use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::Mutex as AsyncMutex;

use super::cache;
use super::types::Entry;

/// 从官网 CDN 静态聚合目录拉取社区插件列表，默认每 30 分钟由自动维护调度刷新一次。
fn catalog_ttl_ms() -> i64 {
    let minutes = crate::server::config::scheduled_settings()
        .magpie_plugin_check
        .interval
        .max(crate::server::config::INTERVAL_MIN_MINUTES);
    minutes.saturating_mul(60_000)
}
/// 打开插件页触发后台静默刷新的最短间隔（3 分钟），避免短时间反复切页重复拉取清单。
const PAGE_OPEN_COOLDOWN_MS: i64 = 3 * 60_000;
const MIN_RETRY_MS: i64 = 5 * 60_000;
const MAX_RETRY_MS: i64 = 60 * 60_000;
const MAX_CATALOG_BYTES: usize = 16 * 1024 * 1024;

/// 空缓存（首次启动 / 启动时网络未就绪导致首拉失败）时的快速重试节流：
/// 页面打开 / `ensure_loaded` 不再受 5~60 分钟失败冷却阻挡，最多每 15 秒强制重试一次，
/// 这样进入插件商城后 Magpie 栏目能自动刷出来，不必让用户手动点「重试」。
static EMPTY_WAKE_AT: AtomicI64 = AtomicI64::new(0);
const EMPTY_WAKE_COOLDOWN_MS: i64 = 15_000;

fn wake_empty_throttled(now: i64) {
    let last = EMPTY_WAKE_AT.load(Ordering::Relaxed);
    if now.saturating_sub(last) < EMPTY_WAKE_COOLDOWN_MS {
        return;
    }
    EMPTY_WAKE_AT.store(now, Ordering::Relaxed);
    wake(true);
}

struct Worker {
    started: AtomicBool,
    failures: AtomicU32,
}

fn worker() -> &'static Worker {
    static WORKER: OnceLock<Worker> = OnceLock::new();
    WORKER.get_or_init(|| Worker {
        started: AtomicBool::new(false),
        failures: AtomicU32::new(0),
    })
}

fn refresh_lock() -> &'static AsyncMutex<()> {
    static LOCK: OnceLock<AsyncMutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| AsyncMutex::new(()))
}

struct ProgressGuard;

impl Drop for ProgressGuard {
    fn drop(&mut self) {
        cache::progress(false, 0, 0);
    }
}

fn noise(max: i64) -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    static SEED: OnceLock<i64> = OnceLock::new();
    let seed = *SEED.get_or_init(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos() as i64)
            .unwrap_or(0)
    });
    if max <= 0 {
        0
    } else {
        seed.wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407)
            .rotate_left(17)
            .rem_euclid(max)
    }
}

pub(super) fn wake(force: bool) {
    if worker().started.swap(true, Ordering::AcqRel) && !force {
        return;
    }
    crate::spawn_task(async move {
        let _ = refresh_now(force).await;
        worker().started.store(false, Ordering::Release);
    });
}

/// 打开插件页时在后台顺手拉取最新清单（带 30 秒冷却，不写自动维护记录）。
pub(super) fn wake_for_page_open() {
    if !crate::server::config::scheduled_settings().magpie_plugin_check.enabled {
        return;
    }
    let previous = cache::snapshot();
    let now = crate::server::logging::now_ms();
    if previous.market.is_empty() && previous.github.is_empty() {
        wake_empty_throttled(now);
        return;
    }
    if previous.market_retry > now {
        return;
    }
    if previous.market_at > 0 && now.saturating_sub(previous.market_at) < PAGE_OPEN_COOLDOWN_MS {
        return;
    }
    if worker().started.swap(true, Ordering::AcqRel) {
        return;
    }
    cache::progress(true, 0, 0);
    crate::spawn_task(async move {
        let _ = refresh_now(true).await;
        worker().started.store(false, Ordering::Release);
    });
}

/// 「现在要不要拉一轮目录」的判定（供 `ensure_loaded` 与单测共用）。
///
/// 判据（可观测）：
///   · `enabled`：设置页「定时任务 → Magpie 插件检查」开关关了 → 永不自动拉；
///   · `empty`：缓存里 market 与 github 都没有条目（首次启动 / 缓存损坏）；
///   · `stale`：距上次成功拉取超过 `catalog_ttl_ms()`（含从未拉过 `market_at == 0`）。
/// 冷却判定：有失败记录时等 `market_retry`；从未拉过且冷却为 0（全新安装）立刻拉。
fn should_wake(cache: &cache::Cache, now: i64, enabled: bool) -> bool {
    if !enabled {
        return false;
    }
    let empty = cache.market.is_empty() && cache.github.is_empty();
    let stale = cache.market_at == 0 || now.saturating_sub(cache.market_at) >= catalog_ttl_ms();
    (empty || stale) && (cache.market_retry <= now || empty && cache.market_retry == 0)
}

pub(super) fn ensure_loaded() {
    let previous = cache::snapshot();
    let now = crate::server::logging::now_ms();
    let enabled = crate::server::config::scheduled_settings().magpie_plugin_check.enabled;
    if !enabled {
        return;
    }
    if previous.market.is_empty() && previous.github.is_empty() {
        wake_empty_throttled(now);
        return;
    }
    if should_wake(&previous, now, enabled) {
        wake(false);
    }
}


pub(crate) async fn refresh_now(force: bool) -> Result<(usize, usize, Option<String>), String> {
    let _guard = refresh_lock().lock().await;
    refresh_inner(force).await
}

async fn refresh_inner(force: bool) -> Result<(usize, usize, Option<String>), String> {
    let previous = cache::snapshot();
    let now = crate::server::logging::now_ms();
    if !force {
        if previous.market_retry > now {
            return Err(previous.market_error.unwrap_or_else(|| "插件清单请求处于冷却期".into()));
        }
        if previous.market_retry == 0
            && previous.market_at > 0
            && now.saturating_sub(previous.market_at) < catalog_ttl_ms()
        {
            return Ok((previous.market.len(), previous.github.len(), previous.catalog_warning.or(previous.market_error)));
        }
    }

    cache::progress(true, 0, 0);
    let _progress = ProgressGuard;
    let fetched = tokio::time::timeout(
        Duration::from_secs(45),
        super::super::website::bytes_with_fallback(
            super::super::website::CATALOG,
            super::super::website::LEGACY_CATALOG,
            MAX_CATALOG_BYTES,
        ),
    )
    .await
    .map_err(|_| "拉取 Magpie 插件清单超时".to_string())
    .and_then(|result| result);

    let bytes = match fetched {
        Ok(bytes) => bytes,
        Err(error) => {
            let failures = worker().failures.fetch_add(1, Ordering::AcqRel).min(4);
            let wait = (MIN_RETRY_MS << failures).min(MAX_RETRY_MS);
            let retry_at = now + wait + noise(60_000);
            cache::update(|cache| {
                cache.market_error = Some(error.clone());
                cache.market_retry = retry_at;
                cache.github_retry = retry_at;
            });
            cache::persist();
            return Err(error);
        }
    };

    let parsed = match serde_json::from_slice::<Value>(&bytes) {
        Ok(value) if value.get("schemaVersion").and_then(Value::as_u64) == Some(1) => value,
        _ => {
            let retry_at = now + MIN_RETRY_MS + noise(60_000);
            let message = "官网社区插件目录格式无效".to_string();
            cache::update(|cache| {
                cache.market_error = Some(message.clone());
                cache.market_retry = retry_at;
                cache.github_retry = retry_at;
            });
            cache::persist();
            return Err(message);
        }
    };

    let Some(raw_entries) = parsed.get("entries").and_then(Value::as_array) else {
        let retry_at = now + MIN_RETRY_MS + noise(60_000);
        let message = "官网社区插件目录缺少条目列表".to_string();
        cache::update(|cache| {
            cache.market_error = Some(message.clone());
            cache.market_retry = retry_at;
        });
        cache::persist();
        return Err(message);
    };

    let mut market_entries = Vec::new();
    let mut github_entries = Vec::new();
    for raw in raw_entries {
        let Ok(entry) = serde_json::from_value::<Entry>(raw.clone()) else {
            continue;
        };
        if !entry.is_provider() {
            continue;
        }
        if entry.publisher == "third-party" {
            github_entries.push(entry);
        } else {
            market_entries.push(entry);
        }
    }

    worker().failures.store(0, Ordering::Release);
    let warning = parsed
        .get("warning")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);

    let market_count = market_entries.len();
    let github_count = github_entries.len();
    cache::update(|cache| {
        cache.market = market_entries;
        cache.github = github_entries;
        cache.market_at = now;
        cache.github_at = now;
        cache.market_retry = 0;
        cache.github_retry = 0;
        cache.market_error = None;
        cache.github_error = None;
        cache.catalog_warning = warning.clone();
        cache.github_missing = 0;
    });
    cache::persist();
    super::super::icons::wake(false);
    Ok((market_count, github_count, warning))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 空缓存（全新安装）：market/github 都没有条目。
    fn empty_cache(market_at: i64, market_retry: i64) -> cache::Cache {
        cache::Cache {
            market_at,
            market_retry,
            ..cache::Cache::default()
        }
    }

    /// 非空缓存：market 里有条目（empty = false，判定只看时间）。
    fn cache(market_at: i64, market_retry: i64) -> cache::Cache {
        let mut cache = empty_cache(market_at, market_retry);
        cache.market.push(super::super::types::Entry::default());
        cache
    }

    /// 手机端实测的回归场景（Magpie 桶恒为 0）：
    /// 缓存空 + 一次 `scope=store` 读 → 必须触发 wake（后台拉目录）。
    #[test]
    fn empty_script_catalog_triggers_refresh_on_store_read() {
        // 全新安装：market_at == 0、market/github 都空、没有失败冷却 → 拉。
        assert!(should_wake(&empty_cache(0, 0), 10_000, true));
    }

    #[test]
    fn disabled_schedule_never_wakes() {
        // 设置里关了 Magpie 插件检查 → 不拉（即使缓存是空的）。
        assert!(!should_wake(&empty_cache(0, 0), 10_000, false));
    }

    #[test]
    fn fresh_cache_does_not_wake() {
        // 6 小时 TTL 内拉成功过 → 不重复拉。
        assert!(!should_wake(&cache(10_000, 0), 10_000 + 1_000, true));
        assert!(should_wake(&cache(10_000, 0), 10_000 + catalog_ttl_ms(), true));
    }

    #[test]
    fn failure_cooldown_defers_then_recovers() {
        // 拉失败过：冷却期内不拉（避免风暴），到期后恢复。
        let retried_at = 10_000 + 5 * 60_000;
        assert!(!should_wake(&empty_cache(0, retried_at), 10_000 + 1_000, true));
        assert!(should_wake(&empty_cache(0, retried_at), retried_at, true));
    }
}
