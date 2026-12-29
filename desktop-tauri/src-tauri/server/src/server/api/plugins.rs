//! 插件管理接口。在线安装启动后台任务；状态读取不触发外网请求。

use axum::body::Bytes;
use axum::http::HeaderMap;
use axum::response::Response;
use base64::Engine;
use serde_json::{json, Value};

use crate::server::core::plugin_host;
use crate::server::core::plugin_host::update::MAX_PACK_BYTES;
use crate::server::errors::management_error;
use crate::server::http::{ok_json, parse_body};

const MAX_PACK_BASE64_BYTES: usize = (MAX_PACK_BYTES + 2) / 3 * 4;
// 仅插件上传路由使用：上限由 `MAX_PACK_BYTES` 自己算 —— ZIP 按 base64 展开后的
// 长度（每 3 字节 4 字符，向上取整）+ 有限的 JSON 开销。这里刻意不写死 MiB 数：
// 上一版注释写的是「96 MiB」，而常量早已收紧到 24 MiB，手机端就是照那句注释
// 做预检的（D8）。两个上限从此只会跟着常量一起变。
pub(crate) const MAX_PACK_UPLOAD_BYTES: usize = MAX_PACK_BASE64_BYTES + 1024 * 1024;
const MAX_SCRIPT_ARCHIVE_BYTES: usize = plugin_host::script::MAX_PACKAGE_BYTES;
const MAX_SCRIPT_ARCHIVE_BASE64_BYTES: usize = (MAX_SCRIPT_ARCHIVE_BYTES + 2) / 3 * 4;
pub(crate) const MAX_SCRIPT_ARCHIVE_UPLOAD_BYTES: usize =
    MAX_SCRIPT_ARCHIVE_BASE64_BYTES + 1024 * 1024;

pub async fn startup() -> Response {
    ok_json(plugin_host::startup::snapshot())
}

pub use super::plugins_list::ListQuery;

/// 写闸门：与 `api::plugin_store::write_gate` 同一条判据（面板会话 / 本机壳会话 /
/// `role=admin` 的 Key 才可写）。
///
/// ── 为什么这里还要判一次 ────────────────────────────────────
/// `/api/plugins` 的 **GET** 已在 `http.rs::user_key_may_access` 里放行给
/// `role=user` 的 Key（手机端插件商店要列提供商插件目录）。写全走 POST，中间件
/// 那一层本来就会拒 —— 但那是「路径 + 方法」的间接保证：以后把某条写路由改成
/// GET、或给某个前缀加放宽规则，都会让中间件直接放行。插件安装 = 宿主代码执行，
/// 这一层不能只靠别人的推断，所以在处理器入口按凭据再判一次。
///
/// 判据、403 文案与 `plugin_store.rs` 共用一份（`Role` / `may_write` /
/// `denied_message`），手机端把两类插件画在同一页时不会出现「一类能装、一类装不了」
/// 的口径漂移。
pub(crate) fn write_denied_for_headers(headers: &HeaderMap) -> Option<Response> {
    write_denied(headers)
}

fn write_denied(headers: &HeaderMap) -> Option<Response> {
    super::plugin_store::write_gate(headers).err()
}

pub async fn list(
    axum::extract::State(state): axum::extract::State<crate::server::ServerState>,
    axum::extract::Query(query): axum::extract::Query<ListQuery>,
) -> Response {
    let store = state.store().clone();
    let built = tokio::task::spawn_blocking(move || super::plugins_list::build_list_response(store, query))
        .await;
    match built {
        Ok(result) => ok_json(result),
        Err(error) => management_error(500, format!("插件状态读取中断：{error}")),
    }
}

pub async fn install_script(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let name = payload.get("source").filter(|value| value.is_string())
        .unwrap_or(&payload["name"]).as_str().unwrap_or("").trim().to_string();
    let version = payload["version"].as_str().unwrap_or("").trim().to_string();
    let trusted = payload["trusted"].as_bool().unwrap_or(false);
    let expected_id = payload["id"].as_str().map(str::to_string);
    match plugin_host::script::install(name, version, trusted, expected_id) {
        Ok(operation) => ok_json(json!({ "operation": operation })),
        Err(error) => management_error(400, error),
    }
}

fn script_archive_size_error() -> String {
    format!(
        "脚本插件包必须为非空且不超过 {} MiB 的 .tgz / .tar.gz / .tar 压缩包",
        MAX_SCRIPT_ARCHIVE_BYTES / (1024 * 1024)
    )
}

fn decode_script_archive_bytes(payload: &Value) -> Result<Vec<u8>, String> {
    let encoded = payload
        .get("archiveB64")
        .or_else(|| payload.get("packB64"))
        .or_else(|| payload.get("fileB64"))
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "缺少 archiveB64".to_string())?;
    let encoded = encoded
        .split_once("base64,")
        .map(|(_, text)| text)
        .unwrap_or(encoded)
        .trim();
    if encoded.len() > MAX_SCRIPT_ARCHIVE_BASE64_BYTES {
        return Err(script_archive_size_error());
    }
    let padding = encoded
        .bytes()
        .rev()
        .take_while(|byte| *byte == b'=')
        .take(2)
        .count();
    let estimated =
        (encoded.len() / 4 * 3 + encoded.len() % 4 * 3 / 4).saturating_sub(padding);
    if estimated == 0 || estimated > MAX_SCRIPT_ARCHIVE_BYTES {
        return Err(script_archive_size_error());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| format!("脚本插件包内容不是合法 base64：{error}"))?;
    if bytes.is_empty() || bytes.len() > MAX_SCRIPT_ARCHIVE_BYTES {
        return Err(script_archive_size_error());
    }
    Ok(bytes)
}

pub async fn install_script_archive(
    axum::extract::Query(query): axum::extract::Query<InstallQuery>,
    body: Bytes,
) -> Response {
    if body.is_empty() {
        return management_error(400, "请求体是空的：请选择 .tgz / .tar.gz / .tar 脚本插件包后重试");
    }
    if body.len() > MAX_SCRIPT_ARCHIVE_UPLOAD_BYTES {
        return management_error(400, script_archive_size_error());
    }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let bytes = match decode_script_archive_bytes(&payload) {
        Ok(bytes) => bytes,
        Err(error) => return management_error(400, error),
    };
    if query.preview {
        return match tokio::task::spawn_blocking(move || plugin_host::script::preview_archive(&bytes))
            .await
        {
            Ok(Ok(preview)) => ok_json(json!({ "preview": preview })),
            Ok(Err(error)) => management_error(400, error),
            Err(error) => management_error(500, format!("脚本插件校验任务中断：{error}")),
        };
    }
    let trusted = payload["trusted"].as_bool().unwrap_or(false);
    let file_name = payload["fileName"]
        .as_str()
        .unwrap_or("plugin.tgz")
        .to_string();
    let expected_id = payload["expectedId"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or(query.expected_id);
    let expected_name = payload["expectedName"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let expected_version = payload["expectedVersion"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or(query.expected_version);
    let expected_sha256 = payload["expectedSha256"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or(query.expected_sha256);
    match plugin_host::script::install_archive(
        bytes,
        file_name,
        trusted,
        expected_id,
        expected_name,
        expected_version,
        expected_sha256,
    ) {
        Ok(operation) => ok_json(json!({ "operation": operation })),
        Err(error) => management_error(400, error),
    }
}

pub async fn script_prompts(
    axum::extract::State(state): axum::extract::State<crate::server::ServerState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let provider = payload["provider"].as_str().unwrap_or("");
    if !plugin_host::script::known_provider(provider) {
        return management_error(400, "未知的脚本提供商");
    }
    let Some(adapter) = crate::server::core::providers::adapter::adapter_by_id(provider) else {
        return management_error(503, "脚本提供商尚未就绪");
    };
    match adapter.admin_action(state.store(), "", "auth.prompts", &payload).await {
        Ok(value) => ok_json(value),
        Err(error) => management_error(error.status_code, error.message),
    }
}

pub async fn script_settings(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    match plugin_host::script::configure(payload).await {
        Ok(value) => ok_json(value),
        Err(error) => management_error(400, error),
    }
}

pub async fn script_runtime() -> Response {
    ok_json(plugin_host::script::runtime_snapshot())
}

pub async fn test_script_runtime(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    match plugin_host::script::test_runtime(payload).await {
        Ok(value) => ok_json(value),
        Err(error) => management_error(400, error),
    }
}

pub async fn save_script_runtime(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    match plugin_host::script::configure_runtime(payload).await {
        Ok(value) => ok_json(value),
        Err(error) => management_error(400, error),
    }
}

pub async fn change_script(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let id = payload["id"].as_str().unwrap_or("").to_string();
    let action = payload["action"].as_str().unwrap_or("").to_string();
    if action == "dismiss_error" {
        let operation_id = payload["operationId"].as_str().filter(|value| !value.is_empty());
        return match plugin_host::script::dismiss_error(operation_id) {
            Ok(operation) => ok_json(json!({ "operation": operation })),
            Err(error) => management_error(400, error),
        };
    }
    if action == "bind_alias" {
        let original = payload["original"].as_str().unwrap_or("").to_string();
        let alias = payload["alias"].as_str().unwrap_or("").to_string();
        return match plugin_host::script::bind_alias(id, original, alias) {
            Ok(operation) => ok_json(json!({ "operation": operation })),
            Err(error) => management_error(400, error),
        };
    }
    let enabled = payload["enabled"].as_bool();
    let provider = payload["provider"].as_str().map(str::to_string);
    match plugin_host::script::change(id, action, enabled, provider) {
        Ok(operation) => ok_json(json!({ "operation": operation })),
        Err(error) => management_error(400, error),
    }
}

/// 校验「provider 别名绑定」的目标：`to` 必须由某个已安装的脚本插件包或
/// wasm 插件包声明（`package_id` 给出时还要求来自该包）。
///
/// 纯函数（输入是已收集好的清单），便于单测；`Ok` 返回目标插件类型
/// `"script"` / `"wasm"`，用于响应里的 `targetKind`。
pub(crate) fn provider_alias_target_kind(
    to: &str,
    package_id: Option<&str>,
    script_providers: &[(String, String)],
    wasm_packs: &[(String, Vec<String>, bool)],
) -> Result<&'static str, String> {
    if to.starts_with(crate::server::core::custom_providers::ID_PREFIX) {
        return Err("目标必须是已安装插件声明的提供商，不能是自定义提供商".to_string());
    }
    let package_matches = |pkg: &str| package_id.is_none_or(|wanted| wanted == pkg);
    if script_providers
        .iter()
        .any(|(provider, pkg)| provider == to && package_matches(pkg))
    {
        return Ok("script");
    }
    if wasm_packs.iter().any(|(pkg, providers, supported)| {
        *supported && package_matches(pkg) && providers.iter().any(|id| id == to)
    }) {
        return Ok("wasm");
    }
    if package_id.is_some() {
        Err(format!("指定的插件包未提供提供商「{to}」"))
    } else {
        Err(format!(
            "提供商「{to}」不属于任何已安装插件（请先安装对应插件，或检查 provider id）"
        ))
    }
}

/// `POST /api/plugins/provider-alias` —— 把某个旧 / 未知 provider id 下的账号
/// 重映射到某个**已安装插件**声明的 provider id（wasm 包与 Magpie 脚本包都支持）。
///
/// 请求体：
/// `{ "from": "<旧 provider id>", "to": "<目标 provider id>", "packageId"?: "<限定插件包 id>" }`
/// （兼容别名键：`from` 可写 `alias`/`source`，`to` 可写 `provider`/`target`）。
///
/// 响应：`{ from, provider, to, moved, accounts: [账号 id], updatedAt, targetKind }`。
/// 账号库中没有 `from` 账号、目标不是已安装插件的 provider、或目标下已有同身份
/// 账号时返回 400 且不修改任何账号。
///
/// 与桌面端既有的脚本冲突别名绑定（`POST /api/plugins/scripts/change` 的
/// `action: "bind_alias"`，只接受脚本包且别名必须是 `original` / `original-plugin`
/// / `original-plugin-<hash>` 同源派生名）互补：这条新接口面向「任意旧 provider
/// id → 已安装插件 provider id」，wasm 与脚本插件均可。
pub async fn bind_provider_alias(
    axum::extract::State(state): axum::extract::State<crate::server::ServerState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(response) = write_denied(&headers) {
        return response;
    }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let text = |keys: &[&str]| -> String {
        keys.iter()
            .find_map(|key| payload.get(*key).and_then(Value::as_str))
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let from = text(&["from", "alias", "source"]);
    let to = text(&["to", "provider", "target"]);
    if from.is_empty() || to.is_empty() {
        return management_error(
            400,
            "缺少 from（旧 provider id）或 to（已安装插件的 provider id）",
        );
    }
    if from == to {
        return management_error(400, "源与目标提供商相同，无需绑定别名");
    }
    // 防误操作：from 只应是「待补全插件」的旧/未知 provider id（隐藏账号），不能搬走内置/订阅/当前可见提供商的账号。
    if from.starts_with(crate::server::core::custom_providers::ID_PREFIX) {
        return management_error(400, "源必须是待补全插件的旧 provider id，不能是自定义提供商");
    }
    if crate::server::core::providers::kind_from_id(&from).is_some()
        || crate::server::core::providers::subscriptions::contains(&from)
        || crate::server::core::providers::is_executable_provider(&from)
    {
        return management_error(
            400,
            format!("提供商「{from}」是当前可用的内置 / 插件提供商，不需要关联恢复"),
        );
    }
    let package_id = payload
        .get("packageId")
        .or_else(|| payload.get("package_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let script_providers = plugin_host::script::installed_provider_packages();
    let wasm_packs: Vec<(String, Vec<String>, bool)> = plugin_host::list_packs()
        .into_iter()
        .map(|pack| {
            (
                pack.id.clone(),
                pack.providers.iter().map(|provider| provider.id.clone()).collect(),
                matches!(pack.support_state, plugin_host::PackSupportState::Supported),
            )
        })
        .collect();
    let target_kind = match provider_alias_target_kind(
        &to,
        package_id,
        &script_providers,
        &wasm_packs,
    ) {
        Ok(kind) => kind,
        Err(message) => return management_error(400, message),
    };
    match crate::server::core::account_transfer::remap_provider_accounts(
        state.store(),
        &from,
        &to,
    ) {
        Ok(mut result) => {
            result["targetKind"] = json!(target_kind);
            ok_json(result)
        }
        Err(message) => management_error(400, message),
    }
}

/// 脚本插件的「检查更新」：立刻去问一遍上游（分发索引 / npm / GitHub），
/// 返回刷新后的结果。与本体插件的 `GET /api/plugins/update` 同一分工 ——
/// 界面点一次，后台算一轮，页面自己轮询。
pub async fn refresh_script_catalog(headers: HeaderMap) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    crate::server::core::maintenance::tasks::launch_magpie_for_refresh();
    ok_json(plugin_host::script::catalog_status())
}

pub async fn check_script_updates() -> Response {
    ok_json(crate::server::core::maintenance::tasks::check_magpie_for_plugins_page().await)
}

pub async fn settings() -> Response {
    ok_json(json!(plugin_host::settings::current()))
}

pub async fn save_settings(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    match plugin_host::settings::configure(&payload) {
        Ok(result) => ok_json(result),
        Err(error) => management_error(400, error),
    }
}

pub async fn progress() -> Response {
    let mut result = plugin_host::operations::snapshot();
    result["maxPackBytes"] = json!(MAX_PACK_BYTES);
    ok_json(result)
}

#[derive(serde::Deserialize, Default)]
pub struct InstallQuery {
    #[serde(default)]
    background: bool,
    #[serde(default)]
    preview: bool,
    #[serde(default)]
    expected_id: Option<String>,
    #[serde(default)]
    expected_version: Option<String>,
    #[serde(default)]
    expected_sha256: Option<String>,
}

pub async fn install(
    axum::extract::State(state): axum::extract::State<crate::server::ServerState>,
    axum::extract::Query(query): axum::extract::Query<InstallQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let bytes = match pack_bytes(&body) {
        Ok(bytes) => bytes,
        Err(error) => return management_error(400, error),
    };
    if bytes.is_empty() || bytes.len() > MAX_PACK_BYTES {
        return management_error(400, pack_size_error());
    }
    let expected_id = query.expected_id.clone();
    let expected_version = query.expected_version.clone();
    if crate::server::core::local_direct::manifest::looks_like_collector_zip(&bytes) {
        let prepared = match tokio::task::spawn_blocking(move || {
            crate::server::core::local_direct::manifest::prepare_zip_bytes(
                &bytes,
                expected_id.as_deref(),
                expected_version.as_deref(),
                false,
            )
        })
        .await
        {
            Ok(Ok(prepared)) => prepared,
            Ok(Err(error)) => return management_error(400, error),
            Err(error) => return management_error(500, format!("采集插件校验任务中断：{error}")),
        };
        let preview = prepared.preview();
        if query
            .expected_sha256
            .as_deref()
            .is_some_and(|expected| preview["sha256"].as_str() != Some(expected))
        {
            return management_error(400, "插件包与预览时的内容不同，请重新选择文件");
        }
        if query.preview {
            return ok_json(json!({ "preview": preview }));
        }
        return match tokio::task::spawn_blocking(move || prepared.install()).await {
            Ok(Ok(saved)) => {
                if crate::server::core::local_direct::settings::load().enabled && saved.enabled {
                    crate::server::core::local_direct::trigger_background_sync(
                        state.request_stats(),
                        Some(state.store().clone()),
                        false,
                        Some(saved.collector_id.clone()),
                    );
                }
                ok_json(json!({ "kind": "local_collector", "collectorPack": saved }))
            }
            Ok(Err(error)) => management_error(400, format!("安装失败：{error}")),
            Err(error) => management_error(500, format!("采集插件安装任务中断：{error}")),
        };
    }
    if crate::server::core::task_plugins::store_remote::looks_like_task_plugin_zip(&bytes) {
        let prepared = match tokio::task::spawn_blocking(move || {
            crate::server::core::task_plugins::store_remote::prepare_zip_bytes(
                &bytes,
                expected_id.as_deref(),
                expected_version.as_deref(),
            )
        })
        .await
        {
            Ok(Ok(prepared)) => prepared,
            Ok(Err(error)) => return management_error(400, error),
            Err(error) => return management_error(500, format!("插件校验任务中断：{error}")),
        };
        let preview = prepared.preview();
        if query
            .expected_sha256
            .as_deref()
            .is_some_and(|expected| preview["sha256"].as_str() != Some(expected))
        {
            return management_error(400, "插件包与预览时的内容不同，请重新选择文件");
        }
        if query.preview {
            return ok_json(json!({ "preview": preview }));
        }
        // ── 定时任务脚本包也要占位（D3）────────────────────────────
        // 这条分支原来直接 upsert：并发上传同一个包时谁最后写完谁赢，
        // `/api/plugins/progress` 里也看不到这次安装。占位复用宿主包那套
        // `operations::begin`（claim + 租约 + 进度记录），upsert 仍留在 blocking 池。
        let task_id = prepared.id().to_string();
        let task_version = prepared.version().to_string();
        let lease = match plugin_host::operations::begin(&task_id, "install", &task_version) {
            Ok(lease) => lease,
            Err(error) => return management_error(409, format!("安装失败：{error}")),
        };
        return match tokio::task::spawn_blocking(move || prepared.install()).await {
            Ok(Ok(saved)) => {
                lease.finish(Ok(&Value::Null));
                ok_json(json!({ "kind": "task_script", "taskPlugin": saved }))
            }
            Ok(Err(error)) => {
                lease.finish(Err(&error));
                management_error(400, format!("安装失败：{error}"))
            }
            Err(error) => {
                let message = format!("插件安装任务中断：{error}");
                lease.finish(Err(&message));
                management_error(500, message)
            }
        };
    }
    let prepared = match tokio::task::spawn_blocking(move || {
        plugin_host::prepare_pack(&bytes, expected_id.as_deref(), expected_version.as_deref(), false)
    })
    .await
    {
        Ok(Ok(prepared)) => prepared,
        Ok(Err(error)) => return management_error(400, error),
        Err(error) => return management_error(500, format!("插件校验任务中断：{error}")),
    };
    let preview = prepared.preview();
    if query.expected_sha256.as_deref().is_some_and(|expected| preview["sha256"].as_str() != Some(expected)) {
        return management_error(400, "插件包与预览时的内容不同，请重新选择文件");
    }
    if query.preview {
        return ok_json(json!({ "preview": preview }));
    }
    if query.background {
        return match plugin_host::operations::start_prepared(prepared) {
            Ok(operation) => ok_json(json!({ "operation": operation })),
            Err(error) => management_error(400, format!("安装失败：{error}")),
        };
    }
    match plugin_host::operations::install_prepared(prepared).await {
        Ok(result) => ok_json(result),
        Err(error) => management_error(400, format!("安装失败：{error}")),
    }
}

async fn change_pack(id: &str, change: plugin_host::operations::PackChange) -> Response {
    match plugin_host::operations::change(id.to_string(), change).await {
        Ok(result) => ok_json(result),
        Err(error) => management_error(error.status_code, error.message),
    }
}

pub async fn reload(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let id = payload["id"].as_str().unwrap_or("").trim();
    if id.is_empty() { return management_error(400, "缺少插件包 id"); }
    change_pack(id, plugin_host::operations::PackChange::Reload).await
}

pub async fn export_pack(axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    let pack_id = id.trim().to_string();
    if pack_id.is_empty() {
        return management_error(400, "缺少插件包 id");
    }
    match tokio::task::spawn_blocking(move || plugin_host::export::export_pack_zip(&pack_id)).await {
        Ok(Ok((filename, bytes))) => {
            ok_json(plugin_host::export::export_zip_json(filename, bytes))
        }
        Ok(Err(error)) => management_error(400, error),
        Err(error) => management_error(500, format!("插件导出任务中断：{error}")),
    }
}

pub async fn uninstall(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }

    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let id = payload["id"].as_str().unwrap_or("").trim();
    if id.is_empty() {
        return management_error(400, "缺少插件包 id");
    }
    change_pack(id, plugin_host::operations::PackChange::Uninstall).await
}

pub async fn set_enabled(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let id = payload["id"].as_str().unwrap_or("").trim();
    let Some(enabled) = payload["enabled"].as_bool() else {
        return management_error(400, "缺少 enabled 布尔值");
    };
    if id.is_empty() {
        return management_error(400, "缺少插件包 id");
    }
    change_pack(id, plugin_host::operations::PackChange::Enabled(enabled)).await
}

pub async fn set_provider(headers: HeaderMap, body: Bytes) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = match parse_body(&body) {
        Ok(payload) => payload,
        Err(error) => return management_error(400, error.message),
    };
    let id = payload["id"].as_str().unwrap_or("").trim();
    let provider = payload["provider"].as_str().unwrap_or("").trim();
    let Some(enabled) = payload["enabled"].as_bool() else {
        return management_error(400, "缺少 enabled 布尔值");
    };
    if id.is_empty() || provider.is_empty() {
        return management_error(400, "缺少插件包 id 或提供商 id");
    }
    change_pack(id, plugin_host::operations::PackChange::Provider {
        id: provider.to_string(), enabled,
    }).await
}

/// GET /api/plugins/update —— 查更新。
///
/// ── 只读身份只读缓存（D4）────────────────────────────────────
/// 这条 GET 会给「官网目录」与「第三方目录」各发一轮出站刷新。`role=user` 的
/// 只读 Key 仍在读豁免里（手机端插件商店要显示有没有更新），但**不能**借一次
/// GET 让宿主持续出网：它拿到的永远是缓存快照，强制刷新只由写身份（面板 /
/// 本机壳会话、`role=admin` 的 Key）触发。
pub async fn check_update(headers: HeaderMap) -> Response {
    if !may_refresh_catalog(&headers) {
        return ok_json(cached_updates());
    }
    let (official_res, _) = tokio::join!(
        plugin_host::catalog::refresh(true),
        plugin_host::third_party::catalog::refresh_all(true),
    );
    let mut result = cached_updates();
    if let Err(error) = official_res {
        result["error"] = json!(true);
        result["reason"] = json!(error);
    }
    ok_json(result)
}

/// 当前请求有没有「触发出站刷新」的写身份。判据复用 `plugin_store::write_gate`
/// —— 与插件写入口同一份角色表，不另写一套（各写一份迟早会漂）。
fn may_refresh_catalog(headers: &HeaderMap) -> bool {
    super::plugin_store::write_gate(headers).is_ok()
}

/// 只读缓存快照：官网目录的更新表 + 第三方目录覆盖，不发任何出站请求。
fn cached_updates() -> Value {
    let mut result = plugin_host::catalog::updates();
    let packs = plugin_host::list_packs();
    let states = crate::server::core::task_state::read_all().unwrap_or_default();
    let third_party_updates = plugin_host::third_party::catalog::updates_for_packs(&packs, &states);
    if let Some(items) = result["updates"].as_array_mut() {
        for item in items.iter_mut() {
            if let Some(id) = item["id"].as_str() {
                if let Some(override_entry) = third_party_updates.get(id) {
                    *item = override_entry.clone();
                }
            }
        }
    }
    result
}

/// POST /api/plugins/catalog/refresh —— 立刻把官网 / 社区 / 自定义源目录拉一轮。
///
/// ── 为什么需要一条「立刻刷新」────────────────────────────────
/// 官方与社区目录**不是编进安装包的**：`bootstrap::spawn` 起来后由
/// `catalog::spawn` / `third_party::catalog::spawn` 在后台按间隔拉一次，结果落在
/// `task_state` 里；`GET /api/plugins?scope=store` 读的就是那份缓存。手机端
/// 「刚装好、从未刷过」时打开商店，这一轮后台刷新往往还在跑（宿主握手也要几秒），
/// 而 `GET /api/plugins/update` 对只读身份**只读缓存、不出网**（D4）—— 于是界面
/// 没有任何办法自己把目录拉下来，只能一直显示空列表。
///
/// 这条写接口就是那个「拉一下」的触发点：`refresh(true)` 走手动排期（跳过普通
/// 间隔，失败冷却仍按 `ManualBackoff::Bypass` 越过——用户点了就是现在真打一次），
/// 社区与自定义源同理。返回的是**计数**而不是目录本体：调用方拿到条数后重拉一次
/// `scope=store`，列表与「上次刷新」时间就都跟着更新了。
///
/// 挂在 `plugin_routes()` 里，由 `plugin_write_gate` 自动罩住；**不**进
/// `USER_READ_PATHS`（只读 Key 不能借这个入口让宿主持续出网）。
pub async fn refresh_catalog(headers: HeaderMap) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let (official, third_party) = tokio::join!(
        plugin_host::catalog::refresh(true),
        plugin_host::third_party::catalog::refresh_all_report(true),
    );
    ok_json(catalog_refresh_report(official, third_party))
}

/// 两路刷新结果 → 计数信封 `{official, community, sources, customPlugins, errors}`。
///
/// 抽成纯函数是为了能单测形状而不打公网：`refresh_catalog` 只负责「跑一轮 +
/// 把它交出去」。
fn catalog_refresh_report(official: Result<Value, String>, third_party: Value) -> Value {
    let mut errors: Vec<Value> = Vec::new();
    let official_count = match official {
        Ok(snapshot) => snapshot["plugins"].as_array().map_or(0, |items| items.len()),
        Err(error) => {
            errors.push(json!(error));
            0
        }
    };
    if let Some(items) = third_party["errors"].as_array() {
        errors.extend(items.iter().cloned());
    }
    let count_of = |key: &str| third_party[key].as_u64().unwrap_or(0);
    json!({
        "official": official_count,
        "community": count_of("community"),
        "sources": count_of("sources"),
        "customPlugins": count_of("customPlugins"),
        "errors": errors,
    })
}

pub async fn run_update(headers: HeaderMap, body: Bytes) -> Response {
    start_operation(headers, body, "update").await
}

pub async fn install_from_release(headers: HeaderMap, body: Bytes) -> Response {
    start_operation(headers, body, "install").await
}

async fn start_operation(headers: HeaderMap, body: Bytes, action: &str) -> Response {
    if let Some(response) = write_denied(&headers) { return response; }
    let payload = if body.is_empty() {
        json!({})
    } else {
        match parse_body(&body) {
            Ok(payload) => payload,
            Err(error) => return management_error(400, error.message),
        }
    };
    let default_id = plugin_host::list_packs()
        .first()
        .map(|pack| pack.id.clone())
        .unwrap_or_else(|| "agent2api-providers".to_string());
    let id = payload["id"].as_str().unwrap_or(&default_id);
    let current = plugin_host::host_target();
    let target = payload["target"].as_str().unwrap_or(&current);
    // ── 按 id 在**全部**目录层里解析安装来源（A）────────────────────
    // 旧实现只查官网目录（`operations::start` 里的那一次 find），社区目录
    // （`community-wasm.json`）里的条目因此得到「插件索引里没有这个包」—— 而它
    // 明明来自社区商店。现在官方 → 社区 → 自定义源依次解析，命中哪层走哪层：
    // 官方层走可信签名 + 官网下载；社区 / 自定义源走第三方管线（下载 → 校验 →
    // 落盘，来源与权限照旧记进注册表）。
    //
    // `source` 可显式限定某一层（排查「到底哪层有这个 id」时有用）；不传就是全查。
    // 闸门与官方完全同一条（上面这行 `write_denied` + `plugin_routes` 上的
    // `plugin_write_gate`），社区 / 自定义源没有额外的 `trusted` 之类判据。
    let only = payload["source"]
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let lookup = match plugin_host::catalog::resolve_install_entry(id, only).await {
        Ok(lookup) => lookup,
        Err(error) => return management_error(400, error),
    };
    let Some(entry) = lookup.hit else {
        return management_error(
            400,
            plugin_host::catalog::missing_entry_message(id, &lookup.searched),
        );
    };
    let source_kind = entry.source_kind();
    if entry.is_official() {
        return match plugin_host::operations::start_with_entry(
            id,
            action,
            target,
            entry.entry().clone(),
        )
        .await
        {
            Ok(operation) => ok_json(json!({ "operation": operation, "source": source_kind })),
            Err(error) => management_error(400, error),
        };
    }
    install_third_party(
        id,
        source_kind,
        entry.source_id(),
        entry.source_name(),
        entry.entry(),
    )
    .await
}

/// 社区目录 / 自定义源的安装：走既有第三方管线（下载 → 校验 → 预览 → 落盘）。
///
/// 两步一次走完：`prepare` 拿 token 与 sha256，`confirm` 立刻提交。手机端目前
/// 没有「安装前预览权限」这一屏（桌面端有），不自动确认就会把人卡在一张没人
/// 给他看的确认页上；落盘前仍要过 sha256 比对，来源与权限清单照旧写进注册表。
async fn install_third_party(
    id: &str,
    source_kind: &str,
    source_id: Option<&str>,
    source_name: Option<&str>,
    entry: &Value,
) -> Response {
    let mut payload = json!({ "sourceKind": source_kind, "id": id });
    if let Some(category) = entry["category"].as_str().filter(|value| !value.is_empty()) {
        payload["category"] = json!(category);
    }
    if let Some(source_id) = source_id {
        payload["sourceId"] = json!(source_id);
    }
    let prepared = match plugin_host::third_party::install::prepare(&payload).await {
        Ok(prepared) => prepared,
        Err(error) => return management_error(400, error),
    };
    let token = prepared["token"].as_str().unwrap_or("");
    let sha256 = prepared["pack"]["sha256"].as_str().unwrap_or("");
    match plugin_host::third_party::install::confirm(token, sha256).await {
        Ok(mut result) => {
            result["source"] = json!(source_kind);
            // 自定义源要把源名带回去：界面上「装自哪个源」比「custom_source」有用。
            if let Some(source_name) = source_name {
                result["sourceName"] = json!(source_name);
            }
            ok_json(result)
        }
        Err(error) => management_error(400, error),
    }
}

pub async fn release() -> Response {
    plugin_host::script::refresh_catalog();
    plugin_host::script::icons::wake(true);
    let (official_res, _) = tokio::join!(
        plugin_host::catalog::refresh(true),
        plugin_host::third_party::catalog::refresh_all(true),
    );
    match official_res {
        Ok(result) => ok_json(result),
        Err(error) => {
            let mut result = plugin_host::catalog::snapshot();
            result["error"] = json!(true);
            result["reason"] = json!(error);
            ok_json(result)
        }
    }
}

fn pack_size_error() -> String {
    format!(
        "插件包必须为非空且不超过 {} MiB 的 zip",
        MAX_PACK_BYTES / (1024 * 1024)
    )
}

fn pack_bytes(body: &[u8]) -> Result<Vec<u8>, String> {
    if body.is_empty() {
        return Err("请求体是空的：请选择插件包 zip 后重试".to_string());
    }
    if body.starts_with(b"PK") {
        if body.len() > MAX_PACK_BYTES {
            return Err(pack_size_error());
        }
        return Ok(body.to_vec());
    }
    if body.len() > MAX_PACK_UPLOAD_BYTES {
        return Err(pack_size_error());
    }
    let payload = parse_body(body).map_err(|_| "请求体既不是 zip 也不是 JSON".to_string())?;
    let encoded = payload
        .get("packB64")
        .or_else(|| payload.get("fileB64"))
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "缺少 packB64".to_string())?;
    let encoded = encoded
        .split_once("base64,")
        .map(|(_, text)| text)
        .unwrap_or(encoded)
        .trim();
    // decode 会先为输出分配内存；按编码长度与 padding 预检，实际字节仍在解码后复核。
    if encoded.len() > MAX_PACK_BASE64_BYTES {
        return Err(pack_size_error());
    }
    let padding = encoded
        .bytes()
        .rev()
        .take_while(|byte| *byte == b'=')
        .take(2)
        .count();
    let estimated =
        (encoded.len() / 4 * 3 + encoded.len() % 4 * 3 / 4).saturating_sub(padding);
    if estimated > MAX_PACK_BYTES {
        return Err(pack_size_error());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| format!("插件包内容不是合法 base64：{error}"))?;
    if bytes.is_empty() || bytes.len() > MAX_PACK_BYTES {
        return Err(pack_size_error());
    }
    Ok(bytes)
}

#[cfg(test)]
mod catalog_refresh_tests {
    //! 立刻刷新目录的写闸门与返回形状。
    //!
    //! 两件事分别钉住：**谁能触发**（写身份，只读 Key 不行）与**回了什么**
    //! （计数 + 逐条错误）。都不打公网：闸门是纯判据，报告是纯函数。

    use super::*;

    /// 手机端「立即刷新」是写接口：没有写身份必须 403。
    ///
    /// 判据与安装 / 更新同一条（`plugin_store::write_gate`）—— 目录刷新会让
    /// 宿主发一串出站请求，落到 `role=user` 的只读 Key 手上就等于给了一条
    /// 「拿只读 Key 也能让宿主持续出网」的入口。
    #[test]
    fn refreshing_the_catalog_requires_a_write_identity() {
        let anonymous = HeaderMap::new();
        let denied = write_denied(&anonymous).expect("匿名请求必须被写闸门拒绝");
        assert_eq!(denied.status().as_u16(), 403, "匿名刷新目录必须 403");
        assert!(
            super::super::plugin_store::write_gate(&anonymous).is_err(),
            "写闸门自身也必须拒绝匿名请求，而不是只有处理器那层拒绝"
        );
    }

    /// 刷新结果只回计数与错误，不回目录本体。
    ///
    /// 两路刷新各失败一路时，计数归零的那一路仍要是数字（`0`）而不是 `null`：
    /// 手机端拿它拼 toast（「官方 N 个 / 社区 M 个」），`null` 会被读成 NaN。
    #[test]
    fn refreshing_returns_counts() {
        let official = json!({
            "plugins": [{ "id": "a" }, { "id": "b" }, { "id": "c" }],
            "checked": true,
        });
        let third_party = json!({
            "community": 5,
            "sources": 2,
            "customPlugins": 7,
            "errors": [],
        });
        let report = catalog_refresh_report(Ok(official), third_party);
        assert_eq!(report["official"], 3, "官网目录条数应照抄快照里的 plugins");
        assert_eq!(report["community"], 5);
        assert_eq!(report["sources"], 2);
        assert_eq!(report["customPlugins"], 7);
        assert!(
            report["errors"].as_array().is_some_and(|items| items.is_empty()),
            "没有失败时 errors 必须是空数组，不能是 null"
        );

        // 官网失败：计数按 0 报，原因进 errors；社区那边的错误不丢。
        let failed = catalog_refresh_report(
            Err("官网插件目录暂不可用".to_string()),
            json!({ "community": 0, "sources": 1, "customPlugins": 0, "errors": ["源 A：超时"] }),
        );
        assert_eq!(failed["official"], 0);
        assert_eq!(failed["community"], 0);
        let errors = failed["errors"].as_array().expect("errors 必须是数组");
        assert_eq!(errors.len(), 2, "两路各报一条错误：{errors:?}");
        assert!(errors.iter().any(|item| item.as_str() == Some("官网插件目录暂不可用")));
        assert!(errors.iter().any(|item| item.as_str() == Some("源 A：超时")));
    }
}

#[cfg(test)]
mod provider_alias_tests {
    use super::*;

    #[test]
    fn alias_target_requires_installed_script_or_supported_wasm_provider() {
        let scripts = vec![("phanthy".to_string(), "script-abc".to_string())];
        let wasm = vec![
            (
                "agent2api-wasm-foo".to_string(),
                vec!["foo".to_string()],
                true,
            ),
            (
                "agent2api-wasm-legacy".to_string(),
                vec!["bar".to_string()],
                false,
            ),
        ];
        assert_eq!(
            provider_alias_target_kind("phanthy", None, &scripts, &wasm).unwrap(),
            "script"
        );
        assert_eq!(
            provider_alias_target_kind("phanthy", Some("script-abc"), &scripts, &wasm).unwrap(),
            "script"
        );
        assert_eq!(
            provider_alias_target_kind("foo", None, &scripts, &wasm).unwrap(),
            "wasm"
        );
        assert_eq!(
            provider_alias_target_kind("foo", Some("agent2api-wasm-foo"), &scripts, &wasm).unwrap(),
            "wasm"
        );
        assert!(provider_alias_target_kind("phanthy", Some("other-pkg"), &scripts, &wasm).is_err());
        assert!(
            provider_alias_target_kind("bar", None, &scripts, &wasm).is_err(),
            "legacy_unsupported 的包不算可绑定目标"
        );
        assert!(provider_alias_target_kind("missing", None, &scripts, &wasm).is_err());
        assert!(provider_alias_target_kind("custom-x", None, &scripts, &wasm).is_err());
    }
}
