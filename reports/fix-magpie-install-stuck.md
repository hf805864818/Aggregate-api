# 修复：插件商城 Magpie 插件「安装中…」一直卡住（iOS 内置 QuickJS 引擎）

> 现象：3.7.2-oem.2 在 iPhone 本机网关上，插件商城 → 提供商插件 → Magpie 桶任意插件点「安装」后一直显示「安装中…」，列表里的状态也不结束；卸载/启停/重装同样走不动。
> 结论：**iOS 进程内 QuickJS 脚本宿主（`host_qjs.rs`）的握手/帧通道实现有一组 bug，导致 `Host::ensure()` 永不返回**，安装任务的 `operations` 状态停在 `active=true, stage=loading` → 前端 `waitForScriptOperation` 永远轮询 → 始终「安装中…」。

## 根因（按触发链）

1. **`host_qjs.rs::imp::start()` 的泵循环没有退出条件，且挡在 INIT 握手前面（主因）**
   旧代码把「drain `outbox` → `dispatch_frame`」写成一个 `loop { tokio::select! { ev = event_rx.recv(), sleep(2ms) } }`，
   但 `event_tx` 还在 `start()` 自己的作用域里（只 clone 给了引擎线程），`event_rx.recv()` 永远不会返回 `None`；
   引擎正常跑着也不会发 `Fatal`。于是 `start()` 永远停在循环里，**走不到 `call_coded(INIT, ...)`**；
   `Host::ensure()` 挂起 → `operations` 保持 `active: true` → 手机端永远「安装中…」。

2. **进程内引擎启动绕过了 `lifecycle::start()` 的握手收尾**
   `lifecycle.rs` 里 `if self.options.embedded_engine { return host_qjs::start(self).await; }` 直接 return，
   没有像子进程路径那样解析 INIT 结果（providers / providerSettings / errorRules / usagePolicies）、
   没有 `ready.store(true)`、没有 `attempt.runtime_ready()` —— 即使收到 INIT 应答，`host.ready()` 也恒为 false、`providers` 为空。

3. **两个读者抢同一个 inbox**
   `lifecycle.rs::embedded_read_loop` 和 `host_qjs.rs` 的「网关→引擎」转发任务都在 `recv_embedded_frame()`（读 `inner.inbox`），
   同一 mpsc，INIT 请求与宿主回调应答可能被 `embedded_read_loop` 吞掉（它把帧当插件事件/请求处理），
   另一侧永远等不到应答。inbox 是「网关→引擎」单向（`send_embedded_frame` → `__a2a_deliver`）；JS→网关帧走 `__a2a_send` → outbox → 泵任务 `dispatch_frame`。

4. **`__a2a_tick()` 从未被 Rust 调用 → JS 定时器永不触发**
   prelude 用自建 `setTimeout/setInterval/AbortSignal.timeout/sleep` 队列（QuickJS 无宿主定时器），依赖宿主每轮调用 `__a2a_tick()` 推动；
   `engine_main` 只 `rt.idle()` 没有调用 `__a2a_tick()`。任何走 `setTimeout` 的路径（`bounded(20s)` 加载超时、登录轮询 sleep、HTTP 超时）都会永久挂起。

5. **prelude 的用户插件加载器与 Rust `bridges::user_load` 契约不一致**
   prelude `userImportSync` 读 `res.code`，而 Rust `bridges::user_load` 返回 `{ ok:true, source, here, path }`（原始 ESM，不调用 JS 改写器）。
   `new Function("return (" + undefined + ");")()` → 取到 undefined → 报 `fn is not a function`（模拟器实测复现：「脚本插件加载失败：fn is not a function」）。

6. **旧 `qjs_user_rewrite.js`（正则版）处理不了真实插件**
   对 `{ WWW_BASE, CLUB_BASE, ... }` 这类对象字面量简写会把 `WWW_BASE` 全局替换成 `__u0["WWW_BASE"]` → `Unexpected token '['` 语法错误
   （bohrium / AStudio 等真实插件首屏就挂）；模板字符串 `${}` 等也未正确处理。

7. **prelude 缺 `node:timers/promises` 等垫片**
   AStudio（`@magpie-community/opencode-astudio-auth` 0.2.13，OpenCode v1 入口 `opencode.mjs` → `index.mjs` → `browser.mjs`）静态 `import { setTimeout as sleep } from "node:timers/promises"`，
   缺失 → `Cannot find module 'node:timers/promises'`（模拟器实测）。另有 `mkdtemp/rmdir`（fs/promises）缺失。

8. **进程内引擎的关闭流程走不通（切换/卸载/重装时）**
   `shutdown_native` 只认子进程 `reap().status.is_some()`；embedded 的 `reap` 报告 `status=None` → 不清 `inner`/`active`、不置 `retired`，
   还会报「插件未确认退出」，`Host::shutdown()` 返回 Err → `switch_locked` 的 `shutdown_packs()?` 失败：
   即便首次安装成功，之后卸载/重装/启停也会失败。

## 修复

- **`script/host_qjs.rs`**
  - 泵任务改为 `crate::spawn_task` 后台任务：`drop(event_tx)` 后监听引擎事件 + 每 2ms drain outbox 分发帧；引擎线程结束/`Fatal` 时调用 `host.embedded_engine_exited(run, reason)` 做失联收尾。
  - `start()` 只负责：建通道/attach/启动引擎线程/起转发任务/起泵任务，然后 `await host.call_coded(INIT, ...)`，**返回 INIT 的原始 `serde_json::Value`**（签名 `Result<serde_json::Value, String>`）。
  - `engine_main` 循环每轮 `js.eval("void (globalThis.__a2a_tick && globalThis.__a2a_tick());")` 再 `rt.idle().await`，驱动 JS 定时器。
  - 删除与转发任务抢 inbox 的 `embedded_read_loop` 调用。
- **`plugin_host/lifecycle.rs`**
  - 抽出 `apply_init_handshake(run, handshake, timed_out)`：解析 providers/provider_settings/error_rules/usage_policies、置 `ready`、`attempt.runtime_ready()`、失败 `mark_run_failure`（子进程路径与 iOS 嵌入式共用）。
  - `start()` 的 `embedded_engine` 分支改为：调 `host_qjs::start` 拿 INIT 结果 → `apply_init_handshake`（不再直接 return 绕过收尾）。
  - 删除 `embedded_read_loop`（避免抢 inbox），新增 `embedded_engine_exited(run, reason)` 收尾（`note_channel_closed` + `mark_run_failure` + `reap` + `record_exit`）。
  - `shutdown_native` 增加 `is_embedded_engine()` 分支：发 `gateway.shutdown`（≤2s 宽限）→ 置 retired/清 active/清 inner（关闭 inbox_tx → 转发任务结束 → frame_tx 关闭 → 引擎 loop 退出）→ 返回，不再按子进程 `status` 判定失败。
- **`script/host/qjs_prelude.js`**
  - `userImportSync`：`res.code` 缺失且有 `res.source` 时调用 `globalThis.__a2a_user_rewrite(res.source)`（改写失败保留 `unsupported` code）。
  - 新增 `node:timers` / `node:timers/promises`（`setTimeout(ms, value, {signal})` / `setImmediate`），`node:fs` 的 `mkdtempSync/rmdirSync`、`node:fs/promises` 的 `mkdtemp/rmdir`。
  - (保留之前的 `FormData` 垫片。)
- **`script/host/qjs_user_rewrite.js`** —— 重写为 token 级 ESM→CJS 改写器：
  - 词法扫描（字符串/注释/模板字面量 `${}`/正则字面量原样保留）。
  - `import { a, b as c } from "x"` → `var __umN = __require("x"); var a = __umN["a"]; ...`（真实局部绑定，不再全局替换标识符 → 对象简写 `{ a }`、`typeof`、解构天然正确）。
  - `export function/async function/class/const/let/var`、`export default`（`const __default__ = (EXPR);` + `exports.default = __default__;`）、`export {…} [from]`、`export * [as ns] from`。
  - 动态 `import(` → `__import(`；`import.meta.url` → `("file://" + __here)`。
  - TS 语法嗅探 → 抛 `code:"unsupported"`。

## 验证（本地模拟器，Node vm 驱动真实 qjs_prelude + qjs_host_bundle + qjs_user_rewrite）

脚本：`_qjs_sim/sim.mjs`（工作区，不入库）—— 在无 Node 全局的 vm 上下文里注入 Rust 桥（fs/digest/hmac/random/uuid/user_load 与 `bridges.rs` 同语义），走 `main.mjs` 引导、INIT、`script.packages`、shutdown：

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 空包 INIT | JS 可应答（但 Rust 侧循环到不了握手） | `reply id=1 result=[]`（11 ms） |
| `bohrium-magpie-0.5.1`（真实插件，14 个 ESM 模块） | `脚本插件加载失败：fn is not a function`；换新改写器先后暴露 `Unexpected token '['` / `Missing } in template expression` | INIT 返回 `bohrium` ProviderInfo（login_methods + default_models + capabilities）；`script.packages` 含 `providers:["bohrium"]`；无 error 事件（~630 ms） |
| `@magpie-community/opencode-astudio-auth@0.2.13`（截图里的 AStudio，真实 tgz） | `Cannot find module 'node:timers/promises'` | INIT 返回 `astudio` ProviderInfo（浏览器登录两种方式 + default_models），`providers:["astudio"]`，无 error（~510 ms） |

Rust：WSL `cargo check -p agent2api-server --lib`（Linux host 配置）通过；iOS-only `mod imp` 由 CI `ios-native` 编译验证。

## 状态
- 分支：main 直接提交（待 CI：compile-check / rust-tests / ios-native 全绿）。
- 版本：未改（仍是 3.7.2-oem.2）；发 3.7.2-oem.3 需用户确认更新日志后执行。
