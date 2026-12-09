use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::install::{self, InstalledPack, PackRegistry};

pub(super) fn unavailable_reason(pack: &InstalledPack) -> Option<String> {
    super::support::legacy_reason(pack)
        .or_else(|| builtin_channel_reason(pack))
        .or_else(|| suspended_reason(pack))
}

/// A2A-PLATFORM S-09-IMPL
/// 非官方签名的包声明「内置通道」provider 时的拒绝原因。
///
/// 判据是 `InstalledPack::signed`：该字段只在 `install::verify_signature` 用
/// 内置 `OFFICIAL_PUBKEYS` 验签通过后置为 true；旧记录缺省 false，按非官方
/// 处理（失败关闭）。官方签名包直接返回 `None`，行为不变。
///
/// 内置通道清单在 `providers::availability::BUILTIN_CHANNEL_IDS` 与
/// `custom-` 前缀，不在本文件重复维护。
pub(super) fn builtin_channel_conflict(pack: &InstalledPack, provider: &str) -> Option<String> {
    if pack.signed {
        return None;
    }
    crate::server::core::providers::availability::is_builtin_channel(provider).then(|| {
        format!(
            "该 provider「{provider}」属于内置通道，第三方插件不得声明；请从插件包「{}」的清单中移除它后重新安装。",
            pack.id
        )
    })
}

/// 包清单里第一个内置通道冲突；用于把整包标成不可用。
fn builtin_channel_reason(pack: &InstalledPack) -> Option<String> {
    pack.manifest_providers
        .iter()
        .find_map(|provider| builtin_channel_conflict(pack, provider.id.as_str()))
}

pub(super) fn suspended_reason(pack: &InstalledPack) -> Option<String> {
    if super::support::installed_state(pack) != super::PackSupportState::Supported || pack.manifest_providers.is_empty()
        || pack.manifest_providers.iter().any(|provider|
            !crate::server::core::providers::availability::is_suspended(provider.id.as_str())) {
        return None;
    }
    if pack.manifest_providers.iter().all(|provider|
        crate::server::core::providers::availability::is_replaced_by_template(provider.id.as_str())) {
        return Some("Cline 订阅池已改为软件内置「Cline Pass」API 模板，无需再安装或运行此插件；请前往「添加账号 → API 模板」使用 Cline Pass。".into());
    }
    Some("插件文件已安装，但该提供商目前暂停开放，不会启动或参与转发；恢复开放后可重新启用。".into())
}

/// 本体保留身份（安装阶段、按 id 判定）。
///
/// 这里只覆盖订阅身份：安装校验能看到清单，但拿不到签名状态。需要区分
/// 「官方签名 / 第三方」的内置通道规则在 [`builtin_channel_conflict`]，
/// 它在拿到 `InstalledPack` 之后才判。
pub(super) fn reserved(id: &str) -> bool {
    crate::server::core::providers::availability::BUILTIN_SUBSCRIPTION_IDS.contains(&id)
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProviderCategory {
    #[default]
    Agent,
    Web,
}

pub(super) fn category(dir: &Path) -> ProviderCategory {
    std::fs::read_to_string(dir.join("pack.json")).ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|manifest| manifest.get("provider_category").cloned())
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

pub(super) fn owners(registry: &PackRegistry) -> BTreeMap<String, String> {
    owners_with(registry, None)
}

pub(super) fn owners_with(registry: &PackRegistry, prepared: Option<&InstalledPack>) -> BTreeMap<String, String> {
    owners_using(registry, prepared, &super::script::package_for_provider)
}

pub(super) fn display_owners(registry: &PackRegistry, scripts: &std::collections::HashMap<String, String>) -> BTreeMap<String, String> {
    owners_using(registry, None, &|provider| scripts.get(provider).cloned())
}

fn owners_using(registry: &PackRegistry, prepared: Option<&InstalledPack>, script_owner: &impl Fn(&str) -> Option<String>) -> BTreeMap<String, String> {
    let mut owners = BTreeMap::new();
    // 已安装的 WASM 保留归属，停用或加载失败不切换到另一执行体。
    for pack in &registry.packs {
        let prepared = prepared.filter(|item| item.id == pack.id);
        let source = prepared.unwrap_or(pack);
        let supported = prepared.map(|pack| pack.entry.ends_with(".wasm"))
            .unwrap_or_else(|| super::support::installed_state(pack) == super::PackSupportState::Supported);
        if !supported { continue; }
        for provider in source.manifest_providers.iter().map(|item| item.id.as_str()) {
            // A2A-PLATFORM S-09-IMPL：非官方包声明的内置通道 id 不进入所有权表，
            // bootstrap 的 allowed_providers 与适配器登记都会因此跳过它们。
            if !reserved(provider) && !crate::server::core::providers::availability::is_suspended(provider)
                && script_owner(provider).is_none()
                && builtin_channel_conflict(source, provider).is_none() {
                owners.insert(provider.to_string(), pack.id.clone());
            }
        }
    }
    owners
}

pub(super) fn overridden_by(owners: &BTreeMap<String, String>, pack: &str, provider: &str) -> Option<String> {
    super::script::package_for_provider(provider)
        .or_else(|| owners.get(provider).cloned())
        .filter(|owner| owner != pack)
}

pub(super) fn declared_ids(pack: &InstalledPack) -> Vec<String> {
    let dir = install::plugins_dir().join(&pack.id).join(&pack.version);
    install::read_manifest(&dir).map(|manifest| manifest.providers)
        .unwrap_or_else(|_| pack.manifest_providers.clone())
        .into_iter().map(|provider| provider.id.0).collect()
}

