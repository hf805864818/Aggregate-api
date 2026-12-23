# OEM 更新提示与本机网关切换修复（基于 oem.11 源码）

## 1) 手机/OEM 更新检查
- 根因：OEM 仓库未在官网 CDN releases.json 中；GitHub /releases/latest 仍指向旧 oem.9；installer_url / download_url 只认官网/CDN，GitHub Release 附件被过滤为 androidAsset=null / iosAsset=null；移动端要求 asset 非空才显示更新。
- server/update/check.rs：OEM 仓库直连 GitHub Releases 列表并按 semver 选最高 OEM Release，不再依赖 /releases/latest；pageUrl 保留 GitHub OEM Release tag 地址。
- server/update/website.rs：精确放行 GitHub OEM Release 附件 URL（Agent2API-*.apk / *.ipa / SHA256SUMS），并放行 GitHub 资产签名重定向域名；download_url / parse_installer_url / request 接入。
- server/update/integrity.rs：OEM 仓库 digest 回退直连 GitHub release tag API，确保下载校验。
- mobile/core/updater.ts + views/SettingsView.tsx：允许 OEM GitHub URL 与 Release 页面；新增 noAsset 状态，有新版本但当前平台无资产时明确提示并可打开发布页。

## 2) 切换到本机网关误入首装页
- 根因：App.tsx 用 profiles.length === 0 作全局首装门禁；本机网关首次 /api/profiles 为空，切换后被强制送入 ProfileOnboardingView，且默认 gateway 模式。
- 修复：onboarding.ts 增加 profileGateCompleted 持久标记；App.tsx 只在未完成过接入且 profiles 为空时强制首装；store.ts 在读到非空 profiles 或显式切服务器后置完成标记；selectServer 改为 async，切本机前 ensureLocalGateway 并清 setupPending；ProfileOnboardingView 在当前为本机地址时默认 local 模式。

## 验证
- tsc --noEmit：0 错误；手机端单测 731/731；vite build web/apk 通过并重建 ui/m/mobile.js、ui/sw.js。
- Rust cargo check：本机 NOT RUN（缺 dlltool），由 CI 验证。
