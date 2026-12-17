# fix-chat-models-display — 对话页「选择对话模型」抽屉模型显示不全（根因 + 修复）

- 分支：`fix/chat-models-display`，基 `main` `39527474`（3.6.12-oem.1，tree `9b5d88d0`）
- 提交：REST 树 API（blob → 嵌套子树基于 main 递归树 → commit → ref），单提交见分支 tip；15 个文件，全部为 modified（compare 无 added/removed）
- 工作副本：`_ccm2/repo`（按 main 树逐 blob 取回并校验 SHA-1，非旧快照）
- 本报告由 `fix-chat-models-2` 排查修复代理产出

## 1. 根因

### 1.1 数据源口径不一致（主因）

- **桌面端**「选择模型」下拉的数据源：`ui-islands/src/islands/assistant-tools.ts:693 loadModelOptions()` → `bridge().getState().models`（即 `GET /api/session` 的 `models`，服务端 `api/session.rs:112` → `catalog::session_models(store)`），再经 `ui-shared/assistant-models.ts:7 modelOptionsFrom` 过滤。
  - `catalog::session_models` → `models_with_provider(store, None)` = `active_manifests`（可用提供商）× `advertised_names`（**默认启用的原生 id + 已启用的映射别名**）+ `custom::models_response_with_provider`（可用自定义提供商 `public_models`：启用模型 + 启用别名）+ `routing_groups::append_public`（**路由分组模型**，`kind:"chat"`、`routing_group:true`）。
- **手机端**（main 改前）：`ChatView.tsx` 的抽屉只吃 `buildChatModelChoices(manageModels, customProviders)`（`chat-model-picker.ts:125`）：
  1. `/api/models/manage`（`catalog::manage_view`）是**管理视图**：`push_managed_model` 只把映射别名塞进 `aliases: string[]`，**不产生独立的候选行**；`buildChatModelChoices` 不看 `aliases` → 默认启用的别名（`Phanthy-fast` / `Phanthy-pro` / `Phanthy-ultra` 这类对外名，另外还有各家映射别名）在抽屉里整批缺席 —— 用户看到的「模型显示不全」；
  2. `manage_view` 的输出**不含路由分组**（只有 `models_with_provider` 追加 `routing_group` 条目）→ 分组模型在旧版抽屉同样缺席；
  3. 旧版过滤 `isChatCapableModel` 比桌面 `modelOptionsFrom` 多了 `supports_image_editing === true` 与 `protocol ∈ {images,embeddings,rerank,decisions,systemone}` 两个条件，排除表不同 → 与桌面不同口径，无法按桌面逐条对照；
  4. 自定义提供商（`custom-*`）确在 `/api/models/manage`（`managed_manifests` 只含 `executable_provider_ids()`）之外，手机已合并 `/api/custom-providers` 的 `buildCustomManageModels` 口径（字段同形：provider/id/providerLabel/enabled/kind/protocol/supports_*），合并本身没丢字段；但 `/api/session` 的 `models` 把自定义的 `public_models`（含**自定义别名**与能力位归一）也一并给了，桌面只读这一路。

对照数据：`/api/session` 的 `models` 与 `/api/models/manage` + `/api/custom-providers` 的差集几乎全在「别名 / 路由分组 / 禁用行」三类（管理页还有 `enabled:false` 行，对外视图不收）。

### 1.2 分组 UI 与截断

- 旧版 `filteredModels.slice(0, 80)` 已在上一轮删除（`ChatView.tsx:218` 注释可证）；分组已存在且 **第一组也渲染 `SectionHeader`**（`modelGroups.map` 无条件输出 `{group.label} · {n} 个模型`）。截图 1 中第一组（截图里的 6 条）看起来没有标题，更可能是**抽屉内容滚动后标题滚出视口**（`.fc-sheet-body` 是 `overflow-y:auto` 滚容器，`modelGroups` 逐组 `SectionHeader` + `ListGroup`），并非漏渲染。本轮保持「每组都有标题」，不改滚动结构。
- 但旧版分组内行 `subtitle={group.label}` 与组标题重复，且不显示别名展示名；路由分组行与普通模型行不可区分。本轮：`subtitle` 改为模型 `name`（仅当 `name` 与 `id` 不同，即别名展示名时显示），路由分组条目带「路由分组」chip（新增 i18n 键）。

## 2. 修法

| 文件 | 改动 |
|---|---|
| `desktop-tauri/mobile/src/core/chat-model-picker.ts` | 新增 `isDesktopChatModel`（与 `modelOptionsFrom` 排除表逐条对齐：`kind ∈ {image,embedding,rerank,decision}`、`supports_image_generation/embeddings/rerank/decisions === true`，**不再**看 `supports_image_editing` / `protocol`）；新增 `buildChatModelChoicesFromSession(sessionModels)`（对外目录原序、同 id 大小写不敏感只取第一条、provider 缺失时 `owned_by` 兜底、带 `name`（展示名）与 `routingGroup` 标记）；新增 `groupChatModelChoices(choices, providerNameOf)`（按 provider 首次出现分组、key 统一小写、每组自带 `label` 供 SectionHeader；空输入无组）；`buildChatModelChoices(manage, custom, sessionModels?)`：`sessionModels` 是数组（含空数组）→ 桌面同口径、不再叠加 manage；否则回退旧两路（回退路径补上 manage 行 `aliases` 别名，跳过与原生 id 仅大小写不同的别名；自定义别名在目标模型 `enabled:false` 时不可用，与 `custom_providers::resolve` 同口径）；`filterChatModelChoices` 另匹配展示名 `name`；`sessionModelsOf` 只认数组。 |
| `desktop-tauri/mobile/src/views/ChatView.tsx` | 从 store 的 `session`（`/api/session` 首屏态，`SessionPayload.models`）同步对外目录到 `sessionModels`（state + ref；store `refresh()` 换新态即更新，不另发请求）；`modelChoices = buildChatModelChoices(models, customProviders, sessionModels)`；`modelGroups = groupChatModelChoices(filteredModels, providerDisplayName)`；抽屉渲染：每组（含第一组）`SectionHeader`「{家} · {n} 个模型」+ `ListGroup` + `ListItem`（`title=id`，`subtitle=name` 仅别名展示名有值时，`trailing`：路由分组 chip + 当前 chip）；无截断。`/api/session` 没带 `models`（旧后端）时 `sessionModelsOf` 返回 null，自动回退 manage + custom 两路。 |
| `desktop-tauri/mobile/test/chat-model-picker.test.mjs` | 新增 12 个 `node --test` 用例（总 21）：session 优先与顺序、排除表（含生图编辑位不误杀对话模型）、同 id 跨家只取第一条、provider 兜底/`owned_by`、空数组 → 空清单、`sessionModels` 缺失回退 manage 且含 `aliases`、自定义别名目标禁用不可用、分组顺序 + 第一组自带 label + 标题拼接、搜索（id/name/提供商名）、`sessionModelsOf`、`isDesktopChatModel` 对齐表。 |
| `desktop-tauri/i18n/i18n-src/{en,ja,ko,pt-BR,zh-Hant}/routing.json` | 新增键「路由分组」→ Route group / ルートグループ / 라우트 그룹 / Grupo de rotas / 路由分組。 |
| `desktop-tauri/ui/m/mobile.js`、`desktop-tauri/ui/sw.js`、`desktop-tauri/ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js` | WSL（`/opt/node-v24.22.3-linux-x64`）`i18n/build.mjs` + `vite build` 两轮清空重建，逐字节一致（`DETERMINISM_OK`）。 |

**服务端未改**：`/api/models/manage`（内置/插件可用提供商）、`/api/custom-providers`（全部自定义）、`/api/session.models`（桌面同款对外目录）数据完整且职责正交；`manage_view` 不含自定义与路由分组属设计，不算 bug。手机现在直接以、并在旧后端时回退到「与桌面同一份对外目录」，与桌面 `modelOptionsFrom` 逐条对齐。

## 3. 验收

- `tsc --noEmit`（WSL node v24.22.3，mobile）：exit 0
- `node --test "test/*.test.mjs"`（mobile）：**674 pass / 0 fail**（chat-model-picker 21/21）
- `node scripts/i18n-check.mjs --max-missing 0`：exit 0，缺译总数 0
- `node desktop-tauri/i18n/build.mjs`：exit 0（产出 23 域 + combined×5 语）
- `vite build` 两轮：`DETERMINISM_OK`；`ui/m/mobile.js` 2385467 B（main 2383731 B），`ui/sw.js` 7847 B（缓存戳随内容变）
- 与 main 对比 `desktop-tauri/ui`：仅 `ui/m/mobile.js`、`ui/sw.js`、`ui/i18n/combined/*.js` 变动（ui-islands/其它产物不变）
- 不变量：未改服务端 Rust / 数据库 / 上游账号；工作副本对 main 只含 15 个预期文件（compare ahead 1 / behind 0）

### 真机验证点（iPhone，3.6.12-oem.1 之后的新包）

1. 对话页 → 点底部模型 pill → 「选择对话模型」抽屉：顶部第一组应有「{提供商} · {n} 个模型」标题（若滚动后标题已滚出，滚回顶部可见）；数量应与桌面端「选择模型」下拉一致（同 id 去重、排除生图/向量/重排/决策模型）。
2. 之前缺的别名对外名（如 `Phanthy-fast` / `Phanthy-pro` / `Phanthy-ultra` 这类映射别名）应各自作为行出现（副标题为展示名）；启用了路由分组的账号，分组模型行带「路由分组」chip。
3. 搜索框输入别名 / 展示名 / 提供商展示名都能筛到；空结果有「没有找到可用模型」。
4. 选一个别名模型发消息：`/api/assistant/chat` 携带该对外名；成功返回后该行「当前」chip 落位。
5. 对照「模型管理」页：抽屉条数 = 管理页中「启用且可对话」的行 + 开启的别名 + 路由分组（管理页还会显示禁用行与生图/向量行，故抽屉 ≤ 管理页，差集应恰为这三类）。
6. 自定义提供商（`custom-*`）模型与别名同样出现，组标题为自定义展示名。

## 4. 说明 / 遗留

- 依赖 `desktop-tauri/mobile/node_modules`、`desktop-tauri/i18n/node_modules` 为本地构建用 junction（不入库）。
- `ui/i18n/combined/zh-Hant.js` 在 main 抓取阶段曾因 API 限流缺失一次，最终已从 raw/API 取齐并参与重建（blob 与 main 对账通过，改动仅因新增键）。
- CI：commit 后需 dispatch `compile-check.yml` / `frontend-artifacts.yml` / `i18n-check.yml`（ref=`fix/chat-models-display`）并等绿；本地四项验收已全过。
