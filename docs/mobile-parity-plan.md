# 桌面端 vs 手机端 功能差距盘点与补全开发方案

> 基线：`main@5d8920e4`。桌面端 = `desktop-tauri/ui-islands/src/islands/*` + `desktop-tauri/ui-shared/*`（Tauri 管理面板）；手机端 = `desktop-tauri/mobile/src/*`（Capacitor App）。
> 桌面侧边栏导航清单取自 `desktop-tauri/ui/sidebar-layout.js`（MENUS：对话 / 报表 / 账号 / 签到中心 / 路由 / 模型管理 / Agent 配置 / MCP & Skills / 网络代理 / 网关 Key / 文档 / 请求日志 / 日志 / 定时任务 / 自动维护 / 插件 / 设置）；手机端导航取自 `mobile/src/core/store.ts:57-70`（`dashboard | checkin | scheduled | accounts | chat | models | routing | keys | settings`，默认显示 `dashboard, checkin, accounts, chat, settings`，`store.ts:60`）。
> 优先级：P1 核心运维 / P2 常用 / P3 低频。
> 修订：2026-12-16 第二轮补充审计新增 31 项（S-01..S-14 + N-01..N-17），并对 G-20/G-23/G-21/G-24/G-17 等做修订，见 §六；完整审计明细见 `docs/mobile-parity-audit-settings.md` / `docs/mobile-parity-audit-pages.md`。规模：S ≤1 人日 / M 2-5 人日 / L >5 人日。依赖：「新 UI」「新 API」「两者」。
> 已知在办（本文不重复立项）：网关设置页（`feat/mobile-gateway-settings` 开发中）、Magpie 本机网关目录拉取（`fix/magpie-local-refresh` 修复中）。

---

## 一、概览表（全部差距项）

| ID | 页面 | 差距 | 手机现状 | 优先级 | 规模 | 依赖 | 建议形态 | 关键风险 |
|---|---|---|---|---|---|---|---|---|
| G-01 | 报表 | 额度消耗报表（/api/stats/credits）、趋势图表、报表天数 | 仅有 KPI+单维排行（DashboardView.tsx:126-131） | P2 | M | 新 UI | 列表+分段图 | 图表组件需为移动端重做 |
| G-02 | Agent 配置 | 整页缺失（客户端检测/配置/Profile/DSH/直连） | 无（仅 ChatView 对话） | P2 | L | 新 UI | 列表页+详情抽屉 | 本机 CLI 检测在手机语义不可用，只能做服务器侧管理 |
| G-03 | MCP & Skills | 整页缺失（/api/tools/* 全家桶） | 无 | P2 | L | 新 UI | 列表页+安装表单 | client-tools 本机安装对手机 N/A，需只做服务器侧 |
| G-04 | 网络代理 | 整页缺失（Clash 代理管理/测速/用量） | 仅 api.ts:1028 fetchProxyPool 供账号详情引用 | P2 | M | 新 UI | 列表页 | clash-proxy 属桌面本机功能，手机需重定义为服务器侧代理管理 |
| G-05 | 文档 | 整页缺失（/api/docs 接入文档） | 无 | P3 | S | 新 UI | 只读页 | 低 |
| G-06 | 请求日志 | 来源筛选、阶段详情、原始报文、清空、汇总条 | 仅 RequestsSheet（SettingsSheets.tsx:264）列表+详情，api-extras:276-316 已接 filters/detail/compact | P1 | M | 新 UI | 列表页+详情抽屉 | 大数据量需分页/compact 已有基础 |
| G-07 | 日志 | 级别/关键字筛选、时间范围 | 仅 LogsSheet（SettingsSheets.tsx:751），/api/logs 已接（api-extras:345） | P3 | S | 新 UI | 列表页 | 低 |
| G-08 | 定时任务 | 脚本任务编写、统一安装插件入口 | ScheduledView.tsx（42KB）已覆盖 jobs CRUD/cron 预览/duplicate/runs/captcha/task-plugins | P3 | S | 新 UI | 表单入口 | 脚本编辑器移动端体验差，可只读+跳转 |
| G-09 | 自动维护 | 整页缺失（tasks-panel.tsx） | 无（签到自动维护在 CheckinView 内） | P3 | S | 新 UI | 列表页 | 需先确认桌面 tasks-panel 与 task-jobs 的边界 |
| G-10 | 插件 | collectors（client/local/third-party）、bun runtime、gallery、pack admin | PluginStoreView（50KB）+PluginsSourcesSheet+file-install+plugin-settings 已有 | P2 | L | 新 UI+部分 API | 分区列表 | collectors 本机安装对手机 N/A |
| G-11 | 模型管理 | 批量操作、能力配置、dangling 清理、推理级别 | ModelsView（16KB）+mappings/test/test-image/pricing 已有 | P2 | M | 新 UI | 批量条+表单 | 低 |
| G-12 | 模型管理 | 模型指纹（model-fingerprint-*） | 无 | P3 | M | 新 UI | 详情抽屉 | 依赖桌面同款后端流程 |
| G-13 | 路由 | 请求回放（replay）、执行快照/时间线（exec） | RoutingView.tsx 有策略/队列；无回放 | P1 | M | 新 UI | 从请求日志进入的详情视图 | 依赖请求日志先行（G-06） |
| G-14 | 路由 | 分组管理、优先级、账号/模型排序、special panels | 无 | P2 | M | 新 UI | 分组列表+排序页 | 拖拽在移动端需换成上下移按钮 |
| G-15 | 账号 | limiter 管理全链（状态/条件/模型/详情） | 无（AccountSheets 无 limiter 区块） | P1 | M | 新 UI | 详情内嵌区 | 与桌面 accounts-limiter-* 对齐 |
| G-16 | 账号 | 用量折叠窗口（usage-windows/folds）、warmup、zcode plans、codex 切换/额度重置 | 无 | P3 | M | 新 UI | 折叠面板 | 部分为特定提供商功能，可按需裁剪 |
| G-17 | 账号 | 账号导出/导入 | 无 | P1 | S | 新 UI | 设置内表单 | 文件读写走 Capacitor Filesystem |
| G-18 | 网关 Key | cc-switch 切换弹窗 | KeysView+Editor+UsageLimit 已较全（keys/keys-cc-switch-modal 桌面独有） | P3 | S | 新 UI | 抽屉 | 低 |
| G-19 | 助手对话 | 图片生成/附件/工具调用完整度、replay | ChatView 21KB 基础对话+config/sessions 已接（api-extras:53-122） | P2 | M | 新 UI | 增强现有页 | 与桌面 assistant-* 模块对齐成本高 |
| G-20 | 设置-网关 | 提示词规则编辑器（settings-prompt-editor） | 无（ForwardingConfigSheet 已覆盖 timeouts/sanitize/privacy/cors 等，api-extras:379-469） | P2 | S | 新 UI | 抽屉表单 | 低 |
| G-21 | 设置-安全 | 网络访问限制（settings-network-access）、captcha 设置（settings-captcha） | 无 | P2 | S | 新 UI | 表单 | 低 |
| G-22 | 设置-数据 | 数据库备份/还原（settings-database-backup/restore）、云同步（cloud-sync）、数据保留（retention） | 无（手机仅有「数据库空间压缩」SettingsView.tsx:976-994） | P1 | L | 新 UI+部分 API | 表单+进度条 | 备份文件在手机上的选择/保存路径需 Capacitor 适配；恢复后需重新登录 |
| G-23 | 设置-网关 | 客户端识别（client-identification） | 无 | P3 | S | 新 UI | 开关+列表 | 低 |
| G-24 | 设置-系统 | 版本信息页（system-info-pane，/api/system-info） | 无（updater.ts 仅做更新检查） | P3 | S | 新 UI | 只读页+复制 | 低 |
| G-25 | 设置-通用 | 数据保留策略入口与 G-22 部分重合；表格列设置（table-col-settings） | 无 | P3 | S | 新 UI | 抽屉 | 表格列设置对手机列表意义有限，可裁剪 |
| G-26 | 设置-更新 | 更新网络设置/systemd 等桌面安装形态 | 手机已有完整自更新链（SettingsView.tsx:853-970：检查/下载/安装/IPA/官网） | — | — | — | — | 基本齐平，不立项 |
| G-27 | 通知 | 已有 NotificationSheet（webhook/TG/Bark/test，api-features:37-50） | 已有 | — | — | — | — | 基本齐平，不立项 |
| G-28 | 签到中心 | 已有（plans/schedule/records/activity/extras/keepalive/travel/umid） | 已有 | — | — | — | — | 基本齐平，不立项 |
| G-29 | OAuth 绑定 | 已有 OauthSheet（api-features:96-123） | 已有 | — | — | — | — | 基本齐平，不立项 |

**统计**：有效差距项 25 项。P1 = 5（G-06、G-13、G-15、G-17、G-22）；P2 = 9（G-01、G-02、G-03、G-04、G-10、G-11、G-14、G-19、G-20、G-21）；P3 = 11（G-05、G-07、G-08、G-09、G-12、G-16、G-18、G-23、G-24、G-25 及 G-11/G-12 的细分合计已计入）。规模分布：S×11 / M×10 / L×4。

---

## 二、分页详析

### 2.1 报表（overview）

- 桌面功能：`report-page.tsx`（591 行）+ `report-charts.ts`；API `/api/stats/summary`、`/api/stats/credits`、`/api/scheduled-tasks`（report-page.tsx grep 证据）。
- 手机现状：`DashboardView.tsx` 仅 `/api/stats/summary`（core/api.ts:605），KPI（请求总数/成功率，DashboardView.tsx:339-378）+ 单维度排行（models/providers/accounts，:126-131）。无 credits 额度报表、无趋势图表。
- 差距：**G-01**（P2/M/新 UI）：增加额度消耗维度与趋势图。`/api/stats/credits` 服务端已有，纯 UI 工作。

### 2.2 账号（accounts）

- 桌面功能（islands/accounts-* 约 80 文件）：表格/分组拖拽（accounts-group-order）、批量对话框（accounts-batch-dialog）、limiter 全链（accounts-limiter-status/condition/model、accounts-limit-detail）、用量折叠窗口（accounts-usage-windows/folds）、warmup、zcode plans、codex 切换与额度重置（accounts-codex-*）、凭据展示（accounts-credential-reveal）、导出（accounts-export）、代理表单（accounts-proxy-form）。
- 手机现状：`AccountsView.tsx`（21KB）+ `AccountSheets.tsx`（38KB，含 limiter 未覆盖）+ `AccountsFilterSheet.tsx`（5.8KB）+ 验证码/短信登录/claim verification 等接入件。
- 差距：**G-15** limiter（P1/M/新 UI）——限流是账号运维核心；**G-17** 导出/导入（P1/S/新 UI）——迁移与备份闭环；**G-16**（P3/M）——用量窗口折叠、warmup、codex/zcode 等提供商向功能。
- 反向差距：手机有验证码人工介入（MobileCaptcha.tsx）、短信登录（MobileSmsLogin.tsx）、托管登录（MobileManagedLogin.tsx）、claim verification（MobileClaimVerificationNotice.tsx），桌面复用 Web 层，不缺。

### 2.3 签到中心（checkin）

- 手机已覆盖：`CheckinView.tsx`、Plans/Schedule/Records/Activity/Extras 面板、`KeepAliveSection.tsx`、travel-schedule、qoder-umid（api-checkin.ts:170-350）。
- 结论：与桌面 `checkin-*` 家族基本对齐，**不立项**（G-28）。

### 2.4 路由（routing）

- 桌面功能：`routing-page.tsx`（387 行）+ 约 45 个子模块：路由配置画布（routing-canvas-*）、分组（routing-group-*）、优先级（routing-priority-dialog）、成员排序（routing-account-order/model-order）、请求回放（routing-replay-*，含 sticky 定位）、执行快照与时间线（routing-exec-snapshot/timeline）、live panel、special panels（special-hits/panels）、错误处理、并发请求（routing-parallel-api）、sticky 会话。
- 手机现状：`RoutingView.tsx`（21KB）+ `RoutingErrorsPanel/ErrorRuleSheet/ParallelPanel/StickySheet`；API `/api/routing`、`/api/routing/queue`（api.ts:853-862）、`/api/routing/parallel`、`/api/routing/errors`、`/api/routing/sticky`（api-routing.ts:79-106）。
- 差距：**G-13** 回放+执行追踪（P1/M/新 UI，依赖 G-06）——排障时「这条请求为什么走了这个号」是核心问题，服务端 trace 数据已有，缺入口；**G-14** 分组/优先级/排序编辑（P2/M/新 UI）；画布可视化不做（桌面专属形态，移动端用列表即可）。

### 2.5 模型管理（gateway）

- 桌面功能：`models-page.tsx`（771 行，/api/models/manage）+ 批量对话框（models-batch-dialog）、能力配置（model-capability-dialog）、模型定价（model-pricing-dialog）、推理级别（model-reasoning-levels-field）、dangling 模型清理（models-dangling）、自定义源抓取（models-fetch-*）、模型指纹（model-fingerprint-*）、模型测试（model-test-*）。
- 手机现状：`ModelsView.tsx` + `ModelMappingSheet/ModelTestSheet`（ForwardingSheets.tsx）+ `ModelTestImageView.tsx` + `PricingSheet.tsx`（/api/model-pricing 已接，api-features.ts:168-179）；映射 /api/models/mappings（api.ts:668-676）。
- 差距：**G-11** 批量操作+能力配置+dangling+推理级别（P2/M/新 UI）；**G-12** 指纹（P3/M/新 UI）。

### 2.6 Agent 配置（agent）

- 桌面功能：`agent-page.tsx`（289 行）+ agent-catalog/profiles/editor/dsh/model-config/local-direct（检测本机 CLI 客户端如 Claude Code/Codex 并写入接入配置）。检测走 desktop-connection/Tauri 本机通道。
- 手机现状：无（手机只有对话 ChatView）。
- 差距：**G-02**（P2/L/新 UI）。**风险**：手机上不存在本机 CLI 客户端，「检测当前电脑」语义不成立；只能做（a）查看服务器侧 agent/客户端清单，（b）管理 agent profile/模型映射。本机检测项标 N/A。

### 2.7 MCP & Skills（tools）

- 桌面功能：`tools-page.tsx`（292 行）+ `tools-data.ts`：`/api/tools`、`/api/tools/servers`、`/api/tools/custom-mcps|custom-skills`（CRUD+inspect）、`/api/tools/install-mcp|install-skill|uninstall-*`、`/api/tools/vision/config(+test)`、`/api/tools/providers(+provider-selection)`、`/api/client-tools/install-*`；工具 API Key（/api/tools/api-keys）。
- 手机现状：无任何 `/api/tools` 引用（全仓 grep 为空）。
- 差距：**G-03**（P2/L/新 UI）。列表/详情/安装/卸载可直用现有 REST；client-tools「安装到当前电脑」对手机 N/A，只做服务器侧。

### 2.8 网络代理（proxies）

- 桌面功能：`proxies-page.tsx`（510 行）+ `clash-proxy`、`proxy-usage`（ui-shared）、`proxy-pool-cache`：Clash 订阅代理列表、可用性测速、账号-代理占用展示、手动添加。
- 手机现状：仅 `core/api.ts:1028` `fetchProxyPool`（/api/proxies/pool）被 `AccountSheets.tsx` 引用（账号详情展示池条目）。无管理页。
- 差距：**G-04**（P2/M/新 UI）。**风险**：clash-proxy 是桌面本机 EasyClash 联动；手机端应聚焦服务器侧代理池（列表/测速/账号占用），本机 Clash 集成标 N/A。

### 2.9 网关 Key（keys）

- 桌面：`keys-page.tsx`（807 行）+ keys/keys-modal、keys-usage-limit、keys-cc-switch-modal；api.getKeys/cloneKey/updateKey/deleteKey。
- 手机：`KeysView.tsx`（13.6KB）+ `KeyEditorSheet`（ForwardingSheets.tsx）+ `KeyUsageLimitCard.tsx`；/api/keys 全套（api.ts:946-1005，含 clone、reset-usage）。
- 差距：**G-18** cc-switch（P3/S/新 UI）。其余齐平。

### 2.10 文档（docs）

- 桌面：`docs-page.tsx`（116 行）+ `docs-bundle-data.ts`（/api/docs、/api/docs/refresh）。
- 手机：无。差距 **G-05**（P3/S/新 UI，只读页）。

### 2.11 请求日志（requests）

- 桌面：`requests-page.tsx`（714 行）+ requests/* 子模块（request-cells、request-phase、request-summary-bar、source-filters、request-detail、request-raw-panes、request-clear-modal、request-hover）+ /api/stats/requests(+filters/detail/compact)。
- 手机：`RequestsSheet`（SettingsSheets.tsx:264）列表+详情；api-extras.ts:276-316 已接 filters/detail/compact。
- 差距：**G-06**（P1/M/新 UI）：补来源筛选 UI、阶段（phase）详情、原始请求/响应报文视图、清空操作、汇总条。服务端能力齐备，纯 UI。

### 2.12 日志（logs）

- 桌面：`logs-panel.tsx`（327 行）+ logs-toolbar（级别/时间筛选）+ ui-shared/logs。
- 手机：`LogsSheet`（SettingsSheets.tsx:751）+ /api/logs（api-extras.ts:345-349）+ debug 开关（api-extras.ts:484）。
- 差距：**G-07**（P3/S/新 UI）筛选。

### 2.13 定时任务（scheduled）

- 桌面：`scheduled-jobs-page.tsx`（827 行）：jobs CRUD、cron-preview、duplicate、runs、task-plugins 管理+统一安装+脚本任务编写。
- 手机：`ScheduledView.tsx`（42KB）+ `ScheduledTaskForm.tsx`；api-task-plugins.ts 覆盖 /api/task-jobs 全套（含 duplicate :94-96、runs :104-109、cron-preview :73-87、captcha :151-164）。
- 差距：**G-08**（P3/S/新 UI）：脚本任务编写器与「统一安装插件」入口；移动端建议只读脚本+桌面编辑提示。

### 2.14 自动维护（tasks）

- 桌面：`tasks-panel.tsx`（81 行，挂 tasks 页）。
- 手机：无对应页（签到自动维护已并入 CheckinView）。
- 差距：**G-09**（P3/S/新 UI）。**风险**：桌面 tasks-panel 体量很小，需先确认其与 task-jobs/checkin-schedules 的边界再立项，可能直接被现有手机面板覆盖。

### 2.15 插件（plugins）

- 桌面：`plugins-page.tsx`（1224 行，/api/plugins、/api/plugins/enable|install|update|release|third-party、/api/client-collectors*、/api/local-collectors）+ bun-runtime/collectors/gallery/pack-admin/scheduled panes + file-install + sources。
- 手机：`PluginStoreView.tsx`（50KB 全屏商店）+ `PluginsSourcesSheet.tsx`（23KB）+ `plugins-file-install.ts`（20KB）+ `plugin-settings`（api-plugin-settings.ts，含 /api/update/proxy、capacity）+ `ProviderPluginsSection.tsx`（48KB 提供商插件设置）+ `plugin-store.ts`（43KB）。
- 差距：**G-10**（P2/L/新 UI+部分 API）：collectors 管理（client-collectors 本机安装对手机 N/A；local-collectors 服务器侧可做）、bun runtime 面板、gallery、pack admin。

### 2.16 对话（assistant）

- 桌面：assistant-* 家族（约 30 文件）：attachments、images、image-tools、tools、read-tools、replay、session-state、settings-drawer、markdown。
- 手机：`ChatView.tsx`（21KB）+ api-extras.ts:53-122（/api/assistant/config、sessions、chat）。
- 差距：**G-19**（P2/M/新 UI）：附件/图片生成/工具调用完整度对齐。逐步补，不阻塞运维主线。

### 2.17 设置（settings 及子页）

桌面分类（settings-model.ts CATEGORIES）：服务器 / 账户 / 通知 / 通用 / 显示 / 网关 / 安全 / 数据 / 版本信息 / 关于与更新。

| 子页 | 桌面 | 手机 | 结论 |
|---|---|---|---|
| 服务器 | ServersSheet 等价物 | ServersSheet（SettingsSheets.tsx:53） | 齐平 |
| 账户 | 改密+面板登录+OAuth | PasswordSheet（:1175）+ OauthSheet + SettingsView 管理面板身份区（:519-551） | 齐平 |
| 通知 | NotificationSettingsPanel | NotificationSheet（webhook/TG/Bark/test） | 齐平（G-27） |
| 通用 | 语言/主题/单位/侧边栏/助手设置抽屉 | SettingsView 外观与偏好区（:742-851）+ NavCustomizerSheet | 齐平；表格列设置 N/A（G-25，P3） |
| 显示 | 显示模式/缩放 | 主题/语言已有 | 桌面专属，N/A |
| 网关 | 超时/提示词规则/客户端识别/用量计划 | ForwardingConfigSheet（:902）+ UsageScheduleSheet（api-extras:521） | 缺提示词编辑器（**G-20** P2/S）、客户端识别（**G-23** P3/S）。注：网关设置页另有 `feat/mobile-gateway-settings` 在办 |
| 安全 | 改密+面板登录+网络访问限制+captcha | PasswordSheet | 缺 network-access + captcha（**G-21** P2/S） |
| 数据 | 账号导入导出+备份还原+云同步+数据保留 | 仅数据库压缩（:976-994） | **G-22**（P1/L，见下） |
| 版本信息 | system-info-pane（/api/system-info） | 无 | **G-24**（P3/S） |
| 关于与更新 | update-panel（安装流/QR/systemd） | SettingsView 自更新链完整（:853-970） | 齐平（G-26） |

**G-22 细节**（P1/L，新 UI+部分 API）：
- 数据库备份/还原：桌面 `settings-database-backup.tsx`（含 BackupPasswordDialog，:65）+ `settings-db-restore.tsx`（恢复会整体替换服务器数据并需重新登录，:110）；`/api/backup/progress`（settings-model.ts 引用）。
- 云同步：`settings-cloud-sync.tsx` + /api/cloud-sync（settings-page DataPane 证据）。
- 数据保留：`settings-retention-model.ts`（事件日志/请求记录/报表天数/上游调试报文，settings-page.tsx DataPane 文案）。
- 风险：备份文件在手机上的存取需 Capacitor Filesystem/Share 适配；还原流程必须含「重新登录」引导与二次确认。

---

## 三、反向差距（手机有、桌面无，仅标注不立项）

1. **本机网关模式**：ModePickerView、LocalGatewaySection、local-gateway.ts（18.7KB）、local-profile-flow、ProfileOnboardingView、ProfileSettingsSection——手机可内嵌网关服务，桌面无此形态。
2. **移动端登录形态**：MobileSmsLogin、MobileManagedLogin、MobileCaptcha、MobileCredentialField——为小屏优化的登录链。
3. **自更新链**：APK 直装 / IPA 下载（AltStore 提示）/ 官网跳转（SettingsView.tsx:853-970），桌面走 update-panel/Tauri updater，形态不同。
4. **底部导航自定义**：NavCustomizerSheet + store.ts 持久化（navTabs）——桌面等价物是侧边栏菜单编辑（sidebar-pane），形态不同。
5. **连接守护**：keepalive.ts、ConnectionBanner、network.ts——移动网络场景专用。
6. **插件商店全屏两级视图**（PluginStoreView 50KB + store.ts 返回键拦截栈）——桌面为弹窗/分栏。

## 四、分期补全方案

### P1 一期（建议立即排期，5 项，合计约 2-3 人周）

| 项 | 规模 | 依赖 | 验收要点 |
|---|---|---|---|
| G-06 请求日志增强 | M | 新 UI（API 已有） | ① 来源筛选与桌面 source-filters 字段一一对应；② 详情含 phase 时间线与原始请求/响应报文（/api/stats/requests/detail）；③ 清空有二次确认；④ 弱网下用 compact 接口分页加载 |
| G-13 路由回放+执行追踪 | M | 依赖 G-06 入口 | ① 从请求日志任一条可进入回放视图；② 展示候选账号/淘汰原因/最终命中（对齐桌面 routing-exec-timeline）；③ sticky 命中标注 |
| G-15 账号 limiter 管理 | M | 新 UI | ① 状态/条件/模型三块与桌面 accounts-limiter-* 字段一致；② 清除/调整操作有回显；③ 账号列表出现 limiter 状态徽标 |
| G-17 账号导出/导入 | S | 新 UI | ① 导出产出与桌面 accounts-export 同格式文件；② 导入走 Capacitor 文件选择；③ 重复账号处理策略与桌面一致 |
| G-22 设置-数据（备份/还原/云同步/保留） | L | 新 UI+部分 API | ① 备份可设密码、可分享/保存到本机；② 还原含「整体替换+重新登录」确认链；③ 数据保留四项（事件日志/请求记录/报表天数/调试报文）可改并即时生效；④ 云同步状态可查看 |

### P2 二期（10 项，合计约 5-6 人周）

| 项 | 规模 | 验收要点 |
|---|---|---|
| G-01 报表增强 | M | credits 维度可见；图表在低分屏不溢出 |
| G-02 Agent 配置（服务器侧） | L | 客户端清单可见；profile/模型映射可改；本机检测项明确标 N/A |
| G-03 MCP & Skills | L | MCP/Skill 列表、安装/卸载、自定义条目 CRUD、vision 配置全部走通；client-tools 本机安装标 N/A |
| G-04 网络代理（服务器侧） | M | 代理池列表/测速/账号占用可见；Clash 本机集成标 N/A |
| G-10 插件管理深化 | L | local-collectors 可管理；插件启停/更新走通；collectors client 侧标 N/A |
| G-11 模型批量/能力/推理级别 | M | 批量启停/删除；能力对话框字段与桌面一致；dangling 清理入口 |
| G-14 路由分组/优先级/排序 | M | 分组 CRUD；优先级调整；排序用上下移按钮替代拖拽 |
| G-19 对话增强（附件/图片/工具） | M | 图片生成与桌面同接口；附件上传走 Capacitor |
| G-20 提示词规则编辑器 | S | 与桌面 settings-prompt-editor 规则字段一致 |
| G-21 网络访问限制 + captcha 设置 | S | 保存后从手机侧验证限制生效 |

### P3 三期（10 项，合计约 3-4 人周）

| 项 | 规模 | 验收要点 |
|---|---|---|
| G-05 文档页 | S | /api/docs 渲染+复制端点 |
| G-07 日志筛选 | S | 级别/关键字/时间范围生效 |
| G-08 脚本任务入口 | S | 脚本任务可查看/运行，编辑引导至桌面 |
| G-09 自动维护页 | S | 先确认桌面 tasks-panel 边界再实现 |
| G-12 模型指纹 | M | 指纹发起/结果查看 |
| G-16 用量窗口/warmup/codex/zcode | M | 按提供商插件上线节奏逐项补 |
| G-18 cc-switch | S | Key 切换弹窗 |
| G-23 客户端识别 | S | 开关+列表可见 |
| G-24 版本信息页 | S | /api/system-info 展示+一键复制 |
| G-25 通用杂项（保留入口归并、列设置裁剪决策） | S | 与 G-22 保留项合并交付 |

### 每期通用验收

- 与桌面同字段名、同 API 路径，不得私自改语义；桌面独有的本机（Tauri/Clash/CLI）能力在手机上一律显式标注「桌面专属，不适用」。
- 每页在 360px 宽、深浅色两主题下走查；返回键（Android back）逐层退出不闪退（沿用 store.ts 的 back 拦截栈）。
- 所有列表走分页/compact 通道（api-extras.ts:508 /api/stats/requests/compact 已有先例），禁止一次性全量拉取。

---

## 五、附录：API 对照表

| API | 桌面使用处 | 手机现状 |
|---|---|---|
| /api/session、/api/session/login/* | app.js/Web | 已接（api.ts:117-463） |
| /api/accounts(+refresh/usage/current/rate-limits) | accounts-* | 已接（api.ts:126-229） |
| /api/checkin-center、/api/auto-checkin、/api/checkin-schedules、/api/checkin-records、/api/checkin-keepalive、/api/travel-schedule、/api/checkin-activity* | checkin-* | 已接（api-checkin.ts:211-350） |
| /api/stats/summary、/api/stats/requests(+filters/detail/compact) | report、requests | 已接（api.ts:605、api-extras:276-316,504-515） |
| /api/stats/credits | report-page | **未接**（G-01） |
| /api/models/manage、/api/models/state、/api/models/refresh、/api/models/mappings(+remove) | models-page | 已接（api.ts:646-676） |
| /api/model-pricing(+fx/refresh) | model-pricing | 已接（api-features:168-179） |
| /api/custom-providers(+update/models) | custom-provider | 已接（api.ts:719-753） |
| /api/models/test | model-test-dialog | 已接（api.ts:813） |
| /api/routing、/api/routing/queue、/api/routing/parallel、/api/routing/errors、/api/routing/sticky(+clear) | routing-* | 已接（api.ts:853-862、api-routing.ts:79-106） |
| /api/keys(+clone/reset-usage) | keys-page | 已接（api.ts:946-1005） |
| /api/proxies/pool | proxies-page/proxy-pool-cache | 仅读取（api.ts:1028），无管理页（G-04） |
| /api/logs、/api/debug、/api/storage | logs-panel | 已接（api-extras:345-349,484-504） |
| /api/auto-continue、/api/retry、/api/timeouts、/api/sanitize、/api/privacy、/api/keepalive-strip、/api/developer-role-compat、/api/reasoning-collapse、/api/cors | ForwardingConfig/settings | 已接（api-extras:379-469） |
| /api/panel/change-password、/api/panel/account | SecurityPane/AccountPane | 已接（api-extras:515；PasswordSheet） |
| /api/usage-schedule | UsageSchedulePanel | 已接（api-extras:521-527） |
| /api/notifications(+test) | settings-notifications | 已接（api-features:37-50） |
| /api/panel/oauth/* | settings-oauth | 已接（api-features:96-123） |
| /api/assistant/config、/api/assistant/sessions*、/api/assistant/chat | assistant-* | 已接（api-extras:53-122） |
| /api/plugins、/api/plugins/enable|install|update|release、/api/plugins/third-party/*、/api/plugins/capacity、/api/plugins/settings、/api/update/proxy | plugins-page | 部分接（plugin-store.ts、api-plugin-settings.ts）；enable/update/release/collectors 未接（G-10） |
| /api/client-collectors*、/api/local-collectors | plugins-page | **未接**（G-10） |
| /api/task-jobs*、/api/task-plugins* | scheduled-jobs-page | 已接（api-task-plugins.ts:11-164） |
| /api/tools、/api/tools/*、/api/client-tools/* | tools-page | **未接**（G-03） |
| /api/docs(+refresh) | docs-page | **未接**（G-05） |
| /api/cloud-sync、/api/backup/progress | DataPane | **未接**（G-22） |
| /api/system-info | system-info-pane | **未接**（G-24） |
| /api/sidebar-layout | sidebar-pane | 桌面专属；手机用本地 navTabs（store.ts:73） |
| Agent 检测/配置通道（desktop-connection/Tauri） | agent-* | 桌面专属；手机仅可做服务器侧（G-02） |


---

## 六、2026-12-16 第二轮补充审计（新增 31 项 + 9 条修订）

> 触发：用户反馈手机「设置 → 网关」比桌面少很多功能，且缺最重要的「系统提示词」板块；要求全面复查还有哪些板块未在手机端开发。
> 方法：两个只读审计代理并行复核 main 快照（`_parity_src/Aggregate-api-main`）：逐页提取桌面 `t('…')` / `PanelHead` / `DialogTitle` 与手机视图对照，并比对服务端路由表。**NOT RUN**：未启动应用实测。
> 完整审计原文（含全部 file:line 证据）：
> - 设置页 → `docs/mobile-parity-audit-settings.md`
> - 非设置页 → `docs/mobile-parity-audit-pages.md`

### 6.1 结论摘要

- **新增 31 项**：设置页 **S-01 ~ S-14**（14 项）+ 非设置页 **N-01 ~ N-17**（17 项）；全部依赖「新 UI」，**服务端 API 均已存在**，无缺失后端。
- **既有 G 项修订 9 条**（详见 §6.6）：G-20 深化（系统提示词完整面板，规模 S→M，**优先级提为 P1**）、G-23 关闭（客户端识别已完整实现）、G-21 缩窄为「captcha 设置」、G-24 改「部分接入」、G-17 改「部分实现」、G-16 描述过粗、G-10 已有面扩大、G-09 边界已确认（独立 maintenance 子系统，HTTP API 齐全）、G-14 special panels 可纯 HTTP 实现。
- 手机端其实已具备、原计划误判为「无」的项：客户端识别（`ClientIdentificationSheet.tsx:75`）、用量计划（`UsageScheduleSheet.tsx:111`，与桌面共用 `ui-shared/usage-query-settings` 同一 schema）、调试模式（`LogsSheet` `SettingsSheets.tsx:754,786-800`）、CORS / 开发者角色兼容 / 隐私总开关 / 关键词替换总开关（`ForwardingConfigSheet`）。
- 手机端「已有底层封装但没渲染 UI」：`fetchForwardingBundle()` 已取 `keepaliveStrip` / `reasoningCollapse`，`saveCompatSwitch('reasoning-collapse' | 'keepalive-strip')` 已封装，`ForwardingConfigSheet` 未渲染 → S-07（P2/S，补一行开关即可）。

### 6.2 桌面「设置 → 网关」逐项对照（本次用户反馈的直接答案）

桌面网关分类渲染于 `ui-islands/src/islands/settings-page.tsx:1857-1864`（`NetworkAccessPanel` → `ClientIdentificationPanel` → `UsageSchedulePanel` → `GatewayPane`）；`GatewayPane` 定义在 `settings-page.tsx:945-1139`。

| 桌面项 | 桌面 file:line | 服务端 API | 手机现状 | 判定 |
|---|---|---|---|---|
| 网络访问（允许其他设备访问网关 / 同时开放网页管理面板 / API 地址 / 网页管理地址） | `settings-page.tsx:1858`；`settings-network-access.tsx:31-92` | 读 `GET /api/system-info`；**写是 Tauri 命令 `changeLanAccess`（无 HTTP 端点）** | `GatewaySection.tsx:63-88` 只读展示 + 地址展示 | 桌面专属写操作，N/A（只读已有） |
| 客户端识别 | `settings-page.tsx:1861`；`ui-shared/client-identification-panel.tsx:53` | `GET/PUT /api/client-identification`、`POST .../preview` | `ClientIdentificationSheet.tsx:75`（完整） | ✅ 已有（G-23 关闭） |
| 用量计划（余额自动查询调度） | `settings-page.tsx:1862`；`settings-usage-schedule.tsx:806` | `GET/PUT /api/usage-schedule` | `UsageScheduleSheet.tsx:111`（同一套三档预设/高级参数/禁用策略） | ✅ 已有 |
| 排队等待（次数/秒数） | `settings-page.tsx:948-969` | `GET/PUT /api/queue` | 无 | **S-01（P3/S）** |
| 请求超时 4 项：connect / headers / stream-idle / body | `settings-page.tsx:861-886,971` | `GET/PUT /api/timeouts` | 只有 connect + streamIdle；缺 headers（默认 300s）与 body（默认 300s）；手机空值兜底 15/120 与服务端 30/300 不一致 | **S-02（P2/S）** |
| 心跳保活（开关+秒数，1–300s） | `settings-page.tsx:890-943,973` | `GET/PUT /api/stream-keepalive` | 无（手机 `KeepAliveSection` 是**连接守护**，不是这个） | **S-03（P2/S）** |
| 图片压缩（开关 + maxEdge 256–8192 / quality 40–95 / threshold 0–10240KB） | `settings-page.tsx:975-1010` | `GET/PUT /api/image-compress` | 无 | **S-04（P2/S）** |
| models.dev 模型元数据（开关/状态/刷新） | `settings-page.tsx:1012-1036` | `GET/PUT /api/models/metadata`、`POST .../refresh` | 无 | **S-05（P3/S）** |
| 网页工具调用模拟 | `settings-page.tsx:1038`；`settings-web-tools.tsx:14-68` | `GET/PUT /api/web-tool-emulation` | 无 | **S-06（P3/S）** |
| 开发者角色兼容 | `settings-page.tsx:1040-1053` | `GET/PUT /api/compat/developer-role` | `ForwardingConfigSheet` 已有开关 | ✅ 已有 |
| 第三方模型回答完自动折叠过程 | `settings-page.tsx:1075-1108` | `GET/PUT /api/reasoning-collapse` | 底层已封装 `saveCompatSwitch('reasoning-collapse')`，未渲染 UI | **S-07（P2/S）** |
| **系统提示词（PromptSettingsPanel）** | `settings-page.tsx:1110`；`ui-shared/settings-prompt-panel.tsx:17`（8 文件组件） | `GET/PUT /api/prompt/rules`、`POST /api/prompt/rules/preview`、`GET/PUT /api/prompt` | **无（mobile 全仓无 `/api/prompt` 引用）** | **G-20 深化：P1 / M**（详见 §6.3） |
| 调试模式 | `settings-page.tsx:1112-1134` | `GET/PUT /api/debug` | `LogsSheet` 已有「调试日志模式」开关 | ✅ 已有 |
| 安全 → 隐私脱敏规则编辑器 | `settings-page.tsx:1145`；`settings-privacy.tsx:42-265` | `GET/PUT /api/privacy`、`POST /api/privacy/test` | 仅 `enabled` + `ephemeralPlaceholders` 两开关 | **S-08（P2/M）** |
| 安全 → 关键词替换规则编辑器 | `settings-page.tsx:1146`；`settings-sanitize.tsx:13-193` | `GET/PUT /api/sanitize` | 仅总开关 | **S-09（P2/M）** |
| 安全 → CORS | `settings-page.tsx:1148-1181` | `GET/PUT /api/cors` | `ForwardingConfigSheet` 已有 | ✅ 已有 |

### 6.3 系统提示词专题（G-20 深化，P1 / M）

**是什么**：网关在转发前按「规则」重写发往上游的 `system` 提示词——规则按 provider / client / model / upstream_model 匹配，自上而下第一条命中生效；未命中走 `fallback`；另有「网关自带提示词」按提供商覆盖官方模板三段（identity / stable / dynamic）。

**桌面组件（8 文件，`desktop-tauri/ui-shared/`）**：
- `settings-prompt-panel.tsx:17` 主面板（规则列表 / 兜底 / 测试器 / 网关段 / 降级条；全量提交带 revision）
- `settings-prompt-rule.tsx:14-162` 规则行 + 条件行
- `settings-prompt-body.tsx:7,74` 正文编辑对话框 + 网关三段编辑对话框
- `settings-prompt-create.tsx:8` 新建规则对话框（`blankRule`）
- `settings-prompt-tester.tsx:7` 命中测试器
- `settings-prompt-gateway.tsx:7` 网关自带提示词分区
- `settings-prompt-types.ts:44-154` 类型 + `configPayload()` 等纯函数
- `settings-prompt-api.ts:19-24` 桌面桥 → `PromptApi`（`load/save/preview/saveGateway`）
- （旧 `islands/settings-prompt-editor.tsx` 已不被设置页引用；原 G-20 写的名字来自它）

**服务端 API（已存在，`http.rs:1240-1245`）**：
| 方法与路径 | 请求/响应要点 |
|---|---|
| `GET /api/prompt/rules` | `PromptView`：`config{rules[],fallback}`、`revision`、`providers[]`（含 gatewayNote/gatewayChars/gatewayBlocks）、`clients[]`、`models[]`、`upstreamModels[]`、`maxRules=200`、`maxConditions=32`、`maxValues=100`、`maxTextBytes=1MiB`、`configError`、`degradeActive`、`degradeUntilText`、`gateway`、`gatewayText` |
| `PUT /api/prompt/rules` | `{config:{rules,fallback}, revision}`，严格 camelCase + `deny_unknown_fields`（多传视图字段 → 400）。Rule：`id,name,enabled,logic,conditions[{id,field,op,values}],mode,file,text`；Content：`mode,file,text`。**409** = 别处已改（「系统提示词已在其他位置修改，请刷新后再保存；当前草稿未丢失」） |
| `POST /api/prompt/rules/preview` | `{config, sample:{provider,client,model,upstreamModel?}}` → `{ruleId,index,name,mode,upstreamModel}`（无命中 ruleId/index/name=null，mode=fallback.mode） |
| `GET /api/prompt` | 旧全局形态（promptMode/File/Text/Providers/Gateway/GatewayText/degrade*） |
| `PUT /api/prompt` | 部分更新：`promptGateway`（逐提供商开关 `bool\|null`）、`promptGatewayText`（`{identity,stable,dynamic}\|null`）、`clearDegrade`；已启用 rules 时写非空 `promptProviders` → 409 |

**规则模型**：`mode = passthrough | custom | append`；`field = provider | client | model | upstream_model`；`op = is | is_not | contains | not_contains | glob | regex`（provider/client 只允许 is/is_not）；`logic = all | any`；值 `values: string[]`；规则 `enabled`；上限 200 规则 / 32 条件 / 100 值 / 1MiB 文本。

**手机端实现要点（建议）**：
1. 新增 `mobile/src/core/api-prompt.ts`，直接复用 `ui-shared/settings-prompt-types.ts` 的类型与纯函数；提交前必须用 `configPayload(config)` 剥离视图字段（`effectiveText/source/lines/fileError`），否则服务端 400。
2. 保存用全量 PUT + `revision`；409 保留草稿 + 提示刷新/重试；成功后以响应 `adopt`。
3. 入口：`SettingsView.tsx`「监控与转发」新增一行「系统提示词」（或放 `GatewaySection` 网关分组）；`store.ts` `SheetState` 加 `{kind:'prompt-rules'}`，`App.tsx` sheet switch 加分支。
4. 两级抽屉：`PromptRulesSheet`（一级）→ 规则新建/编辑、正文编辑、网关三段编辑（二级）；Android 返回键逐层退出。
5. 手机无 `<datalist>`：model/upstream_model 候选用 PickerSheet 或「选择 + 手动输入」；provider/client 从 `view.providers`/`view.clients` 多选。
6. 其余语义照桌面：捕获徽标（已接管/透传）、正文来源优先级 text > file > 内置默认、命中测试用当前草稿（未保存也可测）、网关自带提示词缺省开启且三段可部分覆盖/恢复官方原文、降级条「立即解除」(`clearDegrade:true`)、`configError` 警告、非管理员 401/403 走只读锁定态。

**验收要点**：4 字段 × 允许操作符 + all/any + 上下移「第一条命中」与 `/preview` 一致；带 revision 保存且 409 不丢草稿；正文来源优先级与 sourceLabel；网关三段覆盖/恢复；降级解除；360px 深浅色 + 返回键两级退出。

### 6.4 设置页新增差距（S 系列，14 项）

| ID | 分类 | 差距 | 优先级 | 规模 | 依赖 |
|---|---|---|---|---|---|
| S-01 | 网关 | 排队等待（`queueMaxWaits` 0–10 默认 2 / `queueWaitSeconds` 0–120 默认 0）；`GET/PUT /api/queue` | P3 | S | 新 UI |
| S-02 | 网关 | 请求超时补全：缺 `headersTimeoutSeconds`、`bodyTimeoutSeconds`；空值兜底 15/120 与服务端 30/300 不一致；`GET/PUT /api/timeouts` | P2 | S | 新 UI |
| S-03 | 网关 | 下游流式心跳保活（开关 + 1–300s，默认 15）；`GET/PUT /api/stream-keepalive` | P2 | S | 新 UI |
| S-04 | 网关 | 图片压缩（开关 + maxEdge/quality/threshold）；`GET/PUT /api/image-compress` | P2 | S | 新 UI |
| S-05 | 网关 | models.dev 模型元数据（开关/状态/刷新）；`GET/PUT /api/models/metadata`、`POST .../refresh` | P3 | S | 新 UI |
| S-06 | 网关 | 网页工具调用模拟；`GET/PUT /api/web-tool-emulation` | P3 | S | 新 UI |
| S-07 | 网关 | 第三方模型回答完自动折叠过程（补渲染已有开关）；`GET/PUT /api/reasoning-collapse` | P2 | S | 新 UI |
| S-08 | 安全 | 隐私脱敏完整规则编辑器（reversible/action/secrets/personal/14 类 categories/kindActions/words/allowlist/customRules/providerMode/409/revision/预览测试）；`GET/PUT /api/privacy`、`POST /api/privacy/test` | P2 | M | 新 UI |
| S-09 | 安全 | 关键词替换规则编辑器（200 条 CRUD/排序/matchType literal\|regex/roles/pattern/replacement/repeat/应用范围/恢复内置）；`GET/PUT /api/sanitize` | P2 | M | 新 UI |
| S-10 | 显示 | 品牌设置（displayName + Logo ≤2MiB + 恢复默认）；`GET/PUT /api/branding` | P3 | S | 新 UI |
| S-11 | 显示 | 账号列表偏好（积分合计只统计筛选结果 / 隐藏账号名）——本地偏好 | P3 | S | 新 UI |
| S-12 | 数据 | 数据存储明细（路径/可用性/6 项计数）补全；`GET /api/storage` | P3 | S | 新 UI |
| S-13 | 账户 | 管理员用户名展示 + 忘记密码重置管理员说明；`GET /api/panel/account` | P3 | S | 新 UI |
| S-14 | 关于与更新 | 反馈/官网/GitHub/交流群静态入口（可选） | P3 | S | 新 UI |

### 6.5 非设置页新增差距（N 系列，17 项）

| ID | 页面 | 功能 | 优先级 | 规模 | 依赖 |
|---|---|---|---|---|---|
| N-01 | 账号 | 自定义提供商分组与排序（分组/色标/归属顺序/组内自动消耗规则/列表分组筛选折叠）；`/api/accounts/provider-groups` | P2 | M | 新 UI |
| N-02 | 账号 | 批量操作（代理/并发/速率/查询设置/限制器/刷新 Token/启停/预热/删除）；`/api/accounts/batch*` | **P1** | M | 新 UI |
| N-03 | 账号 | 账号凭证查看与凭证/套餐编辑（密码确认查看、API Key、无鉴权、查询凭证、人机验证令牌池）；`/api/accounts/{id}/reveal-credentials` | **P1** | M | 新 UI |
| N-04 | 账号 | 账号设置其余字段（失败后允许换号、Codex 推理档位、请求标识 UA、共享连接、查询超时/重试） | P2 | M | 新 UI |
| N-05 | 账号 | 列表视图能力（连接数、今日消耗列、列显隐/列宽、分页大小、拖拽排序队列） | P3 | S | 新 UI |
| N-06 | 账号 | 未显示账号抽屉与已下线账号移除 | P3 | S | 新 UI |
| N-07 | 账号 | 出站代理表单增强（自定义地址、轮询换 IP、EasyClash、读取系统代理、测试出口） | P2 | M | 新 UI |
| N-08 | 账号 | 添加账号初始设置（转发行为/查询/限制器/网络）+ cc-switch 导入 + 自定义提供商高级配置 | P2 | M | 新 UI |
| N-09 | 模型管理 | 获取上游模型目录（逐提供商/指定账号来源/清理失效/导入选中） | P2 | M | 新 UI |
| N-10 | 模型管理 | 提供商栏与自定义提供商/自定义模型管理 | P2 | M | 新 UI |
| N-11 | 模型管理 | 模型测试增强（多账号/并行轮次/结果明细/图片历史/管理员 Key） | P2 | M | 新 UI |
| N-12 | 网关 Key | Key 的模型范围白/黑名单编辑 | P2 | S | 新 UI |
| N-13 | 请求日志 | 中止在途请求 | P2 | S | 新 UI |
| N-14 | 日志 | 按筛选导出日志文件 + 按筛选清空 | P3 | S | 新 UI |
| N-15 | 文档 | 提供商能力适配表（`/api/plugins?scope=docs`） | P3 | S | 新 UI |
| N-16 | 插件 | 插件设置写能力补齐（运行容量/检查计划/出网代理——手机现只读「需在桌面端修改」） | P2 | S | 新 UI |
| N-17 | 签到中心 | 定时补签独立管理与活动窗口重试设置/预览 | P3 | S | 新 UI |

> 另：原 G 项细项共 142 条（S-01..S-142，见 `docs/mobile-parity-audit-pages.md`），把 G-01/02/03/04/05/06/07/08/09/10/11/12/14/16/17/18/19 拆成可逐项验收的条目。

### 6.6 对已有 G 项的修订

| G 项 | 原描述 | 修订 |
|---|---|---|
| G-20 | 提示词规则编辑器（settings-prompt-editor）P2/S 抽屉表单 | **深化为 §6.3 完整系统提示词（PromptSettingsPanel 8 文件）；规模 S→M；优先级 → P1**（用户点名最重要） |
| G-23 | 客户端识别 P3/S 缺失 | **关闭：已实现**（`ClientIdentificationSheet.tsx:75`、`api-gateway.ts:44-47`、`GatewaySection.tsx:89-95`） |
| G-21 | 网络访问限制 + captcha P2/S | **缩窄为「captcha 设置」**（`GET/PUT /api/captcha`；桌面归在账户分类 `settings-page.tsx:1342`）；网络访问写是 Tauri 命令、无 HTTP 端点，手机只读是正确形态 |
| G-24 | 版本信息未接 | **改「部分接入」**：`api-gateway.ts:24-38` 已拉 `/api/system-info`，仅用 `deployment.*`；缺口为完整 system-info 只读页 + 一键复制 |
| G-17 | 账号导出/导入缺失 | **改「部分实现」**：zcode-switch/凭证粘贴/批量导入已有；缺 `GET /api/accounts/export`、`POST /api/accounts/export-files`、`POST /api/accounts/import` 与 cc-switch 导入 |
| G-16 | 账号用量窗口等「无」 | 描述过粗：并发/RPM、自动余额查询、自定义请求头/体已实现；真正缺的见 S-122..S-129 |
| G-10 | 插件 collectors/bun/gallery/pack admin | 手机已有面更大（`ProviderPluginsSection` 50KB / `PluginStoreView` 50KB / `PluginsSourcesSheet` / `plugins-file-install`）；剩余见 N-16 + S-85..S-97 |
| G-09 | 自动维护「需先确认边界」 | 已确认：独立 maintenance 子系统（6 类任务），HTTP API 齐全（`/api/maintenance`、`/records/{id}`、`/run/{id}`、`/warmup/config`、`/warmup/manual`） |
| G-14 | 路由分组/etc | special panels 可纯 HTTP：`/api/models/compact-routes`、`/api/models/title-routes`、`/api/vision-compatibility` |

### 6.7 更新后的分期建议

- **P1 一期（原 5 项 + 新增 3 项 = 8 项）**：原 G-06 请求日志增强、G-13 路由回放/执行追踪、G-15 账号 limiter、G-22 设置-数据、G-17 账号导出导入（部分实现，补导出/导入）+ **G-20 系统提示词（M）** + **N-02 账号批量操作（M）** + **N-03 账号凭证查看/编辑（M）**。
- **P2 二期（原 10 项 + 新增 16 项 = 26 项）**：原 G-01/02/03/04/10/11/14/16/19/20（G-20 已升 P1）+ 新 S-02/03/04/07/08/09 + N-01/04/07/08/09/10/11/12/13/16。
- **P3 三期（原 10 项 + 新增 13 项）**：原 G-05/07/08/09/12/18/21/24/25 等 + 新 S-01/05/06/10/11/12/13/14 + N-05/06/14/15/17。
- **合计**：原 25 项（G-23 关闭后 24 项）+ 新增 31 项 = **55 项有效差距**。
