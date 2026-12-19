# 手机端插件细节补全报告（impl-plugin-detail）

日期：2026-12-19
范围：仅改动 `desktop-tauri/mobile/src/**`、`desktop-tauri/mobile/test/**` 与本源报告戳；未改 `PluginsMissingSheet.tsx`、`core/plugins-missing*.ts`、`src-tauri/**`；未 commit/push/tag；未运行 vite build / i18n build。

## 一、改动 / 新增文件

| 文件 | 类型 | 说明 |
|---|---|---|
| `desktop-tauri/mobile/src/core/plugins-diagnostics.ts` | 新增 | 启动快照归一（`normalizePluginStartup`）、启动失败提取（`startupFailures`）、诊断信息归一（`normalizePluginDiagnostics` / `fetchPluginDiagnostics`）、缺失账号计数（`countHiddenMissingAccounts`）、运行时 / 操作状态文案与复制文本（`describeScriptRuntime` / `describeScriptOperation` / `formatPluginDiagnosticsText`）。 |
| `desktop-tauri/mobile/src/core/provider-plugins.ts` | 修改 | ① `ProviderCatalogSnapshot` 增加 `startup`（来自 `scope=installed` 的 `startup` 字段）与 `missingAccounts`（`hiddenAccounts.providers` 中 `not_installed` / `legacy_unsupported` 的 `count` 之和）；② 已装脚本 / 推荐脚本 / 已装 wasm 包补 `notes` 容错读取（`notes` / `releaseNotes` / `changelog`），脚本包按 `publisher` 或 `magpieOfficial` / `magpieRecommended` 布尔标记判定 publisher，并读取 `origins`；脚本合并保留 `notes` / `publisher`；③ 新增 `needsScriptTrustConfirm`；④ 新增 `setScriptProviderEnabled`、`reloadScriptPlugin`、`reloadProviderPlugin`。 |
| `desktop-tauri/mobile/src/views/ProviderPluginsSection.tsx` | 修改 | ① 详情页：`origins` 区块常显，标题「可访问域名（N）」，空列表显示「未声明」；提供商区块对 wasm 与 Magpie 都显示名称 + ID，已装包可单独启停（脚本走 `action:'provider'`）；② 列表 / 详情顶部新增「启动异常」分区（仅 `failed` / `timeout` 或全局启动错误时出现），每条带错误摘要、「重试」与「刷新状态」；③ 第三方 Magpie 脚本安装 / 更新 / 全部更新前弹 `useConfirm` 信任确认（文案对齐桌面 `ScriptTrustConfirmDialog`）；④ 脚本提供商开关走新接口。 |
| `desktop-tauri/mobile/src/views/PluginDiagnosticsSheet.tsx` | 新增 | 设置页「诊断信息」BottomSheet：展示插件目录、当前平台、协议版本、脚本运行时（engine / 版本 / 路径 / 来源 / 错误）、脚本操作状态、已装插件数、脚本 / 宿主错误；支持刷新与一键复制（`copyText`）。 |
| `desktop-tauri/mobile/src/views/PluginStoreSection.tsx` | 修改 | 「插件」分组内：插件商店行后按缺失账号数显示「补全缺失插件（N 个账号缺失）」行（`TonalChip` + 副标题，点击打开 `PluginsMissingSheet`，复用其现有 props `open/onClose/onBack/onChanged`）；新增「诊断信息」行打开 `PluginDiagnosticsSheet`。无缺失账号时整行不渲染。 |
| `desktop-tauri/mobile/test/plugins-diagnostics.test.mjs` | 新增 | 5 组测试：启动失败提取、诊断归一与复制文本 / 缺失账号计数、Magpie publisher/notes/origins/providers 与信任确认判定、重试 / 脚本提供商启停 / 脚本 reload 的请求形状、`fetchProviderCatalogSnapshot` 的 `startup` 与 `missingAccounts`。 |

## 二、任务逐项完成情况

### 1. 插件详情补信息（Magpie & wasm 通用）
- **更新日志 / notes**：原有 `item.notes` →「发布说明」区块保留并在 wasm 已装包、Magpie 推荐 / 已装包解析中补了 `notes / releaseNotes / changelog` 容错读取。
  - 真实服务端数据现状：Magpie 的 `Entry::public()`（`script/catalog/types.rs`）与 `build_installed_items`（`script/runtime.rs`）只给 `summary`、`publisher`、`magpieOfficial`、`magpieRecommended`、`repositoryUrl`、stars/downloads 等，**没有** release notes / changelog 字段；所以当前 Magpie 已装详情通常仍不显示发布说明（不是界面漏画，是接口无数据）。wasm 目录条目的 `notes` 仍来自官方 / 社区 / 自定义目录。
- **联网域名白名单**：详情页改为常显区块「可访问域名（N）」，有值逐条列出 `item.origins`，空则显示「未声明」；脚本插件额外说明「脚本插件未声明联网域名白名单；脚本可访问网关所在电脑的文件和网络」。
- **提供商列表**：所有带 `providers` 的条目的详情页都显示提供商名称 + ID；已装 wasm 与已装 Magpie 脚本均提供单提供商启停开关：
  - wasm：复用既有 `POST /api/plugins/provider` `{ id, provider, enabled }`；
  - Magpie 脚本：服务端 `script::change` 支持 `action: 'provider'`，新接口走 `POST /api/plugins/scripts/change` `{ id, action: 'provider', provider, enabled }`（单提供商脚本会同步切换包启用态，多提供商写 `disabled_providers`，与桌面 / 服务端一致）。
- 未装条目只读展示提供商列表，不画开关。

### 2. 启动异常 / 诊断信息
- **启动异常**：读取 `GET /api/plugins?scope=installed` 响应里的 `startup` 字段（服务端 `plugin_host::startup::snapshot()`，与 `GET /api/plugins/startup` 同形：`bootId/revision/availabilityRevision/pending/booting/packs[].{id,name,script,startup}/providers/error/scriptOperation/now`）。`startupFailures` 只取 `startup.phase` 为 `failed` / `timeout` 的 pack（含脚本 `script: true`），同时展示 snapshot 的全局 `error`。仅在存在失败项或全局错误时在提供商插件列表顶部与详情页顶部显示「启动异常」分区，列出插件名 / 脚本标记 / 错误摘要。
  - 「重试」按类型调用真实接口：wasm 包 `POST /api/plugins/reload` `{ id }`；Magpie 脚本 `POST /api/plugins/scripts/change` `{ id, action: 'reload' }` 并轮询 `scripts.operation` 等到结局；同时提供「刷新状态」重拉快照。
- **诊断信息**：在设置页「插件」分组新增「诊断信息」行，打开 `PluginDiagnosticsSheet`（BottomSheet）。数据来自 `GET /api/plugins?scope=installed&icons=url` 的 `pluginsDir`、`target`、`protocol`、`scripts.runtime`（engine / version / path / effectiveSource / installed / error）、`scripts.operation`、`scripts.error` / `hostError`；支持「刷新」与「复制诊断信息」（`copyText`，纯文本含上述全部字段）。

### 3. 脚本信任二次确认弹层
- 判定：`isScriptPlugin(item)` 且 `publisher !== 'official' && publisher !== 'recommended'` 时要求确认；`verified` 对脚本是 `providerVerified`（可作为提供商登录），不当作官方签名，因此第三方 `providerVerified: true` 仍会弹确认。publisher 解析同时兼容服务端 `publisher` 字符串与 `magpieOfficial` / `magpieRecommended` 布尔标记。
- 触发点：`ProviderPluginsSection` 的脚本安装（`runAction('install')`）、脚本更新（`runAction('update')`）、「全部更新」（`runUpdateAll`，若含第三方脚本则汇总列出名称一次确认）；确认弹层复用现有 `useConfirm` / `ConfirmDialog`，文案参考桌面 `ScriptTrustConfirmDialog`：脚本非安全沙箱、可访问网关电脑文件与网络、显示声明域名或「未声明」提示、Magpie 兼容接入不保证 100% 可用、信任来源并允许运行；按钮为「继续安装 / 继续更新」与「取消」。
- 未覆盖：`PluginsMissingSheet` 内部的缺失脚本安装（该文件由另一子代理负责且明确禁止修改）；如需对缺失补全的第三方脚本也弹确认，需主线在 `PluginsMissingSheet` 安装脚本前接同一 `needsScriptTrustConfirm`。

### 4. 设置页「补全缺失插件」入口
- `PluginStoreSection` 的「插件」分组在插件商店行之后，当 `missingAccounts > 0` 时显示「补全缺失插件（N 个账号缺失）」行（副标题 + `TonalChip`），点击打开从 `./PluginsMissingSheet` 导入的现有组件（props：`open`、`onClose`、`onBack`、`onChanged`，安装 / 关联完成后重读入口计数与商店计数）；无缺失账号时不渲染。N 来自 `ProviderCatalogSnapshot.missingAccounts`，由 `scope=installed` 的 `hiddenAccounts.providers` 中 `reason === 'not_installed' || 'legacy_unsupported'` 的 `count` 求和（复用服务端真实字段，未改 `plugins-missing*.ts`）。
- 同时新增「诊断信息」行（见任务 2）。

### 5. 可选：商城顶部「仅看已装」快捷筛选
- 本轮未做：现有搜索框 + 来源分段（全部 / 官方 / 社区 / Magpie / 自定义）保持不变，未新增「仅看已装」快捷筛选，避免与本轮必须项冲突；后续可在 `ProviderPluginsSection` 列表层加一个本地布尔过滤即可，无需服务端改动。

## 三、对照桌面版仍缺的能力（供主线参考）
- 桌面 `PluginPackSettingsDialog` / `ScriptTrustConfirmDialog` 中的加载步骤时间线（`pluginLoadSteps` / `steps` 逐阶段耗时）与「诊断」跳转尚未在手机端逐条展示；手机端目前展示失败项摘要 + 重试。
- wasm README / provider 文档（`scope=docs`、`providerDocs`）与 settingsSchema 动态表单手机端仍无渲染。
- Magpie 推荐 / 已装条目的服务端 release notes 缺口在服务端数据（若后续 `Entry::public()` / `build_installed_items` 增加 `notes/changelog`，手机端解析已就绪即可显示）。
- 桌面的安装包文件列表面板、发布页面链接跳转、回滚点详情等未在手机端补齐。
- 任务 5 的可选「仅看已装」未做。

## 四、复用 / 新增接口清单（全部为现有服务端真实路由，未新增或修改 server 代码）
- 复用：`GET /api/plugins?scope=store&icons=url`、`GET /api/plugins?scope=installed&icons=url`（含 `packs/updates/scripts.runtime/scripts.operation/hiddenAccounts/startup/pluginsDir/target/protocol`）。
- 复用：`GET /api/plugins/startup`（既有 `core/api.ts::fetchPluginStartup`，本轮快照主走 `scope=installed.startup` 同形字段）。
- 复用：`POST /api/plugins/provider` `{ id, provider, enabled }`（wasm 单提供商启停）。
- 复用：`POST /api/plugins/scripts/install`、`POST /api/plugins/scripts/change`（脚本安装 / 启停 / 卸载）。
- 新增客户端封装（调用现有服务端路由）：`POST /api/plugins/reload` `{ id }`（wasm 重试）、`POST /api/plugins/scripts/change` `{ id, action: 'reload' }`（脚本重试）、`POST /api/plugins/scripts/change` `{ id, action: 'provider', provider, enabled }`（脚本单提供商启停）。

## 五、校验

命令（WSL）：
```
export PATH=/opt/node-v24.22.3-linux-x64/bin:/usr/bin:/bin:$PATH
cd .../desktop-tauri/mobile
node node_modules/typescript/bin/tsc --noEmit
node --test test/*.test.mjs
```
结果：
- `tsc --noEmit`：退出码 0，无输出（通过）。
- `node --test test/*.test.mjs`：`tests 688 / pass 688 / fail 0 / cancelled 0 / skipped 0`（含新增 `test/plugins-diagnostics.test.mjs` 5 组测试；仅有一条既有 `MODULE_TYPELESS_PACKAGE_JSON` 警告，与本轮无关）。
