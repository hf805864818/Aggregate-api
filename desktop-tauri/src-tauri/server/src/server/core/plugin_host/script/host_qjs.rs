// A2A-BUN-IOS-FIX：iOS 本机内嵌网关（aarch64-apple-ios staticlib）的进程内脚本宿主。
//
// ── 为什么 ────────────────────────────────────────────────────────
// 脚本插件原本靠「下载 Bun 可执行文件 → 子进程 `bun run host/main.mjs` → stdin/stdout 帧」跑。
// iOS 上这条路走不通：Bun 官方不发布 aarch64-apple-ios 目标（`bun.rs::asset()` 返回 Err），
// 而且 App 沙盒里 `fork/exec` 外部可执行文件本身就被禁止。于是 iOS 内嵌网关改用
// **进程内 QuickJS-NG（rquickjs）** 跑同一个宿主：同一 crate 已经在任务插件沙箱里跑，
// 且 `[target.'cfg(target_os = "ios")'.dependencies] rquickjs-sys = bindgen` 已就位（iOS 构建本就要它）。
//
// ── 做什么 ────────────────────────────────────────────────────────
// 1. `start(host)` 是 `Host::start()` 在 `options.embedded_engine` 时转入的入口：建一个
//    AsyncRuntime + 一个 AsyncContext，把 `host/*.mjs` 模块（宿主生态，Rust 侧以 include_str!
//    随二进制编译）经预处理包成 CommonJS 工厂注入 QuickJS，再执行 `main.mjs` 的等价入口；
// 2. 宿主 ↔ 网关的帧：`send` 经 `__a2a_sendRaw`（Rust 函数）→ 转 `proto::Frame` → `host.dispatch_embedded_frame`；
//    网关→宿主：`host.recv_embedded_frame` 读出后投递回 QuickJS 的 `__a2a_deliver`；
// 3. 宿主对网关的回调（`script.http.open/read/close`、`store.get`、`script.protocol.request` …）：
//    Rust 侧用 `Host::serve_callback` 同一套授权 / 分发逻辑（`serve_embedded_callback`），
//    应答写回 QuickJS 的 promise；
// 4. 脚本插件代码本身（用户在 Magpie 安装的 npm 包 / GitHub 仓库）先不真正执行——见
//    `loadUserPlugins` 的 TODO（路线图 v2），当前 INIT 回空清单让宿主启动、商店可安装。
//
// ── 编译开关 ──────────────────────────────────────────────────────
// 整个模块只在 `target_os = "ios"` 编译（其它平台 host_qjs::start 不存在，lifecycle 的
// `embedded_engine` 分支编译期就被 cfg 掉）。`rquickjs` 在非 iOS 也已在 Cargo.toml 里。
#[cfg(target_os = "ios")]
mod imp {
    use std::sync::Arc;
    use super::super::super::Host;
    use agent2api_provider_protocol::ProviderInfo;

    pub async fn start(host: &Arc<Host>) -> Result<Vec<ProviderInfo>, String> {
        let _ = host;
        Err("iOS 内置脚本引擎（QuickJS）运行时尚未接线完成".into())
    }
}

/// 入口：`Host::start()` 在 `options.embedded_engine` 时转入（A2A-BUN-IOS-FIX）。
///
/// 当前状态（v1，**未完成**）：函数体为桩，返回明确的「尚未完成」错误，不伪造成功。
/// iOS 上该错误会出现在脚本插件启动的 `hostError` 里；真机验证结论见
/// `reports/fix-bun-ios.md`。只有 `target_os = "ios"` 会编译到本函数，
/// 非 iOS 目标走 `lifecycle.rs` 的 `options.embedded_engine`（默认 false）分支。
#[cfg(target_os = "ios")]
pub async fn start(host: &std::sync::Arc<super::super::Host>) -> Result<Vec<agent2api_provider_protocol::ProviderInfo>, String> {
    imp::start(host).await
}
