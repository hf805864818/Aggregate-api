# 凭据到期巡检 · `key-expiry-watch`

一个**真干活**的定时任务插件：把 API Key / 令牌的到期日记进来，按 cron 巡检，
临近到期就发系统通知，并在任务运行记录里留下可读的到期表。

- **不联网**：`permissions.domains = []`，沙箱里 `ctx.http` 会直接被宿主按白名单拒绝。
  巡检是纯日期计算，跑不出结果只可能是日期写错了。
- **不需要上游账号**：没有登录、没有 OAuth、没有第三方站点。
- **不需要 wasm 工具链**：这是 `target: task-script` 的脚本插件，跑在宿主内嵌的
  QuickJS 沙箱里（`core/task_plugins/sandbox.rs`，32 MB 内存 / 512 KB 栈 / 按任务超时硬中断）。

## 它做什么

| 出口 | 行为 |
|---|---|
| 按钮「登记 / 更新」`onAction('remember')` | 校验名称与 `YYYY-MM-DD` 到期日，写入任务存储；同名覆盖 |
| 按钮「删除登记」`onAction('forget')` | 按名称删除一条登记 |
| 定时 / 手动「运行」`onSchedule(ctx)` | 汇总全部登记 → 算剩余天数 → 排表格 → 临期发通知 → 回写状态与 `lastCheck` |

状态指标（任务卡片上直接可见）：`登记条数` / `最近到期` / `剩余天数`。

一条登记在报告里长这样：

```
· OpenAI 主账号 · 到期 2026-12-31 · 剩 19 天 · 正常 · 末四位 4f2a · 负责人 张三
```

## 怎么用

1. 在**插件商店**里安装「凭据到期巡检」。
2. 打开「定时任务」页 → 新建任务 → 选这个插件。默认 `0 9 * * *`（每天 09:00，`Asia/Shanghai`）。
3. 在任务表单里填「凭据名称」「到期日」→ 点「登记 / 更新」。重复这一步把要跟踪的凭据都登记进来。
4. 点「运行」立刻巡检一次；之后按 cron 自动跑。运行记录里是完整表格，卡片上是状态指标，
   临期（剩余天数 ≤ 提前提醒天数，含已过期）会发一条系统通知。

### 两个方便核对/补算的细节

- **结算基准日**（`asOf`，高级项）：留空按今天算。填了按那一天算 —— 想核对「上个月 1 号那天的
  结果」或复现一次历史告警时用得上，也让插件的输出完全可重放。
- **密钥值**（`secretValue`）：**不落库**。插件只取末 4 位存进登记表用于对账；明文既不写任务
  存储，也不进日志。

## 权限，以及为什么需要

| 声明 | 用途 | 不要会怎样 |
|---|---|---|
| `permissions.notify = true` | 临期时通过 `ctx.notify.send` 发系统通知 | 用户可在任务页关掉；关掉后巡检照常跑，只是不发通知（代码里 try/catch 兜住，不会让整次运行失败） |
| `permissions.domains = []` | **不声明任何域名** | 任何 `ctx.http` 调用都会被宿主拒绝 —— 这是这个插件的安全承诺，不是遗漏 |

任务存储按任务隔离、加密落库（`core/task_plugins/store.rs` 的 `encrypt_map`），
单任务上限 256 KB / 256 个键；本插件只用 2 个键（`entries`、`lastCheck`），最多 100 条登记。

## 包内文件

| 文件 | 说明 |
|---|---|
| `script.js` | 单文件插件（头部 `@agent2api-task-plugin` 声明 + `onAction` / `onSchedule`） |
| `pack.json` | 包清单：`category: scheduled_task`、`target: task-script`、`entry: script.js` |
| `icon.svg` | 任务列表里的图标（导入时转成 data URL 存库） |
| `README.md` | 本文件；打包后商店详情页直接显示 |

## 自己装一份

```bash
# 从仓库根目录打包（zip 内放 script.js / pack.json / README.md / icon.svg）
python platform/plugin-store/build-task-plugin.py --id key-expiry-watch
# 或直接用仓库里打好的包：
#   platform/plugin-store/packs/key-expiry-watch-1.0.0.zip
```

安装的三种方式：

1. **插件商店**（推荐）：商店列表 → 「凭据到期巡检」→ 安装。
2. **本机文件导入**：`POST /api/plugins/import`（或 `POST /api/task-plugins/import`）
   带 `{"zipBase64": "<zip>"}`，或直接 `{"rawScript": "<script.js 文本>"}`。
   未签名包走这条路，宿主不要求 ed25519 签名。
3. **内置兜底**：`server/assets/plugin-store/packs/key-expiry-watch-1.0.0.zip` 被
   `core/plugin_host/bundled.rs` 编进二进制，商店目录里这条的归档在离线环境也取得回来
   （取回后仍按 `index.json` 登记的 `sha256` 校验）。

商店条目里登记的 `sha256` 必须与实际 zip 一致，否则安装会被拒：

```bash
sha256sum platform/plugin-store/packs/key-expiry-watch-1.0.0.zip
```
