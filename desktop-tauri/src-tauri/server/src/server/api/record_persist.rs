use crate::server::core::upstream::usage;
use crate::server::logging;
use crate::server::request_stats::{AttemptDetail, LimiterEvent, NewRequestEntry, PrivacyHit, RetryEvent, SensitiveHit};

use super::pipeline::{truncate_chars, RecordContext, ERROR_SUMMARY_CHARS};

/// 落库前的错误文案脱敏（S6-02）。
///
/// 控制台那条通道一直走 `logging::redact_text`，但**落库**这条路没走 ——
/// 上游把 Key 写进错误体时，请求日志页里就是明文。所有进 `error` 列的文案
/// 统一从这里过，避免下次再出现「某个分支忘了脱敏」。
fn redact_error(text: &str) -> String {
    logging::redact_text(text)
}

pub(super) fn stored_attempt_details(list: &[usage::AttemptDetail]) -> Vec<AttemptDetail> {
    list.iter()
        .map(|item| AttemptDetail {
            provider: item.provider.clone(),
            account: item.account.clone(),
            account_id: item.account_id.clone(),
            candidate_id: item.candidate_id.clone(),
            member_id: item.member_id.clone(),
            model: item.model.clone(),
            reasoning: item.reasoning.clone(),
            reason: item.reason.clone(),
            sticky_hit: item.sticky_hit,
            started_at: item.started_at,
            response_at: item.response_at,
            finished_at: item.finished_at,
            status: item.status,
            // S6-02：attempt 的 error 也是上游原文（`invalid key sk-…`），
            // 同样不能原样进库。
            error: item.error.as_deref().map(redact_error),
            retries: item.retries.iter().map(|retry| RetryEvent {
                reason: retry.reason.clone(),
                status: retry.status,
                delay_ms: retry.delay_ms,
            }).collect(),
            notice: item.notice.clone(),
            body_bytes: item.body_bytes,
            error_policy: item.error_policy.clone(),
            parallel_batch: item.parallel_batch.clone(),
            parallel_outcome: item.parallel_outcome.clone(),
            proxy_mode: item.proxy_mode.clone(),
            proxy_label: item.proxy_label.clone(),
            proxy_addr: item.proxy_addr.clone(),
        })
        .collect()
}

pub(super) fn stored_sensitive_hits(list: &[usage::SensitiveHit]) -> Vec<SensitiveHit> {
    list.iter().map(|hit| SensitiveHit {
        word: hit.word.clone(),
        count: hit.count,
    }).collect()
}

pub(super) fn stored_privacy_hits(list: &[usage::PrivacyHit]) -> Vec<PrivacyHit> {
    list.iter()
        .map(|hit| PrivacyHit {
            kind: hit.kind.clone(),
            count: hit.count,
            action: hit.action.clone(),
            restored: hit.restored,
        })
        .collect()
}

pub fn record_entry(context: &RecordContext, fallback_error: Option<String>) {
    crate::server::core::blocking::in_place(|| persist(context, fallback_error));
}

fn persist(context: &RecordContext, fallback_error: Option<String>) {
    super::vision_compat_record::persist(context);
    let mut snapshot = context.telemetry.snapshot();
    let finished_at = logging::now_ms();
    let duration_ms = finished_at - context.started_at;
    let first_response_ms = snapshot
        .first_content_at
        .or(snapshot.first_response_at)
        .or(snapshot.first_frame_at)
        .map(|at| (at - context.started_at).max(0));
    let attempt_started_at = snapshot.attempts_detail.last().and_then(|item| item.started_at);
    let speed_protocol = if !context.client_protocol.is_empty() {
        context.client_protocol.as_str()
    } else {
        snapshot.upstream_protocol.as_str()
    };
    let (decode_tokens, decode_ms, decode_status) = if context.is_stream {
        let pre_coalesce = (snapshot.upstream_timing_rounds == 1)
            .then_some(snapshot.upstream_stream_timing.as_ref())
            .flatten()
            .filter(|summary| summary.is_stream);
        let (timing_summary, timing_protocol) = match pre_coalesce {
            Some(summary) => (Some(summary), "chat_completions"),
            None => (snapshot.stream_timing.as_ref(), speed_protocol),
        };
        match timing_summary.map(|summary| {
            crate::server::core::upstream::stream_timing::compute_decode_metrics(
                snapshot.completion_tokens,
                snapshot.reasoning_tokens,
                context.started_at,
                attempt_started_at,
                finished_at,
                timing_protocol,
                summary,
            )
        }) {
            Some(outcome) => (
                outcome.decode_tokens,
                outcome.decode_ms,
                outcome.status.as_str().to_string(),
            ),
            None => (None, None, String::new()),
        }
    } else {
        (None, None, "non_stream".to_string())
    };
    let error = snapshot.error.clone().or(fallback_error).map(|text| {
        // S6-02：**先脱敏再截断**。反过来（先截断）有两个坏处：
        //   ① 错误体被截在半路就不再是合法 JSON，`redact_text` 只能退到
        //      自由文本 + 正则兜底那一档，按 key 名的结构化脱敏整个失效；
        //   ② 截断点落在密钥中间时，剩下的半截前缀仍足以暴露密钥类型。
        let text = redact_error(&text);
        if context.raw_request.is_some() || context.raw_response.is_some()
            || context.telemetry.capture().is_some() || crate::server::core::debug_traffic::enabled()
        {
            text
        } else {
            truncate_chars(&text, ERROR_SUMMARY_CHARS)
        }
    });
    snapshot.finish_trace(finished_at, error.as_deref());
    let attempts = snapshot.attempts.max(1);
    let mut entry = NewRequestEntry::new(context.model.clone(), context.status);
    entry.ts = Some(context.started_at);
    entry.id = snapshot.id.clone();
    entry.duration_ms = duration_ms;
    entry.first_response_ms = first_response_ms;
    entry.attempts = attempts;
    entry.account_id = snapshot.account_id;
    entry.account_name = snapshot.account_name;
    entry.provider = snapshot.provider;
    entry.client_model = context.client_model.clone();
    entry.upstream_model = snapshot.upstream_model;
    entry.downstream_request_id = snapshot.downstream_request_id;
    entry.upstream_request_id = snapshot.upstream_request_id;
    entry.client_reasoning = context.client_reasoning.clone();
    entry.upstream_reasoning = snapshot.upstream_reasoning;
    entry.client_protocol = context.client_protocol.clone();
    entry.upstream_protocol = snapshot.upstream_protocol;
    entry.attempt_details = stored_attempt_details(&snapshot.attempts_detail);
    entry.sensitive_hits = stored_sensitive_hits(&snapshot.sensitive_hits);
    entry.privacy_hits = stored_privacy_hits(&snapshot.privacy_hits);
    entry.route = snapshot.route.unwrap_or(serde_json::Value::Null);
    entry.is_test = context.is_test;
    entry.source = context.source.clone();
    entry.error = error;
    entry.prompt_tokens = snapshot.prompt_tokens;
    entry.completion_tokens = snapshot.completion_tokens;
    entry.total_tokens = snapshot.total_tokens;
    entry.cache_read_tokens = snapshot.cache_read_tokens;
    entry.cache_creation_tokens = snapshot.cache_creation_tokens;
    entry.cache_creation_1h_tokens = snapshot.cache_creation_1h_tokens;
    entry.reasoning_tokens = snapshot.reasoning_tokens;
    entry.is_stream = Some(context.is_stream);
    entry.decode_tokens = decode_tokens;
    entry.decode_ms = decode_ms;
    entry.decode_status = decode_status;
    entry.credit = snapshot.credit;

    // 限额沿用上游实际消耗，不能改用失败清零后的报表读数。
    let account = entry.account_id.clone();
    let request = entry.id.clone();
    let model = if entry.upstream_model.is_empty() { entry.model.clone() } else { entry.upstream_model.clone() };
    let limiter_event = (snapshot.attempts > 0).then_some(LimiterEvent {
        account: &account,
        request: &request,
        model: &model,
        channel: &snapshot.quota_channel,
        tokens: entry.total_tokens,
        started_at: context.started_at,
        finished_at,
    });
    context.stats.record_with_limiter(entry, limiter_event);
    // 正文独立提交，排障数据写入失败不能撤销明细与额度。
    //
    // ⚠️ raw_request / raw_response 是**未脱敏的原文**，这里刻意不过
    // `logging::redact_text`：脱敏之后就不是原文，预览对话 / 复现上游畸形响应
    // 这两条用途同时失效。它们的安全边界在采集侧不在落库侧 ——
    // `pipeline::raw::capture_raw_body` 要求 `debug_traffic::enabled()` 且
    // `request_log_enabled` 同时打开才会返回 `Some`，默认两者都是关的，
    // 即「仅调试开关下存」。反过来也要认：一旦打开这两个开关，
    // 请求日志页里就能看到带密钥的完整正文。
    context.stats.store_raw(
        &snapshot.id,
        context.started_at,
        context.raw_request.as_deref(),
        context.raw_response.as_deref(),
    );
    logging::verbose(
        "[Stats]",
        &format!(
            "记一条请求: model={} status={} {duration_ms}ms 首响={} attempts={attempts} tokens={}+{}（缓存 {}）",
            if context.model.is_empty() { "(未指定)" } else { &context.model },
            context.status,
            first_response_ms.map(|value| format!("{value}ms")).unwrap_or_else(|| "-".to_string()),
            snapshot.prompt_tokens,
            snapshot.completion_tokens,
            snapshot.cache_read_tokens,
        ),
    );
}

#[cfg(test)]
mod tests {
    use super::{redact_error, stored_attempt_details, usage};

    /// S6-02：attempt 的 error 是上游原文（`invalid key sk-…`），落库前必须脱敏。
    ///
    /// 控制台那条路（`logging::redact_text`）早就收口了，漏的是往请求日志库里
    /// 写的那条 —— 面板的「请求日志」页能直接看到这几个字段。
    #[test]
    fn stored_attempt_error_is_redacted() {
        let raw: usage::AttemptDetail = serde_json::from_value(serde_json::json!({
            "provider": "openai",
            "error": "upstream rejected: invalid key sk-live-1234567890abcdef",
        }))
        .expect("AttemptDetail 其余字段都有 serde default，这段 JSON 应当反序列化成功");

        let stored = stored_attempt_details(&[raw]);
        let error = stored[0].error.as_deref().unwrap_or_default();
        assert!(
            !error.contains("sk-live-1234567890abcdef"),
            "落库的 attempt error 里仍有明文密钥: {error}"
        );
        assert!(error.contains("invalid key"), "非敏感部分应原样保留: {error}");
    }

    /// S6-02：兜底 error 走的是另一条赋值（`snapshot.error.or(fallback_error)`），
    /// 同样要在落库前过一遍脱敏。JSON 形态正是老实现对它空操作的那种。
    #[test]
    fn fallback_error_is_redacted_before_store() {
        let stored = redact_error("请求失败: {\"api_key\":\"sk-live-1234567890abcdef\"}");
        assert!(
            !stored.contains("sk-live-1234567890abcdef"),
            "落库的 error 里仍有明文密钥: {stored}"
        );
        assert!(stored.contains("请求失败"), "前缀文案应保留: {stored}");
    }

    /// 非敏感的 attempt error 不该被改动（脱敏不能变成「把错误信息抹平」）。
    #[test]
    fn stored_attempt_error_keeps_plain_text() {
        let raw: usage::AttemptDetail = serde_json::from_value(serde_json::json!({
            "provider": "openai",
            "error": "HTTP 502 Bad Gateway（上游超时）",
        }))
        .expect("这段 JSON 应当反序列化成功");

        let stored = stored_attempt_details(&[raw]);
        assert_eq!(
            stored[0].error.as_deref(),
            Some("HTTP 502 Bad Gateway（上游超时）"),
        );
    }
}
