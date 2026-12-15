# G-08 + G-09 + N-17 移动端实现报告

分支：`feat/mobile-scheduled-maint`（基于任务下发时的 main `5abec9af`）
范围：只改 `desktop-tauri/mobile/**`、`desktop-tauri/i18n/i18n-src/**`、入库产物 `desktop-tauri/ui/**` 与本报告；未改 Rust / ui-islands 源码 / ui-shared 源码（仅以只读方式引用 `ui-shared` 的类型与纯函数）。

## 交付内容

### G-08 定时任务：脚本任务编写 + 统一安装插件入口

- `mobile/src/core/task-script-draft.ts`
  - 脚本任务草稿类型、模板（账密登录签到 / 网页监控通知 / 空白）、草稿 ↔ `TaskPlugin` 转换、单文件 `@agent2api-task-plugin` 序列化与本地解析、完整校验（id 规则、5 段 cron、1–300 秒超时、域名白名单规范化、输入项/按钮/状态项唯一性与选项检查、256 KB 脚本上限）。
  - 官方商店条目状态判定（`installable` / `installed` / `updatable`）与过滤、`install-store` / `import` 请求体构造。
  - 修复了 `ui-shared` 本地解析器对 `"*/30 * * * *"` 这类 cron 的非贪婪 `*/` 截断问题（移动端按独占一行的闭合 `*/` 收口，不改 ui-shared）。
- `mobile/src/views/task-script-editor.tsx`
  - 简化表单：基本信息 / 表单与动作 / 脚本代码三段；支持模板套用、`cron-preview` 校验、时区选择、域名白名单、权限开关、输入项与按钮/状态项增删、脚本代码编辑、导出文本预览与复制、`POST /api/task-plugins/preview` 沙箱试跑。
  - 保存走 `POST /api/task-plugins`（新建本地插件）或 `PUT /api/task-plugins/{id}`（编辑）。
- `mobile/src/views/task-plugin-panel.tsx`
  - 定时任务页新增「任务 / 插件 / 自动维护」页签；插件页签展示已安装任务插件（启用开关、notify/captcha 权限、任务数、更新、编辑、导出下载、卸载确认并提示保留任务配置）。
  - 「统一安装插件」抽屉：官方商店（`POST /api/task-plugins/install-store {id}`，区分安装/更新/已安装，搜索与展开）与本地文件（`installPluginFromFile`，`.zip` / `.js`，服务端自动识别任务/提供商/采集插件）；GitHub / 自定义源在线安装提示前往插件商店或桌面端。
- `mobile/src/core/api-task-plugins.ts`（追加）
  - 新增 create/update/patch/delete/install-store/import/parse/preview/export 封装。
- `mobile/src/views/ScheduledView.tsx`（最小追加）
  - 保存 `/api/task-plugins` 返回的 `store` / `updates`，接入页签、插件面板与自动维护整页入口；空态文案改为引导至「插件」页签。

### G-09 自动维护页（6 类任务 + 记录/明细/重试 + 预热配置/手动预热）

- `mobile/src/core/maintenance-api.ts`
  - 严格对齐服务端路由：
    - `GET /api/maintenance?taskId=&source=&status=&keyword=&offset=&limit=`
    - `GET /api/maintenance/records/{id}`
    - `POST /api/maintenance/run/{taskId}`
    - `POST /api/maintenance/records/{id}/retry`（`{}` 或 `{ itemId }`）
    - `GET/POST /api/maintenance/warmup/config`（保存体 `{ config }`）
    - `POST /api/maintenance/warmup/manual`（`ManualWarmupRequest` camelCase：`accountIds` / `targets` / `onlyFullWindow` / `windowTarget` / `prompt`）
    - `PATCH /api/scheduled-tasks/{taskId}`（维护设置）
- `mobile/src/core/maintenance-model.ts`
  - 查询串、失败/运行判定、明细状态计数/筛选/提供商选项/分页、预热配置归一化与校验（provider 启用+配额组目标、按周星期、1–200 提示词、1–30 天、1–168 小时/冷却）、保存体、手动预热草稿校验/目标推导/请求体、维护设置草稿与 PATCH 形状（`follow`/`custom`/`autoUpdate`）、间隔 min–max 校验。
- `mobile/src/views/maintenance-page.tsx` + `maintenance-labels.ts`
  - 6 类维护项目卡片：状态/失败徽标、上次结果汇总、计划摘要/下次/冷却、立即执行（二次确认，提示会真实调用上游/下载）、查看结果、账号预热的预热配置与手动预热入口。
  - 执行记录：维护类型/结果/触发方式筛选、关键词 300ms 防抖、分页、保留天数/上限说明；传 `?taskId=` 按筛选查询；运行中 2s 轮询、平时 20s 轮询与可见性刷新。
- `mobile/src/views/maintenance-detail-sheet.tsx`
  - 明细底部抽屉：状态分段（全部/失败/成功/跳过带计数）、提供商选择、关键词搜索、逐项卡片（结果/变更/原因/账号/预热分组模型）、展开详情（有效期前后、目录时间、版本、建议重试时间）、失败单项重试、整次仅重试失败项、重新加载、运行中自动刷新。
- `mobile/src/views/maintenance-settings-sheet.tsx`
  - 各项启停与间隔校验、`pluginCatalogCheck` 跟随软件计划与自动更新已签名插件、账号预热配置入口；逐项仅提交有变化字段，处理 `saved === false` 与部分保存错误。
- `mobile/src/views/maintenance-warmup-sheet.tsx`
  - 账号预热配置：开启、目标窗口（每周/5h/任一）、频率（按周星期多选+时间 / 按天 N 天+时间 / 按小时 N 小时+预设 / 满额自动+冷却）、提示词恢复默认、仅满额未计时、提供商/账号范围/配额组与模型选择、搜索/仅看已启用、校验与保存。
- `mobile/src/views/maintenance-manual-sheet.tsx`
  - 手动预热：搜索并勾选账号（显示每周满额/5 小时满额）、按已选账号推导提供商与配额组模型并可调整、提示词、仅满额未计时、判定依据、请求体与提交。
- `mobile/src/views/ScheduledView.tsx`
  - 顶部页签「自动维护」进入独立全屏 `MaintenanceView`（标题「自动维护」、返回回到任务页签）。

### N-17 定时补签独立管理与活动窗口重试

- `mobile/src/core/checkin-makeup.ts`
  - 与桌面同口径：补签启用=`retryTime` 非空、活动重试=`retryGapMinutes>0 && retryLimit>0`、补签时刻=`max(主签到区间结束 + max(1,间隔), 补签不早于)`、逐家 `providerTimes`/`providerRetryTimes` 优先、按签到区间分组。
  - 编辑器草稿默认值、边界校验（补签时刻 HH:MM、间隔 0–120、重试间隔需 >0、每账号次数 1–20）、保存 payload（关补签只清 `retryTime`；关重试 `retryLimit=0`；间隔共用；字段与 `schedulePayload` 同形）、快捷开关 payload、汇总（等待窗口/次数用完计数随计划暂停归零）。
- `mobile/src/views/CheckinMakeupPanel.tsx`
  - 签到中心新增「定时补签」主分段：定时自动签到总开关、每个计划一张补签卡（补签开关、随计划暂停、平台范围说明、等待 N 分钟、不早于 HH:MM、已签到自动跳过、逐组实际补签时刻、暂停态）、活动窗口重试卡（重试开启/暂停/关闭、间隔与次数、等待窗口账号数、今日次数用完提示）。
  - 设置定时补签 / 设置活动窗口重试抽屉：开启开关、等待/重试间隔、补签不早于时间或每账号每天最多重试次数、校验、补签预览表（平台批次/签到区间/实际补签）、间隔共用说明与关闭语义提示。
- `mobile/src/views/CheckinView.tsx`（最小追加）：`MainTab` 增加 `makeup`，分段增加「定时补签」。
- `mobile/src/views/CheckinSchedulePanel.tsx`（最小追加）：原计划编辑抽屉补充提示，独立开关/次数/预览在「定时补签」页签设置。

### i18n

- `i18n-src/{en,ja,ko,pt-BR}/{tasks,checkin}.json`：补齐本次新增的 151（tasks）+ 2（checkin）+ 7（weekday）个键的四语译文，保持键排序与 LF 行尾；zh-Hant 由 `build.mjs` 的 opencc 生成覆盖。
- 未改动扫描器 `i18n/scan.mjs`：新文件名均命中既有域规则（`maintenance-*` / `task-*` → tasks，`Checkin*` / `checkin-*` → checkin）。

### 入库产物

- `desktop-tauri/ui/m/mobile.js`、`desktop-tauri/ui/sw.js`（`mobile.css` 无变化）
- `desktop-tauri/ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`

## 验证证据

执行环境：Windows，Node v24.15.0，工作目录 `work-g0809/desktop-tauri/mobile` / `desktop-tauri/i18n`（依赖按仓库 lockfile `npm ci` 安装）。

| 检查 | 命令 | 结果 |
|---|---|---|
| TypeScript | `tsc --noEmit` | exit 0 |
| Vite 构建（第 1 轮） | `vite build` | exit 0，`mobile.js` 1,121.47 kB，`mobile.css` 30.93 kB |
| Vite 构建（第 2 轮） | `vite build` | `mobile.js` SHA256 `78E86EA780A1A1C7…` 两轮一致；`sw.js` `710405916218F08E…` 两轮一致 |
| 单元测试 | `node --test "test/*.test.mjs"` | 122 tests / 122 pass / 0 fail（新增 18 组：checkin-makeup 5、task-script-draft 6、maintenance-model 7；原有 104 组全过） |
| i18n 门禁 | `node scripts/i18n-check.mjs --max-missing 0` | exit 0，缺译合计 0 ≤ 阈值 0 |
| i18n 产物确定性 | `node i18n/build.mjs` 连续两轮对比 `ui/**` 哈希 | 差异文件 0 |
| 行尾 | 脚本检查改动源码/JSON/产物 | CRLF 文件 0 |
| `scan.mjs --check` | 仅参考（非 CI 门禁） | 新文件无「未登记域」告警；仅 `CheckinMakeupPanel` provider 名称沿用动态 `t(...)`（与既有 CheckinSchedulePanel 同模式），weekday 已改为字面量函数 |

未运行项（`NOT RUN`）：
- 未启动真实网关（遵守隔离约束，无可用隔离实例），因此未做真机/浏览器点击级 UI 冒烟与真实 `/api/maintenance*`、`/api/task-plugins*`、`/api/checkin-schedules` 网络调用验证；页面逻辑由纯函数单测、`tsc` 与构建覆盖。
- 未实际在手机 WebView 内验证 `<input type="file">` 与 Blob 下载导出行为（复用既有 `installPluginFromFile` 与浏览器标准 API）。

## 说明与已知边界

- 移动端脚本任务编写为**简化表单**（元数据/权限/输入项/按钮/状态项/脚本体/试跑），不是桌面级完整可视化编辑器；复杂脚本仍可在桌面端编辑后导出/导入。
- 统一安装入口覆盖官方任务插件商店与本地 `.zip` / `.js` 文件；GitHub / 自定义源远程安装与用量采集插件管理引导至插件商店或桌面端。
- 维护设置写入使用服务端实际接受的 `PATCH /api/scheduled-tasks/{id}`（web_shim 映射），不是 PUT；重试使用审核报告要求核实的实际子路径 `POST /api/maintenance/records/{id}/retry`。
- 运行维护任务与手动预热均可能真实调用上游/下载/消耗额度，页面在立即执行前加了二次确认并在手动预热页显式提示。
- N-17 遵循桌面端语义：补签等待间隔与活动重试间隔共用（改间隔会影响两者）；关补签只清 `retryTime`，关活动重试把 `retryLimit` 置 0。
- 翻译范围仅覆盖本次新增键；仓库既有 en 基线空值（182 条）保持原状，未顺带改动以避免扩大 diff。
