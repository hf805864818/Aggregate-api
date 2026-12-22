use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::Value;

const PI_CODING_AGENT: &str = "@earendil-works/pi-coding-agent";
const PI_AI: &str = "@earendil-works/pi-ai";
const LEGACY_PI_CODING_AGENT: &str = "@mariozechner/pi-coding-agent";
const LEGACY_PI_AI: &str = "@mariozechner/pi-ai";
const HOST_PROVIDED_PEERS: &[&str] = &[
    "@opencode/plugin",
    PI_CODING_AGENT,
    PI_AI,
    LEGACY_PI_CODING_AGENT,
    LEGACY_PI_AI,
];

/// 清单里明确声明的入口（exports / main），不含任何猜测出来的兜底路径。
pub(super) fn declared_entries(package: &Value) -> Vec<String> {
    fn pick(value: &Value) -> Option<&str> {
        value.as_str().or_else(|| ["import", "default", "node", "require", "bun"].iter()
            .find_map(|key| value.get(*key).and_then(pick)))
    }
    [package.get("exports").and_then(|exports| exports.get("./server")).and_then(pick), package["main"].as_str(),
        package.get("exports").and_then(|exports| exports.get(".")).and_then(pick), package.get("exports").and_then(pick)]
        .into_iter().flatten().map(str::to_string).collect()
}

pub(super) fn entries(package: &Value) -> Vec<String> {
    let mut paths = declared_entries(package);
    paths.extend(
        [
            "server.ts", "server.tsx", "server.js", "server.mjs", "server.cjs",
            "index.ts", "index.tsx", "index.js", "index.mjs", "index.cjs",
        ]
        .iter()
        .map(|path| path.to_string()),
    );
    paths
}

fn is_script_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "ts" | "tsx" | "js" | "mjs" | "cjs"))
}

fn safe_in_package(directory: &Path, relative: &str) -> Option<PathBuf> {
    let clean = relative.trim().strip_prefix("./").unwrap_or(relative.trim());
    if clean.is_empty() || clean.contains([':', '\\']) {
        return None;
    }
    let path = Path::new(clean);
    if !path.components().all(|part| matches!(part, Component::Normal(_))) {
        return None;
    }
    Some(directory.join(path))
}

fn dir_has_extension_script(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && is_script_file(&path) {
            return true;
        }
        if path.is_dir() {
            let name = entry.file_name();
            if matches!(name.to_string_lossy().as_ref(), "node_modules" | ".git") {
                continue;
            }
            if let Ok(children) = std::fs::read_dir(&path) {
                if children.flatten().any(|child| child.path().is_file() && is_script_file(&child.path())) {
                    return true;
                }
            }
        }
    }
    false
}

fn declares_pi_sdk(package: &Value) -> bool {
    ["dependencies", "peerDependencies"].iter().any(|key| {
        package[*key].as_object().is_some_and(|deps| {
            deps.keys().any(|name| {
                name.starts_with("@earendil-works/pi-") || name.starts_with("@mariozechner/pi-")
            })
        })
    })
}

pub(super) fn is_pi_package(directory: &Path, package: &Value) -> bool {
    if package["pi"].is_object() {
        return true;
    }
    if package["keywords"]
        .as_array()
        .is_some_and(|items| items.iter().any(|item| item.as_str() == Some("pi-package")))
    {
        return true;
    }
    if ["dependencies", "peerDependencies"].iter().any(|key| {
        package[*key]
            .as_object()
            .is_some_and(|deps| deps.contains_key(PI_CODING_AGENT) || deps.contains_key(LEGACY_PI_CODING_AGENT))
    }) {
        return true;
    }
    if declared_entries(package).is_empty()
        && !entries(package)
            .into_iter()
            .any(|entry| safe_in_package(directory, &entry).is_some_and(|path| path.is_file()))
        && dir_has_extension_script(&directory.join("extensions"))
    {
        return true;
    }
    false
}

pub(super) fn has_valid_entry(directory: &Path, package: &Value) -> bool {
    if entries(package)
        .into_iter()
        .any(|entry| safe_in_package(directory, &entry).is_some_and(|path| path.is_file()))
    {
        return true;
    }
    if !is_pi_package(directory, package) {
        return false;
    }
    if let Some(extensions) = package.get("pi").and_then(|pi| pi.get("extensions")).and_then(Value::as_array) {
        for item in extensions {
            let Some(raw) = item.as_str().map(str::trim) else { continue };
            if raw.is_empty() || raw.starts_with('!') {
                continue;
            }
            if let Some(target) = safe_in_package(directory, raw) {
                if (target.is_file() && is_script_file(&target))
                    || (target.is_dir() && dir_has_extension_script(&target))
                {
                    return true;
                }
            }
        }
    }
    dir_has_extension_script(&directory.join("extensions"))
}

pub(super) fn pi_runtime_dir() -> PathBuf {
    super::root().join("pi-runtime")
}

fn pi_runtime_ready(dir: &Path) -> bool {
    dir.join(".agent2api-pi-runtime").is_file()
        && dir.join("node_modules").join("@earendil-works").join("pi-coding-agent").join("package.json").is_file()
}

fn package_bundles_pi(directory: &Path) -> bool {
    directory.join("node_modules").join("@earendil-works").join("pi-coding-agent").join("package.json").is_file()
}

// A2A-MOBILE-DEPS-FIX: 手机端内置 QuickJS 不能 fork/exec 包管理器，也不能在安装时联网补全依赖。
// 判定只看包内实际提供的必需依赖；可选依赖缺失不冒充安装失败，原生/桌面平台继续使用 Bun。
pub(super) fn is_embedded_engine(executable: &Path) -> bool {
    executable.to_string_lossy().starts_with("<embedded>")
}

fn required_package_dependencies(manifest: &Value) -> Vec<String> {
    let mut names: Vec<String> = manifest.get("dependencies").and_then(Value::as_object)
        .map(|deps| deps.keys().cloned().collect()).unwrap_or_default();
    if let Some(peers) = manifest.get("peerDependencies").and_then(Value::as_object) {
        let optional_peers = manifest.get("peerDependenciesMeta").and_then(Value::as_object);
        for name in peers.keys() {
            let optional = optional_peers.and_then(|meta| meta.get(name)).and_then(|v| v.get("optional")).and_then(Value::as_bool).unwrap_or(false);
            if !optional && !HOST_PROVIDED_PEERS.contains(&name.as_str()) && !names.contains(name) {
                names.push(name.clone());
            }
        }
    }
    names.sort();
    names
}

fn has_declared_dependencies(manifest: &Value) -> bool {
    ["dependencies", "optionalDependencies", "peerDependencies"].iter().any(|key| {
        manifest.get(*key).and_then(Value::as_object).is_some_and(|deps| deps.keys().any(|name| {
            *key != "peerDependencies" || !HOST_PROVIDED_PEERS.contains(&name.as_str())
        }))
    })
}

fn package_dependency_present(directory: &Path, name: &str) -> bool {
    let path = Path::new(name);
    if name.is_empty() || name.contains(['\\', ':']) || !path.components().all(|part| matches!(part, Component::Normal(_))) {
        return false;
    }
    directory.join("node_modules").join(path).join("package.json").is_file()
}

fn missing_bundled_dependencies(directory: &Path, manifest: &Value) -> Vec<String> {
    required_package_dependencies(manifest).into_iter()
        .filter(|name| !package_dependency_present(directory, name)).collect()
}

// 构建产物可能已把声明依赖内联进单文件，并不随包携带 node_modules。
// 只有从入口沿静态相对导入能读完、且没有外部裸模块（node:/bun: 等内置模块另由运行时判定）时才视为自包含。
fn quoted_module_specifiers(source: &str) -> Vec<String> {
    fn ends_keyword(text: &str, key: &str) -> bool {
        text.strip_suffix(key).is_some_and(|head| head.chars().next_back().is_none_or(|ch| !(ch.is_alphanumeric() || ch == '_' || ch == '$')))
    }
    let bytes = source.as_bytes();
    let mut specs = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        // 注释、模板字符串里的示例字符串不是导入；跳过它们，避免把注释误判成外部依赖。
        if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' && (i == 0 || bytes[i - 1] != b'\\') {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' { i += 1; }
            continue;
        }
        if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') { i += 1; }
            i = (i + 2).min(bytes.len());
            continue;
        }
        if bytes[i] == b'`' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' { i += 2; continue; }
                if bytes[i] == b'`' { i += 1; break; }
                i += 1;
            }
            continue;
        }
        let quote = bytes[i];
        if quote != b'"' && quote != b'\'' { i += 1; continue; }
        let start = i + 1;
        let mut j = start;
        let mut escaped = false;
        while j < bytes.len() {
            let byte = bytes[j];
            if escaped { escaped = false; j += 1; continue; }
            if byte == b'\\' { escaped = true; j += 1; continue; }
            if byte == quote || byte == b'\n' || byte == b'\r' { break; }
            j += 1;
        }
        if j >= bytes.len() || bytes[j] != quote { i += 1; continue; }
        let spec = &source[start..j];
        let before = source[..i].trim_end();
        let eligible = ends_keyword(before, "from") || ends_keyword(before, "import") || before.strip_suffix('(').is_some_and(|call| {
            let call = call.trim_end();
            ends_keyword(call, "require") || ends_keyword(call, "import")
        });
        if eligible && !spec.is_empty() && !spec.chars().any(char::is_whitespace) { specs.push(spec.to_string()); }
        i = j + 1;
    }
    specs
}

fn external_bare_specifier(spec: &str) -> bool {
    if spec.starts_with('.') || spec.starts_with('/') || spec.starts_with('#')
        || ["node:", "bun:", "file:", "data:", "http:", "https:"].iter().any(|prefix| spec.starts_with(*prefix)) {
        return false;
    }
    true
}

fn static_entry_self_contained(directory: &Path, manifest: &Value) -> bool {
    let root = match std::fs::canonicalize(directory) { Ok(root) => root, Err(_) => return false };
    let mut queue: Vec<PathBuf> = Vec::new();
    for entry in declared_entries(manifest) {
        if let Some(path) = safe_in_package(&root, &entry) {
            if path.is_file() { queue.push(path); }
        }
    }
    if queue.is_empty() { return false; }
    let mut visited = std::collections::HashSet::new();
    while let Some(path) = queue.pop() {
        let path = match std::fs::canonicalize(&path) { Ok(path) if path.starts_with(&root) && path.is_file() => path, _ => return false };
        if !visited.insert(path.clone()) { continue; }
        let ext = path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase();
        if !matches!(ext.as_str(), "js" | "mjs" | "cjs") { return false; }
        let Ok(source) = std::fs::read_to_string(&path) else { return false };
        for spec in quoted_module_specifiers(&source) {
            if external_bare_specifier(&spec) { return false; }
            if !(spec.starts_with("./") || spec.starts_with("../")) { continue; }
            let bare = spec.split(['?', '#']).next().unwrap_or(spec.as_str());
            let base = path.parent().unwrap_or(&root).join(bare);
            let mut candidates = vec![base.clone()];
            for suffix in [".js", ".mjs", ".cjs", "/index.js", "/index.mjs", "/index.cjs"] {
                candidates.push(PathBuf::from(format!("{}{}", base.to_string_lossy(), suffix)));
            }
            let Some(found) = candidates.into_iter().find(|candidate| candidate.is_file()) else { return false };
            queue.push(found);
        }
    }
    true
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum DependencyPlan {
    Satisfied,
    Install,
    EmbeddedNeedsInstall(Vec<String>),
    Incomplete(Vec<String>),
}

pub(super) fn dependency_plan(directory: &Path, manifest: &Value, installed_marker: bool, embedded: bool) -> DependencyPlan {
    if !has_declared_dependencies(manifest) { return DependencyPlan::Satisfied; }
    let missing = missing_bundled_dependencies(directory, manifest);
    // 自包含产物无需 node_modules；即使有历史安装标记也可以跳过包管理器。
    if embedded && !missing.is_empty() && static_entry_self_contained(directory, manifest) {
        return DependencyPlan::Satisfied;
    }
    if installed_marker {
        return if missing.is_empty() { DependencyPlan::Satisfied } else { DependencyPlan::Incomplete(missing) };
    }
    if missing.is_empty() {
        // 已带齐必需依赖（或只声明可选依赖）时不启动包管理器；手机端不联网补可选依赖。
        let modules = directory.join("node_modules").is_dir();
        return if embedded || modules { DependencyPlan::Satisfied } else { DependencyPlan::Install };
    }
    if embedded { DependencyPlan::EmbeddedNeedsInstall(missing) }
    else if directory.join("node_modules").is_dir() { DependencyPlan::Incomplete(missing) }
    else { DependencyPlan::Install }
}

async fn run_bun_install(executable: &Path, directory: &Path, timeout_error: &str, fail_error: &str) -> Result<(), String> {
    if is_embedded_engine(executable) {
        return Err("当前网关使用内置脚本引擎，无法运行外部包管理器；请选用已打包依赖的兼容插件".into());
    }
    let mut command = tokio::process::Command::new(executable);
    command
        .args(["install", "--production", "--ignore-scripts", "--no-progress", "--no-env-file"])
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    for (key, _) in std::env::vars_os() {
        let upper = key.to_string_lossy().to_ascii_uppercase();
        if upper.contains("TOKEN")
            || upper.contains("SECRET")
            || upper.contains("PASSWORD")
            || upper.contains("API_KEY")
            || matches!(upper.as_str(), "NODE_OPTIONS" | "BUN_OPTIONS" | "NPM_CONFIG_USERCONFIG")
        {
            command.env_remove(key);
        }
    }
    let status = tokio::time::timeout(Duration::from_secs(180), command.status())
        .await
        .map_err(|_| timeout_error.to_string())?
        .map_err(|error| format!("{fail_error}：{error}"))?;
    if !status.success() {
        return Err(fail_error.into());
    }
    Ok(())
}

pub(super) async fn ensure_pi_runtime(executable: &Path) -> Result<(), String> {
    let runtime_dir = pi_runtime_dir();
    if pi_runtime_ready(&runtime_dir) {
        return Ok(());
    }
    std::fs::create_dir_all(super::root()).map_err(|error| error.to_string())?;
    super::operations::stage("dependencies", "正在安装 Pi 扩展共享运行库（仅首次需要，不执行安装脚本）");
    let temporary = tempfile::tempdir_in(super::root()).map_err(|error| error.to_string())?;
    let runtime_manifest = serde_json::json!({
        "name": "agent2api-pi-runtime",
        "private": true,
        "dependencies": {
            PI_CODING_AGENT: "latest",
            PI_AI: "latest"
        }
    });
    super::storage::atomic_write(
        &temporary.path().join("package.json"),
        &serde_json::to_vec(&runtime_manifest).map_err(|error| error.to_string())?,
    )?;
    super::storage::atomic_write(
        &temporary.path().join("bunfig.toml"),
        b"env = false\n[install]\nregistry = \"https://registry.npmjs.org\"\n",
    )?;
    run_bun_install(
        executable,
        temporary.path(),
        "Pi 扩展共享运行库安装超时，未加载插件",
        "Pi 扩展共享运行库安装失败；请检查 npm 网络或代理配置后重试",
    )
    .await?;
    let modules = temporary.path().join("node_modules");
    if !modules.join("@earendil-works").join("pi-coding-agent").join("package.json").is_file() {
        return Err("Pi 扩展共享运行库缺少核心模块，请检查 npm 网络后重试".into());
    }
    std::fs::create_dir_all(&runtime_dir).map_err(|error| error.to_string())?;
    let target = runtime_dir.join("node_modules");
    if target.exists() {
        let _ = std::fs::remove_dir_all(&target);
    }
    std::fs::rename(modules, &target).map_err(|error| format!("保存 Pi 扩展运行库失败：{error}"))?;
    super::storage::atomic_write(&runtime_dir.join(".agent2api-pi-runtime"), b"ignore-scripts\n")
}

pub(super) async fn ensure_pi_for_enabled(packages: &[super::storage::Package], executable: &Path) -> Result<(), String> {
    let mut needs_pi = false;
    let mut strictly_requires_pi = false;
    for package in packages {
        let Ok(directory) = super::storage::directory(package) else { continue };
        let Ok(bytes) = std::fs::read(directory.join("package.json")) else { continue };
        let content = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
        let Ok(manifest) = serde_json::from_slice::<Value>(content) else { continue };
        if is_pi_package(&directory, &manifest) && !package_bundles_pi(&directory) {
            needs_pi = true;
            if declares_pi_sdk(&manifest) {
                strictly_requires_pi = true;
            }
        }
    }
    if !needs_pi {
        return Ok(());
    }
    match ensure_pi_runtime(executable).await {
        Ok(()) => Ok(()),
        Err(error) if strictly_requires_pi => Err(error),
        Err(error) => {
            crate::server::logging::log_with_level(
                "[Plugin]",
                &format!("安装 Pi 扩展共享运行库失败，将尝试以轻量直连模式加载：{error}"),
                "warn",
            );
            Ok(())
        }
    }
}

pub(super) async fn install(package: &super::storage::Package, executable: &Path) -> Result<(), String> {
    let directory = super::storage::directory(package)?;
    let bytes = std::fs::read(directory.join("package.json")).map_err(|error| error.to_string())?;
    let content = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let manifest: Value = serde_json::from_slice(content).map_err(|_| "插件清单无法解析")?;
    let pi_package = is_pi_package(&directory, &manifest);

    let mut dependency_manifest = serde_json::Map::new();
    dependency_manifest.insert("name".into(), Value::String("agent2api-provider-dependencies".into()));
    dependency_manifest.insert("private".into(), Value::Bool(true));
    for key in ["dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta", "overrides", "resolutions"] {
        if let Some(value) = manifest.get(key) {
            if key == "peerDependencies" {
                if let Some(peers) = value.as_object() {
                    let filtered: serde_json::Map<String, Value> = peers
                        .iter()
                        .filter(|(name, _)| !HOST_PROVIDED_PEERS.contains(&name.as_str()))
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect();
                    if !filtered.is_empty() {
                        dependency_manifest.insert(key.into(), Value::Object(filtered));
                    }
                }
            } else {
                dependency_manifest.insert(key.into(), value.clone());
            }
        }
    }
    let has_package_deps = ["dependencies", "optionalDependencies", "peerDependencies"]
        .iter()
        .any(|key| dependency_manifest.get(*key).and_then(Value::as_object).is_some_and(|items| !items.is_empty()));

    let marker = directory.join(".agent2api-dependencies");
    match dependency_plan(&directory, &manifest, marker.is_file(), is_embedded_engine(executable)) {
        DependencyPlan::Satisfied => {
            if has_package_deps && !marker.is_file() {
                super::storage::atomic_write(&marker, b"bundled\n")?;
            }
        }
        DependencyPlan::EmbeddedNeedsInstall(missing) => {
            return Err(format!("当前网关使用内置脚本引擎，无法现场安装 npm 依赖。插件需要以下未随包提供的依赖：{}。请安装已打包依赖的兼容版本，不能跳过依赖校验。", missing.join("、")));
        }
        DependencyPlan::Incomplete(missing) => {
            return Err(format!("插件依赖不完整，缺少：{}。未覆盖已有 node_modules；请重新安装完整兼容包。", missing.join("、")));
        }
        DependencyPlan::Install => {
            super::operations::stage("dependencies", "正在安装提供商插件依赖（不执行安装脚本）");
            let temporary = tempfile::tempdir_in(super::root()).map_err(|error| error.to_string())?;
            super::storage::atomic_write(
                &temporary.path().join("package.json"),
                &serde_json::to_vec(&dependency_manifest).map_err(|error| error.to_string())?,
            )?;
            super::storage::atomic_write(
                &temporary.path().join("bunfig.toml"),
                b"env = false\n[install]\nregistry = \"https://registry.npmjs.org\"\n",
            )?;
            run_bun_install(
                executable,
                temporary.path(),
                "插件依赖安装超时，未加载插件",
                "插件依赖安装失败；请检查 npm 网络、依赖版本和平台支持",
            )
            .await?;
            let modules = temporary.path().join("node_modules");
            if modules.is_dir() {
                let target = directory.join("node_modules");
                if target.exists() {
                    return Err("插件包已包含 node_modules，未覆盖已有依赖".into());
                }
                std::fs::rename(modules, target).map_err(|error| format!("保存插件依赖失败：{error}"))?;
            }
            super::storage::atomic_write(&marker, b"ignore-scripts\n")?;
        }
    }
    if pi_package && !package_bundles_pi(&directory) {
        match ensure_pi_runtime(executable).await {
            Ok(()) => {}
            Err(error) if declares_pi_sdk(&manifest) => return Err(error),
            Err(error) => {
                crate::server::logging::log_with_level(
                    "[Plugin]",
                    &format!("安装 Pi 扩展共享运行库失败，将尝试以轻量直连模式加载：{error}"),
                    "warn",
                );
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod dependency_plan_tests {
    use super::*;
    use serde_json::json;

    fn bundle(manifest: &Value, files: &[&str]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("package.json"), serde_json::to_vec(manifest).unwrap()).unwrap();
        for name in files {
            let path = dir.path().join("node_modules").join(name).join("package.json");
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"{}").unwrap();
        }
        dir
    }

    #[test]
    fn bundled_dependencies_need_no_package_manager_on_embedded() {
        let manifest = json!({"dependencies":{"ws":"^8.0.0","@scope/pkg":"1.0.0"}});
        let dir = bundle(&manifest, &["ws","@scope/pkg"]);
        assert_eq!(dependency_plan(dir.path(), &manifest, false, true), DependencyPlan::Satisfied);
        assert_eq!(dependency_plan(dir.path(), &manifest, false, false), DependencyPlan::Satisfied);
    }

    #[test]
    fn missing_dependencies_fail_before_any_embedded_process() {
        let manifest = json!({"dependencies":{"ws":"^8.0.0","missing":"1.0.0"}});
        let dir = bundle(&manifest, &["ws"]);
        assert_eq!(dependency_plan(dir.path(), &manifest, false, true), DependencyPlan::EmbeddedNeedsInstall(vec!["missing".into()]));
        assert_eq!(dependency_plan(dir.path(), &manifest, false, false), DependencyPlan::Incomplete(vec!["missing".into()]));
        let empty = bundle(&manifest, &[]);
        assert_eq!(dependency_plan(empty.path(), &manifest, false, true), DependencyPlan::EmbeddedNeedsInstall(vec!["missing".into(),"ws".into()]));
        assert_eq!(dependency_plan(empty.path(), &manifest, false, false), DependencyPlan::Install);
    }

    #[test]
    fn optional_dependencies_and_host_peers_are_not_required_bundles() {
        let manifest = json!({"optionalDependencies":{"fsevents":"^2.3.3"},"peerDependencies":{
            "@opencode/plugin":"*","optional-peer":"*"},"peerDependenciesMeta":{"optional-peer":{"optional":true}}});
        let dir = bundle(&manifest, &[]);
        assert_eq!(dependency_plan(dir.path(), &manifest, false, true), DependencyPlan::Satisfied);
        let other = tempfile::tempdir().unwrap();
        assert_eq!(dependency_plan(other.path(), &manifest, false, false), DependencyPlan::Install);
    }

    #[test]
    fn installed_marker_does_not_hide_missing_dependencies() {
        let manifest = json!({"dependencies":{"ws":"^8.0.0"}});
        let dir = bundle(&manifest, &[]);
        assert_eq!(dependency_plan(dir.path(), &manifest, true, true), DependencyPlan::Incomplete(vec!["ws".into()]));
        assert!(is_embedded_engine(Path::new("<embedded>/script-engine/quickjs")));
        assert!(!is_embedded_engine(Path::new("C:/runtime/bun.exe")));
    }

    #[test]
    fn bundled_dist_with_inlined_deps_is_satisfied_on_embedded_only() {
        let manifest = json!({"type":"module","main":"./dist/index.mjs","dependencies":{"crc-32":"1.2.2","ws":"^8.0.0"}});
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("dist")).unwrap();
        std::fs::write(dir.path().join("dist/index.mjs"),
            "import { createRequire } from \"node:module\";\nconst meta = {name: \"crc-32\"} // from \"ws\" is only a comment\nconst wsName = 'import \"ws\"';\nexport const ok = true;\n").unwrap();
        assert_eq!(dependency_plan(dir.path(), &manifest, false, true), DependencyPlan::Satisfied);
        assert_eq!(dependency_plan(dir.path(), &manifest, true, true), DependencyPlan::Satisfied);
        // 桌面路径继续使用原有包管理器流程，不因自包含检测跳过安装。
        assert_eq!(dependency_plan(dir.path(), &manifest, false, false), DependencyPlan::Install);
    }

    #[test]
    fn unbundled_or_missing_chunk_external_import_is_not_self_contained() {
        let manifest = json!({"type":"module","main":"./index.mjs","dependencies":{"ws":"^8.0.0"}});
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("index.mjs"), "import { helper } from './lib/helper.mjs';\n").unwrap();
        std::fs::create_dir_all(dir.path().join("lib")).unwrap();
        std::fs::write(dir.path().join("lib/helper.mjs"), "import WebSocket from \"ws\";\nexport const helper = WebSocket;\n").unwrap();
        assert_eq!(dependency_plan(dir.path(), &manifest, false, true), DependencyPlan::EmbeddedNeedsInstall(vec!["ws".into()]));
        std::fs::remove_file(dir.path().join("lib/helper.mjs")).unwrap();
        assert_eq!(dependency_plan(dir.path(), &manifest, false, true), DependencyPlan::EmbeddedNeedsInstall(vec!["ws".into()]));
        std::fs::write(dir.path().join("index.mjs"), "const m = await import('@scope/pkg/sub');\n").unwrap();
        let scoped = json!({"type":"module","main":"./index.mjs","dependencies":{"@scope/pkg":"1.0.0"}});
        assert_eq!(dependency_plan(dir.path(), &scoped, false, true), DependencyPlan::EmbeddedNeedsInstall(vec!["@scope/pkg".into()]));
    }

}
