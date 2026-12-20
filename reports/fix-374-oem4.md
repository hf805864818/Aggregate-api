# 3.7.4-oem.4：上游 v3.7.4 缺失功能同步 + 修复更新提示误报上游 3.7.4

## 1) 上游 v3.7.4 缺失前端/桥接同步（oem 保护）
- W1+W2：`desktop-tauri/src-tauri/src/bridge.rs`、`server/src/web_shim.rs` 补 8 个 API 包装（指纹记录三件套、路由粘滞候选/改绑、后台签到 start/cancel/status）与 POST 白名单；`src/remote/desktop_launch.rs` 补 `warnings` 字段/解析/透传（与上游逐行一致）。`getAccountsCheckinStatus` 为 OEM 改名（旧 `getCheckinStatus` 保留 `/api/checkin/status`）。
- W3/W4/W5（ui-islands/ui-shared）：模型定价「按积分」成本模式、行为指纹持久化+指纹列、会话粘滞「强制改绑」、路由成员账号范围 `all/selected`、限流器 `time_window`/`deprioritize`、签到后台一轮+停止+进度、插件最近更新排序/更新时间、请求 RAW 报文导出 JSON、requests 滚动恢复、login autocomplete、`bounded-run.ts`、`request-raw-export.ts` 及 10 个上游单测；`ui/css/page-gateway.css`/`mobile.css`/`page-logs.css` 补上游样式（保留 OEM 列宽 22%/12.5%/13.5%/39%）。
- W6：`tauri.conf.json` 补 deep-link schemes；`docs/provider-plugins.md`、`docs/plugin-development.md` 补上游协议记录；六份 `docs/install*.md` 补原生 HTTPS（TLS_CERT/KEY）说明（保留 `AGENT2API_PLUGIN_MIRROR`）；`frontend-artifacts.yml` 追加 `node desktop-tauri/i18n/check.mjs`；根 `package-lock.json` 版本对齐；清理 17 条多余 i18n 废键。
- 未触碰 mobile/**、platform/**、server OEM 独有 26 文件、OEM 改动（lanPanel/model_test_key/系统提示词/forward_assistant_chat/Info.plist 权限/上传策略/构建产物）。
- 验证：cargo check -p agent2api-server --tests EXIT=0；tsc/vite/单测 704/704；i18n-check 0 缺译；check.mjs 通过；security-gates EXIT=0；audit-secrets CLEAN。

## 2) 修复更新提示误报「发现新版本 3.7.4」
- 根因：`core/update/mod.rs` 的 `UpdateManager::new` / `resolve_repository` 采信了官网 `app.json` 里的 `repo = Agent2Builder/agent2api-releases`（覆盖了 OEM_REPO），OEM 手机端 `3.7.4-oem.3` 与上游 `v3.7.4` 按 semver 比较时 `3.7.4 > 3.7.4-oem.3`（无预发布段一侧更大），于是误报「发现新版本 3.7.4」。`OEM_REPO`/`update_repo()` 此前在 3.7.3-oem.7 的同步中丢失接线（dead_code 警告），SECURITY-BACKLOG S-26 的「更新源钉到本 fork」未生效。
- 修复（server）：
  - `update/mod.rs`：`new()` 与 `resolve_repository()` 只认 `version::update_repo()`（`AGENT2API_UPDATE_REPO` → `OEM_REPO=hf805864818/Aggregate-api`），官网策略里的 `repo` 不再采信（仅采信强制更新规则）；`build_check_result` 加 OEM 归属过滤 `is_oem_release(release)`，非 OEM 版本按「无候选」；`global_check_key` 同步用 `update_repo()`；重导出 `update_repo`/`is_oem_release`/`is_oem_version`。
  - `update/check.rs`：新增 `oem_gate()`，`fetch_release` 的 CDN 列表分支与 GitHub 单对象分支进入 `into_fetched_release` 之前统一过滤，非 OEM 发布不进缓存、不记校验值。
- 修复（桌面壳）：`src/client_update.rs` 的 `parse_app_index` 强制以 `update_repo()` 覆盖官网 `repo`；`fetch_release` 两个出口加 `oem_release_gate`。
- 效果：OEM 客户端只认 OEM 归属（`oem-v*` / `-oem.N`）的发布，不再把上游 `3.7.4` 当作升级目标；官方更新源 `agent2api.dev` 仅代理 Agent2Builder 仓库，`OEM_REPO` 查询 404 时按「无更新」安全失败。手机端与桌面壳同源修复。
- 版本号 10 处 + 根 package-lock 升级为 `3.7.4-oem.4`；重建 mobile.js/sw.js（嵌入 3.7.4-oem.4）；`i18n-check --max-missing 0` / `check.mjs` 通过。
