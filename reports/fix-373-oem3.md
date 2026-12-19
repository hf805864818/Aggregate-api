# 3.7.3-oem.3：报表合并弹窗卡死修复 + 网关网页面板手机端开关 + 插件商城"已安装"板块 + 别名映射按平台前缀

## 1) 报表页「模型合并管理」弹窗卡死（只能点下拉，其他点击/关闭全无反应）
- 根因：`MergeSheet` 挂在 `DistSection` 内部 JSX 里，`BottomSheet` 走 `createPortal(document.body)`；外层 `ReportSheet` 每次 summary/profile 刷新重渲染时，`DistSection` 的局部状态（`mergeOpen`）与 portal 节点一起被重挂/丢失事件。遮罩 `onClick` 又没判 `e.target === e.currentTarget`，嵌套里冒泡会误触发/吞掉；`BottomSheet` 也没注册返回键。
- 修复：
  - `ReportSheet.tsx`：`MergeSheet` 改由 `ReportSheet` 顶层持有（`mergeDialog` 状态＋`modelRulesTop`/`providerRulesTop` 受控），`DistSection` 只通过 `onManageMerge(kind)` 打开，不再在卡片内部渲染 portal；`onManageMerge` 按当前「模型 / 提供商」tab 打开对应合并管理。
  - `ui/components.tsx::BottomSheet`：① `useEffect` 向 `pushBackHandler` 注册返回键关闭（嵌套抽屉先于外层 `closeSheet` 执行）；② 遮罩 `onClick` 加 `e.target !== e.currentTarget` 保护，避免面板内冒泡误关外层。
- 任何渲染异常兜底：`main.tsx` 新增 `RuntimeErrorBoundary`（显示错误信息 + 重新加载按钮）与 `window.error`/`unhandledrejection` 日志；并补旧 Android WebView 缺失 API 的 polyfill（`structuredClone`、`crypto.randomUUID`、`Array.prototype.toSorted/toReversed/findLast`、`String.prototype.replaceAll`、`Promise.withResolvers`）。

## 2) 设置 → 网关 → 「同时开放网页管理面板」手机端可直接切换
- 服务端：`config/accessors.rs` 新增 `lan_panel_enabled()` / `lan_panel_setting()`（`Option<bool>`，`None` = 未设置 → 默认开启保持桌面/headless 原行为）/ `set_lan_panel_enabled(bool)`；`lan_access_enabled()` / `set_lan_access_enabled(bool)`；`ServerState::ui_hosted()` 纳入 `lanPanel`（显式 `false` 才关闭），新增 `ui_static_available()`；`http.rs` fallback 在 `lanPanel == Some(false)` 时退回 404（仅 API）；`api/system_info.rs` 新增 `POST /api/gateway/lan-panel`（写闸门复用 `plugin_write_denied`）与 `deployment.lanPanel` / `deployment.lanAccess` / `staticAvailable` 字段；`http.rs` 注册该路由。
- 手机端：`core/api-gateway.ts::setGatewayLanPanel(panel)`；`views/GatewaySection.tsx` 「同时开放网页管理面板」由只读改为可切换按钮（显示「已开启/已关闭 · 手机端可直接切换」，失败显示原因）；`core/system-info.ts` 类型加 `lanPanel` / `lanAccess`。`允许其他设备访问网关` 仍为只读（监听地址由进程启动参数决定，运行期无切换路径，服务端 `state.host` 只读）。
- 注：真正使手机端网页可访问的是「本机网关」启动时传了 ui 目录（iOS/Android `LocalGateway.start({ui})` / WebView assets），`lanPanel` 开关控制静态托管是否生效。

## 3) 插件商城新增「已安装」板块
- `core/provider-plugin-filter.ts`：`ProviderSourceFilter` 新增 `'installed'`；`matchesProviderSourceFilter` 对 `installed` 判定 `item.installed === true`（横跨官方/社区/Magpie/自定义的状态筛选，不计入来源桶恒等式）；`countProviderSources` 增加 `installed` 计数。
- `views/ProviderPluginsSection.tsx`：分段第 2 格「已安装 N」；`visibleItems` 在 `installed` 下按「可更新优先 → 已启用 → 名称」排序；`filterEmptyCopy('installed')` 文案。
- 单测 `test/provider-plugin-filter.test.mjs`：新增 installed 筛选用例（21/21）。

## 4) 模型 → 映射：按平台（provider）设定带前缀的别名
- `views/ForwardingSheets.tsx::ModelMappingSheet`：新增「平台」选择（`providerFilter` + `PickerSheet`，选项来自 `models` 的 provider 去重）；选择平台后：
  - 目标模型候选（`modelOptions`）仅列该平台下的模型；
  - 别名自动写成 `<provider>/<alias>`（已带前缀不重复），并作为 `provider` 传给 `saveModelMapping`（后端按 `(alias,target,provider)` 存储，限定该平台）；
  - 表单显示「实际别名」预览；切换平台时若已选目标模型不属于该平台会清空目标；
  - 映射搜索也匹配 provider；
  - 添加成功 toast 带实际别名与平台。
- 说明：也支持不选平台（全部平台）按原方式输入完整别名；已存在的带前缀映射（后端返回 `mappings` 中的别名）现可正常搜索与显示。若「已映射但没显示」：`/api/models/manage` 的 `mappings` 来自 `rules.mappings`，`aliases` 由 `push_managed_model` 按 `provider` 归属匹配生成 —— 若映射的 `provider` 拼错/平台未在清单中会落入「未挂载映射」区（`dangling`），列表 `filteredMappings` 只显示 `dangling !== true` 的条目。本次不改此判定（行为与桌面一致）。

## 版本与验证
- 版本：3.7.3-oem.2 → **3.7.3-oem.3**（10 处版本文件含 Cargo.lock）。
- 本地：`cargo check -p agent2api-server --tests` 通过；移动端 `tsc --noEmit` 通过、单测 698/698（含新增 installed 用例）；i18n + vite 产物重建。
- 待 CI：compile-check / rust-tests / frontend-artifacts / i18n-check / ios-native 两腿 / android-build / release。
