//! 编进二进制的商店归档副本（内置兜底）。
//!
//! ── 为什么需要它 ────────────────────────────────────────────
//! 目标网络里 `raw.githubusercontent.com` 会被 RST（`curl: (56) Recv failure`），
//! 而 jsDelivr 这类 CDN 对 `packs/*.zip` 会 **301 跳回 raw** —— 也就是
//! 「目录（`index.json`）可能读得到，归档一定下不下来」。iPhone 上又没有
//! 「把 zip 拷进沙箱 `plugin-store/packs/`」这条顺手路，于是「能不能装上」
//! 全压在归档这一跳上。
//!
//! 所以把归档**字节**编进二进制：远端下载失败、或商店目录里根本没有这个文件时，
//! 用同一份内置字节顶上（见 `store::read_archive`）。
//!
//! ── 内置的是字节，不是信任 ──────────────────────────────────
//! 取到内置字节之后仍然按**目录条目登记的 `sha256`** 校验
//! （`store::verify_archive_digest`）。不一致一律拒绝安装，一个字节都不落盘。
//! 也就是说：内置只解决「拿不到」，不解决「信任谁」—— 谁签的、摘要多少，
//! 仍然由目录条目与签名决定。
//!
//! ── 换包 ────────────────────────────────────────────────────
//! 1. 把新 zip 放进 `server/assets/plugin-store/packs/`；
//! 2. 在下面的表里加一行（名字必须是 **文件名**，与 `index.json` 里
//!    `archive` 的最后一段逐字一致）；
//! 3. `platform/plugin-store/build-wasm-plugin.py --check` 会比对
//!    `platform/plugin-store/packs/` 与这里的副本是否逐字节相同。
//!
//! 大小不是问题：三个示例包合计不到 3 KiB，比一条日志还小。

/// 归档文件名 → 编进二进制的字节。
///
/// 键是**文件名**而不是完整 URL：同一条目既可能用远端 `https://…/packs/x.zip`，
/// 也可能用商店目录内的相对路径 `packs/x.zip`，两种写法的最后一段都是同一个名字。
const PACKS: &[(&str, &[u8])] = &[
    (
        "example-hello-0.1.0.zip",
        include_bytes!("../../../../assets/plugin-store/packs/example-hello-0.1.0.zip"),
    ),
    (
        "example-echo-0.2.1.zip",
        include_bytes!("../../../../assets/plugin-store/packs/example-echo-0.2.1.zip"),
    ),
    (
        "example-echo-live-0.1.0.zip",
        include_bytes!("../../../../assets/plugin-store/packs/example-echo-live-0.1.0.zip"),
    ),
    // 定时任务脚本包（`target: task-script`）：装的不是 wasm 提供商，而是「定时任务」
    // 页里能配 cron 真跑的脚本插件（见 `store::install_task_entry`）。
    // 它在 `index.json` 里是一条普通条目，所以归档这一跳同样需要内置副本 ——
    // 手机端没有「把 zip 拷进沙箱」这条路。
    (
        "key-expiry-watch-1.0.0.zip",
        include_bytes!("../../../../assets/plugin-store/packs/key-expiry-watch-1.0.0.zip"),
    ),
    // 3.6.8 补的四条纯本地定时任务插件（文本工具箱 / 用量日报 / 渠道配置体检 / 定时提醒）。
    // 它们的 `permissions.domains` 都是空数组 —— 断网、没账号、没有桌面端也跑得起来，
    // 但「装得上」这一跳仍然需要内置副本：手机端没有「把 zip 拷进商店目录」这条路。
    (
        "text-tools-1.0.0.zip",
        include_bytes!("../../../../assets/plugin-store/packs/text-tools-1.0.0.zip"),
    ),
    (
        "usage-digest-1.0.0.zip",
        include_bytes!("../../../../assets/plugin-store/packs/usage-digest-1.0.0.zip"),
    ),
    (
        "channel-check-1.0.0.zip",
        include_bytes!("../../../../assets/plugin-store/packs/channel-check-1.0.0.zip"),
    ),
    (
        "reminder-ping-1.0.0.zip",
        include_bytes!("../../../../assets/plugin-store/packs/reminder-ping-1.0.0.zip"),
    ),
];

/// 按归档文件名取内置副本。没有命中返回 `None`（调用方保持原有报错）。
pub(super) fn archive(file_name: &str) -> Option<&'static [u8]> {
    PACKS
        .iter()
        .find(|(name, _)| *name == file_name)
        .map(|(_, bytes)| *bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 表里每个条目都应该取得到字节，且不是空文件（空模块的坑不能再踩一次）。
    #[test]
    fn every_bundled_pack_is_present_and_non_empty() {
        for &(name, bytes) in PACKS {
            assert!(archive(name).is_some(), "{name} 应该能从内置表取到");
            assert!(bytes.len() > 8, "{name} 不能是空模块（{} 字节）", bytes.len());
            assert!(bytes.starts_with(b"PK\x03\x04"), "{name} 应该是 zip");
        }
    }

    #[test]
    fn unknown_name_returns_none() {
        assert!(archive("not-a-bundled-pack.zip").is_none());
        assert!(archive("").is_none());
    }
}
