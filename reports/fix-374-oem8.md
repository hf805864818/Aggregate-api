# 3.7.4-oem.8：手机端方案 2 — 内嵌 WKWebView/WebView 登录（Cookie 型插件）

## 能力
- 新增原生 Capacitor 插件 `MobileBrowserLogin`（iOS `MobileBrowserLoginPlugin.swift`：WKWebView + WKHTTPCookieStore；Android `MobileBrowserLoginPlugin.java`：WebView + CookieManager），打开插件登录页、轮询捕获登录 Cookie，命中判定后返回 `name=value; ...` Cookie 头。
- 新增 JS 桥 `mobile/src/core/mobile-browser-login.ts`：`BrowserLoginMapping`（登录页 URL / cookieHosts / requiredCookies）与 `openMobileBrowserLogin`；当前映射：`antmaas` → `https://maas.antdigital.com/console/token-plan-agent`，Cookie 判定 `authorization`（hosts: maas.antdigital.com / .antdigital.com / .alipay.com）。
- `CheckinAndAddSheets`：内嵌引擎下遇到 `browserMode=plugin`（电脑 Chrome/Edge 类）登录方式，除原红字提示外，如果该提供商已配置映射，显示「用 App 内登录页登录」按钮：打开 App 内登录页 → 抓 Cookie → 自动找该提供商的「粘贴 Cookie」方式提交并等待账号保存。
- iOS Xcode 工程新增 `BrowserLogin` group + `MobileBrowserLoginPlugin.swift` 编译引用；`AppDelegate.swift` 的 `KeepAliveBridgeViewController.capacitorDidLoad` 注册该插件；Android `MainActivity` 注册 `MobileBrowserLoginPlugin.class`。
- i18n 新增 6 个键（en/ja/ko/pt-BR）。

## 边界
- 只覆盖 Cookie 型插件（MaaS 已配映射；KukuAI/Today 等未知登录页仍需补映射：登录页 URL + 成功 Cookie 名）。
- 原生代码只读 Cookie（WKHTTPCookieStore / CookieManager），不改写页面；MaaS 支付宝 SSO 在 WKWebView 内可能触发风控/滑块，失败走原提示改用粘贴 Cookie。
- 仍需真机验证：iOS `ios-build` / Android `android-build` CI 编译通过（本机无 Xcode/Android SDK 本地编译）。
- 版本 3.7.4-oem.8；重建 mobile.js/sw.js；单测 705/705。
