//! `{config_dir}/config.json` → `kv` 表的**逐顶层键**。
//!
//! ── 幂等判据：为什么这一项**需要**标记键（与其余六项都不同）──────
//! 其余项的判据都是「目标数据单元在不在」：
//!   - 独占一张表的（`accounts` / `logs` / `requests` / `request_daily` /
//!     `debug_traffic`）判「表空不空」；
//!   - 独占 `kv` 里一个键的（`desktopSettings`）判「那个键在不在」。
//! 本项两条都走不通，原因是**配置项是开放集合**：
//!   - 「表空不空」不行 —— `kv` 是共享表（模块头的幂等原则已论证）；
//!   - 「某个键在不在」不行 —— 没有哪一个键能代表整份配置。用
//!     `apiKeys` 或任何单个键当代表都是错的：那几项完全可能恰好没配过；
//!   - 「`kv` 里有没有非保留键」也不行 —— 运行期写一次配置就会让这类键出现，
//!     而此时迁移可能还没跑（旧文件里其余键还没搬），据此跳过会把用户的旧配置
//!     永久留在文件里（`config::read_raw` 的回落路径会一直生效，看似正常，
//!     但用户改一项就会把没搬过来的那些项永久留在 `.json` 里）。
//! 所以本项**用**一个标记键 `configMigrated`（在 `kv` 里，且登记在
//! `db::schema::RESERVED_KV_KEYS`，因此不会被配置写入当成「已删掉的配置项」
//! 清掉）。
//!
//! 注意：本项**不再**用「旧文件还在不在」判断迁过没有（与其余六项不同）——
//! 成功之后原文件是**故意留在原处**的（回滚要用，见下一节），所以「文件在」
//! 不再等于「还没迁」。库里的标记键是本项唯一的幂等闸门；而界面那个「待迁移」
//! 信号改用 `.migrated` 快照作为**文件侧标记**（见 [`legacy_file`] 的说明）。
//! 两者判的是同一件事的两面：标记键在库里（导入发生过），快照在盘上（那一刻
//! 的凭证已落盘）。
//!
//! ── 为什么这里可以推翻「不用 migratedXxx 标记」那条结论 ──────
//! 框架模块头论证过「不用标记键」，理由是**标记与数据可能不一致**
//! （标记写了但导入只落了一半，于是闸门认为迁过了，缺的那半永远补不上）。
//! 那条理由在本项**不成立**，因为本项把标记与数据放在**同一个事务**里提交
//! （`config::sql::import_conn`）：
//!   - 事务提交 ⇒ 每个配置键 + 标记都在；
//!   - 事务回滚 ⇒ 二者都不在，下次启动干净重试。
//! 「标记写了、数据缺一半」这个中间态在物理上不存在。换言之：T6 反对的是
//! **非原子**的标记，而不是标记本身。这是本项与「判目标数据单元」那些项的
//! 关键区别，也是「情况不同可以有不同结论」的那一处。
//!
//! ── 导入为什么不带删除（与运行期整份写的区别）────────────────
//! 运行期 `save_raw` 是**替换**语义（对应文件形态的整文件覆盖）：新配置里没有
//! 的键要删掉，否则「清空一个配置项」在库形态下不生效。迁移是**导入**语义：
//! 只把旧文件里的键搬进去，绝不删除库里已有的键。带上删除会有一条破坏路径
//! —— 迁移项跑在 `bootstrap` 里，万一将来有人在它之前写过配置，删除就会把
//! 那次写入抹掉。不带删除则最坏是「旧文件里的键被并进来」，那正是迁移该做的。
//! 完整论证见 `config::sql::import_conn`。
//!
//! ── 回滚时原文件必须在（本项为什么是「快照」而不是「改名」）─────
//! 其余六项的旧文件只有本仓读，迁完改名成 `.migrated` 就够了。`config.json`
//! 是**例外**：上游二进制（还没接入统一库的那个版本）**只认这个文件名**，
//! 回滚之后它只会读 `{config_dir}/config.json`。原来的实现是 `fs::rename`
//! ——回滚后启动时文件不存在 ⇒ 上游按「全新安装」走，用空配置正常启动，
//! 账号 / 提供商 / 白名单 / API Key 全部消失，而且**没有任何报错**（它不认为
//! 这里出过错，只是没配置过）。
//!
//! 所以本项改用 [`copy_legacy_file`]：**写一份 `.migrated` 快照，原文件留在
//! 原处**。新版本不读它（标记键在时 `config::read_raw` 只走库，见
//! `config::read_raw` 的分支），旧版本随时能拿它启动。代价是配置目录里多一份
//! 几 KB 的 JSON —— 与「回滚一次丢光配置」相比可以忽略。
//!
//! ── 为什么保留原文件不会导致重复迁移 ────────────────────────
//! 三道闸门，靠的都是**数据自己的事实**，没有一道靠「文件消失」：
//!   1. **标记键**（唯一真闸门）：`import_config` 进来第一件事查
//!      `kv.configMigrated`，在就直接返回 `None`。它与导入在同一事务里落
//!      （`config::sql::import_conn`），所以「标记在」严格等于「这份文件已经
//!      完整导入过」。文件在不在**完全不参与**这个判断 —— 这是本项改用快照
//!      之后仍然重复导入不了的根本原因。
//!   2. **快照 `config.json.migrated`**（文件侧标记 / 界面信号）：`legacy_file`
//!      见到它就返回 `None`，于是 `migrate::pending_items` / `has_pending`
//!      不会把「网关配置」永远列在「待迁移」里（否则升级弹窗永不消失，且
//!      `ServerState::refresh_upgrade_pending` 里那个
//!      `if !pending { auto_sync::spawn_worker }` 会**永远不启动**云同步）。
//!      它同时也是「这一刻的旧配置长什么样」的凭证。
//!   3. **库里的真实配置**：导入是 UPSERT，重复跑只会把同样的值再写一遍，
//!      不会产生第二份（`config::sql::import_conn`）。
//! 第 2 道是这次新加的：没有它，保留原文件会把「文件在 = 没迁」这条沿用给
//! 其余六项的隐含判据在这里变成永久为真。`.migrated` 快照是「迁移已发生」在
//! 文件系统上的**唯一**证据，也正好是回滚要用的那份凭证 —— 一个文件同时承担
//! 「留档」与「栅栏」两件事，不需要再造第三个标记。
//!
//! ── 为什么排在注册表**第一位** ──────────────────────────────
//! 其余项要读配置：`import_logs` / `import_requests` / `import_debug` 用
//! `config::storage_dirs()` 找旧文件的自定义目录，`import_logs` 还用
//! `config::retention_settings()` 决定裁剪天数。配置进库之后，这几项读的
//! `config` 内存快照依赖「配置已经从旧文件读进来」——`config::init` 用
//! 回落读文件的方式解决了迁移**之前**的读取（见 `config::read_raw`），
//! 所以本项的先后**不影响正确性**；排第一只是让「先把配置搬好，再搬依赖配置
//! 的那些数据」这个顺序在读注册表时一眼可见，也让「配置已经在库里」这件事
//! 对后续项与运行期同时成立。
//!
//! ── 失败怎么办 ──────────────────────────────────────────────
//! 读文件失败 / 解析失败（整段不是 JSON 对象）/ 写库失败：记一行 ❌ 控制台日志
//! 并返回 `None`，**不备份旧文件**（`copy_legacy_file` 只在成功之后调），
//! 不阻断启动、不 panic。下次启动重试，而旧文件始终留在原处可供人工核对。
//! 记的是 `console_line` 而不是 `logging::log`：迁移发生在
//! `logging::init_store` 之前（见 `ServerState::bootstrap` 的顺序说明），
//! 那时日志库还没装入，`log()` 的入库那一路会静默丢弃 —— 而迁移失败恰恰是
//! 用户最需要看到的东西（与其余六项同一取舍）。

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::Value;

use super::backup::{copy_legacy_file, snapshot_path};
use super::LegacyOutcome;
use crate::server::config;
use crate::server::logging;

/// 旧配置文件名（`{config_dir}/config.json`）。
///
/// 字面量在本文件里写一次而不是引 `config::FILE_NAME`（那个常量随本次改造已
/// 不存在）：文件名是历史事实，与 `debug.rs` 的 `DEBUG_FILE_NAME` 同一处理。
const CONFIG_FILE_NAME: &str = "config.json";

/// 迁移项的可读名（`LegacyOutcome.label` 与「待迁移项清单」共用同一个字面量）。
pub(super) const LABEL: &str = "网关配置";

/// 盘上的旧配置文件（**只看文件在不在**，不判「迁过没有」）。
///
/// 路径知识只有这一份：[`legacy_file`]（定位器）与 [`import_config`]（导入）
/// 都从它取路径，两边不会对「文件在哪」有第二套说法。它们对**同一份路径**做
/// 不同判断，那处差别是有意的，见 [`legacy_file`] 与 [`import_config`]。
fn source_file(dir: &Path) -> Option<PathBuf> {
    let path = dir.join(CONFIG_FILE_NAME);
    path.is_file().then_some(path)
}

/// 旧文件的位置（**界面「待迁移」清单用**；已迁过时 `None`）。
///
/// ── 这里为什么兼判「快照在不在」（本项唯一与其余六项不同的地方）──────────
/// 其余六项的定位器只判 `is_file()`，因为它们的成功**以「文件消失」为可见
/// 证据**（改名走人）。本项不消失（回滚要用），所以「文件在」不再等于「还没
/// 迁」：若仍按 `is_file()` 判，`migrate::pending_items` 每次启动都会把
/// 「网关配置」重新列成待迁移，`has_pending()` 永远为真 —— 后果不只是弹窗
/// 不消失：`ServerState::refresh_upgrade_pending` 里
/// `if !pending { cloud_sync::auto_sync::spawn_worker(db) }`，云同步的自动同步
/// worker 会**永远不被启动**（一个静默的功能丢失，比弹窗烦人严重得多）。
///
/// 判据用**规范名** `config.json.migrated`（`backup::snapshot_path`），不带碰撞
/// 后缀：带时间戳的那一份是「同一份文件的第二张快照」，它存在与否不影响
/// 「迁过没有」。只有「文件在、且没有快照」才 `Some` —— 那正是「有一份还没搬过
/// 的旧配置」。
///
/// 判据的可靠性：快照与导入的先后是 **导入成功在前、快照在后**
/// （[`import_config`] 里 `import_conn` 提交之后才调拷贝），所以快照在 ⇒ 至少
/// 有一次成功导入发生过。反过来「导入成功但快照没写成」（磁盘满 / 只读目录）
/// 会让这里继续报待迁移 —— 这是有意的保守方向：它把「回滚凭证缺失」摆到
/// 用户面前（再点一次升级会补写快照），而不是悄悄认定已完成。导入侧的闸门
/// 仍是标记键，所以这份保守不会造成重复导入。
pub(super) fn legacy_file(dir: &Path) -> Option<PathBuf> {
    let path = source_file(dir)?;
    if snapshot_path(&path).is_some_and(|snapshot| snapshot.is_file()) {
        return None;
    }
    Some(path)
}

/// 旧配置 `{config_dir}/config.json` → `kv` 表（逐顶层键一行）。
///
/// ── 为什么这里用 [`source_file`] 而不是 [`legacy_file`] ─────────────
/// 两个函数答的是两个不同的问题：[`legacy_file`] 答「界面上还要不要列这一项」
/// （所以它把「已有快照」当成已迁），本函数答「现在能不能导」—— 只看盘上有没有
/// 源文件，**迁过没有由库里的标记键回答**。混用会让一个真实的恢复场景失效：
/// 用户的 `agent2api.db` 丢了（标记随之消失）而 `config.json` 与 `.migrated`
/// 都还在时，若这里也走 `legacy_file`，这一项就永远导不进来了 —— 明明配置文件
/// 就在手边，库里却一直是空的。分开判断之后，只要 `run_legacy_migrations` 被
/// 调到（界面为**别的**待迁移项弹出升级、用户点了「升级」时它会遍历全部项），
/// 配置就会重新入库并重新落标记。
///
/// 顺带说明这条恢复路径能到哪一步：在标记回来之前，`config::read_raw` 仍走
/// 「库里没有配置 ⇒ 回落读旧文件」那一路（`merge_legacy`），所以运行期读到的
/// 一直是保留在盘上的那份配置，不会出现「库空着、配置也没了」。
pub(super) fn import_config(conn: &Connection, dir: &Path) -> Option<LegacyOutcome> {
    let path = source_file(dir)?;
    // 已迁过 → 跳过（判据是**标记键存在**，理由见模块头）。检查在读取旧文件
    // 之前：已经迁过时连文件都不必打开。注意这道闸门**不**依赖「文件消失」，
    // 所以本项保留原文件也不会重复导入。
    match config::sql::marker_present_conn(conn, config::sql::KEY_CONFIG_MIGRATED) {
        Ok(false) => {}
        Ok(true) => return None,
        Err(error) => {
            logging::console_line(
                "[Storage]",
                &format!("❌ 配置迁移失败：读取数据库失败（{error}）"),
            );
            return None;
        }
    }
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) => {
            logging::console_line(
                "[Storage]",
                &format!("❌ 配置迁移失败：无法读取 {}（{error}）", path.display()),
            );
            return None;
        }
    };
    // 只认 JSON **对象**：配置的形态就是一个对象（顶层键就是配置项）。
    // 数组 / 标量 / 坏 JSON 都算「不认识这份内容」，跳过并保留原文件 ——
    // 不强写成空配置（那会让用户的旧文件看似被处理过，实际什么都没搬）。
    let raw = match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => map,
        Ok(_) => {
            logging::console_line(
                "[Storage]",
                &format!("❌ 配置迁移失败：{} 的顶层不是 JSON 对象", path.display()),
            );
            return None;
        }
        Err(error) => {
            logging::console_line(
                "[Storage]",
                &format!("❌ 配置迁移失败：{}（{error}）", path.display()),
            );
            return None;
        }
    };
    // 逐顶层键搬进 `kv`，并在**同一个事务**里落完成标记（原子性论证见模块头）。
    let imported = match config::sql::import_conn(conn, &raw, config::sql::KEY_CONFIG_MIGRATED)
    {
        Ok(count) => count,
        Err(error) => {
            logging::console_line(
                "[Storage]",
                &format!("❌ 配置迁移失败：{}（{error}）", path.display()),
            );
            return None;
        }
    };
    // 导入已提交（标记键随同一事务落库）→ 再落一份 `.migrated` 快照。
    // **用拷贝不用改名**：原文件必须留在原处，上游二进制回滚后只认它
    // （完整理由见模块头「回滚时原文件必须在」）。快照同时是界面上
    // 「本项已迁过」的文件侧标记（见 [`legacy_file`]）。
    let backup = copy_legacy_file(&path);
    Some(LegacyOutcome {
        label: LABEL,
        source: path,
        // 报的是**顶层键数**：一份配置的规模就是「有多少个配置项」，
        // 日志里「导入 12 条」比「导入 1 条」更能说明迁了什么
        // （与 `settings` 项按整份一个键计数的口径相对）。
        imported,
        backup,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::db::schema;

    /// 造一个「已经建好表」的空库（`kv` 表由 `schema::migrate` 建）。
    fn fresh_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        schema::migrate(&conn).unwrap();
        conn
    }

    fn write_config(dir: &Path, text: &str) -> PathBuf {
        let path = dir.join(CONFIG_FILE_NAME);
        std::fs::write(&path, text).unwrap();
        path
    }

    const SAMPLE: &str = r#"{"apiKey":"enc1:abc","modelRules":[{"pattern":"x"}],"providers":["workbuddy"]}"#;

    /// 迁移之后 `config.json` 必须**还在原处**且内容逐字节不变 —— 这是回滚到
    /// 上游旧二进制的唯一依据（旧版只认这个文件名，文件没了就以空配置启动，
    /// 账号 / 提供商 / 白名单静默丢光）。同时 `.migrated` 快照要在。
    #[test]
    fn migrating_keeps_the_original_file_for_rollback_and_writes_a_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_config(dir.path(), SAMPLE);
        let before = std::fs::read(&path).unwrap();
        let conn = fresh_db();

        let outcome = import_config(&conn, dir.path()).expect("文件在、库是新的 ⇒ 必须迁移");
        assert_eq!(outcome.imported, 3, "三个顶层键各一行");

        // ① 原文件还在，内容与迁移前一致（回滚要用的就是它）
        assert!(path.is_file(), "迁移后 config.json 必须保留");
        assert_eq!(std::fs::read(&path).unwrap(), before, "内容必须逐字节不变");

        // ② 快照也在，且与原文一致
        let snapshot = dir.path().join("config.json.migrated");
        assert!(snapshot.is_file(), "必须留下 .migrated 快照");
        assert_eq!(std::fs::read(&snapshot).unwrap(), before);

        // ③ 数据真的进了库（不是只写了快照）
        let value: String = conn
            .query_row("SELECT value FROM kv WHERE key = 'apiKey'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(value, "\"enc1:abc\"");
    }

    /// 保留原文件**不会**让下一次启动重复迁移：闸门是库里的标记键，不是
    /// 「文件消失」。同一连接再跑一次必须直接跳过（`None`）。
    #[test]
    fn keeping_the_file_does_not_trigger_a_second_import() {
        let dir = tempfile::tempdir().unwrap();
        write_config(dir.path(), SAMPLE);
        let conn = fresh_db();

        assert!(import_config(&conn, dir.path()).is_some());
        assert!(
            config::sql::marker_present_conn(&conn, config::sql::KEY_CONFIG_MIGRATED).unwrap(),
            "标记键必须随导入落库"
        );
        // 第二次：文件还在，但标记在 ⇒ 跳过。
        assert!(
            import_config(&conn, dir.path()).is_none(),
            "标记键在时不得重复导入"
        );
    }

    /// 「待迁移」信号必须收敛：迁移完之后定位器返回 `None`，否则
    /// `pending_items` 每次启动都把「网关配置」列进升级弹窗，而
    /// `has_pending()` 恒为真还会让云同步的自动同步 worker 永不启动。
    #[test]
    fn legacy_file_stops_reporting_pending_after_success() {
        let dir = tempfile::tempdir().unwrap();
        write_config(dir.path(), SAMPLE);
        let conn = fresh_db();

        assert!(legacy_file(dir.path()).is_some(), "迁移前必须报待迁移");
        assert!(import_config(&conn, dir.path()).is_some());
        assert!(
            legacy_file(dir.path()).is_none(),
            "有快照 ⇒ 不再报待迁移（文件本身仍留在原处）"
        );
        // 前提复核：文件确实还在（上面那个 None 来自快照判据，不是文件没了）
        assert!(dir.path().join(CONFIG_FILE_NAME).is_file());
    }

    /// 库被重置（标记消失）而配置文件与快照都还在时，导入仍要发生 ——
    /// `import_config` 用的是「文件在不在」，不是「有没有快照」。否则用户删了
    /// `agent2api.db` 之后，明明配置文件就在手边却再也导不进来（运行期虽仍能
    /// 回落读到它，但库一直是空的）。
    #[test]
    fn a_reset_database_can_still_import_the_retained_file() {
        let dir = tempfile::tempdir().unwrap();
        write_config(dir.path(), SAMPLE);
        let conn = fresh_db();
        assert!(import_config(&conn, dir.path()).is_some());

        // 模拟库丢失：换一个全新的空库（标记键自然也不在）
        let conn2 = fresh_db();
        assert!(
            import_config(&conn2, dir.path()).is_some(),
            "库重置后应能从保留的文件重新导入"
        );
        let value: String = conn2
            .query_row("SELECT value FROM kv WHERE key = 'providers'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(value, "[\"workbuddy\"]");
    }
}

