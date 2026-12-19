# 手机端插件能力对齐（mobile plugin parity）

范围：只改 `desktop-tauri/mobile/src/**` 与新增 `desktop-tauri/mobile/test/plugins-missing-model.test.mjs`；未改 `ui-shared/**`、server Rust、qjs_prelude；未跑 vite build / i18n build；未 commit/tag/push。

## 一、本次改动

### 1. 设置页「插件商店 → 已装 N · 可更新 M」计数并集
- 新增 `src/core/plugin-counts.ts`：`mergePluginStoreCounts(legacy, provider)`，按 `id` 求并集，同一 id 两边同时出现不重复计数；`installed = legacy.installed || provider.installed`，`updatable = legacy.updateAvailable || provider.updateAvailable`。
- 修改 `src/views/PluginStoreSection.tsx`：
  - `load()` 并行调用 `fetchPluginCatalog(signal)` 与 `fetchProviderCatalogSnapshot(signal)`，两发各自独立 `catch`；
  - 任一成功即清除错误并用并集计数；两份都失败才 `setError(describePluginStoreError(...))`（保留原 `not-found → 当前网关版本还没有插件商店接口` 文案）；
  - 保留挂载、从 `plugin-store` sheet 返回、`revision` 变化三种重载时机；loading / 空目录文案沿用原逻辑（总条目数为 0 时区分加载中与目录为空）。

### 2. iOS 内嵌引擎下「需要电脑本机浏览器」的插件登录方式降级
- 判定依据（服务端字段）：`GET /api/session/login/methods` 的 `LoginMethodMetadata`（`api/session.rs`）+ 脚本宿主 `host/login.mjs::methods()` 输出 `browserMode`（`choice | external | plugin | none`）、`desktopOnly`、`embeddedOnly`、`type`（`oauth | api | sms | desktop`，脚本侧只发 oauth/api）。
  - `browserMode === 'plugin'`：插件在网关机器上自行 `spawn` 浏览器 + 回环 CDP（`login-policy.mjs::authorizationPolicy` 在 `authorization.opened === true` 时也落 `plugin`；wps-lingxi / intern-inkstone / mclaw 直接标 `plugin`）。`external` / `choice` 只是把授权 URL 交给系统浏览器打开，手机端可正常使用，不降级。
  - `desktopOnly === true`：服务端只允许桌面端内嵌窗口发起（`session.rs` 校验 `desktop_only && !embedded_only` 无效，运行时 `method.desktop_only && mode !== 'embedded'` 直接拒绝）。
  - `type/kind === 'browser'` 兜底。
- 内嵌引擎判断：新增 `src/core/login-browser-hint.ts`（纯逻辑），`AddAccountSheet` 打开插件登录页签时调用 `fetchBunRuntime()`（`GET /api/plugins/scripts/runtime`，`quiet: true`），用 `isEmbeddedScriptEngine(runtime)`（`engine === 'qjs'`，与 `ProviderPluginsSection` 同口径）判定；请求失败按非内嵌处理，不影响 Android / 桌面。
- 修改 `src/core/api.ts`：`DynamicLoginMethod.browserMode` 联合类型补 `'choice' | 'plugin'`。
- 修改 `src/views/CheckinAndAddSheets.tsx`（`AddAccountSheet`）：
  - 登录方式加载后默认选中 `pickDefaultLoginMethodIndex(list, embedded)`：内嵌引擎下跳过需要电脑浏览器 / 不可用的方式，选下一个可用项（网页令牌 / API Key）；运行时稍晚返回时同样自动纠正当前选中；
  - 方式按钮上对需要电脑浏览器的方式加 `⚠` 标记，并在按钮下方、当前方式卡片内显示提示：`此方式需要电脑上的 Chrome / Edge；手机请改用「网页令牌」或「API Key」登录`（`t()` 包裹）；
  - 仍被点击时 `handleStartOAuth` / `handleDirectSubmit` 开头拦截，弹 danger toast 显示同一提示，不发起请求；
  - `startDynamicLogin` / `waitDynamicLogin` 的错误统一走 `formatLoginError`。
- 错误文案兜底：`src/core/login-browser-hint.ts::formatLoginError` 命中 `未找到 Chrome`、`Chrome 或 Edge`、`GOGOQINGXIANG_BROWSER`、`spawn ... not supported`、`ENOENT` + `chrome/edge` 时，在原文后追加 `（手机端无法启动电脑浏览器：请改用该插件的「网页令牌」或「API Key」登录方式）`（幂等，已追加不重复）。已接入：
  - `CheckinAndAddSheets.tsx`：发起登录 toast、`waitDynamicLogin` 的 `res.error`；
  - `MobileInteractionPanel.tsx`：步骤提交 / 回调提交错误、回调 retryable hint；
  - `MobileSmsLogin.tsx`：`errorText` 统一出口；
  - `MobileManagedLogin.tsx`：验证码提交与回调提交错误。

### 3. 手机端「补全缺失插件」功能
- 新增 `src/core/plugins-missing-model.ts`：对齐桌面 `ui-shared/plugins-batch-items.ts::pluginBatchItems` / `missingPluginItems` 的移植版纯逻辑（桌面模块运行期依赖 `.tsx` 的 `plugins-script-catalog.tsx` / `plugins-store.tsx`，不适合手机打包与 node:test，因此移植而非直接 import）。保留同一判定：
  - 已装 packs / 目录 catalog（排除 scheduled_task、local_collector；需 `version` + `wasm32-unknown-unknown` 资产 + 非 error）/ 脚本 packages + recommendations（`kind` provider 且 `providerVerified` 或带 providers，按 source/repository/publisher 匹配已装）；
  - `missingPluginItems`：① `scripts.identities` 精确身份映射（已装则生成 `bindable` 候选，目录匹配则 required，仅 record.source 则合成 required）；② 按 provider id 匹配未安装 pack/script 推荐 + `entryPresent === false` 文件缺失修复；③ 旧版无 identities 时按 `-plugin` 冲突后缀列同源候选；
  - 产出 `{ required, bindable, unresolved }`，并导出 `missingAccountsTotal`。
- 新增 `src/core/plugins-missing.ts`：数据层
  - `fetchMissingPluginsPayload`：并行读 `GET /api/plugins?scope=installed&icons=url` 与 `GET /api/plugins?scope=store&icons=url`；`mergeMissingPluginsPayload` 以 installed 为权威、store 补 `catalog` / `communityWasmCatalog` / `customSources` / `scripts.recommendations`；store 失败仍可用 installed（容错），installed 失败才抛错；
  - `installMissingPluginItem`：pack → `POST /api/plugins/install-from-release` + `waitForProviderOperation`；script → `installScriptPluginSource`（在 `provider-plugins.ts` 新抽出的底层函数，`installScriptPlugin` 复用同一路径）+ `waitForScriptOperation`；超时 / 未确认不算成功；
  - `bindScriptAlias`：真实后端接口 `POST /api/plugins/scripts/change` `{ id: packageId, action: 'bind_alias', original, alias }`，随后 `waitForScriptOperation`（与桌面 `plugins-dialogs.tsx` 同源）。
- 新增 `src/views/PluginsMissingSheet.tsx`：全屏覆盖层（`createPortal` + `CommonScaffold`，风格同 `PluginsSourcesSheet`），支持 `open`/`onClose`/`onBack`/`focusProvider`/`onChanged`、`pushBackHandler` 返回栈：
  - 标题「补全缺失的插件」，说明「安装并成功加载后，现有账号和原有计划会自动恢复。」；
  - `unresolved` 警告条：`以下提供商暂未找到对应的可安装插件：{names}`；
  - `bindable` 区：说明 + 每条候选「关联恢复」按钮（并发忙态、错误红条）；
  - `required` 列表：勾选框（默认勾选全部 `installable && !active`，全选 / 取消全选，保留已选并自动加入新出现的可安装项）、图标 / 名称 / 版本 / 来源 / `{count} 个账号等待插件恢复` / 原因 / `正在处理…` / `暂不可安装` / 每项安装状态与错误摘要；
  - 底部主按钮「安装所选（N）」：顺序安装，单项失败不中断其它项，完成后重拉列表、`onChanged`、`store.refresh(true)`、toast「安装完成：成功 {ok} 个，失败 {failed} 个」/「已安装 {ok} 个插件」；
  - 空态「没有缺失的插件」。
- 入口接入：
  1. `AccountsHiddenSheet.tsx`：新增 `onOpenMissing(providerId)` prop，非模板替换项的「去安装」改为回调打开补全层（未提供时回退原 `onOpenPlugins`）；`AccountsView.tsx` 渲染 `PluginsMissingSheet`，带 `focusProvider`，`onChanged` 刷新 `loadAccounts` / `refreshHidden` / `store.refresh(true)`。
  2. `ProviderPluginsSection.tsx`：加载目录时并行读缺失 payload，列表顶部在存在缺失账号时显示提示条 + 「补全缺失插件（N 个账号）」按钮，点击打开同一 sheet；`onChanged` 静默重拉目录与缺失数据。
  3. 设置页 `PluginStoreSection` 入口未加（可选，未做）。

### 4. 任务 4（部分完成）
- 已完成：`ProviderPluginsSection.tsx` 列表顶部新增「全部更新（N）」按钮（仅存在 `installed && updateAvailable` 时显示），顺序调用 `updateProviderPlugin` / `installScriptPlugin` + 等待操作结局，单项失败继续，结束后 toast 成功 / 失败个数并重拉目录、`store.refresh(true)`；受 `writeProps` 写权限引导约束。
- 未做：`GET /api/plugins/startup` 启动失败诊断列表（手机端已有 `AccountsHiddenSheet` 的启动态刷新与 `fetchPluginStartup`；独立诊断面板未接，见下）。

## 二、后端字段核对结论
- 本仓库 `server/api/plugins_list.rs::build_installed_list`（`scope=installed`）已返回：`packs`、`updates`、`operations`、`accountCounts`、`hiddenAccounts`、`scripts`（`snapshot_installed` 含 `packages`、`operation`、`identities`、`updates`、`runtime`、`catalog`）；`scope=store` 返回 `catalog`、`communityWasmCatalog`、`customSources`、`scripts`（`snapshot_store` 含 `recommendations`/`recommended`/`catalog`）。因此本次无需后端补 `scripts.identities` 等字段；前端仍按缺失容错（缺字段回落空数组 / 空对象）。
- 后端已有别名绑定接口：`POST /api/plugins/scripts/change`，`action: 'bind_alias'`，body `{ id, action, original, alias }`，返回 `{ operation }`（`api/plugins.rs:152`、`script/operations.rs:266`）。
- 图标：`rewrite_payload_icons` 只重写 packs/catalog/community/custom，不重写 scripts 图标；手机端与现有 `ProviderPluginsSection` 一样直接使用返回的 `icon` 字段。

## 三、对照桌面端仍遗漏
1. **插件诊断 / 启动失败面板**（`ui-shared/plugin-startup.ts` / `plugins-startup-summary.tsx` / `plugins-diagnostics`）：手机端未接独立诊断页；`AccountsHiddenSheet` 已有 5 秒轮询 `fetchPluginStartup` 的启动态展示，`PluginsMissingSheet` 覆盖未安装缺失，但加载失败 / 冲突诊断未单列（时间原因）。
2. **设置页 `PluginStoreSection` 附近的补全入口**：可选未加；目前入口在「插件商店 → 提供商插件」顶部与「未显示账号」抽屉。
3. **补全流程的脚本信任确认弹窗**（桌面 `ScriptTrustConfirmDialog`）：手机端直接 `trusted: true` 提交（与手机端现有 `installScriptPlugin` 脚本安装口径一致），未做单独二次确认。
4. **缺失脚本安装后的就绪校验提示**（桌面安装 required 后检查 `startup.phase !== 'ready'` / 仍隐藏则给 warning）：手机端安装完成后只重拉列表并 toast 成功 / 失败数，未逐项给出「已安装但未就绪」warning 文案。
5. **未安装条目按通道/平台细分的更新与 repairing 状态**：`pluginBatchItems` 已保留桌面判定字段（`updatable` / `enableable`），但手机端 sheet 只做安装，未提供批量卸载 / 启停 / 更新入口（桌面 `PluginBatchDialog` 的其它动作）。
6. **桌面端 `ui-shared/plugins-script-display.ts` 的推荐描述等展示细节**：手机端只移植缺失判定所需函数（来源标签、名称、reinstall 来源、不可用原因），未移植完整描述与图标缓存规则。

## 四、验证
- 新增 `desktop-tauri/mobile/test/plugins-missing-model.test.mjs`：覆盖计数并集、桌面浏览器登录判定 / 默认选择 / 错误兜底幂等、缺失插件 required（pack + script recommendation）/ identities bindable / unresolved / 账号总数。
- `tsc --noEmit`：通过（0 错误）。
- `node --test test/*.test.mjs`：681 tests，681 pass，0 fail（含新增 3 个用例）。
