# 备份导入未知插件 provider 修复 + 手机端「补全缺失插件」数据核对

工作区：`C:\Users\Administrator\Documents\deepseek-harness\default-workspace`
源码树：`_rel372c/Aggregate-api-main`（非 git 仓库；未 commit / push / tag）
仅改动后端 Rust（`desktop-tauri/src-tauri/server/src/**`）；未触碰 `qjs_prelude.js`、`mobile/src/**`、`ui-shared/**`。

---

## 一、改动列表（文件 → 改了什么）

| 文件 | 改动 |
|---|---|
| `desktop-tauri/src-tauri/server/src/server/core/account_transfer/identity.rs` | `resolve_provider`：删除「非 `custom-` 前缀且 `!is_known_provider_id` → Err」分支，未知 provider id 原样返回（待补全插件）；`workbuddy` 地区纠正、qoder 迁移、空值默认 WorkBuddy、非字符串报错、`custom-` 前缀放行全部保持不变；更新函数注释，移除不再使用的 `is_known_provider_id` 导入。新增单测 `resolve_provider_keeps_unknown_plugin_ids_for_later_plugin_completion`。 |
| `desktop-tauri/src-tauri/server/src/server/core/account_transfer.rs` | 更新模块头第 2 条规则与 `import_one_item` 内注释（未知 provider 不再拒绝，`custom-` 仍校验存在性）。新增 `pub fn remap_provider_accounts(store, from, to)`：把 `from` 下全部账号重映射到 `to`（只改 `provider` + `updatedAt`，凭证/身份/id/优先级不动；目标下已有同 id 或同业务身份账号时整批拒绝、不写库）。新增测试模块 `tests`（2 个隔离进程单测）。 |
| `desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/mod.rs` | 新增 `pub(crate) fn installed_provider_packages() -> Vec<(provider, packageId)>`：列出已安装脚本插件包（含停用）声明的 provider（`provider_aliases` 值 ∪ `providers`），供别名绑定校验目标归属（wasm 一侧用 `plugin_host::list_packs()` 对称）。 |
| `desktop-tauri/src-tauri/server/src/server/api/plugins.rs` | 新增 `pub async fn bind_provider_alias`（`POST /api/plugins/provider-alias`）与纯校验函数 `provider_alias_target_kind`；写闸门 `write_denied` 同其它插件写接口。新增单测 `alias_target_requires_installed_script_or_supported_wasm_provider`。 |
| `desktop-tauri/src-tauri/server/src/server/http.rs` | `plugin_routes()` 注册 `POST /api/plugins/provider-alias → api::plugins::bind_provider_alias`（自动受 `plugin_write_gate` 罩住）；`user_key_cannot_install_provider_plugins` 的只读 Key 拒绝清单加入 `/api/plugins/provider-alias`。 |

### 问题 1 修复要点

- 根因：`identity.rs::resolve_provider`（原 106-112 行）把非空、非 `custom-` 且注册表不认识的 provider id 直接判 `Err("未知的提供商 id「…」：注册表不认识，不能当作 WorkBuddy 导入")`，于是装了 wasm 插件（`phanthy`）或 Magpie 脚本插件/旧别名（`phanthycode-plugin`）的机器导出的账号，在未安装这些插件的手机端整条失败（22 条）。
- 修复后：`resolve_provider` 返回 trim 后的 id 本身；导入按该 provider 落库（不混进 WorkBuddy 组），`custom-` 前缀仍由 `import_one_item` 做存在性校验。
- 落库/导出/隐藏验证（读代码确认 + 单测覆盖）：
  - `AccountStore` 的 SQL 写入直接从 `record.provider()` 派生 `accounts.provider` 投影列（`sql.rs`），未知 id 原样保存；`export_accounts` 直接读库并写出 `provider: record.provider()`，无需插件存在。
  - `store_view.rs::account_visible` / `account_list_visible`：未知 provider 不在 `custom-` 也不在 `is_executable_provider` → 界面隐藏但数据保留。
  - `hidden_accounts.rs::plugin_account_summary`：`counts` 统计全部账号（含隐藏），`hidden` 统计不可见账号；`reason_of` 对未安装插件的 provider 落到 `HiddenReason::NotInstalled`（值 `not_installed`）。`summary()` 的 `label_of(provider)` 对未知 id 回落原 id，不 panic、不过滤。
  - `AccountStore::snapshot` 的 `hiddenAccounts` 与 `/api/plugins?scope=installed` 的 `hiddenAccounts` 共用同一份 `hidden_accounts::summary` 形状；未知 provider 账号不会导致 panic 或被过滤。
  - 安装声明同 provider id 的 wasm 包或 Magpie 脚本包后，该 provider 进入 `is_executable_provider` → `account_list_visible` 为真 → 账号自动从 hidden 回到可见列表（既有机制，无需额外改动）。

---

## 二、别名「关联恢复」后端能力

### 2.1 桌面端现状（只支持脚本包同源冲突别名）

- 现有接口：`POST /api/plugins/scripts/change`，请求体 `{ "id": "<script packageId>", "action": "bind_alias", "original": "<原始 provider>", "alias": "<冲突别名>" }`，响应 `{ "success": true, "data": { "operation": <ScriptOperation> } }`（异步重载，进度看 `scripts.operation` / `GET /api/plugins/progress`）。
- 实现：`plugin_host::script::operations::bind_alias` → `identities::bind_alias_in_registry`。限制：
  - **只支持已安装的脚本插件包**（`registry.packages`），不认 wasm 包（wasm 的 `PackSummary` 只有 `providers`，没有 `providerAliases`/别名机制；导出导入的 `scriptPluginIdentities` 也只由脚本插件 `script/identities/transfer.rs` 生成）。
  - `is_compatible_alias` 要求 `alias == original`、`original + "-plugin"` 或 `original + "-plugin-" + sha256(packageId)[..12]`（`custom-` 前缀是 `magpie-` 前缀）——**不接受任意改名**（例如 `phanthycode-plugin` → `phanthy` 不满足同源派生规则会被拒）。
  - 要求账号库中存在别名账号、原 provider 下尚无账号、别名不是内置/原生保留 id、包必须提供 `original`。
- `ui-shared/plugins-batch-items.ts::missingPluginItems` 的 `bindable` 分支只读取 `scripts.identities`（来自 `scriptPluginIdentities`）与 `scripts.packages[].providerAliases`；wasm 包仅按 provider id 精确相等匹配（`row.providers.includes(item.id)`），因此 wasm 旧别名不匹配时 mobile 需要走新接口。

### 2.2 新增最小后端接口：`POST /api/plugins/provider-alias`（wasm + 脚本通用）

- 路由：`plugin_routes()` 内，写方法，受 `plugin_write_gate` + handler 内 `write_denied` 双重校验。
- 权限：与其它插件写接口同一闸门（`api::plugin_store::write_gate`）——面板管理员会话 / 本机壳会话（Owner）或 `role=admin` 的网关 Key 可写；`role=user` 只读 Key 与匿名请求 403。
- 请求体（JSON，键名兼容）：
  ```json
  {
    "from": "phanthycode-plugin",
    "to": "phanthy",
    "packageId": "agent2api-wasm-phanthy"
  }
  ```
  - `from` 必填：被隐藏账号的旧/未知 provider id（兼容键 `alias` / `source`）。
  - `to` 必填：目标 provider id，必须由某个已安装插件声明（wasm 包：`PackSummary.supportState == Supported` 且 `providers[].id == to`；脚本包：`installed_provider_packages()` 含 `to`）；兼容键 `provider` / `target`；不接受 `custom-` 前缀。
  - `packageId` 可选（兼容键 `package_id`）：限定目标来自该插件包，防止多个包声明同名 provider 时绑错。
- 成功响应（`ok_json` 信封）：
  ```json
  {
    "success": true,
    "data": {
      "from": "phanthycode-plugin",
      "to": "phanthy",
      "provider": "phanthy",
      "moved": 2,
      "accounts": ["phanthy-acc-1", "phanthy-acc-2"],
      "updatedAt": 1766090000000,
      "targetKind": "wasm"
    }
  }
  ```
  `targetKind` 为 `"wasm"` 或 `"script"`。
- 失败（HTTP 400，`{ "success": false, "error": "..." }`）：
  - 缺少 `from`/`to`；`from == to`；
  - 目标不是已安装插件声明的 provider（或指定 `packageId` 不提供该 provider / 属 `legacy_unsupported`）；
  - 账号库中 `from` 下没有账号；
  - 目标 provider 下已有同 `id` 或同业务身份（`account_identity::same`）账号 → 整批拒绝，不修改任何账号（防止合并/覆盖凭证）。
- 行为：仅把 `from` 下全部账号的 `provider` 改为 `to` 并刷新 `updatedAt`，凭证/身份/id/优先级/启用状态不变；随后 `hiddenAccounts` 中旧 provider 条目消失、账号归入目标已安装插件 provider 下并恢复显示；`GET /api/plugins?scope=installed` 的 `accountCounts` / `hiddenAccounts` 随快照刷新。
- 既有 `scripts/change` 的 `bind_alias` 保持不变（继续服务「同源冲突别名」）。

---

## 三、问题 2 核对结果：`GET /api/plugins` 字段清单

结论：**未发现缺失字段，不需要修改 `api/plugins_list.rs`**（`scripts.identities`、`scripts.updates`、`scripts.operation`、`hiddenAccounts`、`accountCounts`、`updates`、`operations` 以及 `catalog`/`communityWasmCatalog`/`customSources`/`scripts.recommendations` 均已在对应 scope 返回）。

### 3.1 `GET /api/plugins?scope=installed`（`build_installed_list`，支持 `rev` 条件哈希 → `{unchanged:true,revision}`，支持 `icons=url`）

```jsonc
{
  "scope": "installed",
  "revision": "<sha256>",
  "capacity": { /* runtime_capacity::snapshot() */ },
  "packs": [ /* PackSummary[]：id,name,version,providers[{id,label,enabled,loaded}],enabled,icon,source,... */ ],
  "host": { "running": true, "ready": true, "providers": [], "crashes": 0, "disabled": false, "lastError": null },
  "wasm": { /* wasm contract（management_snapshot_with_packs 原样带出）*/ },
  "accountFeatures": { /* provider → features */ },
  "desktopLaunch": [ /* summaries */ ],
  "desktopLaunchHost": { /* host status */ },
  "target": "<host target>",
  "protocol": "<PROTOCOL_VERSION>",
  "maxPackBytes": 25165824,
  "supportsPackPreview": true,
  "pluginsDir": "<dir>",
  "updates": [ /* PluginUpdate[]（含第三方/社区来源覆盖） */ ],
  "taskUpdateCount": 0,
  "collectorUpdateCount": 0,
  "catalog": { "plugins": [ /* 仅保留已安装 id（installed_ids 过滤） */ ], "checked": true, "checkedAt": 0, ... },
  "communityWasmCatalog": { "plugins": [ /* 仅保留已安装 id */ ], "enabled": true, ... },
  "customSources": [ { "id": "...", "enabled": true, "plugins": [ /* 仅保留已安装 id */ ] } ],
  "providerStoreCounts": { "total": 0, "agent2apiTotal": 0, "agent2apiOfficial": 0, "agent2apiCommunity": 0, "magpieTotal": 0, "magpieOfficial": 0, "magpieRecommended": 0, "magpieCommunity": 0, "customTotal": 0 },
  "unpublishedStoreCount": 0,
  "operations": [ /* PluginOperation[]（含 active/action/operationId/stage/error 等） */ ],
  "scripts": {
    "runtime": { /* ScriptRuntimeState：version, mode, installed, activeRunning, error... */ },
    "packages": [ /* ScriptPackage[]：id,name,version,displayName,icon,source,enabled,running,startup,providers[{id,label,enabled,loaded}],providerAliases,installedAt,error */ ],
    "operation": { "active": false, "action": "...", "stage": "...", "received": 0, "error": null /* ScriptOperation */ },
    "identities": { "<script-package-id>": { "name": "...", "source": "...", "selector": "...", "repository": "...", "aliases": { "<original>": "<allocated>" } } },
    "error": null,
    "hostError": null,
    "recommended": null,
    "recommendations": [],
    "recommendationCount": 0,
    "updates": { "checkedAt": 0, "updates": [ { "id": "...", "latest": "...", "available": false, "error": null } ] },
    "catalog": { "refreshing": false, "marketCheckedAt": 0, "error": null, ... }
  },
  "startup": { /* startup snapshot（条件哈希时去掉 now，命中后不回放 now） */ },
  "accountCounts": { "<provider>": 1 },
  "hiddenAccounts": {
    "total": 1,
    "byProvider": { "phanthycode-plugin": 1 },
    "providers": [
      { "id": "phanthycode-plugin", "label": "phanthycode-plugin", "count": 1,
        "reason": "not_installed", "packId": null, "startup": null }
      // reason ∈ not_installed|pack_disabled|provider_disabled|loading|load_failed|load_timeout|not_loaded|legacy_unsupported|replaced_by_template
      // replaced_by_template 时带 templateKey
    ]
  }
}
```
说明：`management_snapshot_with_packs` 原带的 `adminPanels`、`providerDocs` 在该 scope 被主动移除（有独立的 `scope=admin` / `scope=docs`）。

### 3.2 `GET /api/plugins?scope=store`（`build_store_list`）

```jsonc
{
  "scope": "store",
  "revision": "<sha256>",
  "catalog": { "plugins": [ /* 完整官方目录 */ ], "checked": true, ... },
  "communityWasmCatalog": { "plugins": [ /* 完整社区 wasm 目录 */ ], "enabled": true, ... },
  "customSources": [ { "id": "...", "name": "...", "enabled": true, "plugins": [ /* 完整自定义源目录 */ ] } ],
  "scripts": {
    "recommended": { /* ScriptRecommendation | null */ },
    "recommendations": [ /* ScriptRecommendation[]（含 providers 字符串数组、label、source、selector、installable、providerVerified、icon 等） */ ],
    "catalog": { "refreshing": false, "marketCheckedAt": 0, "error": null, ... }
  }
}
```
说明：`scope=store` 不含 `packs` / `host` / `accountCounts` / `hiddenAccounts` / `updates` / `operations` / `scripts.packages`，手机端需与 `scope=installed` 合并成一个对象再喂 `missingPluginItems`（`scripts.recommendations` 来自 store，已装脚本与 `scripts.identities` 来自 installed）。

### 3.3 手机端可用的批量安装 / 更新接口（服务端实际行为）

公共约定：成功 `200 → { "success": true, "data": ... }`；错误 `{ "success": false, "error": "..." }`。`GET /api/plugins*` 对 `role=user` Key 放行（只读）；**所有下列 POST 均需写身份**：面板管理员会话 / 本机壳会话（Owner）或 `role=admin` 网关 Key（`role=user` / 匿名 → 403）。请求体被 `api::plugins::parse_body` 解析为 JSON（`/api/plugins/install` 例外，可直接是 zip 二进制）。

| 接口 | 请求体 / 查询 | 成功响应 data | 说明 |
|---|---|---|---|
| `POST /api/plugins/install-from-release` | JSON `{ "id": "<packId>", "target"?: "<target>", "source"?: "official\|community_wasm\|custom_source" }`（空体则取首个已装包 id / 当前 target） | `{ "operation": {...}, "source": "<官方 / 社区 / 自定义源>" }` | 按 id 在官方 → 社区 → 自定义源目录解析来源；官方包走 `operations::start_with_entry`，第三方包走 prepare → confirm 两步自动完成；异步进度见 `operations` / `GET /api/plugins/progress`。 |
| `POST /api/plugins/update` | 同 `install-from-release`，动作记为 `update` | `{ "operation": {...}, "source": "..." }` | 升级已装插件；也可用 `POST /api/plugins/install?background=true` 直传包体。 |
| `POST /api/plugins/install` | 查询：`background`（bool，true → 返回 `{operation}` 异步）、`preview`（bool）、`expected_id`、`expected_version`、`expected_sha256`。请求体：原始 zip 字节（`PK…`，≤ `MAX_PACK_BYTES` = 24 MiB）或 JSON `{ "packB64": "<base64>" }` / `{ "fileB64": "..." }`（上限 `MAX_PACK_UPLOAD_BYTES`）。服务端自动判别采集插件 / 定时任务脚本 / 普通 wasm 包 | 预览 `{ "preview": {...} }`；后台 `{ "operation": {...} }`；同步（普通 wasm）为安装结果对象；采集插件 `{ "kind": "local_collector", "collectorPack": {...} }`；定时任务脚本 `{ "kind": "task_script", "taskPlugin": {...} }` | 上传本地 zip 安装。 |
| `POST /api/plugins/scripts/install` | JSON `{ "source": "<magpie:name / github:repo / npm:name / 本地>", "version"?: "...", "trusted": true, "id"?: "<已装包 id，更新时指定>" }`（`name` 可替代 `source`；`trusted` 必须为 true，否则 400「安装脚本插件前必须确认信任来源」） | `{ "operation": { "active": true, "action": "install\|update", "target": {...}, "stage": "starting", "operationId": "...", "startedAt": 0, "error": null } }` | 异步任务；进度轮询 `GET /api/plugins?scope=installed` 的 `scripts.operation`（或 `GET /api/plugins/progress`）。 |
| `POST /api/plugins/scripts/change` | JSON `{ "id": "<script packageId>", "action": "enable\|reload\|remove\|provider\|dismiss_error\|bind_alias", "enabled"?: bool, "provider"?: "<providerId>", "original"?: "...", "alias"?: "...", "operationId"?: "..." }` | `{ "operation": {...} }` | 脚本包启停 / 重载 / 卸载 / 单 provider 启停 / 清错 / 冲突别名绑定。 |
| `POST /api/plugins/enable` | `{ "id": "<packId>", "enabled": bool }` | 插件变更结果 | wasm 包启停。 |
| `POST /api/plugins/provider` | `{ "id": "<packId>", "provider": "<providerId>", "enabled": bool }` | 插件变更结果 | wasm 包单 provider 启停。 |
| `POST /api/plugins/uninstall` / `reload` | `{ "id": "<packId>" }` | 插件变更结果 | 卸载 / 重载 wasm 包。 |
| `GET /api/plugins/update` | 无 | `{ "updates": [...], ... }` | 只读身份只读缓存（不出网）；Owner/Admin 会触发官方 + 第三方目录刷新。 |
| `GET /api/plugins/scripts/check` | 无 | 检查结果 | 脚本插件检查更新（只读 GET，由后台任务完成）。 |
| `POST /api/plugins/catalog/refresh` | 空体或 `{}` | `{ "official": n, "community": n, "sources": n, "customPlugins": n, "errors": [] }` | 立刻刷新官方 / 社区 / 自定义源目录（写身份）。 |
| `POST /api/plugins/scripts/catalog/refresh` | 空体 | `catalog_status` 快照 | 立刻刷新 Magpie 脚本目录（写身份）。 |
| `POST /api/plugins/provider-alias` | 见 §2.2 | `{ from, to, provider, moved, accounts, updatedAt, targetKind }` | **新增**：把旧/未知 provider 的隐藏账号重映射到已安装插件的 provider id。 |

---

## 四、新增 / 更新测试名

1. `server::core::account_transfer::identity::tests::resolve_provider_keeps_unknown_plugin_ids_for_later_plugin_completion`
2. `server::core::account_transfer::tests::unknown_plugin_provider_import_export_roundtrip_and_hidden_not_installed`
3. `server::core::account_transfer::tests::remap_provider_accounts_moves_accounts_and_rejects_identity_conflict`
4. `server::api::plugins::provider_alias_tests::alias_target_requires_installed_script_or_supported_wasm_provider`

（测试覆盖：未知 provider id 导入成功不报错；导出含原 provider、导出再导入往返新增/更新幂等；`plugin_account_summary` 中 `counts` 与 `hidden.byProvider`/`hidden.providers[].reason == "not_installed"`；`remap_provider_accounts` 正常重映射 + 凭证保留 + 冲突拒绝且不改动；别名目标校验只接受已安装脚本包与 Supported 状态的 wasm 包。）

## 五、测试运行结果

环境：WSL，`HOME=/tmp/githome_real CARGO_HOME=/tmp/cargohome_real CARGO_NET_GIT_FETCH_WITH_CLI=true`，cargo 镜像 `/tmp/cargo_real.toml` 拷入 `$CARGO_HOME/config.toml`，`CARGO_TARGET_DIR=/tmp/target_import`；`/opt/rust/tc/bin/cargo`。

1. `cargo check -p agent2api-server --tests`（真实运行，退出码 0）：
   ```
   Checking agent2api-server v3.7.2-oem.4 (.../server)
   warning: `agent2api-server` (lib) generated 225 warnings
   warning: `agent2api-server` (lib test) generated 221 warnings (198 duplicates) (run `cargo fix --lib -p agent2api-server --tests` to apply 1 suggestion)
   Finished `dev` profile [unoptimized + debuginfo] target(s) in 22m 24s
   EXIT=0
   ```
   说明：lib 与 `--tests`（含本轮新增的 4 个 `#[test]`）均通过类型/借用/宏展开检查，无 error；225/221 条均为仓库既有 warning（unused_mut / unused_assignments / path_statements 等），本轮改动没有引入 warning 或 error。
2. `cargo test -p agent2api-server account_transfer --no-run`（**未成功完成**）：
   - 依赖 370+ crate 全部编译成功；到 `agent2api-server` 自身的 lib/test 代码生成阶段，WSL 内存上限（约 7.9 GiB，2 GiB swap，8 核）下 rustc 被内核 OOM `SIGKILL`（`signal: 9, SIGKILL: kill`，进程 RSS 峰值约 6.2 GB），log 结尾为：
     ```
     warning: `agent2api-server` (lib) generated 225 warnings ...
     error: could not compile `agent2api-server` (lib); 225 warnings emitted
     Caused by: process didn't exit successfully: `rustc --crate-name agent2api_server ... --crate-type lib ...` (signal: 9, SIGKILL: kill)
     ```
   - 失败原因纯属运行环境内存不足（非编译错误）；因此**单测未实跑**，仅完成 `cargo check --tests` 全量类型检查。可在内存 ≥16 GB 的机器上直接运行（复用同一 `CARGO_TARGET_DIR` 可省去依赖重建）：
     ```
     wsl -e bash -c 'export HOME=/tmp/githome_real CARGO_HOME=/tmp/cargohome_real CARGO_NET_GIT_FETCH_WITH_CLI=true CARGO_BUILD_JOBS=1; cd /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/_rel372c/Aggregate-api-main/desktop-tauri/src-tauri && /opt/rust/tc/bin/cargo test -p agent2api-server account_transfer'
     ```
     以及 `cargo test -p agent2api-server api::plugins::provider_alias_tests`。

---

## 六、遗留风险 / 说明

- 未知 provider 的账号在对应插件未安装时处于 hidden（数据保留、可导出、`hiddenAccounts` 列出 `reason: "not_installed"`），这是既有「插件不在等于这家不存在」设计；不是丢失。
- `remap_provider_accounts` 以业务身份判冲突（`account_identity::same`），对于 `pluginIdentityContract: 1` 的插件记录按 `pluginIdentity` 判重；若源账号与目标下已有账号是同一业务身份，接口要求先人工处理重复账号，不自动合并。
- 手机端需要把 `scope=installed` 与 `scope=store` 两个响应合并为同一个 `PluginsPayload` 形状再调用 `missingPluginItems`（`scripts.recommendations`/目录来自 store，`hiddenAccounts`/`accountCounts`/`scripts.packages`/`scripts.identities`/`scripts.updates`/`scripts.operation` 来自 installed）。
- `provider-alias` 只校验目标属于已安装插件（wasm 需 `Supported`；脚本包含停用包），不要求目标宿主当前已 Ready；若目标插件加载失败，账号仍会比原来更靠近恢复（provider 已对齐，插件修好后直接显示）。
- 未修改 `ui-shared`/`mobile`/`qjs_prelude.js`；既有 `scripts/change` `bind_alias` 行为保持不变。
