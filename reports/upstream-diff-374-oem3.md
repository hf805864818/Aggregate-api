# Aggregate-api 与上游 aimod-cc/Agent2API 差异完整性报告

- 上游基线：`aimod-cc/Agent2API` tag **v3.7.4** · commit `ba2afa31f8b6f81df4b37682f774e7399563aa49`
- 我方基线：`hf805864818/Aggregate-api` main · commit `fd3fb40ac4f8c3c841c2ca3916e0a79577bf83c7`（版本 `3.7.4-oem.3`）
- 对比方法：下载上游 v3.7.4 与我方 main 源码逐文件哈希 + 逐 hunk/符号级 diff；再按 mobile / server / ui-islands+ui-shared / tauri+ci+docs / only_upstream 五个方向分给 4 个子代理并行核对。
- 总览：两仓文件树对比：上游 2944 文件、我方 3314 文件；**双端同哈希 2587**、**双端不同 319**（去 i18n/构建产物后的源码差异 185）、**仅我方有 408**（OEM 定制）、**仅上游有 38**（12 源码/单测 + 26 构建 chunk）。

## 一、结论速览

| 类别 | 结论 |
|---|---|
| 服务端 Rust（server 76 文件） | **无真实功能缺口**。schema v47–v52 已顺延为 v53–v58；OEM 的 lanPanel / model_test_key / 系统提示词 / provider_loop 绝对路径等均为等价或更严格实现 |
| 手机端 mobile（48 文件） | **无真实缺失**。符号级“缺失”均是 OEM 拆文件/挪位置（RequestsSheet.tsx、models-test-sheet.tsx、models-catalog.ts、assistant-chat.ts、proxies.ts），且多为上游超集 |
| UI 前端 ui-islands/ui-shared（45 文件 + 12 仅上游源码/单测） | **有真实缺失**：6 组上游 v3.7.4 新功能前端整块未同步（后端已就位） |
| Tauri bridge / 远程启动（bridge.rs、web_shim.rs、desktop_launch.rs、tauri.conf.json） | **有真实缺失**：8 个 bridge 包装、远程桌面启动 warnings 解析、deep-link schemes 配置缺失 |
| CI / 文档（ci 2 + docs 14） | 轻度滞后：i18n check.mjs 维度未跑、provider/plugin 协议文档缺 4 段、install 六份缺 TLS 说明、根 package-lock 版本滞后 |
| 仅我方独有（408） | 全部为 OEM 定制（mobile OEM 172、platform 本机网关 59、mobile 测试 57、server OEM 26、reports 21、docs 17、.github 11、mobile 原生 10 等），非缺失 |

## 二、真实缺失：按优先级

### P0 / 高优先级

#### 1) 模型定价「按积分」成本模式（前端整套缺失，后端 API 已就位）
- 影响：上游 v3.7.4 支持在模型定价里选择「自动 / 按价格 / 按积分」并填自定义积分倍率；我方 ui-islands 前端不认 `costMode`，自定义积分模型在桌面上显示错误单价，也改不了。
- 缺失清单（子代理 cmp-ui 已附上游 file:行 证据，见 `_cmp_out_ui.json`）：
  - `desktop-tauri/ui-islands/src/islands/model-pricing.ts`：缺 `CostMode`、`CreditRateSource`、`EffectiveCreditInfo`、`costModeOf`、`parseUpstreamCreditRate`、`formatCreditMultiplier`、`effectiveCreditRateOf`、`creditSourceLabel`、`validateCreditRateInput`。
  - `model-pricing-dialog.tsx`：成本模式分段选择 + 自定义积分倍率输入 + payload `costMode/creditRate`；`models/models-drawer-tabs.tsx`：定价页签同上。
  - `models-cells.tsx`：倍率列不认自定义积分倍率；成本列不认 `costMode=credit`。
  - `models-page.tsx`：提交/保存路径未带 `costMode/creditRate`。
- 合并建议：从上游 v3.7.4 对应文件整体拷回，再做 OEM 差异 hunk 校验（注意 `models-page.tsx` 我方有 OEM 指纹卡片布局等改动，需三方合并）。

#### 2) 行为指纹持久化 + 指纹列（前端缺失）
- `model-fingerprint-store.ts`：缺 `SavedFingerprintRecord`、`LastFingerprintBadge`、`getFingerprintRecords/saveFingerprintRecord/deleteFingerprintRecord` 存取、`loadPersistedFingerprints`、`isFingerprintStale`、`clearLastFingerprint` 等。
- `models-panel-state.ts`：`COLUMNS_SCHEMA_VERSION` 2→3、`DEFAULT_COLUMNS` 缺 `fingerprint` 列。
- `models-cells.tsx` / `models-page.tsx`：缺 `fingerprint` 列渲染/列头。
- `model-test-dialog.tsx` / `models-batch-test-dialog.tsx`：仍为内存态、不落库。
- 桥接：`desktop-tauri/src-tauri/src/bridge.rs` 与 `server/src/web_shim.rs` 缺 3 个包装（上游 bridge.rs:441-443、web_shim.rs:2112-2114）——见 P0-4。

#### 3) 会话粘滞「强制改绑」（前端缺失）
- `routing-sticky.tsx` 我方仅 84 行 vs 上游 300 行：缺 `StickyRebindDialog`、candidateStateBadge、stickyKeyLabel、Key 徽标、搜索扩展 `apiKeyName/apiKeyPrefix`。
- `routing-types.ts`：缺 `StickyCandidateState / StickyCandidate / StickyCandidatesResponse / StickyRebindResult`，`StickyEntry` 缺 `candidateId/memberId/apiKeyId/apiKeyName`。
- 桥接：`bridge.rs` / `web_shim.rs` 缺 `getRoutingStickyCandidates`、`rebindRoutingSticky`（上游 bridge.rs:498-499、web_shim.rs:2201-2202）。后端 `api/routing_workspace.rs:567/615` 我方已与上游同哈希。

#### 4) Tauri bridge / web_shim 缺 8 个上游 v3.7.4 新增 API 包装
| 包装 | 上游位置 | 我方 |
|---|---|---|
| `getFingerprintRecords` / `saveFingerprintRecord` / `deleteFingerprintRecord` | bridge.rs:441-443；web_shim.rs:2112-2114 | 缺 |
| `getRoutingStickyCandidates` / `rebindRoutingSticky` | bridge.rs:498-499；web_shim.rs:2201-2202 | 缺 |
| `stopCheckinAll` / `startCheckinAll` / `getCheckinStatus(/api/accounts/checkin/status)` | bridge.rs:661-665；web_shim.rs:2281-2286 | 缺 |
- 另 `web_shim.rs:733` POST 白名单缺 `/api/accounts/checkin/start|cancel`。后端路由（http.rs:618-619、952-953；api/accounts.rs:462-465）我方均在。

#### 5) 远程桌面启动 warnings（Rust 远端层缺失）
- `desktop-tauri/src-tauri/src/remote/desktop_launch.rs` 缺 `RemoteOperation.warnings: Vec<local::LaunchWarning>`（上游:121）、状态 JSON `"warnings"`（:208）、`fn parse_remote_warnings()`（:382-406，≤8 条 / code 小写+数字+`_-`≤64 / message≤512 / action 仅 `relogin`）、`prepare()` 的 `parse_remote_warnings(checked.get("warnings"))`（:617,647,648）、构造字段（:795）、恢复路径 `Vec::new()`（:1024）。
- 后果：服务端 `wasm/desktop_launch/remote.rs:62-91` 已输出 `warnings`，但远端桌面启动流程把它静默丢弃。
- UI 侧同步：`ui-shared/plugin-desktop-launch.ts`（:31-36,54,114-125）、`ui-shared/plugin-desktop-launch-dialog.tsx`（:79,91,169-170,690-692,726-750）、`ui-islands/src/islands/accounts-desktop-launch.tsx`（:161-164 onRelogin）。

#### 6) 原文（RAW）报文导出 JSON（前端缺失）
- 整文件缺失：`desktop-tauri/ui-islands/src/islands/requests/request-raw-export.ts`（上游 446+ 行，only_upstream）。
- `request-raw-panes.tsx`：缺 `RawExportButton`、`DownloadIcon`、toast 提示；`request-detail.tsx` raw 页签缺导出入口。
- 功能：合并 debug 上游请求/响应报文 + 下游正文 + gateway_error，按敏感头脱敏，导出 JSON 文件。

### P1 / 中优先级

#### 7) 路由成员「账号范围 all/selected + excludedAccounts」（前端缺失，后端已支持）
- `routing-types.ts`：缺 `RouteMemberAccountScope`；`routing-group-form.tsx`：缺 `memberAccountScope` / `isMemberAccountJoined` / `effectiveMemberAccountIds`，新建成员默认 `accountScope=all`（自动跟随全部启用账号并纳入新增）；`routing-group-dialogs.tsx` / `routing-group-panel.tsx` / `routing-member-card.tsx` / `routing-group-state.ts` 相应缺失。
- 后端 `routing_groups.rs` 我方已与上游同哈希，纯前端补。

#### 8) 限流器「周期时段 time_window」与「降级 deprioritize」
- `accounts-limiter-types.ts`：`LimiterMetric` 缺 `time_window`，无 `LimiterTimeScheduleMode / LimiterTimeRange / LimiterTimeSchedule`，`LimiterCondition` 缺 `schedule`，`LimiterGroup.action` 缺 `deprioritize`。
- `accounts-limiter-condition.tsx`：缺 `WEEKDAYS`、`START_HHMM_RE/END_HHMM_RE`、时区偏移 `offsetZoneValue/formatOffsetLabel/offsetZoneLabel/parseOffsetZone`、`defaultSchedule`、`blankScheduleCondition`、时段渲染（允许/排除、生效星期、最多 12 段、支持 24:00）。
- `accounts-limiter-model.ts`：缺 `WEEKDAY_LABELS`、`scheduleDaysText`、`scheduleText`、`time_window` 分支、`sourcesOf` 自动追加 `id=schedule`、`sourceLabel(schedule)`、`limiterHit` 的降级分支。
- `accounts-limiter-status.tsx` / `accounts-dialog-limiter.tsx` / `accounts-limiter-model.ts` 相关展示与文案。

#### 9) 签到后台一轮 + 停止 + 进度（前端/桥接缺失）
- `ui-islands/src/islands/checkin-store.ts`：我方 829 行 vs 上游 898 行，缺 `watchCheckinJob`、`cancelAllCheckin`、`CheckinJobStatus`、`CHECKIN_JOB_POLL_MS`。
- `checkin-center-tab.tsx`：缺进度显示/停止按钮。
- `checkin-onboarding.ts`：缺 `ONBOARDING_QUERY_CONCURRENCY` 和有界并发（上游新增 `bounded-run.ts`，我方无同名文件）。
- 桥接 3 个包装见 P0-4。后端路由已在。

#### 10) 插件「最近更新」排序 / 更新时间
- `ui-shared/plugins-store.tsx`：缺 `PluginUpdatedTime`、`formatPluginUpdatedFull/Short`、`parsePluginPublishedAtMs`。
- `plugins-rows.ts` 缺 `updated` 排序、`plugins-toolbar.tsx` / `plugins-cards.tsx` / `plugins-gallery-pane.tsx` / `plugins-page.tsx` / `plugins-collectors-pane.tsx` / `task-plugins-section.tsx` / `scheduled-jobs-page.tsx` 相应展示缺失。
- 上游单测 `plugins-rows.test.ts` 我方无。

#### 11) 其它 UI 细节缺失
- `requests-page.tsx`：虚拟列表滚动恢复（切页回顶、静默刷新保持滚动）未同步；上游有 `requests-page.test.tsx`。
- `login-page.tsx`：自动填充（autocomplete）属性缺失；上游有 `login-auth.test.tsx`。
- `ui-shared/plugin-desktop-launch.ts`：缺 `LaunchWarning` / `LaunchWarningAction` 类型。
- `accounts-dialog-limiter.tsx`：缺 `actionLabel`（deprioritize 等动作文案）。
- `accounts-update.ts`：缺 `normalizedSchedule`。
- `models/models-batch-test-helpers.ts`：缺 `failedDisableTargets`。
- `models-panel-state.ts` / `models-page.tsx`：缺 fingerprint 列（见 P0-2）。

### P2 / 低优先级（配置、文档、CI、版本）

| 项 | 现状 | 建议 |
|---|---|---|
| `tauri.conf.json` deep-link 配置 | 缺上游 `plugins.deep-link.desktop.schemes: ["agent2api"]`（我方 `deep_link.rs`、`lib.rs register_all`、Cargo 依赖都在） | 补回该配置节，安装期才能注册协议 |
| `docs/provider-plugins.md` | 缺上游 3 段协议记录：2.2 `sanitize_rules` 约束、3.6.11-beta.1 脚本插件图片通道、3.7.3 `presence_file`/`keyring` | 按上游时间序合入 |
| `docs/plugin-development.md` | 缺 3.7.3 presence_file 段与 3.6.11 sanitize_rules 段 | 同上 |
| 六份 `docs/install*.md` | 缺上游原生 HTTPS 段（`AGENT2API_TLS_CERT/KEY` 行、HTTPS 专节、install.md:388 措辞）与 `packaging/linux/agent2api.env.example` TLS 示例 | 六份一起补（代码 `tls.rs` 已与上游一致） |
| `frontend-artifacts.yml` / `i18n-check.yml` | 上游的 `npm --prefix desktop-tauri/i18n run check`（`check.mjs`：多余键/占位符/空译文）被我方 `scripts/i18n-check.mjs --max-missing 0` 替代，只校验缺词 | 建议补跑 `node desktop-tauri/i18n/check.mjs` |
| 根 `package-lock.json` | 两处 version 仍为 `3.6.6-oem.1`（bump 脚本未覆盖） | 下次发版对齐 |
| `apps` 导航 | 无 | — |

## 三、确认“不算缺失”的项（避免误判）

- **server 桶 70/76 等价**：`schema.rs` 的 `missing_symbols` 是假警报（v47–v52 顺延成我方 v53–v58，迁移 SQL 同哈希）；`plugin_host/operations` 上游 `start()` 被 OEM `start_with_entry`+`official_snapshot_ready` 覆盖；其余为 OEM 加固（lanPanel、`A2A-*`、OEM_REPO 等）。
- **mobile 桶 41/48 等价或超集**：`SettingsSheets.tsx` 缺的 RequestsSheet 系列已挪到 `views/RequestsSheet.tsx`（并由 `SettingsSheets.tsx:263` 转出）；`ForwardingSheets` 缺的 `ModelTestSheet/PROTOCOL_OPTIONS` 在 `views/models-test-sheet.tsx`（614 行，含并发/历史/管理员 Key/图片编辑）；`ModelsView` 缺的 `isCustomProviderId/buildCustomManageModels` 在 `core/models-catalog.ts`；`api-extras` 缺的 `ChatMessage/ToolCallRecord` 由 `core/assistant-chat.ts` re-export；`AccountsView` 缺的 `PAGE_SIZE` 由 `core/accounts-view.ts` 提供；`api.ts` 缺的 `ProxyPoolItem` 由 `core/proxies.ts` 提供。
- **mobile 唯一注意点（非缺失）**：上游 `ModelsView.tsx:146-159` 的 `handleRefreshCatalog` 一键调 `refreshModelsCatalog()`；我方是刷新图标打开 `models-fetch-sheet.tsx` 抽屉再提交（等价两步），是否补一键入口待产品确认。
- **仅我方独有 408 文件全部为 OEM 特性**（不是没同步）：mobile OEM 定制 172、platform 本机网关 59、mobile 测试 57、server OEM 独有 26（backup/profiles/usage_stats/plugin_store/qjs host/schema v57 v58 等）、reports 21、docs 17、.github 11、mobile 原生 10 等。
- **Cargo.lock/Cargo.toml**：上游无依赖丢失；我方锁定更新（tauri 2.13.0 vs 2.12.7 等）与 iOS `rquickjs-sys(bindgen)`/`sysinfo` 目标拆分为 OEM 必需。
- **README/AGENTS**：仅 OEM 文案段与版本号差异，无上游内容缺失。

## 四、建议的修复顺序

1. **P0-4 Tauri bridge/web_shim 8 个包装 + web_shim 白名单**（最小改动，一次补齐后可打开指纹记录/粘滞改绑/后台签到入口）。
2. **P0-5 远程桌面启动 warnings**（Rust `desktop_launch.rs` 6 处 + 3 个 UI 文件）。
3. **P0-1/2/3 UI 六组功能**（model-pricing 成本模式、fingerprint 持久化+列、sticky 改绑）：直接以上游 v3.7.4 `ui-islands/src/islands/**` 为底，叠我方 OEM 改动（fingerprint 卡片布局、插件商城已安装板块等）做三方合并；完成后必须重建 ui-islands 产物（当前本地缺 node_modules，需在有依赖的环境跑）。
4. **P1-7/8/9/10/11** 其余 UI 缺失同批合并（routing 成员账号范围、limiter time_window、checkin 后台、插件更新时间、RAW 导出、bounded-run 等 + 10 个上游单测）。
5. **P2 配置/文档/CI**：`tauri.conf.json` deep-link、provider/plugin/install 文档、`i18n run check`、根 package-lock 版本。
6. 以上完成后再走发版流程（升 `3.7.5-oem.1` 或 `3.7.4-oem.4`，需用户确认版本号与更新日志后才能推 main/tag）。

## 五、证据与可复核命令

- 原始差异数据：`_diff_raw_374.json`（only_me 408 / only_up 38 / diff 319）
- 分桶：`_cmp_report_data.json` 与 `_cmp_buckets.json`
- 子代理结论：`_cmp_out_ui.json`、`_cmp_out_server.json`、`_cmp_out_mobile.json`、`_cmp_out_rest.json`
- 复现对比（本地已有 `_cmp_upstream` v3.7.4 与 `_cmp_ours` main 源码）：
```bash
python _cmp_buckets.py            # 生成分桶与符号级差异
python _cmp_prep.py               # 列出 only_upstream / only_ours
```
- 上游 v3.7.4 源码：`https://github.com/aimod-cc/Agent2API/archive/refs/tags/v3.7.4.zip`（代理：`https://gh-proxy.com/`、备选 `https://ghfast.top/`、`https://ghproxy.net/`）

> 说明：本报告为只读差异分析，未修改任何源码；所有“缺失”均可在 `_cmp_out_*.json` 中查到上游文件:行号证据。
