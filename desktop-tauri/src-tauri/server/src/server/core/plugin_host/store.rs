//! 插件商店（**本地目录 + 远端源**）：目录索引、归档校验、安装 / 更新 / 回滚。
//!
//! ── 这一层不另写安装实现 ──────────────────────────────────────
//! 写盘与登记的唯一实现仍是 [`super::packages`]（解包 → 验签 → 版本目录 →
//! `plugins.json`）与 [`super::operations::install_prepared`]（宿主切换 +
//! 新版本起不来时的事务性回滚）。本模块只做三件它不做的事：
//!   1. **来源**：从 `{config_dir}/plugin-store/index.json` 读出「有什么包、哪个
//!      归档、期望的 sha256」；
//!   2. **装前校验**：归档字节的 sha256 必须等于目录登记值，不等就**连解包都
//!      不做**（`packages::prepare` 根本不会被调用，磁盘上不会出现任何新文件）；
//!   3. **权限对账**：`prepare` 之后、落盘之前比一次「目录声明的 `permissions`
//!      ⊇ 包内 `wasm.json` 的 `requires`」（S3-04）—— 目录可以多报，不能少报；
//!   4. **回滚点**：装完之后记一行 `plugin_store_installs`，回滚时按它把
//!      `previous_version` 装回来，并删掉被回滚掉的那个版本目录。
//!
//! ── 为什么 sha256 要在 `prepare` 之前自己算 ────────────────
//! `packages::prepare` 算出的摘要记在注册表里供展示，但它**不拿它和任何外部
//! 期望值比**（下载链路是 `update::download` 自己校验摘要）。商店的期望值来自
//! `index.json`，所以这一跳只能在这里补。放在 `prepare` 之前还有个实际好处：
//! 校验失败的请求连 `.staging/` 都不会创建。
//!
//! ── 已装清单以磁盘为准，表只记回滚点 ────────────────────────
//! `installed` / `installedVersion` 一律取自 [`super::list_packs`]（它读
//! `plugins.json` + 版本目录 + 入口文件是否真的在），**不读** `plugin_store_installs`。
//! 理由：用户在文件系统里删掉一个包目录之后，界面不能继续显示「已安装」。
//! 表里那行只在回滚时被读，装完/回滚完/卸载完才写。
//!
//! 唯一的例外是**定时任务脚本包**（`target: task-script`）：它不落 `plugins/`，
//! 而是 upsert 进 `task_plugins` 表，所以注册表里查不到时必须回退查那张表
//! （见 [`status_of`]）。列表与详情必须是**同一段代码**判定，否则会出现
//! 「列表说可安装、点安装却回 409 已安装」——两个接口各查各的就会这样。
//!
//! ── 回滚为什么需要归档缓存 ──────────────────────────────────
//! `packages` 提交成功后会删掉 `.previous-*` 备份目录（只保留多版本目录本身），
//! 而不带 zip 的版本目录**没有签名可复原**（见 `provenance` 模块头「冷启动不能
//! 从目录重建原归档真实性」）。所以这里在**验过 sha256、准备充分之后**把归档
//! 复制一份到 `{config_dir}/plugin-store/archives/{id}/{version}.zip`。回滚用这份
//! 缓存重新走完整的 `prepare`（内容与签名**重验一遍**）。缓存字节拿什么当基准
//! 有三档（见 `rollback` 里的注释）：**安装记录里的 `archive_sha256`**（装那一版
//! 时算的，目录升级 / 下架之后仍然有效）→ 目录条目摘要（记录是 v48 及更早写
//! 的、没有摘要时才用，且只在条目正好是回滚目标版本时可比）→ 都没有就要求
//! 归档带有效签名，不静默放行未签名的缓存。缓存没了就明确报「回滚点归档
//! 不可用」，而不是从目录反推一个包出来。
//!
//! ── 目录缺失时回落内置目录 ──────────────────────────────────
//! `{store_dir}/index.json` 不存在时，[`catalog`] 返回编译进二进制的
//! [`BUILTIN_CATALOG_JSON`]（`server/assets/plugin-store/index.json`，与
//! `platform/plugin-store/example/index.json` 同形）。这个回落只解决「商店页
//! 有没有内容」：内置条目的 `archive` 指向 `packs/`，包不在那儿就装不上，
//! 说明写在 `summary` / `readme` 里。**文件存在但 `plugins` 为空不回落** ——
//! 那是用户的明确配置，不能被示例覆盖。
//!
//! ── 远端源：tag ∪ main 并集 + 一分钟负缓存 ─────────────────
//! 只有本地目录时，手机端永远看不到任何插件（`{config_dir}` 落在应用沙箱里，
//! 用户不会预先放一份 `index.json`），商店等于没做完。所以 [`catalog`] 合并
//! **五层**，优先级从高到低：
//!
//!   1. **tag 目录**：`https://…@v{crate_version}/…/index.json`，按版本不可变；
//!   2. **main 目录**：`https://…@main/…/index.json`，随时可以改；
//!      （[`REMOTE_INDEX_ENV`] 或 `{store_dir}/remote.json` 可以把这两层整体
//!      覆盖成单个地址，那一档的来源记 `remote`；）
//!   3. **本地**：`{store_dir}/index.json`；
//!   4. **内置**：仅当**本地文件不存在**且**远端一条都没拿到**时兜底；
//!   5. **官方定时任务**：官方目录（`catalog::snapshot()`）里
//!      `category = scheduled_task` 的条目并进目录（来源记 `official`）——
//!      手机端「定时任务插件」页签因此能看到官方条目；安装走官方 Release
//!      解析（见 [`install_official_task_entry`]）。同 id 冲突时上面的层赢
//!      （official 条目版本恒为空串）。
//!
//! ── 为什么 tag 与 main 是并集，而不是「首个成功即停」 ────────
//! 两条默认候选都在 jsDelivr 上（目标网络对 raw.githubusercontent.com 有 RST
//! 阻断，指过去等于「远端源永远不可用」），两种引用的缓存语义不同：`@main`
//! 是**分支引用**，被 CDN 缓存很久（实测会列着早已撤下的 `example-hello` /
//! `example-echo`，点旧条目的安装必然失败）；`@v{crate_version}` 是 **tag
//! 引用**，按版本不可变，读到的一定是那次发版的目录。
//!
//! 旧实现按候选顺序试、**第一个成功就停**，于是 tag 一旦能读，**main 上新加的
//! 条目在 tag 引用下永远看不到** —— tag 不可变，想上一条新插件只能发一次版。
//! 现在两份目录都拉、按 id 合并成**并集**：tag 保证「发版时刻的内容一定可见」，
//! main 让新条目不必发版就能出现。
//!
//! 同一个 `id` 两份目录都有时取**版本号更高**的一条（语义化版本比较；相等时按
//! tag > main > 本地 > 内置）。`source` 如实标来源（`tag` / `branch` /
//! `local` / `builtin` / `official`，覆盖成单个地址时是 `remote`）供界面画来源角标。
//!
//! ── 归档也钉到 tag ──────────────────────────────────────────
//! 目录在 tag、归档在 `@main` 是**时间炸弹**：main 上的 zip 被重打包之后，装包
//! 会因 sha256 不符被拒（「摘要不符」是故意不回落内置的）。远端目录里的
//! `archive` 因此一律钉在不可变引用上（`@v{version}/…/packs/<file>.zip`），与
//! 目录同生命周期；见 `platform/plugin-store/README.md` §11.9。
//!
//! 远端**永远不能让商店报错**：候选全失败（离线、超时、404、DNS 解析到私网）时
//! 退回上一次成功的缓存；没有缓存就只用本地 / 内置，并把**每个候选**的失败原因
//! 汇总进响应里的 `remoteError` 让界面提示一行。命中候选的结果按**它自己的 URL**
//! 缓存 [`REMOTE_CACHE_TTL_MS`]，避免每次刷新都打远端。
//!
//! ── 全部候选失败之后要闭嘴一分钟 ────────────────────────────
//! 两条候选各 2.5 秒超时，弱网下**每次进商店都要等 5 秒才出列表**。所以一次
//! 全失败会写一份 60 秒的内存负缓存（[`REMOTE_NEGATIVE_TTL_MS`]）：窗口内直接
//! 重放上一轮的结论（空目录 + 原错误，或当时还能用的旧缓存），一次远端都不打；
//! 任一候选成功就立刻清掉。命中负缓存会打一行日志 —— 排障时要能区分「真的没有
//! 插件」和「这一分钟里不再试」。
//!
//! ── 远端归档 ────────────────────────────────────────────────
//! `archive` 除了「商店目录内的相对路径」，还接受**绝对 `https://` 地址**
//! （远端目录里的相对写法会按 `index.json` 所在目录补全成绝对地址）。下载走
//! [`super::third_party::net::fetch_public_bytes`]，因此天然继承那一层的边界：
//! 只允许 HTTPS、禁止本机 / 私网 / 保留地址、每次跳转都重新校验、按
//! `Content-Length` 与流式累计双重限长。下载到的字节**仍然强制比对目录登记的
//! sha256**，通过后写进 `archives/`（回滚点因此不必再联网）。
//!
//! ── 目录索引的损坏口径 ──────────────────────────────────────
//! 缺字段的条目**跳过并记日志**，不影响同目录里其它条目（照
//! `PackRegistry::load` 的既有取向：配置坏了不该让整页不可用）；`index.json`
//! 本身不是合法 JSON 时按空目录处理，同样只记日志。这条口径让「文件被手改坏」
//! 退化成一个空商店，而不是一次 500。——`skipped` 计数会带进目录响应的日志行，
//! 排障时能看出「不是真的没有插件」。

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::server::core::task_plugins::types::TaskPlugin;
use crate::server::db::Db;
use crate::server::logging;

use super::install::PackSummary;

/// 目录索引的文件名（相对商店目录）。
const INDEX_FILE: &str = "index.json";
/// 商店目录内的远端源配置文件（可选）。
///
/// ── 为什么是文件而不是 `kv` ─────────────────────────────────
/// `kv` 的固定键必须登记进 `db::schema::RESERVED_KV_KEYS`，否则
/// `config::sql::write_conn` 的「删掉新配置里没有的键」会把这一行顺手删掉
/// （见该函数「删除的边界」那段）—— 用户的 registry 地址会在某次保存 API Key
/// 之后静默消失。登记那个清单要动 `db/schema.rs`，不属于本切片的改动面，
/// 所以配置落在商店目录自己的小文件里：与 `index.json` 同处一地，删掉它
/// 就等于「回到默认远端源」，语义清楚且不牵连配置写入。
const REMOTE_CONFIG_FILE: &str = "remote.json";
/// 覆盖远端目录地址的环境变量（空串或 `off` 表示整体关闭远端源）。
const REMOTE_INDEX_ENV: &str = "AGENT2API_PLUGIN_STORE_REMOTE";
/// 编译进二进制的 crate 版本 —— 远端候选里的 tag 名就是 `v{crate_version}`。
///
/// 用 `env!` 而不是运行期读 `CARGO_PKG_VERSION`：候选链必须在编译期就钉死，
/// 二进制与它的目录 tag 因此天然同版本，不会出现「跑的是 A 版、拉的是 B 版目录」。
const CRATE_VERSION: &str = env!("CARGO_PKG_VERSION");
/// 默认远端目录的**首选候选**：本仓库版本 tag 上的商店目录。
///
/// ── 为什么把 tag 排在 `main` 前面 ───────────────────────────
/// jsDelivr 对**分支引用**（`@main`）缓存很久：改了 `index.json`、合进 main，
/// 手机端仍可能拿到旧内容（实测仍列着早已撤下的 `example-hello` /
/// `example-echo`，点旧条目的安装必然失败）。**tag 引用**按版本不可变缓存，
/// 读到的一定是那次发版的目录，既不会「改了不生效」也不会「读到一半被换掉」。
/// 它同时决定了**同版本时采信谁**（见 [`merge_layers`]）：发版时刻的内容一定有据
/// 可查；新条目由 `@main` 那一层以「版本更高」的身份补进来，不必为一条新插件发
/// 一次版（`platform/plugin-store/README.md` §11.8）。
const DEFAULT_INDEX_TAG_TEMPLATE: &str =
    "https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@v{version}/platform/plugin-store/index.json";
/// 默认远端目录的**第二层候选**：本仓库 `main` 分支上的商店目录。
///
/// 两个职责：tag 还没打出来（发版前）、或 tag 被删 / 打错时商店不能变成空列表；
/// 以及并集之后更重要的那个 —— **新条目不必发版就能出现**（tag 不可变，只读 tag
/// 的话每加一条插件都要发一次版）。分支引用可能给出旧目录，但条目按版本号合并，
/// 旧目录盖不掉 tag 上更高的版本。
const DEFAULT_INDEX_BRANCH: &str =
    "https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@main/platform/plugin-store/index.json";
/// 远端目录拉取的超时（毫秒）。
///
/// 2.5 秒是弱网取值：候选有两条，串行最坏 2×2.5 秒，再加 60 秒负缓存
/// （[`REMOTE_NEGATIVE_TTL_MS`]）才不会「每次进商店都干等 5 秒」。
const REMOTE_TIMEOUT_MS: u64 = 2_500;
/// 远端归档下载的超时（毫秒）：24 MiB 上限配慢链路，给足时间。
const REMOTE_ARCHIVE_TIMEOUT_MS: u64 = 60_000;
/// 远端目录的体积上限：目录是纯 JSON，512 KiB 足够几百条条目。
const MAX_REMOTE_INDEX_BYTES: usize = 512 * 1024;
/// 远端目录一次最多采信多少条条目：防一份超大目录把界面与权限补读打爆。
const MAX_REMOTE_ENTRIES: usize = 200;
/// 远端目录的内存缓存有效期（毫秒）。
///
/// ── 为什么需要缓存 ──────────────────────────────────────────
/// 商店页每次刷新、每个条目的权限补读都会走一遍 `catalog()`；不缓存的话，
/// 一屏列表就能打出几十次远端请求，GitHub raw 那边会先限流。10 分钟是
/// 「发布新插件后最多等这么久」与「别把远端当本地文件读」之间的折中。
const REMOTE_CACHE_TTL_MS: i64 = 10 * 60 * 1_000;

/// 全部候选失败之后的**负缓存**有效期（毫秒）。
///
/// 弱网下「一次全失败」几乎总是稳定事实（断网、DNS 被劫、CDN 不可达），隔一秒
/// 重试不会变好。60 秒是「用户改完网络再回商店最多等一分钟」与「别把超时空转
/// 变成每屏一次」之间的折中；任一候选成功都会立刻清掉它。
const REMOTE_NEGATIVE_TTL_MS: i64 = 60_000;

/// 内置目录：`{store_dir}/index.json` **不存在**时回落到这一份。
///
/// ── 为什么需要内置目录 ─────────────────────────────────────
/// 手机端（内嵌网关）没有「桌面端手工装示例」那条路：`{config_dir}` 落在应用
/// 沙箱里，用户不会预先放一份 `index.json`，于是商店页只能拿到空列表 / 报错，
/// 功能等于没做完。内置目录补的是**可读的条目与安装说明**，不是可安装的包：
/// `archive` 指向商店目录内的 `packs/`，包不在那儿就装不上，`summary` / `readme`
/// 写明要放到哪里（见 §7 的用例）。
///
/// ── 为什么用 include_str! 而不是常量字符串 ──────────────────
/// 内容与 `platform/plugin-store/example/index.json` 同形，放在 `server/assets`
/// 下便于对照与校验；文件被删时编译期就报错，不会等到运行期才发现「内置目录
/// 是空的」。JSON 只有一份来源，`catalog` 与单测解析的是同一份字节。
const BUILTIN_CATALOG_JSON: &str = include_str!("../../../../assets/plugin-store/index.json");
/// 归档缓存目录名（相对商店目录）。
const ARCHIVES_DIR: &str = "archives";
/// 覆盖商店目录的环境变量（与 `AGENT2API_PROXY_HOME` 同一取向：只做整体覆盖）。
const STORE_DIR_ENV: &str = "AGENT2API_PLUGIN_STORE_DIR";

/// 商店错误：`status` 直接对应 HTTP 码（404 / 409 / 400 / 403 / 500）。
///
/// ── 为什么是一条扁平结构而不是 enum ────────────────────────
/// 每条错误都同时需要「给界面看的整句」与「该回哪个码」，enum 的每个变体都要
/// 再带一份同样的 String；扁平结构让 api 层只写一处 `error.status`。
// Debug 是测试与错误链需要：单测里 `unwrap()` / `assert_eq!` 都要求 Err: Debug。
#[derive(Debug)]
pub(crate) struct StoreError {
    pub status: i32,
    pub message: String,
}

impl StoreError {
    fn not_found(message: impl Into<String>) -> Self {
        Self { status: 404, message: message.into() }
    }
    fn conflict(message: impl Into<String>) -> Self {
        Self { status: 409, message: message.into() }
    }
    fn invalid(message: impl Into<String>) -> Self {
        Self { status: 400, message: message.into() }
    }
    fn internal(message: impl Into<String>) -> Self {
        Self { status: 500, message: message.into() }
    }
}

/// 安装动作落到磁盘的那一步走哪条实现。
///
/// 生产只有 [`ApplyMode::Activate`]；`RegistryOnly` 是给单测用的同一份写盘 +
/// 登记实现（`PreparedPack::install`），它不起宿主进程，因此在没有账号库的
/// 测试进程里也能跑完整的「版本目录 + 注册表」事务。两者共用
/// `packages::install_pending_inner`，差别只在「起不起宿主、启动失败要不要回滚」。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ApplyMode {
    Activate,
    #[cfg(test)]
    RegistryOnly,
}

// ─── 路径 ───────────────────────────────────────────────────

/// 商店目录：`AGENT2API_PLUGIN_STORE_DIR` 覆盖，否则 `{config_dir}/plugin-store`。
pub(crate) fn store_dir() -> PathBuf {
    match std::env::var(STORE_DIR_ENV) {
        Ok(value) if !value.trim().is_empty() => PathBuf::from(value.trim()),
        _ => crate::paths::config_dir().join("plugin-store"),
    }
}

fn index_path() -> PathBuf {
    store_dir().join(INDEX_FILE)
}

fn archives_dir(id: &str) -> PathBuf {
    store_dir().join(ARCHIVES_DIR).join(id)
}

/// 归档地址解析后的两种形态。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ArchiveRef {
    /// 商店目录内的文件（相对写法按商店目录解析，绝对写法也必须落在里面）。
    Local(PathBuf),
    /// 绝对 `https://` 地址（远端目录的常态）。
    Remote(String),
}

/// 把目录里的 `archive` 字段解析成「本地文件」或「远端地址」。
///
/// ── 为什么本地必须挡越界 ────────────────────────────────────
/// `index.json` 是本机文件，但它同样可能在同步盘/共享目录里被换掉。放行任意
/// 绝对路径等于「商店可以把机器上任何 zip 当成插件装进来」，而安装动作会
/// 起子进程 —— 这个边界不该由一条字符串决定。所以只接受商店目录内的路径
/// （相对写法按商店目录解析，绝对写法也必须落在里面）。
///
/// ── 远端为什么只认 https 且要过公网校验 ─────────────────────
/// 归档会被解包、落盘、随后由宿主进程加载，等于「远端一改字节，本机就跑新代码」。
/// 真实性的锚是目录登记里的 `sha256`（下载后强制比对），但**明文 http 会让
/// 中间人在下载时就换掉字节**，所以只允许 `https`；`file://` / 内网地址 /
/// 回环地址同样拒绝 —— 它们把一个「远端」请求降级成本机读取，绕过同一条信任链。
/// 具体判据交给 [`super::third_party::net::validate_public_https_url`]（它已经
/// 覆盖 localhost / 私网 / 保留 IP / 带账号密码 / 带锚点），避免两处各写一份。
fn archive_ref(archive: &str) -> Result<ArchiveRef, StoreError> {
    if archive.trim().is_empty() {
        return Err(StoreError::invalid("目录条目的 archive 为空"));
    }
    if archive.trim_start().starts_with("//") {
        // 协议相对地址（`//host/x.zip`）没法保证是 https，直接拒。
        return Err(StoreError::invalid(format!(
            "归档地址不能使用协议相对写法（{archive}）：请写成完整的 https:// 地址"
        )));
    }
    if has_url_scheme(archive.trim()) {
        let parsed = super::third_party::net::validate_public_https_url(archive)
            .map_err(|error| StoreError::invalid(format!("远端归档地址不可用（{archive}）：{error}")))?;
        return Ok(ArchiveRef::Remote(parsed.to_string()));
    }
    let raw = Path::new(archive);
    if raw.components().any(|part| matches!(part, Component::ParentDir)) {
        return Err(StoreError::invalid(format!(
            "归档路径不能包含 ..（{archive}）：插件商店只认商店目录内的归档或 https:// 地址"
        )));
    }
    let root = absolutely(store_dir());
    let candidate = if raw.is_absolute() { raw.to_path_buf() } else { store_dir().join(raw) };
    let candidate = absolutely(candidate);
    if !candidate.starts_with(&root) {
        return Err(StoreError::invalid(format!(
            "归档路径不在插件商店目录内（{archive}）：请把归档放在 {} 下，或改用 https:// 地址",
            root.display()
        )));
    }
    Ok(ArchiveRef::Local(candidate))
}

/// `std::path::absolute` 的薄封装：失败时退回原路径（后续 `starts_with` 自会拒绝）。
fn absolutely(path: PathBuf) -> PathBuf {
    std::path::absolute(&path).unwrap_or(path)
}

// ─── 目录索引 ───────────────────────────────────────────────

/// 一条条目「从哪一层目录来的」。
///
/// 各层的存在理由见模块头；界面需要它画来源角标，排障时需要它回答「这个插件
/// 到底是从 tag 目录、main 目录、本地那份 `index.json` 还是内置目录读出来的」。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CatalogSource {
    /// 版本 tag 上的目录（不可变引用，发版时刻的内容一定可见）。
    Tag,
    /// `main` 分支上的目录（可变引用，新条目不必发版就能出现）。
    Branch,
    /// `remote.json` / 环境变量指定的单个地址（自建 registry）。
    Remote,
    Local,
    Builtin,
    /// 官方目录（`catalog::snapshot()`）合并进来的定时任务条目
    /// （`category: scheduled_task`）。这一层不是商店 `index.json` 的候选源：
    /// 条目的版本与归档在安装时才按官方 Release 解析出来（见
    /// [`install_official_task_entry`]），所以这里条目的 `archive` / `sha256`
    /// 恒为空串，`read_archive` 不适用于这一层。
    Official,
}

impl CatalogSource {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Tag => "tag",
            Self::Branch => "branch",
            Self::Remote => "remote",
            Self::Local => "local",
            Self::Builtin => "builtin",
            Self::Official => "official",
        }
    }
}

/// 目录里的一个条目（已通过字段校验）。
#[derive(Clone, Debug)]
pub(crate) struct CatalogEntry {
    pub id: String,
    pub name: String,
    pub version: String,
    pub summary: String,
    pub readme: String,
    /// 归档地址：商店目录内的相对（或落在商店目录内的绝对）路径，
    /// **或**绝对 `https://` 地址。未经 [`archive_ref`] 解析。
    ///
    /// 远端目录里的相对写法在解析时就已经补成绝对地址（相对于 `index.json`
    /// 所在目录），所以拿到这一层的 `archive` 基本可以直接展示。
    pub archive: String,
    /// 期望的归档 sha256（小写 64 位十六进制）。
    pub sha256: String,
    /// 条目自带的签名声明：有值就要求归档里的 `pack.json` 验签通过。
    pub signature: Option<String>,
    pub permissions: Vec<String>,
    /// 这条条目来自哪一层目录。
    pub source: CatalogSource,
}

fn text_field(object: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    object.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// `archive` 是不是一个**带 scheme 的地址**（`https://…`、`ftp://…`）。
///
/// 不能交给 `url::Url::parse` 判：Windows 盘符（`C:/packs/a.zip`）会被它认成
/// `c:` 这个 scheme，于是「本地路径」被误判成远端地址。这里只认字面量
/// `scheme://`，盘符与相对路径都落回本地分支。
fn has_url_scheme(value: &str) -> bool {
    let Some(position) = value.find("://") else { return false };
    let scheme = &value[..position];
    let mut bytes = scheme.bytes();
    bytes.next().is_some_and(|byte| byte.is_ascii_alphabetic())
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
}

/// 远端目录里的 `archive` → 绝对 `https` 地址。
///
/// 远端目录是「发布者写在仓库里的文件」，它没法知道别人会从哪个镜像地址读它，
/// 所以相对写法必须以 `index.json` 自己的地址为基准补全（`packs/x.zip` →
/// `https://…/plugin-store/packs/x.zip`）。已经是绝对地址的原样保留。
///
/// 补不成 `https` 就返回 `None`（调用方跳过这条条目）：`file://` / `http://`
/// 在远端目录里出现只可能是写错或被篡改，让它进到列表里等于给用户一个
/// 点了就失败、或者点了就降级成本机读取的条目。
fn resolve_archive_against(base: &url::Url, archive: &str) -> Option<String> {
    let trimmed = archive.trim();
    let resolved = if has_url_scheme(trimmed) {
        url::Url::parse(trimmed).ok()?
    } else {
        base.join(trimmed).ok()?
    };
    (resolved.scheme() == "https").then(|| resolved.to_string())
}

/// 一条目录条目 → 结构；缺必需字段返回 `None`（调用方跳过，不 panic）。
///
/// 必需字段：`id` / `version` / `archive` / `sha256`。其余（name / summary /
/// readme / signature / permissions）缺失时取安全默认值。
///
/// `base` 给定时（只在远端目录这一层）把相对的 `archive` 补成绝对地址；
/// 补不出来的条目**跳过**（远端给了个拿不到的地址，比装的时候才失败更好）。
fn entry_from_value(
    value: &Value,
    source: CatalogSource,
    base: Option<&url::Url>,
) -> Option<CatalogEntry> {
    let object = value.as_object()?;
    let id = text_field(object, "id")?;
    let version = text_field(object, "version")?;
    let raw_archive = text_field(object, "archive")?;
    let sha256 = text_field(object, "sha256")?.to_ascii_lowercase();
    if !is_sha256_hex(&sha256) {
        logging::log(
            "PluginStore",
            &format!("目录条目「{id}」的 sha256 不是 64 位十六进制，已跳过"),
        );
        return None;
    }
    // 包 id 的字符集与 `packages::prepare` 的判据一致：先把明显不合法的挡在目录层，
    // 免得用户点「安装」才看到错误。
    if id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    {
        logging::log("PluginStore", &format!("目录条目 id「{id}」不合法（只允许小写字母/数字/连字符），已跳过"));
        return None;
    }
    let archive = match base {
        Some(base) => match resolve_archive_against(base, &raw_archive) {
            Some(archive) => archive,
            None => {
                logging::log(
                    "PluginStore",
                    &format!("目录条目「{id}」的 archive（{raw_archive}）无法相对远端目录补成 https 地址，已跳过"),
                );
                return None;
            }
        },
        None => raw_archive,
    };
    let permissions = object
        .get("permissions")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    Some(CatalogEntry {
        name: text_field(object, "name").unwrap_or_else(|| id.clone()),
        summary: text_field(object, "summary").unwrap_or_default(),
        readme: object.get("readme").and_then(Value::as_str).unwrap_or_default().to_string(),
        signature: text_field(object, "signature"),
        permissions,
        id,
        version,
        archive,
        sha256,
        source,
    })
}

/// 内置目录回落只记一次日志。
///
/// 目录接口每次刷新都会被重读；文件不存在是**稳定的配置事实**，不是每 5 秒一条
/// 的新事件。逐次刷日志只会把 `PluginStore` 的排障信息淹掉。
static BUILTIN_FALLBACK_LOGGED: AtomicBool = AtomicBool::new(false);

/// 解析一份目录 JSON 文本。损坏 / 缺 `plugins` 一律按空目录处理（只记日志）。
///
/// `origin` 只用于日志：文件路径与「远端目录」「内置目录」在这里的区分对调用方
/// 没意义，但排障时要知道读的是哪一份。`base` 只在远端那一层给。
///
/// 远端与内置两份目录读不懂只可能是发布内容 / 编译产物坏了，本机没人能动手，
/// 所以这两个调用点只要能用的条目（空目录 + 日志）就够。**本地** `index.json` 是
/// 用户手写手改的文件，走 [`parse_catalog_checked`]，把「读不懂」的原因带到响应里
/// —— 否则界面会在文件明明存在时让人「把 index.json 放进去」（D5）。
fn parse_catalog(
    text: &str,
    origin: &str,
    source: CatalogSource,
    base: Option<&url::Url>,
) -> Vec<CatalogEntry> {
    match parse_catalog_checked(text, origin, source, base) {
        Ok(entries) => entries,
        Err(reason) => {
            logging::log("PluginStore", &format!("{reason}，按空目录处理"));
            Vec::new()
        }
    }
}

/// 与 [`parse_catalog`] 同一套字段校验，但把「读不懂」的原因**返回**给调用方。
///
/// 错误文本是给界面看的整句（`localError`），所以带上 `origin`：用户才知道是哪一份
/// 文件坏了、坏在哪个位置。
fn parse_catalog_checked(
    text: &str,
    origin: &str,
    source: CatalogSource,
    base: Option<&url::Url>,
) -> Result<Vec<CatalogEntry>, String> {
    let value: Value = serde_json::from_str(text)
        .map_err(|error| format!("{origin}不是合法 JSON：{error}"))?;
    let Some(items) = value.get("plugins").and_then(Value::as_array) else {
        return Err(format!("{origin}缺少 plugins 数组"));
    };
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let mut skipped = 0usize;
    for item in items {
        match entry_from_value(item, source, base) {
            Some(entry) if seen.insert(entry.id.clone()) => out.push(entry),
            Some(entry) => {
                skipped += 1;
                logging::log("PluginStore", &format!("目录里 id「{}」重复，后一条已跳过", entry.id));
            }
            None => skipped += 1,
        }
    }
    if skipped > 0 {
        logging::log("PluginStore", &format!("{origin}里有 {skipped} 条条目缺字段或不合法，已跳过"));
    }
    Ok(out)
}

/// 内置目录的条目（本地文件不存在、远端也没拿到东西时才用）。
///
/// 内置 JSON 解析失败只可能是编译产物坏了（单测 `builtin_entries_parse_like_a_real_catalog`
/// 守这条），但这里仍按「空目录 + 日志」处理 —— 目录解析的老口径。
fn builtin_catalog() -> Vec<CatalogEntry> {
    parse_catalog(BUILTIN_CATALOG_JSON, "内置目录", CatalogSource::Builtin, None)
}

// ─── 远端目录源 ─────────────────────────────────────────────

/// 配置值里表示「整体关闭远端源」的字面量。
const REMOTE_OFF_VALUES: &[&str] = &["", "off", "none", "disabled", "false", "0"];

/// 把一处配置值解释成「启用 / 关闭」。
///
/// 空串与 `off` 这类取值都要能表达「我就只要本地目录」：离线部署、内网环境、
/// 以及**单测**都需要这一档。返回 `None` = 关闭。
fn parse_remote_setting(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let lowered = trimmed.to_ascii_lowercase();
    if REMOTE_OFF_VALUES.contains(&lowered.as_str()) {
        return None;
    }
    Some(trimmed.to_string())
}

/// 默认候选链（生产默认值）：**版本 tag → `main`**，各自带来源标记。
///
/// 单独抽出来是为了让单测能直接断言「默认先 tag、再 main，而且两条都要拉」。
/// 运行期入口 [`remote_registry_candidates`] 在 `cfg!(test)` 下恒为空（见那里的
/// 注释），候选顺序就无处可测了。
fn default_index_candidates() -> Vec<(CatalogSource, String)> {
    vec![
        (
            CatalogSource::Tag,
            DEFAULT_INDEX_TAG_TEMPLATE.replace("{version}", CRATE_VERSION),
        ),
        (CatalogSource::Branch, DEFAULT_INDEX_BRANCH.to_string()),
    ]
}

/// `{store_dir}/remote.json` 里的远端地址。
///
/// 三层返回值的区别很重要（少了中间那层，用户写 `"off"` 会被默认值顶掉）：
///   · `None` —— **没有配置**（文件不存在 / 读不懂 / 没有 `url` 字段）→ 用默认值；
///   · `Some(None)` —— **显式关闭**（`"off"` 之类）→ 远端源整体关掉；
///   · `Some(Some(url))` —— 指定地址。
///
/// 两种写法都认：`{"url": "https://…"}` 与整份文件就是一个 JSON 字符串。
/// 文件坏了只记一次日志并按「没有配置」处理 —— 一个手改坏的小文件不该让商店报错。
fn configured_remote_file() -> Option<Option<String>> {
    let path = store_dir().join(REMOTE_CONFIG_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            logging::log("PluginStore", &format!("读不到远端源配置（{}）：{error}", path.display()));
            return None;
        }
    };
    let parsed: Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(error) => {
            logging::log(
                "PluginStore",
                &format!("远端源配置（{}）不是合法 JSON，按未配置处理：{error}", path.display()),
            );
            return None;
        }
    };
    let raw = parsed
        .get("url")
        .and_then(Value::as_str)
        .or_else(|| parsed.as_str())?;
    Some(parse_remote_setting(raw))
}

/// 最终生效的远端候选链：**环境变量 > `remote.json` > 默认候选链**。
///
/// 环境变量排第一是为了「临时换个镜像试试」不必动文件；它与 `remote.json` 的
/// 差别是「设了就完全接管」—— 环境变量写成 `off` 时不会再去读文件，否则运维
/// 想临时关掉远端源还得先把配置文件删了。空列表表示远端源关闭。
///
/// 显式指到具体地址时**只试那一个**，来源记 `remote`：用户说的源就是用户要的
/// 源，不该再拿我们的默认地址去兜底（自建 registry 的运维要能确定「拉的是哪
/// 一份」）。tag ∪ main 的并集只发生在默认值这一档。
///
/// ── 单测里恒为空 ───────────────────────────────────────────
/// 默认值会让每一条目录用例都去打一次公网：CI 无外网时用例随机失败，有外网时
/// 又把测试变成网络探测。候选链行为由 [`collect_remote_layers`]（注入 fetcher
/// 与假时钟）覆盖，不需要真实网络。
fn remote_registry_candidates() -> Vec<(CatalogSource, String)> {
    if cfg!(test) {
        return Vec::new();
    }
    if let Ok(value) = std::env::var(REMOTE_INDEX_ENV) {
        return parse_remote_setting(&value)
            .map(|url| vec![(CatalogSource::Remote, url)])
            .unwrap_or_default();
    }
    match configured_remote_file() {
        Some(setting) => setting.map(|url| vec![(CatalogSource::Remote, url)]).unwrap_or_default(),
        None => default_index_candidates(),
    }
}

/// 一次远端拉取的结果（**不碰缓存**，便于单测直接喂 fetcher）。
#[derive(Clone, Debug, Default)]
struct RemoteFetch {
    entries: Vec<CatalogEntry>,
    error: Option<String>,
}

/// 最近一次成功的远端快照（按 URL 各存一份）。
#[derive(Clone, Debug)]
struct RemoteCacheEntry {
    url: String,
    entries: Vec<CatalogEntry>,
    fetched_at_ms: i64,
}

/// 远端目录的内存缓存：**每个候选地址各一份**。
///
/// 旧实现只有一个槽位。并集之后 tag 与 main 会相继成功，单槽位只会让后写的那条
/// 把前一条顶掉，于是每次刷新至少有一个候选要吃一次网络。按 URL 存不再有这个
/// 问题。
///
/// 只用一把 `std::sync::Mutex` 而不是 `tokio::sync::Mutex`：临界区里没有
/// `await`（取值 / 放值都是克隆与赋值），用异步锁反而会把「持有锁」和
/// 「等网络」搅在一起。锁中毒（持锁线程 panic）当作「没有缓存」——缓存是
/// 加速项，不是事实来源，丢掉它只是多打一次远端。
static REMOTE_CACHE: Mutex<Vec<RemoteCacheEntry>> = Mutex::new(Vec::new());

fn cache_read(url: &str) -> Option<RemoteCacheEntry> {
    match REMOTE_CACHE.lock() {
        Ok(guard) => guard.iter().find(|entry| entry.url == url).cloned(),
        Err(_) => None,
    }
}

fn cache_write(url: &str, entries: Vec<CatalogEntry>) {
    if let Ok(mut guard) = REMOTE_CACHE.lock() {
        let fresh = RemoteCacheEntry {
            url: url.to_string(),
            entries,
            fetched_at_ms: logging::now_ms(),
        };
        match guard.iter_mut().find(|entry| entry.url == url) {
            Some(slot) => *slot = fresh,
            None => guard.push(fresh),
        }
    }
}

/// 清掉远端缓存（换 registry 地址 / 单测之间隔离时用）。
///
/// 生产路径上没有调用点：地址变了由 [`cache_read`] 的 URL 绑定自然失效。留着
/// 它是给排障与单测用的显式复位口，所以 release 档允许它「没人调」。
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn clear_remote_cache() {
    if let Ok(mut guard) = REMOTE_CACHE.lock() {
        guard.clear();
    }
}

fn cache_fresh(entry: &RemoteCacheEntry, now_ms: i64) -> bool {
    // 时钟回拨（`now` 比 `fetched_at` 小）时按过期处理：宁可多拉一次，也不要在
    // 回拨后的整段时间里一直用旧目录。
    if now_ms < entry.fetched_at_ms {
        return false;
    }
    now_ms - entry.fetched_at_ms < REMOTE_CACHE_TTL_MS
}

/// 一次「候选全失败」的结论：窗口内要重放的内容与错误一起记住。
///
/// 只记错误不记内容的话，负缓存窗口里商店会从「有旧缓存可看」退化成空列表；
/// 只记内容的话，界面会以为远端是好的。两样一起记才等价于「这一分钟不再试，
/// 但上一轮的结论照给」。
#[derive(Clone, Debug)]
struct RemoteNegative {
    at_ms: i64,
    outcome: RemoteLayersOutcome,
}

/// 全局负缓存（单槽：候选链是同一张链，任何一档的结论都适用于下一次）。
static REMOTE_NEGATIVE: Mutex<Option<RemoteNegative>> = Mutex::new(None);

/// 负缓存是否还在窗口内，返回 `(写入时刻, 上一轮结论)`。
///
/// 时钟回拨按过期处理（与 [`cache_fresh`] 同口径）：宁可多试一次，也不要在
/// 回拨后的整段时间里一直吃「远端不可用」。
fn negative_read(now_ms: i64) -> Option<(i64, RemoteLayersOutcome)> {
    let guard = match REMOTE_NEGATIVE.lock() {
        Ok(guard) => guard,
        Err(_) => return None,
    };
    let failure = guard.as_ref()?;
    if now_ms < failure.at_ms {
        return None;
    }
    (now_ms - failure.at_ms < REMOTE_NEGATIVE_TTL_MS)
        .then(|| (failure.at_ms, failure.outcome.clone()))
}

fn negative_write(outcome: RemoteLayersOutcome, now_ms: i64) {
    if let Ok(mut guard) = REMOTE_NEGATIVE.lock() {
        *guard = Some(RemoteNegative { at_ms: now_ms, outcome });
    }
}

/// 清掉负缓存（任一候选成功、或单测之间隔离时用）。
fn clear_negative_cache() {
    if let Ok(mut guard) = REMOTE_NEGATIVE.lock() {
        *guard = None;
    }
}

/// 拉一次远端目录并解析。`source` 决定条目上的来源标记（`tag` / `branch` /
/// `remote`），`fetch` 是注入点：生产传
/// [`super::third_party::net::fetch_public_bytes`]，单测传假 fetcher。
///
/// 这个函数只负责「拿字节 → 解析 → 归类错误」，**不读写缓存**；缓存与降级策略
/// 在 [`collect_remote_layers`] 里，这样两件事都能单独测。
async fn fetch_remote_at<F, Fut>(url: &str, source: CatalogSource, fetch: F) -> RemoteFetch
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
{
    let bytes = match fetch(url.to_string()).await {
        Ok(bytes) => bytes,
        Err(error) => {
            return RemoteFetch { entries: Vec::new(), error: Some(error) };
        }
    };
    if bytes.is_empty() {
        return RemoteFetch {
            entries: Vec::new(),
            error: Some("远端目录是空响应".to_string()),
        };
    }
    if bytes.len() > MAX_REMOTE_INDEX_BYTES {
        return RemoteFetch {
            entries: Vec::new(),
            error: Some(format!(
                "远端目录超过 {} KiB 上限（{} 字节）",
                MAX_REMOTE_INDEX_BYTES / 1024,
                bytes.len()
            )),
        };
    }
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        Err(_) => {
            return RemoteFetch {
                entries: Vec::new(),
                error: Some("远端目录不是合法的 UTF-8 文本".to_string()),
            };
        }
    };
    let base = url::Url::parse(url).ok();
    let mut entries = parse_catalog(text, &format!("远端目录（{url}）"), source, base.as_ref());
    if entries.len() > MAX_REMOTE_ENTRIES {
        logging::log(
            "PluginStore",
            &format!(
                "远端目录有 {} 条条目，超过 {} 条上限，多出的已忽略",
                entries.len(),
                MAX_REMOTE_ENTRIES
            ),
        );
        entries.truncate(MAX_REMOTE_ENTRIES);
    }
    RemoteFetch { entries, error: None }
}

/// 一次候选扫描的结果（**含缓存与负缓存的效果**，便于单测直接断言）。
#[derive(Clone, Debug, Default)]
struct RemoteLayersOutcome {
    /// 每个成功候选一层（条目上的 `source` 已按候选来源标好），按候选顺序。
    layers: Vec<(CatalogSource, Vec<CatalogEntry>)>,
    /// 本轮真正拿到条目的候选地址（新鲜缓存与旧缓存都算，按候选顺序）。
    hit_urls: Vec<String>,
    /// 其中来自**旧缓存**的那部分地址：界面要据此提示「可能不是最新的」。
    stale_urls: Vec<String>,
    /// 每个候选的失败原因，按尝试顺序；全失败时由调用方汇总进 `remoteError`。
    errors: Vec<String>,
}

/// 远端那一层：各候选的条目 + 失败原因 + 生效地址 + 「部分失败」标记。
#[derive(Debug, Default)]
struct RemoteLayers {
    layers: Vec<(CatalogSource, Vec<CatalogEntry>)>,
    error: Option<String>,
    url: Option<String>,
    /// `true` = 有候选成功、也有候选失败（`error` 非空但目录内容正常）。
    ///
    /// 界面靠它区分「远端源不可用」与「部分远端候选失败」：后者列出的条目正是
    /// 远端来的，说成「不可用」等于让提示和自己下面的列表互相打脸（D4）。
    partial: bool,
}

/// 扫一遍候选链：**每个候选都拉**，能拿到的各自成层，全失败时写负缓存。
///
/// 与旧实现的区别只有一条，但它决定产品行为：**不再「首个成功就停」**。
/// tag 目录成功也照样拉 main —— 否则 main 上新加的条目在 tag 引用下永远看不到
/// （tag 不可变，新插件非得发版才可见）。两份目录的条目由 [`merge_layers`] 按
/// id 取版本更高的那条合起来。
///
/// `now_ms` 与 `fetch` 都是注入点：单测直接喂假 fetcher 与假时钟，不联网。
async fn collect_remote_layers<F, Fut>(
    candidates: &[(CatalogSource, String)],
    fetch: F,
    now_ms: i64,
) -> RemoteLayersOutcome
where
    F: Fn(String) -> Fut,
    Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
{
    let mut outcome = RemoteLayersOutcome::default();

    // ① 负缓存：上一分钟里全部候选都失败过，这一分钟里一次远端都不打。
    if let Some((at_ms, cached)) = negative_read(now_ms) {
        let age = now_ms - at_ms;
        logging::log(
            "PluginStore",
            &format!(
                "远端目录负缓存命中（{age} 毫秒前全部候选失败，{} 毫秒内不再请求远端）：{}",
                REMOTE_NEGATIVE_TTL_MS - age,
                cached.errors.join("；")
            ),
        );
        return cached;
    }

    // ② 逐候选：新鲜缓存直接用，否则拉一次。任一条成功都不影响后面那条 ——
    //    并集要的就是「两条都试」。
    let mut stale: Vec<(CatalogSource, String, Vec<CatalogEntry>)> = Vec::new();
    for (source, url) in candidates {
        if let Some(hit) = cache_read(url).filter(|hit| cache_fresh(hit, now_ms)) {
            logging::log(
                "PluginStore",
                &format!("远端目录命中缓存（{url}）：{} 条条目", hit.entries.len()),
            );
            outcome.hit_urls.push(url.clone());
            outcome.layers.push((*source, hit.entries));
            continue;
        }
        let fetched = fetch_remote_at(url, *source, |target| fetch(target)).await;
        match fetched.error {
            None => {
                logging::log(
                    "PluginStore",
                    &format!("远端目录命中候选（{url}）：{} 条条目", fetched.entries.len()),
                );
                cache_write(url, fetched.entries.clone());
                outcome.hit_urls.push(url.clone());
                outcome.layers.push((*source, fetched.entries));
            }
            Some(error) => {
                logging::log("PluginStore", &format!("远端目录候选失败（{url} → {error}）"));
                outcome.errors.push(format!("{url} → {error}"));
                if let Some(previous) = cache_read(url) {
                    stale.push((*source, url.clone(), previous.entries));
                }
            }
        }
    }

    if !outcome.hit_urls.is_empty() {
        // 成功即清负缓存：窗口是为了「别再空转」，不是「成功之后还要闭嘴」。
        clear_negative_cache();
        return outcome;
    }

    // ③ 全失败：能用的旧缓存照给（界面会带一行「可能不是最新的」），并把这一轮
    //    的结论写进负缓存 —— 内容与错误一起记住，窗口内既不打远端，也不把
    //    「有旧缓存可看」退化成空列表。
    for (source, url, entries) in stale {
        outcome.hit_urls.push(url.clone());
        outcome.stale_urls.push(url);
        outcome.layers.push((source, entries));
    }
    negative_write(outcome.clone(), now_ms);
    outcome
}

/// 远端那一层（生产入口）：候选链 + 失败汇总。
///
/// 降级顺序（模块头那条「远端永远不能让商店报错」的落实）：
///   · 负缓存还在窗口内 → 直接重放上一轮结论，一次远端都不打；
///   · 任一候选的缓存新鲜 → 直接用，不发请求（各候选独立判断）；
///   · 否则逐个候选拉，**能拿到的都留下**（并集）；
///   · 全失败但**有旧缓存** → 用旧条目 + 带上错误（界面提示「可能不是最新的」）；
///   · 全失败且无缓存 → 空条目 + 带上错误（商店退化成「本地 + 内置」），并写负缓存。
///
/// 「拿到了哪几条候选」既进日志（`PluginStore` tag）也进响应的 `remoteUrl`：
/// 排障时要能区分「读的是 tag 目录」和「tag 404 之后补上了 main」。
async fn remote_layers() -> RemoteLayers {
    let candidates = remote_registry_candidates();
    let Some((_, first_candidate)) = candidates.first().cloned() else {
        return RemoteLayers::default();
    };
    // 这里刻意**不发** `Cache-Control: no-cache`：出网层
    // （`third_party::net::fetch_public_bytes`）固定了自己的 UA / Accept /
    // Accept-Encoding，不接受自定义请求头；要发这个头就得在 store.rs 里重写
    // 「DNS 绑定 + 每跳重新校验」那套边界，安全上不可接受，收益也只是「CDN 也许
    // 会遵守」。真正的 cache-busting 由候选链里的 tag 引用承担：tag 在 jsDelivr
    // 上按版本不可变，内容随发版走，不需要请求头来破缓存；
    // 见 `platform/plugin-store/README.md` §11.8。
    let outcome = collect_remote_layers(
        &candidates,
        |target| async move {
            super::third_party::net::fetch_public_bytes(
                &target,
                "application/json",
                MAX_REMOTE_INDEX_BYTES,
                REMOTE_TIMEOUT_MS,
            )
            .await
            // 目录只要字节：`content_type` 是给第三方插件图标那类调用方用的，
            // 这里判断的是 JSON 正文本身，不看头。
            .map(|(bytes, _content_type)| bytes)
        },
        logging::now_ms(),
    )
    .await;

    let RemoteLayersOutcome { layers, hit_urls, stale_urls, errors } = outcome;
    // 「有候选成功」与「一条都没拿到」分开：旧缓存不算成功 —— 它是全失败之后的
    // 兜底，所以要从 `hit_urls` 里减掉，否则全失败的一轮会被误判成部分失败。
    let succeeded = hit_urls.len().saturating_sub(stale_urls.len());
    let partial = !errors.is_empty() && succeeded > 0;
    let mut error = (!errors.is_empty()).then(|| errors.join("；"));
    if error.is_some() && !stale_urls.is_empty() {
        // 带上「用了旧缓存」这件事：否则用户看到的是「远端源不可用」
        // 却在列表里看到远端的插件，两句自相矛盾。
        error = error.map(|text| format!("{text}（正在使用上次成功拉取的目录缓存）"));
    }
    if let Some(text) = error.as_deref() {
        logging::log("PluginStore", &format!("远端目录本轮有失败（{text}）"));
    }
    // 一条都没拿到时地址仍报首选候选，界面那行提示才有指向。
    let url = hit_urls.first().cloned().or(Some(first_candidate));
    RemoteLayers { layers, error, url, partial }
}

// ─── 官方定时任务条目（official 层）─────────────────────────

/// 官方目录里「定时任务插件」的类别值（与官网 `catalog.json` 同字面量）。
const OFFICIAL_TASK_CATEGORY: &str = "scheduled_task";

/// 官方定时任务包的体积上限：与 `third_party::catalog` / `task_plugins::store_remote`
/// 的 2 MiB 同值（任务脚本包比 wasm 提供商包小得多）。
const OFFICIAL_TASK_MAX_BYTES: usize = 2 * 1024 * 1024;

/// 从官方目录快照里挑出 `category = scheduled_task` 的条目，归一化成商店条目。
///
/// ── 只合 scheduled_task，不合其它类别 ────────────────────────
/// 官方目录 51 条里 agent / web 是提供商插件（手机端「提供商插件」页签读
/// `/api/plugins*`，服务端 `api::plugins_list` 的 `is_provider_store_item` 已经
/// 按 `category` 过滤过一次，两边口径一致）；`local_collector` 是本机采集器包，
/// 商店目录（`/api/plugin-store/*`）没有它的消费方。这两类合进来只会列出
/// 装不上的条目，所以这里按类别收口。
///
/// ── `version: null` 怎么处理 ──────────────────────────────────
/// 官方条目的版本只在各自 GitHub Releases 里，目录一律 `version: null`。这里把
/// 版本收成空串（与 [`item_json`] 的空串口径一致），并让 [`item_json`] /
/// [`detail_body`] 给这类条目附 `installMode: "latest_release"`（与提供商侧
/// `mark_unversioned_official` 同款标记），界面据此把按钮画成「安装最新版」；
/// 安装时走 [`install_official_task_entry`] 按仓库现查 Release。
///
/// 可解析性判据：`version` 非空**或** `repository` 非空 —— 两样都没有的条目在
/// 安装时无论如何解析不出资产，不合并（记一条日志）。
///
/// 纯函数：输入是官方目录快照，测试可以直接喂假目录（不打公网）。
fn official_task_entries_from(snapshot: &Value) -> Vec<CatalogEntry> {
    let Some(items) = snapshot.get("plugins").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        if item.get("category").and_then(Value::as_str) != Some(OFFICIAL_TASK_CATEGORY) {
            continue;
        }
        let Some(id) = item
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        // 包 id 的字符集与 `entry_from_value` 同判据：先把明显不合法的挡在目录层。
        if id.len() > 128
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        {
            logging::log(
                "PluginStore",
                &format!("官方目录条目 id「{id}」不合法（只允许小写字母/数字/连字符），已跳过"),
            );
            continue;
        }
        let version = item
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let repository = item
            .get("repository")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if version.is_empty() && repository.is_empty() {
            logging::log(
                "PluginStore",
                &format!("官方目录条目「{id}」既没有版本也没有仓库地址，无法解析安装包，已跳过"),
            );
            continue;
        }
        out.push(CatalogEntry {
            id: id.to_string(),
            name: item
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .unwrap_or(id)
                .to_string(),
            summary: item
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string(),
            version,
            readme: String::new(),
            archive: String::new(),
            sha256: String::new(),
            signature: None,
            permissions: Vec::new(),
            source: CatalogSource::Official,
        });
    }
    out
}

/// 读官方目录缓存，挑出定时任务条目。
///
/// 官方目录由后台刷新（`catalog::spawn`）维护：这里只读缓存，**不**触发网络 ——
/// 目录接口要保持「远端挂了也照常出列表」的口径。缓存还没就绪时这一层为空，
/// 目录刷新完成后条目自然出现；安装那一跳（`resolve_install_entry`）才会按需
/// 现刷一次目录。
fn official_task_entries() -> Vec<CatalogEntry> {
    official_task_entries_from(&super::catalog::snapshot())
}

/// 合并各层目录：同 `id` 保留**版本更高**的一条。
///
/// ── 为什么不是「参数里先出现的赢」 ───────────────────────────
/// 参数顺序现在表达的是**同版本时的优先级**（tag → main → 本地 → 内置），而不是
/// 「谁覆盖谁」：tag 目录 ∪ main 目录是并集，main 上新加的条目必须能出现（否则
/// 新插件非发版不可见），而 tag 保证发版时刻的内容一定可见。同一个 id 两边都有
/// 的时候，用户要的是**更新的那一版**；版本相等才回落到层优先级（tag 不可变，
/// 优先采信它）。
///
/// 版本号解析不出来（[`crate::server::core::update::compare_versions`] 返回
/// `None`）时按「不更高」处理：留着先出现的那条，别让一条手写坏的 `version`
/// 把好条目顶掉。
fn merge_layers(layers: &[(CatalogSource, Vec<CatalogEntry>)]) -> Vec<CatalogEntry> {
    let mut out: Vec<CatalogEntry> = Vec::new();
    let mut positions: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (source, entries) in layers {
        for entry in entries {
            let mut entry = entry.clone();
            // `source` 以「这条实际来自哪一层」为准：胜出的那条连同它的
            // archive / sha256 / source 一起留下。
            entry.source = *source;
            match positions.get(&entry.id).copied() {
                None => {
                    positions.insert(entry.id.clone(), out.len());
                    out.push(entry);
                }
                Some(position) => {
                    // 位置不变：列表顺序按 id 首次出现的地方定，不随版本跳来跳去。
                    if version_is_newer(&entry.version, &out[position].version) {
                        out[position] = entry;
                    }
                }
            }
        }
    }
    out
}

/// `candidate` 的版本比 `current` 高（语义化比较；解析不出来一律算「不更高」）。
fn version_is_newer(candidate: &str, current: &str) -> bool {
    crate::server::core::update::compare_versions(candidate, current) == Some(1)
}

/// 本地目录这一层：条目 + 「文件在但读不出来」的原因。
struct LocalLayer {
    /// `None` = 索引文件**不存在**（与「存在但为空」区分）。
    entries: Option<Vec<CatalogEntry>>,
    /// 文件在、但读不到或读不懂时的原因；`None` = 没这回事。
    ///
    /// 单独带出来是因为「文件不存在」与「文件坏了」要给用户两句不同的文案：
    /// 前者该去放文件，后者该去修内容（D5）。条目仍是空目录 —— 既有口径，
    /// 一个读不了的文件不能当成「没配置」而回落内置。
    error: Option<String>,
}

/// 读本地 `index.json`：三种结果分开（不存在 / 坏了 / 正常）。
fn local_layer() -> LocalLayer {
    let path = index_path();
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return LocalLayer { entries: None, error: None };
        }
        Err(error) => {
            let reason = format!("读不到目录索引（{}）：{error}", path.display());
            logging::log("PluginStore", &reason);
            return LocalLayer { entries: Some(Vec::new()), error: Some(reason) };
        }
    };
    let origin = format!("目录索引（{}）", path.display());
    match parse_catalog_checked(&text, &origin, CatalogSource::Local, None) {
        Ok(entries) => LocalLayer { entries: Some(entries), error: None },
        Err(reason) => {
            logging::log("PluginStore", &format!("{reason}，按空目录处理"));
            LocalLayer { entries: Some(Vec::new()), error: Some(reason) }
        }
    }
}

/// 合并后的目录快照。
pub(crate) struct CatalogSnapshot {
    pub entries: Vec<CatalogEntry>,
    /// 远端这一跳的失败原因（成功时为 `None`）。
    pub remote_error: Option<String>,
    /// 当前生效的远端地址（远端源整体关闭时为 `None`）。
    pub remote_url: Option<String>,
    /// 远端这一轮**部分**候选失败：另有候选成功，列出的条目正是远端来的。
    ///
    /// 与「一条都没拿到」必须分开报（D4）：后者才配说「远端源不可用」，
    /// 前者说这句会和它下面那堆远端条目自相矛盾。
    pub remote_partial: bool,
    /// 本地 `index.json` 读不懂 / 读不到的原因（文件不存在时 `None`）。
    pub local_error: Option<String>,
}

/// 读整个目录：**tag → main → 本地 → 内置 → 官方定时任务**，同 `id` 取版本更高的那条。
///
/// 各层的缺席口径见 [`remote_layers`] / [`local_layer`] / [`builtin_catalog`]：
///   · 本地 `index.json` 不存在 → 用内置兜底（手机端第一次打开商店靠这一档）；
///   · 本地文件存在但 `plugins: []` → 用户的明确配置，**不**塞内置条目；
///   · 本地文件读不懂 → 空目录 + 日志 + `local_error`（既有口径不变，只是把原因
///     带出来给界面看）；
///   · 远端拉不到 → 旧缓存 / 本地 / 内置，并把原因带在 `remote_error` 里；
///   · 远端在一个负缓存窗口内 → 直接用本地 / 内置，不再等超时。
///
/// 内置只在「本地没文件 **且** 远端一条都没拿到」时出现：远端已经给出真目录时，
/// 再混进两条装不上的示例条目只会让人以为商店里有一半是坏的。
pub(crate) async fn catalog() -> CatalogSnapshot {
    let remote = remote_layers().await;
    let LocalLayer { entries: local, error: local_error } = local_layer();
    let remote_count: usize = remote.layers.iter().map(|(_, entries)| entries.len()).sum();
    let builtin = match (&local, remote_count == 0) {
        (None, true) => {
            if !BUILTIN_FALLBACK_LOGGED.swap(true, Ordering::Relaxed) {
                logging::log(
                    "PluginStore",
                    &format!(
                        "本地目录索引不存在（{}）且远端没有可用目录，回落到内置目录：条目归档使用编进程序的内置副本（仍按目录 sha256 校验），不需要联网或手工放包",
                        index_path().display()
                    ),
                );
            }
            builtin_catalog()
        }
        _ => Vec::new(),
    };
    let mut layers = remote.layers;
    layers.push((CatalogSource::Local, local.unwrap_or_default()));
    layers.push((CatalogSource::Builtin, builtin));
    // official 层垫底：官方目录里的 scheduled_task 条目并进商店目录（手机端
    // 「定时任务插件」页签因此能看到官方条目）。同 id 冲突时商店目录的条目
    // 赢（official 条目版本恒为空串，`version_is_newer` 判不出更高）。
    layers.push((CatalogSource::Official, official_task_entries()));
    let entries = merge_layers(&layers);
    CatalogSnapshot {
        entries,
        remote_error: remote.error,
        remote_url: remote.url,
        remote_partial: remote.partial,
        local_error,
    }
}

/// 按 id 找一条。找不到即 404（**目录里没有**这个包）。
pub(crate) async fn find(id: &str) -> Option<CatalogEntry> {
    catalog().await.entries.into_iter().find(|entry| entry.id == id)
}

// ─── 已装状态（以磁盘为准）──────────────────────────────────

struct InstalledStatus {
    installed: bool,
    version: String,
    verified: bool,
}

/// `task_plugins` 表里的一批定时任务脚本包（本轮取一次的快照）。
///
/// ── 为什么要有这个快照 ───────────────────────────────────────
/// 目录接口是**逐条构造**的：每个条目都要回答一次「它是不是装进了 `task_plugins`」。
/// 逐条 `get_plugin(id)` 等于 N 个条目打 N 次库，而手机端每次下拉刷新都会走一遍
/// 目录接口。`task_plugins::store::list_plugins()` 一次就能取回全表，所以目录 /
/// 详情各取**一份**快照、之后在内存里按 id 查；只有本来就只认一个 id 的调用
/// （安装 / 更新 / 回滚）才用 [`TaskPlugins::one`] 只读那一行，不必拉全表与
/// 全部脚本正文。
struct TaskPlugins(Vec<TaskPlugin>);

impl TaskPlugins {
    /// 全表快照：目录 / 详情接口用（一次查询，开销与目录条目数无关）。
    ///
    /// 库不可用时快照为空：与逐条 `get_plugin` 读失败的结果一致（「认不出来」），
    /// 不能因为库没挂上就把整个商店列表变成错误页。
    fn snapshot() -> Self {
        Self(crate::server::core::task_plugins::store::list_plugins().unwrap_or_default())
    }

    /// 单个 id：安装 / 更新 / 回滚用（只读那一行）。
    fn one(id: &str) -> Self {
        Self(task_plugin(id).into_iter().collect())
    }

    fn get(&self, id: &str) -> Option<&TaskPlugin> {
        // 装了的定时任务包通常个位数，线性找比建索引更省。
        self.0.iter().find(|plugin| plugin.id == id)
    }
}

/// 一个目录条目「装没装」的**唯一**判定：wasm 注册表优先，注册表里没有就回退
/// `task_plugins` 表。
///
/// ── 为什么只能有一条路径 ────────────────────────────────────
/// 定时任务脚本包（`target: task-script`）装在 `task_plugins` 表，`plugins/`
/// 注册表里根本没有它。列表与详情各查各的，就会出现「列表画『可安装』、点安装
/// 却撞 409『已安装』」—— 所以两处必须是同一段代码。
fn status_of(packs: &[PackSummary], tasks: &TaskPlugins, id: &str) -> InstalledStatus {
    let from_packs = packs
        .iter()
        .find(|pack| pack.id == id)
        .filter(|pack| pack.entry_present);
    if let Some(pack) = from_packs {
        return InstalledStatus {
            installed: true,
            version: pack.version.clone(),
            verified: pack.signed,
        };
    }
    // 回退：定时任务脚本包不在 `plugins/` 注册表里，不查这一下就会把已经装好的
    // 脚本包一直显示成「未安装」，用户只能反复点安装。
    match tasks.get(id) {
        Some(plugin) => InstalledStatus {
            installed: true,
            version: plugin.version.clone(),
            verified: plugin.signed,
        },
        None => InstalledStatus { installed: false, version: String::new(), verified: false },
    }
}

fn installed_status(id: &str) -> InstalledStatus {
    status_of(&super::list_packs(), &TaskPlugins::one(id), id)
}

/// 按 id 读一条**定时任务脚本**插件（装在 `task_plugins` 表里的那种）。
///
/// 库不可用时返回 `None`：调用方都是「能不能多认出一个已装包」的判定，
/// 读不到就是认不出，不该把整个商店列表变成错误页。
fn task_plugin(id: &str) -> Option<TaskPlugin> {
    crate::server::core::task_plugins::store::get_plugin(id)
        .ok()
        .flatten()
}

fn update_available(catalog_version: &str, installed_version: &str) -> bool {
    crate::server::core::update::compare_versions(catalog_version, installed_version) == Some(1)
}

/// 权限解析结果：`(权限列表, 是否未能核对)`。
///
/// 第二个字段对应响应里的 `permissionsUnverified`。`true` 的含义是「包内清单读
/// 不出来，这个空数组只表示读不到」，不是「这个插件不要权限」—— 两者界面必须
/// 分得开，否则角标会把「没核对」画成「没权限」，和安全默认值正好相反。
type ResolvedPermissions = (Vec<String>, bool);

/// 已安装版本目录里的真实能力声明（`plugins/<id>/<version>/wasm.json`）。
///
/// ── 为什么不直接用 `PackSummary::wasm_requires` ─────────────
/// 那个字段在 `wasm.json` 读不出来时退化成空数组，与「包真的没声明能力」同形；
/// 这里要回答的恰恰是「读不出来」这一态，所以按版本目录现读一次。两个元数据
/// 文件都很小（`pack.json` ≤64 KiB、`wasm.json` ≤32 KiB），详情页一次、目录页
/// 每个已装条目一次，不值得为此加一层缓存。
fn installed_permissions(id: &str, version: &str) -> ResolvedPermissions {
    if version.trim().is_empty() {
        return (Vec::new(), true);
    }
    let dir = super::install::plugins_dir().join(id).join(version);
    let parsed = std::fs::read_to_string(dir.join("pack.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<agent2api_provider_protocol::PackManifest>(&text).ok());
    let Some(manifest) = parsed else {
        return (Vec::new(), true);
    };
    match super::wasm::manifest::read(&dir, &manifest) {
        // 非 Wasm 包没有 `requires` 这回事：空集合是确定的事实，不是核对失败。
        Ok(None) => (Vec::new(), false),
        Ok(Some(options)) => (options.manifest.requires, false),
        Err(_) => (Vec::new(), true),
    }
}

/// 一条目录条目的权限：**已安装就以包内清单为准**，没装才退回目录条目。
///
/// 目录条目是声明（本机文件，可被替换），包内 `wasm.json` 才是这台机器上真正
/// 会拿到的能力。已装却仍按目录显示，等于让角标继续替目录背书（S3-04）。
fn permissions_for(
    entry: &CatalogEntry,
    status: &InstalledStatus,
    tasks: &TaskPlugins,
) -> ResolvedPermissions {
    if status.installed {
        // 定时任务脚本包没有 `wasm.json`：它的能力声明在脚本头部（`permissions.domains`
        // / `notify` / `captcha`），由「定时任务」页逐项展示与开关。这里读不到那张清单
        // 不是「核对失败」，而是「这类包本来就没有这张清单」—— 按目录声明显示即可，
        // 别把角标画成未知。
        if tasks.get(&entry.id).is_some() {
            return (entry.permissions.clone(), false);
        }
        installed_permissions(&entry.id, &status.version)
    } else {
        (entry.permissions.clone(), false)
    }
}

/// 目录里哪些 id 现在**有回滚点**（`plugin_store_installs.previous_version` 非空）。
///
/// ── 为什么要有这个快照 ────────────────────────────────────────
/// 与 [`TaskPlugins::snapshot`] 同一个理由：目录接口逐条构造，每条都去
/// [`record`] 一次等于 N 次库查询。一次 `SELECT` 取回全部有回滚点的 id，之后在
/// 内存里查；详情接口只认一个 id，走 [`RollbackPoints::one`] 只读那一行。
///
/// 判据只有一条：安装记录里的 `previous_version` 非空（见 [`InstallRecord`] 的
/// 「回滚点」说明）。没有回滚点时服务端回滚会 409，界面上的「回滚」按钮因此
/// 该是灰的（D9）—— 点了白跑一次、还弹一条「插件状态已变化」的错误。
#[derive(Debug, Default)]
struct RollbackPoints(std::collections::HashSet<String>);

impl RollbackPoints {
    /// 全表快照：目录接口用（一次查询，开销与条目数无关）。
    ///
    /// 库不可用 / 读失败时快照为空：与 `record` 读失败的结果一致（「解不出回滚
    /// 点」），不能因为库没挂上就把整个商店列表变成错误页。
    fn snapshot(db: Option<&Db>) -> Self {
        let Some(db) = db else { return Self::default() };
        let queried = db.with(|conn| {
            match conn.prepare("SELECT id FROM plugin_store_installs WHERE previous_version <> ''") {
                Ok(mut statement) => statement
                    .query_map(rusqlite::params![], |row| row.get::<_, String>(0))
                    .and_then(|rows| rows.collect::<rusqlite::Result<Vec<String>>>()),
                Err(error) => Err(error),
            }
        });
        match queried {
            Some(Ok(ids)) => Self(ids.into_iter().collect()),
            Some(Err(error)) => {
                logging::log(
                    "PluginStore",
                    &format!("读回滚点失败，目录按「没有回滚点」显示：{error}"),
                );
                Self::default()
            }
            None => Self::default(),
        }
    }

    /// 单个 id：详情接口用（只读那一行，不扫全表）。
    fn one(db: Option<&Db>, id: &str) -> Self {
        match record(db, id) {
            Some(row) if !row.previous_version.trim().is_empty() => {
                Self(std::iter::once(row.id).collect())
            }
            _ => Self::default(),
        }
    }

    fn has(&self, id: &str) -> bool {
        self.0.contains(id)
    }
}

/// 目录列表里的一条条目（`catalog_json` 逐条调它）。
///
/// `packs` / `tasks` / `rollback` 都是本轮**取一次**的快照：目录里几十条也只查一次
/// 注册表、一次 `task_plugins`、一次安装记录，开销不随条目数增长。
fn item_json(
    entry: &CatalogEntry,
    packs: &[PackSummary],
    tasks: &TaskPlugins,
    rollback: &RollbackPoints,
) -> Value {
    let status = status_of(packs, tasks, &entry.id);
    let has_update = status.installed && update_available(&entry.version, &status.version);
    let (permissions, unverified) = permissions_for(entry, &status, tasks);
    let mut item = json!({
        "id": entry.id,
        "name": entry.name,
        "version": entry.version,
        "summary": entry.summary,
        "installed": status.installed,
        // 未安装时是空串而不是 null：与 `plugin_store_installs` 各列的空串口径
        // 一致，界面判 `installed` 决定要不要读它。
        "installedVersion": status.version,
        "updateAvailable": has_update,
        "verified": status.verified,
        // 条目来自哪一层目录：`tag` / `branch` / `remote` / `local` / `builtin` /
        // `official`（见 `CatalogSource`）。界面据此画来源角标，排障时也能一眼
        // 看出「这条是远端 tag 目录、main 目录、本机 index.json、内置目录还是
        // 官方目录合并来的」。
        "source": entry.source.as_str(),
        // 已安装时来自包内清单，未安装时退目录条目；`permissionsUnverified` 见
        // [`installed_permissions`] 的说明。
        "permissions": permissions,
        "permissionsUnverified": unverified,
        // 有回滚点才让界面把「回滚」点亮（D9）：判据 = 安装记录里
        // `previous_version` 非空。未安装的条目一律没有回滚点。
        "canRollback": status.installed && rollback.has(&entry.id),
    });
    // 官方条目的版本在 GitHub Releases 里，目录条目一律空版本：按提供商侧
    // `mark_unversioned_official` 同款口径给 `installMode: "latest_release"`，
    // 界面把安装按钮画成「安装最新版」。其余层的条目不带这个字段（形状不变）。
    if entry.source == CatalogSource::Official && entry.version.trim().is_empty() {
        item["installMode"] = json!("latest_release");
    }
    item
}

/// `GET /api/plugin-store/catalog` 的 data：`{ items: [...] }`（可带远端 / 本地提示）。
///
/// 四个可选字段只在有意义时出现：
///   · `remoteError` —— 远端这一跳失败（离线 / 超时 / 404 / 地址被拒）。界面把它
///     显示成一行提示，**不是**错误态：目录本身照样可用（本地 + 内置 + 旧缓存）。
///   · `remotePartial` —— 远端**部分**候选失败（`true` 时 `remoteError` 里是失败原因，
///     `remoteUrl` 是成功的那条）。界面据此说「部分远端候选失败」而不是「远端源
///     不可用」（D4）。
///   · `remoteUrl` —— 当前生效的远端地址，界面提示行尾带上它，排障时用来回答
///     「到底在拉哪个目录」（D11）。
///   · `localError` —— 本地 `index.json` 在、但读不到 / 不是合法 JSON。界面要与
///     「文件不存在」分开说：后者是「放进去」，前者是「修内容」（D5）。
pub(crate) async fn catalog_json(db: Option<&Db>) -> Value {
    let packs = super::list_packs();
    // 已装判定要的三份快照都只取一次：wasm 注册表 + `task_plugins` 全表 + 回滚点。
    let tasks = TaskPlugins::snapshot();
    let rollback = RollbackPoints::snapshot(db);
    let snapshot = catalog().await;
    let items: Vec<Value> = snapshot
        .entries
        .iter()
        .map(|entry| item_json(entry, &packs, &tasks, &rollback))
        .collect();
    let mut body = json!({ "items": items });
    if let Some(url) = snapshot.remote_url {
        body["remoteUrl"] = json!(url);
    }
    if let Some(error) = snapshot.remote_error {
        body["remoteError"] = json!(error);
    }
    if snapshot.remote_partial {
        body["remotePartial"] = json!(true);
    }
    if let Some(error) = snapshot.local_error {
        body["localError"] = json!(error);
    }
    body
}

/// `GET /api/plugin-store/{id}` 的 data。目录里没有 → 404。
pub(crate) async fn detail_json(id: &str, db: Option<&Db>) -> Result<Value, StoreError> {
    let entry = find(id).await.ok_or_else(|| {
        StoreError::not_found(format!("插件商店里没有这个插件：{id}"))
    })?;
    let packs = super::list_packs();
    let tasks = TaskPlugins::snapshot();
    // 详情只认一个 id：只读那一行安装记录，不拉全表。
    let rollback = RollbackPoints::one(db, &entry.id);
    Ok(detail_body(&entry, &packs, &tasks, &rollback))
}

/// 详情 payload 的正文：目录条目 + 注册表快照 + `task_plugins` 快照 + 回滚点 → JSON。
///
/// 与 [`item_json`] 走同一个 [`status_of`] / [`permissions_for`]：列表与详情的
/// `installed` / `installedVersion` / 权限字段 / `canRollback` 因此不可能再分叉
/// （真机 bug：同一个包装好之后，列表画「可安装」、详情报「已安装 1.0.0」）。
fn detail_body(
    entry: &CatalogEntry,
    packs: &[PackSummary],
    tasks: &TaskPlugins,
    rollback: &RollbackPoints,
) -> Value {
    let status = status_of(packs, tasks, &entry.id);
    let has_update = status.installed && update_available(&entry.version, &status.version);
    let (permissions, unverified) = permissions_for(entry, &status, tasks);
    let mut body = json!({
        "id": entry.id,
        "name": entry.name,
        "version": entry.version,
        "summary": entry.summary,
        "readme": entry.readme,
        "installed": status.installed,
        "installedVersion": status.version,
        "updateAvailable": has_update,
        "verified": status.verified,
        // 与目录接口同口径：详情也带来源，界面在详情页不必回查列表。
        "source": entry.source.as_str(),
        // 权限以包内清单为准（S3-04）：目录条目可以低报，界面角标不能跟着低报。
        "permissions": permissions,
        "permissionsUnverified": unverified,
        // 与目录接口同口径（D9）：没有回滚点时按钮该是灰的，而不是点了撞 409。
        "canRollback": status.installed && rollback.has(&entry.id),
    });
    // 与 [`item_json`] 同口径：官方条目（official 层）空版本时给
    // `installMode: "latest_release"`，详情页不必回查列表也能画对按钮。
    if entry.source == CatalogSource::Official && entry.version.trim().is_empty() {
        body["installMode"] = json!("latest_release");
    }
    body
}

// ─── 安装记录（`plugin_store_installs`）─────────────────────

/// 一行安装记录。`previous_version` 是**当前版本的回滚点**；空串表示没有。
///
/// 字段与 `plugin_store_installs` 的列一一对应。回滚路径读 `version` /
/// `previous_version` / `archive_sha256` 三列，其余四列只写不读（它们是这张表
/// 的可观测性字段：`installed_at` / `verified` / `source` 供排障与将来界面展示，
/// 现在没有消费方）—— 所以整体放行 `dead_code`，而不是删列。
///
/// ── `archive_sha256` 的语义：回滚点归档的摘要 ─────────────────
/// 回滚要装的是 `previous_version`，所以这一列记的是**那一版归档**的 sha256
/// （不是本行 `version` 那一版的）：`update` 从 A 升到 B 时，写进来的必须是 A
/// 的摘要，回滚才拿它比对 `archives/{id}/A.zip`。没有回滚点（首装 / 刚回滚完）
/// 时写本次装上的归档摘要 —— 下一次更新时它正好成为新回滚点的基准。空串 =
/// v48 及更早写下的老行，没有摘要可用。
#[allow(dead_code)]
#[derive(Clone, Debug, Default)]
pub(crate) struct InstallRecord {
    pub id: String,
    pub version: String,
    pub previous_version: String,
    pub installed_at: i64,
    pub verified: bool,
    pub source: String,
    pub archive_sha256: String,
}

/// 读一行。库不可用 → `None`（解不出回滚点，不是致命错误）。
pub(crate) fn record(db: Option<&Db>, id: &str) -> Option<InstallRecord> {
    let db = db?;
    let queried = db.with(|conn| {
        use rusqlite::OptionalExtension;
        conn.query_row(
            "SELECT id, version, previous_version, installed_at, verified, source, archive_sha256 \
             FROM plugin_store_installs WHERE id = ?1",
            [id],
            |row| {
                Ok(InstallRecord {
                    id: row.get(0)?,
                    version: row.get(1)?,
                    previous_version: row.get(2)?,
                    installed_at: row.get(3)?,
                    verified: row.get::<_, i64>(4)? != 0,
                    source: row.get(5)?,
                    archive_sha256: row.get(6)?,
                })
            },
        )
        .optional()
    });
    match queried {
        Some(Ok(Some(record))) => Some(record),
        Some(Err(error)) => {
            logging::log("PluginStore", &format!("读安装记录失败（{id}）：{error}"));
            None
        }
        _ => None,
    }
}

/// 写一行（覆盖）。库不可用只记日志 —— 包已经装好了，丢的只是一次回滚点，
/// 不该因此把成功的安装报成失败。
fn save_record(db: Option<&Db>, record: &InstallRecord) {
    let Some(db) = db else {
        logging::log("PluginStore", &format!("数据库不可用，未记录「{}」的回滚点", record.id));
        return;
    };
    let written = db.with(|conn| {
        conn.execute(
            "INSERT INTO plugin_store_installs \
                (id, version, previous_version, installed_at, verified, source, archive_sha256) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) \
             ON CONFLICT(id) DO UPDATE SET \
                version = excluded.version, \
                previous_version = excluded.previous_version, \
                installed_at = excluded.installed_at, \
                verified = excluded.verified, \
                source = excluded.source, \
                archive_sha256 = excluded.archive_sha256",
            rusqlite::params![
                record.id,
                record.version,
                record.previous_version,
                record.installed_at,
                i64::from(record.verified),
                record.source,
                record.archive_sha256,
            ],
        )
    });
    if let Some(Err(error)) = written {
        logging::log("PluginStore", &format!("写安装记录失败（{}）：{error}", record.id));
    }
}

fn delete_record(db: Option<&Db>, id: &str) {
    let Some(db) = db else { return };
    let deleted = db.with(|conn| {
        conn.execute("DELETE FROM plugin_store_installs WHERE id = ?1", [id])
    });
    if let Some(Err(error)) = deleted {
        logging::log("PluginStore", &format!("删安装记录失败（{id}）：{error}"));
    }
}

// ─── 归档读取与缓存 ─────────────────────────────────────────

/// 有上限地读归档：先 `metadata().len()` 判 `MAX_PACK_BYTES`，再 `fs::read`。
///
/// 为什么不能在 `fs::read` 之后才判：`fs::read` 会按文件大小一次性分配并读入
/// 内存，一个被换掉/超大的归档会在校验之前先把进程的内存打满（S3-07）。
fn read_archive_file(path: &Path) -> Result<Vec<u8>, StoreError> {
    read_archive_checked(path).map_err(ArchiveReadFailure::into_error)
}

/// [`read_archive_file`] 的失败原因：只有「文件不存在」允许退内置副本。
///
/// ── 为什么要分开（D10）──────────────────────────────────────
/// [`read_archive`] 的兜底分支是「本机没有这个归档 → 用编进二进制的那份」。把
/// 「读失败」（超过 `MAX_PACK_BYTES`、EACCES、IO 错）也算成「没有文件」，内置
/// 副本就会把真实故障掩盖成一次成功安装 —— 症状是「目录 / 权限明明坏了，却装上了
/// 另一份字节」，日志里只剩下那行「改用内置副本」。
enum ArchiveReadFailure {
    /// 文件不存在：可以退内置副本。
    Missing(StoreError),
    /// 文件在，但读不出来（超限 / 权限 / IO 错）：必须原样报错。
    Failed(StoreError),
}

impl ArchiveReadFailure {
    fn into_error(self) -> StoreError {
        match self {
            ArchiveReadFailure::Missing(error) | ArchiveReadFailure::Failed(error) => error,
        }
    }
}

/// 归档读取失败 → 分类。只有 `ErrorKind::NotFound` 属于「没有这个文件」。
fn archive_read_failure(error: &std::io::Error, path: &Path) -> ArchiveReadFailure {
    let mapped = StoreError::invalid(format!("读不到归档（{}）：{error}", path.display()));
    match error.kind() {
        std::io::ErrorKind::NotFound => ArchiveReadFailure::Missing(mapped),
        _ => ArchiveReadFailure::Failed(mapped),
    }
}

fn read_archive_checked(path: &Path) -> Result<Vec<u8>, ArchiveReadFailure> {
    let metadata = std::fs::metadata(path).map_err(|error| archive_read_failure(&error, path))?;
    if metadata.len() > super::packages::MAX_PACK_BYTES as u64 {
        return Err(ArchiveReadFailure::Failed(StoreError::invalid(format!(
            "归档超过 {} MiB 上限（{} 字节）：{}。已拒绝读取。",
            super::packages::MAX_PACK_BYTES / (1024 * 1024),
            metadata.len(),
            path.display()
        ))));
    }
    std::fs::read(path).map_err(|error| archive_read_failure(&error, path))
}

/// 比对归档字节与目录登记的 `sha256`（本地与远端两条路共用）。
///
/// 不一致时写一行日志：这一条会同时出现在「远端拿到的字节不对」「商店目录里
/// 那份文件被换过」「内置副本与目录不同步」三种情形的现场，光看返回给界面的
/// 400 分不清是哪一种。
fn verify_archive_digest(entry: &CatalogEntry, bytes: &[u8]) -> Result<(), StoreError> {
    let actual = super::install::sha256_hex(bytes);
    if actual != entry.sha256 {
        logging::log(
            "PluginStore",
            &format!(
                "归档摘要不一致，已拒绝安装（{} {}）：目录登记 {}，实际 {}",
                entry.id, entry.version, entry.sha256, actual
            ),
        );
        return Err(StoreError::invalid(format!(
            "归档 sha256 与目录登记不一致：目录登记 {}，实际 {}。已拒绝安装，磁盘上没有写入任何文件。",
            entry.sha256, actual
        )));
    }
    Ok(())
}

/// 按归档文件名取**内置副本**（编进二进制的那一份，见 [`super::bundled`]）。
///
/// 只解决「拿不到」，不解决「信任谁」：字节交回调用方后照旧过
/// [`verify_archive_digest`]，摘要不符一律拒绝。
fn bundled_archive(entry: &CatalogEntry) -> Option<Vec<u8>> {
    // 远端写法 `https://…/packs/x.zip` 与本地写法 `packs/x.zip` 的最后一段同名字，
    // 所以按文件名查表，两种形态共用一张表。
    let name = entry
        .archive
        .rsplit(|ch| ch == '/' || ch == '\\')
        .next()
        .unwrap_or_default()
        .trim();
    let bytes = super::bundled::archive(name)?;
    logging::log(
        "PluginStore",
        &format!(
            "归档改用内置副本（{} {} / {name}）：远端或商店目录不可用，仍按目录 sha256 校验",
            entry.id, entry.version
        ),
    );
    Some(bytes.to_vec())
}

/// 取归档字节：本地直接读，远端下载 + 校验 + 落盘到 `archives/`。
///
/// ── 远端下载为什么在这里落盘 ────────────────────────────────
/// 装成功之后 `archives/{id}/{version}.zip` 就是回滚的唯一来源（见 [`cache_archive`]）。
/// 远端归档如果不落，回滚时就得再联网 —— 而「远端此刻不可达」恰恰是最需要
/// 回滚的场景之一。所以下载并**校验通过之后**立刻写进缓存，后续流程与本机
/// 归档完全一致。
///
/// ── 校验顺序 ────────────────────────────────────────────────
/// 先验后写：校验不过的字节一个字节都不落盘（与本地那条路的「校验失败连解包
/// 都不做」同一取向）。
///
/// ── 三级顺序：远端 → 内置副本 → 报错 ────────────────────────
/// 目标网络里 `raw.githubusercontent.com` 被 RST，CDN 对 `packs/*.zip` 又会
/// 301 跳回 raw —— 归档这一跳是「列表能看、包下不下来」。手机端尤其没有
/// 「把 zip 拷进沙箱」这条顺手路，所以下载失败（或商店目录里没有这个文件）时
/// 退到编进二进制的同一份字节，**仍然按目录 sha256 校验**。
///
/// 只有两处不兜底，因为那已经不属于「拿不到」：
///   · 远端**下载成功**但摘要不符 —— 字节被换过，必须拒（不能悄悄换成内置的，
///     否则「有人改过远端」这件事会被掩盖）；
///   · 内置副本摘要不符 —— 目录与二进制不同步，同样必须拒。
async fn read_archive(entry: &CatalogEntry) -> Result<Vec<u8>, StoreError> {
    match archive_ref(&entry.archive)? {
        ArchiveRef::Local(path) => {
            let bytes = match read_archive_checked(&path) {
                Ok(bytes) => bytes,
                // 商店目录里没有这个文件（新装的应用 / 手机沙箱）：退内置副本
                Err(ArchiveReadFailure::Missing(missing)) => {
                    bundled_archive(entry).ok_or(missing)?
                }
                // 超限 / EACCES / IO 错：文件在却读不成，不能拿内置副本把它盖掉。
                Err(ArchiveReadFailure::Failed(error)) => return Err(error),
            };
            verify_archive_digest(entry, &bytes)?;
            Ok(bytes)
        }
        ArchiveRef::Remote(url) => {
            let downloaded = super::third_party::net::fetch_public_bytes(
                &url,
                "application/octet-stream",
                super::packages::MAX_PACK_BYTES,
                REMOTE_ARCHIVE_TIMEOUT_MS,
            )
            .await;
            let bytes = match downloaded {
                Ok((bytes, _)) => bytes,
                // 连不上 / 被 RST / 超时：退内置副本（下载成功但摘要不符不会走到这里）
                Err(reason) => bundled_archive(entry).ok_or_else(|| {
                    StoreError::invalid(format!(
                        "下载远端归档失败（{}）：{reason}。已拒绝安装，磁盘上没有写入任何文件。",
                        entry.archive
                    ))
                })?,
            };
            verify_archive_digest(entry, &bytes)?;
            cache_archive(&entry.id, &entry.version, &bytes);
            Ok(bytes)
        }
    }
}

/// 把**已验过摘要**的归档复制一份到缓存目录，供回滚使用。失败只记日志。
fn cache_archive(id: &str, version: &str, bytes: &[u8]) {
    let dir = archives_dir(id);
    let path = dir.join(format!("{version}.zip"));
    let write = || -> std::io::Result<()> {
        std::fs::create_dir_all(&dir)?;
        let tmp = dir.join(format!("{version}.zip.tmp"));
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, &path)
    };
    if let Err(error) = write() {
        logging::log(
            "PluginStore",
            &format!("归档缓存写入失败（{id} {version}）：{error}；该版本将无法回滚"),
        );
    }
}

/// 取回滚用的归档字节：先看缓存，再看目录里有没有同版本的条目。
///
/// 缓存与目录两条路都走 [`read_archive_file`] 的上限检查：回滚归档和安装归档
/// 一样是外部可写的文件，不能在 `fs::read` 里先吃满内存。目录那条路可能落到
/// 远端归档（见 [`read_archive`]），所以这个函数是异步的。
async fn rollback_archive(id: &str, version: &str) -> Option<Vec<u8>> {
    let cached = archives_dir(id).join(format!("{version}.zip"));
    if let Ok(bytes) = read_archive_file(&cached) {
        return Some(bytes);
    }
    let entry = find(id).await?;
    if entry.version == version {
        return read_archive(&entry).await.ok();
    }
    None
}

/// 取「回滚点归档」（`previous` 那一版）的 sha256，供新写的安装记录当基准。
///
/// 两个来源，按可信度排序：
///   1. **旧记录里的 `archive_sha256`** —— 但只有它描述的正好是 `previous` 才
///      能用：`previous_version` 为空的行存的就是自己那一版的摘要（见
///      [`InstallRecord::archive_sha256`]）；连续更新（A→B→C）时旧记录存的是
///      更早一版（A）的摘要，不能拿来当 B 的基准；
///   2. **缓存里的 `archives/{id}/{previous}.zip`** —— 归档是本模块在装
///      `previous` 时从验过的字节复制过来的，读回来现算一份（连续更新时只能
///      走这条；此时缓存若已被换过，基准会跟着变，但这一版装完之后的任何篡改
///      仍会被下一次回滚抓到）。
/// 两条都拿不到（缓存被清理 / 这一版根本不是商店装的）就返回 `None`：这次
/// 更新照做，只是这一版的回滚点将来要退回「目录条目摘要 / 要求签名」。
fn previous_archive_digest(db: Option<&Db>, id: &str, previous: &str) -> Option<String> {
    if let Some(older) = record(db, id) {
        if older.version == previous && older.previous_version.trim().is_empty() {
            let digest = older.archive_sha256.trim();
            if !digest.is_empty() {
                return Some(digest.to_string());
            }
        }
    }
    let cached = archives_dir(id).join(format!("{previous}.zip"));
    let bytes = read_archive_file(&cached).ok()?;
    Some(super::install::sha256_hex(&bytes))
}

// ─── 安装 / 更新 / 回滚 ─────────────────────────────────────

/// 校验归档字节并让 `packages` 完成解包 + 验签，**还没落盘到 `plugins/`**。
fn prepare_bytes(
    id: &str,
    version: &str,
    bytes: &[u8],
    require_signed: bool,
) -> Result<super::packages::PreparedPack, StoreError> {
    super::packages::prepare(bytes, Some(id), Some(version), require_signed).map_err(|error| {
        // 目录里声明了签名时，失败原因多半就在验签这一跳（`provenance` 的错误
        // 文案是通用的「包不完整/超限/路径歧义」）。这里把那一层说清楚，用户
        // 才知道该找发布者重签，而不是去怀疑自己的网络。
        if require_signed {
            StoreError::invalid(format!(
                "签名校验未通过：包内容与签名不匹配，或签名算法 / key_id 不在本版本信任列表里（{error}）"
            ))
        } else {
            StoreError::invalid(format!("插件包校验未通过：{error}"))
        }
    })
}

/// 目录条目声明的权限是否覆盖包内实际能力（S3-04）。
///
/// ── 方向：目录 ⊇ 包内，只允许目录多报 ────────────────────────
/// 目录条目是**声明**（本机的 `index.json`，同步盘 / 共享目录里都可能被换掉），
/// `wasm.json` 才是包真正会拿到的能力。少报会让界面角标跟着低报 ——「这插件只
/// 联网」而它其实能读账号、改设置；多报只是显示得更谨慎，不拦。
///
/// ── 比哪一份清单 ────────────────────────────────────────────
/// 比 `wasm.json` 的 `requires`（能力名，与目录 `permissions` 同一套取值）。
/// `origins` 不参与：目录 `permissions` 历来是能力名清单，联网域名另有
/// `wasmOrigins` 字段单独展示，要目录逐条列出 URL 等于改目录格式。
///
/// ── 为什么放在这一层 ────────────────────────────────────────
/// `packages` 只认 ZIP 字节，不认识目录条目；只有商店同时握着「声明」与「现实」
/// 两边。调用点固定在 `prepare_bytes` 之后、任何落盘动作之前：拒绝时 `plugins/`
/// 与 `archives/` 均无写入，暂存目录由 `PreparedPack::drop` 清掉。
///
/// `prepare_bytes` 已经用同一个解析器验过 `wasm.json`（`Extracted::validate` →
/// `manifest::read_bytes`），所以 `wasm_permissions()` 这里读不到只可能是两次
/// 调用之间磁盘被换过，那种情况由落盘前的 `artifact.recheck` 兜住。
fn ensure_catalog_covers_pack(
    entry: &CatalogEntry,
    prepared: &super::packages::PreparedPack,
) -> Result<(), StoreError> {
    let (_, requires, _) = prepared.wasm_permissions();
    let declared: BTreeSet<&str> = entry
        .permissions
        .iter()
        .map(|item| item.trim())
        .filter(|item| !item.is_empty())
        .collect();
    let actual: BTreeSet<&str> = requires
        .iter()
        .map(|item| item.trim())
        .filter(|item| !item.is_empty())
        .collect();
    let missing: Vec<&str> = actual
        .iter()
        .copied()
        .filter(|item| !declared.contains(*item))
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    Err(StoreError::invalid(format!(
        "目录里的权限声明少于包内实际能力（{} {}）：目录声明 {} 项，包内实际 {} 项，缺少：{}。\
         已拒绝安装，磁盘上没有写入任何文件。",
        entry.id,
        entry.version,
        declared.len(),
        actual.len(),
        missing.join("、")
    )))
}

async fn apply_pack(
    prepared: super::packages::PreparedPack,
    mode: ApplyMode,
) -> Result<(), StoreError> {
    let outcome = match mode {
        ApplyMode::Activate => super::operations::install_prepared(prepared).await.map(|_| ()),
        #[cfg(test)]
        ApplyMode::RegistryOnly => prepared.install().map(|_| ()),
    };
    outcome.map_err(StoreError::invalid)
}

/// 装一个已经解析好的目录条目；`previous` 是要记下的回滚点。
async fn install_entry(
    entry: &CatalogEntry,
    previous: String,
    db: Option<&Db>,
    mode: ApplyMode,
) -> Result<String, StoreError> {
    let bytes = read_archive(entry).await?;
    // `read_archive` 内部已经算过一次 sha256（用来比对目录登记值），这里再算
    // 一次留给安装记录：一次安装只多一次内存哈希，换来回滚时**不必**依赖目录
    // 条目 —— 目录升级 / 下架之后，记录里的这份摘要就是唯一的基准。
    let archive_digest = super::install::sha256_hex(&bytes);
    let previous = previous.trim().to_string();
    // 记录里存回滚点归档的摘要（回滚要装的是上一版）；首装没有回滚点，存
    // 本次装上的归档摘要，下一次更新接续成新回滚点的基准。
    let rollback_digest = if previous.is_empty() {
        archive_digest
    } else {
        previous_archive_digest(db, &entry.id, &previous).unwrap_or_default()
    };
    // ── 定时任务脚本包（`target: task-script`）走另一条落盘路径 ──────────
    // 这类包里没有 `plugin.wasm` / `wasm.json`：`packages::prepare` 会在
    // `validate_manifest` → `support::require_wasm` 那一跳直接拒。可它确实是商店里
    // 卖的「插件」——产物是一条存进 `task_plugins` 表的脚本，用户在「定时任务」页
    // 配 cron 真跑。所以先按包体形状分流（唯一事实来源是 `pack.json` 的
    // `target` / `category`，退而求其次是脚本头部的 `@agent2api-task-plugin` 标记），
    // 再交给 `task_plugins::store_remote` 解包与验签。
    //
    // 分流点放在这里而不是 `prepare_bytes` 里面：`packages` 只认「wasm 提供商包」
    // 这一种形态，把第二种形态塞进去会让那层的校验语义变模糊；`install_entry`
    // 是唯一同时握着「目录条目 + 已验过 sha256 的归档字节」的地方。
    if crate::server::core::task_plugins::store_remote::looks_like_task_plugin_zip(&bytes) {
        let require_signed = entry.signature.is_some();
        return install_task_entry(entry, previous, rollback_digest, db, &bytes, require_signed).await;
    }
    let require_signed = entry.signature.is_some();
    let prepared = prepare_bytes(&entry.id, &entry.version, &bytes, require_signed)?;
    // 目录低报能力：在缓存与落盘之前拒（S3-04）。这里失败时 `plugins/` 与
    // `archives/` 都没有写入 —— 不给被拒的包留下回滚点。
    ensure_catalog_covers_pack(entry, &prepared)?;
    let signed = prepared.signed();
    // 先缓存再落盘：落盘成功之后这份归档就是回滚的唯一来源。
    cache_archive(&entry.id, &entry.version, &bytes);
    apply_pack(prepared, mode).await?;
    save_record(
        db,
        &InstallRecord {
            id: entry.id.clone(),
            version: entry.version.clone(),
            previous_version: previous,
            installed_at: logging::now_ms(),
            verified: signed,
            // 记下这一版从哪一层目录装的（`tag` / `branch` / `remote` / `local` /
            // `builtin`）：排障时要能回答「同一版本为什么两台的来源不一样」。
            source: entry.source.as_str().to_string(),
            archive_sha256: rollback_digest,
        },
    );
    Ok(entry.version.clone())
}

/// 装一个「定时任务脚本」包（`target: task-script`）。
///
/// ── 它和 wasm 包的四处不同 ──────────────────────────────────
/// 1. **校验器不同**：没有 `wasm.json`，能力声明在脚本头部的 `permissions`
///    （`domains` / `notify` / `captcha`），由 `parse_single_file` +
///    `validate_and_normalize_plugin` 校验；`wasm.json` 那一套在这里不适用。
/// 2. **落盘位置不同**：不写 `plugins/<id>/<version>/`，而是 upsert 进
///    `task_plugins` 表（`task_plugins::store`），所以**没有 schema 变更**，
///    也没有「版本目录」这回事 —— 表里一行就是当前版本。
/// 3. **生命周期不同**：没有 `operations::install_prepared`（不启宿主进程），但
///    **照样 claim**（`operations::begin`）：并发上传同一个包不再是谁最后写完谁
///    赢，`/api/plugins/progress` 也能看到 `installing → done/failed`。
///    安装完成即生效，「定时任务」页下一次读 `/api/task-plugins` 就能看到。
/// 4. **权限对账的判据不同**：不做 `ensure_catalog_covers_pack`（那是拿目录
///    `permissions` 比 `wasm.json` 的 `requires`，这里两边都没有这个集合）。
///    脚本自己声明的域名白名单与通知开关就是事实来源，用户在「定时任务」页
///    逐项开关，商店只按目录声明展示。
///
/// 归档仍要进 `archives/{id}/{version}.zip`：回滚（`rollback` → `install_entry`）
/// 靠它拿上一版的字节，和 wasm 包共用同一套缓存与记录。
async fn install_task_entry(
    entry: &CatalogEntry,
    previous: String,
    rollback_digest: String,
    db: Option<&Db>,
    bytes: &[u8],
    require_signed: bool,
) -> Result<String, StoreError> {
    // ── 先占位，再干活 ──────────────────────────────────────────
    // 判据与 wasm 路径同一份（`operations::begin` → `claim_operation`）：同一个包
    // id 同时只允许一个安装任务。占位失败（已有在途操作 / 任务状态库不可用）时
    // 直接拒，绝不与在途那次并排写 `task_plugins`。
    let lease = super::operations::begin(&entry.id, "install", &entry.version).map_err(|error| {
        StoreError::conflict(format!("定时任务插件安装未能开始：{error}"))
    })?;
    let result = install_task_entry_claimed(entry, previous, rollback_digest, db, bytes, require_signed).await;
    // 成功与失败都要收尾：不收尾时 `active` 一直挂着，之后该 id 的卸载 / 重装
    // 都会被判成「正在安装」。
    match &result {
        Ok(_) => lease.finish(Ok(&Value::Null)),
        Err(error) => lease.finish(Err(&error.message)),
    }
    result
}

/// [`install_task_entry`] 的实体；占位已由调用方拿好。
///
/// `require_signed` 是**目录条目断言**的落点：商店目录为条目声明了签名
/// （`entry.signature.is_some()`）或来源是官方目录层时为真，包内没有可验证的
/// 签名就整单拒绝。
async fn install_task_entry_claimed(
    entry: &CatalogEntry,
    previous: String,
    rollback_digest: String,
    db: Option<&Db>,
    bytes: &[u8],
    require_signed: bool,
) -> Result<String, StoreError> {
    let prepared = crate::server::core::task_plugins::store_remote::prepare_zip_bytes(
        bytes,
        // 目录条目是断言：包里的 id / version 与目录不一致就拒（用户在界面上
        // 点的是这一条，装上的必须是同一件东西）。
        Some(&entry.id),
        Some(&entry.version),
    )
    .map_err(|error| {
        StoreError::invalid(format!(
            "定时任务插件包校验未通过：{error}。已拒绝安装，磁盘上没有写入任何文件。"
        ))
    })?;

    // 目录声明了签名就要求包内有可验证的签名 —— 与 wasm 路径同一判据。
    if require_signed && !prepared.signed() {
        return Err(StoreError::invalid(format!(
            "目录为「{}」声明了签名，但包内没有可验证的签名（签名覆盖 \
             id / version / sha256(script.js)）。已拒绝安装，磁盘上没有写入任何文件。",
            entry.id
        )));
    }

    let signed = prepared.signed();
    // 先缓存再落盘：落盘成功之后这份归档就是回滚的唯一来源（与 wasm 路径同序）。
    cache_archive(&entry.id, &entry.version, bytes);
    // upsert 进 `task_plugins` 表是一次同步 SQLite 写（还带来源冲突检查），放进
    // blocking 池，不在 async 线程上占着。
    let installed = match tokio::task::spawn_blocking(move || prepared.install()).await {
        Ok(Ok(installed)) => installed,
        Ok(Err(error)) => {
            return Err(StoreError::invalid(format!(
                "定时任务插件安装失败：{error}"
            )));
        }
        Err(error) => {
            return Err(StoreError::invalid(format!(
                "定时任务插件安装任务中断：{error}"
            )));
        }
    };

    save_record(
        db,
        &InstallRecord {
            id: entry.id.clone(),
            version: installed.version,
            previous_version: previous,
            installed_at: logging::now_ms(),
            verified: signed,
            source: entry.source.as_str().to_string(),
            archive_sha256: rollback_digest,
        },
    );
    Ok(entry.version.clone())
}

/// `POST /api/plugin-store/{id}/install`，body 可带 `{ version }`。
///
/// `version` 是**断言**而不是选择：本切片的目录一个包只有一个版本，断言与登记
/// 不一致就 409（让「界面看的是旧目录」立刻暴露，而不是静默装成另一个版本）。
pub(crate) async fn install(
    id: &str,
    requested_version: Option<&str>,
    db: Option<&Db>,
    mode: ApplyMode,
) -> Result<String, StoreError> {
    let entry = find(id).await.ok_or_else(|| StoreError::not_found(format!("插件商店里没有这个插件：{id}")))?;
    // 官方条目的版本在安装时才解析（目录条目是空版本）：请求里的 version 断言
    // 对不上目录条目，跳过它 —— 官方条目永远装「仓库最新 Release」。
    let official = entry.source == CatalogSource::Official;
    if !official {
        if let Some(version) = requested_version.map(str::trim).filter(|v| !v.is_empty()) {
            if version != entry.version {
                return Err(StoreError::conflict(format!(
                    "目录里只有 {} 的 {} 版本，不能安装 {version}。请刷新目录后重试。",
                    entry.id, entry.version
                )));
            }
        }
    }
    let status = installed_status(id);
    if status.installed && !official && status.version == entry.version {
        return Err(StoreError::conflict(format!(
            "已安装 {} 的 {} 版本；要换版本请用更新（升级）或先卸载。",
            entry.id, entry.version
        )));
    }
    let previous = if status.installed { status.version.clone() } else { String::new() };
    // 官方目录层（official）的条目不走商店归档：按官方发布路径现查 GitHub
    // Releases 下载，再按 task-script 落 `task_plugins` 表。
    if official {
        return install_official_task_entry(&entry, previous, db).await;
    }
    install_entry(&entry, previous, db, mode).await
}

/// `POST /api/plugin-store/{id}/update`：只接受**严格更新**的版本。
pub(crate) async fn update(id: &str, db: Option<&Db>, mode: ApplyMode) -> Result<String, StoreError> {
    let entry = find(id).await.ok_or_else(|| StoreError::not_found(format!("插件商店里没有这个插件：{id}")))?;
    let status = installed_status(id);
    if !status.installed {
        return Err(StoreError::conflict(format!(
            "还没有安装 {}：请先安装，再谈更新。",
            entry.id
        )));
    }
    // 官方条目的目录版本恒为空串，`update_available` 判不了：按官方发布路径
    // 现查最新 Release，严格更新才装（与 wasm 口径一致）。
    if entry.source == CatalogSource::Official {
        let (version, bytes) = official_task_install_bytes(&entry.id).await?;
        if !update_available(&version, &status.version) {
            return Err(StoreError::conflict(format!(
                "已是最新版本（{}）：官方仓库里没有比它更新的 Release。",
                status.version
            )));
        }
        return install_official_task_bytes(&entry, &version, bytes, status.version.clone(), db).await;
    }
    if !update_available(&entry.version, &status.version) {
        return Err(StoreError::conflict(format!(
            "已是最新版本（{}）：目录里没有比它更新的版本（当前目录登记 {}）。",
            status.version, entry.version
        )));
    }
    install_entry(&entry, status.version.clone(), db, mode).await
}

/// `POST /api/plugin-store/{id}/rollback`：装回 `previous_version`，清掉新版本目录。
pub(crate) async fn rollback(id: &str, db: Option<&Db>, mode: ApplyMode) -> Result<String, StoreError> {
    let saved = record(db, id).ok_or_else(|| {
        StoreError::conflict(format!(
            "没有「{id}」的安装记录：只能回滚由插件商店装过的版本。"
        ))
    })?;
    // ── 记录是否还配得上磁盘现状（S3-09）────────────────────
    // 记录只是回滚点，不是事实来源：用户在文件系统里换过版本 / 删过入口之后，
    // 拿一条过期记录去回滚会把「另一版」覆盖掉。先对一次 disk 上的版本。
    let current = installed_status(id);
    if !current.installed || saved.version != current.version {
        let on_disk = if current.installed { current.version.as_str() } else { "未安装或入口文件缺失" };
        return Err(StoreError::conflict(format!(
            "安装记录已过期（{id}）：记录里的当前版本是 {}，磁盘上是 {on_disk}。请重新安装或更新后再回滚。",
            if saved.version.trim().is_empty() { "（空）" } else { saved.version.trim() }
        )));
    }
    let target = saved.previous_version.trim().to_string();
    if target.is_empty() {
        return Err(StoreError::conflict(format!(
            "「{id}」当前版本（{}）没有可回滚的上一版。",
            saved.version
        )));
    }
    let bytes = rollback_archive(id, &target).await.ok_or_else(|| {
        StoreError::conflict(format!(
            "回滚点归档不可用（{id} {target}）：缓存已被清理，请重新安装该版本。"
        ))
    })?;
    // ── 回滚同样走完整校验，不因为「以前装过」放行（S3-03）────
    // 要回答的只有一个问题：「缓存里这份字节，是不是当初装的那份」。基准按
    // 可信度与可用性排三档：
    //   1. **安装记录里的 `archive_sha256`**：本机装上一版时算出来的摘要，与
    //      目录是否还登记这个包无关 —— 目录升级（只剩新版本）或整个下架之后
    //      它仍然有效。上一轮缺的就是这一档，未签名的包因此只能重装。
    //   2. **目录条目摘要**：记录里没有摘要（v48 及更早写的行）时才退回它，
    //      而且只有条目正好是回滚目标版本时才有可比的值。
    //   3. 两者都没有：没有可核对的外部期望值，只能要求归档带有效签名
    //      （校验不过就 409，不静默放行未签名包）。
    let actual = super::install::sha256_hex(&bytes);
    let entry = find(id).await;
    let target_entry = entry.as_ref().filter(|entry| entry.version == target);
    let recorded = saved.archive_sha256.trim();
    let baseline = if !recorded.is_empty() {
        Some(("安装记录", recorded.to_string()))
    } else {
        target_entry.map(|entry| ("目录条目", entry.sha256.clone()))
    };
    if let Some((origin, expected)) = &baseline {
        let origin = *origin;
        if actual != *expected {
            return Err(StoreError::conflict(format!(
                "回滚归档与{origin}里的 sha256 不一致（{id} {target}）：{origin} {expected}，缓存 {actual}。已拒绝回滚。"
            )));
        }
    }
    // ── 定时任务脚本包的回滚 ─────────────────────────────────
    // wasm 校验器（`packages::prepare`）吃不下 task-script 包：商店装任务包走
    // `task_plugins::store_remote`（见 [`install_entry`] 的分流）。回滚归档同样
    // 按包体形状分流，判据与安装一致；摘要基准（安装记录 / 目录条目）在上一跳
    // 已经核过，签名要求沿用同一条规则。
    if crate::server::core::task_plugins::store_remote::looks_like_task_plugin_zip(&bytes) {
        return rollback_task_entry(id, &target, &bytes, &entry, db).await;
    }
    // 是否需要验签：目录里登记着回滚目标版本、且它声明了签名 → 按更强的那个
    // 要求验签（S3-03，既有用例）；有摘要基准 → 字节已经对上，未签名包照装
    // （这正是本版要恢复的能力）；一个基准都没有 → 只能要求签名。
    let require_signed = match target_entry {
        Some(entry) => entry.signature.is_some(),
        None => baseline.is_none(),
    };
    let catalog_missing = entry.is_none();
    let prepared = prepare_bytes(id, &target, &bytes, require_signed).map_err(|error| {
        if require_signed && catalog_missing {
            StoreError::conflict(format!(
                "回滚点归档无法通过真实性校验（{id} {target}）：目录里已没有该插件的条目，\
                 无法核对摘要，按安全口径要求归档带有效签名。{}",
                error.message
            ))
        } else {
            error
        }
    })?;
    let signed = prepared.signed();
    // 回滚同样要过对账（S3-04）：只有目录正好登记着**回滚目标版本**时才有可比
    // 的声明（`target_entry`）；目录已经越过这一版、或者整个下架时没有声明可比，
    // 这一跳的真实性由上面的摘要基准 / 验签决定。
    if let Some(entry) = target_entry {
        ensure_catalog_covers_pack(entry, &prepared)?;
    }
    apply_pack(prepared, mode).await?;
    // ── 清理新版本 ───────────────────────────────────────────
    // 这一步必须在登记指向 target **之后**做：先删后装的话，装失败就只剩一个
    // 半成品状态（目录没了、注册表还指着它）。
    let superseded = saved.version.trim().to_string();
    if !superseded.is_empty() && superseded != target {
        let dir = super::install::plugins_dir().join(id).join(&superseded);
        if dir.exists() {
            if let Err(error) = super::install::remove_dir_retrying(&dir) {
                logging::log(
                    "PluginStore",
                    &format!("回滚成功，但清理旧版本目录 {} 失败：{error}", dir.display()),
                );
            }
        }
    }
    // 回滚点被消费掉：再回滚一次没有意义（会朝反方向走），所以清空。
    // `archive_sha256` 记这次装上的归档摘要（就是刚比对过的那份），下一次更新
    // 会把它接续成新回滚点的基准。
    save_record(
        db,
        &InstallRecord {
            id: id.to_string(),
            version: target.clone(),
            previous_version: String::new(),
            installed_at: logging::now_ms(),
            verified: signed,
            // 回滚装回的那一版从哪一层目录来：目录里已不再登记它时只能写 `local`
            // （记录只供排障展示，回滚判据不看这一列）。
            source: entry
                .as_ref()
                .map(|entry| entry.source.as_str())
                .unwrap_or("local")
                .to_string(),
            archive_sha256: actual,
        },
    );
    Ok(target)
}

/// 回滚一个「定时任务脚本」包：用回滚点归档按任务包路径重装。
///
/// 与 [`rollback`] 的 wasm 分支共用摘要基准校验（调用方已做）；这里只负责把
/// 归档交给 [`install_task_entry`]（占位 → 校验 → 缓存 → upsert → 记录）。
/// `previous` 传空串：回滚消费掉回滚点，不再产生新的回滚点 —— 与 wasm 分支
/// 末尾清空 `previous_version` 的语义一致。
async fn rollback_task_entry(
    id: &str,
    target: &str,
    bytes: &[u8],
    entry: &Option<CatalogEntry>,
    db: Option<&Db>,
) -> Result<String, StoreError> {
    let current = entry.as_ref().filter(|entry| entry.id == id);
    let synthetic = CatalogEntry {
        id: id.to_string(),
        name: current.map(|entry| entry.name.clone()).unwrap_or_else(|| id.to_string()),
        version: target.to_string(),
        summary: current.map(|entry| entry.summary.clone()).unwrap_or_default(),
        readme: current.map(|entry| entry.readme.clone()).unwrap_or_default(),
        archive: String::new(),
        sha256: String::new(),
        signature: current.and_then(|entry| entry.signature.clone()),
        permissions: current.map(|entry| entry.permissions.clone()).unwrap_or_default(),
        // 来源按「当前目录里这条条目」如实记录；目录里已经没有它时退 `local`
        // （与 wasm 分支的 `source` 兜底同一口径）。
        source: current.map(|entry| entry.source).unwrap_or(CatalogSource::Local),
    };
    let require_signed = synthetic.signature.is_some();
    let digest = super::install::sha256_hex(bytes);
    install_task_entry(&synthetic, String::new(), digest, db, bytes, require_signed).await
}

// ─── 官方条目的安装（official 层）────────────────────────────

/// 官方定时任务条目的安装解析：目录条目 → 官方目录 Value → Release 资产 → 字节。
///
/// ── 为什么不直接装 [`CatalogEntry`] ──────────────────────────
/// official 层条目的版本与资产只在安装时解析（`version: null`，见
/// [`official_task_entries_from`]）：先按 id 回官方目录（[`super::catalog`]
/// `resolve_install_entry` 的 official 层，缓存没就绪时按需刷一次），再按
/// `repository` 现查 GitHub Releases 挑 `task-script` 资产，最后按第三方公网
/// 口径下载并校验 sha256 —— 与官方 wasm 包「`resolve_install_entry` /
/// `resolve_release_platform` / `download_asset`」那条链同构，只是平台目标换成
/// 任务脚本。
///
/// ── 包形态不符就停下 ────────────────────────────────────────
/// 下载到的归档必须长得像任务脚本包（`looks_like_task_plugin_zip`），且必须带
/// 可验证的官方签名 —— 官方 wasm 包要求可信签名，任务脚本包同一口径。任何一跳
/// 不满足都直接报错，不做「凑合装上」的降级。
async fn official_task_install_bytes(id: &str) -> Result<(String, Vec<u8>), StoreError> {
    let lookup = super::catalog::resolve_install_entry(id, Some("official"))
        .await
        .map_err(StoreError::invalid)?;
    let Some(hit) = lookup.hit else {
        return Err(StoreError::not_found(format!(
            "官方目录里没有这个定时任务插件：{id}（已查 {}）",
            lookup.searched.label()
        )));
    };
    if !hit.is_official() {
        return Err(StoreError::invalid(format!(
            "「{id}」不是官方目录条目，不能走官方发布路径安装"
        )));
    }
    let official_entry = hit.entry();
    if official_entry["category"].as_str() != Some(OFFICIAL_TASK_CATEGORY) {
        return Err(StoreError::invalid(format!(
            "官方条目「{id}」的类别不是 {OFFICIAL_TASK_CATEGORY}，不能装进定时任务插件"
        )));
    }
    let version_in_entry = official_entry["version"]
        .as_str()
        .map(str::trim)
        .filter(|version| !version.is_empty());
    let (version, platform) = match version_in_entry {
        Some(version) => {
            let platform = official_entry["platforms"]
                .as_array()
                .and_then(|items| {
                    items.iter().find(|item| {
                        item["target"].as_str()
                            == Some(crate::server::core::task_plugins::types::TASK_SCRIPT_TARGET)
                    })
                })
                .ok_or_else(|| {
                    StoreError::invalid(format!(
                        "官方条目「{id}」没有 {} 平台的安装包",
                        crate::server::core::task_plugins::types::TASK_SCRIPT_TARGET
                    ))
                })?
                .clone();
            (version.to_string(), platform)
        }
        None => super::catalog::resolve_task_release_platform(id, official_entry)
            .await
            .map_err(StoreError::invalid)?,
    };
    let url = platform["url"].as_str().unwrap_or("").trim().to_string();
    if url.is_empty() {
        return Err(StoreError::invalid(format!(
            "官方条目「{id}」的安装包缺少下载地址"
        )));
    }
    let expected_sha = platform["sha256"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    // 与 wasm 官方包同一条下载判据：官网受控地址走 `update::download`（镜像兜底），
    // GitHub Release 资产按第三方公网口径（强制 HTTPS、禁私网、限大小）。
    let bytes = if crate::server::core::update::website::plugin_download_url(&url) {
        let asset = super::update::PackAsset {
            version: version.clone(),
            name: String::new(),
            url: url.clone(),
            size: platform["size"].as_u64().unwrap_or(0),
            page: String::new(),
            require_signed: true,
            sha256: expected_sha.clone(),
        };
        super::operations::download_task_asset(&asset, |_received, _total| {})
            .await
            .map_err(StoreError::invalid)?
    } else {
        super::third_party::net::validate_public_https_url(&url).map_err(StoreError::invalid)?;
        let (bytes, _) = super::third_party::net::fetch_public_bytes(
            &url,
            "application/octet-stream",
            OFFICIAL_TASK_MAX_BYTES,
            90_000,
        )
        .await
        .map_err(StoreError::invalid)?;
        bytes
    };
    if let Some(expected) = expected_sha.as_deref() {
        let actual = super::install::sha256_hex(&bytes);
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(StoreError::invalid(format!(
                "官方定时任务包（{id} {version}）的 SHA-256 与目录 / Release 记录不一致，已拒绝安装"
            )));
        }
    }
    if !crate::server::core::task_plugins::store_remote::looks_like_task_plugin_zip(&bytes) {
        // 官方包形态与现有 task-script 约定不符：按约定停下报告，不做降级。
        return Err(StoreError::invalid(format!(
            "官方下载到的包（{id} {version}）不是定时任务脚本插件包（缺少 pack.json 的 \
             task-script / scheduled_task 声明，也没有 @agent2api-task-plugin 脚本头部）。\
             官方包形态与 task-script 约定不符，已停止安装：请核对该插件仓库的发布产物。"
        )));
    }
    Ok((version, bytes))
}

/// 装（或更新）一个官方定时任务条目。
///
/// 与 [`install_task_entry`] 的差异只有三处：字节来自官方 Release 解析（上面
/// [`official_task_install_bytes`]），版本以解析结果为准（目录条目是空版本），
/// 官方签名是硬要求（`require_signed = true`）。回滚点摘要沿用同一语义：
/// 首装记本次、更新记上一版。
async fn install_official_task_entry(
    entry: &CatalogEntry,
    previous: String,
    db: Option<&Db>,
) -> Result<String, StoreError> {
    let (version, bytes) = official_task_install_bytes(&entry.id).await?;
    install_official_task_bytes(entry, &version, bytes, previous, db).await
}

/// [`install_official_task_entry`] 的实体：版本与字节已解析好。
async fn install_official_task_bytes(
    entry: &CatalogEntry,
    version: &str,
    bytes: Vec<u8>,
    previous: String,
    db: Option<&Db>,
) -> Result<String, StoreError> {
    let previous = previous.trim().to_string();
    let rollback_digest = if previous.is_empty() {
        super::install::sha256_hex(&bytes)
    } else {
        previous_archive_digest(db, &entry.id, &previous).unwrap_or_default()
    };
    // 目录条目的版本是空串（official 层），占位与 id / version 断言要用解析
    // 出来的版本；复用任务包安装入口：占位（`operations::begin`）→ 校验（含
    // id / version 断言、官方签名）→ 缓存归档 → upsert `task_plugins` → 记安装
    // 记录（source = official）。
    let store_entry = CatalogEntry {
        id: entry.id.clone(),
        name: entry.name.clone(),
        version: version.to_string(),
        summary: entry.summary.clone(),
        readme: entry.readme.clone(),
        archive: String::new(),
        sha256: String::new(),
        signature: None,
        permissions: entry.permissions.clone(),
        source: CatalogSource::Official,
    };
    install_task_entry(&store_entry, previous, rollback_digest, db, &bytes, true).await
}

/// `DELETE /api/plugin-store/{id}`：卸载并清掉记录与归档缓存。
pub(crate) async fn remove(id: &str, db: Option<&Db>) -> Result<(), StoreError> {
    // ── 在途安装 / 更新期间不许卸载（D1）────────────────────────
    // 安装还没提交时点卸载，这一层什么都不删却回 200；等安装跑完，最终状态又是
    // 「已安装」—— 两个请求都成功，用户的意图（卸掉）却被静默丢掉了。判据放在
    // 最前面：这类请求连目录都不该读、更不该删记录。
    if super::operations::active(id) {
        return Err(StoreError::conflict(
            "这个插件正在安装或更新，请等它结束后再卸载".to_string(),
        ));
    }
    let in_catalog = find(id).await.is_some();
    // 卸载判据是**注册表**，不是 `installed`（后者还要求入口文件存在）。否则
    // 入口文件被外部删掉时，`installed == false` 会让卸载变成「返回 200 但
    // 注册表原样留着」的静默空操作（S3-06）。
    let packs = super::list_packs();
    let pack = packs.iter().find(|pack| pack.id == id);
    // 定时任务脚本包装在 `task_plugins` 表里，注册表里当然没有它：不认这一条，
    // 商店里就永远卸不掉（点卸载会得到「商店里没有这个插件」）。
    let task_installed = task_plugin(id).is_some();
    if !in_catalog && pack.is_none() && !task_installed {
        return Err(StoreError::not_found(format!("插件商店里没有这个插件：{id}")));
    }
    // 先把判据拷出来，避免把 `&PackSummary` 带过下面的 await。
    let entry_present = pack.map(|pack| pack.entry_present);
    let installed_version = pack.map(|pack| pack.version.clone());
    if entry_present == Some(false) {
        let dir = super::install::plugins_dir().join(id);
        return Err(StoreError::conflict(format!(
            "卸载未执行（{id}）：注册表里仍登记着 {} {}，但入口文件不在磁盘上（残留目录 {}）。\
             包可能被外部删除或移动；请检查该目录，或在处理残留后再重试。",
            id,
            installed_version.unwrap_or_default(),
            dir.display()
        )));
    }
    // 卸载同样走既有的 `operations::change`（先停宿主再删目录，见 api::plugins）。
    // 它失败时这里直接 `?` 返回：记录与归档缓存都还留着 —— 反过来的顺序（先删
    // 记录）会让一次失败的卸载顺手把回滚点也清掉，而插件还挂在磁盘上。
    if entry_present == Some(true) {
        super::operations::change(id.to_string(), super::operations::PackChange::Uninstall)
            .await
            .map_err(gateway_error)?;
    }
    if task_installed {
        // 与 `DELETE /api/task-plugins/{id}` 同一动作：删 `task_plugins` 表里那一行。
        // 已经存在的任务实例由「定时任务」页自己处理（删插件后任务会显示插件缺失），
        // 这里不越权去动 `task_jobs`。
        crate::server::core::task_plugins::store::delete_plugin(id)
            .map_err(StoreError::invalid)?;
    }
    // `change(Uninstall)` 已经成功返回（注册表里没有这一条时本来就没有宿主可停），
    // 这时才轮到记录与归档缓存：失败路径不会走到这里。
    delete_record(db, id);
    let cache = archives_dir(id);
    if cache.exists() {
        if let Err(error) = std::fs::remove_dir_all(&cache) {
            logging::log("PluginStore", &format!("清理归档缓存失败（{id}）：{error}"));
        }
    }
    Ok(())
}

/// `GatewayError` → `StoreError`：保留它的状态码与整句。
fn gateway_error(error: crate::server::errors::GatewayError) -> StoreError {
    let status = error.status_code;
    let message = error.message;
    match status {
        404 => StoreError::not_found(message),
        409 => StoreError::conflict(message),
        400 => StoreError::invalid(message),
        403 => StoreError { status: 403, message },
        _ => StoreError::internal(message),
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use agent2api_provider_protocol as proto;
    use serde_json::{json, Value};

    use super::*;

    // ── 测试脚手架 ─────────────────────────────────────────────

    /// 造一个**能通过 `packages::prepare` 的最小 Wasm 包**。
    ///
    /// 必须是 Wasm：`validate_manifest` 只放行 `wasm32-unknown-unknown` 入口
    /// （旧式本地原生包一律 `LEGACY_REASON` 拒绝）。
    fn pack_zip(id: &str, version: &str) -> Vec<u8> {
        pack_zip_requires(id, version, &[])
    }

    /// 同上，但 `wasm.json` 声明 `requires`：用来构造「包内实际能力」与目录
    /// `permissions` 不一致的对账用例。
    fn pack_zip_requires(id: &str, version: &str, requires: &[&str]) -> Vec<u8> {
        let manifest = proto::PackManifest {
            min_app_version: None,
            id: id.to_string(),
            name: format!("商店测试包 {id}"),
            version: version.to_string(),
            protocol: proto::PROTOCOL_VERSION,
            providers: vec![proto::PackProvider {
                id: proto::ProviderId::new("demo-store"),
                label: "Demo".to_string(),
                order: 0,
                default_enabled: true,
            }],
            entry: std::collections::BTreeMap::from([(
                crate::server::core::plugin_host::wasm::manifest::TARGET.to_string(),
                "plugin.wasm".to_string(),
            )]),
            icons: None,
            ui: Vec::new(),
            homepage: None,
            signature: None,
        };
        let pack_json = serde_json::to_string(&manifest).expect("清单应可序列化");
        let wasm_json = json!({ "abi": 1, "requires": requires, "origins": [] }).to_string();

        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, body) in [
            ("pack.json", pack_json.as_bytes()),
            ("wasm.json", wasm_json.as_bytes()),
            ("plugin.wasm", b"\0asm\x01\0\0\0".as_slice()),
        ] {
            // 每个条目现造 options：不依赖 `SimpleFileOptions` 是否 `Copy`
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            writer.start_file(name, options).expect("写包文件");
            writer.write_all(body).expect("写包内容");
        }
        writer.finish().expect("收尾").into_inner()
    }

    fn sha256(bytes: &[u8]) -> String {
        super::super::install::sha256_hex(bytes)
    }

    /// 把归档落进商店目录，并写一份 index.json（`archive` 用相对路径）。
    ///
    /// `tamper` 是「目录里登记的错误摘要」：给出时就用它当 `sha256`，
    /// 用来构造「归档被换过」的用例。
    fn seed_store(entries: &[(&str, &str, Option<&str>)]) {
        let root = store_dir();
        std::fs::create_dir_all(root.join(ARCHIVES_DIR)).expect("建商店目录");
        let mut plugins = Vec::new();
        for &(id, version, tamper) in entries {
            let bytes = pack_zip(id, version);
            let digest = match tamper {
                Some(fake) => fake.to_string(),
                None => sha256(&bytes),
            };
            let relative = format!("{ARCHIVES_DIR}/{id}-{version}.zip");
            let path = root.join(&relative);
            std::fs::write(&path, &bytes).expect("写归档");
            plugins.push(json!({
                "id": id,
                "name": format!("{id} 包"),
                "version": version,
                "summary": "测试条目",
                "readme": "# 测试",
                "archive": relative,
                "sha256": digest,
                "permissions": ["http.v1"],
            }));
        }
        let index = json!({ "plugins": plugins });
        std::fs::write(index_path(), serde_json::to_string_pretty(&index).unwrap()).expect("写索引");
    }

    fn plugin_dir(id: &str) -> PathBuf {
        super::super::install::plugins_dir().join(id)
    }

    /// 种一个包：包内 `wasm.json` 声明 `requires`，目录条目声明 `permissions`。
    ///
    /// 两者分开传才能构造「目录少报 / 多报」两种对账用例（`seed_store` 两者固定，
    /// 只用于与权限无关的既有用例）。
    fn seed_permissions_store(id: &str, version: &str, requires: &[&str], permissions: &[&str]) {
        let root = store_dir();
        std::fs::create_dir_all(root.join(ARCHIVES_DIR)).expect("建商店目录");
        let bytes = pack_zip_requires(id, version, requires);
        let relative = format!("{ARCHIVES_DIR}/{id}-{version}.zip");
        std::fs::write(root.join(&relative), &bytes).expect("写归档");
        let index = json!({ "plugins": [{
            "id": id,
            "name": format!("{id} 包"),
            "version": version,
            "summary": "权限对账用例",
            "readme": "# 测试",
            "archive": relative,
            "sha256": sha256(&bytes),
            "permissions": permissions,
        }] });
        std::fs::write(index_path(), serde_json::to_string_pretty(&index).unwrap()).expect("写索引");
    }

    // ── ② sha256 不匹配 ────────────────────────────────────────

    #[test]
    fn sha256_mismatch_is_rejected_and_nothing_is_written() {
        let fake = "0".repeat(64);
        seed_store(&[("store-bad-digest", "1.0.0", Some(fake.as_str()))]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-digest");

        let outcome = crate::test_support::runtime().block_on(async {
            install("store-bad-digest", None, Some(&db), ApplyMode::RegistryOnly).await
        });

        let error = outcome.expect_err("sha256 不一致必须被拒");
        assert_eq!(error.status, 400, "校验失败要回 400");
        assert!(error.message.contains("sha256"), "错误里要写清楚是摘要不一致: {}", error.message);

        // 不落盘：没有版本目录、没有暂存目录残留、注册表里也没有这一条
        assert!(!plugin_dir("store-bad-digest").exists(), "校验失败不能创建插件目录");
        assert!(
            !super::super::install::plugins_dir().join(".staging").exists(),
            "校验失败不能留下暂存目录"
        );
        assert!(
            super::super::list_packs().iter().all(|pack| pack.id != "store-bad-digest"),
            "校验失败不能出现在注册表里"
        );
        assert!(record(Some(&db), "store-bad-digest").is_none(), "校验失败不能写安装记录");
    }

    // ── ③ 安装 → 更新 → 回滚 ───────────────────────────────────

    #[test]
    fn install_update_rollback_moves_installed_version() {
        let id = "store-cycle";
        // 目录里先只有 1.0.0，装完之后把目录换成 2.0.0 模拟「发布新版本」。
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-cycle");
        let runtime = crate::test_support::runtime();

        let installed = runtime.block_on(async {
            install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await
        });
        assert_eq!(installed.expect("安装应成功"), "1.0.0");
        assert_eq!(installed_status(id).version, "1.0.0", "磁盘上应装的是 1.0.0");
        assert!(installed_status(id).installed, "安装后应算已装");
        let cached_v1 = std::fs::read(archives_dir(id).join("1.0.0.zip")).expect("首装应缓存归档");
        let first = record(Some(&db), id).expect("应记下安装记录");
        assert_eq!(first.version, "1.0.0");
        assert_eq!(first.previous_version, "", "首装没有回滚点");
        assert_eq!(first.archive_sha256, sha256(&cached_v1), "首装要把归档 sha256 写进记录");

        // 换目录：2.0.0 就位
        seed_store(&[(id, "2.0.0", None)]);
        let updated = runtime.block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(updated.expect("更新应成功"), "2.0.0");
        assert_eq!(installed_status(id).version, "2.0.0", "更新后磁盘上应是 2.0.0");
        let second = record(Some(&db), id).expect("更新后应刷新安装记录");
        assert_eq!(second.version, "2.0.0");
        assert_eq!(second.previous_version, "1.0.0", "回滚点应是上一版");
        assert_eq!(
            second.archive_sha256,
            sha256(&cached_v1),
            "记录里的摘要必须是回滚点（1.0.0）归档的，而不是刚装上的 2.0.0"
        );

        // 再更新一次：目录还是 2.0.0 → 409（不是「静默成功」）
        let again = runtime.block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(again.expect_err("没有更新版本必须 409").status, 409);

        // 回滚：装回 1.0.0，并清掉 2.0.0 的版本目录。**目录不需要指回 1.0.0**：
        // 基准来自安装记录，目录里只有 2.0.0 也照样能回滚。
        let rolled = runtime.block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(rolled.expect("回滚应成功"), "1.0.0");
        assert_eq!(installed_status(id).version, "1.0.0", "回滚后 installedVersion 必须是 1.0.0");
        assert!(!plugin_dir(id).join("2.0.0").exists(), "回滚要清掉新版本的版本目录");
        assert!(plugin_dir(id).join("1.0.0").exists(), "回滚要保留目标版本的版本目录");
        let third = record(Some(&db), id).expect("回滚后应刷新安装记录");
        assert_eq!(third.version, "1.0.0");
        assert_eq!(third.previous_version, "", "回滚点已被消费");
        assert_eq!(third.archive_sha256, sha256(&cached_v1), "回滚后记录里仍是这份归档的摘要");

        // 再回滚一次：没有回滚点 → 409
        let twice = runtime.block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(twice.expect_err("没有回滚点必须 409").status, 409);
    }

    // ── ⑤ 回滚基准：记录摘要 / 目录摘要 / 签名（S3-03 / S3-09）──────

    #[test]
    fn rollback_restores_unsigned_pack_after_catalog_advances() {
        let id = "store-rollback-digest";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-rollback-digest");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        // 测试包不带签名：这正是「目录升级后必须仍能回滚」的那类包。
        let cached_v1 = std::fs::read(archives_dir(id).join("1.0.0.zip")).expect("首装应缓存归档");
        let archive_digest = sha256(&cached_v1);
        let first = record(Some(&db), id).expect("首装应留下安装记录");
        assert_eq!(first.archive_sha256, archive_digest, "首装要把归档 sha256 写进记录");

        // 目录前进到 2.0.0：这个包在目录里只剩新版本，1.0.0 的摘要再也无从核对。
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");
        let second = record(Some(&db), id).expect("更新后应刷新安装记录");
        assert_eq!(second.version, "2.0.0");
        assert_eq!(second.previous_version, "1.0.0");
        assert_eq!(
            second.archive_sha256, archive_digest,
            "回滚基准必须是回滚点归档的摘要，而不是刚装上的 2.0.0"
        );

        // 回滚必须成功：基准来自安装记录，与目录里是否还登记 1.0.0 无关。
        let rolled = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(rolled.expect("未签名包在目录升级后必须仍能回滚"), "1.0.0");
        assert_eq!(installed_status(id).version, "1.0.0", "回滚后应装回 1.0.0");
        assert!(!plugin_dir(id).join("2.0.0").exists(), "回滚要清掉新版本目录");
        let third = record(Some(&db), id).expect("回滚后应刷新安装记录");
        assert_eq!(third.version, "1.0.0");
        assert_eq!(third.previous_version, "", "回滚点已被消费");
        assert_eq!(third.archive_sha256, archive_digest, "回滚后记录仍指向这份归档");

        // 再攒一个回滚点，然后篡改缓存：摘要对不上，必须 409（记录摘要这条路径）。
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("再次更新应成功");
        let cache_path = archives_dir(id).join("1.0.0.zip");
        let mut tampered = std::fs::read(&cache_path).expect("回滚缓存应存在");
        tampered.push(0); // 末尾多一个字节：与当初装的那份不同
        std::fs::write(&cache_path, &tampered).expect("篡改回滚缓存");
        let error = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("篡改过的回滚缓存必须被拒");
        assert_eq!(error.status, 409, "摘要不一致要用 409: {}", error.message);
        assert!(
            error.message.contains("安装记录") && error.message.contains("sha256"),
            "错误要说清楚是安装记录里的摘要对不上: {}",
            error.message
        );
        assert_eq!(installed_status(id).version, "2.0.0", "被拒的回滚不能改动已装版本");
    }

    #[test]
    fn rollback_restores_unsigned_archive_when_catalog_entry_is_gone() {
        let id = "store-rollback-catalog-gone";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-catalog-gone");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");

        // 目录整个下架：没有条目可核对摘要，但安装记录里记着回滚点归档的摘要。
        seed_store(&[]);
        let rolled = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await });
        assert_eq!(rolled.expect("记录里有摘要时，未签名包仍可回滚"), "1.0.0");
        assert_eq!(installed_status(id).version, "1.0.0", "回滚后应装回 1.0.0");
    }

    #[test]
    fn rollback_rejects_unsigned_archive_without_any_digest_baseline() {
        let id = "store-rollback-unsigned";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-rollback-unsigned");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");

        // 模拟 v48 及更早写下的老记录：没有归档摘要。目录也清空 —— 记录摘要与
        // 目录条目摘要同时缺席，缓存里的未签名包（测试包不带签名）无从核对，
        // 只能要求签名。这条是「两者都没有才要求签名」的守卫。
        db.with(|conn| {
            conn.execute(
                "UPDATE plugin_store_installs SET archive_sha256 = '' WHERE id = ?1",
                [id],
            )
        })
        .expect("数据库应可用")
        .expect("清空安装记录摘要应成功");
        seed_store(&[]);
        let error = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("没有摘要基准时，未签名归档必须被拒");
        assert_eq!(error.status, 409, "拒绝回滚要用 409 说明状态冲突: {}", error.message);
        assert!(
            error.message.contains("签名") && error.message.contains("目录里已没有"),
            "错误要说明是目录缺条目导致无法核对签名: {}",
            error.message
        );
        assert_eq!(installed_status(id).version, "2.0.0", "被拒的回滚不能改动已装版本");
    }

    #[test]
    fn rollback_rejects_unsigned_archive_when_catalog_requires_signature() {
        let id = "store-rollback-declared-signature";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-rollback-declared-signature");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");

        // 目录条目声明了签名（归档本身仍是未签名测试包）：回滚必须要求验签，
        // 不能因为缓存里是「以前装过的包」就跳过。
        let cached = std::fs::read(archives_dir(id).join("1.0.0.zip")).expect("回滚缓存应存在");
        let index = json!({ "plugins": [{
            "id": id,
            "name": id,
            "version": "1.0.0",
            "summary": "声明签名的测试条目",
            "readme": "# 测试",
            "archive": format!("{ARCHIVES_DIR}/{id}-1.0.0.zip"),
            "sha256": sha256(&cached),
            "signature": "ed25519:official-2026:deadbeef",
            "permissions": ["http.v1"],
        }] });
        std::fs::write(index_path(), serde_json::to_string_pretty(&index).unwrap()).expect("写索引");

        let error = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("目录声明签名时，未签名归档必须被拒");
        assert_eq!(error.status, 400, "签名校验失败属于 400: {}", error.message);
        assert!(error.message.contains("签名"), "错误要指出签名校验失败: {}", error.message);
        assert_eq!(installed_status(id).version, "2.0.0", "被拒的回滚不能改动已装版本");
    }

    #[test]
    fn rollback_rejects_stale_install_record() {
        let id = "store-stale-record";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-stale-record");
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        seed_store(&[(id, "2.0.0", None)]);
        runtime
            .block_on(async { update(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect("更新应成功");

        // 模拟记录与磁盘脱节：记录声称当前是 9.9.9，磁盘上是 2.0.0。
        // 摘要留空：过期检查发生在摘要比对之前，这一列不参与本断言。
        save_record(
            Some(&db),
            &InstallRecord {
                id: id.to_string(),
                version: "9.9.9".to_string(),
                previous_version: "1.0.0".to_string(),
                installed_at: crate::server::logging::now_ms(),
                verified: false,
                source: "local".to_string(),
                archive_sha256: String::new(),
            },
        );
        let error = runtime
            .block_on(async { rollback(id, Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("记录与磁盘版本不一致必须 409");
        assert_eq!(error.status, 409, "过期记录要回 409: {}", error.message);
        assert!(error.message.contains("过期"), "错误要指出安装记录已过期: {}", error.message);
        assert_eq!(installed_status(id).version, "2.0.0", "被拒的回滚不能改动已装版本");
    }

    // ── ⑥ 卸载不能静默空操作（S3-06）──────────────────────────

    #[test]
    fn uninstall_with_missing_entry_is_a_conflict() {
        let id = "store-missing-entry";
        seed_store(&[(id, "1.0.0", None)]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-missing-entry");
        let runtime = crate::test_support::runtime();
        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");

        let entry = plugin_dir(id).join("1.0.0").join("plugin.wasm");
        assert!(entry.exists(), "安装后入口文件应在磁盘上");
        std::fs::remove_file(&entry).expect("删掉入口文件，模拟包被外部破坏");

        let error = runtime
            .block_on(async { remove(id, Some(&db)).await })
            .expect_err("入口文件缺失时卸载必须报 409，而不是 200");
        assert_eq!(error.status, 409, "残留状态要用 409: {}", error.message);
        assert!(
            error.message.contains("入口文件") && error.message.contains("残留"),
            "错误要说明入口缺失与残留: {}",
            error.message
        );
        assert!(
            super::super::list_packs().iter().any(|pack| pack.id == id),
            "被拒的卸载不能静默清掉注册表登记"
        );
    }

    // ── ⑦ 先判大小再读归档（S3-07）────────────────────────────

    #[test]
    fn archive_larger_than_limit_is_rejected_before_read() {
        let relative = "archives/oversize.zip";
        let path = store_dir().join(relative);
        std::fs::create_dir_all(path.parent().expect("归档路径应有父目录")).expect("建归档目录");
        let file = std::fs::File::create(&path).expect("建超限归档");
        file.set_len(crate::server::core::plugin_host::packages::MAX_PACK_BYTES as u64 + 1)
            .expect("把归档扩到超限");
        drop(file);

        let entry = CatalogEntry {
            id: "oversize".into(),
            name: "oversize".into(),
            version: "1.0.0".into(),
            summary: String::new(),
            readme: String::new(),
            archive: relative.into(),
            sha256: "0".repeat(64),
            signature: None,
            permissions: Vec::new(),
            source: CatalogSource::Local,
        };
        let error = crate::test_support::runtime()
            .block_on(async { read_archive(&entry).await })
            .expect_err("超过上限的归档必须在读入前被拒");
        assert_eq!(error.status, 400, "超限属于校验失败: {}", error.message);
        assert!(error.message.contains("上限"), "错误要说明大小上限: {}", error.message);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn install_when_requested_version_is_stale_is_a_conflict() {
        seed_store(&[("store-version-pin", "2.0.0", None)]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-pin");
        let outcome = crate::test_support::runtime().block_on(async {
            install("store-version-pin", Some("1.5.0"), Some(&db), ApplyMode::RegistryOnly).await
        });
        assert_eq!(outcome.expect_err("版本对不上必须 409").status, 409);
        assert!(!plugin_dir("store-version-pin").exists(), "版本冲突不能落盘");
    }

    #[test]
    fn unknown_id_is_not_found() {
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-missing");
        let runtime = crate::test_support::runtime();
        let detail = runtime.block_on(async { detail_json("no-such-plugin", None).await });
        assert_eq!(detail.expect_err("目录里没有必须 404").status, 404);
        let outcome = runtime.block_on(async {
            install("no-such-plugin", None, Some(&db), ApplyMode::RegistryOnly).await
        });
        assert_eq!(outcome.expect_err("目录里没有必须 404").status, 404);
    }

    // ── ④ 目录条目损坏 ────────────────────────────────────────

    #[test]
    fn corrupt_catalog_entries_are_skipped_without_panicking() {
        let root = store_dir();
        std::fs::create_dir_all(&root).expect("建商店目录");
        let index = json!({
            "plugins": [
                // 缺 archive / sha256
                { "id": "broken-missing", "name": "缺字段", "version": "1.0.0" },
                // 缺 id
                { "version": "1.0.0", "archive": "a.zip", "sha256": "00" },
                // sha256 不是 64 位十六进制
                { "id": "broken-digest", "version": "1.0.0", "archive": "b.zip", "sha256": "zz" },
                // id 字符集非法
                { "id": "Broken/Id", "version": "1.0.0", "archive": "c.zip", "sha256": "00" },
                // 完全不是对象
                "not-an-object",
                // 一条好的
                {
                    "id": "fine",
                    "name": "正常条目",
                    "version": "1.0.0",
                    "summary": "ok",
                    "archive": "archives/fine.zip",
                    "sha256": "1111111111111111111111111111111111111111111111111111111111111111"
                }
            ]
        });
        std::fs::write(index_path(), serde_json::to_string(&index).unwrap()).expect("写索引");

        let runtime = crate::test_support::runtime();
        let entries = runtime.block_on(async { catalog().await }).entries;
        assert_eq!(entries.len(), 1, "只应留下一条合法条目");
        assert_eq!(entries[0].id, "fine");
        assert_eq!(entries[0].source, CatalogSource::Local, "本地文件读出来的条目要标 local");
        assert!(
            runtime.block_on(async { find("broken-missing").await }).is_none(),
            "缺字段的条目不能被当成存在"
        );
        assert!(
            runtime.block_on(async { detail_json("broken-missing", None).await }).is_err(),
            "缺字段条目的详情要 404 而不是 panic"
        );
        // 目录响应照样能出（空 items 也是合法响应）
        let body = runtime.block_on(async { catalog_json(None).await });
        assert!(body["items"].is_array());
        assert!(body.get("remoteError").is_none(), "远端源关闭时不该出现 remoteError");
    }

    #[test]
    fn unreadable_or_malformed_index_is_an_empty_catalog() {
        let root = store_dir();
        std::fs::create_dir_all(&root).expect("建商店目录");
        // 「索引不存在」走内置目录，见 catalog_falls_back_to_builtin_when_file_is_missing；
        // 这条只守「文件在但读不懂」的老口径：坏配置退化成空商店，不是 500。
        let runtime = crate::test_support::runtime();
        std::fs::write(index_path(), "{ this is not json").expect("写坏索引");
        assert!(
            runtime.block_on(async { catalog().await }).entries.is_empty(),
            "坏索引 = 空目录（不是 panic / 500）"
        );
        // 坏索引不能只是「空目录」混过去：文件明明在，界面必须能说出坏在哪，
        // 否则会提示「把 index.json 放进去」（D5）。
        let body = runtime.block_on(async { catalog_json(None).await });
        let reported = body["localError"].as_str().expect("坏索引必须在响应里带 localError");
        assert!(
            reported.contains("不是合法 JSON"),
            "localError 要说清是 JSON 坏了：{reported}"
        );
        std::fs::write(index_path(), "{\"plugins\": 42}").expect("写错形状");
        assert!(
            runtime.block_on(async { catalog().await }).entries.is_empty(),
            "plugins 不是数组 = 空目录"
        );
        let body = runtime.block_on(async { catalog_json(None).await });
        let reported = body["localError"].as_str().expect("形状不对也要带 localError");
        assert!(
            reported.contains("plugins"),
            "localError 要指出缺的是 plugins 数组：{reported}"
        );
        // 正常文件不能带 localError（「没配置」与「坏了」是两件事）
        std::fs::write(index_path(), "{\"plugins\": []}").expect("写空目录");
        let body = runtime.block_on(async { catalog_json(None).await });
        assert!(
            body.get("localError").is_none(),
            "能解析的索引不该报 localError：{body}"
        );
    }

    #[test]
    fn local_index_parse_error_is_reported_not_swallowed() {
        // 纯函数一层：坏 JSON / 缺 plugins 都要给出可展示的原因（`localError` 的
        // 文本就是它），合法（含空目录）则不能报错。
        let broken = parse_catalog_checked("{ this is not json", "目录索引", CatalogSource::Local, None)
            .expect_err("坏 JSON 必须报错而不是静默变成空目录");
        assert!(broken.contains("目录索引"), "错误要指出是哪一份文件：{broken}");
        assert!(broken.contains("不是合法 JSON"), "错误要指出坏在 JSON：{broken}");

        let wrong_shape = parse_catalog_checked("{\"plugins\": 42}", "目录索引", CatalogSource::Local, None)
            .expect_err("plugins 不是数组必须报错");
        assert!(
            wrong_shape.contains("plugins"),
            "错误要指出缺 plugins 数组：{wrong_shape}"
        );

        let empty = parse_catalog_checked("{\"plugins\": []}", "目录索引", CatalogSource::Local, None)
            .expect("空目录是合法结果，不是错误");
        assert!(empty.is_empty(), "空目录不该冒出条目");
    }

    #[test]
    fn archive_outside_the_store_is_rejected() {
        let entry = CatalogEntry {
            id: "escape".into(),
            name: "escape".into(),
            version: "1.0.0".into(),
            summary: String::new(),
            readme: String::new(),
            archive: "../../etc/passwd".into(),
            sha256: "0".repeat(64),
            signature: None,
            permissions: Vec::new(),
            source: CatalogSource::Local,
        };
        let error = crate::test_support::runtime()
            .block_on(async { read_archive(&entry).await })
            .expect_err("越界归档必须被拒");
        assert_eq!(error.status, 400);
        assert!(error.message.contains(".."), "错误要指出越界: {}", error.message);
    }

    // ── ⑧ 目录权限必须覆盖包内能力（S3-04）──────────────────────

    #[test]
    fn catalog_under_reporting_permissions_is_rejected_without_writing() {
        let id = "store-perm-under";
        seed_permissions_store(id, "1.0.0", &["http.v1", "settings.v1"], &["http.v1"]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-perm-under");

        let outcome = crate::test_support::runtime().block_on(async {
            install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await
        });

        let error = outcome.expect_err("目录少报权限必须拒绝安装");
        assert_eq!(error.status, 400, "少报属于校验失败: {}", error.message);
        assert!(
            error.message.contains("目录声明 1 项") && error.message.contains("包内实际 2 项"),
            "文案要写清目录声明几项、包内实际几项: {}",
            error.message
        );
        assert!(
            error.message.contains("settings.v1"),
            "缺少的能力要逐条列出来: {}",
            error.message
        );
        // 不落盘：`plugins/` 下没有包目录、没有暂存包目录、没有归档缓存、没有登记
        assert!(!plugin_dir(id).exists(), "被拒的安装不能在 plugins/ 下留任何文件");
        let staging = super::super::install::plugins_dir().join(".staging");
        let leftovers = std::fs::read_dir(&staging).map(|entries| entries.count()).unwrap_or(0);
        assert_eq!(leftovers, 0, "被拒的安装不能留下暂存包目录");
        assert!(!archives_dir(id).exists(), "被拒的安装不能留下归档缓存");
        assert!(
            super::super::list_packs().iter().all(|pack| pack.id != id),
            "被拒的安装不能进注册表"
        );
        assert!(record(Some(&db), id).is_none(), "被拒的安装不能写安装记录");
    }

    #[test]
    fn catalog_over_reporting_permissions_still_installs() {
        let id = "store-perm-over";
        seed_permissions_store(id, "1.0.0", &["http.v1"], &["http.v1", "settings.v1"]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-perm-over");

        let installed = crate::test_support::runtime().block_on(async {
            install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await
        });

        assert_eq!(installed.expect("目录多报只是显示得更谨慎，不能拦安装"), "1.0.0");
        assert!(installed_status(id).installed, "多报的包应真的装上");
        assert!(
            plugin_dir(id).join("1.0.0").join("plugin.wasm").exists(),
            "多报的包要真的落盘"
        );
    }

    #[test]
    fn detail_permissions_come_from_catalog_before_install() {
        let id = "store-perm-detail-catalog";
        seed_permissions_store(id, "1.0.0", &["http.v1"], &["http.v1", "settings.v1"]);

        let runtime = crate::test_support::runtime();
        let detail = runtime
            .block_on(async { detail_json(id, None).await })
            .expect("目录里有条目，详情应可读");

        assert_eq!(detail["installed"], json!(false));
        assert_eq!(
            detail["permissions"],
            json!(["http.v1", "settings.v1"]),
            "没装时包内清单还不存在，只能转述目录条目"
        );
        assert_eq!(detail["permissionsUnverified"], json!(false), "没装不算核对失败");
        assert_eq!(detail["source"], json!("local"), "本地目录条目在详情里也要标来源");
    }

    #[test]
    fn detail_permissions_come_from_package_after_install() {
        let id = "store-perm-detail-pack";
        // 目录多报：装得进去；装完之后详情必须以包内清单为准，而不是目录那份。
        seed_permissions_store(id, "1.0.0", &["http.v1"], &["http.v1", "settings.v1"]);
        let (db, _guard) =
            crate::server::db::test_temp::TempDb::open("plugin-store-perm-detail-pack");
        let runtime = crate::test_support::runtime();
        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("多报应允许安装");

        let detail = runtime
            .block_on(async { detail_json(id, None).await })
            .expect("装完之后详情应可读");

        assert_eq!(detail["installed"], json!(true));
        assert_eq!(
            detail["permissions"],
            json!(["http.v1"]),
            "已安装时权限必须来自包内 wasm.json，而不是目录那份多报的"
        );
        assert_eq!(detail["permissionsUnverified"], json!(false), "包内清单可解析，不该标未核对");
    }

    #[test]
    fn detail_marks_permissions_unverified_when_package_manifest_is_broken() {
        let id = "store-perm-broken";
        seed_permissions_store(id, "1.0.0", &["http.v1"], &["http.v1"]);
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-perm-broken");
        let runtime = crate::test_support::runtime();
        runtime
            .block_on(async { install(id, Some("1.0.0"), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("首装应成功");
        // 装完之后把包内清单改成非法 JSON：模拟「装了但读不出来」。
        std::fs::write(plugin_dir(id).join("1.0.0").join("wasm.json"), "{ not json")
            .expect("破坏包内清单");

        let detail = runtime
            .block_on(async { detail_json(id, None).await })
            .expect("详情本身仍应可读");

        assert_eq!(detail["permissions"], json!([]), "读不到时给空数组");
        assert_eq!(
            detail["permissionsUnverified"],
            json!(true),
            "必须显式标出未核对 —— 静默当「无权限」正好是这次要修的毛病"
        );
    }

    // ── ⑨ 目录缺失 → 内置目录（手机端第一次打开商店）───────────────

    #[test]
    fn catalog_falls_back_to_builtin_when_file_is_missing() {
        let root = store_dir();
        std::fs::create_dir_all(&root).expect("建商店目录");
        // 前一条用例可能留下索引；这里要的是「文件不存在」这一档。
        let _ = std::fs::remove_file(index_path());

        let runtime = crate::test_support::runtime();
        let entries = runtime.block_on(async { catalog().await }).entries;

        assert!(!entries.is_empty(), "缺 index.json 时应回落到内置目录，而不是空列表");
        // 内置目录只放「点了能装上、装完能跑」的条目：空 wasm 的链路验证包
        // （example-hello / example-echo）已从目录撤下，只剩真模块与定时任务插件。
        assert!(
            entries.iter().any(|entry| entry.id == "example-echo-live"),
            "内置目录要有 example-echo-live（真模块）：{:?}",
            entries.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>()
        );
        assert!(
            entries.iter().any(|entry| entry.id == "key-expiry-watch"),
            "内置目录要有 key-expiry-watch（定时任务插件）"
        );
        // 撤回的两条不能再回来：它们的 wasm 是空模块，点安装必然失败并回滚。
        for retired in ["example-hello", "example-echo"] {
            assert!(
                !entries.iter().any(|entry| entry.id == retired),
                "内置目录不该再分发注定装不上的 {retired}"
            );
        }
        // 回落出来的条目必须标 builtin：界面据此画「内置」角标，用户才知道没装来源。
        assert!(
            entries.iter().all(|entry| entry.source == CatalogSource::Builtin),
            "回落档的条目来源必须是 builtin"
        );
        // 详情也走同一份目录：否则列表点得进去、详情却 404。
        assert!(
            runtime.block_on(async { detail_json("example-echo-live", None).await }).is_ok(),
            "内置条目的详情应可读"
        );
    }

    #[test]
    fn empty_catalog_file_is_not_replaced_by_builtin() {
        let root = store_dir();
        std::fs::create_dir_all(&root).expect("建商店目录");
        std::fs::write(index_path(), "{\"plugins\": []}").expect("写空目录");

        let entries = crate::test_support::runtime().block_on(async { catalog().await }).entries;

        assert!(
            entries.is_empty(),
            "文件存在且 plugins 为空 = 用户明确说「没有插件」，不能塞内置条目：{:?}",
            entries.iter().map(|entry| entry.id.as_str()).collect::<Vec<_>>()
        );
    }

    #[test]
    fn builtin_entries_parse_like_a_real_catalog() {
        let entries = builtin_catalog();

        assert_eq!(
            entries.len(),
            6,
            "内置目录只留「能装能跑」的条目：example-echo-live（真 wasm）+ key-expiry-watch 与四个纯本地"
        );
        let mut ids = BTreeSet::new();
        for entry in &entries {
            assert!(ids.insert(entry.id.clone()), "内置目录 id 不能重复：{}", entry.id);
            assert_eq!(entry.id, entry.id.to_ascii_lowercase(), "id 必须是小写");
            assert!(is_sha256_hex(&entry.sha256), "sha256 必须是 64 位十六进制：{}", entry.sha256);
            assert!(entry.archive.starts_with("packs/"), "内置归档放在 packs/ 下：{}", entry.archive);
            // 归档落在商店目录内、且此刻**不在磁盘上** —— 内置目录不再靠「先把 zip
            // 拷进 `{store_dir}/packs/`」，而是靠编进二进制的内置副本
            // （`plugin_host/bundled.rs`）。所以这里要同时钉住两件事：
            //   ① 不能假装文件已经在磁盘上；
            //   ② 这一条必须真有内置副本，否则手机沙箱里点安装就是必失败。
            let archive = match archive_ref(&entry.archive).expect("内置 archive 必须是可解析的地址") {
                ArchiveRef::Local(path) => path,
                ArchiveRef::Remote(url) => panic!("内置目录的 archive 不该是远端地址：{url}"),
            };
            assert!(
                !archive.exists(),
                "内置目录不能声称归档已在磁盘上：{}",
                archive.display()
            );
            let file_name = entry
                .archive
                .rsplit(|ch| ch == '/' || ch == '\\')
                .next()
                .unwrap_or_default();
            assert!(
                super::super::bundled::archive(file_name).is_some(),
                "内置目录的每一条都必须有内置副本，否则不联网时装不上：{}",
                entry.archive
            );
            // 剩下的 `example-echo-live` 是链路验证包，summary 写明了「示例条目」；
            // `key-expiry-watch` 是真能干活的条目，不套「示例」的措辞 ——
            // 反而要钉住它是「定时任务插件」，否则用户在商店里分不出这两类。
            if entry.id.starts_with("example-") {
                assert!(
                    entry.summary.contains("示例条目"),
                    "示例包的 summary 要写明这是示例条目：{}",
                    entry.summary
                );
            } else {
                assert!(
                    entry.summary.contains("定时任务插件"),
                    "非示例条目要写清自己是哪一类（定时任务插件）：{}",
                    entry.summary
                );
            }
        }
    }

    // ── ⑩ 远端目录源：解析 / 合并 / 降级 / 地址边界 ──────────────

    /// 远端目录的基准地址（测试里当成「发布者仓库里的 index.json」）。
    const REMOTE_BASE: &str =
        "https://raw.githubusercontent.com/hf805864818/Aggregate-api/main/platform/plugin-store/index.json";

    fn remote_base_url() -> url::Url {
        url::Url::parse(REMOTE_BASE).expect("基准地址应是合法 URL")
    }

    #[test]
    fn remote_catalog_resolves_relative_archive_against_the_index_url() {
        // 发布者写的是相对路径：必须以 index.json 自己所在目录为基准补全，
        // 否则「远端目录能列出、点安装却 404」。
        let text = json!({
            "plugins": [{
                "id": "remote-relative",
                "name": "远端相对归档",
                "version": "1.0.0",
                "summary": "远端条目",
                "archive": "packs/remote-relative-1.0.0.zip",
                "sha256": "a".repeat(64),
            }]
        })
        .to_string();

        let entries = parse_catalog(&text, "远端测试目录", CatalogSource::Remote, Some(&remote_base_url()));

        assert_eq!(entries.len(), 1, "一条合法条目应被解析出来");
        assert_eq!(entries[0].source, CatalogSource::Remote, "来源必须是 remote");
        assert_eq!(
            entries[0].archive,
            "https://raw.githubusercontent.com/hf805864818/Aggregate-api/main/platform/plugin-store/packs/remote-relative-1.0.0.zip",
            "相对 archive 要按 index.json 所在目录补成绝对地址"
        );
        // 解析出来的地址必须能被归档解析器接受（远端那一支）。
        // `StoreError` 没实现 `PartialEq`，所以这里用 `matches!` 而不是 `assert_eq!`。
        assert!(
            matches!(archive_ref(&entries[0].archive), Ok(ArchiveRef::Remote(_))),
            "补全后的 archive 必须是可接受的 https 地址：{}",
            entries[0].archive
        );
    }

    #[test]
    fn remote_catalog_keeps_absolute_archive_as_is() {
        let absolute = "https://cdn.example.com/packs/remote-absolute-1.0.0.zip";
        let text = json!({
            "plugins": [{
                "id": "remote-absolute",
                "name": "远端绝对归档",
                "version": "1.0.0",
                "archive": absolute,
                "sha256": "b".repeat(64),
            }]
        })
        .to_string();

        let entries = parse_catalog(&text, "远端测试目录", CatalogSource::Remote, Some(&remote_base_url()));

        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].archive, absolute, "已经是绝对地址的 archive 必须原样保留");
    }

    #[test]
    fn remote_catalog_skips_archive_that_cannot_be_resolved() {
        // `file://` 补不出 https 地址：这条条目必须被跳过（而不是装的时候才失败）。
        let text = json!({
            "plugins": [{
                "id": "remote-file-scheme",
                "version": "1.0.0",
                "archive": "file:///etc/passwd",
                "sha256": "c".repeat(64),
            }]
        })
        .to_string();

        let entries = parse_catalog(&text, "远端测试目录", CatalogSource::Remote, Some(&remote_base_url()));

        assert!(entries.is_empty(), "非 https 的相对/绝对写法都补不出来，条目应被跳过");
    }

    #[test]
    fn remote_fetch_failure_degrades_without_erroring_the_catalog() {
        let runtime = crate::test_support::runtime();

        // ① 拉取直接失败 → 条目为空 + 带错误，**不 panic、不 Err**。
        let failed = runtime.block_on(async {
            fetch_remote_at(REMOTE_BASE, CatalogSource::Remote, |_url| async {
                Err::<Vec<u8>, String>("连接 raw.githubusercontent.com 超时".to_string())
            })
            .await
        });
        assert!(failed.entries.is_empty(), "失败时不能凭空造出条目");
        assert!(
            failed.error.as_deref().is_some_and(|error| error.contains("超时")),
            "失败原因要原样带出来：{:?}",
            failed.error
        );

        // ② 远端 404 / 非 JSON → 同样是「空条目 + 错误」，而不是把商店打崩。
        let not_json = runtime.block_on(async {
            fetch_remote_at(REMOTE_BASE, CatalogSource::Remote, |_url| async { Ok::<Vec<u8>, String>(b"<html>404</html>".to_vec()) })
                .await
        });
        assert!(not_json.entries.is_empty());
        assert!(not_json.error.is_none(), "坏 JSON 走目录解析的老口径：空目录而不是错误");

        // ③ 超限响应：直接拒，避免一份超大目录把界面打爆。
        let too_big = runtime.block_on(async {
            fetch_remote_at(REMOTE_BASE, CatalogSource::Remote, |_url| async {
                Ok::<Vec<u8>, String>(vec![b'a'; MAX_REMOTE_INDEX_BYTES + 1])
            })
            .await
        });
        assert!(too_big.entries.is_empty());
        assert!(
            too_big.error.as_deref().is_some_and(|error| error.contains("上限")),
            "超限要说明上限：{:?}",
            too_big.error
        );
    }

    #[test]
    fn remote_off_degrades_to_local_without_reporting_an_error() {
        // 远端整体的关闭态（单测默认，也是 `AGENT2API_PLUGIN_STORE_REMOTE=off` 的形态）：
        // 远端层为空、无错误、无地址，合并后退化成「本地 → 内置」的老行为。
        //
        // 这条刻意**不写** `{store_dir}/index.json`：单测共用同一个商店目录，
        // 再插一条改索引的用例只会给并行执行添一份互相踩的机会。目录合并本身由
        // `merge_keeps_remote_first_and_dedupes_by_id` 覆盖。
        let runtime = crate::test_support::runtime();
        let remote = runtime.block_on(async { remote_layers().await });

        assert!(remote.layers.is_empty(), "远端关闭时这一层是空的");
        assert!(remote.error.is_none(), "远端关闭是配置事实，不是失败，不该报错");
        assert!(remote.url.is_none(), "远端关闭时不给出地址");

        let local = CatalogEntry {
            id: "local-only".to_string(),
            name: "本地条目".to_string(),
            version: "1.0.0".to_string(),
            summary: String::new(),
            readme: String::new(),
            archive: "archives/local-only.zip".to_string(),
            sha256: "d".repeat(64),
            signature: None,
            permissions: Vec::new(),
            source: CatalogSource::Local,
        };
        let mut layers = remote.layers;
        layers.push((CatalogSource::Local, vec![local]));
        let merged = merge_layers(&layers);

        assert_eq!(merged.len(), 1, "远端不可用时本地条目仍要留在列表里");
        assert_eq!(merged[0].id, "local-only");
        assert_eq!(merged[0].source, CatalogSource::Local, "来源要如实标成本地");
    }

    #[test]
    fn merge_keeps_remote_first_and_dedupes_by_id() {
        let entry = |id: &str, version: &str, source: CatalogSource| CatalogEntry {
            id: id.to_string(),
            name: id.to_string(),
            version: version.to_string(),
            summary: String::new(),
            readme: String::new(),
            archive: format!("packs/{id}.zip"),
            sha256: "e".repeat(64),
            signature: None,
            permissions: Vec::new(),
            source,
        };

        let merged = merge_layers(&[
            (CatalogSource::Remote, vec![entry("shared", "2.0.0", CatalogSource::Remote), entry("remote-only", "1.0.0", CatalogSource::Remote)]),
            (CatalogSource::Local, vec![entry("shared", "1.0.0", CatalogSource::Local), entry("local-only", "1.0.0", CatalogSource::Local)]),
            (CatalogSource::Builtin, vec![entry("local-only", "0.9.0", CatalogSource::Builtin), entry("builtin-only", "1.0.0", CatalogSource::Builtin)]),
        ]);

        let ids: Vec<&str> = merged.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(ids, vec!["shared", "remote-only", "local-only", "builtin-only"], "同 id 只留一条，顺序按层优先");
        let shared = merged.iter().find(|entry| entry.id == "shared").expect("shared 应在结果里");
        assert_eq!(shared.version, "2.0.0", "同 id 以远端为准（远端版本更高也更权威）");
        assert_eq!(shared.source, CatalogSource::Remote);
        let local = merged.iter().find(|entry| entry.id == "local-only").expect("local-only 应在结果里");
        assert_eq!(local.version, "1.0.0", "本地压过内置");
        assert_eq!(local.source, CatalogSource::Local);
    }

    /// 一条同 id 的目录条目：`archive` 带上版本，方便断言「赢的那条的 archive 也赢了」。
    fn merge_entry(id: &str, version: &str, source: CatalogSource) -> CatalogEntry {
        CatalogEntry {
            id: id.to_string(),
            name: id.to_string(),
            version: version.to_string(),
            summary: String::new(),
            readme: String::new(),
            archive: format!("packs/{id}-{version}.zip"),
            sha256: "a".repeat(64),
            signature: None,
            permissions: Vec::new(),
            source,
        }
    }

    // ── 官方目录的 scheduled_task 条目合并进商店目录（本轮新能力）──────

    /// 假官方目录：覆盖 agent / scheduled_task / local_collector 三类 + 一条
    /// 既没版本也没仓库的坏条目，断言只合 scheduled_task。
    #[test]
    fn official_scheduled_task_entries_are_merged_into_the_task_catalog() {
        let snapshot = json!({
            "plugins": [
                {
                    "id": "agent-echo", "name": "Echo", "category": "agent",
                    "version": serde_json::Value::Null,
                    "repository": "Agent2Builder/agent2api-providers-releases",
                },
                {
                    "id": "task-daily", "name": "每日签到", "category": "scheduled_task",
                    "description": "每天自动签到", "version": serde_json::Value::Null,
                    "repository": "Agent2Builder/agent2api-task-plugins",
                },
                {
                    "id": "task-report", "name": "用量日报", "category": "scheduled_task",
                    "description": "汇总用量并发通知", "version": serde_json::Value::Null,
                    "repository": "Agent2Builder/agent2api-task-plugins",
                },
                {
                    "id": "collector-cpu", "name": "CPU 采集", "category": "local_collector",
                    "version": serde_json::Value::Null,
                    "repository": "Agent2Builder/agent2api-local-collectors",
                },
                {
                    "id": "task-broken", "name": "坏条目", "category": "scheduled_task",
                    "version": serde_json::Value::Null, "repository": "",
                },
            ]
        });
        let official = official_task_entries_from(&snapshot);
        // 只合 scheduled_task：agent 与 local_collector 不进商店目录，坏条目被跳过。
        let ids: Vec<&str> = official.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(ids, vec!["task-daily", "task-report"], "只合 scheduled_task 且跳过坏条目：{ids:?}");
        assert!(
            official.iter().all(|entry| entry.source == CatalogSource::Official),
            "合并进来的条目要标 official"
        );
        // version: null 收成空串；可安装形态交给 item_json 的 installMode 标记。
        assert!(official.iter().all(|entry| entry.version.is_empty()));

        // 合并：official 层与商店目录层并集；同 id 时商店目录条目（有版本）赢。
        let store_entry = merge_entry("task-daily", "1.0.0", CatalogSource::Local);
        let merged = merge_layers(&[
            (CatalogSource::Local, vec![store_entry]),
            (CatalogSource::Official, official),
        ]);
        let daily = merged.iter().find(|entry| entry.id == "task-daily").expect("task-daily 要在合并结果里");
        assert_eq!(daily.source, CatalogSource::Local, "同 id 时商店目录（有版本）赢");
        let report = merged.iter().find(|entry| entry.id == "task-report").expect("task-report 要在合并结果里");
        assert_eq!(report.source, CatalogSource::Official, "官方独有的条目标 official");
        assert!(!merged.iter().any(|entry| entry.id == "collector-cpu"), "local_collector 不合进商店目录");
        assert!(!merged.iter().any(|entry| entry.id == "agent-echo"), "agent 类别不合进商店目录");
        assert!(!merged.iter().any(|entry| entry.id == "task-broken"), "解析不出资产的坏条目不合进商店目录");
    }

    #[test]
    fn tag_and_branch_catalogs_are_union_merged() {
        // 并集：tag 目录与 main 目录各有一条独有的插件，合并后两条都在。
        // 这正是「新条目不必发版就能出现、而发版时刻的内容一定可见」的落点。
        let merged = merge_layers(&[
            (
                CatalogSource::Tag,
                vec![
                    merge_entry("shared", "1.0.0", CatalogSource::Tag),
                    merge_entry("tag-only", "1.0.0", CatalogSource::Tag),
                ],
            ),
            (
                CatalogSource::Branch,
                vec![
                    merge_entry("shared", "1.0.0", CatalogSource::Branch),
                    merge_entry("branch-only", "1.0.0", CatalogSource::Branch),
                ],
            ),
        ]);

        let ids: Vec<&str> = merged.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(ids, vec!["shared", "tag-only", "branch-only"], "两边独有的条目都要留下");
        let tag_only = merged.iter().find(|entry| entry.id == "tag-only").expect("tag-only 应在结果里");
        assert_eq!(tag_only.source, CatalogSource::Tag, "tag 独有的条目来源是 tag");
        let branch_only =
            merged.iter().find(|entry| entry.id == "branch-only").expect("branch-only 应在结果里");
        assert_eq!(branch_only.source, CatalogSource::Branch, "main 独有的条目来源是 branch");
    }

    #[test]
    fn higher_version_wins_across_sources() {
        // main 上是 0.2.0、tag 上是 0.1.0：要 0.2.0 那条（含它的 archive），
        // 而且来源要如实标成 branch —— 否则界面会把「main 上的新版本」画成 tag。
        let merged = merge_layers(&[
            (CatalogSource::Tag, vec![merge_entry("dual", "0.1.0", CatalogSource::Tag)]),
            (CatalogSource::Branch, vec![merge_entry("dual", "0.2.0", CatalogSource::Branch)]),
        ]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].version, "0.2.0", "同 id 取版本更高的那条");
        assert_eq!(merged[0].source, CatalogSource::Branch, "来源跟着胜出的那条走");
        assert_eq!(merged[0].archive, "packs/dual-0.2.0.zip", "archive 也要是胜出那条的");

        // 反方向同样成立：tag 更高时不能被后来的低版本顶掉。
        let merged = merge_layers(&[
            (CatalogSource::Tag, vec![merge_entry("dual", "0.3.0", CatalogSource::Tag)]),
            (CatalogSource::Branch, vec![merge_entry("dual", "0.2.0", CatalogSource::Branch)]),
        ]);
        assert_eq!(merged[0].version, "0.3.0", "后来的低版本不该覆盖更高的那条");
        assert_eq!(merged[0].source, CatalogSource::Tag);
    }

    #[test]
    fn equal_version_prefers_the_immutable_tag() {
        // 版本相同 → 按层优先级，tag 是不可变引用，优先采信它。
        let merged = merge_layers(&[
            (CatalogSource::Tag, vec![merge_entry("dual", "1.0.0", CatalogSource::Tag)]),
            (CatalogSource::Branch, vec![merge_entry("dual", "1.0.0", CatalogSource::Branch)]),
        ]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].source, CatalogSource::Tag, "同版本要选 tag 那条");

        // 本地 / 内置同理：同版本时先出现的那层赢，版本更高时照样按版本赢。
        let merged = merge_layers(&[
            (CatalogSource::Local, vec![merge_entry("dual", "1.0.0", CatalogSource::Local)]),
            (CatalogSource::Builtin, vec![merge_entry("dual", "1.0.0", CatalogSource::Builtin)]),
            (CatalogSource::Tag, vec![merge_entry("dual", "0.9.0", CatalogSource::Tag)]),
        ]);
        assert_eq!(merged[0].source, CatalogSource::Local, "本地与内置同版本时本地赢");
        assert_eq!(merged[0].version, "1.0.0", "版本更高的本地条目也压过低版本 tag");
    }

    #[test]
    fn remote_settings_accept_off_and_reject_empty() {
        // 「我就只要本地目录」必须能表达：离线部署与单测都靠这一档。
        for off in ["", "  ", "off", "OFF", "none", "disabled", "false", "0"] {
            assert_eq!(parse_remote_setting(off), None, "「{off}」应表示关闭远端源");
        }
        assert_eq!(
            parse_remote_setting("  https://registry.example.com/index.json  "),
            Some("https://registry.example.com/index.json".to_string()),
            "地址前后空白应被裁掉"
        );
    }

    #[test]
    fn remote_cache_expires_after_ttl() {
        let entry = RemoteCacheEntry {
            url: REMOTE_BASE.to_string(),
            entries: Vec::new(),
            fetched_at_ms: 1_000,
        };
        assert!(cache_fresh(&entry, 1_000), "刚拉到就算新鲜");
        assert!(cache_fresh(&entry, 1_000 + REMOTE_CACHE_TTL_MS - 1), "TTL 内仍新鲜");
        assert!(!cache_fresh(&entry, 1_000 + REMOTE_CACHE_TTL_MS), "到点即过期");
        assert!(!cache_fresh(&entry, 0), "时钟回拨按过期处理，不住在旧目录上");
    }

    #[test]
    fn remote_cache_only_serves_the_url_it_was_written_for() {
        // 换 registry 地址必须立刻生效：缓存按 URL 绑定，不能把 A 的目录当成 B 的。
        let _guard = remote_state_guard();
        clear_remote_cache();
        cache_write(REMOTE_BASE, Vec::new());
        assert!(cache_read(REMOTE_BASE).is_some(), "写进去的地址应能读到");
        assert!(cache_read("https://other.example.com/index.json").is_none(), "别的地址不该命中缓存");
        clear_remote_cache();
        assert!(cache_read(REMOTE_BASE).is_none(), "清掉之后必须读不到");
    }

    // ── 远端目录候选链：tag 与 main 并集、60 秒负缓存、失败汇总 ──────

    /// 一份最小的远端目录 JSON（一条条目，`archive` 写相对路径）。
    fn remote_index_json(id: &str) -> String {
        json!({
            "plugins": [{
                "id": id,
                "name": id,
                "version": "1.0.0",
                "archive": format!("packs/{id}-1.0.0.zip"),
                "sha256": "f".repeat(64),
            }]
        })
        .to_string()
    }

    /// 一张与生产默认值同形的候选链，但版本号写成 9.9.9：用例不该跟着
    /// `CARGO_PKG_VERSION` 一起变（默认顺序本身由 `default_candidates_try_the_version_tag_before_main` 守）。
    fn candidate_urls() -> (String, String) {
        (
            "https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@v9.9.9/platform/plugin-store/index.json"
                .to_string(),
            "https://cdn.jsdelivr.net/gh/hf805864818/Aggregate-api@main/platform/plugin-store/index.json"
                .to_string(),
        )
    }

    /// 远端缓存 / 负缓存都是**进程级单例**：碰它们的用例必须串行，否则并行的邻居
    /// 会把「刚刚全部失败」的结论塞给你（外面那份真实缓存也一样）。
    static REMOTE_STATE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn remote_state_guard() -> std::sync::MutexGuard<'static, ()> {
        REMOTE_STATE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 跑一遍候选扫描：`respond` 按候选地址给出字节或错误，返回结果与实际请求顺序。
    ///
    /// 两个全局缓存（URL 缓存 / 负缓存）由用例自己复位：它们是进程级状态，
    /// 并行跑的用例之间不能互相继承结论。
    fn run_candidates<F>(
        candidates: &[(CatalogSource, String)],
        at_ms: i64,
        respond: F,
    ) -> (RemoteLayersOutcome, Vec<String>)
    where
        F: Fn(&str) -> Result<Vec<u8>, String> + 'static,
    {
        let runtime = crate::test_support::runtime();
        let calls = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let outcome = runtime.block_on({
            let calls = calls.clone();
            async move {
                collect_remote_layers(
                    candidates,
                    move |target: String| {
                        let calls = calls.clone();
                        calls.lock().expect("调用记录锁不该中毒").push(target.clone());
                        let result = respond(target.as_str());
                        std::future::ready(result)
                    },
                    at_ms,
                )
                .await
            }
        });
        let recorded = calls.lock().expect("调用记录锁不该中毒").clone();
        (outcome, recorded)
    }

    #[test]
    fn default_candidates_try_the_version_tag_before_main() {
        // 这是本切片的**产品断言**：默认先试 tag（不可变缓存），main 作为并集的
        // 第二层。顺序反了就等于回到「改了目录手机端看不到」的老问题。
        let candidates = default_index_candidates();

        assert_eq!(candidates.len(), 2, "默认候选链是「tag → main」两条：{candidates:?}");
        let (tag_source, tag) = &candidates[0];
        assert_eq!(*tag_source, CatalogSource::Tag, "第一条的来源标记是 tag：{tag}");
        assert!(
            tag.contains(&format!("@v{CRATE_VERSION}/")),
            "第一条必须是版本 tag 引用（tag 名 = v{{crate_version}}）：{tag}"
        );
        assert!(!tag.contains("{version}"), "模板占位符必须被替换成 crate 版本：{tag}");
        assert!(tag.ends_with("/platform/plugin-store/index.json"), "候选必须指商店目录：{tag}");
        let (branch_source, branch) = &candidates[1];
        assert_eq!(*branch_source, CatalogSource::Branch, "第二条的来源标记是 branch：{branch}");
        assert!(branch.contains("@main/"), "第二条是 main 兜底：{branch}");
        assert_ne!(candidates[0].1, candidates[1].1, "两条候选不能是同一个地址，否则兜底没意义");
        assert!(
            candidates.iter().all(|(_, url)| url.starts_with("https://cdn.jsdelivr.net/gh/")),
            "默认候选都走 jsDelivr（raw.githubusercontent.com 在目标网络被阻断）：{candidates:?}"
        );
    }

    #[test]
    fn remote_candidates_fetch_both_tag_and_branch() {
        // 并集的产品断言：tag 成功**也要**把 main 拉下来。旧实现「首个成功即停」
        // 就是 P1「新条目在 tag 引用下永远看不到」的成因。
        let _guard = remote_state_guard();
        clear_remote_cache();
        clear_negative_cache();
        let (tag, main) = candidate_urls();
        let candidates =
            vec![(CatalogSource::Tag, tag.clone()), (CatalogSource::Branch, main.clone())];
        let (outcome, calls) = run_candidates(&candidates, 1_000, |url| {
            if url.contains("@v9.9.9/") {
                Ok::<Vec<u8>, String>(remote_index_json("tag-pack").into_bytes())
            } else {
                Ok::<Vec<u8>, String>(remote_index_json("main-pack").into_bytes())
            }
        });

        assert_eq!(calls, vec![tag, main], "两条候选都要拉：并集不是「首个成功即停」");
        assert!(outcome.errors.is_empty(), "两条都成功时不该有失败记录：{:?}", outcome.errors);
        assert_eq!(outcome.layers.len(), 2, "每个成功候选一层");
        assert_eq!(outcome.layers[0].0, CatalogSource::Tag, "第一层来源是 tag");
        assert_eq!(outcome.layers[0].1[0].id, "tag-pack");
        assert_eq!(outcome.layers[1].0, CatalogSource::Branch, "第二层来源是 branch");
        assert_eq!(outcome.layers[1].1[0].id, "main-pack");
        assert!(outcome.stale_urls.is_empty(), "本轮全是新拉到的，不该有旧缓存标记");
    }

    #[test]
    fn remote_candidates_fall_back_to_main_when_the_tag_is_missing() {
        // tag 还没打出来（发版前）是最常见的 404：这时 main 那一层必须还在，
        // 否则商店在发版前是空的。
        let _guard = remote_state_guard();
        clear_remote_cache();
        clear_negative_cache();
        let (tag, main) = candidate_urls();
        let candidates =
            vec![(CatalogSource::Tag, tag.clone()), (CatalogSource::Branch, main.clone())];
        let (outcome, calls) = run_candidates(&candidates, 1_000, |url| {
            if url.contains("@v9.9.9/") {
                Err::<Vec<u8>, String>("远端返回 HTTP 404".to_string())
            } else {
                Ok::<Vec<u8>, String>(remote_index_json("main-pack").into_bytes())
            }
        });

        assert_eq!(calls, vec![tag, main], "顺序必须是先 tag、后 main");
        assert_eq!(outcome.layers.len(), 1, "只有 main 那一层拿到了条目");
        assert_eq!(outcome.layers[0].0, CatalogSource::Branch, "拿到的是 branch 那层");
        assert_eq!(outcome.layers[0].1[0].id, "main-pack");
        assert_eq!(outcome.errors.len(), 1, "tag 的失败要记下来：{:?}", outcome.errors);
        assert!(
            outcome.errors[0].contains("@v9.9.9/") && outcome.errors[0].contains("404"),
            "失败原因要带候选地址与状态（日志 / remoteError 都靠它）：{:?}",
            outcome.errors
        );
    }

    #[test]
    fn remote_candidates_report_every_failure_and_degrade_to_empty() {
        // 全部候选都挂：远端这一层退化成空 + 带错误，交给 `catalog` 合并成本地 /
        // 内置（那两档由 `remote_off_degrades_to_local_without_reporting_an_error`
        // 与 `catalog_falls_back_to_builtin_when_file_is_missing` 守）。
        let _guard = remote_state_guard();
        clear_remote_cache();
        clear_negative_cache();
        let (tag, main) = candidate_urls();
        let candidates =
            vec![(CatalogSource::Tag, tag.clone()), (CatalogSource::Branch, main.clone())];
        let (outcome, calls) = run_candidates(&candidates, 1_000, |_url| {
            Err::<Vec<u8>, String>("连接 cdn.jsdelivr.net 超时".to_string())
        });

        assert!(outcome.layers.is_empty(), "失败时不能凭空造出条目");
        assert!(outcome.hit_urls.is_empty(), "全失败时没有命中的候选");
        assert_eq!(outcome.errors.len(), 2, "每条候选的失败都要留下：{:?}", outcome.errors);
        assert!(
            outcome.errors[0].contains("@v9.9.9/") && outcome.errors[1].contains("@main/"),
            "失败记录要按尝试顺序带上各自的地址：{:?}",
            outcome.errors
        );
        assert_eq!(calls, vec![tag, main], "全失败也要按顺序把每条候选都试完");
    }

    #[test]
    fn negative_cache_skips_remote_for_a_minute() {
        // 弱网体验那条：两条候选各 2.5 秒超时，全失败之后一分钟内不该再打远端
        // —— 否则每次刷新商店都要干等 5 秒。
        let _guard = remote_state_guard();
        clear_remote_cache();
        clear_negative_cache();
        let (tag, main) = candidate_urls();
        let candidates =
            vec![(CatalogSource::Tag, tag.clone()), (CatalogSource::Branch, main.clone())];
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let attempt = |at_ms: i64,
                       hits: std::sync::Arc<std::sync::atomic::AtomicUsize>| {
            let candidates = candidates.clone();
            let runtime = crate::test_support::runtime();
            runtime.block_on(async move {
                collect_remote_layers(
                    &candidates,
                    move |_target: String| {
                        hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        std::future::ready(Err::<Vec<u8>, String>(
                            "连接 cdn.jsdelivr.net 超时".to_string(),
                        ))
                    },
                    at_ms,
                )
                .await
            })
        };

        let base = 1_000_000i64;
        let first = attempt(base, hits.clone());
        assert!(first.layers.is_empty(), "全失败时不能凭空造出条目");
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 2, "第一轮两条候选都要试");

        let second = attempt(base + 30_000, hits.clone());
        assert_eq!(
            hits.load(std::sync::atomic::Ordering::SeqCst),
            2,
            "负缓存窗口内不该再打远端（30 秒时仍然有效）"
        );
        assert!(second.layers.is_empty(), "窗口内重放的仍是「没有条目」");
        assert_eq!(second.errors.len(), 2, "窗口内要把上一轮的失败原因照搬给界面");

        let third = attempt(base + 61_000, hits.clone());
        assert_eq!(
            hits.load(std::sync::atomic::Ordering::SeqCst),
            4,
            "窗口过了（61 秒）必须重试：两条候选各一次"
        );
        assert!(third.layers.is_empty());
    }

    #[test]
    fn successful_fetch_clears_negative_cache() {
        let _guard = remote_state_guard();
        clear_remote_cache();
        clear_negative_cache();
        let (tag, main) = candidate_urls();
        let candidates =
            vec![(CatalogSource::Tag, tag.clone()), (CatalogSource::Branch, main.clone())];
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let runtime = crate::test_support::runtime();
        let base = 2_000_000i64;

        // ① 先失败一次，把负缓存写进去。
        let failed = runtime.block_on({
            let candidates = candidates.clone();
            let hits = hits.clone();
            async move {
                collect_remote_layers(
                    &candidates,
                    move |_target: String| {
                        hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        std::future::ready(Err::<Vec<u8>, String>(
                            "连接 cdn.jsdelivr.net 超时".to_string(),
                        ))
                    },
                    base,
                )
                .await
            }
        });
        assert!(failed.layers.is_empty(), "第一次全失败");
        assert!(negative_read(base + 1_000).is_some(), "全失败要写进负缓存");

        // ② 窗口过了之后成功一次：条目回来，负缓存必须被清掉。
        let ok = runtime.block_on({
            let candidates = candidates.clone();
            let hits = hits.clone();
            async move {
                collect_remote_layers(
                    &candidates,
                    move |target: String| {
                        hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        let id = if target.contains("@v9.9.9/") { "tag-pack" } else { "main-pack" };
                        std::future::ready(Ok::<Vec<u8>, String>(remote_index_json(id).into_bytes()))
                    },
                    base + 61_000,
                )
                .await
            }
        });
        assert_eq!(ok.layers.len(), 2, "成功后两份目录都该有内容");
        assert_eq!(
            hits.load(std::sync::atomic::Ordering::SeqCst),
            4,
            "失败一轮 + 成功一轮，各两条候选"
        );
        assert!(
            negative_read(base + 61_000).is_none(),
            "成功之后负缓存必须消失，否则下一分钟还会继续闭嘴"
        );

        // ③ 再失败一次：先清掉 URL 缓存（否则「全失败」会走「旧缓存照给」那一档，
        //    这一轮就不再是空层了）。负缓存已被清掉，所以必须真的重打远端，并从
        //    这一轮重新开始计时（窗口不会继承上一轮的时间戳）。
        clear_remote_cache();
        let again = runtime.block_on({
            let candidates = candidates.clone();
            let hits = hits.clone();
            async move {
                collect_remote_layers(
                    &candidates,
                    move |_target: String| {
                        hits.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        std::future::ready(Err::<Vec<u8>, String>(
                            "连接 cdn.jsdelivr.net 超时".to_string(),
                        ))
                    },
                    base + 62_000,
                )
                .await
            }
        });
        assert_eq!(
            hits.load(std::sync::atomic::Ordering::SeqCst),
            6,
            "负缓存清掉之后必须重新打远端（两条候选）"
        );
        assert!(again.layers.is_empty(), "重试失败就该是空层");
        assert!(
            negative_read(base + 120_000).is_some(),
            "新一轮的负缓存从这一轮重新计时（62 秒时写的窗口要能覆盖到 120 秒）"
        );
    }

    // ── ⑪ 远端归档地址：只允许 https、私网必须被拒 ────────────────

    #[test]
    fn absolute_https_archive_is_accepted() {
        let url = "https://raw.githubusercontent.com/hf805864818/Aggregate-api/main/platform/plugin-store/packs/example-hello-0.1.0.zip";
        match archive_ref(url).expect("公网 https 归档应被接受") {
            ArchiveRef::Remote(parsed) => assert_eq!(parsed, url),
            ArchiveRef::Local(path) => panic!("https 地址不该被当成本地路径：{}", path.display()),
        }
    }

    #[test]
    fn non_https_archive_schemes_are_rejected() {
        for rejected in [
            "http://example.com/packs/a.zip",       // 明文 http：下载可被中间人换字节
            "ftp://example.com/packs/a.zip",        // 非 https
            "file:///etc/passwd",                   // 本地文件：把远端请求降级成本机读取
            "//example.com/packs/a.zip",            // 协议相对：约束不到 https
        ] {
            let error = archive_ref(rejected).expect_err("非 https 的归档地址必须被拒");
            assert_eq!(error.status, 400, "地址不合法属于 400：{}", error.message);
        }
    }

    #[test]
    fn private_and_reserved_archive_hosts_are_rejected() {
        for rejected in [
            "https://127.0.0.1/packs/a.zip",
            "https://localhost/packs/a.zip",
            "https://10.0.0.5/packs/a.zip",
            "https://192.168.1.10/packs/a.zip",
            "https://169.254.169.254/latest/meta-data/a.zip",
            "https://[::1]/packs/a.zip",
            "https://user:pass@example.com/packs/a.zip",
        ] {
            let error = archive_ref(rejected).expect_err("本机 / 私网 / 带凭据的地址必须被拒");
            assert_eq!(error.status, 400, "地址不合法属于 400：{rejected} / {}", error.message);
        }
        // 公网 https 仍要放行 —— 上面那一串拒绝不能宽到把正常地址也挡了。
        assert!(archive_ref("https://registry.example.com/packs/a.zip").is_ok());
    }

    #[test]
    fn local_archive_paths_keep_the_old_boundary() {
        // 相对路径仍按商店目录解析，且仍必须落在里面。
        match archive_ref("packs/example.zip").expect("商店目录内的相对路径应被接受") {
            ArchiveRef::Local(path) => assert!(path.ends_with("packs/example.zip") || path.ends_with("packs\\example.zip")),
            ArchiveRef::Remote(url) => panic!("相对路径不该被当成远端地址：{url}"),
        }
        assert!(archive_ref("").is_err(), "空 archive 必须被拒");
        assert!(archive_ref("../outside.zip").is_err(), "带 .. 的路径必须被拒");
    }

    // ── ⑫ 真 Wasm 包：装进去之后，宿主 INIT 握手必须真的通过 ──────────────
    //
    // ── 这条用例补的是哪个缺口 ───────────────────────────────────
    // 上面的用例只验证「目录解析 / 摘要比对 / 权限对账 / 解包落盘」。它们用的
    // `plugin.wasm` 是 8 字节空模块，所以**装得上、激活必定失败** —— 也就是说
    // 整条商店链路从来没被证明能产出一个「可激活」的插件。
    //
    // 这一条换成仓库里**真正会被发出去的那一份归档**：
    // `platform/plugin-store/packs/example-echo-live-0.1.0.zip`
    // （`platform/plugin-store/build-wasm-plugin.py` 手写的合法 wasm32 模块，
    // 导出 `memory` / `a2a_abi_version` / `a2a_alloc` / `a2a_call`）。
    // 走的是同一个 `install()`，然后用 bootstrap 的同一种装配方式起宿主，
    // 断言 `Host::ensure()` 成功 —— 那是「激活成功」在服务端的唯一判据
    // （`wasm/host.rs` 的 `start_wasm`：INIT 回包必须能反序列化成一家的
    // `ProviderInfo`，且身份与安装清单一致）。
    //
    // 空模块会在这条路径上以「Wasm 导出接口版本不一致」或「Wasm 内存导出缺失」
    // 失败，所以这条用例对「是不是真模块」是有区分力的。

    /// 仓库里真实发布的示例归档（不是测试里现造的字节）。
    const LIVE_WASM_PACK: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../platform/plugin-store/packs/example-echo-live-0.1.0.zip"
    ));

    #[test]
    fn real_wasm_pack_installs_and_passes_host_init_handshake() {
        use std::sync::Arc;
        use std::time::Duration;

        use super::super::{Host, HostOptions};
        use super::super::tests::TestCallbacks;

        // ① 商店目录：登记真摘要，归档就是仓库里那一份字节
        let root = store_dir();
        std::fs::create_dir_all(root.join(ARCHIVES_DIR)).expect("建商店目录");
        let relative = format!("{ARCHIVES_DIR}/example-echo-live-0.1.0.zip");
        std::fs::write(root.join(&relative), LIVE_WASM_PACK).expect("写归档");
        let index = json!({ "plugins": [{
            "id": "example-echo-live",
            "name": "示例 · Echo Live（真模块）",
            "version": "0.1.0",
            "summary": "真 Wasm 模块示例：装进商店后必须能通过 INIT 握手",
            "readme": "# 真模块示例",
            "archive": relative,
            "sha256": sha256(LIVE_WASM_PACK),
            "permissions": [],
        }] });
        std::fs::write(index_path(), serde_json::to_string_pretty(&index).unwrap()).expect("写索引");

        let (db, _db_guard) = crate::server::db::test_temp::TempDb::open("plugin-store-live-wasm");

        crate::test_support::runtime().block_on(async {
            // ② 走商店的安装路径（RegistryOnly = 清单校验 + 解包 + 落盘 + 写注册表，
            //    不触发真实激活的账号库/切换编排 —— 激活握手由 ③ 直接验）
            install("example-echo-live", None, Some(&db), ApplyMode::RegistryOnly)
                .await
                .expect("真 Wasm 包必须能被商店装上");

            // ③ 按 bootstrap 的装配方式起宿主：版本目录是 plugins/<id>/<version>
            let dir = super::super::install::plugins_dir()
                .join("example-echo-live")
                .join("0.1.0");
            assert!(dir.join("plugin.wasm").exists(), "解包后入口必须落在版本目录里：{}", dir.display());
            assert!(
                std::fs::metadata(dir.join("plugin.wasm")).expect("入口必须可读").len() > 8,
                "这一份 entry 是真模块，不是 8 字节空模块"
            );

            let manifest = super::super::install::read_manifest(&dir).expect("读 pack.json");
            let wasm = super::super::wasm::manifest::read(&dir, &manifest)
                .expect("wasm.json 必须可解析")
                .expect("声明了 wasm32 入口就必须拿到 Wasm 选项");

            let options = HostOptions {
                wasm: Some(wasm),
                init_timeout: Duration::from_secs(30),
                ..HostOptions::new(dir.join("plugin.wasm"))
            };
            let host = Arc::new(Host::new(options, Arc::new(TestCallbacks)));

            // ④ INIT 握手：这一步成功 = 安装的插件真的「激活」了
            let providers = host.ensure().await.expect("真 Wasm 包必须通过 INIT 握手");
            assert_eq!(providers.len(), 1, "本包只声明一家 provider");
            assert_eq!(providers[0].id.as_str(), "echo-live", "握手回来的身份必须与安装清单一致");
            assert!(!providers[0].capabilities.chat, "本包不声明对话能力（诚实申报，不假称可对话）");

            // ⑤ 宿主真调用它：`ping` 按协议立刻回 null。
            //    注意 `params.provider`：除 INIT 之外，宿主会核对
            //    `params["provider"] == options.provider`（runtime.rs
            //    「调用不属于当前插件提供商」那道门），所以普通调用都要带 provider。
            let pong = host
                .call_wasm("ping", json!({ "provider": "echo-live" }), Duration::from_secs(10))
                .await
                .expect("已就绪的插件必须能应答 ping");
            assert!(pong.is_null(), "ping 应回 null，实际 {pong}");

            // ⑥ 没实现的方法回一条可读的协议错误，而不是假的成功 ——
            //    这条同时证明 a2a_call 真的读了入参：不同方法名拿到不同回包。
            let unsupported = host
                .call_wasm("chat", json!({ "provider": "echo-live", "model": "echo" }), Duration::from_secs(10))
                .await
                .expect_err("本包没有实现 chat，必须报错而不是返回成功");
            assert!(
                unsupported.message.contains("echo-live"),
                "错误要说清是插件没实现：{}",
                unsupported.message
            );
        });

        // 收尾：不留插件目录，避免影响同目录里的其他用例
        let _ = super::super::install::uninstall("example-echo-live");
    }

    // ── ⑬ 内置兜底：远端拿不到归档时，用编进二进制的那一份 ────────────────
    //
    // 目标网络里 `raw.githubusercontent.com` 被 RST（`curl: (56)`），CDN 对
    // `packs/*.zip` 又会 301 跳回 raw —— 归档这一跳就是「列表能看、包下不下来」。
    // 手机端还没有「把 zip 拷进沙箱」这条顺手路。
    //
    // 这三条锁住 `read_archive` 的三级顺序（远端 → 内置 → 报错）与一条底线：
    // 内置只解决「拿不到」，不解决「信任谁」—— 字节回来仍然要过目录 sha256。
    //
    // 都直接打 `read_archive`：不写归档文件、不碰注册表，所以与同目录其他用例
    // 没有共享状态。

    /// 造一条目录条目（没有落盘副作用）。
    fn catalog_entry(archive: &str, digest: &str) -> CatalogEntry {
        CatalogEntry {
            id: "example-echo-live".to_string(),
            name: "示例 · Echo Live（真模块）".to_string(),
            version: "0.1.0".to_string(),
            summary: "内置兜底用例".to_string(),
            readme: "# 测试".to_string(),
            archive: archive.to_string(),
            sha256: digest.to_string(),
            signature: None,
            permissions: Vec::new(),
            source: CatalogSource::Builtin,
        }
    }

    fn bundled_bytes() -> &'static [u8] {
        super::super::bundled::archive("example-echo-live-0.1.0.zip")
            .expect("内置表里必须有 example-echo-live-0.1.0.zip")
    }

    #[test]
    fn bundled_archive_is_used_when_download_fails() {
        // `.invalid` 是 RFC 2606 保留的、保证解析不到的顶级域：这条必定失败，
        // 且不依赖当前机器能不能连外网。
        let entry = catalog_entry(
            "https://download.invalid/packs/example-echo-live-0.1.0.zip",
            &sha256(bundled_bytes()),
        );
        let bytes = crate::test_support::runtime()
            .block_on(async { read_archive(&entry).await })
            .expect("远端下载失败时应当退到内置副本");
        assert_eq!(bytes, bundled_bytes(), "拿到的必须是内置那一份字节");
        assert_eq!(sha256(&bytes), entry.sha256, "内置副本仍要按目录 sha256 校验通过");
    }

    #[test]
    fn bundled_archive_is_used_when_the_store_copy_is_missing() {
        // 手机沙箱的常态：`{store_dir}/packs/` 里根本没有这个文件。
        let entry = catalog_entry("packs/example-echo-live-0.1.0.zip", &sha256(bundled_bytes()));
        let bytes = crate::test_support::runtime()
            .block_on(async { read_archive(&entry).await })
            .expect("商店目录缺文件时应当退到内置副本");
        assert_eq!(bytes, bundled_bytes());
        assert_eq!(sha256(&bytes), entry.sha256);
    }

    #[test]
    fn bundled_archive_with_wrong_digest_is_rejected() {
        // 目录与二进制不同步：内置副本取得到，但摘要对不上 —— 必须拒。
        let entry = catalog_entry("packs/example-echo-live-0.1.0.zip", &"0".repeat(64));
        let error = crate::test_support::runtime()
            .block_on(async { read_archive(&entry).await })
            .expect_err("内置副本与目录 sha256 不一致必须被拒");
        assert_eq!(error.status, 400, "摘要不一致属于 400");
        assert!(
            error.message.contains("sha256"),
            "错误要指明是摘要不一致：{}",
            error.message
        );
    }

    // ── 定时任务脚本包（`target: task-script`）───────────────────
    //
    // 这一组是「插件真的能用」的硬证据：商店目录里的一条定时任务插件包，
    // 走的是与 wasm 包同一条安装入口（`install` → `install_entry` → 分流），
    // 装完真的进 `task_plugins` 表，然后被 QuickJS 沙箱**真跑一次**并产出预期结果。

    /// 三个「定时任务脚本包」用例共用的临时库。
    ///
    /// `task_plugins::store::install` 是进程级 `OnceLock`：装第二次不会生效，之后
    /// 所有 upsert / get 都落到**第一次**装进去的那份库上。用例并行跑，如果各自开
    /// 一份临时库，跑输的那个会骑在邻居的库上，邻居一结束临时目录就被删掉 —— 所以
    /// 这里只开一份，并把临时目录守卫留在进程里（`TempDb` 的守卫负责删目录）。
    fn task_script_db() -> crate::server::db::Db {
        static DB: std::sync::OnceLock<crate::server::db::Db> = std::sync::OnceLock::new();
        static GUARD: std::sync::OnceLock<crate::server::db::test_temp::TempDb> =
            std::sync::OnceLock::new();
        DB.get_or_init(|| {
            let (db, guard) = crate::server::db::test_temp::TempDb::open("plugin-store-task-scripts");
            let _ = GUARD.set(guard);
            crate::server::core::task_plugins::store::install(Some(db.clone()));
            // 安装占位（`operations::begin` → `task_state::claim`）与 `task_plugins`
            // 一样是进程级 `OnceLock`：两边给同一份库，用例才能既真装包、又看到
            // `/api/plugins/progress` 里那条 `installing → done`。
            crate::server::core::task_state::install(Some(db.clone()));
            db
        })
        .clone()
    }

    /// 共用同一张 `task_plugins` 表的三个用例串行跑：串行化的是写库，不是断言。
    fn task_script_lock() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 把仓库里真实发布的定时任务包种进商店目录，返回指向它的条目。
    ///
    /// 归档落在 `archives/<id>/<version>.zip`：这一段是按 id 分目录的，三个用例
    /// 并行跑也不会互相覆盖（`index.json` 是全进程共用的一份，这里刻意不碰它）。
    fn seed_task_pack_bytes(id: &str, name: &str, version: &str, bytes: &[u8]) -> CatalogEntry {
        let entry = CatalogEntry {
            id: id.to_string(),
            name: name.to_string(),
            version: version.to_string(),
            summary: format!("{name}（仓库里的真包）"),
            readme: format!("# {name}"),
            archive: format!("{ARCHIVES_DIR}/{id}/{version}.zip"),
            sha256: sha256(bytes),
            signature: None,
            permissions: Vec::new(),
            source: CatalogSource::Local,
        };
        let path = store_dir().join(&entry.archive);
        std::fs::create_dir_all(path.parent().expect("归档要有父目录")).expect("建归档目录");
        std::fs::write(&path, bytes).expect("写归档");
        entry
    }

    /// 仓库里真实发布的定时任务插件包（不是测试里现造的字节）。
    const TASK_SCRIPT_PACK: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../platform/plugin-store/packs/key-expiry-watch-1.0.0.zip"
    ));

    /// 一条指向仓库里那份真包的目录条目。
    ///
    /// ── 为什么自己造条目、不走 `find(id)` ──────────────────────
    /// `find` 会先读 `{store_dir}/index.json`，而那个文件是**全进程共用**的一份：
    /// 这个文件里十几个商店用例都在写它。用例默认并行跑，谁先写谁生效 ——
    /// 这条「安装 → 真跑」的用例不该因为邻居写了另一条索引而 404。
    /// 所以这里把目录条目直接造出来（`install` 拿到的就是这种结构），
    /// 只把归档放在 `archives/<id>/` 自己的子目录里 —— 那一段是按 id 分目录的。
    fn task_pack_entry() -> CatalogEntry {
        CatalogEntry {
            id: "key-expiry-watch".to_string(),
            name: "凭据到期巡检".to_string(),
            version: "1.0.0".to_string(),
            summary: "登记凭据到期日，按计划巡检并在临期时提醒".to_string(),
            readme: "# 凭据到期巡检".to_string(),
            archive: format!("{}/key-expiry-watch/1.0.0.zip", ARCHIVES_DIR),
            sha256: sha256(TASK_SCRIPT_PACK),
            signature: None,
            permissions: vec!["发送系统通知".to_string()],
            source: CatalogSource::Local,
        }
    }

    /// 把真包放进商店目录，返回指向它的条目。
    fn seed_task_pack() -> CatalogEntry {
        let entry = task_pack_entry();
        let path = store_dir().join(&entry.archive);
        std::fs::create_dir_all(path.parent().expect("归档要有父目录")).expect("建归档目录");
        std::fs::write(&path, TASK_SCRIPT_PACK).expect("写归档");
        entry
    }

    #[test]
    fn task_script_pack_installs_from_the_store_and_really_runs() {
        use std::collections::BTreeMap;
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;

        use tokio::sync::Notify;

        use crate::server::core::task_plugins::sandbox::{self, SandboxInput};
        use crate::server::core::task_plugins::store as task_store;

        // 远端目录会让这条用例变成「看 CI 能不能连 jsDelivr」：显式关掉。
        // 卸载那一步会走 `find(id)` → `catalog()`，关掉之后它只读本机那一层。
        std::env::set_var(REMOTE_INDEX_ENV, "off");
        let entry = seed_task_pack();

        let _serial = task_script_lock();
        // 三个「安装 → 真跑」用例共用同一个库（理由见 `task_script_db` 的注释）。
        let db = task_script_db();
        let runtime = crate::test_support::runtime();

        // ① 走商店安装路径：目录条目 → 归档摘要 → 解包 → 验包 → 落进 `task_plugins` 表
        let version = runtime
            .block_on(async { install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("定时任务脚本包必须能被商店装上");
        assert_eq!(version, "1.0.0");

        // ② 真的进了 `task_plugins` 表（「定时任务」页读的就是这张表）
        let plugin = task_store::get_plugin("key-expiry-watch")
            .expect("读定时任务插件表")
            .expect("装完必须能在表里查到");
        assert_eq!(plugin.name, "凭据到期巡检");
        assert_eq!(plugin.version, "1.0.0");
        assert_eq!(plugin.fields.len(), 6, "六个表单输入项要跟着包一起解析出来");
        assert_eq!(plugin.actions.len(), 2);
        assert_eq!(plugin.status_fields.len(), 3);
        assert_eq!(plugin.default_cron, "0 9 * * *");
        assert_eq!(plugin.default_timeout, 20);
        assert!(plugin.domains.is_empty(), "这个插件不联网，不该声明任何域名");
        assert!(plugin.declares_notify, "临期提醒要靠系统通知");
        assert!(
            plugin.fields.iter().any(|field| field.secret),
            "密钥值那一项必须是 secret：明文不该进任务存储"
        );
        assert!(plugin.script_body.contains("onSchedule"), "脚本正文必须被解出来");

        // ③ 商店侧认得出「已安装」，否则界面会一直显示未安装、用户只能反复点
        let status = installed_status("key-expiry-watch");
        assert!(status.installed, "装完必须显示已安装");
        assert_eq!(status.version, "1.0.0");
        assert!(!status.verified, "这是未签名包，verified 应为 false");

        // ③b 权限角标：定时任务包没有 `wasm.json`，不该被标成「未核对」
        let (shown_permissions, unverified) =
            permissions_for(&entry, &status, &TaskPlugins::snapshot());
        assert_eq!(shown_permissions, entry.permissions, "已装时按包自己声明的显示");
        assert!(
            !unverified,
            "这类包本来就没有 wasm 清单，读不到不等于核对失败"
        );

        // ④ 加载并真跑：先登记一条（固定基准日，输出才可断言）
        let mut register = BTreeMap::new();
        register.insert("itemName".to_string(), json!("OpenAI 主账号"));
        register.insert("expiresOn".to_string(), json!("2026-12-31"));
        register.insert("warnDays".to_string(), json!(7));
        register.insert("secretValue".to_string(), json!("sk-abcdef1234"));
        register.insert("note".to_string(), json!("张三"));
        register.insert("asOf".to_string(), json!("2026-12-12"));

        let remember = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: plugin.clone(),
                job_id: "job-task-script".into(),
                job_name: "凭据到期巡检".into(),
                trigger: "action".into(),
                action_id: Some("remember".into()),
                form_values: register.clone(),
                initial_storage: BTreeMap::new(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                preview_mode: false,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(remember.success, "「登记 / 更新」必须跑通：{:?}", remember.error);
        assert_eq!(
            remember.message.as_deref(),
            Some("已登记「OpenAI 主账号」，到期 2026-12-31（剩 19 天）"),
            "登记结果要带上算好的剩余天数"
        );
        assert!(remember.storage_dirty, "登记要落进任务存储");
        assert_eq!(
            remember.patch_form.as_ref().and_then(|map| map.get("itemName")),
            Some(&json!("")),
            "登记完要把名称输入框清掉，方便接着录下一条"
        );
        let entries = remember.new_storage.get("entries").expect("登记表要落库").clone();
        assert!(entries.contains("\"last4\":\"1234\""), "只留末四位：{entries}");
        assert!(!entries.contains("sk-abcdef1234"), "明文密钥绝不能落库：{entries}");

        // ⑤ 临期巡检：真的算出剩余天数、发通知、回写状态
        let mut inspect = BTreeMap::new();
        inspect.insert("asOf".to_string(), json!("2026-12-28"));
        let outcome = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: plugin.clone(),
                job_id: "job-task-script".into(),
                job_name: "凭据到期巡检".into(),
                trigger: "manual".into(),
                action_id: None,
                form_values: inspect.clone(),
                initial_storage: remember.new_storage.clone(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                // 试跑模式：宿主把通知记进日志而不真的投递，断言才不依赖 CI 有没有通知渠道
                preview_mode: true,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(outcome.success, "巡检必须跑通：{:?}", outcome.error);
        assert_eq!(outcome.level.as_deref(), Some("warning"), "剩 3 天、提前 7 天提醒，必须报 warning");
        let message = outcome.message.clone().unwrap_or_default();
        assert!(message.contains("基准日 2026-12-28"), "报告要写清基准日：{message}");
        assert!(message.contains("OpenAI 主账号"), "报告要列出登记条目：{message}");
        assert!(message.contains("剩 3 天"), "2026-12-31 距 2026-12-28 是 3 天：{message}");
        assert!(message.contains("即将到期"), "状态列要标出临期：{message}");

        let status_patch = outcome.status_patch.clone().unwrap_or_default();
        assert_eq!(status_patch.get("count").map(String::as_str), Some("1"), "状态：登记条数");
        assert_eq!(status_patch.get("left").map(String::as_str), Some("3"), "状态：剩余天数");
        assert!(
            status_patch.get("nearest").map(String::as_str).unwrap_or_default().contains("2026-12-31"),
            "状态：最近到期要带日期：{status_patch:?}"
        );
        assert!(outcome.output.contains("巡检 2026-12-28"), "运行记录要有可读日志：{}", outcome.output);
        assert!(
            outcome.output.contains("试跑模拟系统通知"),
            "临期必须真的走到通知这一步：{}",
            outcome.output
        );
        let last_check = outcome
            .new_storage
            .get("lastCheck")
            .expect("巡检要回写 lastCheck")
            .clone();
        assert!(last_check.contains("\"notified\":true"), "回写的巡检结果要记下发过通知：{last_check}");

        // ⑥ 用户关掉通知权限：巡检照常成功，只是不发通知
        let mut quiet = plugin.clone();
        quiet.notify_allowed = false;
        let quiet_run = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: quiet,
                job_id: "job-task-script".into(),
                job_name: "凭据到期巡检".into(),
                trigger: "manual".into(),
                action_id: None,
                form_values: inspect.clone(),
                initial_storage: remember.new_storage.clone(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                preview_mode: false,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(quiet_run.success, "通知被关掉不能让整次巡检失败：{:?}", quiet_run.error);
        assert_eq!(
            quiet_run.level.as_deref(),
            Some("warning"),
            "「临期」这个事实不因为没发通知就消失"
        );
        assert!(
            quiet_run.output.contains("跳过发送"),
            "宿主应当记下跳过发送：{}",
            quiet_run.output
        );

        // ⑦ 卸载：商店删得掉（装得上却卸不掉同样是「不能用」）
        runtime
            .block_on(async { remove("key-expiry-watch", Some(&db)).await })
            .expect("商店必须能卸载定时任务插件");
        assert!(
            task_store::get_plugin("key-expiry-watch").expect("读定时任务插件表").is_none(),
            "卸载后 `task_plugins` 里不该还有这一行"
        );
        assert!(!installed_status("key-expiry-watch").installed, "卸载后要显示未安装");
    }

    // ── 「手机商店里每一条插件都真能用」的第二、第三条证据 ────────
    //
    // `text-tools` 与 `usage-digest` 是两条不依赖任何网络 / 账号 / 桌面端的本地插件：
    // 装上之后，把用户会点的那颗按钮（或定时入口）在真沙箱里跑一遍，断言输出就是
    // 预期的那段文本。插件的价值在「点了有结果」，不在「列表里显得已安装」。

    /// 仓库里真实发布的文本工具箱包。
    const TEXT_TOOLS_PACK: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../platform/plugin-store/packs/text-tools-1.0.0.zip"
    ));

    /// 仓库里真实发布的用量日报包。
    const USAGE_DIGEST_PACK: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../platform/plugin-store/packs/usage-digest-1.0.0.zip"
    ));

    #[test]
    fn text_tools_pack_installs_from_the_store_and_really_dedupes() {
        use std::collections::BTreeMap;
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;

        use tokio::sync::Notify;

        use crate::server::core::task_plugins::sandbox::{self, SandboxInput};
        use crate::server::core::task_plugins::store as task_store;

        // 远端目录会让这条用例变成「看 CI 能不能连 jsDelivr」：显式关掉。
        std::env::set_var(REMOTE_INDEX_ENV, "off");
        let _serial = task_script_lock();
        let db = task_script_db();
        let entry = seed_task_pack_bytes("text-tools", "文本工具箱", "1.0.0", TEXT_TOOLS_PACK);

        // ① 走商店安装路径：目录条目 → 归档摘要 → 解包 → 验包 → 落进 `task_plugins` 表
        let runtime = crate::test_support::runtime();
        let version = runtime
            .block_on(async {
                install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await
            })
            .expect("文本工具箱必须能被商店装上");
        assert_eq!(version, "1.0.0");

        // ② 「定时任务」页读的就是这张表
        let plugin = task_store::get_plugin("text-tools")
            .expect("读定时任务插件表")
            .expect("装完必须能在表里查到");
        assert_eq!(plugin.name, "文本工具箱");
        assert_eq!(plugin.actions.len(), 8, "八个按钮要跟着包一起解析出来");
        assert_eq!(plugin.fields.len(), 5, "五个表单输入项");
        assert_eq!(plugin.status_fields.len(), 4, "四个状态指标");
        assert_eq!(plugin.default_cron, "0 8 * * *");
        assert!(plugin.domains.is_empty(), "文本处理不联网，不该声明任何域名");
        assert!(!plugin.declares_notify, "文本处理不需要系统通知权限");
        assert!(plugin.script_body.contains("onSchedule"), "脚本正文必须被解出来");
        assert!(installed_status("text-tools").installed, "装完必须显示已安装");

        // ③ 真跑按钮「去重行」：输入 5 行、3 行不同 → 输出必须就是那 3 行
        let mut form = BTreeMap::new();
        form.insert("text".to_string(), json!("b\na\nb\nc\na"));
        form.insert("sortMode".to_string(), json!("asc"));
        form.insert("ignoreCase".to_string(), json!(true));
        form.insert("maxLines".to_string(), json!(200));

        let dedupe = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: plugin.clone(),
                job_id: "job-text-tools".into(),
                job_name: "文本工具箱".into(),
                trigger: "action".into(),
                action_id: Some("dedupe".into()),
                form_values: form.clone(),
                initial_storage: BTreeMap::new(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                preview_mode: false,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(dedupe.success, "「去重行」必须跑通：{:?}", dedupe.error);
        assert_eq!(dedupe.level.as_deref(), Some("success"));
        let message = dedupe.message.clone().unwrap_or_default();
        assert!(
            message.contains("输入 5 行 → 输出 3 行"),
            "结果要写清进出各多少行：{message}"
        );
        assert!(message.contains("b\na\nc"), "去重结果必须是 b / a / c：{message}");
        let status = dedupe.status_patch.clone().unwrap_or_default();
        assert_eq!(status.get("lines").map(String::as_str), Some("3"), "状态：去重后行数");
        assert_eq!(status.get("lastAction").map(String::as_str), Some("去重"));
        assert!(dedupe.new_storage.contains_key("last"), "结果要留一份给「回看上次结果」");
        assert!(
            dedupe
                .new_storage
                .get("history")
                .map(|history| history.contains("dedupe"))
                .unwrap_or(false),
            "每次处理都要记一条历史：{:?}",
            dedupe.new_storage.get("history")
        );

        // ④ 真跑按钮「排序」：按数字大小，10 必须排在 2 后面（字典序会排错）
        let mut numeric = form.clone();
        numeric.insert("text".to_string(), json!("10\n2\n33\n1"));
        numeric.insert("sortMode".to_string(), json!("numeric"));
        let sorted = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: plugin.clone(),
                job_id: "job-text-tools".into(),
                job_name: "文本工具箱".into(),
                trigger: "action".into(),
                action_id: Some("sort".into()),
                form_values: numeric,
                initial_storage: BTreeMap::new(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                preview_mode: false,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(sorted.success, "「排序」必须跑通：{:?}", sorted.error);
        let sorted_message = sorted.message.clone().unwrap_or_default();
        assert!(
            sorted_message.contains("1\n2\n10\n33"),
            "按数字排序的结果不对：{sorted_message}"
        );

        // ⑤ 卸载：装得上也要卸得掉
        runtime
            .block_on(async { remove("text-tools", Some(&db)).await })
            .expect("商店必须能卸载定时任务插件");
        assert!(
            task_store::get_plugin("text-tools").expect("读定时任务插件表").is_none(),
            "卸载后 `task_plugins` 里不该还有这一行"
        );
        assert!(!installed_status("text-tools").installed, "卸载后要显示未安装");
    }

    #[test]
    fn usage_digest_pack_installs_from_the_store_and_really_writes_the_report() {
        use std::collections::BTreeMap;
        use std::sync::atomic::AtomicBool;
        use std::sync::Arc;

        use tokio::sync::Notify;

        use crate::server::core::task_plugins::sandbox::{self, SandboxInput};
        use crate::server::core::task_plugins::store as task_store;

        std::env::set_var(REMOTE_INDEX_ENV, "off");
        let _serial = task_script_lock();
        let db = task_script_db();
        let entry = seed_task_pack_bytes("usage-digest", "用量日报", "1.0.0", USAGE_DIGEST_PACK);

        let runtime = crate::test_support::runtime();
        let version = runtime
            .block_on(async {
                install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await
            })
            .expect("用量日报必须能被商店装上");
        assert_eq!(version, "1.0.0");

        let plugin = task_store::get_plugin("usage-digest")
            .expect("读定时任务插件表")
            .expect("装完必须能在表里查到");
        assert_eq!(plugin.name, "用量日报");
        assert_eq!(plugin.fields.len(), 10, "十个表单输入项");
        assert_eq!(plugin.actions.len(), 3, "保存 / 记一笔 / 开新周期");
        assert_eq!(plugin.status_fields.len(), 5, "额度 / 已用 / 剩余 / 日均 / 还能撑");
        assert_eq!(plugin.default_cron, "0 9 * * *");
        assert!(plugin.domains.is_empty(), "纯本地账本不联网");
        assert!(plugin.declares_notify, "临超支提醒要靠系统通知");
        assert!(installed_status("usage-digest").installed, "装完必须显示已安装");

        // ③ 登记一次用量（固定基准日，输出才可断言）
        let mut form = BTreeMap::new();
        form.insert("planName".to_string(), json!("主账号"));
        form.insert("quota".to_string(), json!(1000000));
        form.insert("unit".to_string(), json!("次"));
        form.insert("used".to_string(), json!(250000));
        form.insert("periodDays".to_string(), json!(30));
        form.insert("startOn".to_string(), json!("2026-12-01"));
        form.insert("warnPercent".to_string(), json!(80));
        form.insert("asOf".to_string(), json!("2026-12-12"));

        let record = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: plugin.clone(),
                job_id: "job-usage-digest".into(),
                job_name: "用量日报".into(),
                trigger: "action".into(),
                action_id: Some("record".into()),
                form_values: form.clone(),
                initial_storage: BTreeMap::new(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                preview_mode: false,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(record.success, "「保存当前用量」必须跑通：{:?}", record.error);
        assert_eq!(record.level.as_deref(), Some("success"), "25% 远没到 80% 阈值");
        let message = record.message.clone().unwrap_or_default();
        assert!(
            message.contains("已用 250,000 次（25.0%）"),
            "日报要写清已用占比：{message}"
        );
        assert!(message.contains("剩余 750,000 次"), "日报要算剩余：{message}");
        assert!(message.contains("36 天"), "按当前速度还能撑 36 天：{message}");
        let status = record.status_patch.clone().unwrap_or_default();
        assert_eq!(status.get("quota").map(String::as_str), Some("1,000,000"));
        assert_eq!(status.get("used").map(String::as_str), Some("250,000"));
        assert_eq!(status.get("left").map(String::as_str), Some("750,000"));
        assert_eq!(status.get("daily").map(String::as_str), Some("20,833.3"));
        assert_eq!(status.get("days").map(String::as_str), Some("36"));
        let cycle = record.new_storage.get("cycle").expect("档案要落库").clone();
        assert!(cycle.contains("\"used\":250000"), "档案里要有已用量：{cycle}");

        // ④ 用量冲到 90%：等级必须升到 warning
        let mut hot = form.clone();
        hot.insert("used".to_string(), json!(900000));
        hot.insert("asOf".to_string(), json!("2026-12-28"));
        let warning = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: plugin.clone(),
                job_id: "job-usage-digest".into(),
                job_name: "用量日报".into(),
                trigger: "action".into(),
                action_id: Some("record".into()),
                form_values: hot,
                initial_storage: record.new_storage.clone(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                preview_mode: false,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(warning.success, "刷新用量必须跑通：{:?}", warning.error);
        assert_eq!(warning.level.as_deref(), Some("warning"), "90% 已过 80% 阈值");
        assert!(
            warning.message.clone().unwrap_or_default().contains("（90.0%）"),
            "日报要写清 90%：{:?}",
            warning.message
        );

        // ⑤ 定时入口：试跑模式，通知只进日志（不依赖 CI 有没有通知渠道）
        let mut schedule_form = BTreeMap::new();
        schedule_form.insert("asOf".to_string(), json!("2026-12-28"));
        let scheduled = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: plugin.clone(),
                job_id: "job-usage-digest".into(),
                job_name: "用量日报".into(),
                trigger: "manual".into(),
                action_id: None,
                form_values: schedule_form.clone(),
                initial_storage: warning.new_storage.clone(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                preview_mode: true,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(scheduled.success, "定时日报必须跑通：{:?}", scheduled.error);
        assert_eq!(scheduled.level.as_deref(), Some("warning"));
        let digest = scheduled.message.clone().unwrap_or_default();
        assert!(digest.contains("用量日报 · 2026-12-28"), "标题要带基准日：{digest}");
        assert!(digest.contains("主账号"), "标题要带套餐名：{digest}");
        assert!(digest.contains("剩 2 天"), "12-01 起 30 天，12-28 还剩 2 天：{digest}");
        assert!(digest.contains("已通过系统通知渠道推送这条日报"), "试跑也要如实报告通知结果：{digest}");
        assert!(
            scheduled.output.contains("试跑模拟系统通知"),
            "临超支必须真的走到通知这一步：{}",
            scheduled.output
        );
        let schedule_status = scheduled.status_patch.clone().unwrap_or_default();
        assert_eq!(schedule_status.get("left").map(String::as_str), Some("100,000"));
        assert_eq!(schedule_status.get("days").map(String::as_str), Some("3"));

        // ⑥ 用户关掉通知权限：日报照常生成，但必须把「没推送」的原因说出来
        let mut quiet = plugin.clone();
        quiet.notify_allowed = false;
        let quiet_run = runtime.block_on(async {
            sandbox::execute(SandboxInput {
                plugin: quiet,
                job_id: "job-usage-digest".into(),
                job_name: "用量日报".into(),
                trigger: "manual".into(),
                action_id: None,
                form_values: schedule_form,
                initial_storage: warning.new_storage.clone(),
                proxy_id: String::new(),
                timeout_seconds: 20,
                preview_mode: false,
                abort: Arc::new(AtomicBool::new(false)),
                abort_notify: Arc::new(Notify::new()),
            })
            .await
        });
        assert!(quiet_run.success, "关掉通知不能让日报失败：{:?}", quiet_run.error);
        assert_eq!(quiet_run.level.as_deref(), Some("warning"), "「已用 90%」这个事实不因为没发通知就消失");
        assert!(
            quiet_run
                .message
                .clone()
                .unwrap_or_default()
                .contains("通知权限被关掉了"),
            "没推送的原因必须显示给用户：{:?}",
            quiet_run.message
        );

        // ⑦ 卸载
        runtime
            .block_on(async { remove("usage-digest", Some(&db)).await })
            .expect("商店必须能卸载定时任务插件");
        assert!(
            task_store::get_plugin("usage-digest").expect("读定时任务插件表").is_none(),
            "卸载后 `task_plugins` 里不该还有这一行"
        );
    }

    // ── ⑨ 列表与详情必须同口径（真机：装了「用量日报」，列表还画「可安装」）
    //
    // ── 为什么直接调 `item_json` / `detail_body` 而不是 `catalog_json` ──────
    // 这两个函数就是两个接口的 payload 正文（`catalog_json` 逐条 map `item_json`，
    // `detail_json` 只多一步 `find`）。而 `find` 读的是**全进程共用**的
    // `{store_dir}/index.json`，同一个测试进程里还有一批用例在重写它 —— 在这里
    // 绕一趟目录文件，只会把「列表口径」这个断言绑到别的用例的写盘时序上。

    /// 列表条目 / 详情 payload 的「已装」三元组。
    fn installed_triplet(body: &Value) -> (bool, String, bool) {
        (
            body["installed"].as_bool().expect("installed 必须是布尔"),
            body["installedVersion"]
                .as_str()
                .expect("installedVersion 必须是字符串")
                .to_string(),
            body["verified"].as_bool().expect("verified 必须是布尔"),
        )
    }

    #[test]
    fn catalog_list_marks_an_installed_task_script_pack() {
        std::env::set_var(REMOTE_INDEX_ENV, "off");
        let _serial = task_script_lock();
        let db = task_script_db();
        let entry = seed_task_pack_bytes("usage-digest", "用量日报", "1.0.0", USAGE_DIGEST_PACK);

        let runtime = crate::test_support::runtime();
        runtime
            .block_on(async {
                install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await
            })
            .expect("用量日报必须能被商店装上");

        // 真机现象：详情说「已安装 1.0.0」，列表那条却画「可安装」。
        // 列表条目的构造就是 `item_json`，这里拿目录条目 + 真实的注册表 /
        // 真实的 `task_plugins` 表把这条 JSON 造出来断言。
        let packs = super::super::list_packs();
        let item = item_json(&entry, &packs, &TaskPlugins::snapshot(), &RollbackPoints::default());
        assert_eq!(item["id"], json!("usage-digest"));
        assert_eq!(
            item["installed"],
            json!(true),
            "定时脚本包装好之后列表条目必须显示已安装：{item}"
        );
        assert_eq!(item["installedVersion"], json!("1.0.0"), "列表要报出已装版本：{item}");
        assert_eq!(
            item["updateAvailable"],
            json!(false),
            "目录版本与已装版本相同，没有更新：{item}"
        );
        // 权限角标：这类包没有 `wasm.json`，按目录声明显示，且不算「核对失败」
        assert_eq!(
            item["permissions"],
            json!(entry.permissions),
            "定时脚本包的权限按目录声明显示：{item}"
        );
        assert_eq!(
            item["permissionsUnverified"],
            json!(false),
            "没有 wasm 清单不等于核对失败：{item}"
        );

        runtime
            .block_on(async { remove("usage-digest", Some(&db)).await })
            .expect("收尾：商店必须能卸载定时脚本包");
    }

    #[test]
    fn catalog_list_and_detail_agree_on_installed_state() {
        std::env::set_var(REMOTE_INDEX_ENV, "off");
        let _serial = task_script_lock();
        let db = task_script_db();
        let entry =
            seed_task_pack_bytes("key-expiry-watch", "凭据到期巡检", "1.0.0", TASK_SCRIPT_PACK);

        let runtime = crate::test_support::runtime();
        runtime
            .block_on(async {
                install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await
            })
            .expect("凭据到期巡检必须能被商店装上");

        let packs = super::super::list_packs();
        let tasks = TaskPlugins::snapshot();
        let list = item_json(&entry, &packs, &tasks, &RollbackPoints::default());
        let detail = detail_body(&entry, &packs, &tasks, &RollbackPoints::default());
        assert_eq!(
            installed_triplet(&list),
            installed_triplet(&detail),
            "同一个 id，列表与详情的已装状态必须一致：list={list} detail={detail}"
        );
        assert_eq!(
            installed_triplet(&detail),
            (true, "1.0.0".to_string(), false),
            "详情要报出已装 1.0.0：{detail}"
        );
        // 两个接口对「有没有更新」「权限能不能核对」也必须同口径
        assert_eq!(list["updateAvailable"], detail["updateAvailable"], "更新判定要一致");
        assert_eq!(list["permissions"], detail["permissions"], "权限列表要一致");
        assert_eq!(
            list["permissionsUnverified"], detail["permissionsUnverified"],
            "权限是否核对出来的结论要一致"
        );

        runtime
            .block_on(async { remove("key-expiry-watch", Some(&db)).await })
            .expect("收尾：商店必须能卸载定时脚本包");
    }

    #[test]
    fn catalog_list_drops_the_badge_after_uninstalling_a_task_script_pack() {
        std::env::set_var(REMOTE_INDEX_ENV, "off");
        let _serial = task_script_lock();
        let db = task_script_db();
        let entry = seed_task_pack_bytes("usage-digest", "用量日报", "1.0.0", USAGE_DIGEST_PACK);

        let runtime = crate::test_support::runtime();
        runtime
            .block_on(async {
                install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await
            })
            .expect("用量日报必须能被商店装上");

        let before = item_json(&entry, &super::super::list_packs(), &TaskPlugins::snapshot(), &RollbackPoints::default());
        assert_eq!(
            installed_triplet(&before),
            (true, "1.0.0".to_string(), false),
            "装完先确认列表在装上：{before}"
        );

        runtime
            .block_on(async { remove("usage-digest", Some(&db)).await })
            .expect("商店必须能卸载定时脚本包");

        let packs = super::super::list_packs();
        let after = item_json(&entry, &packs, &TaskPlugins::snapshot(), &RollbackPoints::default());
        assert_eq!(
            installed_triplet(&after),
            (false, String::new(), false),
            "卸载后列表必须回到未安装：{after}"
        );
        // 详情同口径：卸载后也不能还挂着「已安装 1.0.0」
        let detail = detail_body(&entry, &packs, &TaskPlugins::snapshot(), &RollbackPoints::default());
        assert_eq!(
            installed_triplet(&detail),
            installed_triplet(&after),
            "卸载后列表与详情都要说未安装：list={after} detail={detail}"
        );
    }

    // ── ⑩ 回滚点 → `canRollback`（D9：没有回滚点时按钮不该亮着撞 409）

    #[test]
    fn can_rollback_follows_the_install_record() {
        let (db, _guard) = crate::server::db::test_temp::TempDb::open("plugin-store-rollback-flag");
        // 没有安装记录 = 没有回滚点（未装过 / 刚卸载）
        assert!(!RollbackPoints::one(Some(&db), "demo").has("demo"), "没有记录就没有回滚点");
        // 首装：`previous_version` 为空 → 仍然没有回滚点
        save_record(
            Some(&db),
            &InstallRecord {
                id: "demo".into(),
                version: "1.0.0".into(),
                source: "remote".into(),
                ..Default::default()
            },
        );
        assert!(
            !RollbackPoints::one(Some(&db), "demo").has("demo"),
            "首装没有上一版，不能点亮回滚"
        );
        // 从 0.9.0 更新上来 → 有回滚点
        save_record(
            Some(&db),
            &InstallRecord {
                id: "demo".into(),
                version: "1.0.0".into(),
                previous_version: "0.9.0".into(),
                source: "remote".into(),
                ..Default::default()
            },
        );
        assert!(RollbackPoints::one(Some(&db), "demo").has("demo"), "有回滚点必须认出来");
        assert!(
            RollbackPoints::snapshot(Some(&db)).has("demo"),
            "目录列表用的全表快照要与详情同口径"
        );
        // 库不可用 → 解不出回滚点（不能凭空说有）
        assert!(!RollbackPoints::one(None, "demo").has("demo"), "库不可用时不能假装有回滚点");

        // 接口字段：未安装的条目一律 `canRollback=false`（列表与详情同一判据）
        let entry = CatalogEntry {
            id: "demo".into(),
            name: "demo".into(),
            version: "1.0.0".into(),
            summary: String::new(),
            readme: String::new(),
            archive: "archives/demo/1.0.0.zip".into(),
            sha256: "0".repeat(64),
            signature: None,
            permissions: Vec::new(),
            source: CatalogSource::Local,
        };
        let body = detail_body(
            &entry,
            &[],
            &TaskPlugins(Vec::new()),
            &RollbackPoints::one(Some(&db), "demo"),
        );
        assert_eq!(body["installed"], json!(false), "这条 fabricate 的条目没有装过：{body}");
        assert_eq!(
            body["canRollback"],
            json!(false),
            "未安装的条目不能点亮回滚：{body}"
        );
    }

    /// 进度快照里某个 id 的那条 operation；没有就把整份快照打出来。
    fn operation_json(id: &str) -> Value {
        let snapshot = super::super::operations::snapshot();
        snapshot["operations"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["id"] == id))
            .cloned()
            .unwrap_or_else(|| panic!("进度里应当有 {id} 这条操作：{snapshot}"))
    }

    // ── D1：在途安装期间卸载 ────────────────────────────────────

    /// 安装还没提交时点卸载，以前会「回 200 却什么都不删」，等安装跑完又落成
    /// 「已安装」—— 两个请求都成功，用户的意图被静默丢掉。这里钉住三件事：
    /// 在途时卸载是 409、被拒的那次不能删表 / 记录 / 归档、放开占位后卸载真生效。
    #[test]
    fn uninstalling_during_an_install_is_rejected() {
        std::env::set_var(REMOTE_INDEX_ENV, "off");
        let _serial = task_script_lock();
        let db = task_script_db();
        let id = "key-expiry-watch";
        let entry = seed_task_pack_bytes(id, "凭据到期巡检", "1.0.0", TASK_SCRIPT_PACK);
        let runtime = crate::test_support::runtime();

        runtime
            .block_on(async { install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("先真装一次：卸载判据要对着一个装上的包");
        let recorded = record(Some(&db), id).expect("装完要有安装记录");
        assert!(archives_dir(id).exists(), "装完要有归档缓存");

        // 「后台还在装」：占位与真实安装走同一条判据（`operations::begin`）。
        let lease = super::super::operations::begin(id, "install", "1.0.0").expect("占位应当成功");
        let refused = runtime
            .block_on(async { remove(id, Some(&db)).await })
            .expect_err("在途安装期间卸载必须被拒");
        assert_eq!(refused.status, 409, "在途操作属于冲突（不是静默 200，也不是 404）");
        assert!(
            refused.message.contains("正在安装或更新"),
            "错误要写清什么时候能再点：{}",
            refused.message
        );
        assert!(task_plugin(id).is_some(), "被拒的卸载不能删掉已装的定时任务插件");
        assert_eq!(
            record(Some(&db), id).map(|item| item.version),
            Some(recorded.version),
            "被拒的卸载不能删安装记录（否则回滚点没了、插件还在）"
        );
        assert!(archives_dir(id).exists(), "被拒的卸载不能清归档缓存");

        lease.finish(Ok(&Value::Null));
        runtime
            .block_on(async { remove(id, Some(&db)).await })
            .expect("占位释放后卸载必须真生效，而不是把静默空操作换成 409");
        assert!(task_plugin(id).is_none(), "卸载后 `task_plugins` 里那一行必须没了");
        assert!(record(Some(&db), id).is_none(), "卸载后安装记录必须清掉");
        assert!(!archives_dir(id).exists(), "卸载后归档缓存必须清掉");
    }

    // ── D3：定时任务脚本包的安装也 claim / 也报进度 ──────────────

    /// 这类包不进宿主，以前既不 claim 也不生成 operation：并发上传同一个包是
    /// 「谁最后写完谁赢」，`/api/plugins/progress` 里完全看不到这次安装。
    #[test]
    fn task_script_install_claims_and_reports_an_operation() {
        std::env::set_var(REMOTE_INDEX_ENV, "off");
        let _serial = task_script_lock();
        let db = task_script_db();
        let id = "usage-digest";
        let entry = seed_task_pack_bytes(id, "用量日报", "1.0.0", USAGE_DIGEST_PACK);
        let runtime = crate::test_support::runtime();

        // ① 占位期间：进度里是 installing，第二次安装被挡（不再并排 upsert）。
        let lease = super::super::operations::begin(id, "install", "1.0.0").expect("占位应当成功");
        let during = operation_json(id);
        assert_eq!(during["stage"], json!("installing"), "进度要能看到 installing：{during}");
        assert_eq!(during["active"], json!(true), "占位期间 active 必须是 true：{during}");
        assert_eq!(during["version"], json!("1.0.0"), "进度要报出这次装的版本：{during}");

        let refused = runtime
            .block_on(async { install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await })
            .expect_err("同一个包在途安装期间，第二次安装必须被拒");
        assert_eq!(refused.status, 409, "并发安装属于冲突：{}", refused.message);
        lease.finish(Ok(&Value::Null));

        // ② 放行后：真装上，进度里落成 done（active=false）。
        runtime
            .block_on(async { install_entry(&entry, String::new(), Some(&db), ApplyMode::RegistryOnly).await })
            .expect("占位释放后必须能装上");
        let after = operation_json(id);
        assert_eq!(after["stage"], json!("done"), "装完要标 done：{after}");
        assert_eq!(after["active"], json!(false), "装完 active 必须是 false：{after}");
        assert_eq!(after["done"], json!(true), "装完 done 必须是 true：{after}");
        assert_eq!(after["action"], json!("install"), "动作要记成 install：{after}");

        runtime
            .block_on(async { remove(id, Some(&db)).await })
            .expect("收尾：装完的定时任务包要能卸掉");
    }
}
