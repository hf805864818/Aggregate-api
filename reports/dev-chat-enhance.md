# G-19 手机端「对话」增强交付报告

- 分支：`feat/mobile-chat-enhance`（基 `main` `9942ae6ebc51e4d0ea2a86556cd22dc9a0ec8ec0`，已并入最新 main 的 P1 wave 2a 改动后重建产物）
- 范围：仅 `desktop-tauri/mobile/**`、`desktop-tauri/i18n/**`、前端产物 `desktop-tauri/ui/**` 与本报；未改 Rust / `ui-islands` / `ui-shared`。
- 审计来源：`_audit_pages_report.md` G-19（S-133..S-142）。

## 1. 落地内容与审计条目对照

| 细项 | 状态 | 手机端落地 |
|---|---|---|
| S-133 图片与 JSON 凭证附件 | 已实现 | 输入栏附件按钮 + 系统文件选择器（图片 / `.json` / `.info`）与剪贴板粘贴；图片按桌面同口径限 6 张 / 10 MB、长边 ≤1600 / data URL ≤1.2M 字符转 WebP（GIF 不重编码）；JSON/.info 限 3 个 / 512 KB，去 BOM、拒空文件与 NUL 二进制；待发预览缩略图 / 文件芯片与移除；发送走多模态 `image_url` parts 与 `userContentWithFiles`（顶层字段 + 1200 字预览），随会话落库。 |
| S-134 图片生成 / 编辑工具 | 已实现（表单确认） | 顶栏「生成图片」抽屉：生成 / 编辑双模式；按 `supports_image_generation` / `supports_image_editing` 过滤图片模型；提示词、尺寸（自动 / 1024×1024 / 1024×1536 / 1536×1024 / 512×512）、数量 1–4、质量 low/medium/high；编辑模式可选 1–4 张参考图（压缩后 data URL）；显式提交即确认并调用 `POST /api/assistant/images/generations|edits`（`session`、`confirmed: true`、带 API Key）；结果写入 assistant tool_call + tool 结果消息并保存会话，图片经 `/api/assistant/images/files/{id}` 读取、可点开大图、可下载；自动触发的 `generate_images` / `edit_images` 工具卡片与桌面回放格式一致。 |
| S-135 工具调用与执行确认 | 部分实现（确认卡 N/A） | 已实现工具调用卡片展示（标签 / 状态「完成 / 失败 / 已取消」/ 自动执行标记 / 成本与高危标记 / 摘要 / 展开参数与结果 / 结果图片）。**N/A**：手机端未移植桌面 19 个工具的执行运行时，`/api/assistant/chat` 不发送 `tools`，因此不做手机端实时工具执行、待确认 / 取消卡片与完全访问自动执行；权限模式设置会保存到网关供桌面使用；图片工具采用表单提交作为显式确认。 |
| S-136 只读 / 写入工具集 | N/A（设置项已可配） | 手机端不执行只读 / 写入工具；设置抽屉可查看并开关全部 19 个工具 ID（与桌面 `ALL_TOOL_IDS` 对齐），持久化到 `/api/assistant/config`。 |
| S-137 助手设置抽屉 | 已实现 | 右上角「设置」抽屉：当前模型 / 调用 Key 跳转；思考等级（跟随模型 + off/none/minimal/low/medium/high/xhigh/max）；权限模式（变更前确认 / 完全访问）；系统提示词开关、编辑、清空恢复默认、保存；标题总结模型 / 提示词保存；19 个工具分组开关、全选 / 全不选、计数；保存串行并 toast。 |
| S-138 历史会话增强 | 部分实现 | 历史抽屉新增标题 / 模型 / ID 搜索、空态区分、单条删除、清空全部二次确认（提示将删除 N 条及关联图片记录）并 toast 删除条数。**N/A**：置顶 / 分组 / 最近 7 天 / 可恢复删除 / 批量选择未做（手机端维持扁平列表范围）。 |
| S-139 工具结果回放 | 已实现 | `replayMessages` 将历史协议消息还原为用户 / 助手 / 工具卡片（助手消息后按 toolCallId 匹配结果）；优先取保存的 `outcome`，兼容旧结果文本推断 done/failed/cancelled；未保存结果标已取消并提示「历史回放不会重新执行」；工具结果图片与孤立图片消息均渲染；旧桌面会话的 `toolCalls` 与 `reasoning` 宽松解析。 |
| S-140 标题自动总结 | 已实现 | 设置抽屉保存 `titleModel` / `titlePrompt`；每轮助手回复保存后调用 `POST /api/assistant/sessions/{id}/title`（带当前 API Key，服务端 `titleGenerated` 幂等短路），成功回写标题与历史列表，失败 toast「标题总结失败」。 |
| S-141 模型选择器增强 | 部分实现 | 保留模型搜索、模型 / Key 选择并持久化；设置抽屉新增思考等级选择与权限模式。**N/A**：模型列表手动刷新按钮、不可用模型高亮校验未新增（仍用已有列表接口加载结果）。 |
| S-142 会话分叉 | 已实现 | 助手消息下方「分叉」按钮：先保存当前会话，再调用 `POST /api/assistant/sessions/{id}/fork`（新 id + `messageId`），载入分叉会话并 toast。 |

## 2. 代码与产物清单

新增：
- `desktop-tauri/mobile/src/core/assistant-chat.ts`：纯逻辑（消息解析 / wire 转换 / 工具回放 / SSE 分帧与流式累积 / 附件限额 / 过滤 / 19 工具与思考等级元数据）。
- `desktop-tauri/mobile/src/core/assistant-media.ts`：File → data URL、按需 WebP 压缩、生成图下载。
- `desktop-tauri/mobile/src/views/AssistantChatParts.tsx`：生成图卡片（加载 / 放大 / 下载）与工具调用卡片。
- `desktop-tauri/mobile/src/views/AssistantSettingsSheet.tsx`：助手设置抽屉。
- `desktop-tauri/mobile/src/views/AssistantImageSheet.tsx`：图片生成 / 编辑抽屉。
- `desktop-tauri/mobile/test/assistant-chat.test.mjs`：24 个纯逻辑单测。

修改：
- `desktop-tauri/mobile/src/core/api-extras.ts`：`AssistantConfig` 补全字段；`getAssistantSession` 解析历史；`saveAssistantSession` 支持 `reasoning`；新增 `deleteAllAssistantSessions`、`summarizeAssistantSession`、`forkAssistantSession`、`generateAssistantImages`、`editAssistantImages`、`loadAssistantImage`；`streamAssistantChat` 改为完整 SSE 分帧 + tool_calls / reasoning 累积与完整性校验，支持 `tools` / `onEvent`（保留 `onDelta`）。
- `desktop-tauri/mobile/src/views/ChatView.tsx`：附件、图片生成入口、工具回放卡片、历史搜索 / 清空、标题总结、分叉、设置抽屉接线、流式重建。
- `desktop-tauri/mobile/src/ui/icons.tsx`：追加 `image` / `file` / `paperclip` / `download` 图标。
- `desktop-tauri/i18n/i18n-src/{en,ja,ko,pt-BR}/assistant.json`：补齐本功能新增文案 33/34 条（含快捷提示词）。
- 重生成产物：`desktop-tauri/ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`、`desktop-tauri/ui/m/mobile.js`、`desktop-tauri/ui/sw.js`（`mobile.css` 无变化）。

## 3. 验证证据（本地实跑）

- `npm --prefix desktop-tauri/mobile run typecheck` → exit 0（`tsc --noEmit` 无错误）。
- `npm --prefix desktop-tauri/mobile run test:unit` → exit 0，`tests 203 / pass 203 / fail 0`（含新增 `assistant-chat.test.mjs` 24 项与 main 上 P1 wave 2a 既有测试）。
- `npm --prefix desktop-tauri/mobile run build` 连续两轮，`tsc --noEmit && vite build` 均成功；两轮后 `desktop-tauri/ui/**` SHA-256 全量比对差异 0（`HASH_DIFF 0 []`）；产物：`ui/m/mobile.js` 1,194.91 kB（gzip 340.09 kB）、`ui/m/mobile.css` 30.93 kB。
- `node desktop-tauri/i18n/build.mjs` → 产出 23 域、5 语言共 15 个文件（含 opencc 生成 zh-Hant）。
- `node scripts/i18n-check.mjs --max-missing 0` → exit 0，缺译 0。
- 关键产物 SHA-256：
  - `ui/m/mobile.js` `82999dc7256c3f1c64dea451fe51f94ee722c27442dacb02a6b3c0f6b03fb9a7`
  - `ui/sw.js` `3d1338f62074b3a809443c3c9b3e9ff82e6960642ea93248751e3e80980c0dd1`
  - `ui/i18n/combined/en.js` `507d232ccd12de8a53c8327f76a4d753ce8711a388b3099953633db5cbc7947e`
  - `ui/i18n/combined/zh-Hant.js` `43009d37fa8f9cdb32583532fcfea3aa60d1d2ec61fceb000ff1116db3b88ecf`

## 4. 已知边界

- 纯逻辑与构建已验证；未启动真实网关进行端到端界面点击与真实图片上游调用（**NOT RUN**，无隔离运行环境/上游 Key）。
- 手机端实时工具执行、桌面 15 工具运行时与确认卡为 **N/A**（见 S-135 / S-136），但工具回放、设置开关、图片生成 / 编辑走真实既有网关接口。
- 图片下载沿用现有 `ModelTestImageView` 的 `<a download>` 方式，iOS WKWebView 是否弹出保存面板取决于宿主 WebView 行为。
- `reports/dev-chat-enhance.md` 为唯一文档产物；未改 `docs/`。
