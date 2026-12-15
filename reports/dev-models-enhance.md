# 手机端模型管理增强（N-09 + N-10 + N-11）

- 分支：`feat/mobile-models-enhance`
- 基线：`main` `77c4df47f2dd0a48d508e755f3321a9b05595f7c`（初始快照 `5abec9af`；提交前已合并期间合入 main 的 P1 wave 2a/2b 改动并重建产物；保留 G-12 指纹入口等既有功能）
- 范围：仅 `desktop-tauri/mobile/**`、`desktop-tauri/i18n/i18n-src/**`、入库前端产物 `desktop-tauri/ui/**` 与本报告；未改 Rust / ui-islands / ui-shared。

## 交付内容

### N-09 获取上游模型目录
- 模型页右上「获取模型」进入底部弹层 `ModelsFetchSheet`。
- 内置提供商：搜索 + 状态筛选（全部/未获取/已获取/失败）、逐家行展示状态/模型数/更新时间/失败原因；逐家「获取/重新获取」调用 `POST /api/models/refresh`（带 `providers: [id]` 与 `accounts: {providerId: accountId}`），「获取全部/重新获取全部」按提供商逐家串行并显示 `{done}/{total}` 进度；模型来源账号可按提供商选择并落盘到 localStorage；失败与成功逐家回填。
- 自定义提供商：选择提供商后「获取模型」调用 `POST /api/custom-providers/fetch-models`；本地清单与上游做差异对比（全部/未添加/已添加/已失效）；未添加默认全选、支持全选未添加/清空选择；「导入选中的 N 个模型」经 `POST /api/custom-providers/models` 整表保存；「一键清理失效」带二次确认，清理上游已下架模型并连带移除关联映射。

### N-10 提供商栏与自定义提供商 / 自定义模型管理
- 模型页顶部新增「提供商筛选」picker 与「管理提供商」入口（分组：内置提供商 / 自定义提供商，展示数量与待获取/待添加标记）；保留主线 G-12 的「模型指纹」入口、行内指纹徽标与「指纹/测试」按钮。
- `ModelsProviderSheet`：提供商搜索；内置提供商列表（点击筛选、快捷获取）；自定义提供商新建（名称/协议/Base URL/API Key/无需鉴权，创建同时创建首个账号）、编辑（名称/协议/Base URL/启用状态，走 `POST /api/custom-providers/update`）、两步确认删除（`POST /api/custom-providers/remove`，展示连带清除账号数）；「添加自定义模型」登记：内置提供商走 `POST /api/models/custom`，自定义提供商并入其整表清单（可选请求协议）。
- 提供商维度空态引导：无模型时给「获取上游模型 / 添加模型」操作。
- `ModelConfigSheet`（点击模型行进入）：启用开关、默认绑定思考等级、别名映射增删/开关、能力位覆盖（六键：上下文/最大输出/工具调用/图片/视频/思考，三态继承/支持/不支持，token 1~100000000 校验；内置走 `POST /api/models/capabilities`，自定义走整表保存）、计价页签（复用现有 `PricingSheet`）。

### N-11 模型测试增强
- 新 `ModelTestSheet`（App 路由切到新组件；原 `ForwardingSheets` 版本保留未删以控制改动面）：
  - 管理员 Key：打开时读取 `GET /api/model-access/keys`，筛选可用管理员 Key / 环境变量 Key；支持「当前凭据（跟随登录 Key）」或选择指定 Key，经 `apiCall` 的 `apiKey` 选项传给 `POST /api/models/test`；403 / `model_test_admin_required` 保留引导卡片。
  - 高级选项折叠：测试账号（默认「自动（单个）」保持轻量单次请求；可选「全部账号」或指定账号 chips、多轮 1~5 轮、并发 1~3）；默认只发一次请求，选择多账号/多轮才批量发送并提示消耗额度。
  - 并行/多轮：`planTestJobs` 生成 账号×轮次 任务，`runWithConcurrency` 控制并发与进度回填。
  - 结果明细：每个任务卡片展示成功/失败、HTTP 状态、耗时、首字、用量（输入/输出/合计 Token）、上游模型/思考等级、尝试次数、Key 名称、回复、思考过程、图片。
  - 失败分类提示：429 限额冷却 / 401·403 登录或权限 / 404 模型名不认识 / 504·超时 / 5xx / 网络不可达 / 4xx。
  - 历史与图片历史：每次测试结果写入本地历史（按 provider::model 分组，最多 30 条），可展开查看详情、清空历史；汇总历史图片通过现有 `ModelTestImageResults`（`GET /api/models/test/images/{id}`）预览与下载。

## API 核实（以服务端路由与桌面实现为准）
| 能力 | 接口 | 核实依据 |
|---|---|---|
| 模型管理视图 | `GET /api/models/manage` | `api/model_manage.rs::get_manage` → `catalog/view.rs::manage_view`（含 providers[].count/source/refreshedAt、models[].capabilities/capOverrides/capSources/reasoningLevels、mappings[].reasoning/isDefault） |
| 逐家刷新目录 | `POST /api/models/refresh` | `api/models.rs::refresh_models`；body 可选 `{accounts,providers}`；响应 `maintenance/types.rs::report`（results[].status/message/count/refreshedAt/accountId + refreshed/skipped/failed） |
| 启停模型 | `POST /api/models/state` | `api/model_manage.rs::set_state` |
| 映射增改/删除 | `POST /api/models/mappings`、`/mappings/remove` | `api/model_manage.rs::add_mapping`（reasoning 三态）/`remove_mapping` |
| 自定义模型登记/移除 | `POST /api/models/custom`、`/models/custom/remove` | `api/model_manage.rs::add_custom/remove_custom`（返回 manage view） |
| 能力位覆盖 | `POST /api/models/capabilities` | `api/model_manage.rs::set_capabilities`（三态 patch，null 清除，返回 manage view） |
| 自定义提供商列表/新建/更新/删除 | `GET|POST /api/custom-providers`、`POST /api/custom-providers/update`、`/remove` | `api/custom_providers.rs`（remove body `{id}`，响应含 accountsRemoved/keysUpdated） |
| 自定义提供商模型整表保存 | `POST /api/custom-providers/models` | `api/custom_providers.rs::set_custom_models`（body `{providerId,models,mappings}`） |
| 自定义提供商拉取上游清单 | `POST /api/custom-providers/fetch-models` | `api/custom_providers.rs::fetch_custom_models`（body `{providerId}`，响应 `{models}`，不落盘） |
| 管理员 Key 候选 | `GET /api/model-access/keys` | `api/model_access.rs::list_keys` → `key_choices()`（含 key/masked/role/source） |
| 模型测试 | `POST /api/models/test` | `api/model_test.rs::run_model_test`（admin-only；payload provider/model/account_id?/prompt/protocol/size/images；结果含 duration_ms/ttfb_ms/usage/account_id 等） |
| 测试图片读取 | `GET /api/models/test/images/{id}` | 既有 `ModelTestImageView.tsx` 已按 id 加载 |

## 桌面专属 / 仅服务端（未移植到手机）
- 行为指纹检测（`/api/models/fingerprint/*`）已由主线 G-12 接入手机端（本次合并保留，未改动其逻辑）；本轮未重复实现，服务端接口未改。
- 桌面端 `workbuddyDesktop.testModel` 本地桥、本地 CLI/文件保存 bridge 未在手机端新增依赖；手机端直接走 HTTP API 完成请求与图片下载。
- 流式输出展示未在手机端新增（沿用非流式 `POST /api/models/test`）。

## 变更文件
新增：
- `desktop-tauri/mobile/src/core/models-catalog.ts`（N-09/N-10 纯逻辑）
- `desktop-tauri/mobile/src/core/models-test-logic.ts`（N-11 纯逻辑 + 历史存储）
- `desktop-tauri/mobile/src/core/models-api.ts`（新增端点封装）
- `desktop-tauri/mobile/src/views/models-fetch-sheet.tsx`
- `desktop-tauri/mobile/src/views/models-provider-sheet.tsx`
- `desktop-tauri/mobile/src/views/models-config-sheet.tsx`
- `desktop-tauri/mobile/src/views/models-test-sheet.tsx`
- `desktop-tauri/mobile/test/models-catalog.test.mjs`
- `desktop-tauri/mobile/test/models-test-logic.test.mjs`

修改（最小追加，均基于最新 main 重新落位）：
- `desktop-tauri/mobile/src/core/api.ts`（ManageModel/ManageMapping/ManageView 类型补全；`refreshModelsCatalog` 支持 body 与逐家结果类型；`testModelOnline` 支持 `apiKey`；`updateCustomProvider` 扩展字段；`saveModelMapping` 支持 reasoning/ownedBy）
- `desktop-tauri/mobile/src/core/store.ts`（新增 sheet kind：`model-config` / `models-fetch` / `models-providers`，保留 `model-fingerprint` / `routing-trace`）
- `desktop-tauri/mobile/src/App.tsx`（挂载新 sheet，保留 G-12 指纹与路由追踪 sheet）
- `desktop-tauri/mobile/src/views/ModelsView.tsx`（在最新 main 基础上集成提供商筛选栏、管理/获取入口、行点击配置、空态引导、自定义模型启停改走整表草稿；保留模型指纹入口/徽标/按钮）
- `desktop-tauri/i18n/i18n-src/{en,ja,ko,pt-BR,zh-Hant}/models.json`（在最新 main 的 models.json 上合并新增键译文；共 126 个键，en/ja/ko/pt-BR 已翻译，zh-Hant 留空由 opencc 生成；另有键已存在于其他域直接复用）

产物（由合并后的最新源码重建入库）：
- `desktop-tauri/ui/m/mobile.js`
- `desktop-tauri/ui/sw.js`
- `desktop-tauri/ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`

## 验证
| 项 | 命令 | 结果 |
|---|---|---|
| TypeScript | `npm --prefix desktop-tauri/mobile run typecheck`（`tsc --noEmit`） | exit 0 |
| 单测 | `node --test "desktop-tauri/mobile/test/*.test.mjs"` | 279 tests / 279 pass / 0 fail（含新增 2 个测试文件） |
| 手机构建 | `npm --prefix desktop-tauri/mobile run build`（tsc + vite build） | exit 0；`ui/m/mobile.js` 1,328,483 bytes |
| 构建可复现 | 连续两轮 mobile + i18n 构建，比对 `desktop-tauri/ui/**` 全部 218 个文件 SHA-256 | 差异 0 |
| 词典构建 | `node desktop-tauri/i18n/build.mjs` | exit 0；zh-Hant 生成 9636 条 |
| i18n 门禁 | `node scripts/i18n-check.mjs --max-missing 0` | exit 0；缺译总数 0；新增键占位符逐一比对一致 |
| 行尾 | 所有改动/新增文件检查 | 无 CRLF（全 LF） |

产物 SHA-256：
- `ui/m/mobile.js`：`ab68eaa3c27f5d34b6b00642fda7926f190c0951f410473e81a8c72ef8bfd8ea`
- `ui/sw.js`：`ec714092771daa008ab4c3ba44d02be28574893b05c3132f9f992f80e1001480`
- `ui/i18n/combined/en.js`：`64a883474b1d63fe0e971762ff97cb8b6d493265310d07e9050dfa996bbcde61`

## CI
提交后通过 GitHub REST 派发：`compile-check.yml`、`frontend-artifacts.yml`、`i18n-check.yml`（分支 `feat/mobile-models-enhance`），结论见最终回报。
