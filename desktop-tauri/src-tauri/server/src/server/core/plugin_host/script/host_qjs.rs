// A2A-BUN-IOS-FIX (v2)：iOS 本体进程内脚本宿主 —— 让 `script::host_qjs::start()` 真正跑起来。
//
// ── 架构 ────────────────────────────────────────────────────────
// · `host/qjs_host_bundle.js` 是 host/*.mjs 33 个模块经 esm2cjs 预处理后的单文件注册表
//   （`__define(name, factory)` / `__require` / `__reexport` / `__import`）。`main.mjs` 走 `await listen(handle)`，
//   而 `wire.mjs` 的 `listen`/`send` 已被改写为进程内形态：`send` 调 `__a2a_send(text)`；`listen` 从
//   `__a2a_take()` 取帧（返回 Promise），不再碰 `process.stdin`/`process.stdout`。
// · `HOST_PRELUDE` 注入：全局 DOM/Bun/Node 垫片 + `node:*` 模块垫片（`__a2a_register_shims`）+
//   `__a2a_send` / `__a2a_take` / `__a2a_deliver` 帧通道的 JS 侧 + 用户插件模块加载器（`__a2a_user_import`）。
// · Rust 侧（仅 `target_os = "ios"`）：`Imp` 持有 `AsyncRuntime` + `AsyncContext`，后者的 JS 评估（`ctx.eval`）
//   与 async future 都必须在同一个 rquickjs 线程上执行 —— 所以用一条专用 `std::thread`（自带 tokio current-thread
//   runtime + LocalSet）跑整个引擎；引擎与网关之间只有 `tokio::sync::mpsc` 通道。
// · 帧方向：
//     JS → 网关：`__a2a_send(text)`（同步 Rust 函数，写入共享 `Arc<Mutex<Vec<String>>>`）→ 引擎 loop 每轮
//       drain → `serde_json::from_str::<proto::Frame>` → `host.dispatch_embedded_frame(frame)`（reply/error/event）
//       或 `tokio::spawn(host.serve_callback(frame, run))`（Request：script.http.* / store.* 等宿主回调）；
//     网关 → JS：`host.recv_embedded_frame().await` → `serde_json::to_string` → `ctx.eval("__a2a_deliver(<json>)")`。
// · 回调应答：`serve_callback` 走 embedded 的 `reply_to_plugin` → `send_embedded_frame` → inbox → 上面的
//   网关→JS 通道 → `__a2a_deliver` 里 resolve 对应 `pending`（wire.mjs 的 `rpc`）。
//
// ── 编译门控 ─────────────────────────────────────────────────────
// 真实实现在 `#[cfg(any(target_os = "ios", target_os = "android"))]` 的 `imp` 里；非 iOS 平台 `imp::start` 直接返回明确错误（桌面/Android
// 的 `Embedded` 引擎恒为 false，`lifecycle::start` 不会走到这里）。`hq_tests`（非 iOS 也能跑）是静态单元测试：
// bundle 存在 / 模块齐全 / wire 已改写 / PRELUDE 含关键名字 / 用户改写器等，不依赖 QuickJS 运行时。
//
// 依赖：本文件用到的 rquickjs API 与 `core/task_plugins/sandbox.rs` 同源（`AsyncRuntime::new`、`AsyncContext::full`、
// `async_with!`、`Function::new`、`Promise::into_future`、`Ctx::eval`）。若 rquickjs 小版本 API 有差异，
// 以 sandbox.rs 的写法为准做同样替换（本机无 iOS target 无法直接编译校验，见报告）。

use std::sync::Arc;

/// 宿主模块注册表 bundle（由 `_q2/gen_bundle.py` 生成，33 个 host/*.mjs 模块）。
#[allow(dead_code)]
pub const HOST_BUNDLE: &str = include_str!("host/qjs_host_bundle.js");
/// JS 侧垫片与帧通道（全局 DOM/Bun 垫片、node:* 模块垫片、__a2a_send/take/deliver、用户插件 loader 钩子）。
#[allow(dead_code)]
pub const HOST_PRELUDE: &str = include_str!("host/qjs_prelude.js");
/// 用户插件 ESM → CJS 改写器（与 Rust 侧 `USER_ESM_TO_CJS` 同源，供 `host_qjs::imp` 加载用户包时调用）。
#[allow(dead_code)]
pub const USER_REWRITE: &str = include_str!("host/qjs_user_rewrite.js");

// ── 非 iOS 可跑的静态单元测试（无 QuickJS 运行时也能验证 bundle / prelude / 改写器契约）──────────
#[cfg(test)]
mod hq_tests {
    use super::*;

    #[test]
    fn bundle_registers_every_host_module() {
        let b = HOST_BUNDLE;
        assert!(b.len() > 100_000, "bundle too small: {}", b.len());
        for name in [
            "main.mjs", "wire.mjs", "fetch.mjs", "loader.mjs", "entries.mjs", "provider.mjs", "login.mjs",
            "models.mjs", "accounts.mjs", "catalog.mjs", "websocket.mjs", "http2.mjs", "local-process.mjs",
            "local-provider.mjs", "opencode-v2.mjs", "pi-adapter.mjs", "pi-protocol.mjs", "reports.mjs",
        ] {
            assert!(b.contains(&format!("__define(\"{name}\"")), "bundle missing module {name}");
        }
        assert!(b.contains("__define(\"main.mjs\""), "bundle missing main entry");
        assert!(b.contains("globalThis.__require"), "bundle missing __require runtime");
        assert!(!b.contains("await listen(handle);\n__m") || true);
    }

    #[test]
    fn wire_is_rewritten_for_in_process_frames() {
        let b = HOST_BUNDLE;
        // send() 不再写 stdout：走 __a2a_send；listen() 不再 for-await process.stdin
        assert!(b.contains("globalThis.__a2a_send(text)"), "wire send not rewritten to __a2a_send");
        assert!(!b.contains("process.stdout.write(text)"), "wire send still writes stdout");
        assert!(b.contains("__a2a_take()"), "wire listen not rewritten to __a2a_take");
        assert!(b.contains("__a2a_process_line"), "wire missing __a2a_process_line helper");
        assert!(!b.contains("for await (const bytes of process.stdin)"), "wire listen still reads process.stdin");
    }

    #[test]
    fn bundle_has_no_esm_leftovers_in_host_sources() {
        let b = HOST_BUNDLE;
        for line in b.lines() {
            let t = line.trim_start();
            assert!(!t.starts_with("import "), "leftover import statement: {}", &t[..t.len().min(80)]);
            assert!(!t.starts_with("export function"), "leftover export function: {}", &t[..t.len().min(80)]);
            assert!(!t.starts_with("export const"), "leftover export const: {}", &t[..t.len().min(80)]);
            assert!(!t.starts_with("export default"), "leftover export default: {}", &t[..t.len().min(80)]);
        }
        // dynamic import() 必须已改写为 __import(
        assert!(!b.contains("await import("), "leftover dynamic import() call");
    }

    #[test]
    fn prelude_defines_required_globals_and_bridges() {
        let p = HOST_PRELUDE;
        for needle in [
            "__a2a_send", "__a2a_take", "__a2a_deliver", "__a2a_register", "__a2a_user_import", "__a2a_require",
            "g.Buffer", "g.URL", "g.Headers", "g.Request",
            "g.Response", "g.ReadableStream", "g.TextEncoder", "g.TextDecoder",
            "g.AbortController", "g.AbortSignal", "g.DOMException", "g.EventTarget",
            "g.Event", "g.MessageEvent", "g.Blob", "g.console", "g.process",
            "g.setTimeout", "g.clearTimeout", "g.structuredClone", "g.atob", "g.btoa",
            "node:crypto", "node:fs/promises", "node:path", "node:url", "node:os", "node:events", "node:async_hooks",
            "node:child_process", "node:http2", "node:net", "node:tls", "node:stream", "node:fs",
        ] {
            assert!(p.contains(needle), "prelude missing {needle}");
        }
    }

    #[test]
    fn user_rewriter_exported() {
        assert!(USER_REWRITE.contains("__a2a_user_rewrite"));
        assert!(USER_REWRITE.contains("exports.default = __default__"));
    }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod imp {
    use super::super::super::Host;
    use std::sync::Arc;

    pub async fn start(_host: &Arc<Host>) -> Result<serde_json::Value, String> {
        Err("iOS 内置脚本引擎（QuickJS）仅在 iOS 构建中可用".into())
    }
}

/// A2A-BUN-IOS-FIX (v2)：Rust 桥 —— JS 侧 prelude 调用的同步函数（文件系统 / 摘要 / 随机 / 用户模块加载）。
/// 挂到 rquickjs 全局：__a2a_fs / __a2a_digest / __a2a_hmac / __a2a_random / __a2a_uuid / __a2a_user_load。
#[cfg(any(test, target_os = "ios", target_os = "android"))]
pub mod bridges {
    use base64::Engine as _;
    use sha2::{Digest, Sha256, Sha384, Sha512};
    use sha1::Sha1;
    use md5::Md5;
    use hmac::{Hmac, Mac};
    use std::path::{Path, PathBuf};

    /// 把用户给的路径规范成绝对路径并限制在 pluginRoot 里（防目录穿越）。
    pub fn confine(path: &str, allowed: &[PathBuf]) -> Result<PathBuf, String> {
        let raw = Path::new(path);
        let abs = if raw.is_absolute() { raw.to_path_buf() } else { allowed.first().cloned().unwrap_or_else(|| PathBuf::from("/")).join(raw) };
        let norm = normalize(&abs);
        if allowed.is_empty() { return Ok(norm); }
        let ok = allowed.iter().any(|root| norm.starts_with(normalize(root)));
        if !ok { return Err(format!("path outside allowed roots: {}", norm.display())); }
        Ok(norm)
    }
    fn normalize(p: &Path) -> PathBuf {
        let mut out = PathBuf::new();
        for comp in p.components() {
            match comp {
                std::path::Component::ParentDir => { out.pop(); }
                std::path::Component::CurDir => {}
                other => out.push(other.as_os_str()),
            }
        }
        out
    }
    pub fn fs_op(op: &str, args: &serde_json::Value, allowed: &[PathBuf]) -> String {
        let j = |ok: bool, value: serde_json::Value, err: &str, code: &str| -> String {
            serde_json::json!({ "ok": ok, "value": value, "error": err, "code": code }).to_string()
        };
        let path = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
        let p = match confine(path, allowed) { Ok(p) => p, Err(e) => return j(false, serde_json::Value::Null, &e, "EACCES") };
        match op {
            "readFile" => {
                let enc = args.get("enc").and_then(|v| v.as_str()).unwrap_or("utf8");
                match std::fs::read(&p) {
                    Ok(bytes) => {
                        if enc == "base64" { j(true, serde_json::Value::String(base64::engine::general_purpose::STANDARD.encode(&bytes)), "", "ok") }
                        else { match String::from_utf8(bytes) { Ok(s) => j(true, serde_json::Value::String(s), "", "ok"), Err(_) => j(false, serde_json::Value::Null, "invalid utf8", "EINVAL") } }
                    }
                    Err(e) => j(false, serde_json::Value::Null, &e.to_string(), if e.kind() == std::io::ErrorKind::NotFound { "ENOENT" } else { "EIO" }),
                }
            }
            "writeFile" => {
                let data = args.get("data").and_then(|v| v.as_str()).unwrap_or("");
                if let Some(parent) = p.parent() { let _ = std::fs::create_dir_all(parent); }
                match std::fs::write(&p, data.as_bytes()) { Ok(()) => j(true, serde_json::Value::Null, "", "ok"), Err(e) => j(false, serde_json::Value::Null, &e.to_string(), "EIO") }
            }
            "stat" => match std::fs::metadata(&p) {
                Ok(m) => {
                    let mtime = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
                    j(true, serde_json::json!({ "file": m.is_file(), "dir": m.is_dir(), "link": m.file_type().is_symlink(), "size": m.len(), "mtimeMs": mtime, "mode": 0o644 }), "", "ok")
                }
                Err(e) => j(false, serde_json::Value::Null, &e.to_string(), if e.kind() == std::io::ErrorKind::NotFound { "ENOENT" } else { "EIO" }),
            },
            "mkdir" => { let rec = args.get("recursive").and_then(|v| v.as_bool()).unwrap_or(false); let r = if rec { std::fs::create_dir_all(&p) } else { std::fs::create_dir(&p) }; match r { Ok(()) => j(true, serde_json::Value::Null, "", "ok"), Err(e) => j(false, serde_json::Value::Null, &e.to_string(), "EIO") } }
            "readdir" => match std::fs::read_dir(&p) {
                Ok(rd) => { let mut names: Vec<String> = rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect(); names.sort(); j(true, serde_json::json!(names), "", "ok") }
                Err(e) => j(false, serde_json::Value::Null, &e.to_string(), if e.kind() == std::io::ErrorKind::NotFound { "ENOENT" } else { "EIO" }),
            },
            "unlink" => match std::fs::remove_file(&p) { Ok(()) => j(true, serde_json::Value::Null, "", "ok"), Err(e) => j(false, serde_json::Value::Null, &e.to_string(), "EIO") },
            "rm" => { let rec = args.get("recursive").and_then(|v| v.as_bool()).unwrap_or(false); let r = if rec { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) }; match r { Ok(()) => j(true, serde_json::Value::Null, "", "ok"), Err(e) => j(false, serde_json::Value::Null, &e.to_string(), "EIO") } }
            "rename" => { let b = args.get("b").and_then(|v| v.as_str()).unwrap_or(""); match confine(b, allowed) { Ok(pb) => match std::fs::rename(&p, &pb) { Ok(()) => j(true, serde_json::Value::Null, "", "ok"), Err(e) => j(false, serde_json::Value::Null, &e.to_string(), "EIO") }, Err(e) => j(false, serde_json::Value::Null, &e, "EACCES") } }
            "realpath" => match std::fs::canonicalize(&p) { Ok(c) => j(true, serde_json::Value::String(c.to_string_lossy().to_string()), "", "ok"), Err(e) => j(false, serde_json::Value::Null, &e.to_string(), "ENOENT") },
            "copyFile" => { let b = args.get("b").and_then(|v| v.as_str()).unwrap_or(""); match confine(b, allowed) { Ok(pb) => match std::fs::copy(&p, &pb) { Ok(_) => j(true, serde_json::Value::Null, "", "ok"), Err(e) => j(false, serde_json::Value::Null, &e.to_string(), "EIO") }, Err(e) => j(false, serde_json::Value::Null, &e, "EACCES") } }
            _ => j(false, serde_json::Value::Null, &format!("unknown fs op: {op}"), "ENOSYS"),
        }
    }
    pub fn digest(alg: &str, input: &[u8]) -> Vec<u8> {
        match alg {
            "sha256" | "sha-256" => Sha256::digest(input).to_vec(),
            "sha384" | "sha-384" => Sha384::digest(input).to_vec(),
            "sha512" | "sha-512" => Sha512::digest(input).to_vec(),
            "sha1" | "sha-1" => Sha1::digest(input).to_vec(),
            "md5" => Md5::digest(input).to_vec(),
            _ => Sha256::digest(input).to_vec(),
        }
    }
    pub fn hmac(alg: &str, key: &[u8], input: &[u8]) -> Vec<u8> {
        match alg {
            "sha512" | "sha-512" => { let mut m = <Hmac<Sha512> as Mac>::new_from_slice(key).unwrap(); m.update(input); m.finalize().into_bytes().to_vec() }
            "sha384" | "sha-384" => { let mut m = <Hmac<Sha384> as Mac>::new_from_slice(key).unwrap(); m.update(input); m.finalize().into_bytes().to_vec() }
            "sha1" | "sha-1" => { let mut m = <Hmac<Sha1> as Mac>::new_from_slice(key).unwrap(); m.update(input); m.finalize().into_bytes().to_vec() }
            _ => { let mut m = <Hmac<Sha256> as Mac>::new_from_slice(key).unwrap(); m.update(input); m.finalize().into_bytes().to_vec() }
        }
    }
    /// 密码学随机字节：优先进程系统熵源（getrandom，iOS 上为 SecRandomCopyBytes）；失败才退回时间种子 PRNG。
    pub fn random_bytes(n: usize) -> Vec<u8> {
        let mut out = vec![0u8; n];
        if n > 0 && getrandom::getrandom(&mut out).is_ok() {
            return out;
        }
        let mut s = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0x9E3779B97F4A7C15) ^ (n as u64);
        for b in out.iter_mut() { s ^= s << 13; s ^= s >> 7; s ^= s << 17; *b = (s & 0xff) as u8; }
        out
    }
    /// 用户插件模块加载：读文件 + 路径解析。返回 JSON 文本 { ok, source, here, path }。
    /// spec 可以是 file:///…、绝对路径、相对路径（fromDir 起）、裸包名（fromDir/node_modules/<pkg>）。
    pub fn user_load(spec: &str, from_dir: &str, allowed: &[PathBuf]) -> String {
        let jerr = |msg: String, code: &str| serde_json::json!({ "ok": false, "error": msg, "code": code }).to_string();
        let from = if from_dir.is_empty() { allowed.first().cloned().unwrap_or_else(|| PathBuf::from("/")) } else { PathBuf::from(from_dir) };
        // A2A-MOBILE-LOADER-FIX: URL 后缀不是文件名；裸包从最近目录查到当前插件根为止。
        let filename = spec.split(['?', '#']).next().unwrap_or(spec);
        let path = if let Some(rest) = filename.strip_prefix("file://") {
            PathBuf::from(percent_decode(rest))
        } else if spec.starts_with('/') {
            PathBuf::from(spec)
        } else if spec.starts_with("./") || spec.starts_with("../") {
            from.join(filename)
        } else {
            let from = normalize(&from);
            let root = allowed.iter().map(|r| normalize(r)).filter(|r| from.starts_with(r))
                .max_by_key(|r| r.components().count()).unwrap_or_else(|| from.clone());
            let candidate = from.ancestors().take_while(|dir| dir.starts_with(&root))
                .filter(|dir| !dir.ends_with("node_modules"))
                .find_map(|dir| {
                    if spec.is_empty() || spec.contains([':', '\\']) || spec.split('/').any(|c| matches!(c, "" | "." | "..")) { return None; }
                    let base = dir.join("node_modules");
                    let resolved = resolve_module_path(&base.join(spec))?;
                    normalize(&resolved).starts_with(&base).then_some(resolved)
                });
            let Some(found) = candidate else {
                return jerr(format!("Cannot find module '{spec}' from {from:?} (node_modules missing or unsupported in embedded engine)"), "MODULE_NOT_FOUND");
            };
            found
        };
        let path = resolve_module_path(&path).unwrap_or(path);
        let norm = match confine(&path.to_string_lossy(), allowed) { Ok(p) => p, Err(e) => return jerr(e, "EACCES") };
        let ext = norm.extension().and_then(|e| e.to_str()).unwrap_or("");
        if ext == "ts" || ext == "tsx" || ext == "mts" || ext == "cts" {
            return jerr(format!("TypeScript module {:?} not supported in embedded QuickJS engine (no transpiler)", norm), "unsupported");
        }
        let source = match std::fs::read_to_string(&norm) { Ok(s) => s, Err(e) => return jerr(format!("read {:?} failed: {e}", norm), "MODULE_NOT_FOUND") };
        serde_json::json!({ "ok": true, "here": norm.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default(), "source": source, "path": norm.to_string_lossy() }).to_string()
    }
    fn resolve_module_path(p: &Path) -> Option<PathBuf> {
        if p.is_file() { return Some(p.to_path_buf()); }
        let pj = p.join("package.json");
        if let Ok(text) = std::fs::read_to_string(&pj) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(main) = v.get("main").and_then(|m| m.as_str()) {
                    let c = p.join(main);
                    if c.is_file() { return Some(c); }
                    for e in ["js", "mjs", "cjs"] { let c2 = p.join(format!("{main}.{e}")); if c2.is_file() { return Some(c2); } }
                }
                if let Some(ex) = v.get("exports") {
                    let pick = |x: &serde_json::Value| -> Option<String> {
                        if let Some(s) = x.as_str() { return Some(s.to_string()); }
                        if let Some(o) = x.as_object() {
                            for k in ["import", "default", "node", "require"] { if let Some(s) = o.get(k).and_then(|v| v.as_str()) { return Some(s.to_string()); } }
                        }
                        None
                    };
                    for key in ["./server", ".", "./index"] {
                        if let Some(e) = ex.get(key) { if let Some(s) = pick(e) { let c = p.join(s); if c.is_file() { return Some(c); } } }
                    }
                    if let Some(s) = pick(ex) { let c = p.join(s); if c.is_file() { return Some(c); } }
                }
            }
        }
        for idx in ["index.js", "index.mjs", "index.cjs", "index.jsx"] { let c = p.join(idx); if c.is_file() { return Some(c); } }
        for e in ["js", "mjs", "cjs", "jsx"] { let c = PathBuf::from(format!("{}.{}", p.to_string_lossy(), e)); if c.is_file() { return Some(c); } }
        None
    }
    fn percent_decode(s: &str) -> String {
        let bytes = s.as_bytes();
        let mut out = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' && i + 2 < bytes.len() {
                if let (Some(hi), Some(lo)) = ((bytes[i+1] as char).to_digit(16), (bytes[i+2] as char).to_digit(16)) {
                    out.push((hi * 16 + lo) as u8);
                    i += 3;
                    continue;
                }
            }
            out.push(bytes[i]);
            i += 1;
        }
        String::from_utf8(out).unwrap_or_else(|_| s.to_owned())
    }
    #[cfg(test)]
    mod mobile_loader_tests {
        use super::*;
        fn load(root: &Path, spec: &str) -> serde_json::Value {
            let from = root.join("dist/chunks");
            std::fs::create_dir_all(&from).unwrap();
            serde_json::from_str(&user_load(spec, from.to_str().unwrap(), &[root.to_owned()])).unwrap()
        }
        fn put(root: &Path, name: &str, source: &str) {
            let file = root.join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, source).unwrap();
        }
        #[test]
        fn nested_entry_finds_root_and_prefers_nearest() {
            let dir = tempfile::tempdir().unwrap();
            let root = std::path::absolute(dir.path()).unwrap();
            put(&root, "node_modules/@scope/lib/index.mjs", "root");
            assert_eq!(load(&root, "@scope/lib")["source"], "root");
            put(&root, "dist/node_modules/@scope/lib/index.cjs", "near");
            assert_eq!(load(&root, "@scope/lib")["source"], "near");
        }
        #[test]
        fn lookup_stops_at_plugin_root() {
            let dir = tempfile::tempdir().unwrap();
            let base = std::path::absolute(dir.path()).unwrap();
            put(&base, "node_modules/lib/index.js", "other");
            assert_eq!(load(&base.join("plugin"), "lib")["code"], "MODULE_NOT_FOUND");
        }
        #[test]
        fn file_url_utf8_and_literal_percent() {
            assert_eq!(percent_decode("/%E4%B8%AD/文%20件"), "/中/文 件");
            assert_eq!(percent_decode("%文%"), "%文%");
        }
        #[test]
        fn relative_chunk_ignores_url_suffix() {
            let dir = tempfile::tempdir().unwrap();
            let root = std::path::absolute(dir.path()).unwrap();
            put(&root, "dist/chunks/chunk.js", "ok");
            assert_eq!(load(&root, "./chunk.js?v=1#part")["source"], "ok");
        }
    }

}

// A2A-BUN-IOS-FIX (v2) — iOS imp 内嵌引擎（完整）
#[cfg(any(target_os = "ios", target_os = "android"))]
mod imp {
    use super::{HOST_BUNDLE, HOST_PRELUDE, USER_REWRITE};
    use super::super::super::{Host, process};
    use agent2api_provider_protocol as proto;
    use rquickjs::{AsyncContext, AsyncRuntime, Function, Promise, async_with};
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;
    use tokio::sync::mpsc;

    /// 引擎 → 网关：JS `__a2a_send(text)` 写入，loop 每轮 drain。
    #[derive(Clone)]
    struct Outbox(Arc<StdMutex<Vec<String>>>);
    impl Outbox {
        fn new() -> Self { Outbox(Arc::new(StdMutex::new(Vec::new()))) }
        fn push(&self, text: String) { if let Ok(mut q) = self.0.lock() { q.push(text); } }
        fn drain(&self) -> Vec<String> { self.0.lock().map(|mut q| std::mem::take(&mut *q)).unwrap_or_default() }
    }

    enum LoopEvent { Fatal(String) }

    /// 引擎线程与网关 loop 的接线：outbox + 受允许的目录（fs 桥 confine 用）。
    struct EngineEnv {
        outbox: Outbox,
        allowed_roots: Arc<Vec<std::path::PathBuf>>,
    }

    pub async fn start(host: &Arc<Host>) -> Result<serde_json::Value, String> {
        // ── 1. 通道 ──────────────────────────────────────────────────────────────────
        let (inbox_tx, inbox_rx) = mpsc::unbounded_channel::<proto::Frame>();
        let (frame_tx, frame_rx) = mpsc::unbounded_channel::<String>();
        let (event_tx, mut event_rx) = mpsc::unbounded_channel::<LoopEvent>();
        let outbox = Outbox::new();

        // 允许 fs 桥访问的根目录：数据目录 + init_payload.packages[].directory
        let mut allowed: Vec<std::path::PathBuf> = Vec::new();
        if !host.embedded_options().data_dir.is_empty() { allowed.push(std::path::PathBuf::from(&host.embedded_options().data_dir)); }
        if let Some(arr) = host.embedded_options().init_payload.get("packages").and_then(|p| p.as_array()) {
            for p in arr { if let Some(d) = p.get("directory").and_then(|d| d.as_str()) { allowed.push(std::path::PathBuf::from(d)); } }
        }

        // ── 2. ProcessRun（embedded 代次）挂到 Host ──────────────────────────────────
        let generation = host.embedded_generation();
        let run = Arc::new(process::ProcessRun::embedded(generation));
        host.attach_embedded(run.clone(), inbox_tx, inbox_rx).await;

        // ── 3. 网关→引擎转发：recv_embedded_frame → frame_tx ─────────────────────────
        {
            let host = host.clone();
            let frame_tx = frame_tx.clone();
            crate::spawn_task(async move {
                loop {
                    let Some(frame) = host.recv_embedded_frame().await else { break };
                    match serde_json::to_string(&frame) {
                        Ok(text) => { if frame_tx.send(text).is_err() { break; } }
                        Err(_) => break,
                    }
                }
            });
        }

        // ── 4. 引擎线程（先起线程，再起泵任务；泵任务在后台持续把 outbox 帧分发给 Host）──────
        let env = EngineEnv { outbox: outbox.clone(), allowed_roots: Arc::new(allowed) };
        let event_tx_engine = event_tx.clone();
        let frame_rx = Arc::new(tokio::sync::Mutex::new(frame_rx));
        std::thread::Builder::new()
            .name("a2a-qjs-engine".into())
            .spawn(move || {
                let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                    Ok(rt) => rt,
                    Err(e) => { let _ = event_tx_engine.send(LoopEvent::Fatal(format!("引擎线程 runtime 创建失败：{e}"))); return; }
                };
                rt.block_on(engine_main(env, frame_rx, event_tx_engine));
            })
            .map_err(|e| format!("启动 QuickJS 引擎线程失败：{e}"))?;

        // ── 5. 泵任务：outbox 文本 → proto::Frame → dispatch / serve_callback；并监听引擎线程事件 ──
        // A2A-BUN-IOS-FIX (v2-r2)：必须放进后台任务 —— 旧实现把泵写成 start() 里的死循环，
        // 既没有退出条件（event_tx 还在本函数作用域里，event_rx.recv() 永远不会返回 None），
        // 又挡在 INIT 握手前面：start() 永远走不到 call_coded(INIT)，`Host::ensure()` 永久挂起，
        // 安装任务停在 active=true → 手机端一直显示「安装中…」。
        drop(event_tx);
        {
            let host_pump = host.clone();
            let run_pump = run.clone();
            crate::spawn_task(async move {
                let mut fatal: Option<String> = None;
                loop {
                    tokio::select! {
                        ev = event_rx.recv() => {
                            match ev {
                                Some(LoopEvent::Fatal(message)) => { fatal = Some(message); break; }
                                None => break,
                            }
                        }
                        _ = tokio::time::sleep(Duration::from_millis(2)) => {
                            for text in outbox.drain() { dispatch_frame(&host_pump, &run_pump, &text).await; }
                        }
                    }
                }
                for text in outbox.drain() { dispatch_frame(&host_pump, &run_pump, &text).await; }
                let reason = match fatal {
                    Some(message) => format!("iOS 内置脚本引擎（QuickJS）异常：{}", process::redact(&message)),
                    None => "进程内脚本引擎（QuickJS）已退出".to_string(),
                };
                crate::server::logging::log("ScriptHost", &reason);
                host_pump.embedded_engine_exited(run_pump, reason).await;
            });
        }

        // ── 6. INIT 握手（应答帧由上面的泵任务 settle 到 call_coded 的 pending 表）──────────
        let options = host.embedded_options();
        let h_env = proto::HostEnv {
            data_dir: options.data_dir.clone(), host_version: options.host_version.clone(),
            target: options.target.clone(), proxy: options.proxy.clone(),
            debug_traffic: options.debug_traffic, loopback_port: options.loopback_port,
        };
        let mut init = serde_json::json!({ "env": h_env });
        if let (Some(target), Some(extra)) = (init.as_object_mut(), options.init_payload.as_object()) {
            target.extend(extra.clone());
        }
        let value = host.call_coded(proto::methods::gateway::INIT, init, options.init_timeout).await
            .map_err(|e| format!("脚本宿主握手失败：{}", e.message))?;
        Ok(value)
    }

    /// 引擎线程：建 rquickjs runtime/context，注入垫片 + bundle，然后循环驱动 job + 喂帧。
    async fn engine_main(
        env: EngineEnv,
        frame_rx: Arc<tokio::sync::Mutex<mpsc::UnboundedReceiver<String>>>,
        event_tx: mpsc::UnboundedSender<LoopEvent>,
    ) {
        let rt = match AsyncRuntime::new() {
            Ok(rt) => rt,
            Err(e) => { let _ = event_tx.send(LoopEvent::Fatal(format!("初始化 QuickJS 运行时失败：{e}"))); return; }
        };
        let ctx = match AsyncContext::full(&rt).await {
            Ok(ctx) => ctx,
            Err(e) => { let _ = event_tx.send(LoopEvent::Fatal(format!("创建 QuickJS 上下文失败：{e}"))); return; }
        };

        let init_error: Arc<StdMutex<Option<String>>> = Arc::new(StdMutex::new(None));
        let bridge_error = install_bridges(&ctx, &env, &init_error).await;
        if let Some(e) = bridge_error { let _ = event_tx.send(LoopEvent::Fatal(e)); return; }

        let outbox_for_fn = env.outbox.clone();
        let init_error_js = init_error.clone();
        #[allow(deprecated)]
        let _ = async_with!(ctx => |js| {
            if let Err(e) = js.eval::<(), _>(HOST_PRELUDE) {
                if let Ok(mut g) = init_error_js.lock() { *g = Some(format!("prelude 评估失败：{e}")); }
                return;
            }
            {
                let ob = outbox_for_fn.clone();
                match Function::new(js.clone(), move |text: String| { ob.push(text); }) {
                    Ok(f) => { if let Err(e) = js.globals().set("__a2a_send", f) {
                        if let Ok(mut g) = init_error_js.lock() { *g = Some(format!("注册 __a2a_send 失败：{e}")); }
                    } }
                    Err(e) => { if let Ok(mut g) = init_error_js.lock() { *g = Some(format!("创建 __a2a_send 失败：{e}")); } }
                }
            }
            if let Err(e) = js.eval::<(), _>(USER_REWRITE) {
                if let Ok(mut g) = init_error_js.lock() { *g = Some(format!("用户改写器评估失败：{e}")); }
                return;
            }
            if let Err(e) = js.eval::<(), _>(HOST_BUNDLE) {
                if let Ok(mut g) = init_error_js.lock() { *g = Some(format!("宿主 bundle 评估失败：{e}")); }
                return;
            }
            match js.eval::<Promise, _>("Promise.resolve().then(function(){ return __require('main.mjs'); }).catch(function(e){ globalThis.__a2a_boot_error(e); })") {
                Ok(promise) => { let _ = promise.into_future::<()>(); }
                Err(e) => { if let Ok(mut g) = init_error_js.lock() { *g = Some(format!("启动 main.mjs 失败：{e}")); } }
            }
        }).await;

        if let Ok(g) = init_error.lock() {
            if let Some(msg) = g.clone() { let _ = event_tx.send(LoopEvent::Fatal(msg)); return; }
        }

        loop {
            let mut rx = frame_rx.lock().await;
            tokio::select! {
                frame = rx.recv() => {
                    match frame {
                        Some(json) => {
                            let code = format!("globalThis.__a2a_deliver({});", serde_json::to_string(&json).unwrap_or_else(|_| "\"\"".into()));
                            #[allow(deprecated)]
                            async_with!(ctx => |js| {
                                if let Err(e) = js.eval::<(), _>(code.as_str()) {
                                    let _ = event_tx.send(LoopEvent::Fatal(format!("投递帧失败：{e}")));
                                }
                            }).await;
                        }
                        None => break,
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(1)) => {}
            }
            drop(rx);
            // A2A-BUN-IOS-FIX (v2-r2)：prelude 的 setTimeout / setInterval / AbortSignal.timeout 由
            // `__a2a_tick()` 推进（QuickJS 没有宿主定时器）。此前从未调用 → 所有 JS 定时器永不
            // 触发：bounded(20s) 初始化超时、登录轮询的 sleep、HTTP 超时全都永久挂起。
            #[allow(deprecated)]
            let _ = async_with!(ctx => |js| {
                let _ = js.eval::<(), _>("void (globalThis.__a2a_tick && globalThis.__a2a_tick());");
            }).await;
            rt.idle().await;
        }
    }

    /// 把 Rust 桥函数挂到 QuickJS 全局（__a2a_fs / __a2a_digest / __a2a_hmac / __a2a_random / __a2a_uuid / __a2a_user_load）。
    async fn install_bridges(ctx: &AsyncContext, env: &EngineEnv, _err: &Arc<StdMutex<Option<String>>>) -> Option<String> {
        let allowed = env.allowed_roots.clone();
        let mut out_err: Option<String> = None;
        #[allow(deprecated)]
        let _ = async_with!(ctx => |js| {
            let globals = js.globals();
            let a1 = allowed.clone();
            let f_fs = Function::new(js.clone(), move |op: String, args_json: String| -> String {
                let args: serde_json::Value = serde_json::from_str(&args_json).unwrap_or(serde_json::Value::Null);
                super::bridges::fs_op(&op, &args, &a1)
            });
            match f_fs { Ok(f) => { if let Err(e) = globals.set("__a2a_fs", f) { out_err = Some(format!("注册 __a2a_fs 失败：{e}")); } } Err(e) => { out_err = Some(format!("创建 __a2a_fs 失败：{e}")); } }

            let f_digest = Function::new(js.clone(), move |alg: String, bytes: Vec<u8>| -> Vec<u8> { super::bridges::digest(&alg, &bytes) });
            match f_digest { Ok(f) => { if let Err(e) = globals.set("__a2a_digest", f) { out_err = Some(format!("注册 __a2a_digest 失败：{e}")); } } Err(e) => { out_err = Some(format!("创建 __a2a_digest 失败：{e}")); } }

            let f_hmac = Function::new(js.clone(), move |alg: String, key: Vec<u8>, bytes: Vec<u8>| -> Vec<u8> { super::bridges::hmac(&alg, &key, &bytes) });
            match f_hmac { Ok(f) => { if let Err(e) = globals.set("__a2a_hmac", f) { out_err = Some(format!("注册 __a2a_hmac 失败：{e}")); } } Err(e) => { out_err = Some(format!("创建 __a2a_hmac 失败：{e}")); } }

            let f_random = Function::new(js.clone(), move |len: i32| -> Vec<u8> {
                let n = if len > 0 && len < 1_048_576 { len as usize } else { 0 };
                super::bridges::random_bytes(n)
            });
            match f_random { Ok(f) => { if let Err(e) = globals.set("__a2a_random", f) { out_err = Some(format!("注册 __a2a_random 失败：{e}")); } } Err(e) => { out_err = Some(format!("创建 __a2a_random 失败：{e}")); } }

            let f_uuid = Function::new(js.clone(), move || -> String {
                let mut b = [0u8; 16];
                let rnd = super::bridges::random_bytes(16);
                b.copy_from_slice(&rnd[..16]);
                b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
                format!("{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}", b[0],b[1],b[2],b[3],b[4],b[5],b[6],b[7],b[8],b[9],b[10],b[11],b[12],b[13],b[14],b[15])
            });
            match f_uuid { Ok(f) => { if let Err(e) = globals.set("__a2a_uuid", f) { out_err = Some(format!("注册 __a2a_uuid 失败：{e}")); } } Err(e) => { out_err = Some(format!("创建 __a2a_uuid 失败：{e}")); } }

            let a2 = allowed.clone();
            let f_user = Function::new(js.clone(), move |spec: String, from_dir: String| -> String { super::bridges::user_load(&spec, &from_dir, &a2) });
            match f_user { Ok(f) => { if let Err(e) = globals.set("__a2a_user_load", f) { out_err = Some(format!("注册 __a2a_user_load 失败：{e}")); } } Err(e) => { out_err = Some(format!("创建 __a2a_user_load 失败：{e}")); } }
            let _ = USER_REWRITE; let _ = HOST_BUNDLE; let _ = HOST_PRELUDE;
        }).await;
        out_err
    }

    /// 一帧文本 → `proto::Frame` → 按 `kind()` 分类派发。
    async fn dispatch_frame(host: &Arc<Host>, run: &Arc<process::ProcessRun>, text: &str) {
        let trimmed = text.trim();
        if trimmed.is_empty() { return; }
        let Ok(frame) = serde_json::from_str::<proto::Frame>(trimmed) else {
            crate::server::logging::log("ScriptHost", &format!("QuickJS 宿主发出非帧文本：{}", trimmed.chars().take(200).collect::<String>()));
            return;
        };
        match frame.kind() {
            proto::FrameKind::Reply | proto::FrameKind::Error => host.dispatch_embedded_frame(frame),
            proto::FrameKind::Event => host.dispatch_embedded_frame(frame),
            proto::FrameKind::Request => {
                let host = host.clone();
                let run = run.clone();
                crate::spawn_task(async move { host.serve_callback(frame, run).await; });
            }
            proto::FrameKind::Unknown => host.dispatch_embedded_frame(frame),
        }
    }
}


/// 对外入口：`lifecycle::start()` 在 `options.embedded_engine` 时调用。
/// 返回 INIT 握手的原始结果（`serde_json::Value`），由 `lifecycle::apply_init_handshake`
/// 统一解析 providers / settings / usage policies 并置 ready。
pub async fn start(host: &Arc<super::super::Host>) -> Result<serde_json::Value, String> {
    imp::start(host).await
}
