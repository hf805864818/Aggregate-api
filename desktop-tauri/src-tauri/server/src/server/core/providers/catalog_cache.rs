//! 远程模型清单的持久化缓存：进程重启后不再退回静态兜底清单。
//!
//! ── 解决什么问题 ────────────────────────────────────────────
//! 各家的远程清单此前只活在内存里（每家一个 `OnceLock<RwLock<…>>`）：进程一
//! 重启就清零，读取逻辑回落到代码里写死的静态兜底清单。启动那次刷新若失败
//! （网络 / 无可用账号 / 上游报错），目录就停在兜底清单上 —— 上一次拉到的
//! 新清单整个丢失：上游新增的模型在管理页与 `/v1/models` 里一起消失，
//! 上游已下架的模型又回来被广告出去（客户端选中它必然失败）。
//!
//! 本模块把「远程刷新成功落地的那份清单」写进统一库的 `kv` 表，各家的目录
//! 句柄在**首次初始化时**读回它 —— 于是重启后的起点是上次的远程清单。
//!
//! ── 缓存不带有效期（有意，不要顺手加）───────────────────────
//! 只要成功拉到过一次，这份清单就一直保留到下一次刷新成功覆盖它。理由：
//! 本模块存在的全部意义是「宁可给一份旧清单，也不要退回静态兜底」——
//! 加一个有效期等于到点后主动退回兜底，与目的相反。时效性由刷新链路负责
//! （各家的 TTL + 定时任务 + 客户端拉 `/v1/models` 时的被动刷新），
//! 缓存只负责「别丢」。`fetchedAt` 仍然存下来，界面与日志据此说明
//! 「这份清单是什么时候拉到的」。
//!
//! ── 为什么十份清单挤在一个键里 ──────────────────────────────
//! `kv` 的固定键必须登记进 `db::schema::RESERVED_KV_KEYS`（配置写入靠它排除
//! 「不归我管」的键，见那里的「两类键名绝不能相撞」）。一家一个键要登记十项，
//! 撞名核对面随之扩大；整份存一个对象只加一项，键名也不会随 provider 增减而
//! 变。写入是「读改写整份」，但整段在一把锁内完成（`Db::with`），不会丢别家
//! 的更新 —— 刷新本身也是低频动作（各家 TTL 5 分钟起）。
//!
//! 读取按各家的初始化时机走（各家目录句柄首次被访问时读自己那一份，见各家的
//! `restored_state` / `restored`）：启动时的恢复因此是十次「读同一行、取自己
//! 那个键」—— 每次都要把整行解析一遍。这是有意留着的简单形态：改成「读一次
//! 缓存到内存」就要在每次写入后同步那份内存副本，多一处可能与库不一致的状态。
//! 十次解析发生在启动的一次性路径上，量级是几毫秒。
//!
//! ── 值的形态 ────────────────────────────────────────────────
//! ```json
//! { "workbuddy": { "models": [ … ], "fetchedAt": 1758000000000 } }
//! ```
//! `models` 存的是**各家内存状态的形态**（即落地后的形态），恢复时原样装回。
//! 不在这里做任何字段映射：映射只属于各家的落地函数，两处各写一份迟早分叉，
//! 而分叉的表现是「重启后的清单与刷新后的清单字段不一样」—— 最难查的一类。
//!
//! ── 硬约束：持锁期间不打日志 ────────────────────────────────
//! 与 `config::sql` 同一条：`Db::with` 拿的是全局唯一的连接锁，而
//! `logging::log` / `verbose` 要往同一个库写 `logs` 表 —— `std::sync::Mutex`
//! 不可重入，在闭包里打日志会当场死锁。本模块的日志一律在 `with` 之外打。

use std::sync::OnceLock;

use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};

use crate::server::db::Db;
use crate::server::logging;

/// `kv` 表里的键名（保留键，见 `db::schema::RESERVED_KV_KEYS`）。
pub const KV_KEY: &str = "modelCatalogCache";

// ─── 缓存条目的标识符（`kv` 值里的键，不是 `kv` 的键名）─────────
//
// 集中在这里而不是各家自己拼字符串：写错一个字的后果是「那家的缓存永远存不
// 进去、也读不回来」，而症状只是「重启后又变回内置清单」—— 与「缓存没生效」
// 无法区分，排查要翻数据库。
// 粒度是**一个远程目录一条**：按地区分开的目录（Qoder / AutoClaw / Accio）
// 各自一条，与各家内存状态的粒度一致。

/// WorkBuddy 国内版（`/v3/config`）
pub const SCOPE_WORKBUDDY: &str = "workbuddy";
/// WorkBuddy 国际版（`/v3/config`；另一个站点、另一份清单，见
/// `providers::workbuddy::region`）
pub const SCOPE_WORKBUDDY_INTL: &str = "workbuddyIntl";
/// CatPaw（`/api/agent/maas/model-types`）
pub const SCOPE_CATPAW: &str = "catpaw";
/// AutoClaw 国内版
pub const SCOPE_AUTOCLAW_CN: &str = "autoclawCn";
/// AutoClaw 国际版
pub const SCOPE_AUTOCLAW_INTL: &str = "autoclawIntl";
/// CodeArts（华为云 snap-access；三源合并成一份清单，所以一个 scope）
pub const SCOPE_CODEARTS: &str = "codearts";
/// Loomy（讯飞；`GET {集成网关}/api/v1/models`，OpenAI 格式目录）
pub const SCOPE_LOOMY: &str = "loomy";
/// MonkeyCode 国内版（`GET {站点}/api/v1/users/models`）
pub const SCOPE_MONKEYCODE_CN: &str = "monkeycodeCn";
/// MonkeyCode 国际版（两个站点各一份清单，缓存分开）
pub const SCOPE_MONKEYCODE_INTL: &str = "monkeycodeIntl";
/// Antigravity（`POST {base}/v1internal:fetchAvailableModels`；没有地区参数
/// —— `sandbox`/`daily`/`prod` 是环境不是地区，所以单格，见
/// `providers::antigravity::models` 的模块头）
pub const SCOPE_ANTIGRAVITY: &str = "antigravity";

/// AtomCode（AtomGit / GitCode）的模型目录缓存槽
pub const SCOPE_ATOMCODE: &str = "atomcode";

/// LobsterAI（网易有道「有道龙虾」）的模型目录缓存槽
pub const SCOPE_LOBSTERAI: &str = "lobsterai";

/// 一份清单缓存
pub struct CachedCatalog {
    /// 落地后的清单（各家内存状态的形态）
    pub models: Vec<Value>,
    /// 那次成功刷新的时刻（毫秒）
    pub fetched_at: i64,
}

/// 进程级库句柄（与 `config` / `core::debug_traffic` 同一模式）
static DB: OnceLock<Option<Db>> = OnceLock::new();

/// 装入库句柄。`bootstrap` 里 `Db` 就绪后调用一次；重复调用忽略（`OnceLock`）。
///
/// 收 `Option<Db>` 与 `config::init` / `logging::init_store` 同一形态：库打不开
/// 时也照常调用，缓存整项降级为「不读也不写」，其余功能不受影响。
pub fn install(db: Option<Db>) {
    let _ = DB.set(db);
}

fn db() -> Option<Db> {
    DB.get().and_then(|slot| slot.as_ref()).cloned()
}

/// A2A-PLATFORM S2-A ─────────────────────────────────────────────
///
/// 缓存按**接入档案的代数**分键：`g{generation}:{scope}`。
///
/// 为什么必须这样：一台设备可以有多条接入方式（本机 / 不同网关），而模型目录、
/// 头像、会话缓存都来自「某一条接入方式」。切到另一条之后仍读旧键，用户会看到
/// 上一个网关的模型清单与头像 —— 这就是「切了服务器还显示旧数据」。
/// `profiles::activate` 每次切换都把 `generation` +1，于是旧键自然失效；
/// 旧键不立刻删（只在超过 7 天后清掉）——但**切回去也不会命中**：每次激活
/// 都会把代数推进一代，旧代只用于「切走前的短暂回退」这一种场景，
/// 不承诺「切回同一档案复用旧缓存」。
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn scope_key(db: &Db, scope: &str) -> String {
    let generation = crate::server::core::profiles::generation(db);
    format!("g{generation}:{scope}")
}

/// `g12:workbuddy` → `workbuddy`；不带代前缀的旧键原样返回。
fn strip_generation(key: &str) -> String {
    match key.split_once(':') {
        Some((prefix, scope))
            if prefix.starts_with('g')
                && prefix.len() > 1
                && prefix[1..].chars().all(|c| c.is_ascii_digit()) =>
        {
            scope.to_string()
        }
        _ => key.to_string(),
    }
}

/// 清掉**非当前代**且超过 7 天的条目（当前代永不清理）。
fn prune_other_generations(all: &mut Map<String, Value>, current: &str) {
    const STALE_MS: i64 = 7 * 86_400_000;
    let now = now_ms();
    all.retain(|key, entry| {
        let Some((prefix, _)) = key.split_once(':') else {
            return true;
        };
        if !prefix.starts_with('g') || prefix == current {
            return true;
        }
        let at = entry.get("fetchedAt").and_then(Value::as_i64).unwrap_or(0);
        now.saturating_sub(at) <= STALE_MS
    });
}

/// 读一份缓存。库不可用 / 键不存在 / 值不是合法 JSON / 这一家没有条目 → `None`。
///
/// `None` 的语义是「没有可用的缓存」，调用方据此保持原状（各家回落到静态
/// 兜底清单，与改造前一致）。**不返回 `Err`**：缓存读不到不是需要调用方分支
/// 处理的异常，它只有「有」与「没有」两种结果。
pub fn load(scope: &str) -> Option<CachedCatalog> {
    let db = db()?;
    let all = db.with(read_all).flatten()?;
    // A2A-PLATFORM S2-A：按当前接入档案的代数取键。
    let key = scope_key(&db, scope);
    let entry = all.get(&key)?;
    let models = entry.get("models").and_then(Value::as_array).cloned()?;
    // 空清单不算缓存：它表达的是「这次没拉到东西」，装回去等于把目录清空
    if models.is_empty() {
        return None;
    }
    let fetched_at = entry.get("fetchedAt").and_then(Value::as_i64).unwrap_or(0);
    Some(CachedCatalog { models, fetched_at })
}

/// 写一份缓存（读改写整份，在同一把锁内完成）。
///
/// 失败（库不可用 / 序列化失败）只记一条 verbose 日志、不影响调用方 ——
/// 缓存写不进去的后果是「下次启动可能回落到内置清单」，不该让一次成功的
/// 模型目录刷新因此报错。
pub fn save(scope: &str, models: &[Value], fetched_at: i64) {
    if models.is_empty() {
        return;
    }
    let Some(db) = db() else { return };
    let key = scope_key(&db, scope);
    let generation = key.split_once(':').map(|(p, _)| p.to_string()).unwrap_or_default();
    let written = db
        .with(|conn| {
            let mut all = read_all(conn).unwrap_or_default();
            prune_other_generations(&mut all, &generation);
            all.insert(key.clone(), json!({ "models": models, "fetchedAt": fetched_at }));
            write_all(conn, &all)
        })
        .unwrap_or(false);
    if !written {
        logging::verbose(
            "[Models]",
            &format!("模型清单缓存写入失败（{scope}）：下次启动可能回落到内置清单"),
        );
    }
}

pub fn load_legacy(provider: &str) -> Option<CachedCatalog> {
    super::catalog_legacy::load(provider)
}

pub fn save_migrated(scope: &str, cached: CachedCatalog) -> Option<CachedCatalog> {
    let Some(db) = db() else { return Some(cached) };
    let key = scope_key(&db, scope);
    let (catalog, written) = db.with(|conn| {
        let mut all = read_all(conn).unwrap_or_default();
        if let Some(entry) = all.get(&key) {
            if let Some(models) = entry.get("models").and_then(Value::as_array) {
                if models.iter().any(|model| model.get("id").and_then(Value::as_str)
                    .is_some_and(|id| !id.trim().is_empty()))
                {
                    return (CachedCatalog {
                        models: models.clone(),
                        fetched_at: entry.get("fetchedAt").and_then(Value::as_i64).unwrap_or(0),
                    }, true);
                }
            }
        }
        all.insert(key.clone(), json!({ "models": cached.models, "fetchedAt": cached.fetched_at }));
        let written = write_all(conn, &all);
        (cached, written)
    })?;
    if !written {
        logging::verbose("[Models]", &format!("旧模型清单迁移写入失败（{scope}）：本次仍沿用旧缓存"));
    }
    Some(catalog)
}

/// 库里存在的非空缓存及拉取时刻；不代表该目录已装入当前插件。
pub fn cached_scopes() -> Vec<(String, i64)> {
    let Some(db) = db() else { return Vec::new() };
    let Some(all) = db.with(read_all).flatten() else { return Vec::new() };
    all.iter()
        .filter_map(|(scope, entry)| {
            let models = entry.get("models").and_then(Value::as_array)?;
            if models.is_empty() {
                return None;
            }
            let at = entry.get("fetchedAt").and_then(Value::as_i64).unwrap_or(0);
            Some((strip_generation(scope), at))
        })
        .collect()
}

/// 拉取时刻 → 「多久之前」的粗粒度文案（日志用）。
///
/// 用相对时间而不是绝对时刻：这条日志要回答的是「这份清单旧不旧」，
/// 「3 天前」比「2026-09-22 14:03:11」直接；且不必为日志引入一处时间格式化。
pub fn age_text(fetched_at: i64) -> String {
    if fetched_at <= 0 {
        return "未知".to_string();
    }
    let age = logging::now_ms() - fetched_at;
    if age < 60_000 {
        "刚刚".to_string()
    } else if age < 3_600_000 {
        format!("{} 分钟前", age / 60_000)
    } else if age < 86_400_000 {
        format!("{} 小时前", age / 3_600_000)
    } else {
        format!("{} 天前", age / 86_400_000)
    }
}

/// 读出整份缓存对象（键不存在 / 值坏 → `None`，由调用方按「没有缓存」处理）。
fn read_all(conn: &Connection) -> Option<Map<String, Value>> {
    let text: Option<String> = conn
        .query_row("SELECT value FROM kv WHERE key = ?1", params![KV_KEY], |row| {
            row.get(0)
        })
        .ok();
    serde_json::from_str::<Value>(&text?).ok()?.as_object().cloned()
}

/// 整份写回（单行 UPSERT）。
fn write_all(conn: &Connection, all: &Map<String, Value>) -> bool {
    let Ok(text) = serde_json::to_string(&Value::Object(all.clone())) else {
        return false;
    };
    conn.execute(
        "INSERT INTO kv (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![KV_KEY, text],
    )
    .is_ok()
}

#[cfg(test)]
mod tests {
    //! 按代分键与旧代清理 —— 两处写错都不会报错，只会让用户看见上一个网关的
    //! 模型清单（「切了服务器还显示旧数据」），所以按「键怎么拼」与「谁被清掉」
    //! 各钉一条。
    //!
    //! 不走 `install` / `load` / `save`：`DB` 是进程级 `OnceLock`，测试并行执行
    //! 时装进去的库只可能是第一个到达的用例的临时库，后面的用例会读到别人的数据。
    //! 这里直接测决定行为的三处内部逻辑（`scope_key` / `strip_generation` /
    //! `prune_other_generations`），不依赖进程级状态，也不改生产代码结构。

    use super::{now_ms, prune_other_generations, scope_key, strip_generation, SCOPE_WORKBUDDY};
    use crate::server::core::profiles;
    use crate::server::db::test_temp::TempDb;
    use serde_json::{json, Map, Value};

    #[test]
    fn cache_is_partitioned_by_profile_generation() {
        // 缓存键带当前接入档案的代数：切一次档案就换一代，旧键自然不再命中。
        let (db, _guard) = TempDb::open("catalog-cache-generation");
        let first =
            profiles::create(&db, profiles::KIND_LOCAL, "本机", "", "").expect("建第一条档案");
        let second =
            profiles::create(&db, profiles::KIND_LOCAL, "第二个", "", "").expect("建第二条档案");

        profiles::activate(&db, &first.id).expect("激活第一条档案");
        let first_key = scope_key(&db, SCOPE_WORKBUDDY);
        assert_eq!(first_key, "g2:workbuddy", "激活后缓存键应带当前代");

        profiles::activate(&db, &second.id).expect("切到第二条档案");
        let second_key = scope_key(&db, SCOPE_WORKBUDDY);
        assert_eq!(second_key, "g3:workbuddy", "切一次档案就要换一代");

        assert_ne!(
            first_key, second_key,
            "不同代必须是不同缓存键，否则切换后仍命中旧缓存"
        );
        assert_eq!(strip_generation(&first_key), SCOPE_WORKBUDDY);
        assert_eq!(strip_generation(&second_key), SCOPE_WORKBUDDY);
        assert_eq!(
            strip_generation(SCOPE_WORKBUDDY),
            SCOPE_WORKBUDDY,
            "不带代前缀的旧键应原样返回"
        );
    }

    #[test]
    fn prune_keeps_current_and_drops_stale_old() {
        // 当前代永不清理；非当前代超过 7 天才清 —— 7 天以内留着，切回旧档案时
        // 还有一次短暂回退可用。
        const DAY_MS: i64 = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let mut all: Map<String, Value> = Map::new();
        all.insert("g5:x".to_string(), json!({ "models": [], "fetchedAt": now }));
        all.insert(
            "g4:y".to_string(),
            json!({ "models": [], "fetchedAt": now - 8 * DAY_MS }),
        );
        all.insert("g3:z".to_string(), json!({ "models": [], "fetchedAt": now }));

        prune_other_generations(&mut all, "g5");

        assert!(all.contains_key("g5:x"), "当前代必须保留");
        assert!(!all.contains_key("g4:y"), "旧代超过 7 天应被清掉");
        assert!(
            all.contains_key("g3:z"),
            "旧代 7 天以内要留着，切回旧档案才有短暂回退"
        );
        assert_eq!(all.len(), 2, "只应留下当前代与未过期的旧代");
    }
}
