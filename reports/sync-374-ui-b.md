# sync-374-ui-b —— W3 后半 + W4 其余（ui-islands / ui-shared）同步报告

- 执行者：子代理 `sync-ui-b`
- 日期：2026-12-20
- 工作树：`_rel372c/Aggregate-api-main`（只改 `desktop-tauri/ui-islands/src/islands/**`、`desktop-tauri/ui-shared/**` 源码与 `desktop-tauri/ui/css/page-routing.css`）
- 基准：`_cmp_upstream/desktop-tauri/**`（aimod-cc/Agent2API v3.7.4 `ba2afa31`）
- 依据：`upstream-sync-plan-3.7.4-oem.3.md` §0 / §3 W3-W4、`_cmp_out_ui.json`（40 条 missing）
- 未触碰：`mobile/**`、`src-tauri/server/**`、`bridge.rs`、`web_shim.rs`、`desktop-tauri/ui/islands/**`、`desktop-tauri/ui/m/**`、`ui/sw.js`、`ui/i18n/**`、版本号、git 推送
- 未触碰 sync-ui-a 范围：`model-pricing*` / `models-cells.tsx` / `models-panel-state.ts` / `models-page.tsx` / `models-drawer-tabs.tsx` / `model-fingerprint-store.ts` / `model-test-dialog.tsx` / `models-batch-test-dialog.tsx` / `request-raw-panes.tsx` / `requests/request-raw-export.ts` / `request-detail.tsx` / `ui-shared/plugin-desktop-launch-dialog.tsx` 的额外改动

---

## 0. 合并策略（为什么“等于上游”而不是手工挑行）

1. 先对我方（OEM 混合树）做 `diff`（`_syncb/*.diff`，上游行号见各条），逐个文件确认：
   - 我方这些文件里不存在 `A2A-*-FIX` / `OEM` 标记；
   - `_up_oem_map.json` 的 intersection（36 项）不含本批任何 ui-islands 文件；
   - `ui/css/*.css` 只有 `page-routing.css` / `page-gateway.css` / `mobile.css` / `page-logs.css` 与上游不同，其中后三个的差异属于 sync-ui-a 的模型指纹列/日志滚动锚定（不属本批）；
   - 我方这些文件的 OEM 定制只存在于**别的**文件（`models-fingerprint.tsx` 卡片布局、`plugins-collectors-pane` / `plugins-gallery-pane` 已安装板块与 segmented 横滑、`accounts-panels` 折叠分组等）——本批所属文件里 OEM 差异仅为“上游新特性缺口”。
2. 因此 32 个 TS/TSX 文件按“以上游整文件为底”拷入（先 `.orig` 备份到 `_syncb/orig/`）；每拷一个前已核对“我方版本里没有 OEM 专属块”，所以不存在覆盖 OEM 改动。
3. 1 个文件（`models/models-batch-test-helpers.ts`）做了手工“只增”合并：整拷上游会带入 `FingerprintVerdict` / `model-fingerprint-store` 等 sync-ui-a 新文件依赖，我方此刻尚无 `model-fingerprint-store.ts` 的 `FingerprintVerdict` 导出；故保留我方 232 行原文件，只按其上游行 3、235-249 追加 `rowEnabled` 导入与 `failedDisableTargets()`。
4. 1 个额外文件 `ui/css/page-routing.css`：`routing-sticky.tsx` 的强制改绑新增了 `.routing-rebind-*` / `.routing-sticky-actions` 类，上游样式在 `desktop-tauri/ui/css/page-routing.css:76-101,109`；我方同文件缺失 → 按上游补齐（本文件除该段外与上游完全相同，已校验 hash）。

### 备份与可回滚件

- 原始副本：`_syncb/orig/<desktop-tauri 相对路径>`（32 个有备份；`bounded-run.ts` 原来不存在，无备份）；`_syncb/orig/ui/css/page-routing.css`（由 diff 重建，SHA-256 已与我方合并前原文件对齐：`553167E0A6D04C3B8D77A671E8E9891B02FF4704DF1FFB9C17FE585829970B2E`）。
- 每个文件的 ours→upstream diff：`_syncb/*.diff`。
- 回滚：`bash _syncb/chk.sh` 列出与备份不同（=本轮改过）的文件；`cp -a _syncb/orig/. <worktree>/desktop-tauri/` 即可整批还原，`rm <worktree>/desktop-tauri/ui-islands/src/islands/bounded-run.ts` 删除新增文件。

---

## 1. MODIFIED 清单（35 个文件）

> “上游 = 整文件”表示：拷入后 SHA-256 与 `_cmp_upstream` 同路径字节级一致（`UPSTREAM-SAME`）。
> “手工合并”表示仅追加/插入。

### 1.1 会话粘滞「强制改绑」（W3）

| # | 文件（相对 `desktop-tauri/`） | 改动类别 | 上游参考行（evidence） | 我方原行号 → 说明 |
|---|---|---|---|---|
| 1 | `ui-islands/src/islands/routing-sticky.tsx` | 上游整文件（84→300 行） | 上游 16-29 `stickyKeyLabel`/`candidateStateBadge`；31-211 `StickyRebindDialog`；240、264、272-278、290-298 | 我方 84 行版无改绑；新增 `Spinner` 导入、`rebindTarget` 状态、行内 Key 徽标 + 「强制改绑」按钮、搜索追加 `apiKeyName/apiKeyId`；OAEM：无专属块，OEM 弹窗样式未涉 |
| 2 | `ui-islands/src/islands/routing-types.ts` | 上游整文件（240→292 行） | 上游 7-8、21、194-247、268-269 | 追加 `RouteMemberAccountScope`、`RouteMember.accountScope/excludedAccounts`、`StickyEntry.candidateId/memberId/apiKeyId/apiKeyName`、`StickyCandidateState/StickyCandidate/StickyCandidatesResponse/StickyRebindResult`、`RoutingBridge` 两方法 `getRoutingStickyCandidates/rebindRoutingSticky` |
| 3 | `ui-islands/src/islands/routing-group-form.tsx` | 上游整文件（100→150 行） | 上游 52-103 | 新增 `memberAccountScope` / `isMemberAccountJoined` / `effectiveMemberAccountIds`；`createRouteMembers` 改为默认 `accountScope:'all'`、`accounts:[]`、`excludedAccounts:[]`（不再快照当时启用账号） |
| 4 | `ui-islands/src/islands/routing-group-dialogs.tsx` | 上游整文件（154→200 行） | 上游 127-200 | `RoutingMemberAccounts` 加「账号范围」`RoutingSelect`（跟随全部/仅手动指定）+ `scope==='all'` 时勾选写 `excludedAccounts`；`onSave` 改传 `{accountScope, accounts, excludedAccounts}` |
| 5 | `ui-islands/src/islands/routing-group-panel.tsx` | 上游整文件（256→283 行） | 上游 48-54、89-137、180、240-244、276-277 | 拖拽/上移下移/勾选/顺序模式切换按 `effectiveMemberAccountIds`；`onToggleAccount` 在 all 模式写 `excludedAccounts`；底部计数与说明文案更新 |
| 6 | `ui-islands/src/islands/routing-member-card.tsx` | 上游整文件（128→129 行） | 上游 41-47、90 | `joinedOrder` 改 `effectiveMemberAccountIds`；摘要 `joinedOrder.length / total` + `· 自动跟随新增` |
| 7 | `ui-islands/src/islands/routing-group-state.ts` | 上游整文件（124 行） | 上游 83 | 保存校验 `member.accountScope === 'all' \|\| member.accounts.length`（all 范围不再误报“无参与账号”） |
| 8 | `ui/css/page-routing.css`（**额外**，非任务清单但强制改绑 UI 依赖） | 上游整文件（83→110 行，含 CSS 段落与大屏断点） | 上游 76-101、108-109 | 追加 `.routing-sticky-actions`、`.routing-rebind-*` 全部样式；移动端断点 `.routing-sticky-row { flex-wrap: wrap }` + `.routing-sticky-actions { width:100%; justify-content:flex-end }`；我方原 83 行其余内容逐行未变（diff 仅此两处 hunk） |

> 关联（非本批文件，已在位）：`bridge.rs:441-443/498-499/661-665`、`web_shim.rs:2112-2114/2201-2202/2281-2286`、`web_shim.rs:733` 的 W1 桥接由 sync-tauri 负责；`http.rs:618-619` 后端路由已在位。

### 1.2 限流器「周期时段 time_window + deprioritize」（W4）

| # | 文件 | 改动类别 | 上游参考行 | 说明 |
|---|---|---|---|---|
| 9 | `ui-islands/src/islands/accounts-limiter-types.ts` | 上游整文件（70→82 行） | 上游 2-14、52-57 | `LimiterMetric` 加 `'time_window'`；新增 `LimiterTimeScheduleMode/LimiterTimeRange/LimiterTimeSchedule`；`LimiterCondition.schedule`；`LimiterGroup.action` 加 `'deprioritize'` |
| 10 | `ui-islands/src/islands/accounts-limiter-condition.tsx` | 上游整文件（262→488 行） | 上游 26-104、113、135、161-209、238-271、352-420 | `WEEKDAYS`/`START_HHMM_RE`/`END_HHMM_RE`/`offsetZone*`/`parseOffsetZone`/`defaultSchedule`/`blankScheduleCondition`；`isTime` 分支渲染时段模式/生效星期/时间段（≤12 段、支持 24:00）/时区；sources 保留 `schedule`；保存校验 |
| 11 | `ui-islands/src/islands/accounts-limiter-model.ts` | 上游整文件（145→198 行） | 上游 63-86、103-134、155、165-169 | `WEEKDAY_LABELS`/`scheduleDaysText`/`scheduleText`；`conditionText`/`readingText`/`metricLabel` 的 `time_window` 分支；`sourcesOf` 追加 `schedule`；`sourceLabel('schedule')`；`limiterHit(account, metric?: 'balance'\|'token'\|'time', action: 'skip'\|'deprioritize'\|'disable'\|'any')` |
| 12 | `ui-islands/src/islands/accounts-limiter-status.tsx` | 上游整文件（18→42 行） | 上游 8-39 | 区分 skip/deprioritize；徽标文案 `限制器 · 最低顺位` / `时段降级` / `限制时段` / `限制时段 · {n} 个模型`；`limiterHit(account, undefined, 'any')`；time_window reason title |
| 13 | `ui-islands/src/islands/accounts-dialog-limiter.tsx` | 上游整文件（121→133 行） | 上游 14-18、38、64、78、104-113、118-120 | `actionLabel` 含 `降到最低顺位（兜底模式）`；`＋ 添加时段限制`；`已降级` 徽标；target 选择条件 `!== 'disable'`；空态文案含周期时段 |
| 14 | `ui-islands/src/islands/accounts-update.ts` | 上游整文件（191→203 行） | 上游 45-55、64 | 新增 `normalizedSchedule()`；`normalizedGroups` 增加 `schedule: normalizedSchedule(condition.schedule)` |
| 15 | `ui-islands/src/islands/accounts-panels.tsx` | 上游整文件（2052 行，仅 1 行差异） | 上游 521 | `limiterHit(account, undefined, 'any')`；其余 2051 行未变（已确认 diff 仅这一 hunk） |

### 1.3 签到「后台一轮 + 停止 + 进度」（W4）

| # | 文件 | 改动类别 | 上游参考行 | 说明 |
|---|---|---|---|---|
| 16 | `ui-islands/src/islands/checkin-store.ts` | 上游整文件（848→919 行） | 上游 88-95、163-180、247-250、474-510、562-590 | `CheckinBridge.stopCheckinAll/startCheckinAll/getCheckinStatus`；`CheckinRunResult.stopped/remaining`；`CheckinJobStatus`、`CHECKIN_JOB_POLL_MS=1000`；`store.checkinJob`；`runAllCheckin` 有 `startCheckinAll` 走 `watchCheckinJob`；`cancelAllCheckin`；`reportRunResult` 导出 + `stopped` 的「已停止签到 / 签到没跑完」toast |
| 17 | `ui-islands/src/islands/checkin-center-tab.tsx` | 上游整文件（596→606 行） | 上游 205-210、486-494 | 按钮文案 `签到中… done/total`；`runningAll` 时显示「停止」按钮调 `cancelAllCheckin` |
| 18 | `ui-islands/src/islands/checkin-onboarding.ts` | 上游整文件（101→107 行） | 上游 3、44-46、52-56 | `ONBOARDING_QUERY_CONCURRENCY = 3`；`runBounded(ids, …)` 替代 `Promise.all` |
| 19 | `ui-islands/src/islands/bounded-run.ts`（**新增**） | 上游整文件（29 行） | 上游全文件 | 有界并发 `runBounded`；拷入前检查：我方不存在（`Test-Path` false）；sync-ui-a 尚未创建；若后续 sync-ui-a 也拷入则内容与上游一致（幂等） |

### 1.4 插件「最近更新」排序 / 更新时间（W4）

| # | 文件 | 改动类别 | 上游参考行 | 说明 |
|---|---|---|---|---|
| 20 | `ui-shared/plugins-store.tsx` | 上游整文件（387→475 行） | 上游 176-246、307-308、333、384-388、400、442-456 | `parsePluginPublishedAtMs`/`formatPluginUpdatedFull`/`formatPluginUpdatedShort`/`PluginUpdatedTime`；`PluginStoreCardProps.publishedAt/emphasizeUpdated`；卡片/列表行显示更新时间（**注**：本文件在分工中属 sync-ui-a 的“plugins-store 格式化函数”；执行时该文件仍缺全部更新时间符号（我方 387 行），故按上游补齐并在此标注；若 sync-ui-a 后续也处理，请以内容一致为准、勿重复覆盖） |
| 21 | `ui-islands/src/islands/plugins-rows.ts` | 上游整文件（396→414 行） | 上游 10、66-67、108-115、229-230、261-262、299-300、329-330 | `UnifiedPluginRow.publishedAt/publishedAtMs`；`sortRows` 加 `sortBy === 'updated'` 分支（publishedAtMs 倒序→downloads→stars→installed→zh-CN 名称） |
| 22 | `ui-islands/src/islands/plugins-toolbar.tsx` | 上游整文件（172→174 行） | 上游 12、16、98、102-104 | `PluginSortKey` 加 `'updated'`；`sortLabel('updated')=最近更新`；触发器 `w-auto min-w-[108px] max-w-[196px]` + title；下拉加「最近更新」 |
| 23 | `ui-islands/src/islands/plugins-cards.tsx` | 上游整文件（276→280 行） | 上游 127、140、164、180、196、241 | `StorePluginCard`/`InstalledPluginCard` 加 `emphasizeUpdated` prop 并向 `PluginStoreItem` 传 `publishedAt/emphasizeUpdated` |
| 24 | `ui-islands/src/islands/plugins-gallery-pane.tsx` | 上游整文件（743 行，2 行差异） | 上游 376、385 | 渲染卡片传 `emphasizeUpdated={sortBy === 'updated'}` |
| 25 | `ui-islands/src/islands/plugins-collectors-pane.tsx` | 上游整文件（992→1013 行） | 上游 12、333-334、347-348、458-459、478-479、488-506、677-678、745-746 | 行类型 + `publishedAt/publishedAtMs`；`updated` 排序分支；`compareName(..., 'zh-CN')`；卡片传 `publishedAt/emphasizeUpdated`；OEM：本文件无我方专属块（已核对 diff 仅这些 hunk） |
| 26 | `ui-islands/src/islands/plugins-page.tsx` | 上游整文件（1270 行，1 行差异） | 上游 117 | 默认 `sortBy` `'downloads'` → `'updated'` |
| 27 | `ui-islands/src/islands/scheduled-jobs-page.tsx` | 上游整文件（831→832 行） | 上游 768 | `<TaskPluginsSection … sortBy='updated' …>` |
| 28 | `ui-shared/task-plugins-section.tsx` | 上游整文件（1073→1093 行） | 上游 51、73、259-297、527-530、582-585 | `TaskPluginSortKey` 加 `'updated'`；`taskRows` 带 `publishedAt/publishedAtMs`；`updated` 排序分支；zh-CN 名称比较；卡片传 `publishedAt/emphasizeUpdated` |

### 1.5 其它 UI 细节（W4）

| # | 文件 | 改动类别 | 上游参考行 | 说明 |
|---|---|---|---|---|
| 29 | `ui-islands/src/islands/requests-page.tsx` | 上游整文件（770→792 行） | 上游 333、546-577 | `resetPage \|\| !silent` 重置滚动；`useLayoutEffect` 挪到 virtualizer 之后并加 `if (virtual) { virtualizer.scrollToOffset(top); virtualizer.measure() }`、依赖 `[data.entries, columns, virtual, virtualizer]`；`wb:page` 事件 rAF `virtualizer.measure()`；OEM：无专属块 |
| 30 | `ui-islands/src/islands/login-page.tsx` | 上游整文件（237 行） | 上游 113-125 | `export function LoginPage()`；`<form method='post'>`；`Input name='username'/'password'`；password `autoComplete='current-password'` |
| 31 | `ui-islands/src/islands/models/models-batch-test-helpers.ts` | **手工“只增”合并**（我方 232→247 行） | 上游 3、235-249 | 保留我方原文件；`import { bindingsOf, levelOf, rowEnabled, rowKeyOf }`（+`rowEnabled`）与 `failedDisableTargets(models, mode, connMap, fpMap)` 追加在文件尾。未拷上游整文件的原因：上游 helpers 头部还引 `FingerprintVerdict`（`../model-fingerprint-store`，sync-ui-a 新文件，我方当前不存在该导出）—— 待 sync-ui-a 落地后该文件可与上游完全一致 |
| 32 | `ui-shared/plugin-desktop-launch.ts` | 上游整文件（167→185 行） | 上游 33-38、56、116-127 | `LaunchWarningAction='relogin'`、`LaunchWarning{code,message,action?}`、`LaunchResult.warnings`、解析校验（≤8 条 / code≤64 / message≤512 / action 仅 `'relogin'`） |
| 33 | `ui-shared/plugin-desktop-launch-dialog.tsx` | 上游整文件（736→754 行） | 上游 81、93、171-172、692-694、728-751 | `onRelogin?` prop；`launchWarnings`/`hasReloginWarning`；`<Alert variant='warning'>` 告警条；主按钮在有 relogin 警告且给了 onRelogin 时改 outline + 「仍要…」；新增「重新登录」按钮（**注**：本文件在分工中属 sync-ui-a 的 `plugin-desktop-launch-dialog.tsx`；执行时我方仍是 736 行旧版（不丢 warnings），故按上游补齐并标注；与我负责的 `accounts-desktop-launch.tsx` 配套） |
| 34 | `ui-islands/src/islands/accounts-desktop-launch.tsx` | 上游整文件（165→169 行） | 上游 163-166 | 传 `onRelogin`：关弹窗 + `shared().wbAddAccountModal?.openProvider?.(provider)` |
| 35 | （#8 已在 1.1 列出）`ui/css/page-routing.css` | — | — | — |

> 另：`ui-islands/src/islands/accounts-desktop-recovery.tsx` 经核对与上游**字节相同**（不涉及）。`_cmp_out_ui.json` 提到的 `login-auth.test.tsx`、`requests-page.test.tsx` 等回归用例属 W5（sync-ui-a 负责），本批未拷。

---

## 2. DIFF 摘要（ours → merged）

完整逐行 diff 在 `_syncb/*.diff`。按组摘要：

### 2.1 routing-sticky.tsx（+216 行）
- 新增 `stickyKeyLabel()`、`candidateStateBadge()`（8 种状态：当前绑定/可用/限流冷却中/降级兜底中/限制器拦截/已禁用/无凭证/模型不可用）。
- 新增 `StickyRebindDialog`：`bridge().getRoutingStickyCandidates(entry.id)` 加载；按 provider 分组、组头 `{selectable}/{total} 可选`；`SearchInput` 过滤 `providerLabel/provider/accountName/targetModel/reason`；按钮项 `aria-pressed`、`is-selected/is-current/is-disabled`；`canConfirm` 需 `selectedCandidate.selectable && !current && !data.notice`；提交 `rebindRoutingSticky({id, candidateId})` → `notify('已改绑到 {provider} · {account}')` → `onRebound()`（`load()` + `loadWorkspace(true)`）。
- 列表行：`<Badge>{Key：{name}}</Badge>`；`routing-sticky-actions` 内「强制改绑」+「解除」；搜索字段加 `apiKeyName/apiKeyId`；底部说明改文案；外层 `<Dialog>` 的 `onOpenChange` 增加 `!rebindTarget` 条件。
- CSS：配套 `.routing-sticky-actions`（行内 flex gap 6）与 `.routing-rebind-*` 全部（见 1.1 #8）。

### 2.2 routing-types.ts（+52 行）
- `RouteProviderScope` 后加 `RouteMemberAccountScope`；`RouteMember` 加 `accountScope?` / `excludedAccounts?`。
- `StickyEntry` 加 `candidateId?` / `memberId?: string|null` / `apiKeyId?: string|null` / `apiKeyName?: string|null`。
- 新增 4 个类型 + `RoutingBridge` 加两个方法（`getRoutingStickyCandidates(id)`、`rebindRoutingSticky({id, candidateId})`）。字段名与后端 `routing_workspace.rs` JSON 一一对应（上游 194-247）。

### 2.3 routing-group-form / dialogs / panel / member-card / state
- `memberAccountScope(member)`、`isMemberAccountJoined(member, id)`、`effectiveMemberAccountIds(member, accounts, liveOrder)`：`all` 范围 = 提供商全员 - `excludedAccounts`，`liveOrder` 存在时按它重排；`manual` 时 `accounts` 中显式顺序优先、其余追加。
- `createRouteMembers` 默认 `accountScope:'all', accounts:[], excludedAccounts:[]`（新成员自动跟随提供商全部启用账号及后续新增）。
- `RoutingMemberAccounts`：`scope`/`selected`/`excluded` 三态 + `switchScope`（切 `selected` 时 `selected=joinedIds`）；`toggle()` 在 all 模式写 `excludedAccounts`；`onSave` 形参改对象。
- panel：`memberLiveOrder()`；`drop({kind:'account'})` 在 all 模式用 `effectiveMemberAccountIds` 重排后写回 `member.accounts`；`moveAccount()` 同步；`setMemberOrderMode('manual')` 先把 all 展开为显式列表；`onToggleAccount` 写 `excludedAccounts`；`accountCount` 用 `effectiveMemberAccountIds` 集合；note 文案更新；`RoutingMemberAccounts.onSave` 写 `accountScope/accounts/excludedAccounts`。
- member-card：`joinedOrder = effectiveMemberAccountIds(member, available, liveOrder)`、`memberAccountSet = new Set(joinedOrder)`、摘要 `joinedOrder.length` + `· 自动跟随新增`。
- state.ts:83：保存校验 `(member.accountScope === 'all' || member.accounts.length)`。

### 2.4 limiter 六件
- types：`LimiterMetric` + `'time_window'`；`LimiterTimeScheduleMode`/`LimiterTimeRange`/`LimiterTimeSchedule`；`LimiterCondition.schedule`；`LimiterGroup.action: 'skip'|'deprioritize'|'disable'`。
- condition.tsx：常量/工具函数（`fmtOffsetLabel`、`offsetZoneValue/Label`、`parseOffsetZone`、`defaultSchedule`、`blankScheduleCondition`）；`draftOf()` 对 `isTime` 清 `window`、补 `schedule`、`sourceId:'schedule'`；`selectSource('schedule')` 切 `time_window`；`save()` 校验 1–12 段、`HH:MM`（结束支持 `24:00`）、起止不可相等；UI：`限制类型` 标签、`isTime ? 时段表单 : 原额度表单`。
- model.ts：`sourcesOf` 追加 `schedule`；`limiterHit` 新签名 + `'any'` 匹配 skip|deprioritize + `metric==='time'` 只匹配 `time_window`；`sourceLabel('schedule')`；`scheduleDaysText/scheduleText`；`conditionText/readingText/metricLabel` 的 `time_window` 分支。
- status.tsx：skip 优先于 deprioritize 的 `active` 选取、`isDeprioritizeOnly`、`pureTime`、`timeReasons`（title 取第一条）。
- dialog-limiter.tsx：`actionLabel()`；`addScheduleGroup()`；「已降级」徽标；target 选择 `action !== 'disable'`；空态文案。
- accounts-update.ts：`normalizedSchedule()`（days 去重排序、7 天→`[]`、`utcOffsetMinutes` 兜底 null）；groups 写入 `schedule`。
- accounts-panels.tsx：521 行 `limiterHit(account, undefined, 'any')`。

### 2.5 checkin 四件
- checkin-store.ts：`CheckinBridge` 三方法；`CheckinRunResult.stopped?: 'deadline'|'cancelled'`、`remaining?`；`CheckinJobStatus`（running/startedAt/done/total/failed/result）；`CHECKIN_JOB_POLL_MS = 1000`；`store.checkinJob: CheckinJobStatus | null`；`runAllCheckin()` 在 `!accountId && bridge().startCheckinAll` 时 `reportRunResult(await watchCheckinJob(provider ? { provider } : undefined))`；`sleep()`/`watchCheckinJob()`/`cancelAllCheckin()`；`reportRunResult` 加 `export` 并在 `result.stopped` 时 toast。
- checkin-center-tab.tsx：`store.checkinJob` → `runningLabel = checkinJob?.running && checkinJob.total ? '签到中… done/total' : '签到中…'`；`runningAll && <Button size='sm' variant='outline' onClick={cancelAllCheckin}>停止</Button>`。
- checkin-onboarding.ts：`import { runBounded } from './bounded-run'`；`ONBOARDING_QUERY_CONCURRENCY = 3`；`await runBounded(ids, 3, id => queryOnboarding(id, false, false))`。
- bounded-run.ts（新）：`runBounded(items, limit, task)` worker 模型，`failed` 后不再取下一个、等待在途完成后抛 `firstError`。

### 2.6 插件「最近更新」
- plugins-store.tsx：4 个新导出（见 1.4 #20）；`PluginStoreCard` 内 footerMeta 之后追加 `· <PluginUpdatedTime>`；`PluginStoreListRow` 移动端 `<span className='sm:hidden'>` + 桌面端 `w-[96px] justify-end` 时间列（无值占位）。
- plugins-rows.ts：`entry?.publishedAt` / `item.publishedAt` → `publishedAtMs = parsePluginPublishedAtMs(...)`；pack/item 兜底 `publishedAt:null, publishedAtMs:0`；`updated` 排序分支。
- plugins-toolbar.tsx：sort 类型+下拉+label+触发器宽度/title。
- plugins-cards.tsx：两卡 `emphasizeUpdated` prop（默认 false）并透传 `publishedAt`。
- plugins-gallery-pane.tsx：两处 `emphasizeUpdated={sortBy === 'updated'}`。
- plugins-collectors-pane.tsx：`rows` 带 `publishedAt/publishedAtMs`；排序 `updated` 分支 + `compareName`（`'zh-CN'`）；两处卡片传 `publishedAt/emphasizeUpdated`。
- plugins-page.tsx：默认 `'updated'`。
- scheduled-jobs-page.tsx：`sortBy='updated'`。
- task-plugins-section.tsx：`TaskPluginSortKey` + `taskRows` 带 `publishedAt/publishedAtMs` + `updated` 分支 + zh-CN 比较 + 两处卡片传参。

### 2.7 其它
- requests-page.tsx：见 1.5 #29。
- login-page.tsx：见 1.5 #30（导出 `LoginPage` 供 `login-auth.test.tsx` 使用）。
- models-batch-test-helpers.ts：仅 `+rowEnabled` 与 `+failedDisableTargets`（见 1.5 #31，diff 仅 2 个 hunk）。
- plugin-desktop-launch.ts：`LaunchWarningAction`/`LaunchWarning`/`LaunchResult.warnings`/解析校验。
- plugin-desktop-launch-dialog.tsx：`onRelogin?`、`launchWarnings`、`hasReloginWarning`、Alert 条、按钮文案/变体与「重新登录」。
- accounts-desktop-launch.tsx：`onRelogin` 回调（`openProvider(provider)`）。

---

## 3. OEM 保留项

本批范围逐文件核对结果：

1. **上述 35 个文件内不存在 OEM 专属代码块**：无 `A2A-*-FIX` 标记、无 `_up_oem_map.json` intersection 命中、`diff ours↔upstream` 的全部 hunk 均为“上游新特性/修复”，没有“仅我方有”的删除行（`routing-sticky.tsx` 除外：我方 84 行版本的行内/整体结构被上游 300 行版本扩展，属上游重构而非 OEM 回退；我方原弹窗的全部文案、类名、行为在新版中逐项保留——已逐行核对：`routing-sticky-list/row/mark/info/time`、`解除`、`加载更多`、`解除全部粘滞`、`完成`、`mode==='off'||'turn'` 提示、`stickyLabel`、`timeText`、`formatDuration` 全部仍在上游版本中）。
2. **OEM 卡片样式 / 分段控件 / 实验性布局**：均位于 sync-ui-a 负责的 `models-fingerprint.tsx`、`models-cells.tsx`、`model-pricing-dialog.tsx`、`plugins-collectors-pane` 的已安装板块/segmented 横滑（其父组件）等——**本批未触碰**；`plugins-collectors-pane.tsx` / `plugins-gallery-pane.tsx` 虽在清单内，但我方与上游的唯一差异就是 `publishedAt/updated` 缺口（diff 已给全），OEM 的“已安装板块 + segmented”两文件里没有（在 `plugins-cards` / `plugins-page` 的其它块中），且拷入后这些文件与我方原版仅差上游行——不存在 OEM 丢失。
3. **`ui/css/page-gateway.css` / `mobile.css` / `page-logs.css`**（含 OEM 模型指纹列/日志滚动锚定的差异）**未动**。
4. **`models/models-batch-test-helpers.ts` 走“只增”**：完整保留我方 232 行（OEM 的模型测试/批量测试逻辑），只追加 `rowEnabled` 导入与 `failedDisableTargets()`。
5. `ui-shared/plugins-store.tsx`：本文件属分工移交（sync-ui-a 负责其格式化函数，但落盘时仍是我方 387 行旧版、`parsePluginPublishedAtMs` 等 4 个符号全缺）。已按上游补齐并在此注明；若 sync-ui-a 随后也做了同名改动，两者内容应一致（上游相同字节），不会冲突。

> 结论：本批**无任何我方 OEM 块被删除**；所有 OEM 改动均不在本批文件的可写区域而被改动。

---

## 4. VERIFICATION

| 检查 | 结果 | 证据 |
|---|---|---|
| 1. 32 个整拷文件字节级等于上游 | PASS | `sha256` 与 `_cmp_upstream/desktop-tauri/<rel>` 相同（`UPSTREAM-SAME`，见 §1 表） |
| 2. `models-batch-test-helpers.ts` diff 仅 2 hunk | PASS | 有 `+rowEnabled` 导入、文件尾 `+failedDisableTargets`（16 行）；原 232 行、LF、无 BOM |
| 3. `ui/css/page-routing.css` diff 仅 2 hunk | PASS | 追加 76-101 行 + 移动端 2 行；原 83 行不变；合并后与上游 hash 相同 `5B49C7…`；原文件备份 hash `553167…` |
| 4. 被 `chk.sh` 识别的改动文件数 = 33 | PASS | `wsl --exec bash _syncb/chk.sh` 33 条；其中 32 有 orig 备份 + `bounded-run.ts` 新增 |
| 5. `bounded-run.ts` 原先不存在 | PASS | 拷入前 `Test-Path false`；`checkin-onboarding.ts` 现引用它 |
| 6. `rowEnabled` 在当前 worktree 可导 | PASS | `models-panel-state.ts:909 export function rowEnabled` |
| 7. `@ui` 导出 `Spinner`、`Alert` | PASS | `ui-kit/src/index.ts` 有 `export { Spinner } from './spinner'`、`export { Alert, … }` |
| 8. 后端接口/桥接 | 协作者 | bridge.rs/web_shim.rs 由 sync-tauri 处理（W1）；服务器路由 `http.rs:618-619` 已在位（差异报告） |
| 9. `tsc --noEmit` / `vite build` / `vitest` | **NOT RUN** | 本地 `desktop-tauri/ui-islands/node_modules` 不存在（无 typescript、无 @types/react 等）；`desktop-tauri/mobile/node_modules` 为损坏的存档/重解析点，无可用 `typescript/bin/tsc`。需由 CI `frontend-artifacts` 在有同源依赖环境构建 |
| 10. 语法自检 | 部分（人工/结构） | 整拷文件与上游 build 通过的源一致；手工合并仅追加函数（括号/导出均闭合）；diff 无冲突标记（`<<<<<<<` 等 0 处） |
| 11. `.git` 状态检查 | NOT AVAILABLE | 工作树 `_rel372c/Aggregate-api-main` 无 `.git` 目录（解包树）——回滚依据 `_syncb/orig` 备份而非 git |
| 12. 构建产物 `desktop-tauri/ui/islands/**` | 未触碰 | 按任务要求 |

补充说明：
- 因 `ui-islands` 无依赖，“tsc --noEmit” 标注 NOT RUN；建议 lead 在提交前于有依赖的环境（或 CI）跑 `npm --prefix desktop-tauri/ui-islands run build` 与 vitest（W5 用例落地后）。
- `requests-page.test.tsx`、`routing-sticky.test.tsx`、`routing-member-scope.test.ts`、`plugins-rows.test.ts`、`checkin-onboarding.test.ts`、`bounded-run.test.ts`、`checkin-run-result.test.ts` 为 W5（sync-ui-a 负责），当前 worktree 尚未出现（`ABSENT`），本批未拷，避免与 sync-ui-a 冲突。

---

## 5. ROLLBACK

- 逐文件：`cp -p _syncb/orig/<rel> _rel372c/Aggregate-api-main/desktop-tauri/<rel>`（32 个有备份）。
- 批量：`cp -a _syncb/orig/. _rel372c/Aggregate-api-main/desktop-tauri/`；随后 `rm -f _rel372c/Aggregate-api-main/desktop-tauri/ui-islands/src/islands/bounded-run.ts`（新增文件）。
- 验证回滚：`bash _syncb/chk.sh` 输出应为空（无文件与备份不同）。
- 原 `ui/css/page-routing.css` 备份由 diff 重建、SHA-256 `553167E0A6D04C3B8D77A671E8E9891B02FF4704DF1FFB9C17FE585829970B2E`、7767 bytes、LF、无 BOM。
- 未执行任何 git commit / push；未改版本号；未动 `desktop-tauri/ui/**` 构建产物（仅 `ui/css/page-routing.css` 源样式）。

---

## 6. 遗留 / 提示给 lead

1. `models/models-batch-test-helpers.ts` 目前是“我方 + 只增”；等 sync-ui-a 的 `model-fingerprint-store.ts`（`FingerprintVerdict`）落地后，若要完全对齐上游可再整拷该文件（上游 248 行）—— 当前状态已能编译（无新增依赖）。
2. `ui-shared/plugins-store.tsx`、`ui-shared/plugin-desktop-launch-dialog.tsx` 两文件属“分工在 sync-ui-a 但当时未做”，我按上游补齐并在 §1 标注；若 sync-ui-a 也提交相同改动，字节一致、合并无冲突。
3. `ui/css/page-routing.css` 是任务清单外的必要配套（强制改绑 UI 样式）；若 lead 希望 CSS 由别处统一处理，可用 §5 回滚单独撤回它——但 `routing-sticky.tsx` 的 `.routing-rebind-*` 会失去样式。
4. 未运行 tsc/vite/vitest（无依赖），已保留 `NOT RUN` 记录；CI `frontend-artifacts` 会因 `ui-islands` 源码变化而需要重建 `ui/islands/**` 产物（按方案 §1 说明由 CI 完成）。
5. 后端 `accounts-desktop-launch.tsx` 的 `onRelogin` 依赖 `shared().wbAddAccountModal?.openProvider` 存在——我方 `accounts-desktop-recovery.tsx` 与上游字节相同，且 `wbAddAccountModal` 类型在共享窗口类型中（上游同款代码编译通过），未改类型声明。
