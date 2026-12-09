<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# UPSTREAM-MAP

| 我们的版本 | 上游 tag | 上游 commit | 说明 |
|---|---|---|---|
| 基线 | v3.6.4 | 69152b36 | 2026-12-08 稳定版，fork 起点 |
| 跟踪中（不合并） | beta | a92d6fb8c299cf521701ebe1a292418165d44c4a | 2026-12-08 10:16，2 提交 / 153 文件（antigravity_acp 重构、keys_api、ModelTestImageView、i18n） |

## 同步策略

- **主线只跟上游稳定 tag**（当前 v3.6.4）；beta 只在 `beta` 分支跟踪，不合并进 main。
- 上游出新稳定版时：`compare(v3.6.4...新tag)` 取变更面 → 在 `upstream-sync` 上 merge → 解冲突（只应在我们的 6 个改动文件上）→ 合并回 main。
- 我们的改动文件清单（rebase 冲突面，共 18 个上游文件 + 1 个锁文件）：
  - Rust：`server/Cargo.toml`、`Cargo.lock`、`core/plugin_host/wasm/compilation.rs`、
    `server/mod.rs`、`access.rs`、`http.rs`、`api/panel.rs`、`api/plugin_desktop_import.rs`、
    `api/plugin_desktop_launch.rs`、`core/account_store/plugin_accounts.rs`、
    `core/plugin_host/{install.rs,lifecycle.rs,ownership.rs,support.rs}`、
    `core/providers/availability.rs`
  - 移动端：`mobile/ios/App/App/Info.plist`、`mobile/android/app/src/main/AndroidManifest.xml`、
    `mobile/android/app/src/main/res/xml/network_security_config.xml`
  - CI：`.github/workflows/{compile-check.yml,ios-build.yml,lockfile.yml,i18n-check.yml}`
  - `AGENTS.md` 已还原为上游原文，不在冲突面内。
