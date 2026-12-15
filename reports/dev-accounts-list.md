# 账号列表视图 / 未显示账号抽屉 / 账号详情提供商向功能（N-05 + N-06 + G-16）

- 分支：`feat/mobile-accounts-list`（基于 `main` `77c4df47`；开工时 main 为 `5abec9af`，期间 P1 wave 2a/2b 合入 main，已合并最新 main 后重建产物与测试）
- 范围：仅改动 `desktop-tauri/mobile/src/**`、`desktop-tauri/mobile/test/**`、`desktop-tauri/i18n/**`、`desktop-tauri/ui/**` 产物与本报告；未改动 Rust、`ui-islands`、`ui-shared`（只读复用 `ui-shared/plugin-hidden.ts`、`plugin-startup.ts`、`usage-readings.ts`、`credit-expiry.ts`、`zcode-plans.ts`、`checkin.ts` 的纯逻辑/类型）。

## 1. 功能对照

### N-05 账号列表视图能力
- **实时连接数**：轮询 `GET /api/accounts/connections`（4s，`showConnections` 关闭即停），卡片显示「连接 N」；0 不显示（与桌面 `ConnectionsCell` 同口径）。
- **今日消耗**：读取 `GET /api/accounts/usage/snapshot` 的 `dailyBurn/dailyBurnRev`，卡片显示「今日消耗 -X 单位 / 0 / 采样中」；点击打开今日消耗明细（采样记录、首查→当前余额、入账剔除、重置导致略偏低提示）。
- **列设置（移动端裁剪）**：`显示设置` 抽屉提供「显示连接数 / 显示今日消耗 / 紧凑视图」三个开关，替代桌面列显隐与列宽（卡片列表无列宽概念，紧凑视图调节信息密度）；偏好持久化到 `localStorage`。
- **分页大小**：50 / 100 / 全部；「全部」按 200/批自动连续分页拉完，并保留偏好。
- **分组折叠**：点击分组标题折叠/展开（状态持久化），设置抽屉提供「折叠全部分组 / 展开全部分组」。
- **排序**：`排序` 模式获取全部可见队列（`GET /api/accounts`），卡片「上移 / 下移」做组内邻位交换，构造完整可见队列调用 `POST /api/accounts/reorder`（与桌面 `reorder_accounts` 校验一致，筛选/分页/折叠下也提交合法排列）。
- 纯逻辑：`mobile/src/core/accounts-view.ts` + `test/accounts-view.test.mjs`。

### N-06 未显示账号抽屉与下线账号移除
- 账号页工具条「未显示账号 N」、空态按钮与列表底部提示行；数据来自 `GET /api/accounts` / `/api/session` 的 `hiddenAccounts`。
- 抽屉打开时拉取 `GET /api/plugins/startup` 并以桌面 `hiddenWithStartup` 同口径重算原因（待就绪 / 未安装 / 已停用 / 加载异常 / 已改用 API 模板），每 5s 自动刷新且支持手动「刷新状态」。
- 按原因筛选（全部 / 待就绪 / 未安装 / 已停用 / 加载异常）与计数、显示保留账号数、原因说明、底部说明。
- 已下线（`replaced_by_template`）组提供「使用 API 模板」（打开添加账号抽屉的 API 模板页签）与「移除」（二次确认 → `POST /api/accounts/retired/remove`，删除后刷新列表与隐藏摘要）；其余组提供跳转插件页（打开插件商店）。
- 复用 `ui-shared/plugin-hidden.ts` 文案/筛选逻辑，新增 `mobile/src/core/accounts-hidden.ts` + `test/accounts-hidden.test.mjs`。

### G-16 账号详情提供商向功能（S-122..S-129）
- **S-122 用量窗口与折叠**：账号详情「额度与余额」卡新增：最快恢复摘要（倒计时 + 预计恢复时刻 + 多窗口恢复时间不同提示）、逐窗口读数（剩余%、进度条、倒计时、满额提示、到期、受模型配额限制）、同名多笔附加读数折叠（「临时积分 · N 笔 · 最早 MM-DD 到期」）、主读数超过 4 条折叠提示、「查看全部窗口」全览板（分组窗口 + 受限模型列表）。纯逻辑在 `account-insights.ts`（`usageWindowsOf` / `pickTopResetSummary` / `splitUsageRows` / `earliestExpiryOf` / `grantTimelineOf` 等）。
- **S-123 余额详情 / 积分明细 / 今日消耗**：详情卡新增「余额详情 / 积分明细」入口；列表今日消耗芯片点击同样打开明细：今日消耗采样记录、余额摘要与上次成功查询时间、7 天内到期摘要、积分包 / 流水 / 快照行、按日期归档、已用完或过期折叠栏。
- **S-124 手动预热**：账号页工具条「预热」入口 → 抽屉读取 `GET /api/maintenance/warmup/config`，选择配额组与模型、预热提示词、仅预热满额（100%）未计时窗口、判定依据（每周 / 5 小时 / 任一），开始调用 `POST /api/maintenance/warmup/manual`（复用 N-02 的 `resolveWarmupOptions` / `buildWarmupPayload`）。
- **S-125 预热状态横幅**：账号页顶部横幅显示进行中进度与完成统计（成功 / 跳过 / 失败 / 总计），轮询 `GET /api/maintenance/records/{id}`，完成后自动 `store.refresh(true)` 刷新余额；「查看记录」打开记录详情（失败项、来源、时间），「关闭」可收起。
- **S-126 ZCode 套餐明细**：ZCode（`zcode` / `zcode-intl` 或 `canClaim`）账号详情显示「ZCode 套餐」卡，入口直接复用 `CheckinPlansSheet`（活动套餐、领取含验证码、名下套餐、查询余额、人机验证通道）。
- **S-127 Codex 切号**：`codex-subscription` 账号详情「Codex 客户端」卡提供「切号」（凭证不完整 / 需重登时禁用并说明原因）；抽屉读取 `GET /api/accounts/codex-switch/status`（当前登录、凭据存储模式、config.toml 网关接管/keyring 警告、目标目录可指定并「检测」），选择切换模式、同步推理速度偏好、切换为文件存储、同时切回官方登录模式，确认调用 `POST /api/accounts/{id}/codex-switch`；文案明确写入的是网关所在机器配置目录、重启仅对网关机器生效。
- **S-128 Codex 重置卡**：详情卡显示「重置卡 ×N」徽标与最快到期倒计时，抽屉读取 `GET /api/accounts/{id}/codex-reset-credits`（可用/已使用/已过期、发放/到期/使用于、推荐优先、幂等回执警告），二次确认后调用 `POST /api/accounts/{id}/codex-reset-credits/consume`（`creditId` + `confirm: true`），成功后刷新额度。
- **S-129 套餐通道切换**：已由现有 `MobileAccountCredentials.tsx` 的「使用套餐」分段（Coding Plan / Start Plan，含无 jwt 警告）覆盖，本轮核对无缺口。
- 纯逻辑：`mobile/src/core/account-insights.ts` + `test/account-insights.test.mjs`；预热横幅状态：`mobile/src/core/accounts-warmup.ts`。

## 2. 改动清单
- 新增 mobile 源码：`core/accounts-view.ts`、`core/accounts-hidden.ts`、`core/account-insights.ts`、`core/accounts-warmup.ts`、`views/AccountsHiddenSheet.tsx`、`views/AccountsWarmupSheet.tsx`、`views/AccountUsageSheets.tsx`、`views/AccountCodexSheets.tsx`
- 修改 mobile 源码：`core/api.ts`（追加连接数 / reorder / retired-remove / plugins-startup / Codex status+switch / reset-credits 接口与类型，扩展 SessionPayload、UsageSnapshot）、`core/store.ts` + `App.tsx` + `CheckinAndAddSheets.tsx`（`add-account` 支持 `initialTab`，供「使用 API 模板」直达 API 模板页签）、`views/AccountsView.tsx`、`views/AccountSheets.tsx`
- 新增单测：`test/accounts-view.test.mjs`、`test/accounts-hidden.test.mjs`、`test/account-insights.test.mjs`
- i18n：`desktop-tauri/i18n/scan.mjs` 登记 8 个新 mobile 文件（accounts 域）；`i18n-src/{en,ja,ko,pt-BR}/accounts.json` 新增 144 个键的完整译文（占位符逐一校验）
- 产物：`ui/m/mobile.js`、`ui/m/mobile.css`、`ui/sw.js`、`ui/i18n/{en,ja,ko,pt-BR,zh-Hant}/accounts.js`、`ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`
- main wave 2 联动：`mobile.css` 因合并最新 main 的样式变化一并重建入库；本轮无新增 CSS 规则（新界面复用既有 `fc-*` 类 + 内联样式）。

## 3. 验收证据（WSL Node v24.22.3，源码与 CI 同锁文件依赖）
- `npx tsc --noEmit`：退出码 0，无输出。
- `vite build` 连续两轮：逐字节一致（`BUILD_DETERMINISTIC`）
  - `mobile.js` sha256 `5d401bdc231199a90fab42b40d5467ef545fbad938426d188b93ef09b84c170a`
  - `mobile.css` sha256 `d5d4e98452b52348d2c2d12c2c546fdfb5d9410d23f588172c22a751590c2628`
  - `sw.js` sha256 `ac55570438340e60ebd708ae8ec0b1b40cea65abb2e4dca91af8b83f4ff56b46`
- `node --test "test/*.test.mjs"`：273 tests / 273 pass / 0 fail（含本轮新增 20 条；合并 main 后包含 wave 2 新增测试）。
- `node scripts/i18n-check.mjs --max-missing 0`：缺译总数 0，退出码 0。
- `node desktop-tauri/i18n/build.mjs`：15 个产物文件，zh-Hant 生成正常。

## 4. 说明与边界
- 移动端为卡片列表，桌面的列顺序 / 列宽 / 对齐不适用，按审计建议裁剪为「连接数 / 今日消耗」显示开关 + 紧凑视图；排序按审计建议实现为「上移 / 下移」而非触摸拖拽。
- 预热横幅「查看记录」打开当前运行记录详情并提供「前往定时任务」入口；独立的自动维护记录页属 G-09，不在本轮范围。
- 未连接真实网关实测（`NOT RUN`）：所有新接口路径、请求体与响应字段均按服务端源码核对（`accounts.rs` / `account_store/hidden_accounts.rs` / `codex_subscription/{switch_account,reset_credits,usage}.rs` / `accounts_usage_snapshot.rs` / `accounts_list.rs` / `zcode_claim.rs` / `plugin_host/hidden_accounts`），界面行为以单测与类型检查验证。
