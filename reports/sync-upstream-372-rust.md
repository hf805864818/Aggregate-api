# sync/upstream-v3.7.2-rust 编译修复报告

分支：`sync/upstream-v3.7.2-rust`（基 main `3c49e025`，修复前 head `ef8a8ba1c314f96a471180433697da94672e1f43`）

## 上游 Rust 改动统计

- 合并自上游 Agent2API v3.7.2 的 Rust server 改动（相对 main）：约 168 个修改文件 + 37 个新增文件（含 `config/*`、`core/upstream/provider_loop/*`、`tls.rs` 等目录化拆分）。
- 本次修复在分支上修改 13 个文件、删除 1 个文件（另新增本报告），未改动 `Cargo.lock`。

## 修复的编译错误

`cargo check -p agent2api-server --lib --locked` 由 46 errors 降至 0 errors（WSL rustc/cargo 1.100.1，本地实跑 exit 0，219 warnings）：

1. **E0761 `provider_loop` 双模块**：删除旧单文件 `core/upstream/provider_loop.rs`（OEM main 版本与上游旧单文件一致、无 OEM 独有改动），以上游 v3.7.2 的 `core/upstream/provider_loop/` 目录版为准。
2. **E0428 `wake` 重复定义**：`core/plugin_host/script/catalog/refresh.rs` 合并残留两份 `wake`，删除重复的一份。
3. **E0433 模块声明丢失**：
   - `api/mod.rs` 补回 OEM 的 `pub mod backup; pub mod profiles; pub mod plugin_store; pub mod usage_stats;`（文件均在磁盘上保留）。
   - `core/mod.rs` 补回 OEM 的 `pub mod backup; pub mod profiles;`。
4. **E0432/E0425 key_scope / logging 被上游覆盖丢失 OEM 扩展**：恢复 OEM 超集版本 `core/key_scope.rs`（`KeyRole`、`effective_role`、`KeyScope::role/is_admin`）与 `logging.rs`（`redact_text`/`redact_query`/`redact_url` 等脱敏函数）。
5. **E0061 `api_keys::add/update` 参数不匹配**：恢复 OEM 版 `api/keys_api.rs`（含 `role` 解析与默认 `user`、管理 Key `role=admin` 等 OEM 角色能力），与 OEM `core/api_keys.rs` 签名对齐。
6. **E0425 `config::normalize_api_key_roles`**：将 OEM 实现移植进上游拆分后的 `config/store.rs`，在 `config/mod.rs` 以 `pub(crate) use store::normalize_api_key_roles;` 导出，并在 `config::init` 中保留启动期角色归一化调用。
7. **E0425 `access::client_origin` / `forwarded_proto_is_https`**：基于上游新增 `trusted_proxies` 模块（`resolve_client_ip` / `current().contains`）在 `access.rs` 补齐 OEM 调用形状（`ClientOrigin`、`client_origin`、`forwarded_proto_is_https`），供本机专属端点门禁使用。
8. **E0425 plugin_host::operations 缺失**：向 `core/plugin_host/operations.rs` 移植 OEM 的 `begin`、`start_with_entry`、`download_asset` / `download_task_asset` / `download_asset_with_limit`，并恢复 `pub struct OperationGuard` 与 `pub fn finish`；`start()` 改用 `catalog::resolve_install_entry` 入口，`run()` 走支持第三方 Release 资产的下载路径。
9. **E0425 third_party::catalog 缺失**：向 `core/plugin_host/third_party/catalog.rs` 移植 OEM 的 `refresh_all_report`、`spawn`/`refresh_due`、`GithubRelease`、`version_from_tag`、`release_candidates`、`best_candidate`、`pick_plugin_release`、`pick_plugin_release_for_target`，并恢复 `refresh_all` 走报告版。
10. **E0432/E0599 usage_stats 缺失**：向 `request_stats.rs` 恢复 `mod usage_report`、`MAX_USAGE_DAYS`、`RequestStats::usage_report` 与 `usage_timeseries`（积分部分适配上游 `credit_names::resolve` + `load_report_with_identities`）；向 `request_stats/daily.rs` 移植 `select_daily_range`。

## 保留的 OEM 模块

- `api/backup.rs`、`api/plugin_store.rs`、`api/profiles.rs`、`api/usage_stats.rs`
- `core/backup.rs`、`core/profiles.rs`、`core/plugin_host/bundled.rs`、`core/plugin_host/store.rs`
- `request_stats/usage_report.rs`、`db/schema_v57_report_perf.sql`
- 以及所有 OEM 调用点文件（`api/plugins.rs`、`api/upgrade_api.rs`、`api/panel_events.rs`、`api/plugin_desktop_import.rs`、`api/plugin_desktop_launch.rs`、`core/plugin_host/bootstrap.rs`、`core/plugin_host/catalog.rs`、`core/plugin_host/logs.rs`、`core/providers/catalog_cache.rs` 等）保持原样未删。

## 验证与 CI

- 本地 lib：`cargo check -p agent2api-server --lib --locked --config /tmp/cargo_real.toml` → `Finished dev profile`。
- 本地 tests：`cargo check -p agent2api-server --tests --locked --config /tmp/cargo_real.toml` → `Finished dev profile`（修复 `native_gateway_tests/cases.rs` 三处 `Harness::key` 缺 role 参数后通过）。
- CI（最终 head `99aecdc5385965d353ba108f04e302780572714f`）：
  - `compile-check` run **50090487548**：success（security gates + cargo check (host)）。
  - `rust-tests` run **50090504004**：success（服务端测试 ubuntu-latest / windows-latest / 服务端覆盖率报告 三 job 全绿）。
- 首轮 rust-tests（run 50084447951，head 53380ed5）暴露并修复两类运行时问题：
  1. `config::init` 在持有 `plugin_task_grants` 更新锁期间调用 `normalize_api_key_roles()` 导致自锁，隔离测试子进程全部超时；改为块作用域内释放锁后再归一化。
  2. `core/plugin_host/rpc.rs` 丢失 OEM 的 `A2A-SMS-502-FIX`（`login.*` 未归类业务失败回 400 而非 502），已补回，对应 `rpc_tests` 通过。

## 备注

- 未提交任何 `.cargo/config.toml`；本地编译使用 `/tmp/cargo_real.toml` 与 `HOME=/tmp/githome_real` 的 gh-proxy 重写，工作副本内 `Cargo.lock` 未被修改。
