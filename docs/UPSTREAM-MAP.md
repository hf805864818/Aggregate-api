<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# UPSTREAM-MAP

| 我们的版本 | 上游 tag | 上游 commit | 说明 |
|---|---|---|---|
| 基线 | v3.6.4 | 69152b36 | 2026-12-08 稳定版，fork 起点 |
| 已同步 | v3.6.5 | 0437a7dd | 2026-12-09 稳定版，随 v3.6.6 一并同步进 main |
| 已同步 | v3.6.6 | 10d1a1d2 | 2026-12-09 稳定版，2026-12-11 合入（`6bb4aaf`：232 个逐字导入 + 39 个三方合并） |
| 已同步（当前） | v3.6.7 | 3facdfe4 | 2026-12-11 稳定版，2026-12-11 合入（`9749704e`：357 个改动路径中 303 个逐字导入 + 54 个三方合并；`db/schema.rs` 的 v47–v52 保留、上游新增的两个迁移顺延到 v53/v54，`SCHEMA_VERSION = 54`；版本统一 `3.6.7-oem.1`） |
| 跟踪中（不合并） | beta | a92d6fb8c299cf521701ebe1a292418165d44c4a | 2026-12-08 10:16，2 提交 / 153 文件（antigravity_acp 重构、keys_api、ModelTestImageView、i18n） |

## 同步策略

- **主线只跟上游稳定 tag**（当前 v3.6.7）；beta 只在 `beta` 分支跟踪，不合并进 main。
- 上游出新稳定版时：`compare(v3.6.7...新tag)` 取变更面 → 在 `upstream-sync` 上 merge → 解冲突（改动面见下方清单）→ 合并回 main。
- 我们的改动文件清单（截至 `34994ceb`：**175 个提交 / 156 个文件**，`compare(69152b36...34994ceb)` 实测）：
  - Rust：`server/Cargo.toml`、`Cargo.lock`、`core/plugin_host/wasm/compilation.rs`、
    `server/mod.rs`、`access.rs`、`http.rs`、`api/panel.rs`、`api/plugin_desktop_import.rs`、
    `api/plugin_desktop_launch.rs`、`core/account_store/plugin_accounts.rs`、
    `core/plugin_host/{install.rs,lifecycle.rs,ownership.rs,support.rs}`、
    `core/providers/availability.rs`
  - S3 插件仓库：`api/plugin_store.rs`、`core/plugin_host/store.rs`、`db/schema.rs`（v48：安装记录 + 回滚点）
  - S4 备份与用量：`api/backup.rs`、`core/backup.rs`、`api/usage_stats.rs`、`request_stats/usage_report.rs`
  - S6 日志与脱敏：`logging.rs`、`api/record_persist.rs`、`api/profiles.rs`
  - 移动端：`mobile/ios/App/App/Info.plist`、`mobile/android/app/src/main/AndroidManifest.xml`、
    `mobile/android/app/src/main/res/xml/network_security_config.xml`
  - 原生层（2026-12-10 新增）：`platform/native/android/**`（cdylib + JNI）、
    `platform/native/ios/**`（staticlib + C ABI）、`platform/README.md`、`platform/release/VERSIONING.md`
  - 插件商店示例（2026-12-11）：`platform/plugin-store/**` —— `README.md`、
    `validate.mjs`（示例目录校验）、`build-example-packs.mjs`、
    `install-example.sh`、`example/index.json`、`example/packs/*.zip`
  - 移动端桥（2026-12-10）：`mobile/ios/App/App/KeepAlive/{AudioKeeper,KeepAlivePlugin,
    KeepAliveState,KeepAliveWatchdog,SilentWav}.swift`、
    `mobile/ios/App/App/LocalGateway/{LocalGateway,LocalGatewayPlugin}.swift`、
    `mobile/android/.../platform/{GatewayForegroundService,GatewayRuntime,LocalGatewayPlugin}.kt`、
    `App.xcodeproj/project.pbxproj`
  - CI：`.github/workflows/{compile-check.yml,ios-build.yml,ios-native.yml,lockfile.yml,
    i18n-check.yml,ios-ipa.yml,ios-ipa-any.yml,release.yml,android-build.yml,
    rebuild-artifacts.yml,retry-ipa.yml}`
  - S2 新增：`db/schema.rs`（v47）、`core/profiles.rs`、`api/profiles.rs`、
    `core/providers/catalog_cache.rs`（按代分键）、`api/mod.rs`、`core/mod.rs`
  - S2 移动端：`mobile/src/{App.tsx,core/store.ts,core/profiles.ts,
    views/SettingsView.tsx,views/ProfileOnboardingView.tsx,
    views/ProfileSettingsSection.tsx,ui/ProfileHintBanner.tsx,ui/flclash-controls.css}`、
    `i18n/i18n-src/{en,ja,ko,pt-BR}/settings.json`、`ui/m/{mobile.js,mobile.css}`、
    `ui/i18n/combined/*.js`、`ui/sw.js`
  - 发版链（2026-12-10）：`scripts/release.mjs`、`scripts/lib/release-utils.mjs`、
    `scripts/bump-version.mjs`、`scripts/audit-secrets.sh`、`docs/release/RELEASE.md`
  - 构建：`android/gradle.properties`、`.github/workflows/android-build.yml`
  - `AGENTS.md` 已还原为上游原文，不在冲突面内。

**main 口径（2026-12-11 复核，v3.6.7 同步后）**：`compare(69152b36...b4bf6dde)` = **270 个提交**，
改动文件 **682 个**（新增 129 / 修改 553 / 删除 0）。
提交数直接取 compare 的 `total_commits`；**文件数不能取 compare 的 `files` 字段** —— 该字段在
超过 300 条时恒为 300（本次实测正好返回 300，已被截断），682 是按两棵 git tree 递归比对 blob sha
算出的精确值（`GET /git/trees/<tree>?recursive=1`，两侧均 `truncated=false`）。
这与上面 `34994ceb` 的 175/156 不矛盾 —— 前者是 v3.6.7 同步之后的 main head，后者是更早那个提交的快照。
| 已同步（代码/文案） | v3.7.5 | 50281f8cb6 | 2026-12-24 官方 3.7.5 同步到 OEM；98 commits，官方 v3.7.4→v3.7.5 470 路径（含生成物）。已合入后端/客户端/手机端非冲突源文件、i18n 键并集、插件文档与新增文件；保留全部 A2A OEM 保护。当前版本 `3.7.5-oem.15`。桌面端生成产物待具备 ui-islands 构建依赖时重建。 |


### 3.7.5-oem.15 发布
以官方 v3.7.5 同步并修补 OEM；包含桌面 ui-islands 正式生成产物（81 chunks）、完整 zh-Hant 词典、7 CSS 与 TTS/隐私/KV 等自检修复。详见 `oem15-release-notes.txt` 对应 Release 正文。


## OEM 3.7.7-oem.1（2026-12-29）
- 上游同步：aimod-cc/Agent2API v3.7.6/v3.7.7（ea45a84f8f46a11a1811a8cfd66745136d0041ec）。
- 本地合并保留全部 A2A 标记与 OEM 手机端/后端保护（详见 docs/oem-sync-protected.md 的 v3.7.7 段与 reports/SYNC-REPORT-3.7.7.md）。
