//! 旧文件迁移的公共工具：把已迁过的旧文件**改名**（或**快照**）成备份。
//!
//! 两个入口，语义只差「原文件留不留」：
//!   - [`backup_legacy_file`]：**改名**。旧文件从原路径消失，`.migrated` 顶上它的
//!     位置。其余六项用它；
//!   - [`copy_legacy_file`]：**拷贝**。原文件留在原处，另写一份 `.migrated`。
//!     **只有网关配置**（`db::migrate::config`）用它：回滚到上游那个只认
//!     `config.json` 的旧二进制时，原文件必须在（完整论证见那个模块头的
//!     「回滚时原文件必须在」一节）。
//! 命名 / 碰撞 / 编码 / 失败这四套规则只在本文写一次——散在各项里各写一遍必然
//! 出现两种口径（见下面各段的论证）。

use std::path::{Path, PathBuf};

use crate::server::logging;

/// 备份（**改名**）一个已迁移的旧文件，返回改名后的路径。
///
/// 目标名是 `{原文件名}.migrated`（`accounts.json` → `accounts.json.migrated`）；
/// 若该名字已被占用，改用 `{原文件名}.migrated-{epoch秒}`。
///
/// ── 为什么是改名而不是删除 ──────────────────────────────────
/// 迁移是**不可逆**的数据搬运：库里的行一旦与旧文件对不上，没有第二份可供
/// 交叉验证。把旧文件留在原地（只是换个名字）意味着用户任何时候都能拿它
/// 回退或人工核对；代价只是配置目录里多几个 `.migrated` 文件。删除是不可逆
/// 动作，而迁移本身还没有经过长时间验证 —— 这个阶段绝不能删数据。
///
/// ── 为什么改名而不是拷贝（网关配置除外）─────────────────────
/// 改名是同一个文件系统内的元数据操作（原子、不产生第二份数据，也不占双份
/// 空间：`requests.jsonl` 动辄几十 MB）；拷贝要为每个旧文件再写一遍全部字节，
/// 且拷贝完成后「删原文件」又是一次不可逆动作。改名一步到位，也顺带保证了
/// 「同一个旧文件不会被迁移两次」—— 第二次启动时它在原路径上已经不存在了。
/// **例外**是网关配置（[`copy_legacy_file`]）：`config.json` 有一个本仓控制
/// 不了的读者 —— 回滚时换回去的上游二进制只认这个文件名。那个文件很小
/// （一份 JSON，几 KB），多留一份的代价可以忽略，而改名会让「回滚一次 =
/// 账号 / 提供商 / 白名单全丢」。
///
/// ── 时间戳后缀的碰撞分析 ────────────────────────────────────
/// `-{epoch秒}` 只在前一个快照同名时才会用到。改名这一路**走不到**它：第一次
/// 已经把文件改名走了，第二次连 `is_file()` 都过不了。拷贝这一路则**真的会**
/// 走到：库被重置（`configMigrated` 标记随库一起消失）之后再次导入时，
/// `config.json.migrated` 已在，于是这次写 `config.json.migrated-{秒}`，
/// **不覆盖**上一份快照 —— 那正是想要的：快照是「迁移那一刻」的凭证，后来的
/// 迁移不该把它冲掉。同一秒内对同一文件拷两次会撞在同一秒（后一次覆盖前一次），
/// 但两次的内容是同一份原文件，覆盖没有损失。不同迁移项的旧文件名互不相同，
/// 因此项间不可能撞。故不做「再撞就加序号」的第三层：那是几乎走不到的分支
/// （本项目对死代码的取向是明写理由而不是留着）。
///
/// 返回 `None` 的两种情形：**文件不存在**（正常路径 —— 已经迁过或本来就没有），
/// 以及**改名失败**（跨设备、权限不足、目标被占用）。后者是异常，会打一行
/// 控制台警告；它是非致命的：数据还在原处，表里的导入已完成，且下次启动会
/// 因为「表非空」而跳过，不会重复导入。
///
/// 名字用 `OsString` 拼而不是 `to_str()`：Windows 上的路径不保证是合法 UTF-8，
/// 对这类名字 `to_str()` 返回 `None`，会让备份整个失效（而它的数据是好的）。
/// 拼接本身与编码无关，按字节/宽字符接上去即可。
///
/// 调用点：账号 / 事件日志 / 请求明细 / 请求聚合 / 调试报文 / 桌面设置六项。
/// 网关配置走 [`copy_legacy_file`]（理由见上）。它必须**先于**任何一个调用点
/// 写对：改名碰撞、编码、失败语义都是容易踩的地方，散在每个迁移项里各写一遍
/// 必然有两种口径。
pub(super) fn backup_legacy_file(path: &Path) -> Option<PathBuf> {
    if !path.is_file() {
        return None;
    }
    let target = snapshot_target(path)?;
    match std::fs::rename(path, &target) {
        Ok(()) => Some(target),
        Err(error) => {
            logging::console_line(
                "[Storage]",
                &format!("⚠️  旧文件改名失败（数据保留在原处）: {} → {} ({error})", path.display(), target.display()),
            );
            None
        }
    }
}

/// 快照（**拷贝**）一个已迁移的旧文件，**保留原文件**，返回快照路径。
///
/// 目标名与 [`backup_legacy_file`] 同一套规则（含碰撞后缀）。唯一差别是不用
/// `std::fs::rename` 而用 `std::fs::copy`：原文件留在原处不动。
///
/// ── 为什么网关配置这一项必须留原文件 ────────────────────────
/// `{config_dir}/config.json` 是**上游二进制唯一的配置来源**：它不认识统一库，
/// 回滚之后只会读这个文件名。原文件被迁走 ⇒ 回滚后它见不到配置文件 ⇒ 以空
/// 配置正常启动（不报错、不提示），用户的账号 / 提供商 / 白名单静默消失。
/// 所以这一项做的是「快照 + 保留原处」：新版本不再读它（库里的 `configMigrated`
/// 标记是权威判据，见 `db::migrate::config`），旧版本随时能拿走。
///
/// ── 为什么拷贝之后要核对字节数 ──────────────────────────────
/// `fs::copy` 出错会返回 `Err`，但「写了一半」的中间态在断电 / 磁盘满时仍可能
/// 留在目标文件里（本函数返回 `None` 之后，那个文件就成了半截快照）。所以拿
/// 源文件长度对一遍：对不上就把这次写出来的目标删掉再返回 `None` —— 宁可没有
/// 快照（下次启动会重试），也不留一份看着像、实则半截的 `.migrated`。
pub(super) fn copy_legacy_file(path: &Path) -> Option<PathBuf> {
    if !path.is_file() {
        return None;
    }
    let target = snapshot_target(path)?;
    let expected = std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
    match std::fs::copy(path, &target) {
        Ok(copied) if copied == expected => Some(target),
        Ok(copied) => {
            let _ = std::fs::remove_file(&target);
            logging::console_line(
                "[Storage]",
                &format!(
                    "⚠️  旧文件快照不完整（{copied}/{expected} 字节，已丢弃）: {} → {}",
                    path.display(),
                    target.display()
                ),
            );
            None
        }
        Err(error) => {
            logging::console_line(
                "[Storage]",
                &format!("⚠️  旧文件快照失败（原文件保留在原处）: {} → {} ({error})", path.display(), target.display()),
            );
            None
        }
    }
}

/// 快照的**规范名**：`{原文件名}.migrated`（不带碰撞后缀）。
///
/// 迁移项判「本项有没有快照」时用它（`db::migrate::config::legacy_file`）：
/// 那个判据只认规范名 —— 带时间戳的那一份是「同一份文件的第二张快照」，它在不在
/// 不影响「迁过没有」。
pub(super) fn snapshot_path(path: &Path) -> Option<PathBuf> {
    let name = path.file_name()?.to_os_string();
    let mut target_name = name;
    target_name.push(".migrated");
    Some(path.with_file_name(target_name))
}

/// 本次实际要写的快照路径：规范名已被占用时退到
/// `{原文件名}.migrated-{epoch秒}`（碰撞分析见 [`backup_legacy_file`]）。
fn snapshot_target(path: &Path) -> Option<PathBuf> {
    let target = snapshot_path(path)?;
    if !target.exists() {
        return Some(target);
    }
    // epoch 秒取整：够区分「不是同一次运行」，也不需要毫秒精度
    let stamp = logging::now_ms() / 1000;
    let name = path.file_name()?.to_os_string();
    let mut stamped = name;
    stamped.push(format!(".migrated-{stamp}"));
    Some(path.with_file_name(stamped))
}
