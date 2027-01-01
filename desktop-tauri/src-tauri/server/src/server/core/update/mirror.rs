//! A2A-UPDATE-MIRROR-FIX: OEM 安装包下载的 GitHub 加速镜像并发测速。
//!
//! ── 为什么要有这个模块 ─────────────────────────────────────────
//! OEM 的安装包托管在本 fork 的 GitHub Release 上。部分网络环境下直连
//! `github.com` 很慢甚至超时，而各个公共 GitHub 加速镜像的可用性随时间、
//! 地区波动明显（同一个镜像此刻很快、过一会可能 DNS 都解析不到）。
//! 所以这里不写死任何镜像顺序，而是**每次下载前并发探测**，谁先给出
//! 有效响应就用谁。
//!
//! ── 安全边界（重要）────────────────────────────────────────────
//! 镜像只改变「从哪里取字节」，**不改变**「什么地址是可信的」：
//! - 调用方仍然只拿 `github.com/<owner>/<repo>/releases/download/...` 这个
//!   可信地址做来源校验（见 `website::oem_github_asset_url`），本模块只在
//!   真正发请求前把它改写成 `<mirror>/<可信地址>`；
//! - 探测请求只接受 `206 Partial Content`（镜像必须支持 Range，且必须
//!   真的在转发目标文件，而不是返回一个 200 的 HTML 落地页）；
//! - 下载完成后仍由调用方按可信发布记录校验 **大小与 SHA-256**，所以
//!   即便某个镜像返回被篡改或截断的内容，也会在校验处被拒绝。
//!
//! 探测用的是 `Range: bytes=0-0`：只取 1 个字节，既能确认链路通、又几乎
//! 不耗流量；「谁先返回」即视为「谁当前最快」。

use std::time::{Duration, Instant};

/// 公共 GitHub 加速镜像前缀。顺序无意义（并发探测，先到先用）。
pub const GITHUB_MIRRORS: &[&str] = &[
    "https://ghfast.top/",
    "https://gh-proxy.com/",
    "https://gh-proxy.org/",
    "https://ghproxy.net/",
];

/// 探测的超时上限：超过这个时间还没有任何候选给出有效响应，就放弃镜像
/// 加速、按原有方式继续（直连）。
const PROBE_TIMEOUT: Duration = Duration::from_secs(6);

/// 单个候选探测的超时（连接 + 首字节）。
const PROBE_PER_ATTEMPT: Duration = Duration::from_secs(5);

/// 选中的下载通道。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MirrorChoice {
    /// 实际发请求用的地址（直连时与 `trusted` 相同）。
    pub request_url: String,
    /// 被改写的可信地址（仅供日志与排查）。
    pub trusted_url: String,
    /// 命中的镜像前缀；`None` 表示直连。
    pub mirror: Option<&'static str>,
}

/// 把可信的 GitHub 地址改写为镜像地址。非 OEM GitHub 资产地址返回 `None`，
/// 保证镜像不会被用于任意 URL。
pub fn mirror_url(mirror: &str, trusted: &str) -> Option<String> {
    super::website::oem_github_asset_url(trusted).then(|| format!("{mirror}{trusted}"))
}

/// 判断一个地址是否落在配置的镜像域名下（用于放行镜像内部的重定向）。
/// 仅匹配 `https://<mirror-host>/` 前缀，不允许 userinfo / fragment。
pub fn is_mirror_url(value: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else { return false };
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else { return false };
    GITHUB_MIRRORS.iter().any(|mirror| {
        mirror
            .trim_start_matches("https://")
            .trim_end_matches('/')
            .eq_ignore_ascii_case(host)
    }) && url.port().is_none_or(|port| port == 443)
}

/// 并发探测「直连 + 全部镜像」，返回最先给出有效 `206` 的通道。
///
/// 所有候选都失败时返回 `None`，由调用方回退到原有直连逻辑（保持修复前
/// 的行为与报错文案）。
pub async fn pick_fastest(
    trusted: &str,
    client: &reqwest::Client,
    user_agent: &str,
) -> Option<MirrorChoice> {
    if !super::website::oem_github_asset_url(trusted) {
        return None;
    }
    let mut candidates: Vec<MirrorChoice> = GITHUB_MIRRORS
        .iter()
        .filter_map(|mirror| mirror_url(mirror, trusted).map(|request_url| MirrorChoice {
            request_url,
            trusted_url: trusted.to_string(),
            mirror: Some(mirror),
        }))
        .collect();
    // 直连始终参与竞速：网络好的时候它往往就是最快的，而且不依赖第三方。
    candidates.push(MirrorChoice {
        request_url: trusted.to_string(),
        trusted_url: trusted.to_string(),
        mirror: None,
    });

    // 所有候选同时起跑；每完成一个就检查一次 —— 失败的（超时、非 206）
    // 直接丢弃并继续等其余候选，直到某个成功或整体超时。
    let probes: Vec<_> = candidates
        .iter()
        .map(|choice| Box::pin(probe(choice, client, user_agent)))
        .collect();
    let mut probes = probes;
    let started = Instant::now();
    loop {
        if probes.is_empty() || started.elapsed() >= PROBE_TIMEOUT {
            return None;
        }
        let (result, _index, rest) = futures::future::select_all(probes).await;
        probes = rest;
        if result.is_some() {
            return result;
        }
    }
}

/// 单个候选的探测：只认 `206`，其余（含 200 的落地页、403、超时）都算失败。
async fn probe(
    choice: &MirrorChoice,
    client: &reqwest::Client,
    user_agent: &str,
) -> Option<MirrorChoice> {
    let request = client
        .get(&choice.request_url)
        .header(reqwest::header::RANGE, "bytes=0-0")
        .header(reqwest::header::USER_AGENT, user_agent)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .timeout(PROBE_PER_ATTEMPT)
        .send();
    match tokio::time::timeout(PROBE_PER_ATTEMPT, request).await {
        Ok(Ok(response)) if response.status().as_u16() == 206 => Some(choice.clone()),
        _ => None,
    }
}

/// 探测整体的时间预算，供调用方在日志里说明为何回退。
pub fn probe_budget() -> Duration {
    PROBE_TIMEOUT
}

/// 记录一次选路结果耗时（毫秒），便于日志里给出「测速用了多久」。
pub fn elapsed_ms(start: Instant) -> u128 {
    start.elapsed().as_millis()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRUSTED: &str =
        "https://github.com/hf805864818/Aggregate-api/releases/download/oem-v3.8.0-oem.1/Agent2API-3.8.0-oem.1.apk";

    #[test]
    fn mirror_url_only_applies_to_oem_github_assets() {
        let mirrored = mirror_url("https://gh-proxy.com/", TRUSTED).expect("oem asset should mirror");
        assert_eq!(mirrored, format!("https://gh-proxy.com/{TRUSTED}"));
        assert!(mirror_url(
            "https://gh-proxy.com/",
            "https://agent2api.dev/downloads/Agent2Builder/agent2api-releases/v3.6.10/x.exe"
        )
        .is_none());
        assert!(mirror_url("https://gh-proxy.com/", "https://github.com/other/repo/releases/download/v1/a.apk").is_none());
        assert!(mirror_url("https://gh-proxy.com/", "http://github.com/hf805864818/Aggregate-api/releases/download/oem-v1/Agent2API-1.apk").is_none());
    }

    #[test]
    fn mirror_list_has_the_four_configured_hosts() {
        let hosts: Vec<&str> = GITHUB_MIRRORS
            .iter()
            .map(|m| m.trim_start_matches("https://").trim_end_matches('/'))
            .collect();
        assert_eq!(hosts, ["ghfast.top", "gh-proxy.com", "gh-proxy.org", "ghproxy.net"]);
        for mirror in GITHUB_MIRRORS {
            assert!(mirror.starts_with("https://") && mirror.ends_with('/'));
        }
    }

    #[test]
    fn direct_choice_keeps_trusted_url_verbatim() {
        let choice = MirrorChoice {
            request_url: TRUSTED.to_string(),
            trusted_url: TRUSTED.to_string(),
            mirror: None,
        };
        assert_eq!(choice.request_url, choice.trusted_url);
    }

    #[test]
    fn is_mirror_url_accepts_only_configured_mirror_hosts() {
        for mirror in GITHUB_MIRRORS {
            assert!(is_mirror_url(&format!("{mirror}https://github.com/hf805864818/Aggregate-api/releases/download/oem-v1/Agent2API-1.apk")));
        }
        assert!(!is_mirror_url("https://evil.example/https://github.com/hf805864818/Aggregate-api/releases/download/oem-v1/Agent2API-1.apk"));
        assert!(!is_mirror_url("http://gh-proxy.com/https://github.com/x"));
        assert!(!is_mirror_url("https://gh-proxy.com:8443/https://github.com/x"));
        assert!(!is_mirror_url("https://user@gh-proxy.com/https://github.com/x"));
        assert!(!is_mirror_url("not a url"));
    }
}
