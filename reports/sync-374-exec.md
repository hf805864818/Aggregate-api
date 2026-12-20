# 上游 v3.7.4 差异同步执行报告（oem 保护版）

- 方案：`reports/sync-374-plan.md` ｜ 差异报告：`reports/upstream-diff-374-oem3.md`
- 执行：4 个子代理（sync-tauri / sync-ui-a / sync-ui-b / sync-docs）+ 主代理收尾修补，全部只改本地工作树，未推送、未改版本号。

## 已完成批次

### W1+W2（sync-tauri）
- `desktop-tauri/src-tauri/src/bridge.rs`：追加 8 个包装（getFingerprintRecords/saveFingerprintRecord/deleteFingerprintRecord、getRoutingStickyCandidates/rebindRoutingSticky、stopCheckinAll/startCheckinAll/getAccountsCheckinStatus）；原 1345→1358 行，纯增 13 行。
- `desktop-tauri/src-tauri/server/src/web_shim.rs`：对应 8 个包装 + POST 白名单 `/api/accounts/checkin/start|cancel`；2911→2926 行。
- `desktop-tauri/src-tauri/src/remote/desktop_launch.rs`：补齐 warnings 6 处（结构体字段/状态 JSON/parse_remote_warnings/prepare/构造/恢复），1011→1045 行，与上游逐行 0 差异。
- 验证：`cargo check -p agent2api-server --tests` EXIT=0（19m03s）；Tauri 主 crate 因 WSL 缺 glib/gobject 系统库 NOT RUN（rustc 单独 parse 无语法错误）。
- 改名说明：上游 bridge/web_shim 里 `getCheckinStatus` 被重复定义（旧 /api/checkin/status 被新 /api/accounts/checkin/status 覆盖）；我方保留旧名，把 accounts 状态方法命名为 `getAccountsCheckinStatus`。已同步修补 `checkin-store.ts` 与 `checkin-run-result.test.ts` 调用（见下）。

### W3+W4+W5（sync-ui-a + sync-ui-b + 主代理收尾）
- UI 六组 P0：模型定价按积分成本模式（model-pricing.ts / model-pricing-dialog.tsx / models-drawer-tabs.tsx / models-cells.tsx / models-page.tsx）；行为指纹持久化+列（model-fingerprint-store.ts / models-panel-state.ts / model-test-dialog.tsx / models-batch-test-dialog.tsx / models-cells / models-page）；会话粘滞强制改绑（routing-sticky.tsx / routing-types.ts + ui/css/page-routing.css）；路由成员账号范围（routing-types / routing-group-form / group-dialogs / group-panel / member-card / group-state）；原文 RAW 导出（新增 requests/request-raw-export.ts + request-raw-panes.tsx / request-detail.tsx）。
- UI P1：限流器 time_window/deprioritize（accounts-limiter-types/condition/model/status、accounts-dialog-limiter、accounts-update、accounts-panels）；签到后台一轮+停止+进度（checkin-store.ts、checkin-center-tab.tsx、checkin-onboarding.ts、bounded-run.ts）；插件最近更新（ui-shared/plugins-store.tsx、plugins-rows/toolbar/cards/gallery-pane/collectors-pane/page、scheduled-jobs-page、ui-shared/task-plugins-section）；requests-page 滚动恢复；login-page autocomplete；models-batch-test-helpers failedDisableTargets；plugin-desktop-launch.ts / -dialog.tsx / accounts-desktop-launch.tsx warnings+onRelogin。
- W5 上游单测 10 个 + 2 个新源码（bounded-run.ts、requests/request-raw-export.ts）全部补齐。
- 收尾补齐：`ui/css/page-gateway.css`（从上游重建并保留我方 OEM 列宽：c-model 22%、c-pricing 12.5%、c-spec 13.5%、c-alias 39%）；`ui/css/mobile.css` 补 `td.cell-fingerprint` 网格规则（行 6，alias 7、act 8）；`ui/css/page-logs.css` 补 `overflow-anchor: none`；`login-auth.test.tsx`、`models-batch-test.test.ts`、`models-batch-test-helpers.ts` 与上游对齐。
- 结果：ui-islands/src 相对上游 only_upstream=0，双端不同只剩 3 个有意的 OEM 补丁（checkin-store.ts、checkin-run-result.test.ts、model-pricing-dialog.tsx 的 className 1 行）；ui-shared 0 差异；ui/css 仅 page-gateway.css 保留 4 处列宽 OEM 调整。

### W6（sync-docs + 主代理）
- `tauri.conf.json`：补 `plugins.deep-link.desktop.schemes: ["agent2api"]`（版本仍 3.7.4-oem.3）。
- `docs/provider-plugins.md`、`docs/plugin-development.md`：补齐上游 3.7.4 协议变更记录（sanitize_rules、3.6.11-beta.1 图片通道、3.7.3 presence_file/keyring），现与上游逐字节一致。
- 六份 `docs/install*.md`：补 `AGENT2API_TLS_CERT/KEY` 行、HTTPS 专节、APK 措辞；保留我方 `AGENT2API_PLUGIN_MIRROR`。
- `.github/workflows/frontend-artifacts.yml`：追加 `node desktop-tauri/i18n/check.mjs` 步骤。
- 根 `package-lock.json` 两处 `3.6.6-oem.1` → `3.7.4-oem.3`。
- i18n：清掉 check.mjs 报的 17 条多余废键（pt-BR/accounts 7 条 #one、zh-Hant assistant/models 各 1、ja/ko/pt-BR settings 各 2、ko/pt-BR tasks 各 1），重建 i18n 产物；`i18n-check --max-missing 0` 与 `check.mjs` 均通过（缺译 0、键集合 100% 齐平）。

## 本地验证汇总

| 检查 | 结果 |
|---|---|
| `cargo check -p agent2api-server --tests` | EXIT=0（sync-tauri） |
| `node scripts/i18n-check.mjs --max-missing 0` | EXIT=0（缺译 0） |
| `node desktop-tauri/i18n/check.mjs` | EXIT=0（键齐平/占位符正常） |
| `sh scripts/security-gates.sh` | EXIT=0 |
| `bash scripts/audit-secrets.sh` | CLEAN（findings 0） |
| ui-islands/src vs 上游 | only_upstream=0，diff=3（均为有意 OEM/改名补丁） |
| ui-shared vs 上游 | 0 差异 |
| ui/css vs 上游 | only_upstream=0，page-gateway.css 保留 4 处列宽 OEM |
| Tauri 主 crate cargo check | NOT RUN（WSL 缺 glib/gobject 系统库） |
| ui-islands vitest / tsc | NOT RUN（本地无 ui-islands/node_modules；仅 ts.transpileModule 语法检查 + 简化 tsc） |
| desktop-tauri/ui/islands/** 构建产物 | 未改（需 CI frontend-artifacts 重建） |

## 未改动（OEM 红线与未同步范围）

- `desktop-tauri/mobile/**`、`platform/**`、server OEM 独有 26 文件与 OEM 改动（li 见 `docs/oem-sync-protected.md`）未触碰。
- `desktop-tauri/ui/m/**`、`ui/sw.js` 构建产物未改；server 75 个差异仍全部是 OEM 既有差异。
- 版本号未改（仍 3.7.4-oem.3），未提交、未推送、未打 tag。

## 回滚点

- `_rel372c/_w6_backup/`（W6 文档/配置备份）、`_rel372c/_bak_w1w2/`（W1/W2 三个 Rust 文件）、`_syncb/orig/`（sync-ui-b 备份）、`_sync_ui_a_bak/`（sync-ui-a 备份）。
- 各子代理报告：`reports/sync-374-tauri.md`、`sync-374-ui-a.md`、`sync-374-ui-b.md`、`sync-374-docs.md`。

## 后续发版（待用户确认）

- 建议由用户确认新版本号（如 `3.7.5-oem.1` 或 `3.7.4-oem.4`）与更新日志，再走 release-flow：改 10 处版本号 → 重建 `ui/m/**`（mobile 产物）与 i18n → 推 main + tag → 等 CI（frontend-artifacts 会在 CI 重建 ui-islands 产物）→ 发 Release。
- 注意：`ui/islands/**` 构建产物必须在有 ui-islands node_modules 的 CI 环境重建，提交前不要手改这些产物；若本地直接提交，`frontend-artifacts` 会先重建再比对。
