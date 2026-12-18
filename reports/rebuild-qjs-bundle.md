# 重建 iOS 内嵌 QuickJS 脚本宿主 `qjs_host_bundle.js`（v3.7.2 host 34 模块）

- 分支：`main`（基线 `0b4693dc`，`3.7.2-oem.1 + attach_db`）
- 不改版本号、不打 tag、不发 Release（交 lead 统一处理 `3.7.2-oem.2`）
- 目标文件目录：`desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/host/`

## 1. 结果摘要

| 项 | 结果 |
|---|---|
| `qjs_host_bundle.js` | 281,664 bytes（旧 269,489 bytes），34 个模块（原 33 个，新增 `images.mjs`） |
| bundle sha256 | `d283244faf02239829742ff5222a610c986aec26a200e475f63d4e5e5e7e04d4` |
| 生成器 | 新增 `host/build_qjs_bundle.py`（41,535 bytes，可重复运行，输出字节级确定） |
| `qjs_prelude.js` | 63,622 bytes（补齐 v3.7.2 新宿主所需 API，见 §3） |
| `build_qjs_bundle.py` 输入输出 | 读同目录 `*.mjs`（按名排序）→ 写 `qjs_host_bundle.js`；`--audit` 可列出未被重写的导入绑定（均应为属性访问/键/局部遮蔽） |
| `host_qjs.rs` / `qjs_user_rewrite.js` | 未改动；`hq_tests` 静态断言全部满足 |

## 2. 生成器实现与相对旧 bundle 的修复

旧 bundle 由已丢失的 `esm2cjs.py` 生成，重建前实测存在多处无法在真机启动的问题；本次生成器一并修正（均不改变上游 `host/*.mjs` 源文件，补丁在生成器内显式断言锚点，缺失即报错）：

1. **ESM→CJS 完整转换**
   - `import { a, b as c } from "./x.mjs"` → `const __mN = __require("./x.mjs");`，引用改为 `__mN["a"]` / `__mN["b"]`（在调用点读取属性，保留跨模块循环依赖 `login-policy ↔ login-prompts` 的 live 绑定语义，不改成一次性解构拷贝）。
   - `import d from "node:x"` / `import * as ns` 支持；默认导入用 `__mN.default`。
   - `export function/async function/const`、`export { a, b }`（本地声明、导入绑定、`export { ... } from` 重导出）均按导出名生成 `exports.<name> = <expr>;`；修复旧 bundle 中 accounts/models/provider 重导出直接写未绑定原名（如 `exports.modelRecords = modelRecords`）的问题。
   - 动态 `import(` → `__import(`，**仅**改写关键字位置的调用；修复旧脚本把 `provider.hooks.auth.import([...])` 属性方法误改成 `.__import` 的问题。
   - 自写 JS tokenizer：跳过字符串/注释/模板字面量文本/正则字面量；不改属性访问（`.rpc`、`?.x`）、对象键（`{ rpc: ... }`）与对象/类方法名（`async start(controller) {`）；对象字面量简写 `{ pluginHeaders, ... }` 展开为 `pluginHeaders: __mN["pluginHeaders"]`；处理局部遮蔽（`pi-adapter.mjs` 内 `const answer`、`provider.mjs` 内 `for (let start = 0; ...)` 不误改所属作用域）。
2. **运行时头部修复（保持旧格式风格）**
   - 模块键统一：`__define("accounts.mjs", ...)`，`__require` 对 `./` 前缀归一化，修复旧 bundle `__define("accounts.mjs")` 与 `__require("./wire.mjs")` 键不匹配导致 `module not found: ./wire.mjs` 的问题。
   - `__require` 未命中时回落 `globalThis.__a2a_require(name)`（prelude 的 `node:*` 垫片表），与 `qjs_prelude.js` 注释契约一致；旧 bundle 缺此分支，首个 `node:crypto` 即抛错。
   - `__import` 先解析内嵌 host 模块（含 `./x.mjs` 归一化与 `node:*`），其余交回 prelude 保存的 `__preludeImport`（用户插件 `file://` / 裸包走 `__a2a_user_import`），修复旧 bundle 覆盖 prelude `__import` 后动态加载用户插件失效的问题。
3. **`wire.mjs` 进程内帧通道改写（保留 v3.7.2 协议）**
   - `send`：`process.stdout.write` + `once(..., "drain")` → `globalThis.__a2a_send(text)`（保留输出队列、缓冲上限与错误处理）。
   - `listen`：去掉 `for await (const bytes of process.stdin)`，改为循环 `await globalThis.__a2a_take()`，交 `__a2a_process_line(text, handler)` 解析（单帧 JSON 可能无尾部换行时补 `\n`，保留 `MAX_LINE` 校验）；原样保留 v3.7.2 帧处理分支：rpc 应答/resolve、`credit` 额度回流、`abort` 取消并回 `{id, result:null}`、其余帧交 `handler`（handler 返回非 Promise/同步抛错均吞掉，不再打断 listen 循环）。
   - bundle 中已无 `process.stdin` / `process.stdout` 引用。
4. **`fetch.mjs` 的 FormData 请求头补丁（生成器内）**
   - `headersOf()` 在 `init.body`（或 `Request._body`）为 `FormData` 且调用方未设 `content-type` 时补 `content-type: multipart/form-data; boundary=<form._boundary>`。`images.mjs` 的 `images.edit` 上传走该路径。
5. **`qjs_prelude.js` 补齐的 v3.7.2 宿主 API**
   - `FormData` 垫片（`append` 支持第三参 filename、`set/delete/has/get/getAll/forEach/entries/...`、`_encode()` 同步输出标准 multipart 字节：`Content-Disposition` / `Content-Type` / 字段值 / 结束 boundary，Blob 字节取自 prelude `Blob._parts`）。
   - `bodyBytesOf` / `bodyTextOf` 识别 `FormData`（`fetch.mjs` 通过 `new Response(body).arrayBuffer()` 编码请求体；`Response.body` 同理）。
   - `NODE_MODULES` 循环补齐 `.default = self`，修复 `http2.mjs` / `local-process.mjs` / `local-provider.mjs` / `pi-adapter.mjs` 的默认导入（`node:net`、`node:tls`、`node:http2`、`node:path`、`node:os`、`node:fs`）取到 `undefined` 的问题。
   - `Array.prototype.at` / `Object.hasOwn` 最小兜底（v3.7.2 `gemini.mjs`、`pi-protocol.mjs` 等使用）。
   - prelude 原有 `hq_tests` 断言词（`__a2a_send`、`g.Buffer`、各 `node:*` 等）全部保留。

## 3. 验证

均以 Node v24.22.3（WSL，`/opt/node-v24.22.3-linux-x64/bin/node`）执行，未接入真机。

| 验证 | 命令/方式 | 结果 |
|---|---|---|
| 语法 | `new vm.Script`：`qjs_host_bundle.js`、`qjs_prelude.js`、`qjs_user_rewrite.js` | 三者 SYNTAX OK |
| 模块与加载 | `vm` 沙箱先 eval `qjs_prelude.js`（注入假 `__a2a_send/__a2a_fs/__a2a_digest/...`）再 eval bundle；`__require` 遍历 | **34/34** 模块全部可求值（含 `provider/models/accounts/images/wire/loader/fetch/pi-adapter/http2/local-provider/main`）；导出键与旧 33 模块逐一比对无差异，`images.mjs` 新增 `resolveImageUrl/buildImageRequestBody/forwardImages` |
| wire 帧通道 | 假 `__a2a_send` 捕获 + prelude `__a2a_deliver` 投帧 | `send` → `__a2a_send(text)`；`listen` 分派请求帧给 handler；`rpc` 应答 resolve；`abort` 取消并回包；`credit` 解除 chunk 阻塞（4 项通过） |
| 图片协议 | `images.buildImageRequestBody("edit", ...)` + prelude `FormData._encode()` | 生成 multipart：`image` 字段 `filename="image.png"`、`Content-Type: image/png`、原始字节、`mask` 字段、文本字段、结束 boundary |
| fetch 上传 | `installFetch()` + 假作用域调用 `fetch(..., {method:"POST", headers, body: form})`，捕获 `script.http.open` 帧 | headers 带 `content-type: multipart/form-data; boundary=----a2aformdata...`，`body` base64 解码为同一 multipart，`authorization` 保留（通过） |
| `hq_tests` 文本断言 | Python 逐条核对 | 含 `globalThis.__a2a_send(text)` / `__a2a_take()` / `__a2a_process_line`；不含 `process.stdout.write(text)` / `for await (const bytes of process.stdin)` / `await import(` / 顶层 `import `/`export `/`export function/const/default`；34 个 `__define`；prelude 断言词齐全 |
| 可复跑 | 连续两次运行 `build_qjs_bundle.py` | 输出 sha256 完全一致 |

## 4. 未做 / 说明

- 未修改 Rust `host_qjs.rs`：`HOST_BUNDLE`/`HOST_PRELUDE` 通过 `include_str!` 自动带入新文件，原有 `hq_tests` 断言无需改动。
- 未改版本号、未打 tag、未发 Release（待 lead 发 `3.7.2-oem.2`）。
- 真机 iOS 静态库编译与 `hq_tests` 实跑由 CI（`compile-check.yml`、`rust-tests.yml`、`ios-native.yml`）验证；本报告提交后由 lead 跟踪。
