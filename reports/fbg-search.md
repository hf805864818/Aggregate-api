# 插件商城搜索缺失排查与修复（fbg-search）

- 分支：`fix/plugin-store-search`（基于 `main` `f3cc9f45` · 3.6.11-oem.1）
- 反馈：真机 iPhone 3.6.11-oem.1，插件商店「插件商店」页有「全部 669 / 官方 40 / 社区 13 / Magpie… / 自定义 0」筛选条与「插件源」「+ 从文件安装」按钮，但没有搜索框。
- 结论：**桌面端有搜索，手机端没实现**（不是坏了，是缺功能）。

## 1. 根因（file:line，f3cc9f45）

桌面端：
- `desktop-tauri/ui-islands/src/islands/plugins-page.tsx:111-112` —— `search` state（`useState('')`）+ `useDeferredValue`；
- `plugins-page.tsx:589-593` —— `deferredKeyword = deferredSearch.trim().toLocaleLowerCase()`，传给 `filterAndSortRows(allRows, rail, providerFilters, deferredKeyword, sortBy)`；
- `plugins-toolbar.tsx:90-95` —— `<SearchInput className='plugins-search' value={search} placeholder={t('搜索插件')} …/>`（带清除按钮）；
- `plugins-rows.ts:231-237`（native-store 目录条目）与 `plugins-rows.ts:291-302`（script-installed）与 `plugins-rows.ts:321-332`（script-recommended，Magpie 推荐）—— 每条拼一行 `searchText`（全小写）：
  - `id`、`name`、描述、`repository`、`sourceName`、每个提供商 `id label`；
  - Magpie 推荐行再加 `source`、`label`、来源档位文案、`summary` 各语言值；
- `plugins-rows.ts:427` —— `return !keyword || row.searchText.includes(keyword)`（在来源/rail 过滤之后 AND）。

手机端：
- `desktop-tauri/mobile/src/views/ProviderPluginsSection.tsx:336`（原行号）—— `const visibleItems = useMemo(() => filterProviderPlugins(items, sourceFilter), [items, sourceFilter])`，**只有来源分段过滤，没有任何关键词过滤**；
- 全文件 grep `search|Search|query|filter` 只命中 `item.permissions.length` 那行，无搜索 UI、无搜索 state；
- `mobile/src/ui/components.tsx:378` 已有通用 `SearchField`（搜索图标 + 清除按钮），但插件商店页没用；
- 手机端 `PluginStoreView.tsx` 里「插件商店」页签渲染 `ProviderPluginsSection`（`PluginStoreView.tsx:1150`），所以整个页签没有搜索框。

## 2. 改动文件

| 文件 | 说明 |
|---|---|
| `desktop-tauri/mobile/src/core/provider-plugin-search.ts` | **新增**纯逻辑：`normalizeProviderSearchQuery` / `providerPluginSearchText` / `matchesProviderSearch` / `searchProviderPlugins` / `countSearchMatchesEverywhere` |
| `desktop-tauri/mobile/src/views/ProviderPluginsSection.tsx` | 加搜索 state、`SearchField`（放在入口行与来源分段之间）、`visibleItems` 改为「来源分段 AND 搜索词」、无命中时的搜索空态（「没有匹配的插件」+「清除搜索」，当前分段无命中但别的分段有命中时多一个「查看全部」）|
| `desktop-tauri/mobile/src/ui/flclash-controls.css` | `.fc-plugin-search` 间距样式 |
| `desktop-tauri/mobile/test/provider-plugin-search.test.mjs` | **新增** `node --test` 单测（15 个断言组） |
| `desktop-tauri/i18n/i18n-src/{en,ja,ko,pt-BR}/common.json` | 新增 3 个键：`没有匹配的插件` / `试试更换搜索词，或切换到其他来源查看。` / `清除搜索` |
| `desktop-tauri/ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js` | i18n 产物重建（build.mjs，zh-Hant 由 opencc 自动生成新键） |
| `desktop-tauri/ui/m/mobile.js`、`mobile.css`、`ui/sw.js` | mobile 产物重建（`tsc --noEmit && vite build`） |
| `reports/fbg-search.md` | 本报告 |

（`ProviderPluginsSection.tsx` 不再 import `filterProviderPlugins`，改用 `searchProviderPlugins`。）

## 3. 搜索覆盖字段与行为

与桌面 `searchText` 同口径（全小写、`includes`），字段并集：

`id` · `name` · `summary`（描述）· `repository` · `homepage` · `sourceName`（自定义源名）· `sourceId` · `category` · `publisher`（Magpie 档位：official / recommended / third-party）· `installSource`（Magpie 的 `github:owner/repo` / `npm` 来源串）· `installVersion` · `providers[].id` · `providers[].label`

行为：
- 搜索词归一化：`trim()` + `toLocaleLowerCase()`（与桌面一致，中文原样，大小写不敏感）；
- 过滤顺序：先来源分段（`matchesProviderSourceFilter`）再搜索词（`includes`），AND 组合 —— 与桌面 `filterAndSortRows` 同序；
- 数据源覆盖：在手机端全量 `items`（官方 catalog + 社区 wasm + Magpie 推荐脚本 + 自定义源/本地/GitHub 仓库）上过滤，「全部」分段即跨全部桶搜索；
- 分段条数 `sourceCounts` 始终基于全量 `items`，不随搜索变化（筛选条状态一致）；
- 实时过滤；`SearchField` 自带清除按钮；搜索无命中空态：「没有匹配的插件」+「试试更换搜索词，或切换到其他来源查看。」+「清除搜索」；当前分段无命中但其它分段有命中时，额外给「查看全部 {count}」按钮（切回全部、保留搜索词）；
- 空搜索 / 纯空白：与原来源筛选行为完全一致；不改动原有 Magpie / 社区 / 官方 / 自定义分桶逻辑（`provider-plugin-filter.ts` 未改）。

## 4. 单测

- 新文件 `desktop-tauri/mobile/test/provider-plugin-search.test.mjs`（`node --test` 直接跑 `.ts`，沿用 `ts-resolve-hook.mjs` 解析无扩展名 import）：覆盖归一化（trim/lowercase/空串/null）、字段提取（id/name/summary/repository/providers/publisher/sourceName/sourceId/category/installSource）、缺失字段不抛、AND 组合、跨全部数据源覆盖（官方/社区/Magpie/自定义）、大小写不敏感、顺序不变与入参不改、全量命中计数。
- 实跑：`node --test "test/provider-plugin-search.test.mjs"` → 15 pass / 0 fail；全量 `node --test "test/*.test.mjs"` → 614 pass / 0 fail。

## 5. 构建与门禁（本机实跑）

| 检查 | 结果 |
|---|---|
| `tsc --noEmit`（mobile） | exit 0 |
| `vite build`（mobile，两轮） | 两轮 `mobile.js` / `mobile.css` / `sw.js` SHA-256 逐字节一致（`mobile.js` `7dcb30c258f85411…`、`mobile.css` `4fd0969e84557b24…`、`sw.js` `4e431f4f6c8ccc6c…`） |
| `node --test "test/*.test.mjs"` | 614 pass / 0 fail |
| `node desktop-tauri/i18n/build.mjs`（两轮） | 两轮全部 i18n 产物逐字节一致 |
| `node scripts/i18n-check.mjs --max-missing 0` | exit 0，缺译总数 0 |
| 基线复核（未改动前 main `f3cc9f45` 构建） | `ui/m/mobile.js` / `mobile.css` / `ui/sw.js` 与 main tree blob sha 一致（可复现） |

## 6. REST 提交与 CI

- 分支 `fix/plugin-store-search`：代码提交 `f45ce0bfbfee19194a63e86a0550157aad7e4061`（parent = main `f3cc9f458fd5e1b6fdfe20683a5d0b80acdf18ff`，tree `827cbf7af8499b64ff241c5f4827b4f4b315ebba`），其后为报告更新提交（HEAD）。
- REST：blob → tree（base_tree = main tree `eec7b114…`）→ commit → 建 ref。
- CI（workflow_dispatch，ref = fix/plugin-store-search）：
  - `i18n-check` — run **49817221516** · success
  - `frontend-artifacts` — run **49817215729** · success
  - `compile-check` — run **49817206247** · success

## 7. 真机验证点（iPhone，3.6.11-oem.1 之后的构建）

1. 「插件商店」页签：入口行（插件源 / 从文件安装）下方出现圆角搜索框，占位「搜索插件」，左侧放大镜图标；输入任意字符右侧出现 ✕ 清除按钮。
2. 在「全部」分段输入 `magpie`、`claude` 等：列表实时过滤，命中来自官方 / 社区 / Magpie / 自定义各桶（名字、摘要、包名 id、提供商 label、仓库名、自定义源名均可命中）。
3. 切到「社区」分段后搜索只命中社区桶（与分段 AND）；分段上的条数（如「全部 669 / 官方 40 …」）不随搜索词变化。
4. 输入不存在的词（如 `zzzzz`）：空态显示「没有匹配的插件」+「试试更换搜索词，或切换到其他来源查看。」+「清除搜索」；点「清除搜索」搜索词清空、列表恢复。
5. 在「官方」分段搜索只存在于其它分段的词：空态除「清除搜索」外还有「查看全部 {count}」按钮，点后回到全部并保留搜索词显示命中。
6. 切到「定时任务插件」/「用量采集」页签再切回：搜索框状态不破坏原有页签（搜索只加在提供商插件栏）。
7. 清空搜索词或点 ✕ 后，筛选条与列表恢复原状；Magpie 桶空态 / 重试逻辑与之前一致。
