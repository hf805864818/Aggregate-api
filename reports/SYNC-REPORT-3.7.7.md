# OEM 同步官方 v3.7.7 报告（本地工作区）

日期：2026-12-29
上游：aimod-cc/Agent2API v3.7.7，tag commit ea45a84f8f46a11a1811a8cfd66745136d0041ec（2026-12-27）
本地 base：官方 v3.7.5 快照 _official/3.7.5
ours：oem13-src（3.7.5-oem.15，公开 Release 496184901 / tag oem-v3.7.5-oem.15）
theirs：oem16-sync/v377（v3.7.7 tar 快照）
合并输出：oem16-sync/merged

## 官方 v3.7.6 / v3.7.7 主要新增
- v3.7.6（da471ecf）：模型测试后台任务、账号网页抓取、积分过期拆分、通用插件宿主能力（desktop_launch isolated/desktop-credentials/pow/webview_capture）、桌面稳定性修复；插件商店/注册表/store 等改动。
- v3.7.7（ea45a84f）：
  - OpenAI 标准语音转写 `/v1/audio/transcriptions`，桌面/手机 TTS 与转写连通测试；
  - 全局 IP 白名单（管理面板/网关/全局，网段、本机豁免、防自锁、环境变量合并、误锁旁路），`panelIpWhitelist`；
  - Windows 本机新版 Antigravity 桌面端独立窗口多开（隔离登录态/共享技能规则MCP）；
  - 插件最低主程序版本兼容预检（`hostCompatible`/`upgradeAppRequired`/`minAppVersion`/`compat`）；
  - 手机端账号额度卡片重做、分组额度汇总、批量查询进度、用量任务 store；
  - WorkBuddy 单账号异常自动降级优先级与换号；
  - 管理员登录后默认关闭 API Key 管理接口、独立开关/环境变量，新建 Key 最小长度16；
  - 其他性能/修复与文档更新。

## 合并范围统计
- 上游 v3.7.5→v3.7.7 变更文件（A vs B）：新增123、修改395、删除82，共约600条改动。
- 合并目录文件：3000+；OEM 手机端 68 个测试文件全部保留，245 个 mobile src 文件全部保留；A2A 保护标记51组全覆盖（合并后52组）。
- 生成物全部重建：mobile Vite（2.57MB mobile.js/61.89kB css）、desktop ui-islands（ui.js/ui.css/login.js/float-island.js/css + 82 chunks）、i18n 23域/5语/zh-Hant opencc 11202条人工覆盖4988条。

## 冲突解决摘要（重要）
### 前端
- mobile/src/App.tsx：保留 ChatView 保活 + accounts-batch/group/transfer 分支，AccountDetailSheet 合入 upstream initialQuotaTab。
- mobile/src/core/api.ts：导入合并 OEM+CreditExpirySummary；保留 OEM UsageSnapshot 并合入 upstream DailyBurn*/GroupBalanceData 类型；去重 balanceQuery/accountFeatures 属性。
- mobile/src/core/store.ts：保留 OEM 导入（hasStoredCredential/keepalive/local-gateway/profiles）；account-detail 合入 initialQuotaTab。
- mobile/src/core/usage-controller.ts：类型导入修正（UsageQueryTask 来自 ui-shared）、snap.dailyBurn/queries 断言。
- mobile/src/main.tsx：保留 OEM runtime compat 安装并追加 upstream quota.css import。
- mobile/src/ui/icons.tsx：保留 image/file/paperclip/download，同时合入 gauge/monitor；修复 download case 的闭合标签。
- mobile/src/views/AccountSheets.tsx：保留 OEM 旧 useEffect/usage state/usageBusy/handleQueryUsage、legacy usage card、Codex/ZCode 等；合入 upstream useUsageStore/AccountQuotaDetailCard/parseMobileQuota/supportsAccountUsage/quota 任务变量；补齐丢失的 `usage`/`usageBusy` state、`UsageRow`/`fetchAccountUsage` 导入，重复导入去重，upstream quotaBusy 重命名以避免冲突。
- mobile/src/views/AccountsView.tsx：保留 OEM 分组/批量/每日消耗/排序完整渲染与 accountPrefs 过滤；合入 useUsageStore、AccountQuotaSection、GroupQuotaHeader、BatchQuotaBanner 等 upstream 逻辑；修复缺失 usageState、UsageRow 导入、重复分组字段与残留 upstream result 声明。
- mobile/src/views/CheckinView.tsx：保留 CheckinMakeupPanel 导入并合入 CheckinVoucherCard。
- mobile/src/views/ForwardingSheets.tsx：保留 OEM Key 编辑器、模型范围/别名 imports；并入 upstream ModelTestSheet 与 ProtocolType/选项；补齐 testModelOnline、ModelTestResponse、ModelTestImageView、formatDuration 等 imports。
- mobile/src/views/ModelsView.tsx：保留 OEM 模型卡片（批量选择/指纹/测试等），合入 upstream 新增 speech/transcription 能力标签。
- mobile/src/views/SettingsSheets.tsx：保留 OEM LogsSheet 实现与 RequestsSheet 独立导出（./RequestsSheet）。
- mobile/src/views/SettingsView.tsx：保留 OEM 分组合计过滤/账号隐藏名字开关，并合入 upstream 切换桌面网页入口（!packaged）。
- desktop-tauri/ui/i18n/**, ui/m/**, ui/sw.js, ui/islands/**：先临时取 ours，再全部由本地依赖重新生成；i18n-src 48 个冲突 JSON 三方合并（OEM优先+上游新键）。
- desktop-tauri/i18n/scan.mjs：domains 字符串数组合并 OEM+上游（accounts 73、add-account 29、models 14）。

### Rust 后端
- server/http.rs：
  - 冲突路由块保留 OEM plugin_routes 唯一注册（含 /api/plugin-store/* 与 upstream 新插件路由；避免 `/api/plugins/*` 重复注册 panic）；删除 panel_router_inner 中 upstream 重复插件路由段。
  - 保留 OEM `user_key_may_access` 与 `USER_READ_PATHS`；合入 upstream `is_management_path`/`is_high_risk_management_path`/`check_management_auth`/`enforce_panel_ip_whitelist`/`record_gateway_auth_outcome`。
  - `require_api_key` 改为上游 check_management_auth 决策流；在 check_management_auth 三个分支补回 OEM `role=user` 的 API Key 管理接口 403 门禁（management_access_denied），保留受限 API Key / API Key 管理开关 / 高危路径规则。
  - 测试 api_keys::add 补 KeyRole::Admin 参数。
- server/api/panel_events.rs：保留 OEM API Key role 判定（非 admin 拒绝）+ upstream authorized_for_test 测试辅助函数；导入 access/model_access。
- server/core/plugin_host/catalog.rs：融合 OEM `mark_unversioned_official` 与 upstream `evaluate_compatibility_for_version`/`apply_host_compatibility_for_version`/`select_catalog_release`；`snapshot_from_state` 同时调用两者；合并双方测试并为两处拼接补闭合 `}`（函数边界/测试边界）。
- server/core/plugin_host/operations.rs：保留 OEM 无版本官方目录 `resolve_release_platform` 版本/平台解析（支持 `latest_release`），并入 upstream entry hostCompatible/upgradeAppRequired 预检（保留 OEM 无版本路径）。
- server/core/plugin_host/store.rs：测试 PackManifest 补 `min_app_version: None`。
- server/db/schema.rs：保留 OEM `voucherClientId`/`voucherClaimedMap` 并加入上游 `panelIpWhitelist`。
- server/core/upstream/mod.rs：OEM `forward_assistant_chat` 调用补 upstream 新增 `transcription=false` 参数（9 参数签名）。
- server/native_gateway_tests.rs：`h.key` 调用补 role 参数 "admin"。

### 版本与未发布状态
- 版本统一保持 3.7.5-oem.15（package.json×3、Cargo.toml×2、tauri.conf.json、mobile package-lock、Cargo.lock），未擅自改 3.7.7 / OEM 版本。
- 未推送 main/beta/tag，未修改任何 Release/公开产物。旧公开 Release 仍 3.7.5-oem.15(3e356534/2774fe71 期间公开版本)。

## 验证结果（Observed）
- `desktop-tauri/mobile`: `tsc --noEmit` exit 0；`node --experimental-strip-types --test test/*.test.mjs` 764/764 pass。
- `desktop-tauri/mobile`: `npm run build` 成功（tsc+vite，2.57MB JS）。
- `desktop-tauri/ui-islands`: tsc exit0；`npm run build` 成功（主包/login/float-island，82 chunks）。
- `desktop-tauri/i18n`: `node build.mjs` 成功，zh-Hant opencc 11202 条/人工4988；根 `scripts/i18n-check.mjs --max-missing 0` exit0（缺译0）。
- `cargo check --manifest-path .../server/Cargo.toml --lib --locked`: exit0（4m35s）。
- `cargo test --manifest-path .../server/Cargo.toml --lib --locked --no-run`: exit0（16m14s）。
- 选中 Rust 测试：panel_events/catalog/operations/api_keys/user_key_read_tests 19 passed；管理认证矩阵1 passed。
- 注：本地 Rust cargo check 需 PATH 含 `%USERPROFILE%\.cargoin` 与 `C:
elaxin-build	ools\w64devkitin`（dlltool）。未跑整机 Android/iOS 交叉编译、未推仓库、未重新发布 APK/IPA。

## 后续步骤（需用户确认后再做）
1. 审阅本报告与 `docs/oem-sync-protected.md` v3.7.7 段；
2. 确认发版版本号与更新日志（核心更新/其他更新）；
3. 按 OEM 渠道发布流程提交 main/tag（oem-v3.7.5-oem.16 或后续）并触发构建，最终核对 APK/IPA/SHA256SUMS 与公开 Release。


## 写回结果
- 合并结果已同步写回 `oem13-src`（原 oem13-src 备份于 `oem16-sync/oem13-before-sync`），共 3932 文件，文件集合与合并目录一致。
- 写回后再次确认 `oem13-src/desktop-tauri/mobile` tsc=0、单测 # tests 764 / # pass 764 / # fail 0。
