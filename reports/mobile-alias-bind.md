# 手机端「补全缺失插件」— 任意旧 provider id 关联恢复

日期：2026-12-19　范围：仅 `desktop-tauri/mobile/**` + 本报告；未 commit/push/tag，未跑 vite/i18n build。

## 一、改动文件

| 文件 | 改动 |
|---|---|
| `desktop-tauri/mobile/src/core/plugins-missing.ts` | 新增 `bindProviderAlias(from, to, signal?, packageId?)` 与 `ProviderAliasResult`；`bindScriptAlias` 保持原样。 |
| `desktop-tauri/mobile/src/core/plugins-missing-model.ts` | 新增纯函数 `aliasTargetOptions(rows)`、`unresolvedProviderSummary(input)` 及类型 `AliasTargetOption`、`UnresolvedProviderSummary`。 |
| `desktop-tauri/mobile/src/views/PluginsMissingSheet.tsx` | unresolved 警告区下方为每个 unresolved 项渲染「{label}（{count} 个账号）」行 + 「关联到已安装插件…」选择器 + 「关联恢复」按钮；bindable 的 `runBind` 增加 provider-alias 回退；新增 `aliasErrorText` 错误文案。**导出签名与 props 未变**（`PluginsMissingSheet({open,onClose,onBack?,focusProvider?,onChanged?})`）。 |
| `desktop-tauri/mobile/test/plugins-missing-model.test.mjs` | 新增 2 条单测（alias 候选过滤 / unresolved 提取）。 |

未触碰 `views/ProviderPluginsSection.tsx`、`views/PluginStoreSection.tsx`、`core/provider-plugins.ts`、`src-tauri/**`。

## 二、接口字段（读自 Rust 源码确认）

`desktop-tauri/src-tauri/server/src/server/api/plugins.rs::bind_provider_alias`（路由 `POST /api/plugins/provider-alias`，受 `write_denied` / `plugin_write_gate` 写闸门约束）：

- 请求体：`{ "from": "<旧/未知 provider id>", "to": "<已安装插件声明的 provider id>", "packageId"?: "<插件包 id>" }`
  - 兼容键：`from` ← `alias`/`source`；`to` ← `provider`/`target`；`packageId` ← `package_id`。
  - 校验：`from`/`to` 非空且不相等；`to` 不得带 `custom_providers::ID_PREFIX`（`custom-`）；`to` 必须来自已安装脚本包（`installed_provider_packages()`：`provider_aliases` 值 ∪ `providers`，含停用包）或 `PackSupportState::Supported` 的 wasm 包；给出 `packageId` 时必须来自该包。
  - `from == to`、缺字段、目标不属于已安装插件、`from` 下无账号、目标下已有同 `id` 或同业务身份账号 → HTTP 400，不改任何账号。
- 成功响应（`ok_json` 信封，`apiCall` 已拆 `{success,data}`）：`{ from, to, provider, moved, accounts: string[], updatedAt, targetKind: "script"|"wasm" }`。
- `bindProviderAlias` 对响应做容错归一化：`moved` 非数字时回落 `accounts.length`，`provider` 缺省回落 `to`。
- 写权限：与其它插件写接口同闸门；`role=user` 只读 Key / 匿名 → 403，`apiCall` 抛带服务端原文的 `ApiError`，界面经 `describePluginStoreError` 归族展示（401/403/能力令牌显示对应指引，400 业务拒绝保留服务端原文「关联失败：<detail>」）。

## 三、两种别名路径的决策

| 情形 | 走哪个接口 | 原因 |
|---|---|---|
| `unresolved`（`missingPluginItems(...).unresolved`，隐藏账号 `not_installed` 且目录中无可安装插件/身份映射，如 `phanthycode-plugin`） | `POST /api/plugins/provider-alias` `{ from: unresolved.id, to: <选中的 provider id>, packageId: <声明该 provider 的已安装插件 id> }` | 用户显式指定目标已安装插件；`bind_alias` 只接受脚本包且别名必须是 `original`/`original-plugin`/`original-plugin-<hash>` 同源派生名，`phanthycode-plugin → phanthy` 会被拒（报告 §2.1）。 |
| `bindable`（`scripts.identities` 精确映射 / 旧快照冲突派生名产生的脚本包别名） | 先 `POST /api/plugins/scripts/change` `{ id: packageId, action: 'bind_alias', original, alias: hiddenProviderId }`（现有行为不变）；仅当它抛非中止错误时回退 `POST /api/plugins/provider-alias` `{ from: hiddenProviderId, to: candidate.current, packageId }` | `bind_alias` 会写入身份注册表（重装/升级后别名仍保留），语义是「同源冲突别名」，应优先；`provider-alias` 只改账号行上的 provider、不改注册表，作为兜底（目标 `candidate.current` 是已装脚本包声明的 provider，且 `hiddenProviderId !== current`，语义一致）。中止（AbortError）不触发回退。 |

候选列表：`aliasTargetOptions(rows)` 只取 `installed === true && providers.length > 0` 的行，逐 provider id 展开，按 id 去重（保留首个声明它的包），排除 `custom-` 前缀（后端明确拒绝）；`label = "<插件名> · <provider id>"`，`value = provider id`，附带 `packageId` 作请求的 `packageId`。只列已安装行（未安装的 catalog/推荐项不进候选）。

`unresolved` 行成功后：toast `已恢复 {count} 个账号`（`moved > 0 ? moved : accounts.length || item.count`），清除该行选择，`await load(undefined, true)` 刷新 installed+store payload（隐藏账号随之刷新），调用 `onChangedRef.current?.()` 与 `store.refresh(true)`。失败写入 `actionError`（`aliasErrorText`）。`focusProvider` 过滤只作用于展示的 unresolved 列表，候选仍取自全部已装插件行。

## 四、测试与校验

命令（WSL + node v24.22.3）：

```
wsl -e bash -c 'export PATH=/opt/node-v24.22.3-linux-x64/bin:/usr/bin:/bin:$PATH; cd /mnt/c/Users/Administrator/Documents/deepseek-harness/default-workspace/_rel372c/Aggregate-api-main/desktop-tauri/mobile && node node_modules/typescript/bin/tsc --noEmit && node --test test/*.test.mjs'
```

结果：`tsc --noEmit` 通过；`node --test` **tests 683 / pass 683 / fail 0**（原 681 + 新增 2）。

新增单测：
1. `alias target options: only installed plugins with providers, provider ids as values` —— 断言候选只含已装有 providers 的插件（wasm 包 + 脚本包），未安装目录包/仅推荐项/空 providers 包/custom- 前缀均排除，label 为 `插件名 · providerId`，`packageId` 正确。
2. `unresolved provider summary: extraction, label fallback, dedupe` —— 从 `missingPluginItems` 结果与 `hiddenAccounts.providers` 列表两种输入提取 `{id,label,count}`，label 缺省回落 id、重复 id 去重、空输入返回 `[]`。

## 五、没做 / 未验证的部分

- 未跑真机 / 网关联调（按任务要求未启服务、未跑 vite/i18n build）；`bindProviderAlias` 的请求体与响应解析按 Rust 源码与报告核对，未对真实 400/403 响应做端到端演练。
- 未改桌面端 `ui-shared/plugins-missing.tsx`（仅手机端）。
- 未新增 i18n 词典条目（手机端 `t()` 以中文为键；`关联失败：{reason}`、`已恢复 {count} 个账号`、`{count} 个账号`、`关联到已安装插件…`、`没有可关联的已安装插件` 为新键，若 i18n 扫描在其它流程运行需补译）。
- 多个已安装插件声明同名 provider 时，候选按 provider id 去重保留第一个；用户无法在同一 id 下切换包（后端 `packageId` 可区分，但选择器 value 按任务要求用 provider id）。
