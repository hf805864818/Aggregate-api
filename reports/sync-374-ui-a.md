# sync-374-ui-a — W3/W5-part-A 上游 v3.7.4 前端同步报告

- 工作树（只改这里）：`_rel372c/Aggregate-api-main`
- 上游基准：`_cmp_upstream/desktop-tauri/ui-islands/src/islands/`（aimod-cc/Agent2API v3.7.4，与 `_up374/` 同哈希）
- 我方快照：`_cmp_ours/desktop-tauri/ui-islands/src/islands/`（我方 3.7.4-oem.3 快照）
- 方案：`upstream-sync-plan-3.7.4-oem.3.md` §0 红线 / §3 W3 / §3 W5；差异证据 `_cmp_out_ui.json`
- 范围：仅 `ui-islands/src/islands/**` 与 `ui-shared/**`（ui-shared 部分由 sync-ui-b 先行完成，见 §6）。**未触碰** `mobile/**`、server、`bridge.rs`、`web_shim.rs`、`desktop-tauri/ui/**` 构建产物、版本号。

---

## 1. 合并方法（三方判定）

对 11 个「我方已有」的候选文件，逐文件做了 `ours -> upstream` 的 `-w` diff（忽略纯空白，共 11 份 diff 存档于 `_sync_ui_a_diffs/`）。判定规则：

1. 把每个 hunk 归为「上游 v3.7.4 新增/改造」或「我方 OEM 独有」。
2. **我方 vs 上游差异中，属于 OEM 独有、且不是上游 v3.7.4 新功能的只有 1 处**：`model-pricing-dialog.tsx` 中「成本模式」`SegmentedControl` 上我方加的 `className='w-full [&_[data-slot=segmented-item]]:flex-1 [&_[data-slot=segmented-item]]:justify-center'`（整行拉满三段按钮，与 `models-drawer-tabs.tsx` 上游自带写法一致）。其余全部 76/56/40/12/7/2/5/11/2/1 行「删除」逐条核对，**全部是上游 v3.7.4 对同一功能的改写（成本模式、指纹列、指纹持久化、禁用失败模型、RAW 导出）**，不是 OEM 定制。
3. 因此策略 = **以上游 v3.7.4 整文件为底**，再把我方唯一的 OEM hunk 重新贴回去（其余 10 个文件与上游逐字节一致）。
4. `models-fingerprint.tsx`：**我方与上游均不存在该文件**（`Get-ChildItem -Recurse -Filter '*fingerprint*'` 三棵树均只有 `model-fingerprint-result.tsx` / `model-fingerprint-store.ts`）。任务描述里的「`models-fingerprint.tsx` 指纹卡片布局」在桌面 `ui-islands` 中查无此文件；我方 OEM「指纹卡片」实为**手机端** `desktop-tauri/mobile/src/views/models-fingerprint.tsx`（属 mobile/** 红线，未动，见 `reports/dev-g12-fingerprint.md`）。**另需 lead 知悉**：我方 `desktop-tauri/ui/css/page-gateway.css` 与 `ui/css/mobile.css` 中的 `.mm-fp-*` / `.c-fingerprint` / `.cell-fingerprint` CSS 规则只在上游存在（我方 v3.7.4-oem.3 缺失）——这是上游 v3.7.4「行为指纹列」的配套样式，不在本子代理文件清单，需另派（见 §7）。

---

## 2. MODIFIED 清单（12 个已有文件 + 11 个新增文件）

### 2.1 已有文件（以 `_cmp_upstream` 整文件为底；除注明外与上游 SHA-256 完全一致）

| # | 文件（`desktop-tauri/ui-islands/src/islands/` 下） | 上游参考行号（hunk 来源） | 上游新内容 | 我方 OEM 保留 |
|---|---|---|---|---|
| 1 | `model-pricing.ts` | :44-48, 55-56, 69-72, 240-329 | `CostMode` / `CreditRateSource` / `EffectiveCreditInfo` 类型；`ModelPricingSettings.modelCreditRates/modelCostModes`；`ModelPricingInfo.costMode/creditRate/creditSource`；`costModeOf` / `parseUpstreamCreditRate` / `formatCreditMultiplier` / `effectiveCreditRateOf` / `creditSourceLabel` / `validateCreditRateInput` | 无（我方独有 hunk = 0，上游为超集） |
| 2 | `model-pricing-dialog.tsx` | :9-14, 50-78, 114-118, 184-197, 266-336, 369-370, 455, 478 | 成本模式分段选择、自定义积分倍率输入、payload 带 `costMode`/`creditRate`、`initialKey` 认 creditRates/costModes、顶部摘要按积分模式显示来源/倍率、计价方式/同款字段在 credit 模式隐藏 | **保留 1 行**：成本模式 `SegmentedControl` 的 `className='w-full [&_[data-slot=segmented-item]]:flex-1 [&_[data-slot=segmented-item]]:justify-center'`（我方 OEM 整行拉满布局；上游为无 className）。合并后该文件 = 上游 + 此 1 行，SHA-256 `467b7c7e58c4…`（上游 `005a3c858f92…`） |
| 3 | `models/models-drawer-tabs.tsx` | :46-52, 393-409, 431-437, 490-540, 569-571, 598-665, 668-672, 738, 741, 769-772 | 抽屉定价页签同款成本模式/积分倍率/来源标签/`effectiveCredit` 一行 | 无（我方独有 hunk = 0） |
| 4 | `models-cells.tsx` | :19-20, 31-36, 380-412, 425-500, 508-515, 544-548, 564-571 | 删 `formatCredits/isFreeCredits`；新增 `case 'fingerprint'`（非对话模型 `—`、结论徽标+概率+候选、未探测可点）；`case 'rate'`/`case 'pricing'` 改用 `effectiveCreditRateOf`，`costMode==='credit'` 分支显示积分徽标/来源；删账号名下方旧内联指纹徽标（改为独立列） | 无（我方旧内联徽标正是上游 v3.7.4 改为独立列要替换的旧实现） |
| 5 | `models-page.tsx` | :15-17, 57, 205-209, 218, 392-393, 724, 736 | `loadPersistedFingerprints()` 挂载加载 + 刷新时 `force=true`；`inputPriceUsdOf` 对 credit 返回 null；倍率排序用 `effectiveCreditRateOf(...).rate`；`<col className='c-fingerprint' data-col='fingerprint'>` 与 `<TableHead data-col='fingerprint'>行为指纹</TableHead>` | 无（我方独有 hunk = 0；面板 `railCollapsed` 等两侧都在，未受影响） |
| 6 | `model-fingerprint-store.ts` | :96-134, 187-380 | `SavedFingerprintRecord`、`LastFingerprintBadge.referenceModel/bankBuiltAt/updatedAtMs`、bridge `getFingerprintRecords/saveFingerprintRecord/deleteFingerprintRecord`、`loadPersistedFingerprints(force)`、`setLastFingerprint` 拒 `'error'` 并持久化、`clearLastFingerprint`、`setFingerprintBankBuiltAt/useFingerprintBankBuiltAt`、`isFingerprintStale`、`formatFingerprintTime`、`__resetFingerprintStoreForTest` | 无（我方旧版是纯内存 Map，上游为超集） |
| 7 | `models-panel-state.ts` | :250, 252, 257 | `COLUMNS_SCHEMA_VERSION` 2→3 注释更新 + 常量；`COLUMNS` 新增 `{ key: 'fingerprint', label: t('行为指纹'), align: 'center', legacyAlign: 'left' }` | 无 |
| 8 | `model-test-dialog.tsx` | :66-73, 338, 519, 530, 552, 861, 889, 947, 985, 1375-1414 | 「已固化指纹」卡片（结论徽标/概率/topModel/时间/清除标记/stale 提示）；`useLastFingerprint`；bank 状态各分支同步 `setFingerprintBankBuiltAt`；回写 `setLastFingerprint` 带 `referenceModel/bankBuiltAt` | 无（我方独有 hunk = 0） |
| 9 | `models-batch-test-dialog.tsx` | :33, 49, 62, 140, 162-167, 446-449, 478-479, 487(删), 505-537, 554, 741-750, 755, 771, 783 | 指纹成功回写带 `referenceModel/bankBuiltAt`；失败路径不再写 `verdict:'error'`（上游删掉）；新增 `disableableFailed` + `disableFailedModels()`（逐个 `writeBinding(..., {enabled:false})`）+「禁用失败模型（n）」按钮 + `disabling` 状态锁 | 无 |
| 10 | `requests/request-raw-export.ts` | 全文 445 行（我方缺失，only_upstream） | `buildRawTrafficExport` / 敏感头脱敏 / `isSsePayload` / `serializeRawTrafficJson` / `buildRawTrafficExportFilename` / `downloadRawTrafficJson` 等 | 新增文件 |
| 11 | `request-raw-panes.tsx` | :12-19, 22-49, 169-204 | 新增 `toast`（`wbApp.toast`）、`DownloadIcon`、`RawExportButton`（`buildRawTrafficExport` → 文件名 → `downloadRawTrafficJson` → toast） | 无（我方独有 hunk = 0；尾部 `meta.length > 0 ? ... : null` 为上游风格改写） |
| 12 | `request-detail.tsx` | :10, 459, 556-560 | import `RawExportButton`；`debugData` 派生；raw 页签底栏挂 `<RawExportButton data={debugData} row={detailRow} raw={raw} />` | 无 |

### 2.2 新增文件（均与上游逐字节一致，仅拷入）

| 文件 | 依赖/说明 |
|---|---|
| `bounded-run.ts` | 已由 sync-ui-b 先拷入，哈希 `a6d586eef5b2…` 与上游一致，本代理复核未重复写 |
| `bounded-run.test.ts` | 仅依赖 `./bounded-run`（已存在，本代理拷入） |
| `checkin-onboarding.test.ts` | 依赖 `./checkin-onboarding`（sync-ui-b 已合并 `ONBOARDING_QUERY_CONCURRENCY/runBounded`）与 `./checkin-store` 的 `patch`（sync-ui-b 已合并） |
| `checkin-run-result.test.ts` | 依赖 `./checkin-store`（`CheckinJobStatus/startCheckinAll/getCheckinStatus/cancelAllCheckin/reportRunResult` 等，sync-ui-b 已合并） |
| `model-fingerprint-store.test.ts` | 仅依赖 `./model-fingerprint-store`（本代理已合并到上游版） |
| `model-pricing.test.ts` | 仅依赖 `./model-pricing`（本代理已合并到上游版） |
| `plugins-rows.test.ts` | 依赖 `../../../ui-shared/plugins-store` 的 `formatPluginUpdatedShort/Full/parsePluginPublishedAtMs`（sync-ui-b 已同步该文件，工作树 `ui-shared/plugins-store.tsx` 已与上游同哈希）与 `./plugins-rows` 的 `sortRows`（sync-ui-b 已合并 `'updated'` 排序） |
| `requests-page.test.tsx` | 读 `./requests-page` 源码文本断言虚拟列表 `scrollToOffset/measure`（依赖 sync-ui-b 已合并的 `requests-page.tsx`） |
| `requests/request-raw-export.test.tsx` | 依赖 `./request-raw-export`（本代理拷入）、`../request-raw-panes` 的 `RawExportButton`（本代理已合并） |
| `routing-member-scope.test.ts` | 依赖 `./routing-group-form` 的 `effectiveMemberAccountIds/isMemberAccountJoined/memberAccountScope/createRouteMembers`（sync-ui-b 已合并 `routing-group-form.tsx`）与 `./routing-types`（sync-ui-b 已合并） |
| `routing-sticky.test.tsx` | 依赖 `./routing-sticky` 的 `RoutingStickyDialog`（sync-ui-b 已合并 `routing-sticky.tsx`）与 `./routing-types` |

> 交叉依赖核验（工作树现状，仅 grep）：`checkin-store.ts`、`checkin-onboarding.ts`、`routing-sticky.tsx`、`routing-group-form.tsx`、`routing-types.ts`、`plugins-rows.ts`、`ui-shared/plugins-store.tsx` 均已由 sync-ui-b 同步（工作树与上游同哈希或含上游新增符号），**10 个单测的 import 目标全部在工作树存在**。若 lead 合并前 sync-ui-b 有回滚，`checkin-*.test.ts` / `routing-*.test.*` / `plugins-rows.test.ts` / `requests-page.test.tsx` 会编译失败——届时依赖 sync-ui-b 的那一侧。

---

## 3. DIFF 摘要

- 12 个已有文件中 11 个与 `_cmp_upstream` 完全一致：`model-pricing.ts`、`models/models-drawer-tabs.tsx`、`models-cells.tsx`、`models-page.tsx`、`model-fingerprint-store.ts`、`models-panel-state.ts`、`model-test-dialog.tsx`、`models-batch-test-dialog.tsx`、`requests/request-raw-export.ts`、`request-raw-panes.tsx`、`request-detail.tsx`。
- `model-pricing-dialog.tsx` = 上游 + 1 行 OEM className（见 §2.1 #2）。与上游的唯一 diff：
  ```diff
  @@ 成本模式 SegmentedControl（最终文件 :321 前一行）
   <SegmentedControl<CostMode>
  +              className='w-full [&_[data-slot=segmented-item]]:flex-1 [&_[data-slot=segmented-item]]:justify-center'
                 value={costMode}
                 onValueChange={v => setCostMode(v)}
  ```
- 我方→上游新增行统计（`git diff --no-index --numstat -w`，合并前）：`model-pricing.ts +97/-0`、`model-pricing-dialog.tsx +94/-8`、`model-drawer-tabs +87/-9`、`models-cells +98/-39`、`models-page +13/-13`、`model-fingerprint-store +232/-7`、`models-panel-state +3/-2`、`model-test-dialog +71/-5`、`models-batch-test-dialog +61/-11`、`request-raw-panes +58/-2`、`request-detail +5/-1`（`-w` 口径；原始口径含换行风格噪声）。
- 合并后工作树 `ui-islands/src/islands` 相对 `_cmp_ours` 改动共 51 项（含 sync-ui-b 的文件），本代理名下 23 项：12 M + 11 A（`bounded-run.ts` 计入 A 但由 sync-ui-b 写入）。
- **未触碰**：`desktop-tauri/ui/islands/**`（ui.js/ui.css/chunks 等构建产物保持原样，待 CI `frontend-artifacts` 重建）；`desktop-tauri/ui/css/page-gateway.css`、`mobile.css` 未改（见 §7）；`mobile/**`、server、`bridge.rs`、`web_shim.rs`、`reports/` 之外文档、版本号文件。

---

## 4. OEM 保留项

1. `model-pricing-dialog.tsx`：成本模式 `SegmentedControl` 的 `className='w-full [&_[data-slot=segmented-item]]:flex-1 [&_[data-slot=segmented-item]]:justify-center'`（我方 OEM 定制，已重新贴回上游 v3.7.4 文件；上游 v3.7.4 该控件无 className）。这是 11 个文件里唯一「非上游 v3.7.4 功能改写」的我方独有 hunk。
2. `models-fingerprint.tsx`（任务描述所提「指纹卡片布局」）：**三棵树（ours/upstream/work）均无此文件**；桌面 `ui-islands` 无此 OEM 文件可保留；手机端 `mobile/src/views/models-fingerprint.tsx`（G-12 OEM 指纹卡片）属 `mobile/**` 红线，本代理未触碰。
3. 未发现带 `A2A-` 标记的 ui-islands 源码（`rg -n "A2A-|OEM|oem" ui-islands/src` 命中 0），故无其他受保护注释块被冲掉。
4. `docs/oem-sync-protected.md` 表 #1–#11（ui/m.html、apk.html、capacitor、store.ts、flclash、plugin_host、host_qjs、host_*.mjs、platform lib.rs、identity.rs、mobile/**）全部不在本代理改动面，未触碰。
5. 我方 `model-pricing-dialog.tsx` 其余差异（initialKey 认 creditRates、摘要按积分模式、payload 等）经核对均为上游 v3.7.4 同款实现，不构成 OEM 独有 hunk，按上游统一保留。

---

## 5. VERIFICATION

| 检查 | 命令 | 结果 |
|---|---|---|
| 合并前三方差异存档 | `git -c core.autocrlf=false diff --no-index -w <ours> <upstream>` × 11 文件 | 已存档 `_sync_ui_a_diffs/*.diff`（11 份） |
| 备份（回滚点） | `shutil.copy2(work -> _sync_ui_a_bak/ui-islands/<rel>)` | 12 个被覆盖文件备份于 `_sync_ui_a_bak/ui-islands/`，`copy-log.json` 记录前后 SHA-256 |
| 拷入后哈希比对（work vs upstream） | WSL `sha256sum` 23 文件 | 22 项 `SAME`（含 10 个新单测、`bounded-run.ts`、`request-raw-export.ts` 及 10 个已有上游文件）；仅 `model-pricing-dialog.tsx` `DIFF`（= 上游 + OEM 1 行，`diff -u` 仅 1 行差异） |
| 语法/转译检查 | WSL node v24.22.3 + `mobile/node_modules/typescript` (5.9.3) `ts.transpileModule(reportDiagnostics)` 对 12 改动 + 10 新单测 + `bounded-run.ts` | **22/22 OK**（无语法错误） |
| 简化 `tsc --noEmit` | WSL：临时 `tsconfig`（`baseUrl=ui-kit/src`，把 `react/react-dom/@types`、`@base-ui/react*`、`@tanstack/react-virtual` 指到 `mobile/node_modules`，`@ui`→`./index.ts`；缺 `clsx/tailwind-merge/class-variance-authority` 三包无法解析，见下）只 include 本代理 12 个源文件 + 传递依赖 | **exit=2，224 个错误→收敛到 24 个**：全部为 (a) 缺 `class-variance-authority`/`clsx`/`tailwind-merge` 声明导致的 `TS2307`（8 条，均在 ui-kit 内）；(b) 其级联的 `TS7006` 隐式 any（12 条）；(c) `@base-ui/react` 版本差引起的 ui-kit `TS2345` 2 条；(d) `ui-islands/src/types` d.ts 未纳入导致的 `TS2339 wbRequestPhase/wbRoutingPanel` 2 条。**本代理 12 个文件中仅剩 `models-cells.tsx` 的 10 条 `TS7006` 级联**（`onChange`/`onValueChange` 回调参数 any，源于 @ui 组件 props 解析不完整；合并前基线同位置亦有），**无 `TS2305/TS2614/TS2304` 等符号缺失错误**，上游新代码引用的 `failedDisableTargets`/`accept`/`bindingsOf`/`writeBinding` 在 `models-panel-state.ts`、`models/models-batch-test-helpers.ts` 均存在 |
| 纯 TS 文件定向 tsc | 第 1 轮（未加 module paths）只 include `model-pricing.ts` + `models-panel-state.ts` + `model-fingerprint-store.ts` + `requests/request-raw-export.ts` | 这 4 个文件在 tsc 输出中 **0 条**自身错误（输出中报错均来自被传递解析的 ui-kit/其它 islands 文件） |
| vitest | `NOT RUN`（`ui-islands/node_modules` 不存在；mobile node_modules 无 `vitest`/`happy-dom` 且不匹配 React 19.2+@base-ui 版本） | 见 §6 备注 |
| `node --check` | `NOT RUN`（不适用于 .ts/.tsx；已用 `ts.transpileModule` 替代，见上） | — |
| 构建产物 | 未重建 `desktop-tauri/ui/islands/**`（按要求） | 待 CI `frontend-artifacts` 在重建源码后校验 |

关键命令摘录（均在 WSL `Relaxin2404`，`PATH=/opt/node-v24.22.3-linux-x64/bin:$PATH`）：

```bash
# 语法检查（transpileModule）: 22/22 OK
node /tmp/tsa/transpile.mjs $ISLANDS/model-pricing.ts ... $ISLANDS/routing-sticky.test.tsx
# tsc 简化检查（临时 tsconfig，baseUrl=ui-kit/src，paths 指向 mobile/node_modules）
node $NM/typescript/bin/tsc -p /tmp/tsa/tsconfig.json --pretty false   # exit=2；224→24 条，全部为环境缺包/类型级联
# 哈希对照（work vs upstream）
for f in model-pricing.ts ...; do sha256sum ...; done   # 22 SAME + 1 DIFF(model-pricing-dialog.tsx, OEM 1 行)
```

> 说明：本代理无法使用真实 `ui-islands/node_modules`（不存在）与 `vitest`（mobile 的 node_modules 无 vitest/happy-dom；React 19.3 @types 与 19.2 运行时不匹配），故 **vitest = NOT RUN**；单测需在 CI `frontend-artifacts` 或装好 ui-islands 依赖的环境跑。`tsc` 的 24 条残留误差全部可归因于「用 mobile/node_modules 的 @types/react + 缺 clsx/cva/tailwind-merge 声明 + 缺 ui-islands 全局 d.ts」，不涉及本代理改动语义。

---

## 6. 备注 / 与 sync-ui-b 的重叠

- 任务 E 项（`ui-shared/plugin-desktop-launch.ts`、`plugin-desktop-launch-dialog.tsx`、`plugins-store.tsx`）经查工作树**已与上游同哈希**（`plugin-desktop-launch.ts` `7222517451…`、`plugin-desktop-launch-dialog.tsx` `51EC068F0B…`、`plugins-store.tsx` `0BB6598212…`、`task-plugins-section.tsx` `95C05D543C…`），由 sync-ui-b 完成；本代理未改。`plugins-rows.test.ts` 依赖的 `formatPluginUpdatedShort/Full/parsePluginPublishedAtMs` 已在 work 的 `ui-shared/plugins-store.tsx` 中存在。
- `bounded-run.ts` 由 sync-ui-b 先写入（与上游同哈希 `a6d586eef5b2…`），本代理未重复写，仅复核。
- work 树中另有 sync-ui-b 的约 28 个文件改动（accounts-limiter-*、checkin-*、routing-*、plugins-*、login-page、requests-page、scheduled-jobs-page 等），非本代理范围，未触碰。
- i18n：`i18n-src/*/models.json`、`requests.json` 已含上游新增文案键（如「行为指纹」「按积分」「成本模式」等已存在；抽查 11 个新键均命中）——i18n 由 docs/其它代理负责，本代理未改。

---

## 7. 需 lead 跟进的遗留/风险

1. **`desktop-tauri/ui/css/page-gateway.css` 与 `ui/css/mobile.css` 缺上游 v3.7.4 的行为指纹列样式**：工作树当前 `page-gateway.css` 与上游差 74 行（`.models-table .c-fingerprint{width:13.5%}`、`.c-model 20%/.c-pricing 12%/.c-spec 13%/.c-alias 38%`、`.caps-open.fp-open`/`.mm-fp-top/.mm-fp-prob/.mm-fp-sub/.mm-fp-empty-badge/.mm-fp-na` 块、`@media(min-width:768px) .models-table{min-width:1080px}`），`mobile.css` 差 13 行（`td.cell-fingerprint` 网格行）。本代理范围不含 `ui/css/**`，**未修改**；如果只合并 ui-islands 而不补 CSS，指纹列会是 13.5% 宽但无 fp 样式（`.fp-open` 两行排布、空态徽标虚框、`—` 灰化缺失），表单宽度 sum 也会与 `<col>` 不匹配。建议下一个子代理以 `_cmp_upstream/desktop-tauri/ui/css/{page-gateway,mobile,page-logs}.css` 做三方合并（page-logs 的 `overflow-anchor:none` 为我方/上游哪侧？diff 显示上游无此行，属 OEM 保留项）。
2. `models-fingerprint.tsx`：不存在，无需处理；若指的是手机端 `mobile/src/views/models-fingerprint.tsx`，属 mobile 红线未触碰。
3. `frontend-artifacts` CI 会因 ui-islands 源码改动而重新构建 `ui/islands/**`；本次未提交、未推送、未改版本号。
4. 交叉单测：若 sync-ui-b 的 `checkin-store/checkin-onboarding/routing-sticky/routing-group-form/routing-types/plugins-rows/plugins-store` 未最终保留在工作树，相关 5 个单测会编译失败（本代理无权限改这些文件）。

---

## 8. ROLLBACK

```powershell
# 恢复本代理覆盖的 12 个文件（回到 3.7.4-oem.3 我方原文）
$bak = "_sync_ui_a_bak\ui-islands"
$work = "_rel372c\Aggregate-api-main\desktop-tauri\ui-islands\src\islands"
foreach ($rel in 'model-pricing.ts','model-pricing-dialog.tsx','models\models-drawer-tabs.tsx',
  'models-cells.tsx','models-page.tsx','model-fingerprint-store.ts','models-panel-state.ts',
  'model-test-dialog.tsx','models-batch-test-dialog.tsx','request-raw-panes.tsx','request-detail.tsx') {
  Copy-Item -Force (Join-Path $bak $rel) (Join-Path $work $rel)
}
# 删除本代理新增的 11 个文件（10 单测 + requests/request-raw-export.ts；bounded-run.ts 保留，属 sync-ui-b）
foreach ($rel in 'requests\request-raw-export.ts','bounded-run.test.ts','checkin-onboarding.test.ts',
  'checkin-run-result.test.ts','model-fingerprint-store.test.ts','model-pricing.test.ts','plugins-rows.test.ts',
  'requests-page.test.tsx','requests\request-raw-export.test.tsx','routing-member-scope.test.ts','routing-sticky.test.tsx') {
  Remove-Item -Force (Join-Path $work $rel)
}
# 或整树恢复（会连带回滚 sync-ui-b 的文件，仅极端情况用）：Copy-Item 从 _cmp_ours 对应目录恢复
```

回滚校验：`_sync_ui_a_bak/ui-islands/copy-log.json` 记录每个文件合并前后 SHA-256；回滚后 `model-pricing.ts` 应为 `BF780042…`、`model-pricing-dialog.tsx` `17689EEF…` 等（即 `_cmp_ours` 现值）。

---

## 9. 文件路径速查

- 备份/回滚点：`_sync_ui_a_bak/ui-islands/`（12 文件 + `copy-log.json`）
- 合并前 diff 存档：`_sync_ui_a_diffs/`（11 份 `*.diff`）
- 工具脚本：`_sync_ui_a_tool/merge_sync_ui_a.py`（拷入逻辑，可复跑）
- 本报告：`reports/sync-374-ui-a.md`
