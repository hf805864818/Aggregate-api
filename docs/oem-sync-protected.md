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

## 同步操作清单（每次上游合并后过一遍）

1. `grep -rn "A2A-KEYBOARD-ZOOM-FIX" desktop-tauri/` —— 上表 #1/#2 的标记齐全；
2. `grep -n "maximum-scale" desktop-tauri/ui/m.html desktop-tauri/mobile/apk.html` —— 两个文件各命中一行，且含 `maximum-scale=1, user-scalable=no`；
3. `capacitor.config.ts` 的 `plugins.Keyboard.resize` 仍为 `'body'`；
4. `grep -rn "A2A-KEYBOARD-OVERLAP-FIX" desktop-tauri/mobile/` —— 上表 #4 两处标记齐全（store.ts 键盘高度状态机 + flclash-controls.css 面板抬升规则）；
5. `grep -n "warm_catalog_on_boot" desktop-tauri/src-tauri/server/src/server/core/plugin_host/bootstrap.rs desktop-tauri/src-tauri/server/src/server/core/plugin_host/script/mod.rs` —— 上表 #5 的调用与实现齐全；
6. 真机回归：iPhone 上任一输入框聚焦 → 页面不放大、底部导航不消失（或隐藏后随键盘收起恢复）→ 输入框未被键盘遮挡；再开「添加账号」抽屉聚焦输入框 → 抽屉整体抬到键盘上方、「登录并添加」可点、最后几个输入框可见可输入（#4）。
7. 真机回归（#5）：iPhone 本机网关冷启动后打开「插件 → Magpie」分段 → 条数应在约 1 分钟内出现（≈554 − 已装）；若为空，空态应显示「正在拉取 Magpie 目录…」或「拉取失败，点重试」，点重试后可恢复。

## 关联改动面（非保护项，仅备忘）

- 键盘显隐状态机：`desktop-tauri/mobile/src/core/store.ts`（`keyboardWillShow/DidShow/WillHide/DidHide` 窗口事件 + `visualViewport` 高度兜底，`keyboard-open` / `dock-prehide` 两个根类）。
- 底栏与键盘态样式：`desktop-tauri/mobile/src/ui/flclash.css`（`.keyboard-open .fc-dock-wrap { display:none }`、`.fc-dock-wrap` 的 `bottom: calc(var(--fc-safe-bottom) + 12px)`）。
- 这些文件上游也在改（见 `UPSTREAM-MAP.md` S2 移动端清单），同步按普通三方合并即可；只有上表三处是「ours 必赢」。
