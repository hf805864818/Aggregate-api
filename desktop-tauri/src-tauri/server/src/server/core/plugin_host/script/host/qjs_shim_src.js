// A2A-BUN-IOS-FIX：iOS 本机内嵌网关（aarch64-apple-ios staticlib）没有 Bun 可执行文件可下载，
// 脚本宿主改由进程内 QuickJS-NG（rquickjs；同一个 crate 已在任务插件沙箱里跑）执行。
//
// 这个模块是 `host_qjs.rs` 的最小「进程内引擎适配层」：
//   · 把 Bun 子进程版的 `host/*.mjs` 宿主入口、wire、fetch 桥逐个换成 QuickJS 可加载的形式
//     （rquickjs 的 `ctx.eval` 不认 `import`/`export`；`load*Module` 把每个模块包成工厂函数注入
//     到一张注册表里，模块之间的 `import` 走同一张表）；
//   · 宿主 ↔ 网关的帧走 `__a2a_send(frameJson)` / `__a2a_take()` 两个同步宿主函数
//     （由 Rust 侧注入），不再经 `process.stdin/stdout` 管道；
//   · 具体引擎循环（AsyncRuntime、INIT 握手、pending/streams 投递）见 `host_qjs.rs`。
//
// 本文件不进入 `script_files()`（那是给 Bun 子进程用的受校验清单），只在编译期
// `include_str!` 进 Rust 侧。

export const QJS_BOOTSTRAP = `
(() => {
  // ── 统一模块注册表：每个模块一个工厂，第一次被 require 时实例化并缓存 ──
  const __modules = {}
  const __cache = {}
  function __define(name, factory) { __modules[name] = factory }
  function __require(name) {
    if (__cache[name]) return __cache[name]
    if (!__modules[name]) throw new Error("module not found: " + name)
    const module = { exports: {} }
    __cache[name] = module.exports
    __modules[name](module, module.exports, __require)
    __cache[name] = module.exports
    return module.exports
  }
  globalThis.__require = __require
  globalThis.__define = __define
})()
`

// 一个最小 wire：与 `host/wire.mjs` 的对外契约（send / rpc / makeCall / forgetCall / chunk /
// cancel / cancelAll / listen）同名同义，但帧不經 stdin/stdout，而是调用 Rust 注入的
// `__a2a_send(frameJson)`，接收由 Rust 读循环逐个 `__a2a_deliver(frameJson)` 喂进来。
export const QJS_WIRE = `
const MAX_CHUNK = 64 * 1024
const WINDOW = 512 * 1024
const OVERHEAD = 2048
const pending = new Map()
const calls = new Map()
let next = 1
export function send(frame) {
  try { globalThis.__a2a_send(JSON.stringify(frame)) } catch (error) { return Promise.reject(error) }
  return Promise.resolve()
}
export function rpc(method, params) {
  if (pending.size >= 512) return Promise.reject(new Error("Too many host callbacks"))
  const id = next++
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    send({ id, method, params }).catch(error => { pending.delete(id); reject(error) })
  })
}
export function makeCall(id, control = false) {
  if (calls.size >= (control ? 160 : 128)) throw Object.assign(new Error("Too many plugin requests"), { code: "local_precondition" })
  const controller = new AbortController()
  const call = { id, controller, signal: controller.signal, credit: WINDOW, waiters: [], resources: new Set(), sockets: new Set() }
  calls.set(id, call)
  return call
}
export function forgetCall(id) {
  const call = calls.get(id)
  if (!call) return
  calls.delete(id)
  for (const resume of call.waiters.splice(0)) resume()
}
export async function chunk(call, bytes) {
  for (let start = 0; start < bytes.byteLength; start += MAX_CHUNK) {
    const part = bytes.subarray(start, start + MAX_CHUNK)
    const cost = part.byteLength + OVERHEAD
    while (call.credit < cost && !call.signal.aborted) await new Promise(resolve => call.waiters.push(resolve))
    call.signal.throwIfAborted()
    call.credit -= cost
    await send({ id: call.id, event: "chunk", data: Buffer.from(part).toString("base64") })
  }
}
export function cancel(id) {
  const call = calls.get(id)
  if (!call) return
  call.controller.abort(new DOMException("Request cancelled", "AbortError"))
  for (const resume of call.waiters.splice(0)) resume()
}
export function cancelAll() { for (const id of calls.keys()) cancel(id) }
export function deliver(json) {
  const frame = JSON.parse(json)
  if (!frame.method) {
    const callback = pending.get(frame.id)
    if (!callback) return
    pending.delete(frame.id)
    if (frame.error) callback.reject(Object.assign(new Error(frame.error.message), { code: frame.error.code }))
    else callback.resolve(frame.result)
    return
  }
  if (frame.method === "credit") {
    const call = calls.get(frame.params?.id)
    if (call && Number.isSafeInteger(frame.params.n) && frame.params.n > 0) {
      call.credit = Math.min(WINDOW, call.credit + frame.params.n)
      for (const resume of call.waiters.splice(0)) resume()
    }
    return
  }
  if (frame.method === "abort") {
    cancel(frame.params?.id)
    send({ id: frame.id, result: null })
    return
  }
  void globalThis.__a2a_handler(frame).catch(() => {})
}
globalThis.__a2a_deliver = (json) => { try { deliver(json) } catch {} }
`

// Rust 在 INIT 之后调用：把宿主处理函数挂上（main.mjs 的 listen 被替换成这一步）。
export const QJS_MAIN_SHIM = `
export async function listen(handler) {
  globalThis.__a2a_handler = handler
  globalThis.__a2a_ready && globalThis.__a2a_ready()
  await new Promise(() => {})
}
`

// ── 进程内引擎的 node: 内置模块桩 ─────────────────────────────────────────────
// host/*.mjs 用到的 node: 模块在 QuickJS 里没有，这里给最小等价物：
//   node:fs / node:fs/promises → 由 Rust 侧 `__a2a_fs_*` 同步函数提供（读限定在插件目录）；
//   node:path / node:url / node:crypto / node:os / node:events / node:async_hooks /
//   node:stream / node:net / node:tls / node:http2 / node:child_process。
// 分工：越到 Rust 的（fs）走 `__a2a_*`；纯 JavaSo 逻辑直接实现。
export const QJS_NODE_SHIMS = `
const __node = {}
__node["node:path"] = \`
const sep = '/'
const join = (...parts) => parts.filter(Boolean).join('/').replace(/\\\\/g, '/').replace(/\\\\/+/, '/')
const resolve = (...parts) => join(...parts)
const relative = (from, to) => to
const isAbsolute = (p) => String(p).charAt(0) === '/'
export default { sep, join, resolve, relative, isAbsolute }
export { sep, join, resolve, relative, isAbsolute }
\`
__node["node:url"] = \`
export function pathToFileURL(p) { return new URL("file://" + p) }
export function fileURLToPath(u) { return String(u).replace(/^file:\\\\/\\\\//, "/") }
\`
__node["node:os"] = \`
export function platform() { return "ios" }
export function tmpdir() { return globalThis.__a2a_tmpdir ? globalThis.__a2a_tmpdir() : "/tmp" }
export function homedir() { return "/" }
export const EOL = "\\n"
export default { platform, tmpdir, homedir, EOL }
\`
__node["node:events"] = \`
export function once(emitter, name) {
  return new Promise(resolve => {
    const on = (...args) => { emitter.removeListener?.(name, on); resolve(args) }
    emitter.on?.(name, on)
  })
}
export default { once }
\`
__node["node:async_hooks"] = \`
export class AsyncLocalStorage {
  constructor() { this._stack = [] }
  getStore() { return this._stack.length ? this._stack[this._stack.length - 1] : undefined }
  run(store, fn) { this._stack.push(store); try { return fn() } finally { this._stack.pop() } }
  enterWith(store) { this._stack.push(store) }
  disable() { this._stack.length = 0 }
}
\`
__node["node:crypto"] = \`
export function randomUUID() { return globalThis.__a2a_uuid() }
export function randomBytes(n) {
  const out = new Uint8Array(n)
  for (let i = 0; i < n; i += 65536) globalThis.__a2a_random(out, i, Math.min(n, i + 65536))
  return out
}
export function createHash(alg) {
  let chunks = []
  return {
    update(data) { chunks.push(typeof data === "string" ? data : Buffer.from(data).toString("utf8")); return this },
    digest(enc) { const out = globalThis.__a2a_hash(alg, chunks.join(""), enc || "hex"); chunks = []; return out },
  }
}
export function createHmac(alg, key) {
  let chunks = []
  return {
    update(data) { chunks.push(typeof data === "string" ? data : Buffer.from(data).toString("utf8")); return this },
    digest(enc) { const out = globalThis.__a2a_hmac(alg, key, chunks.join(""), enc || "hex"); chunks = []; return out },
  }
}
export default { randomUUID, randomBytes, createHash, createHmac }
\`
__node["node:fs/promises"] = \`
export async function readFile(p, enc) { return globalThis.__a2a_readfile(String(p), enc || "buffer") }
export async function writeFile(p, data, enc) { return globalThis.__a2a_writefile(String(p), data, enc || "utf8") }
export async function stat(p) { const s = globalThis.__a2a_stat(String(p)); const o = { isFile: () => s.file, isDirectory: () => s.dir, isSymbolicLink: () => false, size: s.size, mtimeMs: s.mtimeMs }; return o }
export async function mkdir(p, o) { globalThis.__a2a_mkdir(String(p), o?.recursive === true) }
export async function realpath(p) { return String(p) }
export async function access(p) { globalThis.__a2a_stat(String(p)) }
export async function readdir(p) { return globalThis.__a2a_readdir(String(p)) }
export async function unlink(p) { globalThis.__a2a_unlink(String(p)) }
export async function rename(a, b) { globalThis.__a2a_rename(String(a), String(b)) }
export async function rm(p, o) { globalThis.__a2a_rm(String(p), o?.recursive === true) }
export default { readFile, writeFile, stat, mkdir, realpath, access, readdir, unlink, rename, rm }
\`
__node["node:fs"] = \`
export function readFileSync(p, enc) { return globalThis.__a2a_readfile(String(p), enc || "buffer") }
export function writeFileSync(p, data, enc) { return globalThis.__a2a_writefile(String(p), data, enc || "utf8") }
export function existsSync(p) { try { globalThis.__a2a_stat(String(p)); return true } catch { return false } }
export function statSync(p) { const s = globalThis.__a2a_stat(String(p)); return { isFile: () => s.file, isDirectory: () => s.dir, size: s.size, mtimeMs: s.mtimeMs } }
export function mkdirSync(p, o) { globalThis.__a2a_mkdir(String(p), o?.recursive === true) }
export function readdirSync(p) { return globalThis.__a2a_readdir(String(p)) }
export function unlinkSync(p) { globalThis.__a2a_unlink(String(p)) }
export function rmSync(p, o) { globalThis.__a2a_rm(String(p), o?.recursive === true) }
export const constants = {}
export default { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, readdirSync, unlinkSync, rmSync, constants }
\`
__node["node:stream"] = \`
export class Duplex {}
export class Readable {}
export class Writable {}
export default { Duplex, Readable, Writable }
\`
__node["node:net"] = \`
export const Socket = class {}
export function isIP() { return 0 }
export default { Socket, isIP }
\`
__node["node:tls"] = \`
export default {}
\`
__node["node:http2"] = \`
export const constants = {}
export function connect() { throw new Error("iOS 内置脚本引擎不支持 HTTP/2 直连（请使用 fetch）") }
export default { constants, connect }
\`
__node["node:child_process"] = \`
export class ChildProcess { spawn() { throw new Error("iOS 内置脚本引擎不允许启动子进程") } }
export default { ChildProcess }
\`
export const NODE_SHIMS = __node
`

// 全局垫片：QuickJS 里没有的浏览器/Bun 全局，按 host/*.mjs 实际用到的补最少一份。
export const QJS_GLOBALS = `
(() => {
  // ── Buffer（host 用 Buffer.from/base64/concat/byteLength/isView，subarray）──
  class BufferE extends Uint8Array {
    static from(value, enc) {
      if (typeof value === "string") return new BufferE(globalThis.__a2a_b64decode(value, enc || "utf8"))
      if (value instanceof ArrayBuffer) return new BufferE(value)
      if (ArrayBuffer.isView(value)) return new BufferE(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
      if (Array.isArray(value)) return new BufferE(value)
      return new BufferE(0)
    }
    static alloc(n) { return new BufferE(n) }
    static concat(list) {
      let len = 0; for (const b of list) len += b.byteLength
      const out = new BufferE(len); let off = 0
      for (const b of list) { out.set(b, off); off += b.byteLength }
      return out
    }
    static byteLength(s, enc) { return globalThis.__a2a_byteLength(String(s), enc || "utf8") }
    static isView(v) { return ArrayBuffer.isView(v) }
    toString(enc) { return globalThis.__a2a_b64encode(this, enc || "utf8") }
  }
  globalThis.Buffer = BufferE
  // ── console（宿主会重写；先给个空的，不让 main 初始化前 console.log 报错）──
  const noop = () => {}
  globalThis.console = { log: noop, info: noop, warn: noop, error: noop, debug: noop, trace: noop, assert: noop, time: noop, timeEnd: noop }
  // ── process：只有 host 正式用到的字段 ──
  globalThis.process = globalThis.process || {}
  process.env = process.env || {}
  process.argv = process.argv || []
  process.platform = "ios"
  process.version = process.version || "v0.0.0-qjs"
  process.versions = process.versions || {}
  process.pid = 1
  process.exitCode = 0
  process.exit = () => { throw new Error("process.exit not available in embedded engine") }
  process.nextTick = (fn, ...a) => Promise.resolve().then(() => fn(...a))
  process.hrtime = { bigint: () => BigInt(Date.now()) * 1000000n }
  process.memoryUsage = () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0 })
  process.cwd = () => globalThis.__a2a_cwd ? globalThis.__a2a_cwd() : "/"
  process.on = noop; process.once = noop; process.off = noop; process.emit = noop
  process.removeListener = noop; process.kill = () => { throw new Error("not available") }
  process.platform = "ios"
  // ── DOM 基础：AbortController/AbortSignal、URL、Headers、Response、Request、DOMException ──
  // QuickJS 标准库没有这些；宿主用它们的子集，这里给可用的最小实现。
  if (typeof globalThis.DOMException === "undefined") {
    globalThis.DOMException = class DOMException extends Error { constructor(m, n) { super(m); this.name = n || "Error" } }
  }
  if (typeof globalThis.AbortController === "undefined") {
    class AbortSignalE {
      constructor() { this.aborted = false; this.reason = undefined; this._l = new Set() }
      addEventListener(t, fn) { if (t === "abort") this._l.add(fn) }
      removeEventListener(t, fn) { if (t === "abort") this._l.delete(fn) }
      throwIfAborted() { if (this.aborted) throw this.reason ?? new Error("aborted") }
      static any(list) {
        const out = new AbortSignalE()
        for (const s of list) if (s) s.addEventListener("abort", () => { if (!out.aborted) { out.aborted = true; out.reason = s.reason; for (const fn of out._l) fn() } })
        return out
      }
    }
    globalThis.AbortSignal = AbortSignalE
    globalThis.AbortController = class { constructor() { this.signal = new AbortSignalE() } abort(r) { this.signal.aborted = true; this.signal.reason = r ?? new DOMException("Aborted", "AbortError"); for (const fn of this.signal._l) fn() } }
  }
  // structuredClone 走 JSON 往返（宿主只克隆普通对象/数组）
  if (typeof globalThis.structuredClone === "undefined") globalThis.structuredClone = (v) => JSON.parse(JSON.stringify(v))
  // URLSearchParams / URL
  if (typeof globalThis.URLSearchParams === "undefined") {
    class URLSearchParamsE {
      constructor(init) { this._p = []; if (typeof init === "string") { for (const part of init.replace(/^\\?/, "").split("&")) { if (!part) continue; const [k, v] = part.split("="); this._p.push([decodeURIComponent(k || ""), decodeURIComponent(v || "")]) } } }
      *[Symbol.iterator]() { yield* this._p }
      get(k) { const f = this._p.find(([kk]) => kk === k); return f ? f[1] : null }
      set(k, v) { const f = this._p.find(([kk]) => kk === k); if (f) f[1] = String(v); else this._p.push([k, String(v)]) }
      append(k, v) { this._p.push([k, String(v)]) }
      has(k) { return this._p.some(([kk]) => kk === k) }
      delete(k) { this._p = this._p.filter(([kk]) => kk !== k) }
      toString() { return this._p.map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&") }
    }
    globalThis.URLSearchParams = URLSearchParamsE
  }
  if (typeof globalThis.URL === "undefined") {
    globalThis.URL = class URLE {
      constructor(input, base) { let s = String(input); const u = globalThis.__a2a_parseurl(s, base ? String(base) : ""); Object.assign(this, u); this.searchParams = new URLSearchParams(u.search || "") }
      get href() { return this.__href }
      toString() { return this.href }
      static canParse(s) { try { new URLE(s); return true } catch { return false } }
    }
  }
  if (typeof globalThis.Headers === "undefined") {
    class HeadersE {
      constructor(init) { this._m = new Map(); if (init instanceof HeadersE) for (const [k, v] of init._m) this._m.set(k, v); else if (init && typeof init === "object") for (const [k, v] of Object.entries(init)) this._m.set(String(k).toLowerCase(), String(v)) }
      get(n) { const v = this._m.get(String(n).toLowerCase()); return v === undefined ? null : v }
      set(n, v) { this._m.set(String(n).toLowerCase(), String(v)) }
      append(n, v) { const k = String(n).toLowerCase(); this._m.set(k, this._m.has(k) ? this._m.get(k) + ", " + v : String(v)) }
      delete(n) { this._m.delete(String(n).toLowerCase()) }
      has(n) { return this._m.has(String(n).toLowerCase()) }
      forEach(fn) { for (const [k, v] of this._m) fn(v, k) }
      entries() { return this._m.entries() }
      keys() { return this._m.keys() }
      values() { return this._m.values() }
      [Symbol.iterator]() { return this._m.entries() }
    }
    globalThis.Headers = HeadersE
  }
  // Response / Request：体只有字符串/Uint8Array/ArrayBuffer/有 text()/json() 的对象。
  if (typeof globalThis.Response === "undefined") {
    function textOf(body) {
      if (body == null) return ""
      if (typeof body === "string") return body
      if (body instanceof Uint8Array) return Buffer.from(body).toString("utf8")
      if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body)).toString("utf8")
      return String(body)
    }
    globalThis.Response = class ResponseE {
      constructor(body, init = {}) { this._body = body; this.status = init.status ?? 200; this.headers = init.headers instanceof HeadersE ? init.headers : new HeadersE(init.headers || {}); this.ok = this.status >= 200 && this.status < 300 }
      async text() { return textOf(this._body) }
      async json() { return JSON.parse(textOf(this._body)) }
      async arrayBuffer() { const b = textOf(this._body); return globalThis.__a2a_utf8encode(b).buffer }
      async bodyText() { return textOf(this._body) }
      clone() { return new ResponseE(this._body, { status: this.status, headers: this.headers }) }
    }
    globalThis.Request = class RequestE {
      constructor(input, init = {}) { this.url = String(input); this.method = init.method ?? "GET"; this.headers = init.headers instanceof HeadersE ? init.headers : new HeadersE(init.headers || {}); this._body = init.body; this.signal = init.signal; this._t = new textEncoder() }
      async arrayBuffer() { const b = this._body == null ? "" : typeof this._body === "string" ? this._body : String(this._body); return globalThis.__a2a_utf8encode(b).buffer }
      clone() { const r = new RequestE(this.url, { method: this.method, headers: this.headers, body: this._body }); r._t = this._t; return r }
    }
  }
  class textEncoder { encode(s) { return globalThis.__a2a_utf8encode(String(s)) } }
  class textDecoder { decode(b) { return globalThis.__a2a_utf8decode(b) } }
  if (typeof globalThis.TextEncoder === "undefined") globalThis.TextEncoder = textEncoder
  if (typeof globalThis.TextDecoder === "undefined") globalThis.TextDecoder = textDecoder
  // 定时器：宿主 loop pending 时不会退出，这里给 setTimeout/clearTimeout（由 Rust 侧 event loop 推进）。
  globalThis.setTimeout = (fn, ms, ...a) => globalThis.__a2a_settimeout(fn, ms || 0, a)
  globalThis.clearTimeout = (id) => globalThis.__a2a_cleartimeout(id)
  globalThis.setInterval = (fn, ms, ...a) => { const id = globalThis.__a2a_setinterval(fn, ms || 0, a); return id }
  globalThis.clearInterval = (id) => globalThis.__a2a_cleartimeout(id)
  globalThis.queueMicrotask = (fn) => Promise.resolve().then(fn)
  globalThis.atob = (s) => globalThis.__a2a_b64encode(globalThis.__a2a_b64decode(s, "base64"), "utf8")
  globalThis.btoa = (s) => globalThis.__a2a_b64decode(String(s), "utf8")
})()
`

// 把 host/*.mjs 的 ESM 转成「注册表工厂」形式的预处理在 Rust 侧 `host_qjs.rs` 里做
// （去掉 import/export 语法 → 用 __require / exports 赋值）。本文件只负责引入上面的
// 全部片段，方便 Rust 一处 `include_str!`。
export const QJS_SHIMS = { QJS_BOOTSTRAP, QJS_WIRE, QJS_MAIN_SHIM, QJS_NODE_SHIMS, QJS_GLOBALS }
