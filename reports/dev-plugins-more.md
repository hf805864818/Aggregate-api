# G-10 手机端插件管理深化 + N-16 插件设置写能力

- 分支：`feat/mobile-plugins-more`（基 `main` `5abec9af5c7a092fde6feb89c383606de16b19bc`）
- 范围：只动 `desktop-tauri/mobile/**`、`desktop-tauri/i18n/**` 与入库产物 `desktop-tauri/ui/**`（外加本报告）；未改 Rust / ui-islands / ui-shared。

## N-16 插件设置写能力补齐

手机端「设置 → 插件」原先只有更新通道 / 自动更新可写，检查计划、运行容量、出网代理只读并标「需在桌面端修改」。本轮补齐三条写路径与一个桌面已有但手机缺失的面板：

| 面板 | 接口 | 实现 |
|---|---|---|
| 检查计划 | `GET/PATCH /api/plugins/settings` | `PluginCheckPlanSheet`：跟随软件 / 单独设置（`checkMode`）、自动检查开关（`autoCheck`）、间隔 1–1440（`interval`，校验与桌面同口径）；`follow` 时只发 `checkMode`，避免服务端「跟随软件时不能同时指定独立计划」的 400 |
| 运行容量 | `GET/PATCH /api/plugins/capacity` | `PluginCapacitySheet`：自动 / 手动模式、10 个容量字段（边界与后端 `CapacitySettings::validate` 逐项一致，内存 0 或 128–262144）、生效值 / 用量只读读数、`revision` 乐观锁随 PATCH 提交、409 时展示服务端原因并可重读、保存后回填新修订号 |
| 出网代理 | `GET/POST /api/update/proxy` + `GET /api/proxies/pool` | `PluginProxySheet`：系统代理（`null`）/ 直连（`{source:'direct'}`）/ 代理池条目（`{source:'pool', proxyId}`）；禁用 / 解析失败条目置灰，当前自定义 / Clash 来源显示只读占位不回落默认项；保存结果 `saved=false` 如实提示 |
| Bun 运行环境 | `GET/POST /api/plugins/scripts/runtime`、`POST .../runtime/test` | `PluginBunRuntimeSheet`：软件托管 / 系统已安装 / 手动指定路径（网关机路径，无本机文件选择器）、当前生效来源徽标、环境变量覆盖提示、检测可用性、保存并切换（`reloaded+operation` 时轮询脚本操作直到结束，超时 / 失败 / 未确认分开报） |

顺带修正的既有缺陷：

- `savePluginSettings` 原来用 `POST /api/plugins/settings`，服务端只注册了 `PATCH`（会 405）；已改为 `PATCH`，并处理回包 `saved === false`（本次生效但写盘失败）提示。
- 更新通道新增「改为跟随软件」入口（`channelMode: 'follow'`），与桌面「跟随软件 / 单独设置」对齐。
- 插件设置的读接口统一 `quiet: true`（`/api/plugins/settings`、`/api/plugins/capacity`、`/api/update/proxy`、代理池），只读 Key 403 时画锁定态 / 「用管理员账号登录」，不触发全局登录门禁。
- 设置页从四个插件弹层关闭后自动重读设置 / 容量 / 出网代理，副标题即时更新。

## G-10 手机端插件管理深化（服务器侧）

### S-85 / S-86 用量采集（local-collectors）

- 新接口层 `core/plugins-collectors.ts` + 纯逻辑 `core/plugins-collectors-model.ts`：`GET /api/local-collectors` 归一（packs / store / updates / updatableCount），`POST /api/local-collectors/enable|install-store|uninstall`。
- 插件商店新增第三个分段「用量采集」`PluginCollectorsSection`：
  - 服务器已安装采集插件：启停开关、版本 / 来源 / 运行状态角标、识别目录（存在性 / 自定义 / 目录类型）、累计 Token / 请求数 / 最近采集时间、`lastError` 展示、更新（`install-store` 同 id 即更新）、更新日志、卸载二次确认、详情页；
  - 商店可安装条目：安装；
  - 读 403 画锁定态（管理员会话 / 管理员 Key + 登录入口）。
- **client-collectors（当前电脑）**：明确卡片标注「本机采集（当前电脑）· 桌面专属，不适用」，不调用 `/api/client-collectors*`、不画假入口。

### S-88 Bun 运行环境

- 见上表；设置 → 插件新增入口「Bun 运行环境」，说明仅用于第三方兼容脚本插件（OpenCode / Pi / Magpie），本机 / 环境变量要求 Bun ≥ minVersion；旧服务端 404 显示「暂不支持」而不是报错。

### S-89 插件专属管理面板（pack admin / extras）

- `core/plugins-pack-admin.ts` + 纯逻辑 `core/plugins-pack-admin-model.ts`，`PluginPackAdminSections.tsx` 按已装插件的 provider 归属显示：
  - **ZCode / ZCode 国际版**：验证码令牌池节奏（库存目标 1–10、轮询间隔 1000–30000ms、单轮铸造上限 1–5；`GET/PUT /api/zcode/captcha-pool`），逐项校验 + 保存；
  - **Cline / Cline 免费**：Cline 伪装头覆盖表（`GET/PUT /api/cline/headers`）：默认行改值 / 还原、自定义头增删、恢复默认、保存（整表覆盖，改回默认即移除覆盖）；
  - **有维护任务的已装插件**：后台维护任务（`GET/PATCH /api/plugins/tasks`、`POST /api/plugins/tasks/run`）：Antigravity `check_cli` / `install_cli` 立即执行与环境结果；周期任务启停、执行时刻（逗号 / 中文逗号 / 空白解析，带 UTC 偏移）、立即执行、最近执行结果；任务运行中 2.5s 轮询；签到类任务仍归签到页。

### S-93 插件包设置补充

- `core/provider-plugins.ts` 归一补上 `providers[].enabled/loaded/overriddenBy`、`wasmOrigins`、`protocol`；新增 `setProviderEnabled`（`POST /api/plugins/provider`）。
- 提供商插件详情页补齐：包内提供商单独启停（被其他插件接管时禁用并说明）、联网域名白名单 `origins` 清单、协议版本与安装时间、来源 / 版本信息。
- 写权限沿用 `writeProps` / `CommonSwitch locked`：锁定态点写控件去登录，不绕过写权限判定。

### 未纳入本轮（审计中同属 G-10 的剩余项）

S-87 第三方包 prepare→confirm 预览、S-91 诊断信息、S-92 启动异常补全、S-94 批量管理 / 全部更新、S-95 类型 / 设备 / 排序 / 视图切换、S-96 自定义源直接安装、S-97 桌面专属项保持不立项。本轮聚焦 N-16 与 S-85/S-86/S-88/S-89/S-90/S-93 的服务器侧可做部分；S-97 等桌面专属项不接接口。

## 单测与纯逻辑

新增 4 个单测文件（零 React / 零网络的纯逻辑模块，直接 `node --test` 跑 TS）：

- `test/plugins-settings-write.test.mjs`：检查间隔边界、通道三档、容量归一 / 字段边界 / 内存特例 / providerLimits 保留 / 相等比较、代理选择映射与载荷、池条目禁用 / 解析失败 / 其它占位 / IPv6 地址文案。
- `test/plugins-collectors.test.mjs`：采集负载归一（完整 / 缺字段 / 脏数据）、来源标签与分桶、更新查找、状态、目录计数、摘要、商店分桶。
- `test/plugins-bun.test.mjs`：运行时归一、徽标五态、脏检查 / 保存按钮 / 路径校验 / 404 判定、脚本操作匹配、切换轮询 done/failed/unknown/timeout。
- `test/plugins-pack-admin.test.mjs`：Cline 头行构建与覆盖表（默认值改动 / 还原 / 自定义 / 空行）、令牌池字段边界与校验、任务归一 / 过滤 / 运行态 / 结果摘要 / 时刻解析、专属面板归属判定。

## 验收记录

| 检查 | 结果 |
|---|---|
| `npm --prefix desktop-tauri/mobile run typecheck`（`tsc --noEmit`） | exit 0 |
| `node --test "test/*.test.mjs"`（mobile 全部） | 147 pass / 0 fail（新增 43 条） |
| `npm --prefix desktop-tauri/mobile run build` | exit 0（含 tsc + vite；产物 `ui/m/mobile.js`、`ui/sw.js`） |
| 清空 `ui/m`、`ui/i18n`、`ui/sw.js` 后连续重建两轮 | 19 个产物文件逐字节一致（sha256 相同） |
| `node scripts/i18n-check.mjs --max-missing 0` | exit 0，缺译 0 |
| i18n 新键 | 新增 70 条，补齐 en / ja / ko / pt-BR；zh-Hant 由 `build.mjs` opencc 生成；占位符不一致 0 |
| `node desktop-tauri/i18n/build.mjs` | exit 0，15 个词典文件重建 |
| 入库产物差异 | `ui/i18n/combined/{en,ja,ko,pt-BR,zh-Hant}.js`、`ui/m/mobile.js`、`ui/sw.js`（7 个） |

## 文件清单

新增：

- `desktop-tauri/mobile/src/core/plugins-settings-model.ts`
- `desktop-tauri/mobile/src/core/plugins-collectors-model.ts` / `plugins-collectors.ts`
- `desktop-tauri/mobile/src/core/plugins-bun-model.ts` / `plugins-bun.ts`
- `desktop-tauri/mobile/src/core/plugins-pack-admin-model.ts` / `plugins-pack-admin.ts`
- `desktop-tauri/mobile/src/views/PluginSettingsSheets.tsx`
- `desktop-tauri/mobile/src/views/PluginCollectorsSection.tsx`
- `desktop-tauri/mobile/src/views/PluginPackAdminSections.tsx`
- `desktop-tauri/mobile/test/plugins-{settings-write,collectors,bun,pack-admin}.test.mjs`

修改：

- `desktop-tauri/mobile/src/core/api-plugin-settings.ts`（PATCH 修正 + 容量 / 代理写接口 + 代理池 quiet 读）
- `desktop-tauri/mobile/src/core/api.ts`（`ProxyPoolItem` 补可选解析 / 使用字段）
- `desktop-tauri/mobile/src/core/provider-plugins.ts`（providers 状态 / origins / protocol + provider 启停接口）
- `desktop-tauri/mobile/src/core/store.ts`（新增 4 个插件设置弹层 kind）
- `desktop-tauri/mobile/src/App.tsx`（挂载弹层 + 写权限判定）
- `desktop-tauri/mobile/src/views/SettingsView.tsx`（三条只读行改为可点弹层 + Bun 入口 + 关闭重读 + 跟随软件按钮 + 保存结果处理）
- `desktop-tauri/mobile/src/views/PluginStoreView.tsx`（新增「用量采集」来源分段）
- `desktop-tauri/mobile/src/views/ProviderPluginsSection.tsx`（包详情：提供商启停 / origins / 协议与安装时间 / 专属管理面板）
- `desktop-tauri/i18n/scan.mjs`（登记 3 个新视图文件归 common 域）
- `desktop-tauri/i18n/i18n-src/{en,ja,ko,pt-BR}/common.json`（+70 条翻译）
- `desktop-tauri/ui/**` 上述 7 个产物
