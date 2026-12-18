# 修复（第二轮）：Magpie 插件「其他插件安装不上」+ 自定义源条目不在「自定义」分段显示

> 3.7.2-oem.3 已修好握手卡死（AStudio 可安装并启用）。本轮修复真机反馈的三类剩余问题：
>
> 1. Gemini 网页版等插件安装失败：`脚本插件加载失败：Unexpected token '{'`（改写器语法 bug）
> 2. AutoClaw 等插件安装失败：`Cannot find module 'node:http'`（垫片缺失）；agy-cli / factory / zcode 等 `unref is not a function` / `crypto is not defined`；minimax / magnific `file:/...` 路径解析错误；gemini-acp `Maximum call stack size exceeded`（循环依赖）；gemini-decision `geminiDecisionPlugin is not defined`（具名默认导出丢失）
> 3. 自定义源「群友自定义源」有 4 个条目，但插件商城「自定义」分段显示 0 条

## A. 用户插件改写器（`qjs_user_rewrite.js`）

| 问题 | 修复 |
|---|---|
| 顶层 `await` 出现在 `export default` / 对象方法内时 `scanExprEnd` 的括号深度没把模板 `${` 当开括号 → 表达式被截断（aelios、nanobot、gemini-web、usage-tree 等 `Unexpected token ')'/'{'`） | `scanExprEnd`（function/class 分支与表达式分支）以及 `export const` 扫描都把 `'${'` 计入花括号深度 |
| import attributes：`import x from "./package.json" with { type: "json" }` 的 `with {…}` 没被消费 → 残留 `with {` 语法错（gemini-web 等） | 解析 import 时跳过 `with {…}` / `assert {…}` 子句 |
| `textRange` 用 sig-token 拼接丢了空白（`async function X` 变 `asyncfunctionX`） | 预计算 token 偏移，按源串切片（`cleanedSrc.slice`） |
| BOM 文件：cleanedSrc 去 BOM 后 token 偏移与 originalSrc 错位 1 字符 → 表达式结尾丢最后一个 `}`（usage-tree 等 `Unexpected token ')'`） | textRange 改用 `cleanedSrc` 切片 |
| `import.meta.url` 指向目录而非文件 → `new URL("./x", import.meta.url)` 解析到上一级（minimax / magnific 找不到文件） | wrapper 增加第 6 个参数 `__file`（prelude 传入 `res.path`）；`__import_meta.url = "file://" + (__file \|\| __here + "/")` |
| 任意深度（函数体内）的动态 `import()` / `import.meta` 未被改写 | 把 `import(` → `__import(`、`import.meta` → `__import_meta` 的识别提到深度判断之前（任意深度） |
| hashbang 行（`#!/usr/bin/env bun`）留在函数体内 → `Invalid or unexpected token`（joycode / mclaw / account-map 等） | 改写前去掉 BOM、把首行 `#!…` 换成 `//…` |
| TS 嗅探误报（注释里的 `enum`、`anyDevice` 等）把合法 JS 判成 unsupported（trae / zcode / page-fingerprint 等） | 改为 token 级保守判定（语句位置的 `interface`/`enum`/`type X =`、`)` 后 `:` 类型注解），不再对注释/字符串误判 |
| `export default async function foo() {}` 被改成 `const __default__ = (async function foo(){}…)`，`foo` 不在模块作用域 → 后续 `geminiDecisionPlugin is not defined` | 具名 function/class 默认导出改为保留声明 `async function foo(){}` + `exports.default = foo;` |
| 顶层 `await import("node:crypto")`（catpaw 等）与 `await readFile(...)`（gcp-ai）无法在同步 wrapper 中运行 | `await import(X)` → `__a2a_import_sync(X)`；顶层 `await readFile(...)` → `__a2a_read_file_sync(...)`（可 then/await 的 thenable 包装） |

## B. prelude 垫片与加载器（`qjs_prelude.js`）

- **循环依赖**：`userImportSync` 改为「先写缓存 `userCache[key] = module.exports` 再执行」，异常时删除缓存 —— 修复 gemini-acp-auth 的 `Maximum call stack size exceeded`（A→B→A 的 ESM 环）；同时支持模块 `module.exports = …` 重赋值。
- **JSON 模块**：`res.path` 以 `.json` 结尾时直接 `JSON.parse` 作为导出（`import pkg from "./package.json"` / `with { type: "json" }`）。
- **`crypto` 全局**：新增 WebCrypto-lite（`getRandomValues`、`randomUUID`、`subtle.digest`）—— 修复 factory / zcode 的 `crypto is not defined`。
- **定时器**：`setTimeout`/`setInterval` 返回带 `unref()/ref()/hasRef()/refresh()` 的 handle（可 `clearTimeout`）—— 修复 agy-cli 的 `unref is not a function`。
- **fs**：`fsCall` 统一把 URL 对象 / `file://` 字符串转成路径（`fsArg`），支持 `readFileSync(new URL(…, import.meta.url))`；`fs/promises` 补 `chmod/chown/utimes/truncate/appendFile/symlink/readlink/open…`（修复 `fs.chmod is not a function`）。
- **新内建模块垫片**：`node:http`、`node:https`（`request` 明确报 ENOTSUP；`createServer().listen` 触发 `listening` 与回调）、`node:zlib`、`node:module`（`createRequire` 接入 `__a2a_require`）、`node:worker_threads`、`node:readline`、`node:stream/promises`、`node:assert` / `node:assert/strict`、`node:perf_hooks`、`node:string_decoder`、`node:vm`、`node:dns/promises`、`@opencode-ai/plugin`（`tool()` 透传）及裸名别名（`http`/`https`/`crypto`/`path` 等）。
- `emitters` 支持真实监听表（`on/once/off/emit`）—— `createServer().listen` 能触发 `listening` 事件。

## C. 自定义源在「自定义」分段不显示（`mobile/src/core/provider-plugins.ts`）

根因：社区 wasm 目录（`communityWasmCatalog`，14 条）已包含这 4 个插件 id（`workswarm-agent2api`、`scnet-agent2api`、`agent2api-wasm-deveco`、`agent2api-wasm-phanthy`）。`mergeProviderPlugins` 先放社区条目（`put`），处理 `customSources` 时 `if (item && !byId.has(item.id)) put(item)` 发现 id 已被占用就整条丢弃 → 自定义源自己的 4 条（`插件源`页 `entryCount=4`）永远进不了列表 → 自定义分段 0。
修复：自定义源显式列出的条目若与已有条目 id 冲突，**把该条目的来源信息改写为 `custom_source`（sourceKind/sourceId/sourceName）**，数据字段沿用先到的目录条目；这样它落入「自定义」分段（同时不再重复出现在「社区」计数里）。

## D. 验证

- 本地 Node vm 模拟真实 iOS 宿主（真实 prelude + bundle + rewrite；Rust 桥与 `bridges.rs` 同语义）：
  - **全部 64 个 `opencode-*` 提供商插件：64/64 INIT 成功并注册 providers**（含此前失败的 gemini-web、autoclaw、minimax、magnific、agy-cli、factory、zcode、catpaw、gcp-ai、gemini-acp、gemini-decision、opendesign 等）。
  - 其它 `magpie-*`（magnific-api）与 `inferyard` 亦通过。
  - `agent-*` / `middleware-*` / `gateway-*` / `page-*` / `tools-*` / `hooks-*` 属于 Magpie 桌面的其它类别（非 OpenCode 提供商插件），宿主 provider 加载器（`host/entries.mjs` 上游代码）按设计返回「Package has no OpenCode provider entry / No compatible OpenCode (v1/v2)」；`page-skill-usage`/`page-usage-tree` 等页面插件不作提供商加载。`tools-goanyapi`/`tools-search1api` 为 TypeScript 源码（QuickJS 无 TS 编译器 → `unsupported`）。
  - 多插件同宿主：AStudio + Gemini 网页版 + Comate + AutoClaw + CatPaw + GCP AI 六个同时 INIT 成功（7 个 providers，含 autoclaw-cn）。
- 移动端单测 678/678；`tsc --noEmit` 通过；`vite build` + `i18n/build.mjs` 重建产物。
- Rust 侧本轮未改 `.rs`（oem.3 已含宿主握手/关闭修复）。
