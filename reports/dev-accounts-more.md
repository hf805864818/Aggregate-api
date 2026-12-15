# 手机端账号管理增强（N-01 / N-04 / N-07 / N-08）交付报告

- 分支：`feat/mobile-accounts-more`（基 `main` @ `77c4df47f2dd0a48d508e755f3321a9b05595f7c`；任务下发时 main 为 `5abec9af`，期间已合入 P1 wave 2a/2b 4 个提交，本分支已基于最新 main 合并：保留 G-15 限制器 / G-17 导出导入与 cc-switch / G-06 N-13 / G-12 / G-13 改动，并在其上叠加本任务实现）
- 范围：仅改动 `desktop-tauri/mobile/**`、`desktop-tauri/i18n/i18n-src/**`、构建产物 `desktop-tauri/ui/**` 与本报告；未改动 Rust / ui-islands / ui-shared（仅只读复用 `ui-shared/custom-provider-payload`）。
- 验收状态：`tsc --noEmit` 通过；`node --test` 274/274 通过（含 main 既有测试与本次新增 21 条）；`vite build` 两轮产物 SHA-256 完全一致；`i18n-check --max-missing 0` 通过（缺译 0）。

## 实现明细

### N-01 账号 · 自定义提供商分组与排序

- 新增 `mobile/src/core/accounts-groups.ts`（纯逻辑）：
  - 分组归一/校验：最多 64 组、名称 trim 后 1–48 字且大小写不敏感唯一、6 种色标（blue/emerald/amber/violet/rose/slate）、孤立分组映射自动清理（对齐服务端 `config/provider_groups.rs`）。
  - 排序规则：`credit` / `balance` / `added` 三规则 + 方向 + 优先级上下移；默认规则（积分到期在服务端声明支持时开启、余额关、添加时间关），支持「恢复默认」传 `rules: null`。
  - 提供商顺序：按 `sorting.providerOrder` 排列；整队重排按「提供商顺序 → 组内 priority 升序」展开全部账号，生成 `POST /api/accounts/reorder` 的 `{ queue }`。
  - 列表分组/折叠纯函数。
- API（`mobile/src/core/api.ts`）：`GET/PUT /api/accounts/provider-groups`、`GET/PUT /api/accounts/sorting`、`POST /api/accounts/reorder`。
- UI：
  - `mobile/src/views/accounts-groups.tsx`：`AccountsGroupsSheet`（自定义分组增删改名/色标/提供商归属选择/提供商上下移/保存）与 `AccountsGroupSettingsSheet`（账号统计、消耗顺序三规则开关/方向/优先级上下移、恢复默认、改动即时生效、未支持项置灰提示、共享路由语义文案）。
  - `AccountsView.tsx`：顶部「分组与排序」入口；自定义分组筛选 chips（全部/各组/未分组）；每个提供商分组头显示所属分组色点/名称、数量、分组设置入口、折叠/展开（折叠状态持久化到 `localStorage` `agent2api.mobile.accounts.collapsed`）；提供商段落按 `sorting.providerOrder` 排序。
  - `store.ts` / `App.tsx`：新增 `accounts-groups`、`accounts-group-settings` 抽屉。

### N-04 账号 · 账号设置其余字段

- `AccountSheets.tsx` 新增「转发行为」卡片：
  - 失败后允许换号（`allowRouteSkip`，仅真实改动才提交）。
  - Codex 推理速度档位（仅 `codex-subscription` 显示：跟随默认/标准/快速/超高速，提交 `codexServiceTier`，空串表示跟随默认）。
  - 请求标识 User-Agent（按服务端 `userAgentOverridable` 判定可编辑；支持从 `/api/client-identification` 内置客户端预取 UA 预置；留空 = 清除覆盖；不可编辑的提供商给出固定标识说明）。
- 「自动余额查询」卡片补齐「整轮查询时限（秒）」（15–180）与「失败重试次数」（0–10），与既有间隔/调度模式一起经 `readUsageDraft` / `readUsageChanges` 校验，仅改动时提交 `usageQuery`。
- 自定义提供商账号新增「连接设置（提供商共享）」：默认协议 + Base URL 编辑、显示「共用 N 个账号」、保存前 `confirm` 确认影响范围，提交 `POST /api/custom-providers/update`（patch 语义，只带 protocol/baseUrl）。

### N-07 账号 · 出站代理表单增强

- 新增 `mobile/src/core/accounts-proxy.ts`（纯逻辑）与 `mobile/src/views/accounts-proxy-form.tsx`（UI）：
  - 代理模式：系统代理 / 直连 / 已保存的代理（代理池 Picker）/ 轮询（换 IP）/ EasyClash / 自定义（HTTP/SOCKS5、主机、端口、用户名、密码、非直连代理）。
  - 轮询：全部代理节点（推荐）或指定节点多选；按桌面同口径仅对 OpenCode Zen 免费档或已有 rotate 配置开放。
  - EasyClash：读取 `/api/proxies/pool` 的 `clash` 快照选择出口，展示可用性/错误/配置目录。
  - 自定义模式支持「填入系统代理」（`GET /api/proxies/system`）。
  - 「测试出口」：自定义/系统/直连/EasyClash 走 `POST /api/proxies/test`；已保存代理走 `POST /api/proxies/pool/test`；轮询逐条测试（最多 8 条，显示 ok/total、未测数量、失败明细）；结果展示状态/IP/耗时。
  - 账号详情代理触发器显示当前代理摘要与 `proxy.error` 提示，保存后刷新账号。

### N-08 账号 · 添加账号初始设置 + cc-switch 导入 + 自定义提供商高级配置

- 初始设置面板 `mobile/src/views/accounts-add-settings.tsx` + 纯逻辑 `mobile/src/core/accounts-settings.ts`：
  - 折叠卡片「高级设置（可选）」四分区：转发行为（启用/失败换号/并发/RPM/超速等待/User-Agent）、查询设置（自动查询/间隔与单位/调度模式/整轮时限/重试/查询凭证）、限制器、网络（代理表单）。
  - 接入两处：插件登录 `AddAccountSheet`（`CheckinAndAddSheets.tsx`，设置随 `POST /api/accounts` 初始设置字段一并提交）与 `AddCustomProviderForm.tsx`（新建提供商 / 添加到已建 API 均提交初始设置与代理）。
  - 查询凭证：按预设模板 `balanceScheme` 渲染 `balanceSpecOf` 声明的字段（new_api/sensenova/zhipu）并提交 `balanceQuery`。
  - **限制器说明**：合并最新 main 后，初始设置面板直接复用 main 的 G-15 限制器组件 `LimiterSection`（`AccountLimiter.tsx`）与 `LimiterGroup` 字段结构，支持额度来源/模型范围/指标/比较符/阈值/窗口/与或组合/动作；所选规则以 `limiterGroups` 随创建请求提交（服务端 `validate_initial_settings_patch` / `apply_initial_account_settings` 校验落库）。不再需要「等 G-15」降级。
- cc-switch 导入 `mobile/src/views/accounts-cc-switch.tsx`：`AddAccountSheet` 新增「导入」页；`GET /api/import/cc-switch` 扫描网关所在机 cc-switch 数据库；默认全选可导入项、逐条 `POST /api/custom-providers` 创建并 `POST /api/custom-providers/models` 登记初始模型与 `[1M]` 映射；失败项就地标注可重试；不可用/不可导入显示服务端原因；UI 明示数据位于网关所在电脑（`~/.cc-switch/cc-switch.db`）。与 main 既有「设置 → 应用更新与数据安全 → 账号导出/导入」里的 cc-switch 分段并存、互不改动。
- 自定义提供商高级配置（`AddCustomProviderForm.tsx` + `mobile/src/core/custom-provider-advanced.ts`）：
  - Base URL 完整请求地址实时预览（按协议拼接，含预设 `urlSuffix`）。
  - 识别末尾误贴的具体接口路径并提示「去除末尾路径」一键清理。
  - 创建时「高级请求配置」折叠区：自定义请求头（增删行，复用 `parseHeaderRows`）与自定义请求体 JSON + 缺省补充/强制覆盖（复用 `parseExtraBodyDraft`），仅非空时提交 `headers` / `extraBody` / `extraBodyMode`。

## i18n

- 本次改动引入 85 个中文源键：其中 4 个 main 已有译文，其余 81 个补齐 `en` / `ja` / `ko` / `pt-BR` 的 `accounts.json`（同一域、同键集；zh-Hant 由 `build.mjs` 生成）。
- 重新运行 `desktop-tauri/i18n/build.mjs`，更新 `ui/i18n/combined/*.js` 与 `ui/i18n/<locale>/accounts.js`。

## 验证记录

在 `acc-more/repo`（源码快照 + 按 `package-lock.json` 精确版本安装依赖：vite 7.3.7 / react 19.3.1 / typescript 5.9.3 / tailwindcss 4.3.3）执行：

| 检查 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `tsc --noEmit` | exit 0 |
| 单测 | `node --test "test/*.test.mjs"` | 274 tests / 274 pass / 0 fail（新增 4 个测试文件共 21 条：accounts-groups、accounts-settings、accounts-proxy、custom-provider-advanced；其余为 main 既有/合并带入测试） |
| 手机端构建 ×2 | `vite build` 连续两轮 | 两轮一致：`mobile.js` SHA-256 `D05020AB41E6F0662FD00E3D8EE5C9D3AB1E01830FF21AAFFB2E1B5F2FD5624E`；`mobile.css` `D5D4E98452B52348D2C2D12C2C546FDFB5D9410D23F588172C22A751590C2628`；`sw.js` `6172EF0420E5DC8E5856BE9F8F1F9B231209C92C0CE53BE70AA928105FF00407` |
| i18n 构建 | `node desktop-tauri/i18n/build.mjs` | exit 0（23 域 × 5 语言，共 15 个产物） |
| i18n 门禁 | `node scripts/i18n-check.mjs --max-missing 0` | exit 0，缺译总数 0 |

> 说明：合并最新 main 后 `mobile.css` 随 main 的 `requests.css` 等变化重新构建入库；`i18n-src` 新增 81 个仍缺的键到 `accounts.json`（其余 4 个键 main 已有译文），zh-Hant 由构建生成。

## 变更文件

- 新增源码：`mobile/src/core/{accounts-groups,accounts-settings,accounts-proxy,custom-provider-advanced}.ts`；`mobile/src/views/{accounts-groups,accounts-proxy-form,accounts-add-settings,accounts-cc-switch}.tsx`
- 修改源码：`mobile/src/{App.tsx,core/api.ts,core/store.ts,views/AccountsView.tsx,views/AccountSheets.tsx,views/AddCustomProviderForm.tsx,views/CheckinAndAddSheets.tsx}`
- 新增测试：`mobile/test/{accounts-groups,accounts-settings,accounts-proxy,custom-provider-advanced}.test.mjs`
- 词典：`i18n/i18n-src/{en,ja,ko,pt-BR}/accounts.json`
- 产物：`ui/m/mobile.js`、`ui/sw.js`、`ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`、`ui/i18n/{en,ja,ko,pt-BR,zh-Hant}/accounts.js`
- 报告：`reports/dev-accounts-more.md`
