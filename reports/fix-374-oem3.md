# 3.7.4-oem.3：5 个移动端文件冲突合并 + 拍照闪退/文件上传/系统提示词修复

## 1) 移动端 5 个冲突文件手工合并（OEM + 上游 v3.7.4 同时保留）
- `store.ts`：保留 OEM 本地网关自动启动/重试/deferRefresh/身份切换清理，合入上游 `keysMutationSeq`/`setKeysData`/`getKeysMutationSeq`、`fetchSession(accountsIndex/iconsRev/quiet)` 会话缓存、`upsertServer` targetChanged 逻辑。
- `AccountsView.tsx`：保留 OEM 预热横幅/分组筛选/隐藏账号/排序/今日消耗/连接数轮询/分页，合入上游按提供商折叠/展开、折叠记忆(`COLLAPSED_PROVIDERS_KEY`)、折叠全部、`querySeqRef` 防串、分组头按钮。
- `DashboardView.tsx`：保留 OEM 报表统计链路，合入上游 KPI loading/失败重试、`checkinStoppedNote` 签到停止提示、切服重置。
- `ForwardingSheets.tsx`：保留 OEM 映射别名按平台前缀/模型范围配置，合入上游 KeyEditorSheet 分组账号选择/搜索/全选/折叠、缓存失效、`keysMutationSeq`、`AbortController`+序号防串。
- `KeysView.tsx`：保留 OEM 删除确认/角色/CC Switch 导入，合入上游 `keysData` 缓存、loading/失败重试、防串请求、写操作 mutation、克隆确认。
- `api.ts`：`fetchSession` 合并上游参数并新增 `quiet` 支持 OEM 无凭据 401 不弹门禁。

## 2) 修复「Take Photo」闪退
- 根因：iOS `Info.plist` 缺少相机/相册用途说明，WKWebView 触发系统拍照时被 iOS 终止（无 `NSCameraUsageDescription`）。
- 修复：补充 `NSCameraUsageDescription`、`NSPhotoLibraryUsageDescription`、`NSPhotoLibraryAddUsageDescription`、`NSMicrophoneUsageDescription`。

## 3) 解除文件上传类型/大小限制
- `assistant-chat.ts`：非图片任意文件均接受（不再仅 .json/.info）；`MAX_TEXT_FILE_BYTES` 解除（不再 0.5MB 跳过）。
- `ChatView.tsx`：`accept='*/*'`；文本文件按 UTF-8 读取，二进制文件（zip/pdf 等）自动转 base64 保存为附件；超过 0.5MB JSON 不再拦截；单测更新。
- `AssistantTextFile` 增加 `binary/mime`，序列化/历史解析保留。

## 4) 系统提示词
- `assistant_config.rs`：`MAX_SYSTEM_PROMPT_CHARS = usize::MAX`，解除助手系统提示词字数限制（原 32000）。
- `upstream/mod.rs` 新增 `forward_assistant_chat`（`preserve_system_prompt=false`）；`api/assistant.rs` 对话改为调用它，使「设置 → 系统提示词」的网关提示词规则（custom/append/替换/追加）同样作用于 App 内对话，而分类器/标题总结仍保持 `forward_assistant`（preserve=true）。
- App 内「助手设置 → 系统提示词」仍通过 `AssistantConfig::system_prompt()` 注入（开关开启即注入，不依赖工具勾选）。

## 本地验证
- `cargo check -p agent2api-server --tests`：EXIT=0
- 移动端 `tsc --noEmit` / `vite build`：EXIT=0；单测 704/704
- `i18n-check --max-missing 0`：缺译 0；security gates 通过；audit-secrets CLEAN
- 5 个合并文件无冲突标记
