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
| S-26 | 自更新仓库名运行时由上游 CDN 决定 | **mitigated**：默认更新源已钉到本 fork（`core/update/version.rs` 的 `OEM_REPO`，`DEFAULT_REPO = OEM_REPO`），官网策略里的 `repo` 不再被采信（`resolve_repository` 只认 `version::update_repo`：环境变量 → 内置 OEM 仓库）；另加**OEM 归属闸门**（`version::is_oem_release`），不属于 OEM 的 release 一律按「无候选」处理，所以「上游 3.6.4 > 本地 3.6.4-oem.1」不会再把自己升级成上游包。仍存的口子：`AGENT2API_UPDATE_REPO` 环境变量可把更新源指到任意仓库（需运维显式配置） |
| S-27 | 无 `.sha256` 生成、无 SHA256SUMS | **fixed**：`release.yml` 在 `out/` 里生成标准 `SHA256SUMS`（`sha256sum ./*.apk`，有 IPA 时追加），随 `gh release upload "$TAG" out/* --clobber` 一起上传，Release 正文写明 `sha256sum -c SHA256SUMS` |
| S-28 | AGPL §5(a) 修改声明 | fixed（NOTICE；2026-12-11 已补 v3.6.6 同步段，声明覆盖到当前 head，不再过时） |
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
| S-32 | `/api/profiles*` 走面板认证，但**不校验**调用者是否有权改写接入方式（单管理员形态下等价） | **fixed**：判定集中在 `server/src/server/api/profiles.rs` 的 `guard` / `resolve_actor` / `may_proceed`，路由经 `api::profiles::router()` 挂载。**读写分级（S6-07 修订）**：读 = 任意已认证；**写 = 面板管理员会话 / 桌面壳本机会话，或不受限网关 Key**（`KeyScope` 为空或未设任何限制，含兼容模式下 `AGENT2API_PROXY_API_KEY` 预置的环境变量 Key）——兼容模式没有管理员会话，脚本拿的就是那把 Key，只认会话会把它挡死。受限 Key（`KeyScope::is_restricted`）仍 403，与 `http::require_api_key` 里那条 `management_access_denied` 同一口径。单测：`may_proceed_matrix`（会话 / 不受限 Key 读写全通，受限 Key 只读）与 `restricted_denial_mentions_the_key_not_the_login` |

## 新增（S6 · 移动端与日志安全收口）

| ID | 项 | 状态 |
|---|---|---|
| S-33 | 日志脱敏：新增 `logging::redact`（**S6-04 起**：短于 16 位整串打码，≥16 位只保留后 4 位，不再保留头 4 位）与 `redact_query` / `redact_url` / `redact_text` 三个派生入口；`logging::redact*` 的引用面现为 **14 个文件**（2026-12-11 实测，含 `crate::server::logging::` 写法）：入站 query（`http.rs` 的 verbose 请求行）、网页登录 URL（`api/session.rs`）、上游错误体（`core/upstream/error_policy_send.rs`）、模型错误体（`api/chat.rs`、`api/gemini.rs`、`api/protocol.rs`、`core/plugin_host/stream.rs`、`core/upstream/{mod,provider_loop}.rs`）、账号与插件日志（`api/accounts.rs`、`core/plugin_host/{bootstrap,logs}.rs`、`core/plugin_host/wasm/diagnostics.rs`）、落库前脱敏（`api/record_persist.rs`）。单测：`redact_keeps_tail_four_only`、`redact_masks_short_values_entirely`、`redact_url_masks_userinfo_password_entirely`、`redact_url_masks_userinfo_without_password`、`redact_url_masks_credentials_and_sensitive_query`、`redact_text_masks_bearer_and_prefixed_keys`，以及 S6-01 的六条 JSON 单测（见下方 S-34）。配套只读审计脚本 `scripts/audit-secrets.sh`（扫 `api_key = "..."` / JSON 键值 / `Bearer` / `sk-` / `ghp_`，已排除测试代码；**S6-11 起**由 `compile-check.yml` 的 gates 作业以 `bash` 调用）。**未覆盖**：`log_event` 的结构化 `data` 字段、插件进程 stdout/stderr、`web_shim` 浏览器 console、`debug_traffic`（自带 `[redacted]` 规则，未复用 `logging::redact` 实现） | mitigated（14 个文件的调用面已收口；上述四类入口仍靠各自既有规则或不做脱敏） |

### S6 复核缺陷（脱敏与审计脚本收口）

| ID | 项 | 状态 |
|---|---|---|
| S-34 | **S6-01（高）** `redact_text` 对 JSON 是空操作：按空白切 token 找 `=` / 裸前缀，`{"api_key":"sk-…"}` 与 `"Authorization": "Bearer …"` 原样输出 | **fixed**：`redact_text` 先 `serde_json::from_str` 解析，成功则 `redact_json_value` 递归按 key 名脱敏（复用 `sensitive_param` 的谓词，大小写不敏感、覆盖 `api_key` / `accessToken` / `client-secret` 等前后缀变体；普通 key 的字符串值再过一遍自由文本分支，抓 `{"message":"… sk-…"}`）；解析失败退回自由文本 + `redact_json_pairs` 正则兜底 `"name": "value"`。单测：`redact_text_masks_compact_json`、`redact_text_masks_spaced_json`、`redact_text_masks_nested_json`、`redact_text_masks_bearer_token_in_json_value`、`redact_text_masks_json_pairs_inside_prose`、`redact_text_masks_double_encoded_json`、`redact_text_keeps_numeric_diagnostic_fields` |
| S-35 | **S6-02（高）** 脱敏只做在 console，落库仍是原文：`record_persist` 把 `fallback_error` 与 attempt 的 error 原样写进 `requests.error` / `attemptDetails.error` | **fixed**：落库前统一过 `logging::redact_text`（`stored_attempt_details` 逐条、`persist` 的 error 赋值处先脱敏再截断）。`raw_request` / `raw_response` **不动**：它们是调试原文，只在 `debug_traffic::enabled()` 且 `request_log_enabled` 同时打开时采集（默认都关），落库处已注明「未脱敏、仅调试开关下存」。单测：`stored_attempt_error_is_redacted`、`fallback_error_is_redacted_before_store`、`stored_attempt_error_keeps_plain_text` |
| S-36 | **S6-03（中）** `redact_userinfo` 把 `user:pass` 整串按 4/4 打码，9 字符时口令四位全露 | **fixed**：按 `:` 拆开——用户名走 `redact`，口令整段打码（一位不留）。单测：`redact_url_masks_userinfo_password_entirely`、`redact_url_masks_userinfo_without_password`（`https://token@host` 形态）。**注意**：老单测 `redact_url_masks_credentials_and_sensitive_query` 的 `!contains("user:pass")` 在过去是靠「userinfo 里恰好有 `:` 分隔」侥幸通过的，现在补了一条 `!contains("pass")` 直接钉口令本身 |
| S-37 | **S6-04（中）** 9–13 位密钥近乎全露：阈值 8 太松，`123456789` → `1234*6789` | **fixed**：`< 16` 整串打码，`≥ 16` **只**保留后 4 位（不再保留头 4 位——头部泄露的是密钥类型）。长度仍不变。单测：`redact_keeps_tail_four_only`、`redact_masks_short_values_entirely`（含 15/16 位的分界断言） |
| S-38 | **S6-05 / S6-06（中）** 审计脚本：豁免标记无条件放行、grep 区分大小写、漏 JSON 形态、`#[cfg(test)]` 后夹属性时排除失效 | **fixed**：①`A2A-SECRETS-ALLOW` 必须带工单号（`A2A-SECRETS-ALLOW(S6-05)` / `(TICKET-123)`），裸标记照常报 finding 并在规则名后标 `allow-marker-without-ticket`；②`grep` 加 `-i`；③新增 `json-key-literal` 规则；④awk 的 pending 状态允许连续属性行，`#[cfg(test)]` + `#[allow(…)]` + `mod tests` 的写法现在能正确整段排除 |
| S-39 | **S6-11（低）** 审计脚本未接 CI | **fixed**：`compile-check.yml` 的 gates 作业新增一步 `bash scripts/audit-secrets.sh`（**必须 bash**：脚本用了 `read -d ''` 与进程替换，`sh`/dash 会解析失败） |

> 审计脚本接 CI 后唯一那处命中已经收口：`preflight.rs` 的裸
> `A2A-SECRETS-ALLOW` 补上了工单号（`A2A-SECRETS-ALLOW(S6-05)`），
> `compile-check` 在 `34994ceb`（2026-12-10）上 `run gates` 与 `audit secrets` 两步都是绿的，
> `security gates` 不再红。

## 新增（S-40 · API Key 显式角色）

| ID | 项 | 状态 |
|---|---|---|
| S-40 | **「一把没设任何限制的网关 Key」= 管理员**：`KeyScope::is_restricted()` 只看 provider/model 白名单、用量限额、并发上限；新建 Key 这四项默认全空 → 判为 unrestricted → 能改 profiles，还能进 `/api/keys`、`/api/config`、`/api/accounts`（这三处没有二次闸门）。终端用户手里那种「只用来调模型」的 Key 实际拿到了管理面 | **fixed**：API Key 增加**显式角色**（schema **v50**），管理面准入只认会话或 `role=admin` 的 Key。**升级兼容复核 R1 发现 v50 引入新的提权（受限老 Key 被回填成 `admin`），已由 schema v51 纠正**，见下方「升级兼容复核 R1」。**S-41 起受限判据为六维**（上游 v3.6.6 追加 `allowedAccounts` / `allowedRoutingGroups`，本仓库 v51 判据已补齐），见下方维度表与 S-41。 |

### 权限矩阵（S-40，与 `core::key_scope` 模块头同步维护）

| 身份 | 模型端点 | `/api/profiles` 读 | `/api/profiles` 写 | `/api/plugin-store/*` 读 | `/api/plugin-store/*` 写 | `/api/keys`、`/api/config`、`/api/accounts` | 其余 `/api/*` |
|---|---|---|---|---|---|---|---|
| 管理员会话（面板 cookie / `x-panel-token` / 桌面壳本机会话） | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `role=admin` 的网关 Key | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| 环境变量 Key（`AGENT2API_PROXY_API_KEY`，视为 admin） | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `role=user` 的网关 Key（新建默认） | ✅ | ✅ | **403** | ✅ | **403** | **403** | **403** |

判定点（三处，口径一致，都读 `key_scope::effective_role`）：
- `http::require_api_key`：按方法与路径收紧（`user_key_may_access` 是 `role=user`
  在管理面上的**全部**例外：模型端点 + `/api/profiles` 读 + `/api/plugin-store/*` 读）；
- `api::profiles::guard`：写 = 会话或 `role=admin`；
- `api::plugin_store`：写 = 会话或 `role=admin`（`role=user` 与匿名都 403）。
另外 `api::panel_events::authorized` 与 `api::plugin_desktop_launch::resolve_caller`
也从「没限制」改成「显式 admin」。

#### 「受限」的六个维度（S-40 判定口径；与 `core::key_scope` 模块头同步）

管理面准入判的是**角色**，不是「有没有设限制」；但这张表决定 v51 把哪些老 Key 降回
`user`，所以两个判据必须逐维一致 —— `KeyScope::is_restricted()` 与
`core::api_keys::key_object_is_restricted` 认的是同一组维度：

| # | 维度 | 落盘字段（`kv.apiKeys`） | 运行时判据 | 空 / 缺失的含义 | 管理面（`role=user` 时） |
|---|---|---|---|---|---|
| 1 | 提供商 | `allowedProviders` | `restricts_providers()` | 不限制 | 403（`/api/keys`、`/api/config`、`/api/accounts` 一律拒绝） |
| 2 | **指定账号** | `allowedAccounts` | `restricts_accounts()`（记录侧只看本字段） | 不限制 | 同上 |
| 3 | **路由组** | `allowedRoutingGroups` | `restricts_routing_groups()` | 不限制 | 同上 |
| 4 | 模型 | `allowedModels` | `restricts_models()` | 不限制 | 同上 |
| 5 | 用量 | `usageLimit`（四项上限至少一个正数） | `restricts_usage()` | 不限制 | 同上 |
| 6 | 并发 | `maxConcurrent`（正整数） | `restricts_concurrency()` | 不限制 | 同上 |

第 2 / 3 维是上游 v3.6.6 新加进 `is_restricted()` 的；本仓库的 v51 判据起初漏了
这两维（**S-41**：只被它们限制的老 Key 保持 `admin` = 升级即提权），已补齐。
`restricts_accounts()` 额外含**请求级**的 `account_id`（图片请求被钉在单个账号上），
落盘记录里没有这个字段，所以迁移侧只判 `allowedAccounts` —— 差别在「记录能表达
什么」，不在判据。

### 迁移与兼容

- schema **v50**：`kv.apiKeys` 里每条老 Key 补 `"role":"admin"`（**不是** `ALTER TABLE`——
  本仓库的 Key 注册表是 `kv` 里的 JSON 数组，`schema_api_key_usage.sql` 只是按 key id 的
  用量台账）。幂等：已有 `role` 的条目一个字节都不动。
- schema **v51**（R1 纠正）：`role=admin` 且**实际带模型侧限制**的条目改写 `role=user`；
  无限制的老 Key 保持 `admin`（详见下一节）。幂等：`role=user` / 缺 `role` 的条目不碰。
- 读侧 **fail-closed**：`role` 缺失 / `null` / 空串 / 未知值一律按 `user` 读
  （`KeyRole::from_stored`，管理面 403）；schema **v52** 按实际限制补显式值
  （受限 → `user`，否则 → `admin`）。`kv.apiKeys` 之外的三条来源见下面
  「配置 / 云同步来源的归一化」。
- 新建缺省 `user`（`api::keys_api::create_key`），UI 上给「权限」选择，默认「仅调用模型」。

### 配置 / 云同步来源的归一化（v52 的补收口，S-40 / S-41 共用）

v50–v52 只看得见 `kv.apiKeys`。`role` 缺失的条目还有三条路**绕开迁移**，读侧 fail-closed
判 `user` → **管理面 403、模型测试 403**；更糟的是任何写路径回写
（`ApiKeyEntry::to_value` 写的是显式 `"role":"user"`）会把错误角色**固化**下来
（启动期的 `account_bootstrap` 就会命中 `encrypt_legacy_keys` 那条）：

| # | 来源 | 为什么绕开迁移 | 收口点 |
|---|---|---|---|
| 1 | `config.json` 形态 | 配置在迁移**之后**才由 `POST /api/upgrade/run` 导入 `kv`（`db/migrate/config.rs`），导入的条目永远不会被 v50–v52 看到 | `config::normalize_api_key_roles()`：`config::init` 发布快照后调一次；`run_upgrade` 在 `run_legacy_migrations` 成功、`config::reload()` 之后、`account_bootstrap::run` **之前**调同一个函数（顺序不能反：后者会把读侧结果回写固化） |
| 2 | 云同步快照恢复 | `core/cloud_sync/snapshot.rs` 的 `apply_conn` 直接 `INSERT INTO kv … ON CONFLICT DO UPDATE`，不经过迁移 | `apply_conn` 写库前对 `apiKeys` 调同一份规则（`normalized_api_keys_value`） |
| 3 | 手改库 / 旧备份落成 `config.json` 形态 | 同 (1)：文件形态的配置进来时迁移已经跑完 | 同 (1)（下次启动 `config::init` 即收口） |

规则只有一份：`core::api_keys::normalize_missing_roles`（`normalize_api_keys_value` /
`normalize_missing_roles_in_raw` 是「数组」「整份 raw」两种形状的薄包装）。schema v52
现在**直接调它**，`db/schema.rs` 里那份重复实现（`is_readable_role`）已删除 —— 判据与
方向只有一处定义，改维度只改这里。具体规则：`role` 是合法值（`user` / `admin`，大小写
与两端空白不计）**一个字节都不改**；读不出来的值按 `key_object_is_restricted` 的六维
判据补 —— 受限 → `user`，否则 → `admin`。

**幂等是硬要求**：没有需要归一化的条目时**一个字节都不写**（不发 UPDATE、不重新发布、
不给云同步发信号）；同一份数据重复调用不改写已合法条目、落盘字节不变。

### 升级兼容复核 R1（v51 · 受限老 Key 必须降级）

**结论先说**：老 Key 升级后默认 `admin` 是**有意的兼容取舍**（无限制的老 Key 升级前
本来就能管管理面，静默降权会让终端模型调用 401、脚本 403）；但**受限的老 Key 必须
降级**——它们升级前访问管理面是 403，`admin` 对它们从来不是「既有行为」，而是 v50
新造出来的权限。

- **问题（高危）**：v50 的一次性回填把**所有**缺 `role` 的旧 Key 写成 `admin`，
  但旧 Key 里有大量**受限 Key**（带 `allowedProviders` / `allowedAccounts` /
  `allowedRoutingGroups` / `allowedModels` / 用量限额 / 并发上限）。这类 Key 在升级前
  被 `KeyScope::is_restricted()` 挡在管理面之外（403），
  升级后却变成管理员：可读写 `/api/config`、`/api/keys`、`/api/accounts`、
  `/api/profiles`。这是**升级引入的权限提升**，不是 S-40 的既有缺陷。
- **v50 的原始口径（保留原样，不回收）**：缺 `role` 的老 Key 一律补 `admin`，
  读侧对缺失 `role` 也兜底 `admin`。它对**无限制**的 Key 成立。
- **v51 的纠正**：对 `kv.apiKeys` 里 `role=admin` 且实际带限制的条目改写 `role=user`。
  判据与运行时**逐维同源**：`core::api_keys::key_object_is_restricted` 认的六维与
  `KeyScope::is_restricted()` 完全一致 —— 提供商 / 指定账号 / 路由组 / 模型四个白名单
  任一非空、用量限额生效（四项上限至少一个正数）、`maxConcurrent` 为正整数。
  `allowedProviders: []`、`allowedAccounts: []`、`allowedRoutingGroups: []`、
  `allowedModels: []`、`usageLimit: null`、四项全零、`maxConcurrent: 0` 都算
  **不限制**，保持 `admin`。**账号 / 路由组两维是 S-41 补齐的**（补之前只被这两维
  限制的老 Key 保持 `admin`，即升级即提权），详见下方 S-41。
- **为什么按「admin 且受限」判，而不是按「v50 写过」判**：v50 是纯批量写入，落盘后
  无法区分它写的 `admin` 与用户在 v50 上手工授的 `admin`，而两者在受限 Key 上恰好是
  同一种越权形态。代价：**在 v50 上手工给受限 Key 授过 `admin` 的部署会被降权**，
  升级后由管理员重新授权即可（v51 只跑一次，重新授权不会被改回）。
- **幂等与容错**：已降权（`user`）或没有 `role` 的条目不碰，重跑不命中、不发 UPDATE、
  落盘字节不变；`kv` 无 `apiKeys` 键直接返回；JSON 解析失败不阻断启动（与 v50 同口径：
  读侧本来就会退回空表，下一次保存以合法形态覆盖）。
- **已知残留（已由 v52 + 三个收口点关闭）**：读侧对**缺失** `role` 已改为 fail-closed 的
  `user`（`KeyRole::from_stored`），v52 按实际限制补显式值（受限 → `user`，否则 → `admin`）；
  `config.json` 导入 / 云同步快照 / 旧备份这三条绕开迁移的来源由
  `core::api_keys::normalize_missing_roles` 在各自收口点补做，见上面
  「配置 / 云同步来源的归一化」。

### 显式取舍

- **环境变量 Key = admin**：兼容模式下（`AGENT2API_PROXY_API_KEY` 预置、不注册管理员）
  脚本与桌面壳拿这把 Key 调管理面，判成 user 会把它挡死。代价是「拿到环境变量 Key
  等于拿到管理员」，运维必须把它当管理员凭证保管。
- **`role=admin` 的 Key 可写插件商店**：写插件 = 宿主代码执行，而本轮矩阵把
  `role=admin` 与管理员会话定为同级。旧版写插件只认会话，这是一处**放松**，
  换来的是矩阵的一致性（否则「管理面读写全通」要开第二份例外清单）。

### 单测（Rust，未在本次环境运行，见 REPORT 的 `NOT RUN`）

- `core::key_scope` 判据：`effective_role(None) == Admin`（环境变量 Key）
- `db::schema_tests::v50_backfills_admin_role_for_existing_keys_without_touching_their_fields`
  （单跑 v50 步骤：老 Key → admin、已有 role 不被打回、其余字段不变、重跑幂等；
  版本断言移到 v51 的测试里，因为 v51 会接着把受限条目降回 `user`）
- `db::schema_tests::v51_demotes_legacy_key_restricted_by_allowed_models`
  （R1：带 `allowedModels` 的老 Key 升级后是 `user`，其余字段原样保留）
- `db::schema_tests::v51_keeps_unrestricted_legacy_key_as_admin`
  （R1：无限制 / 空数组 / `usageLimit: null` / 全零 / `maxConcurrent: 0` 的老 Key 保持 `admin`）
- `db::schema_tests::v51_does_not_re_promote_key_already_set_to_user`
  （R1：手工设成 `user` 的条目不被改回，无论是否受限）
- `db::schema_tests::v51_demotes_legacy_key_restricted_by_any_model_side_dimension`
  （R1：`allowedProviders` / `usageLimit` / `maxConcurrent` 任一维度都触发降权）
- `db::schema_tests::v51_demotes_legacy_key_restricted_by_allowed_accounts`
  （S-41：只被 `allowedAccounts` 限制的老 Key 升级后是 `user`，其余字段原样）
- `db::schema_tests::v51_demotes_legacy_key_restricted_by_allowed_routing_groups`
  （S-41：只被 `allowedRoutingGroups` 限制的老 Key 升级后是 `user`）
- `db::schema_tests::v51_keeps_legacy_key_as_admin_when_account_and_group_dimensions_are_empty`
  （S-41：两维缺失 / `[]` / `null` / 空白项 / 非字符串 / 非数组脏值都算不限制 → `admin`）
- `db::schema_tests::v51_four_whitelist_dimension_matrix_matches_runtime_is_restricted`
  （S-41：四个白名单维度单维 × 两两组合 × 全开共 11 格全部降权，且每格断言
  `key_object_is_restricted` == `KeyScope::from_allowlists_full(..).is_restricted()`，
  两侧维度集合一旦漂移即红）
- `db::schema_tests::v51_account_and_group_matrix_demotes_every_combination`
  （S-41：账号 / 路由组单独、同时、与用量 / 并发 / 提供商叠加、六维全开共 7 格全部降权）
- `db::schema_tests::v51_demotion_is_idempotent_and_does_not_rewrite_storage`
  （R1：重跑不命中、`total_changes` 不增、落盘字节不变）
- `api::profiles::tests::may_proceed_matrix` / `user_key_denial_mentions_the_key_not_the_login`
- `api::plugin_store::tests::user_key_cannot_write` / `admin_key_is_a_write_credential` /
  `anonymous_write_is_forbidden` / `session_write_is_allowed`
- `api::keys_api::tests::key_roles_gate_management_surface`（新建默认 user、user 对
  profiles 读 200 / 写 403、keys·config·accounts 全 403、plugin-store 只读、admin 全通）
- `api::keys_api::tests::env_key_is_admin_for_management_surface`
- `db::schema_tests::normalize_missing_roles_follows_the_six_dimension_matrix`
  （六维矩阵：任一维命中 → `user`、六维全空 → `admin`、显式合法值不动、重复调用幂等；
  每格同时断言 `key_object_is_restricted` 为真，判据漂移即红）
- `db::schema_tests::imported_config_keys_get_their_roles_normalized_before_reading`
  （真实升级链 `config.json → kv → reload → config::normalize_api_key_roles`：受限
  老 Key 读成 `user`、无限制老 Key 读成 `admin`，第二次调用不命中、落盘字节不变）
- `core::cloud_sync::snapshot::tests::apply_normalizes_missing_key_roles_before_commit`
  （云同步恢复：缺 `role` 的受限 Key → `user`、无限制 → `admin`、显式 `admin` 不降权；
  同一份快照重复应用，落库字节逐字相同）

## 新增（S-41 · v51 受限判据补齐账号 / 路由组两维）

| ID | 项 | 状态 |
|---|---|---|
| S-41 | **升级即提权：v51 的受限判据漏了 `allowedAccounts` / `allowedRoutingGroups`**。上游 v3.6.6 给网关 Key 新增这两个限制维度，并已把它们算进 `KeyScope::is_restricted()`（`core/key_scope.rs`），但 v51 迁移用的 `core::api_keys::key_object_is_restricted`（`core/api_keys.rs`）只查 `allowedProviders` / `allowedModels` / `usageLimit` / `maxConcurrent`，注释却写着「与 `KeyScope::is_restricted()` 逐条对齐」。后果：**只**被账号或路由组限制的老 Key（来自上游 3.6.6 的库、或恢复的旧配置）在 v50 回填后保持 `admin`，v51 判成「不受限」不再降级 → 升级后即可读写 `/api/keys`、`/api/config`、`/api/accounts` | **fixed**：判据补齐两维（解析复用读侧 `exact_string_list`，空数组 / `null` / 非数组一律算不限制），注释改为逐维对照表并写明「新增维度必须同步」。**不新增 schema 版本**：仓库没有任何 release / tag 载过 v51（最高 tag `v3.6.4`，v51 只在未发布主线），修正随同一版 v51 一起发；已停在 51 的库见下方「残留」。文件：`core/api_keys.rs`（判据 + 注释）、`db/schema.rs`（仅 v51 注释）、`db/schema_tests.rs`（5 条新单测）。 |

### 判据对齐：修前 / 修后逐维对照

| # | 维度 | 落盘字段（`kv.apiKeys`） | `KeyScope::is_restricted()`（上游 3.6.6 起） | `key_object_is_restricted` 修前 | 修后 |
|---|---|---|---|---|---|
| 1 | 提供商 | `allowedProviders` | ✅ `restricts_providers()` | ✅ | ✅ |
| 2 | **指定账号** | `allowedAccounts` | ✅ `restricts_accounts()` | **❌ 漏（本次修）** | ✅ |
| 3 | **路由组** | `allowedRoutingGroups` | ✅ `restricts_routing_groups()` | **❌ 漏（本次修）** | ✅ |
| 4 | 模型 | `allowedModels` | ✅ `restricts_models()` | ✅ | ✅ |
| 5 | 用量 | `usageLimit` | ✅ `restricts_usage()` | ✅ | ✅ |
| 6 | 并发 | `maxConcurrent` | ✅ `restricts_concurrency()` | ✅ | ✅ |

- 修前：2 + 3 任一为「限制」且其余四维全空 → 判成**不受限** → v51 不降级 → 保持 `admin`。
- 修后：六维任一非空/生效 → 判成**受限** → v51 降为 `user`；六维全空 → 保持 `admin`。
- 唯一的非逐字对应：`restricts_accounts()` 还含**请求级** `account_id`（图片请求被
  `restrict_image_target` 钉在单账号上）。落盘记录没有这个字段，迁移侧只判
  `allowedAccounts`；差别在「记录能表达什么」，不在判据。

### 同一份判据也用在这三处（S-41 的补收口）

`key_object_is_restricted` 的六维判据现在不只是 v51 在用：schema v52 与
`core::api_keys::normalize_missing_roles` 都调它，而后者由三个收口点调用
（`config.json` 导入后的配置发布、云同步快照恢复、`config::init` 的配置发布）——
「受限 → `user`、否则 → `admin`」这条规则在**所有**来源上一致。好处是判据再漂移
（像 S-41 那样漏一维）不会只错在迁移里：迁移、配置、云同步会同时错，测试矩阵也会
同时红；坏处是这三处都依赖同一个判据，所以**新增限制维度时必须回来改这一处**。
来源与收口点的完整对照见 S-40 的「配置 / 云同步来源的归一化」。

### 单测（本次新增 5 条，全部在 `db/schema_tests.rs`）

- `v51_demotes_legacy_key_restricted_by_allowed_accounts` —— ①只被 `allowedAccounts` 限制 → `user`，其余字段原样
- `v51_demotes_legacy_key_restricted_by_allowed_routing_groups` —— ②只被 `allowedRoutingGroups` 限制 → `user`
- `v51_keeps_legacy_key_as_admin_when_account_and_group_dimensions_are_empty` —— ③两维缺失 / `[]` / `null` / 空白项 / 非字符串 / 非数组脏值 → 保持 `admin`
- `v51_four_whitelist_dimension_matrix_matches_runtime_is_restricted` —— ④四维白名单矩阵：4 单维 + 6 两两组合 + 全开共 11 格全部降权，**每格同时断言** `key_object_is_restricted(json) == KeyScope::from_allowlists_full(..).is_restricted()`（两侧维度集合漂移即红）
- `v51_account_and_group_matrix_demotes_every_combination` —— ⑤账号 / 路由组两维矩阵：单独、同时、与用量 / 并发 / 提供商叠加、六维全开共 7 格全部降权

### 未验证（NOT RUN）

本环境**无 cargo**，`cargo test` / `cargo check` 一条都没跑（CI 按任务要求也未触发）。
已做的是人工核对：判据语义与 `KeyScope::is_restricted()` 逐维对照、`db/schema.rs` 的
`is_admin_role` 与 `key_object_is_restricted` 调用点未改、括号配平（见 commit 说明）。
编译期风险点：新增用例用了 `crate::server::core::key_scope::KeyScope` 与
`serde_json::json!`，两者在 `db` 模块内均可见（`core::key_scope` 是 `pub mod`）。

### 残留（开放项，不影响本次修复）

- **已停在 schema 51 的库不会重跑 v51**。不加 v52 的理由：v51 的口径是「只跑一次」，
  管理员事后重新授成 `admin` 的受限 Key 不会被改回去；再加一版重跑会把这类**有意
  授权**又降下去，代价大于收益。而仓库没有任何 release / tag 载过 v51，能停在 51 的
  只可能是跑了未发布构建的机器。
  这类库用只读 SQL 自查（`{config_dir}/agent2api.db`，`sqlite3` 命令行）：

  ```sql
  SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.role')
  FROM kv, json_each(kv.value) AS j
  WHERE kv.key = 'apiKeys'
    AND json_extract(j.value, '$.role') = 'admin'
    AND (json_array_length(COALESCE(json_extract(j.value, '$.allowedAccounts'), '[]')) > 0
      OR json_array_length(COALESCE(json_extract(j.value, '$.allowedRoutingGroups'), '[]')) > 0);
  ```

  命中项在管理页把角色改回「仅调用模型」（`user`）即可。这是**粗筛**：它按「字段非空」
  判，不排除只含空白项的数组（迁移侧会把这类读成不限制）。
- 读侧对**缺失** `role` 已改为 fail-closed 的 `user`，v52 与三个收口点
  （`config::normalize_api_key_roles` / 云同步 `apply_conn`）按实际限制补显式值 ——
  与 R1 的既有残留同一条，**已关闭**，详见 S-40 的「配置 / 云同步来源的归一化」。
  仍**不**补跑 v51 的降权：已停在 51 的库不会重跑，管理员事后授回的 `admin` 不会被
  改回去（这是 v52 只归一化「读不出来的值」的前提）。
