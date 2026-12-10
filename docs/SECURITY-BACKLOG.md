<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# SECURITY-BACKLOG

> 来源：三轮 16 路审计。每条带状态；PR 必须引用编号。
> 状态：`open` / `mitigated`（有缓解但未根治）/ `fixed` / `accepted`（明确接受，附理由）

## 认证与暴露面

| ID | 项 | 状态 |
|---|---|---|
| S-01 | 无 Key 时 `/api/*` 全放行 | **mitigated**：仅回环来源放行；未配 `TRUSTED_PROXIES` 的同机反代仍只看 peer |
| S-02 | 面板 CORS `ACAO:*` + PNA | **mitigated**：白名单生效；无 Origin 仍回 `*`，且网关面开关被同函数覆盖 |
| S-03 | `setup` 无来源限制 | **fixed**：改用 `client_origin` 判真实来源（`d18e2908`） |
| S-04 | refresh 默认进响应体 | **mitigated**：服务端默认不进；第一方网页仍带 marker，故网页 refresh 仍在 body/localStorage |
| S-05 | cookie 无 `Secure`、网关无 TLS | accepted（反代终止 TLS；LAN http 为 v1 主场景） |
| S-06 | 登录锁定按 TCP peer IP，反代下全局锁 | **fixed**：`(ip, username)` 锁定 + `TRUSTED_PROXIES`；多跳 XFF 已按「从右跳过可信跳」实现（`d7300f50`） |
| S-07 | `is_loopback()` 门禁在同机反代下失效 | **fixed**：`client_origin` + 有 XFF 才要求 XFP（`d18e2908`） |

## 插件信任

| ID | 项 | 状态 |
|---|---|---|
| S-08 | 未签名插件可读明文 `secret` | **mitigated**：三档信任（官方/非官方原生/未登记）；未登记默认放行，注册表损坏即 fail-open |
| S-09 | 未签名 manifest 可声明内置 provider id | **fixed**：29 个内置 id + `custom-` 前缀全覆盖（`d7300f50`） |
| S-10 | 原生插件继承环境变量 | **accepted**：native pack 在 spawn 前即被拒绝，清洗无可达路径 |
| S-11 | 三开关默认值 | open（只有常量与文档，无读取点） |
| S-12 | 插件签名公钥编译进二进制，fork 无法轮换 | **open**：仍只有上游 `official-2026` 一把（此前标 accepted 但未落地） |

## 数据与迁移

| ID | 项 | 状态 |
|---|---|---|
| S-13 | 迁移失败带病启动 | **fixed**：默认 fail-closed（`AGENT2API_ALLOW_DEGRADED_DB=1` 才降级） |
| S-14 | 云同步上传不校验远端 manifest | open |
| S-15 | 备份 `deny_unknown_fields` 导致新版备份旧版读不了 | open |
| S-16 | 跨 schema 回滚 = 网关拒启动 | accepted（回滚必须带库备份，写进运维文档） |

## 移动端

| ID | 项 | 状态 |
|---|---|---|
| S-17 | 原生桥无 origin/frame 校验；包内页无 CSP | open |
| S-18 | 3066 控制面无鉴权、无 Origin 校验 | open |
| S-19 | 主框架导航只按 host 放行 + 回注全部 server 令牌 | open |
| S-20 | 发布 entitlements `get-task-allow=true` | open |
| S-21 | root daemon + 插件目录 mobile 可写 → 本地提权 | open |
| S-22 | 令牌明文 localStorage + `allowBackup=true` | open |
| S-23 | iOS ATS 任意加载 | **accepted**：LAN http 是 v1 主场景；已在 Info.plist 标 `A2A-ACCEPTED-RISK`，S1 后期改为「私网 http 放行 + 公网 http 阻断」的运行时策略 |
| S-24 | Android 全局明文 | **accepted**：同上，已标 `A2A-ACCEPTED-RISK` |
| S-25 | APK 更新链无独立签名 | open |

## 发布与合规

| ID | 项 | 状态 |
|---|---|---|
| S-26 | 自更新仓库名运行时由上游 CDN 决定 | open |
| S-27 | 无 `.sha256` 生成、无 SHA256SUMS | open |
| S-28 | AGPL §5(a) 修改声明 | fixed（NOTICE） |
| S-29 | AGPL §13 源码入口 | open（About 页改指 fork 仓库） |
| S-30 | 商标/非官方声明 | open（产品名待定） |

## 已修

| ID | 项 | 修复 |
|---|---|---|
| F-01 | `Cargo.lock` 过期导致 `--locked` 全红 | 提交 CI 生成的 lock |
| F-02 | 安全闸跨行规则假阴性 + 恒 exit 0 | 重写为 python 解析 + 严格模式 |
| F-03 | iOS 腿阻塞编译门 | 拆成独立非阻塞 workflow |
| F-04 | 上游 `build.yml` 跨仓派发 | 已 disable |
| F-05 | `AGENTS.md` 被误覆盖 | 还原上游，规则移到 OWNERS |

## 新增（S2）

| ID | 项 | 状态 |
|---|---|---|
| S-31 | 档案密钥复用 `SecretScope::Accounts` 密钥域（未单独开域，轮换账号密钥会同时影响档案密钥） | accepted（crypto 加域时拆分） |
| S-32 | `/api/profiles*` 走面板认证，但**不校验**调用者是否有权改写接入方式（单管理员形态下等价） | **fixed**：读=任意已认证（面板/本机会话或有效网关 Key；受限 Key 仍按 `require_api_key` 既有规则拒绝管理面），写=owner/admin（面板管理员会话或桌面壳本机会话）。判定集中在 `server/src/server/api/profiles.rs` 的 `guard`/`resolve_actor`，路由经 `api::profiles::router()` 挂载；单测 `profiles_read_is_authenticated_write_requires_owner`（读 200、普通角色写 403、owner 写放行） |

## 新增（S6 · 移动端与日志安全收口）

| ID | 项 | 状态 |
|---|---|---|
| S-33 | 日志脱敏：新增 `logging::redact`（保留前 4 后 4，其余 `*`）与 `redact_query` / `redact_url` / `redact_text` 三个派生入口；已接入 4 处高风险调用点：入站 query（`http.rs` 的 verbose 请求行）、网页登录 URL（`api/session.rs`）、上游错误体（`core/upstream/error_policy_send.rs`）、模型错误体（`api/chat.rs`、`api/protocol.rs` 两处）。单测：`redact_keeps_first_and_last_four`、`redact_masks_short_values_entirely`、`redact_url_masks_credentials_and_sensitive_query`、`redact_text_masks_bearer_and_prefixed_keys`。配套只读审计脚本 `scripts/audit-secrets.sh`（扫 `api_key = "..."` / `Bearer` / `sk-` / `ghp_`，已排除测试代码；本地实跑 CLEAN，可接 CI）。**未覆盖**：`log_event` 的结构化 `data` 字段、插件进程 stdout/stderr、`web_shim` 浏览器 console、`debug_traffic`（自带 `[redacted]` 规则，未复用 `logging::redact` 实现） | mitigated（4 个入口已收口；上述四类入口仍靠各自既有规则或不做脱敏） |
