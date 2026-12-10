//! 用量统计（`GET /api/usage/summary`、`GET /api/usage/timeseries`）。
//!
//! ── 为什么单开文件 ─────────────────────────────────────────────
//! `stats_api` 已经装了「报表 + 明细 + 保留期」三族端点，再塞两条进去会把那个
//! 文件推过 900 行；这两条端点的形状也自成一族（只读、固定 JSON 契约、按
//! `days` 取窗口），与既有报表的 `range` 档位不是同一套参数。数据层在
//! `request_stats::usage_report`，这里只做参数校验与响应封装。
//!
//! ── 鉴权 ───────────────────────────────────────────────────────
//! 挂 `protected`（`http::require_api_key`）：读到的是全量请求口径，与
//! `/api/usage`、`/api/stats/*` 同级。只读语义，不需要额外的写权限。
//!
//! ── 参数 ───────────────────────────────────────────────────────
//! * `days`：`1..=90`，缺省 7（summary）/ 30（timeseries），越界与非数字一律
//!   400 —— 与 `/api/stats/summary` 的 `range` 同一取舍：静默夹紧会让页面显示
//!   的区间与请求参数对不上，报错比默默改口径更容易排查；
//! * `metric`：`requests` / `tokens` / `credits`，缺省 `requests`，其余 400；
//! * `bucket`：目前只支持 `day`（缺省即 day），其余 400。
//!
//! ── 空数据 ─────────────────────────────────────────────────────
//! 库里没有数据是正常结果：200 + 空数组（不是 404）。只有统计库不可用才 500。

use std::collections::HashMap;

use axum::extract::{Query, State};
use axum::response::Response;

use crate::server::errors;
use crate::server::http::ok_json;
use crate::server::request_stats::MAX_USAGE_DAYS;
use crate::server::ServerState;

/// 查询串（与 `stats_api` / `logs_api` 同一写法：HashMap 比给每个参数定义结构体
/// 更贴合「有则用、无则忽略」的语义）。
type Params = HashMap<String, String>;

const DEFAULT_SUMMARY_DAYS: u32 = 7;
const DEFAULT_TIMESERIES_DAYS: u32 = 30;
const METRICS: [&str; 3] = ["requests", "tokens", "credits"];
const BUCKETS: [&str; 1] = ["day"];

/// 取「有效」的文本参数：空串与全空白一律当缺省，返回值已 trim
/// （与 `stats_api::text_of` 同一口径：`?days=` 这类空值按没传处理）。
fn text_of(params: &Params, key: &str) -> Option<String> {
    params
        .get(key)
        .map(|text| text.trim())
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

/// `days`：缺省取 `default`；非数字 / 0 / 超过上限一律 400。
fn parse_days(params: &Params, default: u32) -> Result<u32, Response> {
    let Some(raw) = text_of(params, "days") else {
        return Ok(default);
    };
    match raw.parse::<u32>() {
        Ok(days) if (1..=MAX_USAGE_DAYS).contains(&days) => Ok(days),
        _ => Err(errors::management_error(
            400,
            format!("days 取值非法: {raw}（合法范围: 1-{MAX_USAGE_DAYS} 的整数）"),
        )),
    }
}

/// `metric`：缺省 `requests`，白名单外 400。
fn parse_metric(params: &Params) -> Result<&'static str, Response> {
    let requested = text_of(params, "metric").unwrap_or_else(|| "requests".to_string());
    match requested.as_str() {
        "requests" => Ok("requests"),
        "tokens" => Ok("tokens"),
        "credits" => Ok("credits"),
        other => Err(errors::management_error(
            400,
            format!("metric 取值非法: {other}（合法值: {}）", METRICS.join("、")),
        )),
    }
}

/// `bucket`：只支持 `day`（缺省即 day）。
fn parse_bucket(params: &Params) -> Result<&'static str, Response> {
    let requested = text_of(params, "bucket").unwrap_or_else(|| "day".to_string());
    if BUCKETS.contains(&requested.as_str()) {
        Ok("day")
    } else {
        Err(errors::management_error(
            400,
            format!("bucket 取值非法: {requested}（合法值: {}）", BUCKETS.join("、")),
        ))
    }
}

/// `GET /api/usage/summary?days=7`
///
/// 响应：`{ range:{from,to}, timezone, timezoneOffsetSeconds, totals:{requests,
/// tokens_in, tokens_out, credits, errors}, by_day:[…], by_account:[…],
/// by_provider:[…], warnings:[…] }`（字段口径见 `request_stats::usage_report`）。
///
/// 同步读库放进 `spawn_blocking`：与 `stats_api::stats_summary` 同一理由
/// （SQLite 读 + 统计锁不该占住 tokio worker 线程）。
pub async fn usage_summary(State(state): State<ServerState>, Query(params): Query<Params>) -> Response {
    let days = match parse_days(&params, DEFAULT_SUMMARY_DAYS) {
        Ok(days) => days,
        Err(response) => return response,
    };
    let stats = state.request_stats();
    match tokio::task::spawn_blocking(move || stats.usage_report(days)).await {
        Ok(Some(value)) => ok_json(value),
        // 库不可用：如实 500，不给一份「看着像没用量」的空报表
        Ok(None) => errors::management_error(500, "用量统计读取失败：统计数据库不可用"),
        Err(error) => errors::management_error(500, format!("用量统计计算任务失败: {error}")),
    }
}

/// `GET /api/usage/timeseries?metric=requests|tokens|credits&days=30&bucket=day`
///
/// 响应：`{ metric, bucket, range:{from,to}, timezone, timezoneOffsetSeconds,
/// points:[{t,value}], warnings:[…] }`。`t` 是本地自然日 `YYYY-MM-DD`，
/// 只列**有数据的天**（不补零，与「空库返回空数组」同一取舍）。
pub async fn usage_timeseries(
    State(state): State<ServerState>,
    Query(params): Query<Params>,
) -> Response {
    let days = match parse_days(&params, DEFAULT_TIMESERIES_DAYS) {
        Ok(days) => days,
        Err(response) => return response,
    };
    let metric = match parse_metric(&params) {
        Ok(metric) => metric,
        Err(response) => return response,
    };
    if let Err(response) = parse_bucket(&params) {
        return response;
    }
    let stats = state.request_stats();
    match tokio::task::spawn_blocking(move || stats.usage_timeseries(days, metric)).await {
        Ok(Some(value)) => ok_json(value),
        Ok(None) => errors::management_error(500, "用量序列读取失败：统计数据库不可用"),
        Err(error) => errors::management_error(500, format!("用量序列计算任务失败: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;

    fn params(pairs: &[(&str, &str)]) -> Params {
        pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    }

    /// ③ `days` 越界 → 400（0 / 91 / 非数字都是越界，不是「按默认值处理」）。
    #[test]
    fn days_out_of_range_is_a_400() {
        for raw in ["0", "91", "999", "-1", "abc", "7.5"] {
            let response = parse_days(&params(&[("days", raw)]), DEFAULT_SUMMARY_DAYS)
                .expect_err("days 越界应当被拒绝");
            assert_eq!(
                response.status(),
                StatusCode::BAD_REQUEST,
                "days={raw} 应当是 400"
            );
        }
    }

    /// 合法 `days`（含边界 1 / 90）与缺省值都正常通过。
    ///
    /// 用 `.ok()` 而不是 `.expect()`：`Response` 不一定实现 `Debug`，
    /// `Result::expect` 会因此编不过；这里只关心「有没有被拒绝」。
    #[test]
    fn days_inside_the_range_is_accepted() {
        assert_eq!(
            parse_days(&params(&[]), DEFAULT_SUMMARY_DAYS).ok(),
            Some(DEFAULT_SUMMARY_DAYS)
        );
        assert_eq!(parse_days(&params(&[("days", "1")]), DEFAULT_SUMMARY_DAYS).ok(), Some(1));
        assert_eq!(
            parse_days(&params(&[("days", "90")]), DEFAULT_SUMMARY_DAYS).ok(),
            Some(MAX_USAGE_DAYS)
        );
        assert_eq!(
            parse_days(&params(&[("days", " 30 ")]), DEFAULT_TIMESERIES_DAYS).ok(),
            Some(30)
        );
    }

    /// 未知 `metric` → 400；缺省是 requests。
    #[test]
    fn unknown_metric_is_a_400() {
        let response = parse_metric(&params(&[("metric", "latency")]))
            .expect_err("未知指标应当被拒绝");
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(parse_metric(&params(&[])).ok(), Some("requests"));
        assert_eq!(
            parse_metric(&params(&[("metric", "credits")])).ok(),
            Some("credits")
        );
    }

    /// 暂不支持 `week` / `hour` 这类粒度 → 400（不静默按天处理）。
    #[test]
    fn bucket_other_than_day_is_a_400() {
        for raw in ["week", "hour", "month"] {
            let response = parse_bucket(&params(&[("bucket", raw)]))
                .expect_err("非 day 粒度应当被拒绝");
            assert_eq!(response.status(), StatusCode::BAD_REQUEST, "bucket={raw}");
        }
        assert_eq!(parse_bucket(&params(&[])).ok(), Some("day"));
    }
}
