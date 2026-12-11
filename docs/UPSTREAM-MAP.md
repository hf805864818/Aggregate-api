<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# UPSTREAM-MAP

| 我们的版本 | 上游 tag | 上游 commit | 说明 |
|---|---|---|---|
| 基线 | v3.6.4 | 69152b36 | 2026-12-08 稳定版，fork 起点 |
| 已同步 | v3.6.5 | 0437a7dd | 2026-12-09 稳定版，随 v3.6.6 一并同步进 main |
| 已同步（当前） | v3.6.6 | 10d1a1d2 | 2026-12-09 稳定版，2026-12-11 合入（`6bb4aaf`：232 个逐字导入 + 39 个三方合并） |
| 跟踪中（不合并） | beta | a92d6fb8c299cf521701ebe1a292418165d44c4a | 2026-12-08 10:16，2 提交 / 153 文件（antigravity_acp 重构、keys_api、ModelTestImageView、i18n） |

## 同步策略

- **主线只跟上游稳定 tag**（当前 v3.6.6）；beta 只在 `beta` 分支跟踪，不合并进 main。
- 上游出新稳定版时：`compare(v3.6.6...新tag)` 取变更面 → 在 `upstream-sync` 上 merge → 解冲突（改动面见下方清单）→ 合并回 main。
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

**main 口径（2026-12-11 复核）**：`compare(69152b36...38919a3e)` = **244 个提交 / 300 个文件**。
这与上面 `34994ceb` 的 175/156 不矛盾 —— 前者是 v3.6.6 同步之后的 main head，后者是同步之前
那个提交的快照。**300 是 GitHub compare 接口的文件数显示上限**（超过 300 时该字段恒为 300），
实际改动面 ≥ 300，要精确数字就按提交列表逐条核。
