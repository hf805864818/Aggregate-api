# 3.7.4-oem.2：上游 v3.7.4 同步修复（iOS/Android 本机网关编译修复 + OEM 改动完整恢复）

## 根因
上一轮同步（3.7.4-oem.1）在批量覆盖 `server/` 时，把 3.7.3-oem.7 里已有的若干 OEM 修改覆盖回上游原文，导致 Android/iOS 本机网关（`platform/native/*`）交叉编译失败：

- `qoder_umid/discovery.rs`：`roots` 只有 Windows/macOS/Linux 的 `#[cfg]` 分支会 push，Android/iOS 上 `Vec::new()` 推不出元素类型（E0282）。
- `runtime_capacity/monitor.rs`：上游用 `sysinfo` 采样；OEM 已在 Cargo.toml 把 `sysinfo` 挪到 `cfg(not(target_os = "ios"))`，但 OEM 在 monitor.rs 补的 `#[cfg(target_os = "ios")]` 降级桩被覆盖，导致 iOS 报 `unresolved import sysinfo`。
- `plugin_host/wasm/account_origin.rs` 与 `upstream/provider_loop/*.rs`：Rust 1.92 的 iOS 静态库构建解析 `super::super` 失败，OEM 原已改成绝对路径 `crate::server::...`，覆盖后出现 8 个 E0432 与连锁 E0282。
- `http.rs`：上一轮只补了 2 处 OEM 逻辑，丢失了 13 处 A2A 平台安全/双形态档案/lanPanel 等 OEM 逻辑（含 `A2A-PLATFORM S-01/S-02/S-14`、`/api/profiles`、`lan-panel` 关闭退回仅 API 等）。
- `i18n-src`：上游 v3.7.4 新增的 6208 条键没有合入（上一轮直接沿用了 oem.7 的旧 i18n）；同时 `scripts/audit-secrets.sh` 对上游公开 HTTPDNS token 报 finding（OEM 豁免标记被覆盖）。

## 修复
- 以「v3.7.3 上游 = base、3.7.3-oem.7 = ours、v3.7.4 上游 = theirs」重做三方合并：
  - 上游未改而 OEM 改过的 55 个文件直接恢复 oem.7 版本；
  - 双方都改的 12 个 Server Rust 文件用 `git merge-file --diff3` 干净合并（0 冲突）；
  - `http.rs` 用三方合并干净恢复全部 16 处 A2A 标记与 OEM 路由/安全逻辑；
  - 恢复 `model_access.rs`/`system_info.rs`/`config/accessors.rs`/`mod.rs`/`discovery.rs`/`monitor.rs` 的 OEM 版本（含 `model_test_key_required`、`lan_panel_enabled`、`ui_static_available`、iOS 降级桩等）。
- `i18n-src`：按「上游 3.7.4 全量键 + OEM 覆盖值」三方合并 115 个 JSON；再把 en 基线中值为空的键从各语言统一剔除（保持 OEM 既有缺译门禁口径 `--max-missing 0`），131 个上游新增翻译键保留。
- 移动端：`api.ts` 经三方合并保留 OEM `accountFeatures` 并引入上游 `providerIconsRev`/`checkinStoppedNote` 等；`CheckinAndAddSheets.tsx` / `CheckinView.tsx` 合入上游签到停止提示；其余 6 个含人工冲突的视图/状态文件继续保留 OEM 版本（不丢 OEM，但上游这些 UI 增强未入，记录于同步笔记）。
- `scripts/audit-secrets.sh` 恢复对 `preflight.rs` 中腾讯 HTTPDNS 公开 token 的 OEM 豁免标记 `A2A-SECRETS-ALLOW(S6-05)`。
- 版本 10 处统一 `3.7.4-oem.2`，重建 `desktop-tauri/ui/i18n/**`、`desktop-tauri/ui/m/mobile.{js,css}`、`desktop-tauri/ui/sw.js`。

## 本地验证
- `cargo check -p agent2api-server --tests`：EXIT=0
- 移动端：`tsc --noEmit` EXIT=0，`vite build` EXIT=0，单测 704/704
- `node scripts/i18n-check.mjs --max-missing 0`：缺译 0 → exit 0
- `sh scripts/security-gates.sh`：全部 GATE OK/ACCEPTED
- `bash scripts/audit-secrets.sh`：findings 0 → CLEAN
- OEM 保留复查：OEM-modified 文件 lost=0（`_check_oem_preserved.py`）
