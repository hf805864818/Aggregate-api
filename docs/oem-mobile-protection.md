# OEM 手机端保护与功能清单（oem-mobile-protection）

> 配套文档：`docs/oem-sync-protected.md`（同步保护登记表 #1–#11，本文件是其中 **#9–#11** 的完整展开）。
> 用途：每次合并上游（`aimod-cc/Agent2API`）时对照本文件检查：**上游改了哪些同名文件、我们依赖哪些语义/OEM 新增文件、哪些产物必须重建**，避免手机端（iOS 本机网关 / Android 本机网关 / 手机 WebView 前端）功能冲突或失效。
> 最近一次同步：上游 **v3.7.4**（`ba2afa31`）→ OEM **3.7.4-oem.3**（本文件已按该版本校正）。

---

## 0. 一句话结论（每次同步先看）

- 上游 v3.7.3 **没有改动 `desktop-tauri/mobile/src/**`、`mobile/test/**`、`mobile/android/**`、`mobile/ios/**`、`platform/**`、`.github/workflows/**`**，手机端 fork（204 个 `mobile/src` 文件）不会文本冲突，但**服务端/宿主**有 4 个重叠 Rust 文件 + 3 个 QJS 宿主源文件，必须按下文规则合并。
- 上游一旦改了 `plugin_host/script/host/*.mjs`（任何文件）或 `warm_catalog_on_boot` 周边，**必须重跑 `host/build_qjs_bundle.py` 重生 `qjs_host_bundle.js`**（上游没有这个产物，CI 不会替你生成）。
- 版本文件共 **10 处**（见 §5），全部写成 `3.7.4-oem.3` / 下一个 OEM 版本；`Cargo.lock` 的两条 workspace 版本也要同步，否则 `cargo check --locked` 失败。
- iOS-only 代码（`host_qjs.rs` 的 `#[cfg(target_os = "ios")] pub mod bridges` 等）**只在 `ios-native` CI 编译**，Linux `cargo check` 查不到；发版前必须以 `ios-native` 成功为准。

---

## 1. QuickJS 内嵌脚本宿主（`A2A-BUN-IOS-FIX` / `A2A-QJS-INTL-FIX` / `A2A-QJS-CRYPTO-FIX`）

**必须保留的文件（OEM 新增 / 改造，上游没有）**：

| 文件 | 作用 / 不可回退的不变量 |
|---|---|
| `server/.../plugin_host/script/host_qjs.rs` | rquickjs 进程内引擎：`start()` 等 INIT 握手；`engine_main` 每轮 `__a2a_tick()`；`shutdown_native` embedded 分支；`register_bridges` 注入 `__a2a_send/__a2a_fs/__a2a_user_load/__a2a_digest/__a2a_hmac/__a2a_random/__a2a_uuid`；`bridges`（仅 iOS）：`digest` 支持 `sha256/sha384/sha512/sha1/md5`、`hmac` 支持 `sha1/sha256/sha384/sha512`、`random_bytes` 用 `getrandom`（失败回退 PRNG），`__a2a_random(len: i32) -> Vec<u8>`、`__a2a_digest(alg: String, bytes: Vec<u8>)`、`__a2a_hmac(alg, key: Vec<u8>, bytes: Vec<u8>)`。`imp` 子模块里调用必须写 `super::bridges::random_bytes(...)`（oem.5 踩过：`bridges::` 会 E0433）。 |
| `script/host/qjs_prelude.js` | 全局/DOM/Node 垫片 + `Intl` polyfill（`A2A-QJS-INTL-FIX`：仅 `!g.Intl` 安装；NumberFormat/DateTimeFormat/Collator/RelativeTimeFormat/PluralRules/ListFormat/Segmenter/supportedValuesOf/DisplayNames；`bindFormat` 绑定实例 `format`）+ 桥类型适配（`A2A-QJS-CRYPTO-FIX`：`bridgeU8()` → 普通 Array；`bridgeFillRandom(target,count)` 分块 ≤65536 调 `__a2a_random(len)`；`fillRandomView()` 支持 Uint8/16/32 整数 TypedArray；`Hash/Hmac` 算法白名单；`digest()` 返回 Buffer；`nodeCrypto.randomBytes/randomFillSync/getRandomValues/webcrypto`）。事件发射器 `emitters()` 支持真实监听；`AbortSignal` 需支持 `addEventListener/removeEventListener`（上游 `fetch.mjs` 新 `deferCleanup` 依赖）；`setTimeout` 返回值必须有 `unref?.()`（`deferCleanup` 调 `timer.unref?.()`）。 |
| `script/host/qjs_user_rewrite.js` | 用户插件 ESM→CJS 改写：`${}` 计入括号深度、按源串偏移切片（BOM 用 cleanedSrc）、import attributes、hashbang、任意深度 `import()`/`import.meta`、`__file` 参数 → `import.meta.url` 文件 URL、具名默认导出保留声明、token 级 TS 检测、`await import()`/`await readFile()` 同步桥。 |
| `script/host/qjs_host_bundle.js` | 由 `host/build_qjs_bundle.py` 从 `host/*.mjs`（当前 34 个模块）生成的 CJS registry。**每次上游改动 `host/*.mjs` 后重建**（命令：`cd .../script/host && python3 build_qjs_bundle.py`）。当前已含上游 v3.7.3 的 `fetch.mjs`（deferCleanup）、`main.mjs`（usage.query）、`reports.mjs`（parseBalance）。 |
| `plugin_host/lifecycle.rs`、`host_qjs.rs` 入口 | `apply_init_handshake`、embedded 分支、`embedded_engine_exited` 清理；`bootstrap::start` 中 `warm_catalog_on_boot()`（#5）。 |
| `server/.../script/mod.rs` 的 `installed_provider_packages()` | OEM 新增（给 `provider-alias` 校验目标用）。上游 v3.7.3 在同文件加了导出 `installed_provider`（`runtime.rs`）→ **两个都保留**，不可互相替换（上游用于 `account_bootstrap`/`runtime` 等判定）。 |

**模拟器回归（本地，改 prelude/rewrite/宿主必须跑）**：
- `_qjs_sim/sim_batch.mjs`：无 `Intl` + rquickjs 严格类型断言（Vec<u8> 只收 Array、i32 只收 number、String 只收 string）；`_qjs_sim/run_batch.sh opencode-` 期望 **SUMMARY ok 64 fail 0**；
- `_qjs_sim/intl_smoke.mjs` **22/22**；`_qjs_sim/chk_r2.mjs` 边界断言（舍入/绑定/TypedArray/算法白名单）；`--multi` 多包同宿主（如 kiro+v0）OK。
- 若上游改动 `host/*.mjs` 新增依赖 prelude 未提供的 Node API：先在 `qjs_prelude.js` 补垫片，再重建 bundle + 重跑模拟器（v3.7.3 需要：`setTimeout(...).unref?.()`、`AbortSignal.addEventListener`、`AsyncLocalStorage`，均已满足）。

---

## 2. 服务端 OEM 语义（`A2A-IMPORT-UNKNOWN-PROVIDER` / `A2A-PROVIDER-ALIAS`）

| 文件 | OEM 改动 | 上游若覆盖会怎样 / 同步规则 |
|---|---|---|
| `server/core/account_transfer/identity.rs` | `resolve_provider`：非空、非 `custom-` 的**未知 provider id 不再报错**，按「待补全插件」接收；未知 id 做长度 ≤128 / 字符集 `[A-Za-z0-9._:@+-]` / 不以 `.` 开头校验；`workbuddy` 地区纠正、qoder 迁移、空串默认 WorkBuddy、非字符串报错保持不变 | 覆盖后手机/桌面导入电脑备份会重新出现「未知的提供商 id『phanthy』：注册表不认识」。合并时保留放行 + 校验；上游若改 provider 解析，语义合入新函数。 |
| `server/core/account_transfer.rs` | 新增 `remap_provider_accounts(store, from, to)`（只改 `provider`/`updatedAt`；冲突整批拒绝）+ 2 个隔离单测（未知 provider 导入/导出往返/hidden=`not_installed`；重映射/冲突） | 覆盖后 `provider-alias` 无后端实现。保留函数与单测（`cargo test account_transfer` 须过）。 |
| `server/api/plugins.rs` | 新增 `bind_provider_alias`（`POST /api/plugins/provider-alias`，请求 `{from,to,packageId?}`，响应 `{from,to,provider,moved,accounts,updatedAt,targetKind}`；Owner/Admin 写闸门）+ `provider_alias_target_kind` 校验（目标必须是已安装 wasm Supported 包或脚本包声明的 provider，拒绝 `custom-`；**`from` 拒绝内置/订阅/自定义/当前可见可执行 provider**）+ 校验单测 | 覆盖后手机端「补全缺失插件 → 关联到已安装插件」按钮 404。保留路由与校验。 |
| `server/http.rs` | 注册 `POST /api/plugins/provider-alias`（`plugin_routes()` 内、写闸门覆盖）；把它加入只读 Key 拒绝写测试清单 | 同上一并保留。 |
| `server/api/panel_events.rs` | OEM 第 40 行一处；上游 v3.7.3 第 144 行加 `claimVerificationActive` —— 不重叠，二者都在 | 若冲突：两段都保留。 |
| `server/core/plugin_host/rpc.rs` | OEM 5 处 hunk（90-92/99-103/118/533-536/1102-1103 附近）；上游 v3.7.3 加 `effective_rolling_until`/`normalize_daily_checkin_state` 及两处调用点 + 测试（不重叠） | 两边都保留；跑 `rpc` 相关单测。 |
| `server/core/plugin_host/script/runtime.rs` | OEM 2 处 hunk（370-375、430-434）+ 上游新增 `installed_provider()`（43-52） | 都保留。`installed_provider` 被上游 `account_bootstrap.rs` 使用，不能丢。 |
| `server/core/plugin_host/script/mod.rs` | OEM `installed_provider_packages()` 及 `pub use`；上游导出 `installed_provider`（39-40 行） | 两个导出都在。 |

---

## 3. 手机端（`desktop-tauri/mobile/src/**`）功能与保护清单

> 手机端 fork 的 204 个源文件相对上游 v3.7.2 均有 OEM 差异；**上游 v3.7.3 未改 `mobile/src`**，所以同步时**一律保留 ours**。以下按「功能 → 文件 → 依赖」列出，重构/上游未来若触碰同名文件时按此核对不丢功能。

### 3.1 插件体系（本轮重点）

| 功能 | 主文件 | 必须保留的语义 / 依赖 |
|---|---|---|
| 插件商城五源合并与分段计数 | `views/ProviderPluginsSection.tsx`、`core/provider-plugins.ts`、`core/provider-plugin-filter.ts`、`core/plugin-counts.ts` | `mergeProviderPlugins`（官方+社区 wasm+自定义源+Magpie 脚本+packs）；自定义源撞 id 时来源归 `custom_source`；`mergePluginStoreCounts(legacy, provider)` 并集 |
| 补全缺失插件面板 | `views/PluginsMissingSheet.tsx`、`core/plugins-missing-model.ts`、`core/plugins-missing.ts`、`core/accounts-hidden.ts`、`views/AccountsHiddenSheet.tsx`、`views/AccountsView.tsx`、`views/PluginStoreSection.tsx` | 移植自桌面 `ui-shared/plugins-batch-items.ts`（`pluginBatchItems`/`missingPluginItems`/`missingAccountsTotal`）；隐藏账号仅 `not_installed`/`legacy_unsupported` 打开该面板；安装 wasm→`/api/plugins/install-from-release`+`waitForProviderOperation`，脚本→`installScriptPluginSource`+`waitForScriptOperation`；第三方脚本 `needsScriptTrustConfirm`+`useConfirm`；`unconfirmed` 错误暂停批次；unresolved 走 `bindProviderAlias`→`POST /api/plugins/provider-alias`；bindable 先 `bindScriptAlias`（`/api/plugins/scripts/change {action:'bind_alias'}`）失败回退 `provider-alias` |
| 插件诊断信息 | `views/PluginDiagnosticsSheet.tsx`、`core/plugins-diagnostics.ts`、`views/PluginStoreSection.tsx` | 读 `/api/plugins/startup` 与 `scope=installed`；字段 `pluginsDir/target/protocol/scripts.runtime/scripts.operation`；`copyText` 复制；文案走 `t()` |
| 设置页「已装/可更新」并集计数 | `views/PluginStoreSection.tsx`、`core/plugin-counts.ts` | 并行 `fetchPluginCatalog()`（旧 `/api/plugin-store/catalog`）与 `fetchProviderCatalogSnapshot()`（`/api/plugins?scope=store|installed`），按 id OR；两路独立降级；`loadSeqRef` 丢弃过期结果 |
| 登录方式 iOS 降级 + 错误兜底 | `core/login-browser-hint.ts`、`core/api.ts`、`views/CheckinAndAddSheets.tsx`、`views/MobileInteractionPanel.tsx`、`views/MobileManagedLogin.tsx`、`views/MobileSmsLogin.tsx` | 判据：`browserMode==='plugin'` 或 `desktopOnly===true`（`external/choice/none` 放行）；内嵌引擎 `isEmbeddedScriptEngine` 默认不选该方式、点击拦截并提示「此方式需要电脑上的 Chrome / Edge；手机请改用「网页令牌」或「API Key」登录」；错误命中 `未找到 Chrome`/`GOGOQINGXIANG_BROWSER`/`spawn ... not supported`/`ENOENT`+chrome/edge 幂等追加指引 |
| 插件商城增强 | `views/ProviderPluginsSection.tsx`、`core/provider-plugins.ts`、`core/plugins-diagnostics.ts` | 「全部更新（N）」与单条动作互斥（`providerMutationBlocked(busy, bulkBusy)`）；「启动异常」分区：wasm `POST /api/plugins/reload {id}` 并检查 `hostError`；脚本 `/api/plugins/scripts/change {id, action:'reload'}`；详情：可访问域名 `origins`、提供商列表、单提供商启停（脚本 `action:'provider'` / wasm `POST /api/plugins/provider`）、发布说明；第三方脚本安装/更新前 `needsScriptTrustConfirm` 确认；`fetchProviderCatalogSnapshotWithMissing` 单次 store+installed（4→2 请求） |
| 缺失插件入口 | `views/ProviderPluginsSection.tsx`、`views/AccountsHiddenSheet.tsx`、`views/AccountsView.tsx`、`views/PluginStoreSection.tsx` | 商城顶部提示条 +「补全缺失插件（N 个账号缺失）」按钮；隐藏账号行「去安装」；设置页插件分组行（缺失账号数 >0 时显示） |
| 提示层并发安全 | `core/confirm-queue.ts`、`ui/confirm-dialog.tsx` | `useConfirm` 单飞队列：已有 pending 时新请求 resolve(false)，不覆盖旧 Promise；卸载 `cancelAll` |
| 脚本引擎（QuickJS）展示 | `core/plugins-bun-model.ts`、`core/plugins-bun.ts`、`views/PluginSettingsSheets.tsx` | `isEmbeddedScriptEngine(runtime)`（`engine==='qjs'`）显示「App 内置脚本引擎（QuickJS）· 无需 Bun」；`scripts.runtime` 来自 `/api/plugins?scope=installed` |
| 其它既有插件功能 | `views/PluginsSourcesSheet.tsx`、`core/plugins-sources.ts`、`views/PluginStoreView.tsx`、`core/plugin-store.ts`、`views/task-plugin-panel.tsx`、`views/PluginCollectorsSection.tsx`、`views/PluginPackAdminSections.tsx`、`core/api-plugin-settings.ts`、`views/ScheduledView.tsx` | 自定义源增删改刷（`/api/plugins/sources*`）、旧插件商店（安装/更新/卸载/回滚/文件上传 `.zip/.js`）、任务插件与采集插件、插件设置写能力、专属管理面板；`plugins-sources.ts` 字段对齐 `custom_sources_snapshot_with_states` |

### 3.2 其它手机端保护项（`docs/oem-sync-protected.md` #1–#8 摘要）

- 键盘：`ui/m.html`、`mobile/apk.html`（viewport 锁缩放 `A2A-KEYBOARD-ZOOM-FIX`）；`capacitor.config.ts` `Keyboard.resize:'body'`；`store.ts` 键盘状态机 + `flclash-controls.css`（`A2A-KEYBOARD-OVERLAP-FIX`）；`core/keyboard-shift.ts` + `store.ts` + `flclash.css`/`flclash-controls.css` + `confirm-dialog.tsx` + `ChatView.tsx` + `agent-config-view.tsx`（`A2A-KEYBOARD-SCROLL-FIX`）。
- 原生本机网关：`platform/native/ios/src/lib.rs`、`platform/native/android/src/lib.rs` 的 `attach_db`（`A2A-LOCAL-GATEWAY-DB-FIX`）；`platform/ios/KeepAlive/**` 音频保活；`mobile/ios/**`、`mobile/android/**`（Capacitor 工程、`LocalGatewayPlugin`、`GatewayForegroundService`、`network_security_config.xml`、proguard）。
- 账号/会话/其它：`mobile/src/core/{auth,client,store,api,accounts-hidden,accounts-transfer,plugins-bun*,script-catalog-meta}.ts`、`views/{AccountsView,AccountsHiddenSheet,AccountsBatchSheet,CheckinAndAddSheets,ScheduledView,ModelsView,agent-config-view…}.tsx`、`mobile/test/**`（697 条单测）。同步时**不要用上游版本覆盖 `mobile/src` / `mobile/test`**；上游若未来首次改到这些同名文件，按功能逐条 3-way 合并并保留上表语义。
- AI 客户端接管（2026-12 上游 v3.7.3 新增 Hermes）：`views/agent-config-view.tsx` 已按服务端 `/api/agents` 的 `clients[]` 动态渲染，新客户端自动出现；**多 profile 表单字段目前仅桌面 `ui-islands` 完整**，手机端如显示不全属后续补齐（非冲突）。

---

## 4. 上游每次同步时的「必重建 / 必合并」文件

| 类型 | 文件 | 处理规则 |
|---|---|---|
| QJS 宿主源 | `script/host/*.mjs`（上游改了 3 个：`fetch.mjs`、`main.mjs`、`reports.mjs`） | 取上游版本（我们未改这些源）→ **重跑 `build_qjs_bundle.py`** 生成 `qjs_host_bundle.js` → `host_qjs.rs` 断言 & sim 回归 |
| 4 个重叠 Rust | `api/panel_events.rs`、`plugin_host/rpc.rs`、`script/mod.rs`、`script/runtime.rs` | `git merge-file` 3-way（v3.7.3 全部自动干净或仅需保留两边新增）；不得丢 §2 的任何函数/导出 |
| i18n 源 | `i18n/i18n-src/{en,ja,ko,pt-BR,zh-Hant}/{agent,models}.json` | JSON 键并集：上游新增键加入；同键冲突保留 OEM 值（对比 base 判断）；随后 `i18n/build.mjs` |
| i18n 工具 | `i18n/scan.mjs` | 取上游该行（`models` 域加 `model-test-store.ts`）+ 保留 OEM 新增手机文件登记（`plugin-counts.ts`、`plugins-diagnostics.ts`、`plugins-missing*.ts`、`PluginsMissingSheet.tsx`、`PluginDiagnosticsSheet.tsx`、`confirm-queue.ts`、`login-browser-hint.ts`） |
| 文档 | `docs/install*.md` ×6 | 保留 OEM 段（插件镜像环境变量、iOS 本机网关说明等）+ 合入上游新增行（如 `AGENT2API_AGY_MAX_POOLED_PROCS` / `AGENT2API_AGY_IDLE_TTL_SECS` 及对应 HTTPS 段） |
| 版本文件（10 处） | 根 `package.json`、`desktop-tauri/package.json`、`desktop-tauri/package-lock.json`（2 处）、`mobile/package.json`、`mobile/package-lock.json`（2 处）、`mobile/ios/App/App/Info.plist`、`src-tauri/Cargo.toml`、`src-tauri/server/Cargo.toml`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.lock`（`agent2api-server` / `workbuddy-proxy-desktop` 两条） | 统一写成 **`<上游版本>-oem.<N>`**；`Cargo.lock` 两条必须同步否则 `--locked` 失败 |
| 生成产物 | `desktop-tauri/ui/m/mobile.js`、`desktop-tauri/ui/sw.js`、`desktop-tauri/ui/i18n/combined/*.js` | 不手合：先合 i18n-src，再 `i18n/build.mjs`，再 `mobile && vite build`；桌面 `ui/islands/**` 等上游构建产物直接取上游 |
| 保护登记 | `docs/oem-sync-protected.md`、本文件 | 每轮补登记新增 OEM 区域与同步笔记 |

---

## 5. 同步后验证清单（顺序执行）

1. `cargo check -p agent2api-server --tests`（Linux，约 10–17 分钟）→ 0 error。
2. 相关 Rust 单测：`account_transfer`、`api::plugins`（provider-alias 校验）、`rpc` 新签到、`session::session_revision_changes_when_provider_groups_change`、`cline_split_tests` 等（CI `rust-tests` 全量跑）。
3. 移动端：`cd desktop-tauri/mobile && node node_modules/typescript/bin/tsc --noEmit && node --test test/*.test.mjs`（≥697 pass）→ `vite build`；`cd ../i18n && node build.mjs`。
4. QJS：`_qjs_sim/run_batch.sh opencode-` → **64/0**；`intl_smoke.mjs` → **22/0**；`chk_r2.mjs` 边界；`--multi` 多包 OK；涉及 `host/*.mjs` 新 API 时补冒烟（`usage.query`/`parseBalance`/`deferCleanup`）。
5. 推 `main` + tag 后 CI 门禁：`compile-check`、`rust-tests`、`frontend-artifacts`、`i18n-check` 全绿；**`ios-native` 两腿成功**（iOS-only 代码只在这里编）；`ios-ipa-any` 同提交真库+同版本断言；`release.yml` 成功。
6. 真机回归（iPhone 本机网关）：Magpie 插件安装/启用（AStudio / Vercel v0 / Kiro / Loomy 等）、登录降级提示（轻享AI）、导入未知 provider 与关联恢复、补全缺失插件、诊断信息、设置页计数、余额带单位显示、零点签到、键盘相关（#1–#6）。

---

## 6. 变更记录

- **3.7.3-oem.1（2026-12，上游 v3.7.3 f1f77a08）**：全量同步 v3.7.2→v3.7.3（25 提交 / 155 文件）；4 个重叠 Rust 文件三方合并干净；`host/*.mjs` 上游更新后重建 QJS bundle（34 模块）；i18n-src 添加 83–119 条/语言新键并保留 OEM 键；`scan.mjs` 合并 + 登记 OEM 手机文件；`docs/install*.md` 合入 AGY 进程池环境变量；版本 10 处统一 `3.7.3-oem.1`；新增本文件。
- **3.7.2-oem.3 → oem.5（2026-12）**：QuickJS 握手/关闭修复；ESM→CJS 改写器重写；Intl polyfill + 桥类型修复；账号导入未知 provider 放行 + `provider-alias`；手机端补全缺失插件 / 诊断信息 / 计数并集 / 登录降级 / 全部更新 / 信任确认 / 启动异常等（详见 `reports/mobile-*.md`、`reports/fix-*.md`）。

- **3.7.4-oem.2（2026-12，上游 v3.7.4 `ba2afa31`）**：全量同步 v3.7.3→v3.7.4（46 提交 / 259 文件）；重做三方合并，恢复 55 个被覆盖的 OEM 文件与 12 个双改文件合并，http.rs 恢复全部 16 处 A2A 标记；恢复 iOS/Android 交叉编译修复（discovery.rs 显式 Vec 类型、monitor.rs iOS sysinfo 降级桩、account_origin/provider_loop 的 crate 绝对路径）；i18n-src 三方合并（上游 6208 键 + OEM 值，剔除 en 空值键）；恢复 preflight.rs HTTPDNS token 豁免标记。详见 `reports/fix-374-oem2.md`。
- **3.7.4-oem.3（2026-12，上游 v3.7.4）**：手工合并 5 个移动端冲突文件（`store.ts`、`AccountsView.tsx`、`DashboardView.tsx`、`ForwardingSheets.tsx`、`KeysView.tsx`，OEM 与上游 v3.7.4 的折叠分组/Key 编辑器/加载重试等特性均保留）；`api.ts` `fetchSession` 支持 `quiet`。修复 iOS Take Photo 闪退（Info.plist 补相机/相册/麦克风用途说明）。解除文件上传限制（任意文件、二进制 base64、取消 0.5MB 文本上限、accept='*/*'）。解除助手系统提示词字数上限（`MAX_SYSTEM_PROMPT_CHARS = usize::MAX`）。新增 `forward_assistant_chat`（preserve_system_prompt=false）让「设置 → 系统提示词」对 App 内对话生效。详见 `reports/fix-374-oem3.md`。
