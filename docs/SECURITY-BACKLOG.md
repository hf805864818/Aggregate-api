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
| S-32 | `/api/profiles*` 走面板认证，但**不校验**调用者是否有权改写接入方式（单管理员形态下等价） | **fixed**：判定集中在 `server/src/server/api/profiles.rs` 的 `guard` / `resolve_actor` / `may_proceed`，路由经 `api::profiles::router()` 挂载。**读写分级（S6-07 修订）**：读 = 任意已认证；**写 = 面板管理员会话 / 桌面壳本机会话，或不受限网关 Key**（`KeyScope` 为空或未设任何限制，含兼容模式下 `AGENT2API_PROXY_API_KEY` 预置的环境变量 Key）——兼容模式没有管理员会话，脚本拿的就是那把 Key，只认会话会把它挡死。受限 Key（`KeyScope::is_restricted`）仍 403，与 `http::require_api_key` 里那条 `management_access_denied` 同一口径。单测：`may_proceed_matrix`（会话 / 不受限 Key 读写全通，受限 Key 只读）与 `restricted_denial_mentions_the_key_not_the_login` |

## 新增（S6 · 移动端与日志安全收口）

| ID | 项 | 状态 |
|---|---|---|
| S-33 | 日志脱敏：新增 `logging::redact`（**S6-04 起**：短于 16 位整串打码，≥16 位只保留后 4 位，不再保留头 4 位）与 `redact_query` / `redact_url` / `redact_text` 三个派生入口；已接入 **6 处**高风险调用点：入站 query（`http.rs` 的 verbose 请求行）、网页登录 URL（`api/session.rs`）、上游错误体（`core/upstream/error_policy_send.rs`）、模型错误体（`api/chat.rs` 一处、`api/protocol.rs` 两处）。单测：`redact_keeps_tail_four_only`、`redact_masks_short_values_entirely`、`redact_url_masks_userinfo_password_entirely`、`redact_url_masks_userinfo_without_password`、`redact_url_masks_credentials_and_sensitive_query`、`redact_text_masks_bearer_and_prefixed_keys`，以及 S6-01 的六条 JSON 单测（见下方 S-34）。配套只读审计脚本 `scripts/audit-secrets.sh`（扫 `api_key = "..."` / JSON 键值 / `Bearer` / `sk-` / `ghp_`，已排除测试代码；**S6-11 起**由 `compile-check.yml` 的 gates 作业以 `bash` 调用）。**未覆盖**：`log_event` 的结构化 `data` 字段、插件进程 stdout/stderr、`web_shim` 浏览器 console、`debug_traffic`（自带 `[redacted]` 规则，未复用 `logging::redact` 实现） | mitigated（6 个入口已收口；上述四类入口仍靠各自既有规则或不做脱敏） |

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
| S-40 | **「一把没设任何限制的网关 Key」= 管理员**：`KeyScope::is_restricted()` 只看 provider/model 白名单、用量限额、并发上限；新建 Key 这四项默认全空 → 判为 unrestricted → 能改 profiles，还能进 `/api/keys`、`/api/config`、`/api/accounts`（这三处没有二次闸门）。终端用户手里那种「只用来调模型」的 Key 实际拿到了管理面 | **fixed**：API Key 增加**显式角色**（schema **v50**），管理面准入只认会话或 `role=admin` 的 Key。**升级兼容复核 R1 发现 v50 引入新的提权（受限老 Key 被回填成 `admin`），已由 schema v51 纠正**，见下方「升级兼容复核 R1」。 |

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

### 迁移与兼容

- schema **v50**：`kv.apiKeys` 里每条老 Key 补 `"role":"admin"`（**不是** `ALTER TABLE`——
  本仓库的 Key 注册表是 `kv` 里的 JSON 数组，`schema_api_key_usage.sql` 只是按 key id 的
  用量台账）。幂等：已有 `role` 的条目一个字节都不动。
- schema **v51**（R1 纠正）：`role=admin` 且**实际带模型侧限制**的条目改写 `role=user`；
  无限制的老 Key 保持 `admin`（详见下一节）。幂等：`role=user` / 缺 `role` 的条目不碰。
- 读侧兜底：`role` 缺失 / 未知值 → `admin`（配置文件形态、旧备份恢复都可能没有这一列）。
- 新建缺省 `user`（`api::keys_api::create_key`），UI 上给「权限」选择，默认「仅调用模型」。

### 升级兼容复核 R1（v51 · 受限老 Key 必须降级）

**结论先说**：老 Key 升级后默认 `admin` 是**有意的兼容取舍**（无限制的老 Key 升级前
本来就能管管理面，静默降权会让终端模型调用 401、脚本 403）；但**受限的老 Key 必须
降级**——它们升级前访问管理面是 403，`admin` 对它们从来不是「既有行为」，而是 v50
新造出来的权限。

- **问题（高危）**：v50 的一次性回填把**所有**缺 `role` 的旧 Key 写成 `admin`，
  但旧 Key 里有大量**受限 Key**（带 `allowedProviders` / `allowedModels` / 用量限额 /
  并发上限）。这类 Key 在升级前被 `KeyScope::is_restricted()` 挡在管理面之外（403），
  升级后却变成管理员：可读写 `/api/config`、`/api/keys`、`/api/accounts`、
  `/api/profiles`。这是**升级引入的权限提升**，不是 S-40 的既有缺陷。
- **v50 的原始口径（保留原样，不回收）**：缺 `role` 的老 Key 一律补 `admin`，
  读侧对缺失 `role` 也兜底 `admin`。它对**无限制**的 Key 成立。
- **v51 的纠正**：对 `kv.apiKeys` 里 `role=admin` 且实际带限制的条目改写 `role=user`。
  判据与运行时**同源**：`core::api_keys::key_object_is_restricted`
  （白名单非空 / 用量限额生效（四项上限至少一个正数）/ `maxConcurrent` 为正整数），
  与 `KeyScope::is_restricted()` 一致；`allowedProviders: []`、`allowedModels: []`、
  `usageLimit: null`、四项全零、`maxConcurrent: 0` 都算**不限制**，保持 `admin`。
- **为什么按「admin 且受限」判，而不是按「v50 写过」判**：v50 是纯批量写入，落盘后
  无法区分它写的 `admin` 与用户在 v50 上手工授的 `admin`，而两者在受限 Key 上恰好是
  同一种越权形态。代价：**在 v50 上手工给受限 Key 授过 `admin` 的部署会被降权**，
  升级后由管理员重新授权即可（v51 只跑一次，重新授权不会被改回）。
- **幂等与容错**：已降权（`user`）或没有 `role` 的条目不碰，重跑不命中、不发 UPDATE、
  落盘字节不变；`kv` 无 `apiKeys` 键直接返回；JSON 解析失败不阻断启动（与 v50 同口径：
  读侧本来就会退回空表，下一次保存以合法形态覆盖）。
- **已知残留（不在本次范围）**：读侧对**缺失** `role` 仍兜底 `admin`（配置文件形态 /
  旧备份恢复）。v51 只处理库内已写成 `admin` 的条目；升级后又手工还原旧配置、使受限
  Key 缺 `role` 的场景仍按 `admin` 放行，后续单列。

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
- `db::schema_tests::v51_demotion_is_idempotent_and_does_not_rewrite_storage`
  （R1：重跑不命中、`total_changes` 不增、落盘字节不变）
- `api::profiles::tests::may_proceed_matrix` / `user_key_denial_mentions_the_key_not_the_login`
- `api::plugin_store::tests::user_key_cannot_write` / `admin_key_is_a_write_credential` /
  `anonymous_write_is_forbidden` / `session_write_is_allowed`
- `api::keys_api::tests::key_roles_gate_management_surface`（新建默认 user、user 对
  profiles 读 200 / 写 403、keys·config·accounts 全 403、plugin-store 只读、admin 全通）
- `api::keys_api::tests::env_key_is_admin_for_management_surface`
