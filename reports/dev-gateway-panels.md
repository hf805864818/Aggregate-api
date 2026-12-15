# 手机端网关设置细项（S-01 ~ S-07）实现报告

- 分支：`feat/mobile-gateway-panels`（基于最新 `main` `9942ae6ebc51e4d0ea2a86556cd22dc9a0ec8ec0`；期间 main 从 `5abec9af` 前进两口，已按最新 main 合并重叠文件后重建产物）
- 范围：只改 `desktop-tauri/mobile`、`desktop-tauri/i18n`、构建产物 `desktop-tauri/ui/{m,i18n,sw.js}` 与本报告；未改 Rust / `ui-islands` / `ui-shared`。
- 共享文件均为最小追加：`App.tsx`（1 import + 1 case）、`store.ts`（1 sheet kind）、`GatewaySection.tsx`（1 入口条目）、`SettingsSheets.tsx`（4 段改动均位于 ForwardingConfigSheet 内）、`api-extras.ts`（末尾追加 7 组 API 封装）。

## 1. 逐项落地

| ID | 实现 | 位置 |
|---|---|---|
| S-01 排队等待 | `GET/PUT /api/queue`；`queueMaxWaits` 0–10 默认 2、`queueWaitSeconds` 0–120 默认 0；表单回填服务端值，保存前逐项校验，随重试/超时一并保存 | `ForwardingConfigSheet`（设置 → 监控与转发 → 转发与超时参数） |
| S-02 超时补全 | 四项超时全部可编辑：`connectTimeoutSeconds` 30 / `headersTimeoutSeconds` 300 / `streamIdleTimeoutSeconds` 300 / `bodyTimeoutSeconds` 300，范围 1–3600；修复旧版缺 headers/body 且空值兜底 15/120 静默改服务端值的问题；顺带补齐重试间隔 `retryIntervalSeconds` 0–300 默认 5，并把重试默认值由旧 2/1 改为服务端默认 3/32 | `ForwardingConfigSheet`（同上） |
| S-03 心跳保活 | `GET/PUT /api/stream-keepalive`；开关默认开，秒数取响应 `minSeconds/maxSeconds/defaultSeconds`（默认 15，范围 1–300），校验后保存；`saved:false` 提示写盘失败（本次生效、重启恢复） | 新抽屉 `GatewayAdvancedSheet`（设置 → 网关 → 网关转发增强） |
| S-04 图片压缩 | `GET/PUT /api/image-compress`；开关默认开，三项参数 `imageCompressMaxEdge` 256–8192（2048）、`imageCompressQuality` 40–95（80）、`imageCompressThresholdKb` 0–10240（512）；响应归一化后回填，开关在读到后端值前不可拨动 | `GatewayAdvancedSheet` |
| S-05 models.dev | `GET/PUT /api/models/metadata` + `POST /api/models/metadata/refresh`；开关、来源（内置快照/本地缓存/在线拉取/原始回显）、更新时间、条数徽标；刷新按 `status`（refreshed/skipped/failed）用 toast 呈现，不用错误态吞掉 skipped | `GatewayAdvancedSheet` |
| S-06 网页工具调用 | `GET/PUT /api/web-tool-emulation`；全局开关 + 已声明提供商/模型数徽标 + 空态说明；响应校验失败/网络错误有重试入口 | `GatewayAdvancedSheet` |
| S-07 折叠过程 | 协议兼容开关区新增「第三方模型回答完自动折叠过程」一行，复用已有 `saveCompatSwitch('reasoning-collapse')`，乐观更新 + 失败回滚，bundle 未加载时禁用 | `ForwardingConfigSheet` |

纯逻辑集中在 `mobile/src/core/gateway-settings.ts`（字段表、范围/默认值、解析校验、响应归一化，不依赖 React/window）；对应单测 `mobile/test/gateway-settings.test.mjs` 新增 12 个用例。

## 2. i18n

- 新界面文案全部走 `t()`，尽量复用 `settings` 域已有桌面端译文（队列/超时/重试/心跳/图片压缩/models.dev/网页工具调用说明）。
- 新增 10 个键，已补 `en` / `ja` / `ko` / `pt-BR`（写入各语言 `settings.json`）；`zh-Hant` 由 `build.mjs` 自动生成：
  - 网关转发增强 / 心跳保活、图片压缩、models.dev 元数据与网页工具调用 / 转发与超时参数 / 保存重试、超时与排队设置 / 心跳间隔已保存 / 已更新心跳保活 / 已更新图片压缩 / 压缩参数已保存 / 已更新 models.dev 设置 / 已更新网页工具调用。
- `i18n/scan.mjs` 的 `settings` 域登记了 `GatewaySection.tsx`、`GatewayAdvancedSheet.tsx`、`gateway-settings.ts`。

## 3. 改动文件（20 个）

```
modified desktop-tauri/mobile/src/App.tsx
modified desktop-tauri/mobile/src/core/api-extras.ts
new      desktop-tauri/mobile/src/core/gateway-settings.ts
modified desktop-tauri/mobile/src/core/store.ts
new      desktop-tauri/mobile/src/views/GatewayAdvancedSheet.tsx
modified desktop-tauri/mobile/src/views/GatewaySection.tsx
modified desktop-tauri/mobile/src/views/SettingsSheets.tsx
new      desktop-tauri/mobile/test/gateway-settings.test.mjs
modified desktop-tauri/i18n/i18n-src/en/settings.json      (+10)
modified desktop-tauri/i18n/i18n-src/ja/settings.json      (+10)
modified desktop-tauri/i18n/i18n-src/ko/settings.json      (+10)
modified desktop-tauri/i18n/i18n-src/pt-BR/settings.json   (+10)
modified desktop-tauri/i18n/scan.mjs
modified desktop-tauri/ui/m/mobile.js
modified desktop-tauri/ui/i18n/combined/en.js
modified desktop-tauri/ui/i18n/combined/ja.js
modified desktop-tauri/ui/i18n/combined/ko.js
modified desktop-tauri/ui/i18n/combined/pt-BR.js
modified desktop-tauri/ui/i18n/combined/zh-Hant.js
modified desktop-tauri/ui/sw.js
new      reports/dev-gateway-panels.md
```

## 4. 验证（本地实跑）

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 + 构建 | `npm --prefix desktop-tauri/mobile run build` | exit 0（tsc --noEmit + vite build） |
| 构建可复现（两轮一致） | 连续两次 `npm run build` 比对 `ui/m/*` 与 `ui/sw.js` SHA-256 | 完全一致 |
| 单测 | `node --test "test/*.test.mjs"`（mobile 目录） | 191 pass / 0 fail（含本任务新增 12 个用例） |
| i18n 缺译门禁 | `node scripts/i18n-check.mjs --max-missing 0` | exit 0，缺译合计 0 |
| i18n 词典构建 | `node desktop-tauri/i18n/build.mjs` 两次 | exit 0，两次产物逐字节一致；zh-Hant 生成 9448 / 人工覆盖 4557 |

产物 SHA-256（基于最新 main 合并后重建）：

```
ui/m/mobile.js  c9043aca8e94a243fecd0de0715ededbb95feb0a99f29842c22b690e406e6c07
ui/m/mobile.css b55dce020fc126f130f322dfbd76773888b33155e92e64ed1659e682d69ac606
ui/sw.js        a0e16bb2b0cc34b4e5980070c21b99cb0e7d7ffbeff729b1286ab72db2b1cdec
```

## 5. CI（`workflow_dispatch`，ref=`feat/mobile-gateway-panels`）

| workflow | 结论 | run |
|---|---|---|
| compile-check | success | https://github.com/hf805864818/Aggregate-api/actions/runs/49669199262 |
| frontend-artifacts | success | https://github.com/hf805864818/Aggregate-api/actions/runs/49669203476 |
| i18n-check | success | https://github.com/hf805864818/Aggregate-api/actions/runs/49669207658 |

三道闸均在包含代码与产物的提交 `3506b3102894b32689f6244b102b8d53e6e79c99` 上通过；本报告补充 CI 记录后仅在分支上再追加一个报告提交，不改源码与产物。
