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
