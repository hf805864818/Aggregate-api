use super::*;

fn version(conn: &Connection) -> i64 {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap()
}

fn table_names(conn: &Connection) -> Vec<String> {
    conn.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

#[test]
fn every_supported_schema_version_can_upgrade_without_losing_accounts() {
    for old in 1..=SCHEMA_VERSION {
        let conn = Connection::open_in_memory().unwrap();
        let mut cleaned = 0;
        for version in 1..=old {
            apply_version(&conn, version, &mut cleaned).unwrap();
        }
        conn.pragma_update(None, "user_version", old).unwrap();
        let data = r#"{"id":"kept","accessToken":"secret","future":{"keep":true}}"#;
        conn.execute(
            "INSERT INTO accounts(id,provider,priority,enabled,added_at,data) VALUES ('kept','workbuddy',7,1,0,?1)",
            [data],
        ).unwrap();
        migrate(&conn).unwrap();
        assert_eq!(version(&conn), SCHEMA_VERSION, "from={old}");
        let stored: String = conn
            .query_row("SELECT data FROM accounts WHERE id='kept'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(stored, data, "from={old}");
        let tables = table_names(&conn);
        migrate(&conn).unwrap();
        assert_eq!(table_names(&conn), tables, "二次升级应为空操作：from={old}");
    }
}

#[test]
fn newer_database_is_rejected_before_any_schema_or_data_change() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE future_data(value TEXT); INSERT INTO future_data VALUES ('keep');",
    )
    .unwrap();
    conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
        .unwrap();
    let before = table_names(&conn);
    assert!(migrate(&conn).is_err());
    assert_eq!(version(&conn), SCHEMA_VERSION + 1);
    assert_eq!(table_names(&conn), before);
    assert_eq!(
        conn.query_row("SELECT value FROM future_data", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        "keep"
    );
}

#[test]
fn migration_failure_does_not_advance_the_version_and_can_be_retried() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(V1_SCHEMA).unwrap();
    conn.pragma_update(None, "user_version", 1).unwrap();
    conn.execute_batch("ALTER TABLE requests RENAME TO held_requests;")
        .unwrap();
    assert!(migrate(&conn).is_err());
    assert_eq!(version(&conn), 1);
    assert!(conn.is_autocommit());
    conn.execute_batch("ALTER TABLE held_requests RENAME TO requests;")
        .unwrap();
    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);
}

/// `SCHEMA_VERSION` 必须**恰好**等于「有迁移臂的最大版本号」。
///
/// 这条用例是 P2（`apply_version` 静默漏臂）的常驻警报。它不复制一份版本清单
/// ——清单会自己过期，那正是要防的东西——而是按**真实升级路径**逐版跑一遍：
/// 每跑到一版都要求 `apply_version` 返回 `Ok`。于是：
///   - 谁把 [`SCHEMA_VERSION`] 抬到 52 却没写 `52 => …`，用例在这一版红；
///   - 谁把兜底改回 `Ok(())`，末尾那句「超出版本必须报错」会红。
/// 两半合起来正好是「版本号与最大迁移臂编号相等」这个不变式。
///
/// 为什么逐版跑而不是在 `match` 里数臂：数臂要读源码，而这里要的是**行为**
/// 证据——每一版都真的能落地（也顺带覆盖 v14 那种「有据的空操作」：它有自己
/// 那条臂，返回 `Ok(())`，不走兜底）。
#[test]
fn every_schema_version_up_to_schema_version_has_its_own_arm() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for v in 1..=SCHEMA_VERSION {
        apply_version(&conn, v, &mut cleaned).unwrap_or_else(|error| {
            panic!("v{v} 没有迁移臂（SCHEMA_VERSION = {SCHEMA_VERSION}）：{error}")
        });
    }
    // 高出版本号的必须被拒：这是「`_` 不再静默 Ok」的直接断言。
    // 少了它，一双「抬版本号 + 漏臂」的组合又会回到旧行为（0 DDL + 版本号照推）。
    assert!(
        apply_version(&conn, SCHEMA_VERSION + 1, &mut cleaned).is_err(),
        "SCHEMA_VERSION + 1 必须报错，否则漏臂会被静默吞掉"
    );
}

/// 未知版本号落到 `_` 分支时，必须是 `Err`，且**不写任何东西**。
///
/// 与上一条互补：上一条验「1..=SCHEMA_VERSION 都有臂」，这条验「之外的一律
/// 拒绝」。`migrate` 在事务里调 `apply_version`，错误会让整个版本事务回滚，
/// 于是 `user_version` 不推进、下次启动干净重试（而不是带着错位的库继续跑）。
#[test]
fn unknown_schema_version_is_rejected_instead_of_silently_succeeding() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    let error = apply_version(&conn, SCHEMA_VERSION + 1, &mut cleaned)
        .expect_err("未知版本必须返回 Err");
    // 错误信息要能指认是哪个版本漏了臂（Db::open 会把这句原话带进启动日志）。
    let message = error.to_string();
    let missing = (SCHEMA_VERSION + 1).to_string();
    assert!(
        message.contains(missing.as_str()) && message.contains("迁移臂"),
        "错误信息应指认漏臂的版本号，实际是：{message}"
    );
    // 没有事务包裹时它也一个字节都不动：调用方看到 Err 后库保持原样。
    assert_eq!(version(&conn), 0);
}

/// 造一个 v49 库，并把一段 `apiKeys` JSON 放进 `kv`（v50 / v51 测试的公共前置）。
fn v49_db_with_api_keys(api_keys: &str) -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for old in 1..=49 {
        apply_version(&conn, old, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 49).unwrap();
    conn.execute(
        "INSERT INTO kv(key, value) VALUES ('apiKeys', ?1)",
        [api_keys],
    )
    .unwrap();
    conn
}

/// 读回 `kv.apiKeys` 的 JSON。
fn stored_api_keys(conn: &Connection) -> serde_json::Value {
    let stored: String = conn
        .query_row("SELECT value FROM kv WHERE key = 'apiKeys'", [], |row| {
            row.get(0)
        })
        .unwrap();
    serde_json::from_str(&stored).unwrap()
}

/// v50：老 Key 没有 `role` 键，迁移必须把它们显式写成 `admin`，且保留其余字段。
///
/// 仓库里的 Key 注册表是 `kv.apiKeys` 的 JSON（不是 SQL 表），所以这版迁移是
/// 数据迁移而不是 ALTER TABLE —— 断言直接读回 `kv` 里的 JSON。
///
/// 只跑 v50 这一步（`apply_version(50)`）而不是 `migrate()`：v51 会把其中
/// 「admin 且受限」的条目接着降回 `user`（见下面 `v51_*` 的几条），整链断言
/// 放在 v51 的测试里。`apply_version` 不推进 `user_version`，所以版本号仍是 49。
#[test]
fn v50_backfills_admin_role_for_existing_keys_without_touching_their_fields() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for old in 1..=49 {
        apply_version(&conn, old, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 49).unwrap();
    let original = r#"[
        {"id":"k-old","name":"老 Key","key":"enc1:old","enabled":true,"createdAt":1,
         "allowedProviders":["workbuddy"],"allowedModels":["gpt-4o"]},
        {"id":"k-new","name":"已显式","key":"enc1:new","enabled":false,"createdAt":2,"role":"user"}
    ]"#;
    conn.execute(
        "INSERT INTO kv(key, value) VALUES ('apiKeys', ?1)",
        [original],
    )
    .unwrap();

    apply_version(&conn, 50, &mut cleaned).unwrap();
    assert_eq!(version(&conn), 49, "apply_version 不推进 user_version");

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[0]["role"], "admin", "老 Key 必须迁移为 admin");
    assert_eq!(keys[0]["name"], "老 Key");
    assert_eq!(keys[0]["key"], "enc1:old");
    assert_eq!(keys[0]["allowedProviders"][0], "workbuddy");
    assert_eq!(keys[0]["createdAt"], 1);
    assert_eq!(keys[1]["role"], "user", "已有 role 的条目不被打回 admin");

    // 幂等：再跑一次，值一个字节都不变
    let before = stored.to_string();
    apply_version(&conn, 50, &mut cleaned).unwrap();
    assert_eq!(
        stored_api_keys(&conn).to_string(),
        before,
        "v50 重跑应为空操作"
    );
}

/// v51（R1）：v50 把**受限**的老 Key 也写成了 `admin`，升级后它就能进管理面
/// —— 本测试钉住纠正：带 `allowedModels` 的旧 Key 升级后必须是 `user`。
///
/// 降权只改 `role` 一个字段，其余字段（id / name / key / enabled / createdAt /
/// 白名单本身）一个都不能丢。
#[test]
fn v51_demotes_legacy_key_restricted_by_allowed_models() {
    let conn = v49_db_with_api_keys(
        r#"[{"id":"k-limited","name":"只调模型","key":"enc1:limited","enabled":true,
             "createdAt":7,"allowedModels":["gpt-4o"]}]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let key = &stored.as_array().expect("apiKeys 应仍是数组")[0];
    assert_eq!(key["role"], "user", "受限老 Key 升级后不能是管理员");
    assert_eq!(key["id"], "k-limited");
    assert_eq!(key["name"], "只调模型");
    assert_eq!(key["key"], "enc1:limited");
    assert_eq!(key["enabled"], true);
    assert_eq!(key["createdAt"], 7);
    assert_eq!(key["allowedModels"][0], "gpt-4o");
}

/// v51（R1）：真正无限制的老 Key 保持 `admin` —— 升级前它本来就能管管理面，
/// 不能借这次纠正把它静默降权。空数组 / `null` / 四项全零 / `0` 都算不限制，
/// 与读侧「缺失或空 = 不限制」同口径。
#[test]
fn v51_keeps_unrestricted_legacy_key_as_admin() {
    let conn = v49_db_with_api_keys(
        r#"[
            {"id":"k-plain","name":"无任何限制字段","key":"enc1:a","enabled":true,"createdAt":1},
            {"id":"k-empty","name":"空白名单","key":"enc1:b","enabled":true,"createdAt":2,
             "allowedProviders":[],"allowedModels":[]},
            {"id":"k-null","name":"null 限额","key":"enc1:c","enabled":true,"createdAt":3,
             "usageLimit":null,"maxConcurrent":null},
            {"id":"k-zero","name":"全零","key":"enc1:d","enabled":true,"createdAt":4,
             "usageLimit":{"metric":"tokens","daily":0,"weekly":0,"monthly":0,"total":0},
             "maxConcurrent":0}
        ]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), 4);
    for key in keys {
        assert_eq!(key["role"], "admin", "无限制的老 Key 必须保持 admin");
    }
}

/// v51（R1）：已经手工设成 `user` 的条目不会被改回 `admin`。迁移只有一个写入
/// 方向（admin 且受限 → user）：`role=user` 的条目无论受不受限都不碰。
#[test]
fn v51_does_not_re_promote_key_already_set_to_user() {
    let conn = v49_db_with_api_keys(
        r#"[
            {"id":"k-user-limited","name":"手工 user 且受限","key":"enc1:e","enabled":true,
             "createdAt":5,"role":"user","allowedModels":["gpt-4o"]},
            {"id":"k-user-open","name":"手工 user 无限制","key":"enc1:f","enabled":true,
             "createdAt":6,"role":"user"}
        ]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(
        keys[0]["role"], "user",
        "手工设成 user 的受限 Key 不能被改回 admin"
    );
    assert_eq!(
        keys[1]["role"], "user",
        "手工设成 user 的无限制 Key 也不能被改回 admin"
    );
}

/// v51（R1）：除 `allowedModels` 以外，提供商白名单、用量限额、并发上限也都要能
/// 触发降权（判据与运行时 `is_restricted()` 同源）。只测 `allowedModels` 会漏掉
/// 这几种写法：只要限制来自别处，v50 的 `admin` 同样是越权。
///
/// 账号 / 路由组两维不在这条里：它们是 S-41 补的，另有独立用例与矩阵
/// （见下面四条）。
#[test]
fn v51_demotes_legacy_key_restricted_by_any_model_side_dimension() {
    let conn = v49_db_with_api_keys(
        r#"[
            {"id":"k-providers","key":"enc1:g","enabled":true,"createdAt":8,
             "allowedProviders":["workbuddy"]},
            {"id":"k-usage","key":"enc1:h","enabled":true,"createdAt":9,
             "usageLimit":{"metric":"requests","monthly":100}},
            {"id":"k-concurrent","key":"enc1:i","enabled":true,"createdAt":10,
             "maxConcurrent":3}
        ]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), 3);
    for key in keys {
        assert_eq!(key["role"], "user", "任一限制维度都必须触发降权");
    }
}

/// v51（S-41）：**只**被 `allowedAccounts` 限制的老 Key 必须降为 `user`。
///
/// 上游 v3.6.6 起 `KeyScope::is_restricted()` 把「指定账号」算进受限，但 v51 的
/// 判据 `key_object_is_restricted` 起初只查 provider / model / 用量 / 并发四维 ——
/// 只被账号白名单收窄的旧 Key 会被判成「不受限」，保住 v50 回填的 `admin`，
/// 升级后即可读写 `/api/keys`、`/api/config`、`/api/accounts`（升级即提权）。
#[test]
fn v51_demotes_legacy_key_restricted_by_allowed_accounts() {
    let conn = v49_db_with_api_keys(
        r#"[{"id":"k-accounts","name":"只绑账号","key":"enc1:acc","enabled":true,
             "createdAt":12,"allowedAccounts":["acc-1","acc-2"]}]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let key = &stored.as_array().expect("apiKeys 应仍是数组")[0];
    assert_eq!(
        key["role"], "user",
        "只被 allowedAccounts 限制的老 Key 不能是管理员"
    );
    // 降权只改 role：id / name / key / enabled / createdAt / 白名单本身都不能被动
    assert_eq!(key["id"], "k-accounts");
    assert_eq!(key["name"], "只绑账号");
    assert_eq!(key["key"], "enc1:acc");
    assert_eq!(key["enabled"], true);
    assert_eq!(key["createdAt"], 12);
    assert_eq!(key["allowedAccounts"][0], "acc-1");
    assert_eq!(key["allowedAccounts"][1], "acc-2");
}

/// v51（S-41）：**只**被 `allowedRoutingGroups` 限制的老 Key 同样必须降为 `user`。
///
/// 与上一条同源：路由组白名单也是 `KeyScope::is_restricted()` 的一维，而
/// 「只绑路由组」正是上游 3.6.6 之后最常见的受限 Key 形态之一（普通模型白名单
/// 留空、入口全交给路由组）。
#[test]
fn v51_demotes_legacy_key_restricted_by_allowed_routing_groups() {
    let conn = v49_db_with_api_keys(
        r#"[{"id":"k-groups","name":"只绑路由组","key":"enc1:grp","enabled":true,
             "createdAt":13,"allowedRoutingGroups":["rg-chat"]}]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let key = &stored.as_array().expect("apiKeys 应仍是数组")[0];
    assert_eq!(
        key["role"], "user",
        "只被 allowedRoutingGroups 限制的老 Key 不能是管理员"
    );
    assert_eq!(key["id"], "k-groups");
    assert_eq!(key["key"], "enc1:grp");
    assert_eq!(key["createdAt"], 13);
    assert_eq!(key["allowedRoutingGroups"][0], "rg-chat");
}

/// v51（S-41）：账号 / 路由组两维**都为空**时不算受限 —— 条目保持 `admin`。
///
/// 空形态按读侧口径算全了：字段缺失、`[]`、`null`、只有空白项、元素不是字符串、
/// 值根本不是数组（脏数据 / 旧版本写坏）。这些一律读成「不限制」（见
/// `exact_string_list` 与 `string_list` 的容错形状），所以保持 `admin` ——
/// 错误降权会把本来该有管理面的部署挡成 403。
#[test]
fn v51_keeps_legacy_key_as_admin_when_account_and_group_dimensions_are_empty() {
    let conn = v49_db_with_api_keys(
        r#"[
            {"id":"k-missing","key":"enc1:k1","enabled":true,"createdAt":1},
            {"id":"k-empty-arrays","key":"enc1:k2","enabled":true,"createdAt":2,
             "allowedAccounts":[],"allowedRoutingGroups":[]},
            {"id":"k-null","key":"enc1:k3","enabled":true,"createdAt":3,
             "allowedAccounts":null,"allowedRoutingGroups":null},
            {"id":"k-blank","key":"enc1:k4","enabled":true,"createdAt":4,
             "allowedAccounts":["","   "],"allowedRoutingGroups":[""]},
            {"id":"k-wrong-type","key":"enc1:k5","enabled":true,"createdAt":5,
             "allowedAccounts":"acc-1","allowedRoutingGroups":7},
            {"id":"k-non-string","key":"enc1:k6","enabled":true,"createdAt":6,
             "allowedAccounts":[null,3,false],"allowedRoutingGroups":[{}]}
        ]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), 6);
    for key in keys {
        assert_eq!(
            key["role"], "admin",
            "账号 / 路由组两维为空（或读不出来）时不算受限：{}",
            key["id"]
        );
    }
}

/// v51（S-41）：四个**白名单**维度的「单维 × 两两组合」全矩阵都要降权，并且每一条
/// 与运行时判据**同源**。
///
/// 后半句才是这条用例的重点：它对每一行同时断言
/// `key_object_is_restricted(json)` == `KeyScope::from_allowlists_full(..).is_restricted()`。
/// 将来任一侧加了维度而另一侧没加，这里立刻红 —— S-41 就是「只改了一侧」造成的，
/// 光靠逐个举例子挡不住下一次。
///
/// 用量 / 并发两维不在这张矩阵里：`from_allowlists_full` 不带这两个参数，它们由
/// `v51_demotes_legacy_key_restricted_by_any_model_side_dimension` 覆盖。
#[test]
fn v51_four_whitelist_dimension_matrix_matches_runtime_is_restricted() {
    use crate::server::core::api_keys::key_object_is_restricted;
    use crate::server::core::key_scope::KeyScope;

    let none: Vec<&str> = Vec::new();
    // (id, providers, accounts, groups, models)
    let cases: Vec<(&str, Vec<&str>, Vec<&str>, Vec<&str>, Vec<&str>)> = vec![
        // ── 单维 ──────────────────────────────────────────────
        ("m-p", vec!["workbuddy"], none.clone(), none.clone(), none.clone()),
        ("m-a", none.clone(), vec!["acc-1"], none.clone(), none.clone()),
        ("m-g", none.clone(), none.clone(), vec!["rg-1"], none.clone()),
        ("m-m", none.clone(), none.clone(), none.clone(), vec!["gpt-4o"]),
        // ── 两两组合（C(4,2) = 6）──────────────────────────────
        ("m-pa", vec!["workbuddy"], vec!["acc-1"], none.clone(), none.clone()),
        ("m-pg", vec!["workbuddy"], none.clone(), vec!["rg-1"], none.clone()),
        ("m-pm", vec!["workbuddy"], none.clone(), none.clone(), vec!["gpt-4o"]),
        ("m-ag", none.clone(), vec!["acc-1"], vec!["rg-1"], none.clone()),
        ("m-am", none.clone(), vec!["acc-1"], none.clone(), vec!["gpt-4o"]),
        ("m-gm", none.clone(), none.clone(), vec!["rg-1"], vec!["gpt-4o"]),
        // ── 四维全开 ──────────────────────────────────────────
        (
            "m-all",
            vec!["workbuddy"],
            vec!["acc-1"],
            vec!["rg-1"],
            vec!["gpt-4o"],
        ),
    ];

    let mut items: Vec<serde_json::Value> = Vec::new();
    let owned = |list: &[&str]| -> Vec<String> {
        list.iter().map(|item| (*item).to_string()).collect()
    };
    for (id, providers, accounts, groups, models) in &cases {
        let mut object = serde_json::Map::new();
        object.insert("id".to_string(), serde_json::json!(id));
        object.insert("key".to_string(), serde_json::json!(format!("enc1:{id}")));
        object.insert("enabled".to_string(), serde_json::json!(true));
        if !providers.is_empty() {
            object.insert("allowedProviders".to_string(), serde_json::json!(providers));
        }
        if !accounts.is_empty() {
            object.insert("allowedAccounts".to_string(), serde_json::json!(accounts));
        }
        if !groups.is_empty() {
            object.insert(
                "allowedRoutingGroups".to_string(),
                serde_json::json!(groups),
            );
        }
        if !models.is_empty() {
            object.insert("allowedModels".to_string(), serde_json::json!(models));
        }
        let value = serde_json::Value::Object(object);
        assert!(
            key_object_is_restricted(&value),
            "任一白名单维度非空就必须判成受限：{id}"
        );
        let scope = KeyScope::from_allowlists_full(
            &owned(providers),
            &owned(accounts),
            &owned(groups),
            &owned(models),
        );
        assert_eq!(
            key_object_is_restricted(&value),
            scope.is_restricted(),
            "迁移判据与 KeyScope::is_restricted() 必须逐维一致：{id}"
        );
        items.push(value);
    }

    let conn = v49_db_with_api_keys(&serde_json::Value::Array(items).to_string());
    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), cases.len(), "矩阵每一行都要落盘");
    for key in keys {
        assert_eq!(
            key["role"], "user",
            "白名单矩阵的每一格都必须降权：{}",
            key["id"]
        );
    }
}

/// v51（S-41）：新补的两维（账号 / 路由组）与其余维度**任意组合**都要降权。
///
/// 补的是四件事：两维各自单独生效（已由上两条覆盖，这里作为矩阵基线）、
/// 两维**同时**生效、两维与用量 / 并发 / 提供商叠在一起、六维全开。
/// 每条都走真实的 v49 → v51 升级链（不是直接调判据）。
#[test]
fn v51_account_and_group_matrix_demotes_every_combination() {
    let conn = v49_db_with_api_keys(
        r#"[
            {"id":"n-a","key":"enc1:a","enabled":true,"createdAt":1,
             "allowedAccounts":["acc-1"]},
            {"id":"n-g","key":"enc1:g","enabled":true,"createdAt":2,
             "allowedRoutingGroups":["rg-1"]},
            {"id":"n-ag","key":"enc1:ag","enabled":true,"createdAt":3,
             "allowedAccounts":["acc-1"],"allowedRoutingGroups":["rg-1"]},
            {"id":"n-a-usage","key":"enc1:au","enabled":true,"createdAt":4,
             "allowedAccounts":["acc-1"],
             "usageLimit":{"metric":"requests","daily":10}},
            {"id":"n-g-concurrent","key":"enc1:gc","enabled":true,"createdAt":5,
             "allowedRoutingGroups":["rg-1"],"maxConcurrent":2},
            {"id":"n-ag-provider","key":"enc1:agp","enabled":true,"createdAt":6,
             "allowedProviders":["workbuddy"],"allowedAccounts":["acc-1"],
             "allowedRoutingGroups":["rg-1"]},
            {"id":"n-all-six","key":"enc1:six","enabled":true,"createdAt":7,
             "allowedProviders":["workbuddy"],"allowedAccounts":["acc-1"],
             "allowedRoutingGroups":["rg-1"],"allowedModels":["gpt-4o"],
             "usageLimit":{"metric":"tokens","monthly":1000},"maxConcurrent":4}
        ]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), 7);
    for key in keys {
        assert_eq!(
            key["role"], "user",
            "账号 / 路由组与其余维度的任意组合都必须降权：{}",
            key["id"]
        );
    }
}

/// v51（R1）：重跑幂等 —— 第二次跑 v51 不命中任何条目、**一条 UPDATE 都不发**
/// （用 `total_changes` 断言，比只比字符串更能证明没有重写库），再走一次
/// `migrate()`（版本已是 51 时会补跑 v52）同样不碰 `apiKeys`。
#[test]
fn v51_demotion_is_idempotent_and_does_not_rewrite_storage() {
    let conn = v49_db_with_api_keys(
        r#"[{"id":"k-limited","key":"enc1:j","enabled":true,"createdAt":11,
             "allowedModels":["gpt-4o"]}]"#,
    );
    migrate(&conn).unwrap();
    let first = stored_api_keys(&conn);
    assert_eq!(first[0]["role"], "user");
    let after_first = first.to_string();

    let mut cleaned = 0;
    let before_changes = conn.total_changes();
    apply_version(&conn, 51, &mut cleaned).unwrap();
    assert_eq!(
        conn.total_changes(),
        before_changes,
        "v51 重跑不应写库（幂等条目不再命中）"
    );
    assert_eq!(
        stored_api_keys(&conn).to_string(),
        after_first,
        "v51 重跑应保持落盘字节不变"
    );

    migrate(&conn).unwrap();
    assert_eq!(
        stored_api_keys(&conn).to_string(),
        after_first,
        "版本已是 51 时 migrate 先补跑 v52，仍不应改写 apiKeys"
    );
}

#[test]
fn v39_summary_index_upgrade_covers_report_queries_and_preserves_results() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for v in 1..=39 {
        apply_version(&conn, v, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 39).unwrap();
    conn.execute_batch(
        "INSERT INTO requests (ts, model, upstream_model, status, error, is_test, origin,
                               total_tokens, cache_read_tokens, prompt_tokens, completion_tokens)
         VALUES (100, 'test', 'wire', 200, NULL, 1, 'gateway', 10, 2, 7, 3),
                (200, 'running', 'wire', 0, NULL, 0, 'gateway', 10, 2, 7, 3),
                (300, 'ok', 'wire', 200, NULL, 0, 'gateway', 10, 2, 7, 3),
                (400, 'failed', 'wire', 500, NULL, 0, 'gateway', 10, 2, 6, 4),
                (500, 'interrupted', 'wire', 200, '', 0, 'gateway', 10, 2, 5, 5),
                (600, 'local', 'wire', 201, NULL, 0, 'local_direct', 10, 2, 4, 6),
                (99, 'old', 'wire', 200, NULL, 0, 'gateway', 10, 2, 7, 3),
                (901, 'future', 'wire', 200, NULL, 0, 'gateway', 10, 2, 7, 3);",
    )
    .unwrap();

    // Keep the projection and predicates aligned with cache_report::select_summary_rows.
    let summary_sql = "SELECT ts, model, upstream_model, total_tokens, cache_read_tokens, \
                       prompt_tokens, completion_tokens, \
                       (status >= 200 AND status < 300 AND error IS NULL) \
                       FROM requests WHERE ts >= 100 AND ts <= 900 \
                       AND is_test = 0 AND status <> 0";
    let select = |sql: &str| {
        let mut rows = conn
            .prepare(sql)
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, bool>(7)?,
                ))
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        rows.sort_unstable();
        rows
    };
    let before = select(summary_sql);
    assert_eq!(
        before,
        [(300, 3, true), (400, 4, false), (500, 5, false), (600, 6, true)]
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);
    let summary_sql_after = format!("{summary_sql} AND stats_cleared = 0");
    assert_eq!(select(&summary_sql_after), before);
    for (origin_clause, expected, expected_cache) in [
        ("", before.clone(), (8, 22)),
        (" AND origin = 'gateway'", before[..3].to_vec(), (6, 18)),
        (" AND origin = 'local_direct'", before[3..].to_vec(), (2, 4)),
    ] {
        let sql = format!("{summary_sql_after}{origin_clause}");
        assert_eq!(select(&sql), expected);
        // The cache-window aggregate also runs under the shared database lock.
        let cache_sql = format!(
            "SELECT COALESCE(SUM(CASE WHEN ts >= 300 THEN cache_read_tokens END), 0), \
             COALESCE(SUM(CASE WHEN ts >= 300 THEN prompt_tokens END), 0) \
             FROM requests WHERE ts >= 100 AND ts <= 900 AND is_test = 0 AND stats_cleared = 0{origin_clause}"
        );
        let cache: (i64, i64) = conn
            .query_row(&cache_sql, [], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap();
        assert_eq!(cache, expected_cache);
        let speed_summary_sql = format!(
            "SELECT ts, model, upstream_model, total_tokens, cache_read_tokens, \
             prompt_tokens, completion_tokens, \
             (status >= 200 AND status < 300 AND error IS NULL), \
             origin, is_stream, decode_tokens, decode_ms, decode_status, duration_ms, first_response_ms \
             FROM requests WHERE ts >= 100 AND ts <= 900 \
             AND is_test = 0 AND status <> 0 AND stats_cleared = 0{origin_clause}"
        );
        for query in [&sql, &speed_summary_sql, &cache_sql] {
            let plan: Vec<String> = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {query}"))
                .unwrap()
                .query_map([], |row| row.get(3))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert!(
                plan.iter()
                    .any(|step| step.contains("USING COVERING INDEX idx_requests_summary")),
                "query={query}, plan={plan:?}"
            );
        }
    }
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM requests", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 8);
}

#[test]
fn v36_migrates_local_direct_antigravity_requests_and_daily_provider_stats() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for v in 1..=35 {
        apply_version(&conn, v, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 35).unwrap();

    conn.execute(
        "INSERT INTO requests (id, ts, model, account_id, account_name, status, provider, client, origin) \
         VALUES ('req-ld-1', 1760000000000, 'gemini-4-neon', 'local-direct', '本机直连', 200, 'local-direct', 'Antigravity', 'local_direct')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO local_direct_refs (request_id, agent_id, root_kind, source_key, ts) \
         VALUES ('req-ld-1', 'antigravity', 'desktop', 'k-1', 1760000000000)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO requests (id, ts, model, account_id, account_name, status, provider, client, origin) \
         VALUES ('req-ld-2', 1760000001000, 'gemini-4-neon', 'local-direct:antigravity:custom@example.com', '我的号', 200, 'local-direct', 'Antigravity', 'local_direct')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO local_direct_refs (request_id, agent_id, root_kind, source_key, ts) \
         VALUES ('req-ld-2', 'antigravity', 'cli', 'k-2', 1760000001000)",
        [],
    )
    .unwrap();

    let daily_stats = serde_json::json!([
        {"provider": "antigravity", "requests": 2, "successful": 2, "tokens": 100, "costUsd": 0.1, "unpricedRequests": 0},
        {"provider": "local-direct", "requests": 3, "successful": 3, "tokens": 250, "costUsd": 0.25, "unpricedRequests": 1}
    ])
    .to_string();
    conn.execute(
        "INSERT INTO request_daily (date, requests, successful, tokens, provider_stats) \
         VALUES ('2026-11-26', 5, 5, 350, ?1)",
        [daily_stats],
    )
    .unwrap();

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let (p1, aid1, aname1): (String, String, String) = conn
        .query_row(
            "SELECT provider, account_id, account_name FROM requests WHERE id='req-ld-1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(p1, "antigravity");
    assert_eq!(aid1, "local-direct:antigravity:desktop");
    assert_eq!(aname1, "桌面版");

    let (p2, aid2, aname2): (String, String, String) = conn
        .query_row(
            "SELECT provider, account_id, account_name FROM requests WHERE id='req-ld-2'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(p2, "antigravity");
    assert_eq!(aid2, "local-direct:antigravity:custom@example.com");
    assert_eq!(aname2, "我的号");

    let merged_raw: String = conn
        .query_row(
            "SELECT provider_stats FROM request_daily WHERE date='2026-11-26'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let merged: Vec<serde_json::Value> = serde_json::from_str(&merged_raw).unwrap();
    assert_eq!(merged.len(), 1);
    assert_eq!(merged[0]["provider"], "antigravity");
    assert_eq!(merged[0]["requests"], 5);
    assert_eq!(merged[0]["successful"], 5);
    assert_eq!(merged[0]["tokens"], 350);
    assert_eq!(merged[0]["unpricedRequests"], 1);
}

#[test]
fn v40_to_v41_indexes_cover_checkin_requests_and_key_usage_queries() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for v in 1..=40 {
        apply_version(&conn, v, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 40).unwrap();

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let explain = |sql: &str| -> Vec<String> {
        conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap()
            .query_map([], |row| row.get(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };

    let checkin_provider = explain(
        "SELECT row_id FROM checkin_records WHERE provider = 'workbuddy' ORDER BY ts DESC, row_id DESC LIMIT 50",
    );
    assert!(
        checkin_provider.iter().any(|s| s.contains("idx_checkin_records_provider_ts")),
        "plan={checkin_provider:?}"
    );

    let checkin_outcome = explain(
        "SELECT row_id FROM checkin_records WHERE outcome = 'failed' ORDER BY ts DESC, row_id DESC LIMIT 50",
    );
    assert!(
        checkin_outcome.iter().any(|s| s.contains("idx_checkin_records_outcome_ts")),
        "plan={checkin_outcome:?}"
    );

    let checkin_source = explain(
        "SELECT row_id FROM checkin_records WHERE source = 'schedule' ORDER BY ts DESC, row_id DESC LIMIT 50",
    );
    assert!(
        checkin_source.iter().any(|s| s.contains("idx_checkin_records_source_ts")),
        "plan={checkin_source:?}"
    );

    let req_provider = explain(
        "SELECT row_id FROM requests WHERE provider = 'workbuddy' ORDER BY ts DESC, row_id DESC LIMIT 50",
    );
    assert!(
        req_provider.iter().any(|s| s.contains("idx_requests_provider_ts")),
        "plan={req_provider:?}"
    );

    let key_usage_all = explain(
        "SELECT key_id, COALESCE(SUM(CASE WHEN ts >= 100 AND ts < 200 THEN tokens ELSE 0 END), 0), \
         COALESCE(SUM(requests), 0) FROM api_key_usage_events GROUP BY key_id",
    );
    assert!(
        key_usage_all
            .iter()
            .any(|s| s.contains("USING COVERING INDEX idx_api_key_usage_events_key_ts")),
        "plan={key_usage_all:?}"
    );

    let key_usage_one = explain(
        "SELECT COALESCE(SUM(tokens), 0), COALESCE(SUM(requests), 0) \
         FROM api_key_usage_events WHERE key_id = 'k1'",
    );
    assert!(
        key_usage_one
            .iter()
            .any(|s| s.contains("USING COVERING INDEX idx_api_key_usage_events_key_ts")),
        "plan={key_usage_one:?}"
    );

    let flow_running = explain(
        "SELECT row_id FROM requests WHERE status = 0 AND error IS NULL AND ts >= 1000 \
         ORDER BY ts DESC, row_id DESC LIMIT 100",
    );
    assert!(
        flow_running.iter().any(|s| s.contains("idx_requests_status"))
            && !flow_running.iter().any(|s| s.contains("TEMP B-TREE")),
        "plan={flow_running:?}"
    );

    let flow_window = explain(
        "SELECT row_id FROM requests WHERE (status <> 0 OR error IS NOT NULL) \
         AND (ts + CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END) >= 1000",
    );
    assert!(
        flow_window.iter().any(|s| s.contains("idx_requests_finished_ts")),
        "plan={flow_window:?}"
    );

    let replays_all = explain(
        "SELECT row_id FROM requests WHERE route IS NOT NULL ORDER BY ts DESC, row_id DESC LIMIT 50",
    );
    assert!(
        replays_all.iter().any(|s| s.contains("idx_requests_route_ts")),
        "plan={replays_all:?}"
    );

    let replays_model = explain(
        "SELECT row_id FROM requests WHERE route IS NOT NULL AND model = 'claude-sonnet' COLLATE NOCASE \
         ORDER BY ts DESC, row_id DESC LIMIT 50",
    );
    assert!(
        replays_model.iter().any(|s| s.contains("idx_requests_route_model_ts")),
        "plan={replays_model:?}"
    );
}

#[test]
fn v42_to_v43_indexes_cover_million_logs_and_requests() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for v in 1..=42 {
        apply_version(&conn, v, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 42).unwrap();

    // 插入一条旧版例行日志与一条异常插件日志，验证 v43 一次性回填 routine 与索引命中。
    conn.execute(
        "INSERT INTO logs (id, ts, level, category, message, data) \
         VALUES (1, 1700000001000, 'info', 'server', '[LocalDirect] 已导入 3 条本机直连请求', NULL), \
                (2, 1700000002000, 'error', 'account', '余额查询超时', '{\"provider\":\"workbuddy\"}')",
        [],
    )
    .unwrap();

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let routine1: i64 = conn
        .query_row("SELECT routine FROM logs WHERE id = 1", [], |row| row.get(0))
        .unwrap();
    let routine2: i64 = conn
        .query_row("SELECT routine FROM logs WHERE id = 2", [], |row| row.get(0))
        .unwrap();
    assert_eq!(routine1, 1);
    assert_eq!(routine2, 0);

    let explain = |sql: &str| -> Vec<String> {
        conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap()
            .query_map([], |row| row.get(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };

    let logs_important = explain(
        "SELECT id FROM logs WHERE level <> 'debug' AND routine = 0 ORDER BY id DESC LIMIT 50",
    );
    assert!(
        logs_important.iter().any(|s| s.contains("idx_logs_important_id")),
        "plan={logs_important:?}"
    );

    let logs_stats = explain("SELECT level, category, COUNT(*) FROM logs GROUP BY level, category");
    assert!(
        logs_stats
            .iter()
            .any(|s| s.contains("idx_logs_level_category_routine")),
        "plan={logs_stats:?}"
    );

    let logs_important_error = explain(
        "SELECT id FROM logs WHERE level <> 'debug' AND routine = 0 AND level = 'error' ORDER BY id DESC LIMIT 50",
    );
    assert!(
        logs_important_error
            .iter()
            .any(|s| s.contains("idx_logs_important_level_id")),
        "plan={logs_important_error:?}"
    );

    let req_running = explain("SELECT COUNT(*) FROM requests WHERE status = 0");
    assert!(
        req_running.iter().any(|s| s.contains("idx_requests_status")),
        "plan={req_running:?}"
    );

    let req_ok = explain(
        "SELECT row_id FROM requests WHERE status >= 200 AND status < 300 AND error IS NULL ORDER BY ts DESC, row_id DESC LIMIT 50",
    );
    assert!(
        req_ok.iter().any(|s| s.contains("idx_requests_ok_ts"))
            && !req_ok.iter().any(|s| s.contains("TEMP B-TREE")),
        "plan={req_ok:?}"
    );

    let req_failed = explain(
        "SELECT row_id FROM requests WHERE status <> 0 AND (status < 200 OR status >= 300 OR error IS NOT NULL) ORDER BY ts DESC, row_id DESC LIMIT 50",
    );
    assert!(
        req_failed.iter().any(|s| s.contains("idx_requests_failed_ts"))
            && !req_failed.iter().any(|s| s.contains("TEMP B-TREE")),
        "plan={req_failed:?}"
    );

    let req_non_stream = explain(
        "SELECT COUNT(*) FROM requests WHERE is_stream = 0 AND ts >= 1700000000000 AND ts < 1700001000000",
    );
    assert!(
        req_non_stream
            .iter()
            .any(|s| s.contains("idx_requests_non_stream_ts")),
        "plan={req_non_stream:?}"
    );
}

#[test]
fn v43_to_v44_adds_decode_status_preserving_existing_rows() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for v in 1..=43 {
        apply_version(&conn, v, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 43).unwrap();
    conn.execute(
        "INSERT INTO requests (ts, model, status, decode_tokens, decode_ms) \
         VALUES (1700000001000, 'deepseek-v4.1-flash', 200, 120, 600)",
        [],
    )
    .unwrap();

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let (tokens, ms, status): (Option<i64>, Option<i64>, String) = conn
        .query_row(
            "SELECT decode_tokens, decode_ms, decode_status FROM requests WHERE ts = 1700000001000",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(tokens, Some(120));
    assert_eq!(ms, Some(600));
    assert_eq!(status, "");
}
/// 造一个 v51 库（v52 之前）并把一段 `apiKeys` JSON 放进 `kv`（v52 测试的公共前置）。
///
/// 与 [`v49_db_with_api_keys`] 同一形状，只把版本停在本版的前一版 —— D-04 的现场
/// 正是「库已经停在 51、条目里却是 `null` / 脏值」，所以必须从 51 往上真跑一遍。
fn v51_db_with_api_keys(api_keys: &str) -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for old in 1..=51 {
        apply_version(&conn, old, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 51).unwrap();
    conn.execute(
        "INSERT INTO kv(key, value) VALUES ('apiKeys', ?1)",
        [api_keys],
    )
    .unwrap();
    conn
}

/// v52（D-04）：`"role": null` 的条目 v50 补不到（它只认「键不存在」），v51 也不管
/// （只认显式 `admin`），运行时 `from_stored` 于是把它读成管理员 —— 升级即提权。
/// 本测试钉住归一化：**带任一限制 → `user`**，无限制 → `admin`。
#[test]
fn v52_normalizes_null_role_by_the_actual_restrictions() {
    let conn = v51_db_with_api_keys(
        r#"[
            {"id":"k-null-limited","name":"null 但有白名单","key":"enc1:n1",
             "enabled":true,"createdAt":21,"role":null,"allowedModels":["gpt-4o"]},
            {"id":"k-null-open","name":"null 且无限制","key":"enc1:n2",
             "enabled":true,"createdAt":22,"role":null}
        ]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[0]["role"], "user", "null + 受限必须归一化成 user");
    assert_eq!(keys[1]["role"], "admin", "null + 无限制保持管理员，别误降权");
    // 归一化只改 role：其余字段一个都不能丢
    assert_eq!(keys[0]["id"], "k-null-limited");
    assert_eq!(keys[0]["name"], "null 但有白名单");
    assert_eq!(keys[0]["key"], "enc1:n1");
    assert_eq!(keys[0]["createdAt"], 21);
    assert_eq!(keys[0]["allowedModels"][0], "gpt-4o");
}

/// v52（D-04）：`"role": "banana"` 这类**读不出来的值**同样归一化 —— 无限制 →
/// `admin`（保住「不受限 = 能管」的既有行为），受限 → `user`。空串与非字符串一并
/// 覆盖：判据是「能不能读成合法角色」，不是「等不等于某个字面量」。
#[test]
fn v52_normalizes_unknown_and_empty_roles_by_the_actual_restrictions() {
    let conn = v51_db_with_api_keys(
        r#"[
            {"id":"k-banana-open","name":"脏值 无限制","key":"enc1:b1",
             "enabled":true,"createdAt":31,"role":"banana"},
            {"id":"k-banana-limited","name":"脏值 受限","key":"enc1:b2",
             "enabled":true,"createdAt":32,"role":"banana",
             "allowedAccounts":["acct-1"]},
            {"id":"k-empty-limited","name":"空串 受限","key":"enc1:b3",
             "enabled":true,"createdAt":33,"role":"","maxConcurrent":2},
            {"id":"k-number","name":"非字符串 role","key":"enc1:b4",
             "enabled":true,"createdAt":34,"role":1,
             "allowedRoutingGroups":["g1"]}
        ]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), 4);
    assert_eq!(keys[0]["role"], "admin", "未知值 + 无限制 → admin");
    assert_eq!(keys[1]["role"], "user", "未知值 + 受限 → user");
    assert_eq!(keys[2]["role"], "user", "空串 + 受限 → user");
    assert_eq!(keys[3]["role"], "user", "非字符串 role + 受限 → user");
}

/// v52（D-04）：**显式合法**的 `role` 一个字节都不改 —— 尤其是「`admin` 且受限」
/// 的条目：那是管理员事后授回的权限，v52 不重跑 v51 的降权（见 `SCHEMA_VERSION`
/// 的 v52 段）。大小写与两端空白按合法值处理，与 `KeyRole::parse` 同口径。
#[test]
fn v52_leaves_explicit_roles_untouched() {
    let conn = v51_db_with_api_keys(
        r#"[
            {"id":"k-admin-limited","name":"管理员事后授权","key":"enc1:a1",
             "enabled":true,"createdAt":41,"role":"admin",
             "allowedModels":["gpt-4o"]},
            {"id":"k-admin-upper","name":"大小写变体","key":"enc1:a2",
             "enabled":true,"createdAt":42,"role":" Admin "},
            {"id":"k-user-upper","name":"显式 user","key":"enc1:a3",
             "enabled":true,"createdAt":43,"role":"USER"}
        ]"#,
    );

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(
        keys[0]["role"], "admin",
        "显式 admin 不能被 v52 降权（那是重新授权）"
    );
    assert_eq!(keys[1]["role"], " Admin ", "合法值原样保留，不做规范化重写");
    assert_eq!(keys[2]["role"], "USER", "显式 user 不动");
}

/// v52（D-04）：重跑幂等 —— 归一化后再跑不再命中、**一条 UPDATE 都不发**
/// （`total_changes` 比只比字符串更能证明没有重写库）；版本已到 52 时 `migrate()`
/// 同样不碰 `apiKeys`。
#[test]
fn v52_normalization_is_idempotent_and_does_not_rewrite_storage() {
    let conn = v51_db_with_api_keys(
        r#"[{"id":"k-null-limited","key":"enc1:i","enabled":true,"createdAt":51,
             "role":null,"allowedModels":["gpt-4o"]}]"#,
    );
    migrate(&conn).unwrap();
    let first = stored_api_keys(&conn);
    assert_eq!(first[0]["role"], "user");
    let after_first = first.to_string();

    let mut cleaned = 0;
    let before_changes = conn.total_changes();
    apply_version(&conn, 52, &mut cleaned).unwrap();
    assert_eq!(
        conn.total_changes(),
        before_changes,
        "v52 重跑不应写库（条目已是合法值，不再命中）"
    );
    assert_eq!(
        stored_api_keys(&conn).to_string(),
        after_first,
        "v52 重跑应保持落盘字节不变"
    );

    migrate(&conn).unwrap();
    assert_eq!(
        stored_api_keys(&conn).to_string(),
        after_first,
        "版本已是 52 时 migrate 不应改写 apiKeys"
    );
}

/// v52（D-04）：停在 v51 的库能正常升到 52 —— 而 v52 只补这一版、不重跑 v51。
/// 库里同时放 user / admin / null / 脏值时整链结果要稳定，且 `user_version`
/// 真的推进到 `SCHEMA_VERSION`。
#[test]
fn v52_upgrades_a_database_that_stopped_at_v51() {
    let conn = v51_db_with_api_keys(
        r#"[
            {"id":"k-user","key":"enc1:u","enabled":true,"createdAt":61,
             "role":"user"},
            {"id":"k-admin","key":"enc1:A","enabled":true,"createdAt":62,
             "role":"admin"},
            {"id":"k-null","key":"enc1:n","enabled":true,"createdAt":63,"role":null,
             "allowedProviders":["workbuddy"]},
            {"id":"k-banana","key":"enc1:b","enabled":true,"createdAt":64,
             "role":"banana"}
        ]"#,
    );
    assert_eq!(version(&conn), 51, "前置：库停在 v52 之前那一版");

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION, "v51 的库必须能升上来");

    let stored = stored_api_keys(&conn);
    let keys = stored.as_array().expect("apiKeys 应仍是数组");
    assert_eq!(keys.len(), 4);
    assert_eq!(keys[0]["role"], "user", "显式 user 不动");
    assert_eq!(keys[1]["role"], "admin", "显式 admin 不动");
    assert_eq!(keys[2]["role"], "user", "null + 提供商白名单 → user");
    assert_eq!(keys[3]["role"], "admin", "未知值 + 无限制 → admin");
}

// ─── 配置 / 云同步来源的归一化（v52 的同一份规则，三个收口点）───────

/// `core::api_keys::normalize_missing_roles` 的六维矩阵。
///
/// 规则与 schema v52 逐字一致（v52 现在直接调它，见 `v52_normalize_api_key_roles`）：
/// 六维（提供商 / 指定账号 / 路由组 / 模型、用量限额、并发上限）**任一**命中 →
/// `"user"`；六维全空 / 空数组 / `null` / 全零 → `"admin"`；显式合法值
/// （大小写、两端空白不计）一个字节都不改；重复调用幂等。
#[test]
fn normalize_missing_roles_follows_the_six_dimension_matrix() {
    use crate::server::core::api_keys::{key_object_is_restricted, normalize_missing_roles};

    // 每一维单独命中：缺 role → user，且与「受限」判据同源（判据漂移即红）
    let restricted_cases: [(&str, serde_json::Value); 6] = [
        ("allowedProviders", serde_json::json!(["workbuddy"])),
        ("allowedAccounts", serde_json::json!(["acct-1"])),
        ("allowedRoutingGroups", serde_json::json!(["group-1"])),
        ("allowedModels", serde_json::json!(["gpt-4o"])),
        ("usageLimit", serde_json::json!({ "metric": "requests", "daily": 10 })),
        ("maxConcurrent", serde_json::json!(2)),
    ];
    for (dimension, field_value) in restricted_cases {
        let mut entry = serde_json::Map::new();
        entry.insert("id".to_string(), serde_json::json!("k-restricted"));
        entry.insert(dimension.to_string(), field_value);
        assert!(
            key_object_is_restricted(&serde_json::Value::Object(entry.clone())),
            "{dimension} 必须算受限（与 KeyScope::is_restricted 同源）"
        );
        assert!(
            normalize_missing_roles(&mut entry),
            "{dimension}：缺 role 的条目必须被归一化"
        );
        assert_eq!(entry["role"], "user", "{dimension} 命中 → user");

        // 幂等：再调一次不再命中，条目字节不变
        let after_first = serde_json::Value::Object(entry.clone()).to_string();
        assert!(
            !normalize_missing_roles(&mut entry),
            "{dimension}：已是合法值，第二次调用不应命中"
        );
        assert_eq!(
            serde_json::Value::Object(entry.clone()).to_string(),
            after_first,
            "{dimension}：第二次调用不应改写条目"
        );
    }

    // 六维全空（空数组 / null / 0）：不限制 → admin
    let open = serde_json::json!({
        "id": "k-open",
        "allowedProviders": [],
        "allowedAccounts": [],
        "allowedRoutingGroups": [],
        "allowedModels": [],
        "usageLimit": null,
        "maxConcurrent": 0
    });
    let mut open_entry = open.as_object().expect("对象").clone();
    assert!(!key_object_is_restricted(&open));
    assert!(normalize_missing_roles(&mut open_entry));
    assert_eq!(
        open_entry["role"], "admin",
        "无限制 → admin（保住「没设限制的 Key 能管管理面」的既有行为）"
    );

    // 读不出来的值都归一：null / 空串 / 未知字符串 / 非字符串
    for raw_role in [
        serde_json::Value::Null,
        serde_json::json!(""),
        serde_json::json!("banana"),
        serde_json::json!(1),
    ] {
        let mut entry = serde_json::Map::new();
        entry.insert("role".to_string(), raw_role.clone());
        assert!(
            normalize_missing_roles(&mut entry),
            "role = {raw_role} 读不出来，必须归一化"
        );
        assert_eq!(entry["role"], "admin", "无限制 + 读不出来 → admin");
    }

    // 显式合法值不碰（尤其「admin 且受限」= 管理员事后授权，不能降权）
    for legal in ["user", "admin", " Admin ", "USER"] {
        let mut entry = serde_json::Map::new();
        entry.insert("role".to_string(), serde_json::json!(legal));
        entry.insert("allowedModels".to_string(), serde_json::json!(["gpt-4o"]));
        assert!(
            !normalize_missing_roles(&mut entry),
            "{legal} 是合法值，不应被改动"
        );
        assert_eq!(entry["role"], legal, "显式值原样保留");
    }
}

/// 「导入 config 之后再读」的回归（v52 管不到的那一段）。
///
/// `config.json` 是**迁移之后**才导入 `kv` 的（`db::migrate::config`），所以 schema
/// v50–v52 永远看不到这一批条目。走真实升级链断言收口点：
/// `Db::open` → `config::init`（回落读文件）→ `run_legacy_migrations`（导入覆盖）
/// → `config::reload` → `config::normalize_api_key_roles`（`api::upgrade_api` 调用的
/// 同一个函数）→ `api_keys::list()`。
///
/// 两条关键断言：缺 `role` 的**受限** Key 读出来是 `user`（与它升级前能做的事一致），
/// **无限制** Key 是 `admin`（否则管理面 403，正是本次要修的现象）。幂等：第二次
/// 调用不命中、落盘字节不变。
///
/// 必须跑在 `test_support::isolated` 的独立进程里：配置快照与 `Db` 句柄都是进程级
/// 状态（`OnceLock`），同进程内装不了第二份。
#[test]
fn imported_config_keys_get_their_roles_normalized_before_reading() {
    use crate::server::core::key_scope::KeyRole;
    use crate::server::db::Db;

    crate::test_support::isolated(
        concat!(
            module_path!(),
            "::imported_config_keys_get_their_roles_normalized_before_reading"
        ),
        || {
            // 配置目录必须是**进程级路径来源**（`config::config_dir`）而不是自造的
            // 临时目录：`config::read_raw` 的回落读走 `config::config_file()`，
            // 两者不同的话 `init` 根本读不到这份 config.json。
            let config_dir = crate::server::config::config_dir();
            let config_json = r#"{
                "apiKeys": [
                    {"id":"k-restricted","name":"受限老 Key","key":"sk-a2a-restricted-0001",
                     "enabled":true,"createdAt":1,"allowedModels":["gpt-4o"]},
                    {"id":"k-open","name":"无限制老 Key","key":"sk-a2a-open-0000000001",
                     "enabled":true,"createdAt":2},
                    {"id":"k-explicit","name":"显式 user","key":"sk-a2a-explicit-0001",
                     "enabled":true,"createdAt":3,"role":"user"}
                ]
            }"#;
            std::fs::write(config_dir.join("config.json"), config_json)
                .expect("写入 config.json");

            let db = Db::open(&config_dir.join("agent2api.db")).expect("打开临时库");
            // 启动路径：`config::init` 早于迁移，从 config.json 回落读并发布快照
            crate::server::config::init(Some(db.clone()));
            // 升级路径：迁移把 config.json 导进 kv —— 这一步**覆盖**启动期写入的值
            let outcomes = crate::server::db::migrate::run_legacy_migrations(&db, &config_dir)
                .expect("库可用时迁移入口应有结果");
            assert!(
                outcomes.iter().any(|item| item.imported > 0),
                "config.json 在，网关配置必须被导入"
            );
            crate::server::config::reload();

            // 导入之后、收口之前：缺 role 的条目读侧是 fail-closed 的 user（管理面 403）
            let before = crate::server::core::api_keys::list();
            assert_eq!(before.len(), 3, "三条 Key 都应读出来");
            assert_eq!(
                role_of(&before, "k-open"),
                KeyRole::User,
                "前置：缺 role 的 Key 在归一化前是 user（这正是本次要修的现象）"
            );

            // 收口点 2：`api::upgrade_api::run_upgrade` 调用的同一个函数
            assert!(
                crate::server::config::normalize_api_key_roles(),
                "导入的缺 role 条目必须被归一化"
            );
            let after = crate::server::core::api_keys::list();
            assert_eq!(
                role_of(&after, "k-restricted"),
                KeyRole::User,
                "受限 Key → user（与升级前权限一致，不降也不升）"
            );
            assert_eq!(
                role_of(&after, "k-open"),
                KeyRole::Admin,
                "无限制 Key → admin（否则管理面 403）"
            );
            assert_eq!(
                role_of(&after, "k-explicit"),
                KeyRole::User,
                "显式 user 不动"
            );

            // 幂等：第二次调用不命中，落盘字节一个都不变（不产生额外 UPDATE）
            let stored_after_first = stored_api_keys_column(&db);
            assert!(
                !crate::server::config::normalize_api_key_roles(),
                "第二次调用不应再命中"
            );
            assert_eq!(
                stored_api_keys_column(&db),
                stored_after_first,
                "幂等：不应改写已合法的条目"
            );
        },
    );
}

/// `api_keys::list()` 里按 id 取角色（测试断言用）。
fn role_of(
    entries: &[crate::server::core::api_keys::ApiKeyEntry],
    id: &str,
) -> crate::server::core::key_scope::KeyRole {
    entries
        .iter()
        .find(|entry| entry.id == id)
        .unwrap_or_else(|| panic!("找不到 Key {id}"))
        .role
}

/// 读库里 `kv.apiKeys` 的原始文本（幂等断言用：字节不变 = 没重写）。
fn stored_api_keys_column(db: &crate::server::db::Db) -> String {
    db.with(|conn| {
        conn.query_row("SELECT value FROM kv WHERE key = 'apiKeys'", [], |row| {
            row.get::<_, String>(0)
        })
        .ok()
    })
    .flatten()
    .expect("apiKeys 应已落库")
}

#[test]
fn v55_to_v57_adds_daily_client_ip_stats_and_covers_stats_cleared_and_heatmap_queries() {
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    // 本仓库版本号顺延：上游的 v49 / v50 / v51 落为这里的 55 / 56 / 57
    // （见 SCHEMA_VERSION 注释）。stats_cleared 由 55 号臂加入，因此先建到
    // 55 再造数据、再升到 57，断言语义与上游测试逐条对应。
    for v in 1..=55 {
        apply_version(&conn, v, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 55).unwrap();

    conn.execute(
        "INSERT INTO request_daily (date, requests, successful, tokens) VALUES ('2026-12-12', 1, 1, 100)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO requests (ts, model, upstream_model, status, is_test, stats_cleared, total_tokens, cache_read_tokens, prompt_tokens, completion_tokens, cost_usd, origin) \
         VALUES (1765500000000, 'm1', 'm1', 200, 0, 0, 100, 20, 60, 40, 0.05, 'gateway')",
        [],
    )
    .unwrap();

    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let ip_stats: String = conn
        .query_row(
            "SELECT client_ip_stats FROM request_daily WHERE date = '2026-12-12'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(ip_stats, "[]");

    for origin_clause in ["", " AND origin = 'gateway'", " AND origin = 'local_direct'"] {
        let queries = [
            format!(
                "SELECT ts, model, upstream_model, total_tokens, cache_read_tokens, prompt_tokens, \
                 completion_tokens, (status >= 200 AND status < 300 AND error IS NULL), \
                 origin, is_stream, decode_tokens, decode_ms, decode_status, duration_ms, first_response_ms \
                 FROM requests WHERE ts >= 1765400000000 AND ts <= 1765600000000 \
                 AND is_test = 0 AND status <> 0 AND stats_cleared = 0{origin_clause}"
            ),
            format!(
                "SELECT COALESCE(SUM(CASE WHEN ts >= 1765450000000 THEN cache_read_tokens END), 0), \
                 COALESCE(SUM(CASE WHEN ts >= 1765450000000 THEN prompt_tokens END), 0) \
                 FROM requests WHERE ts >= 1765400000000 AND ts <= 1765600000000 \
                 AND is_test = 0 AND stats_cleared = 0{origin_clause}"
            ),
            format!(
                "SELECT CAST(((ts - 1765400000000) * 371) / 200000000 AS INTEGER) AS bucket, \
                 COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens, \
                 COALESCE(SUM(CASE WHEN cost_usd > 0 THEN cost_usd ELSE 0.0 END), 0.0) AS cost_usd \
                 FROM requests WHERE ts >= 1765400000000 AND ts < 1765600000000 \
                 AND is_test = 0 AND status <> 0 AND stats_cleared = 0{origin_clause} \
                 GROUP BY bucket ORDER BY bucket ASC"
            ),
        ];
        for query in queries {
            let plan: Vec<String> = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {query}"))
                .unwrap()
                .query_map([], |row| row.get(3))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert!(
                plan.iter().any(|step| {
                    step.contains("USING COVERING INDEX idx_requests_summary")
                        && step.contains("stats_cleared=?")
                }),
                "query={query}, plan={plan:?}"
            );
        }
    }
}

#[test]
fn v57_to_v58_covers_log_cleared_request_queries() {
    // 上游 v3.6.10 的「版本 52」（log_cleared 入索引）在本仓库顺延为 v58：
    // 建库到本仓库的 57（含上游 v3.6.9 的 49/50/51 → 55/56/57）再升到 SCHEMA_VERSION。
    let conn = Connection::open_in_memory().unwrap();
    let mut cleaned = 0;
    for v in 1..=57 {
        apply_version(&conn, v, &mut cleaned).unwrap();
    }
    conn.pragma_update(None, "user_version", 57).unwrap();
    migrate(&conn).unwrap();
    assert_eq!(version(&conn), SCHEMA_VERSION);

    let queries = [
        ("SELECT COUNT(*) FROM requests WHERE log_cleared = 0", "idx_requests_ts"),
        ("SELECT COUNT(*) FROM requests WHERE log_cleared = 0 AND ts >= 1765400000000", "idx_requests_ts"),
        ("SELECT COUNT(*) FROM requests WHERE status = 0 AND log_cleared = 0", "idx_requests_status"),
        ("SELECT model, COUNT(*) FROM requests WHERE log_cleared = 0 AND model <> '' GROUP BY model", "idx_requests_model_ts"),
        ("SELECT upstream_model, COUNT(*) FROM requests WHERE log_cleared = 0 AND upstream_model <> '' GROUP BY upstream_model", "idx_requests_upstream_model_ts"),
        ("SELECT provider, COUNT(*) FROM requests WHERE log_cleared = 0 AND provider <> '' GROUP BY provider", "idx_requests_provider_ts"),
        ("SELECT client, MAX(row_id), COUNT(*) FROM requests WHERE log_cleared = 0 GROUP BY client", "idx_requests_client_ts"),
        ("SELECT api_key_source, api_key_id, COUNT(*) FROM requests WHERE log_cleared = 0 GROUP BY api_key_source, api_key_id", "idx_requests_api_key_ts"),
        ("SELECT COUNT(*) FROM requests WHERE log_cleared = 0 AND status >= 200 AND status < 300 AND error IS NULL AND ts >= 1765400000000", "idx_requests_ok_ts"),
        ("SELECT COUNT(*) FROM requests WHERE log_cleared = 0 AND status <> 0 AND (status < 200 OR status >= 300 OR error IS NOT NULL) AND ts >= 1765400000000", "idx_requests_failed_ts"),
        ("SELECT COUNT(*) FROM requests WHERE log_cleared = 0 AND is_stream = 0 AND ts >= 1765400000000", "idx_requests_non_stream_ts"),
    ];
    for (query, expected_index) in queries {
        let plan: Vec<String> = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {query}"))
            .unwrap()
            .query_map([], |row| row.get(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(
            plan.iter().any(|step| step.contains("USING COVERING INDEX") && step.contains(expected_index)),
            "query={query}, expected={expected_index}, plan={plan:?}"
        );
    }
}
