# G-01 手机端「报表」增强（feat/mobile-reports）

基 main `5abec9af`。只改 `desktop-tauri/mobile/**`、`desktop-tauri/i18n/**`、入库产物 `desktop-tauri/ui/**` 与本报。

## 交付范围（对照审计 S-01..S-12）

| 项 | 落地 |
|---|---|
| S-01 积分消耗 | `ReportSheet.tsx` CreditsSection：调用 `GET /api/stats/credits?range=&startDate=&endDate=`；按天/账号排行切换、前 5/10/20/全部、账号点击每日柱状图（30 天分页）、偏低(resets)/不完整(partial) 徽标、合计/日均/单日最高/首次快照；与主报表独立加载/错误态 |
| S-02 用量热力图 | HeatmapSection：跟随筛选/按周/按月、Token/请求/费用指标、连续活跃天数、点选格子读数；按天用周列 7 行网格横向滚动，周/月矩阵按年分行 |
| S-03 缓存命中率 | CacheSection：四窗口命中率 + 近 24h 五读数（最近整点/整体/总用量/请求数/平均速度）+ 三线 SVG 折线可点选隐藏（命中率/总 Token/输出速度）与点选读数 |
| S-04 用量趋势 | TrendSection：模型/客户端/API Key × Token/请求数 × 柱状/折线 + 项目筛选 chips + 总量/日均/预估费用/成功率汇总 + 点选日期读数；`dailyTrendView` 纯逻辑 |
| S-05 用量分布 | DistSection：模型/提供商 SVG 环形图 + 完整列表（Token/占比/请求数）+ 小项合并开关与阈值（0.1/0.5/1/2/3/5%）+ 展开「其他」明细 |
| S-06 合并管理 | DistSection MergeSheet：模型/提供商本机合并规则（localStorage），逐项选择「保持原名/合并为…」/恢复原名，链式规则 sanitize；仅展示层生效 |
| S-07/S-08 来源透视 | SourceSection：客户端/客户端 IP/API Key 三 tab、按 Token/按请求数排序、占比列表；点选后经 `view=sourceDetail` 拉取 `clientDetail`/`apiKeyDetail`（模型分布、关联 API Key/来源客户端分布、完整性提示） |
| S-09 来源筛选+自定义区间 | ReportSheet 顶部范围 chips：今天/昨天/7 天/30 天/本月/全部/自定义；自定义起止 `<input type=date>`、乱序自动拉齐；来源分段「全部/网关/本机直连」仅在 `hasLocalDirect` 或已选非 all 时显示 |
| S-10 Top 排行 | RankSection：Top 账号/模型/提供商，前 5/10/20/全部选择、占比脚注、提供商展示名徽标、未知项兜底 |
| S-11 自动刷新 | 未接 `reportAutoRefresh`（P3，手机端保留手动刷新按钮；`/api/scheduled-tasks` 轮询留待后续） |
| S-12 概览扩展 | OverviewSection：总 Token/预估费用/总请求数/成功请求数/缓存读取/活跃天数 + 当前连续天数/Top 模型；DashboardView 增加「补充指标」卡（缓存读取占输入比、活跃天数/总天数、连续天数、Top 模型） |

DashboardView 同步增强：范围加入「本月」、`fetchReportSummary` 改用独立错误/加载态与重试、新增日级「用量趋势」SVG 柱图卡（Token/请求数切换、点柱读数）与「完整报表 →」入口（`store.openSheet({ kind: 'report' })` 打开整屏 `ReportSheet`）。

## 文件

- 新增：`mobile/src/core/report-logic.ts`（纯逻辑，无 React/DOM）、`mobile/src/core/api-report.ts`（stats/summary、stats/credits、view=sourceDetail 封装）、`mobile/src/ui/report-charts.tsx`（自绘 SVG 柱图/折线/环形/占比条，无新依赖）、`mobile/src/views/ReportSheet.tsx`（整屏报表页）、`mobile/test/report-logic.test.mjs`。
- 修改：`mobile/src/views/DashboardView.tsx`、`mobile/src/App.tsx`、`mobile/src/core/store.ts`（新增 sheet kind `report`）、`mobile/src/ui/flclash-controls.css`（追加 `.fc-report-*` 样式）、`mobile/src/views/ReportSheet.tsx` 涉及的新文案在 `i18n/i18n-src/{en,ja,ko,pt-BR}/report.json` 补齐 22 条；`i18n/scan.mjs` 将新文件登记到 report 域。
- 产物：`ui/m/mobile.js`、`ui/m/mobile.css`、`ui/sw.js`、`ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`（`node desktop-tauri/i18n/build.mjs` + `npm --prefix desktop-tauri/mobile run build` 生成）。

## 验证

- `tsc --noEmit`（`npm run build` 内含）：通过。
- `npm --prefix desktop-tauri/mobile run build` 连续两轮：产物逐字节一致（`mobile.js` 1,078,473 B blob `10f71d6a…`、`mobile.css` 31,684 B blob `442e7c75…`、`sw.js` blob `919f5caa…`）。
- `node --test "test/*.test.mjs"`：116 pass / 0 fail（新增 `report-logic.test.mjs` 12 组用例覆盖查询串/自定义区间/概览/排行/环形合并/合并规则/热力图/缓存/趋势/来源/积分差分分页）。
- `node desktop-tauri/i18n/build.mjs` 连续两轮：combined 产物一致；`node scripts/i18n-check.mjs --max-missing 0`：缺译 0，exit 0。
- 未跑（NOT RUN）：拉起真实网关做接口联调与真机/WebView 视觉验收；`scan.mjs --check`（仓库基线本身仍输出既有 3878 条未入词典键，不属本任务门禁）。
