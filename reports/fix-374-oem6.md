# 3.7.4-oem.6：手机端插件登录自动切换/提示优化 + 模型页一键刷新目录

## 1) #3 插件登录方式（内嵌引擎）自动切换优化
- `mobile/src/core/login-browser-hint.ts`：
  - `pickDefaultLoginMethodIndex` 在内嵌引擎上优先选择「带输入项（粘贴 Cookie / 令牌 / API Key）」的手机可用方式（例如 KukuAI 默认选中「粘贴 Cookie」而不是「库库网页登录」）；仍跳过 `browserMode=plugin` / `desktopOnly` / `unavailableReason`。
  - 新增 `desktopBrowserAutoSwitchHint(t, name)`，用于自动切换时告知用户原因。
- `mobile/src/views/CheckinAndAddSheets.tsx`：`embeddedEngine` 生效后若当前方式是电脑浏览器类，自动切到可用方式并 toast 提示「此方式需要电脑上的 Chrome / Edge，已自动切换到「…」」；被拦截点击仍旧红字提示。
- 单测 `plugins-missing-model.test.mjs` 补充 prompts 偏好与自动切换文案断言（5/5 通过）。

## 2) #4 模型页一键刷新模型目录
- `mobile/src/views/ModelsView.tsx`：右上角刷新图标由「打开获取模型抽屉（两步）」改为**一键调用 `refreshModelsCatalog({})`** 拉取全部内置提供商目录，toast 成功/失败数并刷新页面；忙碌态禁用按钮。
- `i18n-src`（en/ja/ko/pt-BR）：新增「一键刷新全部模型目录」「获取模型目录失败」两条，`i18n-check --max-missing 0`、`check.mjs` 均通过。

## 3) 版本与验证
- 版本号 11 处 → `3.7.4-oem.6`；重建 `ui/m/mobile.js`、`ui/sw.js`、i18n 产物。
- 移动端 tsc EXIT=0、vite 构建成功、单测 704/704。
- 不做：#1 手机端对 `browserMode=plugin` 插件自动调手机浏览器登录并回调（需插件侧改 external+提供 authUrl，或原生 WKWebView Cookie 桥，见未解决清单）；#2 OEM 独立更新 feed 仍待定。
