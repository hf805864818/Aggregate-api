<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# PRD · 全量功能清单（勾选即完成）

> 验收口径：每项都要能在真机走通，且错误/空态/加载三态齐全。
>
> **勾选口径（2026-12-11 复核）**：
> - `[x]` = 仓库内能核到「实现 + 测试/契约」，可作为真机验收的前置条件已满足；
> - `[ ]` = 未达验收，行尾注明卡在哪；
> - `不做` / `待评估` = 明确排除或尚未定案，见文末「不做项」。
>
> **真机验收单独记账**：本仓库的 CI 不跑 iOS / Android 真机，凡标注「真机 NOT RUN」的项，
> 勾选不代表已上设备，只代表代码与测试齐备（依据：`platform/ios/KeepAlive/README.md`、
> `platform/android/README.md` 第 9 节）。
>
> **i18n 验收项：缺译 0**（2026-12-11 新增）。`node scripts/i18n-check.mjs --max-missing 0`
> 必须绿 —— 实测 en / ja / ko / pt-BR 各 0 条缺译（zh-Hant 是生成式语言，空值由 `build.mjs`
> 生成，不计缺译）。门禁在 `.github/workflows/i18n-check.yml`，阈值已从 873 收紧到 0，
> 只许降不许升：新增键却不补译文 → 计数上涨 → 立刻失败。

## P0 核心
- [x] F1 账号管理：列表/筛选/批量/启停/详情/限流/导入导出 —— `api/accounts{,_list,_batch,_sort,_usage,_export}.rs` + `core/account_store`（87 文件/子目录）+ 单测
- [x] F2 模型管理：列表/定价/别名/映射/启用开关/在线测试 —— `api/model_manage.rs`、`model_pricing.rs`、`model_meta.rs`、`model_test.rs` + `core/model_rules`
- [x] F3 网关 Key：增删改/用量/限额 —— `api/keys_api.rs` + `core/key_usage.rs` + `db/schema_api_key_usage.sql`
- [x] F4 请求与日志：列表/详情/清空/级别/实时 —— `api/logs_api.rs`、`debug_api.rs`、`live_progress.rs` + `ui/css/page-{logs,requests}.css`
- [x] F5 设置：网关连接/监控/外观/更新/数据库/OAuth/密码 —— `api/config_api.rs`、`panel_oauth.rs` + `ui/css/page-settings.css` + `docs/reset-admin.md`
- [ ] F6 双形态：本机/远程 + 首装引导 + 切换 + 数据隔离 —— **部分**：远程档案（`/api/profiles*`）、首装向导、`g{generation}` 缓存隔离已落地；`kind=local` 也已可用（按 `LocalGateway` 的 `supported && available` 判定，不可用时按 `reason` 说明是「未内置插件 / 库未链接 / 网页形态」，见下方「S2 进度」）
- [x] F7 插件商店：提供商/网页提供商/脚本插件（安装/更新/启停/诊断） —— `core/plugin_host`（431 文件/子目录）+ `ui-shared/plugins-script-*.tsx` 一族 + `docs/plugin-development.md`
- [x] F8 插件宿主：6 端点 + Worker 客户端（Magpie 可装可跑） —— `api/plugin_{store,login,tasks,permissions,...}.rs` + Magpie 社区分发源（218 处引用）

## P1 全量
- [ ] F9 Routing 工作台（8 子页） —— 工作台本体已落地（`ui/css/page-routing-workbench.css` + `i18n/*/routing.json`「路由工作台」）；**「8 子页」未逐项核对**，子页清单需 UI 走查后回填
- [x] F10 维护面板 —— `api/maintenance.rs` + `core/maintenance` + `ui-shared/maintenance-*.tsx`
- [x] F11 云同步（预设/上传/下载/冲突） —— `core/cloud_sync`（12 文件/子目录，含 `manifest.rs` 版本兼容校验）+ `api/cloud_sync.rs` + 单测
- [ ] F12 备份/恢复/导出/导入/数据存储/重置库 —— **部分**：备份/恢复（`api/backup_api.rs`、`core/backup.rs`）、账号导出/导入（`accounts_export.rs`、`import_sources.rs`）已落地；**「数据存储 / 重置库」无独立入口**（全仓仅本 PRD 提到），待评估
- [x] F13 自定义提供商 —— `core/custom_providers` + `api/custom_providers.rs` + `ui/custom-provider-ui.js`
- [x] F14 转发 —— `core/upstream`（76 文件/子目录）+ `api/chat.rs`（流式透传 / 非流式聚合）；账号级转发不发送鉴权头（`i18n/*/account-settings.json`）
- [x] F15 Prompt 管理 —— `core/prompt` + `api/prompt.rs`、`prompt_rules.rs`
- [x] F16 脱敏 —— `core/privacy`（16 文件/子目录）+ `core/sanitize` + `db/schema_privacy_redaction.sql`
- [x] F17 账号限流/熔断可视化 —— `core/limiter`（8 文件）+ `core/runtime_capacity` + 账号「熔断中 · 剩余 {n} 秒」文案
- [ ] F18 短信登录/改密/连接安全/更新代理 —— **部分**：短信登录（`ui-shared/plugin-login-sms.tsx`）、连接安全（`i18n/*/{settings,update}.json`）、更新代理（`i18n/*/update.json`）有实现；**「改密」只有 `docs/reset-admin.md` 的 CLI 重置，App 内改密未做**
- [ ] F19 网格布局/紧凑路由/主题 —— **部分**：主题（`i18n/*/settings.json`「主题」）、紧凑路由（`core/compact_routing`）已落地；**「网格布局」全仓仅本 PRD 提到**，待评估

## 平台层
- [ ] L1 后端选择器（四态 + Pulley 实验） —— **待评估**：仓库内无四态选择器实现，`Pulley` 仅见于 `docs/ADR-001` 讨论（代码里 `pulley` 是 wasmtime 的解释器 crate，与本项无关）
- [ ] L2 源层（自建目录/直连/回退/完整性） —— **部分**：`core/local_direct`（11 文件）+ `db/schema_source_stats.sql` 已落地；「自建目录 / 回退 / 完整性校验」未逐项核
- [x] L3 安全基线（CORS/setup/env 清洗/凭证裁剪） —— `api/cors.rs` + `core/sanitize` + `bin/agent2api-server.rs` 的 fail-closed 安全闸门
- [x] L4 发布（通道/版本/回滚） —— `platform/release/VERSIONING.md`（12 处版本字段 + OEM tag 通道）+ `docs/release/RELEASE.md` + `core/update`（24 文件/子目录）
- [x] L5 数据（迁移链 1→`SCHEMA_VERSION`（由 `schema_tests` 守护），当前 51 / fail-closed / 云同步校验） —— `db/schema.rs:495` `SCHEMA_VERSION = 51`；`db/schema_tests.rs` 的 `every_supported_schema_version_can_upgrade_without_losing_accounts` 逐版本迁移并保数据；`access::set_v1_fail_closed`；`core/cloud_sync/manifest.rs` 校验远端库版本

## 签名安装专项（当前中心）
- [ ] S1 音频保活壳（AVAudioSession 静音循环 + 中断恢复 + watchdog） —— 代码与文档齐备（`App/KeepAlive/{AudioKeeper,KeepAliveState,KeepAliveWatchdog,SilentWav}.swift` + `platform/ios/KeepAlive/README.md`）；**真机 NOT RUN**，上设备后勾
- [ ] S2 定位兜底（Always 权限，可选） —— **不做**，理由见「不做项」
- [ ] S3 常驻等级 UI（系统级/进程级/前台） —— 等级模型与 UI 已落地（`KeepAliveState.Level` + `mobile/src/views/KeepAliveSection.tsx`）；系统级/进程级分档未真机验证
- [ ] S4 Pulley 真机验证（决定签名 IPA 能否跑 provider 插件） —— **待评估**，依赖 L1 定案

## S2 进度（双形态）

- **已完成**：schema v47 `profiles` 表（部分唯一索引保证单一生效）、`core/profiles.rs`
  存储层（创建 / 更新 / 删除 / 激活 / 代数 / 密钥封存）、`/api/profiles*` 五个端点。
- **已完成（补充）**：首装向导与设置页切换（UI，产物经 frontend-artifacts 校验）、
  按代缓存隔离（键 `g{generation}:{scope}`，旧代 7 天清理）。
- **已知缺口**：档案密钥复用 Accounts 密钥域（S-31）。
- **已补齐**：
  - `kind=local` **已可用**，不再是占位：建档前先 `ensureLocalGateway()` 把本机网关拉到 `running`（上限 10s，起不来就整段失败并说清原因），再建 `kind=local` 档案。可用性按 `LocalGatewayStatus` 的 `supported && available` 判定，不可用时按 `reason` 分三种说法：`plugin`（安装包没内置插件）、`library`（iOS 缺 `libagent2api_server.a` / Android 缺 `libagent2api_server.so`）、`web`（网页形态没有本机网关）——见 `mobile/src/core/local-gateway.ts` 与 `views/ProfileOnboardingView.tsx`。
  - `/api/profiles*` **角色校验已落地**（S-32 fixed）：读 = 任意已认证；写 = 面板管理员会话 / 桌面壳本机会话，或 `role=admin` 的网关 Key（受限 Key 403）。判定集中在 `api/profiles.rs` 的 `guard` / `resolve_actor` / `may_proceed`，单测 `may_proceed_matrix`。
- **验收判据**：①同一时刻只有一条 active；②切换后 generation 自增；③列表不回密钥；
  ④删除生效档案被拒绝；⑤首装二选一可完成并进入主界面。

## 不做项（明确排除，不是待办）

- **S2 定位兜底（Always 授权）**：不做。音频常驻已由 `UIBackgroundModes: audio` 承担，
  再叠显著位置变化等于向系统多要一份后台能力，收益是「被杀后能被定位事件拉起」，
  代价是后台定位的功耗与隐私口径 —— 与「用户不知情的伪装已经够多了」这一条冲突。
  真要提升存活率，优先做 WebContent 进程终止后的重载（见 `AppDelegate.swift`
  的 `KeepAliveBridgeViewController`），而不是加权限。
- **Android 开机自启（`RECEIVE_BOOT_COMPLETED`）**：不做。理由与替代方案写在
  `platform/android/README.md`「不做：开机自启」一节 —— 核心是用户预期（没打开 App 就
  联网关）与省电（Doze / App Standby 会掐网络，Android 15+ `dataSync` 前台服务还有 6 小时上限），
  以及「常驻等级不能宣称系统级」的口径一致性。
- **网格布局（F19）**：待评估 —— 仓库内没有对应实现，先确认是否仍是需求再排期。
- **数据存储 / 重置库（F12）**：待评估 —— 目前只有安装文档里的删库流程，没有 App 内入口。
