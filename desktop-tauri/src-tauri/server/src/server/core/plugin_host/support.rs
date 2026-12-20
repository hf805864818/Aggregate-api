//! A2A-PLATFORM S-11-IMPL
//! 插件执行策略的三个开关 —— 语义收口在这一段，读取点不各自解释默认值。
//!
//! ## 三个环境变量各管什么
//!
//! | 环境变量 | 管什么 | 默认值 | 生效点 |
//! |---|---|---|---|
//! | `AGENT2API_ALLOW_NATIVE_PACKS` | 是否允许**旧式本地原生包**（入口不是 `.wasm`，在宿主进程或独立进程里执行）被加载。它只管「包形态」，不管签名。 | 未设置 / `0` = 只允许 WASM | `require_wasm` / `installed_state` |
//! | `AGENT2API_ALLOW_EXEC` | 是否允许 WASM 插件调用宿主提供的**本地执行能力**（`native.helpers.v1`、拉起本机二进制 / CLI）。它只管「执行权限」，不管包形态与签名。 | 未设置 / `0` = 拒绝本地执行 | 插件 capabilities 判定与 lifecycle 启动参数 |
//! | `AGENT2API_ALLOW_UNSIGNED_PLUGINS` | 是否允许安装并启动**未带官方签名**（`SignatureState::Unsigned`）的包。`Invalid` 始终拒绝。它只管「信任等级」。 | 未设置 / `0` = 只允许官方签名包 | 安装校验与启动复核共用 |
//!
//! 三者相互独立、按 AND 组合：任一开关关闭，对应能力就不可用。**不要**用其中
//! 一个代替另一个 —— 例如「允许未签名包」不等于「允许它执行本地命令」。
//!
//! ## 怎么避免「装得上但起不来」
//!
//! 1. 安装校验（清单 + 签名）与启动检查（形态 + 执行权限 + 签名复核）必须用
//!    同一组判定函数与同一组默认值；默认值只在本文件定义一次。
//! 2. 安装前就用最终启动条件判一次。不满足时在安装阶段返回可执行错误（指出
//!    是哪个环境变量、需要什么取值、改完要重启），不要先写注册表再等启动失败。
//! 3. 已经装好的包在启动时被策略挡住，状态要显示为「策略阻止」并带环境变量名，
//!    不要归到 `LegacyUnsupported` —— 后者会把用户引向「重装插件」，
//!    解决不了策略问题。
//! 4. 升级安装时保留旧包记录与账号；策略变化只影响下一次启动，不删数据。
//!
//! 本文件只放常量与说明，不读取环境变量：读取点（安装、启动、界面文案）都
//! 应引用同一组常量，避免一边默认开、一边默认关。
//!
//! 现状说明：当前主线里 `AGENT2API_ALLOW_NATIVE_PACKS` 与
//! `AGENT2API_ALLOW_EXEC` 还没有读取点（`native_allowed()` 尚未落地），
//! `ALLOW_UNSIGNED_PLUGINS` 由安装入口的 `require_signed` 参数表达。下面写的
//! 是接线时必须遵守的契约，不是对现状的描述；接线时把默认值收在这里，别在
//! 调用点另写一份。

use agent2api_provider_protocol as proto;
use serde::Serialize;

use super::install::{self, InstalledPack};

/// `AGENT2API_ALLOW_NATIVE_PACKS`：是否允许旧式本地原生包。
#[allow(dead_code)]
pub(super) const ALLOW_NATIVE_PACKS_ENV: &str = "AGENT2API_ALLOW_NATIVE_PACKS";
/// `AGENT2API_ALLOW_EXEC`：是否允许插件调用本地执行能力。
#[allow(dead_code)]
pub(super) const ALLOW_EXEC_ENV: &str = "AGENT2API_ALLOW_EXEC";
/// `AGENT2API_ALLOW_UNSIGNED_PLUGINS`：是否允许安装并启动未签名包。
#[allow(dead_code)]
pub(super) const ALLOW_UNSIGNED_PLUGINS_ENV: &str = "AGENT2API_ALLOW_UNSIGNED_PLUGINS";

pub(super) const LEGACY_REASON: &str = "这个插件是旧式本地原生包（入口不是 .wasm），当前版本只运行 WASM 插件。请到「插件」页安装同名 WASM 版本；原有账号与配置会保留，不需要重新添加。若 WASM 版本已安装，请先卸载旧包再重启应用。";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PackSupportState {
    Supported,
    LegacyUnsupported,
}

pub(super) fn require_wasm(manifest: &proto::PackManifest) -> Result<(), String> {
    if super::wasm::manifest::is_wasm(manifest) {
        Ok(())
    } else {
        Err(LEGACY_REASON.to_string())
    }
}

pub(crate) fn installed_state(pack: &InstalledPack) -> PackSupportState {
    let dir = install::plugins_dir().join(&pack.id).join(&pack.version);
    if super::pack_view::is_wasm_pack(&dir, &pack.entry) {
        PackSupportState::Supported
    } else {
        PackSupportState::LegacyUnsupported
    }
}

pub(super) fn legacy_reason(pack: &InstalledPack) -> Option<String> {
    (installed_state(pack) == PackSupportState::LegacyUnsupported)
        .then(|| LEGACY_REASON.to_string())
}
