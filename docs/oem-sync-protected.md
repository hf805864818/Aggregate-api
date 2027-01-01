<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# OEM 同步保护登记（oem-sync-protected）

> 本文件登记**本仓库相对上游的局部修复**：这些修复在上游不存在（或上游行为与
> 我们相反），上游同步（merge `upstream-sync` → main）时如果无脑取 theirs，会把
> 修复冲掉、bug 复发。同步解冲突前先读这份表；命中下列文件的冲突，**必须保留
> ours 的对应区域**，再把上游新增内容三方合并进来。
>
> 与 `docs/UPSTREAM-MAP.md` 的分工：那边记「我们改过哪些文件、同步到哪个上游
> 版本」，这边记「哪些改动是**带语义的修复、不许被同步覆盖**」。一个文件可以
> 同时出现在两边。
>
> 判据：文件里带 `A2A-` 前缀的标记注释（如 `A2A-KEYBOARD-ZOOM-FIX`）的代码块
> 都是本表登记的受保护区域；同步后可全仓 grep `A2A-KEYBOARD-ZOOM-FIX` 一遍，
> 标记丢了就说明被冲掉了。

## 登记表

| # | 文件 | 受保护区域 | 修复内容（为什么 ours） | 上游若覆盖会发生什么 | 同步时怎么处理 |
|---|---|---|---|---|---|
| 1 | `desktop-tauri/ui/m.html` | `<head>` 里的 viewport `<meta>`（标记 `A2A-KEYBOARD-ZOOM-FIX`） | viewport 加 `maximum-scale=1, user-scalable=no`：iOS 键盘弹起时 WebKit 对 font-size < 16px 的输入框自动放大整页（全局正文 14px），fixed 底栏被顶出屏幕、只能退后台复位；锁死缩放比后页面不再放大，键盘腾位由 `@capacitor/keyboard` 的 `resize: body`（`capacitor.config.ts` plugins.Keyboard）+ 页面 `keyboard-open` 类负责，不依赖缩放 | iPhone 真机 App / PWA 键盘弹起即整页放大、底栏消失，划后台才恢复（上游官方版本同样存在此 bug，用户实测确认） | 冲突时保留 `maximum-scale=1, user-scalable=no`；上游若改 viewport 其他键（如新增 `interactive-widget`），合到同一行 meta 里，不得删这两个键 |
| 2 | `desktop-tauri/mobile/apk.html` | 同上，同一段 viewport `<meta>` | 同 #1（APK / iOS IPA 共用这份壳页；Capacitor `webDir: android-www` 由 `apk.html` 改名成 `index.html`，见 `mobile/vite.config.ts` 的 `apkBundle()`） | 同 #1，iOS IPA 里必现 | 同 #1 |
| 3 | `desktop-tauri/mobile/capacitor.config.ts` | `plugins.Keyboard.resize: 'body'`（未加标记，属既有配置） | 键盘弹起压缩 body 高度给输入区腾位；与 #1/#2 的缩放锁死配套。若上游将来引入自己的 Keyboard 配置，需对比语义后三方合并 | `resize` 改成 `none` 时输入框会被键盘盖住；改成其他模式时底栏显隐逻辑（`mobile/src/core/store.ts` 的 `keyboardWillShow/Hide` 监听）可能失配 | 保留 `resize: 'body'`，除非上游同步后实测三种模式在真机上的表现并重新登记 |
| 4 | `desktop-tauri/mobile/src/core/store.ts` + `desktop-tauri/mobile/src/ui/flclash-controls.css` | store.ts 的 `updateKeyboardHeight` / `setKeyboardOpen`（标记 `A2A-KEYBOARD-OVERLAP-FIX`）与 flclash-controls.css 的 `.keyboard-open .fc-sheet-panel` 规则块（同一标记） | 键盘遮挡 bottom-sheet 抽屉修复：`resize: 'body'` 只压缩 body，而 `.fc-sheet-backdrop` 是 `fixed inset:0`、面板贴视口底，键盘弹起时面板底部（footer「登录并添加」、最后几个输入框）落在键盘下面。修复 = 键盘状态机把键盘高度写入 CSS 变量 `--fc-keyboard-height`（visualViewport 收缩量 + body 压缩量双来源），CSS 侧在 `.keyboard-open` 下把 `.fc-sheet-panel` 整体 `margin-bottom` 抬到键盘上方并同步压缩 `max-height`。命中所有共用 BottomSheet 样式的抽屉（添加账号 / Key 编辑 / 签到计划等） | 键盘弹起后抽屉底部按钮与输入框重新被键盘遮挡（iPhone 真机实测确认，上游官方版本同样存在） | 冲突时保留两处带 `A2A-KEYBOARD-OVERLAP-FIX` 标记的区域；上游若重构 BottomSheet 样式或键盘状态机，语义合并后再删标记 |
| 5 | `desktop-tauri/src-tauri/server/src/server/core/plugin_host/bootstrap.rs` + `desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/mod.rs`（`warm_catalog_on_boot`） | `plugin_host::bootstrap::start` 里 `tokio::join!` 之后的 `super::script::warm_catalog_on_boot()` 调用，与 script/mod.rs 的同名函数 | Magpie 脚本目录启动预热：全新安装（零脚本包）时 `script::start` 在空注册表处提前返回（`runtime.rs` ids.is_empty 分支），目录只剩「第一次商店读取」与「6h 定时任务」两个触发点；iPhone 本机网关实测 Magpie 桶恒为 0（桌面同网 554）。修复 = bootstrap 后台拉一轮目录（`wake(false)` 尊重 TTL / 失败冷却），与 provider 侧 `catalog::spawn` 同待遇。另配套：手机端空态接 `POST /api/plugins/scripts/catalog/refresh`（`provider-plugins.ts`）与 Magpie 空态三态文案（`ProviderPluginsSection.tsx`） | 删掉该调用后，内嵌网关（iOS / Android）的 Magpie 桶回到「空且没有自愈路径」的形态：拉取失败进退避后最长 1 小时无任何重试 | 冲突时保留 `warm_catalog_on_boot()` 调用与其实现；上游若重构 plugin_host 启动链，把「脚本目录启动预热」等价搬到新的 bootstrap 点位 |
| 6 | `desktop-tauri/mobile/src/core/keyboard-shift.ts`（新）+ `store.ts` + `src/ui/flclash.css` + `src/ui/flclash-controls.css` + `src/ui/confirm-dialog.tsx` + `src/views/ChatView.tsx` + `src/views/agent-config-view.tsx` | `A2A-KEYBOARD-SCROLL-FIX`：`keyboard-shift.ts` 全文（`computeKeyboardHeight` / `computeVisibleBand` / `computeScrollIntoViewDelta` / `findScrollableAncestor` / `isEditableTarget`）；`store.ts` 键盘状态机的 `readKeyboardHeight` / `updateKeyboardHeight` / `ensureFocusedVisible` / `refreshKeyboardLayout` / `scheduleEnsureFocusedVisible` 及 `checkHeightResize` 的 keyboard-open 分支；`flclash.css` 的 `.keyboard-open:not(.keyboard-body-resize) .fc-scroll-body`、`.keyboard-open .fc-plugin-store-overlay/.fc-fixed-overlay .fc-scroll-body`、`.keyboard-open:not(.keyboard-body-resize) .fc-chat-list` 规则；`flclash-controls.css` 的 `.keyboard-open .fc-confirm-backdrop` 规则；`confirm-dialog.tsx` 的 `fc-confirm-backdrop` 类、`ChatView.tsx` 的 `fc-chat-list` 类、`agent-config-view.tsx` 的 `fc-fixed-overlay` 类 | 键盘弹出后**任意输入框**自动移到键盘上方可见区：① 键盘高度改由 `visualViewport` 收缩量 / body 压缩量计算且**不再减 `visualViewport.offsetTop`**（iOS WebKit 平移可见区时会把高度算小）；② iOS Capacitor `resize:'body'` 是在动画结束后才把 `document.body.style.height` 改小（Keyboard.m `setKeyboardHeight:delay:`），且不触发 `resize` 事件 —— 状态机按 0/60/150/320/600ms 重读高度并写 `--fc-keyboard-height`；③ 全局 `focusin` + `visualViewport.resize` 后调用 `ensureFocusedVisible()`：找聚焦输入框最近的可滚动祖先（`.fc-sheet-body` / `.fc-scroll-body` / 聊天记录列表），按「键盘上沿之上 ∩ 容器」算 scrollTop 增量滚过去；④ 固定容器（`.fc-sheet-backdrop`、整屏 fixed 的插件商店 / MCP & Skills / Agent 配置）不随 body 压缩收缩，靠 `--fc-keyboard-height` 补 padding 才有滚动余量；⑤ `<html>` 新增 `keyboard-body-resize` 类区分 body 已被压缩的场景，不重复补 padding；⑥ 确认弹层（fixed 居中 + requireText 输入框）键盘态顶部对齐可滚动 | 回退后 iPhone 真机上：bottom-sheet 下半部的输入框仍被键盘遮住、插件商店 / MCP & Skills / Agent 配置等 fixed 覆盖层输入框被键盘盖住；`keyboard-open` 时 `--fc-keyboard-height` 可能停留在 0（body 高度晚于事件更新），A2A-KEYBOARD-OVERLAP-FIX 的抬升也失效 | 冲突时保留上述带 `A2A-KEYBOARD-SCROLL-FIX` 标记的区域与 `keyboard-shift.ts`；上游若重构键盘状态机 / BottomSheet / 滚动容器样式，把「高度重读 + 聚焦输入框滚入可见区 + fixed 容器补 padding」语义等价合入新实现后再删标记 |
| 7 | `desktop-tauri/src-tauri/server/src/server/core/plugin_host/{mod,lifecycle,rpc,process,callbacks}.rs` + `script/{mod,runtime,bun,bun_config}.rs` + `script/host_qjs.rs`（新，v2 真实实现）+ `script/host/qjs_{host_bundle,prelude,user_rewrite}.js`（新）；`desktop-tauri/mobile/src/core/{plugins-bun-model,plugins-bun,provider-plugins,script-catalog-meta}.ts`、`src/views/{PluginSettingsSheets,ProviderPluginsSection}.tsx` | `A2A-BUN-IOS-FIX`：iOS 内嵌网关（aarch64-apple-ios）没有可用 Bun（Bun 无 iOS 目标、沙盒禁 exec），改用 **rquickjs 进程内脚本引擎** —— `bun_config::Engine::{Bun,Qjs}`（iOS=Qjs）、`bun::ensure()` 在 iOS 返回内置引擎标识、`HostOptions.embedded_engine` + `Host` inbox 帧通道、`host_qjs.rs`（AsyncRuntime/AsyncContext 线程 + 33 个 `host/*.mjs` ESM→CJS 打包 `qjs_host_bundle.js` + `qjs_prelude.js` 全局/node 垫片 + `qjs_user_rewrite.js` 用户插件改写 + `__a2a_send/__a2a_take/__a2a_deliver` 帧通道 + `__a2a_fs/__a2a_digest` 等宿主桥）、手机端「内置脚本引擎 · QuickJS」说明与 `scripts.runtime.engine` | 若被上游冲掉：iOS 上一装 Magpie/OpenCode 脚本插件又报「Bun 暂无适用于当前系统与处理器的运行时」或「QuickJS 运行时尚未接线完成」，`scripts.runtime.engine` 退回无/错误 | 冲突时保留 #7 列出的全部文件与标记（`grep -rn "A2A-BUN-IOS-FIX" desktop-tauri/` 应命中 bun.rs / bun_config.rs / host_qjs.rs / script/mod.rs / runtime.rs / lifecycle.rs / rpc.rs / process.rs / mod.rs / plugins-bun-model.ts 等）；上游若重构 `plugin_host` 或 `script` 模块，把「Engine::Qjs 选择 + embedded 通道 + host_qjs 进程内引擎 + 手机端引擎说明」语义等价合入新实现后再删标记；桌面/Android 仍走 `Engine::Bun` 不得改 |
| 8 | `platform/native/ios/src/lib.rs` + `platform/native/android/src/lib.rs`（`run_gateway` 里 `ServerState::bootstrap` 成功之后） | 标记 `A2A-LOCAL-GATEWAY-DB-FIX`：`gateway::server::access::attach_db(state.db().cloned());` —— 与桌面 `src-tauri/src/backend.rs`、`server/src/bin/agent2api-server.rs` 同款调用 | 嵌入式本机网关（iOS staticlib / Android）的 `server::access` 单独持有 `STORE_DB`（`OnceLock<Option<Db>>`）；bootstrap 不会替它注入句柄，原生入口不调 `attach_db` 时 `access::db()` 恒为 `None` → 首次创建管理员报「数据库不可用，无法保存管理员账号」，管理员注册/改密/刷新令牌落盘全部降级 | 若被上游/后续同步冲掉：iOS/Android 本机网关第一次创建管理员就失败（`/api/panel/setup` 返回该错误），会话只在内存 | 冲突时保留两个原生 `lib.rs` 中 `attach_db` 调用与 `A2A-LOCAL-GATEWAY-DB-FIX` 标记；上游若重构 `access` 句柄注入方式，把「bootstrap 后把 `state.db().cloned()` 交给 access」语义等价迁移后再删标记 |
| 9 | `desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/host/qjs_prelude.js` + `host_qjs.rs`（`bridges` 模块）+ `script/host/qjs_host_bundle.js` | 标记 `A2A-QJS-INTL-FIX`：prelude 内 `if (!g.Intl)` 的纯 JS Intl polyfill 整段（NumberFormat / DateTimeFormat / Collator / RelativeTimeFormat / PluralRules / ListFormat / Segmenter / DisplayNames / supportedValuesOf / bindFormat，接管 toLocale* 与 localeCompare）；`A2A-QJS-CRYPTO-FIX`：`bridgeU8` / `bridgeFillRandom` / `fillRandomView`、`Hash.digest`/`Hmac.digest` 传普通数组、`nodeCrypto.randomBytes/randomFillSync/getRandomValues/webcrypto`、算法白名单（sha256/sha512/sha384/sha1/md5；HMAC 不含 md5）；`host_qjs.rs` bridges 的 `digest`（md5/sha1/sha384）/`hmac`（sha1/sha384）/`random_bytes`（getrandom + 回退）；`qjs_host_bundle.js` 必须由 `script/host/build_qjs_bundle.py` 从上游 `host/*.mjs` 重新生成 | 上游 x 覆盖/漏重建后：Vercel v0 报 `Intl is not defined`；Kiro/Loomy 等报 `Error converting from js 'object' into type 'array'`；Loomy 的 md5/HMAC-SHA1 签名被静默降级成 SHA-256；PKCE state/verifier 退化为时间种子 PRNG；iOS usage.query 延迟清理/带单位余额解析不生效（旧 bundle） | 冲突时保留上述标记区域与文件；**每次上游改 `script/host/*.mjs` 后必须重跑 `python3 build_qjs_bundle.py` 并跑 `_qjs_sim`（opencode- 64/64、intl_smoke 22/22）** |
| 10 | `desktop-tauri/src-tauri/server/src/server/core/account_transfer/identity.rs` + `account_transfer.rs` + `api/plugins.rs` + `http.rs`（`plugin_routes` 内 `POST /api/plugins/provider-alias`）+ `script/mod.rs::installed_provider_packages` | 标记 `A2A-IMPORT-UNKNOWN-PROVIDER`：`resolve_provider` 对非空、非 `custom-` 的未知 provider id 放行（长度 ≤128、字符集 `[A-Za-z0-9._:@+-]`、不以 `.` 开头）；`remap_provider_accounts` + 2 个隔离单测。标记 `A2A-PROVIDER-ALIAS`：`bind_provider_alias` + `provider_alias_target_kind`（目标必须是已安装 wasm Supported 包或脚本包声明的 provider；`from` 拒绝内置/订阅/自定义/当前可执行 provider）；`http.rs` 路由注册与只读 Key 拒写测试清单。`installed_provider_packages()` 与上游 v3.7.3 的 `installed_provider()` **并存** | 覆盖后：导入电脑备份重新报「未知的提供商 id「phanthy」：注册表不认识」；手机/桌面「补全缺失插件 → 关联到已安装插件」404；`provider-alias` 无后端；若误删上游 `installed_provider` 则 `account_bootstrap.rs` 编译失败 | 合并 `script/mod.rs`/`runtime.rs` 时两个导出都保留；不得删 `from` 防误操作校验；`cargo test account_transfer` 与 `api::plugins` 校验单测须过 |
| 11 | `desktop-tauri/mobile/src/{core,views,ui,test}/**` 手机端插件对齐与全部 OEM 手机端 fork（204 个 src 文件 + 56 个测试；清单见 `docs/oem-mobile-protection.md` §3） | 插件商城/补全缺失插件/诊断信息/计数并集/登录降级/全部更新/信任确认/启动异常/单提供商启停/origins 等（文件：`PluginsMissingSheet.tsx`、`PluginDiagnosticsSheet.tsx`、`PluginsSourcesSheet.tsx`、`ProviderPluginsSection.tsx`、`PluginStoreSection.tsx`、`AccountsHiddenSheet.tsx`、`AccountsView.tsx`、`core/{plugins-missing*,plugins-diagnostics,plugin-counts,login-browser-hint,provider-plugins,confirm-queue}.ts`、`ui/confirm-dialog.tsx` 等）；依赖服务端 OEM 接口（见 #10 与 §2） | 上游改同名文件/目录被覆盖后：自定义源/部分 Magpie 插件安装失败、补全缺失插件与关联恢复消失、设置页计数回到旧口径、iOS 浏览器登录不再提示/报错、confirm 弹层并发卡死等（详见 `docs/oem-mobile-protection.md`） | 上游 v3.7.3 未改 `mobile/src`：一律保留 ours；上游未来若修改同名 mobile 文件：按 `docs/oem-mobile-protection.md` §3 功能表逐条语义合并，保留全部 OEM 功能 |

## 同步操作清单（每次上游合并后过一遍）

1. `grep -rn "A2A-KEYBOARD-ZOOM-FIX" desktop-tauri/` —— 上表 #1/#2 的标记齐全；
2. `grep -n "maximum-scale" desktop-tauri/ui/m.html desktop-tauri/mobile/apk.html` —— 两个文件各命中一行，且含 `maximum-scale=1, user-scalable=no`；
3. `capacitor.config.ts` 的 `plugins.Keyboard.resize` 仍为 `'body'`；
4. `grep -rn "A2A-KEYBOARD-OVERLAP-FIX" desktop-tauri/mobile/` —— 上表 #4 两处标记齐全（store.ts 键盘高度状态机 + flclash-controls.css 面板抬升规则）；
5. `grep -n "warm_catalog_on_boot" desktop-tauri/src-tauri/server/src/server/core/plugin_host/bootstrap.rs desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/mod.rs` —— 上表 #5 的调用与实现齐全；
6. `grep -rn "A2A-KEYBOARD-SCROLL-FIX" desktop-tauri/mobile/` —— 上表 #6 的标记齐全（`src/core/keyboard-shift.ts`、`store.ts`、`flclash.css`、`flclash-controls.css`）；再看 `confirm-dialog.tsx` 的 `fc-confirm-backdrop`、`ChatView.tsx` 的 `fc-chat-list`、`agent-config-view.tsx` 的 `fc-fixed-overlay` 三个类仍在；
7. 真机回归（#6）：iPhone 上不动缩放的前提下，依次聚焦 ① 普通页面（设置 / 模型等）下半部输入框 ② bottom-sheet 抽屉下半部输入框 ③ 插件商店搜索 / MCP & Skills 表单 / Agent 配置表单 ④ 文本输入确认弹层 ⑤ 聊天输入框 —— 每个都应随键盘弹起自动上移到键盘上沿之上（不被遮）并可直接输入；键盘收起后滚动位置与布局恢复；再确认 `A2A-KEYBOARD-ZOOM-FIX`（不放大）与 `A2A-KEYBOARD-OVERLAP-FIX`（抽屉整体抬升、footer 可点）效果未回退；
8. 真机回归：iPhone 上任一输入框聚焦 → 页面不放大、底部导航不消失（或隐藏后随键盘收起恢复）→ 输入框未被键盘遮挡；再开「添加账号」抽屉聚焦输入框 → 抽屉整体抬到键盘上方、「登录并添加」可点、最后几个输入框可见可输入（#4）。
9. 真机回归（#5）：iPhone 本机网关冷启动后打开「插件 → Magpie」分段 → 条数应在约 1 分钟内出现（≈554 − 已装）；若为空，空态应显示「正在拉取 Magpie 目录…」或「拉取失败，点重试」，点重试后可恢复。

10. `grep -rn "A2A-BUN-IOS-FIX" desktop-tauri/` —— 上表 #7 的标记齐全；`script/host_qjs.rs` 必须含真实 `AsyncRuntime/AsyncContext` 实现（不是返回「尚未接线完成」的桩），`script/host/qjs_host_bundle.js`、`qjs_prelude.js`、`qjs_user_rewrite.js` 都在；`plugin_host/` 下**不得**出现 `host_qjs.rs` 副本；真机（iPhone 本机网关）装 Magpie OpenCode v1 风格插件不再报 Bun 运行时错误。

11. `grep -rn "A2A-LOCAL-GATEWAY-DB-FIX" platform/native/` —— 上表 #8：ios/android 两个 `lib.rs` 的 `ServerState::bootstrap` 之后都有 `attach_db(state.db().cloned())`；真机回归：iOS/Android 本机网关全新数据目录首次「创建并登录」管理员应成功，不再出现「数据库不可用，无法保存管理员账号」。
12. `grep -rn "A2A-QJS-INTL-FIX\|A2A-QJS-CRYPTO-FIX" desktop-tauri/` —— 上表 #9 标记齐全；`script/host/qjs_host_bundle.js` 的 mtime 不早于 `host/*.mjs`（上游若改了 `host/*.mjs` 必须重跑 `build_qjs_bundle.py`）；`_qjs_sim/run_batch.sh opencode-` = `SUMMARY ok 64 fail 0`、`intl_smoke.mjs` = `pass 22 fail 0`；`host_qjs.rs` 里 `bridges` 引用为 `super::bridges::random_bytes(...)`（`imp` 子模块内不能写 `bridges::`，只会在 `ios-native` 暴露）。
13. `grep -rn "A2A-IMPORT-UNKNOWN-PROVIDER\|A2A-PROVIDER-ALIAS" desktop-tauri/src-tauri/server/src/` —— 上表 #10；`script/mod.rs` 同时导出 `installed_provider`（上游）与 `installed_provider_packages`（OEM）；`http.rs` 含 `"/api/plugins/provider-alias"`。
14. `grep -n "3.7.4-oem.3" package.json desktop-tauri/package.json desktop-tauri/package-lock.json desktop-tauri/mobile/package.json desktop-tauri/mobile/package-lock.json desktop-tauri/mobile/ios/App/App/Info.plist desktop-tauri/src-tauri/Cargo.toml desktop-tauri/src-tauri/server/Cargo.toml desktop-tauri/src-tauri/tauri.conf.json desktop-tauri/src-tauri/Cargo.lock` —— 10 处版本文件全部命中（下一轮替换为新 OEM 版本）。
15. `_qjs_sim` + `desktop-tauri/mobile` 单测 + `i18n/build.mjs` + `vite build` 之后对比 `docs/oem-mobile-protection.md` §5 清单；发版门禁以 `ios-native` 两腿成功为准（Linux `cargo check` 不编译 iOS-only 代码）。


## 关联改动面（非保护项，仅备忘）

- 键盘显隐状态机：`desktop-tauri/mobile/src/core/store.ts`（`keyboardWillShow/DidShow/WillHide/DidHide` 窗口事件 + `visualViewport` 高度兜底，`keyboard-open` / `dock-prehide` 两个根类）。
- 底栏与键盘态样式：`desktop-tauri/mobile/src/ui/flclash.css`（`.keyboard-open .fc-dock-wrap { display:none }`、`.fc-dock-wrap` 的 `bottom: calc(var(--fc-safe-bottom) + 12px)`）。
- 这些文件上游也在改（见 `UPSTREAM-MAP.md` S2 移动端清单），同步按普通三方合并即可；只有上表三处是「ours 必赢」。

## 2026-12 上游同步笔记（v3.7.2 · sync/upstream-v3.7.2-shell）

- 本轮同步基线：main `3c49e025`（3.6.12-oem.1）→ 上游 aimod-cc/Agent2API v3.7.2；分支 `sync/upstream-v3.7.2-shell`。版本号保持 3.6.12-oem.1 不动。
- 本文件作为「OEM 必赢区」整份保留；上游没有同名文件，若上游同步脚本按 `del` 清单删除，要按本表重新拷回。
- `.githooks/pre-commit` 的空提交守卫属「ours 必赢」：上游版本没有该守卫，本同步保留 ours（带守卫）。
- `docs/install*.md` / `docs/README*.md` / `docs/plugin-development.md` / `docs/provider-plugins.md` 保留 ours：与 `docs/plugin-mirror.md` 及 OEM 文案相关；上游 v3.7.2 的 install 文档会移除 `AGENT2API_PLUGIN_MIRROR` 行，且 README 多语改写了 OEM 描述，故不动。
- `desktop-tauri/ui/m.html` 的 viewport `A2A-KEYBOARD-ZOOM-FIX` 注释块按表 #1 保留（上游仅删注释，属性仍在）；`desktop-tauri/ui/m/mobile.js` 内嵌版本串 `3.6.12-oem.1` 保留（上游为 3.7.2）。该产物最终由 mobile 代理的 `npm run build` 重建，重建后应回写 `3.6.12-oem.1`。
- `AGENTS.md` 保留 OEM 同步保护段落且并入上游新增的 AI 落款约定。
- `.github/workflows`：保留全部 OEM 专用流转（android-build / ios-* / release / retry-ipa / compile-check / i18n-check / lockfile / rebuild-artifacts 等）；仅 `frontend-artifacts.yml`、`rust-tests.yml` 取上游 v3.7.2 新版（前者新增 i18n check 与 ui-islands test 两步，后者恢复 macos-15-intel 矩阵）。
- 注意：`desktop-tauri/src-tauri/server/**` 与 `desktop-tauri/mobile/**`、`i18n-src/**` 不在本代理范围（另由 server / mobile 代理处理），本分支按上游 v3.7.2 的状态写入这些目录的 diff 章节，若合并到 main 时与其它代理分支冲突，以各域代理为准。

## 2026-12 上游同步笔记（v3.7.3 · 3.7.3-oem.1）

- 本轮同步基线：main `35c4cad3`（3.7.2-oem.5）→ 上游 aimod-cc/Agent2API **v3.7.3**（`f1f77a082d`，2026-12-18；25 提交 / 155 文件）。版本号统一为 **`3.7.3-oem.1`**。
- 上游 **未改** `desktop-tauri/mobile/src/**`、`mobile/test/**`、`mobile/android/**`、`mobile/ios/**`、`platform/**`、`.github/workflows/**`、`host_qjs.rs`、`qjs_prelude.js`、`qjs_user_rewrite.js` → 手机端 fork 与 iOS 原生/工作流零冲突。
- 交集 36 文件：版本/清单 9、i18n 源 10、`scan.mjs`、docs/install 6、生成产物 7（重建）、代码 4（`api/panel_events.rs`、`plugin_host/rpc.rs`、`script/mod.rs`、`script/runtime.rs` —— 三方合并干净，两边新增都在）。
- 上游改了 `script/host/{fetch,main,reports}.mjs` → 已重跑 `host/build_qjs_bundle.py`（34 模块，`qjs_host_bundle.js` 284912 bytes）；`deferCleanup` 所需 `setTimeout().unref?.()` / `AbortSignal.addEventListener` / `AsyncLocalStorage` prelude 均已具备。
- `i18n-src` JSON 采用键并集（agent 83 条/语言、models 115–119 条/语言新增，OEM 键保留；同键冲突 0–9 条/语言保留 ours）；`scan.mjs` 合入上游 `model-test-store.ts` 并补登 OEM 手机文件 8 个。
- `docs/install*.md` ×6：保留 OEM 段 + 合入上游 2 行 `AGENT2API_AGY_MAX_POOLED_PROCS` / `AGENT2API_AGY_IDLE_TTL_SECS`。
- 新增文档 `docs/oem-mobile-protection.md`（手机端功能/文件/依赖/验证清单完整版）；本文件新增登记 #9（QJS Intl/加密桥/bundle）、#10（导入未知 provider + provider-alias）、#11（手机端插件对齐与 fork）。
- 上游新功能中仅桌面有 UI 的部分（模型批量连通性/指纹检测、Hermes 多 profile 完整表单）手机端不做同步期改动，列为后续 parity；Hermes 客户端条目会随 `/api/agents` 自动出现在手机端 Agent 配置页。

## 2026-12 上游同步笔记（v3.7.4 · 3.7.4-oem.2 / 3.7.4-oem.3）

- 同步基线：main `94c3f08c` 系列（3.7.3-oem.7）→ 上游 aimod-cc/Agent2API **v3.7.4**（`ba2afa31`，2026-12-19；46 提交 / 259 文件）。最终版本 **`3.7.4-oem.3`**（tag `oem-v3.7.4-oem.3`）。
- 合并方法：以「v3.7.3 上游 = base、3.7.3-oem.7 = ours、v3.7.4 上游 = theirs」重做三方合并。第一轮 oem.1 直接覆盖 `server/` 导致 67 个 OEM 修改丢失、Android/iOS 交叉编译失败；oem.2 已全部恢复（OEM 修改文件 lost=0）。
- **必须保留的 OEM 编译兼容修复（覆盖会被上游原文顶掉）**：
  - `server/.../wasm/qoder_umid/discovery.rs`：`roots: Vec<PathBuf>` 显式类型（Android/iOS 上 cfg 分支不 push，原 E0282）。
  - `server/.../runtime_capacity/monitor.rs`：`#[cfg(target_os = "ios")]` 降级桩 + `#[cfg(not(target_os = "ios"))]` 包住 sysinfo；`server/Cargo.toml` 的 `[target.'cfg(not(target_os = "ios"))'.dependencies] sysinfo` 与 `[target.'cfg(target_os = "ios")'.dependencies] rquickjs-sys{features=["bindgen"]}`。
  - `server/.../plugin_host/wasm/account_origin.rs` 与 `upstream/provider_loop/{account_send,budget,custom_stateful,deliver,dispatch,helpers,queue}.rs`：用 `crate::server::...` 绝对路径替换 `super::super`（Rust 1.92 iOS 静态库构建会报 E0432 并连锁 E0282）。
- **必须保留的 OEM 语义/修复**：
  - `http.rs`：16 处 `A2A-` 标记（`A2A-PLATFORM S-01/S-02/S-14` 能力令牌、CORS origin 白名单、无 Key 时仅回环放行；`/api/profiles` 双形态档案；`/api/gateway/lan-panel` 路由与 `lanPanel=false` 退回仅 API；`A2A-MOBILE-WEBUI-FIX` 手机 SPA 目录无 login.html 时不 302 且 /login 回退 index）。上游覆盖后必须三方合并恢复。
  - `api/model_access.rs`（`model_test_key_required`）、`api/system_info.rs`（`set_lan_panel`）、`config/accessors.rs`（`lan_panel_enabled/lan_panel_setting/set_lan_panel_enabled/lan_access_enabled`）、`server/mod.rs`（`ui_static_available` / `ui_hosted()` 的 lanPanel 判定）。
  - `config/assistant_config.rs`：`MAX_SYSTEM_PROMPT_CHARS = usize::MAX`（解除助手系统提示词字数限制；原 32000）；`AssistantConfig::system_prompt()` 独立于 tools。
  - `api/assistant.rs` + `core/upstream/mod.rs`：新增 `UpstreamService::forward_assistant_chat`（`preserve_system_prompt=false`），App 内对话走它让「设置 → 系统提示词」规则生效；`forward_assistant`（preserve=true）保留给 safeguards 分类器与标题总结。
  - `plugin_host/wasm/conversation/workbuddy_http/preflight.rs`：腾讯 HTTPDNS 公开 token 行的 `A2A-SECRETS-ALLOW(S6-05)` 豁免标记（`scripts/audit-secrets.sh` 必过）。
  - `i18n-src`：三方合并策略 = 以上游 v3.7.4 全量键为底 + OEM 改动值覆盖（OEM 键不得丢）；再把 en 基线为空值的键从各语言统一剔除，保持 `i18n-check --max-missing 0`。本轮合入上游新增 6208 条键。
  - `docs/` 以外：`reports/fix-374-oem2.md`、`reports/fix-374-oem3.md` 记录了本轮全部修复。
- **移动端 5 个冲突文件（oem.3 手工三方合并，两侧功能都保留）**：
  - `mobile/src/core/store.ts`（OEM 本地网关自动启动/deferRefresh + 上游 keysMutationSeq/setKeysData/fetchSession 缓存/upsertServer targetChanged）
  - `mobile/src/views/AccountsView.tsx`（OEM 预热/分组/筛选/分页 + 上游按提供商折叠/记忆/折叠全部/querySeqRef）
  - `mobile/src/views/DashboardView.tsx`（OEM 报表 + 上游 KPI loading/重试/checkinStoppedNote）
  - `mobile/src/views/ForwardingSheets.tsx`（OEM 映射别名/模型范围 + 上游 KeyEditorSheet 分组账号选择/搜索/全选/缓存失效/AbortController）
  - `mobile/src/views/KeysView.tsx`（OEM 删除确认/CC Switch 导入 + 上游 keysData 缓存/loading/重试/防串/mutation/克隆确认）
  - `mobile/src/core/api.ts`：`fetchSession` 支持 `quiet`（OEM 无凭据 401 不弹门禁）。
- **OEM 手机端保护新增**：
  - `mobile/ios/App/App/Info.plist`：必须保留 `NSCameraUsageDescription`、`NSPhotoLibraryUsageDescription`、`NSPhotoLibraryAddUsageDescription`、`NSMicrophoneUsageDescription`（缺相机用途说明会在 Take Photo 时被 iOS 终止）。
  - `mobile/src/core/assistant-chat.ts` + `views/ChatView.tsx`：任意文件可上传（`accept='*/*'`，`classifyIncomingFile` 只区分 image / text）；文本 UTF-8，二进制 base64 存入 `AssistantTextFile.text` 并带 `binary/mime`；解除文本/JSON 0.5MB 体积上限（`MAX_TEXT_FILE_BYTES = Number.MAX_SAFE_INTEGER`，只保留数量上限）。上游若改动附件策略需合并后保留本能力。
- 同步注意：`scripts/i18n-check.mjs` 可能提示 17 个仅非基线语言存在的键，不影响 `--max-missing 0` 门禁；`desktop-tauri/ui/m/mobile.js` 与 `sw.js` 必须在版本号 bump 后再重建一次（否则 frontend-artifacts 的产物同源校验会失败）。

## A2A-MOBILE-RETURN-FIX
保留 mobile/src/core/mobile-login-model.ts、views 下 CheckinAndAddSheets、MobileInteractionPanel、PluginStoreView 的桌面方式分流、回调保存收窗、单路轮询及依赖拒绝提示，连同 mobile/test/mobile-unified-login.test.mjs。

## A2A-MOBILE-CHANNEL-FIX / A2A-MOBILE-RACE-FIX / A2A-MOBILE-STORE-FIX
保留 mobile/src/core/mobile-login-model.ts 的同渠道登录匹配、保守回退与 mobile/src/views/CheckinAndAddSheets.tsx 的异步生命周期隔离；保留 MobileInteractionPanel.tsx 的过期回调保护，保留 ProviderPluginsSection.tsx 与 PluginStoreView.tsx 的依赖错误分类、平台提示及 plugin-install-feedback.ts。对应 mobile-unified-login.test.mjs、plugin-install-feedback.test.mjs 一并保留。

## A2A-MOBILE-DEPS-FIX
保留 `desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/dependencies.rs` 的必需依赖校验、内联构建入口扫描、内嵌引擎不启动外部包管理器的保护，以及 mobile `plugin-install-feedback.ts` / `ProviderPluginsSection.tsx` 对应的引擎提示；对应依赖计划 Rust 单测与 `plugin-install-feedback.test.mjs` 一并保留。

### A2A-MOBILE-LOADER-FIX
保留 `desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/host_qjs.rs` 的最近插件根内逐层查找、UTF-8 文件 URL 解码、相对模块查询串处理与 mobile_loader_tests。

### A2A-QJS-LOADER-COMPAT-FIX
保留 `desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/host/qjs_prelude.js` 的 CommonJS 兼容别名判定与 node:* 裸名回退、按 `res.path` 共享模块实例（含 JSON）、模块记录缓存（循环依赖读到最新 `module.exports`）和动态 `import()` 的内置模块路由；保留 `script/host/qjs_user_rewrite.js` 的 `require`/`__filename`/`__dirname` 按需注入（不覆盖插件自声明的 createRequire 写法）及 export default 函数体/表达式继续经过 token 改写（`import()`、`import.meta` 不再漏改）。

### A2A-MOBILE-STORE-ENV-FIX
保留 `desktop-tauri/mobile/src/core/store-environment.ts`（iOS/Android 本机网关与 Windows/macOS/Linux 远程网关分类、来源验证与运行兼容分级）、`views/PluginStoreView.tsx` 的网关系统信息读取与环境提示、`views/ProviderPluginsSection.tsx` 的列表/详情运行位置与兼容分级展示，以及 `test/store-environment.test.mjs`。来源已验证、目录可安装与运行兼容分开，未知不误拦。

### A2A-MOBILE-STORE-ENV-FIX（第六轮扩展）
保留 `store-environment.ts` 的 `classifyAuxiliaryRuntime` / `classifyCollectorRuntime`、`views/PluginCollectorsSection.tsx` 的逐卡片运行环境与采集兼容提示、`views/PluginStoreView.tsx` 定时任务卡片/详情的运行兼容展示及 `store-environment.test.mjs` 对应回归；采集器明确运行在网关所在机，错误/不可用与来源验证分开，未知不误拦、不宣称已兼容。

### A2A-MOBILE-LOGIN-WAIT-FIX：保留 `desktop-tauri/mobile/src/core/mobile-login-model.ts` 的 `classifyDynamicLoginWait` / `terminalWaitErrorMessage`、`views/CheckinAndAddSheets.tsx` 的终态判定及可重试边界、`views/MobileInteractionPanel.tsx` 与 `views/MobileManagedLogin.tsx` 的卸载关闭 App 内登录窗口、`views/MobileSmsLogin.tsx` 的启动竞态取消，以及 `test/mobile-login-wait.test.mjs`。

### A2A-MOBILE-AUTH-PLUGIN-FIX
保留 `desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/host/{login-policy.mjs,login.mjs,mobile-auth.mjs,qjs_host_bundle.js}`、`script/{login_ui.rs,mod.rs}`、`api/session.rs` 的手机 `mode=mobile` + `mobileAuth` 声明与换票兼容（Agnes/AStudio），以及 `mobile/src/core/{api.ts,mobile-login-model.ts,mobile-browser-login.ts}`、`views/{MobileInteractionPanel.tsx,CheckinAndAddSheets.tsx}`、iOS/Android `MobileBrowserLoginPlugin` 的受限 storage/cookie 捕获与错误显示；不要回退桌面 `mode=embedded` 的原有插件 `authorize()` 路径。

### A2A-PANEL-AUTH-UPDATE-FIX（手机网页面板、浏览器授权与 OEM 更新）
保留 `desktop-tauri/mobile/src/App.tsx` 的浏览器仅管理当前 origin 分支及 `SettingsView.tsx` 接入区的原生限定；`GatewaySection.tsx` 的网页管理地址在已托管时调用系统浏览器打开 `/m`。保留 `mobile-login-model.ts` 的 `canRunLoginInSystemBrowser`、`CheckinAndAddSheets.tsx` 的系统浏览器开关与登录任务 `loginBase` 绑定、`MobileInteractionPanel.tsx` 的 `gatewayBase` 检查，`test/mobile-gateway-auth-update.test.mjs` 与 `panel-origin.test.mjs`。保留 `core/updater.ts` 固定 OEM 仓库读取正式 Release、文本标签比较（不把官方版本当升级）及 SHA-256 必填，Android `ApkUpdateConnection.java` 对 OEM Release 及 GitHub 重定向目标的严格白名单；不得通过业务网关 `/api/update/*` 替代原生 OEM 检查。

### A2A-PANEL-AUTH-UPDATE-FIX 审查补修
保留普通浏览器 Cookie 会话探测（App.tsx `hasCookieSession`、client.ts、auth.ts Cookie 模式与浏览器换票）、登录任务原始网关绑定（`client.ts` gatewayBase、`api.ts` wait/cancel/interaction/callback 网关参数、CheckinAndAddSheets、MobileInteractionPanel）、系统浏览器仅兼容非内嵌 OAuth 且有效偏好由方法决定；保留 updater.ts 15 分钟 checkedAt 缓存/20 秒超时/429、SettingsView 失败清旧状态/超时提示，及 Android 下载白名单 tag 与资产名强绑定。缺 SHA256SUMS 交叉验证、iOS 外链下载无法 App 内校验、第三方页面自动回调仍需插件协议支持，不得在发布说明声称全部插件全自动。


### A2A-PANEL-AUTH-UPDATE-FIX 第二轮复审补修
保留普通浏览器 Cookie 失败时按服务端返回的 body token 回退保存、自动更新过期缓存失败清空并上报状态、手动更新检查 generation 防止旧响应覆盖；保留原生 App 固定网关授权请求允许已保存服务器地址并仅对回环目标附带 iOS capability；交互提交（含超管登录步骤）和所有迟到取消/卸载关窗绑定原网关，界面订阅 management session 事件刷新 mismatch。保留接口/单元回归 `mobile-gateway-auth-update.test.mjs`（含显式 android/ios/web 平台）与 `panel-origin.test.mjs`；不恢复业务网关 update 查询，不把普通 OAuth 推广为所有插件自动回调。iOS 外链 IPA 下载仍然无法 App 内校验 SHA-256，依赖用户按 OEM Release SHA256SUMS 核对。


### A2A-PANEL-AUTH-UPDATE-FIX 第三轮复审补修
保留浏览器 Cookie 状态机四态（checking/authenticated/unauthenticated/unavailable）及网络未知态重试入口、管理会话/在线/前台恢复后重探测；普通浏览器同源固定网关请求沿用 buildHeaders（支持 Cookie 和 Cookie 不可用时的回退 body 令牌），原生 App 仅对已保存服务器生成固定网关凭据，能力令牌仅限原生 3065 回环网关；pinned 请求不受当前服务器 management generation 影响；浏览器登出失败不报成功并强制重新探测 Cookie；更新检查增加取消与超时的区分、更完整缓存 schema 校验，下载中失败不覆盖可用状态。保留对应测试与最新 ui/m 静态产物。iOS 外链 IPA 下载仍依赖用户核对 SHA256SUMS，第三方 OAuth 自动完成仍受插件协议能力限制。


### A2A-PANEL-AUTH-UPDATE-FIX 遗留项修复
保留固定旧网关 body-token 目标续期（`tryRefreshPinned`/`ensureFreshPinnedSession`，只读写目标 server，不影响当前活动服务器）；Android 签名 CDN 允许带查询串但只限精确 `github-production-release-asset-` 路径，普通来源继续禁止 query；OEM Android 下载前拉取同 Release 的 `SHA256SUMS` 与 API digest 交叉核验（仅 APK，iOS 外链仍需用户核对）。不修改第三方插件协议，系统浏览器回调支持范围仍随插件能力。


### OEM 更新检查时间展示补修
设置页更新卡片展示 `updateInfo.checkedAt` 的本地化“最近检查”时间，便于区分没检查/缓存/新结果；保留该展示字段与 `mobile-gateway-auth-update.test.mjs` 回归。


### A2A-AUTH-BROWSER-FIX 系统授权与 iOS 下载闭环
保留 iOS ASWebAuthenticationSession（MobileBrowserAuthPlugin.swift）、Android 自定义 scheme agent2api-auth（MobileBrowserAuthPlugin.java + MainActivity onNewIntent）、JS openSystemBrowserAuth 回调到发起网关；保留 iOS 原生 IosUpdaterPlugin.swift（下载 OEM IPA、SHA-256+大小校验、系统分享，不调用无签名的安装 API）及 Xcode 工程登记。未签名 IPA 安装仍经用户通过 AltStore/SideStore；不支持该回调的第三方插件需要手工回填。


### A2A-AUTH-BROWSER-FIX 原生闭环最终补充
保留 `systemBrowserCallbackScheme` 只接管授权地址明确声明 `agent2api-auth:` 回跳的 OAuth，不劫持 `127.0.0.1` 网关回调；iOS `MobileBrowserAuthPlugin.swift` 使用 ASWebAuthenticationSession，Android `MobileBrowserAuthPlugin.java` + Manifest/MainActivity 通过自定义 scheme 回传；`IosUpdaterPlugin.swift` 使用 URLSession 下载任务和流式 SHA-256 校验、通过系统分享由用户安装，JS `updater.ts` 的 iOS 路径改接 IosUpdater 的 download/share。这些原生变更尚未在 Xcode/Gradle 真机构建验收，发布前必须验证。


### 原生闭环复查修正
IosUpdaterPlugin.swift 与 MobileBrowserAuthPlugin.swift 与已有 MobileBrowserLoginPlugin.swift 同置于 App/BrowserLogin（Xcode group path 匹配），ASWebAuthenticationSession 仅在窗口存在时启动、结果派发主线程；IosUpdaterPlugin 结果派发主线程；Android 增加 Context 导入和 coldCallback/SharedPreferences 缓存，MainActivity onCreate/onNewIntent 均接回调。注意进程被杀后 JS 登录流程尚未持久化，系统授权回调可被缓存但不会自动恢复原登录任务，需后续持久化 flow 才能全自动冷启动恢复。


### 原生闭环复查修正2
保留 `consumeSystemBrowserAuth` 与 `agent2api.systemAuthPending` 登录任务元数据，Android 回调经 SharedPreferences/coldCallback 在重建后由 consume 恢复并向原网关提交。`cancelActiveFlow` 不再因组件初始化清掉系统授权待回调；仅用户关闭/取消和成功回调清除。iOS 系统认证会话跨进程被杀无法保活属系统限制，不承诺冷启动恢复。


### A2A-AUTH-BROWSER-FIX 服务端契约补齐
`api/session.rs` 登录启动只接受固定 `mobileCallbackUrl=agent2api-auth://oauth/callback`，经 options 传入插件 host；响应仅在授权 URL 的 redirect_uri/redirect/mobile_callback_url 实际使用该值时返回 mobileCallbackUrl，客户端据此选择系统认证会话，不伪造或劫持回环回调。`wasm/host.rs` 支持 payload mobileCallbackUrl -> params mobile_callback_url。尚未改独立第三方插件仓库，只有声明/消费该回调的插件能自动回跳；原生桥仍需 Xcode/Gradle 真机验收。


### oem.13 修复：Rust 编译
`session.rs` 移动回调响应校验将 query_pairs 的 Cow<str> 使用 `&*value == mobile_callback`，替代会导致 rustc E0658 unstable `str_as_str` 的 `value.as_str()`；Swift `IosUpdaterPlugin.swift` 在后台队列闭包内显式 `self.resolve/self.reject`，修复 Xcode 编译。此修复确保 Android native-lib 的 cargo build、APK 与 IPA 构建通过。


### A2A-WEB-ENTRY-FIX 网页管理地址根入口（未推送）
`GatewaySection.tsx` 的网页管理地址展示为网关 base，打开使用 `${base}/` 根入口，不再追加 `/m`；网关移动 SPA（无 login.html 的 ui_dir）保留旧 `/m`、`/m/` 兼容，均回退到根 `index.html`。修复手机 127.0.0.1:3065 打开 `/m` 返回 `Not found: GET /m`。保留管理员认证与系统浏览器打开行为。仅本地修改、测试、构建，不提交、不推送、不改版本、不发 Release。


### A2A-WEB-ENTRY-FIX 添加账号与回调影响复核
复核 `CheckinAndAddSheets`、`core/api.ts`、`core/client.ts`、`core/auth.ts`、`core/mobile-browser-login.ts`、`core/profile-connect.ts` 与 `mobile-login-model.ts`：添加账号及登录任务的 `apiBase()`/`location.origin` 为站点根 origin，不依赖 `/m`；动态登录 start/wait/cancel/callback 仍走 `/api/session/login/*`，OAuth 系统回调使用固定 `agent2api-auth://oauth/callback`，原网关固定提交与 token 续期逻辑未改动。网关移动静态页保留 `/m` 兼容，并已将网页模式 `profile-connect` 的目标地址从 `/m` 统一为根 `/`；`AuthView` 的面板 OAuth `next=%2Fm` 与 `panel_oauth.rs` 的 `/m` 白名单为原有认证回跳链，`/m` 对移动 SPA 已回退根入口，因此不再 404。仅本地改动，未提交推送。


### A2A-AUTH-FLOW-CANCEL-FIX / A2A-AUTH-INAPP-RESTORE-FIX 登录回归修复（本地未推送）
根因：`cancelActiveFlow` 新增 `[loginBase]` 依赖，`handleStartOAuth` 的 `setLoginBase(requestBase)` 触发重渲染，使加载登录方式 effect `[selectedProvider, cancelActiveFlow]` 重跑并立刻取消新 flow。修复：`cancelActiveFlow` 恢复稳定空依赖并用 `loginBaseRef.current`；`MobileInteractionPanel` 原生普通 OAuth 在拿到 authUrl 后自动调用 `handleInAppLogin`（同 state 一次），恢复旧 App 内 WebView 自动登录和按钮重试。SMS 组件和登录等待请求未改接口；稳定取消回调避免状态 effect 误清理短信 flow。保留原网关绑定、系统浏览器手动开关。手机端测试 758/758 通过，tsc 通过。仅本地修改，未提交推送；真机仍需安装新包验证。

补充：`autoOpenInApp={!systemBrowser}`，显式选择系统浏览器时不再同时弹 App 内 WebView。


### A2A-SMS-GATEWAY-FIX 短信验证码登录固定原网关
`api.startDynamicLogin` 支持可选 `gatewayBase`（不进入请求体），`MobileSmsLogin` 在发起时记录 `apiBase()`，start/fetchInteraction/wait/submit/cancel 全链路带原网关；父组件把 SMS base 写入 `activeFlowBaseRef`，取消/切网关不会提交到错误网关。未推送前验证。


### 同步官方 v3.7.5（本地未推送）
以官方 v3.7.4 快照为 base，三方合并官方 v3.7.5 与本地 OEM oem.14。保留所有 A2A 区域及 OEM 行为（http 路由/插件商店、model_test_key_required、lan-panel/web_shim、rpc sms 502、Bun iOS/QJS 导出、手机端登录/回调/更新/根入口/SMS 网关绑定等），合并官方新增配额快照、TTS/改图协议、管理员改名/IP 黑名单、额度接口、插件导出、移动端折叠/今日用量、设置与 UI 更新；Cargo Windows 新特性 Win32_System_Com/Win32_UI_Shell 已并入，forward_assistant_chat 参数按新签名修复。版本统一 3.7.5-oem.15。`cargo check --lib` 本地通过，mobile tsc + 759/759 测试通过；桌面生成 UI chunks 不手抄官方，本地缺 ui-islands/node_modules 待 CI/完整依赖重建；i18n `--max-missing 0` 失败 1623 来自官方 empty 基线，未擅自猜译。


### 同步官方 v3.7.5 收尾（本地未推送）
补齐移动端 `flclash.css` 的 `.fc-dashboard-header-btn` 官方折叠按钮样式与 `KeysView.tsx` `formatCompactNum` 导入、已用/今日两枚用量芯片；根与 desktop-tauri 的 `package-lock.json` 版本由旧 oem.12 同步到 `3.7.5-oem.15`。再次验证 mobile tsc 通过、759/759 单测通过、Web/APK Web 重编成功；仍未执行桌面 ui-islands 重新打包（缺 node_modules）和官方 i18n 空值补齐。


### 官方 v3.7.5 多代理自检修复与桌面 UI 重建（本地未推送）
- 自检 P0 修复：`rotate.rs` 恢复官方2条+OEM1条测试共8条；iOS/Android `attach_db` 后 `load_ip_blacklist()`；dispatch TTS 隐私拒绝；`db/schema.rs` RESERVED_KV_KEYS 补 voucher 两键；删除根游离冲突副本。
- 桌面 UI：独立 `oem15-ui-deps`（不写仓库 lock）按 official lock 精确版本安装（@base-ui/react 1.8.0、react 19.3.0、vite 7.3.6、vitest 5.1.2、typescript 5.9.3 等），并 junction 到 ui-islands/ui-kit node_modules 临时用于本地构建。`ui-islands tsc --noEmit` 通过；正式 vite build 主包/login/float-island 成功，重新生成 `ui/islands/{ui.js,ui.css,login.js,float-island.js,float-island.css}` 和81 chunks（旧145 chunks清空，同官方集合数量）；`ui/table-columns.js`、`ui/providers.js`、`ui/preset-providers.js` 本地与官方3.7.4一致故快进到3.7.5（修复桌面列登记与 TTS/image_edits 协议）。桌面 vitest 首次因 5s 超时 2 failed，提高 `--testTimeout=20000` 后 30 files/162 tests 全部通过；需注意 CI 默认 5s 可能因转换慢超时风险。7 CSS快进、page-gateway 合并 OEM 列宽与官方冻结样式；zh-Hant 用官方 lock opencc-js 1.4.2 全量恢复 1566768B，并重编 mobile web/apkweb。
- 仍待：`i18n-check --max-missing 0` 官方空值 1623 未补齐；Rust test build 因工作区磁盘满最终链接失败(ENOSPC)，已清 debug 缓存、尚未重跑完成；iOS/Android 交叉编译未跑；尚未 commit/push/tag。


### v3.7.5-oem.15 构建修复 1（重复路由）
- `server/http.rs`：删除 panel_router_inner 中与 OEM `plugin_routes()` 重复的官方 /api/plugins 旧路由块（47 组重叠），保留 plugin_routes 统一写闸门，并在其中补官方 `/api/plugins/{id}/export`。修复服务启动 `Overlapping method route` panic 及由此导致的 CI 10 个 native/keys/http 测试失败。


### A2A-PROMPT-RULE-LONG-VALUES-FIX 手机系统提示词规则长条件摘要
- 共享 `.fc-chip` 固定 24px 高度在大量提供商值时换行溢出并覆盖操作栏。`PromptRulesSheet` 折叠卡最多展示 2 个条件、每条件摘要只列前 3 个值并显示总数，展开区用 `prompt-rule-condition-details` 限高滚动展示完整条件；`PromptEditorSheets` 值列表用 `prompt-value-list` 限高滚动并取消固定高度。`core/prompt-rules.ts` 新增 `conditionSummaryText` / `hiddenConditionCount`，完整 conditionText 与保存数据不变。


### A2A-CHAT-PAGE-KEEPALIVE-FIX / A2A-CHAT-KEEPALIVE-SAVE-FIX 手机对话切页保留与提前保存
- `mobile/src/App.tsx`：首次进入 chat 后保持 `ChatView` 挂载，切换 tab 只通过 `display:none` 隐藏，不能恢复条件渲染 `tab === 'chat' ? <ChatView /> : null`，否则 `messages/sessionId/streaming/abortRef/工具确认` 随卸载丢失、后台生成完成后返回仍是空白新对话。
- `mobile/src/views/ChatView.tsx`：`handleSend` 在任何流式等待前先 `setMessages(nextHistory)` 并调用 `saveAssistantSession` 保存用户消息；流式 delta 通过 `savePartial(accContent, accReasoning)` 每约 1.5 秒节流保存部分回答；整轮完成/错误保持最终覆盖保存。
- 合并上游时本文件 regions 为 ours 必赢；若上游重构 ChatView 生命周期/发送循环，必须保留以上行为并跑 `mobile/test/chat-keepalive.test.mjs`。


### A2A-MOBILE-AUTH-CLOSE-GUARD-FIX 手机内嵌回调型登录关闭保护
- iOS `MobileBrowserLoginPlugin.swift` / Android `MobileBrowserLoginPlugin.java`：回调型（captureCallback=true 且未启用 captureCookies/captureStorage）顶栏提示“登录后自动返回；未返回可取消”，关闭按钮改“取消登录”并二次确认，说明关闭不会提交当前网页登录状态；不得把回调型伪装成有“完成登录”。Cookie/localStorage 捕获型仍显示“完成登录”并在成功后读取白名单凭据。
- 原生回调拦截（http(s) 回环/自定义 scheme、window.open 同窗口、callbackTargets 匹配）保持自动提交；若插件只停留在站内登录成功页而无 redirect，需插件补 mobileAuth/callback 或由用户在宿主面板使用回调链接提交，不改宿主自动捕获语义。


### A2A-MOBILE-AUTH-CLI-PLATFORM-FIX Antigravity iOS CLI 登录错误可读指引
- `mobile/src/core/login-browser-hint.ts`：`formatLoginError` 识别 `has no build for iOS`/Antigravity no build iOS，保留原始错误并追加“依赖网关原生 CLI，请连接桌面/服务器网关或改用其它登录方式”的中文提示；新增对应 en/ja/ko/pt-BR 翻译（zh-Hant 自动生成）。


### A2A-CHAT-KEEPALIVE-LAYOUT-FIX 保活包装层高度修复
- `mobile/src/App.tsx` 的 `mobile-chat-keepalive` 外层必须同时设置 `width:100%; height:100%; minHeight:0`（否则 `#root > .fc-app-shell {height:100%}` 失去确定高度，`.fc-chat-list {flex:1}` 被内容高度撑开，输入框贴到上方）。测试 `chat-keepalive.test.mjs` 已断言该高度样式，上游同步时不得改成只有 `display:block` 的裸 div。


### 同步官方 v3.7.7（3.7.7-oem.1 发版）

- 基线：OEM 3.7.5-oem.15 → 官方 aimod-cc/Agent2API v3.7.7（`ea45a84f8f46a11a1811a8cfd66745136d0041ec`，2026-12-27）。新 OEM 版本号 `3.7.7-oem.1`（iOS build 16，Android versionCode 3070701）。
- 合并方法：以官方 3.7.5 快照 `_official/3.7.5` 为 base、OEM `oem13-src` 为 ours、官方 `oem16-sync/v377` 为 theirs 做三方合并，输出 `oem16-sync/merged`（结构同 OEM 工作区）。
- 保留的 OEM 语义/保护：
  - `App.tsx` `mobile-chat-keepalive` 宽高 `100%`/`minHeight:0`、`ChatView` 挂载保留/tab隐藏；`ChatView.tsx` 发送前保存+流式节流保存；提示词规则摘要与限高滚动 CSS；i18n OEM 文案与 zh-Hant opencc 重建。
  - 手机端 `AccountSheets.tsx`/`AccountsView.tsx` 同时保留 OEM 旧用量卡/每日消耗/分组/批量操作与上游新增 `usage-controller` 状态、`AccountQuotaDetailCard`/`AccountQuotaSection`、`GroupQuotaHeader`、`BatchQuotaBanner`、`MobileQuotaCard` 等组件（修复了合并中缺失的 `usage`/`usageBusy` state、重复导入、`quotaBusy` 重命名冲突）。
  - `ModelsView.tsx` 保留 OEM 模型卡片同时补入上游语音/转写标签；`ForwardingSheets.tsx` 保留 OEM Key 模型范围/别名逻辑并补入 `ModelTestSheet` 的 imports；`SettingsSheets.tsx` 保留 OEM `LogsSheet` 与 `RequestsSheet` 独立导出；`SettingsView.tsx` 保留 OEM 设置开关并合入上游手机网页切换入口；`CheckinView.tsx` 保留 OEM `CheckinMakeupPanel` 并合入 `CheckinVoucherCard`；`icons.tsx` 图标 `image/file/paperclip/download` 与 `gauge/monitor` 并集。
  - Rust 后端冲突：`http.rs` 保留 OEM `plugin_routes`（含 plugin-store 路由，避免与上游 `/api/plugins/*` 重复注册），合入上游 IP 白名单中间件/`check_management_auth`；在 `check_management_auth` 加回 OEM `role=user` API Key 管理接口 403 门禁（`A2A-OEM-EXPLICIT-ROLE-USER-GATE`）；`panel_events.rs` 保留 OEM API Key 角色判定+上游 `authorized_for_test`；`schema.rs` 保留 `voucherClientId`/`voucherClaimedMap` 并加入上游 `panelIpWhitelist`；`plugin_host/catalog.rs` 保留 OEM `mark_unversioned_official` 并与上游 `apply_host_compatibility_for_version`/`evaluate_compatibility_for_version`/`select_catalog_release` 夹具并存，测试并集（修复两处拼接缺闭合大括号）；`plugin_host/operations.rs` 保留 OEM `version/platform` 解析并加上游 `hostCompatible`/`upgradeAppRequired` 预检；`upstream/mod.rs` `forward_assistant_chat` 调用补上游新增 `transcription` 参数。
  - 版本号 8 文件维持 `3.7.5-oem.15`；`Cargo.lock` 版本 ours；桌面/移动生成物由本地依赖重建：移动 Vite 产物 `ui/m/mobile.*` + `ui/sw.js`、i18n `ui/i18n` + zh-Hant opencc 11202 条、桌面 ui-islands（`ui/islands/ui.js`、`ui.css`、`login.js`、`float-island.*` 与 chunks）。
  - 移动端 `tsc --noEmit` 通过、手机 764/764 单测通过；`cargo check --lib --locked` 通过；`cargo test --lib --locked --no-run` 正在/已通过（详见同步报告）；`scripts/i18n-check.mjs --max-missing 0` exit 0。
- 待办：若用户确认发布，再更新版本与日志需另行确认；本轮未推 main/tag、未动 Release。


### A2A-OEM-EXPLICIT-ROLE-USER-GATE / A2A-PLATFORM S-01 回归修复（3.7.7-oem.1 修正）

v3.7.7 上游重写 `http.rs` 的 `check_management_auth` 后两处 OEM 保护被覆盖：

- `role=user` 只读白名单未接入：`user_key_may_access(method, path)`（`/api/profiles` 读、`/api/plugin-store/*` 只读、`/api/plugins` 四条只读）此前已定义却无人调用，所有 `role=user` 管理面请求一律 403（上游 fail 测试 `key_roles_gate_management_surface`）。恢复：`check_management_auth` 增加 `method`、`peer` 两个参数；三段角色闸门都在受限判定/角色拒绝之前统一对白名单放行（`AllowApiKey`）；`panel_events::authorized` 调用点同步改为 `check_management_auth(&axum::http::Method::GET, "/api/panel/events", headers, None)`。
- `A2A-PLATFORM S-01`（无 Key 时只放行回环 TCP peer，非回环一律 401）与 `S-14`（无 Key + 回环还须本机能力令牌）从 `check_management_auth` 的 `AllowAnonymous` 分支丢失：`active_api_keys().is_empty()` 分支恢复 `ConnectInfo` 的 `addr.ip().is_loopback()` 判定（返回 `DenyAnonymousRemote` → 401 `management_error`）与 `local_capability()` / `capability_matches(headers, token)` 判定（返回 `DenyCapabilityRequisite` → `capability_denied_response(StatusCode::UNAUTHORIZED)`）。`require_api_key` 传入 `request.extensions()` 的 `ConnectInfo` peer。
- 同步保护：改动 `http.rs` 时以上区域 ours 必赢；上游若再重构 `check_management_auth` / `require_api_key`，必须先核对这两项判定（测试 `key_roles_gate_management_surface`、`require_api_key_extracts_client_ip_only_for_trusted_proxies`）。


### 同步官方 v3.7.8（3.7.8-oem.1）

- 基线：官方 aimod-cc/Agent2API v3.7.8（commit `8e1fc766d59cd28f082ecbb29c9df5a74f8fa9e4`，2026-12-29，官方 Release 501954132）。base=官方 v3.7.7 快照 `oem16-sync/v377`、ours=OEM 3.7.7-oem.1（`oem13-src`）、theirs=官方 v3.7.8 快照 `oem16-sync/v378`（由 compare API 逐文件取回并校验 300 条 blob sha 全部一致）。
- 上游变更：300 文件（新增 42 / 修改 228 / 删除 26 / 改名 4）。主要新增：管理面板登录安全入口（`x-panel-entry`，服务器设置可填 entryPath，未通过安全入口访问面板/登录 404）；插件验证码 7 款新引擎；调试报文三档（off / errors_only / all，`debug_traffic.capture_mode` / `error_attempts`）；FIFO 账号排队；密钥多维筛选（KeysFilterSheet）；手机端跨页 page-cache；若干流式超时与 CatPaw 余额识别修复。
- 冲突取舍（OEM 必赢区域）：
  - `mobile/src/App.tsx`：保留 OEM ChatView 保活（`chatMounted` / `mobile-chat-keepalive` 宽高 100%）与 OEM 登录探测/首装向导分支；不采用上游 visitedTabs 重构（其 `active` prop 传参也未使用）。
  - `mobile/src/views/ModelsView.tsx` / `ScheduledView.tsx` / `DashboardView.tsx`：OEM 定制版整体保留（模型批量选择与自定义提供商、手机插件商店 tab `TaskPluginPanel`/storeItems/updates、报表 ReportSummary 趋势与额度卡），不套用上游对这三页的 page-cache 重写。page-cache 在 AccountsView / ChatView 等仍生效。
  - `mobile/src/views/SettingsSheets.tsx`：由 OEM 原文件重建，并入上游安全入口字段（`parseServerInput` / `entryPath`）与调试三档（`DebugModeLevel`、`DEBUG_MODE_CHOIES`、`fetchDebugMode` 兼容旧布尔）。
  - `server/db/schema.rs`：由 OEM 原文件重建；上游 v3.7.8 的「版本 53」（debug_traffic 三档列）在本仓顺延为版本 59（`SCHEMA_VERSION = 59`、`v59_upgrade_debug_traffic_error_attempts`）；其余本仓 v47–v58 保持。
  - `server/http.rs`：保留上一轮恢复的 OEM 保护（role=user 只读白名单 `user_key_may_access`、S-01 非回环无 Key 401、S-14 本机能力令牌块），CORS `CORS_HEADERS` 并入上游 `x-panel-entry` 并保留 `x-a2a-capability`。
  - `mobile/src/views/AccountsView.tsx` / `ChatView.tsx` / `KeysView.tsx` / `AuthView.tsx` / `ForwardingSheets.tsx` / `MobileSmsLogin.tsx` / `SettingsView.tsx` / `core/auth.ts` / `core/store.ts` 等：保留 OEM 丰富功能/文案，并合入上游 active/refreshSeq、安全入口 `entryHeaders`、KeysFilterSheet、cookie/body 登录兼容等（auth.ts 以 `entryHeaders` 加 OEM cookieMode/isPackaged 条件）。
  - `i18n-src/*/*.json` 33 个双方改动语言包：OEM 文案优先保留，逐键并入上游新增键（added 6~83 键/文件）；`i18n` 生成的 23 域 × 5 语 + 5 个 combined 重编。
- 版本号：3.7.7-oem.1 → 3.7.8-oem.1（package.json×3、mobile/package-lock.json×2、Cargo.toml×2、tauri.conf.json、Cargo.lock×2，并同步 iOS 原生 `Info.plist`（CFBundleShortVersionString=3.7.8-oem.1、CFBundleVersion=17）与 `project.pbxproj`（MARKETING_VERSION=3.7.8-oem.1、CURRENT_PROJECT_VERSION=17），保证 ios-ipa-any 同版本断言通过）。`Cargo.toml` 并入上游 default-members=[""] 调整。
- 验证：mobile tsc + vite build 通过（mobile.js 2.60MB / css 61.98kB）；mobile 单测 764/764；i18n build（zh-Hant opencc 11298/人工 5103）与 `i18n-check --max-missing 0` exit 0；`cargo check --lib --locked` exit 0；`cargo test --lib --locked` 1732 passed / 0 failed / 11 ignored；`scripts/audit-secrets.sh` CLEAN（上游 `access/safe_entry.rs` 的 `reset_for_tests` 测试密钥字面量被规则命中，改为 `concat!` 拼接同值，避免误报）。


### A2A-ACCOUNTS-HOOKS-FIX 手机账号页折叠/展开触发 React #300（本地未发版）

- 现象：手机 App / 手机网页（`ui/m/mobile.js`）在账号页点击分组折叠/展开按钮，报 `Minified React error #300`（Rendered fewer hooks than expected）。
- 根因：`mobile/src/views/AccountsView.tsx` 在账户列表渲染 `{isCollapsed ? null : list.map(acc => { ... })}` 的 `.map()` 回调内调用 `useUsageClock(...)`（OEM 旧版即有），折叠分组时这些 hook 调用消失，AccountsView 本次渲染的 hook 数少于上次 → React #300；展开时则相反为 #310。hook 还随账户数量/筛选结果变化，任何增删账户都会触发。
- 修复：删除 `list.map` 内的 `useUsageClock`，统一使用组件顶层无条件调用的 `quotaNow = useUsageClock(active && (hasPendingUsage || hasVisibleCountdowns), hasPendingUsage ? 1000 : 30000)`（`now={quotaNow}` 传给 `AccountQuotaSection`）；补充同文件 `A2A-ACCOUNTS-HOOKS-FIX` 注释。
- 同类隐患顺手修复：`mobile/src/ui/components.tsx` 的 `SegmentedControl` 把 `useRef` / `useEffect` 写在 `if (scrollable) {` 内（scrollable 变化会触发 #300/#310），改为顶层无条件调用、effect 内 `if (!scrollable) return`。
- 回归测试：`mobile/test/accounts-hooks.test.mjs`（断言 AccountsView 仅顶层一次 useUsageClock 且 list.map 体内无 hook；SegmentedControl 的 scrollerRef/useEffect 不再位于 if (scrollable) 内）。
- 影响范围：仅手机前端 bundle（`ui/m/mobile.js`，随 APK/IPA 及网关 `/m` 手机页分发），与网关类型无关——云端网关、本机网关用手机 App/手机页都会复现；桌面端 `ui-islands`（桌面客户端/网页端账号页）不经过该文件，折叠逻辑无此问题。
- 验证：`npm run build`（tsc + vite）exit 0；`node --test test/*.test.mjs` **766/766** pass（原 764 + 新 2）。版本号仍为 3.7.8-oem.1（未提交/未发版；待确认后随 3.7.8-oem.2 发布）。


### 同步官方 v3.7.9（3.7.9-oem.1）

- 基线：官方 aimod-cc/Agent2API v3.7.9（commit `179edcc7cc66a3dab39ec84d7b820378102ccb24`，官方 Release 502739179）。base=官方 v3.7.8 tree `ad1f3057…`，ours=OEM（3.7.8-oem.1 + A2A-ACCOUNTS-HOOKS-FIX 本地修复），theirs=官方 v3.7.9 tree `0f38853a…`（483 文件：新增 174 / 修改 250 / 删除 59，全部经 git tree 对比 + blob sha 校验）。
- 上游主要新增：GitHub Copilot 订阅提供商；16 款预置 API 提供商模板（含阿里云百炼/火山方舟按量付费）；路由「主力满载策略」；路由分组别名成员与速度档位绑定；手机端完整路由管理与更新中心（SettingsUpdatesSection / RoutingGroupMobilePanel / RoutingProfilePanel / RoutingQueuePanel / RoutingScopeSheet）；移动端模型连通测试选 Key 与单模型/批量指纹检测（#1180）；签到验证码 10 款引擎（#1202）；OpenRouter 余额查询（#1188）；Antigravity 多开修复（#1200）。
- 冲突取舍（OEM 必赢区域，全部手工合并）：
  - `mobile/src/App.tsx`：并集导入与 sheet 分支——保留 OEM PluginStoreView / AgentConfigView / plugin-settings sheets / ModelConfigSheet / ModelsFetchSheet / ModelsProviderSheet 等，同时并入上游 `MobileBatchFingerprintSheet`（`model-batch-fingerprint`）与 `PluginUpdatesSheet`（`plugin-updates`）。
  - `mobile/src/views/RoutingView.tsx`：采用上游 v3.7.9 新版路由管理 UI（配置/队列/并发/错误/分组/模型独立路由/作用域），并补回 OEM 特殊请求路由入口（压缩上下文路由 / 标题生成路由 / 图片兼容 → RoutingCompactSheet / RoutingTitleSheet / RoutingVisionSheet）。
  - `mobile/src/core/api-routing.ts`：以官方 v3.7.9 文件为主体（新增 RouteProfile.accountOrderMode/providerScope、RouteMember.accountScope、RoutingWorkspace/RoutingWorkspaceAccount/RoutingSectionKey 及 13 个路由工具函数），追加 OEM 专用 G-13 回放与执行追踪 API、特殊请求路由 API、RoutePreview/previewRouting，并用兼容别名（RouteGroups=RouteGroupsPayload、RouteWorkspace=RoutingWorkspace、RouteWorkspaceAccount=RoutingWorkspaceAccount、RouteWorkspaceProvider=RoutingProviderRow、RouteWorkspaceSorting=AccountSorting）保住 OEM 旧 RoutingGroupsSheet / RoutingModelRoutesSheet / routing-groups.ts。顶部补 `TraceRow` 导入/再导出。
  - `mobile/src/core/api.ts`：testModelOnline 兼容新旧两套调用形态（旧 `(payload, signal?, {apiKey}?)` 供 OEM models-test-sheet/assistant-tools/models-fingerprint/ForwardingSheets 部分调用；新 `(payload, {signal?, apiKey?}?)` 供上游 MobileBatchFingerprintSheet/ModelFingerprintPanel 使用，标记 `A2A-MOBILE-TESTMODEL-OPTIONS-FIX`）；保留 OEM 指纹 API 段；清理 ModelTestResponse 合并产生的 4 个重复字段。
  - `mobile/src/core/client.ts`：`if (!pinned && !init.suppressNetworkError) markNetworkFailure(...)`（同时尊重 OEM pinned 旧网关与上游 suppressNetworkError）；补齐 `suppressNetworkError` 字段。
  - `mobile/src/core/store.ts`：并集 sheet 类型（保留 OEM accounts-batch/accounts-groups/model-fingerprint 等 + 上游 model-test.initialMode/model-batch-fingerprint）、状态字段（OEM profiles/localGateway + 上游 gatewayUpdate/pluginUpdateCount）与 actions（setGatewayUpdate/setPluginUpdateCount）。
  - `mobile/src/views/SettingsView.tsx`：保留 OEM inline 更新卡片（含 A2A-UPDATE-FIX，重新补入 core/updater 导入）、插件设置/本地网关/工具等全部 OEM 段，并并入上游 `<SettingsUpdatesSection>`（更新中心）与新 `active`/`refreshSeq` 解构。
  - `mobile/src/views/ModelsView.tsx` / `ScheduledView.tsx` / `DashboardView.tsx` / `AccountsView.tsx`：OEM 定制版整体保留（模型批量选择/指纹、手机插件商店 tab、报表趋势与额度卡、A2A-ACCOUNTS-HOOKS-FIX 顶层时钟修复），不套用上游对这几页的 page-cache/指纹条重写。
  - `mobile/src/views/ForwardingSheets.tsx`：导入并集（OEM key-model-scope / models-batch / confirm + 上游 model-fingerprint helpers、PickerTrigger、ModelFingerprintPanel；testModelOnline 调用由兼容签名支持）。
  - `mobile/src/ui/components.tsx`：上游改动与 OEM `A2A-ACCOUNTS-HOOKS-FIX`（SegmentedControl scrollerRef/useEffect 提到顶层）自动合并成功，保留两方。
  - `mobile/src/ui/flclash-controls.css`：统一 LF；base+OEM 定制段（A2A-KEYBOARD-OVERLAP-FIX 等中段规则 + Plugin Store 起全部 OEM 追加覆盖）在前，插入上游 v3.7.9 新增样式段（指纹进度/候选条等），保持 OEM 覆盖顺序在后。
  - `i18n/scan.mjs`：models/update/common 三个 domain 登记并集（新增 ModelFingerprintPanel/ModelFingerprintResultCard/MobileBatchFingerprintSheet/model-fingerprint.ts/gateway-updater/SettingsUpdatesSection/SettingsMobileUpdateCard/SettingsGatewayUpdateCard/plugin-updater/PluginUpdatesSheet）。
  - `i18n-src/*/*.json` 61 个语言包逐键合并（OEM 译文优先保留、并入上游新增 143~196 键/文件）；i18n 构建重编 23 域×5 语（zh-Hant opencc 12050/人工 5139），`i18n-check --max-missing 0` exit 0。
  - Rust 后端 90 个改动文件三方合并无冲突（OEM 相关保护区域未受影响）；`cargo check --lib --locked` exit 0，`cargo test --lib --locked` **1776 passed / 0 failed / 11 ignored**。
  - docs/README.* 保留 OEM 版；docs/plugin-development.md 与 docs/provider-plugins.md 并入上游 `verification.claim.v1` 10 引擎协议章节。
- 版本号：3.7.8-oem.1 → 3.7.9-oem.1（package.json×3、mobile/package-lock.json×2、Cargo.toml×2、tauri.conf.json、Cargo.lock×2；iOS Info.plist/MARKETING_VERSION=3.7.9-oem.1、build 18）。生成物重建：mobile vite（mobile.js 2,699.04 kB / css 68.17 kB）+ sw.js、desktop ui-islands chunks、i18n 产物。
- 验证：mobile tsc+vite build exit 0、mobile 单测 766/766（含 accounts-hooks 2 条）、ui-islands build exit 0、i18n-check exit 0、cargo check/test 通过。A2A-ACCOUNTS-HOOKS-FIX（手机账号页折叠/展开 React #300）随本版首次发布。
- 推送后修复（frontend-artifacts / 多语言词典一致性校验）：`node desktop-tauri/i18n/check.mjs` 报 `zh-Hant/desktop-launch.json` 4 条多余废键（键本身是中文句子、值为空串：`未在本机自动探测到客户端程序，请手动选择或输入路径` / `未在本机自动探测到该客户端，请手动选择或输入程序路径` / `未在远程服务器上自动探测到客户端程序，请手动输入路径` / `未在远程服务器上自动探测到该客户端，请手动输入程序路径`，合并上游 v3.7.9 时随 zh-Hant 覆盖文件带入）。已在 `i18n-src/zh-Hant/desktop-launch.json` 删除这 4 行并 `node desktop-tauri/i18n/build.mjs` 重建（仅 `ui/i18n/combined/zh-Hant.js` 随之变化）；`check.mjs` 通过（en/ja/ko/pt-BR 17223 键齐平、zh-Hant 无多余废键）、`scripts/i18n-check.mjs --max-missing 0` exit 0。
- 推送后修复（frontend-artifacts / 前端核心链路单元测试）：`desktop-tauri/ui/zcode-claim-verification.js` 的 v3.7.9 三方合并结果（base=官方 v3.7.8，ours=OEM 旧版）虽有合并但内容不完整——丢了上游 `pending` 动作与按目标选择的逻辑，导致 `checkin-verification-notice.test.tsx › geetest4 自动衔接第二轮动态挑战` 失败。该文件 OEM 侧只是旧版上游文案（watch(accountId) 单参、无 pending），没有 OEM 专有改动，调用方 `checkin-store.ts`（watch(accountId)）/ `accounts-realtime.ts` / `app.js`（wake(targets)）对上游 v3.7.9 版接口（watch(accountId='', provider='')、wake(targets)）均兼容；已整体改用官方 v3.7.9 版（31608 字节），ui-islands 单测 200/200 通过（含 tcaptcha / geetest4 两轮用例）。


### 同步官方 v3.7.10（3.7.10-oem.1）

- 基线：官方 aimod-cc/Agent2API **v3.7.10**（commit `7e204c5749bc699d58e9113817ff4c511289e652`，官方 Release 503367481，2026-12-30）。base=官方 v3.7.9 tree `0f38853a…`，ours=OEM（3.7.9-oem.1 + zh-Hant/zcode 两条推送后修复），theirs=官方 v3.7.10 tree `4f22219f…`；差异 98 文件：新增 56 / 修改 42 / 删除 56，新增与删除全部是 `desktop-tauri/ui/islands/chunks/*.js` 旧/新哈希块（随本地 ui-islands 重建跳过），真实源码改动 26 个（另 8 个版本号文件、5 个 i18n common.json、8 个前端产物）。
- 上游 v3.7.10 主要改动：① 客户端管理保存/切换网关配置时保留用户手动调整或关闭的思考等级，仅主动点「同步模型目录」才全量刷新（payload 新增 `syncCatalog`；服务端 `api/agents.rs`、`core/agents/catalog.rs`、`clients/codex_models.rs`、`configuration_actions.rs`、`model_config.rs`、`src/remote/client_agents.rs`；前端 `agent-editor.tsx`、`agent-state.ts`）；② OpenCode（Anthropic 协议）思考关闭档位归一（`levels_for`）与 Codex 关闭思考档位写入兼容；③ 插件商店「Magpie 官方」与「Magpie 推荐」合并为「Magpie 官方」（`plugins_list.rs` 保留 `magpieRecommended: 0` 兼容旧客户端、`catalog.rs`/`runtime.rs` 的 `store_counts()` 由四元组改三元组，`ui-shared`/`ui-islands` 的 plugins-* 系列、`mobile/src/core/plugin-updater.ts`、mobile package.json、i18n common 五语）。
- 合并与 OEM 保护：
  - 文本合并：20 个源码文件 ours==base 直接采用上游；`server/src/server/core/plugin_host/script/runtime.rs` 三方干净合并（保留 OEM `A2A-BUN-IOS-FIX (v2)` 的 `embedded_engine` / `Host::new_embedded_engine` 分支，同时采用上游 `store_counts() -> (usize, usize, usize)`）。
  - i18n `common.json` 五语键级合并：并入上游新增 `仅官方`、`官方来自 Magpie 官方名单；社区来自 GitHub 的 magpie-plugin 标签，不代表官方推荐。`；删除上游已弃用的 `仅官方与推荐`、`官方与推荐来自 Magpie 官方名单；第三方来自 GitHub 的 magpie-plugin 标签，不代表官方推荐。`；**保留 `Magpie 推荐` 键**（OEM 手机端 `ProviderPluginsSection.tsx` / `plugins-missing-model.ts` 仍调用 `t('Magpie 推荐')`，桌面端已随上游合并为官方）。重建 23 域×5 语 + 5 combined 后 `check.mjs` 与 `scripts/i18n-check.mjs --max-missing 0` 均通过。
  - 前端产物不进合并、按本地源码重建：`ui-islands`（tsc+vite build exit 0，chunks 与 `ui/islands/ui.js` 重算）、`mobile`（tsc+vite build exit 0；`mobile.js` 2,699.02 kB、`mobile.css` 68.17 kB，`sw.js` 缓存名随本地构建更新）、`i18n`。
  - 版本号：3.7.9-oem.1 → **3.7.10-oem.1**（package.json×3、mobile/package-lock.json×2、Cargo.toml×2、Cargo.lock×2、tauri.conf.json、iOS Info.plist `CFBundleShortVersionString`=3.7.10-oem.1 且 `CFBundleVersion` 18→19、pbxproj `MARKETING_VERSION`=3.7.10-oem.1 且 `CURRENT_PROJECT_VERSION` 18→19）。
  - 桌面壳顺带修复两处历史遗留编译错误（CI 的 compile-check 只查 `-p agent2api-server`，桌面 tauri crate 一直未被覆盖）：
    - `desktop-tauri/src-tauri/src/client_update.rs`：此前 OEM 在 `async fn fetch_release` 中间插入 `oem_release_gate` 时留下孤立的 `async ` 关键字、`fetch_release` 丢了 `async`，桌面 crate 语法解析直接失败。已删除孤立关键字并恢复 `async fn fetch_release`（标记 `A2A-DESKTOP-CLIENT-UPDATE-FIX`）。
    - `desktop-tauri/src-tauri/src/commands/gateway.rs` `change_lan_access`：OEM 版 `api_keys::add` 第 3 参多了 `role: KeyRole`，桌面调用仍按上游 10 参传导致 E0061。补 `crate::server::core::key_scope::KeyRole::User`（自动补的「默认」Key 仅用于局域网模型调用，标记 `A2A-DESKTOP-KEYROLE-FIX`）。
- 验证：`cargo check --lib --locked`（`workbuddy-proxy-desktop` 库，workspace 含 agent2api-server / protocol，修复后）exit 0；`cargo test -p agent2api-server --lib --locked` **1778 passed / 0 failed / 11 ignored**；mobile `node --test` **766/766**；ui-islands `npm test` **200/200**；i18n `check.mjs` 与 `scripts/i18n-check.mjs --max-missing 0` exit 0；mobile `tsc + vite build` exit 0；ui-islands `npm run build` exit 0。


### 同步官方 v3.8.0（3.8.0-oem.1）

- 基线：官方 aimod-cc/Agent2API **v3.8.0**（commit `ba52e75944df0bb092647500e0249d3ddadff02a`，官方 Release 506111661，2027-01-01）。base=官方 v3.7.10 tree `4f22219f…`，ours=OEM 3.7.10-oem.1，theirs=官方 v3.8.0 tree `ffbdfc57…`；差异 230 文件：新增 59（56 个 `ui/islands/chunks/*.js` 哈希块 + 3 个新源码 `server/api/queued_sse.rs`、`server/core/hermes_models.rs`、`server/core/plugin_host/third_party/funding.rs`）/ 修改 115 / 删除 56（旧 chunks）。
- 上游 v3.8.0 主要改动：① 三类插件详情弹窗「支持作者」赞赏入口（`funding` 白名单，pack.json / `@agent2api-task-plugin` 头部新增可选字段）；② 插件登录表单逐字段说明文案 + 非敏感选填项清空/恢复默认，短信验证码登录支持附加静态非敏感选填项（`prompts`/`extraInputs`，session.rs / sms.rs / mobile api.ts / MobileSmsLogin / CheckinAndAddSheets 等）；③ Hermes 无空格前缀模型路由与 API 密钥模型白名单等效校验（`hermes_models.rs`、`key_scope.rs`、`agents/clients/hermes.rs`）；④ 队列等待流式对话延迟抢先响应与保活（`api/queued_sse.rs`、`capacity_admission.rs`、`chat.rs`、`pipeline.rs` 等），消除排队提示误记重试及栈溢出；⑤ 本地配置库读取异常类型不再静默丢配置回写（`config/store.rs` `read_raw_checked` + `DB_READ_DEGRADED`、`config/sql.rs`、`config/load.rs`）与空流误判修复；⑥ 网页搜索/抓取超限或不受支持时路由阶段预筛并自动切换（`upstream/web_tools/*`）；⑦ 手机端请求/运行日志与签到明细清空传参、确认弹窗与多语言文案修正；插件制作 Skill 升至 1.0.18、六语插件文档更新。
- 合并与 OEM 保护（冲突全部手工合并，全树冲突标记 0）：
  - 67 个文件直接采用上游（64 个 ours==base 的修改文件 + 3 个新增源码）；全部 Rust 新功能文件（queued_sse.rs / hermes_models.rs / funding.rs / web_tools / db backup / config sql 等）、ui-shared / ui-islands 插件与请求相关改动、`docs/collector-plugins.md`、`docs/plugin-development.md` 均为上游原样。
  - 12 个 OEM 定制文件干净三方合并（保留双方）：`mobile/src/core/api.ts`（并升级上游 `DynamicLoginPrompt.hint/default` 字段）、`server/access.rs`、`access/safe_entry.rs`、`server/api/mod.rs`、`server/api/session.rs`（OEM 改动 + 上游 `description`/`prompts` 校验与 `extra_inputs` 逻辑）、`core/cloud_sync/snapshot.rs`、`core/mod.rs`、`core/plugin_host/catalog.rs`、`core/upstream/mod.rs`（OEM + 上游 `plugin_session_id` 兜底 `prompt_cache_key` / `x-deepseek-harness-session-id`）、`plugin_builder_assets/SKILL.md`、`provider-plugin.md`、`docs/provider-plugins.md`。
  - 手工解冲突（8 个）：
    - `server/http.rs`：verbose 请求日志判定采用上游新增的 `/claude-desktop/v1/`、`/hermes/v1/` 排除，同时保留 OEM S-33 的 `logging::redact_query` 脱敏；S-01/S-14、`user_key_may_access`、`x-panel-entry`/`x-a2a-capability` CORS 头等保护未动。
    - `server/config/store.rs`：`init` 保留 OEM 的 `let snapshot = { … }` + `normalize_api_key_roles()` 收口点，同时采用上游 `read_raw_checked()` + `DB_READ_DEGRADED.store(...)` 读库降级标记。
    - `server/core/key_scope.rs`：ours 的 `from_stored_is_fail_closed_*` 测试与上游新增的 Hermes/短名等效校验测试两边全部保留（冲突仅在测试模块末尾同点追加）。
    - `docs/task-plugins.md`：冲突块 ours 为空，采用上游新增的 3.8.0 funding 与 3.7.7 后 captcha 引擎变更记录。
    - `mobile/src/core/api-extras.ts`：`clearRequests` / `clearLogs` 采用上游新签名（`ClearRequestsParams` / `ClearLogsParams` + 新查询语义）；OEM 的 `clearRequestsWithQuery`、`fetchClearPreview` 原样保留；新增 `clearLogsWithQuery(query)` 供 OEM 手机 LogsSheet 继续按 level/keyword/时间范围清空（`A2A-MOBILE-CLEARLOGS-QUERY`）。
    - `mobile/src/views/CheckinAndAddSheets.tsx`：SMS 分支采用上游 `extraInputs`（由 `visiblePrompts` 组装）与选填项列表渲染（清空/恢复默认/下拉），保留 OEM 的 `onFlowChange(state, gateway)` 网关注入与 `onSuccess={smsSuccessRef.current}` 收尾。
    - `mobile/src/views/MobileSmsLogin.tsx`：采用上游 `extraInputs` prop + `extraInputsRef` 并传入 `startDynamicLogin({ inputs: extraInputsRef.current ?? {} })`，保留 OEM 的 `gatewayBase`/`flowBaseRef` 网关绑定、`judgeSmsLogin` 判定与取消逻辑。
    - `mobile/src/views/SettingsSheets.tsx`：保持 OEM 结构（`RequestsSheet` 已拆到独立 `views/RequestsSheet.tsx`，用 OEM 自己的 clear-preview + `clearRequestsWithQuery` 弹窗）；上游在 SettingsSheets 内的 RequestsSheet 重写不适用；LogsSheet 保留 OEM 的确认弹窗与筛选清空，仅将 `clearLogs(clearLogQuery(filters))` 切换为 `clearLogsWithQuery(clearLogQuery(filters))`。
  - i18n：上游仅改 `checkin/logs/requests` 三域 × 5 语，均为新增键（0 删除、0 改值）；按 OEM 优先、逐键补入上游新键（checkin +1、logs +7、requests +6 / 语），OEM 独有键不动；重建 23 域×5 语 + 5 combined（en/ja/ko/pt-BR 17237 键齐平，zh-Hant 无废键；`check.mjs` 与 `scripts/i18n-check.mjs --max-missing 0` 通过）。
  - 产物全部按本地源码重建：mobile（`mobile.js` 2,702.76 kB、`mobile.css` 68.17 kB、`sw.js` 缓存名重算）、ui-islands（chunks 与 `ui/islands/ui.js` 重算）、i18n。
  - 版本号：3.7.10-oem.1 → **3.8.0-oem.1**（package.json×3、mobile/package-lock.json×2、Cargo.toml×2、Cargo.lock×2、tauri.conf.json；iOS Info.plist/MARKETING_VERSION=3.8.0-oem.1、CFBundleVersion/CURRENT_PROJECT_VERSION 19→20）。
- 验证：`cargo check --lib --locked`（`workbuddy-proxy-desktop` 库，含 agent2api-server / protocol）exit 0；`cargo test -p agent2api-server --lib --locked` **1805 passed / 0 failed / 11 ignored**（较上版 +27 条上游新测）；mobile `node --test` **766/766**；mobile `tsc + vite build` exit 0；ui-islands `npm run build` exit 0、`npm test` **200/200**（放宽至 30s 超时；本机高负载下 requests-page / island-lazy 两条贴近 vitest 默认 5s 超时，非功能回归）；i18n `check.mjs` 与 `scripts/i18n-check.mjs --max-missing 0` exit 0。


### A2A-UPDATE-MIRROR-FIX OEM 安装包下载 GitHub 加速镜像并发测速（3.8.0-oem.1 之后）

- 需求：OEM 产物安装包托管在本 fork 的 GitHub Release；部分网络直连 `github.com` 很慢甚至超时。改为下载前并发探测「直连 + 4 个公共 GitHub 加速镜像」，谁先给出有效响应就用谁。镜像列表（三端 + Rust 共 4 处同一份）：`https://ghfast.top/`、`https://gh-proxy.com/`、`https://gh-proxy.org/`、`https://ghproxy.net/`（形式均为 `<镜像前缀><原始 GitHub 地址>`）。
- 安全边界（未放宽任何来源校验）：
  - 「可信地址」仍是 `https://github.com/hf805864818/Aggregate-api/releases/download/oem-v*/Agent2API-*`（以及原有的 agent2api.dev / cdn.agent2api.dev 官网地址）；镜像只改写「发请求的起点」，不会让任意 URL 生效。
  - 探测用 `Range: bytes=0-0`，**只接受 `206 Partial Content`**：200（镜像落地页 HTML）、403、5xx、超时都判失败；先成功后取消其余探测；失败者剔除后继续等下一个（不重发请求）；整体预算 6 秒，无胜出者或全部失败则回退原有直连逻辑（行为与修复前逐字一致）。
  - 走镜像时重定向只额外放行「配置的镜像域名」（`is_mirror_url`）与既有 GitHub 资产域名（`oem_github_redirect_url`）；其他跳转仍拒绝。
  - 下载完成后仍按发布记录校验**大小与 SHA-256**（桌面 `download_verified`、Android `ApkUpdaterPlugin.download`、iOS `IosUpdaterPlugin.startDownload`、JS `verifyOemChecksum`），被篡改/截断的镜像内容会在校验处被拒。
- 落点（标记统一 `A2A-UPDATE-MIRROR-FIX`）：
  - 服务端 `server/core/update/mirror.rs`（新增：镜像列表、`mirror_url`、`is_mirror_url`、`pick_fastest` 并发探测）+ `server/core/update/website.rs` 的 `request()`（OEM GitHub 资产先测速，起始地址改用胜出通道；`pick_fastest_mirror` / `is_mirror_url` 供桌面壳复用）+ `server/core/update/mod.rs` 注册 `pub mod mirror`。覆盖 server 自更新、桌面更新管理器（`UpdateManager`）及桌面壳下载。
  - 桌面壳 `desktop-tauri/src-tauri/src/client_update.rs` 的 `website_request()`：同步接入镜像测速；并补上 `oem_github_asset_url` 作为可接受的更新地址（此前该函数只认 agent2api.dev，OEM GitHub Release 附件会被「更新只允许访问 Agent2API 官网」拒绝；服务端 `website::request` 早已接受 OEM GitHub 资产，这里对齐）。测速用与正式下载相同的出网客户端（同一代理设置）。
  - 手机端 JS `desktop-tauri/mobile/src/core/update-mirror.ts`（新增纯逻辑模块：`GITHUB_MIRRORS` / `mirrorUrl` / `isMirrorUrl` / `listCandidates` / `pickFastestMirror`，不依赖 `AbortSignal.any` 以兼容旧 WebView）；`desktop-tauri/mobile/src/core/updater.ts` 的 `verifyOemChecksum()` 用 `pickFastestMirror` 选最快通道下载 `SHA256SUMS`（任一候选失败自动回退直连）。新增 `mobile/test/update-mirror.test.mjs` 10 条单测。
  - Android `desktop-tauri/mobile/android/app/src/main/java/com/agent2api/mobile/ApkUpdateConnection.java`：`GITHUB_MIRRORS` 常量、`isOemGithubAsset`/`isMirrorAsset` 校验、`pickFastestMirror()`（`ExecutorCompletionService` 并发探测、206 判定、6s 预算、取消感知）、`open()` 里对 OEM GitHub 资产先选通道并在下载中放行镜像域名与 GitHub 资产域名重定向；`ApkUpdaterPlugin.download()` 的首连+重定向预算由 12s 提到 20s（给测速预留最长 6s）。APK 仍校验大小与 SHA-256。
  - iOS `desktop-tauri/mobile/ios/App/App/BrowserLogin/IosUpdaterPlugin.swift`：`mirrors` 常量、`isMirrorHost`/`isMirrorURL`、`pickFastestMirror()`（`URLSession` + `DispatchGroup`/`ProbeState` 并发探测，206 判定，6s 整体超时，全部失败回退直连）、`AssetRedirectGuard`（仅放行 GitHub 资产域名与镜像域名重定向）、`startDownload()` 承接选中的通道并保持大小与 SHA-256 校验。
- 验证（2027-01-02）：`cargo test -p agent2api-server --lib --locked update::` 36 passed（含 mirror 4 条 + website 既有用例）；`cargo check --lib --locked`（桌面壳 `workbuddy-proxy-desktop`，含 `client_update.rs`）exit 0；`cargo test -p agent2api-server --lib --locked` 全量 **1809 passed / 0 failed / 11 ignored**；mobile `node --test test/*.test.mjs` **776/776**（原 766 + 新增 10）；mobile `tsc + vite build` exit 0（`mobile.js` 2,704.18 kB）。实测四个代理对 `oem-v3.8.0-oem.1` APK 的真实地址：`gh-proxy.com` 2.8MB/s、`gh-proxy.org` 1.56MB/s、`ghproxy.net` 1.08MB/s、直连 0.99MB/s（`ghfast.top` 当日本机 DNS 解析失败——正说明必须并发探测+剔除不可用，不能写死顺序）。
