//! 可独立安装的 OpenCode（v1 / v2）/ Pi / Magpie 提供商脚本，共用按需下载的 Bun 宿主。

mod bun;
mod bun_config;
/// A2A-BUN-IOS-FIX：iOS 本机内嵌网关的进程内 QuickJS 引擎宿主（无 Bun 可执行文件时替代）。
pub(super) mod host_qjs;
mod catalog;
mod distribution;
mod dependencies;
mod download;
mod website;
pub(crate) mod icons;
pub(crate) mod identities;
mod login_ui;
mod local;
pub(super) mod model_catalog;
pub(crate) mod native;
mod operations;
mod packages;
mod protocol;
pub(super) mod runtime;
mod source;
mod settings;
pub use bun::{configure_runtime, snapshot as runtime_snapshot, test_candidate as test_runtime};
pub use settings::configure;
pub(super) mod storage;
mod trace;
mod transport;
mod updates;
mod usage;
pub use usage::install_stats;
pub(super) use usage::record as record_usage;
mod websocket;

pub(crate) use login_ui::{decorate as decorate_login, remember as remember_login};
pub(super) use websocket::{abort as abort_ws, open as open_ws, open_with_policy as open_ws_with_policy, read as read_ws, send as send_ws};
pub use operations::{
    bind_alias, change, dismiss_error, install, install_archive, operation, preview_archive,
    reconcile_after_restore,
};
pub use packages::MAX_PACKAGE_BYTES;
pub(super) use protocol::{close as close_stream, open as open_stream, push as push_stream};
pub(super) use runtime::{host, observe_concurrency, package_for_provider, registered_label};
pub use runtime::{
    badge_snapshot, concurrency_default, installed_provider, known_provider, provider_icons,
    provider_state, snapshot, snapshot_installed, snapshot_store, start, store_counts,
};
pub use updates::check as check_updates;
pub(crate) use updates::{refresh_outcomes as refresh_update_outcomes, snapshot as updates_snapshot};
pub(crate) use catalog::{refresh_now as refresh_catalog_now, status as catalog_status};
pub(crate) use model_catalog::refresh_if_active as refresh_model_catalog_if_active;
pub fn refresh_catalog() -> serde_json::Value {
    catalog::wake(true);
    catalog::status()
}
/// 启动时后台预热脚本生态目录（与 provider 侧 `catalog::spawn` 同一待遇）。
///
/// 为什么需要：全新安装（零脚本包）时 `script::start` 在注册表空清单处提前返回，
/// 目录的拉取只剩两个触发点 —— 第一次商店读取（`ensure_loaded`）与 6 小时一次的
/// 定时任务。内嵌网关（iOS / Android staticlib）上若第一次拉取失败，退避期内
/// 界面只能看到空的 Magpie 桶且没有「我们试过」的痕迹。启动时先拉一轮：
/// `wake(false)` 尊重缓存 TTL 与失败冷却，已在途 / 已新鲜时是空操作。
pub fn warm_catalog_on_boot() {
    if !crate::server::config::scheduled_settings().magpie_plugin_check.enabled {
        return;
    }
    catalog::wake(false);
}

pub(crate) fn refresh_catalog_on_page_open() {
    catalog::wake_for_page_open();
}
pub(super) use trace::{
    find as capture_for_trace, note_upstream_request_id as note_upstream_request_id_for_trace,
    register as register_trace,
};
pub(super) use transport::{
    clear as clear_transport, close as close_http, convert as convert_request, open, open_body_with_policy, open_frozen_once, open_pinned,
    open_tracked_body_with_policy, open_tracked_pinned_body, HttpOpenError, HttpOpenFailureStage, RequestBody,
    read as read_http, resolve_proxy, HttpDeadline, HttpHandle,
};

pub const HOST_ID: &str = "agent2api-script-host";
pub const MINIMAX_PACKAGE: &str = "@magpie-community/opencode-minimax-auth";
pub const MINIMAX_VERSION: &str = "0.2.1";

pub fn is_package(id: &str) -> bool {
    id.starts_with("script-")
}

/// 已安装脚本插件包（含停用）当前声明的 `(provider, packageId)` 列表。
///
/// 供 `POST /api/plugins/provider-alias` 校验「目标 provider 确实属于某个已安装
/// 脚本插件」——与 wasm 包一侧的 `plugin_host::list_packs()` 对称。
pub(crate) fn installed_provider_packages() -> Vec<(String, String)> {
    let Ok(registry) = storage::read() else {
        return Vec::new();
    };
    let mut result = Vec::new();
    for package in &registry.packages {
        let aliases = identities::package_aliases(package);
        let mut providers: Vec<String> = aliases.values().cloned().collect();
        for id in &package.providers {
            if !providers.contains(id) {
                providers.push(id.clone());
            }
        }
        for provider in providers {
            result.push((provider, package.id.clone()));
        }
    }
    result
}

fn root() -> std::path::PathBuf {
    crate::server::config::config_dir().join("script-plugins")
}

fn script_files() -> &'static [(&'static str, &'static str)] {
    &[
        (
            "bunfig.toml",
            "env = false\n[install]\nauto = \"disable\"\n",
        ),
        (
            "package.json",
            "{\"name\":\"agent2api-script-host\",\"private\":true,\"type\":\"module\"}\n",
        ),
        ("main.mjs", include_str!("host/main.mjs")),
        ("wire.mjs", include_str!("host/wire.mjs")),
        ("loader.mjs", include_str!("host/loader.mjs")),
        ("environment.mjs", include_str!("host/environment.mjs")),
        ("entries.mjs", include_str!("host/entries.mjs")),
        ("opencode-v2.mjs", include_str!("host/opencode-v2.mjs")),
        ("pi-protocol.mjs", include_str!("host/pi-protocol.mjs")),
        ("pi-adapter.mjs", include_str!("host/pi-adapter.mjs")),
        ("identity.mjs", include_str!("host/identity.mjs")),
        ("catalog.mjs", include_str!("host/catalog.mjs")),
        ("model-records.mjs", include_str!("host/model-records.mjs")),
        ("local-provider.mjs", include_str!("host/local-provider.mjs")),
        ("local-process.mjs", include_str!("host/local-process.mjs")),
        ("accounts.mjs", include_str!("host/accounts.mjs")),
        ("auth-record.mjs", include_str!("host/auth-record.mjs")),
        ("diagnostics.mjs", include_str!("host/diagnostics.mjs")),
        ("login.mjs", include_str!("host/login.mjs")),
        ("localization.mjs", include_str!("host/localization.mjs")),
        ("login-policy.mjs", include_str!("host/login-policy.mjs")),
        ("mobile-auth.mjs", include_str!("host/mobile-auth.mjs")),
        ("login-prompts.mjs", include_str!("host/login-prompts.mjs")),
        ("login-network.mjs", include_str!("host/login-network.mjs")),
        ("models.mjs", include_str!("host/models.mjs")),
        ("images.mjs", include_str!("host/images.mjs")),
    ("provider.mjs", include_str!("host/provider.mjs")),
        ("gemini.mjs", include_str!("host/gemini.mjs")),
        ("request.mjs", include_str!("host/request.mjs")),
        ("errors.mjs", include_str!("host/errors.mjs")),
        ("allowance.mjs", include_str!("host/allowance.mjs")),
        ("reports.mjs", include_str!("host/reports.mjs")),
        ("usage-policy.mjs", include_str!("host/usage-policy.mjs")),
        ("concurrency.mjs", include_str!("host/concurrency.mjs")),
        ("fetch.mjs", include_str!("host/fetch.mjs")),
        ("http2.mjs", include_str!("host/http2.mjs")),
        ("websocket.mjs", include_str!("host/websocket.mjs")),
    ]
}
