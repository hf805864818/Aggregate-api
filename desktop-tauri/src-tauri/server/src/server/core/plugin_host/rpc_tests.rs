use super::*;

fn adapter() -> RpcAdapter {
    let info = serde_json::from_value(serde_json::json!({ "id": "demo", "label": "测试" }))
        .expect("最小 provider 描述有效");
    let host = Arc::new(Host::new(
        HostOptions::new("unused-test-plugin"),
        Arc::new(super::super::tests::TestCallbacks),
    ));
    RpcAdapter::new("demo".into(), ProviderKind::WorkBuddy, host, info)
}

#[test]
fn conversation_quota_keeps_class_reset_time_and_business_code() {
    let reset_at = 1_900_000_000_000;
    let error = conversation_error(
        403,
        UpstreamErrorClass::QuotaLimited {
            reset_at: Some(reset_at),
            status: 403,
            message: "daily pool exhausted".into(),
            upstream_code: Some(4291200),
        },
        &serde_json::json!({}),
    );
    assert_eq!(error.status_code, 403);
    assert_eq!(error.upstream_code, Some(4291200));
    assert_eq!(error.message, "daily pool exhausted");
    assert!(
        matches!(adapter().classify_conversation_error(&error), UpstreamErrorClass::QuotaLimited {
        reset_at: Some(at), status: 403, upstream_code: Some(4291200), ..
    } if at == reset_at)
    );
}

#[test]
fn an_explicit_fatal_429_is_not_reclassified_as_quota() {
    let error = conversation_error(
        429,
        UpstreamErrorClass::Fatal {
            status: 429,
            message: "temporary upstream failure".into(),
            upstream_code: Some(9),
        },
        &serde_json::json!({}),
    );
    assert!(matches!(
        adapter().classify_conversation_error(&error),
        UpstreamErrorClass::Fatal {
            status: 429,
            upstream_code: Some(9),
            ..
        }
    ));
}

#[test]
fn content_block_and_expired_token_survive_the_conversation_boundary() {
    let blocked = conversation_error(
        400,
        UpstreamErrorClass::ContentBlocked {
            status: 400,
            message: "content blocked".into(),
            upstream_code: Some(11128),
        },
        &serde_json::json!({}),
    );
    assert!(matches!(
        adapter().classify_conversation_error(&blocked),
        UpstreamErrorClass::ContentBlocked {
            status: 400,
            upstream_code: Some(11128),
            ..
        }
    ));
    let expired = conversation_error(
        401,
        UpstreamErrorClass::TokenExpired {
            message: "token expired".into(),
        },
        &serde_json::json!({}),
    );
    assert_eq!(expired.status_code, 401);
    assert!(matches!(
        adapter().classify_conversation_error(&expired),
        UpstreamErrorClass::TokenExpired { .. }
    ));
}

#[test]
fn empty_classification_message_falls_back_to_the_upstream_body() {
    let error = conversation_error(
        403,
        UpstreamErrorClass::QuotaLimited {
            reset_at: None,
            status: 403,
            message: String::new(),
            upstream_code: Some(42),
        },
        &serde_json::json!({ "message": "original explanation" }),
    );
    assert!(error.message.contains("original explanation"));
    assert_eq!(error.upstream_code, Some(42));
    assert!(matches!(
        adapter().classify_conversation_error(&error),
        UpstreamErrorClass::QuotaLimited { status: 403, .. }
    ));
}

#[test]
fn legacy_errors_without_classification_keep_their_fallback_behavior() {
    let adapter = adapter();
    let quota = GatewayError::with_status(429, "rate limited");
    assert!(matches!(
        adapter.classify_conversation_error(&quota),
        UpstreamErrorClass::QuotaLimited { .. }
    ));
    let permission = GatewayError::with_status(403, "permission denied");
    assert!(matches!(
        adapter.classify_conversation_error(&permission),
        UpstreamErrorClass::Fatal { status: 403, .. }
    ));
}

#[test]
fn plugin_request_too_large_maps_to_413_bad_request_hard_stop() {
    use crate::server::config::error_policy::{ErrorAction, ErrorKind};
    use crate::server::core::upstream::error_policy;

    let wire = proto::WireError::with_code(
        "协议转换请求或结果约 129.0 MiB，超过协议转换上限 128 MiB；请新建会话或减少图片后重试",
        "plugin_request_too_large",
    );
    let failure = rpc_error("phanthy", wire, proto::methods::gateway::CONVERSATION);
    assert_eq!(failure.status_code, 413);
    assert_eq!(failure.code.as_deref(), Some("plugin_request_too_large"));
    assert!(failure.message.contains("128 MiB"));

    let class = UpstreamErrorClass::Fatal {
        status: 413,
        message: failure.message.clone(),
        upstream_code: None,
    };
    let decision = error_policy::decide(
        "phanthy",
        "claude-sonnet-4-5",
        &class,
        413,
        &serde_json::json!({ "code": "plugin_request_too_large", "message": failure.message }),
        true,
        false,
    );
    assert_eq!(decision.kind, ErrorKind::BadRequest);
    assert_eq!(decision.action, ErrorAction::ReturnError);
    assert!(decision.hard_stop);
}

#[test]
fn plugin_resource_limit_preserves_known_host_messages_and_fallback_detail() {
    let known = rpc_error(
        "phanthy",
        proto::WireError::with_code("协议转换结果超过 4 MiB 限制", "plugin_resource_limit"),
        proto::methods::gateway::CONVERSATION,
    );
    assert_eq!(known.status_code, 503);
    assert_eq!(known.code.as_deref(), Some("plugin_resource_limit"));
    assert_eq!(known.message, "协议转换结果超过 4 MiB 限制");

    let memory_budget = rpc_error(
        "phanthy",
        proto::WireError::with_code("运行内存预算不足，未继续分配资源", "plugin_resource_limit"),
        proto::methods::gateway::CONVERSATION,
    );
    assert_eq!(memory_budget.message, "运行内存预算不足，未继续分配资源");

    let fallback = rpc_error(
        "phanthy",
        proto::WireError::with_code("自定义资源限制\n触发细节", "plugin_resource_limit"),
        proto::methods::gateway::CONVERSATION,
    );
    assert_eq!(fallback.status_code, 503);
    assert_eq!(fallback.message, "插件运行资源已达上限：自定义资源限制 触发细节");

    let strict_fallback = rpc_error(
        "qwenwork",
        proto::WireError::with_code("内部自由文本细节", "plugin_resource_limit"),
        proto::methods::gateway::CONVERSATION,
    );
    assert_eq!(strict_fallback.status_code, 503);
    assert_eq!(strict_fallback.message, "插件运行资源已达上限，未继续处理请求");
}


// ── 短信 / 登录交互链路的错误分类（A2A-SMS-502-FIX）──────────────
//
// 手机端「获取验证码」报 HTTP 502 的根因：插件（wasm）把上游发码失败折成
// 不带 `error.status` 的纯 code 错误，`rpc_error` 的兜底分支一律回 502，
// 客户端 `isGatewayProxyError` 把它当「网关服务暂不可用」。登录交互链路的
// 业务失败应回 4xx，错误原文照抄，不再伪装成网关故障。

#[test]
fn login_interaction_business_failure_is_not_reported_as_gateway_502() {
    let error = proto::WireError {
        message: "上游拒绝发送短信：手机号不存在".into(),
        code: Some("upstream_rejected".into()),
    };
    // 真实链路：sms_action 把通道常量 admin.action 换成 login.sms.interaction
    // 交给 rpc_error（见 rpc.rs sms_action 的说明），短信链路据此进 400 兜底。
    let failure = rpc_error("leo", error, "login.sms.interaction");
    assert_eq!(failure.status_code, 400);
    assert!(failure.message.contains("上游拒绝发送短信"));
    assert_eq!(failure.code.as_deref(), Some("upstream_rejected"));
}

#[test]
fn login_interaction_pointed_codes_keep_their_precise_status() {
    // 点名族优先于新的 400 兜底：禁用仍是 403、超时仍是 504、参数错仍是 400。
    let forbidden = rpc_error(
        "leo",
        proto::WireError { message: "m".into(), code: Some("forbidden".into()) },
        "admin.action",
    );
    assert_eq!(forbidden.status_code, 403);
    let timeout = rpc_error(
        "leo",
        proto::WireError { message: "m".into(), code: Some("timeout".into()) },
        "admin.action",
    );
    assert_eq!(timeout.status_code, 504);
    let bad = rpc_error(
        "leo",
        proto::WireError { message: "m".into(), code: Some("bad_params".into()) },
        "admin.action",
    );
    assert_eq!(bad.status_code, 400);
}

#[test]
fn non_login_unclassified_failures_stay_502() {
    let error = proto::WireError {
        message: "上游异常".into(),
        code: Some("weird_plugin_code".into()),
    };
    let failure = rpc_error("demo", error, "usage.query");
    assert_eq!(failure.status_code, 502);
}

#[test]
fn sms_upstream_http_error_passthrough_keeps_plugin_status() {
    // 带 `error.status` 的 provider_http 信封：control_error 原样透传插件给的
    // HTTP 状态（如上游 403），不进兜底分支 —— 这条行为不应被新改动破坏。
    let error = proto::WireError::with_code(
        String::from("上游接口返回 403"),
        format!("provider_http:{}", serde_json::json!({ "status": 403 })),
    );
    let failure = rpc_error("leo", error, "admin.action");
    assert_eq!(failure.status_code, 403);
    assert!(failure.message.contains("403"));
}
