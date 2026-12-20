# W1+W2 上游 v3.7.4 同步：Tauri bridge / web_shim / remote desktop_launch（sync-374-tauri）

- 依据：`upstream-sync-plan-3.7.4-oem.3.md` §0 保护红线、§3 W1/W2
- 上游参考：`_cmp_upstream/desktop-tauri/...`（aimod-cc/Agent2API v3.7.4，提交 `ba2afa31`）
- 工作树：`_rel372c/Aggregate-api-main`（只改下列 3 个文件；未动 mobile/platform/server 其它文件、未改版本号、未推送）
- 备份根：`_rel372c/_bak_w1w2/`（改动前原样副本，文件名用 `__` 代替相对路径分隔符）
  - `_rel372c/_bak_w1w2/desktop-tauri__src-tauri__src__bridge.rs`
  - `_rel372c/_bak_w1w2/desktop-tauri__src-tauri__server__src__web_shim.rs`
  - `_rel372c/_bak_w1w2/desktop-tauri__src-tauri__src__remote__desktop_launch.rs`

## 1. MODIFIED 清单

| # | 文件 | 改动前 → 后（行数） | 改动性质 | SHA-256 前缀（改后） |
|---|---|---|---|---|
| 1 | `desktop-tauri/src-tauri/src/bridge.rs` | 1345 → 1358 | 纯追加 13 行（0 行原内容删除/替换） | `6A361AF166B74C66` |
| 2 | `desktop-tauri/src-tauri/server/src/web_shim.rs` | 2911 → 2926 | 追加 14 行 + 1 行白名单行按上游形态重排（见 §2.2 注） | `DD6D9C52CEAE40C7` |
| 3 | `desktop-tauri/src-tauri/src/remote/desktop_launch.rs` | 1011 → 1045 | 追加 37 行 + 3 行上游必需的 tuples 改写（`warnings` 字段 + 解析/透传） | `F06596C068C74E23` |

未改：`remote/local.rs` 不存在（`local` 实为 `agent2api_server::server::core::plugin_host::desktop_launch_local`，即 `plugin_host/wasm/desktop_launch` 模块）。已核对：该模块 21 个文件与上游 `_cmp_upstream/.../plugin_host/wasm/desktop_launch/**` 逐文件 SHA-256 **完全一致**，`local::LaunchWarning` 已存在（`operations.rs:30-37`，`code/message/action` 三字段、camelCase），`local::text` 已有，无需补。

## 2. DIFF 摘要

### 2.1 bridge.rs（上游参考：`_cmp_upstream/desktop-tauri/src-tauri/src/bridge.rs`）

上游行号 → 我方行号：

| 上游 | 内容 | 我方（改后行号） |
|---|---|---|
| `:441-443` | `getFingerprintRecords` / `saveFingerprintRecord` / `deleteFingerprintRecord`（路径 `/api/models/fingerprint/records`、`/records/delete`） | `:442-444`（另有 `:441` 一行分节注释） |
| `:498-499` | `getRoutingStickyCandidates: id => call('GET', '/api/routing/sticky/candidates' + toQuery({ id }))`；`rebindRoutingSticky: payload => call('POST', '/api/routing/sticky/rebind', payload || {})` | `:499-500` |
| `:662` | `stopCheckinAll: () => call('POST', '/api/accounts/checkin/cancel', {})` | `:663` |
| `:664` | `startCheckinAll: arg => call('POST', '/api/accounts/checkin/start', arg && typeof arg === 'object' ? arg : {})` | `:665` |
| `:665` | 上游原文：`getCheckinStatus: () => call('GET', '/api/accounts/checkin/status')` | `:668` → **改名 `getAccountsCheckinStatus`**（见下「getCheckinStatus 冲突处理」） |

`getCheckinStatus` 冲突处理（先核对上游原文后的结论）：
- 上游 bridge.rs 自身把 `getCheckinStatus` 定义了**两次**：`:633` 旧的 `GET /api/checkin/status`，`:665` 新的 `GET /api/accounts/checkin/status`；JS 对象字面量后者覆盖前者（上游 web_shim.rs 同样 `:2260` 与 `:2286` 重复）。
- 我方 `bridge.rs` 原 `:628`（改后 `:634`）已有旧 `getCheckinStatus: () => call('GET', '/api/checkin/status')`，属 OEM/既有内容，红线：不改。
- 上游 UI 唯一使用方 `ui-islands/src/islands/checkin-store.ts:93,500` 调用 `bridge().getCheckinStatus?.()` 期待的是**新**的 accounts job 状态（`CheckinJobStatus`）。我方 `ui-islands` 目前无 `getCheckinStatus` 调用（`grep` 为空），故不破坏任何现有调用点。
- 处理：保我方旧方法不动，新方法命名 **`getAccountsCheckinStatus: () => call('GET', '/api/accounts/checkin/status')`**（bridge `:668` / web_shim `:2288`），并在两处各加 2 行中文注释注明「仅此一处与上游命名不同、原因」。
- **给 W3/W4（sync-ui）的交接**：若合并上游 `checkin-store.ts`（其 `CheckinBridge.getCheckinStatus` / `watchCheckinJob` 调用 `bridge().getCheckinStatus?.()`），需将该 UI 调用处改为 `bridge().getAccountsCheckinStatus?.()`（或 `(bridge().getAccountsCheckinStatus ?? bridge().getCheckinStatus)?.()`），并同步 `checkin-run-result.test.ts` 的 mock 名；否则桌面端轮询会打到旧的 `/api/checkin/status`（返回形状不符、`status?.running` 为 undefined，轮询立即结束但不报错）。web_shim 侧同理。这是上游自身重复键缺陷，不是我方引入。

改后 bridge.rs 新增 13 行全文（行号见上表）：
```js
// :441
// 模型行为指纹记录（本地保存 / 列出 / 删除；与 web_shim.rs 同名方法成对）
getFingerprintRecords: () => call('GET', '/api/models/fingerprint/records'),
saveFingerprintRecord: payload => call('POST', '/api/models/fingerprint/records', payload || {}),
deleteFingerprintRecord: payload => call('POST', '/api/models/fingerprint/records/delete', payload || {}),
// :499-500
getRoutingStickyCandidates: id => call('GET', '/api/routing/sticky/candidates' + toQuery({ id })),
rebindRoutingSticky: payload => call('POST', '/api/routing/sticky/rebind', payload || {}),
// :662-668
// 叫停正在跑的手动批量签到；回 `{ cancelled }`。
stopCheckinAll: () => call('POST', '/api/accounts/checkin/cancel', {}),
// 起一轮后台的手动批量签到（立刻回状态，不等跑完）与它的状态（进度 / 结果）。
startCheckinAll: arg => call('POST', '/api/accounts/checkin/start', arg && typeof arg === 'object' ? arg : {}),
// 注意：上游 v3.7.4 此处仍叫 `getCheckinStatus`（与旧的 /api/checkin/status 同名、后者被覆盖）；
// 我方保留原有的旧 `getCheckinStatus`（/api/checkin/status）不动，故这个 accounts 状态方法改名 `getAccountsCheckinStatus`（仅此一处差异）。
getAccountsCheckinStatus: () => call('GET', '/api/accounts/checkin/status'),
```

我方 `bridge.rs` 与备份逐行比对：备份 1345 行全部按原顺序保留（0 缺失），仅新增 13 行，无重复键、无原行改写。

### 2.2 web_shim.rs（上游参考：`_cmp_upstream/desktop-tauri/src-tauri/server/src/web_shim.rs`）

| 上游 | 内容 | 我方（改后行号） |
|---|---|---|
| `:733-734`（白名单） | POST `noAuthReplay` 白名单加入 `/api/accounts/checkin/cancel`、`/api/accounts/checkin/start` | `:733-734`（连同原 `:733` 的 `/api/accounts/checkin` 合并成上游 `:732-735` 的原样 4 行形态） |
| `:2112-2114` | `getFingerprintRecords` / `saveFingerprintRecord` / `deleteFingerprintRecord`（`function` 写法） | `:2112-2114` |
| `:2201-2202` | `getRoutingStickyCandidates` / `rebindRoutingSticky` | `:2201-2202` |
| `:2281` | `stopCheckinAll: function () { return call('POST', '/api/accounts/checkin/cancel', {}); }` | `:2281` |
| `:2283-2285` | `startCheckinAll: function (arg) { return call('POST', '/api/accounts/checkin/start', arg && typeof arg === 'object' ? arg : {}); }` | `:2283-2285` |
| `:2286` | 上游原文 `getCheckinStatus: function () { return call('GET', '/api/accounts/checkin/status'); }` | `:2288` → 改名 `getAccountsCheckinStatus`（同 §2.1 说明） |

改后 web_shim.rs 新增内容：
```js
// :733-734（白名单，紧随上游 :732-735 形态）
        || requestPath === '/api/accounts/checkin' || requestPath === '/api/accounts/checkin/cancel'
        || requestPath === '/api/accounts/checkin/start'
// :2112-2114
    getFingerprintRecords: function () { return call('GET', '/api/models/fingerprint/records'); },
    saveFingerprintRecord: function (payload) { return call('POST', '/api/models/fingerprint/records', payload || {}); },
    deleteFingerprintRecord: function (payload) { return call('POST', '/api/models/fingerprint/records/delete', payload || {}); },
// :2201-2202
    getRoutingStickyCandidates: function (id) { return call('GET', '/api/routing/sticky/candidates' + toQuery({ id: id })); },
    rebindRoutingSticky: function (payload) { return call('POST', '/api/routing/sticky/rebind', payload || {}); },
// :2281-2288
    stopCheckinAll: function () { return call('POST', '/api/accounts/checkin/cancel', {}); },
    // 起一轮后台的手动批量签到（立刻回状态，不等跑完）与它的状态（进度 / 结果）。
    startCheckinAll: function (arg) {
      return call('POST', '/api/accounts/checkin/start', arg && typeof arg === 'object' ? arg : {});
    },
    // 注意：上游 v3.7.4 此处仍叫 `getCheckinStatus`（与旧的 /api/checkin/status 同名、后者被覆盖）；
    // 我方保留原有的旧 `getCheckinStatus` 不动，故这个 accounts 状态方法改名 `getAccountsCheckinStatus`（仅此一处差异）。
    getAccountsCheckinStatus: function () { return call('GET', '/api/accounts/checkin/status'); },
```

注（白名单 1 行重排）：原我方 `:733` 是 `|| requestPath === '/api/accounts/checkin' || requestPath === '/api/checkin-activity'`；按上游顺序拆成「含 cancel 的一行 + start 一行 + checkin-activity 一行」后，原行不再逐字存在（语义与集合相等，`/api/accounts/checkin`、`/api/checkin-activity` 仍在，且新增 cancel/start）。除此之外，备份 2911 行其余 2910 行逐字保留。

web_shim.rs 与上游整文件按块对齐比对：仅 1 处差异块 = 我方多出的 3 行（2 行注释 + `getAccountsCheckinStatus` 替换上游 `getCheckinStatus`），其余 2923 行逐字相同。

### 2.3 desktop_launch.rs（上游参考：`_cmp_upstream/desktop-tauri/src-tauri/src/remote/desktop_launch.rs`）

上游行号 → 我方行号（改后完全对齐，`cmp` 逐行一致）：

| 上游 | 内容 | 我方（改后） |
|---|---|---|
| `:121` | 结构体 `RemoteOperation` 增 `pub warnings: Vec<local::LaunchWarning>,`（位于 `proxy:` 之后、`pending_backup:` 之前） | `:121` |
| `:208` | 状态 JSON 增 `"warnings": self.warnings,`（`"proxy": proxy_json,` 之后） | `:208` |
| `:382-407` | 新增 `fn parse_remote_warnings(raw: Option<&Value>) -> Vec<local::LaunchWarning>`（≤8 条 `take(8)`；`code` 非空且 len ≤64 且仅 `a-z0-9_-`；`message` 用 `local::text(&msg, 512)`；`action` 为 None 或 `"relogin"`；反序列化失败 continue） | `:382-407` |
| `:617` | `prepare()`：`let (client_decl, package, warnings) = if selection.mode == local::LaunchMode::RestartOnly {` | `:617` |
| `:618-620` | RestartOnly 分支：`let (client_decl, package) = fetch_remote_spec(...).await?; (client_decl, package, Vec::new())` | `:618-620` |
| `:647-648` | else 分支尾部：`let warnings = parse_remote_warnings(checked.get("warnings")); (client_decl, checked["package"].clone(), warnings)` | `:647-648` |
| `:795` | `prepare()` 的 `RemoteOperation` 构造：`proxy: proxy_state,` 之后加 `warnings,` | `:795` |
| `:1024` | `recovery_prepare()` 恢复路径构造：`proxy: local::LaunchProxyState::disabled(),` 之后加 `warnings: Vec::new(),` | `:1024` |

备份对照：原 1011 行中 1008 行逐字保留；3 行改动为上游 warnings 透传所必需（原 `:588` `let (client_decl, package) = if ...` → 三元素解构；原 `:589` 的 `fetch_remote_spec(...)` → `let (client_decl, package) = fetch_remote_spec(...); (client_decl, package, Vec::new())`（上游 :618-620 形态）；原 `:616` `(client_decl, checked["package"].clone())` → 带 `warnings`）。改后与上游 `desktop_launch.rs` **逐行 0 差异**（1045 = 1045）。

前置核对：`local::LaunchWarning` 已存在（`server/src/server/core/plugin_host/wasm/desktop_launch/operations.rs:30-37`，`#[serde(rename_all = "camelCase")]`，字段 `code: String`、`message: String`、`action: Option<String>`），该 `desktop_launch` 模块 21 个文件与上游 SHA-256 完全一致 → **未修改 `local.rs`（不存在）**，无字段/方法需补。

## 3. VERIFICATION

### 3.1 必跑项：agent2api-server `cargo check --tests`（WSL）✅

命令（WSL，与任务给定一致）：
```bash
wsl -e bash -c 'export PATH=/opt/rust/tc/bin:/usr/bin:/bin:$PATH; export HOME=/tmp/githome_real CARGO_HOME=/tmp/cargohome_real CARGO_NET_GIT_FETCH_WITH_CLI=true; cd /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/_rel372c/Aggregate-api-main && cargo check --manifest-path desktop-tauri/src-tauri/server/Cargo.toml -p agent2api-server --tests 2>&1 | tail -40'
```
关键输出（结尾）：
```
warning: `agent2api-server` (lib test) generated 221 warnings (184 duplicates) (run `cargo fix --lib -p agent2api-server --tests` to apply 3 suggestions)
warning: `agent2api-server` (lib) generated 226 warnings (14 duplicates) (run `cargo fix --lib -p agent2api-server` to apply 25 suggestions)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 19m 03s
EXIT=0
```
- 仅既有 warnings（如 `plugin_host/tests.rs` 的 unused Result、`package.homepage` 冗余），无 error。web_shim.rs 经 `include_str!` 编入该 crate，因此其文本被 Rust 编译路径完整检查；bridge.rs 是另一 crate 的 `include_str!`，见 §3.2。
- 注：首次直跑因前序 cargo 持锁一度 `Blocking waiting for file lock on build directory`（EXIT=124 是 timeout 包装所致）；等锁释放后原命令 EXIT=0。

### 3.2 Tauri 主 crate（`workbuddy-proxy-desktop`）— ⚠️ NOT RUN（环境缺系统库）+ 语法解析替代

- WSL `cargo check --manifest-path desktop-tauri/src-tauri/Cargo.toml`（含 `--offline`、`-p workbuddy-proxy-desktop`）→ **EXIT=101**，错误仅在依赖的 build script：
  ```
  error: failed to run custom build command for `glib-sys v0.22.11`
  error: failed to run custom build command for `gobject-sys v0.22.9`
  cargo:warning=Could not run `PKG_CONFIG_ALLOW_SYSTEM_CFLAGS=1 pkg-config --libs --cflags gobject-2.0 ...`
  The pkg-config command could not be found.
  ```
- Windows `cargo.exe check --offline`：`error: no matching package named aead-stream`（本地无 registry 缓存）；不带 `--offline` 跑 10 分钟停在依赖解析（无 target 产物、CPU≈0）→ 已终止，**NOT RUN**。
- WSL `cargo metadata --no-deps` EXIT=0、`cargo tree --offline` EXIT=0（manifest 可解析）。
- 语法替代：把 `bridge.rs`、`desktop_launch.rs`（+ `player` 副本 `desktop_launch_worker.rs`）拷到 `/tmp` 单独 `rustc --edition 2021 --crate-type lib --emit=metadata`：**无任何语法类错误**（无 `expected one of / unexpected token / mismatched closing / unclosed delimiter`）；剩余均为独立编译缺依赖的 `E0433/E0432/E0425`（cannot find module/crate/attribute）及 `include_str!` 文件路径提示。说明两个文件括号/语法完整。desktop_launch.rs 的 warnings 逻辑与上游逐行一致（同一 crate 内类型 `local::LaunchWarning` 存在、`local::text` 在 `valid_parts` 已用、`is_none_or` 在我方 `:606`/`:637` 已用 → 同 Rust 版本可编译，判定为 Assumed 通过，待有 Tauri 依赖环境的 CI 复核）。

### 3.3 结构核对

- `bridge.rs`：备份 1345 行 0 缺失，新增 13 行（清单见 §2.1），无重复 `getCheckinStatus`（仅 `:634` 旧方法 + `:668` 新名 `getAccountsCheckinStatus`）。
- `web_shim.rs`：备份 2911 行仅 1 行（原 `:733`）被拆分重排；对上游整文件仅 1 处 3 行差异（有意重命名 + 注释）。
- `desktop_launch.rs`：与上游 1045 行 0 差异。
- 全部文件编码 UTF-8 无 BOM、LF 换行（改动前后一致：原文件即 LF）。

## 4. ROLLBACK

- **整文件还原（推荐）**：用备份覆盖 3 个文件（PowerShell）：
  ```powershell
  $bk = '_rel372c\_bak_w1w2'
  Copy-Item "$bk\desktop-tauri__src-tauri__src__bridge.rs"                    '_rel372c\Aggregate-api-main\desktop-tauri\src-tauri\src\bridge.rs' -Force
  Copy-Item "$bk\desktop-tauri__src-tauri__server__src__web_shim.rs"          '_rel372c\Aggregate-api-main\desktop-tauri\src-tauri\server\src\web_shim.rs' -Force
  Copy-Item "$bk\desktop-tauri__src-tauri__src__remote__desktop_launch.rs"    '_rel372c\Aggregate-api-main\desktop-tauri\src-tauri\src\remote\desktop_launch.rs' -Force
  ```
  （WSL 等价：`cp /mnt/c/.../_rel372c/_bak_w1w2/<bak> /mnt/c/.../_rel372c/Aggregate-api-main/<target>`，注意 `/mnt/c` 映射。）
- **按 git 逆操作**（若这批改动已提交）：`git checkout <commit>^ -- desktop-tauri/src-tauri/src/bridge.rs desktop-tauri/src-tauri/server/src/web_shim.rs desktop-tauri/src-tauri/src/remote/desktop_launch.rs`（本轮未提交，工作树无 git 可用）。
- **单点回滚**：三个文件互相独立，可分别恢复；`desktop_launch.rs` 若只回退，需同时回退 `:121/:208/:382-407/:617-649/:795/:1024` 全部 8 处，避免部分字段缺失导致编译失败。

## 5. 备注 / 交接

1. **getCheckinStatus 命名**：见 §2.1；W3/W4 合并上游 `checkin-store.ts`、`checkin-run-result.test.ts` 时需把 `getCheckinStatus` 调用/mock 改为 `getAccountsCheckinStatus`（或双名回退）。若后续决定完全照上游（让我方 `getCheckinStatus` 指向 accounts 接口），只需把 bridge `:634`、web_shim `:2260` 两行路径改成 `/api/accounts/checkin/status` 并删 `:668`/`:2288`——但那会覆盖我方旧语义，本轮未采用。
2. 未改：mobile/**、platform/**、server/**（除 web_shim.rs 这一指定文件）、ui-islands/**、任何版本号；未 git 提交/推送。
3. 环境：Tauri 主 crate check 的 NOT RUN 原因见 §3.2（glib-sys/gobject-sys 需 pkg-config 与 GTK 系统库；Windows 无离线 registry）。
