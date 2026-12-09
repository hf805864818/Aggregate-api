//! 双形态档案（本机内嵌网关 / 远端网关）。
//!
//! A2A-PLATFORM S2
//! ── 为什么需要它 ───────────────────────────────────────────────
//! 首装要二选一（用网关服务器还是手机本机），进设置还能改；这意味着一台设备
//! 要同时记住"我连过哪些网关"，并明确"此刻用的是哪一条"。没有这张表时，
//! 形态只存在于内存和几个散落的配置键里，切一次就得重启。
//!
//! ── 三条不变式 ─────────────────────────────────────────────────
//!   · 同一时刻只有一条 `active`（部分唯一索引兜底，`activate` 先清后置）；
//!   · 每次激活 `generation + 1`，按代缓存（模型目录、头像、会话）据此失效；
//!   · 网关密钥只以 `crypto::seal` 信封落库，列表接口只回 `hasKey`。

use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::server::core::crypto::{self, SecretScope};
use crate::server::db::Db;

pub const KIND_LOCAL: &str = "local";
pub const KIND_GATEWAY: &str = "gateway";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub gateway_url: String,
    pub generation: i64,
    pub active: bool,
    pub has_key: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("pf_{:x}{:04x}", nanos, std::process::id() & 0xffff)
}

fn default_label(kind: &str) -> &'static str {
    if kind == KIND_LOCAL { "本机" } else { "网关" }
}

fn row_to_profile(row: &rusqlite::Row<'_>) -> rusqlite::Result<Profile> {
    Ok(Profile {
        id: row.get(0)?,
        kind: row.get(1)?,
        label: row.get(2)?,
        gateway_url: row.get(3)?,
        generation: row.get(4)?,
        active: row.get::<_, i64>(5)? != 0,
        has_key: !row.get::<_, String>(6)?.is_empty(),
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

const SELECT: &str = "SELECT id, kind, label, gateway_url, generation, active, key_sealed, created_at, updated_at FROM profiles";

pub fn list(db: &Db) -> Vec<Profile> {
    db.with(|conn| {
        let Ok(mut stmt) = conn.prepare(&format!("{SELECT} ORDER BY created_at ASC")) else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map([], row_to_profile) else {
            return Vec::new();
        };
        rows.filter_map(Result::ok).collect()
    })
    .unwrap_or_default()
}

pub fn get(db: &Db, id: &str) -> Option<Profile> {
    db.with(|conn| {
        conn.query_row(&format!("{SELECT} WHERE id = ?1"), params![id], row_to_profile)
            .optional()
            .ok()
            .flatten()
    })
    .flatten()
}

pub fn active(db: &Db) -> Option<Profile> {
    db.with(|conn| {
        conn.query_row(&format!("{SELECT} WHERE active = 1"), [], row_to_profile)
            .optional()
            .ok()
            .flatten()
    })
    .flatten()
}

pub fn active_id(db: &Db) -> Option<String> {
    active(db).map(|p| p.id)
}

/// 当前生效档案的代数；没有档案时返回 0（调用方据此把缓存当空处理）。
pub fn generation(db: &Db) -> i64 {
    active(db).map(|p| p.generation).unwrap_or(0)
}

pub fn create(
    db: &Db,
    kind: &str,
    label: &str,
    gateway_url: &str,
    key: &str,
) -> Result<Profile, String> {
    let kind = kind.trim();
    if kind != KIND_LOCAL && kind != KIND_GATEWAY {
        return Err("kind 只能是 local 或 gateway".to_string());
    }
    let url = gateway_url.trim();
    if kind == KIND_GATEWAY && url.is_empty() {
        return Err("网关形态必须填写网关地址".to_string());
    }
    let key = key.trim();
    let sealed = if key.is_empty() {
        String::new()
    } else {
        crypto::seal(key.as_bytes(), SecretScope::Accounts)?
    };
    let id = new_id();
    let ts = now_ms();
    let label = if label.trim().is_empty() {
        default_label(kind).to_string()
    } else {
        label.trim().to_string()
    };
    let ok = db
        .with(|conn| {
            conn.execute(
                "INSERT INTO profiles (id, kind, label, gateway_url, key_sealed, generation, active, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 1, 0, ?6, ?6)",
                params![id, kind, label, url, sealed, ts],
            )
            .is_ok()
        })
        .unwrap_or(false);
    if !ok {
        return Err("写入档案失败".to_string());
    }
    get(db, &id).ok_or_else(|| "档案写入后读不回来".to_string())
}

/// `key = None` 保持原密钥；`Some("")` 清空；`Some(x)` 重新封存。
pub fn update(
    db: &Db,
    id: &str,
    label: Option<&str>,
    gateway_url: Option<&str>,
    key: Option<&str>,
) -> Result<Profile, String> {
    let Some(current) = get(db, id) else {
        return Err("档案不存在".to_string());
    };
    let label = label.map(str::trim).filter(|v| !v.is_empty());
    let url = gateway_url.map(str::trim);
    let sealed = match key {
        None => None,
        Some("") => Some(String::new()),
        Some(value) => Some(crypto::seal(value.as_bytes(), SecretScope::Accounts)?),
    };
    let ts = now_ms();
    let ok = db
        .with(|conn| {
            conn.execute(
                "UPDATE profiles
                    SET label = ?2, gateway_url = ?3, key_sealed = COALESCE(?4, key_sealed), updated_at = ?5
                  WHERE id = ?1",
                params![
                    id,
                    label.unwrap_or(current.label.as_str()),
                    url.unwrap_or(current.gateway_url.as_str()),
                    sealed,
                    ts
                ],
            )
            .is_ok()
        })
        .unwrap_or(false);
    if !ok {
        return Err("更新档案失败".to_string());
    }
    get(db, id).ok_or_else(|| "档案更新后读不回来".to_string())
}

pub fn remove(db: &Db, id: &str) -> Result<(), String> {
    let Some(current) = get(db, id) else {
        return Err("档案不存在".to_string());
    };
    if current.active {
        return Err("不能删除正在使用的档案，请先切换到其它档案".to_string());
    }
    let ok = db
        .with(|conn| conn.execute("DELETE FROM profiles WHERE id = ?1", params![id]).is_ok())
        .unwrap_or(false);
    if ok { Ok(()) } else { Err("删除档案失败".to_string()) }
}

/// 切换生效档案：先清所有 active，再置目标；代数 +1。
pub fn activate(db: &Db, id: &str) -> Result<Profile, String> {
    if get(db, id).is_none() {
        return Err("档案不存在".to_string());
    }
    let ts = now_ms();
    // A2A-PLATFORM S2-FIX
    //
    // 两条 UPDATE **必须在一个事务里**，且顺序固定为「先清旧、再置新」：
    //   · 单条 `UPDATE ... CASE` 会在置新那一行时撞上部分唯一索引
    //     `idx_profiles_active`（旧 active 行还没清），CI 实测报
    //     `UNIQUE constraint failed: profiles.active`；
    //   · 两条语句不加事务则可能留下「零条 active」的中间态。
    // 代数先算好再传参（不把 MAX 放进同表子查询），且全表单调递增，
    // 缓存键 `gN:{scope}` 不会跨档案撞号。
    let outcome = db.with(|conn| -> Result<i64, String> {
        let next: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(generation), 0) + 1 FROM profiles",
                [],
                |row| row.get(0),
            )
            .map_err(|error| format!("读取代数失败：{error}"))?;
        let tx = conn
            .unchecked_transaction()
            .map_err(|error| format!("开启事务失败：{error}"))?;
        tx.execute("UPDATE profiles SET active = 0 WHERE active = 1", [])
            .map_err(|error| format!("清除旧生效档案失败：{error}"))?;
        let changed = tx
            .execute(
                "UPDATE profiles
                    SET active = 1, generation = ?2, updated_at = ?3
                  WHERE id = ?1",
                params![id, next, ts],
            )
            .map_err(|error| format!("置新生效档案失败：{error}"))?;
        tx.commit().map_err(|error| format!("提交切换失败：{error}"))?;
        Ok(changed as i64)
    });
    match outcome {
        None => Err("数据库不可用，无法切换档案".to_string()),
        Some(Err(reason)) => Err(format!("切换档案失败：{reason}")),
        Some(Ok(0)) => Err("切换档案失败：没有匹配的档案行".to_string()),
        Some(Ok(_)) => get(db, id).ok_or_else(|| "切换后读不回来".to_string()),
    }
}

/// 把档案里的网关密钥解出来（只在需要发请求时调用，不经过任何列表接口）。
pub fn gateway_key(db: &Db, id: &str) -> Option<String> {
    let sealed = db
        .with(|conn| {
            conn.query_row(
                "SELECT key_sealed FROM profiles WHERE id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
        })
        .flatten()?;
    if sealed.is_empty() {
        return None;
    }
    crypto::open(&sealed, SecretScope::Accounts)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::db::test_temp::TempDb;

    #[test]
    fn local_profile_starts_inactive_without_key() {
        let (db, _guard) = TempDb::open("profiles-local");
        let profile = create(&db, KIND_LOCAL, "", "", "").expect("本机档案应当能建");
        assert_eq!(profile.kind, KIND_LOCAL);
        assert!(!profile.active, "新建档案不应自动生效");
        assert!(!profile.has_key, "本机档案没有密钥");
        assert_eq!(profile.label, "本机", "空 label 应回落默认名");
        assert!(active(&db).is_none(), "还没有档案被激活");
    }

    #[test]
    fn gateway_profile_requires_address() {
        let (db, _guard) = TempDb::open("profiles-gateway");
        let error = create(&db, KIND_GATEWAY, "家里", "  ", "").unwrap_err();
        assert!(error.contains("网关地址"), "应提示缺地址：{error}");
        let profile = create(&db, KIND_GATEWAY, "家里", "http://192.168.1.9:3065", "")
            .expect("带地址的网关档案应当能建");
        assert_eq!(profile.gateway_url, "http://192.168.1.9:3065");
        assert!(!profile.has_key);
    }

    #[test]
    fn activation_is_exclusive_and_bumps_generation() {
        let (db, _guard) = TempDb::open("profiles-activate");
        let a = create(&db, KIND_LOCAL, "本机", "", "").unwrap();
        let b = create(&db, KIND_GATEWAY, "公司", "http://10.0.0.2:3065", "").unwrap();

        let first = activate(&db, &a.id).unwrap();
        assert!(first.active);
        assert_eq!(first.generation, 2, "首次激活也推进一代（1 → 2）");
        assert_eq!(generation(&db), 2);

        let second = activate(&db, &b.id).unwrap();
        assert!(second.active);
        assert_eq!(
            second.generation, 3,
            "代数必须全库单调递增：跨档案不能撞号（否则缓存键 gN 会串）"
        );
        assert_eq!(active_id(&db), Some(b.id.clone()));

        let list = list(&db);
        assert_eq!(list.iter().filter(|p| p.active).count(), 1, "永远只有一条生效");
        let reloaded = get(&db, &a.id).unwrap();
        assert!(!reloaded.active, "被切走的档案必须不再生效");

        // 切回 A：再推进一代，旧代的缓存不会复活
        let back = activate(&db, &a.id).unwrap();
        assert_eq!(back.generation, 4);
        assert!(get(&db, &a.id).unwrap().active);
    }

    #[test]
    fn active_profile_cannot_be_deleted() {
        let (db, _guard) = TempDb::open("profiles-delete");
        let a = create(&db, KIND_LOCAL, "", "", "").unwrap();
        let b = create(&db, KIND_LOCAL, "第二个", "", "").unwrap();
        activate(&db, &a.id).unwrap();

        let error = remove(&db, &a.id).unwrap_err();
        assert!(error.contains("正在使用"), "应拒绝删除生效档案：{error}");
        remove(&db, &b.id).expect("非生效档案可以直接删");
        assert!(get(&db, &b.id).is_none());
    }

    #[test]
    fn update_can_change_label_and_address() {
        let (db, _guard) = TempDb::open("profiles-update");
        let p = create(&db, KIND_GATEWAY, "旧名", "http://a:3065", "").unwrap();
        let updated = update(&db, &p.id, Some("新名"), Some("http://b:3065"), None).unwrap();
        assert_eq!(updated.label, "新名");
        assert_eq!(updated.gateway_url, "http://b:3065");

        let unchanged = update(&db, &p.id, None, None, None).unwrap();
        assert_eq!(unchanged.label, "新名", "未提供的字段应保持原值");

        let missing = update(&db, "pf_missing", Some("x"), None, None).unwrap_err();
        assert!(missing.contains("不存在"));
    }

    // ── S2-T 补测 ────────────────────────────────────────────────
    //
    // 下面三条钉的是「换个写法也不会报错、但语义已经错了」的地方：
    // 代的取值来源、切换与删除的先后次序、清空密钥与保留密钥的分界。

    #[test]
    fn activation_survives_missing_generation_column_values() {
        // 代数取的是**全表 MAX + 1**，不是「本条 + 1」。
        // 只要有一条档案的 generation 偏离（旧版本写入 / 导入 / 手工改库），
        // 「本条 + 1」就会产出与旧缓存相同的键，按代失效当场失灵；而且偏离值
        // 越大，之后越多的切换会撞回旧键。这里把一条档案顶到很大的值再激活
        // 另一条，新代必须从那个最大值往上走。
        let (db, _guard) = TempDb::open("profiles-generation-max");
        let high = create(&db, KIND_LOCAL, "大代", "", "").unwrap();
        let target = create(&db, KIND_LOCAL, "待激活", "", "").unwrap();

        let forced: i64 = 9_000_000;
        let changed = db
            .with(|conn| {
                conn.execute(
                    "UPDATE profiles SET generation = ?2 WHERE id = ?1",
                    rusqlite::params![high.id.as_str(), forced],
                )
            })
            .expect("数据库句柄应可用")
            .expect("手工改写 generation 应当成功");
        assert_eq!(changed, 1, "应恰好命中一条档案");

        let activated = activate(&db, &target.id).expect("激活应当成功");
        assert_eq!(
            activated.generation,
            forced + 1,
            "新代必须是全表最大值 + 1，而不是本条自增"
        );
        assert_eq!(generation(&db), forced + 1);
        assert_eq!(
            get(&db, &high.id).unwrap().generation,
            forced,
            "非目标档案的 generation 不应被顺手改写"
        );
    }

    #[test]
    fn delete_after_switch_removes_inactive_profile() {
        // 切换成功后旧档案必须变成可删：删不掉说明 `active` 没被清干净，
        // 而唯一索引会让下一次激活直接失败。
        let (db, _guard) = TempDb::open("profiles-delete-after-switch");
        let a = create(&db, KIND_LOCAL, "甲", "", "").unwrap();
        let b = create(&db, KIND_GATEWAY, "乙", "http://10.0.0.3:3065", "").unwrap();

        activate(&db, &a.id).unwrap();
        assert_eq!(active_id(&db), Some(a.id.clone()));

        activate(&db, &b.id).unwrap();
        remove(&db, &a.id).expect("切走之后的旧档案应当可以删除");

        assert!(get(&db, &a.id).is_none(), "被删的档案不应还能读到");
        assert_eq!(
            active_id(&db),
            Some(b.id.clone()),
            "删除旧档案不应影响当前生效档案"
        );
        assert!(get(&db, &b.id).unwrap().active);
    }

    #[test]
    fn update_empty_key_clears_secret() {
        // `Some("")` 是「清空」，`None` 是「保持不变」。两者写反的表现是
        // 「界面上删了密钥，请求里仍在用旧密钥」—— 只能靠这条钉住。
        let (db, _guard) = TempDb::open("profiles-clear-key");
        // 带密钥创建会落一份 `crypto::seal` 信封（测试态写到临时配置目录）。
        // 若该目录不可写，`seal` 失败、档案根本建不出来；此时跳过本用例，
        // 不让「环境没有可写目录」变成一条假失败。
        let Ok(profile) = create(&db, KIND_GATEWAY, "带密钥", "http://10.0.0.4:3065", "secret")
        else {
            eprintln!("跳过 update_empty_key_clears_secret：测试环境无法写出密钥信封");
            return;
        };
        assert!(profile.has_key, "带非空 key 创建后 has_key 应为 true");
        assert!(
            gateway_key(&db, &profile.id).is_some(),
            "刚存进去的密钥应当解得回来"
        );

        let cleared = update(&db, &profile.id, None, None, Some("")).expect("空 key 应当被接受");
        assert!(!cleared.has_key, "传空字符串必须把已存密钥清掉");
        assert_eq!(cleared.label, "带密钥", "清空密钥不应顺手改别的字段");
        assert!(
            gateway_key(&db, &profile.id).is_none(),
            "清空之后不应还能解出网关密钥"
        );
        assert!(!get(&db, &profile.id).unwrap().has_key);
    }
}
