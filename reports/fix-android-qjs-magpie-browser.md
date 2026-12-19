# 3.7.3-oem.2：Android QuickJS、Magpie 自动刷新、浏览器登录自动降级

## 1. Android 端内嵌 QuickJS（Magpie 脚本插件）
- `plugin_host/script/bun_config.rs`：`Engine::current()` 的 `#[cfg(target_os = "ios")]` 扩展为 `any(target_os = "ios", target_os = "android")` → Android 本机网关也选 `Engine::Qjs`（不再尝试 Bun）。
- `plugin_host/script/host_qjs.rs`：真实 `imp`（rquickjs 进程内引擎）、`bridges`（digest/hmac/random 等桥）、非嵌入桩的 cfg 从 iOS 扩展到 `any(ios, android)`；`super::bridges::random_bytes` 路径保持。
- `plugin_host/script/bun.rs`：单测 cfg 同步扩展；`ensure()` 对 `Engine::Qjs` 直接返回 `<embedded>/script-engine/quickjs`，不再联网下载 Bun。
- `runtime.rs` 原本就按 `Engine::current() == Qjs` 决定 `embedded_engine`（→ `Host::new_embedded_engine`），手机端 `scripts.runtime.engine === 'qjs'` 文案判断通用，无需再改。
- Android 的 `libagent2api_server.so`（aarch64-linux-android）由 `android-build` 的 `native-lib` job 交叉编译，已链接 rquickjs；本版起走 QJS 宿主，Magpie/OpenCode 脚本插件与 iOS 同能力（Intl polyfill、加密桥、ESM→CJS 改写器、`qjs_host_bundle.js` 均平台无关，随 server crate 编入）。

## 2. iOS 进入插件商城 Magpie 栏目不自动刷新 / 红色 DNS 弹窗
- 根因：`snapshot_store()` → `script::catalog::ensure_loaded()` 触发后台 `wake(false)`，但响应立即返回**当前缓存**；首次启动若网络未就绪导致首拉失败，`market_retry` 进入 5–60 分钟冷却，之后进入商城 `ensure_loaded` / `wake_for_page_open` 都被冷却挡住 → Magpie 列表一直为空，只有手动「刷新」走 `refresh_now(true)` 才会拉。手动刷新失败时（CDN + `agent2api.dev/api/plugins/community/catalog` 都 DNS 失败）红条照旧弹，但随后缓存已被另一次成功请求填上，看起来"报错却有内容"。
- 服务端 `script/catalog/refresh.rs`：新增 `EMPTY_WAKE_AT` 节流（15s）与 `wake_empty_throttled()`：当 `market`/`github` 缓存都为空时，`ensure_loaded` 与 `wake_for_page_open` 忽略失败冷却，强制 `wake(true)` 后台重拉（最多每 15 秒一次）。
- 手机端 `ProviderPluginsSection.tsx`：新增 Magpie 自动轮询 effect —— `items.length > 0 && sourceCounts.magpie === 0` 时每 1.2s→2.5s 静默 `load(undefined, true)`（GET `scope=store` 触发服务端补拉），最多 12 次；Magpie 条数 >0 即停止；期间空态显示「正在拉取 Magpie 目录…」。外层刷新重置计数。

## 3. 插件登录依赖电脑浏览器（AStudio 等）
- AStudio 的「浏览器登录（推荐，可多账号）」是插件自启本机 Chrome/Edge + CDP 抓登录态（`authorize` 返回 `opened: true`），手机端无法通过"打开系统浏览器"完成（插件不认系统浏览器会话），只能改用同插件的「粘贴 modelBearerToken」。
- `core/login-browser-hint.ts`：错误特征补 `找不到 Chrome`、`Chrome/Edge`、`*_CHROME_PATH`（ASTUDIO_CHROME_PATH 等）、`browserExecutable`；提示/兜底文案改为「粘贴令牌 / 网页令牌」或「API Key」。
- `views/CheckinAndAddSheets.tsx`：`handleStartOAuth` 失败且命中桌面浏览器特征时，自动切到下一个可用登录方式（非 desktop、非 `isDesktopBrowserLoginMethod`、无 unavailableReason），toast「该方式依赖电脑上的浏览器，已自动切换到「粘贴 modelBearerToken」」并清理当前流程状态，用户可直接粘贴令牌。
- 移动端测试 `plugins-missing-model.test.mjs` 更新文案断言并加 AStudio 错误样例；tsc + 697/697。

## 版本
3.7.3-oem.1 → **3.7.3-oem.2**（10 处版本文件同步，含 Cargo.lock 两条 workspace 版本）。
