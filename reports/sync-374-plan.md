# Aggregate-api 上游 v3.7.4 差异同步方案（oem 保护版）

- 依据：`reports/upstream-diff-374-oem3.md`（差异报告，2026-12-20）
- 上游基线：`aimod-cc/Agent2API` v3.7.4 `ba2afa31` ｜ 我方基线：`fd3fb40a`（3.7.4-oem.3）
- 原则：**只改“上游有、我方缺”的文件/区域；OEM 定制功能与已修复 bug 一律不动**。每个改动产出 `MODIFIED / DIFF / VERIFICATION / ROLLBACK`。
- 本方案**不自动发版**：完成后由用户确认版本号与更新日志，再走 release-flow 推 main/tag/Release。

## 0. OEM 保护红线（同步时禁止触碰）

| 保护对象 | 位置 | 保护规则 |
|---|---|---|
| 手机端 OEM 定制 172 文件 + 手机端测试 57 文件 + 原生插件 10 文件 | `desktop-tauri/mobile/**` | 不替换整文件；仅允许“添加”上游缺失函数/字段，禁止删改 OEM 已实现块 |
| 本机网关平台 crate | `platform/**`（59 文件） | 完全不动 |
| server OEM 独有 26 文件 | `api/backup.rs`、`api/profiles.rs`、`api/usage_stats.rs`、`api/plugin_store.rs`、`core/backup.rs`、`core/profiles.rs`、`core/plugin_host/store.rs`、`bundled.rs`、`script/host_qjs.rs`、`script/host/*`、`schema_v57/v58`、`request_stats/usage_report.rs`、`assets/plugin-store/*` | 完全不动 |
| server OEM 改动 | `http.rs` A2A 标记、`model_access.rs` model_test_key_required、`system_info.rs` set_lan_panel、`accessors.rs` lan_panel_*、`server/mod.rs` ui_hosted、`assistant_config.rs` MAX_SYSTEM_PROMPT_CHARS=usize::MAX、`assistant.rs` forward_assistant_chat、`preflight.rs` A2A-SECRETS-ALLOW、`provider_loop/*` crate 绝对路径、`discovery.rs`、`monitor.rs`、`Cargo.toml` iOS sysinfo/rquickjs-sys 拆分 | 不动（差异报告已确认 server 无功能缺口） |
| 移动端修复 | `Info.plist` 相机/相册/麦克风权限；`assistant-chat.ts`/`ChatView.tsx` 任意文件上传+取消 0.5MB 上限；`store.ts`/`Api.ts` quiet、本地网关自动启动 | 不动 |
| 构建产物 | `desktop-tauri/ui/m/**`、`ui/sw.js`、`ui/i18n/**` | 只有在 ui-islands 源码改动后才重建；重建前必须确认无未提交 OEM 源码混入 |
| 工作流/脚本 | `.github/workflows/*`（11 个 OEM 工作流）、`scripts/*`、`reports/*`、`docs/oem-*.md` | 只允许追加，不删 |

## 1. 现状评估（本项目此刻）

- 两仓同哈希 2587；双端不同 319（源码 185）；仅我方 408（全为 OEM）；仅上游 38（12 源码/单测 + 26 构建 chunk）。
- 服务端 Rust、手机端：**无需同步**（差异报告已逐条判定等价/超集）。
- 真实缺口集中在 **ui-islands/ui-shared 前端**（6 组功能 + 若干细节 + 12 个上游文件/单测）与 **Tauri bridge/web_shim/remote**（8 包装 + warnings）；CI/文档为轻度滞后。
- 关键制约：我方仓库没有 `desktop-tauri/ui-islands/node_modules`（本地无法重建 ui-islands）；改动 ui-islands 源码后必须由 CI `frontend-artifacts` 在同源环境重建产物，否则 `frontend-artifacts` 会因 `ui/islands/**` 与源码不同源而失败（上次 `frontend-artifacts` 曾因此红，修复方式是重建 `mobile.js/sw.js`）。

## 2. 同步批次（Wave）与执行主体

| Wave | 范围 | 改动文件（我方） | 来源 | 风险 | 负责 |
|---|---|---|---|---|---|
| W1 | Tauri bridge / web_shim 8 包装 + POST 白名单 | `desktop-tauri/src-tauri/src/bridge.rs`、`server/src/web_shim.rs` | 上游 v3.7.4 新增行 | 低（纯追加） | 子代理 sync-tauri |
| W2 | 远程桌面启动 warnings（Rust） | `desktop-tauri/src-tauri/src/remote/desktop_launch.rs` | 上游 :121/:208/:382-406/:617/:647/:795/:1024 | 低（新增字段+解析） | 子代理 sync-tauri |
| W3 | UI 六组功能（P0） | `ui-islands/src/islands/{model-pricing.ts, model-pricing-dialog.tsx, models/models-drawer-tabs.tsx, models-cells.tsx, model-fingerprint-store.ts, models-panel-state.ts, models-page.tsx, model-test-dialog.tsx, models-batch-test-dialog.tsx, routing-sticky.tsx, routing-types.ts, routing-group-form.tsx, routing-group-dialogs.tsx, routing-group-panel.tsx, routing-member-card.tsx, routing-group-state.ts, request-raw-panes.tsx, request-detail.tsx, requests/request-raw-export.ts(新)}` + `ui-shared/plugin-desktop-launch.ts` / `plugin-desktop-launch-dialog.tsx` / `plugins-store.tsx` / `task-plugins-section.tsx` + `ui-islands/src/islands/accounts-desktop-launch.tsx` | 上游 v3.7.4 整文件（以对方为底，保留我方 OEM hunk） | **中高**（OEM 指纹卡片布局、插件商城已安装板块、账号折叠等需三方合并） | 子代理 sync-ui-a / sync-ui-b |
| W4 | UI P1 其余 | `accounts-limiter-{types,condition,model,status}.tsx`、`accounts-dialog-limiter.tsx`、`accounts-update.ts`、`checkin-store.ts`、`checkin-center-tab.tsx`、`checkin-onboarding.ts`、`bounded-run.ts(新)`、`plugins-rows.ts`、`plugins-toolbar.tsx`、`plugins-cards.tsx`、`plugins-gallery-pane.tsx`、`plugins-collectors-pane.tsx`、`plugins-page.tsx`、`scheduled-jobs-page.tsx`、`requests-page.tsx`、`login-page.tsx`、`models/models-batch-test-helpers.ts`、`models-panel-state.ts`（如上） | 上游 v3.7.4 对应文件 | 中 | 子代理 sync-ui-a / sync-ui-b |
| W5 | 上游单测（10 个 + 2 个源码文件） | `ui-islands/src/islands/{bounded-run.test.ts, checkin-onboarding.test.ts, checkin-run-result.test.ts, model-fingerprint-store.test.ts, model-pricing.test.ts, plugins-rows.test.ts, requests-page.test.tsx, requests/request-raw-export.test.tsx, routing-member-scope.test.ts, routing-sticky.test.tsx}`、`requests/request-raw-export.ts`、`bounded-run.ts` | 上游 only_upstream | 低 | sync-ui-a |
| W6 | 配置/文档/CI（P2） | `desktop-tauri/src-tauri/tauri.conf.json`（deep-link schemes）、`docs/provider-plugins.md`、`docs/plugin-development.md`、`docs/install*.md`×6、`packaging/linux/agent2api.env.example`、`.github/workflows/frontend-artifacts.yml`（加跑 check.mjs）、根 `package-lock.json` 版本两处 | 上游 v3.7.4 | 低 | 子代理 sync-docs |

## 3. 逐项执行细节

### W1 bridge / web_shim（最小、先做）
1. `bridge.rs`：按上游 `bridge.rs:441-443`、`:498-499`、`:661-665` 追加 8 个方法（`getFingerprintRecords`/`saveFingerprintRecord`/`deleteFingerprintRecord`、`getRoutingStickyCandidates`/`rebindRoutingSticky`、`stopCheckinAll`/`startCheckinAll`/`getCheckinStatus(/api/accounts/checkin/status)`）。保持文件现有 OEM 段落（如既有方法顺序）不动，仅插入。
2. `server/src/web_shim.rs`：按上游 `web_shim.rs:2112-2114`、`:2201-2202`、`:2281-2286` 追加 8 个包装；`web_shim.rs:733` 的 POST 白名单加入 `/api/accounts/checkin/start`、`/api/accounts/checkin/cancel`。
3. 验证：`) cargo check --manifest-path desktop-tauri/src-tauri/Cargo.toml -p agent2api-server` 与 `cargo test --no-run`；再 `cargo check --manifest-path desktop-tauri/src-tauri/Cargo.toml`（Tauri 主 crate，确保 bridge 注入脚本模板转义正确）。
4. 回滚：`Copy-Item bridge.rs.bak` 等。

### W2 远程桌面启动 warnings
- 以 `_cmp_upstream/desktop-tauri/src-tauri/src/remote/desktop_launch.rs` 为准，在我方对应文件做**只增不改**的 6 处 hunk：结构体 `warnings: Vec<local::LaunchWarning>`、状态 JSON、`parse_remote_warnings()`（≤8 条/ code 小写+数字+`_-`≤64 / message≤512 / action 仅 `relogin`）、`prepare()` 解析、构造、恢复路径 `Vec::new()`。
- 不要动 `local::LaunchWarning` 定义（我方 `desktop-tauri/src-tauri/src/remote/local.rs` 应与上游一致，先核对）。
- 验证：`cargo check` Tauri 主 crate + `cargo test -p agent2api-server` 相关用例。

### W3/W4 UI（核心，必须三方合并）
- 基准取 `_cmp_upstream/desktop-tauri/ui-islands/src/islands/<rel>`（v3.7.4 全量），逐个与我方 `_cmp_ours/.../<rel>` 做 diff，列出我方 OEM 改动 hunk（重点：`models-fingerprint.tsx` 卡片布局、`plugins-*.tsx` 已安装板块与 segmented 横滑、`accounts-*` 折叠分组、`routing-*` OEM 样式、`login-page` 自动填充、`requests-page` 滚动）。
- 合并顺序：先 W3 的 P0（model-pricing → fingerprint → sticky → request-raw-export），再 W4。每个文件合并后跑 `tsc`（ui-islands 目录，若有依赖）或至少语法自检。
- **不要新建/替换 `desktop-tauri/ui/islands/**` 构建产物**：本地产物由 CI `frontend-artifacts` 重建。若本地无法重建，需在 PR/提交说明中注明“ui-islands 源码已改，产物待 CI 重建”。
- 新增文件（`bounded-run.ts`、`requests/request-raw-export.ts`、10 个测试）直接按上游拷入。

### W6 配置/文档/CI
- `tauri.conf.json`：在 `plugins` 下补 `deep-link` 的 `desktop.schemes: ["agent2api"]`（保留我方现有 plugins 节点，不整段覆盖）。
- `docs/provider-plugins.md`：按上游 2.2 节 `sanitize_rules`、3.6.11-beta.1 图片通道、3.7.3 `presence_file`/`keyring` 三段追加到「协议变更记录」。
- `docs/plugin-development.md`：追加 3.7.3 presence_file 段与 3.6.11 sanitize_rules 段。
- 六份 `docs/install*.md`：补 `AGENT2API_TLS_CERT/KEY` 行与 HTTPS 专节、改 install.md:388 措辞；`packaging/linux/agent2api.env.example` 补 TLS 示例。**保留**我方 install.md:168 的 `AGENT2API_PLUGIN_MIRROR`。
- `.github/workflows/frontend-artifacts.yml`：在现有 `node scripts/i18n-check.mjs --max-missing 0` 之后追加 `node desktop-tauri/i18n/check.mjs`（与上游 `npm --prefix desktop-tauri/i18n run check` 等价）。
- 根 `package-lock.json` 两处 version 从 `3.6.6-oem.1` 对齐到当前版本（由 bump 脚本统一，不在本批手改多文件）。

## 4. 冲突与风险控制

- **冲突判定**：任何文件只要出现我方 OEM 特有块（`A2A-` 标记、`model_test_key_required`、`lanPanel`、`forward_assistant_chat`、`Info.plist` 相机权限、`assistant-chat.ts` 上传策略、`mobile/**` 定制），冲突时一律「ours 先、theirs 后」手工合并，禁止 `--theirs` 整文件覆盖。
- **验证门禁**（每批完成必跑）：
  - `cargo check -p agent2api-server --tests` / `cargo check`（Tauri 主 crate）EXIT=0
  - ui-islands：有依赖则 `npm run build` + `vitest`（若 CI 可跑）；无依赖则做 TS 语法/符号自检并在报告注明 `NOT RUN`
  - `sh scripts/security-gates.sh`、`bash scripts/audit-secrets.sh`、`node scripts/i18n-check.mjs --max-missing 0`、`node desktop-tauri/i18n/check.mjs`
  - 回归清单：手机本机网关/网页管理面板/模型测试/插件商城/系统提示词 5 条链路（见 `docs/oem-sync-protected.md`）。
- **不触碰**：`mobile/**` 任何 OEM 文件、`platform/**`、server OEM 独有 26 文件、`ui/m/**` 与 `ui/sw.js`（除非明确重建）。
- **提交粒度**：W1+W2 一个提交；W3+W4+W5 一个提交（ui-islands 源码）；W6 一个提交；提交信息写清「同步上游 v3.7.4 缺失前端/桥接，OEM 未改」。

## 5. 交付与验收

1. 每批改动附 `reports/sync-374-*.md`（模式、文件清单、验证输出、回滚点）。
2. 全部完成后重跑差异对比（`_cmp_upstream` vs 新树），确认 missing 清单从 P0 归零。
3. 验收通过后，由用户确认版本号（建议 `3.7.5-oem.1` 或 `3.7.4-oem.4`）与更新日志，再走 release-flow：改版本号 → 重建产物 → 推 main/tag → 等 CI → 发 Release。

## 6. 任务分派（本轮委派）

| 子代理 | 负责 | 输出 |
|---|---|---|
| sync-tauri | W1 + W2（bridge.rs / web_shim.rs / remote/desktop_launch.rs） | 补丁 + `reports/sync-374-tauri.md` |
| sync-ui-a | W3 模型定价 + 指纹持久化 + 请求 RAW/导出 + W5 相关单测与新增文件 | 补丁 + `reports/sync-374-ui-a.md` |
| sync-ui-b | W3 sticky 改绑 + 路由成员账号范围 + W4 限流器/签到/插件更新/其它 | 补丁 + `reports/sync-374-ui-b.md` |
| sync-docs | W6 配置/文档/CI/版本 | 补丁 + `reports/sync-374-docs.md` |

> 注意：子代理都只在本地工作树（`_rel372c/Aggregate-api-main`）修改并验证，**不推送、不打 tag、不动版本号**；由主代理汇总后统一提交并等待用户发版确认。
