# 3.7.4-oem.7：Magpie 插件卸载修复 + 内嵌引擎插件事务上下文修复 + 请求日志速度显示

## 1) Magpie 栏目已装插件无法卸载（「卸载失败：脚本插件不存在」）
- 根因：`mobile/src/core/provider-plugins.ts` 的 `mergeScriptPlugins` 把命中已装包的 Magpie 推荐条目整条替换时沿用了推荐条目的 `id = magpie:<安装源>`，而 `/api/plugins/scripts/change`（启停/卸载/单提供商）与 `scripts.updates[].id` 都要求 `package.id`（如 `magpie-npm-...`）。服务端找不到包 → 「脚本插件不存在」。
- 修复：已装匹配时以 `pack.item.id` 作为条目 id（与桌面端一致）；新增单测 `oem-magpie-installed-id.test.mjs`。

## 2) 手机号验证码登录报「Plugin network access requires a provider context」
- 根因：`host/qjs_prelude.js` 的 `AsyncLocalStorage` 是同步 finally 弹栈的简化实现，内嵌 QuickJS 没有 Node 原生 async hooks——`await` 之后的异步续体里 `scope.getStore()` 为 undefined，导致插件 `fetch` 抛「Plugin network access requires a provider context」（Today 等手机号验证码登录在 authorize 里发码时踩到）。
- 修复：`AsyncLocalStorage.run` 在返回 thenable 时保留 store 直到 Promise 落定（按 token 移除），`getStore` 读栈顶 token；同步调用仍立即出栈。

## 3) 请求日志列表不显示「速度 / 方式」
- 根因：手机列表卡片只显示协议 + 流式/非流式 + 耗时/Token，没有速度（桌面端「速度/方式」列有 tok/s）。详情页 KPI 也有 speedText 但只对非流式判断。
- 修复：列表卡片在耗时/Token 后补速度（流式且成功才显示，`measureRequestSpeed(row).text`：exact/estimated tok/s），非流式/在途/失败不显示；与桌面 `request-cells.tsx` 的 speed 列口径一致。

## 验证
- 移动端 tsc EXIT=0、单测（新增 + 原有）通过、构建重建 mobile.js/sw.js。
