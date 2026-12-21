# 3.7.4-oem.5：修复手机内嵌 QuickJS 引擎动态 import 丢模块目录（插件一键登录报 lib 路径不存在）

## 问题
- 手机端内嵌 QuickJS 引擎运行脚本插件（蚂蚁数科 MaaS、KukuAI 等）执行 `await import("./lib/maas-browser.mjs")` 时，报
  `read "/var/mobile/.../script-plugins/lib/maas-browser.mjs" failed: No such file or directory`。
- 根因：`qjs_user_rewrite.js` 把 `await import(X)` 改写成全局 `__a2a_import_sync(X)`（为了同步加载），
  但全局函数调 `userImportSync(spec, "")`，fromDir 写死空串，Rust `user_load` 回落到 `allowed.first()`（`script-plugins` 根），
  丢了模块自身目录（应为 `script-plugins/<包>/lib/...`）。所有用相对路径动态 import 的脚本插件都受影响。

## 修复
- `server/src/server/core/plugin_host/script/host/qjs_prelude.js`：新增 `globalThis.__a2a_make_import_sync(here)`，返回绑定模块目录的同步 import 函数（node:* / 内置模块 / 相对路径都按 here 解析）；全局 `__a2a_import_sync` 保持原样。
- `server/src/server/core/plugin_host/script/host/qjs_user_rewrite.js`：模块 wrapper 头部增加
  `var __a2a_import_sync = globalThis.__a2a_make_import_sync ? globalThis.__a2a_make_import_sync(__here) : globalThis.__a2a_import_sync;`
  使 `await import("./lib/...")` 用当前模块目录解析。
- 验证：`node --check qjs_prelude.js qjs_user_rewrite.js` 通过；rewrite 测试确认输出含 `__a2a_make_import_sync(__here)`；
  `cargo test -p agent2api-server --lib host_qjs` 5/5 passed；`i18n-check --max-missing 0` 0；`check.mjs` 通过。
- 说明：MaaS/KukuAI 的「一键浏览器登录」在手机上仍属 `browserMode=plugin`（插件自启电脑 Chrome+CDP），修好 import 后
  仍会正确进入「改用粘贴 Cookie / API Key」的兜底提示；本修复只消除路径不存在报错，不把电脑插件改成手机浏览器 OAuth。
- 版本号 11 处（含根 package-lock）→ `3.7.4-oem.5`，重建 mobile.js/sw.js 嵌入新版本。
