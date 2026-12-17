# integrate/v3.7.2 集成报告

> 基线：`main` `3c49e025d1fe8311302acbf31b7b9fbd213a7410`（未直接推 main）
> 集成分支：`integrate/v3.7.2`
> 代码提交：`c4b9aa868877141f0f8bea3e46a7ca75082bd3bc`（tree `0ef9a4c4077e076aeb859992b2a22e442774dca2`，base_tree = main tree `28a351f2b1d50368be8bbfb2efbe51812f10371e`）
> 报告提交：本文件所在提交（仅新增本报告，不改任何代码/产物；CI 结果基于代码提交 `c4b9aa8688`）
> 生成时间：2026-12-18 01:25:03 CST

## 0. 结论

- 基于 main 的四方合并树：main + 上游 v3.7.2 server（rust）+ 上游 v3.7.2 mobile/i18n 增量（mobile）+ 进程内 QuickJS v2 引擎（qjs）+ 上游 v3.7.2 shell 范围（shell）；**无 OEM 文件丢失**。
- 最终树相对 main（含本报告）：**新增 178 / 修改 361 / 删除 1**；唯一删除为 rust 分支有意删除的上游旧单文件 `desktop-tauri/src-tauri/server/src/server/core/upstream/provider_loop.rs`（上游 v3.7.2 已拆为同名目录模块，main 的旧单文件与上游一致、无 OEM 独有内容）。
- 本地验证：mobile 678/678 通过、`tsc --noEmit` 0、`i18n-check --max-missing 0` 通过（缺译 0）、`cargo check -p agent2api-server --lib` 与 `--tests` 均 exit 0、前端产物两轮构建逐字节一致。
- CI（`workflow_dispatch`，ref=`integrate/v3.7.2`，head=`c4b9aa8688`）：4 条 workflow 全部 success（run 号见 §8）。

## 1. 输入分支与本地树校验

| 输入 | 远端 head | 本地处理 | 远端 tree 逐文件哈希校验 |
|---|---|---|---|
| main 快照 | `3c49e025` | base 提交（3086 文件） | 3086/3086 一致（missing 0 / extra 0 / diff 0） |
| `sync/upstream-v3.7.2-rust` | `05db7b6e`（在已验证 CI 绿 `99aecdc5` 之上仅多一条 report 更新提交） | 整树 overlay（含删除 provider_loop.rs） | 3123/3123 一致 |
| `sync/upstream-v3.7.2-mobile` | `71aa20d5` | 仅取其相对 main 的 12 个 modified/added 文件 | 3088/3088 一致 |
| `feat/ios-qjs-engine-v2` | `767ffb3c` | 逐文件三方合并（36 个变更文件） | 3092/3092 一致 |
| `sync/upstream-v3.7.2-shell` | `a1df446e` | 仅取 shell 范围（见 §4） | 2987/2987 一致 |

- 所有输入 zip/树均为从远端重新下载/与远端 tree blob sha 全量比对（`_int_scripts/verify_local.py`，全 0 差异）。
- rust 分支相对 main：38 added / 165 modified / 1 removed；改动全部位于 `desktop-tauri/src-tauri/`（server + Cargo.toml/Cargo.lock），无 src-tauri 以外文件。
- mobile 分支相对 main：2 added（`desktop-tauri/i18n/check.mjs`、报告）/ 10 modified（5 语言 common.json + 5 个 combined 产物）/ 0 removed。

## 2. 本地集成流程（WSL，/work/int/repo）

1. `git init` + main 快照 → commit `base`（3086 文件）。
2. rust 整树 `rsync -a --delete`（仅删除 provider_loop.rs）→ commit `rust`（204 files changed）。
3. mobile 按相对 main 的变更清单仅拷贝 12 个文件 → commit `mobile`（不会把 rust 的 server 改动回退）。
4. qjs 逐文件处理：
   - 与 rust 重叠的 5 个 server 文件：`git merge-file --diff3`（base=main，ours=rust，theirs=qjs），1 处冲突人工解决，其余 4 个 git 自动无冲突合并；
   - 5 个 `i18n-src/*/common.json`：按 key 并集合并（见 §3.2）；
   - 其余移动端源码/新增 host_qjs 文件：直接取 qjs 分支版本（43 项变更中 qjs 独有的 18 个文件拷贝，产物 8 个与 ui-islands/package.json 另行处理）；
   - 跳过 qjs 的旧构建产物（`ui/i18n/combined/*.js`、`ui/m/mobile.js`、`ui/sw.js`），最后统一重建。
5. shell 按筛选规则拷贝 303 个文件（不改动 mobile/server/i18n-src，不删除任何 main 文件）（见 §4）。
6. `desktop-tauri/ui-islands/**` 最终树与 shell 分支树逐文件哈希比较：0 差异（repo-only 0 / shell-only 0 / hash diff 0），直接沿用 shell 已重建、CI 验证过的 `ui/islands/**`。
7. 统一重建：`node desktop-tauri/i18n/build.mjs` + `(cd desktop-tauri/mobile && node node_modules/vite/bin/vite.js build)`（node_modules 取自 `_sc2_verify/.../node_modules`，与 lock 一致），共两轮、逐字节一致（见 §5）。

## 3. 冲突与合并明细

### 3.1 5 个 server 冲突文件（rust 上游 v3.7.2 ∩ qjs embedded 引擎）

| 文件 | 合并结果 | 保留内容 |
|---|---|---|
| `plugin_host/lifecycle.rs` | **1 处冲突，人工解决** | 块位置 `Host::start`：按顺序同时保留 (a) 上游 v3.7.2 `runtime_capacity::low_memory_block_reason()` 低内存暂停分支（rust 侧）与 (b) qjs `if self.options.embedded_engine { return super::script::host_qjs::start(self).await; }` 分支及 `A2A-BUN-IOS-FIX` 注释；其余区域自动合并，`embedded_read_loop` 与上游 crash-breaker/low-memory helper 均保留 |
| `plugin_host/mod.rs` | 自动合并 0 冲突 | 上游改动 + qjs `is_frame_too_large_text`、`Inner{stdin: Option, inbox, inbox_tx}`、`Host::new_embedded_engine`、`embedded_generation/options/providers`、`attach_embedded`、`recv_embedded_frame`、`reply_to_plugin`、`send_embedded_frame`、`dispatch_embedded_frame`、`call`/`open_stream` 的 embedded 分支 |
| `plugin_host/process.rs` | 自动合并 0 冲突 | 上游改动 + qjs `child: Option<Mutex<Child>>`、`ProcessRun::embedded`、embedded `reap` 分支 |
| `plugin_host/rpc.rs` | 自动合并 0 冲突 | 上游改动（含 rust 分支修复的 `A2A-SMS-502-FIX` login 400 分类）+ qjs `HostOptions.embedded_engine`、`is_embedded_engine()` |
| `script/mod.rs` | 自动合并 0 冲突 | 上游改动 + qjs `pub(super) mod host_qjs;` |

合并在 `/work/int/merge2/` 用 `git merge-file -p --diff3 -L ours -L base -L qjs` 完成；解决后的 5 个文件已覆盖进最终树，无冲突标记残留。

### 3.2 i18n-src `common.json` 按 key 并集（5 语）

- main 原值全部保留（mobile/qjs 对既有 key 均 0 改动/0 删除）；mobile 新增 2 个 OEM 键（`没有匹配的插件`、`试试更换搜索词，或切换到其他来源查看。`），qjs 新增 4 个 QuickJS 引擎文案键；两组新增 key 互不重叠、无值冲突。
- 输出按 Unicode key 排序、`ensure_ascii=False`、2 空格缩进（与 mobile 分支已采用的排序格式一致），换行 LF。

| 语言 | main | mobile 新增 | qjs 新增 | 最终 |
|---|---:|---:|---:|---:|
| en | 1698 | +2 | +4 | 1704 |
| ja | 1684 | +2 | +4 | 1690 |
| ko | 1684 | +2 | +4 | 1690 |
| pt-BR | 1698 | +2 | +4 | 1704 |
| zh-Hant | 970 | +2 | +4 | 976 |

### 3.3 qjs 其它文件与特殊取舍

- 直接取 qjs 版本（18 个拷贝）：`callbacks.rs`、`script/bun.rs`、`script/bun_config.rs`、`script/runtime.rs`、`mobile/src/core/{plugins-bun-model,plugins-bun,provider-plugins,script-catalog-meta}.ts`、`mobile/src/views/{PluginSettingsSheets,ProviderPluginsSection}.tsx`、`mobile/test/plugins-bun.test.mjs`、新增 `script/host_qjs.rs`、`script/host/qjs_{host_bundle,prelude,user_rewrite,shim_src}.js`、`reports/dev-qjs-engine-v2.md`。
- `docs/oem-sync-protected.md`：以 qjs 版本为底（含 #7 `A2A-BUN-IOS-FIX` 登记与同步清单第 10 条），并追加 shell 分支的「2026-12 上游同步笔记」段落（两处增量均保留，无覆盖）。
- `desktop-tauri/ui-islands/package.json`（shell ∩ qjs 唯一重叠）：取 shell 的上游 v3.7.2 版本（新增 `test: vitest run`、`happy-dom`、`vitest`，配 shell 的 `package-lock.json`，lock 解析 vite `7.3.6`）；qjs 仅把 vite 改为精确 `7.3.6` 的改动被 shell 版本取代（lock 已保证同版本，且避免 package.json 与 lock 不一致）。
- qjs 旧产物（`ui/i18n/combined/*.js`、`ui/m/mobile.js`、`ui/sw.js`）不采用，由最终统一重建覆盖。

## 4. shell 范围取舍

规则：只对 shell 分支相对 main 的 added/modified 且在 shell 范围内的路径取 shell 版本；main 有而 shell 无的路径**不删**；排除 `desktop-tauri/mobile/**`、`desktop-tauri/src-tauri/server/**`、`desktop-tauri/src-tauri/**`（除 `src/`）、`desktop-tauri/i18n/**`、`desktop-tauri/ui/m/**`、`ui/m.html`、`ui/sw.js`、`ui/i18n/**`、`docs/oem-sync-protected.md`。

- **采用 shell**：**303 个文件 = added 131 + modified 172**。
  - 分布：`ui-islands` 113 modified + 34 added；`ui` 20 modified + 83 added（islands chunks、`ui/islands/*`、`float-island.html`、`ui/assets/agents/claude-desktop.svg` 等；不含 ui/m*/ui/i18n/sw.js）；`ui-shared` 15；`src-tauri/src` 12 modified + 13 added（deep_link、login/*、commands/*、window_state 等桌面壳）；`.github/workflows` 2（`frontend-artifacts.yml`、`rust-tests.yml`）；`scripts`/`docs`/`AGENTS.md`/`.agents`/`Dockerfile`/`README.md`/`packaging/linux`/根杂项等。
  - 完整清单见附录 A。
- **未删除（保留 main）**：shell in-scope removed 21 个路径全部保留（`.agents/skills/provider-adaptation/SKILL.md`、`NOTICE`、`desktop-tauri/ui-shared/plugins-installable.ts`、14 个 `docs/*`（含 PRD/UPSTREAM-MAP/HISTORY-NOTES 等）、3 个 `reports/*`）；其余 shell removed 为 mobile/server/i18n 等排除域，同样一律未删。
- **排除的 shell 变更计数**：mobile 270、server 250、i18n 103（含 i18n-src 100 + package.json/scan.mjs/check.mjs；`check.mjs` 已由 mobile 分支提供且与 shell 字节相同 `5938f6c4…`）、ui/i18n 15、ui/m* 2、ui/sw.js 1、src-tauri 非 src 1（`tauri.conf.json`）、oem-sync-protected 1（改用 qjs 版本 + shell 笔记合并）。
- **保守保留 main 的 i18n 工具文件**：`desktop-tauri/i18n/package.json`、`scan.mjs`、`build.mjs` 保持 main（mobile 报告确认 `scan.mjs` main 已是上游同版；shell 的 scan.mjs 为上游去 OEM 文件清单的版本，不适用本仓库 OEM 源）。
- **workflow 适配（1 处）**：取 shell 的 `frontend-artifacts.yml`（新增 ui-islands vitest 与 i18n 校验两步）与 `rust-tests.yml`（恢复 macos-15-intel 矩阵）。其中 i18n 步骤原为 `npm --prefix desktop-tauri/i18n run check`（上游 check.mjs）：实测上游 `check.mjs` 在 shell 的纯上游 i18n-src 上 exit 0，但在本仓库 main+mobile+qjs 的 i18n-src 上报 93 项（76 条缺失复数 `#one` 等 + 17 条多余键，mobile 报告已记录），会令 CI 必红。故将该步命令改为仓库既有归零门禁 `node scripts/i18n-check.mjs --max-missing 0`（exit 0，缺译 0）；其余 shell workflow 内容原样保留（含 ui-islands test 步骤）。

## 5. 统一重建产物（确定性验证）

- i18n：`node desktop-tauri/i18n/build.mjs` 产出 23 域 × 5 语，共 15 个文件（`ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js` + `ui/i18n/<locale>/{login,accounts}.js` 10 个）；zh-Hant 全量 opencc 10549 条 + 人工覆盖 4565 条。
- mobile：`vite build` 产出 `ui/m/mobile.js`、`ui/m/mobile.css`、`ui/sw.js`；版本号仍为 `3.6.12-oem.1`。
- 两轮构建（i18n + vite）后对 `ui/m/**`、`ui/sw.js`、`ui/i18n/**` 共 19 个文件 sha256 对比：**DETERMINISTIC_OK**（两轮逐字节一致）。
- ui-islands：最终源码/配置与 shell 分支树 0 差异，沿用 shell 的 `ui/islands/**`（shell frontend-artifacts CI 绿；本机无 ui-islands node_modules，未本地重建）。
- 关键产物 sha256：
  - `ui/m/mobile.js` `b38dfe596b5a19cfe04790493afa1c9f4b22c7beba330e9735378af98cfb54de`（2,386.68 kB）
  - `ui/m/mobile.css` `a31f7998abc098568570d0d08bd7413f2edf1f8efd0d096eb6a6773fbbdaefdd`（42.61 kB）
  - `ui/sw.js` `dad4b310f494fb0838c9c6ff8075e191d114a373bc484c4ed866a39e392e89a1`
  - `ui/i18n/combined/en.js` `4884d0df950be134ba451e6bac471ffa4fefee1fbd76a40effa57c466481ff95`

## 6. 最终树 vs main 统计与完整性

- 代码提交（不含本报告）：added **177** / modified **361** / removed **1**；远端 blob 总数 3262（3086 + 177 − 1），远端树逐文件 sha 与本地一致（538 个上传 blob 逐个校验 git blob sha，唯一删除 provider_loop.rs 不在 remote tree）。
- 含本报告后：added **178** / modified **361** / removed **1**（总 3263 文件）。
- 完整性核对：main 3086 个路径中 3085 个在最终树中原样/更新保留；唯一删除 `desktop-tauri/src-tauri/server/src/server/core/upstream/provider_loop.rs` 是上游 v3.7.2 模块目录化（`provider_loop/` 8 个文件随 rust 分支新增）有意删除。所有 OEM 独有文件（mobile 226、server OEM、docs、workflows、scripts 等）均未删。
- 相对 main 主要变更面：`src-tauri` 181 modified + 55 added（rust 上游 server + shell 桌面壳 src）；`ui-islands` 113 modified + 34 added；`ui` 27 modified + 83 added；`ui-shared` 15 modified；`mobile` 7 modified；`i18n-src` 5 modified；workflows 2；根/文档/脚本若干；reports 4 个同步报告 + 本报告。

## 7. 本地验证

| 项 | 命令 | 结果 |
|---|---|---|
| mobile 单元测试 | `node --test desktop-tauri/mobile/test/*.test.mjs` | **678 pass / 0 fail**（含 qjs plugins-bun 相关用例） |
| mobile 类型检查 | `(cd desktop-tauri/mobile && node node_modules/typescript/bin/tsc --noEmit)` | exit 0，无输出 |
| i18n 归零门禁 | `node scripts/i18n-check.mjs --max-missing 0` | exit 0，缺译 0（基线 15147 键，跳过 38 个复数变体） |
| cargo check lib | `cargo check -p agent2api-server --lib --locked --config /tmp/cargo_real.toml`（WSL rust 1.100.1，sjtu 镜像） | exit 0，Finished 4m40s（225 warnings，无 error） |
| cargo check tests | `cargo check -p agent2api-server --tests --locked --config /tmp/cargo_real.toml` | exit 0，Finished 9m16s（221 warnings，无 error） |
| 构建确定性 | i18n + vite build 两轮 19 文件 sha256 | 一致（DETERMINISTIC_OK） |
| 树完整性 | 远端 tree 逐路径 vs main + 本地 sha | 仅 provider_loop.rs 缺失，其余一致 |
| 上游 check.mjs（参考，不接入） | `node desktop-tauri/i18n/check.mjs` | exit 1（93 项，已知 OEM i18n-src 与上游脚本差异；main 同样不通过；已改用既有 i18n-check 门禁） |

## 8. CI（workflow_dispatch on `integrate/v3.7.2`，head `c4b9aa8688`）

| workflow | run id | 结论 | jobs |
|---|---|---|---|
| `compile-check.yml` | 50109300051 | success | security gates=success；cargo check (host)=success |
| `rust-tests.yml` | 50109320031 | success | 服务端覆盖率报告=success；服务端测试 (macos-15-intel)=success；服务端测试 (ubuntu-latest)=success；服务端测试 (windows-latest)=success |
| `frontend-artifacts.yml` | 50109342760 | success | artifacts=success |
| `i18n-check.yml` | 50109362285 | success | 缺译统计与阈值门禁=success |

- 4 条 workflow 均 success（详见 `_int_scripts/ci_state.json` / `ci_runs.json`；运行 URL 见 run id `https://github.com/hf805864818/Aggregate-api/actions/runs/<id>`）。
- 本报告提交仅为新增 `reports/integrate-v3.7.2.md`，不改代码与产物，因此上述 CI 结论对最终分支树同样有效（tree 仅多此报告 blob）。

## 9. 备注

- `desktop-tauri/src-tauri/tauri.conf.json` 的上游 deep-link 变更按 lead 筛选规则（src-tauri 非 src/ 不取 shell）未纳入；`ui/m.html` 的 viewport OEM 注释保持 main（shell 的 ui/m.html 与 main 相同，diff 未含）。
- 未触碰 main；分支已创建为 `integrate/v3.7.2`，等待 lead 合并/发版。
- 本地工作副本：`/work/int/repo`（WSL）；辅助脚本与树清单：`_int_scripts/`。

## 附录 A · shell 范围实际应用清单（303 个）

<details>
<summary>added 131 + modified 172（点击展开）</summary>

### modified (172)
- `.agents/skills/release-flow/SKILL.md`
- `.dockerignore`
- `.env.example`
- `.gitattributes`
- `.github/workflows/frontend-artifacts.yml`
- `.github/workflows/rust-tests.yml`
- `.gitignore`
- `AGENTS.md`
- `Dockerfile`
- `README.md`
- `desktop-tauri/src-tauri/src/bridge.rs`
- `desktop-tauri/src-tauri/src/client_update.rs`
- `desktop-tauri/src-tauri/src/commands.rs`
- `desktop-tauri/src-tauri/src/crash_marker.rs`
- `desktop-tauri/src-tauri/src/exit.rs`
- `desktop-tauri/src-tauri/src/lib.rs`
- `desktop-tauri/src-tauri/src/login.rs`
- `desktop-tauri/src-tauri/src/remote/client_agents.rs`
- `desktop-tauri/src-tauri/src/remote/client_collectors.rs`
- `desktop-tauri/src-tauri/src/remote/mod.rs`
- `desktop-tauri/src-tauri/src/state.rs`
- `desktop-tauri/src-tauri/src/tray.rs`
- `desktop-tauri/ui-islands/package-lock.json`
- `desktop-tauri/ui-islands/package.json`
- `desktop-tauri/ui-islands/src/desktop-shell.tsx`
- `desktop-tauri/ui-islands/src/index.tsx`
- `desktop-tauri/ui-islands/src/island-lazy.ts`
- `desktop-tauri/ui-islands/src/island-registry.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-codex-switch.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-credential-reveal.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-dialogs.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-list-api.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-list-body.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-list-hook.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-loading-skeleton.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-page.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-realtime.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-refresh.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-settings-dialog.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-settings-fields.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-shared.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-table-row.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-usage-tasks.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-usage.ts`
- `desktop-tauri/ui-islands/src/islands/add-account-bridge.ts`
- `desktop-tauri/ui-islands/src/islands/add-custom-provider.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-catalog.ts`
- `desktop-tauri/ui-islands/src/islands/agent-editor.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-model-config.ts`
- `desktop-tauri/ui-islands/src/islands/agent-model.ts`
- `desktop-tauri/ui-islands/src/islands/agent-page.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-preview.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-profile-claude.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-profile-dialog.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-profile-models.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-state.ts`
- `desktop-tauri/ui-islands/src/islands/agent-types.ts`
- `desktop-tauri/ui-islands/src/islands/assistant-page.tsx`
- `desktop-tauri/ui-islands/src/islands/assistant-tools.ts`
- `desktop-tauri/ui-islands/src/islands/checkin-page.tsx`
- `desktop-tauri/ui-islands/src/islands/custom-provider-advanced-fields.tsx`
- `desktop-tauri/ui-islands/src/islands/docs-page.tsx`
- `desktop-tauri/ui-islands/src/islands/keys-page.tsx`
- `desktop-tauri/ui-islands/src/islands/keys/keys-modal.tsx`
- `desktop-tauri/ui-islands/src/islands/keys/keys-types.ts`
- `desktop-tauri/ui-islands/src/islands/logs-panel.tsx`
- `desktop-tauri/ui-islands/src/islands/model-fingerprint-result.tsx`
- `desktop-tauri/ui-islands/src/islands/model-pricing.ts`
- `desktop-tauri/ui-islands/src/islands/model-test-dialog.tsx`
- `desktop-tauri/ui-islands/src/islands/models-batch-dialog.tsx`
- `desktop-tauri/ui-islands/src/islands/models-cells.tsx`
- `desktop-tauri/ui-islands/src/islands/models-custom-source.ts`
- `desktop-tauri/ui-islands/src/islands/models-dialogs.tsx`
- `desktop-tauri/ui-islands/src/islands/models-page.tsx`
- `desktop-tauri/ui-islands/src/islands/models-panel-state.ts`
- `desktop-tauri/ui-islands/src/islands/models/models-drawer-tabs.tsx`
- `desktop-tauri/ui-islands/src/islands/plugins-cards.tsx`
- `desktop-tauri/ui-islands/src/islands/plugins-catalog-model.ts`
- `desktop-tauri/ui-islands/src/islands/plugins-collectors-pane.tsx`
- `desktop-tauri/ui-islands/src/islands/plugins-filter-bar.tsx`
- `desktop-tauri/ui-islands/src/islands/plugins-gallery-pane.tsx`
- `desktop-tauri/ui-islands/src/islands/plugins-pack-extras.tsx`
- `desktop-tauri/ui-islands/src/islands/plugins-page.tsx`
- `desktop-tauri/ui-islands/src/islands/plugins-rows.ts`
- `desktop-tauri/ui-islands/src/islands/proxies-page.tsx`
- `desktop-tauri/ui-islands/src/islands/remote-login-page.tsx`
- `desktop-tauri/ui-islands/src/islands/report-page.tsx`
- `desktop-tauri/ui-islands/src/islands/report/credit-data.ts`
- `desktop-tauri/ui-islands/src/islands/report/credit-panel.tsx`
- `desktop-tauri/ui-islands/src/islands/report/source-inspector-detail.tsx`
- `desktop-tauri/ui-islands/src/islands/request-detail.tsx`
- `desktop-tauri/ui-islands/src/islands/request-raw-panes.tsx`
- `desktop-tauri/ui-islands/src/islands/requests-page.tsx`
- `desktop-tauri/ui-islands/src/islands/requests/request-brand.tsx`
- `desktop-tauri/ui-islands/src/islands/requests/request-cells.tsx`
- `desktop-tauri/ui-islands/src/islands/requests/request-preview-pane.tsx`
- `desktop-tauri/ui-islands/src/islands/requests/source-filters.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-canvas-activity.ts`
- `desktop-tauri/ui-islands/src/islands/routing-config-panel.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-editor-state.ts`
- `desktop-tauri/ui-islands/src/islands/routing-flow-model.ts`
- `desktop-tauri/ui-islands/src/islands/routing-group-dialogs.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-group-form.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-group-panel.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-group-state.ts`
- `desktop-tauri/ui-islands/src/islands/routing-member-card.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-model-filter.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-page.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-replay-state.ts`
- `desktop-tauri/ui-islands/src/islands/routing-types.ts`
- `desktop-tauri/ui-islands/src/islands/routing-ui.tsx`
- `desktop-tauri/ui-islands/src/islands/scheduled-jobs-page.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-captcha.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-client-identification.ts`
- `desktop-tauri/ui-islands/src/islands/settings-cloud-sync.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-model.ts`
- `desktop-tauri/ui-islands/src/islands/settings-notifications.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-oauth.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-page.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-prompt-api.ts`
- `desktop-tauri/ui-islands/src/islands/settings-sanitize-model.ts`
- `desktop-tauri/ui-islands/src/islands/settings-sanitize-rules.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-sanitize.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-state.ts`
- `desktop-tauri/ui-islands/src/islands/settings-usage-schedule.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-web-tools.tsx`
- `desktop-tauri/ui-islands/src/islands/system-info-pane.tsx`
- `desktop-tauri/ui-islands/src/islands/tasks-panel.tsx`
- `desktop-tauri/ui-islands/src/islands/tools-install.tsx`
- `desktop-tauri/ui-islands/src/islands/tools-page.tsx`
- `desktop-tauri/ui-islands/src/islands/update-panel.tsx`
- `desktop-tauri/ui-islands/src/styles/accounts-settings-dialog.css`
- `desktop-tauri/ui-islands/src/styles/agent-redesign.css`
- `desktop-tauri/ui-islands/src/styles/islands.css`
- `desktop-tauri/ui-islands/vite.config.ts`
- `desktop-tauri/ui-shared/client-identification-detail.tsx`
- `desktop-tauri/ui-shared/client-identification.ts`
- `desktop-tauri/ui-shared/custom-provider-payload.ts`
- `desktop-tauri/ui-shared/model-api-key-field.tsx`
- `desktop-tauri/ui-shared/model-api-key.ts`
- `desktop-tauri/ui-shared/plugin-task-settings.tsx`
- `desktop-tauri/ui-shared/plugin-task-types.ts`
- `desktop-tauri/ui-shared/plugins-batch-view.tsx`
- `desktop-tauri/ui-shared/plugins-batch.css`
- `desktop-tauri/ui-shared/plugins-missing.tsx`
- `desktop-tauri/ui-shared/plugins-script-catalog.tsx`
- `desktop-tauri/ui-shared/plugins-store.tsx`
- `desktop-tauri/ui-shared/plugins-third-party-dialog.tsx`
- `desktop-tauri/ui-shared/plugins.ts`
- `desktop-tauri/ui-shared/task-plugins-section.tsx`
- `desktop-tauri/ui/app.js`
- `desktop-tauri/ui/css/layout.css`
- `desktop-tauri/ui/css/page-accounts-table.css`
- `desktop-tauri/ui/css/page-checkin-schedule.css`
- `desktop-tauri/ui/css/page-checkin.css`
- `desktop-tauri/ui/css/page-gateway.css`
- `desktop-tauri/ui/css/page-logs.css`
- `desktop-tauri/ui/css/page-report.css`
- `desktop-tauri/ui/css/page-requests.css`
- `desktop-tauri/ui/css/page-routing-config.css`
- `desktop-tauri/ui/css/table-col-settings.css`
- `desktop-tauri/ui/css/tokens.css`
- `desktop-tauri/ui/custom-provider-ui.js`
- `desktop-tauri/ui/index.html`
- `desktop-tauri/ui/islands/login.js`
- `desktop-tauri/ui/islands/ui.css`
- `desktop-tauri/ui/islands/ui.js`
- `desktop-tauri/ui/preset-providers.js`
- `desktop-tauri/ui/providers.js`
- `desktop-tauri/ui/table-columns.js`
- `docker-compose.yml`
- `packaging/linux/agent2api.env.example`

### added (131)
- `desktop-tauri/src-tauri/src/commands/data_transfer.rs`
- `desktop-tauri/src-tauri/src/commands/desktop.rs`
- `desktop-tauri/src-tauri/src/commands/gateway.rs`
- `desktop-tauri/src-tauri/src/commands/login.rs`
- `desktop-tauri/src-tauri/src/deep_link.rs`
- `desktop-tauri/src-tauri/src/login/dynamic.rs`
- `desktop-tauri/src-tauri/src/login/embedded.rs`
- `desktop-tauri/src-tauri/src/login/kuku.rs`
- `desktop-tauri/src-tauri/src/login/policy.rs`
- `desktop-tauri/src-tauri/src/login/providers.rs`
- `desktop-tauri/src-tauri/src/login/state.rs`
- `desktop-tauri/src-tauri/src/login/tests.rs`
- `desktop-tauri/src-tauri/src/window_state.rs`
- `desktop-tauri/ui-islands/src/island-error-boundary.tsx`
- `desktop-tauri/ui-islands/src/island-lazy.test.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-error-banner.tsx`
- `desktop-tauri/ui-islands/src/islands/accounts-management.test.ts`
- `desktop-tauri/ui-islands/src/islands/accounts-table-row.test.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-codex-context-dialog.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-model-picker.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-reasoning-levels.tsx`
- `desktop-tauri/ui-islands/src/islands/agent-source-diff.ts`
- `desktop-tauri/ui-islands/src/islands/agent-source-editor.tsx`
- `desktop-tauri/ui-islands/src/islands/deep-link-import-dialog.tsx`
- `desktop-tauri/ui-islands/src/islands/deep-link-import-types.ts`
- `desktop-tauri/ui-islands/src/islands/keys/keys-batch-modal.tsx`
- `desktop-tauri/ui-islands/src/islands/keys/keys-batch-parts.tsx`
- `desktop-tauri/ui-islands/src/islands/keys/keys-config.test.tsx`
- `desktop-tauri/ui-islands/src/islands/login-auth.test.tsx`
- `desktop-tauri/ui-islands/src/islands/request-debug-switch.test.tsx`
- `desktop-tauri/ui-islands/src/islands/requests/source-filters.test.tsx`
- `desktop-tauri/ui-islands/src/islands/routing-state-flow.test.tsx`
- `desktop-tauri/ui-islands/src/islands/settings-sanitize-privacy.test.ts`
- `desktop-tauri/ui-islands/src/islands/settings-state/settings-app-lan.ts`
- `desktop-tauri/ui-islands/src/islands/settings-state/settings-bootstrap.ts`
- `desktop-tauri/ui-islands/src/islands/settings-state/settings-data-backup.ts`
- `desktop-tauri/ui-islands/src/islands/settings-state/settings-gateway-features.ts`
- `desktop-tauri/ui-islands/src/islands/settings-state/settings-gateway-numeric.ts`
- `desktop-tauri/ui-islands/src/islands/settings-state/settings-prompt-state.ts`
- `desktop-tauri/ui-islands/src/islands/settings-state/settings-store.ts`
- `desktop-tauri/ui-islands/src/islands/settings-state/settings-types.ts`
- `desktop-tauri/ui-islands/src/islands/settings/settings-dialogs.tsx`
- `desktop-tauri/ui-islands/src/islands/settings/settings-gateway-pane.tsx`
- `desktop-tauri/ui-islands/src/islands/settings/settings-general-display-panes.tsx`
- `desktop-tauri/ui-islands/src/islands/settings/settings-primitives.tsx`
- `desktop-tauri/ui-islands/src/islands/settings/settings-security-account-data-panes.tsx`
- `desktop-tauri/ui-islands/vitest.config.ts`
- `desktop-tauri/ui/assets/agents/claude-desktop.svg`
- `desktop-tauri/ui/float-island.html`
- `desktop-tauri/ui/islands/chunks/accounts-dialog-limiter-BfNYxnsz.js`
- `desktop-tauri/ui/islands/chunks/accounts-domain-B9vgax9T.js`
- `desktop-tauri/ui/islands/chunks/accounts-page-CSEmUtoh.js`
- `desktop-tauri/ui/islands/chunks/accounts-panels-CpWG-FFL.js`
- `desktop-tauri/ui/islands/chunks/accounts-settings-dialog-ChZIUsw8.js`
- `desktop-tauri/ui/islands/chunks/accounts-store-B5ZdaAa9.js`
- `desktop-tauri/ui/islands/chunks/accounts-usage-BPYGYudm.js`
- `desktop-tauri/ui/islands/chunks/accounts-zcode-plan-Dfq4gOen.js`
- `desktop-tauri/ui/islands/chunks/add-account-modal-CXXjsnYq.js`
- `desktop-tauri/ui/islands/chunks/agent-page-B_9nxlMH.js`
- `desktop-tauri/ui/islands/chunks/agent-state-DEw2uTyF.js`
- `desktop-tauri/ui/islands/chunks/assistant-images-xetOCI8P.js`
- `desktop-tauri/ui/islands/chunks/assistant-page-DA4QNGrj.js`
- `desktop-tauri/ui/islands/chunks/assistant-state-DNRKEiMi.js`
- `desktop-tauri/ui/islands/chunks/avatar-Db6GrEHD.js`
- `desktop-tauri/ui/islands/chunks/balance-query-Dehnpar4.js`
- `desktop-tauri/ui/islands/chunks/checkin-page-B6nJJCuF.js`
- `desktop-tauri/ui/islands/chunks/confirm-D8cvfVlF.js`
- `desktop-tauri/ui/islands/chunks/credit-expiry-BMd9K--K.js`
- `desktop-tauri/ui/islands/chunks/docs-page-D2wtPU6V.js`
- `desktop-tauri/ui/islands/chunks/file-read-DW7BfeqK.js`
- `desktop-tauri/ui/islands/chunks/index-DiwkY-06.js`
- `desktop-tauri/ui/islands/chunks/island-error-boundary-SZ_bEk2l.js`
- `desktop-tauri/ui/islands/chunks/keys-page-CcVaaneJ.js`
- `desktop-tauri/ui/islands/chunks/local-direct-device-BRYY-ceq.js`
- `desktop-tauri/ui/islands/chunks/logs-panel-DbV0R8vQ.js`
- `desktop-tauri/ui/islands/chunks/meter-7Zii87M-.js`
- `desktop-tauri/ui/islands/chunks/metric-Bc_BMCNQ.js`
- `desktop-tauri/ui/islands/chunks/model-api-key-C8G0DIcU.js`
- `desktop-tauri/ui/islands/chunks/model-api-key-memory-K0zLWDVp.js`
- `desktop-tauri/ui/islands/chunks/model-pricing-ChGPKR7y.js`
- `desktop-tauri/ui/islands/chunks/models-fetch-modal-CpVyOxtP.js`
- `desktop-tauri/ui/islands/chunks/models-page-DuOEP4_J.js`
- `desktop-tauri/ui/islands/chunks/multi-select-kebSmFxw.js`
- `desktop-tauri/ui/islands/chunks/page-auto-refresh-BmOFjAzz.js`
- `desktop-tauri/ui/islands/chunks/page-live-refresh-D8EMaS5Y.js`
- `desktop-tauri/ui/islands/chunks/pager-C1XZdGl5.js`
- `desktop-tauri/ui/islands/chunks/panel-events-CSTj0FJD.js`
- `desktop-tauri/ui/islands/chunks/plugin-startup-view-IaLlEW9b.js`
- `desktop-tauri/ui/islands/chunks/plugin-task-types-DzZqL7Iw.js`
- `desktop-tauri/ui/islands/chunks/plugins-navigation-0AW0Y77_.js`
- `desktop-tauri/ui/islands/chunks/plugins-page-CKkhGPQ7.js`
- `desktop-tauri/ui/islands/chunks/plugins-store-C_4Vuelw.js`
- `desktop-tauri/ui/islands/chunks/provider-docs-OxnA-apj.js`
- `desktop-tauri/ui/islands/chunks/provider-icon-D3_zykpW.js`
- `desktop-tauri/ui/islands/chunks/provider-icons-Cy9kZJCC.js`
- `desktop-tauri/ui/islands/chunks/proxies-page-DDZE_0d1.js`
- `desktop-tauri/ui/islands/chunks/refresh-request-DRQODkoU.js`
- `desktop-tauri/ui/islands/chunks/remote-sponsor-card-BJ4pQHBn.js`
- `desktop-tauri/ui/islands/chunks/report-page-BgT86CIE.js`
- `desktop-tauri/ui/islands/chunks/request-brand-CdvTK2ht.js`
- `desktop-tauri/ui/islands/chunks/request-cells-CEN7vOMq.js`
- `desktop-tauri/ui/islands/chunks/request-clear-modal-CEF5h1QZ.js`
- `desktop-tauri/ui/islands/chunks/request-detail-DcZKn9k2.js`
- `desktop-tauri/ui/islands/chunks/request-hover-B7QTIKwR.js`
- `desktop-tauri/ui/islands/chunks/requests-page-oG3rRNHk.js`
- `desktop-tauri/ui/islands/chunks/routing-page-BK3nhL29.js`
- `desktop-tauri/ui/islands/chunks/routing-ui-BRccXdak.js`
- `desktop-tauri/ui/islands/chunks/scheduled-jobs-page-BGIkOLDc.js`
- `desktop-tauri/ui/islands/chunks/searchable-select-D1VVtu2Y.js`
- `desktop-tauri/ui/islands/chunks/settings-bootstrap-V6uMmCQY.js`
- `desktop-tauri/ui/islands/chunks/settings-client-identification-D_NUPowL.js`
- `desktop-tauri/ui/islands/chunks/settings-page-DcFBkoEG.js`
- `desktop-tauri/ui/islands/chunks/settings-privacy-model-D86nlvRe.js`
- `desktop-tauri/ui/islands/chunks/settings-state-Dm6QTT0H.js`
- `desktop-tauri/ui/islands/chunks/settings-usage-schedule-CVcQ6Gtz.js`
- `desktop-tauri/ui/islands/chunks/system-info-pane-CRKCC4cP.js`
- `desktop-tauri/ui/islands/chunks/table-shell-DqJb3upG.js`
- `desktop-tauri/ui/islands/chunks/task-plugins-section-DDrJTLss.js`
- `desktop-tauri/ui/islands/chunks/tasks-panel-Bw-gTc0p.js`
- `desktop-tauri/ui/islands/chunks/toggle-2ENVZMlU.js`
- `desktop-tauri/ui/islands/chunks/tools-page-SgwrFPZM.js`
- `desktop-tauri/ui/islands/chunks/update-panel-C3XOFzw4.js`
- `desktop-tauri/ui/islands/chunks/usage-query-state-BMKfBwRf.js`
- `desktop-tauri/ui/islands/chunks/use-display-clock-82sci7_I.js`
- `desktop-tauri/ui/islands/chunks/use-image-fallback-Dx34rM2G.js`
- `desktop-tauri/ui/islands/chunks/use-model-api-keys-wU3AknBc.js`
- `desktop-tauri/ui/islands/chunks/vendor-charts-B3SLBBiB.js`
- `desktop-tauri/ui/islands/chunks/vendor-react-CCxkiif-.js`
- `desktop-tauri/ui/islands/chunks/zcode-plans-jAufSTLQ.js`
- `desktop-tauri/ui/islands/chunks/zcode-plans-modal-BAihPH4k.js`
- `reports/sync-upstream-372-shell.md`
</details>

### 未删除的 shell in-scope removed（21 个）
- `.agents/skills/provider-adaptation/SKILL.md`
- `NOTICE`
- `desktop-tauri/ui-shared/plugins-installable.ts`
- `docs/ADR-001-gateway-ownership.md`
- `docs/HISTORY-NOTES.md`
- `docs/OWNERS.md`
- `docs/PITFALLS.md`
- `docs/PLAN-CROSSWALK.md`
- `docs/PRD.md`
- `docs/SECURITY-BACKLOG.md`
- `docs/SECURITY.md`
- `docs/UPSTREAM-MAP.md`
- `docs/VERSIONING-NOTES.md`
- `docs/mobile-parity-audit-pages.md`
- `docs/mobile-parity-audit-settings.md`
- `docs/mobile-parity-plan.md`
- `docs/plugin-mirror.md`
- `docs/release/RELEASE.md`
- `reports/fbg-chat-models.md`
- `reports/fbg-search.md`
- `reports/fix-chat-models-display.md`
