# 上游同步报告 · v3.7.2 · 手机端与 i18n（sync/upstream-v3.7.2-mobile）

> 基：`hf805864818/Aggregate-api` main `3c49e025d1fe8311302acbf31b7b9fbd213a7410`；上游：`aimod-cc/Agent2API` v3.7.2。
> 范围：`desktop-tauri/mobile/**`（package.json 版本号不动）、`desktop-tauri/i18n/i18n-src/**`、`desktop-tauri/i18n/scan.mjs`；mobile/i18n 产物按构建重建入库。未动 Rust、ui-islands、ui-shared、CI、docs、package.json version。

## 1. 上游变更统计（`_upstream_sync/diff.json` 与两快照逐文件哈希）

| 类别 | 总数（diff.json） | 作用域内 | 说明 |
|---|---:|---:|---|
| add | 167 | 1 | 仅 `desktop-tauri/i18n/check.mjs`（上游新增的 i18n 一致性与完整性校验脚本，未接到任何 workflow，已随本分支入库） |
| del | 344 | 226 | 全部是**上游快照里没有、我们 main 里有**的 OEM 文件（OEM sheets/core/test、android/ios OEM 源、旧 `ui/m/*` 产物等）——不是上游删除，全部保留，不删 |
| diff（两边都有） | 555 | 148 | mobile 46（src 31 + android 8 + ios 4 + package.json/lock/apk.html 等 3）+ i18n-src 100 + i18n/scan.mjs、i18n/package.json 2 |

上游快照 `mobile/src` 69 个文件、无 `mobile/test`；我们 main `mobile/src` 232 个文件、`test` 53 个文件。两边都有且内容不同的 mobile 文件 46 个：

- src 31：`App.tsx`、`main.tsx`、`core/{api,api-extras,api-routing,api-task-plugins,client,servers,store}.ts`、`ui/{components.tsx,ConnectionBanner.tsx,flclash.css,flclash-controls.css,icons.tsx}`、`views/{AccountSheets,AccountsView,AddCustomProviderForm,AuthView,ChatView,CheckinAndAddSheets,CheckinSchedulePanel,CheckinView,DashboardView,ForwardingSheets,KeysView,MobileSmsLogin,ModelsView,RoutingView,ScheduledView,SettingsSheets,SettingsView}.tsx`
- 原生/壳：android 8（build.gradle、app/build.gradle、gradle.properties、variables.gradle、proguard、AndroidManifest、MainActivity.java、network_security_config），ios 4（AppDelegate.swift、Info.plist、SceneDelegate.swift、project.pbxproj）
- 其他 3：`package.json`、`package-lock.json`、`apk.html`

## 2. 合并结论：OEM 独有整文件保留，逐项判定

上游快照的 mobile 代码是**去 OEM 后的上游基线**（比我们 main 少了 163+ 个 OEM 文件）；我们 main 的 31 个 src 文件与它的差异几乎全是「ours 新增、上游没有」或「上游已删除的 OEM 接线」。逐文件核对后的判定：

| 文件 | 判定 | 说明 |
|---|---|---|
| `core/store.ts` | ours 保留 | OEM 键盘状态机（`A2A-KEYBOARD-OVERLAP-FIX` / `A2A-KEYBOARD-SCROLL-FIX`：`readKeyboardHeight`/`updateKeyboardHeight`/`ensureFocusedVisible`/`refreshKeyboardLayout`/`scheduleEnsureFocusedVisible`/`.keyboard-open` / `.keyboard-body-resize`）+ 大量 OEM `SheetState` 与 OEM state 字段；上游 569 行是 OEM 前旧版，取 theirs 会丢 OEM 功能与键盘修复。**没有发现上游独有修复可摘** |
| `ui/flclash-controls.css` | ours 保留 | `.keyboard-open .fc-sheet-panel`（`A2A-KEYBOARD-OVERLAP-FIX`）、`.keyboard-open .fc-confirm-backdrop`（`A2A-KEYBOARD-SCROLL-FIX`）等带标记区域在 ours，必须 ours；上游 866 行不含 OEM 样式 |
| `ui/flclash.css` | ours 保留 | 同上：ours 多出 `A2A-KEYBOARD-SCROLL-FIX` 三组规则（`.keyboard-open:not(.keyboard-body-resize) .fc-scroll-body` 等），ours 赢 |
| `client.ts` | ours 保留 | 上游没有 OEM 独有的能力（`CAPABILITY_REQUIRED_TYPE`、`__A2A_CAPABILITY__`、`x-a2a-capability`、`hasPanelSession`、`management_access_denied` 403 引导登录、`handleRawAuthFailure`）；这些对接的后端 `http.rs` 能力令牌/管理面拒绝仅在我们 main 存在（上游 `http.rs` capability 计数=0，ours=34） |
| `api.ts` / `api-extras.ts` / `api-routing.ts` / `api-task-plugins.ts` / `servers.ts` | ours 保留 | 仅 ours 有（OEM 接口 + 上游没有的 routing/vision/compact 等类型）；上游 160–1125 行是旧版 |
| `App.tsx` / `ChatView.tsx` / `AccountsView.tsx` / `AccountSheets.tsx` / `SettingsView.tsx` / `SettingsSheets.tsx` / `ForwardingSheets.tsx` / `ModelsView.tsx` / `ScheduledView.tsx` / `DashboardView.tsx` / `AuthView.tsx` / `KeysView.tsx` / `CheckinAndAddSheets.tsx` / `MobileSmsLogin.tsx` 等 views | ours 保留 | ours 是 OEM 版：63+ 个 OEM Sheet/View 组件、sms-login-flow、chat model picker、keyboard scroll 修复、`runBackHandler` 返回键栈等；上游对应文件是 OEM 前旧版或含已删 OEM 接线。逐导入核对：上游版引用的 `requests.css`、`AccountsBatchSheet`、`accounts-groups`、`accounts-transfer-sheet`、`KeyCcSwitchSheet`、`models-fetch-sheet`、`DocsView`、`SystemInfoView`、`ModePickerView`、`ProfileOnboardingView`、`RoutingTraceSheet`、`ClientIdentificationSheet`、`GatewayAdvancedSheet`、`PromptRulesSheet`、`ReportSheet`、`ProxiesSheet`、`PrivacySheet`、`SanitizeSheet`、`DataSettingsSheet`、`PluginStoreView`、`AgentConfigView`、`ToolsView`、`PluginSettingsSheets`、`settings-misc-sheets` 等在 ours 均已存在/已改名，ours 的 src 自洽（tsc 0 错） |
| `src/core/*` 其余 OEM 仅 ours 文件（`keyboard-shift.ts`、`provider-plugin-search.ts`、`sms-login-flow.ts`、`chat-model-picker.ts`、`account-credentials.ts`、`account-limiter.ts`、`providerSourceOf` 等） | ours 保留 | OEM 独有 |
| `mobile/test/**`（53 个测试文件 / 674 tests） | ours 保留 | 上游无 test |
| `android/**` / `ios/**` / `AndroidManifest.xml` / `MainActivity.java` / `apk.html` / `build.gradle` / `capacitor.config.ts` | ours 保留 | ours 有 OEM 本机网关前台服务（`GatewayForegroundService`/`LocalGatewayPlugin`/`KeepAlive*`）、`A2A-KEYBOARD-ZOOM-FIX` viewport、Kotlin/JVM21 配置、oem 序号 versionCode、remove `org.gradle.java.home` 硬编码；`capacitor.config.ts` 的 `plugins.Keyboard.resize: body` 未变（ours 与上游快照相同，无冲突） |
| `mobile/package.json` / `package-lock.json` | ours 保留 | 版本号 `3.6.12-oem.1` 属版本号保护，**不动**；仅 ours 多 `test:unit` 脚本；依赖声明无差异 |
| `i18n/scan.mjs` | 未改 | 两边内容相同（ours=main 的 scan.mjs），无合并需求：mobile 源码目录规则、DOMAIN_RULES、mobileSources() 在 main 已是上游同版 |

**结论**：作用域内没有任何「上游独有且 ours 缺失」的功能修复可摘——上游 v3.7.2 的 mobile 改动是相对「去 OEM 基线」的差异，我们的 main 是该基线的超集。因此 src/原生/i18n 源零改动，只做两件纯增量：新增上游 `i18n/check.mjs`；补齐 2 条 OEM 新键；再重建产物。

## 3. i18n 源合并（key 级）

- `i18n-src` 102 个文件 diff（5 语 × 20 域 + zh-Hant 2 域）：按 key 比对——**同 key 两边值不同的 1341 条全部是「ours 有译文、上游空串」**（en/ja/ko/pt-BR 各 0 条反向冲突；zh-Hant 3 条是 ours 空、上游有译文），**同 key 双方均非空且不同 = 0 条**。上游快照大量为空串的 key 是上游未补译状态，ours 侧已有译文且已过 `--max-missing 0`，故 i18n 源 ours 保留（= main 原样），未做任何覆盖；OEM 键 0 丢失。
- 另：`node i18n/scan.mjs` 在 main 上是**不幂等**的（会把桌面端 5910 条源键以空串补进 5 个语种 JSON；main 上未跑 scan 所以不脏）——**未执行 scan**，i18n 源用 key 级手写增量，避免把数千空串掺进 en 造成 `i18n-check --max-missing 0` 失败。
- 唯一缺失：`views/ProviderPluginsSection.tsx` 的两条 OEM 文案 `没有匹配的插件`、`试试更换搜索词，或切换到其他来源查看。` 在 5 语 `common.json` 里都不存在（i18n-src 全语种 miss 仅此 2 条）。已按 key 级补入 5 语 `i18n-src/<locale>/common.json`（en/ja/ko/pt-BR/zh-Hant 各 2 条，带译文），并过 `i18n-check --max-missing 0`。

## 4. 最终改动文件（11 个，相对 main）

| 路径 | 变更 |
|---|---|
| `desktop-tauri/i18n/check.mjs` | 新增（上游文件，9143 B，sha256 `5938f6c49dfb433a…`） |
| `desktop-tauri/i18n/i18n-src/{en,ja,ko,pt-BR,zh-Hant}/common.json` | 各 +2 键（OEM `没有匹配的插件` 等），其余字节不动 |
| `desktop-tauri/ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js` | 重建（+2 键）；`ui/i18n/<locale>/{login,accounts}.js` 内容未变（构建照常产出，未入库 diff） |
| `desktop-tauri/ui/m/mobile.js` / `mobile.css` / `ui/sw.js` | 重建后与 main 入库版**逐字节相同**（源码无变化），无 diff |

## 5. 本地验证（结果）

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `node node_modules/typescript/bin/tsc --noEmit`（mobile） | exit 0 |
| 构建可复现 | `npm run build` ×2（vite build） | 两次逐字节一致：mobile.js `008551b1…`、mobile.css `a31f7998…`、sw.js `e4fc1b0e…` |
| main 基线可复现 | main 快照上跑 `npm run build` + `node i18n/build.mjs` | 与本仓入库的 ui/m、ui/i18n、ui/sw.js **逐字节相同**（证明工具链一致） |
| 单元测试 | `node --test "test/*.test.mjs"`（mobile，53 文件） | **674 pass / 0 fail**（含 OEM 全量测试） |
| i18n 门禁 | `node scripts/i18n-check.mjs --max-missing 0` | exit 0，缺译 0（en 基线 15143 键、ja/ko/pt-BR/zh-Hant 均 0；基线外多余键 17、en 空值 180 与 main 同） |
| 上游 check.mjs | `node desktop-tauri/i18n/check.mjs` | exit 1（93 项，均为上游脚本与 main 既有 i18n 状态差异如复数后缀 `#one` 未译/zh-Hant 空值；main 上同样 exit 1，未接任何 workflow；仅随上游入库） |

## 6. 产物哈希（sha256）

| 产物 | bytes | sha256 |
|---|---:|---|
| `desktop-tauri/ui/m/mobile.js` | 2385467 | `008551b1acdffc7622298bc8362c57c42ec56ebebefecdc4b847831c6c23cab1` |
| `desktop-tauri/ui/m/mobile.css` | 42605 | `a31f7998abc098568570d0d08bd7413f2edf1f8efd0d096eb6a6773fbbdaefdd` |
| `desktop-tauri/ui/sw.js` | 7847 | `e4fc1b0e93e94e99c95c6d97b6f20938b80359a9d8d8a342c834a57f37768c7a` |
| `desktop-tauri/ui/i18n/combined/en.js` | 1561889 | `e5ae7f1a5d69406a4e4cde46dcc2a4b55e3bd272131c175a958e3b536364df81` |
| `desktop-tauri/ui/i18n/combined/zh-Hant.js` | 1483645 | `c46854bd0ef3c7db1107f892fd156c2133f455e98e6860125632f3a6ffbc353f` |
| `desktop-tauri/ui/i18n/combined/ja.js` | 1902812 | `08a1f06f552244c92b0836770d3eaa2f8d2789187aed51af59c613e00d1bfaf4` |
| `desktop-tauri/ui/i18n/combined/ko.js` | 1768121 | `32776ae53192a092a968a564e6e555cbc15f882afa291cb7457e6ea96029f8a3` |
| `desktop-tauri/ui/i18n/combined/pt-BR.js` | 1685412 | `e5f76661ede414a0b719a1080bbfedb4e9654c3fba71c1cc4ca84a98376ea7e9` |

`ui/i18n/<locale>/{login,accounts}.js` 共 10 个文件与 main 一致（未变）。

## 7. 分支与 CI

- 分支：`sync/upstream-v3.7.2-mobile`，基 main `3c49e025`；commit `0e4e0fd7983bec1af123c9580d1fb36fcb7db9e4`（tree `47b69a344b12…`，base_tree = main tree `28a351f2b1d5…`）。REST 建 blob → tree(base_tree=main, 全路径) → commit → ref；远端 11 个 blob 的 git blob sha 与本地合并文件逐一相等。
- CI（ref=分支，workflow_dispatch）：
  - `frontend-artifacts` run `50043382950` → **success**（重建 ui/m、ui/i18n 后与入库产物逐字节一致）
  - `i18n-check` run `50043388899` → **success**（`--max-missing 0`）
  - `compile-check` run `50043400122` → **success**
- 提交说明脚注：`desktop-tauri/mobile/package.json` 版本号保持 `3.6.12-oem.1` 未动；上游 `3.7.2` 由 lead 统一升。
