# fbg-chat-models — 对话模型选择器只列一个平台的模型（根因 + 修复）

- 分支：`fix/chat-model-picker-all-providers`，基 `main` `0d4733be`（tree `faf5b214`）
- 工作副本：`fbg_cm/repo`（按 tree 逐 blob 取回 main 最新代码，非旧快照）
- 本报告由 `fbg-chat-models` 排查修复代理产出

## 1. 根因

对话页「选择对话模型」抽屉的数据源比「模型管理」页少了一路，且**列表被截断、无分组**：

1. `desktop-tauri/mobile/src/views/ChatView.tsx:142-166`（main 原文件）只调 `fetchManageModels()` → `GET /api/models/manage`，取 `models.filter(m => m.enabled !== false)` 就作为全部候选。
2. 服务端 `catalog::manage_view`（`core/providers/catalog/view.rs:559`）只遍历 `managed_manifests(store)`（`catalog.rs:103` = `all_provider_ids()` = `plugin_host::installed_ids()` + 内置订阅，∩ `routing_snapshot().available_providers`）。**自定义提供商（`custom-` 前缀）不在 `/api/models/manage` 里**：它们由 `providers/custom/mod.rs:27 catalog_providers` + `GET /api/custom-providers` 单独给出。
3. 手机端「模型管理」页 `ModelsView.tsx:70-110` 正是 **并取两路**：`fetchManageModels()` + `fetchCustomProviders()` → `[...manage.models, ...buildCustomManageModels(customProviders)]`。对话页没取第二路 → 自定义提供商的模型在抽屉里整批缺席（真机上只看到「玻尔·科学空间」这一家，通常就是内置家只有它有模型/可用账号，其余是 `custom-` 提供商）。
4. 次级问题：抽屉 `filteredModels.slice(0, 80)`（`ChatView.tsx:1533`）把 80 条以后的全部截掉（9 条不是截断导致，但模型多的环境会漏提供商）；所有条目平铺无分组，用户分不清是哪家；搜索只看 `providerDisplayName(m.provider, m.providerLabel)`，自定义提供商没有 `providerLabel` 时落回 `custom-xxx` 展示。
5. 对照桌面端：`ui-shared/assistant-models.ts:7 modelOptionsFrom(/api/session.models)`（= `catalog::session_models`，`view.rs:352`，内含 `custom::models_response_with_provider`（`custom/mod.rs:37`）与 `provider_prefixed_items`），桌面选模型也是「两家都出」，且 `modelOptionsFrom` 排除 non-chat（`kind=image/embedding/rerank/decision` 及对应 supports_*）。

**结论：这是纯前端（mobile）数据源缺口，服务端 `/api/models/manage` + `/api/custom-providers` 数据本身完整，无需改 Rust。**

服务端侧已核对的关键点（无需改动，凭据判定正常）：
- `account_store/state.rs:550 has_credentials()` 覆盖 `has_token / is_desktop / has_api_key / has_jwt / no_auth / has_officeace_key / has_plugin_secret`，自定义提供商 `apiKey`/`noAuth` 都算有凭证 → `snapshot.rs:57 available_providers` 会包含 `custom-*`（只要账号 enabled 且有凭据）。
- `routing_snapshot().available_providers` 是账号 enabled 且 hasCredentials==true 的 provider 集合；只是 `managed_manifests` 的 provider 白名单 `all_provider_ids()` 不含 `custom-*`，这是设计（自定义走独立表），所以前端必须并两路。
- 会话鉴权：`http.rs:2003-2027` 面板会话或 Key 均可读 `/api/models/manage`、`/api/custom-providers`，与 `/api/models/refresh` 同级（ModelsView 已验证能读）。

## 2. 修法（前端）

| 文件 | 改动 |
|---|---|
| `desktop-tauri/mobile/src/core/chat-model-picker.ts`（新增） | 纯逻辑：`buildChatModelChoices(manageModels, customProviders)` 合并 `/api/models/manage` 行 + `/api/custom-providers`（含别名映射）→ 去重（同家同 id 大小写不敏感）、排除非对话模型（`kind` / `protocol` 为 image/embedding/rerank/decision、`supports_image_generation/editing/embeddings/rerank/decisions`）、要求 `enabled !== false`；自定义家按桌面 `effectiveModelProtocol` 口径推导非对话协议（`text-embedding-3-small` / `bge-*` / `*rerank*` / `protocol: images` 等不进对话选择器）。`filterChatModelChoices` 按 id / 提供商展示名做大小写不敏感过滤；`isChatModelSelected` 大小写不敏感比对当前选中。 |
| `desktop-tauri/mobile/src/views/ChatView.tsx` | `Promise.all` 增 `fetchCustomProviders().catch(() => null)`，取 `providers` 并 `syncProviderLabels`（自定义家展示名）；默认模型回落到 `buildChatModelChoices(...)` 第一条（原来是 `mList[0]`，第一家全禁用时落到空串）；`filteredModels` 改用 `filterChatModelChoices(modelChoices, modelSearch, providerDisplayName)`；抽屉改为**按提供商分组**的 `SectionHeader`（`{提供商} · {n} 个模型`）+ `ListGroup`，**去掉 `slice(0, 80)`**，不再截断。 |
| `desktop-tauri/mobile/test/chat-model-picker.test.mjs`（新增） | `node --test` 8 组用例：合并保序、禁用过滤、非对话排除、跨家同名保留 / 同家去重、空输入、自定义协议/别名推导、搜索、选中判定。 |
| `desktop-tauri/ui/m/mobile.js`、`desktop-tauri/ui/sw.js` | Linux（WSL `/opt/node-v24.22.3`）`vite build` 两轮清空重建，逐字节一致（`DETERMINISM_OK`）；与 main 对比仅这两个文件变（i18n 产物重建后与 main 相同）。未改任何 i18n 键（`{n} 个模型`、`没有找到可用模型`、`搜索模型 ID 或提供商…` 均为既有键，`scripts/i18n-check.mjs --max-missing 0` exit 0）。 |

## 3. 验收

- `tsc --noEmit`（mobile，Windows node v24.22.3）：exit 0
- `node --test desktop-tauri/mobile/test/chat-model-picker.test.mjs`：9/9 pass（含子用例），0 fail
- `vite build` 两轮：`DETERMINISM_OK`
- `node scripts/i18n-check.mjs --max-missing 0`：exit 0，缺译 0
- 产物对照 main：只有 `desktop-tauri/ui/m/mobile.js`（2383731 B）与 `desktop-tauri/ui/sw.js` 变动；其余 `ui/m`、`ui/i18n` 与 main 逐字节相同
- 不变量：未改服务端 Rust、未改数据库；上游账号/配置未触碰

### 真机验证点（iPhone 最新包）
1. 对话页 → 点模型 pill → 打开「选择对话模型」抽屉：应**按提供商分组**列出全部提供商（含内置 + 自定义 `custom-*`），组头有 `{提供商} · {n} 个模型`，不再只有「玻尔·科学空间」。
2. 搜索框输入自定义提供商展示名（或模型 id 子串）能筛出对应分组。
3. 选中任意一家模型后发消息，确认 `/api/assistant/chat` 用该模型名转发、成功后「当前」chip 落在该条。
4. 模型管理页（ModelsView）与抽屉的分组/条数一致（除非对话模型：生图/向量/重排被排除在对话选择器外，这与桌面 `modelOptionsFrom` 同口径）。
5. 若仍只看到一家：在「模型管理」页确认自定义提供商有启用账号且有模型——则抽屉应出现它；未出现则回报 `/api/custom-providers` 响应体。

## 4. CI / 提交状态

- **REST 提交受限**：token 账号邮箱未验证 —— `POST /git/blobs` 返回 403 `At least one email address must be verified`；`git push` 同因被拒。
  - 新增/修改小文件（3 个源文件、ChatView.tsx、报告）走 `PUT /contents/{path}` 成功。
  - `desktop-tauri/ui/m/mobile.js`（2.38MB）`PUT /contents` 返回 400（超限），且 `POST /git/blobs` 被邮箱校验挡 → 产物先用 WSL 本地重建，最终通过 `PUT /contents` 把两个产物（mobile.js 2383731 B、sw.js 7847 B）成功提交到分支 tip（校验 blob sha 与本地重建一致：`0bbb33b0…` / `556524bc…`）。
  - 临时 workflow `fbg-mobile-build.yml` 已删除（`DELETE /contents` 成功，commit `d9e667a0`）。
  - 分支 tip：`cb5ecd15d2`（`compare 0d4733be...tip`：ahead 8 / behind 0；文件 6 个：`chat-model-picker.ts`、`ChatView.tsx`、`chat-model-picker.test.mjs`、`ui/m/mobile.js`、`ui/sw.js`、`reports/fbg-chat-models.md`）。
- **GitHub Actions 全仓自 2026-12-16T17:24Z 起 `startup_failure`**（含 main 上 dispatch 的 compile-check run `49943668697`、其它分支与本次 dispatch 的 `compile-check`/`frontend-artifacts`/`i18n-check` 全部数秒内 `startup_failure`，无 job 无日志；16:12Z 最后一次 success，main 成功 run `49842884824` 等）。与本分支内容无关，CI 绿灯**无法在本轮拿到**；本地四项验收全部通过（见 §3）。待 Actions 恢复后重发：
  `POST /repos/hf805864818/Aggregate-api/actions/workflows/{compile-check,frontend-artifacts,i18n-check}.yml/dispatches` `{"ref":"fix/chat-model-picker-all-providers"}`（ref=分支）。
- 注意：main 当前 HEAD 仍是 `0d4733be`（tree `faf5b214`）。

## 5. 遗留 / 说明

- `slice(0, 80)` 移除后抽屉一次性渲染全部模型（扁平 `map`；手机端模型数百条时可能略长，如需虚拟化另开任务）。
- 依赖 `desktop-tauri/mobile/node_modules`、`desktop-tauri/i18n/node_modules` 为本地构建用（不入库）。
- `desktop-tauri/ui/i18n/*` 重建后与 main 逐字节一致（本轮未改任何 i18n 键）；只有 `ui/m/mobile.js` 与 `ui/sw.js` 两个产物变动。

