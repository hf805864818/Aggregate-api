//! 第三方沙箱插件公网访问层：严格 HTTPS、禁止私网/本机地址、DNS 绑定与受控跳转。
//!
//! ── 镜像兜底（本轮新增）─────────────────────────────────────────
//! 插件资产在部分网络下直连不稳（GitHub Releases 时通时不通）。下载因此按
//! **候选序列**尝试：**直连原地址优先**，失败后依次换镜像前缀重试。
//!
//! 契约（三条，缺一条就不是「换通道」而是「换信任」）：
//!   1. **每个候选都重新过一遍 `validate_public_https_url`**：镜像前缀本身必须是
//!      公网 HTTPS，拼出来的候选地址同样要过一遍；走镜像不放宽私网 / 本机 / 非
//!      HTTPS 校验。
//!   2. **大小与超时限制逐次生效**：每个候选都用同一份 `max_bytes` 与
//!      `timeout_ms`，镜像不享有任何例外。
//!   3. **最终校验不变**：调用方拿到的仍是原始字节，SHA-256 与包签名校验照旧
//!      在下载之后跑（`plugin_host::update::download` / `third_party::install`）。
//!
//! 配置来源（按优先级）：
//!   · 环境变量 `AGENT2API_PLUGIN_MIRROR`：逗号分隔的前缀列表；
//!   · `{config_dir}/plugin-mirrors.json`：`["https://…/", …]` 或 `{ "prefixes": [ … ] }`；
//!   · 都没有 → 内置默认（`DEFAULT_MIRROR_PREFIXES`）。
//! 显式配成空列表（env 为空串 / 文件里是 `[]`）表示**只用直连**。
//!
//! 前缀写法两种：`https://gh-proxy.com/`（把原地址整段接在后面，gh-proxy 家族的习惯）
//! 与 `https://mirror.example.com/archive/{url}`（`{url}` 占位替换）。配成别的形状
//! 一律被 `normalize_mirror_prefix` 丢掉，不会进候选序列。

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use serde_json::Value;

use crate::server::core::egress;
use crate::server::core::update::{client as update_client, website};

const MAX_REDIRECTS: usize = 5;
const MAX_ERROR_BODY_BYTES: usize = 4096;
const ERROR_BODY_TIMEOUT_MS: u64 = 3_000;
const USER_AGENT: &str = "agent2api-third-party-plugin/1";

/// 下载失败的**结构化错误**（上游 v3.6.10 引入）：带可选 HTTP 状态码。
/// `is_not_found()` 供安装链路区分 404（目录刷新兜底），状态码只在
/// `fetch_one` 的非 2xx 分支生成；其余错误状态为 `None`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadError {
    pub status: Option<u16>,
    pub message: String,
}

impl DownloadError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            status: None,
            message: message.into(),
        }
    }

    pub fn http(status: u16, message: impl Into<String>) -> Self {
        Self {
            status: Some(status),
            message: message.into(),
        }
    }

    pub fn is_not_found(&self) -> bool {
        self.status == Some(404)
    }
}

/// 镜像前缀列表的环境变量名（逗号分隔）。
pub const MIRROR_ENV: &str = "AGENT2API_PLUGIN_MIRROR";
/// 镜像前缀列表的配置文件（落在 `{config_dir}` 下）。
pub const MIRROR_FILE_NAME: &str = "plugin-mirrors.json";
/// 内置默认镜像前缀：国内可达的两个 GitHub 反代。
pub const DEFAULT_MIRROR_PREFIXES: [&str; 2] = ["https://gh-proxy.com/", "https://ghfast.top/"];
/// 错误文案里的稳定标记：手机端据此提示「可在桌面端配置插件镜像」。
pub const MIRROR_EXHAUSTED_MARKER: &str = "插件镜像";

pub fn is_forbidden_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_forbidden_v4(v4),
        IpAddr::V6(v6) => is_forbidden_v6(v6),
    }
}

fn is_forbidden_v4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (a == 100 && (64..=127).contains(&b)) // CGNAT 100.64.0.0/10
        || (a == 198 && (b == 18 || b == 19)) // 基准测试网段 198.18.0.0/15
        || a == 0
        || a >= 240
}

fn is_forbidden_v6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_forbidden_v4(mapped);
    }
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (seg0 & 0xfe00) == 0xfc00 // ULA fc00::/7
        || (seg0 & 0xffc0) == 0xfe80 // link-local fe80::/10
        || (seg0 & 0xffc0) == 0xfec0 // site-local fec0::/10
}

pub fn validate_public_https_url(raw: &str) -> Result<url::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return Err("插件源地址不能为空且不能超过 1024 个字符".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "插件源地址格式无效".to_string())?;
    if parsed.scheme() != "https" {
        return Err("第三方插件源和下载地址只允许使用 HTTPS".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("地址不能包含账号或密码".to_string());
    }
    if parsed.fragment().is_some() {
        return Err("地址不能包含锚点片段（#）".to_string());
    }
    let host = parsed
        .host_str()
        .map(str::to_ascii_lowercase)
        .filter(|host| !host.is_empty())
        .ok_or_else(|| "地址缺少有效域名".to_string())?;
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".lan")
        || host.ends_with(".home.arpa")
    {
        return Err("不允许访问本机或局域网内网地址".to_string());
    }
    if let Ok(ip) = host.trim_matches(|ch| ch == '[' || ch == ']').parse::<IpAddr>() {
        if is_forbidden_ip(ip) {
            return Err("不允许访问本机、私网或保留 IP 地址".to_string());
        }
    }
    Ok(parsed)
}

/* ─── 镜像前缀：解析 / 规范化 / 候选序列 ───────────────────────── */

/// 拆逗号分隔的前缀列表。空串 → 空列表（**表示只用直连**），重复项去掉。
pub fn parse_mirror_prefixes(raw: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for part in raw.split(',') {
        let item = part.trim();
        if item.is_empty() || out.iter().any(|seen| seen == item) {
            continue;
        }
        out.push(item.to_string());
    }
    out
}

/// 前缀规范化：必须是**公网 HTTPS**，`{url}` 模板或「末尾补 `/` 后整段拼接」两种形状。
/// 不合规返回 `None`（调用方记入 rejected，不静默降级）。
pub fn normalize_mirror_prefix(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let templated = trimmed.contains("{url}");
    let normalized = if templated || trimmed.ends_with('/') {
        trimmed.to_string()
    } else {
        format!("{trimmed}/")
    };
    // 用探针地址验证前缀自身（含模板形状）：主机必须是公网 HTTPS。
    let probe = normalized.replace("{url}", "https://example.com/probe.png");
    validate_public_https_url(&probe).ok()?;
    Some(normalized)
}

fn sanitize_prefixes(prefixes: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for prefix in prefixes {
        let Some(normalized) = normalize_mirror_prefix(&prefix) else {
            continue;
        };
        if !out.iter().any(|seen| seen == &normalized) {
            out.push(normalized);
        }
    }
    out
}

/// `{config_dir}/plugin-mirrors.json` 里的前缀。文件缺失 / 解析失败 → `None`（回落默认）。
fn mirror_file_prefixes() -> Option<Vec<String>> {
    let path = crate::server::config::config_dir().join(MIRROR_FILE_NAME);
    let raw = std::fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    let items = match value {
        Value::Array(items) => items,
        Value::Object(map) => map.get("prefixes")?.as_array()?.clone(),
        _ => return None,
    };
    Some(
        items
            .iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .collect(),
    )
}

/// 当前生效的镜像前缀：env → 配置文件 → 内置默认。返回已规范化、已去重的列表。
pub fn mirror_prefixes() -> Vec<String> {
    if let Some(raw) = std::env::var_os(MIRROR_ENV) {
        return sanitize_prefixes(parse_mirror_prefixes(&raw.to_string_lossy()));
    }
    if let Some(items) = mirror_file_prefixes() {
        return sanitize_prefixes(items);
    }
    sanitize_prefixes(
        DEFAULT_MIRROR_PREFIXES
            .iter()
            .map(|item| item.to_string())
            .collect(),
    )
}

/// 一次下载尝试：`mirror` 为 `None` 表示直连原地址。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DownloadAttempt {
    pub url: String,
    pub mirror: Option<String>,
}

/// 直连 + 镜像的候选序列。**直连永远排第一**，镜像按配置顺序追加。
/// 返回 `(尝试序列, 被拒绝的前缀及原因)`；被拒绝的前缀不会静默降级成直连。
pub fn download_attempts(raw_url: &str, prefixes: &[String]) -> (Vec<DownloadAttempt>, Vec<String>) {
    let mut attempts = vec![DownloadAttempt {
        url: raw_url.trim().to_string(),
        mirror: None,
    }];
    let mut rejected: Vec<String> = Vec::new();
    for prefix in prefixes {
        match mirror_candidate(raw_url, prefix) {
            Ok(url) => attempts.push(DownloadAttempt {
                url,
                mirror: Some(prefix.clone()),
            }),
            Err(reason) => rejected.push(format!("{prefix}：{reason}")),
        }
    }
    (attempts, rejected)
}

/// 单个前缀 → 候选地址。**这里就是「每次尝试都重新过校验」的落点**：
/// 前缀先规范化（公网 HTTPS），拼好的候选地址再校验一次。
fn mirror_candidate(raw_url: &str, prefix: &str) -> Result<String, String> {
    let normalized =
        normalize_mirror_prefix(prefix).ok_or_else(|| "镜像前缀必须是公网 HTTPS 地址".to_string())?;
    let raw = raw_url.trim();
    if raw.is_empty() {
        return Err("原始下载地址为空".to_string());
    }
    let candidate = if normalized.contains("{url}") {
        normalized.replace("{url}", raw)
    } else {
        format!("{normalized}{raw}")
    };
    validate_public_https_url(&candidate)?;
    Ok(candidate)
}

/* ─── 出网 ─────────────────────────────────────────────────── */

async fn resolve_public_addrs(host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    let resolved = tokio::time::timeout(
        Duration::from_secs(8),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| format!("解析域名 {host} 超时"))?
    .map_err(|error| format!("解析域名 {host} 失败：{error}"))?;
    let mut addrs = Vec::new();
    for addr in resolved {
        if is_forbidden_ip(addr.ip()) {
            return Err(format!("域名 {host} 解析到本机或私网地址，已拒绝连接"));
        }
        addrs.push(addr);
    }
    if addrs.is_empty() {
        return Err(format!("域名 {host} 没有可用的公网地址"));
    }
    Ok(addrs)
}

/// 一次下载的结果：字节、响应声明的类型、以及**这次是不是走了镜像**（`Some(前缀)`）。
pub struct PublicDownload {
    pub bytes: Vec<u8>,
    pub content_type: Option<String>,
    pub mirror: Option<String>,
}

/// 直连 + 镜像候选依次尝试。全部失败时，若配过镜像，错误文案带上「插件镜像」标记。
pub async fn fetch_public_bytes_with_mirrors(
    raw_url: &str,
    accept: &str,
    max_bytes: usize,
    timeout_ms: u64,
) -> Result<PublicDownload, String> {
    let mut noop = |_received: u64, _total: u64| {};
    fetch_public_bytes_with_mirrors_progress(raw_url, accept, max_bytes, timeout_ms, &mut noop).await
}

/// `progress: &mut dyn FnMut` 会踩到两个坑：`dyn FnMut` 不自动 `Send`，而这里
/// 的 future 要被 axum 的 `Handler`（以及 `spawn_task`）当 `Send` future 用 ——
/// 一个非 `Send` 的回调参数会让整条安装链路的 handler 全部编译不过。所以这里用
/// 泛型 `F: FnMut + Send`，让编译器自己核对调用方传进来的闭包是不是 `Send`。
pub async fn fetch_public_bytes_with_mirrors_progress<F>(
    raw_url: &str,
    accept: &str,
    max_bytes: usize,
    timeout_ms: u64,
    progress: &mut F,
) -> Result<PublicDownload, String>
where
    F: FnMut(u64, u64) + Send,
{
    // 直连地址先过一遍校验：非法地址不该因为「有镜像」而进入尝试序列。
    validate_public_https_url(raw_url)?;
    let prefixes = mirror_prefixes();
    let (attempts, rejected) = download_attempts(raw_url, &prefixes);
    let mirror_count = attempts.iter().filter(|item| item.mirror.is_some()).count();
    let mut last_error = "无法连接第三方地址".to_string();
    for attempt in &attempts {
        // 显式 reborrow：`&mut dyn FnMut` 按值传会 move，循环第二轮就用不了了。
        match fetch_one(&attempt.url, accept, max_bytes, timeout_ms, &mut *progress).await {
            Ok((bytes, content_type)) => {
                return Ok(PublicDownload {
                    bytes,
                    content_type,
                    mirror: attempt.mirror.clone(),
                })
            }
            Err(error) => {
                last_error = match &attempt.mirror {
                    Some(prefix) => format!("镜像 {prefix} 失败：{}", error.message),
                    None => error.message,
                }
            }
        }
    }
    Err(mirror_failure_message(last_error, mirror_count, &rejected))
}

/// 全部候选都失败时的错误文案。
///
/// `mirror_count == 0`（没配镜像）时**原样返回直连错误** —— 只配直连的部署不该看到
/// 「镜像也失败」这种它根本没试过的说法。配过镜像才追加标记与配置指路。
pub fn mirror_failure_message(last_error: String, mirror_count: usize, rejected: &[String]) -> String {
    if mirror_count == 0 {
        return last_error;
    }
    let mut out = format!(
        "{last_error}；直连与 {mirror_count} 个{MIRROR_EXHAUSTED_MARKER}均不可用，可在桌面端配置{MIRROR_EXHAUSTED_MARKER}（{MIRROR_ENV} 或 {{config_dir}}/{MIRROR_FILE_NAME}）后重试"
    );
    if !rejected.is_empty() {
        out.push_str(&format!(
            "（另有 {} 个不合规的前缀已被忽略：{}）",
            rejected.len(),
            rejected.join("；")
        ));
    }
    out
}

pub async fn fetch_public_bytes(
    raw_url: &str,
    accept: &str,
    max_bytes: usize,
    timeout_ms: u64,
) -> Result<(Vec<u8>, Option<String>), String> {
    let download = fetch_public_bytes_with_mirrors(raw_url, accept, max_bytes, timeout_ms).await?;
    Ok((download.bytes, download.content_type))
}

/// **单地址**取回，不展开镜像候选。
///
/// 给「自己已经排好候选序列」的调用方用（官方包下载：直连官网 → 逐个镜像）。
/// 若这里再套一层镜像展开，镜像地址会被前缀二次拼接，得到一个谁也不认识的地址。
pub async fn fetch_public_single(
    raw_url: &str,
    accept: &str,
    max_bytes: usize,
    timeout_ms: u64,
) -> Result<PublicDownload, String> {
    let mut noop = |_received: u64, _total: u64| {};
    fetch_public_single_progress(raw_url, accept, max_bytes, timeout_ms, &mut noop).await
}

pub async fn fetch_public_single_progress<F>(
    raw_url: &str,
    accept: &str,
    max_bytes: usize,
    timeout_ms: u64,
    progress: &mut F,
) -> Result<PublicDownload, String>
where
    F: FnMut(u64, u64) + Send,
{
    let (bytes, content_type) =
        fetch_one(raw_url, accept, max_bytes, timeout_ms, progress).await.map_err(|e| e.message)?;
    Ok(PublicDownload {
        bytes,
        content_type,
        mirror: None,
    })
}

/// **带 HTTP 状态码**的单地址取回（上游 v3.6.10 的安装链路契约）：与
/// [`fetch_public_bytes`] 不同，错误是 [`DownloadError`]，调用方用
/// `is_not_found()` 区分 404 走目录刷新兜底。单地址直取、不展开镜像 ——
/// 与 [`fetch_public_single`] 同一语义（候选序列由调用方排）。
pub async fn fetch_public_bytes_checked(
    raw_url: &str,
    accept: &str,
    max_bytes: usize,
    timeout_ms: u64,
) -> Result<(Vec<u8>, Option<String>), DownloadError> {
    let mut noop = |_received: u64, _total: u64| {};
    fetch_one(raw_url, accept, max_bytes, timeout_ms, &mut noop).await
}

pub async fn fetch_public_json(raw_url: &str, max_bytes: usize, timeout_ms: u64) -> Result<Value, String> {
    let (bytes, _) = fetch_public_bytes(raw_url, "application/json", max_bytes, timeout_ms).await?;
    serde_json::from_slice(&bytes).map_err(|_| "远端返回的不是合法 JSON".to_string())
}

pub async fn download_community_wasm_asset(url: &str, max_bytes: usize) -> Result<Vec<u8>, DownloadError> {
    if !website::community_plugins_download_url(url) {
        return Err(DownloadError::new("社区沙箱插件下载地址不在官网受控分发路径内"));
    }
    let headers = vec![
        ("User-Agent".to_string(), USER_AGENT.to_string()),
        ("Accept".to_string(), "application/octet-stream".to_string()),
    ];
    let response = website::request(url, &headers, Some(90_000))
        .await
        .map_err(|error| DownloadError::new(error.message))?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let message = match read_error_snippet(response).await {
            Some(detail) => format!("下载社区插件包失败：{detail}"),
            None => format!("下载社区插件包失败：官网返回 HTTP {status}"),
        };
        return Err(DownloadError::http(status, message));
    }
    read_limited(response, max_bytes, 90_000)
        .await
        .map_err(DownloadError::new)
}

fn extract_website_error(bytes: &[u8]) -> Option<String> {
    let parsed: Value = serde_json::from_slice(bytes).ok()?;
    let raw = parsed
        .get("error")
        .or_else(|| parsed.get("message"))
        .and_then(Value::as_str)?;
    let cleaned = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed: String = cleaned
        .chars()
        .filter(|ch| !ch.is_control())
        .take(200)
        .collect();
    (!trimmed.is_empty()).then_some(trimmed)
}

async fn read_error_snippet(mut response: reqwest::Response) -> Option<String> {
    let bytes = tokio::time::timeout(Duration::from_millis(ERROR_BODY_TIMEOUT_MS), async {
        let mut out = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            let remaining = MAX_ERROR_BODY_BYTES.saturating_sub(out.len());
            if remaining == 0 {
                break;
            }
            out.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            if out.len() >= MAX_ERROR_BODY_BYTES {
                break;
            }
        }
        Some(out)
    })
    .await
    .ok()??;
    extract_website_error(&bytes)
}

/// 单个 URL 的取回（不含镜像逻辑）：严格校验 + 受控跳转 + 出网候选。
async fn fetch_one<F>(
    raw_url: &str,
    accept: &str,
    max_bytes: usize,
    timeout_ms: u64,
    progress: &mut F,
) -> Result<(Vec<u8>, Option<String>), DownloadError>
where
    F: FnMut(u64, u64) + Send,
{
    let initial = validate_public_https_url(raw_url).map_err(DownloadError::new)?;
    let candidates = update_client::resolve_egress_candidates().map_err(DownloadError::new)?;
    let mut last_error = DownloadError::new("无法连接第三方地址");

    for (_, egress_target) in candidates {
        let mut target = initial.clone();
        let attempt = async {
            for _ in 0..=MAX_REDIRECTS {
                let host = target
                    .host_str()
                    .ok_or_else(|| DownloadError::new("地址缺少主机名"))?
                    .to_string();
                let port = target.port_or_known_default().unwrap_or(443);
                let client = match &egress_target {
                    update_client::UpdateEgress::Proxy(proxy) => {
                        egress::resolved_client(Some(proxy), false, "", &[]).map_err(DownloadError::new)?
                    }
                    update_client::UpdateEgress::SystemProxy
                        if crate::server::core::proxies::system::intercepts(target.as_str()) =>
                    {
                        egress::resolved_client(None, true, "", &[]).map_err(DownloadError::new)?
                    }
                    update_client::UpdateEgress::SystemProxy
                    | update_client::UpdateEgress::Direct => {
                        let addrs = resolve_public_addrs(&host, port).await.map_err(DownloadError::new)?;
                        egress::resolved_client(None, false, &host, &addrs).map_err(DownloadError::new)?
                    }
                };
                let response = tokio::time::timeout(
                    Duration::from_millis(timeout_ms.min(25_000)),
                    client
                        .get(target.clone())
                        .header(reqwest::header::USER_AGENT, USER_AGENT)
                        .header(reqwest::header::ACCEPT, accept)
                        .header(reqwest::header::ACCEPT_ENCODING, "identity")
                        .send(),
                )
                .await
                .map_err(|_| DownloadError::new(format!("连接 {host} 超时")))?
                .map_err(|error| {
                    DownloadError::new(format!(
                        "无法连接 {host}：{}",
                        egress::describe_error_detail(&error)
                    ))
                })?;

                if response.status().is_redirection() {
                    let location = response
                        .headers()
                        .get(reqwest::header::LOCATION)
                        .and_then(|value| value.to_str().ok())
                        .ok_or_else(|| DownloadError::new("跳转响应缺少目标地址"))?;
                    let next = target
                        .join(location)
                        .map_err(|_| DownloadError::new("跳转目标地址无效"))?;
                    target = validate_public_https_url(next.as_str()).map_err(DownloadError::new)?;
                    continue;
                }
                if !response.status().is_success() {
                    let status = response.status().as_u16();
                    return Err(DownloadError::http(status, format!("远端返回 HTTP {status}")));
                }
                let content_type = response
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string);
                let bytes = read_limited_progress(response, max_bytes, timeout_ms, progress)
                    .await
                    .map_err(DownloadError::new)?;
                return Ok((bytes, content_type));
            }
            Err(DownloadError::new("跳转次数过多"))
        }
        .await;

        match attempt {
            Ok(result) => return Ok(result),
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

async fn read_limited(
    response: reqwest::Response,
    max_bytes: usize,
    timeout_ms: u64,
) -> Result<Vec<u8>, String> {
    let mut noop = |_received: u64, _total: u64| {};
    read_limited_progress(response, max_bytes, timeout_ms, &mut noop).await
}

async fn read_limited_progress<F>(
    mut response: reqwest::Response,
    max_bytes: usize,
    timeout_ms: u64,
    progress: &mut F,
) -> Result<Vec<u8>, String>
where
    F: FnMut(u64, u64) + Send,
{
    if response
        .content_length()
        .is_some_and(|size| size > max_bytes as u64)
    {
        return Err(format!(
            "文件超过 {} MiB 上限",
            (max_bytes / (1024 * 1024)).max(1)
        ));
    }
    let total = response.content_length().unwrap_or(0);
    progress(0, total);
    tokio::time::timeout(Duration::from_millis(timeout_ms), async {
        let mut out = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| format!("下载中断：{error}"))?
        {
            if out.len().saturating_add(chunk.len()) > max_bytes {
                return Err(format!(
                    "文件超过 {} MiB 上限",
                    (max_bytes / (1024 * 1024)).max(1)
                ));
            }
            out.extend_from_slice(&chunk);
            progress(out.len() as u64, total);
        }
        if out.is_empty() {
            return Err("下载到的内容为空".to_string());
        }
        Ok(out)
    })
    .await
    .map_err(|_| "下载超时".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_private_and_non_https_urls() {
        assert!(validate_public_https_url("http://example.com/plugins.json").is_err());
        assert!(validate_public_https_url("https://localhost/plugins.json").is_err());
        assert!(validate_public_https_url("https://127.0.0.1/plugins.json").is_err());
        assert!(validate_public_https_url("https://192.168.1.5/plugins.json").is_err());
        assert!(validate_public_https_url("https://10.0.0.1/plugins.json").is_err());
        assert!(validate_public_https_url("https://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_public_https_url("https://[::1]/plugins.json").is_err());
        assert!(validate_public_https_url("https://user:pass@example.com/a.json").is_err());
        assert!(validate_public_https_url("https://plugins.example.com/catalog.json").is_ok());
    }

    /// 直连排第一，镜像按配置顺序追加，且前缀拼在原地址前面。
    #[test]
    fn mirror_prefixes_are_tried_after_the_direct_url() {
        let url = "https://github.com/o/r/releases/download/v1/pack-1.0.0.zip";
        let prefixes = vec![
            "https://gh-proxy.com/".to_string(),
            "https://ghfast.top".to_string(),
        ];
        let (attempts, rejected) = download_attempts(url, &prefixes);
        assert!(rejected.is_empty(), "合规前缀不该被拒：{rejected:?}");
        assert_eq!(attempts.len(), 3);
        assert_eq!(attempts[0].mirror, None);
        assert_eq!(attempts[0].url, url);
        assert_eq!(
            attempts[1].url,
            "https://gh-proxy.com/https://github.com/o/r/releases/download/v1/pack-1.0.0.zip"
        );
        assert_eq!(attempts[1].mirror.as_deref(), Some("https://gh-proxy.com/"));
        // 没写末尾斜杠的前缀被补齐，不会拼出 `ghfast.tophttps://…` 这种坏地址
        assert_eq!(
            attempts[2].url,
            "https://ghfast.top/https://github.com/o/r/releases/download/v1/pack-1.0.0.zip"
        );
    }

    /// 走镜像不放宽私网 / 非 HTTPS 校验：不合规前缀直接退出候选序列。
    #[test]
    fn mirror_download_still_validates_private_addresses() {
        let url = "https://github.com/o/r/releases/download/v1/pack-1.0.0.zip";
        let prefixes = vec![
            "https://127.0.0.1/".to_string(),          // 本机
            "http://gh-proxy.com/".to_string(),        // 非 HTTPS
            "https://192.168.1.9/m/".to_string(),      // 私网
            "https://[::1]/".to_string(),              // 本机 v6
            "https://mirror.example.com/".to_string(), // 唯一的合规前缀
        ];
        let (attempts, rejected) = download_attempts(url, &prefixes);
        assert_eq!(attempts.len(), 2, "只剩直连 + 合规镜像：{attempts:?}");
        assert_eq!(attempts[0].mirror, None);
        assert_eq!(
            attempts[1].mirror.as_deref(),
            Some("https://mirror.example.com/")
        );
        assert_eq!(
            rejected.len(),
            4,
            "四个不合规前缀都要被记下来：{rejected:?}"
        );
        for prefix in &prefixes[..4] {
            assert!(
                rejected.iter().any(|line| line.starts_with(prefix)),
                "{prefix} 应被拒绝"
            );
        }
        // 拼出来的候选地址本身也要过校验：私网镜像拼完还是私网
        assert!(validate_public_https_url(
            "https://127.0.0.1/https://github.com/o/r/releases/download/v1/pack.zip"
        )
        .is_err());
    }

    /// 空列表 = 只用直连：没有镜像候选，也没有「镜像都失败」的额外文案。
    #[test]
    fn empty_mirror_list_means_direct_only() {
        let url = "https://github.com/o/r/releases/download/v1/pack-1.0.0.zip";
        let (attempts, rejected) = download_attempts(url, &[]);
        assert_eq!(attempts.len(), 1);
        assert_eq!(attempts[0].mirror, None);
        assert_eq!(attempts[0].url, url);
        assert!(rejected.is_empty());
        // 显式空串同样表示「只用直连」（而不是回落默认）
        assert!(parse_mirror_prefixes("").is_empty());
        assert!(parse_mirror_prefixes("  ,  ").is_empty());
        // 没配镜像时错误文案不带「插件镜像」标记
        let plain = mirror_failure_message("无法连接 example.com".to_string(), 0, &[]);
        assert!(!plain.contains(MIRROR_EXHAUSTED_MARKER));
        // 配过镜像且全失败时带标记，并指出去哪儿配
        let marked = mirror_failure_message("无法连接 example.com".to_string(), 2, &[]);
        assert!(marked.contains(MIRROR_EXHAUSTED_MARKER));
        assert!(marked.contains(MIRROR_ENV));
    }

    /// 上游 v3.6.10：官网错误正文抽取与 404 状态跟踪。
    #[test]
    fn extracts_website_json_error_reason_and_tracks_404() {
        let body = r#"{"success":false,"error":"该社区插件版本未被收录或已下架"}"#.as_bytes();
        assert_eq!(
            extract_website_error(body).as_deref(),
            Some("该社区插件版本未被收录或已下架")
        );
        assert_eq!(
            extract_website_error(r#"{"message":"  暂不可用\n请稍后重试 "}"#.as_bytes()).as_deref(),
            Some("暂不可用 请稍后重试")
        );
        assert_eq!(extract_website_error(b"<html>404</html>"), None);
        assert_eq!(extract_website_error(br#"{"error":"   "}"#), None);

        assert!(DownloadError::http(404, "not found").is_not_found());
        assert!(!DownloadError::http(502, "bad gateway").is_not_found());
        assert!(!DownloadError::new("timeout").is_not_found());
    }
}
