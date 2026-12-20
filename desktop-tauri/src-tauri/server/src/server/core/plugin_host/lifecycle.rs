pub(super) mod shutdown;

use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use agent2api_provider_protocol as proto;
use serde_json::json;
use tokio::sync::Mutex;

use super::process::{self, ExitReport, ProcessRun};
use super::{Host, Inner, StreamEvent};

const CRASH_BREAKER_THRESHOLD: u32 = 5;
const CRASH_BREAKER_WINDOW: Duration = Duration::from_secs(300);
const LOW_MEMORY_COOLDOWN: Duration = Duration::from_secs(15);

#[derive(Default)]
pub(super) struct CrashHistory {
    timestamps: VecDeque<Instant>,
}

impl CrashHistory {
    pub(super) fn record(&mut self, now: Instant) -> u32 {
        self.prune(now);
        self.timestamps.push_back(now);
        u32::try_from(self.timestamps.len()).unwrap_or(u32::MAX)
    }

    pub(super) fn recent_count(&mut self, now: Instant) -> u32 {
        self.prune(now);
        u32::try_from(self.timestamps.len()).unwrap_or(u32::MAX)
    }

    fn prune(&mut self, now: Instant) {
        while self
            .timestamps
            .front()
            .is_some_and(|ts| now.saturating_duration_since(*ts) > CRASH_BREAKER_WINDOW)
        {
            self.timestamps.pop_front();
        }
    }
}

struct FailureSnapshot {
    consecutive: u32,
    recent: u32,
    disabled: bool,
    summary: String,
}

impl Host {
    fn scoped_runtime_package(&self) -> bool {
        self.providers.lock().ok().is_some_and(|providers| providers.iter()
            .any(|provider| crate::server::core::providers::is_scoped_runtime_provider(provider.id.as_str())))
    }

    pub async fn ensure(self: &Arc<Self>) -> Result<Vec<proto::ProviderInfo>, String> {
        if super::runtime::admission_closed() { return Err("插件宿主全局关闭中，未开放新运行代次".into()); }
        if self.closing.load(Ordering::Acquire) { return Err("插件宿主已关闭，不能重新启动已回收的宿主".to_string()); }
        if self.options.wasm.is_none() && !self.options.script {
            return Err(super::support::LEGACY_REASON.to_string());
        }
        if self.disabled.load(Ordering::Acquire) { return Err(self.failure_message()); }
        if self.ready() {
            return Ok(self.providers.lock().map(|providers| providers.clone()).unwrap_or_default());
        }
        self.start().await
    }

    pub async fn shutdown(&self) -> Result<(), String> {
        self.seal_shutdown(super::wasm::managed_task::shutdown::ShutdownReason::RuntimeReplaced,
            tokio::time::Instant::now() + shutdown::TIMEOUT);
        self.notify_shutdown();
        let report = self.finish_shutdown().await;
        if report.local_exited { Ok(()) } else { Err("插件宿主本地尚未确认退出，保留旧实例；远端状态未知".into()) }
    }

    // 原生插件保留原2/15秒礼貌退出与reap；外层统一截止同时约束等待starting锁。
    async fn shutdown_native(&self) {
        let scoped = self.scoped_runtime_package();
        let run = {
            let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
            self.closing.store(true, Ordering::Release);
            self.ready.store(false, Ordering::Release);
            let run = self.current_run();
            if let Some(run) = &run { run.expect_exit(); }
            run
        };
        let Some(run) = run else {
            self.running.store(false, Ordering::Release);
            return;
        };
        if self.options.is_embedded_engine() {
            // A2A-BUN-IOS-FIX (v2-r2)：进程内 QuickJS 引擎没有子进程可等 —— 发 gateway.shutdown
            // 让 JS 侧收尾（尽力而为，最多等 2 秒），随后直接拆帧通道、置 retired / 清 active，
            // 让引擎线程随帧通道关闭退出。不能走下面的子进程确认分支：embedded 的 reap 报告
            // `status = None`，会被当成「插件未确认退出」而让切换 / 卸载 / 重装一直失败。
            let clean = tokio::time::timeout(Duration::from_secs(2),
                self.call_coded(proto::methods::gateway::SHUTDOWN, json!({}), Duration::from_secs(2))).await
                .map(|result| matches!(result, Ok(value) if value.is_null()))
                .unwrap_or(false);
            let report = run.reap(Duration::from_secs(2)).await;
            {
                let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
                self.running.store(false, Ordering::Release);
                self.ready.store(false, Ordering::Release);
                self.fail_pending("插件宿主已关闭");
                run.retired.store(true, Ordering::Release);
                *self.active.lock().unwrap_or_else(|error| error.into_inner()) = None;
            }
            // 丢掉 inner → 关闭 inbox_tx / 转发任务收尾 → frame_tx 关闭 → 引擎 loop 退出。
            *self.inner.lock().await = None;
            if !clean {
                let message = "进程内脚本引擎未在关闭宽限内应答；已直接回收帧通道";
                if let Ok(mut last) = self.last_error.lock() { *last = Some(message.to_string()); }
                process::event("warn", message, run.event_data("plugin.shutdown", self.executable(), Some(&report)));
            }
            return;
        }
        let clean = if self.running.load(Ordering::Acquire) {
            let timeout = if scoped { Duration::from_secs(15) } else { Duration::from_secs(2) };
            let result = tokio::time::timeout(timeout,
                self.call_coded(proto::methods::gateway::SHUTDOWN, json!({}), timeout)).await;
            matches!(result, Ok(Ok(value)) if value.is_null())
        } else { !scoped };
        let report = run.reap(Duration::from_secs(2)).await;
        {
            let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
            self.running.store(false, Ordering::Release);
            self.fail_pending("插件宿主已关闭");
        }
        if report.status.is_some() {
            *self.inner.lock().await = None;
            let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
            run.retired.store(true, Ordering::Release);
            *self.active.lock().unwrap_or_else(|error| error.into_inner()) = None;
        }
        if (scoped && !clean) || report.status.is_none() {
            let message = if report.status.is_some() { "插件辅助程序已退出，但资源清理未确认完成" }
                else { "插件未确认退出；未把发送终止信号视为关闭" };
            if let Ok(mut last) = self.last_error.lock() { *last = Some(message.to_string()); }
            process::event("error", message, run.event_data("plugin.shutdown", self.executable(), Some(&report)));
        }
    }

    async fn start(self: &Arc<Self>) -> Result<Vec<proto::ProviderInfo>, String> {
        let _serial = self.starting.lock().await;
        if self.closing.load(Ordering::Acquire) || super::runtime::admission_closed() { return Err("插件宿主正在关闭".to_string()); }
        if self.ready() {
            return Ok(self.providers.lock().map(|providers| providers.clone()).unwrap_or_default());
        }
        if self.disabled.load(Ordering::Acquire) { return Err(self.failure_message()); }
        if let Some(message) = self.cooldown_error() { return Err(message); }

        if let Some(attempt) = &self.options.startup { attempt.phase(super::startup::Phase::Starting); }
        if self.options.wasm.is_some() { return self.start_wasm().await; }
        if !self.options.script { return Err(super::support::LEGACY_REASON.to_string()); }
        if let Some(reason) = crate::server::core::runtime_capacity::low_memory_block_reason() {
            return Err(self.pause_start_for_low_memory(&reason));
        }
        // A2A-BUN-IOS-FIX：iOS 本机内嵌网关的脚本宿主由进程内 QuickJS 引擎执行，
        // 不 spawn 外部可执行文件（沙盒禁止 fork/exec，且没有 aarch64-apple-ios 的 Bun）。
        // 只有脚本宿主（`HOST_ID`）走这条；其它脚本包在 iOS 上本就不可用。
        if self.options.embedded_engine {
            // A2A-BUN-IOS-FIX (v2-r2)：进程内 QuickJS 引擎（`script::host_qjs`）负责建引擎线程、
            // 帧泵与 INIT 请求，返回 INIT 的原始结果；providers / settings / ready 的落库与子进程
            // 路径共用 `apply_init_handshake`（此前直接 return，绕过了 ready/providers 的设置）。
            let handshake = super::script::host_qjs::start(self).await
                .map_err(|error| format!("插件握手失败：{}", error));
            let run = match self.current_run() {
                Some(run) => run,
                None => {
                    let message = handshake.err().unwrap_or_else(|| "插件进程不可用".to_string());
                    self.note_failure(&message);
                    return Err(message);
                }
            };
            return self.apply_init_handshake(&run, handshake, false).await;
        }
        if let Some(old) = self.current_run() {
            {
                let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
                old.expect_exit();
                old.retired.store(true, Ordering::Release);
                self.running.store(false, Ordering::Release);
                self.ready.store(false, Ordering::Release);
                self.fail_pending("插件宿主正在重新启动");
            }
            let report = old.reap(Duration::from_millis(100)).await;
            if report.status.is_none() {
                let message = "旧插件进程尚未确认退出，未启动新进程";
                self.note_failure(message);
                return Err(message.to_string());
            }
        }
        if self.options.script { super::script::clear_transport(); }
        *self.inner.lock().await = None;

        let mut command = tokio::process::Command::new(&self.options.exe);
        command.args(&self.options.args)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        #[cfg(unix)]
        if self.options.script { command.process_group(0); }
        if let Some(dir) = &self.options.cwd { command.current_dir(dir); }
        // A2A-PLATFORM S-10：环境清洗对**所有**插件子进程生效。
        //
        // 原实现只在 `options.script`（脚本插件）时清环境；原生 pack 子进程会完整
        // 继承父进程环境，包括 `AGENT2API_ACCOUNT_KEY`、管理员口令、代理凭据 ——
        // 三轮审计把它列为 P0（恶意/未签名原生插件可直接读账号密钥）。
        for (key, _) in std::env::vars_os() {
            let name = key.to_string_lossy().to_ascii_uppercase();
            if name.contains("PROXY") || name.contains("TOKEN") || name.contains("SECRET")
                || name.contains("PASSWORD") || name.contains("API_KEY")
                || name == "NODE_OPTIONS" || name == "BUN_OPTIONS"
                || name == "AGENT2API_ACCOUNT_KEY"
            {
                command.env_remove(key);
            }
        }
        if self.options.script {
            command.env("BUN_CONFIG_NO_CLEAR_TERMINAL", "1").env("DO_NOT_TRACK", "1")
                .env("AGY_BRIDGE_STATE_FILE", std::path::Path::new(&self.options.data_dir)
                    .join("local-agents").join("agy-cli").join("sessions.json"));
        }
        let spawned = {
            let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
            if self.closing.load(Ordering::Acquire) || super::runtime::admission_closed() {
                return Err("插件宿主正在关闭，未启动新进程".into());
            }
            command.spawn()
        };
        let mut child = spawned.map_err(|error| {
            let message = process::redact(&format!("启动插件进程失败（{}）：{error}", self.executable()));
            self.note_failure(&message);
            message
        })?;
        let guard = if self.options.script {
            match super::process_guard::ProcessGuard::new(&child) {
                Ok(guard) => Some(guard),
                Err(message) => {
                    let _ = process::reap(&mut child, Duration::ZERO).await;
                    self.note_failure(&message);
                    return Err(message);
                }
            }
        } else { None };
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let (Some(stdin), Some(stdout)) = (stdin, stdout) else {
            if let Some(guard) = guard { guard.kill(); }
            let _ = process::reap(&mut child, Duration::ZERO).await;
            let message = "插件进程没有完整的 stdin/stdout 管道";
            self.note_failure(message);
            return Err(message.to_string());
        };
        let stderr = child.stderr.take();
        let generation = self.generation.fetch_add(1, Ordering::AcqRel) + 1;
        let run = Arc::new(ProcessRun::new(generation, child));
        run.protect(guard);
        *self.inner.lock().await = Some(Inner {
            stdin: Some(Arc::new(Mutex::new(stdin))), run: run.clone(), inbox: None, inbox_tx: None,
        });
        {
            let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
            *self.active.lock().unwrap_or_else(|error| error.into_inner()) = Some(run.clone());
            self.running.store(true, Ordering::Release);
        }
        let stderr_task = process::drain_stderr(run.clone(), stderr);
        let host = self.clone();
        let reader_run = run.clone();
        tokio::spawn(async move {
            host.read_loop(proto::frame::buffered(stdout), reader_run, stderr_task).await;
        });

        let env = proto::HostEnv {
            data_dir: self.options.data_dir.clone(), host_version: self.options.host_version.clone(),
            target: self.options.target.clone(), proxy: self.options.proxy.clone(),
            debug_traffic: self.options.debug_traffic, loopback_port: self.options.loopback_port,
        };
        let mut init = json!({ "env": env });
        if let (Some(target), Some(extra)) = (init.as_object_mut(), self.options.init_payload.as_object()) {
            target.extend(extra.clone());
        }
        if let Some(attempt) = &self.options.startup {
            attempt.waiting(super::startup::Phase::Loading, self.options.init_timeout.as_secs());
        }
        let handshake = tokio::time::timeout(self.options.init_timeout,
            self.call_coded(proto::methods::gateway::INIT, init, self.options.init_timeout)).await;
        let timed_out = handshake.as_ref().map_or(true, |result| result.as_ref().err()
            .is_some_and(|error| error.code.as_deref() == Some("plugin_init_timeout")));
        let handshake = handshake
            .map_err(|_| "插件握手超时".to_string())
            .and_then(|result| result.map_err(|error| format!("插件握手失败：{}", error.message)));
        self.apply_init_handshake(&run, handshake, timed_out).await
    }

    /// 把 INIT 握手的结果落到 Host：解析 providers / settings / error_rules / usage_policies，
    /// 置 `ready` 并广播启动状态。子进程宿主与进程内 QuickJS 引擎（iOS）共用同一段收尾。
    async fn apply_init_handshake(
        self: &Arc<Self>,
        run: &Arc<process::ProcessRun>,
        handshake: Result<serde_json::Value, String>,
        timed_out: bool,
    ) -> Result<Vec<proto::ProviderInfo>, String> {
        let result = handshake.and_then(|value| {
            let settings = super::provider_settings::parse(self, &value)?;
            let error_rules = super::error_rules::parse(&value);
            let usage_policies = super::usage_policy::parse(&value);
            let providers = serde_json::from_value::<Vec<proto::ProviderInfo>>(value)
                .map_err(|error| format!("插件返回的 provider 列表无法解析：{error}"))?;
            Ok((providers, settings, error_rules, usage_policies))
        });
        match result {
            Ok((providers, settings, error_rules, usage_policies)) => {
                let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
                if !self.is_current_run(run) || run.failed.load(Ordering::Acquire)
                    || !self.running.load(Ordering::Acquire) || self.closing.load(Ordering::Acquire)
                    || super::runtime::admission_closed() {
                    return Err(self.failure_message());
                }
                if let Ok(mut current) = self.providers.lock() { *current = providers.clone(); }
                if let Ok(mut current) = self.provider_settings.lock() { *current = settings; }
                if let Ok(mut current) = self.error_rules.lock() { *current = error_rules; }
                if let Ok(mut current) = self.usage_policies.lock() { *current = usage_policies; }
                if let Ok(mut crashes) = self.crashes.lock() { *crashes = 0; }
                if let Ok(mut retry) = self.retry_after.lock() { *retry = None; }
                let previous = self.last_error.lock().ok().and_then(|mut last| last.take());
                self.ready.store(true, Ordering::Release);
                if let Some(attempt) = &self.options.startup { attempt.runtime_ready(); }
                if previous.is_some() {
                    let mut data = run.event_data("plugin.recovered", self.executable(), None);
                    data["previousError"] = json!(previous);
                    data["detail"] = json!("插件重新启动并完成握手，当前故障提示已清除；历史故障仍保留在日志中。");
                    process::event("info", &format!("插件「{}」已恢复运行", self.executable()), data);
                }
                Ok(providers)
            }
            Err(message) => {
                if timed_out {
                    if let Some(attempt) = &self.options.startup { attempt.fail(&message, true); }
                }
                self.mark_run_failure(run, &message);
                let _ = run.reap(Duration::ZERO).await;
                Err(run.failure().unwrap_or_else(|| self.failure_message()))
            }
        }
    }

    async fn read_loop(
        self: Arc<Self>,
        mut reader: tokio::io::BufReader<tokio::process::ChildStdout>,
        run: Arc<ProcessRun>,
        mut stderr_task: tokio::task::JoinHandle<()>,
    ) {
        let reason = loop {
            if run.retired.load(Ordering::Acquire) { break "旧插件进程已回收".to_string(); }
            match proto::read_frame(&mut reader).await {
                Ok(Some(frame)) => {
                    let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
                    if !self.is_current_run(&run) { break "旧插件进程已回收".to_string(); }
                    match frame.kind() {
                        proto::FrameKind::Reply | proto::FrameKind::Error => self.settle(frame),
                        proto::FrameKind::Request => {
                            let host = self.clone();
                            let callback_run = run.clone();
                            tokio::spawn(async move { host.serve_callback(frame, callback_run).await; });
                        }
                        proto::FrameKind::Event => self.handle_event(frame),
                        proto::FrameKind::Unknown => {}
                    }
                }
                Ok(None) => break "插件通信通道已关闭（stdout EOF）".to_string(),
                Err(error) => break process::redact(&format!("读取插件通信帧失败：{error}")),
            }
        };
        run.note_channel_closed();
        self.mark_run_failure(&run, &reason);
        let report = run.reap(run.expected_exit_grace()).await;
        process::finish_stderr(&run, &mut stderr_task).await;
        self.record_exit(&run, &reason, &report);
    }

    /// A2A-BUN-IOS-FIX (v2-r2)：进程内引擎（iOS QuickJS）线程退出 / 报 Fatal 时的收尾。
    ///
    /// 注意：**不要**在 `lifecycle` 里再起一个 `recv_embedded_frame` 的读循环 —— inbox 是
    /// 「网关 → 引擎」方向（`send_embedded_frame` 投帧、`host_qjs` 的转发任务取帧喂
    /// `__a2a_deliver`）。两个读者会互相抢帧（INIT 请求或回调应答被读循环吞掉 → 宿主永远
    /// 等不到响应）。JS → 网关方向的帧由 `host_qjs` 的泵任务经 `dispatch_frame` 分发；
    /// 这里只做与子进程 `read_loop` 同职责的失联收尾。
    pub(super) async fn embedded_engine_exited(self: Arc<Self>, run: Arc<ProcessRun>, reason: String) {
        run.note_channel_closed();
        self.mark_run_failure(&run, &reason);
        let report = run.reap(run.expected_exit_grace()).await;
        self.record_exit(&run, &reason, &report);
    }

    pub(super) fn current_run(&self) -> Option<Arc<ProcessRun>> {
        self.active.lock().ok().and_then(|run| run.clone())
    }

    pub(super) fn is_current_run(&self, run: &ProcessRun) -> bool {
        self.generation.load(Ordering::Acquire) == run.generation && !run.retired.load(Ordering::Acquire)
    }

    fn executable(&self) -> &str {
        self.options.exe.file_name().and_then(|name| name.to_str()).unwrap_or("plugin")
    }

    fn failure_message(&self) -> String {
        self.last_error.lock().ok().and_then(|last| last.clone())
            .unwrap_or_else(|| "插件进程不可用".to_string())
    }

    fn cooldown_error(&self) -> Option<String> {
        let deadline = self.retry_after.lock().ok().and_then(|retry| *retry)?;
        let now = Instant::now();
        if now >= deadline {
            return None;
        }
        let wait_secs = deadline.saturating_duration_since(now).as_secs_f32();
        Some(format!("{}（{wait_secs:.1} 秒后重试）", self.failure_message()))
    }

    fn pause_start_for_low_memory(&self, reason: &str) -> String {
        let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
        let message = process::redact(reason);
        if let Some(attempt) = &self.options.startup { attempt.fail(&message, false); }
        if let Ok(mut last) = self.last_error.lock() { *last = Some(message.clone()); }
        if let Ok(mut retry) = self.retry_after.lock() {
            let deadline = Instant::now() + LOW_MEMORY_COOLDOWN;
            *retry = Some(retry.map_or(deadline, |existing| existing.max(deadline)));
        }
        process::event("warn", &format!("插件「{}」暂缓启动：{message}", self.executable()), json!({
            "source": "plugin",
            "component": self.executable(),
            "action": "plugin.low_memory_skip",
        }));
        message
    }

    pub(super) fn note_failure(&self, message: &str) {
        let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
        let message = process::redact(message);
        let failure = self.note_failure_state(&message);
        process::event("error", &format!("插件「{}」不可用（{}）：{message}", self.executable(), failure.summary), json!({
            "source": "plugin", "component": self.executable(), "action": "plugin.failure",
            "consecutiveFailures": failure.consecutive,
            "recentFailures": failure.recent,
            "disabled": failure.disabled,
        }));
    }

    fn note_failure_state(&self, message: &str) -> FailureSnapshot {
        let consecutive = self.crashes.lock().map(|mut count| { *count = count.saturating_add(1); *count }).unwrap_or(1);
        let now = Instant::now();
        let recent = self.crash_history.lock().map(|mut history| history.record(now)).unwrap_or(consecutive);
        let effective = consecutive.max(recent);
        let disabled = effective >= CRASH_BREAKER_THRESHOLD;
        let seconds = (1u64 << effective.saturating_sub(1).min(6)).min(60);
        if let Ok(mut retry) = self.retry_after.lock() {
            let deadline = now + Duration::from_secs(seconds);
            *retry = Some(retry.map_or(deadline, |existing| existing.max(deadline)));
        }
        if disabled { self.disabled.store(true, Ordering::Release); }
        let stored_message = if disabled && !message.contains("已暂停自动拉起") {
            format!("{message}；短时间内累计崩溃 {effective} 次已达保护阈值，已暂停自动拉起，请先排查系统内存或手动重载脚本插件")
        } else {
            message.to_string()
        };
        if let Some(attempt) = &self.options.startup { attempt.fail(&stored_message, false); }
        if let Ok(mut last) = self.last_error.lock() { *last = Some(stored_message); }
        let summary = if recent > consecutive {
            format!("连续失败 {consecutive} 次，5 分钟内累计失败 {recent} 次")
        } else {
            format!("连续失败 {consecutive} 次")
        };
        FailureSnapshot { consecutive, recent, disabled, summary }
    }

    fn mark_run_failure(&self, run: &ProcessRun, reason: &str) {
        let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
        if !self.is_current_run(run) { return; }
        self.running.store(false, Ordering::Release);
        self.ready.store(false, Ordering::Release);
        if run.is_expected_exit() { self.fail_pending("插件宿主已关闭"); return; }
        let message = process::redact(reason);
        if !run.record_failure(&message) { return; }
        self.fail_pending(&message);
        let failure = self.note_failure_state(&message);
        let mut data = run.event_data("plugin.failure", self.executable(), None);
        data["consecutiveFailures"] = json!(failure.consecutive);
        data["recentFailures"] = json!(failure.recent);
        data["disabled"] = json!(failure.disabled);
        process::event("error", &format!("插件「{}」不可用（{}）：{message}", self.executable(), failure.summary), data);
    }

    fn record_exit(&self, run: &ProcessRun, reason: &str, report: &ExitReport) {
        let failure = run.failure();
        if failure.is_none() && run.is_expected_exit() { return; }
        let base_message = format!("{}；{}", failure.as_deref().unwrap_or(reason), report.description());
        let fatal_crash = self.options.script && report.is_fatal_memory_or_runtime_crash();
        let message = if fatal_crash {
            match crate::server::core::runtime_capacity::low_memory_block_reason() {
                Some(low_mem) => format!("{base_message}（{low_mem}）"),
                None => format!("{base_message}（脚本运行时发生致命异常崩溃；若反复发生，请检查系统虚拟内存与页面文件余量）"),
            }
        } else {
            base_message
        };
        {
            let _state = self.lifecycle.lock().unwrap_or_else(|error| error.into_inner());
            if self.is_current_run(run) && run.failed.load(Ordering::Acquire) {
                let final_message = if self.disabled.load(Ordering::Acquire) && !message.contains("已暂停自动拉起") {
                    format!("{message}；短时间内累计崩溃已达保护阈值，已暂停自动拉起，请先排查系统内存或手动重载脚本插件")
                } else {
                    message.clone()
                };
                if let Ok(mut last) = self.last_error.lock() { *last = Some(final_message.clone()); }
                if fatal_crash {
                    if let Ok(mut retry) = self.retry_after.lock() {
                        let deadline = Instant::now() + LOW_MEMORY_COOLDOWN;
                        *retry = Some(retry.map_or(deadline, |existing| existing.max(deadline)));
                    }
                }
                run.replace_failure(&final_message);
            }
        }
        process::event("error", &format!("插件「{}」退出诊断：{message}", self.executable()),
            run.event_data("plugin.exit", self.executable(), Some(report)));
    }

    fn fail_pending(&self, message: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            for (_, call) in pending.drain() {
                let _ = call.tx.send(Err(proto::WireError::with_code(message, proto::WireError::INTERNAL)));
            }
        }
        if let Ok(mut streams) = self.streams.lock() {
            for (_, stream) in streams.drain() {
                let _ = stream.tx.send(StreamEvent::Failed(message.to_string()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::core::plugin_host::rpc::HostOptions;
    use crate::server::core::plugin_host::tests::TestCallbacks;

    #[test]
    fn crash_history_trips_circuit_breaker_across_transient_init_resets() {
        let mut options = HostOptions::new(std::path::PathBuf::from("bun.exe"));
        options.script = true;
        let host = Host::new(options, Arc::new(TestCallbacks));

        for step in 1..=4 {
            // 模拟每次重启前 `init` 曾成功（将 `crashes` 清零），但随后运行期又崩了。
            if let Ok(mut count) = host.crashes.lock() {
                *count = 0;
            }
            host.note_failure(&format!("脚本运行异常第 {step} 次"));
            assert!(!host.disabled.load(Ordering::Acquire), "第 {step} 次崩溃不应提前停用");
        }

        if let Ok(mut count) = host.crashes.lock() {
            *count = 0;
        }
        host.note_failure("脚本运行异常第 5 次");
        assert!(host.disabled.load(Ordering::Acquire), "5 分钟内累计崩溃 5 次应触发熔断停用");
        let status = host.status();
        assert!(status.disabled);
        assert_eq!(status.crashes, 5);
        assert!(status.last_error.as_deref().unwrap_or("").contains("已暂停自动拉起"));
    }

    #[test]
    fn crash_history_prunes_entries_older_than_window() {
        let mut history = CrashHistory::default();
        let base = Instant::now();
        for offset in 0..4 {
            assert_eq!(history.record(base + Duration::from_secs(offset * 10)), offset as u32 + 1);
        }
        // 超过 5 分钟窗口后，旧记录应过期，计数从 1 重新累计。
        let later = base + CRASH_BREAKER_WINDOW + Duration::from_secs(60);
        assert_eq!(history.record(later), 1);
    }

    #[test]
    fn low_memory_pause_sets_cooldown_without_disabling_host() {
        let mut options = HostOptions::new(std::path::PathBuf::from("bun.exe"));
        options.script = true;
        let host = Host::new(options, Arc::new(TestCallbacks));
        let reason = "系统虚拟内存（提交内存）不足（剩余 512 MiB / 上限 40960 MiB）";
        let returned = host.pause_start_for_low_memory(reason);
        assert_eq!(returned, reason);
        assert!(!host.disabled.load(Ordering::Acquire), "临时低内存不应永久停用宿主");
        let cooldown = host.cooldown_error().expect("低内存暂缓应进入冷却等待");
        assert!(cooldown.contains("系统虚拟内存"));
        assert!(cooldown.contains("秒后重试"));
    }
}
