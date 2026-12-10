//! 「用量统计」聚合（`GET /api/usage/summary` 与 `GET /api/usage/timeseries`
//! 的数据层）。
//!
//! ── 为什么单开一层，而不是塞进 `report.rs` ──────────────────────
//! `report.rs` 的输入是「已经读回来的按天聚合表」（`BTreeMap<String, DailyEntry>`），
//! 它只做纯计算；而这里还要从两张表**按需取数**：`request_daily` 出请求数 /
//! 成功数 / 三个维度累计，`requests` 出 token 的入 / 出拆分（聚合表只存总量）。
//! 「取数 SQL + 摊平成响应原料」是这一层唯一的职责边界，与 `daily.rs` /
//! `sql.rs` 的分工一致：SQL 只出现在存储子模块里。
//!
//! ── 口径（与既有报表对齐）──────────────────────────────────────
//! * 请求数 / 成功数：`request_daily`（寿命独立于明细，明细被裁后历史曲线仍完整）；
//! * `tokens`（总量）：`request_daily.tokens`，与 `/api/stats/summary` 的
//!   `overview.tokens` 同源；
//! * `tokens_in` / `tokens_out`：`requests.prompt_tokens` / `completion_tokens`。
//!   聚合表**没有**这一对列，只有总量 —— 所以这两列只在明细保留期内有值，
//!   超出范围按 0 计并写进 `warnings`（不拿总量按比例拆：那是编数据）；
//! * `credits`：余额快照的按天差分（`core::credit_snapshots`，与
//!   `/api/stats/credits` 同一份实现），这里只把它摊到「天 / 账号」两维；
//! * 失败数 = `requests - successful`：聚合表只有成功列，没有失败列 ——
//!   与 `ProviderAccum` / `AccountAccum` 的减法口径一致。
//!
//! ── 时区 ────────────────────────────────────────────────────────
//! 日期一律是**服务端本地自然日**（`clock::today` / `clock::date_key`）；明细
//! 分组走 `clock::day_of`（与记账时写 `request_daily.date` 的**同一个函数**），
//! 不在 SQL 里用 `strftime(..., 'localtime')`（D2：两套本地时区实现会在时区变更
//! 后把同一批明细归到与聚合行不同的日期，导致同一天被拆成两行、总量重复计）。
//! 响应里的 `timezone` 是当前 UTC 偏移（如 `+08:00`），`timezoneOffsetSeconds`
//! 是同一件事的数值形态。
//!
//! ── 取数规模 ────────────────────────────────────────────────────
//! `request_daily` 按区间取（最多 90 行）；`requests` 只取区间内的 `ts` 与三个
//! token 列，逐行读完就累加进当天的桶（不在内存里保留明细），SQL 不做 `GROUP BY`、
//! 也不回「每天一行」。账号 / provider 两个维度来自区间内那 ≤90 行聚合行的 JSON
//! 列（`range_totals` 的既有实现），不是全表扫描。

use std::collections::BTreeMap;

use chrono::{Duration as ChronoDuration, NaiveDate};
use rusqlite::Connection;
use serde_json::{json, Value};

use super::clock::{self, date_key};
use super::daily;
use super::record::{AccountAccum, ProviderAccum};
use super::report;

/// `days` 的上限：两个端点共用（路由层据此给 400，数据层据此裁剪区间）。
pub(crate) const MAX_USAGE_DAYS: u32 = 90;

/// 积分快照读不到时的告警文案（此时 `credits` 记 0）。
pub(super) const CREDIT_UNAVAILABLE: &str =
    "credits 记 0：积分快照库不可用（account_credit_daily / account_credit_snapshots 未就绪）";

/// 一天（本地自然日）的读数。
#[derive(Clone, Debug, Default)]
pub(super) struct DayUsage {
    /// 当天请求数（`request_daily.requests`；没有聚合行时回落到明细条数）
    pub requests: i64,
    /// 当天成功数。`None` = 这一天**没有**按天聚合行（只有明细），
    /// 于是失败数无从计算 —— 见 [`DayUsage::errors`]。
    pub successful: Option<i64>,
    /// `request_daily.tokens`（当天总 token，长寿命）
    pub tokens: i64,
    /// 当天输入 token（`requests.prompt_tokens` 之和，明细保留期内才有）
    pub tokens_in: i64,
    /// 当天输出 token（`requests.completion_tokens` 之和）
    pub tokens_out: i64,
    /// 当天消耗的积分（余额快照差分）
    pub credits: f64,
    /// 这一天在 `requests` 明细里出现过（用于判断 token 拆分有没有覆盖到）
    pub detail_seen: bool,
    /// 这一天在 `requests` 明细里读到的条数（D3：与 `request_daily.requests`
    /// 比对，不相等就说明明细被裁剪 / 丢失过，`tokens_in/out` 只是部分覆盖）
    pub detail_requests: i64,
}

impl DayUsage {
    /// 失败数 = 请求数 − 成功数；没有聚合行时记 0（调用方会写一条 `warnings`）。
    pub(super) fn errors(&self) -> i64 {
        match self.successful {
            Some(successful) => (self.requests - successful).max(0),
            None => 0,
        }
    }
}

/// 一次聚合读出的全部原料（响应装配在 [`summary_json`] / [`timeseries_json`]）。
pub(super) struct Loaded {
    pub days: BTreeMap<String, DayUsage>,
    pub accounts: Vec<AccountAccum>,
    pub providers: Vec<ProviderAccum>,
    pub credits_by_account: BTreeMap<String, f64>,
    pub warnings: Vec<String>,
}

/// 明细侧的取数语句：**只取 `ts` 与三个 token 列**，日期归组在 Rust 侧用
/// `clock::day_of(ts)` 做。
///
/// 为什么不在 SQL 里 `strftime('%Y-%m-%d', ts / 1000, 'unixepoch', 'localtime')`
/// 分组（D2）：`request_daily.date` 是**记账当时**用 `clock::day_of` 落下的本地日，
/// 而 SQL 的 `localtime` 与 `chrono::Local` 是两套实现。时区变更后同一批明细会被
/// SQL 归到与聚合行不同的日期上，于是同一天多出一行、`totals` 重复计。归组改成
/// 与记账同一个函数，「明细 → 天」的口径只剩一处实现。
const DETAIL_QUERY: &str = "SELECT ts, COALESCE(prompt_tokens, 0), COALESCE(completion_tokens, 0), \
     COALESCE(total_tokens, 0) \
     FROM requests \
     WHERE ts >= ?1 AND ts < ?2 AND status <> 0 AND is_test = 0 \
     ORDER BY ts";

/// `days` 天的闭区间窗口 `[from, to]`（含今天）。
///
/// 日期算不出来（`days` 极端大）时给 `None`，由调用方按 500 处理 —— 这里不做
/// 静默夹紧：区间被悄悄改小会让响应里的 `range` 与请求参数对不上。
pub(super) fn window(days: u32) -> Option<(NaiveDate, NaiveDate)> {
    let span = ChronoDuration::days(i64::from(days.max(1)) - 1);
    let today = clock::today();
    Some((today.checked_sub_signed(span)?, today))
}

/// 读区间内的全部原料。库不可用 / SQL 失败 → `Err`，由调用方给 500；
/// 库里没有数据是正常结果：`days` 为空表、账号与 provider 为空数组。
pub(super) fn load(conn: &Connection, from: NaiveDate, to: NaiveDate) -> rusqlite::Result<Loaded> {
    let from_key = date_key(from);
    let to_key = date_key(to);
    // 先取按天聚合行（一次区间读，最多 90 行），再整段交给既有的区间累计：
    // 账号 / provider 维度的加法规则（含「未知」兜底组）只有 `range_totals` 一处实现。
    let daily_rows = daily::select_daily_range(conn, &from_key, &to_key)?;
    let totals = report::range_totals(&daily_rows, &from_key, &to_key);
    let mut loaded = Loaded {
        days: BTreeMap::new(),
        accounts: totals.account_totals,
        providers: totals.provider_totals,
        credits_by_account: BTreeMap::new(),
        warnings: Vec::new(),
    };
    for (key, day) in &daily_rows {
        loaded.days.insert(
            key.clone(),
            DayUsage {
                requests: day.requests,
                successful: Some(day.successful),
                tokens: day.tokens,
                ..DayUsage::default()
            },
        );
    }

    let Some((start_ms, end_ms)) = super::request_date_bounds(from, to) else {
        return Ok(loaded);
    };
    // 明细侧逐行读，按 `clock::day_of(ts)` 归到本地日 —— 与记账写
    // `request_daily.date` 是**同一个函数**（D2）。`status <> 0` 与 `is_test = 0`
    // 与 `fold_into_daily` 的过滤条件逐字一致：在途行与模型测试不计入聚合口径。
    //
    // 不在 SQL 里 GROUP BY：`strftime(..., 'localtime')` 与 `chrono::Local` 是两套
    // 本地时区实现，时区变更后会把同一批明细归到与聚合行不同的日期，同一天被拆成
    // 两行、总量重复计。SQL 只负责按 ts 过滤 + 取 token 列。
    let mut stmt = conn.prepare(DETAIL_QUERY)?;
    let mut rows = stmt.query([start_ms, end_ms])?;
    // 每天一个桶：(条数, tokens_in, tokens_out, tokens)。只留聚合值，不保留明细行。
    let mut detail: BTreeMap<String, (i64, i64, i64, i64)> = BTreeMap::new();
    while let Some(row) = rows.next()? {
        let ts: i64 = row.get(0)?;
        let tokens_in: i64 = row.get(1)?;
        let tokens_out: i64 = row.get(2)?;
        let tokens: i64 = row.get(3)?;
        let bucket = detail
            .entry(date_key(clock::day_of(ts)))
            .or_insert((0, 0, 0, 0));
        bucket.0 += 1;
        bucket.1 += tokens_in.max(0);
        bucket.2 += tokens_out.max(0);
        bucket.3 += tokens.max(0);
    }

    let mut detail_only: Vec<String> = Vec::new();
    for (day, (count, tokens_in, tokens_out, tokens)) in detail {
        if !loaded.days.contains_key(&day) {
            detail_only.push(day.clone());
            loaded.days.insert(
                day.clone(),
                DayUsage {
                    requests: count,
                    successful: None,
                    tokens,
                    ..DayUsage::default()
                },
            );
        }
        if let Some(entry) = loaded.days.get_mut(&day) {
            entry.tokens_in = tokens_in;
            entry.tokens_out = tokens_out;
            entry.detail_seen = true;
            entry.detail_requests = count;
        }
    }

    if !detail_only.is_empty() {
        loaded.warnings.push(format!(
            "{} 天缺少按天聚合行（{}）：requests 回落到明细条数，errors 记 0",
            detail_only.len(),
            sample_dates(&detail_only),
        ));
    }
    let uncovered: Vec<String> = loaded
        .days
        .iter()
        .filter(|(_, day)| day.requests > 0 && !day.detail_seen)
        .map(|(key, _)| key.clone())
        .collect();
    if !uncovered.is_empty() {
        loaded.warnings.push(format!(
            "{} 天缺少 requests 明细（{}）：tokens_in/tokens_out 记 0 —— 明细按保留期裁剪，长区间请以 tokens 总量为准",
            uncovered.len(),
            sample_dates(&uncovered),
        ));
    }
    // D3：有明细但条数与聚合行对不上 = 明细被裁剪 / 丢过（不是「完全没明细」，
    // 那条由上面的 uncovered 报）。只告警、不拿总量按比例拆 —— `tokens_in/out`
    // 保持「已有明细之和」的口径，宁可少算也不编数据。
    let partial: Vec<String> = loaded
        .days
        .iter()
        .filter(|(_, day)| day.detail_seen && day.detail_requests != day.requests)
        .map(|(key, day)| format!("{key} {}/{} 条", day.detail_requests, day.requests))
        .collect();
    if !partial.is_empty() {
        loaded.warnings.push(format!(
            "{} 天明细不完整（{}），tokens_in/out 按已有明细计",
            partial.len(),
            sample_dates(&partial),
        ));
    }
    Ok(loaded)
}

/// 告警文案里最多列几个日期（更多时只给「等」）。
fn sample_dates(dates: &[String]) -> String {
    const MAX: usize = 5;
    let head: Vec<&str> = dates.iter().take(MAX).map(String::as_str).collect();
    if dates.len() > MAX {
        format!("{} 等", head.join("、"))
    } else {
        head.join("、")
    }
}

/// 把积分报表（`core::credit_snapshots::load_report` 的 JSON，与
/// `/api/stats/credits` 同一份）摊到「按天」与「按账号」两维。
///
/// 只从 `daily[].creditUsed` 累加：那是「当天相邻两条快照的已用量增量之和」；
/// 账号级的 `creditUsed` 就是它自己的按天之和 —— 两端都取会让同一笔消耗算两遍。
pub(super) fn merge_credits(loaded: &mut Loaded, report: &Value) {
    let Some(accounts) = report.get("accounts").and_then(Value::as_array) else {
        return;
    };
    for account in accounts {
        let id = account.get("id").and_then(Value::as_str).unwrap_or("").trim();
        let mut total = 0.0_f64;
        if let Some(daily) = account.get("daily").and_then(Value::as_array) {
            for item in daily {
                let Some(date) = item.get("date").and_then(Value::as_str) else {
                    continue;
                };
                let used = item.get("creditUsed").and_then(Value::as_f64).unwrap_or(0.0);
                if !used.is_finite() || used <= 0.0 {
                    continue;
                }
                total += used;
                loaded.days.entry(date.to_string()).or_default().credits += used;
            }
        }
        if !id.is_empty() && total > 0.0 {
            *loaded.credits_by_account.entry(id.to_string()).or_insert(0.0) += total;
        }
    }
}

/// `GET /api/usage/summary` 的响应体。
pub(super) fn summary_json(from: NaiveDate, to: NaiveDate, loaded: &Loaded) -> Value {
    let mut total_requests = 0_i64;
    let mut total_errors = 0_i64;
    let mut total_tokens_in = 0_i64;
    let mut total_tokens_out = 0_i64;
    let mut total_credits = 0.0_f64;
    let mut by_day: Vec<Value> = Vec::with_capacity(loaded.days.len());
    for (date, day) in &loaded.days {
        total_requests += day.requests;
        total_errors += day.errors();
        total_tokens_in += day.tokens_in;
        total_tokens_out += day.tokens_out;
        total_credits += day.credits;
        by_day.push(json!({
            "date": date,
            "requests": day.requests,
            "tokens_in": day.tokens_in,
            "tokens_out": day.tokens_out,
            "credits": round_credits(day.credits),
            "errors": day.errors(),
        }));
    }

    let mut accounts: Vec<Value> = Vec::new();
    for account in &loaded.accounts {
        let credits = loaded
            .credits_by_account
            .get(&account.account_id)
            .copied()
            .unwrap_or(0.0);
        // 「只统计有数据的账号」：区间内没有请求、也没有积分消耗的组不出现
        // （`range_totals` 的「未知」兜底组在覆盖完整时是 0，也会被这条滤掉）。
        if account.requests <= 0 && credits <= 0.0 {
            continue;
        }
        accounts.push(json!({
            "accountId": account.account_id,
            "label": account_label(account),
            "requests": account.requests,
            "credits": round_credits(credits),
            "errors": (account.requests - account.successful).max(0),
        }));
    }
    // 只有积分、没有请求的账号：余额快照覆盖了它（例如只在别的客户端消耗了积分），
    // 请求侧不会给它建行 —— 那笔消耗同样属于「有数据的账号」，不能从 by_account 消失。
    let known: std::collections::HashSet<&str> = loaded
        .accounts
        .iter()
        .map(|account| account.account_id.as_str())
        .collect();
    for (id, credits) in &loaded.credits_by_account {
        if *credits <= 0.0 || known.contains(id.as_str()) {
            continue;
        }
        accounts.push(json!({
            "accountId": id,
            "label": id,
            "requests": 0,
            "credits": round_credits(*credits),
            "errors": 0,
        }));
    }
    accounts.sort_by(|left, right| {
        let left_requests = left["requests"].as_i64().unwrap_or(0);
        let right_requests = right["requests"].as_i64().unwrap_or(0);
        right_requests.cmp(&left_requests).then_with(|| {
            let left_credits = left["credits"].as_f64().unwrap_or(0.0);
            let right_credits = right["credits"].as_f64().unwrap_or(0.0);
            right_credits.total_cmp(&left_credits).then_with(|| {
                left["accountId"]
                    .as_str()
                    .unwrap_or("")
                    .cmp(right["accountId"].as_str().unwrap_or(""))
            })
        })
    });

    let mut providers: Vec<&ProviderAccum> = loaded
        .providers
        .iter()
        .filter(|item| item.requests > 0)
        .collect();
    providers.sort_by(|left, right| {
        right
            .requests
            .cmp(&left.requests)
            .then(left.provider.cmp(&right.provider))
    });
    let by_provider: Vec<Value> = providers
        .iter()
        .map(|item| {
            json!({
                "provider": item.provider,
                "requests": item.requests,
                // 积分快照只有「账号 × 天」，没有 provider 维度 —— 这一列恒为 0，
                // 并写进 warnings。不拿 `requests.credit` 顶上：那只有部分上游上报，
                // 混进来会让它与其他 credits 字段不是同一个口径（等于伪造）。
                "credits": 0.0,
            })
        })
        .collect();

    let mut warnings = loaded.warnings.clone();
    if !by_provider.is_empty() {
        warnings.push(
            "by_provider.credits 恒为 0：积分快照只有「账号 × 天」，没有 provider 维度"
                .to_string(),
        );
    }

    json!({
        "range": { "from": date_key(from), "to": date_key(to) },
        "timezone": timezone_label(),
        "timezoneOffsetSeconds": timezone_offset_seconds(),
        "totals": {
            "requests": total_requests,
            "tokens_in": total_tokens_in,
            "tokens_out": total_tokens_out,
            "credits": round_credits(total_credits),
            "errors": total_errors,
        },
        "by_day": by_day,
        "by_account": accounts,
        "by_provider": by_provider,
        "warnings": warnings,
    })
}

/// `GET /api/usage/timeseries` 的响应体。
///
/// 只回**有数据的天**（不做补零）：没有数据的区间返回空数组，与「空库返回空
/// 数组」的约定一致；补零会把「这段时间没有记录」画成一条贴着 0 的曲线，
/// 与「有记录但值为 0」在图上分不开。
pub(super) fn timeseries_json(
    metric: &str,
    from: NaiveDate,
    to: NaiveDate,
    loaded: &Loaded,
) -> Value {
    let points: Vec<Value> = loaded
        .days
        .iter()
        .map(|(date, day)| {
            let value = match metric {
                "tokens" => day.tokens as f64,
                "credits" => round_credits(day.credits),
                // 路由层白名单已经挡掉其余取值，这里按 requests 兜底
                _ => day.requests as f64,
            };
            json!({ "t": date, "value": value })
        })
        .collect();
    json!({
        "metric": metric,
        "bucket": "day",
        "range": { "from": date_key(from), "to": date_key(to) },
        "timezone": timezone_label(),
        "timezoneOffsetSeconds": timezone_offset_seconds(),
        "points": points,
        "warnings": loaded.warnings,
    })
}

/// 账号展示名：聚合时留下的名字快照 → id → 「未知账号」（与 `report::build_accounts`
/// 同一优先级；账号被删后仍能显示一个可读的名字）。
fn account_label(account: &AccountAccum) -> String {
    if !account.account_name.trim().is_empty() {
        return account.account_name.trim().to_string();
    }
    if !account.account_id.trim().is_empty() {
        return account.account_id.trim().to_string();
    }
    report::UNKNOWN_ACCOUNT_LABEL.to_string()
}

/// 当前 UTC 偏移的可读形态（`+08:00`）。
fn timezone_label() -> String {
    chrono::Local::now().offset().to_string()
}

/// 当前 UTC 偏移的秒数（`28800`）。
fn timezone_offset_seconds() -> i32 {
    chrono::Local::now().offset().local_minus_utc()
}

/// 积分是小数（上游按 0.03 这类粒度扣），累加会出现 0.30000000000000004 ——
/// 对外保留 4 位，避免客户端把它当脏数据。
fn round_credits(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    (value * 10_000.0).round() / 10_000.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::db::Db;
    use crate::server::request_stats::{NewRequestEntry, RequestStats, Retention};

    fn temp_stats() -> (tempfile::TempDir, RequestStats) {
        let (dir, stats, _db) = temp_stats_with_db();
        (dir, stats)
    }

    /// 需要直接动库（构造部分覆盖 / 坏行）时用这一版：多返回一个 `Db` 句柄。
    fn temp_stats_with_db() -> (tempfile::TempDir, RequestStats, Db) {
        crate::server::logging::process_started_at();
        let dir = tempfile::tempdir().expect("应当能创建临时目录");
        let db = Db::open(&dir.path().join("agent2api.db")).expect("应当能创建临时数据库");
        // 第二个参数是「每次裁剪时现取保留期」的回调，不是值 —— 与 `request_stats::tests`
        // 里的 `Retention::default`（函数项）同一形态；写成 `Retention::default()` 会传进
        // 一个 `Retention` 值，类型对不上。
        (
            dir,
            RequestStats::with_db(Some(db.clone()), Retention::default),
            db,
        )
    }

    /// 造一条已结束的请求：`tokens` 是 `(prompt, completion)`。
    fn seed(
        stats: &RequestStats,
        id: &str,
        account: (&str, &str),
        day: NaiveDate,
        status: i64,
        tokens: (i64, i64),
    ) {
        seed_at(
            stats,
            id,
            account,
            clock::local_midnight_ms(day) + 3_600_000,
            status,
            tokens,
        );
    }

    /// 按**固定毫秒时间戳**记账（归组用例要跨本地零点，不能用「当天 + 1 小时」推）。
    fn seed_at(
        stats: &RequestStats,
        id: &str,
        account: (&str, &str),
        ts: i64,
        status: i64,
        tokens: (i64, i64),
    ) {
        let mut entry = NewRequestEntry::new("public-model", 200);
        entry.id = id.to_string();
        entry.ts = Some(ts);
        entry.account_id = account.0.to_string();
        entry.account_name = account.1.to_string();
        entry.provider = Some("test-provider".to_string());
        entry.status = status;
        entry.prompt_tokens = tokens.0;
        entry.completion_tokens = tokens.1;
        entry.total_tokens = tokens.0 + tokens.1;
        if status >= 400 {
            entry.error = Some("upstream failed".to_string());
        }
        stats.record(entry);
    }

    /// ① 空库：200 语义 + 空数组（不是 404、也不是报错）。
    #[test]
    fn empty_database_returns_empty_arrays() {
        let (_dir, stats) = temp_stats();
        let value = stats.usage_report(7).expect("空库也应当给出响应");
        assert_eq!(value["totals"]["requests"], 0);
        assert_eq!(value["totals"]["tokens_in"], 0);
        assert_eq!(value["totals"]["tokens_out"], 0);
        assert_eq!(value["totals"]["errors"], 0);
        assert_eq!(value["totals"]["credits"], 0.0);
        assert!(
            value["by_day"].as_array().expect("by_day 应当是数组").is_empty(),
            "空库的 by_day 必须是空数组"
        );
        assert!(
            value["by_account"].as_array().expect("by_account 应当是数组").is_empty(),
            "空库的 by_account 必须是空数组"
        );
        assert!(
            value["by_provider"].as_array().expect("by_provider 应当是数组").is_empty(),
            "空库的 by_provider 必须是空数组"
        );
        assert!(value["warnings"].is_array(), "warnings 恒为数组");
        assert!(
            value["timezone"].as_str().is_some_and(|text| !text.is_empty()),
            "响应里必须带 timezone"
        );
        let today = clock::today();
        let to_key = clock::date_key(today);
        let from_key = clock::date_key(today - ChronoDuration::days(6));
        assert_eq!(value["range"]["to"].as_str(), Some(to_key.as_str()));
        assert_eq!(value["range"]["from"].as_str(), Some(from_key.as_str()));
    }

    /// ② 按天分组：三天各一行，顺序升序，请求数 / token 入出 / 失败数都落在正确的日子。
    #[test]
    fn groups_requests_and_tokens_by_local_day() {
        let (_dir, stats) = temp_stats();
        let today = clock::today();
        let yesterday = today.pred_opt().expect("前一天");
        let day_before = yesterday.pred_opt().expect("前两天");
        seed(&stats, "a1", ("acct-a", "账号A"), day_before, 200, (8, 2));
        seed(&stats, "a2", ("acct-a", "账号A"), day_before, 200, (8, 2));
        seed(&stats, "a3", ("acct-a", "账号A"), day_before, 200, (8, 2));
        seed(&stats, "b1", ("acct-b", "账号B"), yesterday, 200, (8, 2));
        seed(&stats, "b2", ("acct-b", "账号B"), yesterday, 500, (0, 0));
        seed(&stats, "c1", ("acct-a", "账号A"), today, 200, (8, 2));
        seed(&stats, "c2", ("acct-a", "账号A"), today, 200, (8, 2));

        let value = stats.usage_report(3).expect("应当有响应");
        let rows = value["by_day"].as_array().expect("by_day 应当是数组");
        assert_eq!(rows.len(), 3, "三天都有数据，应当各一行");
        let before_key = clock::date_key(day_before);
        let yesterday_key = clock::date_key(yesterday);
        let today_key = clock::date_key(today);
        assert_eq!(rows[0]["date"].as_str(), Some(before_key.as_str()));
        assert_eq!(rows[0]["requests"], 3);
        assert_eq!(rows[0]["tokens_in"], 24);
        assert_eq!(rows[0]["tokens_out"], 6);
        assert_eq!(rows[0]["errors"], 0);
        assert_eq!(rows[1]["date"].as_str(), Some(yesterday_key.as_str()));
        assert_eq!(rows[1]["requests"], 2);
        assert_eq!(rows[1]["errors"], 1, "500 那条算失败");
        assert_eq!(rows[2]["date"].as_str(), Some(today_key.as_str()));
        assert_eq!(rows[2]["requests"], 2);

        assert_eq!(value["totals"]["requests"], 7);
        assert_eq!(value["totals"]["errors"], 1);
        assert_eq!(value["totals"]["tokens_in"], 48);
        assert_eq!(value["totals"]["tokens_out"], 12);
    }

    /// ③ 时间序列：只回有数据的天，且值取自对应指标。
    #[test]
    fn timeseries_returns_one_point_per_day_with_data() {
        let (_dir, stats) = temp_stats();
        let today = clock::today();
        seed(&stats, "a1", ("acct-a", "账号A"), today, 200, (8, 2));
        let value = stats
            .usage_timeseries(30, "requests")
            .expect("应当有响应");
        let points = value["points"].as_array().expect("points 应当是数组");
        assert_eq!(points.len(), 1);
        let today_key = clock::date_key(today);
        assert_eq!(points[0]["t"].as_str(), Some(today_key.as_str()));
        assert_eq!(points[0]["value"], 1.0);

        let tokens = stats
            .usage_timeseries(30, "tokens")
            .expect("应当有响应");
        assert_eq!(tokens["points"][0]["value"], 10.0, "8 + 2 个 token");
    }

    /// ④ by_account 只列**区间内真的有数据**的账号：窗口外有请求的账号不出现。
    #[test]
    fn by_account_lists_only_accounts_with_data_in_range() {
        let (_dir, stats) = temp_stats();
        let today = clock::today();
        let yesterday = today.pred_opt().expect("前一天");
        seed(&stats, "a1", ("acct-a", "账号A"), today, 200, (8, 2));
        seed(&stats, "a2", ("acct-a", "账号A"), today, 200, (8, 2));
        seed(&stats, "b1", ("acct-b", "账号B"), yesterday, 200, (8, 2));

        let value = stats.usage_report(1).expect("应当有响应");
        let rows = value["by_account"].as_array().expect("by_account 应当是数组");
        assert_eq!(rows.len(), 1, "窗口内只有 acct-a 有数据");
        assert_eq!(rows[0]["accountId"], "acct-a");
        assert_eq!(rows[0]["label"], "账号A");
        assert_eq!(rows[0]["requests"], 2);
        assert_eq!(rows[0]["errors"], 0);
    }

    /// ⑤ D2：明细按 `clock::day_of(ts)` 归组（与记账同一实现），SQL 里不再用
    /// `localtime`。用固定 ts 钉住跨本地零点的边界：零点前 1ms / 零点后 30min
    /// 必须落在两个日期键上，且各自与聚合行合并成一行（不重复计）。
    #[test]
    fn detail_grouping_uses_clock_day_of() {
        let (_dir, stats, db) = temp_stats_with_db();
        let day = NaiveDate::from_ymd_opt(2024, 3, 10).expect("合法日期");
        let midnight = clock::local_midnight_ms(day);
        let before = midnight - 1;
        let after = midnight + 30 * 60 * 1000;
        let next_midnight = clock::local_midnight_ms(day.succ_opt().expect("次日"));
        let next_after = next_midnight + 30 * 60 * 1000;

        seed_at(&stats, "d0", ("acct-a", "账号A"), before, 200, (4, 1));
        seed_at(&stats, "d1", ("acct-a", "账号A"), after, 200, (10, 2));
        seed_at(&stats, "d2", ("acct-a", "账号A"), next_after, 200, (6, 3));

        let loaded = db
            .with(|conn| {
                load(
                    conn,
                    day.pred_opt().expect("前一天"),
                    day.succ_opt().expect("次日"),
                )
            })
            .expect("数据库句柄应可用")
            .expect("读取应成功");

        let before_key = clock::date_key(day.pred_opt().expect("前一天"));
        let day_key = clock::date_key(day);
        let next_key = clock::date_key(day.succ_opt().expect("次日"));
        assert_eq!(loaded.days[&before_key].requests, 1);
        assert_eq!(loaded.days[&before_key].tokens_in, 4);
        assert_eq!(loaded.days[&day_key].requests, 1);
        assert_eq!(loaded.days[&day_key].tokens_in, 10);
        assert_eq!(loaded.days[&next_key].requests, 1);
        assert_eq!(loaded.days[&next_key].tokens_in, 6);
        assert_eq!(
            loaded.days.len(),
            3,
            "每天只有一行（明细与聚合行合并，不重复计）"
        );
        assert!(
            !DETAIL_QUERY.contains("localtime"),
            "明细归组必须在 Rust 侧用 clock::day_of，SQL 里不能再出现 localtime"
        );
    }

    /// ⑥ D3：明细条数少于聚合行时必须在 `warnings` 里点名「x/y 条」，
    /// 而不是只在「完全没明细」时才告警。
    #[test]
    fn partial_detail_coverage_is_reported() {
        let (_dir, stats, db) = temp_stats_with_db();
        let today = clock::today();
        seed(&stats, "p1", ("acct-a", "账号A"), today, 200, (8, 2));
        seed(&stats, "p2", ("acct-a", "账号A"), today, 200, (8, 2));
        // 模拟明细被裁掉一条：聚合行仍是 2，明细只剩 1。
        let removed = db
            .with(|conn| conn.execute("DELETE FROM requests WHERE id = 'p2'", []))
            .expect("数据库句柄应可用")
            .expect("删除应成功");
        assert_eq!(removed, 1);

        let loaded = db
            .with(|conn| load(conn, today, today))
            .expect("数据库句柄应可用")
            .expect("读取应成功");
        let key = clock::date_key(today);
        assert_eq!(loaded.days[&key].requests, 2, "请求数仍取聚合行");
        assert_eq!(loaded.days[&key].tokens_in, 8, "token 拆分只算已有明细");
        let warning = loaded
            .warnings
            .iter()
            .find(|text| text.contains("明细不完整"))
            .expect("部分覆盖必须告警");
        assert!(warning.contains("1 天"), "文案应给出天数：{warning}");
        assert!(warning.contains("1/2 条"), "文案应给出 x/y 条：{warning}");
        assert!(
            warning.contains("tokens_in/out 按已有明细计"),
            "文案应说明 token 口径：{warning}"
        );
    }
}
