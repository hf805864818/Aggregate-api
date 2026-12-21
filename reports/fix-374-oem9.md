# 3.7.4-oem.9 手机端通用登录 WebView

## 改动

- 新增手机端通用登录模型 `desktop-tauri/mobile/src/core/mobile-login-model.ts`：
  - 识别网关侧插件自启浏览器（`browserMode=plugin` 且无内嵌窗口标记）、内嵌窗口 OAuth、本机客户端读取；
  - 手机端默认登录方式选择：优先 App 内 OAuth，其次粘贴 Cookie / 令牌 / API Key；
  - 从 `loopbackTargets` 与 `authUrl`（含 hash 路由）的 `redirect_uri` 推导回调目标；
  - 识别回环 / 自定义协议回调；识别 Cookie 型流程（`cookieCapture`、`captureCallback=false`、内嵌窗口回退）；
  - 按插件声明的 `allowedHosts` 过滤 Cookie 并生成 Cookie 请求头，限制长度与过期项。
- 重写 `desktop-tauri/mobile/src/core/mobile-browser-login.ts` 为通用 `openInAppAuth` 桥接；
  仅保留 `antmaas`（Magpie `opened:true`）的官方登录页映射兜底。
- `desktop-tauri/mobile/src/core/api.ts`：`startDynamicLogin` 增加 `mode?: 'external' | 'embedded'`；
  `DynamicLoginStart` / `DynamicLoginMethod` 补全 `allowedHosts`、`cookieCapture`、`captureCallback`、`loopbackTargets` 等字段。
- `desktop-tauri/mobile/src/core/login-browser-hint.ts`：保留旧提示并新增手机端判定与提示；
  修复 `desktopOnly` OAuth 被当成「本机客户端导入」而禁用的逻辑。
- `desktop-tauri/mobile/src/views/CheckinAndAddSheets.tsx`：
  - 手机 App 内对 OAuth / desktopOnly / embeddedOnly 方式以 `mode: 'embedded'` 发起；
  - 插件自启浏览器方式不再点击后才去找 Chromium，直接提示可用替代方式；`antmaas` 提供 App 内登录页兜底。
- `desktop-tauri/mobile/src/views/MobileInteractionPanel.tsx`：
  - 新增「在 App 内登录」；回调型回传 `/api/session/login/callback`，支持 `nextUrl` 多步与 `retryable`；
  - Cookie 型回传声明域内 Cookie 到同一 flow。
- `desktop-tauri/mobile/src/views/MobileManagedLogin.tsx`：托管登录步骤支持 App 内授权并提交 `callbackUrl` 到 `/api/session/login/interaction`。
- Android `MobileBrowserLoginPlugin.java` / iOS `MobileBrowserLoginPlugin.swift`：
  - 原生 WebView 容器支持 `openAuth`：导航拦截回环 / 自定义协议 / 目标回调；
  - `window.open` 同窗口处理；Cookie 型按 `allowedHosts` 读取；超时、取消、清理 Cookie；iOS 使用 `nonPersistent` 数据存储。
- 新增单测 `desktop-tauri/mobile/test/mobile-unified-login.test.mjs`（7 项）。

## 验证

- `tsc --noEmit`：通过。
- 手机端全量单测：712 项通过，0 失败。
- `vite build`（web）：通过，已刷新 `desktop-tauri/ui/m/mobile.js` 与 `desktop-tauri/ui/sw.js`（版本号写入 `3.7.4-oem.9`）。
- 未运行 Android Gradle / iOS Xcode 原生编译（本机无 Android SDK / Xcode）；原生 Java/Swift 未做真机验证，只做了静态检查与括号配平。

## 已知边界

- `kuku` / `dumate` / `doubaowork` / `monkeycode(-intl)` / `wps-lingxi` 走通用 Cookie 抓取；
  具体登录页的验证码、扫码与地区风控取决于官方页面在手机 WebView 中的表现，需真机复测。
- `deepseek-web` 页面登录需要读 `localStorage` 令牌，仍引导使用「粘贴网页访问令牌」。
- `antmaas` 的 App 内兜底依赖登录页映射，仍需真机验证支付宝 SSO 在 WKWebView 内的表现。
- 本轮未修改上游 README / 安装文档；产物名称随版本变化为 `Agent2API-3.7.4-oem.9.apk/.ipa`，待新版本发布后随 Release 附件校验。
