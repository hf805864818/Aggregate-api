// SPDX-License-Identifier: AGPL-3.0-only
//! Agent2API iOS 本机模式 —— 内嵌网关的 staticlib。
//!
//! 产物 `libagent2api_server.a`，静态链进 App 主二进制，让 App 自己连
//! `127.0.0.1:3065`，不需要另一台机器。
//!
//! ```text
//! LocalGatewayPlugin.swift   Capacitor 桥（start / stop / status）
//!         │  LocalGateway.start(home:ui:port:)   后台队列上同步等待
//!         ▼
//! LocalGateway.swift         @_silgen_name 四个 C 符号 + 错误码 → 文案
//!         │  agent2api_{start,stop,is_running,capability}
//!         ▼
//! libagent2api_server.a      ← 本文件：只做生命周期，不含业务代码
//!         │
//!         ▼
//! agent2api-server (server crate)   ServerState::bootstrap + start_managed
//! ```
//!
//! ── 与 Android 那份的关系 ─────────────────────────────────────
//! `platform/native/android/src/lib.rs` 是同一件事的 JNI 版本。两边的
//! **生命周期逻辑逐条对应**（幂等 start、60 秒就绪等待、两阶段停机、
//! `RUNNING` 原子位 + `is_finished()` 双判定），差别只有三处：
//!
//! | | Android | iOS |
//! |---|---|---|
//! | 边界 | JNI（手写函数表） | C ABI（`extern "C"` + NUL 结尾字符串） |
//! | 日志 | `__android_log_write` → logcat | `eprintln!` → Xcode 控制台 / Console.app |
//! | 产物 | `libagent2api_server.so`（cdylib） | `libagent2api_server.a`（staticlib） |
//!
//! 改生命周期逻辑时两边要一起改；改边界层时不用。
//!
//! ── 三条硬约束（改这个文件前先读）─────────────────────────────
//! 1. **panic 不得跨过 FFI 边界**：每个入口都包在 [`guard`] 里，`catch_unwind`
//!    兜住任何 unwind。为此本 crate 自成 workspace，release 档显式
//!    `panic = "unwind"`（见 `Cargo.toml`）—— `panic = "abort"` 下
//!    `catch_unwind` 根本不返回，一次 panic 就是整进程崩。
//! 2. **只绑 `127.0.0.1`**：手机上的网关一旦绑 `0.0.0.0`，同一个 Wi-Fi 下
//!    任何人都能连进来。监听地址在这里写死，不接受调用方参数。
//! 3. **符号名不能改**：`LocalGateway.swift` 用 `@_silgen_name` 逐字绑定这四个
//!    名字，改一个字符就是链接期的 "Undefined symbol"。
//!
//! ── 与 Android 的差异：iOS 没有「前台服务」这一层 ─────────────
//! Android 侧 Kotlin 多一层 `GatewayForegroundService`（通知 + WakeLock +
//! START_STICKY），native 只在服务的生命周期里起停。iOS 没有等价物：
//! 后台保活由 `KeepAlive/`（静音音频 + watchdog）负责，与本文件正交。
//! 所以**本文件不处理后台/前台切换**，只回答「起 / 停 / 在不在跑」。

use std::ffi::{c_char, CStr};
use std::net::{IpAddr, Ipv4Addr};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use gateway::server::{start_managed, ServerHandle, ServerState};

// ── 错误码 ────────────────────────────────────────────────────────────────
// 与 `platform/native/android/src/lib.rs` 逐字相同。Swift 侧
// （LocalGateway.swift 的 `LocalGatewayError`）按这张表翻成文案写进 `lastError`，
// 所以这里的语义可以对不上日志，但不能对不上返回值的含义。

/// 成功。
const OK: i32 = 0;
/// 未初始化：Tokio 运行时建不起来、`ServerState::bootstrap` 失败、或入口内 panic。
const ERR_NOT_INITIALIZED: i32 = -100;
/// 参数不合法：`home` 为空 / 端口为 0 / 取不到字符串。
const ERR_BAD_ARGS: i32 = -101;
/// 启动失败：端口冲突或监听器装不起来。
const ERR_START_FAILED: i32 = -102;
/// `agent2api_capability` 专属：能力令牌还没有生成（网关没起 / 未开启）。
const ERR_CAPABILITY_UNAVAILABLE: i32 = -103;

/// 能力令牌缓冲区长度：32 字节 → 64 个十六进制字符 + NUL 结尾。
///
/// Swift 侧（`LocalGateway.swift` 的 `capabilityBufferLength`）按这个数开缓冲，
/// 两边必须一致；多 1 个字节就是「截断成 63 位」这种最难查的错。
pub const CAPABILITY_BUFFER_LEN: usize = 65;

/// 统一日志前缀。iOS 上没有 logcat tag，`eprintln!` 的行首就是这个标记：
/// Xcode 控制台里过滤 `A2A/GatewayRuntime` 即可，与 Android 侧同名同义。
const LOG_TAG: &str = "A2A/GatewayRuntime";

/// 监听地址：**不接受调用方参数**（见模块头的硬约束 2）。
const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

/// `start()` 等网关「起来或起不来」的上限。bootstrap 会开库、跑迁移、装日志；
/// 首次启动在 A 系芯片上通常是秒级，但冷启动 + 首次迁移可以到十几秒。
/// 60 秒是「明显卡死」的判据，不是性能预期。
const START_TIMEOUT: Duration = Duration::from_secs(60);

/// 停机预算：两阶段（先宽限让在途请求收尾，再收口流式连接），总计不超过 5 秒。
///
/// 不用 `request_shutdown()` 是因为它的预算固定 55 秒 —— iOS 会在主线程卡住
/// 约 20 秒后直接 watchdog 杀进程（`0x8badf00d`）。`request_desktop_shutdown(grace, total)`
/// 是同一个停机协调器上的"两阶段"入口，参数是 `Duration`（不依赖
/// `tokio::time::Instant`，省掉一条 tokio 依赖）。
const SHUTDOWN_GRACE: Duration = Duration::from_millis(1_500);
const SHUTDOWN_TOTAL: Duration = Duration::from_secs(5);

// ── 日志 ──────────────────────────────────────────────────────────────────

/// 写一行日志。
///
/// iOS 上没有「标准错误」这个面向用户的东西：`eprintln!` 只在
/// Xcode 调试 / `Console.app` 挂着的时候可见。这正是本 crate 需要的粒度 ——
/// 网关自己的运行日志走它自己的 `logging` 模块（落 SQLite），这里只留
/// 生命周期事件的痕迹。
#[inline]
fn write_log(level: &str, message: &str) {
    // NUL 会截断 C 字符串，而且消息里可能带调用方传进来的路径：先替换掉。
    eprintln!("[{}] ({}) {}", LOG_TAG, level, message.replace('\0', " "));
}

fn log_info(message: &str) {
    write_log("INFO", message);
}

fn log_warn(message: &str) {
    write_log("WARN", message);
}

fn log_error(message: &str) {
    write_log("ERROR", message);
}

// ── C 字符串 ──────────────────────────────────────────────────────────────

/// 读一个 NUL 结尾的 C 字符串。
///
/// # Safety
/// `ptr` 必须是非空的、以 NUL 结尾的有效 C 字符串，且在调用期间保持存活。
/// Swift 侧经 `str.withCString { … }` 传入，生命周期正好覆盖这次调用。
fn read_cstring(ptr: *const c_char, field: &'static str) -> Result<String, i32> {
    if ptr.is_null() {
        log_error(&format!("参数 {field} 是空指针"));
        return Err(ERR_BAD_ARGS);
    }
    // SAFETY: 见上面 # Safety。CStr 只读到第一个 NUL，不越过缓冲区。
    let text = unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    Ok(text)
}

/// 读一个**可空**的 C 字符串：空指针与空串都当成「没传」。
///
/// `ui` 用这个：调用方不托管前端资源时传 NULL 是自然的写法，不该为此报错。
fn read_optional_cstring(ptr: *const c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    // SAFETY: 同 read_cstring —— 调用方保证是有效 C 字符串。
    let text = unsafe { CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

// ── 网关生命周期 ──────────────────────────────────────────────────────────

/// 进程内唯一的网关实例。`None` = 没起 / 已停。
fn slot() -> &'static Mutex<Option<Running>> {
    static SLOT: OnceLock<Mutex<Option<Running>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

/// 只在锁中毒（某线程持锁时 panic）时才会走到后备分支：网关状态本身没坏。
fn lock_slot() -> MutexGuard<'static, Option<Running>> {
    slot().lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `agent2api_is_running()` 的原子答案。网关线程退出（含异常路径）时置 false。
static RUNNING: AtomicBool = AtomicBool::new(false);

struct Running {
    /// 交给网关线程的「请停机」信号。
    stop_tx: mpsc::Sender<()>,
    /// 网关线程句柄；`stop()` 等它退出（线程内部有停机预算，不会无限等）。
    join: Option<JoinHandle<()>>,
}

/// 网关线程启动后交回主线程的东西。
///
/// `state` 必须活到网关结束 —— 它持有 `Arc<Db>` 与各 service 句柄，
/// `start_managed` 只克隆路由需要的那部分，所以这里显式留一份，
/// 不赌"应该已经 clone 了"。
struct Started {
    _state: ServerState,
    handle: ServerHandle,
}

/// 网关线程主体：建运行时 → bootstrap → 监听 → 等停机信号 → 收尾。
///
/// `ready` 只发一次（`OK` 或错误码）。调用线程据此**同步**返回，所以
/// `agent2api_start` 的返回值是「真的起来了」，不是「已受理」。
fn run_gateway(
    home: PathBuf,
    ui: Option<PathBuf>,
    port: u16,
    ready: SyncSender<i32>,
    stop_rx: Receiver<()>,
) {
    // 环境变量在**网关线程**里设，不在调用线程设：`paths::config_dir()` 读的是
    // 进程级全局，而 bootstrap 就在这个线程里紧跟着执行 —— 中间不留窗口，
    // 也不与其它线程写 env 的行为赛跑。
    //
    // 数据目录：与桌面端 `AGENT2API_PROXY_HOME` 同义（`paths.rs` 是唯一实现）。
    std::env::set_var("AGENT2API_PROXY_HOME", &home);
    // 端口同样落一份 env：网关内部有若干处按 env 读端口（面板链接、启动日志），
    // 保持与真正监听的端口一致，日志里才不会出现第二个数。
    std::env::set_var("AGENT2API_PROXY_PORT", port.to_string());
    // AGENTS.md 要求任何拉起网关的路径都显式声明监听地址，不靠默认值。
    std::env::set_var("AGENT2API_HOST", "127.0.0.1");
    // ── 本机能力令牌（A2A-PLATFORM S-14）─────────────────────────────
    // iOS 上的回环**不是应用私有的**：同一台设备上任何 App 都能连
    // 127.0.0.1:3065。桌面形态「回环 = 我们自己的壳」的等价在这里不成立，
    // 所以内嵌网关要求管理面请求额外带一枚进程级令牌。
    //
    // 这一行是**唯一的开关**：只有本 crate（iOS staticlib）会打开它。
    // 桌面壳 / headless / Android 都不设 → 网关侧整块判定跳过，行为不变。
    //
    // 令牌由网关在 bootstrap 里生成并写进 `AGENT2API_LOCAL_CAPABILITY`，
    // 本文件只负责用下面的 `agent2api_capability` 把它交给 Swift。
    // 令牌一个字都不进日志（见 `agent2api_capability` 的说明）。
    std::env::set_var("AGENT2API_LOCAL_CAPABILITY_REQUIRED", "1");

    let runtime = match gateway::build_runtime() {
        Ok(runtime) => runtime,
        Err(error) => {
            log_error(&format!("创建 Tokio 运行时失败：{error}"));
            let _ = ready.send(ERR_NOT_INITIALIZED);
            return;
        }
    };

    // bootstrap 与 start_managed 都在 `block_on` 里调：它们内部用
    // `spawn_task`（`Handle::try_current()` 命中则把任务落在**本**运行时上）。
    // 不放进运行时上下文的话，后台任务会落到 server crate 的全局兜底运行时上，
    // 与本线程的生命周期脱钩 —— 那等于凭空多一个运行时。
    let boot = catch_unwind(AssertUnwindSafe(|| -> Result<Started, i32> {
        runtime.block_on(async move {
            let mut state = match ServerState::bootstrap(port, LOOPBACK) {
                Ok(state) => state,
                Err(reason) => {
                    log_error(&format!("ServerState::bootstrap 失败：{reason}"));
                    return Err(ERR_NOT_INITIALIZED);
                }
            };
            // A2A-LOCAL-GATEWAY-DB-FIX：与桌面 `backend.rs` / `agent2api-server` bin 一致，
            // bootstrap 成功后把库句柄交给 `server::access` —— 否则 STORE_DB 为空，
            // 首次创建管理员会报「数据库不可用，无法保存管理员账号」，会话/刷新令牌也无法落盘。
            gateway::server::access::attach_db(state.db().cloned());
            // A2A-IP-BLACKLIST-FIX：与桌面入口同步恢复已持久化的 IP 黑名单；依赖 STORE_DB 已就绪。
            gateway::server::access::load_ip_blacklist();
            match ui {
                Some(dir) if dir.is_dir() => {
                    log_info(&format!("托管前端静态目录：{}", dir.display()));
                    state.set_ui_dir(dir);
                }
                Some(dir) => log_warn(&format!(
                    "ui 目录不存在，降级为只跑 API：{}",
                    dir.display()
                )),
                None => log_info("未传 ui 目录：只跑 API，不托管前端资源"),
            }
            // 显式块：让 `&state` 的借用在这里结束，后面才能把 state 移进 Started。
            let listener = {
                let state_ref: &ServerState = &state;
                start_managed(state_ref)
            };
            match listener {
                Ok(handle) => Ok(Started {
                    _state: state,
                    handle,
                }),
                Err(conflict) => {
                    log_error(&format!(
                        "网关启动失败（{}）：端口 {port} 不可用",
                        conflict.label()
                    ));
                    Err(ERR_START_FAILED)
                }
            }
        })
    }));

    let started = match boot {
        Ok(Ok(started)) => started,
        Ok(Err(code)) => {
            let _ = ready.send(code);
            return;
        }
        Err(_) => {
            log_error("启动阶段 panic，已被 catch_unwind 拦截（不跨 FFI 边界）");
            let _ = ready.send(ERR_NOT_INITIALIZED);
            return;
        }
    };

    // 调用线程还在等 → 报成功；已经放弃等待（超时返回错误码）→ 立刻收摊，
    // 不留一个没人管的网关在后台占端口。
    let reported = ready.send(OK).is_ok();
    if reported {
        log_info(&format!("本机网关已监听 127.0.0.1:{port}"));
        // 阻塞在这里直到 `stop()` 发信号。std mpsc 的 recv 与运行时无关，
        // 不会挡住 worker 线程（它们在别的线程上跑）。
        let _ = stop_rx.recv();
        RUNNING.store(false, Ordering::SeqCst);
    } else {
        log_warn("start() 已超时放弃等待，立即停止网关");
    }

    // 两阶段停机：先 1.5 秒宽限，再收口流式连接，总计 5 秒。
    started
        .handle
        .request_desktop_shutdown(SHUTDOWN_GRACE, SHUTDOWN_TOTAL);
    match runtime.block_on(started.handle.wait_shutdown()) {
        Ok(()) => log_info("网关已停止"),
        Err(reason) => log_warn(&format!("网关停止时报告未完成项：{reason}")),
    }

    // 顺序有意为之：先放掉 handle 与 state，最后 drop 运行时。
    drop(started);
    RUNNING.store(false, Ordering::SeqCst);
    // `runtime` 随函数返回 drop（不处于 async 上下文里，安全）。
}

/// 起网关。返回 `OK` 表示**已经在监听**。
fn start(home: PathBuf, ui: Option<PathBuf>, port: u16) -> i32 {
    // 幂等：已经在跑就当成成功（UI 重复点「启动」不该报错）。
    if is_running() {
        log_warn("网关已在运行，忽略本次 start");
        return OK;
    }
    // 上一轮线程已退出但槽位还在（启动失败 / 异常退出）：清掉再起。
    reap_finished();

    let (ready_tx, ready_rx) = mpsc::sync_channel::<i32>(1);
    let (stop_tx, stop_rx) = mpsc::channel::<()>();

    let spawn_home = home.clone();
    let join = match std::thread::Builder::new()
        .name("a2a-gateway".to_string())
        // 与网关自己的工作线程同档（16 MiB）：bootstrap 里会跑迁移与插件装配，
        // 默认的 512 KiB（iOS 次线程默认栈）对它们远不够。
        .stack_size(gateway::WORKER_STACK_BYTES)
        .spawn(move || run_gateway(spawn_home, ui, port, ready_tx, stop_rx))
    {
        Ok(join) => join,
        Err(error) => {
            log_error(&format!("创建网关线程失败：{error}"));
            return ERR_NOT_INITIALIZED;
        }
    };

    let code = match ready_rx.recv_timeout(START_TIMEOUT) {
        Ok(code) => code,
        Err(error) => {
            log_error(&format!(
                "等待网关启动超时（{:?}）：{error}",
                START_TIMEOUT
            ));
            ERR_START_FAILED
        }
    };

    if code == OK {
        *lock_slot() = Some(Running {
            stop_tx,
            join: Some(join),
        });
        RUNNING.store(true, Ordering::SeqCst);
        OK
    } else {
        // 线程会自己收尾退出；这里只丢句柄，不留槽位。
        // `stop_tx` 一并丢掉 ⇒ 线程里的 `recv()` 立刻返回 Err ⇒ 它不会挂在
        // 等信号上（覆盖"启动超时但线程随后才成功"的那条路径）。
        drop(stop_tx);
        drop(join);
        code
    }
}

/// 停网关并**等它真的退出**。本来就没跑 → `OK`（Swift 侧明确要求这条）。
fn stop() -> i32 {
    let running = { lock_slot().take() };
    match running {
        None => {
            RUNNING.store(false, Ordering::SeqCst);
            log_info("stop() 调用时网关未运行");
            OK
        }
        Some(mut running) => {
            log_info("收到 stop()：请求停机并等待退出");
            // 发送失败说明线程已经退出（接收端没了），不需要再等。
            let _ = running.stop_tx.send(());
            if let Some(join) = running.join.take() {
                if join.join().is_err() {
                    log_warn("网关线程以 panic 结束（已被 catch_unwind 拦截）");
                }
            }
            RUNNING.store(false, Ordering::SeqCst);
            log_info("stop() 完成");
            OK
        }
    }
}

/// 原子布尔 + 「线程还在吗」的双重判定：线程异常退出时原子位可能还没翻，
/// `is_finished()` 才是终态事实。
fn is_running() -> bool {
    if !RUNNING.load(Ordering::SeqCst) {
        return false;
    }
    let guard = lock_slot();
    guard
        .as_ref()
        .and_then(|running| running.join.as_ref())
        .map(|join| !join.is_finished())
        .unwrap_or(false)
}

/// 清掉「线程已退出但槽位还在」的残留（启动失败后再次 `start` 的清理）。
fn reap_finished() {
    let mut guard = lock_slot();
    let finished = guard
        .as_ref()
        .and_then(|running| running.join.as_ref())
        .map(|join| join.is_finished())
        .unwrap_or(true);
    if finished && guard.take().is_some() {
        log_warn("清理上一轮残留的网关槽位");
    }
}

// ── C ABI 入口 ────────────────────────────────────────────────────────────
//
// 四个符号名由 `desktop-tauri/mobile/ios/App/App/LocalGateway/LocalGateway.swift`
// 的 `@_silgen_name` 逐字引用，改名字 = 链接失败。

/// 每个入口的统一保护壳：panic 一律转成错误码，绝不跨过 FFI 边界。
fn guard<F>(entry: &'static str, body: F) -> i32
where
    F: FnOnce() -> i32,
{
    match catch_unwind(AssertUnwindSafe(body)) {
        Ok(code) => code,
        Err(_) => {
            log_error(&format!(
                "{entry} 内部 panic，已拦截并返回 {}",
                ERR_NOT_INITIALIZED
            ));
            ERR_NOT_INITIALIZED
        }
    }
}

fn parse_home(text: String) -> Result<PathBuf, i32> {
    if text.trim().is_empty() {
        log_error("home 为空：拒绝启动（数据目录必须是确定路径）");
        return Err(ERR_BAD_ARGS);
    }
    Ok(PathBuf::from(text))
}

fn parse_ui(text: Option<String>) -> Option<PathBuf> {
    text.map(PathBuf::from)
}

fn parse_port(port: u16) -> Result<u16, i32> {
    if port == 0 {
        log_error("port 越界：0（允许 1–65535）");
        return Err(ERR_BAD_ARGS);
    }
    Ok(port)
}

/// `int32_t agent2api_start(const char *home, const char *ui, uint16_t port)`
///
/// 起本机网关。返回 `0` 表示**已经在监听**（不是「已受理」）。
///
/// - `home`：数据目录，必填。落进环境变量 `AGENT2API_PROXY_HOME`，
///   由 `paths::config_dir()` 读。目录不存在会被创建。
/// - `ui`：前端静态资源目录，可传 `NULL` / 空串 = 只跑 API。
/// - `port`：监听端口，`0` 视为参数错误（不是「随机端口」）。
///
/// 阻塞直到网关就绪或失败，上限 60 秒 —— **不要在 iOS 主线程上直接调**
/// （主线程卡这么久会被 watchdog 判死）。Swift 封装已经派到后台队列。
///
/// 返回码：`0` 成功 / `-100` 未初始化 / `-101` 参数 / `-102` 启动失败。
#[no_mangle]
pub extern "C" fn agent2api_start(home: *const c_char, ui: *const c_char, port: u16) -> i32 {
    guard("agent2api_start", || {
        let home = match read_cstring(home, "home").and_then(parse_home) {
            Ok(home) => home,
            Err(code) => return code,
        };
        let ui = parse_ui(read_optional_cstring(ui));
        let port = match parse_port(port) {
            Ok(port) => port,
            Err(code) => return code,
        };
        // 数据目录不存在就建：调用方常传 Documents 下的子目录，第一次必然不存在。
        if let Err(error) = std::fs::create_dir_all(&home) {
            log_error(&format!("创建数据目录失败 {}：{error}", home.display()));
            return ERR_BAD_ARGS;
        }
        let ui_label = match ui.as_ref() {
            Some(dir) => dir.display().to_string(),
            None => "<none>".to_string(),
        };
        log_info(&format!(
            "start(home={}, ui={}, port={port})",
            home.display(),
            ui_label
        ));
        start(home, ui, port)
    })
}

/// `int32_t agent2api_stop(void)`
///
/// 请求关闭并等待退出；本来就没跑也算成功（返回 `0`）。
///
/// 内部有 5 秒停机预算，所以调用方要给它留出这段时间 —— 同样是后台队列。
#[no_mangle]
pub extern "C" fn agent2api_stop() -> i32 {
    guard("agent2api_stop", stop)
}

/// `bool agent2api_is_running(void)`
///
/// 只回答「在不在跑」。取不到结论一律 `false` 而不是崩 —— Swift 侧先看
/// `available`，库没链上时根本不会调到这里。
#[no_mangle]
pub extern "C" fn agent2api_is_running() -> bool {
    match catch_unwind(AssertUnwindSafe(is_running)) {
        Ok(running) => running,
        Err(_) => {
            log_error("agent2api_is_running 内部 panic，按 false 返回");
            false
        }
    }
}

/// `int32_t agent2api_capability(char *buffer, size_t length)`
///
/// 把本进程的能力令牌（64 位十六进制串）以 NUL 结尾写入 `buffer`。
/// 这是 A2A-PLATFORM S-14 里「Rust → 宿主」那一环：Swift 拿到它之后注入
/// WebView 的 `window.__A2A_CAPABILITY__`，管理面请求据此带上
/// `x-a2a-capability`（见 server crate 的 `http::CAPABILITY_HEADER`）。
///
/// 令牌由网关在 `ServerState::bootstrap` 里生成（`http::local_capability`），
/// 本函数**只取值、不生成新的一枚**；网关没起或没开能力令牌时返回
/// `-103`（令牌尚未生成），缓冲里写空串。
///
/// - `buffer`：调用方可写缓冲，不得为 NULL。
/// - `length`：缓冲长度，至少 `CAPABILITY_BUFFER_LEN`（= 65）。
///
/// 返回码：`0` 成功 / `-101` 参数不合法 / `-103` 令牌尚未生成。
///
/// **令牌不写日志**：这是它与本文件其它入口的区别 —— 生命周期事件可以记，
/// 凭据不行。`guard` 的 panic 分支同样不含令牌内容。
#[no_mangle]
pub extern "C" fn agent2api_capability(buffer: *mut c_char, length: usize) -> i32 {
    guard("agent2api_capability", || {
        if buffer.is_null() {
            log_error("agent2api_capability: buffer 是空指针");
            return ERR_BAD_ARGS;
        }
        if length < CAPABILITY_BUFFER_LEN {
            log_error(&format!(
                "agent2api_capability: 缓冲太小（{length} < {CAPABILITY_BUFFER_LEN}）"
            ));
            return ERR_BAD_ARGS;
        }
        let Some(token) = gateway::server::http::local_capability() else {
            // 没启用（桌面 / Android 形态，或还没有网关实例）。写空串让调用方
            // 拿到的缓冲是确定的，再按「现在没有可注入的值」返回。
            // SAFETY: buffer 非空且 length ≥ 1（上面两个分支已经排掉）。
            unsafe { *buffer = 0 };
            return ERR_CAPABILITY_UNAVAILABLE;
        };
        let bytes = token.as_bytes();
        if bytes.len() + 1 > length {
            log_error("agent2api_capability: 令牌长度超出缓冲");
            return ERR_BAD_ARGS;
        }
        // SAFETY: 目标缓冲至少 CAPABILITY_BUFFER_LEN 字节，拷贝长度已校验，
        // NUL 落在 bytes.len() 处，不越界；源是正在借用的 &'static str。
        unsafe {
            std::ptr::copy_nonoverlapping(bytes.as_ptr() as *const c_char, buffer, bytes.len());
            *buffer.add(bytes.len()) = 0;
        }
        OK
    })
}
