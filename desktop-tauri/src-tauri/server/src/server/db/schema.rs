//! 建表 DDL 与 schema 版本管理（`PRAGMA user_version` 逐版本升级）。
//!
//! ── 为什么自己写十几行而不用 rusqlite_migration ─────────────
//! 迁移库解决的通用问题是「一堆版本文件 + 校验和 + 回滚 + 断点续跑」。本项目
//! 的表**一共 6 张、只增不改**（旧列不删、新列靠可空的 `data` JSON 兜底），
//! 版本推进就是「比大小 → 跑 DDL → 写版本号」三步。引入第三方迁移框架会带来：
//! 一个新依赖、一套它自己的版本表（与 `user_version` 二选一，反而多一份状态）、
//! 以及「框架怎么理解我们的幂等语义」这类需要读源码才能确认的事。十几行确定性
//! 代码可以逐行看懂、出错时能直接对着库文件查，符合本项目一贯取向。
//!
//! ── 为什么全部 DDL 集中在本文件 ─────────────────────────────
//! 表结构是**跨 store 的公共契约**：写侧（各 store 的接线切片）与读侧（API）
//! 分属不同文件、不同任务，两边的字段口径必须有一处唯一的事实来源。字段散在
//! 各 store 的 `CREATE TABLE` 里，加一列就会出现「谁先建谁生效」的库文件差异
//! （同一个版本，A 机器建的库有这列、B 机器没有）。集中之后「库长什么样」只
//! 用读这一个文件。
//!
//! ── 版本推进方式 ────────────────────────────────────────────
//! 读 `user_version`（默认 0 = 全新库），对它到 [`SCHEMA_VERSION`] 之间的
//! 每个版本按序调用 [`apply_version`]，最后把 `user_version` 写成
//! [`SCHEMA_VERSION`]。**每推一个版本都是一个独立事务**（DDL 与版本号一起
//! 提交）：中途失败时已完成的那几个版本保留、最后一个整体回滚，下次启动从
//! 落库的版本号继续 —— 不会出现「表建了一半但版本号已经写新」的错位。
//!
//! ── 为什么所有语句都带 IF NOT EXISTS ────────────────────────
//! 版本号是**唯一**的推进依据，但现实里存在「表已经在了、版本号却是 0」的
//! 情形：用户手工拷过库文件、或者从旧版本二进制回退再前进。DDL 幂等之后这种
//! 库能直接跑过去（缺的补上、有的跳过），而不是在启动时报一句
//! 「table already exists」把用户挡在门外。
//!
//! ── kv 表的键命名规范（后续切片按此约定往里写）──────────────
//! `kv` 是「不属于某张实体表的零散持久状态」的落点，键分两类：
//!   - **网关配置（原 `config.json`）的顶层键直接用键名**，一字不改：
//!     `apiKeys`、`modelRules`、`logRetentionDays`、`debugMode`……
//!     为什么保留原名而不是改成 snake_case：这些名字同时是 **HTTP API 的
//!     契约**（`GET /api/config` 的响应体、前端 `config.X` 的读法），改名会
//!     让前端、账号迁移、模型规则三处同时受影响；数据库的列名与 JSON 键
//!     一一对应，排障时能直接把库里的值贴进配置文件比对。
//!     值的形态也与配置文件一致：**值就是那段 JSON**（标量存 `"30"`、
//!     对象存 `{...}`、数组存 `[...]`），所以 `config.json` → `kv` 的迁移
//!     是「顶层键逐个搬」，不需要为每种类型单独定编码。
//!   - **其它零散状态用固定名**（驼峰，与前面同类）：见 [`RESERVED_KV_KEYS`]。
//!     注意 `desktopSettings` 存的是**整份**设置对象而不是拆成多个键 ——
//!     桌面设置是壳侧 `settings.rs` 的整体读写单元（前端一次 `PUT` 整份），
//!     拆键会让「一次写入」变成多行更新，徒增事务与冲突面。
//!
//! ── 两类键名为什么绝不能相撞（T7 起这是一条硬约束）──────────
//! `config.json` 进了 `kv` 之后，「哪些行属于配置」不再由**表的边界**表达
//! （改造前配置独占一个文件），而是由键名是否落在 [`RESERVED_KV_KEYS`] 里
//! 区分。`config::save_raw` 的「删除已不存在的键」要按这个集合做排除 ——
//! 配置项的名字若与某个固定键撞了，写一次配置就会把那份状态**删掉**
//! （比如配置里出现 `desktopSettings`，用户改一次 API Key 就丢了桌面设置）。
//! 当前配置项（`apiKeys` / `modelRules` / `logRetentionDays` / `debugMode` /
//! `sanitizeBlacklistFingerprints` / `promptMode` / `promptFile` /
//! `scheduledTasks` / `autoCheckin` / `locale` / `lastRequestModel` /
//! `providerRoute` / `updateProxy` / `updateBeta` / 三个 `*Dir` / 三个 `*RetentionDays` /
//! 三个 `retry*` / 六条 `scheduledTasks.*` 子键 / 三个 `*Imported` 标记 /
//! 旧字段 `apiKey`）与固定键**无冲突**，逐项核对过（全仓 `update_raw_field` /
//! `raw.insert` / `KEY_*` 常量的取值集合 vs 下面的 `RESERVED_KV_KEYS`）。
//! 后加固定键名时**必须**回来核对一次：撞名的代价是用户的配置或状态被静默
//! 覆盖，而两处代码离得很远（一个在本文件，一个在使用方）。

use rusqlite::{Connection, OptionalExtension};

#[cfg(test)]
#[path = "schema_tests.rs"]
mod tests;

#[path = "schema_local_direct_v36.rs"]
mod local_direct_v36;

/// `kv` 表里**不属于网关配置**的固定键名（模块头「两类键名绝不能相撞」讲的
/// 就是它与配置顶层键的关系）。
///
/// 为什么要有一份集中清单：`config::save_raw` 必须知道「哪些行不归我管」，
/// 才能在写配置时把「配置里已删掉的键」精确删掉而不误伤别人的状态。没有这份
/// 清单，那个删除只能放宽成「删掉所有不在新配置里的键」—— 桌面设置、账号
/// 优先级作用域、日志下一个 id 会在用户改一次 API Key 时全部消失。
///
/// 它是**事实来源**：各使用方自己的常量（`logs_store::sql::NEXT_ID_KEY`）
/// 仍是它们各自读写时用的名字，本清单只服务
/// 「配置写侧要排除哪些键」这一个判断。两处若不一致，症状是配置写入误删状态
/// —— 所以新增固定键时**两处都要加**（使用方常量 + 本清单），
/// [`is_reserved`] 是唯一的判断入口。
///
/// 清单里可能有**没有使用方常量**的项（如遗留的 `desensitize`）：那些是
/// 「功能已删、数据留着」的键，登记它们的唯一目的就是让配置写入别去动它。
pub const RESERVED_KV_KEYS: &[&str] = &[
    // 账号优先级的全局作用域（core::account_store::sql）
    // 「Agent」页的用户配置：{ clientId: [Profile] } 整份 JSON 一个键
    // （core::agents）。零散状态，与 desktopSettings 同一类。
    "agentProfiles",
    // 本机编程会话连接设置与加密凭据，不参与配置同步。
    "assistantCoding",
    "assistantCodexLocal",
    "routingProviderCooldowns",
    "priorityScope",
    // 单账号可信版本的本机库代次；仅新内核使用，不从配置或云同步恢复授权。
    "accountCredentialEpoch",
    // 侧边栏布局（core::sidebar_layout）：整份「分组 / 顺序 / 显隐」JSON 一个键。
    // 从前只存浏览器 localStorage，而桌面壳与网页端是两个 origin、localStorage
    // 隔离 —— 于是「在 WebUI 里隐藏的菜单，客户端照旧显示」。落库后两端读同一份。
    // 属于「其它零散状态」：配置写入绝不能动它（否则用户改一次 API Key
    // 侧边栏就退回默认布局）。
    "sidebarLayout",
    // 品牌图片与名称独立保存，避免每次转发克隆整份图片；整库备份仍会保留。
    "panelBranding",
    "advertisementCache",
    // 事件日志的下一个 id 水位（logs_store::sql）
    "logsNextId",
    // 整份桌面设置 JSON（壳侧 settings）—— 一个键而不是拆成三个：
    // 桌面设置是整体读写单元（前端一次 PUT 整份），拆键会让一次写入变成
    // 多行更新，徒增事务与冲突面。
    "desktopSettings",
    "pluginDesktopClients",
    // **遗留**：旧「敏感词脱敏」的整份状态（词表 / 开关 / 作用角色 / 作用提供商）。
    //
    // 那个功能已随规则集换成硬编码指纹脱敏（`core::sanitize`）而整体删除，
    // 这个键**不再有任何读写方**。仍然登记在这里是有意的：它意味着配置写入
    // 不会顺手把这行删掉 —— 老用户库里那份自定义词表原样留着（想查还能
    // `sqlite3` 看），而不是因为改一次 API Key 就静默消失。真要清理时手工
    // 删这一行即可。
    "desensitize",
    // 面板管理员（server::access）：{username, hash} 整份 JSON 一个键 ——
    // 首次部署在面板上注册产生（环境变量预置时优先于它），属于「其它零散
    // 状态」一类：不是配置项，配置写入绝不能动它。
    "panelAdmin",
    // 面板刷新令牌（server::access）：整份记录数组一个键（条目是个位数：
    // 每设备一条活链），轮换/撤销都是整键重写。刷新令牌在库里只存 sha256。
    "panelTokens",
    // 面板 access 会话表（server::access）：与 `panelTokens` 同一形状、同样只存
    // sha256。落库的理由是「重启不该把所有已登录的浏览器打成无效」—— 重启前它们
    // 只在内存，重启后浏览器带着还在的 cookie 撞 401，而 401 又不清 cookie，
    // 现场表现为「同一把对不上任何登录的指纹反复出现几十次」。
    "panelAccessSessions",
    // 面板登录防爆破与 IP 黑名单（server::access::ip_blacklist）：配置、当前封禁列表与递增记录。
    "panelIpBlacklist",
    // 签到活动兑换券的本地匿名客户端标识与领取记录（api::vouchers）。同样属于零散状态，
    // A2A-VOUCHER-KV-FIX：不登记则整份配置写回会把它们当 stale 键删掉。
    "voucherClientId",
    "voucherClaimedMap",
    // 全局 IP 白名单（server::access::ip_whitelist）：开关、生效范围、回环豁免与规则列表。
    "panelIpWhitelist",
    // ALTCHA 机器人校验的 HMAC 密钥（server::altcha）：首次签发 challenge
    // 时生成并落库，只经 HMAC 使用、从不外发。属于「其它零散状态」，
    // 配置写入绝不能动它。
    "panelAltchaSecret",
    // config.json 迁移的完成标记（db::migrate::config）。为什么配置这一项
    // **需要**标记键而其余项不需要：配置项是开放集合，没法问「配置迁过了
    // 没有」（理由与完整论证见 db::migrate::config 的模块头）。
    "configMigrated",
    // 请求明细 / 聚合的迁移完成标记（request_stats::legacy）。
    //
    // 这两项用标记键，而 `logs` / `accounts` / `debug_traffic` 三项不用，
    // 原因是**那三张表有可用的业务主键**（历史行号 / 记录 uuid / 请求关联 id），
    // 「这条已经导过了」能直接由主键判断（`INSERT OR IGNORE`）；而
    // `requests` 的主键是自增 `row_id`（与内容无关）、`id` 列在旧行里可能是
    // 空串，`request_daily` 的 `date` 又会被运行期 UPSERT 改写 —— 都当不了
    // 「这条已经导过了」的判据。完整论证见
    // `request_stats::legacy::MARKER_REQUESTS` 的文档注释。
    //
    // 登记在这里是**必须**的：`config::save_raw` 写配置时要靠本清单排除
    // 「不归我管」的键，漏登记会让用户改一次 API Key 就把这两个标记删掉
    // —— 下次点「升级」会重复导入一遍历史明细。
    "requestsMigrated",
    "dailyMigrated",
    // 模型用量口径订正的完成标记（request_stats::aggregate 的
    // `MODEL_UPSTREAM_MARKER`）—— #139 的根因就是这个键漏登记：
    // 它在 `remap_model_days` 里**直接写库**（与重算同一事务，有意的：
    // 中断后标记必然没写、下次整批重跑），而 `config::init` 把全库读进内存
    // 快照发生在那之前 —— 不登记的话，用户改任意一项配置时 `save_raw` 会把
    // 它当「配置里已删掉的键」清掉，下次启动同一批历史被重算第二遍
    // （日期键未变时是幂等覆盖、静默；变过日期键就留下重复的聚合行）。
    "modelUsageUpstreamRemapped",
    // 远程模型清单的持久化缓存（core::providers::catalog_cache）：整份
    // 「各家上次成功拉到的清单」一个键（十份清单挤一个键的理由见那个模块头）。
    // 属于「其它零散状态」——它不是配置项，配置写入绝不能动它。
    "modelCatalogCache",
    // 后台任务的持久化排期与执行状态（core::task_state）：整份「每条任务的
    // 上次尝试 / 上次成功 / 下次执行 / 失败冷却 / 缓存值」一个键。它替代了
    // 改造前「排期只在内存里、重启即从头」的形态 —— 于是重启不再让
    // GitHub 检查、余额查询、模型刷新、凭证维护各多打一轮上游请求。
    // 属于「其它零散状态」：配置写入绝不能动它（否则排期归零、重启又立刻重跑）。
    "backgroundTaskState",
    // 最近一次损坏任务状态的原文与恢复信息，仅供本机诊断，不参与配置或云同步。
    "backgroundTaskStateRecovery",
    // 旧「定时查询积分」的结果快照（全局任务已退役）：键保留在保留清单里是
    // 刻意的 —— `core::usage_records` 启动时把它的行导入 account_usage_records
    // 表后删除本键；若那次迁移失败，这里不让配置写入把唯一的迁移来源误清掉。
    // 迁移成功后这个键不再出现，条目留在清单里只是防御。
    "usageQuerySnapshot",
    // 出网代理池（core::proxy_pool）：整份 `{items: [...]}` 一个键 ——
    // 「网络代理」页维护的命名代理，账号可按 id 引用。属于「其它零散状态」：
    // 它不是配置项（配置写入绝不能动它，否则用户配好的代理会被改一次 API Key
    // 清空）。条目不落独立表、只整份读写，理由见那个模块头。
    "proxyPool",
    // 测试目标与旧端口范围共存于历史记录，配置写入不能清掉这份数据。
    "proxySettings",
    // 订阅功能已下线；保留旧数据，不因修改网关配置而删除。
    "subscriptions",
    // models.dev 模型元数据的刷新结果（core::model_meta::snapshot）：整份
    // 「上次成功拉到的精简索引」一个键（文件形态与内嵌快照逐字相同，生成口径见
    // `scripts/sync-modelsdev.mjs`）。**不是**配置项 —— 配置写入绝不能动它，
    // 否则用户改一次 API Key 就退回发版时那份更旧的内嵌快照。
    // 与上面的 `modelCatalogCache` 是两码事：那个存各家上游的**模型清单**，
    // 这个存模型的**元数据**（能力位 / 思考档位），刷新链路与失效语义各不同。
    "modelsDevCatalog",
    // 模型计价模块本地缓存（USD→CNY 汇率、models.dev 完整价格索引、历史费用回填标记），不进云同步。
    "fxRateCache",
    "modelsDevProviderPrices",
    "modelPricingBackfilled",
    // 云同步的配置与同步状态（core::cloud_sync）：整份
    // `{provider, webdav:{…}, s3:{…}, syncPassword(信封), enabled, autoSync,
    //   remoteRoot, profile, status:{lastSyncAt, lastSnapshotId, …}}` 一个键。
    //
    // 为什么是保留键而不是配置项：它含**远端凭据**（WebDAV 密码 / S3 Secret
    // Access Key 的密文信封）与同步密码信封，属于「其它零散状态」一类；
    // 更关键的是**它自己不能被云同步上传** —— 否则等于把远端凭据再传到远端，
    // 换机时还会被旧凭据覆盖。保留键的身份让 `cloud_sync::snapshot` 的键筛选
    // 天然排除它，不必再维护一份「别同步这个键」的清单。
    "cloudSync",
    // 上游客户端版本号的持久化缓存、同步排期与手动冷却（core::upstream_versions）。
    // 属于本机同步状态而非配置项；不进云同步，也不能在修改普通配置时被误删。
    "upstreamVersionCache",
    // 脚本插件包与提供商标识的跨机映射（core::plugin_host::script::identities），随云同步迁移。
    "scriptPluginIdentities",
    // 本机直连 Agent 采集配置与目录列表（core::local_direct），属于本机配置，不随网关配置保存被清空。
    "localDirectAgents",
    // 账号预热配置与排期冷却状态（core::account_warmup），不随普通网关配置保存被清空。
    "accountWarmup",
    "accountWarmupState",
    // Codex 重置卡未决兑换记录（防网络超时重试重复扣卡，core::providers::codex_subscription::reset_credits）。
    "codexResetCreditPending",
    // 模型行为指纹持久化探测结果（core::fingerprint::records）：本地探测记录，不进云同步，也不能在保存网关配置时被清空。
    "modelFingerprintRecords",
];

/// 这个键是否属于「其它零散状态」（即不归网关配置管）。
///
/// 唯一入口：`config::save_raw` 用它决定哪些行不参与「删除已不存在的键」。
/// 做成函数而不是让调用方自己 `.contains()`：将来若固定键改成带前缀的命名，
/// 改一处即可（与 `db::migrate` 各迁移项包一层 `sql::has_key` 同一手法）。
pub fn is_reserved(key: &str) -> bool {
    RESERVED_KV_KEYS.contains(&key)
}

/// 当前 schema 版本。加表 / 加列时 +1，并在 [`apply_version`] 里补一个分支。
///
/// 为什么从 1 而不是 0 起步：0 是全新库的初始值，用它当「已是最新版」会让
/// 全新库跳过建表。1 起步后「库里什么都没有」与「schema 版本 1」是两件事。
///
/// ── 版本 2：requests 表加两个 JSON 文本列 ──────────────────────
/// 见 [`V2_SCHEMA`]。新库会按 1 → 2 的顺序跑完（v1 建表时**不含**这两列，
/// 由 v2 的 ALTER 加上），所以「全新库」与「从 v1 升上来的库」最终形态一致 ——
/// 这也是为什么 v1 的 DDL **不**回填这两列：那里改了会让两条路径分叉
/// （新库有列、老库经 ALTER 也有列，但列的定义来源变成两处，下次改动容易漏一处）。
///
/// ── 版本 3：request_raw 表（原始报文，预览对话功能的地基）───────
/// 见 [`V3_SCHEMA`]。与 v2 的差别：这次是**新表**而不是加列，所以走
/// `CREATE TABLE IF NOT EXISTS`（不需要 ALTER，也就不需要「v1 不建、v2 补」
/// 那种两段式）。老库（user_version=2）与全新库都会跑 v3 —— 老库靠这一步
/// 建出表，全新库在 v1 里**也不建**它（定义只有 v3 一处，与 v2 那条
/// 「不要把列塞回 v1」的纪律同理）。
///
/// ── 版本 4：把 v3 的建表语句**再幂等地跑一遍**（存量库修复）──────
/// 见 [`V4_SCHEMA`]。这不是一次结构变更，而是对「版本号写着 3、表却不在」
/// 这类存量库的修复：实测有库 `user_version=3` 却没有 `request_raw`（早期
/// 二进制曾在这个版本号下放过别的 DDL，撞号了）。后果是记账收尾事务里那句
/// `DELETE FROM request_raw` 报「no such table」→ **整个事务回滚** → 明细的
/// 进行中行永远收不了尾（界面上表现为「只有进行中、没有结束」）。
/// v3 的 DDL 本身是 `CREATE TABLE IF NOT EXISTS`，重跑一次零成本：
/// 表在就跳过，表不在就补上，两种库的最终形态一致。
///
/// ── 版本 5：requests 表加两个思考等级列 ──────────────────────
/// 见 [`V5_SCHEMA`]。与 v2 完全同一形态（既有表加列，ALTER 两连）：
/// v1 的 DDL 不回填，两条建库路径（全新库跑 1→5 / 老库从任意版本升上来）
/// 得到同一份表结构。
///
/// ── 版本 6：requests 表加阶段与阶段计时两列 ───────────────────
/// 见 [`V6_SCHEMA`]。同样是既有表加列（ALTER 两连）。这两列只在**在途**
/// 期间有值，收尾时一律清空（见 `request_stats::sql` 的各条收尾语句）——
/// 「有没有阶段」因此就是「这一行还在跑」的第二个读数，与 status=0 同进同退。
///
/// ── 版本 7：requests 表加「测试来源」一列 ─────────────────────
/// 见 [`V7_SCHEMA`]。同样是既有表加列（单条 ALTER）。模型测试走的是真实转发
/// 链路，它产生的请求会照常进请求日志 —— 这一列把它与真实流量分开，
/// 于是报表聚合能把它排除（测试是人工反复发起的样本，混进去会把真实流量读歪），
/// 而请求日志那边照旧能看到它、并标成「测试」。
/// ── 版本 8：account_usage_records 表（每账号的余额查询记录）─────
/// 见 [`V8_SCHEMA`]。与 v3 同一形态（新表，`CREATE TABLE IF NOT EXISTS`，
/// 老库与全新库都会跑这一版建出它）。它取代旧 kv 快照 `usageQuerySnapshot`
/// 成为「每账号最近一次余额查询结果」的权威存放处：全局「定时查询积分」
/// 退役后查询按账号各自到期触发，一行一账号才能逐条更新、逐条被选路读取
/// （kv 整份读改写撑不住这个粒度）。旧快照的数据由 `core::usage_records`
/// 启动时导入，升级后余额列不会变空白。
///
/// ── 版本 11：checkin_records 表（签到记录的每账号明细台账）───────
/// 见 [`V11_SCHEMA`]。与 v3 / v8 同一形态（新表，`CREATE TABLE IF NOT EXISTS`）。
/// 它是签到中心「签到记录」页的数据源：每执行一次签到，每个账号一行
/// （领成功 / 已领过 / 失败及其错误原文 / 收益文案），补上改造前「只有
/// config.json 里一条聚合同 lastResult」看不见的明细。写入方是
/// `core::checkin_records`（记账点唯一：`core::billing::checkin::run_checkin`）。
///
/// ── 版本 12：requests 补「来源客户端」一列 ─────────────────────
/// 见 [`V12_SCHEMA`]。与 v5 / v10 同一形态（既有表加列，单条 ALTER）。
/// 请求日志的「客户端」列读它：入口 handler 从下游 `User-Agent` 按
/// `core::client` 的规则表判出客户端类型（`Codex` / `ZCode` / `Claude Code`
/// …），随记账落库。存归类结果而不是原始 UA：UA 带版本号，逐条存既撑大
/// 明细也读不出「是谁」。旧行 DEFAULT '' = 没有记录（那时还没采集），
/// 展示层显示占位符 —— 不给旧数据猜值。
///
/// ── 版本 13：清空 `request_raw` 的历史正文（一次性空间回收）─────
/// 预览对话的下游正文从本版起改为**仅调试模式开启时采集**
/// （对齐 OmniProxy 的口径：不开调试模式就不保存任何原始正文），而升级前
/// 无条件采集下来的那批正文在此清空 —— 它们对用户不再有意义（新语义下也
/// 不会有新数据填补开关关闭的时段），留着只白占空间。
///
/// 注意这一版是**数据动作**而不是结构变更（表结构一字未动）。放在 schema
/// 版本里而不是启动期的 kv 标记：两者都「只跑一次」，但版本号是既有的幂等
/// 机制（`user_version` 与语句同事务提交），复用它就是零新增状态 —— 那条
/// kv 标记会变成第二个「这条数据动作跑过没有」的事实来源。
///
/// 语句不写成 `*_SCHEMA` 常量而在 `apply_version` 的 v13 分支里单独执行：
/// 要拿**被删的行数**，`migrate` 据此决定是否紧跟着 VACUUM（把空闲页真正
/// 还给文件系统 —— 光 DELETE 不会让库文件缩小，而「省空间」正是这一版的
/// 目的），完整说明见 `migrate` 尾部那段。
///
/// ── 版本 14：账号 `data` 列改为密文（`core::crypto` 的 `enc1:` 信封）──
/// 这一版**没有任何 DDL**，也不清任何历史行（`cleaned_raw_rows` 写 0）：
/// 它只是一个**内容形态的标记**。`accounts.data` 从明文 JSON 变成 AES-256-GCM
/// 密文，而这件事没有列要加、没有表要建 —— 加密是逐行的内容变换，由
/// `core::account_store::store_admin::encrypt_legacy_accounts`（挂在
/// `account_bootstrap::run` 的启动迁移里）把存量明文行就地加密；密钥在库外
/// （`{config_dir}/account.key`，兜底 `AGENT2API_ACCOUNT_KEY`，见
/// `core::crypto` 模块头）。所以 `apply_version` 的 v14 分支是空操作。
///
/// **为什么仍要占一个版本号**（而不是只靠那段启动迁移）：因为「库里的数据形态」
/// 真的变了，而 `user_version` 是它唯一的事实来源。升到 14 的库，其 `data` 列
/// 应被当成密文；这条事实**在旧程序那一侧才有用** —— `migrate` 新加的「库版本
/// 高于程序版本就拒绝打开」判据（见 [`migrate`]）正建立在版本号上：旧程序
/// （`SCHEMA_VERSION <= 13`）读到 v14 库会明确失败，而不是把密文当坏数据跳过、
/// 再在写回时把「读不出来的行」当成「内存里没有」DELETE 掉（即「回退一次 =
/// 账号被删」）。对本程序，v14 只是一次空操作。
///
/// ── 版本 15：requests 补两条索引（`status` 与报表窄列覆盖）─────
/// 见 [`V15_SCHEMA`]。两条索引都来自同一次实测：明细三万余行、库已经四百多
/// MB 的库上，两个最热的读路径分别在整表扫描与逐行回表。
///
///   · `idx_requests_status`：`SELECT COUNT(*) FROM requests WHERE status = 0`
///     在**没有任何索引可用**时对整表做 `SCAN`（实测 3 万行 50 ms 量级，
///     而命中的通常只有个位数行）。这条语句不属于报表 —— 它是前端「进行中」
///     徽标的全局轮询（每 5 秒一次，与当前停在哪个页面无关，见 `ui/app.js`
///     的 `syncRunningRequests`）与请求日志列表每次查询的一部分。加索引后
///     按 status 直接定位，不再扫全表。
///   · `idx_requests_summary`：`/api/stats/summary` 的近 24 小时明细窗口
///     （`request_stats::sql::select_summary_rows`）只需要 6 列，而非覆盖索引
///     必须逐行回表 —— 明细行里躺着 KB 级的 `route` / `attempt_details`，
///     回表读回来的几乎全是被随后丢掉的字节。这条索引让该查询变成**纯索引
///     扫描**（列序与那条 SELECT 的列序一致，改动任一侧都要回来对一眼）。
///
/// 两条都是 `CREATE INDEX IF NOT EXISTS`（与其余版本的幂等纪律一致）：在存量库
/// 上建索引要扫一遍表，代价与表大小成正比、只付一次；`requests` 只有几万行时
/// 在百毫秒量级，不会让启动明显变慢。**不要把这两条往 [`V1_SCHEMA`] 里补**：
/// 新库按 1→16 依次跑，v15 那一步同样会建出来，而 v1 里多写一份等于同一条索引
/// 有了两处定义 —— 将来改一处忘一处，正是 `V4_SCHEMA` 那类错位的来源。
///
/// ── v16：AI 助手的对话会话（[`V16_SCHEMA`]）──────────────────
/// 助手从「一次性对话」变成「有历史记录的会话」：左边一列会话、右边一条消息流，
/// 关掉页面再回来还能接着聊。存**整条消息流的 JSON**（而不是逐条消息一行）的
/// 理由与 `kv` 表同一取向：读写单元天然是「一整个会话」，逐条存只会让每次保存
/// 变成 N 次写入 + 一次事务，而没有任何一处需要「按单条消息查询」。
///
/// ── 版本 22：清掉模型目录刷新的假失败冷却（[`reset_model_refresh_cooldown`]）
/// 这是一次**纯数据修复**（无 DDL）：旧成败判据把「任一家失败」当成整轮失败，
/// 于是一家的长期 401 就能把整条任务按到 24 小时冷却上，界面上显示成「冷却中」。
/// 判据已改成 `round_succeeded`，但存量库里的 `failures` / `retryAt` 得在这里
/// 清一次，否则升级后仍要干等旧冷却到期 —— 修复等于没生效。
///
/// ── 版本 23：requests 补「积分消耗」一列（[`V23_SCHEMA`]）─────────
/// 有些提供商（已实测 WorkBuddy 的 `usage.credit`）会按请求上报积分消耗，
/// 请求日志新增「积分」列读它。与 token 四列刻意不同：这一列**可空 REAL** ——
/// `NULL` = 这一家没上报（旧行 / 不提供该读数），0 = 确实零消耗；用 0 兜底会
/// 把「没读到」画成「花了 0 积分」，比缺一列更难排查。
///
/// ── 版本 40：补齐报表覆盖索引 ────────────────────────────────
/// 趋势查询读取完成状态、错误与输出 Token，来源筛选还需要 `origin`。
/// 重建 v15 的索引以覆盖这些列，避免在共享连接锁内逐行读取请求明细。
///
/// ── 版本 41：补齐签到记录 / 请求日志 / Key 用量复合与覆盖索引 ──
/// 移除 `checkin_records` 已冗余的单列索引并补齐按提供商/结果/来源的时间倒序索引；
/// 补齐 `requests(provider, ts DESC, row_id DESC)`；升级 `api_key_usage_events`
/// 索引以覆盖 `tokens` / `requests`，消除批量汇总回表。
///
/// ── 版本 42：定时任务插件表增加结构化安装来源（`source_info_json`）──
/// 见 `schema_task_plugins_source.sql`：用于社区/自定义源/GitHub 来源的防串源
/// 校验与同源更新匹配；旧行默认为空字符串，回退推导自 `source` / `signed`。
///
/// ── 版本 43：百万级「日志」与「请求日志」索引与 `routine` 列下推 ──
/// 见 `schema_v43_million_logs_indexes.sql` 与 `v43_upgrade_logs_and_indexes`：
///   · `logs` 增加 `routine` 整型列（0/1），存量日志按 `prepare_entry` 一次归档
///     兼容分类 / 级别 / `routine`，避免运行时全表读取反序列化与反复改判；
///   · `logs` 增加 `(level, category, routine)` 覆盖统计索引与 `important` 局部索引；
///   · `requests` 对齐 `(ts DESC, row_id DESC)`、`idx_requests_status` 缩为 `status=0` 局部索引，
///     并补齐 `model` / `upstream_model` / 成功 / 失败 / 非流式 / 重试 / 敏感词 / 隐私局部索引。
///
/// ── 版本 44：请求日志新增 `decode_status` 列 ──────────────────
/// 区分精准测速（`exact`）、参考估算（`estimated`）与具体未测速原因（`non_stream` /
/// `too_short` / `upstream_burst` / `hidden_reasoning` / `no_data`），消除前端统一
/// 报错感提示；旧行默认空串沿用既有兜底逻辑。
///
/// ── 版本 45：本机直连索引补齐远端客户端设备标识 ──────────────
/// 为 `local_direct_refs` 增加 `device_id` 与 `device_name` 列（空串表示服务端
/// 本机采集，非空表示某台桌面客户端电脑上报），用于多台电脑接入同一远端服务器
/// 时的去重隔离、按设备统计与原电脑按需预览对话原文。
/// ── 版本 46：请求日志记录上下游 request id ────────────────────
/// `requests` 增加 `downstream_request_id` 与 `upstream_request_id` 两列：前者来自
/// 客户端请求头（x-request-id / cf-ray），后者来自上游响应头；都保留来源头名，
/// 空串表示旧行或没采到。请求日志的「请求 ID」列与详情用它们对账上游。
///
/// ── 版本 48：插件商店的安装记录（回滚点）（[`V48_SCHEMA`]）─────────
/// 只记「这个包现在装的是哪个版本、从哪个版本升上来的」，供 `POST
/// /api/plugin-store/{id}/rollback` 把上一版装回来。**这张表不参与「已装清单」
/// 的判定** —— 装了什么是磁盘上的版本目录与 `plugins.json` 说了算
/// （`plugin_host::list_packs`），否则用户在文件系统里删掉包目录之后界面会
/// 继续显示「已安装」。同理，卸载会删行，装成功才写行。
///
/// ── 版本 49：安装记录补「回滚归档摘要」（[`V49_SCHEMA`]）──────────────
/// 回滚要能回答一个问题：「缓存里这份字节，是不是当初装的那份」。上一版只有
/// 两条基准 —— 目录条目的 sha256（且只有条目正好是回滚目标版本时才比得上）
/// 与归档自带的签名。目录一升级（这个包只剩新版本，或者整个下架），第一条就
/// 没了，未签名的包因此**再也回滚不了**，只能重装：这是功能收缩，不是安全
/// 收益。这一列把基准挪到本机安装时算出的那份上：`install` / `update` 成功时
/// 写入**回滚点归档**的 sha256，`rollback` 先用它比对缓存字节；为空（v48 及
/// 更早写下的行）才退回目录条目摘要，两边都没有才要求签名。`ADD COLUMN` 没有
/// `IF NOT EXISTS`，所以 v49 先查 `PRAGMA table_info(plugin_store_installs)`
/// 再决定加不加（与 v45 / v46 同一写法）。
///
/// ── 版本 50：网关 Key 补显式角色（`role`）──────────────────────
/// 目标：把「没设任何限制的 Key = 管理员」这条推导换成显式角色。新建 Key 默认
/// `user`（最小权限），管理面写操作只认会话或 `role=admin` 的 Key。
///
/// **落点与题面不同，这里必须说清**：本仓库的 Key 注册表不是 SQL 表，而是
/// `kv` 表里 `apiKeys` 这个键的 JSON 数组（`core::api_keys` 模块头；`schema_api_key_usage.sql`
/// 只是按 key id 记的用量台账，不是注册表）。因此 v50 不是 `ALTER TABLE api_keys`，
/// 而是**对 `kv.apiKeys` 做一次 JSON 数据迁移**：逐条补 `"role":"admin"`。
/// 不另建一张与配置重复的 `api_keys` 表 —— 那会引入双写与不一致，而角色必须
/// 跟 Key 记录一起被备份 / 导出 / 恢复。
///
/// 默认 `admin` 是**兼容性取舍**：v50 的判断是「存量 Key 升级前都能管管理面」，
/// 迁移不能把它们静默降权（终端用户的模型调用会 401、脚本会 403）。这条判断
/// 对**受限 Key 不成立** —— 它们升级前访问管理面本来就会被判 403，v50 却同样
/// 写成 `admin`，等于升级即提权；v51 专门纠正这一批（见下一段）。新建走显式
/// 值，缺省 `user` 在 `api::keys_api` 落地；读侧对缺失 `role` 的条目仍兜底成
/// `admin`（配置文件形态 / 旧备份恢复都可能没有这一列）。
///
/// ── 版本 51：把 v50 误升成 admin 的受限老 Key 降回 user ──────────
/// 现象（升级兼容复核 R1，高危）：v50 一次性地把**所有**缺 `role` 的老 Key 写成
/// `admin`，等于把「没设限制 = 管理员」那条旧推导原样搬进了新字段。但旧 Key 里
/// 有大量**受限 Key**（带 `allowedProviders` / `allowedAccounts` /
/// `allowedRoutingGroups` / `allowedModels` / 用量限额 / 并发上限）—— 它们在升级前
/// 访问管理面是 403（旧判据 `is_restricted()` 把它们
/// 挡在门外），升级后却能读写 `/api/config`、`/api/keys`、`/api/accounts`、
/// `/api/profiles`。这是**升级引入的权限提升**，不是既有缺陷。
///
/// 纠正方式：对 `kv.apiKeys` 里 `role=admin` 且**实际带模型侧限制**的条目
/// 改写 `role=user`；**真正无限制的老 Key 保持 `admin`**。判据与运行时逐维同源：
/// `core::api_keys::key_object_is_restricted` 与 `KeyScope::is_restricted()`
/// **逐维一致**，两边都认六维 —— 提供商 / 指定账号 / 路由组 / 模型四个白名单任一
/// 非空、用量限额生效（四项上限至少一个正数）、`maxConcurrent` 为正整数。解析复用
/// 读侧容错（`string_list` / `exact_string_list` / `KeyUsageLimit::from_value` /
/// `parse_max_concurrent_tolerant`）：读不出来的字段一律按「不限制」，所以
/// `allowedProviders: []`、`allowedAccounts: []`、`allowedRoutingGroups: []`、
/// `allowedModels: []`、`usageLimit: null`、四项全空/全零、`maxConcurrent: 0`
/// 都**不算受限**，条目保持 `admin`（错误降权会伤到本来该有管理面的部署）。
///
/// ── S-41（v51 判据漏了账号 / 路由组两维）──────────────────────
/// 上游 v3.6.6 把 `allowedAccounts` / `allowedRoutingGroups` 纳入了
/// `KeyScope::is_restricted()`，本判据起初没跟上（只查另外四维）。后果：**只**
/// 被这两维限制的老 Key 在 v51 里判定为「不受限」，保持 `admin` —— 升级即提权
/// （可读写 `/api/keys`、`/api/config`、`/api/accounts`）。已在同一版 v51 内修正，
/// **不新增 v52**：仓库没有任何 release / tag 载过 v51（`v3.6.4` 是最高 tag，v51
/// 只存在于未发布的主线），所以「库已经停在 51」的部署只可能是跑了未发布构建的
/// 开发机；而 v51 的口径是**只跑一次**（见下段「重授权不会被改回去」），再加一版
/// 重跑会把管理员事后重新授成 `admin` 的受限 Key 又降回去，代价大于收益。
/// 已经停在 51 的库若怀疑命中了这条，按 `docs/SECURITY-BACKLOG.md` S-41 的
/// 只读检测 SQL 自查，再在管理页把该 Key 的角色改回 `user`。
///
/// 为什么判据是「admin 且受限」而不是「v50 写过」：v50 是纯批量写入，落盘后
/// 无法区分它写的 `admin` 与用户在 v50 上手工授的 `admin`，而两者在受限 Key
/// 上恰好是同一种越权形态（受限 Key 本不该有管理面）。代价是：**在 v50 上
/// 手工给受限 Key 授过 `admin` 的部署会被降权**，升级后由管理员重新授权即可
/// （v51 只跑一次，重新授权不会被改回去）。这是「老 Key 默认 admin 是有意的
/// 兼容取舍，但受限 Key 必须降级」这条口径的直接推论，取舍本身写进
/// `docs/SECURITY-BACKLOG.md` 的 S-40。
///
/// 幂等与容错沿用 v50：`role=user` 或没有 `role` 的条目不碰（写出侧只有
/// `user` 一个方向，手工设成 `user` 的 Key 不会被改回 `admin`）；`kv` 里没有
/// `apiKeys` 键直接返回；JSON 解析失败**不阻断启动**（读侧本来就会退回空表，
/// 下一次保存会以合法形态覆盖）。重跑时已降权的条目不再命中，落盘字节不变。
///
/// 未覆盖（v51 的已知残留，由下一版收口）：
///   - 读侧对**缺失** `role` 仍兜底 `admin`（配置文件形态 / 旧备份恢复）；v51 期间
///     只处理库内已经写成 `admin` 的条目 —— 这一条由 v52 一并收口（见下一段）；
///   - 已经被**修正前**的 v51 跑过一遍（`user_version` 已到 51）的库不会重跑 v51
///     —— 见上段 S-41 的「不新增 v52」论证（只针对**重跑降权**）；v52 不重跑
///     降权，只归一化读不出来的值，两者不是一回事。
///
/// ── 版本 52：`role` 的 null / 空串 / 未知值归一化（fail-closed）──────────
/// 现象（升级兼容复核 D-04，中危）：v50 只补「**键**不存在」的条目（判据是
/// `!contains_key("role")`），v51 只认显式 `"admin"`。于是三种读不出来的值
/// 一路 fail-open 到管理面：
///   · `"role": null` —— 键在，v50 不命中，一条都不补；
///   · `"role": ""` / 非字符串 —— 既不是 `admin` 也不像 `user`，两版都不碰；
///   · 手工改坏 / 老备份恢复带回来的任意值（`"banana"`）。
/// 它们运行时都经 `KeyRole::from_stored` **fail-closed 判成 `User`**（管理面 403）
/// —— 这不是放宽而是收紧，但反过来把「没设限制的老 Key」也一起锁死了，所以必须
/// 由迁移按实际限制补显式值，而不是让读侧一直兜底。
///
/// 纠正方式：对 `kv.apiKeys` 里 **`role` 不是合法值**（`"user"` / `"admin"`，
/// 大小写不敏感、两端空白不计，与 `KeyRole::parse` 同口径）的条目做一次归一化 ——
/// **带任一模型侧限制 → `"user"`，否则 → `"admin"`**。判据与运行时同源：
/// `core::api_keys::key_object_is_restricted`（六维：提供商 / 指定账号 / 路由组 /
/// 模型白名单、用量限额、并发上限）。受限即最小权限；无限制保持 `admin` 是为了
/// 不伤既有部署 —— 那批 Key 在升级前本来就能管管理面（旧判据 `is_restricted()`
/// 为假 = 不受限）。
///
/// 与上面 S-41 那段「不新增 v52」不冲突：那里的意思是**不再重跑 v51 的降权**
/// （重跑会把管理员事后授回的 `admin` 又降回去）。本版只碰**读不出来**的值，
/// 显式 `"admin"` 的条目一个字节都不改 —— 重新授权不会被覆盖，这是它能作为
/// 独立一版的前提。
///
/// 幂等：归一化后条目就是两个合法值之一，再跑不再命中（一条 UPDATE 都不发）；
/// 没有 `apiKeys` 键直接返回；JSON 解析失败不阻断启动（与 v50 / v51 同取向）。
///
/// 读侧同步收紧：`KeyRole::from_stored` 对缺失 / 未知值改为 `User`。两者是一对 ——
/// 迁移负责把库内归一化，读侧负责「万一还有脏值，别给管理面」。只改读侧会让所有
/// 缺 `role` 的老 Key 掉成 `user`（管理面锁死）；只改迁移会让配置文件形态与旧备份
/// 恢复绕开它。所以两处必须一起改。
///
/// ── 迁移之外的三条来源（同一份规则，收口点补做）──────────────
/// 本版只看 `kv.apiKeys`，而 `role` 缺失的条目还能从三条路进库/进内存：
///   1. `config.json` 形态：配置在**迁移之后**才导入 `kv`
///      （`POST /api/upgrade/run` → `db::migrate::config`），导入的条目永远轮不到
///      本版；
///   2. 云同步快照恢复：`core::cloud_sync::snapshot::apply_conn` 直接
///      `INSERT INTO kv`，不经过迁移；
///   3. 手改库 / 旧备份恢复成 `config.json` 形态。
/// 三条路各自在读入后调用 `core::api_keys::normalize_missing_roles`（规则与本版
/// **同一个实现**，见 `v52_normalize_api_key_roles` 的说明）：配置发布点
/// （`config::normalize_api_key_roles`，`config::init` 调用）、升级导入成功后
/// （`api::upgrade_api::run_upgrade`）、云同步提交前。少了这一层，缺 `role` 的
/// 受限 Key 读侧是 `User` → 管理面 403，而一旦被任何写路径回写
/// （`ApiKeyEntry::to_value` 会写 `"role":"user"`）就**固化**了。
///
/// ── 版本 53：`task_plugins` 补人机验证声明与用户开关两列（上游 v3.6.7 的「版本 47」）──
/// 任务插件新增人机验证（captcha）能力位：`declares_captcha`（插件是否声明自己
/// 会要求人机验证，默认 `0`）与 `captcha_allowed`（用户是否允许该插件触发验证，
/// 默认 `1`）。列由 `v53_upgrade_task_plugins_captcha` 按「先查
/// `pragma_table_info` 再补列」的写法维护（`ADD COLUMN` 没有 `IF NOT EXISTS`）。
///
/// **版本号顺延说明**：本仓库的 47–52 已被插件商店安装记录 / Key 角色各版占用，
/// 且已发布（既有安装的 `user_version` 落在 52 或更低），不能挪动。上游 v3.6.7
/// 新增的「版本 47」「版本 48」因此按「上游新版本号顺延、我们保持在其之前」
/// 排到本仓库的 53、54 —— 迁移顺序对本仓库用户仍然连续，也不会与已发布版本撞号。
///
/// ── 版本 54：报表 24 小时趋势覆盖索引补齐测速列（上游 v3.6.7 的「版本 48」）──
/// 近 24 小时趋势新增「输出速度（tok/s）」折线，重建 `idx_requests_summary` 覆盖
/// `is_stream` / `decode_tokens` / `decode_ms` / `decode_status` / `duration_ms` /
/// `first_response_ms`，保持纯索引扫描、避免在共享连接锁内逐行回表。

/// 语句放在 `schema_summary_speed_index.sql`，`include_str!` 进来整段执行（幂等）。
/// ── 版本 55：请求日志与报表清理分离标记（上游 v3.6.9 的「版本 49」按序延后）──
/// `requests` 增加 `log_cleared` 与 `stats_cleared` 两列（默认 0）。
/// ── 版本 56：报表覆盖索引补齐与按天客户端 IP 汇总列（上游 v3.6.9 的「版本 50」）──
/// `request_daily` 增加 `client_ip_stats` 列（默认 `'[]'`）。
/// ── 版本 57：`request_daily` 补齐 `client_ip_stats` 并升级 `idx_requests_summary`
/// 覆盖索引（上游 v3.6.9 的「版本 51」，语句见 `schema_v57_report_perf.sql`）──
/// ── 版本 58：请求日志索引纳入 `log_cleared`（上游 v3.6.10 的「版本 52」，按序延后）──
/// 把 `log_cleared` 作为尾列补入 13 个请求日志索引（语句见 `schema_v58_log_cleared_indexes.sql`，
/// 与上游 `schema_v52_log_cleared_indexes.sql` 逐字一致），请求日志的总数、分页、分项计数与
/// 筛选 GROUP BY 恢复纯覆盖索引扫描，不带 `log_cleared` 的查询保持兼容。
/// ── 版本 59：调试报文支持三档模式与真实错误尝试记录（上游 v3.7.8 的「版本 53」，按上游
/// 版本号顺延排到本仓库 59）──
/// `debug_traffic` 增加 `capture_mode`（`all` / `errors_only`）与
/// `error_attempts`（JSON 数组，保存单次请求内捕获并去重的真实错误尝试原文及计数）。
pub const SCHEMA_VERSION: i64 = 59;


/// 版本 1 的全部表与索引：改造前所有 JSON / JSONL 文件的对应形态。
///
/// 为什么把六张表写成一个 batch 而不是每张一个常量再拼：它们共同构成「版本 1
/// 的 schema」这一个整体，分开的常量只会让「v1 到底包含什么」需要跨常量拼接
/// 才能看清。单张表的定界用注释块表达（下方按表分块），语句本身用
/// `execute_batch` 一次提交。
const V1_SCHEMA: &str = "
-- ── kv：通用键值表 ────────────────────────────────────────────
-- 存什么：网关配置的每个顶层键、桌面设置整份、各存储的元数据、零散状态。
-- 为什么要有它：这些数据的共同点是「没有固定结构、读写都是整份进出」——
-- 为它们各建一张表，表数量会随配置项增长；塞进一个 TEXT 列则失去按 key 精确
-- 读写的能力（那是它们唯一需要的查询能力）。一列值 + 主键键名正好。
-- 为什么值是 TEXT 而不是 BLOB / JSONB：SQLite 没有原生 JSON 类型，JSON 就是
-- 文本；存 TEXT 时 `json_extract` 等 JSON 函数可以直接用来做条件查询，
-- 而 BLOB 会强制每次比较都做编码转换。值里存什么形态由写入方决定（见模块头
-- 的键命名规范），本表不做校验。
CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ── accounts：账号表（原 accounts.json）────────────────────────
-- 存什么：一条账号记录一行。`data` 列存**整条账号记录的 JSON 原文**。
-- 为什么保留 JSON 原文而不是把每个字段都拆成列：「用户升级绝不能丢账号里
-- 任何字段」是本项目的硬约束（含未知字段、用户手工加的备注、旧版本遗留的
-- currentAccountId），而账号里有 `rateLimits` 这类嵌套结构、各家 provider
-- 的字段集还在演进。拆列意味着每加一个字段都要一次 schema 迁移 + 一次数据
-- 重写，且**漏掉一个字段就等于升级时把那列的数据静默丢掉** —— 这是
-- `core::account_store` 模块头第 1 条不变量，JSON 原文是唯一能自然满足它的形态。
-- 那一列的例外：需要**排序 / 筛选 / 校验唯一性**的字段额外提取成列，
-- 它们的值从 JSON 里复制一份（权威副本仍是 `data`，提取列是查询用的投影）。
--   id       主键，账号唯一标识（与 JSON 里的 id 同值）
--   provider 提供商 id（workbuddy / raccoon / cline-free…），按家分组查
--   priority 优先级数值，越小越先用（全局唯一，见账号存储不变量 2）
--   enabled  是否启用，0/1。SQLite 没有布尔类型，按惯例用 INTEGER
--   added_at 加入时间（毫秒 Unix 时间戳），同优先级时的稳定排序依据
--   data     整条记录的 JSON 原文（**权威副本**）
-- 「已启用且有凭证的第一个账号」这个派生（pick_current）走下面的复合索引：
-- 先按 provider 分片、再按 priority 升序，added_at 保证同优先级顺序稳定。
CREATE TABLE IF NOT EXISTS accounts (
  id       TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  priority INTEGER NOT NULL,
  enabled  INTEGER NOT NULL DEFAULT 1,
  added_at INTEGER NOT NULL DEFAULT 0,
  data     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounts_order ON accounts(provider, priority, added_at);

-- ── logs：事件日志（原 logs.jsonl）─────────────────────────────
-- 存什么：日志页展示的运行日志，一行一条。
-- 为什么 id 是 INTEGER PRIMARY KEY 而不另建自增列：SQLite 里
-- 「INTEGER PRIMARY KEY」这一列**就是** rowid 的别名，天然自增、天然唯一，
-- 且是物理存储顺序（按 id 查是 O(log n) 的 B 树查找）。这正是原来内存里
-- 那条「自增 id」的等价物，前端按 id 增量拉取（`since_id`）因此直接可用。
-- 为什么 data 可空：结构化事件的附加字段（429 切换的 from/to 等）只有部分
-- 日志有；空串与「没有 data」语义不同，所以用 NULL 而不是默认 '{}'。
-- 为什么 ts 存 INTEGER 毫秒：原文件里就是 `Date.now()` 的毫秒数，且范围
-- 与负数场景都在 i64 内，不需要 TEXT 的日期格式（排序即数值排序才是重点）。
-- 三个索引（ts / level / category）对应日志页固定的三种过滤维度：
-- 按时间倒序翻页、按「级别及以上」筛选、按分类筛选。刻意**不做**复合索引：
-- 三个维度是独立下拉、组合方式多，复合索引只能覆盖其中一种组合，反而不如
-- 让 SQLite 自己挑（数据量级是几百到几万行，单列索引足够）。
CREATE TABLE IF NOT EXISTS logs (
  id       INTEGER PRIMARY KEY,
  ts       INTEGER NOT NULL,
  level    TEXT NOT NULL,
  category TEXT NOT NULL,
  message  TEXT NOT NULL,
  data     TEXT
);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs(ts);
CREATE INDEX IF NOT EXISTS idx_logs_level ON logs(level);
CREATE INDEX IF NOT EXISTS idx_logs_category ON logs(category);

-- ── requests：请求明细（原 requests.jsonl）─────────────────────
-- 存什么：每次对话转发的记账明细（模型、账号、状态、耗时、token 用量）。
-- 为什么是 AUTOINCREMENT 的 row_id 而不是让 id 当主键：
--   row_id 是**自增物理行号**（内部用，保证稳定顺序、可作游标）；
--   id 是请求的**关联键**（与调试报文 debug_traffic.id 同值，靠它把明细与
--   原始报文对上），旧数据里可能是空串，**且不保证唯一**（重试、去重排队
--   的若干路径会产生同 id 的记账）。两个字段职责不同，混用会让「空串 id
--   被当成主键」直接撞唯一约束而丢掉整条记录。
-- 为什么显式写 AUTOINCREMENT：不加它时 rowid 会被复用（删掉最大行后新行
-- 会拿到同一个号），而这里 row_id 会被当作翻页游标，复用会让「翻页漏行 /
-- 重行」。代价是多一张 sqlite_sequence 表，可忽略。
-- 为什么 token 四列各自 DEFAULT 0 而不是可空：原 JSON 里缺失就是 0
-- （前端直接做加法与求和），可空会让每个读点都要处理 NULL；这四个数的
-- 「没有」与「0」在语义上也没有区别。
-- 其余 DEFAULT 同理：都是「旧数据没有这个字段」时的缺省值，含义与文件版
-- 的读取兜底（`Number(x) || 0`）逐字对应 —— 导入旧数据时不必预先补齐每个
-- 字段，缺的列走 DEFAULT 即可。
CREATE TABLE IF NOT EXISTS requests (
  row_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  id                TEXT NOT NULL DEFAULT '',
  ts                INTEGER NOT NULL,
  model             TEXT NOT NULL,
  account_id        TEXT NOT NULL DEFAULT '',
  account_name      TEXT NOT NULL DEFAULT '',
  status            INTEGER NOT NULL DEFAULT 0,
  duration_ms       INTEGER NOT NULL DEFAULT 0,
  first_response_ms INTEGER,
  attempts          INTEGER NOT NULL DEFAULT 1,
  error             TEXT,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  provider          TEXT NOT NULL DEFAULT '',
  client_model      TEXT NOT NULL DEFAULT '',
  upstream_model    TEXT NOT NULL DEFAULT ''
);
-- ts：报表按区间聚合（近 24 小时 / 7 天 / 30 天）与明细按时间倒序翻页。
-- id：由请求 id 反查明细（与调试报文对照、按 id 看一次请求的完整记录）。
CREATE INDEX IF NOT EXISTS idx_requests_ts ON requests(ts);
CREATE INDEX IF NOT EXISTS idx_requests_id ON requests(id);

-- ── request_daily：按天聚合（原 request-daily.jsonl）──────────
-- 存什么：一天一行（date 是**本地时区**的 `YYYY-MM-DD`，与文件名版逐字相同；
-- 时区处理在 `request_stats::clock`，本表只存字符串、不做时区推断）。
-- 为什么 date 直接当主键：一天一行是这张表的全部语义，主键即唯一约束，
-- 天然让「同一天重复记账」变成 UPSERT 而不是插入两行。
-- 为什么三个 *Stats 列是 JSON 数组文本：它们是「当天按模型 / 提供商 / 账号
-- 的累计」，条目数随用户配置变化（模型目录是远程刷新的）、且**整体读写**
-- （报表要整份拿出来算），拆表会让「取一天的三个维度」变成三次 join。
-- 与文件版的行内嵌数组一一对应，导入时原样搬过来即可。
-- 默认 `'[]'` 而不是 NULL：空数组与「这一列没有数据」在这张表里是同一件事，
-- 统一成 `'[]'` 让读取方少一个分支。
-- requests/successful/tokens 这几列是「当天总量」，保留成独立列而不是也从
-- JSON 里算：热力图与汇总行只读它们，拆出来才走得上主键索引。
CREATE TABLE IF NOT EXISTS request_daily (
  date               TEXT PRIMARY KEY,
  requests           INTEGER NOT NULL DEFAULT 0,
  successful         INTEGER NOT NULL DEFAULT 0,
  tokens             INTEGER NOT NULL DEFAULT 0,
  cache_hit_tokens   INTEGER NOT NULL DEFAULT 0,
  cache_input_tokens INTEGER NOT NULL DEFAULT 0,
  model_tokens       TEXT NOT NULL DEFAULT '[]',
  provider_stats     TEXT NOT NULL DEFAULT '[]',
  account_stats      TEXT NOT NULL DEFAULT '[]'
);

-- ── debug_traffic：调试报文（原 debug-traffic.jsonl）──────────
-- 存什么：调试模式下的**上游侧**原始请求/响应（头部已脱敏，脱敏不可关闭）。
-- 为什么 id 是主键：它与 requests.id 同值、是跨表关联键；一条请求只有一份
-- 报文，所以天然唯一（与 requests 不同 —— 那边同 id 可以有多行记账）。
-- 为什么 request/response 的 body 列可空、而 header 列 NOT NULL 带默认值：
-- 请求侧一定存在（我们至少发出去过），响应侧可能因为上游断连而没有；
-- 而头部哪怕没有也应该是 `'{}'`（前端按对象读）。
-- 为什么体用 TEXT 而不用 BLOB：里面是 SSE 文本 / JSON 文本，存 TEXT 才能在
-- `sqlite3` 命令行里直接看（排障场景这是主要用法）。
-- truncated 保留历史报文的截断标记；新采集的正文不截断。
-- size 是完整报文落库后的文本字节合计，不含 SQLite 页与行开销。
-- 索引只有 ts：调试报文按时间倒序翻页是唯一的批量读法，其余都按主键 id 取。
CREATE TABLE IF NOT EXISTS debug_traffic (
  id               TEXT PRIMARY KEY,
  ts               INTEGER NOT NULL,
  url              TEXT NOT NULL DEFAULT '',
  provider         TEXT NOT NULL DEFAULT '',
  request_headers  TEXT NOT NULL DEFAULT '{}',
  request_body     TEXT NOT NULL DEFAULT '',
  status           INTEGER,
  response_headers TEXT,
  response_body    TEXT,
  truncated        INTEGER NOT NULL DEFAULT 0,
  size             INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_debug_traffic_ts ON debug_traffic(ts);
";

/// 版本 2：给 `requests` 补两列 JSON 文本（重试链 + 敏感词命中）。
///
/// ── 这两列解决什么 ──────────────────────────────────────────
/// 请求日志的「重试」列原先只能显示一个「重试」标记（只知道次数），因为
/// 「每一轮换了谁、为什么换」与「这次命中了哪些敏感词」在明细里都没有落点 ——
/// 前者只在转发链路的局部变量里存在过，后者被脱敏模块的聚合统计吃掉。
/// 两列补上之后，那颗标签才有内容可弹（见 `ui/requests-panel.js` 的重试列）。
///
/// ── 为什么是「可空的 JSON 文本」而不是拆表 ─────────────────────
/// 它们是**一条明细的附属历史**，读写都是整份进出、没有按单次尝试查询的
/// 需求（要排障就在 `sqlite3` 里对 JSON 列用 `json_each`）。与 `request_daily`
/// 的三个 `*Stats` 列同一取舍 —— 理由在 `request_stats::record::RequestEntry
/// ::attempt_details` 的注释里写得更细。
///
/// ── 默认值为什么是 `'[]'` 而不是 NULL ─────────────────────────
/// 与 `request_daily` 那三个列一致：空数组与「这一列没有数据」是同一件事，
/// 统一成 `'[]'` 让读取方少一个分支。写入侧（`sql::encode_json_list`）也把
/// 序列化失败兜成 `'[]'`，两边形态一致。
///
/// ── 为什么用 ALTER 而不重建表 ────────────────────────────────
/// 两张表的其它列与索引一个都不动，重建要「建新表 → 搬数据 → 删旧表 → 重建索引」，
/// 而 `requests` 是全量保留的明细表（长期使用可达几万甚至几十万行）。
/// ALTER ADD COLUMN 是 SQLite 的元数据操作（常数时间、不重写数据），代价可以忽略。
///
/// ── 为什么这里不能写 IF NOT EXISTS ───────────────────────────
/// SQLite 的 `ALTER TABLE ... ADD COLUMN` **不支持** `IF NOT EXISTS`（这是它与
/// 本文件所有 CREATE 语句的关键差别）。幂等性因此由**版本号**保证 ——
/// 一个版本只跑一次，跑完立刻把 `user_version` 写在同一个事务里（见
/// `migrate` 的说明）。写这段时不要「顺手加一个 IF NOT EXISTS」：
/// 语句会直接报语法错，而不是变成空操作。
///
/// 另外：全新库会先跑 v1（建出**不含**这两列的 requests 表）再跑本版本，
/// 于是两条路径（新库 / 老库升级）得到同一份表结构。不要为了「少跑一条 ALTER」
/// 把这两列塞回 v1 的 DDL —— 那样老库升级后与 v1 的 DDL 定义就对不上了。
const V2_SCHEMA: &str = "
-- ── requests 补两列（schema v2）───────────────────────────────
-- attempt_details：每次上游尝试的明细 `[{provider,status,error}]`，
--   按发生顺序。条数 <= attempts（采集侧一一对应），另受
--   `core::upstream::usage::MAX_ATTEMPT_DETAILS`（24）的体积闸约束。
-- sensitive_hits：本次请求命中的脱敏规则 `[{word,count}]`，按次数降序。
--   来源是脱敏模块算出的命中明细（改造前是「命中的敏感词」，现在是
--   「命中的硬编码规则标签」，见 `core::sanitize`；列名与结构未动，
--   前端请求日志的「敏」标签因此照常工作）。
-- 两列都 NOT NULL DEFAULT '[]'：见上面「默认值为什么是 '[]'」。
-- 「DEFAULT 后面的值必须是常量」——SQLite 对带非常量默认值的 ADD COLUMN 会
-- 直接报错，`'[]'` 是字面量，满足这条。
ALTER TABLE requests ADD COLUMN attempt_details TEXT NOT NULL DEFAULT '[]';
ALTER TABLE requests ADD COLUMN sensitive_hits TEXT NOT NULL DEFAULT '[]';
";

/// 版本 3：`request_raw` 表 —— 请求/响应的**下游侧**原始正文（预览对话功能的地基）。
///
/// ── 它和 debug_traffic 表是什么关系 ──────────────────────────
/// `debug_traffic` 保存头部脱敏后的完整上游报文；本表保存完整下游正文，
/// 供请求日志的「预览对话」使用。两表按同一个请求 id 关联，独立读写。
///
/// ── 采集条件：与调试模式同一个开关（v13 起）───────────────────
/// 正文**只在调试模式开启时采集**（对齐 OmniProxy 的口径：不开调试模式就不
/// 保存任何原始正文）—— 关着时不复制正文，采集路径零开销。v13 之前的
/// 版本是无条件采集的，那批历史正文已由 v13 一次清空（见 [`SCHEMA_VERSION`]）。
///
/// ── 为什么独立成表而不是给 requests 加两列 ────────────────────
/// 正文是完整大字段，不能混入明细列表的每次分页查询。
/// 独立表后只在用户查看详情时读取正文。
///
/// ── 为什么 id 直接当主键 ────────────────────────────────────
/// 一条请求只有一份「下游视角」的正文，天然一对一（与 requests 表的 id
/// 不同 —— 那边同 id 可以多行，所以不敢当主键）。主键即唯一约束，
/// 「同 id 再写」天然是 UPSERT 覆盖，不需要额外判重。
///
/// ── 为什么体用 TEXT 而不用 BLOB ─────────────────────────────
/// 与 debug_traffic 同一取向：里面是 JSON / SSE 文本，存 TEXT 才能在
/// `sqlite3` 命令行里直接看（排障的主要用法）。
///
/// ── 为什么没有索引（连 ts 都不建）────────────────────────────
/// 本表只有两种读法：按主键 id 取单行（主键自带）、清理时按
/// 「`id IN (SELECT id FROM requests …)`」定位（主键查找）。唯一的全表扫描是
/// 用户手动清空（`DELETE FROM request_raw`），而正文只在调试模式开启期间写入
/// —— 表的增长由那个开关天然约束，不会长到需要为检索建索引。
const V3_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS request_raw (
  id            TEXT PRIMARY KEY,
  ts            INTEGER NOT NULL,
  request_body  TEXT NOT NULL DEFAULT '',
  response_body TEXT NOT NULL DEFAULT '',
  size          INTEGER NOT NULL DEFAULT 0
);
";

/// 版本 4：v3 建表语句的幂等重放（存量库修复，完整背景见 [`SCHEMA_VERSION`]）。
///
/// 直接复用 [`V3_SCHEMA`] 而不是复制一份：两处若各写一份，将来 request_raw
/// 加列时必然只改一处，而「表定义只有一处事实来源」正是 v2 那条纪律。
/// `CREATE TABLE IF NOT EXISTS` 保证对正常库（表已在）是无操作。
const V4_SCHEMA: &str = V3_SCHEMA;

/// 版本 5：`requests` 补两列（schema v5）—— 思考等级的双端记录。
///
/// ── 存什么 ──────────────────────────────────────────────────
///   - `client_reasoning`：**下游请求体里**客户端显式指定的思考等级
///     （识别键与归一规则见 `core::model_rules::reasoning::read_client_level`）。
///     空串 = 客户端没指定（或该行来自还没有此列的旧版本）。
///   - `upstream_reasoning`：**实际随上游请求发出**的思考等级（映射绑定注入的
///     或客户端显式指定且承载家接等级的最终值；采集点在
///     `core::upstream::payload::send_body`，与 `upstream_model` 同点同时）。
///     空串 = 没有等级随行（客户端没指定且映射没绑、承载家不接等级、
///     「关闭思考」档、或一次都没发出去）。
///
/// 两列都 NOT NULL DEFAULT ''：与 `client_model` / `upstream_model` 同一套
/// 「键恒在、空串就是没有」的存储契约，前端不必处理第三种「键缺失」形态。
/// 加列走 ALTER 的全部理由（为什么不动 v1 的 DDL、为什么不能写
/// IF NOT EXISTS、幂等靠版本号）与 [`V2_SCHEMA`] 完全相同，不赘述。
const V5_SCHEMA: &str = "
-- ── requests 补两列（schema v5）──────────────────────────────
ALTER TABLE requests ADD COLUMN client_reasoning TEXT NOT NULL DEFAULT '';
ALTER TABLE requests ADD COLUMN upstream_reasoning TEXT NOT NULL DEFAULT '';
";

/// 版本 6：`requests` 补两列（schema v6）—— 在途请求的**阶段**与**阶段计时**。
///
/// ── 存什么 ──────────────────────────────────────────────────
///   - `phase`：该请求当前所处的转发阶段，取值是 `core::upstream::usage::
///     LogPhase` 的四个字面量（`connecting` 连接中 / `waiting` 等待响应 /
///     `streaming` 响应中 / `retrying` 重试中 / `queued` 排队中）；空串 = 不在途（终态行、
///     旧行、以及转发前就失败从未插入过在途行的行）。
///   - `phase_started_at`：**进入当前阶段**的时刻（毫秒时间戳，与 `ts`
///     同一口径）。阶段计时（请求日志状态列第二行）由它算出来。
///
/// ── 为什么两列都只服务「在途」───────────────────────────────
/// 它们是进行中行的展示字段（列表状态列显示「响应中 1分53秒」这类读数），
/// 终态行一个字都不读 —— 所以收尾（`update_running_request` /
/// `finish_stale_running` / `finish_running_request`）一律把两列清回
/// 空串 / NULL：不清的话，一条已经失败的行会留着「上次看到的阶段」，
/// 而那个值既不是事实、也没有任何读点。
///
/// ── 为什么不像 OmniProxy 那样只存阶段、计时刻现算 ────────────
/// 那边阶段计时存的是 `phase_started_at`（SQL 里 `julianday('now')` 现减），
/// 这里同一形态：`phase_started_at` 入库、`phaseElapsedMs` 在 API 序列化时
/// 现算（见 `request_stats::report::entry_json`）。前端因此拿到的永远是一个
/// 与服务端时钟同源的读数，不必依赖浏览器本地时钟去减。
///
/// 两列都 NOT NULL / 可空的分工：`phase` 跟 `client_model` 那一套「键恒在、
/// 空串就是没有」的契约（前端少一种「键缺失」形态）；`phase_started_at` 与
/// `first_response_ms` 一样是**真的可能没有**（不在途的行），所以可空，
/// 用 NULL 而不是 0 表达「没有这个时刻」。
/// 加列走 ALTER 的全部理由（为什么不动 v1 的 DDL、为什么不能写
/// IF NOT EXISTS、幂等靠版本号）与 [`V2_SCHEMA`] 完全相同，不赘述。
const V6_SCHEMA: &str = "
-- ── requests 补两列（schema v6）──────────────────────────────
ALTER TABLE requests ADD COLUMN phase TEXT NOT NULL DEFAULT '';
ALTER TABLE requests ADD COLUMN phase_started_at INTEGER;
";

/// 版本 7：`requests` 补一列（schema v7）—— 这条请求是不是**模型测试**发起的。
///
/// ── 存什么 ──────────────────────────────────────────────────
/// `is_test = 1`：这条明细来自模型管理页的「测试」（`api::model_test`）；
/// `0`（默认，含全部旧行）：真实流量。
///
/// ── 为什么要有它（而不是靠「模型名 / 来源」猜）────────────────
/// 测试请求与真实请求**走的是同一条转发链路**（这正是测试的价值：结论与生产
/// 同源），所以它们在明细里长得一模一样 —— 模型、账号、状态码、用量全都真实。
/// 唯一能分开它们的就是「这次是谁发起的」，而那只有入口知道。报表按天聚合
/// （`request_stats` 的 `fold_into_daily` 与 `rebuild_day`）据此跳过测试行，
/// 请求日志则照常显示并标出来。
///
/// 加列走 ALTER 的全部理由（为什么不动 v1 的 DDL、为什么不能写
/// IF NOT EXISTS、幂等靠版本号）与 [`V2_SCHEMA`] 完全相同，不赘述。
const V7_SCHEMA: &str = "
-- ── requests 补一列（schema v7）──────────────────────────────
ALTER TABLE requests ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
";

/// 版本 8：account_usage_records 表 —— 每账号一条余额查询记录（一账号一行，
/// 主键即账号 id，重复写入天然是 UPSERT）。
///
/// 存什么：`usage` 是适配器返回的**归一化余额 JSON 原文**（与 `/api/accounts/usage`
/// 行里的 `usage` 同一份形状，前端按它渲染余额列），`error` / `code` 是失败行的
/// 原因与机器标记（与快照行同语义）。`remaining` 是从 usage 里提出的**数字**投影
/// （归一化家 = `available`，workbuddy 既有形状 = `totalLeft`）：转发选路的
/// 「余额不足跳过」每条请求都要比一次，从 JSON 里现场解析太奢侈，主键查一列即可；
/// `unlimited` 单独一列，workbuddy 的 ∞ 账号不参与阈值判定。
///
/// ── 为什么 `remaining` 只在成功时覆写 ────────────────────────
/// 失败行保留上次成功的数值：欠费判定不因「这次查询失败」而放行（避免
/// 「查询失败 → 放行 → 402」的窗口期），恢复需要查询成功且数值回到阈值之上。
/// 失败本身的展示信息在 `error` / `code` 里，二者互不覆盖。
///
/// 为什么时间是 INTEGER 毫秒而不是 DATETIME：调度判定（到期 = 上次尝试 +
/// 间隔）要的是可直接比较的毫秒数，与 `logging::now_ms` 同一口径，读出来即用。
const V8_SCHEMA: &str = "
-- ── account_usage_records：每账号的余额查询记录（schema v8）──
CREATE TABLE IF NOT EXISTS account_usage_records (
  account_id      TEXT PRIMARY KEY,
  usage           TEXT,
  error           TEXT,
  code            TEXT,
  remaining       REAL,
  unlimited       INTEGER NOT NULL DEFAULT 0 CHECK (unlimited IN (0, 1)),
  last_success_at INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER NOT NULL DEFAULT 0,
  updated_at      INTEGER NOT NULL DEFAULT 0
);
";

/// 版本 9：给 `requests` 补「按账号 + 时间」的聚合索引。
///
/// ── 它服务什么 ──────────────────────────────────────────────
/// 账号限制器的 **Token 消耗规则**：每条规则问的是「这个账号在当前重置窗口
/// （对齐自然时间的固定窗口，30 分钟 ~ 24 小时）内一共消耗了多少 Token」——
/// 一次 `SELECT account_id, SUM(total_tokens) FROM requests
/// WHERE account_id = ? AND ts >= ?` 的聚合。没有这个索引它只能走
/// `idx_requests_ts` 全表扫到过滤条件上，限制器的心跳刷新（每 10 秒一轮）
/// 会把请求明细表整个翻一遍。
///
/// 为什么是复合索引 `(account_id, ts)` 而不是只补 `account_id`：窗口过滤
/// （`ts >= 窗口起点`）要在**同一账号内**做范围扫描，复合索引让聚合变成
/// 一次有序的范围读；单独的 account_id 索引拿到行号后还得回表逐行比 ts。
///
/// 聚合查询的全部调用方：`core::limiter` 的窗口刷新（按 distinct 周期分组
/// 查）与单账号即时复查（自动禁用判定）。
const V9_SCHEMA: &str = "
-- ── requests 补按账号聚合的索引（schema v9）──────────────────
CREATE INDEX IF NOT EXISTS idx_requests_account_ts ON requests(account_id, ts);
";

/// 版本 10：requests 补「选路决策快照」一列。
///
/// 存整个决策 JSON 的原文（`{strategy, sticky, stickyHit, picked, ordered[],
/// blocked[]}`，采集侧已截断到各有界条数）。DEFAULT NULL：旧行与「没走到
/// 选路」的请求都是「没有决策」—— 展示层对两者不渲染同一段，与
/// `attempt_details` 的 `'[]'` 不同（那表达「空表」是有意的信息，这里 NULL
/// 就是「没这回事」，不必造一种空形态）。
const V10_SCHEMA: &str = "
-- ── requests 补选路决策快照列（schema v10）───────────────────
ALTER TABLE requests ADD COLUMN route TEXT;
";

/// 版本 11：checkin_records 表 —— 签到记录的**每账号明细台账**。
///
/// 存什么：每执行一次签到（定时条目轮次 / 启动补签 / 手动批量 / 单账号 /
/// 国际版活动领取），每个账号落一行。列的口径：
///   - `ts`：记账时刻（毫秒，`logging::now_ms` 同口径；排序与翻页游标）；
///   - `date`：北京时间 `YYYY-MM-DD`（上游自然日，`core::beijing` 的日期键 ——
///     「哪天的签到」按它算，跟机器时区无关，与调度判定同一份口径）；
///   - `source`：触发来源 `schedule / makeup / startup / manual / single /
///     activity`（见 `core::checkin_records` 的模块头），界面显示为「来源」列；
///   - `reason`：给日志看的那句（「到点触发（08:00）」「手动签到」…），原样存；
///   - `account_id` / `account_name` / `provider`：账号三件套（结果行里就有，
///     原样复制；账号删除后历史行仍然可读）；
///   - `outcome`：`success / already / pending / failed`（判定复用签到执行体的
///     同一对判据，判据只此一份，见 `core::checkin_records::classify`）；
///   - `ok`：`success|already → 1` 的布尔投影（「今日已完成」口径的 SQL 过滤列，
///     免得每个读点都写 `(outcome='success' OR outcome='already')`）；
///   - `message`：claim.msg 原文（「今日积分 +100」等**收益就在这里**）；
///   - `error`：执行错误原文（失败行的原因）；
///   - `kept_active`：国际版保活成功标记（保活对话 `pokeSucceeded` 或网页
///     会话 `webConversation.succeeded` 任一，见 `checkin_records::kept_active_of`）。
///
/// 为什么 row_id 用 AUTOINCREMENT：与 `requests` 同一理由 —— 它当翻页游标，
/// 复用 rowid 会让「翻页漏行 / 重行」。
///
/// 索引三个（ts / outcome / provider），对应记录页固定的三种过滤维度，
/// 刻意不做复合索引（与 logs 表同一取舍：组合多、量级小，让 SQLite 自己挑）。
const V11_SCHEMA: &str = "
-- ── checkin_records：签到记录的每账号明细台账（schema v11）────
CREATE TABLE IF NOT EXISTS checkin_records (
  row_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  date         TEXT NOT NULL DEFAULT '',
  source       TEXT NOT NULL DEFAULT '',
  reason       TEXT NOT NULL DEFAULT '',
  account_id   TEXT NOT NULL DEFAULT '',
  account_name TEXT NOT NULL DEFAULT '',
  provider     TEXT NOT NULL DEFAULT '',
  outcome      TEXT NOT NULL DEFAULT '',
  ok           INTEGER NOT NULL DEFAULT 0,
  message      TEXT,
  error        TEXT,
  kept_active  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_checkin_records_ts ON checkin_records(ts);
CREATE INDEX IF NOT EXISTS idx_checkin_records_outcome ON checkin_records(outcome);
CREATE INDEX IF NOT EXISTS idx_checkin_records_provider ON checkin_records(provider);
";

/// 版本 12：requests 补「来源客户端」一列（schema v12）。
///
/// 与 v5 / v7 / v10 同一形态（既有表加列，单条 ALTER，幂等靠版本号）：
/// `client` 存入口从下游 `User-Agent` 判出的客户端类型（`core::client`），
/// 请求日志的「客户端」列读它。DEFAULT ''：旧行与「请求没带 UA」的路径都是
/// 空串 —— 两者在展示层的处理相同（占位符），不必分两种形态。
const V12_SCHEMA: &str = "
-- ── requests 补来源客户端列（schema v12）─────────────────────
ALTER TABLE requests ADD COLUMN client TEXT NOT NULL DEFAULT '';
";
// v13 没有对应的 `*_SCHEMA` 常量：它只有一条 DELETE，且在 `apply_version`
// 的分支里用 `execute` 单独执行（要拿被删行数），语句就在那里 —— 见
// `SCHEMA_VERSION` 的 v13 段。

/// 版本 15：requests 补两条索引（schema v15）。
///
/// 与 v9 同一形态（既有表加索引，`CREATE INDEX IF NOT EXISTS`，幂等靠版本号）。
/// 两条索引各自的来历与代价见 [`SCHEMA_VERSION`] 的 v15 段。
///
/// `idx_requests_summary` 的列序 = `sql::SUMMARY_COLUMNS` 的列序**加前缀
/// `ts, is_test`**：`ts` 在最前才能支撑 `WHERE ts >= ? AND ts <= ?` 的范围扫描，
/// `is_test` 紧随其后是为了在索引内就过滤掉模型测试行（不必回表才知道要丢）。
/// 其余 5 列（`model` / `upstream_model` / `total_tokens` / `cache_read_tokens`
/// / `prompt_tokens`）就是报表要读的全部内容 —— 少一列就要回表，多一列白占
/// 空间与写入开销。
const V15_SCHEMA: &str = "
-- ── requests 补 status 索引（schema v15）─────────────────────
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
-- ── requests 补报表窄列覆盖索引（schema v15）─────────────────
CREATE INDEX IF NOT EXISTS idx_requests_summary ON requests(
  ts, is_test, model, upstream_model, total_tokens, cache_read_tokens, prompt_tokens
);
";

/// 版本 16：AI 助手的对话会话表（schema v16）。
///
/// ── 存什么 ──────────────────────────────────────────────────
/// 一条会话一行。列的口径：
///   - `id`：会话 id（前端生成，`crypto.randomUUID()` 形态的字符串）。让前端
///     生成而不是自增：新建会话时前端立刻要用这个 id 挂消息，等一次往返再拿到
///     它会让「点新建 → 立刻发第一句」出现一个必须等待的中间态；
///   - `title`：侧边栏显示的名字。取第一条用户消息的前若干字（前端算好传上来），
///     用户没改过就一直是它 —— 后端不做「自动起标题」那种额外一次上游调用；
///   - `messages`：**整条消息流的 JSON 原文**（`[{role, content, toolCalls?,
///     toolCallId?}, …]`，与发给上游的 wire 形态同构）。存原文而不是拆列的理由
///     见 [`SCHEMA_VERSION`] 的 v16 段；
///   - `model` / `reasoning`：这条会话最后用的模型与思考等级。存**会话级**而不是
///     每条消息各带一份：用户换模型是「这条对话从现在起换个模型」，不是逐条
///     指定；重开一条会话时前端从这两个字段恢复选择器；
///   - `created_at` / `updated_at`：毫秒时间戳。侧边栏按 `updated_at` 倒序排
///     （最近聊过的在最上面），`updated_at` 每次保存都刷新。
///
/// ── 索引 ────────────────────────────────────────────────────
/// 只有一条 `updated_at` 倒序索引：侧边栏的全部查询就是「按最近更新排序列出」，
/// 没有按标题 / 模型检索的需求（会话量级是几十条，前端一次全取即可）。
const V16_SCHEMA: &str = "
-- ── assistant_sessions：AI 助手的对话会话（schema v16）───────
CREATE TABLE IF NOT EXISTS assistant_sessions (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL DEFAULT '',
  messages    TEXT NOT NULL DEFAULT '[]',
  model       TEXT,
  reasoning   TEXT,
  created_at  INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_assistant_sessions_updated ON assistant_sessions(updated_at DESC);
";

const V17_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS account_limiter_events (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_limiter_events_account_time ON account_limiter_events(account_id, ts, channel);
INSERT OR IGNORE INTO account_limiter_events (id, account_id, model, ts, tokens, requests)
SELECT 'legacy:' || row_id, account_id,
       CASE WHEN upstream_model != '' THEN upstream_model ELSE model END,
       ts, MAX(total_tokens, 0), 1
FROM requests WHERE account_id != '' AND status != 0 AND attempts > 0;
";

/// 版本 23：requests 补「积分消耗」一列（schema v23）。
///
/// 与 v5 / v7 / v10 / v12 同一形态（既有表加列，单条 ALTER，幂等靠版本号）。
/// 为什么是 **REAL 且可空**，而不是像 token 四列那样 `INTEGER NOT NULL DEFAULT 0`：
///   · 上游的 `credit` 是小数（WorkBuddy 实测 0.03～0.31），整数列会把读数截断；
///   · `NULL` 表达「这一家没上报 / 旧行没有」，0 表达「上报了 0」。展示层对前者
///     显示「—」、对后者显示「0」—— 把两者并成 0 会让「没读到」看起来像
///     「这条请求免费」，正是余额/用量一列最怕的那种假读数。
const V23_SCHEMA: &str = "
-- ── requests 补积分消耗列（schema v23）──────────────────────
ALTER TABLE requests ADD COLUMN credit REAL;
";

/// 把库升到 [`SCHEMA_VERSION`]（幂等：已是最新版时什么都不做）。
///
/// **库版本高于本程序时返回 `Err` 拒绝打开**（v14 起有意反转的一条既有决定，
/// 完整论证见函数体里那个分支的注释）：加密后的 `accounts.data` 被旧程序当坏
/// 数据跳过、再被它的差异写当成「内存里没有」删掉，静默放行等于「回退一次 =
/// 账号被删」。库版本**低于**本程序则照常逐版本升级；**等于**则空操作。
///
/// 返回 `rusqlite::Result` 而不是本模块自造的字符串错误：调用方 `Db::open`
/// 是唯一消费点，它把错误包成一句人能读的话（`format!`）就够了；而这里需要
/// 区分「读版本号失败 / 跑 DDL 失败 / 写版本号失败」三种，保留 rusqlite 的
/// 错误类型（含 SQLite 的错误码与消息）才说得清是哪一步坏的。那句「库比程序新」
/// 的拒绝理由用 `ToSqlConversionFailure` 承载（它的 `Display` 就是原话）。
/// ── 版本 47：双形态档案（本机 / 网关）────────────────────────────
///
/// 一台设备可以保存多条接入方式，但同一时刻只有一条生效：`active` 列 +
/// 部分唯一索引 `WHERE active = 1` 由数据库保证「不会同时有两条生效」。
/// 切换时 `generation` 自增，用于让按代缓存（模型目录 / 头像 / 会话）失效。
/// `key_sealed` 存 `crypto::seal` 的信封，空串表示该档案不需要密钥（本机形态）。
const V47_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS profiles (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  label       TEXT NOT NULL DEFAULT '',
  gateway_url TEXT NOT NULL DEFAULT '',
  key_sealed  TEXT NOT NULL DEFAULT '',
  generation  INTEGER NOT NULL DEFAULT 1,
  active      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_profiles_created ON profiles(created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_active ON profiles(active) WHERE active = 1;
";

/// ── 版本 48：插件商店的安装记录（回滚点）────────────────────────
///
/// 一行一个包，六个字段就是「回滚需要知道的全部」：
///   · `version`：**由插件商店装上的**当前版本（磁盘上的真相仍是
///     `plugins/<id>/<version>/`，见 `plugin_host::list_packs`）；
///   · `previous_version`：上一版，回滚时被装回来的就是它；空串 = 没有回滚点
///     （首装，或已经回滚过一次用掉了）；
///   · `installed_at`：毫秒时间戳，与 `InstalledPack.installed_at` 同一时钟；
///   · `verified`：这次安装是否过了签名校验（`0/1`，界面显示可信度用）；
///   · `source`：安装来源标识；本切片只有 `local`（本地目录源），将来加远端
///     源时在这里区分，不改表结构。
///
/// ── 为什么不在表里存「已装清单」──────────────────────────────
/// 已装清单的唯一真相是磁盘：`plugins/<id>/<version>/` 存不存在、入口文件在不在
/// （`PackSummary.entry_present`）。把清单也落一张表就会有两份真相 —— 用户手动
/// 删掉包目录后，按表渲染的界面会显示一个装不了的「已安装」。所以这张表只在
/// 「装完 / 回滚完」写、「卸载」删，读取只发生在回滚那一条路径上。
///
/// ── 为什么单独一个索引都没有 ────────────────────────────────
/// 访问模式只有两种：按主键 `id` 取一行（回滚）、按 `id` 删一行（卸载）。
/// 两者都走主键索引；`installed_at` 目前没有列表查询会用到，多建一个索引只是
/// 让每次安装多写一次 B 树。
///
/// （v49 起这张表多一列 `archive_sha256`：回滚时比对缓存归档字节用的摘要
/// 基准，见 [`V49_SCHEMA`]。）
const V48_SCHEMA: &str = "
-- ── plugin_store_installs：插件商店的安装记录（只记版本与回滚点）──────
CREATE TABLE IF NOT EXISTS plugin_store_installs (
  id               TEXT PRIMARY KEY,
  version          TEXT NOT NULL DEFAULT '',
  previous_version TEXT NOT NULL DEFAULT '',
  installed_at     INTEGER NOT NULL DEFAULT 0,
  verified         INTEGER NOT NULL DEFAULT 0,
  source           TEXT NOT NULL DEFAULT ''
);
";

/// ── 版本 49：安装记录补「回滚归档摘要」`archive_sha256`─────────────
///
/// 回滚只做一件事：把 `previous_version` 的归档再装一遍。那份归档来自
/// `plugin-store/archives/{id}/{previous}.zip` 缓存，而缓存是本机可写文件 ——
/// 没有可信基准就只能退回「目录条目摘要 / 归档签名」，目录一升级（这个包只剩
/// 新版本、或者整个下架）两条兜底同时失效，未签名的包再也回滚不了。
///
/// 这一列就是补上的那个基准：`install` / `update` 成功写记录时，把**回滚点
/// 归档**的 sha256 一起写进来（首装 / 回滚后没有回滚点，则写本次装上的归档
/// 摘要，供下一次更新接续成新的回滚点）；`rollback` 拿它比对缓存字节。空串
/// 表示「这行是 v48 及更早写的，没有摘要」，回滚退回目录条目摘要，再没有才
/// 要求签名。
///
/// 为什么不像别的版本那样直接 `execute_batch`：SQLite 的
/// `ALTER TABLE ... ADD COLUMN` **不支持** `IF NOT EXISTS`（见 V2_SCHEMA 的
/// 说明）。版本号本来能保证只跑一次，但 v45 / v46 已经立下了「先查
/// `pragma_table_info` 再补列」的写法 —— 它对「版本号已经是 49、列却因为中途
/// 失败没加上」的库也能自愈，代价只是一次 PRAGMA 查询，所以这里跟随那两版。
const V49_SCHEMA: &str = "
-- ── plugin_store_installs 补回滚归档摘要（schema v49）─────────────
ALTER TABLE plugin_store_installs ADD COLUMN archive_sha256 TEXT NOT NULL DEFAULT '';
";

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if current == SCHEMA_VERSION {
        // 已是最新版：什么都不做（全新库跑完建表之后、已升级的库每次启动都走这里）。
        return Ok(());
    }
    if current > SCHEMA_VERSION {
        // ── 库比程序新：**拒绝打开**（本切片有意反转的一条既有决定）─────────
        //
        // 改造前这里的口径是「不报错、也不动库」：理由写的是「用户从新版回退到
        // 旧版，报错会让旧版直接起不来，而他只是想回退一次」。那条理由在
        // `accounts.data` 是明文的年代成立 —— 旧程序读不懂新库的新列/新表，
        // 但账号那几张表它写得回去，最坏是丢一点新功能的数据。
        //
        // **本版起它不再成立**：`accounts.data` 是 `enc1:` 密文（v14 起），而旧程序
        // （`SCHEMA_VERSION <= 13`）的 `decode_data` 只认明文 JSON —— 于是：
        //   1. 旧程序读出每一行都会失败，把它们**当成坏数据跳过** → 界面上账号
        //      全部消失；
        //   2. 更致命的是写路径：旧程序的 `save_state` 按 id 做差异写，「库里有、
        //      内存状态里没有」的行会被 `DELETE FROM accounts WHERE id = ?` ——
        //      它读不出来的那些密文行**恰好**落进这个分支。于是「回退一次并触发
        //      任意一次账号写入」= 把加密后的账号**静默删光**。
        // 静默放行等于「回退一次 = 账号被删」，而账号数据丢了是不可逆的用户损失
        // —— 所以这里改成明确失败：让启动在日志里说清原因，用户退回去用新版。
        //
        // 这不是「降级 schema」（那才需要删列删表、不可逆，本函数从没做过，也不
        // 会做）：这里只是**在动手之前先拒绝**，库文件一个字节都不碰。
        //
        // 用什么承载这句错误：`ToSqlConversionFailure` 的 `Display` 就是里面那句
        // 话的原文（本仓既有手法，见 `db::migrate::logs::assign_log_id` 的说明），
        // 于是 `Db::open` 的 `format!("建表/升级 schema 失败: {error}")` 会把这段
        // 话原样带到启动日志里。
        return Err(rusqlite::Error::ToSqlConversionFailure(
            format!(
                "库 schema 版本（{current}）高于当前程序（{SCHEMA_VERSION}）：这通常是回退到了旧版本。\
                 请使用更新的程序，或从备份恢复——用旧程序打开会把加密后的账号静默删除。"
            )
            .into(),
        ));
    }
    // v13 清掉的历史正文行数（0 = 这一轮什么都没删）：循环后据此决定是否
    // VACUUM（见本函数尾部那段）。放循环外是因为 VACUUM 不能在事务里跑。
    let mut cleaned_raw_rows = 0usize;
    for version in (current + 1)..=SCHEMA_VERSION {
        // 每个版本一个独立事务：DDL 与版本号必须一起生效或一起不生效，
        // 否则中断后会出现「表已建、版本号还是旧的」（下次启动重跑 DDL，
        // 靠 IF NOT EXISTS 能过）与「版本号已新、表没建全」（**跑不过去**）
        // 两种错位，后者更糟，所以宁可牺牲「一次提交全部版本」的原子性。
        //
        // 用 `unchecked_transaction()` 而不是 `transaction()`：后者要
        // `&mut Connection`，而本函数的签名是 `&Connection`（它在 `Db::open`
        // 里被调用，那时 `Db` 还没构造出来，拿不到 `with_mut`）。「同一连接上
        // 不能有嵌套事务」这条约束由调用点保证 —— `Db::open` 持有唯一那把锁，
        // 迁移期间不会有第二个访问者。
        //
        // 注意 `tx` 不需要 `mut`：`pragma_update` / `commit` 都只取 `&self`，
        // 写事务的独占性由 SQLite 自己保证（同一连接上不允许第二条语句并发），
        // 不是靠 Rust 的独占借用。
        let tx = conn.unchecked_transaction()?;
        apply_version(&tx, version, &mut cleaned_raw_rows)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    if cleaned_raw_rows > 0 {
        // ── 删完之后顺手 VACUUM 一次（v13 的「省空间」在这里真正落地）──
        // `DELETE` 只是把行标成空闲页，库文件**不会缩小** —— 对「升级后马上想
        // 看到磁盘降下来」的用户，只有 VACUUM（重建整库文件）才把空闲页还给
        // 文件系统。触发条件是 `cleaned_raw_rows > 0`：全新库（表本来就空）与
        // 已升过级的库都删 0 行、不付这个代价；只有「确实有历史正文被清掉」的
        // 那次升级会做一遍整库重建（几十 MB 的库通常秒级，一次性成本）。
        //
        // VACUUM 不能在事务里，所以放在循环外（每个版本的事务都已提交）；
        // 失败**不报错**：数据已经删掉了，回收空间是尽力而为的优化 —— 用户
        // 之后仍可在请求日志页的「清理」弹窗里手动压缩（那条路有后台线程与
        // 进度状态，见 `RequestStats::compact`）。
        //
        // VACUUM 前后各做一次 checkpoint（与 `RequestStats::compact` 同形，理由
        // 见那边模块注释）：WAL 模式下 VACUUM 的整库重建会全部落进 `-wal`，
        // 少了尾部那次截零，空间只是从主库搬到 WAL、总占用不降反升（issue #297）。
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        let _ = conn.execute_batch("VACUUM;");
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    Ok(())
}

/// 执行某个版本的 DDL / 数据动作，并把「清掉的历史正文行数」带回给 `migrate`
/// （只有 v13 会写非零值，其余版本写 0）。**新增版本时在这里加一个分支**，
/// 并在上面写好该版本的建表/改表语句常量。
///
/// `cleaned_raw_rows` 做成出参而不是返回值：绝大多数分支只是跑一段 DDL、
/// 没有数据要上报，若改成 `Result<usize>` 则每个分支都得包一层 `Ok(0)`
/// （形式噪音），出参让「只有关心它的那一版」写它。
///
/// `_` 分支**报错**，不再静默通过（2026-12 收紧，P2）。
///
/// 旧写法是 `_ => Ok(())`，理由是「版本号是外部输入，越过 [`SCHEMA_VERSION`]
/// 的版本不该 panic」。那个理由只对了一半：**不该 panic** 是对的，但**悄悄
/// 成功**是错的。`migrate` 的主循环上界是 `SCHEMA_VERSION`，所以走到 `_` 的
/// 只有一种真实情形 —— **有人把 `SCHEMA_VERSION` 抬高、却漏写这一版的迁移
/// 臂**。旧写法下那一步照样 `Ok`，`user_version` 被推到新版本号、DDL 一条
/// 没跑，库从此「版本号新、表结构旧」；而 `migrate` 开头的
/// `current == SCHEMA_VERSION` 早退会让它此后每次启动都空操作 —— 错位的库
/// 再也修不回来，且**不会有任何测试变红**（这正是本次要修的那个静默漏臂）。
///
/// 现在改成 `Err`：漏写迁移臂 ⇒ 该版本的事务回滚、`user_version` **不推进**、
/// 启动日志里出现一句人读得懂的错（`Db::open` 的
/// `format!("建表/升级 schema 失败: {error}")` 会把这段原话带出来），下次
/// 启动干净重试。仍然不 panic —— release 是 `panic = abort`，一次越界索引
/// 就会带走整个应用，而这里要的只是「失败得响亮且可重试」。
///
/// ⚠️ 新增版本时**必须**在这里加一个分支（哪怕是 v14 那种「有据的空操作」也
/// 要显式写出来，见那个分支的注释）。`db/schema_tests.rs` 的
/// `every_schema_version_up_to_schema_version_has_its_own_arm` 会盯着这件事。
fn apply_version(
    conn: &Connection,
    version: i64,
    cleaned_raw_rows: &mut usize,
) -> rusqlite::Result<()> {
    match version {
        1 => conn.execute_batch(V1_SCHEMA),
        // v2：requests 补两个 JSON 文本列（重试链 / 敏感词命中）。
        // 与 v1 的差别只有一条：这里是 ALTER 而不是 CREATE，所以**没有**
        // IF NOT EXISTS 可用（见 V2_SCHEMA 的说明），幂等由版本号保证。
        2 => conn.execute_batch(V2_SCHEMA),
        // v3：request_raw 原始报文表（新表用 CREATE IF NOT EXISTS，见 V3_SCHEMA）
        3 => conn.execute_batch(V3_SCHEMA),
        // v4：重放 v3 建表（修复「版本号 3、表却不在」的存量库，见 SCHEMA_VERSION）
        4 => conn.execute_batch(V4_SCHEMA),
        // v5：requests 补两个思考等级列（下游指定 / 上游实际发出，见 V5_SCHEMA）
        5 => conn.execute_batch(V5_SCHEMA),
        // v6：requests 补阶段与阶段计时两列（在途请求的状态列读数，见 V6_SCHEMA）
        6 => conn.execute_batch(V6_SCHEMA),
        // v7：requests 补「测试来源」一列（模型测试的流量标记，见 V7_SCHEMA）
        7 => conn.execute_batch(V7_SCHEMA),
        // v8：account_usage_records 每账号余额记录表（取代旧 kv 快照，见 V8_SCHEMA）
        8 => conn.execute_batch(V8_SCHEMA),
        // v9：requests 补按账号聚合的索引（限制器的 Token 周期消耗聚合，见 V9_SCHEMA）
        9 => conn.execute_batch(V9_SCHEMA),
        // v10：requests 补「选路决策快照」一列（请求详情的路由回放，见 V10_SCHEMA）
        10 => conn.execute_batch(V10_SCHEMA),
        // v11：checkin_records 签到记录明细台账（签到记录页的数据源，见 V11_SCHEMA）
        11 => conn.execute_batch(V11_SCHEMA),
        // v12：requests 补「来源客户端」一列（请求日志的客户端列，见 V12_SCHEMA）
        12 => conn.execute_batch(V12_SCHEMA),
        // v13：清空预览对话的历史正文（一次性空间回收，见 SCHEMA_VERSION 的
        // v13 段）。先重放 v3 建表：存量库里有「版本号不低、request_raw 表却
        // 缺失」的个例（v4 就是为修它而加的）—— 对那种库直接 DELETE 会报
        // 「no such table」并把整个版本事务回滚，迁移就卡死了。
        // 用 `execute` 而不是 `execute_batch`：要拿被删行数带出去，`migrate`
        // 据此决定是否紧跟着 VACUUM（光 DELETE 不会让库文件缩小）。
        13 => {
            conn.execute_batch(V3_SCHEMA)?;
            *cleaned_raw_rows = conn.execute("DELETE FROM request_raw", [])?;
            Ok(())
        }
        // v14：账号 `data` 列改为密文（`enc1:` 信封）。
        // **这一版没有 DDL**，所以是空操作：加密是逐行的内容变换（由启动迁移
        // `account_store::store_admin::encrypt_legacy_accounts` 把存量明文行就地
        // 加密），没有列要加、没有表要建、也没有历史行要删（`cleaned_raw_rows`
        // 保持 0，不触发 VACUUM）。版本号的作用在**旧程序那一侧**：它让旧程序
        // 读到 v14 库时明确失败（见 `migrate` 的拒绝分支），而不是把密文当坏
        // 数据跳过后又删掉。完整说明见 [`SCHEMA_VERSION`] 的 v14 段。
        14 => Ok(()),
        // v15：requests 补两条索引（status 的定位 + 报表窄列的覆盖，见
        // V15_SCHEMA 与 SCHEMA_VERSION 的 v15 段）。
        15 => conn.execute_batch(V15_SCHEMA),
        // v16：assistant_sessions 助手对话会话表（见 V16_SCHEMA 与
        // SCHEMA_VERSION 的 v16 段）。新表用 CREATE IF NOT EXISTS，幂等。
        16 => conn.execute_batch(V16_SCHEMA),
        17 => conn.execute_batch(V17_SCHEMA),
        18 => conn.execute_batch(include_str!("schema_source_stats.sql")),
        19 => conn.execute_batch(include_str!("schema_assistant_images.sql")),
        20 => conn.execute_batch(include_str!("schema_debug_raw.sql")),
        21 => conn.execute_batch(include_str!("schema_assistant_title.sql")),
        // v22：清掉「模型目录刷新」在旧成败判据下累积的假失败冷却（见 V22 注释）
        22 => reset_model_refresh_cooldown(conn),
        // v23：requests 补「积分消耗」一列（请求日志的积分列，见 V23_SCHEMA）
        23 => conn.execute_batch(V23_SCHEMA),
        24 => conn.execute_batch(include_str!("schema_client_identification.sql")),
        25 => conn.execute_batch(include_str!("schema_tool_images.sql")),
        26 => conn.execute_batch(include_str!("schema_maintenance.sql")),
        27 => conn.execute_batch(include_str!("schema_coding.sql")),
        28 => conn.execute_batch(include_str!("schema_model_recency.sql")),
        29 => conn.execute_batch(include_str!("schema_usage_query.sql")),
        30 => conn.execute_batch(include_str!("schema_usage_diagnostics.sql")),
        31 => conn.execute_batch(include_str!("schema_checkin_records_index.sql")),
        32 => conn.execute_batch(include_str!("schema_model_pricing.sql")),
        33 => conn.execute_batch(include_str!("schema_task_plugins.sql")),
        34 => conn.execute_batch(include_str!("schema_privacy_redaction.sql")),
        35 => conn.execute_batch(include_str!("schema_local_direct.sql")),
        36 => local_direct_v36::migrate_local_direct_antigravity(conn),
        37 => conn.execute_batch(include_str!("schema_request_protocol.sql")),
        38 => conn.execute_batch(include_str!("schema_api_key_usage.sql")),
        39 => conn.execute_batch(include_str!("schema_request_speed.sql")),
        40 => conn.execute_batch(include_str!("schema_summary_index.sql")),
        41 => conn.execute_batch(include_str!("schema_v41_indexes.sql")),
        42 => conn.execute_batch(include_str!("schema_task_plugins_source.sql")),
        43 => v43_upgrade_logs_and_indexes(conn),
        44 => v44_upgrade_request_speed_status(conn),
        45 => v45_upgrade_local_direct_device_cols(conn),
        46 => v46_upgrade_request_ids(conn),

        47 => conn.execute_batch(V47_SCHEMA),
        // v48：plugin_store_installs 插件商店安装记录（回滚点，见 V48_SCHEMA）。
        // 新表用 CREATE IF NOT EXISTS，幂等。
        48 => conn.execute_batch(V48_SCHEMA),
        // v49：安装记录补回滚归档摘要（见 V49_SCHEMA 与 v49 的 helper）。
        // ALTER 没有 IF NOT EXISTS，helper 里先查 PRAGMA 再加。
        49 => v49_upgrade_install_archive_digest(conn),
        // v50：网关 Key 补显式角色（对 kv.apiKeys 的 JSON 数据迁移，见
        // SCHEMA_VERSION 的 v50 段；不是 ALTER TABLE）。
        50 => v50_upgrade_api_key_roles(conn),
        // v51：把 v50 误升成 admin 的受限老 Key 降回 user（对 kv.apiKeys 的
        // JSON 数据迁移，见 SCHEMA_VERSION 的 v51 段；不是 ALTER TABLE）。
        51 => v51_demote_restricted_admin_api_keys(conn),
        // v52：把 role 的 null / 空串 / 未知值归一化（受限 → user，否则 → admin；
        // 对 kv.apiKeys 的 JSON 数据迁移，见 SCHEMA_VERSION 的 v52 段；不是 ALTER）。
        52 => v52_normalize_api_key_roles(conn),
        // v53：task_plugins 补人机验证声明与用户开关两列（上游 v3.6.7 的「版本 47」，
        // 按「上游版本号顺延」排到这里；见 SCHEMA_VERSION 的 v53 段）。
        53 => v53_upgrade_task_plugins_captcha(conn),
        // v54：重建报表 24 小时趋势覆盖索引（上游 v3.6.7 的「版本 48」，
        // 语句见 schema_summary_speed_index.sql）。
        54 => conn.execute_batch(include_str!("schema_summary_speed_index.sql")),
        // 未知版本：**报错**（理由见上面的函数注释）。正常路径走不到这里 ——
        // `migrate` 的循环上界就是 SCHEMA_VERSION；能走到说明「SCHEMA_VERSION
        // 抬了、这一版的迁移臂没写」。那时必须让整个版本事务回滚、`user_version`
        // 不推进，否则库会停在「版本号新、表结构旧」的错位状态，且没有任何
        // 测试会变红。
        //
        // 错误用 `ToSqlConversionFailure` 承载而不是自造类型：与上面「库比程序新」
        // 那处同一手法 —— 它的 `Display` 就是这句话的原文，`Db::open` 的
        // `format!("建表/升级 schema 失败: {error}")` 会把原话带到启动日志里。
        // v55：请求日志与报表清理分离标记（上游 v3.6.9 的「版本 49」，按上游版本号顺延
        // 排到本仓库 55——47–54 已被本仓库占用，见 SCHEMA_VERSION 注释）。helper 先查
        // PRAGMA 再加列。
        55 => v55_upgrade_request_clear_flags(conn),
        // v56：request_daily 补 client_ip_stats 列（上游 v3.6.9 的「版本 50」）。
        56 => v56_upgrade_request_client_ip(conn),
        // v57：补齐 client_ip_stats 并升级 idx_requests_summary 覆盖索引（上游 v3.6.9 的
        // 「版本 51」，语句见 schema_v57_report_perf.sql）。
        57 => v57_upgrade_report_perf(conn),
        // v58：请求日志索引纳入 log_cleared（上游 v3.6.10 的「版本 52」，按上游版本号顺延
        // 排到本仓库 58；语句见 schema_v58_log_cleared_indexes.sql，与上游逐字一致）。
        58 => conn.execute_batch(include_str!("schema_v58_log_cleared_indexes.sql")),
        // v59：debug_traffic 三档调试模式与真实错误尝试记录（上游 v3.7.8 的「版本 53」，按
        // 上游版本号顺延排到本仓库 59；语句见 v59_upgrade_debug_traffic_error_attempts）。
        59 => v59_upgrade_debug_traffic_error_attempts(conn),
        _ => Err(rusqlite::Error::ToSqlConversionFailure(
            format!(
                "schema 迁移缺少版本 {version} 的迁移臂（SCHEMA_VERSION = {SCHEMA_VERSION}）。
 新增版本时必须在 apply_version 里补一个分支——哪怕是空操作也要显式写出。"
            )
            .into(),
        )),

    }
}

/// 版本 50：给 `kv.apiKeys` 里每条老 Key 补 `"role":"admin"`。
///
/// 幂等：已经有 `role` 的条目一个字节都不改；没有 `apiKeys` 键（全新库 / 从没
/// 配过 Key）直接返回。解析失败**不阻断迁移**：配置 JSON 坏掉时让启动继续
/// （读侧本来就会退回「没有 Key」的空表），而不是把用户挡在门外；下一次保存
/// 会以合法形态覆盖它。
fn v50_upgrade_api_key_roles(conn: &Connection) -> rusqlite::Result<()> {
    let stored: Option<String> = conn
        .query_row("SELECT value FROM kv WHERE key = 'apiKeys'", [], |row| row.get(0))
        .optional()?;
    let Some(stored) = stored else {
        return Ok(());
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&stored) else {
        return Ok(());
    };
    let Some(items) = value.as_array_mut() else {
        return Ok(());
    };
    let mut changed = false;
    for item in items {
        let Some(object) = item.as_object_mut() else {
            continue;
        };
        if !object.contains_key("role") {
            object.insert("role".to_string(), serde_json::json!("admin"));
            changed = true;
        }
    }
    if changed {
        conn.execute(
            "UPDATE kv SET value = ?1 WHERE key = 'apiKeys'",
            [value.to_string()],
        )?;
    }
    Ok(())
}

/// 版本 51：把 v50 一次性写成 `admin` 的**受限**老 Key 降回 `user`。
///
/// 判据：`role` 显式为 `admin`（大小写不敏感，与读侧解析同口径）且
/// `core::api_keys::key_object_is_restricted` 为真。真正无限制的条目保持
/// `admin`；`role=user` 或没有 `role` 的条目一律不碰 —— 本函数只往 `user`
/// 一个方向写，手工设成 `user` 的 Key 不会被改回 `admin`。
///
/// 判据的**六维**（提供商 / 指定账号 / 路由组 / 模型白名单、用量限额、并发上限）
/// 与 `KeyScope::is_restricted()` 逐维一致，其中账号 / 路由组两维是 S-41 补上的
/// —— 改动任一侧的维度集合都必须同时改另一侧（`key_object_is_restricted` 的
/// 文档里有对照表）。
///
/// 幂等：降权后条目变成 `user`，再跑一次不再命中，落盘字节不变；没有
/// `apiKeys` 键直接返回；JSON 解析失败不阻断启动（与 v50 同一取向，完整
/// 理由见 [`v50_upgrade_api_key_roles`]）。
fn v51_demote_restricted_admin_api_keys(conn: &Connection) -> rusqlite::Result<()> {
    let stored: Option<String> = conn
        .query_row("SELECT value FROM kv WHERE key = 'apiKeys'", [], |row| row.get(0))
        .optional()?;
    let Some(stored) = stored else {
        return Ok(());
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&stored) else {
        return Ok(());
    };
    let Some(items) = value.as_array_mut() else {
        return Ok(());
    };
    let mut changed = false;
    for item in items.iter_mut() {
        // 先做两次不可变判定，再拿可变借用：`key_object_is_restricted` 与
        // `is_admin_role` 都只看字段，不需要中途改。
        if !is_admin_role(item) {
            continue;
        }
        if !crate::server::core::api_keys::key_object_is_restricted(item) {
            continue;
        }
        if let Some(object) = item.as_object_mut() {
            object.insert("role".to_string(), serde_json::json!("user"));
            changed = true;
        }
    }
    if changed {
        conn.execute(
            "UPDATE kv SET value = ?1 WHERE key = 'apiKeys'",
            [value.to_string()],
        )?;
    }
    Ok(())
}

/// v51 用：条目是否**显式**写了 `role=admin`（`user` / 缺 `role` / 未知值 → false）。
///
/// 不把缺失当 admin：v50 已经把缺 `role` 的老条目补成 `admin`，走到 v51 还缺的
/// 只可能是脏数据；迁移不替脏数据发明角色 —— 读侧对这类值已改为 fail-closed
/// （`User`，见 `core::key_scope::KeyRole::from_stored`），v52 会把它们归一化。
fn is_admin_role(item: &serde_json::Value) -> bool {
    item.get("role")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|role| role.trim().eq_ignore_ascii_case("admin"))
}

/// 版本 52：把 `role` 读不出来的条目（`null` / 空串 / 未知值）归一化。
///
/// 判据：`role` **不是**合法值（`"user"` / `"admin"`，与 `KeyRole::parse` 同口径）
/// 才处理 —— 显式写了合法角色的条目一个字节都不改（v51 的降权结果与管理员事后
/// 授回的 `admin` 都在这一侧）。归一化方向看**实际限制**：
/// `core::api_keys::key_object_is_restricted` 为真 → `"user"`，否则 → `"admin"`。
///
/// ── 实现只有一份 ────────────────────────────────────────────
/// 本函数只做「读库 → 交给 `core::api_keys::normalize_api_keys_value` → 有改动才发
/// 一次 UPDATE」；判据与方向住在 `normalize_missing_roles`（见
/// [`crate::server::core::api_keys::normalize_missing_roles`]）。同一份规则还要服务
/// `config.json` 导入、云同步快照恢复与旧备份这三条绕开迁移的来源，**抄两份必然
/// 漂移**（S-41 就是判据漂移的实例）。`is_readable_role` 因此不再需要，已随之删除。
///
/// 幂等：写完就是两个合法值之一，再跑不再命中；没有 `apiKeys` 键直接返回；JSON
/// 解析失败不阻断启动（与 `v50_upgrade_api_key_roles` 同取向）。
fn v52_normalize_api_key_roles(conn: &Connection) -> rusqlite::Result<()> {
    let stored: Option<String> = conn
        .query_row("SELECT value FROM kv WHERE key = 'apiKeys'", [], |row| row.get(0))
        .optional()?;
    let Some(stored) = stored else {
        return Ok(());
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&stored) else {
        return Ok(());
    };
    // 非数组在这里返回 false（读侧本来就把非数组当成「没有 Key」），
    // 于是「有没有改动」与「要不要发 UPDATE」是同一个判断。
    if !crate::server::core::api_keys::normalize_api_keys_value(&mut value) {
        return Ok(());
    }
    conn.execute(
        "UPDATE kv SET value = ?1 WHERE key = 'apiKeys'",
        [value.to_string()],
    )?;
    Ok(())
}

/// 版本 49：为 `plugin_store_installs` 补 `archive_sha256`（回滚归档摘要）。
///
/// 查 `pragma_table_info` 而不是直接 `ALTER`：`ADD COLUMN` 不支持
/// `IF NOT EXISTS`，而「版本号已经推上去、列却没加上」的库（迁移事务提交前
/// 进程被杀、或用户手工拷过库文件）在下次启动时不该被一句
/// `duplicate column name` 挡在门外。加过就返回 `Ok(())`，迁移照常推进版本号。
fn v49_upgrade_install_archive_digest(conn: &Connection) -> rusqlite::Result<()> {
    let has_column: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('plugin_store_installs') WHERE name = 'archive_sha256'",
        [],
        |row| row.get(0),
    )?;
    if has_column > 0 {
        return Ok(());
    }
    conn.execute_batch(V49_SCHEMA)
}

/// 版本 57：为 `request_daily` 补齐 `client_ip_stats` 列并升级 `idx_requests_summary` 覆盖索引。
fn v57_upgrade_report_perf(conn: &Connection) -> rusqlite::Result<()> {
    let has_col: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('request_daily') WHERE name = 'client_ip_stats'",
        [],
        |row| row.get(0),
    )?;
    if has_col == 0 {
        conn.execute_batch(
            "ALTER TABLE request_daily ADD COLUMN client_ip_stats TEXT NOT NULL DEFAULT '[]';",
        )?;
    }
    conn.execute_batch(include_str!("schema_v57_report_perf.sql"))
}

/// 版本 50：为 `requests` 补齐 `client_ip` 列，记录直连客户端 IP（用于日志与报表排查）。
fn v56_upgrade_request_client_ip(conn: &Connection) -> rusqlite::Result<()> {
    let has_col: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('requests') WHERE name = 'client_ip'",
        [],
        |row| row.get(0),
    )?;
    if has_col == 0 {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN client_ip TEXT NOT NULL DEFAULT '';",
        )?;
    }
    Ok(())
}

/// 版本 49：为 `requests` 增加 `log_cleared` 与 `stats_cleared` 列，支持请求日志与报表独立清理。
fn v55_upgrade_request_clear_flags(conn: &Connection) -> rusqlite::Result<()> {
    let has_log_cleared: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('requests') WHERE name = 'log_cleared'",
        [],
        |row| row.get(0),
    )?;
    if has_log_cleared == 0 {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN log_cleared INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    let has_stats_cleared: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('requests') WHERE name = 'stats_cleared'",
        [],
        |row| row.get(0),
    )?;
    if has_stats_cleared == 0 {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN stats_cleared INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    Ok(())
}

/// 版本 46：为 `requests` 补齐上下游 request id 两列（请求日志的请求 ID 列与详情）。
fn v46_upgrade_request_ids(conn: &Connection) -> rusqlite::Result<()> {
    let has_downstream: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('requests') WHERE name = 'downstream_request_id'",
        [],
        |row| row.get(0),
    )?;
    let has_upstream: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('requests') WHERE name = 'upstream_request_id'",
        [],
        |row| row.get(0),
    )?;
    if has_downstream > 0 && has_upstream > 0 {
        return Ok(());
    }
    if has_downstream == 0 && has_upstream == 0 {
        return conn.execute_batch(include_str!("schema_request_ids.sql"));
    }
    if has_downstream == 0 {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN downstream_request_id TEXT NOT NULL DEFAULT '';",
        )?;
    }
    if has_upstream == 0 {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN upstream_request_id TEXT NOT NULL DEFAULT '';",
        )?;
    }
    Ok(())
}

/// 版本 53（上游 v3.6.7 的「版本 47」）：为 `task_plugins` 补充人机验证权限声明与用户开关列。
fn v53_upgrade_task_plugins_captcha(conn: &Connection) -> rusqlite::Result<()> {
    let has_declares: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('task_plugins') WHERE name = 'declares_captcha'",
        [],
        |row| row.get(0),
    )?;
    let has_allowed: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('task_plugins') WHERE name = 'captcha_allowed'",
        [],
        |row| row.get(0),
    )?;
    if has_declares == 0 {
        conn.execute_batch(
            "ALTER TABLE task_plugins ADD COLUMN declares_captcha INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    if has_allowed == 0 {
        conn.execute_batch(
            "ALTER TABLE task_plugins ADD COLUMN captcha_allowed INTEGER NOT NULL DEFAULT 1;",
        )?;
    }
    Ok(())
}

/// 版本 45：为 `local_direct_refs` 补齐 `device_id` 与 `device_name` 列，支持桌面客户端远端上报本机直连用量。
fn v45_upgrade_local_direct_device_cols(conn: &Connection) -> rusqlite::Result<()> {
    let has_device_id: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('local_direct_refs') WHERE name = 'device_id'",
        [],
        |row| row.get(0),
    )?;
    if has_device_id == 0 {
        conn.execute_batch(
            "ALTER TABLE local_direct_refs ADD COLUMN device_id TEXT NOT NULL DEFAULT '';",
        )?;
    }
    let has_device_name: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('local_direct_refs') WHERE name = 'device_name'",
        [],
        |row| row.get(0),
    )?;
    if has_device_name == 0 {
        conn.execute_batch(
            "ALTER TABLE local_direct_refs ADD COLUMN device_name TEXT NOT NULL DEFAULT '';",
        )?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_local_direct_refs_device_agent \
         ON local_direct_refs(device_id, agent_id, ts DESC);",
    )?;
    Ok(())
}

/// 版本 44：为 `requests` 补齐 `decode_status` 列，记录测速判定状态。
fn v44_upgrade_request_speed_status(conn: &Connection) -> rusqlite::Result<()> {
    let has_col: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('requests') WHERE name = 'decode_status'",
        [],
        |row| row.get(0),
    )?;
    if has_col == 0 {
        conn.execute_batch(
            "ALTER TABLE requests ADD COLUMN decode_status TEXT NOT NULL DEFAULT '';",
        )?;
    }
    Ok(())
}

/// 版本 43：为百万级日志 / 请求日志补齐 `routine` 列、回填存量兼容分类，并建立局部 / 覆盖索引。
fn v43_upgrade_logs_and_indexes(conn: &Connection) -> rusqlite::Result<()> {
    let has_routine: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('logs') WHERE name = 'routine'",
        [],
        |row| row.get(0),
    )?;
    if has_routine == 0 {
        conn.execute_batch("ALTER TABLE logs ADD COLUMN routine INTEGER NOT NULL DEFAULT 0;")?;
    }

    let mut last_id: i64 = 0;
    const BATCH: usize = 4096;
    loop {
        let mut batch_max_id = last_id;
        let mut fetched = 0usize;
        let updates = {
            let mut select = conn.prepare_cached(
                "SELECT id, ts, level, category, message, data FROM logs \
                 WHERE id > ?1 \
                   AND (category IN ('server', 'plugin') \
                     OR (category = 'account' AND level = 'error') \
                     OR message LIKE '[%' \
                     OR instr(COALESCE(data, ''), '\"routine\"') > 0) \
                 ORDER BY id ASC LIMIT ?2",
            )?;
            let rows = select.query_map(rusqlite::params![last_id, BATCH as i64], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            })?;
            let mut out = Vec::new();
            for item in rows {
                let (id, ts, raw_level, raw_category, raw_message, raw_data_str) = item?;
                fetched += 1;
                batch_max_id = id;
                let raw_data: Option<serde_json::Value> = raw_data_str
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok());
                let prepared = crate::server::logs_store::prepare_entry(
                    crate::server::logs_store::LogEntry {
                        id: id.max(0) as u64,
                        ts,
                        level: raw_level.clone(),
                        category: raw_category.clone(),
                        message: raw_message.clone(),
                        data: raw_data.clone(),
                    },
                );
                let routine = prepared.is_routine();
                if routine
                    || prepared.level != raw_level
                    || prepared.category != raw_category
                    || prepared.message != raw_message
                    || prepared.data != raw_data
                {
                    let data_json = prepared
                        .data
                        .as_ref()
                        .and_then(|v| serde_json::to_string(v).ok());
                    out.push((
                        prepared.level,
                        prepared.category,
                        prepared.message,
                        data_json,
                        i64::from(routine),
                        id,
                    ));
                }
            }
            out
        };

        if !updates.is_empty() {
            let mut update = conn.prepare_cached(
                "UPDATE logs SET level = ?, category = ?, message = ?, data = ?, routine = ? WHERE id = ?",
            )?;
            for (level, category, message, data_json, routine, id) in updates {
                update.execute(rusqlite::params![
                    level,
                    category,
                    message,
                    data_json,
                    routine,
                    id
                ])?;
            }
        }
        if fetched < BATCH {
            break;
        }
        last_id = batch_max_id;
    }

    conn.execute_batch(include_str!("schema_v43_million_logs_indexes.sql"))
}

/// 版本 22：把「模型目录刷新」那条任务的**失败冷却**清掉（数据修复，无 DDL）。
///
/// ── 修的是什么 ──────────────────────────────────────────────
/// 旧判据是 `failed == 0`（`core::scheduled_tasks::run_backend` 的
/// `TASK_MODEL_REFRESH` 分支）：**任何一家**提供商刷新失败就把整轮算作失败。
/// 而逐家失败是常态 —— 一家的登录态被上游作废（例如 CatPaw 的长期 401）就足以
/// 让每一轮都失败一次，`failures` 于是按 `1h × 2^(n-1)` 一路顶到 24 小时上限，
/// 其余能刷的家跟着一起停在旧清单上。界面上表现为「冷却中，N 小时后重试」，
/// 看起来就是刷新功能坏了。
///
/// 判据已改成与凭证维护同一条（`round_succeeded`：有成功就不算整轮失败），
/// 但**存量库里那串失败计数与 `retryAt` 还在**：不在这里清一次，用户升级后
/// 仍要干等到旧冷却到期（实测能到二十多小时），等于修复不生效。
///
/// ── 为什么只清模型刷新这一条 ─────────────────────────────────
/// 别的任务没有这个误判来源，它们的冷却记的是真实失败（断网 / 上游故障），
/// 一并清掉等于替用户提前解封、白打一轮上游。
///
/// ── 为什么在这里做而不是写个一次性标记键 ─────────────────────
/// `user_version` 本身就是「每个版本只跑一次」的事实来源（见 [`migrate`]），
/// 复用它零新增状态；而 kv 里再放一个标记键还要登记进 `RESERVED_KV_KEYS`，
/// 否则一次配置写入就会把它当「已删除的键」清掉、下次启动重跑一遍。
///
/// 失败不致命：状态是 `kv.backgroundTaskState` 里的一份 JSON，读不到 / 解析不出
/// 就当作「没有要修的」，不让它挡住整个升级。
fn reset_model_refresh_cooldown(conn: &Connection) -> rusqlite::Result<()> {
    use rusqlite::OptionalExtension;
    use serde_json::{json, Map, Value};

    let text: Option<String> = conn
        .query_row("SELECT value FROM kv WHERE key = 'backgroundTaskState'", [], |row| row.get(0))
        .optional()?;
    let Some(text) = text else { return Ok(()) };
    let Ok(mut states) = serde_json::from_str::<Map<String, Value>>(&text) else {
        return Ok(());
    };
    // 任务级键就是任务 id 本身（`scheduled_tasks::state_key`：模型刷新不是更新
    // 检查那种带仓库前缀的特例）。逐家的 `modelRefresh:<provider>` 键不动 ——
    // 它们的冷却记的是各家自己的失败，与这条误判无关。
    let Some(state) = states.get_mut("modelRefresh").and_then(Value::as_object_mut) else {
        return Ok(());
    };
    let had_cooldown = state.get("retryAt").and_then(Value::as_i64).unwrap_or(0) > 0
        || state.get("failures").and_then(Value::as_u64).unwrap_or(0) > 0;
    if !had_cooldown {
        return Ok(());
    }
    state.insert("retryAt".to_string(), json!(0));
    state.insert("failures".to_string(), json!(0));
    let encoded = serde_json::to_string(&states)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    conn.execute(
        "UPDATE kv SET value = ?1 WHERE key = 'backgroundTaskState'",
        rusqlite::params![encoded],
    )?;
    Ok(())
}


/// 版本 59：为 `debug_traffic` 补齐 `capture_mode` 与 `error_attempts` 列，支持「仅错误」档按尝试捕获并去重。
fn v59_upgrade_debug_traffic_error_attempts(conn: &Connection) -> rusqlite::Result<()> {
    let has_capture_mode: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('debug_traffic') WHERE name = 'capture_mode'",
        [],
        |row| row.get(0),
    )?;
    if has_capture_mode == 0 {
        conn.execute_batch(
            "ALTER TABLE debug_traffic ADD COLUMN capture_mode TEXT NOT NULL DEFAULT 'all';",
        )?;
    }
    let has_error_attempts: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('debug_traffic') WHERE name = 'error_attempts'",
        [],
        |row| row.get(0),
    )?;
    if has_error_attempts == 0 {
        conn.execute_batch(
            "ALTER TABLE debug_traffic ADD COLUMN error_attempts TEXT NOT NULL DEFAULT '[]';",
        )?;
    }
    Ok(())
}
