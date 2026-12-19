# 3.7.3-oem.4：模型测试/指纹 Key 修复 + 手机端网页管理面板（ui 目录回落）

## 1) 模型测试 / 指纹检测「Key 已失效」修复
- 根因：`/api/models/test`（在线测试、指纹探针共用）服务端 `model_access::authenticate_call` 只认网关 API Key（`x-api-key` / `Authorization: Bearer <Key>`），不认管理面板会话。手机端 `models-test-sheet.tsx` 未选 Key 时 `options.apiKey=undefined`，`client.ts::buildHeaders` 把面板 access token 放进 `Authorization` → 服务端把这个 token 当 Key 校验 → `invalid_api_key` → 误报「所选 API Key 已失效」；`models-fingerprint.tsx` 甚至没传 apiKey。
- 手机端：
  - `core/model-test-key.ts`（新增）：记住所选 Key 的 id（仅 id，不存明文，按 serverIdentity 分域）；`pickDefaultTestKeyId`：记住的 → 第一把 role=admin 的普通 Key → 第一把。
  - `views/models-test-sheet.tsx`：`testableKeys` 加载后自动选中记住/默认的管理员 Key；`handleRun` 在无 `selectedKey` 时给出提示并 return（发 400 前拦截）；Key 选择改为 `rememberTestKeyId` 记住；选项去掉会走面板 token 的「跟随登录 Key」。
  - `views/models-fingerprint.tsx`：新增「API Key」PickerTrigger + PickerSheet，加载 `/api/model-access/keys`，自动选择/记住；两处 `testModelOnline` 带 `apiKey`；无可用 Key 时 `handleRun` 提示并 return。
  - `core/client.ts`：`isModelTestPath()` —— 对 `/api/models/test` 在没有网关 Key（无 x-api-key）时不发送面板 `Authorization`/`x-panel-token`；`invalid_api_key` 在 init.apiKey 未指定时不再调用 `onAuthLost('key')`（只有非模型测试路径才升门禁）；新增 `model_test_key_required` 透传。
- 服务端 `api/model_access.rs::authenticate`：先用 `access::session_valid` 判断 Authorization Bearer 是否为面板会话 → 返回 401 + code `model_test_key_required` + 可读文案（引导在选择管理员 API Key）。
- 新增单测 `mobile/test/model-test-key.test.mjs`（全量 704/704）。

## 2) 手机端「同时开放网页管理面板」现在真的能打开了
- 根因：`core/local-gateway.ts` 的 `START_ARGS = { home:'', ui:'', port:3065 }` —— ui 空串 → 原生 `GatewayRuntime.start(home, ui, port)` / `agent2api_start(home, ui, port)` 判 `ui=None` → 网关 `state.ui_dir=None` → `static_files::serve` fallback 404「Not found: GET /」。
- 修复（原生层自动回落 App 自带 web 目录）：
  - Android `GatewayForegroundService.kt`：新增 `companion object.defaultUiDir(context)` + `copyAssets(context, "public", filesDir/ui)`（APK 的 `assets/public` 由 cap sync 放入 = Capacitor webDir `android-www`；`filesDir/ui/index.html` 存在则复用）；`readParams` / `loadParams` 的 ui 为空时回落 `defaultUiDir(this)`；`LocalGatewayPlugin.start` 的 `ui` 为空时回落 `GatewayForegroundService.defaultUiDir(context)`。
  - iOS `LocalGatewayPlugin.swift`：`defaultUiDir()` = `Bundle.main.resourceURL/public`（Capacitor webDir 在 App bundle 里），`start` 的 `ui` 空串时回落它。
  - 配合 `3.7.3-oem.3` 的 `lanPanel` 开关：设置→网关→「同时开放网页管理面板」开启后，手机浏览器打开 `http://127.0.0.1:3065/` 看到 App 内置移动端界面（android-www/public）。`lanPanel=false` 时仍 404（只跑 API）。
  - 说明：`allowed other devices`（0.0.0.0 监听）仍为只读——本机浏览器访问无需它。

## 3) 版本与验证
- 版本 10 处 `3.7.3-oem.4`。
- 本地：`tsc --noEmit` 通过、`vite build` 通过、单测 704/704；`cargo check -p agent2api-server --tests` 通过（EXIT=0）。
