//! 双通道日志：控制台 + 运行日志库（桌面端「日志」页）。
//!
//! 对照 Node 版 server.mjs 174-240 行的 emit/log/logEvent：
//!   - 控制台保持原格式 `[HH:mm:ss.SSS] TAG text`，时间用 **UTC**
//!     （对齐 Node 的 `new Date().toISOString().slice(11, 23)`，不是本地时间）
//!   - 同时追加到日志库，级别由标签/文案推断（inferLevel）
//!   - `verbose` 级别（debug）只有开了 --verbose 才入库，避免刷屏
//!
//! 为什么用 `eprintln!` 而不是 `println!`：本项目是 GUI 程序，Windows 下
//! 没有控制台时 `println!` 可能触发 panic（release 是 panic=abort，
//! 会直接带走整个桌面应用）。stderr 的写入失败只会被忽略，是安全通道。
//!
//! 全局实例：日志库在启动时初始化一次，之后所有模块共用（Node 版同样是
//! 一个模块级 logStore 常量）。用 `OnceLock` 而不是 `Mutex<Option<...>>`，
//! 读路径无锁；写入的串行化由 LogStore 内部的锁负责。

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{TimeZone, Utc};
use regex::Regex;
use serde_json::Value;

use crate::server::db::Db;
use crate::server::logs_store::{category_for_tag, LogEntry, LogStore, NewEntry, OwnedNewEntry};

const DEBUG_QUEUE_CAPACITY: usize = 1024;
const DEBUG_BATCH_MAX: usize = 64;

/// 调试日志的后台有界写入通道：调用线程仅做非阻塞入队，绝不因写 debug 日志去抢数据库锁。
static DEBUG_QUEUE: OnceLock<mpsc::SyncSender<OwnedNewEntry>> = OnceLock::new();

fn debug_queue() -> &'static mpsc::SyncSender<OwnedNewEntry> {
    DEBUG_QUEUE.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel::<OwnedNewEntry>(DEBUG_QUEUE_CAPACITY);
        let _ = std::thread::Builder::new()
            .name("log-debug-writer".to_string())
            .spawn(move || {
                while let Ok(first) = rx.recv() {
                    let mut batch = Vec::with_capacity(DEBUG_BATCH_MAX);
                    batch.push(first);
                    while batch.len() < DEBUG_BATCH_MAX {
                        match rx.try_recv() {
                            Ok(next) => batch.push(next),
                            Err(_) => break,
                        }
                    }
                    if let Some(store) = store() {
                        store.append_batch(batch);
                    }
                }
            });
        tx
    })
}

fn enqueue_debug(level: &str, category: &str, message: String, data: Option<Value>) {
    if store().is_none() {
        return;
    }
    let _ = debug_queue().try_send(OwnedNewEntry {
        level: level.to_string(),
        category: category.to_string(),
        message,
        data,
        ts: Some(now_ms()),
    });
}

/// 进程内唯一的日志库实例。启动时由 `init_store` 装入。
static STORE: OnceLock<LogStore> = OnceLock::new();

/// 是否需要把 debug 级别也上报入库（对应 Node 版 `opts.verbose`）
static VERBOSE: OnceLock<bool> = OnceLock::new();

/// 日志文件通道：`Some(...)` = 已启用（服务形态），`None` = 不启用（前台形态）。
///
/// ── 为什么需要它 ────────────────────────────────────────────
/// Windows 服务进程**没有控制台**：`eprintln!` 写到的是不存在的 stderr，
/// 内容直接丢弃。服务「起来了但什么都看不见」等于没法排障，所以服务形态
/// 在进 SCM 之前调用 [`init_file_sink`]，把控制台那份再抄一份到文件。
///
/// 用 `OnceLock<Option<Mutex<File>>>` 而不是 `OnceLock<Mutex<File>>`：
/// 打开失败（目录不可写、路径非法）时服务仍要能起来 —— 降级成「只有
/// stderr」，而不是让初始化 panic。
static FILE_SINK: OnceLock<Option<Mutex<File>>> = OnceLock::new();

/// 日志文件大小上限：超过就轮转成 `.1`（只留一代）。
/// 入库那份日志由保留天数管，但文件是另一条通道，需要自己的上限。
const LOG_FILE_MAX_BYTES: u64 = 8 * 1024 * 1024;

/// 打开日志文件通道。默认落 `{config_dir}/logs/server.log`，可用
/// `AGENT2API_LOG_FILE` 覆盖（相对路径按进程 CWD 解析）。
///
/// 重复调用只生效一次（OnceLock 语义）。打开失败不 panic：降级成
/// 「只有 stderr」——而 stderr 在服务形态下是空的，所以失败时会往 stderr
/// 补一行提示（前台调试时看得见）。
///
/// 为什么按**追加**打开：服务重启（SCM 恢复策略 / systemd Restart=）后
/// 上一次的运行记录不能丢 —— 排查「为什么反复重启」时那正是要找的东西。
pub fn init_file_sink() {
    let path = log_file_path();
    let sink = open_log_file(&path).map(Mutex::new);
    if sink.is_none() {
        eprintln!(
            "⚠️  日志文件打不开（{}）：服务形态下将没有运行日志",
            path.display()
        );
    }
    let _ = FILE_SINK.set(sink);
}

/// 当前是否已启用本地日志文件通道（供崩溃钩子判断是否需要兜底直写）。
pub fn file_sink_enabled() -> bool {
    FILE_SINK.get().is_some_and(Option::is_some)
}

/// 初始化日志库。重复调用只生效一次（OnceLock 语义），返回是否本次装入成功。
///
/// 在 `ServerState::bootstrap` 里调用 —— 数据库就绪之后、其余模块之前，
/// 之后其它模块再写日志就能入库。
///
/// ── 参数为什么从 `directory` 改成 `Db` ─────────────────────
/// 日志数据现在在统一库的 `logs` 表里（本切片从 `logs.jsonl` 迁过来），
/// 不再有「日志自己的目录」。与 T2 的 `AccountStore::with_db(db)` 同一形态：
/// 路径由 `Db` 唯一持有，日志库只是它的一个使用者。
/// 接 `Option<Db>` 是因为 `ServerState::bootstrap` 手里就是 `Option<Db>`
/// （库打不开时仍要能启动）：`None` 时日志库照常装起来，但写入静默丢弃、
/// 读取返回空 —— 降级细节见 `LogStore` 各方法的说明。
///
/// 保留天数走**回调**（每次裁剪时动态取 `config::retention_settings()`）：
/// 于是设置页改完天数，下一次写日志 / 显式 prune 就生效，不需要重启进程
/// （与 `RequestStats` 的 `get_retention` 同一模式）。
/// 读的是配置的**内存快照**而不是每次读盘 —— 写日志是相对频繁的路径。
pub fn init_store(db: Option<Db>, verbose: bool) -> bool {
    let _ = VERBOSE.set(verbose);
    if STORE.get().is_some() {
        return false;
    }
    let store = LogStore::with_db(db, || {
        crate::server::config::retention_settings().log_days
    });
    store.prune();
    let _ = STORE.set(store);
    true
}

/// 取全局日志库；未初始化时返回 None（此时只有控制台通道）
fn store() -> Option<&'static LogStore> {
    STORE.get()
}

/// 是否开启 verbose（默认关闭，与 Node 版一致；仅「全部」调试模式联动开启，避免「仅错误」模式刷屏）
pub fn is_verbose() -> bool {
    *VERBOSE.get().unwrap_or(&false)
        || crate::server::config::debug_mode_level().is_all()
}

/// 当前毫秒 Unix 时间戳（对应 Node 版 `Date.now()`）。
/// 日志条目的 `ts` 字段用它；时间戳只用于展示与排序，不能用它做时间基准。
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

/// 本进程的启动时刻（毫秒 Unix 时间戳；首次取用时钉住）。
///
/// 请求日志用它区分「本进程正在跑的请求」与「上一次运行遗留的孤儿行」：
/// 早于本时刻的进行中行不可能再收到收尾通知（见 `request_stats` 的
/// `sweep_stale_running`）。
pub fn process_started_at() -> i64 {
    static STARTED: OnceLock<i64> = OnceLock::new();
    *STARTED.get_or_init(now_ms)
}

/// 控制台时间前缀：`[HH:mm:ss.SSS]`，**UTC**（对齐 Node 的 toISOString）。
fn timestamp_prefix() -> String {
    match Utc.timestamp_millis_opt(now_ms()).single() {
        Some(now) => now.format("[%H:%M:%S%.3f]").to_string(),
        None => "[--:--:--.---]".to_string(),
    }
}

/// 标签 → 分类；未登记的标签落到 server（对应 Node 版 `TAG_CATEGORY[tag] || 'server'`）
fn category_of(tag: &str) -> &'static str {
    category_for_tag(tag).unwrap_or("server")
}

/// 从标签与消息推断级别，照抄 Node 版 inferLevel 的正则语义，但不引入 regex 依赖：
///   - 消息以 ❌ 开头 / 含「失败」/ 标签以 ❌ 开头 → error
///   - 消息或标签以 ⚠️ 开头 → warn
///   - 其余 info
fn infer_level(tag: &str, text: &str) -> &'static str {
    // Node 的 /\b失败\b/ 在中文里等价于「含失败二字」（中文两侧都是非单词字符）
    if text.starts_with('❌') || text.contains("失败") || tag.starts_with('❌') {
        return "error";
    }
    if text.starts_with('⚠') || tag.starts_with('⚠') {
        return "warn";
    }
    "info"
}

/// 日志文件路径：`AGENT2API_LOG_FILE` 优先，默认 `{config_dir}/logs/server.log`
fn log_file_path() -> PathBuf {
    if let Ok(value) = std::env::var("AGENT2API_LOG_FILE") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    crate::paths::config_dir().join("logs").join("server.log")
}

/// 日志文件路径的对外只读形态（设置页「版本信息」展示用）。
///
/// 与 [`log_file_path`] 同一份口径：排障时用户要看的就是「日志到底落在哪」，
/// 而那个位置可能被 `AGENT2API_LOG_FILE` 改过 —— 页面显示约定路径会把人
/// 引到一个空文件上。
pub fn log_file_path_public() -> PathBuf {
    log_file_path()
}

/// 打开（并按需轮转）日志文件。
///
/// 轮转用 `.1` 后缀覆盖旧的那一代，不做多代滚动 —— 服务日志的主要用途是
/// 「这次为什么起不来」，一代足够；真要长期留存走数据库里的日志页。
fn open_log_file(path: &Path) -> Option<File> {
    if let Some(dir) = path.parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir).ok()?;
        }
    }
    let too_big = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0) > LOG_FILE_MAX_BYTES;
    if too_big {
        // 改名前先确认目标能被覆盖：Windows 上 rename 到已存在文件会失败
        let rotated = path.with_extension("log.1");
        let _ = std::fs::remove_file(&rotated);
        let _ = std::fs::rename(path, &rotated);
    }
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .ok()
}

/// 往文件写一行。未启用时是空操作；写入失败静默丢弃（不能反过来触发日志，
/// 那条路会回到 `console_line`，形成递归）。
fn write_file_line(line: &str) {
    let Some(Some(sink)) = FILE_SINK.get() else {
        return;
    };
    if let Ok(mut file) = sink.lock() {
        use std::io::Write;
        let _ = writeln!(file, "{line}");
    }
}

/// 只写控制台（不写日志库）。日志库自身出错时用它，
/// 否则「写日志失败」这件事会再触发一次写日志，形成递归。
///
/// 开了文件通道时同时抄一份到文件（服务形态没有控制台）。
pub fn console_line(tag: &str, text: &str) {
    let line = format!("{} {tag} {text}", timestamp_prefix());
    eprintln!("{line}");
    write_file_line(&line);
}

/// 双通道日志（对应 Node 版 log()）。
///
/// 入库前会做与 Node 版相同的处理：把各段参数用空格连接后 trim，
/// 空文案直接跳过（只打控制台）。级别由 infer_level 推断。
pub fn log(tag: &str, text: &str) {
    console_line(tag, text);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    let Some(store) = store() else {
        return;
    };
    // 与 Node 版一致：message 为「标签 + 文案」，前端列表里能直接看到来源
    let message = format!("{tag} {trimmed}");
    crate::server::core::blocking::in_place(|| store.append(NewEntry {
        level: infer_level(tag, trimmed),
        category: category_of(tag),
        message: &message,
        data: None,
        ts: None,
    }));
}

/// 显式指定级别的日志，其余行为与 `log()` 完全一致。
///
/// 汇总类文案（「成功 X，跳过 Y，失败 Z」）的级别必须由**结果**决定而不是
/// 靠文案推断：失败数为 0 的正常轮次里也有「失败」二字，`infer_level`
/// 会把它误判成 error（导航徽标只统计 error，等于一跑定时任务就亮红标）。
/// 调用方手里就有失败数，按它选 `"info"` / `"error"` 即可。
pub fn log_with_level(tag: &str, text: &str, level: &str) {
    console_line(tag, text);
    let is_debug = matches!(level, "debug" | "verbose" | "trace");
    if is_debug && !is_verbose() {
        return;
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    let message = format!("{tag} {trimmed}");
    if is_debug {
        enqueue_debug(level, category_of(tag), message, None);
        return;
    }
    let Some(store) = store() else {
        return;
    };
    crate::server::core::blocking::in_place(|| store.append(NewEntry {
        level,
        category: category_of(tag),
        message: &message,
        data: None,
        ts: None,
    }));
}

/// 调试日志：只有开关打开时才入库（对应 Node 版 verbose()）。
/// 控制台始终输出，方便排障时用普通启动也能看到细节；入库走后台有界队列合批写入，
/// 避免在 HTTP 请求入口或高频路径上同步抢占全局数据库锁。
pub fn verbose(tag: &str, text: &str) {
    console_line(tag, text);
    if !is_verbose() {
        return;
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    enqueue_debug("debug", category_of(tag), format!("{tag} {trimmed}"), None);
}

/// 结构化事件上报（对应 Node 版 logEvent）。
///
/// 429 自动切换这类需要带字段的事件走这里，桌面端日志页能按 category/data
/// 精确展示与筛选（logs-panel.js 读 `data.from` / `data.to` / `data.resetAtText`）。
///
/// `message` 为空时返回 None 且不落库。控制台不重复打印 —— 这类事件
/// 调用方通常已经用 `log()` 打过一行可读文案了。
pub fn log_event(
    level: &str,
    category: &str,
    message: &str,
    data: Option<Value>,
) -> Option<LogEntry> {
    let is_debug = matches!(level, "debug" | "verbose" | "trace");
    if is_debug && !is_verbose() {
        return None;
    }
    if is_debug {
        if !message.trim().is_empty() {
            enqueue_debug(level, category, message.to_string(), data);
        }
        return None;
    }
    let store = store()?;
    crate::server::core::blocking::in_place(|| store.append(NewEntry {
        level,
        category,
        message,
        data: data.as_ref(),
        ts: None,
    }))
}

/// 供路由层读取日志库（查询/统计/清空）。未初始化时返回 None，
/// 路由层据此返回 503「日志模块未启用」，与 Node 版行为一致。
pub fn store_ref() -> Option<&'static LogStore> {
    store()
}

/// 尾部可见位的起始长度：短于此值的凭据整段打码。
///
/// 8 太松 —— 9–13 位的口令/密钥按「前 4 后 4」只剩 1–5 个 `*`，等于把原文
/// 摆在日志里（示例：9 位的 `user:pass` 里 `pass` 四位全露）。16 是常见
/// 平台密钥的最短形态（`sk-` + 12、`ghp_` + 36 都远长于此），取它作分界。
const MIN_TAIL_KEEP_LEN: usize = 16;

/// 整段打码，字符数不变。
///
/// 保持长度是有意的：排障时「这个字段到底有没有值、有多长」是有用线索，
/// 而 `*` 的个数不带任何原文信息。按字符而不是字节数生成，
/// 中文或 emoji 不会被切在 UTF-8 边界上。
fn mask_all(value: &str) -> String {
    "*".repeat(value.chars().count())
}

/// 日志脱敏：短于 [`MIN_TAIL_KEEP_LEN`] 整串打码，否则只保留**后 4** 位。
///
/// ── 为什么是「只留尾」而不是「留头留尾」────────────────────────
/// 头 4 位泄露的是**密钥类型**（`sk-l…` / `ghp_…` / `AKIA…`），对排障没有
/// 帮助，却让「这是哪家平台的哪一类 Key」直接落到日志里。后 4 位是脱敏里
/// 唯一值得留的辨识度：足够让人把日志里的值和设置页里那几把 Key 对上号，
/// 又不足以还原。
///
/// 长度不变（短值全是 `*`，长值 `*` 的个数 = 原长度 - 4），
/// 见 [`mask_all`] 对「为什么保持长度」的说明。
pub fn redact(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    match chars.len() {
        0 => String::new(),
        len if len < MIN_TAIL_KEEP_LEN => mask_all(value),
        len => {
            let tail: String = chars[len - 4..].iter().collect();
            format!("{}{tail}", "*".repeat(len - 4))
        }
    }
}

/// 参数名是否属于「值不能进日志」的一类（大小写不敏感）。
fn sensitive_param(name: &str) -> bool {
    let name = name.trim().to_ascii_lowercase();
    const NEEDLES: [&str; 13] = [
        "key",
        "token",
        "secret",
        "password",
        "passwd",
        "cookie",
        "authorization",
        "credential",
        "signature",
        "sig",
        "session",
        // OAuth 授权码与 CSRF state 都是一次性凭据，名字本身不含上面那些词。
        "state",
        "code",
    ];
    NEEDLES.iter().any(|needle| name.contains(needle))
}

/// `a=1&token=xyz` → `a=1&token=<脱敏>`；只动敏感参数值，其余原样保留。
pub fn redact_query(query: &str) -> String {
    query
        .split('&')
        .map(|pair| match pair.split_once('=') {
            Some((name, value)) if sensitive_param(name) => {
                format!("{name}={}", redact(value))
            }
            _ => pair.to_string(),
        })
        .collect::<Vec<_>>()
        .join("&")
}

/// URL 脱敏：userinfo 与敏感查询参数各自打码，路径、普通参数、fragment
/// 结构保持不变。`#access_token=…` 这类隐式流片段也按查询参数处理。
pub fn redact_url(url: &str) -> String {
    let (base, fragment) = match url.split_once('#') {
        Some((base, fragment)) => (base, Some(fragment)),
        None => (url, None),
    };
    let (path, query) = match base.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (base, None),
    };
    let mut out = redact_userinfo(path);
    if let Some(query) = query {
        out.push('?');
        out.push_str(&redact_query(query));
    }
    if let Some(fragment) = fragment {
        out.push('#');
        out.push_str(&redact_query(fragment));
    }
    out
}

/// URL 里的 `scheme://user:password@host` 段脱敏。
///
/// 用户名与口令**分开处理**：整串一起走 [`redact`] 时，`user:pass` 只有 9 个
/// 字符，落在「短值」区间之外的老口径（保留前 4 后 4）下会把口令四位全露出来。
/// 口令没有「辨识度」需求（不像 Key 的后 4 位要跟设置页对号），所以整段打码，
/// 一位不留；用户名走通用 [`redact`]，与其它字段保持同一口径。
///
/// `rsplit_once('@')` 而不是 `split_once`：口令里可以含 `@`，host 里不行。
fn redact_userinfo(url: &str) -> String {
    let Some(scheme_end) = url.find("://") else {
        return url.to_string();
    };
    let authority_start = scheme_end + 3;
    let rest = &url[authority_start..];
    let authority_end = rest
        .find(|ch| ch == '/' || ch == '?' || ch == '#')
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    let Some((userinfo, host)) = authority.rsplit_once('@') else {
        return url.to_string();
    };
    format!(
        "{}://{}@{}{}",
        &url[..scheme_end],
        redact_userinfo_pair(userinfo),
        host,
        &rest[authority_end..]
    )
}

/// `user:password` → 用户名走 [`redact`]，口令**整段**打码。
///
/// 没有 `:` 时整串按用户名处理（`https://token@host` 这类形态：那一段就是
/// 凭据本身，`redact` 的短值全遮正好覆盖）。
fn redact_userinfo_pair(userinfo: &str) -> String {
    match userinfo.split_once(':') {
        Some((user, password)) => format!("{}:{}", redact(user), mask_all(password)),
        None => redact(userinfo),
    }
}

fn secret_prefix(token: &str) -> bool {
    const PREFIXES: [&str; 12] = [
        "sk-",
        "sk_",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "xoxb-",
        "xoxp-",
        "AKIA",
        "AIza",
    ];
    PREFIXES.iter().any(|prefix| token.starts_with(prefix))
}

fn redact_token(token: &str, after_bearer: bool) -> (String, bool) {
    if after_bearer {
        return (redact(token), false);
    }
    let lower = token.to_ascii_lowercase();
    if matches!(lower.as_str(), "bearer" | "bearer:" | "bearer=") {
        return (token.to_string(), true);
    }
    if let Some((name, value)) = token.split_once('=') {
        if sensitive_param(name) {
            return (format!("{name}={}", redact(value)), false);
        }
    }
    if secret_prefix(token) {
        return (redact(token), false);
    }
    (token.to_string(), false)
}

/// 自由文本脱敏：`Bearer <token>`、`key=<value>` 与常见密钥前缀逐 token
/// 打码，空白与换行原样保留（上游错误体常是多行文本）。
///
/// 这是 [`redact_text`] 的兜底分支：只认「空白分隔 + `=` + 裸前缀」三种形态，
/// 对 JSON 无效（`{"api_key":"sk-…"}` 是一个完整 token，既没有 `=` 也不以
/// `sk-` 开头）。结构化文本必须先走 JSON 分支。
fn redact_free_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut token = String::new();
    let mut after_bearer = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            if !token.is_empty() {
                let (rendered, next) = redact_token(&token, after_bearer);
                out.push_str(&rendered);
                token.clear();
                after_bearer = next;
            }
            out.push(ch);
        } else {
            token.push(ch);
        }
    }
    if !token.is_empty() {
        let (rendered, _) = redact_token(&token, after_bearer);
        out.push_str(&rendered);
    }
    out
}

/// 文本脱敏的唯一入口：先按 JSON 解析，失败再走自由文本。
///
/// ── 为什么必须先试 JSON（S6-01）──────────────────────────────
/// 上游错误体、账号导出、抓包回放里最常见的是 JSON，而自由文本分支对它
/// 是**空操作**：`{"api_key":"sk-…"}` 与 `"Authorization": "Bearer …"`
/// 都是「一个不含空白的 token」，既不命中 `name=value` 也不命中裸前缀，
/// 于是整段原样进了日志。按 JSON 解析成功后递归按 key 名打码，才覆盖得住
/// 这两种最常见的形态。
///
/// 解析失败不等于「不是 JSON」——带前缀、被截断、多条拼接的 JSON 很常见，
/// 所以自由文本分支之后再叠一道 [`redact_json_pairs`] 正则兜底。
///
/// 解析成功时输出是**重新序列化**的紧凑 JSON：格式会变（缩进没了），
/// 内容只少不多 —— 日志里要的是能读，不是逐字节还原原文。
pub fn redact_text(text: &str) -> String {
    match serde_json::from_str::<Value>(text) {
        Ok(value) => serde_json::to_string(&redact_json_value(&value))
            // 只有极端嵌套才会序列化失败；退回自由文本，绝不原样输出。
            .unwrap_or_else(|_| redact_free_text(text)),
        Err(_) => redact_json_pairs(&redact_free_text(text)),
    }
}

/// 递归按 key 名脱敏（大小写不敏感，后缀变体一并通过 [`sensitive_param`] 覆盖：
/// `api_key` / `accessToken` / `client_secret` / `x-api-key` 都算命中）。
///
/// 三条口径：
///   - 敏感 key → 值整体按凭据处理（[`redact_sensitive`]）；
///   - 普通 key 的**字符串**值仍过一遍 [`redact_free_text`]：错误体里常见
///     `{"message":"invalid key sk-…"}`，key 名无害但值里带着密钥；
///   - 数字 / 布尔 / null 原样保留 —— 它们不是凭据形态，而 `{"code":401}`
///     这类诊断字段抹掉之后人就查不出错因了。
fn redact_json_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| {
                    let redacted = if sensitive_param(key) {
                        redact_sensitive(item)
                    } else {
                        redact_json_value(item)
                    };
                    (key.clone(), redacted)
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(redact_json_value).collect()),
        // 字符串值可能是**二次编码的 JSON**（`{"detail":"{\"api_key\":\"sk-…\"}"}`
        // 在代理链里很常见）：只看外层 key 名会整段放过去，所以再解一层。
        // 只对对象 / 数组再递归，字符串标量走自由文本 —— 否则 `"\"abc\""`
        // 这种「合法 JSON 字符串」会无限套娃。
        Value::String(text) => {
            let rendered = match serde_json::from_str::<Value>(text) {
                Ok(inner) if inner.is_object() || inner.is_array() => {
                    serde_json::to_string(&redact_json_value(&inner))
                        .unwrap_or_else(|_| redact_free_text(text))
                }
                _ => redact_free_text(text),
            };
            Value::String(rendered)
        }
        other => other.clone(),
    }
}

/// 敏感 key 下的值：字符串打码，数组 / 对象递归且**叶子一律**按凭据处理
/// （`{"password":{"raw":"…"}}` 这类嵌套不该因为内层 key 名字无害就漏掉）。
/// 非字符串标量原样保留，理由同 [`redact_json_value`]。
fn redact_sensitive(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(redact(text)),
        Value::Array(items) => Value::Array(items.iter().map(redact_sensitive).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| (key.clone(), redact_sensitive(item)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// `"name": "value"` 的正则兜底：文本整体不是合法 JSON（带前缀、被截断、
/// 多条拼接）时，按「引号键 + 冒号 + 引号值」逐对匹配，敏感键只替换值。
///
/// 只兜底，不承担主路径：正则认不出嵌套层级，也认不出结构，能做的是
/// 「别让最常见的形态漏过去」。值允许转义序列（`(?:[^"\\]|\\.)*`），
/// 否则带 `\"` 的值整对匹配不上，等于漏检。
fn redact_json_pairs(text: &str) -> String {
    static PAIR: OnceLock<Regex> = OnceLock::new();
    let pattern = PAIR.get_or_init(|| {
        Regex::new(r#""([A-Za-z0-9_.\-]+)"\s*:\s*"((?:[^"\\]|\\.)*)""#)
            .expect("JSON 键值对正则是写死的常量，编译失败只可能是笔误")
    });
    pattern
        .replace_all(text, |caps: &regex::Captures<'_>| {
            let key = &caps[1];
            if sensitive_param(key) {
                format!("\"{key}\":\"{}\"", redact(&caps[2]))
            } else {
                caps[0].to_string()
            }
        })
        .into_owned()
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::{infer_level, redact, redact_text, redact_url};

    /// 一条**完全成功**的账号导入汇总（`failed == 0`），取自生产库里的真实文案。
    /// 它照样含「失败」二字 —— 因为「失败 {failed} 条」是无条件拼接的。
    const IMPORT_SUMMARY_ALL_OK: &str =
        "📥 账号导入完成: 共 2 条，新增 2 个，更新 0 个，跳过 0 条，失败 0 条\
         （自定义提供商定义：新增 0 家、更新 0 家）";

    /// 这条测试断言的是「文案推断**会**出错」这个事实本身，用来把这个坑钉住。
    ///
    /// 要修的不是 `infer_level` —— 它按关键词判级别是对的，错的是拿它去判
    /// **汇总文案**。汇总类文案的级别必须由调用方按结果给（`log_with_level`），
    /// 见该函数的文档。`core/account_transfer.rs` 的导入汇总曾用 `log()`，
    /// 于是每成功导入一次账号就写一条 error，而面板导航徽标只统计 error
    /// （`ui/app.js` 的 `updateLogsBadge`：只有错误值得主动打断）——
    /// 等于正常操作也亮红标。
    #[test]
    fn infer_level_misreads_successful_import_summary_as_error() {
        assert_eq!(infer_level("[Accounts]", IMPORT_SUMMARY_ALL_OK), "error");
    }

    /// 真失败必须仍是 error —— 改成 `log_with_level` 后由调用方按 `failed` 给级别，
    /// 这两条钉住「按结果给」的两端。
    #[test]
    fn infer_level_keeps_real_failures_as_error() {
        assert_eq!(infer_level("[Accounts]", "❌ 账号导入失败"), "error");
        assert_eq!(
            infer_level("[Checkin]", "定时签到完成: 0/2 个账号成功领取，失败 1 个"),
            "error"
        );
    }

    /// 正常成功文案不得被判成 error，否则等于常挂红标。
    #[test]
    fn infer_level_treats_plain_success_as_info() {
        assert_eq!(infer_level("[Checkin]", "⏰ 定时签到开始（到点触发）"), "info");
        assert_eq!(
            infer_level("[Checkin]", "定时签到完成: 2/2 个账号成功领取"),
            "info"
        );
    }

    // ── S6-04：只留尾部 4 位，阈值抬到 16 ───────────────────────

    /// `redact` 的合同：≥16 位只留**后 4** 位（头一位不留），长度不变。
    #[test]
    fn redact_keeps_tail_four_only() {
        let masked = redact("sk-live-1234567890abcdef");
        assert_eq!(masked, "********************cdef", "只应保留后 4 位: {masked}");
        assert!(!masked.contains("sk-l"), "头部（密钥类型）不得保留: {masked}");
        assert_eq!(masked.chars().count(), 24, "脱敏不得改变长度: {masked}");
        assert_eq!(
            masked.chars().filter(|ch| *ch == '*').count(),
            20,
            "除后 4 位外应全为 *: {masked}"
        );
    }

    /// 16 位是分界：15 位整串打码，16 位才留后 4 位。
    ///
    /// 老口径是 `len <= 8` 才全遮、其余「前 4 后 4」，于是 9–13 位的口令
    /// 只剩 1–5 个 `*`，等于把原文摆在日志里 —— 这个区间的密钥/口令必须一位不留。
    #[test]
    fn redact_masks_short_values_entirely() {
        assert_eq!(redact(""), "");
        assert_eq!(redact("abc"), "***");
        assert_eq!(redact("12345678"), "********");
        // 9 位（`user:pass` 里的口令就是 4 位时最容易漏的那种形态）
        assert_eq!(redact("123456789"), "*********");
        assert_eq!(redact("密钥abcdefgh"), "**********");
        // 15 位仍全遮
        assert_eq!(redact("123456789012345"), "***************");
        // 16 位刚好进入「留后 4 位」
        assert_eq!(redact("1234567890123456"), "************3456");
    }

    // ── S6-03：userinfo 里的口令整段打码 ────────────────────────

    /// 用户名与口令分开处理：口令整段打码，一位不留。
    #[test]
    fn redact_url_masks_userinfo_password_entirely() {
        let masked = redact_url("https://alice:s3cr3t-Pa55@example.com:8443/dav");
        assert!(!masked.contains("s3cr3t"), "口令不得原样出现: {masked}");
        assert!(!masked.contains("Pa55"), "口令尾部不得保留: {masked}");
        assert!(!masked.contains("alice"), "用户名同样按凭据处理: {masked}");
        assert!(
            masked.contains("@example.com:8443/dav"),
            "host / 端口 / 路径应保留: {masked}"
        );
    }

    /// 没有口令段时（`https://token@host`）整段按凭据打码。
    #[test]
    fn redact_url_masks_userinfo_without_password() {
        let masked = redact_url("https://ghp_abcdefghijklmnopqrstuvwxyz012345@example.com/x");
        assert!(!masked.contains("ghp_"), "无口令的 userinfo 同样不得原样出现: {masked}");
        assert!(masked.contains("@example.com/x"), "host 与路径应保留: {masked}");
    }

    /// URL 里的 userinfo 与敏感查询参数必须打码，普通参数保持不变。
    #[test]
    fn redact_url_masks_credentials_and_sensitive_query() {
        let masked = redact_url(
            "https://user:pass@example.com/v1?key=secret-value&state=oauth-state-123&model=gpt-4o#access_token=abc12345",
        );
        assert!(!masked.contains("user:pass"), "userinfo 不得原样出现: {masked}");
        assert!(!masked.contains("pass"), "口令不得原样出现: {masked}");
        assert!(!masked.contains("secret-value"), "key 值不得原样出现: {masked}");
        assert!(!masked.contains("abc12345"), "fragment 令牌不得原样出现: {masked}");
        assert!(!masked.contains("oauth-state-123"), "OAuth state 不得原样出现: {masked}");
        assert!(masked.contains("model=gpt-4o"), "非敏感参数应保留: {masked}");
        assert!(masked.starts_with("https://"), "URL 结构应保留: {masked}");
    }

    /// `Bearer` / `key=` / 常见密钥前缀在自由文本里同样打码。
    #[test]
    fn redact_text_masks_bearer_and_prefixed_keys() {
        let text = redact_text(
            "Authorization: Bearer abcdefghijklmnop\nkey=secret-value sk-1234567890abcdefgh",
        );
        assert!(!text.contains("abcdefghijklmnop"), "Bearer 令牌泄露: {text}");
        assert!(text.contains("Authorization: Bearer"), "头部应保留: {text}");
        assert!(!text.contains("secret-value"), "key 值泄露: {text}");
        assert!(!text.contains("sk-1234567890abcdefgh"), "sk- 前缀密钥泄露: {text}");
        assert!(text.contains('\n'), "换行应原样保留: {text}");
    }

    // ── S6-01：JSON 形态（老实现对它是空操作）────────────────────

    /// 压缩 JSON：整段只有一个 token，既无 `=` 也不以 `sk-` 开头，
    /// 老实现原样输出。这条钉住「必须按 key 名脱敏」。
    #[test]
    fn redact_text_masks_compact_json() {
        let text = redact_text(r#"{"api_key":"sk-live-1234567890abcdef"}"#);
        assert!(!text.contains("sk-live-1234567890abcdef"), "JSON 里的密钥泄露: {text}");
        let value: Value = serde_json::from_str(&text).expect("脱敏后仍应是合法 JSON");
        let masked = value["api_key"].as_str().expect("key 值应仍是字符串");
        assert!(masked.starts_with('*'), "值应被打码: {masked}");
        assert!(masked.ends_with("cdef"), "后 4 位应保留: {masked}");
    }

    /// 带空格的 JSON：结构里有空白时同样要按 key 名脱敏。
    #[test]
    fn redact_text_masks_spaced_json() {
        let text = redact_text(
            r#"{ "api_key": "sk-live-1234567890abcdef", "model": "gpt-4o", "status": "ok" }"#,
        );
        assert!(!text.contains("sk-live-1234567890abcdef"), "密钥泄露: {text}");
        let value: Value = serde_json::from_str(&text).expect("脱敏后仍应是合法 JSON");
        assert_eq!(value["model"], "gpt-4o", "非敏感字段应保留: {text}");
        assert_eq!(value["status"], "ok", "非敏感字段应保留: {text}");
    }

    /// 嵌套对象：外层 key 名字无害，内层的 `authorization` / `code` 照样要打码。
    #[test]
    fn redact_text_masks_nested_json() {
        let text = redact_text(
            r#"{"error":{"authorization":"Bearer abcdefghijklmnop","code":"oauth-code-abcdefgh"},"meta":{"access_token":"tok-1234567890abcdef"}}"#,
        );
        assert!(!text.contains("abcdefghijklmnop"), "嵌套 Authorization 泄露: {text}");
        assert!(!text.contains("oauth-code-abcdefgh"), "嵌套 code 泄露: {text}");
        assert!(!text.contains("tok-1234567890abcdef"), "嵌套 token 泄露: {text}");
        let value: Value = serde_json::from_str(&text).expect("脱敏后仍应是合法 JSON");
        assert!(
            value["error"]["authorization"]
                .as_str()
                .expect("值应仍是字符串")
                .starts_with('*'),
            "嵌套 authorization 应被打码: {text}"
        );
    }

    /// Bearer 令牌藏在**普通 key** 的值里：key 名不敏感，值仍要过自由文本分支。
    #[test]
    fn redact_text_masks_bearer_token_in_json_value() {
        let text = redact_text(r#"{"message":"upstream said Bearer abcdefghijklmnop is invalid"}"#);
        assert!(
            !text.contains("abcdefghijklmnop"),
            "普通 key 的值里的 Bearer 也要打码: {text}"
        );
        assert!(text.contains("upstream said"), "非敏感文案应保留: {text}");
    }

    /// 整体不是合法 JSON（带前缀 / 括号没闭合）时，靠正则兜底配对打码。
    #[test]
    fn redact_text_masks_json_pairs_inside_prose() {
        let text = redact_text(
            "upstream 400: {\"api_key\": \"sk-live-1234567890abcdef\", \"model\": \"gpt-4o\"",
        );
        assert!(
            !text.contains("sk-live-1234567890abcdef"),
            "非完整 JSON 的键值对也要打码: {text}"
        );
        assert!(text.contains("upstream 400"), "前缀文案应保留: {text}");
        assert!(text.contains("\"model\""), "非敏感键应原样保留: {text}");
    }

    /// 数字 / 布尔不是凭据形态：`{"code":401}` 抹掉就查不出错因了，必须保留。
    #[test]
    fn redact_text_keeps_numeric_diagnostic_fields() {
        let text = redact_text(r#"{"error":{"code":401,"message":"unauthorized"}}"#);
        assert!(text.contains("401"), "诊断用的数字字段应保留: {text}");
        assert!(text.contains("unauthorized"), "普通文案应保留: {text}");
    }

    /// 二次编码的 JSON（字符串里又是一段 JSON）同样要脱敏。
    #[test]
    fn redact_text_masks_double_encoded_json() {
        let text = redact_text(
            r#"{"detail":"{\"api_key\":\"sk-live-1234567890abcdef\"}","status":"failed"}"#,
        );
        assert!(
            !text.contains("sk-live-1234567890abcdef"),
            "二次编码的 JSON 里密钥泄露: {text}"
        );
        assert!(text.contains("status"), "非敏感字段应保留: {text}");
    }
}

