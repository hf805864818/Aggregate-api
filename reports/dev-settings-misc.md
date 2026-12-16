# 手机端设置杂项实现报告（G-21 / S-10 / S-11 / S-13 / S-14 / N-14 / N-15；S-12 / G-25 已随新 main 落地）

- 分支：`feat/mobile-settings-misc`
- 基线：`main` 当前 `bbcb608a527c6bf4a539805504a40cc4f8860d30`（任务开始时为 `5abec9af`；期间 wave 2a/2b/2c 合入 main，本分支已重放到最新 main 之上，未回退任何既有改动）。
- 范围：只改 `desktop-tauri/mobile` + `desktop-tauri/i18n/i18n-src` + 前端产物 `desktop-tauri/ui/{m,i18n,sw.js}`，未动 Rust / ui-islands / ui-shared。
- **与 main 的去重说明**：新 main 的 wave 2a 已合入 G-22 数据面板（`DataSettingsSheet.tsx` + `core/data-settings.ts`），已完整覆盖 **S-12 数据存储明细**（路径 / 可用性 / 占用 / 6 项计数 / 压缩整理）与 **G-25 数据保留入口归并**（保留策略五项 + 请求日志明细开关并入「数据管理」抽屉，表格列设置按审计裁剪）。因此本分支不再重复实现 S-12 / G-25，仅保留其余 7 项并落在最新 main 的结构上（含 wave 2c 的 App/store/SettingsView 新入口）。

## 逐项交付

| 项 | 入口 / 组件 | 行为与接口 |
|---|---|---|
| G-21 captcha 设置 | 设置 → 管理面板身份 →「机器人校验」→ `CaptchaSheet` | `GET/PUT /api/captcha`：桌面端 / 网页端登录注册开关（按 `localPanel` 标注「当前使用」）、验证方式 `ALTCHA（本地验证）` / `Cloudflare Turnstile`、Turnstile 站点密钥 / 服务端密钥（已保存时留空不修改）/ 允许域名（每行或逗号分隔，去重、≤32 项、客户端格式校验）、已配置域名数 / 待配置密钥徽标、服务端 `error` 展示、切换失败自动打开配置表单；保存后即时更新。纯逻辑：`normalizeCaptchaSettings` / `parseCaptchaHostnames` / `isValidCaptchaHostname` / `validateTurnstileInput` / `buildTurnstilePatch` / `turnstileConfigured`。 |
| S-10 品牌设置 | 设置 → 外观与偏好 →「品牌设置」→ `BrandingSheet` | `GET /api/panel/branding`（公开读）+ `PUT /api/branding`：显示名称（≤64 字符、拒绝换行/控制字符、留空恢复 `Agent2API`）、Logo 上传（仅 PNG/JPG/WebP、≤2 MiB，FileReader 转 dataURL 后二次估算体积）、品牌预览、恢复默认 Logo、恢复默认品牌。纯逻辑：`brandingNameError` / `brandingLogoFileError` / `estimateDataUrlBytes` / `buildBrandingPatch` / `parseBrandingResponse`。 |
| S-11 账号列表偏好 | 设置 → 外观与偏好 两个本地开关；`AccountsView` 实时生效 | localStorage 与桌面共用键名与 `'1'/'0'` 约定：`workbuddy-desktop-accounts-names-hidden`、`workbuddy-desktop-accounts-group-total-filtered`（默认均关），`wb-account-prefs-changed` 事件跨设置页/账号页同步。「隐藏账号名」→ 账号卡片标题与邮箱按桌面 `maskName` 口径（星号 4–12 位）打码；「积分合计只统计当前筛选出来的账号」→ 分组头新增「可用合计」（绝对值余额相加，处理不同单位 / 无限额度 / 未查询 / 失败 / 未计入），偏好关按整组（会话账号池按提供商取全组），开只按当前筛选 / 搜索可见行（不受分页影响），附 `计入 n/total` 与口径说明。纯逻辑：`maskAccountName` / `readAccountListPrefs` / `setAccountListPref` / `selectGroupTotalAccounts` / `summarizeGroupBalance`。 |
| S-13 管理员用户名与重置说明 | 设置 → 管理面板身份 →「管理员账号」行 + `AdminAccountSheet` | `GET /api/panel/account`（`quiet` 读取，不触发全局登录门禁）：设置行副标题显示用户名 / 尚未注册管理员 / 登录启用徽标；抽屉展示头像首字母、用户名、登录状态与只读「忘记密码重置管理员」完整说明（停程序 → 删 `kv` 表 `panelAdmin` 键 → 重启重新注册 + 重置会清空管理员账号与密码的警告）。无任何写操作。 |
| S-14 关于与帮助静态外链 | 设置 →「文档与帮助」分组 + `AboutLinksSheet` | 访问官网（`https://agent2api.dev`）、开源仓库（`https://github.com/aimod-cc/Agent2API`）直接系统浏览器打开；「反馈与需求」抽屉含 3 个 GitHub Issue 模板入口（问题反馈 / 功能建议 / 请求提供商·模型支持）；「加入交流群」抽屉含 3 个 QQ 群号（点击复制）与 Telegram 群外链；外链常量集中在 `settings-misc.ts`。 |
| N-14 日志筛选导出 / 按筛选清空 | 设置 → 监控与转发 →「运行日志」→ `LogsSheet`（`SettingsSheets.tsx`；适配新 main 把 `RequestsSheet` 拆出后的结构） | 新增关键词搜索（300ms 防抖）与 `/api/logs/stats` 统计行（总数 / 错误 / 警告 / 调试 + 当前命中数）；「导出当前筛选」调 `GET /api/logs/download?level=&keyword=`（原始 JSONL 响应走独立 fetch + 401 刷新重试），统计条数并提示条数/文件名，Web/PWA 触发 Blob 下载，结果卡片提供复制全部 / 下载 / 原生分享（`navigator.share` 可用时）；「清空当前筛选 / 清空」带匹配条数确认，有筛选时 `DELETE /api/logs?level=&keyword=` 只删命中项，无筛选时显式带 `all=1`（修复旧实现无 `all=1` 被服务端 400 护栏拒绝的问题），完成后刷新列表与统计。纯逻辑：`buildLogsQuery` / `buildLogsDeleteQuery` / `countJsonlEntries` / `logsExportFilename` / `normalizeLogStats`。 |
| N-15 提供商能力适配表 | 设置 →「文档与帮助」→「提供商能力适配表」→ `ProviderDocsSheet` | `GET /api/plugins?scope=docs`：按插件包卡片展示（`builtin-subscriptions` 显示「本体订阅」、版本、按当前界面语言取 `documentText` 描述），包内每个提供商以小屏 2 列能力格展示 6 项能力（LLM 请求 / Token 自动续期 / 在线模型列表 / 余额查询 / 签到 / 领取类）与状态徽标（支持 / 已实现，待实测 / 不支持 / 无此概念 / 未声明），展示已停用 / 未加载标注、说明与口径图例。纯逻辑：`normalizeProviderDocs` / `providerCapabilitySymbol` / `providerCapabilityTone` / `providerPackTitle` / `providerPackDescription` / `providerRowNotes`。 |

## 新增 / 修改文件

- 新增：
  - `desktop-tauri/mobile/src/core/settings-misc.ts`（纯逻辑，无 React / 网络 / i18n）
  - `desktop-tauri/mobile/src/core/settings-misc-api.ts`（数据层，全部读/写使用 `quiet: true`）
  - `desktop-tauri/mobile/src/core/settings-account-prefs.ts`（偏好同步 hook）
  - `desktop-tauri/mobile/src/views/settings-misc-sheets.tsx`（`CaptchaSheet` / `BrandingSheet` / `AdminAccountSheet` / `ProviderDocsSheet` / `AboutLinksSheet`）
  - `desktop-tauri/mobile/test/settings-misc.test.mjs`
  - `reports/dev-settings-misc.md`（本文件）
- 修改（基于新 main）：
  - `mobile/src/core/store.ts`（SheetState 追加 5 种抽屉）
  - `mobile/src/App.tsx`（sheet 分发）
  - `mobile/src/core/api-extras.ts`（`LogPage.matched`）
  - `mobile/src/views/SettingsView.tsx`（管理员账号/机器人校验行、品牌设置与两个账号偏好开关、文档与帮助分组）
  - `mobile/src/views/SettingsSheets.tsx`（`LogsSheet` 增强）
  - `mobile/src/views/AccountsView.tsx`（隐藏账号名 + 分组可用合计，兼容新 main 的 limiter 徽标）
  - `i18n-src/{en,ja,ko,pt-BR}/settings.json`（39 条新键 × 4 语言）
- 产物（入库）：`ui/m/mobile.js`、`ui/sw.js`、`ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`（`mobile.css` 与分域词典无差异）。

## 单测与验证（WSL，Node v24.22.3，依赖与 lockfile 一致）

- `npx tsc --noEmit` → 退出 0（`TSC_OK`）
- `node --test "test/*.test.mjs"` → `tests 309 / pass 309 / fail 0`（本分支新增 9 个测试块，覆盖 captcha / branding / panel account / 账号偏好与合计 / logs / provider docs / 外链常量）
- `node scripts/i18n-check.mjs --max-missing 0` → `未发现缺译`，缺译 0，退出 0
- `npx vite build` 连续两轮 + `node desktop-tauri/i18n/build.mjs` → 产物 SHA-256 两轮一致（`ROUNDS_IDENTICAL`）

## 已知边界 / 说明

- 仓库当前未引入 `@capacitor/filesystem` / `@capacitor/share` 依赖，N-14 日志文件保存不新增依赖：Web/PWA 走 Blob 下载，原生壳走结果卡片（复制全部 / `navigator.share` 可用时分享）；后续引入 Capacitor Filesystem 可在 `LogsSheet.handleExport` 复用同一份 `text` 落盘。
- S-10 品牌设置完成配置与实时预览（名称 + Logo 读/写/恢复默认）；手机壳自身登录页静态标题不在本项范围（未改 `AuthView` 文案结构）。
- 新文案共 39 条，已补齐 en / ja / ko / pt-BR 四语言（`settings.json`），zh-Hant 由构建自动生成。
