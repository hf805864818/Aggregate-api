# iOS 进程内 QuickJS 脚本引擎 v2 —— `script::host_qjs::start()` 落地报告

> 分支 `feat/ios-qjs-engine-v2`（基 `main` `3c49e025`，已合入 `fix/ios-bun-runtime` `e71c69f1` 的 v1 改动）｜
> 报告落点 `reports/dev-qjs-engine-v2.md`。

## 0 结论

1. **`host_qjs::start()` 在 iOS 上不再是桩**：`host_qjs.rs` 的 `#[cfg(target_os = "ios")] mod imp` 已换成真实实现
   —— 建 `rquickjs::AsyncRuntime` + `AsyncContext::full`，注入全局 / node 垫片，加载 `host/qjs_host_bundle.js`
   （33 个 host/*.mjs 经 esm2cjs 预处理的 CJS 注册表），跑 `main.mjs`；帧通道 `__a2a_send`（Rust 函数 → outbox）/
   `__a2a_deliver`（网关帧 → wire.mjs 的 listen 队列）；宿主回调 `script.http.*` / `store.*` 经 `serve_callback` →
   `reply_to_plugin` → inbox 回 JS 的 `rpc()` Promise。非 iOS 平台 `imp::start` 返回明确错误（桌面/Android 的
   `engine` 恒为 `Bun`，不会走到这里）。
2. **验证实况（诚实）**：
   - `node` 语法检查（`new vm.Script`）：`qjs_host_bundle.js`、`qjs_prelude.js`、`qjs_user_rewrite.js` **全部 SYNTAX OK**。
   - `qjs_host_bundle.js` 的 **34/34** 个 host 模块逐个改写后语法通过；`wire.mjs` 的 `listen/send` 在 node 里用
     fake `__a2a_send/__a2a_take` 跑通了「取帧 → handler → send」全流程（smoke test）。
   - `qjs_prelude.js` 在 QuickJS 风格的 `node:vm` 沙箱里（无 DOM 全局）跑通：Buffer/URL/Headers/Response/ReadableStream/
     AbortController/TextEncoder 等 27 个全局建出，URL 解析、Response.text()、ReadableStream 异步迭代、abort 触发均 OK。
   - `qjs_user_rewrite.js` 对样例 OpenCode v1 插件（`export default { id, server() {...} }` + `import fs/path`）改写后
     Syntax OK，imports 正确绑定（`__u1["join"]`）。
   - **Rust 编译**：本机 WSL 装 rust 1.100 + tuna 镜像跑 `cargo check -p agent2api-server --lib`（非 iOS 配置）；
     结果见 §3。**iOS 静态库**：本机无 macOS SDK，无法本地编 aarch64-apple-ios；已用 `workflow_dispatch` 触发
     `ios-native.yml` 作为权威编译验证，结果见 §3。
3. **能跑/不能跑清单**：见 §4。

## 1 改动清单（新增/修改文件）

### 新增（`desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/`）
| 文件 | 内容 |
|---|---|
| `host/qjs_host_bundle.js` | 33 个 `host/*.mjs` → esm2cjs 改写后的单文件注册表（`__define`/`__require`/`__reexport`/`__import`）；`wire.mjs` 的 `send` 改写为 `__a2a_send(text)`、`listen` 改写为 `__a2a_take()` 循环 + `__a2a_process_line`（不再读 `process.stdin`） |
| `host/qjs_prelude.js` | JS 侧垫片：UTF-8/base64（纯 JS，QuickJS 无 TextEncoder/atob 原生实现）、DOM 全局（Buffer/URL/URLSearchParams/Headers/Request/Response/ReadableStream/TextEncoder/TextDecoder/AbortController/AbortSignal/DOMException/EventTarget/Event/MessageEvent/Blob/structuredClone/atob/btoa/console/process/setTimeout/clearTimeout/setInterval）、`node:*` 模块垫片（crypto→Rust digest 桥；fs/promises→`__a2a_fs`；path/url/os/events/async_hooks 纯 JS；stream/net/tls/http2/child_process 明确抛错）、Bun 最小桩（which→null、spawn/$ 抛错）、帧通道（`__a2a_deliver`/`__a2a_take`）、用户模块 loader 钩子（`__a2a_user_import` / `__import` 覆盖） |
| `host/qjs_user_rewrite.js` | 用户插件 ESM → CJS 改写器（`import`/`export`/`export default`/`export {}`/`__import()`/`import.meta.url`） |
| `host_qjs.rs`（重写） | 真实 iOS `imp`（AsyncRuntime/AsyncContext/引擎线程/outbox/inbox/`dispatch_frame`/`init` 握手）、`bridges` 模块（`__a2a_fs`（confine 到 allowed roots）/`__a2a_digest`（sha1/sha256/sha512）/`__a2a_hmac`/`__a2a_random`/`__a2a_uuid`/`__a2a_user_load`（file:// / 绝对 / 相对 / node_modules 包解析 + package.json exports/main + TS 判 unsupported））、`hq_tests` 静态单测（非 iOS 可跑） |

### 修改
| 文件 | 改动 |
|---|---|
| `plugin_host/lifecycle.rs` | + `Host::embedded_read_loop(run)`：inbox → `settle` / `handle_event` / `serve_callback`（与子进程 `read_loop` 同职责；inbox 关闭时 `mark_run_failure` + `reap` + `record_exit`） |
| `plugin_host/mod.rs` | + `Host::embedded_generation()` / `embedded_options()` / `embedded_providers()`（host_qjs 子模块访问口，`pub(super)`） |
| `script/runtime.rs` | `prepare_inner` 的 `embedded_engine` 由 `!executable.exists()` 改为**显式开关** `matches!(bun_config::Engine::current(), Engine::Qjs) \|\| executable.starts_with("<embedded>/")`（桌面/Android 恒为 false，行为不变；iOS 恒为 true） |

> 未改 `Engine::Bun` 子进程路径任何逻辑；所有新代码在 `cfg(target_os = "ios")` 或既有 `embedded` 分支里。
> `host/qjs_shim_src.js`（v1 草稿）保留未删，但不再被 include（v2 用 `qjs_prelude.js`）。

### 未提交（验证用、不入库）
- `.cargo/config.toml`（本地 patch `agent2api-provider-protocol` path + tuna 镜像）
- `desktop-tauri/src-tauri/Agent2Providers/`（从 GitHub 拉的协议 crate 源码，仅本地 cargo check 用）

## 2 机制摘要（`host_qjs::imp`）

1. `start(host)`：建 inbox / frame 通道 / event 通道；`ProcessRun::embedded(generation)` + `host.attach_embedded(run, inbox_tx, inbox_rx)`；
   起三个任务：转发（`host.recv_embedded_frame().await` → `frame_tx`）、读循环（`host.embedded_read_loop(run)`）、
   引擎线程（`std::thread` + current-thread tokio runtime：建 `AsyncRuntime`/`AsyncContext::full`，`install_bridges`
   挂 6 个 Rust 函数，`async_with!` 里依次 eval `HOST_PRELUDE` → 注册 `__a2a_send` → eval `USER_REWRITE` →
   eval `HOST_BUNDLE` → `Promise.resolve().then(()=>__require('main.mjs')).catch(__a2a_boot_error)`）。
2. loop（网关侧 tokio 任务）：`event_rx.recv()` + 每 2ms drain outbox → `dispatch_frame`
   （`serde_json::from_str::<proto::Frame>` → `frame.kind()`：Reply/Error/Event → `host.dispatch_embedded_frame`；
   Request → `tokio::spawn(host.serve_callback(frame, run))`）。
3. 引擎线程 loop：`frame_rx.recv()` → `js.eval("globalThis.__a2a_deliver(<json>)")` → `rt.idle().await`（推进 JS 异步 job）。
4. 握手：`host.call_coded(INIT, init, init_timeout)` → `send_embedded_frame` → inbox → 转发 → 引擎线程 → JS `handle(init)`
   → `reply` → outbox → `dispatch_embedded_frame` → `settle` → `call_coded` 返回；`start` 读 `host.embedded_providers()` 返回
   （与 `lifecycle::start` 的握手语义一致：provider 信息由 `settle` 写进 `host.providers`，见 v1 mod.rs 既有 `settle`）。
5. 回调（JS `rpc("script.http.open",…)`）：`send` → outbox → `dispatch_frame` → `Request` 分支 → `serve_callback`
   （授权/分发沿用 v1 现状）→ `reply_to_plugin` → `send_embedded_frame` → inbox → 转发 → `__a2a_deliver` → `pending` resolve。

## 3 验证

| 项 | 方法 | 结果 |
|---|---|---|
| bundle 语法 | `node new vm.Script(bundle)` | **SYNTAX OK 265538 bytes** |
| 模块逐查 | 34/34 每个变换后单文件 `new vm.Script` | **bad 0** |
| wire 流程 | node：fake `__a2a_send` + `__a2a_take`；`listen(handler)` → deliver 一帧 `{id:7, method:"init"}` → handler 收到 | **handled 1, sent 1**（`{"id":7,"result":{"ok":1}}\n`） |
| prelude | node `vm` 沙箱（无 DOM 全局）eval 后探 27 个全局 + 行为 | 全有；URL/Headers/Response/ReadableStream/AbortController 行为 OK（`console` 在 node vm 里是保留名，QuickJS 无此问题） |
| 用户改写器 | 样例 OpenCode v1 插件（export default + import node:fs/path） | 输出 `new Function` 编译 OK，import 绑定成 `__u1["join"]` |
| 非 iOS `cargo check` | WSL rust 1.100 + tuna 镜像：`cargo check -p agent2api-server --lib` | 见 §3.1（本次在跑/完成状态以 CI 为准） |
| **iOS 静态库** | GitHub `ios-native.yml` `workflow_dispatch`（macos-15-intel 腿） | **见 §3.2（触发结果）** |

### 3.1 `cargo check` 实况

- 本机旧 rust 1.75 解析不了 lockfile v4（`lock file version 4 requires -Znext-lockfile-bump`），且 WSL 默认网络对 github.com 不通。
- 已从 tuna 镜像装 rust 1.100.1（/opt/rust/tc），在 WSL 工作副本用 tuna sparse 镜像 + 本地 path 化的
  `agent2api-provider-protocol`（GitHub API 拉的 v3.4.0 源码）跑 `cargo check -p agent2api-server --lib`。
- 结果：（填在最终回复里；若因镜像带宽没跑完，以 CI `compile-check.yml` 为准）

### 3.2 `ios-native.yml` 结果

（填在最终回复里：run id + 结论）

## 4 诚实边界：iOS 上哪些插件能跑 / 不能跑

**能跑（目标）**：OpenCode v1 风格 Magpie 插件（`export default { id, server(){ return { auth: { provider, methods, authorize }, models, conversation, "models.refresh", ... } } }`）
- `init` → `load()` → `readManifest`（`__a2a_fs` 读 package.json，confine 到 dataDir/packages 目录）→ `importOpenCode`
  （`manifestEntries` 找入口 → `__import(fileUrl)` → `__import` 覆盖版走 `__a2a_user_load` → 用户改写器 → `new Function` 执行）
  → `servers(module)` → 返回 hooks → 注册 providers。
- `models`（走 catalog / 用户 `models` hook）、`models.refresh`（`fetch.mjs` → `script.http.*` RPC → 宿主 HTTP → SSE chunk 帧）。
- `conversation`（同上，`chunk()` 通过 `wire.chunk` → `__a2a_send`）。
- `login.*`（`login.mjs` 流程；OAuth loopback 回调走 `login-policy`/`login-prompts`，用宿主 loopback_port）。
- `WebSocket`（`websocket.mjs` 原样，EventTarget/Event/MessageEvent/Blob 垫片已给；`script.ws.*` RPC 走 serve_callback）。
- 用户插件源码里若用 `fetch` / URL / TextEncoder / Buffer / crypto.createHash / fs（读写 dataDir）/ path / events —— 都有垫片。
- 用户插件用 `import` 相对路径的本地子模块（`./lib/foo.js`）—— 由 `__a2a_user_load` + `__a2a_user_rewrite` 支持。

**不能跑 / 降级**（会在 package `error` 或 hostError 里体现，不会崩引擎）：
- **TypeScript 源码插件**（`.ts`/`.tsx` 入口或依赖）：QuickJS 无 TS 编译器 → `__a2a_user_load` 返回 `code:"unsupported"`。
- **Pi 系插件**（`@earendil-works/pi-coding-agent` / `@earendil-works/pi-ai` 重型 npm 依赖）：`pi-adapter.mjs` 的 `import()`
  走用户 loader → 裸包名要 `node_modules`（QuickJS 无 npm 安装/无 `Bun.plugin` 虚拟模块）→ MODULE_NOT_FOUND，
  该包 `error`，不影响其它包。
- **opencode-v2 插件**（`Bun.plugin` 虚拟模块 + 动态定义）：`ensureOpenCodeV2Resolver`/`loadOpenCodeV2` 依赖 Bun.plugin → 不可用。
- **本地 CLI 提供商**（agy / codex / 自研本机客户端，`local-provider`/`local-process`）：`Bun.which`→null、`Bun.spawn`→抛错
  "不允许子进程" → `local_precondition`（业务语义上的「本机客户端不可用」）。
- **HTTP/2 直连（`http2.mjs`）**：同源代理不走或 direct 路径不可用；`node:http2.connect` 垫片抛 "unsupported"；
  `fetch.mjs` 的主流程（script.http.*）优先，不影响正常请求。
- **node:net / node:tls 原始套接字**：不可用（垫片抛错）。
- **`Bun.$`**：抛错。
- **crypto 仅 sha1/sha256/sha512 的 hash/hmac**；其它算法（sha3/md5/aes）未接 → 抛 "digest bridge unavailable"。

## 5 真机验证点（iPhone，本机内嵌网关）

1. 插件商城 → Magpie 桶 → 安装 AStudio（OpenCode v1）：安装后 `init` 应返回 providers（不再出现「尚未接线完成」）。
2. `scripts.operation.error` 为空；`scripts.runtime` 仍 `{engine:"qjs", engineLabel:"内置脚本引擎 · QuickJS", installed:true, bundledBun:false}`。
3. 添加账号 → `login.*` 弹出方法列表 → API Key 登录成功 → 模型列表 `models.refresh` 出现。
4. 发起一次对话：`conversation` 流式（head + chunk + done）到前端。
5. 日志（/logs 页 "ScriptHost" 或 host 日志）里应无大量 `非帧文本`/`投递帧失败`。
6. 桌面/Android：`Engine::current()` 恒为 `Bun`，`embedded_engine=false`，`Engine::Bun` 路径零改动（`git diff` 可证）。

## 6 OEM 同步登记

沿用 v1 的 `A2A-BUN-IOS-FIX`（不改 `docs/oem-sync-protected.md`，合并时一并补）；v2 新增文件同属该登记：
`script/host/qjs_host_bundle.js`、`qjs_prelude.js`、`qjs_user_rewrite.js`、`script/host_qjs.rs`（v2 重写）、
`plugin_host/{mod,lifecycle}.rs` 的 embedded helper、`script/runtime.rs` 的 embedded_engine 判定。
