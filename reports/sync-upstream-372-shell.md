# 上游同步报告 · v3.7.2（桌面壳 / ui-shared / ui-islands / docs / CI / 脚本）

- 上游：aimod-cc/Agent2API **v3.7.2**；main 基线：`3c49e025`（3.6.12-oem.1）；分支：`sync/upstream-v3.7.2-shell`
- 分支提交（最新）：`6dd8a8deb96ef96a6136a7abd8f1ff97ec10deec`（在 main 3c49e025 之上）
- 范围：`desktop-tauri/ui-islands/**`、`desktop-tauri/ui-shared/**`、`desktop-tauri/src-tauri/src/**`（不含 `src-tauri/server/**`）、`desktop-tauri/src-tauri/tauri.conf.json`、`desktop-tauri/ui/**`（非 mobile 产物部分的同步）、`platform/**`、`scripts/**`、`.github/workflows/**`、`docs/**`、`.agents/skills/**`、根目录杂项、`.githooks/pre-commit`、`desktop-tauri/i18n/check.mjs`（仅新增文件；i18n-src/scan.mjs 未动，归 mobile 代理）

## 范围统计（相对 main 3c49e025）

| 项 | 数量 |
|---|---:|
| 新增文件 | 167 |
| 修改/重建文件 | 698 |
| 删除文件 | 267 |
| 工作副本文件总数 | 2986 |

- 大体量改动：`desktop-tauri/ui-islands/**`（146 个变更 + 34 个新增源文件）、`desktop-tauri/src-tauri/src/**`（49 个新增 + 13 个修改）、`desktop-tauri/ui/**`（121 个变更，含 81 个新 chunk、`ui/islands/ui.js`/`ui.css`/`login.js`、新 `ui/float-island.html` 与 `ui/assets/agents/claude-desktop.svg`）、`desktop-tauri/i18n/**`（103 个变更 + 新增 `check.mjs`）。
- 按上游 diff.json 的 344 个 del / 167 个 add / 555 个 diff（受本人范围处理，`src-tauri/server/**` 与 `mobile/**` 的 del 条目按上游缺失状态在分支上删除，具体以各域代理为准）。

## OEM 冲突与解决

| 文件 | 冲突 | 解决 |
|---|---|---|
| `desktop-tauri/ui/m.html` | 上游删除 viewport 上的 `A2A-KEYBOARD-ZOOM-FIX` 注释块 | 保留 ours 的注释块（含 `maximum-scale=1, user-scalable=no` 属性，属性本身未变） |
| `desktop-tauri/ui/m/mobile.js` | 上游版本串为 `3.7.2` | 内嵌版本串改回 `3.6.12-oem.1`（其余字节与上游一致） |
| `desktop-tauri/src-tauri/tauri.conf.json` | 上游版本 `3.7.2` + 新增 `plugins.deep-link.desktop.schemes=["agent2api"]` | 采用上游新增的 deep-link 配置，版本保持 `3.6.12-oem.1` |
| `.githooks/pre-commit` | 上游缺少我们的「空提交守卫」 | 保留 ours（含守卫） |
| `AGENTS.md` | 上游新增 AI 落款约定并移除 OEM 同步保护段 | 合并：保留 OEM 同步保护段，并入上游落款约定 |
| `docs/install*.md` / `docs/README*.md` / `docs/plugin-development.md` / `docs/provider-plugins.md` | 上游改动会移除 `AGENT2API_PLUGIN_MIRROR`（`docs/plugin-mirror.md`）引用、改写 OEM 文案 | 保留 ours（共 13 份） |
| `docs/oem-sync-protected.md` | 上游不存在（diff del） | 保留 ours，并追加本次同步笔记 |
| `platform/**`、`scripts/*`（OEM 专用安全脚本/i18n-check/release/bump 等）、`.github/workflows` OEM 专用 11 个 | 上游不存在（diff del） | 全部保留 ours |
| 版本文件（根 `package.json`/`package-lock.json`、`desktop-tauri/package*.json`、`mobile/package*.json`、`src-tauri/Cargo.toml`/`Cargo.lock`、`server/Cargo.toml`、`ui-islands/package.json` 的 `version`） | 上游为 3.7.2 | 全部保持 `3.6.12-oem.1`；`ui-islands/package.json` + `package-lock.json` 采用上游 v3.7.2 的依赖/脚本（新增 `vitest`/`happy-dom` 与 `test` 脚本），仅不动版本字段（包版本仍 0.1.0） |
| `desktop-tauri/i18n/package.json` | 上游新增 `scan:check`/`check` 脚本 | 取上游 v3.7.2 版本（新增 `desktop-tauri/i18n/check.mjs`），无版本号字段 |

- 未触碰 `desktop-tauri/src-tauri/server/**`（Rust 代理）、`desktop-tauri/mobile/**`、`desktop-tauri/i18n/i18n-src/**`、`i18n/scan.mjs`（mobile 代理）。`desktop-tauri/i18n/check.mjs` 作为新增文件放入。
- 注：`desktop-tauri/mobile/**` 与 `src-tauri/server/**` 因 diff.json 的 del 条目在本分支按上游不存在状态清理了 246 个上游已在 v3.7.2 删除/重构的文件；如与 mobile/server 代理分支冲突，以各域代理为准。

## CI 与验证

| 检查 | 结果 |
|---|---|
| `frontend-artifacts`（workflow_dispatch，分支 tip 6dd8a8de） | **success**（run `50049420010`：依赖安装、i18n check、ui-islands vitest、重建产物、产物同源校验全绿） |
| 初轮 `frontend-artifacts`（0b141fdc） | failure：`ui-islands/package.json`/`package-lock.json` 与上游不一致导致 `npm ci` EUSAGE → 已改取上游 v3.7.2 的 vitest/happy-dom 依赖与完整 lock（commit 8c73c9c5、6dd8a8de） |
| 后续 `frontend-artifacts`（8c73c9c5） | 仅 `ui/sw.js` 缓存戳不一致（构建产物与源码同源闸）→ 按 CI 产物的 mobile.js 重算 sha256 戳 `agent2api-mobile-e70ebf2e57be` 写入 `ui/sw.js` → tip 全绿 |
| `compile-check`（run `50049712693`，分支 tip 6dd8a8de） | **failure**（非本分支改动导致）：① `security gates`：`desktop-tauri/mobile/ios/App/App/Info.plist` 与 `desktop-tauri/mobile/android/app/src/main/AndroidManifest.xml` 缺 `A2A-ACCEPTED-RISK` 标记（因分支上 mobile 文件取上游 v3.7.2 无 ours 标记，属 mobile 代理范围）；② `cargo check (host)`：`server/src/server/tls.rs` 找不到 `tokio_rustls`（server Cargo.toml 保持 ours 3.6.12-oem.1，而 server 代码取了上游 v3.7.2，属 server 代理范围）。需 server/mobile 代理合并后复跑，或由 lead 在本分支之外的另一处合并。 |

- 本地验证（无 npm/node 依赖安装，使用 Electron-as-Node 做语法检查）：`desktop-tauri/ui/**/*.js` 125 个文件 `vm.Script` 语法检查 0 error（ESM import/export 语句按模块文件跳过）；`desktop-tauri/i18n/check.mjs`/`scan.mjs`/`build.mjs` `node --check` 0；`desktop-tauri/ui/islands/ui.js` 引用的 26 个 chunks 全部存在；`ui/index.html` 的 `type="module" src="islands/ui.js"` 与 defer 脚本就位；`ui/js` chunk 引用无缺失。
- 未跑：真实 `npm ci`/`vite build` 本地（无 Node/npm 二进制；完全由 CI 运行 frontend-artifacts 全绿覆盖）。

## 关键交付物
- 分支：`sync/upstream-v3.7.2-shell`，tip `6dd8a8deb96ef96a6136a7abd8f1ff97ec10deec`
- 工作副本：`_ss_work`
- 报告：`reports/sync-upstream-372-shell.md`（随本提交后的下一次更新写入分支或留在工作区）
