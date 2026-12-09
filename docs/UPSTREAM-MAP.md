<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# UPSTREAM-MAP

| 我们的版本 | 上游 tag | 上游 commit | 说明 |
|---|---|---|---|
| 基线 | v3.6.4 | 69152b36 | 2026-12-08 稳定版，fork 起点 |
| 跟踪中（不合并） | beta | a92d6fb8c299cf521701ebe1a292418165d44c4a | 2026-12-08 10:16，2 提交 / 153 文件（antigravity_acp 重构、keys_api、ModelTestImageView、i18n） |

## 同步策略

- **主线只跟上游稳定 tag**（当前 v3.6.4）；beta 只在 `beta` 分支跟踪，不合并进 main。
- 上游出新稳定版时：`compare(v3.6.4...新tag)` 取变更面 → 在 `upstream-sync` 上 merge → 解冲突（只应在我们的 6 个改动文件上）→ 合并回 main。
- 我们的改动文件清单（rebase 冲突面）：`AGENTS.md`（已还原，不再改）、
  `server/Cargo.toml`、`plugin_host/wasm/compilation.rs`、`.github/workflows/*`、
  `desktop-tauri/mobile/ios/.../Info.plist`、`.../AndroidManifest.xml`、
  `.../res/xml/network_security_config.xml`。
