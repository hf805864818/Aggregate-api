// SPDX-License-Identifier: AGPL-3.0-only
//! Agent2API Android 本机模式 —— 内嵌网关的 JNI cdylib。
//!
//! 产物 `libagent2api_server.so`，被 `GatewayForegroundService` 进程内加载，
//! 让 App 自己连 `127.0.0.1:3065`，不需要另一台机器。
//!
//! ```text
//! GatewayForegroundService (Kotlin, 前台服务 + WakeLock)
//!         │  GatewayRuntime.start(home, ui, port)   ← JNI 薄壳，异常归一成错误码
//!         ▼
//! Java_com_agent2api_platform_JniBridge_{start,stop,isRunning}   ← 本文件
//!         ▼
//! agent2api-server (server crate) —— ServerState::bootstrap + start_managed
//! ```
//!
//! ── 为什么是薄壳 ──────────────────────────────────────────────
//! 网关本体（配置、SQLite、路由、插件、上游转发）一行都不在这里复制：桌面端与
//! headless 二进制链接的是同一个 lib，本 crate 只负责「把 lib 的生命周期挂到
//! JNI 调用上」。任何业务改动都不该出现在这个文件里。
//!
//! ── 三条硬约束（改这个文件前先读）─────────────────────────────
//! 1. **panic 不得跨过 FFI 边界**：每个 JNI 入口都包在 [`guard`] 里，
//!    `catch_unwind` 兜住任何 unwind。为此本 crate 自成 workspace，release 档
//!    显式 `panic = "unwind"`（见 `Cargo.toml`）—— `panic = "abort"` 下
//!    `catch_unwind` 根本不返回，一次 panic 就是整进程崩。
//! 2. **只绑 `127.0.0.1`**：手机上的网关一旦绑 `0.0.0.0`，同一个 Wi-Fi 下
//!    任何人都能连进来。监听地址在这里写死，不接受调用方参数。
//! 3. **不引 `jni` crate**：三个符号 + 两次 `GetStringUTFChars` 不值得一条新
//!    依赖。函数表下标见 [`raw_jni::GET_STRING_UTF_CHARS`]。
//!
//! ── 现状（2026-12）──────────────────────────────────────────
//! .so **还没打进 APK**：`desktop-tauri/mobile/android/app/src/main/jniLibs/`
//! 里没有它，Gradle 工程也还没配置 `abiFilters`。本 crate 的验收目标是「CI 能
//! 编出符号与段对齐都正确的 .so」，不是「本机模式已可用」。详见同目录
//! `README.md`。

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
// Kotlin 侧（GatewayRuntime.kt）只认自己的错误码表：native 返回的非 0 码会被
// 包成 ERR_NATIVE_CODE(-102) 并把原始码写进 lastError。所以这里的编号主要
// 用于日志定位，但语义仍要对得上。

/// 成功。
const OK: i32 = 0;
/// 未初始化：Tokio 运行时建不起来、`ServerState::bootstrap` 失败、或入口内 panic。
const ERR_NOT_INITIALIZED: i32 = -100;
/// 参数不合法：`home` 为空 / 端口越界 / 取不到字符串。
const ERR_BAD_ARGS: i32 = -101;
/// 启动失败：端口冲突或监听器装不起来。
const ERR_START_FAILED: i32 = -102;

/// logcat tag，与 `GatewayRuntime.kt` / `GatewayForegroundService.kt` 一致：
/// `adb logcat -s A2A/GatewayRuntime`。
const LOG_TAG: &str = "A2A/GatewayRuntime";

/// `android/log.h` 的 `android_LogPriority`。
const LOG_INFO: i32 = 4;
const LOG_WARN: i32 = 5;
const LOG_ERROR: i32 = 6;

/// 监听地址：**不接受调用方参数**（见模块头的硬约束 2）。
const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

/// `start()` 等网关「起来或起不来」的上限。bootstrap 会开库、跑迁移、装日志，
/// 首次启动在低端机上是秒级到十几秒级；60 秒是「明显卡死」的判据，不是性能预期。
const START_TIMEOUT: Duration = Duration::from_secs(60);

/// 停机预算：两阶段（先宽限让在途请求收尾，再收口流式连接），总计不超过 5 秒。
///
/// 不用 `request_shutdown()` 是因为它的预算固定 55 秒 —— 前台服务 `onDestroy`
/// 里等 55 秒等于 ANR。`request_desktop_shutdown(grace, total)` 是同一个停机
/// 协调器上的"两阶段"入口，且参数是 `Duration`（不依赖 `tokio::time::Instant`，
/// 省掉一条 tokio 依赖）。
const SHUTDOWN_GRACE: Duration = Duration::from_millis(1_500);
const SHUTDOWN_TOTAL: Duration = Duration::from_secs(5);

// ── 日志 ──────────────────────────────────────────────────────────────────

#[cfg(target_os = "android")]
#[link(name = "log")]
extern "C" {
    /// NDK 的 liblog（每台 Android 都带）。不引 `android_logger`：
    /// 只要一行文本，多一条依赖不划算。
    fn __android_log_write(prio: i32, tag: *const std::ffi::c_char, text: *const std::ffi::c_char) -> i32;
}

/// 写一行日志。Android 上进 logcat；其它平台（开发机 `cargo check`）走 stderr，
/// 免得为一句话把 liblog 也搬过来。
#[cfg(target_os = "android")]
fn write_log(level: i32, message: &str) {
    use std::ffi::CString;
    // NUL 会截断 C 字符串：先替换掉，绝不因此丢整条日志。
    let tag = CString::new(LOG_TAG);
    let text = CString::new(message.replace('\0', " "));
    if let (Ok(tag), Ok(text)) = (tag, text) {
        unsafe {
            __android_log_write(level, tag.as_ptr(), text.as_ptr());
        }
    }
}

#[cfg(not(target_os = "android"))]
fn write_log(level: i32, message: &str) {
    eprintln!("[{}] ({}) {}", LOG_TAG, level, message);
}

fn log_info(message: &str) {
    write_log(LOG_INFO, message);
}

fn log_warn(message: &str) {
    write_log(LOG_WARN, message);
}

fn log_error(message: &str) {
    write_log(LOG_ERROR, message);
}

// ── JNI 原生接口（手写，不引 jni crate）──────────────────────────────────

mod raw_jni {
    //! 只用到三个入口签名里的类型，以及两个字符串函数。
    //!
    //! `JNIEnv*` 在 C 里是 `const JNINativeInterface**`：一层指向「函数表」的
    //! 指针，函数表本身是一排等宽指针（前四个是 `void *reserved0..3`，之后
    //! 全是函数指针）。因此按下标取函数指针即可，不需要在 Rust 里逐字复写整张
    //! 表（那是 200+ 个字段，抄错一个偏移就是段错误）。

    use std::ffi::{c_char, c_void, CStr};

    pub type JniEnv = *mut c_void;
    pub type JObject = *mut c_void;
    pub type JString = *mut c_void;
    /// `jboolean` 是 `unsigned char`：`JNI_FALSE = 0` / `JNI_TRUE = 1`。
    pub type JBoolean = u8;

    pub const JNI_FALSE: JBoolean = 0;
    pub const JNI_TRUE: JBoolean = 1;

    /// `JNINativeInterface_` 里 `GetStringUTFChars` 的下标。
    ///
    /// 依据：OpenJDK `jni.h` 的成员顺序 —— 前四个 `reserved0..3`，紧接着
    /// `GetVersion` 在第 4 位；到字符串段是 `NewString`(163) /
    /// `GetStringLength`(164) / `GetStringChars`(165) / `ReleaseStringChars`(166)
    /// / `NewStringUTF`(167) / `GetStringUTFLength`(168) /
    /// **`GetStringUTFChars`(169)** / **`ReleaseStringUTFChars`(170)**。
    ///
    /// 已与 OpenJDK `jni.h`（src/java.base/share/native/include/jni.h）和
    /// `jni-sys 0.3.0` 的 `JNINativeInterface_` 字段顺序逐位核对一致。
    pub const GET_STRING_UTF_CHARS: usize = 169;
    /// 见 [`GET_STRING_UTF_CHARS`]。
    pub const RELEASE_STRING_UTF_CHARS: usize = 170;

    /// 取出函数表里第 `index` 个函数指针。
    ///
    /// # Safety
    /// `env` 必须是 JVM 传进来的有效 `JNIEnv*`，且 `index` 落在表内。
    unsafe fn table_entry(env: JniEnv, index: usize) -> *const c_void {
        let table = *(env as *const *const *const c_void);
        *table.add(index)
    }

    /// 读一个 `java.lang.String` 成 Rust `String`（modified UTF-8 按 lossy 处理）。
    ///
    /// 返回 `None` 表示 `env`/`value` 是空指针，或 JVM 没能给出字符（此时通常
    /// 已挂起一个 Java 异常；调用方把错误码返回，Kotlin 侧会看到异常原文）。
    pub fn read_string(env: JniEnv, value: JString) -> Option<String> {
        if env.is_null() || value.is_null() {
            return None;
        }
        unsafe {
            let get = std::mem::transmute::<
                *const c_void,
                extern "system" fn(JniEnv, JString, *mut JBoolean) -> *const c_char,
            >(table_entry(env, GET_STRING_UTF_CHARS));
            let release = std::mem::transmute::<
                *const c_void,
                extern "system" fn(JniEnv, JString, *const c_char),
            >(table_entry(env, RELEASE_STRING_UTF_CHARS));

            // `isCopy` 允许传 NULL（JNI 规范），省一个变量也就没有"写了没读"
            // 的告警 —— 这里不关心 JVM 是否返回副本。
            let chars = get(env, value, std::ptr::null_mut());
            if chars.is_null() {
                return None;
            }
            // 顺序固定：先读成 Rust String，再 ReleaseStringUTFChars —— 反过来
            // 就是 use-after-free。
            let text = CStr::from_ptr(chars).to_string_lossy().into_owned();
            release(env, value, chars);
            Some(text)
        }
    }
}

use raw_jni::{JBoolean, JniEnv, JObject, JString};

type JInt = i32;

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

/// `isRunning()` 的原子答案。网关线程退出（含异常路径）时置 false。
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
/// `ready` 只发一次（`OK` 或错误码）。主线程据此**同步**返回，所以 `start()`
/// 的返回值是「真的起来了」，不是「已受理」。
fn run_gateway(
    home: PathBuf,
    ui: Option<PathBuf>,
    port: u16,
    ready: SyncSender<i32>,
    stop_rx: Receiver<()>,
) {
    // 环境变量在**网关线程**里设，不在调用线程设：`config::config_dir()` 读的是
    // 进程级全局（`paths.rs`），而 bootstrap 就在这个线程里紧跟着执行 ——
    // 中间不留窗口，也不与其它线程写 env 的行为赛跑。
    //
    // 数据目录：与桌面端 `AGENT2API_PROXY_HOME` 同义（`paths.rs` 是唯一实现）。
    std::env::set_var("AGENT2API_PROXY_HOME", &home);
    // 端口同样落一份 env：网关内部有若干处按 env 读端口（面板链接、启动日志），
    // 保持与真正监听的端口一致，日志里才不会出现第二个数。
    std::env::set_var("AGENT2API_PROXY_PORT", port.to_string());
    // AGENTS.md 要求任何拉起网关的路径都显式声明监听地址，不靠默认值。
    std::env::set_var("AGENT2API_HOST", "127.0.0.1");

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

    // 主线程还在等 → 报成功；已经放弃等待（超时返回错误码）→ 立刻收摊，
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
    // 幂等：已经在跑就当成成功（前台服务重复 `start` 不该报错）。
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
        // 默认 2 MiB 栈对它们太紧。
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

/// 停网关并**等它真的退出**。本来就没跑 → `OK`（Kotlin 侧明确要求这条）。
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

// ── JNI 入口 ──────────────────────────────────────────────────────────────

/// 每个 JNI 入口的统一保护壳：panic 一律转成错误码，绝不跨过 FFI 边界。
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

fn require_string(env: JniEnv, value: JString, field: &str) -> Result<String, i32> {
    match raw_jni::read_string(env, value) {
        Some(text) => Ok(text),
        None => {
            log_error(&format!("参数 {field} 取不到字符串"));
            Err(ERR_BAD_ARGS)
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

fn parse_ui(text: String) -> Option<PathBuf> {
    if text.trim().is_empty() {
        None
    } else {
        Some(PathBuf::from(text))
    }
}

fn parse_port(port: JInt) -> Result<u16, i32> {
    match u16::try_from(port) {
        Ok(port) if port > 0 => Ok(port),
        _ => {
            log_error(&format!("port 越界：{port}（允许 1–65535）"));
            Err(ERR_BAD_ARGS)
        }
    }
}

/// `Java_com_agent2api_platform_JniBridge_start(JNIEnv*, jobject, jstring home,
/// jstring ui, jint port) -> jint`
///
/// 符号名与 `GatewayRuntime.kt` 里的 `internal object JniBridge` 逐字对应
/// （顶层 object —— 嵌套的话类名是 `GatewayRuntime$JniBridge`，符号里会多一段
/// `_00024`）。
#[no_mangle]
pub extern "system" fn Java_com_agent2api_platform_JniBridge_start(
    env: JniEnv,
    _this: JObject,
    home: JString,
    ui: JString,
    port: JInt,
) -> JInt {
    guard("start", || {
        let home = match require_string(env, home, "home").and_then(parse_home) {
            Ok(home) => home,
            Err(code) => return code,
        };
        let ui = match require_string(env, ui, "ui") {
            Ok(text) => parse_ui(text),
            Err(code) => return code,
        };
        let port = match parse_port(port) {
            Ok(port) => port,
            Err(code) => return code,
        };
        // 数据目录不存在就建：`filesDir` 正常存在，但调用方传子目录时不该失败。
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

/// `Java_com_agent2api_platform_JniBridge_stop(JNIEnv*, jobject) -> jint`
///
/// 请求关闭并等待退出；本来就没跑也算成功。
#[no_mangle]
pub extern "system" fn Java_com_agent2api_platform_JniBridge_stop(
    _env: JniEnv,
    _this: JObject,
) -> JInt {
    guard("stop", stop)
}

/// `Java_com_agent2api_platform_JniBridge_isRunning(JNIEnv*, jobject) -> jboolean`
///
/// 只回答「在不在跑」：库没加载时 Kotlin 侧根本不会调到这里（先看
/// `available`），取不到结论一律 `false` 而不是抛异常。
#[no_mangle]
pub extern "system" fn Java_com_agent2api_platform_JniBridge_isRunning(
    _env: JniEnv,
    _this: JObject,
) -> JBoolean {
    match catch_unwind(AssertUnwindSafe(is_running)) {
        Ok(true) => raw_jni::JNI_TRUE,
        Ok(false) => raw_jni::JNI_FALSE,
        Err(_) => {
            log_error("isRunning 内部 panic，按 false 返回");
            raw_jni::JNI_FALSE
        }
    }
}
