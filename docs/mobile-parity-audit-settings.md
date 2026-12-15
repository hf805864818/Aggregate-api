# 设置页桌面端 vs 手机端 · 补充差距审计报告

> 审计角色：只读审计代理（未修改仓库任何文件）
> 源码基线：`_parity_src/Aggregate-api-main`（main 最新解压目录；目录内无 `.git`，所有结论按实际文件行号给出）
> 对照文档：`docs/mobile-parity-plan.md`（与工作区 `mobile-parity-plan.md` 同 SHA-256 `3B5249…5781`，260 行）
> 本文**不重复登记**已有项 G-20 / G-21 / G-22 / G-23 / G-24 / G-25；已有项只在 §7 给出「修订/纠偏」。
> 桌面端 = `desktop-tauri/ui-islands/src/islands/*` + `desktop-tauri/ui-shared/*`；手机端 = `desktop-tauri/mobile/src/*`；服务端 = `desktop-tauri/src-tauri/server/src/server/*`（路径下均省略各自前缀）。

---

## 0. 结论摘要

- **新增差距项 14 项**（编号 S-01 ~ S-14；不含已有 G-20~G-25）：
  - **P2 × 6**：S-02 请求超时补全、S-03 下游心跳保活、S-04 图片压缩、S-07 第三方模型自动折叠开关补 UI、S-08 隐私脱敏完整规则编辑器、S-09 关键词替换规则编辑器。
  - **P3 × 8**：S-01 排队等待、S-05 models.dev 元数据、S-06 网页工具调用模拟、S-10 品牌设置、S-11 账号列表偏好、S-12 数据存储明细、S-13 账户信息与重置管理员说明、S-14 关于与更新的静态入口。
  - 规模：**M × 2**（S-08、S-09 规则/词表编辑器），**S × 12**；依赖：**全部为「新 UI」**（服务端 HTTP API 均已存在，无缺失后端）。
- **手机端其实已具备、已有方案误判为「无」的项（应关闭/改判）**：
  - **G-23 客户端识别**：已完整实现——`mobile/src/views/ClientIdentificationSheet.tsx:75`（load/save/preview + revision 并发校验 + 规则/分类/内置目录/预览），入口 `GatewaySection.tsx:89-95`，数据层 `core/api-gateway.ts:44-47`，sheet 注册 `core/store.ts:95`、`App.tsx:68`。→ **建议关闭 G-23**。
  - **G-24 版本信息 / `/api/system-info`**：并非「未接」——`core/api-gateway.ts:36-38` 已拉 `/api/system-info`；`GatewaySection.tsx:27-32,56-82` 用了 `deployment.host/uiHosted`，`SettingsView.tsx:230-233,878-880` 用 `probe()` 显示网关版本。缺口只剩「桌面 system-info-pane 的完整只读信息页 + 一键复制」→ **G-24 改为「部分接入」**。
  - **G-21 网络访问限制**：桌面开关走 Tauri 命令 `changeLanAccess`（`islands/settings-state.ts:855-862`，需重启），**服务端没有任何 HTTP 端点可改**；手机 `GatewaySection.tsx:63-82` 已按只读展示 `0.0.0.0 / 127.0.0.1` 与 `uiHosted`。→ **G-21 应缩为「仅 captcha 设置」**（桌面实际把它放在「账户」分类 `settings-page.tsx:1342`，不是安全分类）。
  - **G-20 提示词规则编辑器**：手机端确实没有（`mobile/src` 全仓无 `/api/prompt` 引用），但已有方案把它当成旧版 `settings-prompt-editor.tsx` 的「P2/S 抽屉表单」严重低估——桌面现行组件是 8 文件组成的 `ui-shared/settings-prompt-panel.tsx`（规则/条件/兜底/正文/预览测试/网关自带提示词/降级解除/乐观锁），**规模应修订为 M**，详见 §5。
  - 手机端**已有等价功能**：余额查询调度（`UsageScheduleSheet.tsx` 与桌面共用 `ui-shared/usage-query-settings` 同一 schema）、通知（`NotificationSheet.tsx` 4 事件 + Webhook/TG/Bark 测试保存）、CORS 开关（`SettingsSheets.tsx:1147-1167`）、开发者角色兼容（`SettingsSheets.tsx:1126-1146`）、调试模式（`LogsSheet` `SettingsSheets.tsx:754,771,786-800`）、OAuth、改密、单位/币种/汇率（`PricingSheet.tsx:10-11,55-61,234-244`）、主题/语言/底部导航自定义。
- **手机端有底层函数但没接 UI 的开关**：`fetchForwardingBundle()` 已取 `keepaliveStrip` / `reasoningCollapse`（`core/api-extras.ts:399-407,420-424`），并封装了 `saveCompatSwitch('reasoning-collapse' | 'keepalive-strip')`（`:453-470`），但 `ForwardingConfigSheet` 只渲染了 autoContinue / sanitize / privacy / ephemeral / developerRoleCompat / cors 六项（`SettingsSheets.tsx:1011-1167`），**没有渲染「第三方模型回答完自动折叠过程」开关**（→ S-07）。「保活换行丢弃」桌面设置页也没有渲染（仅 system-info 展示状态），列入备注不计差距。
- **手机端在 `ForwardingConfigSheet` 里只覆盖了 4 项超时中的 2 项、2 项重试次数（无间隔）**，且保存空值时的兜底默认（15/120）与服务端默认（30/300）不一致 → S-02。

---

## 1. 桌面设置 10 分类 × 手机现状总表

桌面分类来自 `islands/settings-model.ts:528-547`（`CATEGORIES`：服务器 / 账户 / 通知 / 通用 / 显示 / 网关 / 安全 / 数据 / 版本信息 / 关于与更新）；每张卡片另可对照 `islands/settings-search-index.ts:57-514`（全量可搜索条目）。

| 分类 | 桌面构成（file:line） | 手机现状 | 结论 / 新增项 |
|---|---|---|---|
| 服务器 | `DesktopServers`（`settings-page.tsx:1843-1847`，`desktop-servers.tsx`）：当前连接、服务器列表、测试/复制/浏览器打开、启动时自动连接上次服务器、记住远端登录、本机服务管理 | `SettingsView.tsx:472-518` 网关连接 + `SettingsSheet` 的 `ServersSheet`（`SettingsSheets.tsx:53-213`）+ `ProfileSettingsSection`（`SettingsView.tsx:553`） | 形态不同、多服务器/Profile 已覆盖；桌面「启动与连接偏好」在手机由 Profile 体系承担，不立项 |
| 账户 | `AccountPane`（`settings-page.tsx:1217-1347`）：管理员账号/改密（`:1232-1317`）、忘记密码重置说明（`:1293-1315`）、面板登录退出（`:1320-1340`）、**CaptchaSettingsPanel（`:1342`）**、OauthSettingsPanel（`:1344`） | 管理面板会话（`SettingsView.tsx:520-551`）、`PasswordSheet`（`SettingsSheets.tsx:1175`）、退出登录（`SettingsView.tsx:1015-1020`）、`OauthSheet` | 缺：管理员用户名展示与重置管理员说明（**S-13，P3/S**）；Captcha 已列 G-21（注：桌面归在账户分类） |
| 通知 | `settings-notifications.tsx`（`settings-page.tsx:1871-1873`）：启用 + 3 事件 + Webhook/TG/Bark | `NotificationSheet.tsx`（`SettingsView.tsx:729-735`）：4 事件 + 三通道 + 自定义请求头 + 测试 | 逐项核对齐平，不立项（G-27） |
| 通用 | `GeneralPane`（`settings-page.tsx:358-529）：启动与托盘（Tauri，`:419-493`）、AI 账号授权方式（`:495-524`）、新手引导（`:526`） | `loginNoAutoOpen`（`SettingsView.tsx:813-823`）、新账号默认禁用（`:824-837`）；手机自带 onboarding/profile 向导 | 托盘类为桌面专属 N/A；通用开关已齐平 |
| 显示 | `DisplayPane`（`settings-page.tsx:629-795）：主题 `:686-699`、缩放 `:702-743`、界面渲染(GPU) `:745`、语言 `:747-753`、计量单位+币种汇率 `:755`（`UnitsPanel :536-604`）、**品牌设置 `:757`**、**账号列表偏好 `:764-785`**、侧边栏菜单 `:792` | 主题 `SettingsView.tsx:746-758`、语言 `:760-781`、数据单位 `:783-809`、币种/汇率在 `PricingSheet.tsx`；导航自定义 `NavCustomizerSheet` | 缩放/GPU 桌面专属 N/A；缺品牌设置（**S-10，P3/S**）、账号列表偏好（**S-11，P3/S**） |
| 网关 | `settings-page.tsx:1857-1864`：`NetworkAccessPanel` `:1858`、`ClientIdentificationPanel` `:1861`、`UsageSchedulePanel` `:1862`、`GatewayPane` `:1863`（定义 `:945-1139`） | `GatewaySection.tsx`（`SettingsView.tsx:555`）只读网络访问 + 客户端识别入口；`UsageScheduleSheet`（`SettingsView.tsx:722-728`）；`ForwardingConfigSheet`（`:715-721`）承载部分兼容开关 | 详见 §3：缺 7 项（S-01~S-07）+ G-20 深化；已有：客户端识别、用量调度、开发者角色兼容、调试模式 |
| 安全 | `SecurityPane`（`settings-page.tsx:1142-1184）：`PrivacyPanel` `:1145`、`SanitizePanel` `:1146`、CORS `:1148-1181` | 仅 `ForwardingConfigSheet` 里的快捷开关：隐私总开关+随机占位符（`SettingsSheets.tsx:1055-1125`）、关键词替换总开关（`:1034-1054`）、CORS（`:1147-1167`） | 缺隐私规则编辑器（**S-08，P2/M**）、关键词替换规则编辑器（**S-09，P2/M**）；CORS 已有 |
| 数据 | `DataPane`（`settings-page.tsx:1349-1485）：云同步 `:1365`、整库备份/恢复 `:1367`、账号导入导出 `:1369-1411`、数据保留 `:1413-1443`、**数据存储 `:1445-1482`** | 仅数据库占用大小+压缩（`SettingsView.tsx:978-1000`）；无其它 | 云同步/备份/保留归 G-22，账号导入导归 G-17；**数据存储明细缺（S-12，P3/S，可并入 G-22）** |
| 版本信息 | `system-info-pane.tsx`（`settings-page.tsx:1885` 空挂载点，独立岛）→ `GET /api/system-info` | `api-gateway.ts:24-38` 已拉取但仅用 `deployment.host/uiHosted`；`SettingsView` 用 `probe()` 显示版本 | **G-24 修订：部分接入**（见 §7） |
| 关于与更新 | `update-panel.tsx`（`settings-page.tsx:1893` 空挂载点）：客户端/服务端更新、更新设置（通道/代理）、手机端下载、反馈与需求、官网 | 自更新链（`SettingsView.tsx:856-976`）、更新通道/自动更新（`:569-664`）、出网代理只读（`:679-688`） | 自更新链齐平（G-26）；仅缺反馈/官网/交流群等静态入口（**S-14，P3/S，可选**） |

---

## 2. 补充差距清单（新增项，不含 G-20~G-25）

| ID | 分类 | 差距项 | 桌面 file:line | 服务端 API（已存在） | 手机现状 | 缺口描述 | 优先级 | 规模 | 依赖 |
|---|---|---|---|---|---|---|---|---|---|
| S-01 | 网关 | 排队等待（次数/秒数） | `settings-page.tsx:948-969`；`settings-model.ts:727-746` | `GET/PUT /api/queue`（`http.rs:596-599`，`api/queue_api.rs:36,44`） | 无 | 手机设置页无入口；`queueMaxWaits` 0–10（默认 2）、`queueWaitSeconds` 0–120（默认 0=跟随上游建议）两项不可改 | P3 | S | 新 UI |
| S-02 | 网关 | 请求超时补全（4 项→仅 2 项） | `settings-page.tsx:861-886,971`；`settings-model.ts:687-724` | `GET/PUT /api/timeouts`（`http.rs:584-587`，`api/timeouts_api.rs:34,43`） | 部分：`SettingsSheets.tsx:988-1005` 仅 `connectTimeoutSeconds`、`streamIdleTimeoutSeconds`；`api-extras.ts:361-366` 类型已含 4 项 | 缺 `headersTimeoutSeconds`（等待响应超时，默认 300s）与 `bodyTimeoutSeconds`（非流式响应超时，默认 300s）；且手机空值兜底 15/120 与服务端默认 30/300 不一致（`SettingsSheets.tsx:938-940`），保存会静默改值 | P2 | S | 新 UI |
| S-03 | 网关 | 下游流式心跳保活（开关+秒数） | `settings-page.tsx:890-943,973` | `GET/PUT /api/stream-keepalive`（`http.rs:588-592`，`api/stream_keepalive.rs:20,24`） | 无（注意：手机 `KeepAliveSection`/`keepalive.ts` 是**本机连接守护**，不是此功能；全仓无 `/api/stream-keepalive`） | 无法在手机端开关或改间隔（默认 15s，范围 1–300，`config/types.rs:807-810`）；SSE `: keepalive` 注释行 / WS Ping | P2 | S | 新 UI |
| S-04 | 网关 | 图片压缩（开关+3 数值） | `settings-page.tsx:975-1010`；`settings-model.ts:748-785` | `GET/PUT /api/image-compress`（`http.rs:1159-1163`，`api/image_compress.rs:40,49`） | 无（全仓无 `/api/image-compress`） | `imageCompressEnabled`（默认开）、`imageCompressMaxEdge` 256–8192（默认 2048）、`imageCompressQuality` 40–95（默认 80）、`imageCompressThresholdKb` 0–10240（默认 512）四项手机不可见不可改 | P2 | S | 新 UI |
| S-05 | 网关 | models.dev 模型元数据 | `settings-page.tsx:1012-1036` | `GET/PUT /api/models/metadata`、`POST /api/models/metadata/refresh`（`http.rs:923-930`，`api/model_meta.rs`） | 无（全仓无 `/api/models/metadata`） | 开关 `modelsDevEnabled` + 状态（来源/时间/条数）+ 立即刷新，手机均无入口 | P3 | S | 新 UI |
| S-06 | 网关 | 网页工具调用模拟 | `settings-page.tsx:1038`；`settings-web-tools.tsx:14-68` | `GET/PUT /api/web-tool-emulation`（`http.rs:1155`，`api/web_tools.rs:31,41`） | 无 | 全局开关 `enabled` + 已声明能力的提供商/模型列表（`providers[].models`）不可见 | P3 | S | 新 UI |
| S-07 | 网关 | 第三方模型回答完自动折叠过程（补 UI） | `settings-page.tsx:1075-1108` | `GET/PUT /api/reasoning-collapse`（`http.rs:1106-1110`，`api/reasoning_collapse.rs`） | 部分：`api-extras.ts:405,422-424,453-470` 已有取数与 `saveCompatSwitch('reasoning-collapse')`，但 `ForwardingConfigSheet` 未渲染该开关 | 补一行开关（默认关，仅对严格识别的 Codex `/v1/responses` 生效）；同一 sheet 顺手补 `keepaliveStrip`（若桌面以后补 UI） | P2 | S | 新 UI（API 封装已有） |
| S-08 | 安全 | 隐私脱敏完整规则编辑器 | `settings-page.tsx:1145`；`settings-privacy.tsx:42-265`；`settings-privacy-rules.tsx:133,231,313` | `GET/PUT /api/privacy`、`POST /api/privacy/test`（`http.rs:1087-1091`，`api/privacy.rs:21,28,99`） | 部分：仅 `enabled` + `ephemeralPlaceholders` 两开关（`SettingsSheets.tsx:1055-1125`），`api-extras.ts:396-398,459,475-481` | 缺：`reversible`（响应还原）、`action`（mask/warn/block）、`secrets`/`personal`、14 类 `categories` 勾选、`kindActions` 逐类动作、保密词 `words`+忽略大小写+全词、`allowlist` 白名单、自定义规则 `customRules`（prefix/regex、名称、kind、动作）、`providerMode/providers` 作用范围、`revision` 乐观锁 409、实时预览测试 | P2 | M | 新 UI |
| S-09 | 安全 | 关键词替换规则编辑器 | `settings-page.tsx:1146`；`settings-sanitize.tsx:13-193`；`settings-sanitize-rules.tsx:23,113` | `GET/PUT /api/sanitize`（`http.rs:1082-1085`，`api/sanitize.rs:21,25`） | 部分：仅总开关 `sanitizeBlacklistFingerprints`（`SettingsSheets.tsx:1034-1054`），`api-extras.ts:393-395,458` | 缺：词表规则 CRUD/排序（最多 200 条）、`matchType` literal/regex、`roles` 作用角色（system/developer/user/assistant/tool/function）、`pattern`/`replacement`/`repeat`、启用开关、`sanitizeFingerprintProviders` 应用范围（全部/指定提供商，null=恢复默认）、内置默认词表恢复（`sanitizeFingerprintRules:null`） | P2 | M | 新 UI |
| S-10 | 显示 | 品牌设置 | `settings-page.tsx:757`；`settings-branding.tsx:9-114`；`islands/branding.ts` | `GET /api/panel/branding`（公开）、`GET /api/branding`、`PUT /api/branding`（`http.rs:369-370,1169-1173`，`api/branding.rs`） | 无 | 缺 `displayName`（≤64 字符）+ Logo（PNG/JPG/WebP dataURL，≤2MiB，≤4096px）+ 恢复默认 | P3 | S | 新 UI |
| S-11 | 显示 | 账号列表偏好（积分合计口径 / 隐藏账号名） | `settings-page.tsx:764-785`；`accounts-store.ts:80-88,154-174` | 无（本地 localStorage 偏好 `workbuddy-desktop-accounts-*`） | 无（`mobile/src` 无对应字段/UI） | 手机账号列表无「合计只统计筛选结果」「账号名打码」偏好；需在手机侧本地实现（键名可另起，语义一致） | P3 | S | 新 UI |
| S-12 | 数据 | 数据存储明细补全 | `settings-page.tsx:1445-1482` | `GET /api/storage`（`http.rs:633`，`api/storage_api.rs:44,78-93`） | 部分：`SettingsView.tsx:978-1000` 仅显示占用大小并压缩；`api-extras.ts:491-501` 类型缺字段 | 缺：数据库文件路径、可用状态、6 项计数（`accounts/logs/requests/dailyDays/upstreamRaw/downstreamRaw`）；服务端返回里 `debug` 同 `upstreamRaw` | P3 | S | 新 UI（需扩 mobile 类型；可并入 G-22） |
| S-13 | 账户 | 管理员用户名与「忘记密码重置管理员」说明 | `settings-page.tsx:1232-1317`（说明在 `:1293-1315`） | `GET /api/panel/account`（`http.rs:650-653`） | 部分：`SettingsView.tsx:520-551` 仅显示「管理员 / 仅 API Key」状态 | 缺用户名/注册状态展示与只读重置说明（停程序删 `kv` 表 `panelAdmin` 键，指向 docs/reset-admin）；纯说明，无写操作 | P3 | S | 新 UI |
| S-14 | 关于与更新 | 反馈/官网/GitHub/交流群静态入口 | `update-panel.tsx`（`settings-feature-card.tsx`、搜索索引 `:492-514`） | 无（外链） | 无（`SettingsView.tsx` 仅官网下载页外链） | 缺「反馈与需求」「访问官网」「开源仓库」「交流群」等外链入口；自更新链本身已齐平（G-26） | P3 | S | 新 UI（可选） |

**新增项统计**：14 项。P1=0，P2=6（S-02/03/04/07/08/09），P3=8（S-01/05/06/10/11/12/13/14）。规模 M=2（S-08、S-09），S=12。依赖全部为「新 UI」（服务端 API 齐全）；无「新 API」。

---

## 3. 桌面「网关」分类完整清单（逐项对照）

### 3.1 分类顶层（`islands/settings-page.tsx:1857-1864`）

| 顺序 | 桌面面板/组件 | 桌面 file:line | 服务端 API / 实现 | 手机现状 | 判定 |
|---|---|---|---|---|---|
| 1 | `NetworkAccessPanel`（网络访问：允许其他设备访问网关 / 同时开放网页管理面板 / 本机 API 地址 / 网页管理地址） | `settings-page.tsx:1858`；`settings-network-access.tsx:31-92`（开关 `:49-57`）；确认/注册弹窗 `:133+`；写入 `settings-state.ts:855-862` 调 Tauri `changeLanAccess`（需重启应用） | **无 HTTP 端点可写**；读态来自 `GET /api/system-info` 的 `deployment.host` / `deployment.uiHosted` | `GatewaySection.tsx:63-82` 只读展示（`host === '0.0.0.0'` / `uiHosted`），标注「需在桌面端修改」；`:83-88` 展示本机 API 地址/网页管理地址 | **桌面专属写操作 N/A；只读展示已有**（G-21 纠偏见 §7） |
| 2 | `ClientIdentificationPanel`（客户端识别规则） | `settings-page.tsx:1861`；适配器 `islands/settings-client-identification.ts`；面板 `ui-shared/client-identification-panel.tsx:53`（252 行） | `GET/PUT /api/client-identification`、`POST /api/client-identification/preview`（`http.rs:1157-1158`，`api/client_identification.rs`） | **已有**：`GatewaySection.tsx:89-95` 入口 → `ClientIdentificationSheet.tsx:75`（27KB：来源声明开关、自定义规则 CRUD/排序/预览、自定义客户端分类、内置目录、revision 并发校验）；`core/api-gateway.ts:44-47`；`store.ts:95`、`App.tsx:68` | **已有（G-23 应关闭）** |
| 3 | `UsageSchedulePanel`（余额自动查询调度） | `settings-page.tsx:1862`；`settings-usage-schedule.tsx:806`（37KB：三档预设 智能调度/防风控优先/严格按账号间隔、已禁用账号策略、高级 5 数值微调、恢复默认、服务端版本不支持降级提示） | `GET/PUT /api/usage-schedule`（`http.rs:1164-1168`，`api/usage_schedule.rs:27`；schema `config/usage_schedule.rs:16-100`） | **已有**：`SettingsView.tsx:722-728`、`AccountSheets.tsx:649` 入口 → `UsageScheduleSheet.tsx:111`（23KB：同一套三档预设、禁用策略、高级参数、恢复默认；直接 import `ui-shared/usage-query-settings` 同一 `DEFAULT_USAGE_SCHEDULE` / `USAGE_SCHEDULE_LIMITS`，`UsageScheduleSheet.tsx:13-25`） | **已有，齐平** |

### 3.2 `GatewayPane` 内部逐项（`settings-page.tsx:945-1139`）

| # | 面板 | 桌面 file:line | 字段 / 默认 / 范围（`settings-model.ts` & 服务端 config） | 服务端 API | 手机现状 | 判定 → 新项 |
|---|---|---|---|---|---|---|
| 1 | 排队等待 | `settings-page.tsx:948-969` | `queueMaxWaits` 0–10（默认 2）、`queueWaitSeconds` 0–120（默认 0=跟随上游建议）（`settings-model.ts:727-746`；`config/types.rs:885-905`） | `GET/PUT /api/queue`（`http.rs:596-599`，`api/queue_api.rs:36,44`） | 无（全仓无 `/api/queue`） | 缺 → **S-01**（P3/S） |
| 2 | 请求超时（`TimeoutPane`，`:971` 挂载） | 定义 `settings-page.tsx:861-886` | 4 项，均 1–3600s：`connectTimeoutSeconds`（默认 30）、`headersTimeoutSeconds`（默认 300）、`streamIdleTimeoutSeconds`（默认 300）、`bodyTimeoutSeconds`（默认 300）（`settings-model.ts:687-724`；TIPS `:907`） | `GET/PUT /api/timeouts`（`http.rs:584-587`，`api/timeouts_api.rs:34,43`，四项部分更新） | 部分：`SettingsSheets.tsx:988-1005,937-940` 仅渲染/保存 `connectTimeoutSeconds` 与 `streamIdleTimeoutSeconds`；类型层 `api-extras.ts:361-366,387-392,444-451` 已含 4 项 | 缺 2 项 + 默认值兜底偏差 → **S-02**（P2/S） |
| 3 | 心跳保活（`StreamKeepalivePanel`，`:973` 挂载） | 定义 `settings-page.tsx:890-943` | 开关 `enabled` + `seconds`（默认 15，1–300，`config/types.rs:807-810`）；SSE `: keepalive` / WS Ping（TIPS `:908`） | `GET/PUT /api/stream-keepalive`（`http.rs:588-592`，`api/stream_keepalive.rs:20,24`；响应含 `defaultSeconds/minSeconds/maxSeconds`） | 无（`/api/stream-keepalive` 全仓无引用；`KeepAliveSection` 是本机连接保活，无关） | 缺 → **S-03**（P2/S） |
| 4 | 图片压缩 | `settings-page.tsx:975-1010` | `imageCompressEnabled`（默认开）、`imageCompressMaxEdge` 256–8192（默认 2048）、`imageCompressQuality` 40–95（默认 80）、`imageCompressThresholdKb` 0–10240（默认 512）（`settings-model.ts:748-785`；`api/image_compress.rs` 头注释） | `GET/PUT /api/image-compress`（`http.rs:1159-1163`，`api/image_compress.rs:40,49`） | 无（全仓无 `/api/image-compress`） | 缺 → **S-04**（P2/S） |
| 5 | models.dev 模型元数据 | `settings-page.tsx:1012-1036` | 开关 `modelsDevEnabled` + 状态（来源/生成时间/条数）+ 「立即刷新」（`settings-model.ts`，TIPS `:923`） | `GET/PUT /api/models/metadata`、`POST /api/models/metadata/refresh`（`http.rs:923-930`，`api/model_meta.rs`；PUT body `{modelsDevEnabled: bool}`） | 无（全仓无 `/api/models/metadata`） | 缺 → **S-05**（P3/S） |
| 6 | 网页工具调用（`WebToolsPanel`） | `settings-page.tsx:1038`；`settings-web-tools.tsx:14-68` | 开关 `enabled` + `providers[{id,label,models}]` 只读列表（`api/web_tools.rs:11-31`） | `GET/PUT /api/web-tool-emulation`（`http.rs:1155`，`api/web_tools.rs:31,41`） | 无 | 缺 → **S-06**（P3/S） |
| 7 | 开发者角色兼容 | `settings-page.tsx:1040-1073` | 单开关 `developerRoleCompat`（默认开，`api/role_compat.rs` 头） | `GET/PUT /api/developer-role-compat`（`http.rs:1097-1100`） | **已有**：`ForwardingConfigSheet` `SettingsSheets.tsx:1126-1146`；`api-extras.ts:402-404,461-464` | **已有**（注：手机叫「Developer 角色自动降级」） |
| 8 | 第三方模型回答完自动折叠过程 | `settings-page.tsx:1075-1108` | 单开关 `thirdPartyReasoningCollapse`（默认关，`api/reasoning_collapse.rs` 头） | `GET/PUT /api/reasoning-collapse`（`http.rs:1106-1110`） | **部分**：取数与保存封装都在（`api-extras.ts:405,422-424,453-470`），但 `ForwardingConfigSheet` 渲染列表只有 autoContinue/sanitize/privacy/ephemeral/developerRoleCompat/cors（`SettingsSheets.tsx:1011-1167`），**无此开关** | 缺 UI → **S-07**（P2/S） |
| 9 | 系统提示词（`PromptPanel` → `PromptSettingsPanel`） | `settings-page.tsx:844-846,1110`；`ui-shared/settings-prompt-panel.tsx:17` 等 7 文件（详见 §5） | 规则列表（条件/逻辑/模式/正文来源）+ 兜底 + 命中测试 + 网关自带提示词三段 + 内容拦截降级解除；上限 200 规则/32 条件/100 值/1MiB 文本 | `GET/PUT /api/prompt/rules`、`POST /api/prompt/rules/preview`、`GET/PUT /api/prompt`（`http.rs:1240-1245`） | 无（`mobile/src` 全仓无 `/api/prompt`、无规则/Prompt 组件） | **G-20 已列；规模 S→M 修订 + 详化见 §5、§7** |
| 10 | 调试模式 | `settings-page.tsx:1112-1136` | 单开关；保存上游原始报文（头部凭据 `[redacted]`），最近 500 条（TIPS `:918,940`） | `GET/PUT /api/debug`（`http.rs:623-627`，`api/debug_api.rs`） | **已有**：`LogsSheet` `SettingsSheets.tsx:754,771,786-800`（标题「调试日志模式 (Debug)」）；`api-extras.ts:483-489` | **已有**（入口在「运行日志」抽屉） |

### 3.3 网关分类逐项缺口细节

- **S-01 排队等待**：两项数值没有入口；`queue_api.rs` 允许部分字段 PUT 并回全量。移动端建议把 `saveQueue` 并入现有 `ForwardingConfigSheet` 的「重试与超时」网格（同一卡片加两行数字输入），无需新 sheet。校验：0–10 / 0–120 整数，非法 400。
- **S-02 请求超时补全**：`TimeoutPane` 与移动 `ForwardingConfigSheet` 用同一 `/api/timeouts`。注意手机 `SettingsSheets.tsx:904-925` 只在字段存在时回填，缺失时保留硬编码初值 `'15'`/`'120'`，保存时 `'15' || ...` → 若用户没改也会把服务端 30/300 静默改成 15/120；修复时应从响应取全 4 项并展示服务端值，空值不提交或按服务端默认填充（默认 30/300/300/300）。
- **S-03 心跳保活**：服务端返回 `{enabled, seconds, defaultSeconds, minSeconds, maxSeconds}`（`stream_keepalive.rs:70-78` 附近）。移动 UI 一个开关 + 秒数输入（保存仅在有变更时 PUT `{enabled}` 或 `{seconds}`）。
- **S-04 图片压缩**：服务端 GET 返回 `imageCompressEnabled` + 三项；建议做成 `ImageCompressSheet` 或放在「转发与超时参数」抽屉新增分区。保存 PUT 部分字段；开关默认开启，手机端首次展示必须等 GET 回来再允许拨动（桌面同款 `disabled={snap.imageCompress.status !== 'ready'}` 取舍）。
- **S-05 models.dev**：GET `/api/models/metadata` 同时给 `modelsDevEnabled` 与 `status()`（索引来源/生成时刻/条数）；PUT `{modelsDevEnabled}`；POST `/api/models/metadata/refresh` 永远 2xx，结果行 `status` 为 `refreshed|skipped|failed`，UI 按结果行提示而非报错。移动端做一张只读状态卡 + 开关 + 刷新按钮即可。
- **S-06 网页工具调用**：仅一个开关 + 只读 provider 徽标列表；可并入 S-05 同页/同抽屉的「网关杂项」。
- **S-07 折叠过程开关**：`ForwardingConfigSheet` 的 `bundle` 已有 `reasoningCollapse` 字段（`api-extras.ts:373,422-424`），只需在协议兼容开关 `ListGroup` 末尾加一个 `ListItem`（`checked={Boolean(bundle?.reasoningCollapse)}`，onChange → `saveCompatSwitch('reasoning-collapse', next)`，含失败回滚 `prev` 模式，与 `developerRoleCompat` 同形）。

---

## 4. 桌面「安全」分类完整清单（逐项对照）

`SecurityPane` 固定渲染三块（`settings-page.tsx:1142-1184`），无其它项。

### 4.1 隐私脱敏 `PrivacyPanel`

- 桌面：`settings-page.tsx:1145`；组件 `settings-privacy.tsx:42-265`；规则子组件 `settings-privacy-rules.tsx:133`（自定义识别规则）、`:231`（保密词/白名单）、`:313`（实时预览）；模型 `settings-privacy-model.ts`（`PrivacyState/PrivacyPatch/PrivacyPreviewResult/DEFAULT_PRIVACY_CATEGORIES`）。
- 服务端：`GET /api/privacy`、`PUT /api/privacy`、`POST /api/privacy/test`（`http.rs:1087-1091`；`api/privacy.rs:21,28,99`）。
  - PUT 支持的字段（`privacy.rs:146-220+`）：`enabled`、`reversible`、`ephemeralPlaceholders`、`action`（`mask|warn|block`）、`secrets`、`personal`、`categories`（map<string,bool>）、`kindActions`（map<string,action>|null）、`words`（string[]）、`wordsIgnoreCase`、`wordsWholeWord`、`customRules`（`[{id,name,kind,enabled,matchType:'prefix'|'regex',pattern,action?}]`）、`allowlist`、`providerMode`（`exclude|include`）、`providers`、以及可选 `revision`（64 位十六进制做乐观锁，冲突 409；不带 revision 时也可保存）。
  - `POST /api/privacy/test` body：`{ text: string, config?: PrivacyPatch }`（`config` 缺省用当前已存配置并强制 enabled）；返回 `{maskedText, restoredText, blocked, blockMessage, matches:[{kind,label,count,action}]}`。
  - GET 返回 `revision`、`providerOptions`、`categoryOptions`、`vaultEntries`、`limits`（桌面默认值 `settings-privacy-model.ts:149-160`：maxWords 200 / maxWordChars 256 / maxAllowlist 200 / maxCustomRules 50 / minPrefixChars 3 / maxPrefixChars 64 / maxRegexChars 500 / maxTestTextBytes 32KiB）。
- 桌面控件清单（`settings-privacy.tsx`）：
  - `:102` `enabled` 开关；`:107` `reversible`（响应还原）；`:112` `ephemeralPlaceholders`（随机且隐藏类型占位符）；
  - `:139-151` `action` 默认处理方式（遮罩替换 / 仅提醒 / 拦截请求）；
  - `:156` `secrets` 自动识别密钥/钱包/凭据；`:162` `personal` 识别 PII；
  - `:171-181` 14 类 PII 勾选（`email/phone_cn/id_card_cn/bank_card/ssn/passport/iban/birthday/mac/serial/public_ip/home_path/userhost/bucket`，前 10 默认开，后 4 默认关，`settings-privacy-model.ts:95-110`）；每类可配 `kindActions`；
  - `:189-214` 作用范围 `providerMode`（全部提供商（排除选中）/ 仅指定提供商）+ `providers` 多选；
  - `:219` 自定义识别规则区（新增/编辑/删除/启用；prefix 需≥3 字符、regex 后端校验不支持环视/反向引用；动作可跟随全局/遮罩/提醒/拦截）；
  - `:226` 保密词区：`words` 每行一条、`wordsIgnoreCase`、`wordsWholeWord`、`allowlist` 每行一条；
  - `:239-243` 试一试实时预览：输入文本 → `POST /api/privacy/test {text, config: draft}` → 展示命中列表、发往上游预览、还原回客户端预览、是否拦截；
  - `:247-255` 底部状态：有未保存修改 / 保存设置 / 放弃修改 / 刷新。
- 手机现状：`ForwardingConfigSheet` 只提供 `enabled` 与 `ephemeralPlaceholders` 两个开关（`SettingsSheets.tsx:1055-1125`），使用 `GET/PUT /api/privacy`（`api-extras.ts:396-398,459,475-481`，带 `revision`）。**无任何规则/词表/作用范围/测试 UI**。
- 缺口：**S-08**（P2 / M / 新 UI）。依赖 `GET /api/privacy`（响应已含全部 state + limits + providerOptions + categoryOptions + revision）、`PUT`（全量或部分，带 revision）、`POST /api/privacy/test`。移动建议：新 sheet「隐私脱敏设置」，分区：总开关与三个布尔、默认处理方式 SegmentedControl、检测范围（secrets/personal + PII 多选）、保密词与白名单（每行一条 textarea）、自定义规则列表（复用 ClientIdentificationSheet 的二级编辑抽屉模式）、作用范围、实时测试区、底部保存（409 冲突时提示刷新并保留草稿）。

### 4.2 关键词替换 `SanitizePanel`

- 桌面：`settings-page.tsx:1146`；组件 `settings-sanitize.tsx:13-193`；规则子组件 `settings-sanitize-rules.tsx:23`（编辑弹窗）、`:113`（规则表格）；模型 `settings-sanitize-model.ts`（`SANITIZE_ROLES`、`SanitizeRule/SanitizePatch/SanitizeState`）。
- 服务端：`GET/PUT /api/sanitize`（`http.rs:1082-1085`；`api/sanitize.rs:21,25,52-91`）。
  - 请求字段：`sanitizeBlacklistFingerprints`（总开关）、`sanitizeFingerprintRules`（规则数组；`null`=恢复内置默认词表，`[]`=空词表，缺省=不改）、`sanitizeFingerprintProviders`（提供商数组；`null`=恢复默认范围（WorkBuddy 国内版+国际版），`[]`=全部提供商）。
  - 规则结构：`{id, name, enabled, matchType: 'literal'|'regex', pattern, replacement, repeat, roles: ['system'|'developer'|'user'|'assistant'|'tool'|'function']}`；`repeat` 仅正则删除且替换为空时可用（重复清理直到不再变化）；`roles` 空=全部角色（沿用旧行为，含思考内容/工具参数），非空=只改消息正文。
  - GET 响应另含：`defaultRules`、`customRules`、`providerOptions`、`roleOptions`、`limits{maxRules:200,maxNameChars:128,maxPatternChars:4096,maxReplacementChars:4096}`、`saved`（`api/sanitize.rs:125-153`）。
- 桌面 UI 能力：总开关；状态文案（已启用 N 条规则，应用于…）；应用提供商范围（全部/指定，`MultiSelect`）；打开词表弹窗：规则表格（启用/规则/匹配方式/消息角色/匹配内容/替换内容/操作），上移/下移/删除/新增/编辑；编辑弹窗（名称、匹配方式、启用、消息角色：全部/指定角色多选、匹配内容、替换内容、正则删除时的「重复清理」；零宽空格提示）；恢复默认词表；「有未保存的修改」/保存设置。
- 手机现状：只有总开关（`SettingsSheets.tsx:1034-1054`，`saveCompatSwitch('sanitize', next)` → PUT `{sanitizeBlacklistFingerprints: enabled}`；`api-extras.ts:393-395,458`）。
- 缺口：**S-09**（P2 / M / 新 UI）。移动建议：新 sheet「关键词替换」复用规则表格（移动端用卡片列表替代表格）+ 编辑抽屉 + 提供商多选（PickerSheet 多选）+ 恢复默认（发送 `sanitizeFingerprintRules: null`，注意与 `[]` 清空语义区分）。

### 4.3 网关跨域访问（CORS）

- 桌面：`settings-page.tsx:1148-1181`（开关 `:1163-1170`，极性：开启=bad 提醒色）；服务端 `GET/PUT /api/cors`（`http.rs:1125-1128`，`api/cors.rs`，键 `corsEnabled`，默认关）。
- 手机现状：**已有** —— `ForwardingConfigSheet` `SettingsSheets.tsx:1147-1167`（「允许浏览器跨域 (CORS)」开关），`api-extras.ts:408,425,469`。**无需新增**。

### 4.4 安全分类之外但相关（供核对）

- 机器人校验（captcha）在桌面挂在**账户**分类：`settings-page.tsx:1342`，`settings-captcha.tsx`（ALTCHA 本地验证 / Cloudflare Turnstile：siteKey、secretKey 只写不回显、hostnames），服务端 `GET/PUT /api/captcha`（`http.rs:1177-1180`，`api/captcha.rs`）。手机无（G-21 保留）。
- Cline 伪装头（`/api/cline/headers`）不在设置页，是插件管理面板（设置搜索索引 `:396-403` 直接跳插件详情），不由本页负责。

---

## 5. 系统提示词（`PromptSettingsPanel`）专题

### 5.1 桌面组件文件与职责

| 文件 | 行数 | 职责（关键行） |
|---|---:|---|
| `ui-islands/src/islands/settings-prompt-api.ts` | 20 | 把 `window.workbuddyDesktop` 桥（`getPromptRules/savePromptRules/previewPromptRules/savePrompt`）适配为 `PromptApi`（`load/save/preview/saveGateway`） |
| `ui-islands/src/islands/settings-page.tsx` | — | `PromptPanel` `:844-846` 注入 `promptRulesApi`；挂载于网关分类 `:1110`；`active={snap.category === 'gateway'}` 才加载 |
| `ui-shared/settings-prompt-panel.tsx` | 198 | 主面板 `PromptSettingsPanel` `:17`：加载/采纳 `:43-59`、整配置提交 `commit` `:66-88`（带 revision，成功后 adopt + 派发 `PROMPT_CHANGED`）、规则上移下移 `move` `:102`、新建规则 `createRule` `:110`（追加到列表末尾）、正文保存 `saveBody` `:128`、降级解除 `clearDegrade` `:133-147`；渲染规则列表/兜底/测试器/网关段/降级条 |
| `ui-shared/settings-prompt-rule.tsx` | 162 | 规则行：`PromptRuleFields` `:68`（名称、启用、逻辑 all/any、条件行、模式、来源摘要、编辑正文）；条件行 `ConditionRow` `:46` + `ValueField` `:14`（按字段给候选/支持即时保存）；`PromptRuleRow` `:131`（折叠摘要、上移/下移/删除、启用开关） |
| `ui-shared/settings-prompt-body.tsx` | 120 | `PromptBodyDialog` `:7`（正文编辑：文本/文件来源切换；保存传 `{mode,file,text}`）；`PromptGatewayDialog` `:74`（网关自带提示词三段 `identity/stable/dynamic` 并排编辑，保存 `Partial<GatewayBlocks>` 或 `null` 恢复官方原文） |
| `ui-shared/settings-prompt-create.tsx` | 84 | `PromptRuleCreateDialog` `:8`：基于 `blankRule(t)` 新建规则（默认 enabled、logic all、一条 provider is 空值条件、mode custom） |
| `ui-shared/settings-prompt-tester.tsx` | 76 | `PromptRuleTester` `:7`：选 provider/client/model/upstreamModel（datalist 提示来自 `view.models`/`view.upstreamModels`），`api.preview({config: configPayload(config), sample})`，结果 `{ruleId,index,name,mode,upstreamModel}`；`onLocate(ruleId)` 展开并滚动到命中规则 |
| `ui-shared/settings-prompt-gateway.tsx` | 47 | `PromptGatewaySection` `:7`：逐提供商网关自带提示词开关（`provider.gatewayNote` 非空才出现）与「编辑网关提示词」（`gatewayBlocks` 作初始值/恢复目标），`saveGateway({promptGateway:{[id]:bool|null}})` / `saveGateway({promptGatewayText:{[id]:blocks|null}})` |
| `ui-shared/settings-prompt-types.ts` | 154 | 全部类型（§5.2）与纯函数：`configPayload` `:80-91`（剥掉视图字段，生成服务端可接受的严格结构）、`modeLabel/modeHint/sourceLabel/fieldLabel/operatorLabel/conditionText/operators/isModelField/uid/blankRule` |
| `ui-shared/settings-prompt.css` | — | 面板样式（手机不复用） |
| （旧）`ui-islands/src/islands/settings-prompt-editor.tsx` / `settings-prompt-rows.ts` | 16KB / 1KB | **当前未被设置页引用**（全仓只在 `settings-cloud-sync.tsx:35` 注释里提到）；属于旧版 `/api/prompt` 全局/按提供商弹窗。已有方案 G-20 写的 `settings-prompt-editor` 即指它 |

### 5.2 规则模型（`settings-prompt-types.ts` + 服务端 `core/prompt/rules.rs`）

- 枚举：
  - `PromptMode = 'passthrough' | 'custom' | 'append'`（透传 / 替换 / 追加；`modeHint`：custom=移除客户端 system 与开发者指令改用本提示词；append=保留客户端提示词再追加；passthrough=原样）。
  - `PromptField = 'provider' | 'client' | 'model' | 'upstream_model'`（提供商 / 客户端 / 请求模型 / 上游模型）。
  - `PromptOperator = 'is' | 'is_not' | 'contains' | 'not_contains' | 'glob' | 'regex'`；**provider/client 只允许 `is|is_not`**，model/upstream_model 六种全开（`operators(field)`）。
  - `PromptLogic = 'all' | 'any'`（同一规则内条件 AND / OR）。
- 条件：`{ id: string, field: PromptField, op: PromptOperator, values: string[] }`。
- 正文：`{ mode: PromptMode, file: string, text: string }`（`text` 界面正文优先于 `file`；都空用内置默认；`passthrough` 时不用）。
- 规则：`{ id, name, enabled, logic, conditions: PromptCondition[] }` + 正文三字段。
- 配置：`{ rules: PromptRule[], fallback: PromptContent }`（fallback 无 conditions）。
- 视图字段（服务端 GET 返回，PUT 不接受）：`effectiveText`、`source: 'none'|'builtin'|'inline'|'file'`、`lines`、`fileError`；规则/兜底都带。
- `PromptView`（GET `/api/prompt/rules` 响应）：`config{rules[],fallback}`、`revision`、`providers[{id,label,gatewayNote,gatewayChars,gatewayBlocks}]`、`clients[{id,label}]`、`models[]`、`upstreamModels[]`、`maxRules`、`maxConditions`、`maxValues`、`maxTextBytes`、`configError`、`degradeActive`、`degradeUntilText`、`gateway: Record<providerId, boolean>`、`gatewayText: Record<providerId, Partial<{identity,stable,dynamic}>>`。
- 服务端上限（`core/prompt/rules.rs:6-10`）：`MAX_RULES=200`、`MAX_CONDITIONS=32`、`MAX_VALUES=100`、`MAX_PATTERN_CHARS=256`、`MAX_TEXT_BYTES=1MiB`。
- 匹配语义：规则**自上而下**，第一条 `enabled && conditions 非空` 且命中的生效（`all` 或 `any`）；未命中走 `fallback.mode`。
- 匹配输入四元组：`provider`、`client`（客户端识别结果，`clients` 列表 = 内置 CLIENTS 目录 + 客户端识别里的自定义客户端 + `{id:'other',label:'未识别客户端'}`，`api/prompt_rules.rs:24-33`）、`model`（请求模型）、`upstream_model`（实际转发模型；预览时省略会按路由组/模型映射自动推导，`prompt_rules.rs:113-151`）。
- 持久化（`config/prompt_rules.rs`）：`KEY_PROMPT_RULES="promptRules"`；`fallback` 会同步写回旧键 `promptMode/promptFile/promptText`（`:90-94`）；`revision` = 对 7 个键（`promptRules/promptMode/promptFile/promptText/promptProviders/promptGateway/promptGatewayText`）做 SHA-256（`:12-17`）；旧版 `promptProviders` 在未配置 `promptRules` 时以「一提供商一规则」投影出来（`rules_view`，`api/prompt_rules.rs:12-22`）；已启用规则/兜底若指定 `file` 且正文为空，保存时会读文件校验（`:72-79,81-84`）。
- 降级状态（内容拦截）：`degradeActive` / `degradeUntilText` 来自 `core::degrade`；`clearDegrade` 写入走 `PUT /api/prompt {clearDegrade:true}`。
- `PromptApi` 接口（`types.ts:44-56`）：
  - `load(): Promise<PromptView>`
  - `save({config: PromptConfig, revision: string}): Promise<PromptView>`
  - `preview({config: PromptConfig, sample: PromptSample}): Promise<PromptPreview>`
  - `saveGateway({promptGateway?, promptGatewayText?, clearDegrade?})`

### 5.3 服务端 API 契约（逐端点）

所有路由登记在 `http.rs:1240-1245`：

| 方法与路径 | 请求体（严格 camelCase） | 响应 / 错误 |
|---|---|---|
| `GET /api/prompt/rules` | 无 | `PromptView`（§5.2 全字段，`api/prompt_rules.rs:35-52`） |
| `PUT /api/prompt/rules` | `{ config: { rules: Rule[], fallback: Content }, revision: string }`；`#[serde(rename_all="camelCase", deny_unknown_fields)]`（`prompt_rules.rs:64-76`）。**Rule 字段**：`id,name,enabled,logic,conditions[{id,field,op,values}],mode,file,text`；**Content**：`mode,file,text`（无 `effectiveText/source/lines/fileError`，多传会 400） | 成功：与 GET 相同 `PromptView`；400：校验失败（`系统提示词规则不完整：…` / `rules::validate_*` 文案）；409：`系统提示词已在其他位置修改，请刷新后再保存；当前草稿未丢失`（`api/prompt_rules.rs:78-94`、`config/prompt_rules.rs:81-97`） |
| `POST /api/prompt/rules/preview` | `{ config: {rules,fallback}, sample: { provider, client, model, upstreamModel? } }`（`upstreamModel` 缺省自动推导；长度上限 provider/client 128、model/upstreamModel 4096；`Sample` `prompt_rules.rs:96-111`） | 200：`{ ruleId: string\|null, index: number\|null, name: string\|null, mode: 'passthrough'\|'custom'\|'append', upstreamModel: string }`（无命中时 `ruleId/index/name=null`、`mode=fallback.mode`）；400：`命中测试内容不完整：…` / 配置校验失败 / 条件无效（`prompt_rules.rs:153-205`） |
| `GET /api/prompt` | 无 | 旧全局/兼容形态：`promptMode, promptFile, promptText, promptSource, promptFileError, promptLines, degradeActive, degradeUntil, degradeUntilText, promptProviders, promptGateway, promptGatewayText, promptProviderOptions`（`api/prompt.rs:508-543`） |
| `PUT /api/prompt` | 部分更新，未出现或 `null` = 不改；`promptMode?`（枚举）、`promptFile?`（空串=清除）、`promptText?`（空串=清除）、`promptProviders?`、`promptGateway?`（`{[providerId]: bool\|null}`）、`promptGatewayText?`（`{[providerId]: {identity?,stable?,dynamic?}\|null}`）、`clearDegrade?`（true 解除降级）（`api/prompt.rs:61-71,88-130`） | 成功后返回与 GET 相同 JSON；400 参数非法；409 已启用 `promptRules` 时写非空 `promptProviders`（`已使用多条件提示词规则，请刷新设置页后编辑规则`，`api/prompt.rs:83-86`） |

说明：桌面系统提示词面板只直接调用 `GET/PUT /api/prompt/rules`、`POST /api/prompt/rules/preview` 与 `PUT /api/prompt`（保存网关自带提示词/解除降级）；`GET /api/prompt` 的旧字段有一部分已被 `GET /api/prompt/rules` 的 `gateway/gatewayText/providers` 覆盖。

### 5.4 桌面交互/状态语义（手机实现需保持一致）

1. **整配置提交**：任何结构变更（启用、改名、上移、下移、删除、改条件、改兜底模式）都是一次全量 `PUT /api/prompt/rules`，带当前 `revision`；提交中 `inFlight/busy` 锁住所有操作；成功后 `adopt(saved)` 重设 draft 并清 dirty。移动端不要发明逐条 PATCH（服务端没有）。
2. **草稿与冲突**：409 时保留 draft（`dirty` 不清），展示错误 + 「重试保存」（用同一 draft + 刷新后的 revision？桌面重试仍用旧 revision，所以需先刷新/或按桌面原样提供两个动作）；桌面头部有「刷新」。
3. **捕获状态徽标**：`capture = fallback.mode !== 'passthrough' || 任一 enabled 规则（条件值非空 && mode !== 'passthrough'）` → 「已接管」/「透传」。
4. **正文来源优先级**：`text`（inline）> `file` > 内置默认；`passthrough` 时 `effectiveText` 为空。`PromptBodyDialog` 打开时若 `text` 为空且 mode 非 passthrough，会用 `effectiveText` 预填。
5. **规则新建**：`blankRule()` 默认 `logic:'all'`、一条 `provider is []` 条件、`mode:'custom'`；保存时**追加到规则列表末尾**（`settings-prompt-panel.tsx:110-127`）。
6. **规则条件值**：provider/client 从 `view.providers` / `view.clients` 取 label 展示；model/upstream_model 自由文本（桌面用 `<datalist>` 给候选，手机没有 datalist）。
7. **命中测试**：默认样本取第一个 provider/client/model；调用的是**当前草稿**（未保存也可测）；命中后 `onLocate(ruleId)` 展开并滚动到该规则。
8. **网关自带提示词**：只在 `provider.gatewayNote` 非空或已存在覆盖时显示；`gateway[providerId]` 缺省视为 `true`（默认装）；`gatewayText` 只存改过的段（缺段=用官方原文 `gatewayBlocks`）；三段可各自清空=回官方原文，三段全空=该家回官方原文；对话框保存发 `promptGatewayText: {[id]: {…}|null}`。
9. **降级条**：`degradeActive` → 文案「内容拦截降级中，将于 {degradeUntilText} 自动解除。」+「立即解除」按钮 → `saveGateway({clearDegrade:true})` → 重新 `load()`。
10. **事件刷新**：面板监听 `window` 的 `client-identification-changed`（`IDENTIFICATION_CHANGED`）与 `wb:settings-load`，在非 dirty/非编辑时重载；保存后派发 `wb:prompt-rules-changed`（`PROMPT_CHANGED`）。`active=false` 不加载。
11. **配置损坏**：`view.configError` 非空时显示警告（规则 JSON 坏掉不会拒绝转发，但规则不生效）。
12. **无权限**：管理端点都挂 protected；`role=user` 的 Key 会被 403/401 挡住（与手机插件设置同口径，`SettingsView.tsx:154-162,638-663` 已有锁定态样式可复用）。

### 5.5 手机端适配建议

**数据层（新增 `mobile/src/core/api-prompt.ts`）**

```ts
import { apiCall } from './client'
import type { PromptApi, PromptView } from '../../../ui-shared/settings-prompt-types'

export const promptApi: PromptApi = {
  load: () => apiCall<PromptView>('/api/prompt/rules'),
  save: ({ config, revision }) =>
    apiCall<PromptView>('/api/prompt/rules', { method: 'PUT', body: { config, revision } }),
  preview: ({ config, sample }) =>
    apiCall('/api/prompt/rules/preview', { method: 'POST', body: { config, sample } }),
  saveGateway: payload => apiCall('/api/prompt', { method: 'PUT', body: payload }),
}
```

- 直接复用 `ui-shared/settings-prompt-types.ts` 的类型与纯函数（手机端已有多处 `../../../ui-shared/*` 引用先例：`usage-query-settings`、`client-identification`、`login-browser-prefs`）。**提交前必须用 `configPayload(config)`** 剥掉视图字段（`effectiveText/source/lines/fileError` 等），否则服务端 `deny_unknown_fields` 直接 400。
- 保存成功后用响应 `adopt`，记住新 `revision`；失败 409 时保留草稿并提示刷新。
- 退出/重进 sheet 时重新 `load()`；监听 `wb:client-identification-changed` 事件（手机 `ClientIdentificationSheet.tsx:100` 已在用同名事件）在非 dirty 时重载（客户端清单会变）。保存后 `window.dispatchEvent(new Event('wb:prompt-rules-changed'))`。

**入口与路由**

- 在 `SettingsView.tsx`「监控与转发」列表新增一行「系统提示词」（建议放在「转发与超时参数」下方 / 或 `GatewaySection` 的网关分组内）；
- `core/store.ts` `SheetState`（`:75-96`）加 `{ kind: 'prompt-rules' }`；`App.tsx` sheet switch（`:66-68` 附近）加分支；
- 页面拆两级：一级 `PromptRulesSheet`（BottomSheet，长内容滚动），二级规则编辑/正文编辑/网关提示词编辑用同一组件内的子抽屉（沿用 `ClientIdentificationSheet.tsx` 的「底部抽屉里再叠编辑抽屉，两级都走本组件」模式，`store.ts:94` 注释；确保 Android 返回键逐层退出）。

**一级页布局建议（360px 宽）**

1. 头部：标题「系统提示词」+ 捕获徽标（已接管/透传）+ 刷新按钮；错误条 + 重试保存。
2. 「匹配规则」：说明「从上到下匹配，第一条命中的生效」+ 「＋新建规则」（`rules.length >= view.maxRules` 禁用）。
3. 规则卡片（折叠）：名称、启用 Switch、`conditionText` 摘要、`modeLabel`、`sourceLabel`（`内置默认/自定义正文/文件 · N 行`）；展开后：条件列表（每条：字段 Select、操作符 Select（按 `operators(field)` 限制）、值编辑（chips + 输入；模型字段给 `view.models`/`view.upstreamModels` 候选 PickerSheet，不要用 `<datalist>`）、删条件）、逻辑 all/any、模式 Select、正文摘要 + 「编辑正文」、上移/下移（`move`，到边界禁用）、删除（可滑或按钮）。
4. 兜底行：徽标「兜底 / 未命中任何规则」、模式 Select（custom/append/passthrough）、「编辑正文」、`sourceLabel`。
5. 命中测试：4 个选择器（provider、client、model、upstreamModel，默认取视图首项）+ 「测试」，结果显示 `命中规则：{name}（第 {index+1} 条）· {mode}` 或 `未命中任何规则 · 采用兜底（{mode}）`；命中时提供「定位」展开对应卡片。
6. 网关自带提示词分区：只列 `gatewayNote` 非空或已有覆盖的 provider；每行：名称、Switch（`gateway[id] ?? true`）、`约 {gatewayChars} 字符`、已有覆盖段数、「编辑」→ 二级对话框：三段（第一段身份句 / 第二段稳定段 / 第三段动态段）三个 textarea + 说明（`gatewayBlocks` 为重置目标）+ 保存 `Partial<GatewayBlocks>` 或「恢复官方原文」(`null`)。
7. 降级条（`degradeActive`）：说明 + 「立即解除」。
8. `configError` 警告条。

**二级编辑（规则新建/编辑）**

- 新建：用 `blankRule(t)`，保存走 `promptApi.save({config: {...draft, rules:[...draft.rules, rule]}, revision})`，成功后关抽屉并 adopt；失败 409 保留并提示刷新。
- 编辑：改完点保存 → 同样全量 PUT（只替换 `rules` 中同 id 项）；条件行验证：至少 1 个条件（否则服务端 `validate_rules` 会拒绝，或该规则永远不会命中）；值不得为空（空值条件被跳过）；`maxConditions`/`maxValues` 超限前端先挡。

**正文编辑（`PromptBodyDialog` 等价）**

- 来源切换：自定义正文（text）/ 文件（file）；textarea 高度约 45vh，等宽字体；`mode === 'passthrough'` 时正文不生效（可隐藏或提示）；保存传 `{mode, file, text}`；文件路径有 `fileError` 时展示原因；`text` 清空=回落文件/内置默认；最大 1MiB。

**其它移动端注意点**

- 移动端没有 `<datalist>`：model 字段用 PickerSheet 或「选择 + 手动输入」；provider/client 用 `view.providers/view.clients` 多选/单选。
- 文本输入避免受控整页重渲染：把条件值输入与文本编辑的 draft 放局部 state，提交时回填（参考桌面 `ValueField` 的 `immediate` 与 `draft` 模式，`settings-prompt-rule.tsx:14-45`）。
- 不显示 web 专属的 CSS 类（`settings-prompt.css` 是桌面样式），用手机现有 `BottomSheet/CommonCard/ListGroup/ListItem/CommonSwitch`。
- 不发送 `promptProviders`（规则已配置时服务端 409）。
- 权限：401/403 时按只读 Key 锁定态提示「用管理员账号登录」（复用 `SettingsView.tsx:638-663` 样式）。

### 5.6 规模与验收修订（G-20）

- 已有 G-20 写「提示词规则编辑器（settings-prompt-editor）| P2 | S | 抽屉表单」，**应修订为**：范围 = 完整 `PromptSettingsPanel`（规则/条件/兜底/正文/测试/网关自带提示词/降级/乐观锁）；规模 **S→M**（2–5 人日）；依赖仍为「新 UI（API 已有）」；优先级 P2 保持。
- 验收要点（补充）：
  1. 规则的 4 种字段 × 允许的操作符、all/any、上移下移顺序与「第一条命中」语义与服务端 preview 一致；
  2. 保存必须带 revision，409 不丢草稿；
  3. 正文来源优先级（inline > file > 内置默认）与 `sourceLabel` 正确；
  4. 网关自带提示词：缺省开启、三段部分覆盖、恢复官方原文（`null`）可用；
  5. 降级状态展示与 `clearDegrade` 生效；
  6. 360px 宽、深浅色、Android 返回键两级退出。

---

## 6. 其它分类的补充核对

### 6.1 通用
- 桌面「启动与托盘」（`settings-page.tsx:419-493`）：closeToTray / lightweightMode / showTrayIcon / hideDockWhenMinimized / autostart / floatIslandEnabled / floatIslandLaunchOnly —— Tauri 主进程配置，**手机 N/A**。
- 「AI 账号授权方式」（`:495-524`）：`loginNoAutoOpen` 手机已有（`SettingsView.tsx:813-823`，共用 `ui-shared/login-browser-prefs`）；`newAccountsDisabledByDefault` 手机已有（`:824-837`，`/api/config` GET/PUT，`api.ts:1041-1047`）。
- 「新手引导」（`:526`，`onboarding/onboarding-wizard.tsx:217-245`）：桌面「重新播放界面导览 / 重新打开初始设置向导」；手机有自身 onboarding（`core/onboarding`、`App.tsx:96,224`）但无重播，属桌面 UI 导览，**N/A / 不立项**。

### 6.2 显示
- 界面缩放（`:702-743`）与界面渲染 GPU（`:745`，`settings-graphics.tsx`，Tauri 命令）→ **桌面专属 N/A**。
- 计量单位/计价货币/汇率：手机「数据单位」在 `SettingsView.tsx:783-809`；币种切换与刷新汇率在 `PricingSheet.tsx:10-11,55-61,234-244`（`core/pricing.ts`、`api-features.ts:179`）→ **已覆盖，入口不同**。
- 侧边栏菜单（`:792`，`sidebar-pane.tsx`，`/api/sidebar-layout`）↔ 手机 `NavCustomizerSheet`（`SettingsView.tsx:838-844`，本地 navTabs）→ **形态不同，已覆盖**。
- **品牌设置 S-10**：`settings-branding.tsx:9-114`（显示名称 ≤64 字符；Logo 支持 PNG/JPG/WebP ≤2MiB、≤4096×4096，自动缩到 512 内；恢复默认 Logo/品牌；保存后 toast）。读取：桌面 `islands/branding.ts:27-49` 用 `GET /api/panel/branding`（公开，`http.rs:369`；Logo URL `/api/panel/branding/logo?v=…`）；写入：桥 `saveBranding` → 服务端 `PUT /api/branding`（`http.rs:1169-1173`，`api/branding.rs`，`core/branding.rs:11-148`：`displayName` 可空、`logo` 为 data URL 或 `null`，`parse_patch` 拒非法格式/超限，返回 `{displayName, logoUrl}`）。手机端全仓无 branding 引用，缺口成立。
- **账号列表偏好 S-11**：`settings-page.tsx:764-785` 两个开关（`积分合计只统计当前筛选出来的账号` → `GROUP_TOTAL_FILTERED_KEY`；`隐藏账号名（显示成星号）` → `NAMES_HIDDEN_KEY`，`accounts-store.ts:80-88,154-174` 存 localStorage）。手机 `AccountsView` 无对应；属本地偏好（不同步服务端），可在手机设置页「外观与偏好」加两项并作用于账号列表。

### 6.3 数据（除 G-22 外）
- 桌面 `DataPane`（`:1349-1485`）逐块：云同步 `:1365`（`/api/cloud-sync` 系列，`http.rs:691-702`）、整库备份/恢复 `:1367`（`/api/backup/export|import|download|upload|progress`，`http.rs:664-685`；恢复弹窗不可关闭）、账号导入/导出 `:1369-1411`（桥 `exportAccounts/importAccounts`）、数据保留 `:1413-1443`（`/api/retention`，`http.rs:569-572`，含缩短保留的二次确认弹窗 `:1496-1524`）、数据存储 `:1445-1482`。
- **数据存储 S-12**：服务端 `GET /api/storage`（`api/storage_api.rs:44,78-93`）返回 `configDir` + `database:{file,bytes,available,accounts,logs,requests,dailyDays,debug,downstreamRaw,upstreamRaw}`；桌面展示：数据库文件路径、占用大小、6 项计数（账号/事件日志/请求记录/报表天数/上游调试报文/下游正文），库打不开时全显「—」但路径照显。手机 `api-extras.ts:491-501` 的 `StorageSummary` 类型缺 `dailyDays/upstreamRaw/downstreamRaw/debug`，UI（`SettingsView.tsx:978-1000`）只显示 `bytes` 并提供压缩（`POST /api/stats/requests/compact`，`api-extras.ts:507-509`）。

### 6.4 版本信息
- 桌面 `system-info-pane.tsx` 拉 `GET /api/system-info`（可 `?hideUsername=1` 把主目录换成 `~`），响应 `api/system_info.rs:116-205`：`app{version,minDesktopClientVersion,license,sourceUrl,licenseUrl,copyright,channel,schemaVersion,dbSchemaVersion}`、`runtime{deployment,container,os,osVersion,arch,startedAt,uptimeSeconds,pid,debugBuild,verbose}`、`deployment{host,port,panelPort,uiHosted,localPanel,configDir,dbFile,dbBytes,dbAvailable,logFile,exePath,installerKind,selfUpdate,updateCapability}`、`security{adminRegistered,panelAuth,apiKeyCount,allowNoKey,v1FailClosed,panelGate,updateProxy}`、`features{debugMode,sanitizeFingerprints,privacyRedaction,cors,developerRoleCompat,thirdPartyReasoningCollapse,keepaliveStrip,autoContinue,autoContinueMaxRounds,modelsDev,captchaEnabled,updateBeta,...}`、`capacity`、`stats{accounts,enabledAccounts,limitedAccounts,models,inFlight,requests,logs,...}`。
- 手机已有取数（`api-gateway.ts:24-38`），但只用了 `deployment.host`、`deployment.uiHosted`、`security.adminRegistered`（类型定义里）。**G-24 改为部分接入**；剩余是纯 UI 展示页 + 一键复制。

### 6.5 关于与更新
- 桌面 `update-panel.tsx`（71KB）能力：客户端/服务端更新检查与下载安装（各平台形态）、更新设置（通道、出网代理）、手机端下载（二维码/直达）、反馈与需求（GitHub issues）、官网、交流群等。
- 手机：自更新链完整（`SettingsView.tsx:856-976`）、更新通道/自动更新可写（`:569-664`，`/api/plugins/settings`）、出网代理只读（`:679-688`，`/api/update/proxy`）。缺的只有静态外链入口（S-14，可选，P3/S）；G-26 的「基本齐平、不立项」结论仍成立，S-14 可视为可选项。

---

## 7. 对已有 G 项的修订/纠偏建议

| 已有 ID | 原文摘要 | 审计发现 | 建议修订 |
|---|---|---|---|
| **G-20** | 提示词规则编辑器（settings-prompt-editor）· 无 · P2 · S · 新 UI · 抽屉表单 | 手机确实无；但桌面现行实现是 `ui-shared/settings-prompt-panel.tsx` 等 7 文件（旧 `settings-prompt-editor.tsx` 已不被引用），含规则 CRUD/条件编辑器/兜底/正文/命中测试/网关自带提示词三段/降级解除/revision 乐观锁；服务端 3 个端点 | 范围改指 `PromptSettingsPanel`；规模 **S→M**；验收要点见 §5.6 |
| **G-21** | 网络访问限制（settings-network-access）、captcha 设置（settings-captcha）· 无 · P2 · S | 网络访问的写开关是桌面 Tauri 命令 `changeLanAccess`，无 HTTP 端点，手机已只读展示（`GatewaySection.tsx:63-82`）；captcha 是唯一可做且确实缺失的部分（桌面把它挂在「账户」分类 `settings-page.tsx:1342`，`GET/PUT /api/captcha`） | 改为「captcha 设置（账户分类）」P2/S/新 UI；网络访问限目标为「手机只读已有（桌面专属写入）」 |
| **G-23** | 客户端识别 · 无 · P3 · S | 手机已完整实现 `ClientIdentificationSheet.tsx`（27KB，含规则/分类/内置目录/预览/revision），已验证接入 `store.ts:95`、`App.tsx:68`、`GatewaySection.tsx:89-95`、`api-gateway.ts:44-47` | **关闭 G-23**（是否还有小项差异：桌面面板 252 行，手机 700+ 行，只多不少） |
| **G-24** | 版本信息页（system-info-pane，/api/system-info）· 无 · P3 · S | `/api/system-info` 已被手机取用（`api-gateway.ts:36-38`），只是仅消费 `deployment.host/uiHosted` 与 `probe()` 版本 | 改为「部分接入：数据层已通，缺完整只读展示页 + 一键复制」P3/S |
| **G-26** | 自更新链 · 已齐平不立项 | 确实齐平；仅剩静态外链（反馈/GitHub/官网/交流群） | 维持不立项；如需补齐见 S-14（可选） |
| **G-22** | 数据（备份/还原/云同步/保留）· P1/L | 仍成立；另发现「数据存储」明细也缺（S-12，P3/S），建议并入 G-22 顺带做 | G-22 范围可加一条「数据存储明细」 |
| **G-25** | 通用杂项（保留入口、表格列设置）· P3/S | 仍成立；「账号列表偏好」（S-11）与它是不同的两项（一个是表格列设置，一个是列表口径/打码） | 可选把 S-11 归入同类外观偏好项，避免两处排期 |

---

## 8. 备注：服务端已有但桌面设置页当前未渲染的端点（审计核对，不计入桌面→手机差距）

- `GET/PUT /api/retry`（`http.rs:577-580`，`api/retry_api.rs:38,46`）：字段 `retryCount`（0–10）、`retryCrossProviderCount`（0–100）、`retryIntervalSeconds`（0–300）、`noRetryStatusCodes`（100–599 整数数组，≤50 项，默认 402）。桌面 `RETRY_FIELDS` 只存在于 `islands/settings-model.ts:656-684` 与 bridge 契约 `renderRetry`（`settings-page.tsx:102,1965,1979`；`settings-state.ts:1747`），**当前 `settings-page.tsx` 没有渲染它**；手机 `ForwardingConfigSheet` 实际渲染了 `retryCount`、`retryCrossProviderCount` 两个输入（`SettingsSheets.tsx:970-987`），未暴露 `retryIntervalSeconds` 与 `noRetryStatusCodes`。因为桌面设置页无对应 UI，不列为「桌面→手机差距」；若后续桌面补回重试设置，手机应同步补这 2 项。
- `GET/PUT /api/keepalive-strip`（`http.rs:1135-1138`，键 `stripNewlineKeepalive`）与 `GET/PUT /api/auto-continue`（`:1146-1149`）：桌面设置页也未渲染（前者只在 system-info 的 features 里显示状态；后者桌面在其它入口）。手机 `ForwardingConfigSheet` 渲染了 auto-continue 开关（`SettingsSheets.tsx:1011-1033`）；`keepaliveStrip` 在手机 bundle 里取了但未渲染（`api-extras.ts:399-401,420`）。
- `/api/vision-compatibility`（`http.rs:1156`）与 `/api/cline/headers`（`:1116-1119`）：属「路由→特殊请求路由」与「插件详情」，不在设置页。
- `/api/zcode/captcha-pool`（`:1226-1230`）：插件管理面板（设置搜索索引 `:387-395` 跳转插件详情），不是设置页。
- `/api/onboarding`（`api/onboarding.rs`）等：桌面新手引导，手机不用。

---

## 9. 统计与建议排期

- **新增 14 项（S-01~S-14）**，全部「新 UI（API 已有）」，无新 API。
- 建议批次 A（P2，约 1.5–2 人周，全部为移动端设置页小增量，可一次性进 `feat/mobile-gateway-settings` 或紧随其后）：
  - S-02 超时补全 + S-03 心跳保活 + S-04 图片压缩 + S-07 折叠开关 → 全部可在现有 `ForwardingConfigSheet` 或新增 3 个轻量 sheet 完成；
  - S-08 隐私规则编辑器、S-09 关键词替换编辑器 → 各 2–3 人日（复用 `ClientIdentificationSheet` 的二级抽屉模式）。
- 建议批次 B（P3）：S-01 与 S-05/S-06 可合并为一页「网关杂项」；S-10 品牌设置；S-12 并入 G-22；S-11/S-13/S-14 可选。
- 规模分布：S×12、M×2；优先级分布：P2×6、P3×8。

---

## 10. 证据索引（本次实读文件与关键行）

- 设置页骨架/分类：`desktop-tauri/ui-islands/src/islands/settings-model.ts:528-547`（`CATEGORIES`）；`settings-page.tsx:358-795`（通用/显示）、`844-1184`（网关/安全）、`1217-1485`（账户/数据）、`1842-1913`（分类挂载）；`settings-search-index.ts:57-514`。
- 网关：`settings-model.ts:656-785`；`settings-page.tsx:844-1139,1857-1864`；`settings-network-access.tsx:31-92`；`settings-web-tools.tsx:14-68`；`settings-usage-schedule.tsx:806`。
- 安全：`settings-privacy.tsx:42-265`、`settings-privacy-rules.tsx:133,231,313`、`settings-privacy-model.ts:1-145`、`settings-sanitize.tsx:13-193`、`settings-sanitize-rules.tsx:23,113`、`settings-sanitize-model.ts:1-120`。
- 提示词：`ui-shared/settings-prompt-panel.tsx:17-198`、`settings-prompt-rule.tsx:14-162`、`settings-prompt-body.tsx:7-120`、`settings-prompt-create.tsx:8-84`、`settings-prompt-tester.tsx:7-76`、`settings-prompt-gateway.tsx:7-47`、`settings-prompt-types.ts:1-154`；`islands/settings-prompt-api.ts:1-20`。
- 服务端：`http.rs:569-702,923-930,1082-1188,1240-1245`；`api/prompt.rs:56-130,504-657`；`api/prompt_rules.rs:12-205`；`config/prompt_rules.rs:10-115`；`core/prompt/rules.rs:6-10,13-50,159-167`；`api/queue_api.rs:36,44`；`api/timeouts_api.rs:34,43`；`api/retry_api.rs:38,46`；`api/stream_keepalive.rs:20,24`；`api/image_compress.rs:40,49`；`api/model_meta.rs`；`api/web_tools.rs:31,41`；`api/privacy.rs:21-144`；`api/sanitize.rs:21-153`；`api/cors.rs`；`api/branding.rs`；`api/system_info.rs:50,116-205`；`api/storage_api.rs:44,78-93`；`config/types.rs:691-905,1034-1058`；`config/usage_schedule.rs:16-100`。
- 手机端：`mobile/src/views/SettingsView.tsx:520-1024`；`GatewaySection.tsx:27-103`；`SettingsSheets.tsx:53-213,754-800,902-1171,1175`；`ClientIdentificationSheet.tsx:28-36,75,100`；`UsageScheduleSheet.tsx:13-25,111,241-270`；`NotificationSheet.tsx:43-57,92-128,145-375`；`PricingSheet.tsx:10-11,55-61,234-244`；`core/api-extras.ts:355-528`；`core/api-gateway.ts:24-48`；`core/store.ts:75-96`；`App.tsx:66-68`。

---
*报告完毕。所有路径均位于 `_parity_src/Aggregate-api-main/`（除本报告文件本身）。*
