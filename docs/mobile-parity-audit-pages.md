# 桌面端非设置页面 vs 手机端 · 功能差距补充审计报告

> 审计对象：`_parity_src/Aggregate-api-main`（main 最新快照）
> 桌面端：`desktop-tauri/ui-islands/src/islands/*` + `desktop-tauri/ui-shared/*`
> 手机端：`desktop-tauri/mobile/src/views/*` + `desktop-tauri/mobile/src/core/*`
> 基线文档：`docs/mobile-parity-plan.md`（G-01..G-25）
> 方式：只读静态审计（逐页提取 `t('…')` / PanelHead / DialogTitle / API 调用与 server 路由表比对）。**NOT RUN**：未启动应用实测。
> 审计日期：2026-12-16

---

## 0. 摘要

- **新增差距项（N 系列）17 项**，均为现有 G-01..G-25 未覆盖或仅以其它语义（路由分组 ≠ 账号分组）覆盖的功能点。
- **既有 G 项细项（S 系列）142 项**：把计划里"整页缺失 / 过粗"的 G-01/02/03/04/05/06/07/08/09/10/11/12/14/16/17/18/19 拆成可逐项验收的细粒度条目。
- **对既有计划的校正 8 条**：
  - **G-23 客户端识别：已实现**（`mobile/src/views/ClientIdentificationSheet.tsx:75`、`core/api-gateway.ts:44`、`GatewaySection.tsx:89-95`），建议关闭。
  - **G-21 部分实现**：网络访问限制只读展示已完成（`GatewaySection.tsx:63-88` 读 `/api/system-info` 的 `deployment.host/uiHosted`），剩余只有 **captcha 设置**（`GET/PUT /api/captcha`）未做；且网络访问本身无 HTTP 写端点，只能桌面改（手机只读是正确形态）。
  - **G-24 部分实现**：手机已调用 `/api/system-info`，但只用 `deployment.*`（`api-gateway.ts:24-38`），版本信息页（完整 system-info）仍缺。
  - **G-17 部分实现**：zcode-switch / 凭证粘贴 / 批量导入已在 `CheckinAndAddSheets.tsx` 的 `AddAccountSheet`；缺 `GET /api/accounts/export`、`POST /api/accounts/export-files`、`POST /api/accounts/import` 与 cc-switch 导入。
  - **G-16 描述过粗**：手机账号详情已实现并发/RPM（`AccountSheets.tsx:498-593`）、自动余额查询（`:595-720`）、自定义请求头/请求体（`:722-871`），计划写"无"不准确；真正缺的是用量窗口/折叠、积分明细、预热、ZCode 套餐、Codex 重置卡等（见 S-122..S-129）。
  - **G-10 已有面扩大**：`ProviderPluginsSection.tsx`（50KB，提供商插件/Magpie 脚本）、`PluginStoreView.tsx`（50KB，商店/回滚/更新）、`PluginsSourcesSheet.tsx`、`plugins-file-install.ts` 均已在手机端；剩余缺口是 collectors / Bun 运行时 / pack 专属面板 / 插件设置写能力（N-16 + S-85..S-97）。
  - **G-09 边界确认**：自动维护是**独立 maintenance 子系统**（6 类任务），**HTTP API 已存在**：`GET /api/maintenance`、`GET /api/maintenance/records/{id}`、`POST /api/maintenance/run/{id}`、`GET/POST /api/maintenance/warmup/config`、`POST /api/maintenance/warmup/manual`（`web_shim.rs:2428-2433` 映射 + `http.rs` 路由），**不是** Tauri 专属；计划中"需先确认边界"已有结论（见 S-77..S-84）。
  - **G-14 的 special panels 已可纯 HTTP 实现**：`/api/models/compact-routes`、`/api/models/title-routes`、`/api/vision-compatibility` 均在 server 路由表中（见 S-116..S-118）。

### 0.1 新增项 N 一览（17 项）

| ID | 页面 | 功能 | 优先级 | 规模 | 依赖 |
|---|---|---|---|---|---|
| N-01 | 账号 | 自定义提供商分组与排序（分组、色标、提供商归属/顺序、组内自动消耗规则、分组设置、列表分组筛选/折叠） | P2 | M | 新 UI |
| N-02 | 账号 | 批量操作（代理/并发/速率/查询设置/限制器/刷新 Token/启停/预热/删除） | P1 | M | 新 UI |
| N-03 | 账号 | 账号凭证查看与凭证/套餐编辑（密码确认查看、API Key、无鉴权、查询凭证、人机验证令牌池） | P1 | M | 新 UI |
| N-04 | 账号 | 账号设置其余字段（失败后允许换号、Codex 推理档位、请求标识 UA、提供商共享连接设置、查询超时/重试） | P2 | M | 新 UI |
| N-05 | 账号 | 列表视图能力（连接数、今日消耗列、列显隐/列宽、分页大小、拖拽排序队列） | P3 | S | 新 UI |
| N-06 | 账号 | 未显示账号抽屉与已下线账号移除 | P3 | S | 新 UI |
| N-07 | 账号 | 出站代理表单增强（自定义地址、轮询换 IP、EasyClash、读取系统代理、测试出口） | P2 | M | 新 UI |
| N-08 | 账号 | 添加账号初始设置（转发行为/查询/限制器/网络）+ cc-switch 导入 + 自定义提供商高级配置 | P2 | M | 新 UI |
| N-09 | 模型管理 | 获取上游模型目录（逐提供商、指定账号来源、清理失效、导入选中） | P2 | M | 新 UI |
| N-10 | 模型管理 | 提供商栏与自定义提供商/自定义模型管理 | P2 | M | 新 UI |
| N-11 | 模型管理 | 模型测试增强（多账号/并行轮次/结果明细/图片历史/管理员 Key） | P2 | M | 新 UI |
| N-12 | 网关 Key | Key 的模型范围白/黑名单编辑 | P2 | S | 新 UI |
| N-13 | 请求日志 | 中止在途请求 | P2 | S | 新 UI |
| N-14 | 日志 | 按筛选导出日志文件 + 按筛选清空 | P3 | S | 新 UI |
| N-15 | 文档 | 提供商能力适配表（`/api/plugins?scope=docs`） | P3 | S | 新 UI |
| N-16 | 插件 | 插件设置写能力补齐（运行容量/检查计划/出网代理；手机现只读标"需在桌面端修改"） | P2 | S | 新 UI |
| N-17 | 签到中心 | 定时补签独立管理与活动窗口重试设置/预览 | P3 | S | 新 UI |

N 统计：**17 项**。按优先级：P1×2（N-02、N-03）；P2×10（N-01、N-04、N-07、N-08、N-09、N-10、N-11、N-12、N-13、N-16）；P3×5（N-05、N-06、N-14、N-15、N-17）。按规模：S×8（N-05、N-06、N-12、N-13、N-14、N-15、N-16、N-17）；M×9（N-01、N-02、N-03、N-04、N-07、N-08、N-09、N-10、N-11）；L×0。按依赖：全部为「新 UI（服务端 API 已有）」，无需新增服务端 API。

S 细项统计：**142 项**（S-01..S-142，分布：G-01×12、G-02×12、G-03×13、G-04×8、G-05×5、G-06×13、G-07×5、G-08×8、G-09×8、G-10×13、G-11×8、G-12×3、G-14×13、G-16×8、G-17×2、G-18×1、G-19×10）。其中 S-115（路由生效优先级）手机已覆盖，仅作对照保留，不立项。

---

## 1. 新增差距项详析（N-01 .. N-17）

> 字段固定：页面 / 功能 / 桌面 file:line / 服务端 API / 手机现状 / 缺口 / 优先级 / 规模 / 依赖 / 建议形态 / 风险。

### N-01 账号 · 自定义提供商分组与排序

| 字段 | 内容 |
|---|---|
| 页面 | 账号 |
| 功能 | 「分组与排序」弹窗：自定义分组（增删改名、色标、组内提供商数）；提供商归属与顺序（拖动/上下移、未分组）；「分组设置」弹窗（按提供商：账号统计、组内自动消耗排序规则=积分到期/可用余额/添加时间+方向+优先级、恢复默认、代理修改入口）；账号页按分组筛选/折叠 |
| 桌面 file:line | `accounts-group-order.tsx:103,409-597`；`accounts-group-settings.tsx:41-306,316-505`；`accounts-page.tsx:116-146,260-265`；`accounts-sort.ts`（syncAccountSorting） |
| 服务端 API | `GET/PUT /api/accounts/provider-groups`（`accounts.rs:428-429`）；`GET/PUT /api/accounts/sorting`（`accounts.rs:426-427`）；`POST /api/accounts/reorder`（`accounts.rs:437`）；`PATCH /api/accounts/{id}`（组设置内改代理） |
| 手机现状 | 账号页仅按 provider 自动分组展示（`AccountsView.tsx:259-268`），无自定义分组、无排序规则、无 provider 顺序；筛选只有状态/提供商/有效期/余额（`AccountsFilterSheet.tsx:35-57`） |
| 缺口 | 整套账号分组系统（自定义分组/色标/提供商顺序/自动消耗规则/分组设置/分组筛选与折叠） |
| 优先级 | P2 |
| 规模 | M |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | 账号页顶部「分组与排序」入口 → 底部弹层（分组列表+色标+提供商归属列表，上下移替代拖拽）；每组「设置」弹层（规则开关/方向/优先级，上下移替代拖拽）；账号列表按分组筛选/折叠 |
| 风险 | 组内消耗规则与路由/账号页共用，手机改动会直接影响真实选路；文案必须与桌面「消耗顺序」一致，避免用户误以为是展示排序 |

### N-02 账号 · 批量操作

| 字段 | 内容 |
|---|---|
| 页面 | 账号 |
| 功能 | 勾选多个账号后批量：修改代理、并发上限、请求速率、查询设置、限制器（追加/替换/启用/停用/清空规则）、刷新 Token、启用、禁用、预热、删除；带目标名单/跳过名单/失败明细与二次确认 |
| 桌面 file:line | `accounts-batch-dialog.tsx:42-52,569`；`accounts-shared.ts:404`（`POST /api/accounts/batch`）；`accounts-page.tsx:325-327`（批量栏入口） |
| 服务端 API | `POST /api/accounts/batch`（`accounts.rs:434`） |
| 手机现状 | 无多选、无批量操作；仅单账号 switch 启停（`AccountsView.tsx:270-285`）与单账号详情编辑 |
| 缺口 | 多选模式 + 批量操作弹窗全量动作与结果回执 |
| 优先级 | P1 |
| 规模 | M |
| 依赖 | 新 UI（API 已有；「限制器」动作依赖先完成 G-15 的限制器数据模型） |
| 建议形态 | 列表长按/勾选进入批量模式，底部操作条 → 全屏/底部弹层选择动作 → 仅填差异项 → 确认显示作用人数与跳过名单 → 结果汇总（成功/未变更/跳过/失败） |
| 风险 | 批量删除/禁用不可逆；批量限制器「替换全部规则」覆盖风险高，必须二次确认并展示跳过账号原因 |

### N-03 账号 · 账号凭证查看与凭证/套餐编辑

| 字段 | 内容 |
|---|---|
| 页面 | 账号 |
| 功能 | ①「确认查看账号凭证」弹窗：输入面板登录密码后查看并复制账号凭证字段（隐藏并清空）；② 账号设置「凭证与套餐」分区：API Key/查询凭证的填写与清除（即时生效）、「无需鉴权」开关、查询凭证状态徽标、凭证与套餐说明；③「人机验证令牌池」分区 |
| 桌面 file:line | `accounts-credential-reveal.tsx:40,74-96,182-190`；`accounts-settings-dialog.tsx:116,647-772`（凭证分组、清除 API Key/清除查询凭证确认，`:116` 起） |
| 服务端 API | `POST /api/accounts/{id}/reveal-credentials`（`accounts.rs:473-476,1848-1890`）；`PATCH /api/accounts/{id}`（凭证/无鉴权/查询凭证 field patch） |
| 手机现状 | 账号详情仅展示到期时间与自定义请求头/体，不能查看凭证、不能改 API Key/查询凭证/无鉴权；`AccountSheets.tsx` 无凭证区块 |
| 缺口 | 凭证查看（密码确认）+ 凭证编辑/清除 + 无鉴权开关 + 人机验证令牌池 |
| 优先级 | P1 |
| 规模 | M |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | 账号详情底部新增「凭证与套餐」折叠区：按钮触发密码确认（不走明文展示常驻）；API Key 输入/清除；查询凭证状态与清除；无鉴权 switch；令牌池配置（若 provider 支持） |
| 风险 | 凭证明文上屏需默认隐藏、可「隐藏并清空」；清除 API Key 后账号会被跳过转发，必须提示；`reveal-credentials` 走面板密码，手机端需复用面板会话/密码输入 |

### N-04 账号 · 账号设置其余字段

| 字段 | 内容 |
|---|---|
| 页面 | 账号 |
| 功能 | 账号设置对话框剩余分区字段：①「失败后允许换号」开关；②「Codex 推理速度档位」（跟随默认/标准/快速/超高速）；③「请求标识」User-Agent 覆盖（预置或手填）；④「连接设置」（提供商共享：协议、Base URL、兼容选项，保存提示影响同提供商全部账号）；⑤ 查询设置（整轮查询时限秒、失败重试次数）；⑥ 查询凭证/余额查询分组 |
| 桌面 file:line | `accounts-settings-dialog.tsx:696`（失败换号）、`:723`（Codex 推理档）、`:746`（请求标识）、`:647-772`（分区导航）、provider 分区保存确认（同文件 `providerPatch` 提示）；`accounts-dialog-usage.tsx:135-230`（超时/重试） |
| 服务端 API | `PATCH /api/accounts/{id}`；`PUT /api/custom-providers/update`（自定义提供商连接设置，`api.ts:1079` 手机已有） |
| 手机现状 | 账号详情有备注名、代理、并发/RPM、自动查询间隔+调度模式、自定义请求头/体（自定义提供商）；**没有**失败换号、Codex 推理档、User-Agent、查询超时/重试、提供商共享连接设置（协议/Base URL） |
| 缺口 | 上列 6 类字段 |
| 优先级 | P2 |
| 规模 | M |
| 依赖 | 新 UI |
| 建议形态 | 账号详情内按卡片折叠：转发行为（失败换号、Codex 档位、UA）、查询设置（间隔+调度+超时+重试）、连接设置（仅自定义/可改提供商时展示，标"共用 N 个账号"） |
| 风险 | 连接设置影响同提供商所有账号；Codex 档位只对 Codex 账号有意义；UA 对固定请求标识的提供商不可编辑（需按 `uaEditable` 逻辑隐藏） |

### N-05 账号 · 列表视图能力

| 字段 | 内容 |
|---|---|
| 页面 | 账号 |
| 功能 | 账号表列：连接数（实时 in-flight）、今日消耗积分、状态/限流徽标；列显隐/顺序/对齐/列宽（table-col-settings）；分页（50/100/全部）；拖拽调整组内/组顺序（`accounts-queue-drag` / `POST /api/accounts/reorder`）；分组折叠 |
| 桌面 file:line | `accounts-columns.ts:58-92`；`accounts-page.tsx:178-199`（分页）、`:96-199`（列/拖拽/分页）；`accounts-queue-drag.ts`；`accounts-table-row.tsx` |
| 服务端 API | `GET /api/accounts` / `/api/accounts/query`（已用）；`POST /api/accounts/reorder`（`accounts.rs:437`） |
| 手机现状 | 列表卡片展示简称/邮箱/状态/余额/令牌到期/首选，无连接数、无今日消耗、无列设置、无分组折叠、无拖拽排序，固定分页 50（`AccountsView.tsx:38,545-559`） |
| 缺口 | 列能力、实时连接数、今日消耗、拖拽/上下移排序、分组折叠、分页大小 |
| 优先级 | P3 |
| 规模 | S |
| 依赖 | 新 UI（reorder API 已有） |
| 建议形态 | 卡片副信息增加「连接数/今日消耗」；排序用「上移/下移」按钮（拖拽不适合触摸长列表）；列设置裁剪为「显示连接数/今日消耗」两个开关 |
| 风险 | 移动端列表信息密度已高，列设置价值低，建议只做连接数/今日消耗与上下移排序 |

### N-06 账号 · 未显示账号抽屉与下线账号移除

| 字段 | 内容 |
|---|---|
| 页面 | 账号 |
| 功能 | 「未显示账号」抽屉：列出因插件待就绪/未安装/已停用/加载异常而暂未显示的账号，按原因筛选，显示保留账号数，刷新插件状态，移除旧账号（`retired/remove`），跳转插件页 |
| 桌面 file:line | `accounts-hidden-notice.tsx:38-49,96-129`（`POST /api/accounts/retired/remove` 在 `:81-89`）；`accounts-page.tsx:114-115,325-327` |
| 服务端 API | `POST /api/accounts/retired/remove`（`accounts.rs:435`）；插件启动态 `GET /api/plugins/startup`（server 路由已有） |
| 手机现状 | 无入口；插件未就绪时对应账号直接从列表消失（`AccountsView.tsx` 无 hidden 区块） |
| 缺口 | 未显示账号原因列表 + 移除旧账号 |
| 优先级 | P3 |
| 规模 | S |
| 依赖 | 新 UI |
| 建议形态 | 账号页空态/列表底部一行「N 个账号暂未显示 · 查看」→ 底部弹层按原因分组列出，提供「去插件页」与「移除」 |
| 风险 | 依赖 `/api/session` 的 hidden 摘要结构（桌面从 `wbApp` 读）；需确认服务端返回字段在手机 session 中已有 |

### N-07 账号 · 出站代理表单增强

| 字段 | 内容 |
|---|---|
| 页面 | 账号（账号详情 → 出站网络代理） |
| 功能 | 代理方式：系统代理/直连/已保存的代理/**轮询（换 IP）**/EasyClash/自定义；自定义 host/port/协议/用户名/密码；「填入系统代理」（读 `/api/proxies/system`）；「全部代理节点」轮询；测试出口（显示出口 IP、测试轮换节点）；非直连提示 |
| 桌面 file:line | `accounts-proxy-form.tsx:123,212,246-313,329-503`；`accounts-settings-dialog.tsx` network 分区 |
| 服务端 API | `GET /api/proxies/system`；`GET /api/proxies/pool`（已接 `api.ts:1028`）；`POST /api/proxies/test`；`PATCH /api/accounts/{id}`（proxy 字段） |
| 手机现状 | `AccountSheets.tsx:443-491` 只有「系统代理/直连/已保存代理」三选一 picker；无自定义、无轮询、无 EasyClash、无测试 |
| 缺口 | 自定义代理、轮询模式、EasyClash、测试出口、读取系统代理 |
| 优先级 | P2 |
| 规模 | M |
| 依赖 | 新 UI（API 已有；EasyClash 为网关所在机本机能力，可保留/隐藏取决于 scope） |
| 建议形态 | 代理选择弹层扩展模式项 + 自定义表单（协议/主机/端口/账密）+ 测试按钮；轮询多选代理池条目 |
| 风险 | 轮询仅 OpenCode Zen 免费档等场景需要；自定义代理错误会导致该账号全部失败（保存前做一次连通测试提示） |

### N-08 账号 · 添加账号初始设置 + cc-switch 导入 + 自定义提供商高级配置

| 字段 | 内容 |
|---|---|
| 页面 | 账号（添加账号弹窗） |
| 功能 | 添加账号时左侧导航 4 个初始设置分区：转发行为（启用、失败换号、并发、RPM、等待、User-Agent）、查询设置（自动余额查询间隔/重试/超时/查询凭证）、限制器（创建时配置规则组）、网络（代理）；自定义提供商创建时：鉴权方式（API Key/无需鉴权）、默认协议、Base URL 实时预览与「去除末尾路径」、高级请求配置（自定义请求头/请求体）、所属提供商/模板；「导入」分类：从本机 cc-switch 扫描并批量导入提供商（`GET /api/import/cc-switch`） |
| 桌面 file:line | `add-account-modal.tsx:33-…`（添加设置导航）、`add-account-settings.tsx`（转发行为/查询/限制器/网络）、`add-custom-provider.tsx`（凭证/连接/高级请求配置/地址预览）、`add-provider-import.tsx`（`/api/import/cc-switch`）、`add-provider-pick.tsx`（分类：全部/API 模板/已建 API/导入） |
| 服务端 API | `POST /api/accounts`；`PATCH /api/accounts/{id}`；`POST /api/custom-providers`；`GET /api/import/cc-switch`；`POST /api/import/zcode-switch`（手机已接）；`PUT /api/custom-providers/update` |
| 手机现状 | `CheckinAndAddSheets.tsx:235-…` 的 `AddAccountSheet` 支持插件登录 / API 模板 / 自建 API（模板选择、新建或添加到已建、协议、BaseURL、Key/无鉴权）、zcode-switch 导入与凭证批量解析；`AddCustomProviderForm.tsx` 支持模板/方式/名称/协议/BaseURL/Key。**无**添加时 4 组初始设置、无 cc-switch 导入、创建时无自定义请求头/请求体与 BaseURL 预览/去尾路径 |
| 缺口 | 添加账号初始设置四分区；cc-switch 导入；自定义提供商高级配置（headers/extraBody/地址预览） |
| 优先级 | P2 |
| 规模 | M |
| 依赖 | 新 UI（cc-switch 为网关所在机本机文件，手机端连远程网关时需确认服务端是否可读；`/api/import/cc-switch` 为桌面桥封装，实际可扫描网关机） |
| 建议形态 | 添加账号表单底部增加「高级设置（可选）」折叠分组；自定义提供商表单增加请求头/请求体折叠与 BaseURL 预览 |
| 风险 | 初始设置与创建后编辑重复，手机可简化为「创建后进入账号详情设置」；cc-switch 路径是网关机而不是手机本机，需文案区分 |

### N-09 模型管理 · 获取上游模型目录

| 字段 | 内容 |
|---|---|
| 页面 | 模型管理 |
| 功能 | 「获取模型」弹窗：按提供商逐家拉取上游模型清单（可选来源账号），状态筛选（全部/未获取/已获取/失败）、搜索提供商、获取未同步/全部获取/重新获取、逐家结果（成功/失败）、「一键清理失效」（清理已下架模型及关联映射）、自定义提供商拉取（差异对比：未添加/已添加/已失效、全选未添加、导入选中的 N 个模型） |
| 桌面 file:line | `models-fetch-modal.tsx:298-299`（`/api/custom-providers/fetch-models`）、`:548`（DialogTitle 获取模型）、`:…`（清理失效/导入）；`models-fetch-custom.tsx:195-330`；`models-page.tsx:562`（获取模型按钮） |
| 服务端 API | `POST /api/models/refresh`（手机已接，但无逐家结果 UI）；`POST /api/custom-providers/fetch-models`；`POST /api/custom-providers/models`（手机已接 `saveCustomProviderModels`）；`POST /api/models/custom`；`POST /api/models/custom/remove` |
| 手机现状 | `ModelsView.tsx:146-159` 只有整库「刷新模型目录」按钮，无逐家获取、无失败列表、无失效清理、无自定义提供商差异导入 |
| 缺口 | 获取模型弹窗全流程（逐家刷新/失败重试/清理失效/自定义模型差异导入） |
| 优先级 | P2 |
| 规模 | M |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | 模型页右上「获取」进入底部弹层：提供商列表（未获取/已获取/失败）+ 逐家获取；自定义提供商内 3 个页签（未添加/已添加/已失效）+ 多选导入 |
| 风险 | 全量刷新耗时长/可能触发上游限流，应逐家串行并显示进度；清理失效会删映射，需二次确认 |

### N-10 模型管理 · 提供商栏与自定义提供商/自定义模型管理

| 字段 | 内容 |
|---|---|
| 页面 | 模型管理 |
| 功能 | 左侧提供商栏（内置提供商/自定义提供商分组、搜索、每家人数、待获取标记）；「新建自定义提供商」（同时创建首个账号）；删除自定义提供商（连同名下账号）；提供商内空态引导（添加模型/获取上游模型）；「添加自定义模型」登记（模型 ID）；模型配置抽屉 |
| 桌面 file:line | `models-page.tsx:330-380,424,562`（提供商标记/空态）；`models-dialogs.tsx:389`（添加自定义模型）；`models\models-drawer.tsx:423-490`（模型配置三页签）；`models-custom-source.ts` |
| 服务端 API | `GET/POST /api/custom-providers`；`GET /api/custom-providers`（手机已接）；`POST /api/models/custom`、`POST /api/models/custom/remove`；`DELETE /api/custom-providers/...`（同 `POST /api/custom-providers` 路由族） |
| 手机现状 | `ModelsView.tsx` 扁平列表（`models` + 自定义提供商模型拼接）；新建自定义提供商只在「添加账号」流程里（`AddCustomProviderForm`），模型页无提供商筛选栏、无删除自定义提供商、无添加自定义模型登记、无模型配置抽屉 |
| 缺口 | 提供商维度导航与自定义提供商/自定义模型 CRUD、模型配置抽屉 |
| 优先级 | P2 |
| 规模 | M |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | 模型页顶部「提供商」picker 筛选 + 「管理提供商」弹层；模型行点击进入底部弹层（别名/思考等级/能力/计价 3 个分页） |
| 风险 | 删除自定义提供商会连带账号；模型配置抽屉字段多，建议先做映射/等级与能力，计价已有 PricingSheet 复用 |

### N-11 模型管理 · 模型测试增强

| 字段 | 内容 |
|---|---|
| 页面 | 模型管理（测试模型） |
| 功能 | 测试模型弹窗：选择管理员 API Key、账号多选（全部/指定账号）、测试协议切换、提示词、图片生成/编辑参数与参考图、多轮/并行、流式输出展示、失败分类提示（429/401/404/5xx）、用量/耗时/提示来源/图片预览与历史（`/api/models/test/images/{id}`） |
| 桌面 file:line | `model-test-dialog.tsx:884,1104`；`model-test-image-result.tsx:172`；`model-test-result.tsx`；`models-fetch-shared.ts`；`model-fingerprint-result.tsx`（指纹模式另见 G-12） |
| 服务端 API | `POST /api/models/test`（手机已接 `api.ts:818`）；`GET /api/models/test/images/{id}`；`GET /api/model-access/keys`、`GET /api/model-access/models`（可选 Key/模型目录） |
| 手机现状 | `ForwardingSheets.tsx:97-365` 的 `ModelTestSheet`：单次请求、协议切换（chat/image/embedding/rerank/decision/systemone）、prompt、图片大小/参考图、结果文本/思考/图片、管理员 Key 提示；无账号多选、无测试历史、无并行/多轮、无 Key 选择（用当前 Key） |
| 缺口 | 测试增强：账号选择、Key 选择、历史记录、失败提示、轮次 |
| 优先级 | P2 |
| 规模 | M |
| 依赖 | 新 UI（API 基本已有） |
| 建议形态 | 在现有 `ModelTestSheet` 增加「高级选项」折叠：测试账号多选（默认全部）、轮次；结果卡片加历史列表 |
| 风险 | 桌面测试可按账号批量发真实请求消耗额度，手机端默认保持轻量单次，避免误触消耗 |

### N-12 网关 Key · 模型范围白/黑名单编辑

| 字段 | 内容 |
|---|---|
| 页面 | 网关 Key |
| 功能 | Key 编辑弹窗的「模型范围」：从当前可用模型多选，白名单/黑名单切换，搜索模型，已移除项标注，显示「不排除任何模型（N 个可选）」；Key 表格展示「限 N 模型/排除 N 模型」 |
| 桌面 file:line | `keys\keys-modal.tsx`（白名单/黑名单、模型候选、`allowedModels` 保存）；`keys-page.tsx:66-70,414-439`（列与范围摘要） |
| 服务端 API | `POST /api/keys`、`PATCH /api/keys/{id}`（手机 `api.ts:970,992` 已接，但 `KeyEditorSheet` 创建时硬编码 `allowedModels: []`，编辑不提交模型列表） |
| 手机现状 | `ForwardingSheets.tsx:579-1005` 的 `KeyEditorSheet` 只有提供商/路由组/账号范围开关，**无模型范围 UI**；KeysView 列表能显示「限 N 模型」标签但无法编辑 |
| 缺口 | 模型白/黑名单多选与 `modelListMode` 保存 |
| 优先级 | P2 |
| 规模 | S |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | Key 编辑弹层新增「模型范围」卡片：白/黑名单分段 + 模型多选 chips（带搜索），保存 `allowedModels` + `modelListMode` |
| 风险 | 需确认服务端字段 `modelListMode`（桌面支持）；模型列表长时 mobile 端多选需搜索与已选概览 |

### N-13 请求日志 · 中止在途请求

| 字段 | 内容 |
|---|---|
| 页面 | 请求日志（详情） |
| 功能 | 详情弹窗「终止请求」按钮：对正在转发的请求调用 `POST /api/stats/requests/terminate`（POST），终止后刷新列表/详情 |
| 桌面 file:line | `requests\request-detail-guard.tsx`（终止按钮/调用）；`http.rs:540-546`（`/api/stats/requests/terminate` post `stats_request_terminate`） |
| 服务端 API | `POST /api/stats/requests/terminate` |
| 手机现状 | `RequestsSheet`（`SettingsSheets.tsx:264-738`）详情只读展示，无终止入口（`api-extras.ts` 也无 terminate 调用） |
| 缺口 | 进行中请求的终止操作与二次确认/错误回显 |
| 优先级 | P2 |
| 规模 | S |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | 详情页当 `status` 为空（进行中）时显示「终止请求」危险按钮，确认后调用并刷新 |
| 风险 | 需确认服务端 `terminate` 参数（rowId/id）与权限；误终止影响一次真实请求 |

### N-14 日志 · 按筛选导出与按筛选清空

| 字段 | 内容 |
|---|---|
| 页面 | 日志 |
| 功能 | 按当前筛选导出日志到文件（`GET /api/logs/download`），提示导出条数与路径；按当前筛选清空（带匹配 count 的确认，`DELETE /api/logs?...` 带筛选参数）；日志统计（`GET /api/logs/stats`）用于级别计数 |
| 桌面 file:line | `logs-panel.tsx`（清空/导出方法调用）；`logs-toolbar.tsx`（导出当前筛选、清空当前筛选按钮） |
| 服务端 API | `GET /api/logs/download`；`GET /api/logs/stats`；`DELETE /api/logs`（带筛选） |
| 手机现状 | `LogsSheet`（`SettingsSheets.tsx:751-898`）只有 level 过滤、刷新、清空（`DELETE /api/logs` 全量，`api-extras.ts:348-350`），无导出、无按筛选清空、无统计 |
| 缺口 | 导出文件（手机需 Capacitor Filesystem/Share）、按筛选清空、统计计数 |
| 优先级 | P3 |
| 规模 | S |
| 依赖 | 新 UI（下载接口已有；文件保存需 Capacitor 适配） |
| 建议形态 | 日志页操作栏「导出」→ 下载到本机并提示分享；「清空」按当前筛选带 count 确认 |
| 风险 | 手机端文件落地/分享链路；日志导出可能含敏感上下文，提示保存位置 |

### N-15 文档 · 提供商能力适配表

| 字段 | 内容 |
|---|---|
| 页面 | 文档 |
| 功能 | 文档页内的「提供商能力适配表」：按插件包/提供商列出能力列（LLM 请求/Token 自动续期/在线模型列表/余额查询/签到/领取类），状态徽标（支持/已实现待实测/不支持/无此概念/未声明）、说明、已停用/未加载标注与口径说明 |
| 桌面 file:line | `ui-shared/provider-docs-view.tsx`（表头/状态文案）；`docs-page.tsx:68,89-96`（packs 注入 DocumentationBrowser）；`docs-provider-data.ts:31-40`（`GET /api/plugins?scope=docs`） |
| 服务端 API | `GET /api/plugins?scope=docs`（带 rev 增量） |
| 手机现状 | 无文档页、无 provider docs 调用 |
| 缺口 | 提供商能力矩阵表页面/分节 |
| 优先级 | P3 |
| 规模 | S |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | 文档页增加「提供商能力」分节，移动端按提供商卡片展示能力标签（横表改为卡片列表） |
| 风险 | 表格列多，小屏需改为卡片/折叠 |

### N-16 插件 · 插件设置写能力补齐

| 字段 | 内容 |
|---|---|
| 页面 | 插件（设置内「插件」一节） |
| 功能 | 插件设置弹窗可写面板：运行容量（capacity 上限）、检查计划（follow/custom、自动检查、间隔 1–1440 分钟）、更新通道（stable/beta）、自动更新、插件源、出网代理（update proxy 选择）；桌面均可保存 |
| 桌面 file:line | `plugins-settings.tsx:15,31,99-160`（panes：capacity/bun/check/channel/automatic/sources/network） |
| 服务端 API | `GET/PUT /api/plugins/settings`；`GET/PUT /api/plugins/capacity`；`GET /api/update/proxy`（手机已接）与保存出网代理接口（`/api/update/proxy` PUT/相应写入） |
| 手机现状 | `SettingsView.tsx:673-687` 把「检查计划」「运行容量上限」「当前出网代理」显示为副标题「需在桌面端修改」；`api-plugin-settings.ts` 只保存 `channelMode/stable/beta/autoUpdate` 等通道字段 |
| 缺口 | 容量、检查计划、出网代理的可写 UI（以及 Bun 运行时见 G-10 S-88） |
| 优先级 | P2 |
| 规模 | S |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | 设置-插件区把三条只读项改为可点开底部弹层编辑（数字输入/开关/选择） |
| 风险 | 写入需管理员会话/Key（手机已有 `pluginEditable` 判断）；出网代理影响插件下载 |

### N-17 签到中心 · 定时补签独立管理与活动窗口重试

| 字段 | 内容 |
|---|---|
| 页面 | 签到中心 |
| 功能 | 独立「定时补签」页签：按签到计划列出补签检查条目（主签到时间、对应平台范围、补签开关、随计划暂停、主签到区间结束后等待 N 分钟、补签不早于 HH:MM、已签到自动跳过）；「设置定时补签 / 设置活动窗口重试」编辑器：开启开关、等待/重试间隔（分钟）、补签不早于、每账号每天最多重试次数、平台批次/签到区间/实际补签预览表、间隔共用说明 |
| 桌面 file:line | `checkin-page.tsx:43-52`（TABS center/schedule/makeup/records）；`checkin-makeup-tab.tsx`（补签列表/开关/预览）；`checkin-makeup-editor.tsx:48-…`（设置定时补签/活动窗口重试） |
| 服务端 API | `GET /api/checkin-center`、`PUT/POST /api/checkin-schedules` 等（手机 `api-checkin.ts` 已接） |
| 手机现状 | `CheckinSchedulePanel.tsx:154-…,560-633`：计划条目只显示「补签 HH:MM」，编辑器把补签时刻/间隔/次数做成 3 个字段，没有独立补签页签、没有补签开关与「活动窗口重试」独立开关/每账号上限/预览表/不早于时间 |
| 缺口 | 定时补签与活动窗口重试完整配置 + 补签列表页 |
| 优先级 | P3 |
| 规模 | S |
| 依赖 | 新 UI（API 已有） |
| 建议形态 | 签到页「定时签到」下增加「定时补签」分段；计划编辑内补「补签开关/不早于/重试次数/预览」 |
| 风险 | 补签等待间隔与活动重试共用，改间隔会影响两者（桌面已有明确提示，手机需照抄） |

---

## 2. 既有 G 项细项（S-01 .. S-142）

> 说明：每条均给「桌面 file:line / 服务端 API / 手机现状与缺口 / 优先级·规模·依赖 / 建议形态·风险」。手机现状引用以 `mobile/src/` 为根。

### 2.1 G-01 报表（对应 `DashboardView.tsx`，当前仅有 KPI + Top 排行）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-01 | 积分消耗面板 CreditPanel：按账号实测积分、按天/账号排行切换、显示数量选择、账号点击每日柱状图（可翻页）、偏低/不完整徽标、合计/日均/单日最高/首次快照时间 | `report-page.tsx:269-285,543-546`；`report/credit-panel.tsx:11-93`；`report/credit-daily-chart.tsx:17-40` | `GET /api/stats/credits?range=&startDate=&endDate=` | 无；`DashboardView` 只用 `/api/stats/summary` 与排行 | P2 / M / 新 UI | 报表页加「积分消耗」卡片：日/排行切换 + 柱状图改为列表/迷你柱；风险：手机图表实现需复用现有轻量方案，避免引入 recharts 大包 |
| S-02 | 用量热力图 ActivityPanel：近 1 年按天/周/月、指标 请求/费用/Token、连续活跃天数、格子悬停读数 | `report/activity-panel.tsx:22-256`；`report/activity-heatmap-model.ts` | `/api/stats/summary`（dailyTrend/heatmap 字段） | 无 | P2 / M / 新 UI | 年度热力网格在 360px 需缩放/横向滚动或按周折叠；风险：低 |
| S-03 | 缓存命中率窗口 + 近 24h 趋势：最近整点/24h 整体命中率/24h 总用量/请求数/平均速度；三线图（命中率/总Token/输出速度）点击显隐 | `report/cache-panels.tsx:8-91` | `/api/stats/summary`（cacheTrend24h） | 无 | P2 / M / 新 UI | 两张卡片：数值卡 + 可切换指标的简化折线；风险：图表重做 |
| S-04 | 用量趋势图：维度 模型/客户端/API Key、指标 Token/请求、柱状/折线、项目筛选、日均/预估费用/成功率汇总 | `report/daily-trend-panel.tsx:16-98` | `/api/stats/summary`（dailyTrend） | 无 | P2 / M / 新 UI | 移动端简化：维度/指标分段 + 简化柱图 + 汇总行；风险：低 |
| S-05 | 用量分布环形图：模型/提供商双环图、右侧图例列表（Token/占比）、小项合并开关与阈值、合并管理入口、中心选中态 | `report/usage-donuts.tsx:13-136`；`report/report-recharts.tsx:51-70` | `/api/stats/summary`（models/providers） | 仅有排行列表，无占比环形/合并概念 | P2 / M / 新 UI | 环形图可用 SVG 重做；右侧列表已有排行可复用；风险：低 |
| S-06 | 模型/提供商合并管理：按模型/提供商设置合并目标（保持原名/合并为…）、已合并计数、清空、恢复原名、无用量项 | `report/merge-dialog.tsx:42-221`；`report/report-merge.ts:1-377` | 无（localStorage 本机规则，作用于展示） | 无 | P3 / S / 新 UI | 手机端可存本地规则；风险：与桌面规则不互通（若需同步需另立 API） |
| S-07 | 来源统计面板：clients / apiKeys 两维占比列表 + 来源透视详情弹窗（客户端分布/模型分布/API Key 分布、最近调用）+ 跳请求日志 | `report/source-stats.tsx`；`report/source-inspector-detail.tsx:17-331` | `GET /api/stats/summary?view=sourceDetail&apiKey=&client=&origin=&range=` | 无（排行只有 models/providers/accounts） | P2 / M / 新 UI | 报表新增「来源」分组：客户端/API Key 排行 + 详情弹层；风险：sourceDetail 参数多，mobile 需封装 |
| S-08 | API Key 用量详情弹窗：API Key 维度明细（客户端分布/模型分布/占比/请求/Token、历史明细不完整提示） | `report/api-key-detail.tsx:18-69` | 同上（`view=sourceDetail&apiKey=`） | 无 | P3 / S / 新 UI | 可并入 S-07 详情弹层 |
| S-09 | 来源筛选 + 自定义日期区间：全部/网关/本机直连（仅当 hasLocalDirect）；时间档位含自定义起止日期，乱序自动拉齐 | `report-page.tsx:90-94,353-389,519-524`；`date-range-fields.tsx` | `/api/stats/summary?origin=&range=custom&startDate=&endDate=` | 只有 今天/昨天/7天/30天/全部（`DashboardView.tsx:26-34`），无来源筛选/自定义 | P2 / S / 新 UI | 顶部加「来源」分段（仅本机直连有数据时显示）+ 自定义日期；风险：低 |
| S-10 | Top 账号/Top 提供商：显示数量下拉（前5/10/20/全部）、占比脚注（前 N 名占全部）、提供商徽标（国际/国内版）、「未知账号/未知提供商」说明 | `report/rank-panel.tsx:21-49`；`report-page.tsx:101-102,167-190,530-541` | `/api/stats/summary` | 卡片排行固定前 8，无数量选择、无占比脚注、无未知说明；用 providerDisplayName | P2 / S / 新 UI | 卡片右上「前 N 名」picker，底部占比脚注；风险：低 |
| S-11 | 报表自动刷新：PageAutoRefresh 配置（跟随 `/api/scheduled-tasks` 的 reportAutoRefresh 任务） | `report-page.tsx:225,512`；`page-auto-refresh.tsx`；`ui-shared/page-auto-refresh.ts` | `GET /api/scheduled-tasks`（含 reportAutoRefresh 项） | 无 | P3 / S / 新 UI | 报表右上刷新周期入口；风险：低 |
| S-12 | 概览指标扩展：缓存读取（含占输入比/历史不完整）、活跃天数/总天数、当前连续天数、Top 模型；费用未定价提示 | `report/overview-panel.tsx:22-42` | `/api/stats/summary` | 手机 KPI 有 请求/成功率/总 Token/可用账号/预估费用；缺缓存读取、活跃天数、连续天数 | P2 / S / 新 UI | KPI 卡改为可展开 6 项或增加一行次级指标；风险：低 |

### 2.2 G-02 Agent 配置（整页缺失）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-13 | 客户端清单：搜索客户端/配置文件、状态筛选（全部/接入本网关/未接入/未检测到，带计数）、已检测/未检测分组、上次检测时间、重新检测（force） | `agent-page.tsx:103-166,170-192` | `GET /api/agents`（server 路由；`web_shim.rs:2213` `applyAgentProfile`；`/api/agents/profiles` 等） | 无 | P2 / M / 新 UI | 列表页：搜索 + 状态分段 + 客户端行（名称/版本/当前配置/状态点）；风险：客户端清单依赖网关所在机的检测，文案需明确「服务器本机」 |
| S-14 | 配置列表：每客户端配置（使用中/已启用/已停用/未使用/尚未启用）、读取失败/上次应用待恢复状态、指定配置文件、重新检测 | `agent-editor.tsx:28-103`；`agent-page.tsx:170-192` | `GET /api/agents` | 无 | P2 / M / 新 UI | 详情页配置列表 + 状态徽标；风险：低 |
| S-15 | 新增/编辑配置对话框：连接方式（本网关/自定义服务）、配置名称、网关 Key、接口地址、认证方式（API Key/环境变量/无需认证）、客户端协议、备注、启用此配置、模型目录/选择、客户端协议、预览并保存/仅保存/保存并应用 | `agent-profile-dialog.tsx:220-…`（`308-440` 等） | `POST /api/agents/profiles`、`POST /api/agents/preview`、`POST /api/agents/apply`（`http.rs:725-727`） | 无 | P2 / L / 新 UI | 表单分步（连接方式→凭证→模型→保存预览）；风险：字段多、需按客户端类型动态展示（Claude/Codex/DSH/Kimi/Zed 差异大） |
| S-16 | Claude Code 专属：四档模型映射（Opus/Sonnet/Haiku/子 Agent）、/model 菜单可选模型、一键四档统一指向、默认启动档、逐模型思考等级/能力声明说明 | `agent-profile-claude.tsx:104-336`；`agent-model-config.ts:33-35` | 同上（profiles/apply） | 无 | P2 / M / 新 UI | 在配置表单内嵌「四档映射」区块；风险：低 |
| S-17 | 应用预览/差异/恢复：差异文件列表（新建/有改动/无改动/删除）、密钥隐藏、查看文件改动、确认应用/设为默认/停用/删除、撤销上次应用、解除接入本网关、外部修改拒绝覆盖 | `agent-preview.tsx:11-81`；`agent-page.tsx:218-253` | `POST /api/agents/preview`、`/api/agents/apply`、`/api/agents/restore` | 无 | P2 / M / 新 UI | 应用前弹层展示 unified diff（滚动）；风险：diff 长文在手机上需分段/折叠 |
| S-18 | 客户端资源——提示词：按客户端读 prompt 资源、编辑并「预览并保存」、revision/token 校验 | `agent-resources-panel.tsx:21-110`；`agent-resources.ts:10-11` | `GET/POST /api/agents/{id}/resources?kind=prompt`、`/preview`、`/apply` | 无 | P2 / M / 新 UI | 详情页「提示词」页签：文本编辑 + 预览确认；风险：低 |
| S-19 | 客户端资源——Skills：列表（名称/只读 linked/路径）、新建 Skill 目录名、编辑 SKILL.md、删除（仅移除 SKILL.md） | `agent-resources-panel.tsx:…`（`picker`/`save`/`apply`） | `GET /api/agents/{id}/resources?kind=skills`、`/preview`、`/apply` | 无 | P2 / M / 新 UI | 页签 + 列表 + 编辑弹层；风险：只读项需禁用编辑/删除 |
| S-20 | 客户端资源——MCP：列出 MCP 服务、原生 JSON 配置编辑、新增/编辑/删除、DSH 只读限制 | `agent-resources-panel.tsx`（MCP 分支） | `GET /api/agents/{id}/resources?kind=mcp`、`/preview`、`/apply` | 无 | P2 / M / 新 UI | 页签 + JSON 文本编辑 + 预览；风险：JSON 编辑在手机键盘体验差，可只读+复制/简单表单 |
| S-21 | DSH 配置目标与路径覆盖：DSH 网页版/桌面版 profile 选择、完整配置文件路径、浏览文件、恢复自动检测；其它客户端指定配置路径 | `agent-path-dialog.tsx:39-66`；`agent-page.tsx:220,251` | `POST /api/agents/profiles`（path override 字段） | 无 | P3 / S / 新 UI | 弹层输入路径 + 恢复自动；风险：路径属于网关机，手机不能选本地文件（应手输/复制） |
| S-22 | 本机直连采集（Agent 页底栏）：状态（已开启/关闭/未安装采集插件/插件数与条数）、管理采集插件、设备名称、数据目录多根目录（本机/WSL）设置、重扫/导入（去重统计）、上次同步时间 | `agent-local-direct-card.tsx:400-544`；`agent-local-direct-dialog.tsx:126-213`；`agent-page.tsx:149-152` | `GET /api/agents/local-direct`、`/sync`、`/ingest`、`/client-stats`、`/device-name`（`http.rs:731-744`） | 无 | P2 / M / 新 UI | 独立卡片/页签；风险：数据目录属于网关机；client scope 为桌面专属 |
| S-23 | 双 scope：当前电脑 / 远程服务器（`/api/agents` vs `/api/client-agents`）；操作目标提示（当前电脑/远程服务器/网关所在机） | `agent-page.tsx:74-101`；`agent-state.ts:198-201` | `GET /api/agents`（server）；`/api/client-agents`（client，桌面桥） | 无 | P2 / S / 新 UI | 手机只做 server scope（远程网关机），不展示「当前电脑」 | 
| S-24 | 模型目录元数据：按路由组/模型选择、搜索、全选当前、自定义模型 ID/展示名、上下文/输出/工具/图片/思考能力展示、设为默认、展开参数 | `agent-profile-models.tsx:36-407`；`agent-profile-claude.tsx:212-336` | `GET /api/agents/models`、`GET /api/agents/gateway-context` | 无 | P2 / M / 新 UI | 配置表单的模型选择器复用路由组/模型目录接口；风险：字段多，先展示核心 | 

### 2.3 G-03 MCP & Skills（整页缺失）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-25 | 服务列表：名称/描述、协议徽标（Skill/MCP + 传输）、状态开关、能力数、版本、服务入口、详情/删除、自定义标记、包缺失/文件数提示；全部/Skill/MCP 分段 | `tools-page.tsx:150-250` | `GET /api/tools/servers`、`PATCH /api/tools/servers/{id}` | 无 | P2 / M / 新 UI | 工具页列表卡片 + 分段；风险：低 |
| S-26 | 服务详情：能力清单与参数说明、Skill 包内容、复制 SKILL.md、在线开发文档链接、安装/更新/卸载入口 | `tools-detail.tsx`；`tools-page.tsx:109-120,254-276` | `GET /api/tools/servers` 详情字段 | 无 | P2 / M / 新 UI | 详情抽屉；风险：低 |
| S-27 | 内置服务说明：web-search（批量搜索/批量抓取）、vision（图片分析）、image-generation（生成/编辑/查询）、plugin-builder（三类插件开发规范与模板） | `tools-data.ts:1-60`；`tools-detail.tsx`（能力定义） | `GET /api/tools/servers` | 无 | P2 / S / 新 UI | 列表内置说明；风险：低 |
| S-28 | 上游提供商配置：批量网页搜索提供商多选、批量网页抓取提供商单选、单次汇总总条数上限 20–1000、超限策略（截断/跳过/报错）、Tavily 等提供商密钥设置/清除/测试、能力开关 | `tools-config.tsx:1-…`；`tools-data.ts:326-345` | `GET/PUT /api/tools/providers`、`PUT /api/tools/providers/{p}`、`DELETE /api/tools/providers/{p}/key`、`POST /api/tools/providers/{p}/test`、`GET/PUT /api/tools/provider-selection` | 无 | P2 / M / 新 UI | 「提供商配置」页/弹层；风险：测试请求真实外网 |
| S-29 | 视觉配置：视觉模型与 API Key 选择、保存/清除、测试 | `tools-data.ts:348-356`；`ui-shared/tools-image-config.tsx` | `GET/PUT/DELETE /api/tools/vision/config`、`POST /api/tools/vision/config/test` | 无 | P2 / S / 新 UI | 工具页内「视觉配置」分节；风险：低 |
| S-30 | 图片生成配置与任务：图片通道配置、生成任务列表/删除、结果文件下载 | `ui-shared/tools-image-config.tsx:1-161`；`tools-image-types.ts` | `GET/PUT/DELETE /api/tools/image-generation/config`、`GET /api/tools/image-generation/jobs`、`DELETE .../jobs/{id}`、`GET .../files/{id}` | 无 | P2 / M / 新 UI | 独立分节；风险：低 |
| S-31 | 自定义 MCP：表单（服务标识/显示名/简介/连接类型 stdio·http·sse/命令/参数/工作目录/环境变量/URL/请求头/超时/启用）与「粘贴 JSON 导入」（自动识别 Claude/Cursor/OpenCode/VS Code 多条批量导入） | `tools-custom-mcp-dialog.tsx:1-253` | `POST/PUT/DELETE /api/tools/custom-mcps`（+ `/{id}`） | 无 | P2 / M / 新 UI | 表单/JSON 双模式弹层；风险：JSON 导入解析复杂，可先表单后 JSON |
| S-32 | 自定义 Skill：上传 ZIP/SKILL.md（大小/格式校验、头部元信息解析/自动补齐）、目录标识/版本/显示名/简介、重新上传包 | `tools-custom-skill-dialog.tsx:1-157` | `POST /api/tools/custom-skills/inspect`、`POST/PUT/DELETE /api/tools/custom-skills`、`/{id}`、`/{id}/package` | 无 | P2 / M / 新 UI | 文件选择走 Capacitor（zip/md）；风险：手机上传 zip 选择器与 10MB 限制 |
| S-33 | 自定义项详情：连接配置脱敏（启动命令/参数/目录/环境变量/服务地址/请求头）、客户端配置示例 JSON、Skill 包内容与编辑 SKILL.md、启用开关、删除 | `tools-custom-detail.tsx`（详情/复制/编辑/删除） | 同上 + `GET /api/tools/custom-mcps/{id}`、`PUT /api/tools/custom-skills/{id}`、`GET .../install-spec` | 无 | P2 / M / 新 UI | 详情弹层；风险：低 |
| S-34 | 客户端安装/更新/卸载：选择安装目标客户端（已安装/已检测/未检测）、运行时（node/bun）、调用 API Key、图片输出目录、参考目录；写 MCP 配置或安装 Skill；卸载 | `tools-install.tsx:142-275`；`tools-data.ts:350-…` | `GET /api/tools/install-info`、`GET /api/tools/install-targets`、`POST /api/tools/install-mcp|install-skill`、`POST /api/tools/uninstall-mcp|uninstall-skill` | 无 | P2 / L / 新 UI | 桌面端对手机只需支持「远程服务器」scope；风险：写入的是网关机客户端配置，不是手机本机 |
| S-35 | 工具 API Key / 模型准入：安装时可选 Key 列表（脱敏）、可用模型 | `tools-install.tsx`（key 选择）；`tools-data.ts:…`；`assistant-api.ts` | `GET /api/tools/api-keys`；`GET /api/model-access/keys`、`GET /api/model-access/models` | 无 | P2 / S / 新 UI | 下拉选择 Key；风险：低 |
| S-36 | 安装目标探测与 scope 切换：客户端环境入口、当前电脑/远程服务器 | `tools-page.tsx:30-34,49-91,125-149` | `GET /api/tools/install-info`、`install-targets` | 无 | P2 / S / 新 UI | 手机只做 server scope；风险：低 |
| S-37 | 客户端环境跳转 Agent 页 scope 联动 | `tools-page.tsx:145-149`；`agent-state.ts` | 无（页面跳转） | 无 | P3 / S / 新 UI | 与 G-02 合并实现 |

### 2.4 G-04 网络代理（整页缺失）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-38 | 范围切换（远程服务器 / 本机）与代理列表：列=选择/代理名称/地址/使用情况/启用/最近检测/操作；状态汇总（已启用 N 个 · X 个失效）；刷新 | `proxies-page.tsx:290-371`；`proxies-columns.ts` | `GET /api/proxies/pool`（server）；`/api/client-proxies/pool`（client） | 只有 `fetchProxyPool()` 取条目供账号详情下拉（`api.ts:1028`，`AccountSheets.tsx:137-139`） | P2 / M / 新 UI | 网络代理页：列表卡片 + 启用/测试/编辑；风险：本机 scope（桌面专属）隐藏 |
| S-39 | 新增/编辑代理：单个（名称/协议 HTTP/SOCKS5/主机/端口/用户名/密码/非直连/启用/测试出口）与批量添加（导入） | `proxies-dialogs.tsx:179-328`；`proxy-batch-editor.tsx` | `POST /api/proxies`、`PUT /api/proxies/pool/update`（按实现） | 无 | P2 / M / 新 UI | 底部弹层表单 + 测试按钮；风险：批量为多行文本，手机可后置 |
| S-40 | 启用/停用/删除（单条+批量）、EasyClash 同步项限制提示 | `proxies-page.tsx`（开关/删除）；`proxies-state.ts` | `POST /api/proxies/pool/enable`、`POST /api/proxies/pool/remove` | 无 | P2 / S / 新 UI | 开关/滑动删除；风险：删除可能影响使用它的账号（回退直连），需确认 |
| S-41 | 测速：单条测试、批量测试、测试中进度（done/total）、可用/失败/未检测、出口 IP、最近检测时间、失败原因 | `proxies-page.tsx:…331`；`proxies-state.ts` | `POST /api/proxies/test`、`POST /api/proxies/pool/test` | 无 | P2 / S / 新 UI | 行内测试按钮 + 批量测试条；风险：网络耗时与超时 |
| S-42 | 连通性测试设置：测试目标 URL（须 http/https，留空沿用默认） | `proxies-dialogs.tsx:329-…` | `GET/PUT /api/proxies/settings` | 无 | P3 / S / 新 UI | 弹层输入 URL；风险：低 |
| S-43 | 同步 EasyClash 出口（远程模式走服务端同步） | `proxies-page.tsx:317`；`proxies-state.ts` | `POST /api/proxies/pool/sync-clash` | 无 | P3 / S / 新 UI | 仅 server scope 可用；风险：EasyClash 在网关机上 |
| S-44 | 账号占用/服务线路：哪些账号在用代理、本机切号在用、非直连提示 | `proxies-page.tsx:…`（usedBy/services）；`proxy-usage.ts` | `GET /api/proxies/pool`（usage 字段） | 账号代理 picker 能看到 pool，但无「谁在用」反查 | P2 / S / 新 UI | 代理行展开显示关联账号；风险：低 |
| S-45 | 代理池写接口与系统代理读取：`/api/proxies` 全族、`GET /api/proxies/system` | `proxies-state.ts`；`accounts-proxy-form.tsx:212` | `GET/POST/PUT/DELETE /api/proxies`、`/pool/update|enable|remove|test|sync-clash`、`/settings`、`/system` | 手机只有 `fetchProxyPool` | P2 / S / 新 UI | 按上述 UI 拆接口封装到 `core/api.ts`；风险：低 |

### 2.5 G-05 文档（整页缺失）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-46 | 接口地址面板：按分组（对话/图片/嵌入/探针）列出各协议端点、说明与「复制地址」按钮、网关根地址（Anthropic/Gemini 官方 SDK 用） | `docs-page.tsx:42-63`；`ui-shared/docs-api-endpoints.ts`；`port-panel.tsx` | 无（前端由当前 origin 生成） | 无 | P3 / S / 新 UI | 文档页顶部卡片，地址由 `server.base` 拼接；风险：手机 base 与桌面 origin 不同，需用当前网关地址 |
| S-47 | 文档浏览器：分类目录、搜索（章节/参数/接口关键词）、上一章/下一章、Markdown 渲染、目录展开/收起 | `ui-shared/docs-api-browser.tsx`；`docs-markdown.tsx`；`docs-page.tsx:88-101` | `GET /api/docs?locale=&rev=` | 无 | P3 / M / 新 UI | 移动端全屏文档阅读器（目录底部弹层 + 正文）；风险：Markdown 渲染组件需适配 RN/WebView（手机是 React WebView，可直接复用 ui-shared 的 markdown 渲染？需确认依赖） |
| S-48 | 文档同步/刷新：检查更新（`/api/docs/refresh`）、官网同步时间/内置文档标识、增量 rev、60s 冷却 | `docs-bundle-data.ts:18-80`；`docs-page.tsx:74-95` | `GET /api/docs?locale=&rev=`、`POST /api/docs/refresh` | 无 | P3 / S / 新 UI | 下拉刷新；风险：低 |
| S-49 | 加载/错误/重试与语言回退提示（当前语言未完整翻译时正文显示英文） | `docs-api-browser.tsx`（错误/重试/英文提示）；`docs-page.tsx:70-86` | 同上 | 无 | P3 / S / 新 UI | 同 S-47 内置态；风险：低 |
| S-50 | 复制 Markdown/示例代码 toast | `docs-page.tsx:27-40`；`docs-api-browser.tsx` | 无 | 无 | P3 / S / 新 UI | 复用 copyText；风险：低 |

### 2.6 G-06 请求日志（现有 RequestsSheet 基础版）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-51 | 筛选维度：来源（网关转发/本机直连）、网关处理（重试/替换/脱敏拦截）、来源软件 client（含未记录）、客户端 IP、API Key、提供商、模型、时间范围 | `requests-page.tsx:78-318`；`requests/source-filters.tsx:1-250`；`requests-page.tsx`（activeChips） | `GET /api/stats/requests/filters`（手机只取 models/providers）；`GET /api/stats/requests?...&origin=&event=&client=&clientIp=&apiKey=&provider=&model=` | 只有状态（全部/成功/失败/进行中）+ 提供商 + 模型 + 时间（`SettingsSheets.tsx:264-378`） | P1 / M / 新 UI | 筛选底部弹层（复用 AccountsFilterSheet 模式）；风险：参数名必须与 stats_api 解析一致（filters 解析函数共用） |
| S-52 | 时间范围：预设 + 自定义日期（productionOnly/completedOnly 语义）、记住档位 | `requests-page.tsx:288-299,404-407`；`ui-shared/date-range.ts` | `GET /api/stats/requests?range=custom&startDate=&endDate=&productionOnly=1&completedOnly=1` | 时间范围选项有限（REQ_TIME_OPTIONS，无自定义/生产口径） | P1 / S / 新 UI | 时间 picker 增加自定义起止；风险：生产口径需按桌面语义默认带 two flags |
| S-53 | 「仅看进行中」开关 + 进行中计数 | `requests-page.tsx:175,201-203`；`requests-page.tsx:…`（runningOnly 文案） | `GET /api/stats/requests?status=running`（或 running 参数） | 状态分段已有「进行中」（`REQ_FILTERS`），但无 runningOnly 计数/快捷 | P2 / S / 新 UI | 与状态筛选合并；风险：低 |
| S-54 | 汇总快捷筛选条：失败 / 非流式 / 重试 / 替换 / 脱敏·拦截（快速 toggle） | `requests/request-summary-bar.tsx:1-113` | `GET /api/stats/requests`（event/stream 参数） | 无 | P2 / S / 新 UI | 列表上方横滑 chip 条；风险：低 |
| S-55 | 列表列扩展：协议转换链、首字/总耗时、流式/非流式、缓存读取与命中率、Fast/Ultrafast 档位、上下行 Request ID、来源客户端/API Key 标签、本机直连设备、重试/替换/脱敏计数标记 | `requests/request-cells.tsx:1-857`；`requests/local-direct-device.ts` | `GET /api/stats/requests?view=list`（已有） | `RequestRow` 已含大部分字段，但卡片未展示；仅模型/协议简写/状态/耗时/Token/费用/错误 | P1 / M / 新 UI | 详情页补齐 + 列表卡片加关键标签（来源/IP/重试）；风险：低 |
| S-56 | 尝试明细：重试轮次、失败次数、每次重试原因/延迟、只保留最早 N 条提示、路由页入口 | `requests/request-detail-pane.tsx`（尝试明细/内部重试）；`request-detail.tsx` | `GET /api/stats/requests/detail`（手机已接，字段 `retries/attempts`） | 手机详情只展示 status/model/耗时/token/费用/错误（`SettingsSheets.tsx:524-583`） | P1 / M / 新 UI | 详情页「尝试明细」列表；风险：依赖字段兼容 |
| S-57 | 耗时阶段瀑布：首字等待/持续输出（或吐字生成）/整包等待、百分比、未记录拆分提示 | `requests/request-timing-waterfall.tsx:1-130` | detail 字段（firstResponseMs/durationMs） | 无 | P2 / S / 新 UI | 详情页横向分段条；风险：低 |
| S-58 | 输出速度：tok/s、估算速度标注、不可测原因（非流式/短输出/集中整批/思考未公开/历史推算） | `requests/request-speed.ts:1-312` | detail 字段 | 无 | P2 / S / 新 UI | 详情页速度行；风险：低 |
| S-59 | 原始报文：上游/下游请求与响应正文、分段查看、复制、大内容折叠、未开调试图提示 | `requests/request-detail-pane.tsx`；`requests/request-preview-pane.tsx:1-445`；`request-detail-guard.tsx` | `GET /api/stats/requests/detail`；`GET /api/stats/requests/raw?rowId=&id=&ts=` | 无（手机 api-extras 无 raw） | P1 / M / 新 UI | 详情页分页签（概览/尝试/原始/预览），长文分页；风险：数据量大，懒加载 |
| S-60 | 本机直连对话预览：实时读取本机对话文件（不存库）、加载更早消息、旧版本截断提示 | `requests/request-preview-pane.tsx:…`（实时读取本机对话文件/加载更早） | `GET /api/stats/requests/raw`（preview 数据源）；`http.rs:538-543` | 无 | P3 / S / 新 UI | 与 S-59 合并；风险：文件只在网关机，手机需经 API 读取 |
| S-61 | 清理弹窗：`clear-preview` 预览（将删明细/带正文/库占用/压缩状态）、范围（当前筛选/全部）、选项（清原文/删记录/清统计）、保留项说明、二次确认、结果回执 | `request-clear-modal.tsx:532`（及上方预览调用）；`http.rs:551-556` | `GET /api/stats/requests/clear-preview`；`DELETE /api/stats/requests?mode=`（+筛选）；`POST /api/stats/requests/compact` | 手机只有「清空」直接 `DELETE /api/stats/requests?mode=all`，无预览、无模式选择、无筛选范围 | P1 / M / 新 UI | 清空弹窗照搬桌面流程；风险：清空不可逆，必须二次确认 |
| S-62 | 数据库压缩（checkpoint+VACUUM、后台进度、409 进行中） | `request-clear-modal.tsx`（压缩调用）；`stats_api.rs:588-591` | `POST /api/stats/requests/compact`；`GET /api/stats/requests/clear-preview`（vacuumRunning） | 手机已有 `compactRequestsDb()`（`api-extras.ts:507`）在设置-数据「数据库空间」，请求页无入口 | P3 / S / 新 UI | 在清理弹窗内加「压缩」按钮；风险：进行中 409 处理 |
| S-63 | 本机直连设备标识列与设备名展示 | `requests/local-direct-device.ts:1-147`；`request-cells.tsx` | list 字段（device） | 无 | P3 / S / 新 UI | 卡片副标题显示设备；风险：低 |

### 2.7 G-07 日志（现有 LogsSheet 基础版）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-64 | 筛选：最低级别、事件分类、时间范围、关键词（搜索插件/消息/提供商/账号） | `logs-toolbar.tsx:1-…`；`logs-panel.tsx` | `GET /api/logs?level=&category=&keyword=&start=&end=` | 手机只有 level 分段 + limit 60（`SettingsSheets.tsx:751-806`；`api-extras.ts:337-346` 已支持 keyword，但 UI 未用） | P3 / S / 新 UI | 日志页搜索框 + 分类/时间 picker；风险：低 |
| S-65 | 折叠重复日志（aggregate）：相同事件合并、次数列、展开原始记录 | `logs-toolbar.tsx`（折叠重复日志）；`logs-list.tsx:…`（group count） | `GET /api/logs?aggregate=1` | 无 | P3 / S / 新 UI | 开关；风险：低 |
| S-66 | 级别计数快捷筛选：错误 N / 警告 N / 调试 N（点击切换筛选，调试计数切到调试详情视图） | `logs-toolbar.tsx:…`（errorCount/warnCount/debugCount） | `GET /api/logs/stats`（推断）或列表统计字段 | 无 | P3 / S / 新 UI | 顶部计数 chips；风险：需确认 stats 接口参数 |
| S-67 | 视图切换：全部事件 / 调试详情（debug 未开启时提示「可在设置中开启调试模式」） | `logs-panel.tsx`（filters.view==='debug' 提示） | `GET /api/logs?view=debug` / `GET /api/debug` | 手机仅有 debug 开关，无调试详情视图 | P3 / S / 新 UI | 分段切换；风险：低 |
| S-68 | 日志详情弹窗：事件详情 / 原始记录页签、处理建议、启动结果、各阶段耗时、详细信息 pre、发生时间、复制原始记录 | `logs-list.tsx:101-…` | `GET /api/logs`（entries 字段） | 手机卡片直接展示 summary/context，无详情弹窗/页签/复制 | P3 / S / 新 UI | 点击卡片进详情；风险：低 |

### 2.8 G-08 定时任务（现有 ScheduledView 已覆盖任务 CRUD）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-69 | 「任务插件」页签：已安装/官方商店/可更新/全部 筛选、搜索、插件卡片（官方/本地自建/本地导入、启用开关、可更新 vX、beta 标记、使用任务数） | `scheduled-jobs-page.tsx:443-505`；`ui-shared/task-plugins-section.tsx:1-…`；`task-plugin-editor.tsx` | `GET /api/task-plugins`（手机已接 `api-task-plugins.ts:10`） | 手机无「任务插件」页签；空态直接提示去桌面/网页安装（`ScheduledView.tsx:505-506`） | P3 / M / 新 UI | 定时任务页顶部分段「任务/插件」；风险：低 |
| S-70 | 官方商店任务插件一键安装 | `ui-shared/task-plugins-section.tsx`（`POST /api/task-plugins/install-store`） | `POST /api/task-plugins/install-store` | 无 | P3 / S / 新 UI | 插件列表内安装按钮；风险：低 |
| S-71 | 导入脚本/插件包与新建脚本任务：`.js/.mjs/.txt/.zip` 导入、可视化脚本编辑器（清单/表单/脚本/权限）、parse/preview 校验、`validate-cron` | `scheduled-jobs-page.tsx:488-489`；`ui-shared/task-plugin-editor.tsx:1-702`；`plugins-unified-install.tsx` | `POST /api/task-plugins/import`（手机已接 `api-task-plugins.ts:164?` 见下）、`/api/task-plugins/parse`、`/api/task-plugins/preview`、`/api/task-jobs/validate-cron` | 手机无导入/新建脚本 UI；`api-task-plugins.ts` 只接了 import（`api-task-plugins.ts` 导出 updateTaskPlugin… 需核对；install-store/parse/preview/export 未接） | P3 / L / 新 UI | 插件页提供「导入脚本/ZIP」；脚本编辑器移动端只读+桌面编辑提示；风险：代码编辑体验差 |
| S-72 | 任务插件启停/更新/卸载/权限（notifyAllowed、captchaAllowed）与卸载保留任务配置 | `ui-shared/task-plugins-section.tsx`（PATCH `/api/task-plugins/{id}`、DELETE、install-store）；`scheduled-jobs-page.tsx` | `PATCH/DELETE /api/task-plugins/{id}`、`/api/task-plugins/{id}/permissions`、`/api/task-plugins/install-store` | 手机只接了任务级权限更新（`updateTaskPluginNotifyPermission`/`updateTaskPluginCaptchaPermission`），无插件级启停/更新/卸载 | P3 / M / 新 UI | 插件卡片开关与更新按钮；风险：卸载不删任务配置，需确认提示 |
| S-73 | 统一安装插件入口（任务插件/采集插件统一安装器，含官方商店/本地包/GitHub） | `plugins-page-tools.tsx`（安装插件）；`ui-shared/plugins-unified-install.tsx:1-320` | `POST /api/plugins/install-from-release`、`/api/task-plugins/import`、`/api/local-collectors/install-store` | 无 | P3 / M / 新 UI | 插件页/定时页共用安装弹层；风险：依赖 G-10 一并做 |
| S-74 | 任务列表按插件筛选 | `scheduled-jobs-page.tsx:470-486`（全部插件/插件过滤） | `GET /api/task-jobs`（前端筛选） | 只有搜索框，无插件过滤 picker | P3 / S / 新 UI | 搜索框旁插件 picker；风险：低 |
| S-75 | 任务插件更新检查/更新日志/官方与本地来源标识 | `ui-shared/task-plugins-section.tsx`（可更新/更新日志/来源）；`plugins-notes.tsx` | `GET /api/task-plugins` + 更新接口（同 plugins/update 族） | 无 | P3 / S / 新 UI | 插件卡片展开更新日志；风险：低 |
| S-76 | 任务插件导出（`/export`）与导出包分享 | server 路由 `GET /api/task-plugins/{id}/export` | `GET /api/task-plugins/{id}/export` | 无 | P3 / S / 新 UI | 插件详情提供导出；风险：手机文件落地 |

> 注：手机 `api-task-plugins.ts` 已接 `/api/task-jobs*` 全套（含 duplicate、runs、cron-preview、captcha）与 `/api/task-plugins`、`/api/task-plugins/import`、权限 PATCH，未接 install-store / parse / preview / export / DELETE。

### 2.9 G-09 自动维护（整页缺失；已确认边界与 API）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-77 | 维护总览与 6 类维护项目：凭证维护 credentialMaintenance、账号预热 accountWarmup、模型目录 modelRefresh、软件更新检查 updateCheck、插件目录检查 pluginCatalogCheck、Magpie 插件检查 magpiePluginCheck；每项开关/计划摘要/下次运行/冷却/上次结果/失败数、立即执行/重试、预热配置入口、查看结果 | `tasks-panel.tsx:5-64`；`ui-shared/maintenance-panel.tsx`；`maintenance-summary.tsx:1-189`；`maintenance-types.ts` | `GET /api/maintenance?…`、`POST /api/maintenance/run/{id}`（`web_shim.rs:2428-2430`；`http.rs` `/api/maintenance` + `/api/maintenance/{*rest}`） | 无 | P3 / M / 新 UI | 自动维护页：维护项目卡片 + 立即执行；风险：运行维护会真实调用上游/下载，需确认 |
| S-78 | 维护设置弹窗：各项启停与间隔（带 min/max 校验）、自动更新已签名插件、检查更新跟随软件计划、预热任务计划 | `ui-shared/maintenance-settings.tsx:1-193` | `PUT /api/scheduled-tasks/...`（维护设置存 scheduled-tasks/maintenance 配置） | 无 | P3 / S / 新 UI | 设置弹层；风险：间隔校验 |
| S-79 | 账号预热配置：开启自动预热、预热目标窗口（每周/5小时/任一）、按周（星期多选+时间）/每 N 天/每 N 小时、冷却小时、预热提示词、按提供商与配额分组勾选、满额自动触发 | `ui-shared/maintenance-warmup-dialog.tsx:1-645` | `GET/POST /api/maintenance/warmup/config`（`web_shim.rs:2432-2433`） | 无（手机只有签到保活，无账号预热） | P3 / M / 新 UI | 预热配置弹层/页面；风险：规则复杂，手机可做简化但字段必须一致 |
| S-80 | 手动预热：选账号→读可预热配额组/模型→预热提示词→仅满额未计时窗口→判定依据 weekly/5h/either→开始预热 | `accounts-warmup.tsx:56-153,231-357,368-418` | `POST /api/maintenance/warmup/manual`（`web_shim.rs` 映射） | 无 | P3 / M / 新 UI | 账号批量选择弹层；风险：预热会真实消耗模型额度 |
| S-81 | 执行记录列表：筛选（维护类型/结果/触发方式/搜索）、时间/类型/触发/结果/汇总/耗时/操作、查看明细、分页（共 N 次）、保留天数/上限说明 | `ui-shared/maintenance-records.tsx:1-148` | `GET /api/maintenance?…` | 无 | P3 / S / 新 UI | 记录列表 + 筛选弹层；风险：低 |
| S-82 | 执行明细弹窗：状态筛选（全部/失败/成功/跳过）、按提供商/项目搜索、结果/原因列、来源/耗时/总数、重新加载 | `ui-shared/maintenance-details.tsx:1-261` | `GET /api/maintenance/records/{id}` | 无 | P3 / S / 新 UI | 明细底部弹层；风险：低 |
| S-83 | 失败重试：单条/整次失败明细重试 | `tasks-panel.tsx:13,36`；`maintenance-details.tsx` | `POST /api/maintenance/retry/...`（web_shim/ bridge `retryMaintenance(id,itemId)` 映射，需核具体子路径） | 无 | P3 / S / 新 UI | 明细行重试按钮；风险：重试会再次调用上游 |
| S-84 | 维护 API 全集确认：非 Tauri 专属，可纯 HTTP；手机新增 `core/api-maintenance.ts` | `web_shim.rs:2428-2433`；`http.rs` `/api/maintenance` | `GET /api/maintenance`、`GET /api/maintenance/records/{id}`、`POST /api/maintenance/run/{id}`、`GET/POST /api/maintenance/warmup/config`、`POST /api/maintenance/warmup/manual` | 无 | P3 / S / 新 API 封装 | 新建 API 封装 + 类型（复用 ui-shared maintenance-types） |

### 2.10 G-10 插件（现有 PluginStoreView / ProviderPluginsSection / SourcesSheet / file-install）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-85 | 用量采集 local-collectors（服务端侧）：列表（官方/本地导入、启用开关、可更新/更新日志/beta、识别目录数/Token 数、更新 vX）、安装商店包、卸载、目录与同步 | `plugins-collectors-pane.tsx:1-…`；`plugins-page.tsx`（collectors） | `GET /api/local-collectors`、`POST /api/local-collectors/enable|install-store|uninstall` | 无（`ProviderPluginsSection` 提到 collector 关键词但无 local-collectors 管理页） | P2 / L / 新 UI | 插件-用量采集分节：卡片列表 + 开关/更新；风险：采集器离线只读沙箱，目录与同步概念需解释 |
| S-86 | 用量采集 client-collectors（当前电脑）：本机采集插件安装/卸载/第三方安装（桌面专属） | `plugins-collectors-pane.tsx`（scope client）；`plugins-gallery-pane.tsx` | `/api/client-collectors*` | 无 | —（N/A 手机） | 手机标「桌面专属，不适用」；不立项 |
| S-87 | 第三方采集/任务插件安装：prepare→预览→confirm（sha256 校验、来源/权限展示） | `plugins-third-party-controller.tsx:1-80`；`ui-shared/plugins-third-party-dialog.tsx` | `POST /api/plugins/third-party/prepare|confirm`；`/api/client-collectors/third-party/prepare|confirm` | 手机 `provider-plugins.ts` 是否覆盖 third-party？grep 有 third-party 字样，需核对；若未接则补 | P3 / M / 新 UI | 复用 provider 插件安装预览弹层；风险：第三方包可信提示 |
| S-88 | Bun 运行环境：来源（软件托管/系统已安装/手动指定路径/环境变量）、托管版 Bun 版本与下载状态、手动路径输入与检测、保存并切换、运行测试 | `plugins-bun-runtime-pane.tsx:1-…`；`plugins-settings.tsx:103` | `GET/PUT /api/plugins/scripts/runtime`、`POST /api/plugins/scripts/runtime/test`、`GET /api/plugins/scripts/check`、`/prompts` | 无 | P2 / M / 新 UI | 插件设置「Bun 运行环境」页；风险：要求独立 Bun≥minVersion，手动路径是网关机路径 |
| S-89 | 插件专属管理面板（pack admin/extras）：验证码令牌池状态/刷新；Cline 伪装头（默认/自定义 header 增删改、恢复默认、保存）；运行环境 CLI 状态检测/下载更新（check_cli/install_cli）；后台维护任务立即执行/执行时刻/间隔保存/最近结果 | `plugins-pack-admin-panels.tsx:1-…`；`plugins-pack-extras.tsx:1-…` | 取决于具体插件（`/api/plugins/provider-settings`、`/api/provider-settings`、`/api/zcode/captcha`/`captcha-pool` 等） | 无（手机无 Cline 伪装头/令牌池/后台维护任务 UI） | P3 / M / 新 UI+部分 API | 仅对支持该面板的插件显示；风险：插件专属面板协议需与插件对齐 |
| S-90 | 插件设置弹窗其余面板：运行容量、检查计划（自动检查+间隔）、更新通道、自动更新、插件源、出网代理（写能力见 N-16） | `plugins-settings.tsx:15-160` | `GET/PUT /api/plugins/settings`、`GET/PUT /api/plugins/capacity`、`GET/PUT /api/update/proxy` | 手机只有更新通道/自动更新可写，其余只读（`SettingsView.tsx:673-687`） | P2 / S / 新 UI | 与 N-16 合并实现 |
| S-91 | 插件诊断信息弹窗：插件目录、当前平台 target、协议版本、Bun 配置入口与复制 | `plugins-page-tools.tsx:57`；`plugins-dialogs.tsx` | `GET /api/plugins/startup` / 诊断接口 | 无 | P3 / S / 新 UI | 设置-插件底部「诊断信息」；风险：低 |
| S-92 | 启动异常与补全缺失插件：启动失败插件列表、启动摘要、补全缺失插件（reload/startup） | `plugins-page-tools.tsx`（补全缺失插件/诊断）；`plugin-startup.ts`；`ui-shared/plugin-startup-view.tsx` | `GET /api/plugins/startup`、`POST /api/plugins/reload`、`POST /api/plugins/install-from-release` | 无 | P3 / S / 新 UI | 启动异常分节；风险：低 |
| S-93 | 插件包设置：官方签名/社区/自定义源/GitHub 标识、开源仓库、联网域名白名单 origins、包内提供商单独启停、接管提示、协议版本、安装时间、更新日志、卸载 | `plugins-pack-settings.tsx:1-…`；`plugins-dialogs.tsx:341`；`plugins-notes.tsx` | `GET/Api /api/plugins`（payload 含 packs/providers/origins）、`POST /api/plugins/enable|uninstall`、`/api/plugins/permissions` | 手机 ProviderPluginsSection 有启停/卸/更新/来源分级，但无包内提供商单独启停、origins 白名单、更新日志弹窗 | P2 / M / 新 UI | 插件详情页补「提供商列表（单独开关）/联网域名/更新日志」；风险：低 |
| S-94 | 插件批量管理：多选（启用/停用/更新/卸载）、全部更新、检查更新（逐插件结果） | `plugins-toolbar.tsx`（批量管理/全部更新）；`plugins-page.tsx` | `POST /api/plugins/update`、`/api/plugins/catalog/refresh`（check） | 手机无批量管理/全部更新 | P2 / M / 新 UI | 插件列表长按多选 + 底部操作条；风险：批量卸载/更新中断处理 |
| S-95 | 插件筛选/排序/视图：类型（提供商/定时/采集）、设备（当前电脑/远程）、来源（全部/自定义源）、来源分级（Agent2API 官方/社区；Magpie 官方/推荐/社区）、排序（默认/已安装优先/下载/热度/名称）、卡片/列表视图 | `plugins-filter-bar.tsx`；`plugins-toolbar.tsx`；`plugins-rail.tsx` | 前端过滤（数据来自 `/api/plugins`、`/api/plugin-store/catalog`） | 手机 ProviderPluginsSection 有来源分段；缺设备/类型/排序/视图切换 | P3 / S / 新 UI | 筛选弹层 + 排序 picker；风险：低 |
| S-96 | 自定义插件源「直接安装插件」（在线安装指定仓库/包）与源 schemaVersion 校验 | `plugins-sources-pane.tsx:1-…` | `POST /api/plugins/sources`、`/refresh`、`DELETE source`、`POST /api/plugins/install-from-release` | 手机 `PluginsSourcesSheet` 已有添加/刷新/移除/在线安装？需核对「直接安装插件」入口 | P3 / S / 新 UI | 补齐「直接安装」按钮；风险：第三方源代码执行需确认 |
| S-97 | 桌面专属：插件桌面启动/恢复（desktop-launch）、Glm 桌面导入（desktop-import/chatglm）、remote-desktop-launch | `accounts-desktop-launch.tsx`；`accounts-desktop-recovery.tsx`；`plugins-third-party-controller.tsx`（scope client） | `/api/plugins/desktop-launch/*`、`/api/plugins/desktop-import/chatglm/*` | 无 | —（N/A 手机） | 明确标「桌面专属，不适用」 |

### 2.11 G-11 模型管理（现有 ModelsView / ModelMappingSheet / ModelTestSheet / PricingSheet）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-98 | 批量操作：全选当前筛选（跨分页）、批量启用/禁用/设置思考等级/设置请求协议/删除；结果成功/失败/跳过与首个失败原因；非手动登记提示 | `models-batch-dialog.tsx:1-215`；`models-page.tsx`（全选） | `POST /api/models/state`（手机已接单模型）；`POST /api/models/custom`？批量可能逐条调用 `/api/models/state` | 手机只有单模型 switch（`ModelsView.tsx:161-247`），无多选/批量 | P2 / M / 新 UI | 长按多选 + 底部批量条；风险：批量删除不可逆；批量删除仅手动登记模型 |
| S-99 | 模型能力覆盖：支持/不支持/未声明、继承上游/models.dev 补齐/手动覆盖、上下文/工具/视觉/输出等字段、恢复继承/恢复默认、保存 | `model-capability-dialog.tsx:1-227`；`ui-shared/model-capability.ts` | `GET/PUT /api/models/capabilities` | 无（ModelsView 只显示能力标签） | P2 / M / 新 UI | 模型详情弹层「能力」页签；风险：字段多，需与桌面 capability 定义对齐 |
| S-100 | 思考等级：映射级 reasoning 绑定（候选档位/不覆盖/自定义等级）、上游可用档位提示、固定档位提示、清除绑定、保存；映射禁用/冲突自动关闭 | `models-dialogs.tsx:184`（设置思考等级）；`models\models-drawer.tsx`（映射与等级）；`models-reasoning.ts` | `POST /api/models/mappings`（手机已接，可带 reasoning） | 手机 `ModelMappingSheet` 只能增删 alias→target，无 reasoning 字段、无启用开关、无冲突处理 | P2 / M / 新 UI | 映射行增加「思考等级」picker 与启停；风险：档位以通道声明为准，错误档位无法注入 |
| S-101 | 未挂载映射清理：列出 dangling 映射（目标已下线/未接入/默认绑定）、按提供商筛选、单条/全部删除 | `models-dangling.tsx:1-…` | `POST /api/models/mappings/remove`（手机已接，但无批量清理 UI） | 手机映射列表只标「目标未挂载」，无清理入口 | P2 / S / 新 UI | 映射页顶部提示 + 批量删除；风险：删除后别名可重新使用 |
| S-102 | 模型别名映射增强：按提供商选择、编辑映射、映射启用/禁用、默认绑定标签 | `models-dialogs.tsx:184`；`models\models-drawer.tsx`（映射与等级） | `POST /api/models/mappings` | 手机映射无法选提供商（自动匹配目标模型）、无映射启停、无编辑 | P3 / S / 新 UI | 映射行增加启用开关与编辑；风险：低 |
| S-103 | 模型计价增强：生效范围（当前提供商/提供商通配/模型通配）、阶梯价（阈值/输入/输出/缓存读写/1h 缓存）、同款参考、计价币种、峰谷/Peak 处理 | `model-pricing-dialog.tsx:1-222`；`report/…`（Peak）；`models-cells.tsx`（定价徽标） | `GET/PUT /api/model-pricing`（手机已接 `api-features.ts:167-179`） | 手机 `PricingSheet` 只有单模型自定义单价/参考模型/清除 + 提供商倍率/分时时段；无 4 档缓存价、阶梯价、计价范围 | P2 / M / 新 UI | PricingSheet 增补字段；风险：字段多，移动端用分组折叠 |
| S-104 | 模型配置抽屉：映射与等级 / 能力与规格 / 计价与信息 三页签；默认绑定、固定思考档位、自定义等级、复制 | `models\models-drawer.tsx:423-490` | 组合上述 API | 无 | P2 / M / 新 UI | 模型行点击进入 3 页签底部弹层；风险：低 |
| S-105 | 提供商筛选栏与计数：内置/自定义提供商分组、搜索提供商、每家模型数、待获取标记、清空筛选 | `models-page.tsx:330-380` | 无（前端 + `/api/models/manage`） | 模型页无提供商维度导航 | P2 / S / 新 UI | 顶部提供商 picker；风险：低 |

### 2.12 G-12 模型指纹

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-106 | 指纹检测入口与结果：测试模式切换（连通性/指纹）、探针明细（有效/总轮次、对照模型）、Top1 模型/分数、补测 1 轮、复制 JSON、失败原因提示 | `model-fingerprint-result.tsx:1-…`；`model-test-dialog.tsx`（指纹模式） | `POST /api/models/fingerprint/analyze`；`GET /api/models/fingerprint/challenges?` | 无 | P3 / M / 新 UI | 模型测试弹层增加「指纹」页签；风险：流程长（多轮探针）移动端需进度条 |
| S-107 | 指纹库刷新/状态：拉取指纹参考库（本地指纹库已就绪提示） | `model-fingerprint-store.ts`；`model-test-dialog.tsx`（刷新指纹库） | `POST /api/models/fingerprint/refresh`、`GET /api/models/fingerprint/status` | 无 | P3 / S / 新 UI | 指纹页顶部刷新；风险：拉取参考库需外网 |
| S-108 | 指纹测试所需 Key/权限：管理员 Key 选择与提示（当前缺少 Key 读取接口提示） | `model-test-dialog.tsx`（读取 API Key/选择 Key）；`api` `/api/model-access/keys` | `GET /api/model-access/keys`、`GET /api/model-access/models` | 无 | P3 / S / 新 UI | 与 N-11 测试增强复用 Key 选择；风险：低 |

### 2.13 G-14 路由（现有 RoutingView：策略/候选队列/并发/错误处理 + 粘滞）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-109 | 路由配置模式与侧栏：路由配置 / 请求回放 双模式；侧栏分组=默认规则（全局默认、错误处理、并发请求）、特殊请求路由（压缩上下文/图片兼容/标题生成）、模型路由、自定义路由组；新增路由配置入口；未保存脏标记 | `routing-page.tsx:287-301`；`routing-rail.tsx:16-95` | `GET /api/routing/workspace`、`GET /api/routing/queue` | 手机只有 4 个 tab（策略/队列/并发/错误）与粘滞弹窗（`RoutingView.tsx:32,54-68`） | P2 / M / 新 UI | 路由页改为「配置/回放」双模式 + 配置列表；风险：移动端信息架构重排 |
| S-110 | 全局默认路由配置：账号组（启用数/参与项、折叠展开、搜索提供商/账号、启用/禁用列表账号、参与操作）、拖动排序、策略/粘滞/优先级、提供商范围、提供商启停、保护设置入口、并发请求入口 | `routing-config-panel.tsx:1-…`；`routing-accounts.tsx:1-…` | `GET/PUT /api/routing/profile`、`/api/routing/workspace`、`PUT /api/routing/queue` 等（手机 `api.ts:853-862` 已接部分） | 手机「调度策略」只有 strategy/sticky/priority + 熔断参数；无账号组参与/排序/提供商范围/账号启停 | P2 / L / 新 UI | 配置详情页分段（账号组/策略/保护）；风险：与账号页启停联动，需明确双向同步 |
| S-111 | 模型独立路由配置：继承全局/独立配置标识、创建独立配置、删除独立配置、参与账号名单、独立消耗顺序（跟随提供商组/本路由手动）、保存空路由确认 | `routing-config-panel.tsx`（继承/独立/删除独立配置）；`routing-create-dialog.tsx` | `/api/routing/workspace`、`POST/PUT /api/routing/...` | 无 | P2 / M / 新 UI | 模型路由详情页；风险：规则优先级高，修改影响真实流量 |
| S-112 | 新建路由配置对话框：类型（模型独立路由/路由组）、搜索模型/按提供商筛选/最近使用标记/多选/已选模型/提供商数与账号数、创建草稿 | `routing-create-dialog.tsx:1-…` | `/api/routing/workspace`（创建） | 无 | P2 / M / 新 UI | 选择模型底部弹层；风险：低 |
| S-113 | 自定义路由组面板：成员模型添加/搜索/排序/移出/折叠、对外模型 ID 与复制、策略（顺序优先/负载均衡/成员内轮询）、粘滞、并发请求摘要、调用示例弹窗、编辑/删除 | `routing-group-panel.tsx:1-…`；`routing-group-dialogs.tsx:25-78` | `GET/PUT /api/routing/groups`（`http.rs:611`）；`POST /api/routing/preview` | 无 | P2 / M / 新 UI | 路由组详情页；风险：拖拽改上下移；组模型 ID 对外，改名影响调用方 |
| S-114 | 提供商路由设置弹窗：提供商参与本路由开关、参与账号开关、消耗顺序摘要、跳转模型管理/系统提示词/关键词替换 | `routing-settings.tsx:1-…` | `PUT /api/routing/profile`（参与） | 无 | P2 / M / 新 UI | 提供商详情与账号选择；风险：低 |
| S-115 | 生效优先级弹窗：消耗顺序 vs 会话粘滞 排序、说明、恢复跟随全局 | `routing-priority-dialog.tsx:30-89` | `PUT /api/routing/profile` | 手机只有二选一 picker（`RoutingView.tsx:47-50` 已覆盖 sticky vs consumption） | — 已有（覆盖） | 移动端已覆盖，无需重做 |
| S-116 | 特殊请求路由——压缩上下文：总开关、规则列表（触发客户端/原模型/压缩模型/启用/停用）、添加/编辑规则弹窗（删除/取消/保存）、保存/撤销/重新读取、revision 并发 | `routing-special-panels.tsx:62-250`；`routing-special-state.ts:112-114` | `GET/PUT /api/models/compact-routes`（server 路由；桌面桥 `getCompactRoutes/saveCompactRoutes` 映射） | 无 | P2 / M / 新 UI | 路由配置侧栏「压缩上下文」页；风险：改写模型后按新模型路由选号，需在 UI 说明 |
| S-117 | 特殊请求路由——标题生成：总开关、规则列表与编辑弹窗（客户端/原模型/标题模型/启用） | `routing-special-panels.tsx:307-466`；`routing-special-state.ts:116-119` | `GET/PUT /api/models/title-routes` | 无 | P2 / M / 新 UI | 同 S-116 |
| S-118 | 特殊请求路由——图片兼容：启用开关、规则（视觉模型引用/目标模型/启用）、添加/编辑/删除、保存/撤销/重新读取 | `routing-special-panels.tsx:466-…`；`routing-special-state.ts:124-125` | `GET/PUT /api/vision-compatibility` | 无 | P2 / M / 新 UI | 同 S-116 |
| S-119 | 草稿预演/此刻队列（Live Panel）：选择预览模型、草稿预演 vs 已保存配置、预演首选/候选项、可用候选/被跳过列表与原因、加载更多、独立配置提示、只读说明 | `routing-live-panel.tsx:1-…`；`routing-page.tsx:372-374` | `GET /api/routing/queue`、`POST /api/routing/preview` | 手机已有「候选队列」预演（模型输入 + 预演，`RoutingView.tsx:32,52-107`），但无草稿预演/模型选择器/被跳过原因分组 | P2 / S / 新 UI | 在候选队列页补齐被跳过原因与模型选择；风险：低 |
| S-120 | 模型过滤/账号排序/模型排序：routing-model-filter（按模型过滤提供商/账号）、routing-account-order（消耗顺序 跟随提供商组/本路由手动、积分到期/余额方向）、routing-model-order | `routing-model-filter.tsx`；`routing-account-order.tsx`；`routing-model-order.ts` | `PUT /api/routing/profile` / `/api/accounts/sorting` | 无 | P2 / M / 新 UI | 与 N-01 排序规则复用组件；风险：选路结果强相关 |
| S-121 | 旧版全局参与设置转换弹窗：列出原本被排除账号，确认转换为账号禁用（保留独立路由名单），不启用已禁用账号 | `routing-accounts.tsx:71-…` | `PUT /api/routing/profile` / accounts 启停 | 无 | P3 / S / 新 UI | 兼容迁移弹层；风险：低（旧数据少） |

### 2.14 G-16 账号用量相关（计划：usage-windows/folds、warmup、zcode、codex）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-122 | 用量窗口与折叠：多窗口读数（剩余%/重置倒计时/预计重置时间/受限模型/到期时间/满额提示）、全窗口板弹层、积分包按到期先后折叠、多窗口折叠提示、额度弹层 | `accounts-usage-windows.tsx:46-312`；`accounts-usage-folds.tsx:134-305`；`accounts-usage-folds-data.ts` | `GET /api/accounts/usage/snapshot`（手机已接；返回 windows/folds 字段） | 手机 `AccountSheets.tsx:373-416` 只用 `usageDisplayOf` 输出 summary/rows/messages 简化列表，无窗口倒计时/折叠/到期 | P3 / M / 新 UI | 账号详情「额度与余额」卡升级为窗口行+折叠；风险：窗口数据结构复杂，复用 `ui-shared/usage-readings.ts` 口径 |
| S-123 | 余额详情/积分明细与今日消耗：余额详情/积分明细按钮（弹层：时间线/收支流水/剩余百分比/已用完或过期份额/上次成功查询时间/即将到期）；账号表「今日消耗」列（点击看明细） | `accounts-credit-detail.tsx:39-574`；`accounts-daily-burn.ts`；`accounts-columns.ts:87-90` | `GET /api/accounts/usage/snapshot`（credit detail 字段） | 手机只有汇总文本，无明细弹层、无今日消耗 | P3 / M / 新 UI | 账号详情余额卡点击展开明细时间线；风险：数据量大，分页/折叠 |
| S-124 | 手动预热：账号页「预热」入口 → 选择配额组与模型、预热提示词、仅预热满额未计时窗口、判定依据（每周/5小时/任一）、开始预热 | `accounts-warmup.tsx:56-153,231-357,368-418` | `POST /api/maintenance/warmup/manual`（web_shim 映射） | 无 | P3 / M / 新 UI | 与 S-80 合并实现 |
| S-125 | 预热状态横幅：进行中/完成统计（成功/跳过/失败）、自动刷新余额、跳转自动维护查看记录、关闭 | `accounts-warmup.tsx:425-465` | 同 S-80（轮询结果） | 无 | P3 / S / 新 UI | 账号页顶部横幅；风险：低 |
| S-126 | ZCode 套餐明细：本期活动（可领取/已领/待确认/资格说明/截止时间）、领取（含验证码流程）、我的套餐（可用余额/套餐清单/查询余额/缓存/下次刷新时间）、数据来源说明、本地台账 | `zcode-plans-modal.tsx:13-560`；`accounts-zcode-plan.tsx:36-165` | `GET /api/accounts/{id}/zcode-claim/preview`、`POST /api/accounts/{id}/zcode-claim`、`.../zcode-claim/captcha-config`（web_shim:1989-2009）；`/api/zcode/claim-verification`（手机已接） | 手机 `CheckinPlansSheet` 覆盖签到侧 ZCode 套餐/活动领取，但账号详情无 ZCode 套餐明细入口、无 PlanChannelField 切换 | P3 / M / 新 UI | 账号详情（ZCode 账号）增加「套餐明细」入口复用 CheckinPlansSheet 组件；风险：人机验证需弹 WebView 验证码 |
| S-127 | Codex 切号：状态读取（本机当前登录账号/凭据存储模式/config.toml 网关接管检测）、目标配置目录、切换模式（仅切换凭证/切换并重启客户端）、同步推理速度偏好、切换为文件存储、同时切回官方登录模式、确认切号 | `accounts-codex-switch.tsx:39-288` | `GET /api/accounts/codex-switch/status`、`POST /api/accounts/{id}/codex-switch`（`accounts.rs:454,573-576,1824`） | 无 | P3 / M / 新 UI | 账号详情（Codex 账号）「切号」弹层；风险：写入的是网关机 `~/.codex`，需文案「网关所在机器」；重启客户端只对网关机有效 |
| S-128 | Codex 重置卡：徽标「重置卡 ×N」、弹层明细（可用/已使用/已过期、发放/到期/使用于、推荐优先、确认消耗、幂等回执提示）、使用最快到期重置卡 | `accounts-codex-reset-credits.tsx:60-353` | `GET /api/accounts/{id}/codex-reset-credits`、`POST /api/accounts/{id}/codex-reset-credits/consume`（`accounts.rs:567-570,614-617`） | 无 | P3 / S / 新 UI | 账号详情（Codex 账号）重置卡区块；风险：消耗不可撤销，需二次确认 |
| S-129 | 套餐通道切换（PlanChannelField）：ZCode 编码套餐（Coding Plan）/套餐池（Start Plan），无 jwt 警告；账号设置「使用套餐」分组 | `accounts-zcode-plan.tsx:151-165`；`accounts-settings-dialog.tsx:769` | `PATCH /api/accounts/{id}`（zcodePlan 字段） | 无（手机账号设置无套餐字段） | P3 / S / 新 UI | 并入 N-04 账号设置；风险：切错通道请求会失败，按桌面提示无 jwt 警告 |

### 2.15 G-17 账号导出/导入

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-130 | 账号导出：导出全部/按提供商组/单账号文件（JSON，含登录凭证），确认提示「含凭证请妥善保管」，结果 toast | `accounts-export.ts:6-50`；`accounts-shared.ts:367`；`web_shim.rs:1420,1469` | `GET /api/accounts/export`（下载 `agent2api-accounts.json`）；`POST /api/accounts/export-files` | 无导出；`CheckinAndAddSheets.tsx` 只有导入 | P1 / S / 新 UI | 设置/账号页「导出账号」：下载 JSON → Capacitor Filesystem 保存/分享；风险：凭证明文，提示与二次确认不可省 |
| S-131 | 账号导入合并与 cc-switch 导入：多选 .json → 合并解析（支持 multi）→ `POST /api/accounts/import`（merge 按 uid 匹配：命中更新/未命中追加），结果 ok/fail；cc-switch 扫描导入（`GET /api/import/cc-switch`） | `web_shim.rs:1725-1792`；`add-provider-import.tsx:1-…`；`accounts.rs:6-8,432` | `POST /api/accounts/import`；`GET /api/import/cc-switch` | 手机 AddAccountSheet 支持凭证粘贴/ZCode 导入/批量添加，但**没有**桌面导出格式的 `.json` 账号文件导入与 cc-switch 扫描导入 | P1 / S / 新 UI | 设置/账号页「导入账号」→ 文件选择器（Capacitor）→ 预览 → 合并；风险：重复账号匹配规则以服务端 merge 为准；cc-switch 路径是网关机 |

### 2.16 G-18 网关 Key（cc-switch）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-132 | CC Switch 导入弹窗：选择目标工具（app）、供应商名称、Endpoint（自动填当前地址可改）、密钥脱敏开关、模型选择（主模型/Sonnet/Opus/Haiku 档，仅列当前 Key 可用模型与路由组）、查看生成导入链接、复制链接、打开 CC Switch（需本机安装） | `keys\keys-cc-switch-modal.tsx:15-…`（`337`）；`keys-page.tsx:258,559,770-777` | 无服务端 API（本地拼 ccswitch:// 链接 + clipboard） | 无（手机 Key 列表无「导入到 CC Switch」入口） | P3 / S / 新 UI | Key 操作菜单加「导入到 CC Switch」弹层；可复制链接/分享，无法唤起 App 时提示；风险：链接含 Key（可脱敏），注意剪贴板泄露 |

### 2.17 G-19 对话（现有 ChatView：历史/模型/Key/流式/思考/复制）

| ID | 细项 | 桌面 file:line | 服务端 API | 手机现状 / 缺口 | P/S/依赖 | 建议形态 / 风险 |
|---|---|---|---|---|---|---|
| S-133 | 图片与 JSON 凭证附件：粘贴/拖入/选择图片（数量/大小限制）、JSON 文件（.json/.info，大小/空/二进制校验）、附件预览与移除、图片能力警告 | `assistant-attachments.ts:1-…`；`assistant-composer.tsx`（附件条/粘贴） | `POST /api/assistant/chat`（messages 多模态/文本）；图片压缩 `/api/image-compress`（可选） | 手机无附件入口 | P2 / M / 新 UI | 输入框「+」：选图/选 JSON（Capacitor FilePicker/Camera）；风险：图片大小/数量限制与服务端一致 |
| S-134 | 图片生成/编辑工具：参考图、提示词、尺寸/张数、调用 `image-generation` 工具、图片结果渲染与保存、任务查询 | `assistant-image-tools.ts`；`assistant-image-api.ts:1-…`；`assistant-images.ts`；`ui-shared/assistant-image-results.tsx`；`assistant-image-save.ts` | `POST /api/assistant/chat`（工具调用）；`/api/assistant/images/generations|edits`、`/api/assistant/images/files/{id}` | 无 | P2 / M / 新 UI | 工具调用结果卡片 + 图片保存到相册；风险：与 G-19 工具调用链路一起做 |
| S-135 | 工具调用与执行确认：工具调用卡片、执行状态（执行中/已取消/完成/失败）、变更前确认（列出计划表预览、确认执行/取消）、完全访问模式（改动直接执行）、自动执行标注、工具权限提示 | `assistant-messages.tsx:1-…`；`assistant-composer.tsx`（权限模式）；`assistant-tool-execution.ts` | `POST /api/assistant/chat`（工具调用/结果）；助手配置 `mode` | 手机 ChatView 无工具调用显示/无确认交互/无权限模式 | P2 / M / 新 UI | 工具调用卡片（折叠参数+结果）+ 确认条；风险：手机端「完全访问」风险高，默认「变更前确认」 |
| S-136 | 只读/写入工具集：读账号/余额/模型/报表/日志/工具；改模型启停/模型映射/账号操作（带计划确认）；工具依赖桌面桥读取（`wbApp`/`getModelManage`等） | `assistant-tools.ts:1-…`；`assistant-read-tools.ts`；`assistant-read-accounts.ts` 等 ui-shared；`assistant-account-tools.ts` | 服务端 `/api/assistant/chat` 工具执行依赖网关内部接口；`/api/client-tools/*`、`/api/model-access/*` 等 | 手机仅纯文本对话，无工具调用 | P2 / L / 新 UI+部分 API | 先只读工具后写入工具；风险：工具执行结果格式与桌面一致，写入类需确认与权限 |
| S-137 | 助手设置抽屉：默认模型（搜索）、思考等级（跟随模型/各档）、权限模式（完全访问/变更前确认）、工具勾选（全选/取消）；系统提示词开关与编辑（字数提示）；保存 toast | `assistant-settings-drawer.tsx:19-308`；`assistant-config-state.ts` | `GET/PUT /api/assistant/config`（手机已接） | 手机只能切模型（保存 config.model）与 Key，无思考等级/权限/工具/系统提示词设置 | P2 / S / 新 UI | 对话页右上「助手设置」底部弹层；风险：系统提示词属于高影响配置，保存需确认 |
| S-138 | 历史会话增强：按今天/昨天/近7天/更早分组、标题筛选搜索、删除单条、清空全部（不可恢复确认、提示将删 N 条及关联图片记录） | `assistant-shell.tsx:1-…`（分组/搜索/清空）；`assistant-page.tsx` | `GET/DELETE /api/assistant/sessions`、`DELETE /api/assistant/sessions/{id}` | 手机只有平铺列表+删除单条，无分组/搜索/清空全部 | P2 / S / 新 UI | 历史列表加搜索与清空；风险：清空全部需强确认 |
| S-139 | 工具结果回放（Replay）：历史消息中工具调用按已保存结果展示，不重新执行；未保存完成的提示 | `assistant-replay.ts:1-…`；`ui-shared/assistant-message-actions.tsx` | `GET /api/assistant/sessions/{id}`（messages 内含 tool 结果） | 无（手机历史只存 content/reasoning 文本） | P3 / S / 新 UI | 随 S-135 一起落；风险：低 |
| S-140 | 标题设置与自动标题：标题模型/标题提示词配置、保存；会话标题总结（`/api/assistant/sessions/{id}/title`）与失败提示 | `assistant-page.tsx`（titleModel/titlePrompt 保存）；`assistant-session-state.ts`；`assistant-shell.tsx`（标题设置） | `PUT /api/assistant/config`；`POST /api/assistant/sessions/{id}/title`（server 路由） | 手机用首条用户消息截断做标题，无标题设置/自动总结 | P3 / S / 新 UI | 助手设置内「标题设置」；风险：低 |
| S-141 | 模型选择器增强：模型搜索、刷新列表、可用性校验（不可用提示）、思考等级选择；API Key 选择（已有） | `assistant-composer.tsx`（模型/推理等级面板）；`assistant-page.tsx`；手机 `ChatView.tsx:567-600` 已有模型搜索与 Key 选择 | `GET /api/models/manage`（已有）；`/api/assistant/config` | 手机有模型搜索/Key 选择，但无思考等级选择、模型不可用提示 | P2 / S / 新 UI | 在模型 picker 增加推理档位；风险：低 |
| S-142 | 会话分叉（fork）：从某条消息分叉新会话（server 路由 `/api/assistant/sessions/{id}/fork`） | server 路由 `http.rs`（`/api/assistant/sessions/{id}/fork`）；桌面是否暴露待核（`assistant-shell.tsx`/`assistant-page.tsx` 未检索到 fork 文案） | `POST /api/assistant/sessions/{id}/fork` | 无 | P3 / S / 新 UI+API | 仅当桌面有入口时再立项；风险：低 |

---

## 3. 对既有 `docs/mobile-parity-plan.md` 的校正清单

| 原项 | 原描述 | 最新 main 事实 | 建议 |
|---|---|---|---|
| G-23 | 客户端识别 无 | **已实现**：`mobile/src/views/ClientIdentificationSheet.tsx:75`（GET/PUT `/api/client-identification` + POST `/preview`，`core/api-gateway.ts:44-48`），入口 `GatewaySection.tsx:89-95`，路由 `App.tsx:68-69` | 关闭 |
| G-21 | 网络访问限制 + captcha 设置 无 | 网络访问已做**只读**展示（`GatewaySection.tsx:63-88`，读写 `/api/system-info` 的 `deployment.host/uiHosted`）；因服务端无写端点（`api-gateway.ts:11-15` 注释），只读即终态。**captcha 设置未做**（桌面 `settings-captcha.tsx:207-229` 经桥映射 `GET/PUT /api/captcha`） | 拆为：网络访问=已完成（只读）；captcha 设置=保留 P2/S |
| G-24 | 版本信息页 无 | 手机已调用 `/api/system-info`，但只用 `deployment`/`security.adminRegistered`（`api-gateway.ts:24-38`），未做版本信息页 | 改为「部分：补完整 system-info 页（版本/运行环境/复制）」 |
| G-17 | 账号导出/导入 无 | 导入侧已有 zcode-switch / 凭证粘贴 / 批量解析（`CheckinAndAddSheets.tsx:418-530,828`），缺 `GET /api/accounts/export`、`POST /api/accounts/export-files`、`POST /api/accounts/import`、`GET /api/import/cc-switch` | 细化见 S-130、S-131 |
| G-16 | 用量折叠窗口、warmup、zcode、codex 无 | 手机账号详情已实现并发/RPM、自动余额查询、自定义请求头/体（`AccountSheets.tsx:498-871`）；G-16 缺项拆为 S-122..S-129 | 更新描述与范围 |
| G-10 | collectors/bun/gallery/pack admin | 手机已有 ProviderPluginsSection（50KB 提供商插件+Magpie 脚本）、PluginStoreView（50KB）、PluginsSourcesSheet、plugins-file-install、plugin-settings；缺口收敛为 local-collectors、Bun 运行时、pack 专属面板、插件设置写能力（N-16）与细项 S-85..S-97 | 更新现状描述 |
| G-09 | 「需先确认 tasks-panel 与 task-jobs 边界」 | 已确认：独立 maintenance 子系统（6 类维护项 + 记录 + 设置 + 预热配置），HTTP API `/api/maintenance*` 全部存在（`web_shim.rs:2428-2433` + `http.rs` 路由）；手机无实现 | 按 S-77..S-84 直接立项，删去「边界待确认」 |
| G-14 | 画布可视化不做；special panels 列入 | special panels 已确认可纯 HTTP：`/api/models/compact-routes`、`/api/models/title-routes`、`/api/vision-compatibility`，应作为独立细项 S-116..S-118 验收 | 补充细项 |

另：计划里「G-22 数据保留/备份/云同步」「G-20 提示词规则」仍成立，且服务端 API 均为 HTTP：
- 提示词规则：`GET/PUT /api/prompt/rules`、`POST /api/prompt/rules/preview`、`GET/PUT /api/prompt`（`http.rs`；桌面 `settings-prompt-api.ts:10-28` 经桥映射）。
- 备份/云同步：`GET /api/backup/export`、`POST /api/backup/import`、`GET /api/backup/progress`、`GET/POST /api/backup/download|upload`；`GET/PUT /api/cloud-sync`、`POST /api/cloud-sync/test|upload|download`、`GET /api/cloud-sync/remote`、`POST /api/cloud-sync/import-key`。
- 手机已有「数据库空间压缩」（`SettingsView.tsx:976-994`；`api-extras.ts:507`）对应 `POST /api/stats/requests/compact`（属 G-06 S-62 可复用）。

---

## 4. 服务端 API 缺口对照（server 路由表 vs 手机引用）

> 来源：`desktop-tauri/src-tauri/server/src/server/http.rs` 路由注册 + `mobile/src/**` 的 `/api/` 字面量扫描（2026-12-16 快照）。

| 领域 | 服务端可用（手机未接） | 说明 |
|---|---|---|
| 报表 | `GET /api/stats/credits` | G-01 / S-01 |
| 账号 | `GET/PUT /api/accounts/provider-groups`、`GET/PUT /api/accounts/sorting`、`POST /api/accounts/reorder`、`POST /api/accounts/batch`、`POST /api/accounts/retired/remove`、`POST /api/accounts/{id}/reveal-credentials`、`GET /api/accounts/export`、`POST /api/accounts/export-files`、`POST /api/accounts/import`、`GET /api/import/cc-switch`、`GET/POST /api/accounts/{id}/codex-switch|codex-reset-credits(+consume)`、`POST /api/accounts/{id}/zcode-claim(+preview/captcha-config)` | N-01..N-08、G-17、S-122..S-129 |
| 账号预热/维护 | `GET /api/maintenance`、`GET /api/maintenance/records/{id}`、`POST /api/maintenance/run/{id}`（+重试子路径）、`GET/POST /api/maintenance/warmup/config`、`POST /api/maintenance/warmup/manual` | G-09、S-79、S-80 |
| 路由 | `GET /api/routing/workspace`、`/profile`、`/groups`（GET/PUT）、`/preview`、`/replays`、`/trace`、`/trace/request`、`/flow`、`/queue`、`/errors`、`/parallel`、`/sticky(+clear)` | G-13、G-14、S-109..S-121（手机已接 queue/errors/parallel/sticky/routing 配置） |
| 特殊路由 | `GET/PUT /api/models/compact-routes`、`GET/PUT /api/models/title-routes`、`GET/PUT /api/vision-compatibility` | S-116..S-118 |
| 模型 | `GET/PUT /api/models/capabilities`、`POST /api/models/custom`、`POST /api/models/custom/remove`、`/api/models/fingerprint/challenges|analyze|refresh|status`、`GET /api/models/test/images/{id}`、`/api/models/metadata/refresh`、`GET /api/model-access/keys|models` | G-11、G-12、N-09..N-11 |
| 工具 | `/api/tools/servers(+{id})`、`/api/tools/providers(+{p},key,test)`、`/api/tools/provider-selection`、`/api/tools/vision/config(+test)`、`/api/tools/image-generation/config|jobs|files/{id}`、`/api/tools/custom-mcps(+{id})`、`/api/tools/custom-skills(+inspect,{id},package)`、`/api/tools/install-info|install-targets|install-mcp|install-skill|uninstall-*`、`/api/tools/api-keys` | G-03、S-25..S-37 |
| 代理 | `GET/POST/PUT /api/proxies`、`/api/proxies/pool/update|enable|remove|test|sync-clash`、`/api/proxies/settings`、`/api/proxies/system`、`/api/proxies/test`、`/api/client-proxies/pool` | G-04、S-38..S-45、N-07 |
| 文档 | `GET /api/docs`、`POST /api/docs/refresh`、`GET /api/plugins?scope=docs` | G-05、N-15 |
| 请求日志 | `GET /api/stats/requests/raw`、`POST /api/stats/requests/terminate`、`GET /api/stats/requests/clear-preview`、`POST /api/stats/requests/compact`、`DELETE /api/stats/requests`（带筛选） | G-06、N-13、S-59、S-61、S-62 |
| 日志 | `GET /api/logs/download`、`GET /api/logs/stats`、`DELETE /api/logs`（带筛选） | G-07、N-14 |
| 任务插件 | `POST /api/task-plugins/install-store`、`/import`（手机已接）、`/parse`、`/preview`、`/permissions`、`GET /api/task-plugins/{id}/export`、`PATCH/DELETE /api/task-plugins/{id}`、`POST /api/task-jobs/validate-cron` | G-08、S-69..S-76 |
| 插件 | `GET /api/plugins/startup`、`/permissions`、`POST /api/plugins/reload`、`/api/plugins/third-party/prepare|confirm`、`/api/local-collectors(+enable,install-store,uninstall)`、`/api/client-collectors*`、`/api/plugins/scripts/runtime(+test)|check|prompts|install|change`、`GET/PUT /api/plugins/settings`、`/api/plugins/capacity`、`GET/PUT /api/update/proxy`、`/api/plugins/desktop-launch/*`、`/api/plugins/desktop-import/chatglm/*` | G-10、N-16、S-85..S-97 |
| 对话 | `POST /api/assistant/images/generations|edits`、`GET /api/assistant/images/files/{id}`、`GET /api/assistant/sessions/{id}/fork`、`POST /api/assistant/sessions/{id}/title` | G-19、S-133..S-142 |
| 提示词/设置 | `GET/PUT /api/prompt/rules`、`POST /api/prompt/rules/preview`、`GET/PUT /api/prompt`、`GET/PUT /api/captcha`、`/api/backup/*`、`/api/cloud-sync/*`、`/api/client-identification`（手机已接） | G-20..G-24 校正 |

---

## 5. 分期建议（在计划四期基础上）

### P1（新增/并入）
- N-02 账号批量操作（M）
- N-03 账号凭证查看与凭证/套餐编辑（M）
- 原 G-06 请求日志增强（并入 S-51、S-52、S-55、S-56、S-59、S-61）
- 原 G-15 账号 limiter（与 N-02 批量限制器联动）
- 原 G-13 路由回放/执行追踪
- 原 G-17 账号导出/导入（细化 S-130、S-131）
- 原 G-22 设置-数据备份/还原/云同步/保留

### P2（新增/并入）
- N-01 账号分组与排序、N-04 账号设置剩余字段、N-07 出站代理表单增强、N-08 添加账号初始设置/cc-switch、N-09 获取模型目录、N-10 提供商栏/自定义提供商、N-11 模型测试增强、N-12 Key 模型范围、N-13 中止在途请求、N-16 插件设置写能力
- 原 G-01 报表细项 S-01..S-12（重点 S-01/S-02/S-03/S-04/S-07/S-09）
- 原 G-02 细项 S-13..S-24
- 原 G-03 细项 S-25..S-37
- 原 G-04 细项 S-38..S-45
- 原 G-10 细项 S-85/S-88/S-90/S-93/S-94
- 原 G-11 细项 S-98..S-105
- 原 G-14 细项 S-109..S-120
- 原 G-19 细项 S-133..S-137、S-141
- 原 G-20/G-21(captcha)

### P3（新增/并入）
- N-05、N-06、N-14、N-15、N-17
- 原 G-05、G-07、G-08、G-09、G-12、G-16、G-18、G-24 细项
- 原 G-11 S-102/S-103 等

---

## 6. 审计局限

- 静态审计，未启动桌面端/手机端实测（NOT RUN）；计数与字段名依据源码字面量，个别运行期拼接的 API 路径（如 server `/{*rest}` 通配分支）需在实现前以实际请求复核。
- 行号基于本次 main 快照（`_parity_src/Aggregate-api-main`，2026-12-16）；上游后续提交可能造成行号漂移。
- 手机端部分功能仅按关键字检索判断（例如 `ProviderPluginsSection` 是否已覆盖第三方插件安装、直接安装插件源），已在相应条目标注「需核对」。
- 未审计桌面「设置」页其余子页（计划 G-20..G-25 已有），仅在 §3 做了校正。
