# 手机端 5 项差距实现报告：N-12 / G-18 / G-05 / G-07 / G-24

- 分支：`feat/mobile-keys-docs-logs`
- 基线：`main` `9942ae6e`（P1 wave 2a 合并后；实现期间从 `5abec9af` 追平到 `9942ae6e`，`App.tsx` / `store.ts` / `api-extras.ts` / `SettingsView.tsx` / `settings.json` 已与最新 main 合并重放，未覆盖其他分支改动）
- 范围：仅 `desktop-tauri/mobile/**`、`desktop-tauri/i18n/i18n-src/**`、`desktop-tauri/ui/**`（构建产物）与本报告；未动 Rust / ui-islands / ui-shared。

## 交付项

### N-12 网关 Key 模型范围白/黑名单编辑
- `mobile/src/core/key-model-scope.ts`（纯逻辑）：候选模型按提供商白/黑名单收敛、去重排序、历史已移除项标注、大小写归一、搜索过滤与计数，口径对齐桌面 `keys-modal.tsx::modelOptions/pickedFromOptions`。
- `mobile/src/views/ForwardingSheets.tsx::KeyEditorSheet`：新增「模型范围」卡片——白/黑名单切换、已选 chips（可移除，已移除项红标）、搜索框、候选 chips 列表、空态提示（当前没有可用模型 / 没有匹配的选项）；`fetchKeys` 读取 `modelsByProvider`；创建/编辑均提交 `allowedModels` + `modelListMode`（此前编辑不提交、创建硬编码 `[]`）。
- 列表摘要沿用 `KeysView.tsx` 已有「限 N 模型 / 排除 N 模型」chip。

### G-18 网关 Key 的 CC Switch 切换弹窗
- `mobile/src/core/cc-switch.ts`（纯逻辑）：移植桌面 `keys-cc-switch-modal.tsx` 的 `buildCcSwitchDeepLink`、`maskSecret`、5 个目标工具与 Endpoint 后缀、`collectAllowedModels`（路由组/模型/提供商/账号维度白黑名单收敛）、启用/过期/缺 Key 守卫。
- `mobile/src/views/KeyCcSwitchSheet.tsx`：目标工具 chips、供应商名称、Endpoint（按当前网关 base 自动填充、改动后不被覆盖）、密钥脱敏预览开关、主模型 / Sonnet / Opus / Haiku（Claude）或单模型选择（仅列当前 Key 可用模型）、导入链接预览（默认脱敏，可切完整密钥）、复制链接、打开 CC Switch（`ccswitch://v1/import?...`）、未安装/失败提示。
- `mobile/src/views/KeysView.tsx`：Key 卡片操作区新增「CC Switch」按钮，先校验停用/过期/缺完整密钥再开弹层；`store.ts` 新增 `key-cc-switch` sheet，`App.tsx` 挂载。

### G-05 文档只读页（`/api/docs` + `/api/docs/refresh`）
- `mobile/src/core/api-docs.ts` + `docs-model.ts`（纯逻辑）：GET `/api/docs?locale=&rev=`、POST `/api/docs/refresh`；网关根地址替换 `{{GATEWAY_ORIGIN}}`、`/docs-images/` 改写；Markdown 块解析（标题/段落/代码块/引用/列表/表格/图片/分隔线）；章节扁平化、多关键词 AND 检索、同章节上一章/下一章；接口地址表（18 个端点，按当前网关 base 生成完整 URL）。
- `mobile/src/views/DocsView.tsx`（整屏只读页）：顶栏返回 + 检查更新 + 文档目录；同步状态（内置文档 / 官网同步时间 / 语言回退英文提示 / lastError）；搜索框 + 结果列表（找到 N 个章节 / 无结果提示 / 清除搜索）；章节切换、面包屑、标题/描述/路径、复制 Markdown；`slot=addresses` 渲染接口地址面板（复制地址 + 网关根地址说明）；Markdown 渲染含代码块复制示例、表格横向滚动、图片主题切换与公开站兜底、外部链接；上一章/下一章；目录底部弹层；加载/失败/重试/空态；检查更新按服务端返回提示「已同步 / 已是最新 / 失败」。
- 入口：`SettingsView.tsx`「监控与转发」→「文档」；`store.ts` `docs` sheet + `App.tsx`。

### G-07 日志筛选（级别 / 关键字 / 时间范围）
- `mobile/src/core/log-filters.ts`（纯逻辑）：最低级别（全部级别 / 信息及以上 / 警告及以上 / 仅错误）、关键字（去空白）、时间预设（今天 / 昨天 / 7 天 / 30 天 / 本月 / 全部 / 自定义起止日期，本地自然日边界，结束日含当天，`end` 为次日零点）；`buildLogQuery`、`clearLogQuery`、`hasServerLogFilters`、筛选持久化 `normalizeLogFilters/read/save`。
- `mobile/src/core/api-extras.ts`：`fetchLogs` 扩展 `category/start/end/offset/aggregate/view`，新增 `fetchLogsByQuery`；`clearLogs` 改传查询串（无筛选默认 `all=1`，修复服务端「无筛选清空必须显式 all=1」护栏，带筛选时按筛选清空）。
- `mobile/src/views/SettingsSheets.tsx::LogsSheet`：固定头新增关键字搜索（250ms 防抖）、级别 chips、时间预设 chips + 自定义日期输入、清除筛选；错误行 + 重试；空态区分「没有符合筛选条件的日志 / 暂无日志 / 正在加载日志」；筛选状态本地持久化；清空按当前筛选执行并提示。

### G-24 版本信息完整只读页（`/api/system-info` + 一键复制）
- `mobile/src/core/system-info.ts`（纯逻辑）：完整 SystemInfo 类型（app/runtime/deployment/security/features/stats/capacity）；`buildSystemInfoText` 生成分组纯文本（与桌面 `system-info-pane.tsx::toPlainText` 同结构）；运行形态/安装包/更新通道/更新不可用原因/运行时长/操作系统与字节/计数格式化；`deploymentLabel`/`installerLabel` 与桌面同文案键。
- `mobile/src/core/api-gateway.ts`：`fetchGatewaySystemInfo(signal?, { hideUsername })` 支持 `?hideUsername=1` 后端脱敏，返回完整字段；`GatewaySection` 原调用保持兼容。
- `mobile/src/views/SystemInfoView.tsx`（整屏只读页）：环境徽章 + 版本 + 系统/架构、schema 不一致标记、说明、版权/AGPL/源代码入口、隐藏用户名开关（走请求参数，重拉）、复制全部信息（顶栏与卡片按钮）、刷新、错误保留旧值；六组字段：版本 / 环境 / 位置与端口 / 安全 / 开关 / 计数。
- 入口：`SettingsView.tsx` 底部「版本信息」；`store.ts` `system-info` sheet + `App.tsx`。

## 验证证据（本地）
- TypeScript：`tsc --noEmit` → exit 0
- 单测：`node --test "test/*.test.mjs"` → tests 242 / pass 242 / fail 0（新增 5 个测试文件：`key-model-scope`、`cc-switch`、`log-filters`、`docs-model`、`system-info`，共 63 个断言用例；含原有 wave1/wave2 测试）
- 构建可复现：`vite build` 连续两轮
  - mobile.js：`6A4D2797331486DDCE747D2D6A39A660B07A8B3B2427AA9C066AB7AF193C17CA`（两轮一致）
  - mobile.css：`73589CADAE79DD7C4B1D9DB25BEAA563127AA8BFC2F91C9EB9216BA1C5219C02`（两轮一致）
  - sw.js：`ED71DBF250B61432717B25AD590F5156D578E7278F3A7ED6353CFDBB15E4CAC0`（两轮一致）
- i18n：`node scripts/i18n-check.mjs --max-missing 0` → 缺译 0，exit 0；`node desktop-tauri/i18n/build.mjs` 重建 `ui/i18n/**`（en/ja/ko/pt-BR 新增 55 键：keys 39、logs 2、settings 3、docs 11；zh-Hant 由 opencc 生成）
- 依赖版本与 lock 一致（vite 7.3.7 / typescript 5.9.3 / react 19.3.1）。

## 产物
- `desktop-tauri/ui/m/mobile.js`、`desktop-tauri/ui/m/mobile.css`、`desktop-tauri/ui/sw.js`
- `desktop-tauri/ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`

## 备注
- 服务端字段已对照 `keys_api.rs`（`modelsByProvider` / `allowedModels` / `modelListMode`）、`docs.rs`（`locale`/`rev`、refresh body `{locale}`）、`logs_api.rs`（`level`/`keyword`/`start`/`end`、`DELETE` 需筛选或 `all=1`）、`system_info.rs`（完整字段 + `hideUsername`）。
- 未纳入本分支的相邻项：N-15 提供商能力适配表（docs 页 `slot=providers` 暂仅展示正文）、N-14 日志导出/统计、N-13 中止在途请求。
