//! 管理面板的注册 / 登录 / 刷新 / 登出（`/api/panel/*`）。
//!
//! ── 面板认证模型（双令牌，照 OmniProxy 的语义）────────────────
//! 账号密码是「人」的凭证，API Key 是「程序」的凭证，各管一层：
//!   · 登录成功签发双令牌 —— access（2 小时，path=/）+ refresh
//!     （30 天，path=/api/panel）；`/api/*` 由 `http::require_api_key`
//!     认 access 会话或 API Key；
//!   · access 过期后前端调 `POST /api/panel/refresh` 静默换新
//!     （轮换：旧 refresh 作废、新 refresh 同会话链；重放旧 refresh
//!     会被检测为泄露并整链作废）；
//!   · 首次部署（没有任何管理员）时登录页走注册模式：
//!     `POST /api/panel/setup` 创建管理员并直接登录。
//!
//! ── 防爆破 ──────────────────────────────────────────────────
//! 同一来源连续失败 5 次锁 5 分钟（按 IP，不是全局 —— 全局锁会把
//! 「攻击者锁死管理员」变成一种攻击）。登录端点挂 public 组：调用方
//! 还没有任何凭证，安全性由锁定与 bcrypt 的校验成本承担。

use axum::body::Bytes;
use axum::extract::{ConnectInfo, Query, State};
use axum::http::{header::SET_COOKIE, HeaderMap};
use axum::response::Response;
use std::net::SocketAddr;

use crate::server::access;
use crate::server::altcha;
use crate::server::config;
use crate::server::errors;
use crate::server::http::{ok_json, parse_body};
use crate::server::logging;
use crate::server::ServerState;

fn body_str<'a>(payload: &'a serde_json::Value, field: &str) -> String {
    payload
        .get(field)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

/// 验证失败不计入密码失败次数；校验方式只由服务端配置决定。
async fn check_captcha(payload: &serde_json::Value, local_panel: bool) -> Result<(), Response> {
    crate::server::panel_captcha::verify(payload, local_panel).await
        .map_err(|(status, message)| errors::management_error(status, message))
}

/// `GET /api/panel/captcha` —— 签发一道 ALTCHA challenge（登录页加载时领）。
///
/// 挂 public：领题时用户还没有任何凭证。响应是**裸 challenge JSON**
/// （不带管理 API 的 success/data 信封）—— 官方 widget 直接读顶层字段，
/// 包了信封它就解析失败（altcha-lib 的 challengeHandler 同样发裸对象）。
/// 开关关闭时回 400 —— 前端据此隐藏验证行。
pub async fn captcha_challenge(State(state): State<ServerState>) -> Response {
    let config = config::current();
    if config::captcha::CaptchaSettings::from_config(&config).provider != "altcha" {
        return errors::management_error(409, "当前使用 Turnstile，请刷新登录页后完成验证");
    }
    match altcha::challenge(state.local_panel) {
        Some(challenge) => crate::server::http::raw_json(challenge),
        None => errors::management_error(400, "机器人校验未启用"),
    }
}

/// 客户端要求「令牌进响应体」的请求头（值固定 `body`）。服务端不做任何
/// 来源/环境猜测：标记由前端在传输探测（`cookie_probe`）失败后显式给出。
const TOKEN_BODY_MODE: &str = "x-panel-auth-mode";

/// 最近一次发出的探针（值 + 时刻）——服务器端自持的判据。
///
/// ── 为什么前端配合还不够 ────────────────────────────────────
/// 实测（2026-09-29 两轮）：这个中转对 Set-Cookie / 自定义请求头 / URL
/// 参数的态度无法从服务器侧观测，且浏览器里长期留着早前轮次写下的 90 天
/// 旧探针 —— 页面版本旧、标记被剥、query 被剥，任何一种都会让「前端说了
/// 算」的判定失真。把判据收回服务器：登录 / 刷新时收到的探针 cookie 必须
/// **等于最近发出的那个值且足够新**，才证明「这条通道此刻真的能往返」；
/// 其余一切情况（缺席、旧值、对不上）一律令牌进响应体 —— 宁可多给，不可
/// 错判。直连环境的时序（登录页加载 → 几秒内登录）天然命中；探针超过
/// 窗口后令牌也会进响应体，功能无损（客户端两边都认）。
///
/// ── 为什么是一枚 ───────────────────────────────────────────
/// 探针要预测的是「登录那趟响应的 cookie 能不能存下」，而登录响应现在只发
/// **一条** `Set-Cookie`（会话 cookie 一枚装两段，见 `access::ACCESS_COOKIE`）。
/// 从前种两枚是因为登录发两条 —— 只种一枚的单条探针会被中转原样透传、判成
/// 「通道完好」，而两条却被拼成一条，于是探针通过、会话死循环。判据的形状
/// 必须和被预测的对象一致：现在两边都是一条。
static LAST_ISSUED_PROBE: std::sync::OnceLock<
    std::sync::Mutex<Option<(String, std::time::Instant)>>,
> = std::sync::OnceLock::new();
const PROBE_FRESH_WINDOW: std::time::Duration = std::time::Duration::from_secs(30 * 60);

fn remember_issued_probe(value: &str) {
    let Ok(mut slot) = LAST_ISSUED_PROBE
        .get_or_init(|| std::sync::Mutex::new(None))
        .lock()
    else {
        return;
    };
    *slot = Some((value.to_string(), std::time::Instant::now()));
}

/// 收到的探针 cookie 是否「当前有效」：在场、等于最近发出的那个值、且在窗口内。
/// 同名多条（罐里有陈值）时按「期望值在不在其中」判，不看第一条 ——
/// 与 `access::cookie_values` 的全量口径一致。
fn probe_is_currently_valid(received: &[String]) -> bool {
    let Ok(slot) = LAST_ISSUED_PROBE
        .get_or_init(|| std::sync::Mutex::new(None))
        .lock()
    else {
        return false;
    };
    match &*slot {
        Some((expected, at)) if at.elapsed() < PROBE_FRESH_WINDOW => received.contains(expected),
        _ => false,
    }
}

fn tokens_in_body(
    headers: &HeaderMap,
    query: &std::collections::HashMap<String, String>,
) -> bool {
    // 显式标记（前端探测到 cookie 走不通后自己要求的），走**两条通道**：
    // 自定义请求头 + URL 参数 —— 有的中转剥自定义请求头，query 剥不掉
    // （登录请求能到服务器，它的 query 就完整）。
    let header_marked = headers
        .get(TOKEN_BODY_MODE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.eq_ignore_ascii_case("body"));
    let query_marked = query
        .get("auth-mode")
        .map(|value| value.eq_ignore_ascii_case("body"))
        .unwrap_or(false);
    if header_marked || query_marked {
        return true;
    }
    // A2A-PLATFORM-S04-IMPL：默认**不**把令牌放进响应体。
    //
    // 原逻辑是「探针 cookie 不可用就把令牌塞进 body」，于是 curl、日志、中转、
    // 清过 cookie 的浏览器都会拿到 30 天 refresh —— 泄露面远大于收益。
    // 第一方客户端（网页 ui/login.html、手机 core/auth.ts）本来就显式带
    // `x-panel-auth-mode: body`（或 `?auth-mode=body`），不受影响。
    false
}

/// 判定依据的可读形态（登录日志用）：标记走了哪条通道。
fn marker_source(headers: &HeaderMap, query: &std::collections::HashMap<String, String>) -> &'static str {
    if headers
        .get(TOKEN_BODY_MODE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.eq_ignore_ascii_case("body"))
    {
        "头"
    } else if query
        .get("auth-mode")
        .map(|value| value.eq_ignore_ascii_case("body"))
        .unwrap_or(false)
    {
        "参数"
    } else {
        "无"
    }
}

/// 探针 cookie 的上行情况（登录日志用）：`一枚在` / `都没有`。
///
/// 这一列出现的意义是把「为什么这次令牌进了响应体」写在同一行里，不必再去翻
/// 探针端点的响应。从前这里是三态（`两条都在` / `只有一条` / `都没有`），
/// 「只有一条」是合并型中转的指纹；登录响应改成只发一条会话 cookie 之后，
/// 探针也只发一枚，"缺一条"这个形状不再存在 —— 要测的变成「这一条能不能往返」。
fn probe_shape(headers: &HeaderMap) -> &'static str {
    if access::cookie_values(headers, access::PROBE_COOKIE).is_empty() {
        "都没有"
    } else {
        "一枚在"
    }
}

/// `ANY /api/panel/cookie-probe` —— 会话传输探测（登录页加载时连打两发）。
///
/// 挂 public：探测发生在登录之前。第一发**没有**探针 cookie：种**一枚** 90 天
/// 寿命的探针 cookie（`PROBE_COOKIE`，与登录响应的那条 `Set-Cookie` 同形）并回
/// `roundtrip:false`；第二发浏览器若存得下、发得回且值对得上，服务端回
/// `roundtrip:true` —— 本环境的 cookie 传输完好，登录响应不需要令牌进 body。
/// 第二发仍 `false`（中转剥 Set-Cookie / 浏览器拒存第三方 cookie / 隐私模式）＝
/// cookie 走不通，前端才带 `x-panel-auth-mode: body` 登录。测的是环境的真实传输，
/// 不猜代理行为：哪天中转把 cookie 修好了，直连形态自动回归。
pub async fn cookie_probe(
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    // ── 值比对：带回的必须是**刚发的那把值** ───────────────────
    // cookie 按主机算、不分端口（RFC 6265）——fnOS 网页（:5666）与面板
    // 直连（:3065）共用同一份 cookie 罐：用户先直连过一次，浏览器里就
    // 存下了一份长效探针；从 :5666 的中转进来时这份**旧探针**照样会上行
    // （2026-10-13 实测：dev 上带回来的正是生产那把出现 63 次的僵尸）。
    // 只判「有没有」会被它骗过（实测 2026-09-29：探针 cookie 在场、通道
    // 实际不通、弹回登录页）。所以第二发必须带 `expect=`，服务器比对值。
    let received = access::cookie_values(&headers, access::PROBE_COOKIE);
    if let Some(expected) = non_empty(query.get("expect")) {
        let roundtrip = received.iter().any(|value| value == &expected);
        // 不再补发：补发会洗掉浏览器里那份旧 cookie，干扰下一轮判断
        return ok_json(serde_json::json!({ "roundtrip": roundtrip }));
    }
    // 第一发（无 expect）：发一枚新探针，值随响应体带回（匿名随机串，
    // 无会话语义；HttpOnly 本体 JS 读不到，走 body 才比对得了）
    let first = access::random_hex(16);
    // 长效（90 天）：它发下去之后是「这台浏览器的 cookie 通道完好」的持续标志
    // —— 直连环境的登录 / 刷新请求恒带着它，响应体与旧版逐字一致（见 `tokens_in_body`）。
    let cookie = format!(
        "{}={first}; Path=/; Max-Age={}; HttpOnly; SameSite=Lax",
        access::PROBE_COOKIE,
        90 * 24 * 3600
    );
    remember_issued_probe(&first);
    let mut response = ok_json(serde_json::json!({
        "roundtrip": false,
        "token": first,
    }));
    if let Ok(value) = axum::http::HeaderValue::from_str(&cookie) {
        response.headers_mut().append(SET_COOKIE, value);
    }
    response
}

fn non_empty(value: Option<&String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn issue_response(session: access::IssuedSession, tokens_in_body: bool) -> Response {
    // 令牌进不进响应体由客户端的显式标记决定（见 `tokens_in_body`）：
    // 带 `x-panel-auth-mode: body` 的是「探测到 cookie 走不通」的环境
    // （fnOS docker 管理页这类宿主中转入口），前端把 body 里的令牌存
    // localStorage、后续请求走 `x-panel-token` 头（见 access::session_valid
    // 的说明与 web_shim 的 PANEL_AUTH 段）；不带标记的直连环境与旧版
    // 逐字节一致 —— 令牌只在 HttpOnly cookie 里，JS 读不到。带标记的
    // 环境令牌因此 JS 可读：面板是同源可信代码，用可用性换掉的那部分
    // XSS 面只在「cookie 本来就不可用」的世界里发生。
    let mut payload = serde_json::json!({ "loggedIn": true });
    // 剩余寿命**恒定下发**（两种通道都发）：它不是凭据，cookie 模式下让页面
    // 知道「什么时候该主动续期」同样有用 —— 直连环境一样会撞上每 2 小时一次的
    // access 过期，只是以前只能等 401 才发现（见 `IssuedSession::expires_in`）。
    payload["expiresIn"] = session.expires_in.into();
    if tokens_in_body {
        payload["accessToken"] = session.access_token.into();
        payload["refreshToken"] = session.refresh_token.into();
    }
    let mut response = ok_json(payload);
    // **只发一条** `Set-Cookie`（一枚装 access+refresh）：合并型中转会把多条
    // 拼成一条，属性降级成名为 `path|domain|max-age|…` 的 cookie，新会话存不进
    // 罐子 —— 那正是「经中转开面板每次都要重登」的成因。一条没有可拼的对象。
    if let Ok(value) = axum::http::HeaderValue::from_str(&session.session_cookie) {
        response.headers_mut().append(SET_COOKIE, value);
    }
    response
}

/// `GET /api/panel/status` —— 登录页用它决定显示「注册」还是「登录」。
///
/// 挂 public：打开登录页时用户还没有任何凭证。
pub async fn panel_status(State(state): State<ServerState>) -> Response {
    let config = config::current();
    let mut payload = config::captcha::CaptchaSettings::from_config(&config)
        .public_json(config.captcha_enabled(state.local_panel));
    payload["registered"] = serde_json::json!(access::admin_registered());
    payload["version"] = serde_json::json!(crate::server::core::update::CURRENT_VERSION);
    let min_client = crate::server::core::update::min_desktop_client_version();
    if !min_client.is_empty() {
        payload["minDesktopClientVersion"] = serde_json::json!(min_client);
    }
    payload["oauth"] = crate::server::core::panel_oauth::PanelOauthSettings::from_raw(config.raw())
        .public_status_json();
    let mut response = ok_json(payload);
    response.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
    response
}

/// `POST /api/panel/setup` —— 首次注册管理员（只在无人注册时成功）。
///
/// 密码要求：至少 8 位。bcrypt 哈希只落库（`kv` 的 `panelAdmin`），明文
/// 不留痕。注册成功直接签发会话 —— 用户注册完就进面板，不再输一次。
pub async fn panel_setup(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    body: Bytes,
) -> Response {
    if access::admin_registered() {
        return management_error(409, "管理员账号已存在，无需重复注册");
    }
    // A2A-PLATFORM S-03：首次注册只允许本机。
    //
    // 未注册窗口在 0.0.0.0 / Docker 默认监听下可被任意来源抢注（三轮审计 P0-S2），
    // 而 `/api/panel/` 前缀又被闸门豁免，CAPTCHA 只是 PoW 挡不住脚本。
    // 远程部署若确需远程注册，显式设置 AGENT2API_SETUP_ALLOW_REMOTE=1。
    let allow_remote = std::env::var("AGENT2API_SETUP_ALLOW_REMOTE").ok().as_deref() == Some("1");
    // A2A-PLATFORM S-03-IMPL：改用可信代理解析后的真实来源。
    // 同机反代下 TCP 对端恒为 127.0.0.1，只看 peer 等于把抢注窗口重新打开。
    let setup_origin = access::client_origin(addr, &headers);
    if !allow_remote && !setup_origin.is_loopback() {
        logging::log(
            "[Security]",
            &format!("⛔ 拒绝远程管理员注册（来源 {}）", addr.ip()),
        );
        return errors::management_error(
            403,
            "首次注册仅允许在本机进行；如需远程注册，请设置 AGENT2API_SETUP_ALLOW_REMOTE=1",
        );
    }
    let payload = parse_body(&body).unwrap_or(serde_json::Value::Null);
    if let Err(response) = check_captcha(&payload, state.local_panel).await {
        return response;
    }
    let username = body_str(&payload, "username");
    let password = payload
        .get("password")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if username.is_empty() || username.len() > 64 {
        return management_error(400, "请填写管理员账号（64 字符以内）");
    }
    if password.len() < 8 {
        return management_error(400, "密码至少 8 位");
    }
    let hash = match access::hash_password(password) {
        Ok(hash) => hash,
        Err(error) => {
            logging::log("[Security]", &format!("❌ 管理员注册失败：{error}"));
            return management_error(500, "密码加密失败，请重试");
        }
    };
    match access::setup_admin(&username, &hash) {
        Ok(true) => {
            let client_ip = crate::server::trusted_proxies::resolve_client_ip(addr, &headers);
            logging::log(
                "[Security]",
                &format!("✅ 管理员「{username}」注册完成（{client_ip}）"),
            );
            issue_response(access::IssuedSession::new_session(), tokens_in_body(&headers, &query))
        }
        Ok(false) => management_error(409, "管理员账号已存在，无需重复注册"),
        Err(reason) => {
            logging::log("[Security]", &format!("❌ 管理员注册失败：{reason}"));
            management_error(500, &reason)
        }
    }
}

/// `POST /api/panel/login` —— 账号密码换双令牌。
pub async fn panel_login(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    body: Bytes,
) -> Response {
    if !access::admin_registered() {
        return management_error(400, "尚未注册管理员账号：请先在登录页完成首次注册");
    }
    let payload = parse_body(&body).unwrap_or(serde_json::Value::Null);
    let username = body_str(&payload, "username");
    // A2A-PLATFORM S-06：来源 IP 走可信代理判定；锁定按 (IP, 用户名)。
    let source = access::effective_client_ip(addr, &headers);
    let ip_text = source.to_string();
    if access::login_locked_for(source, &username) {
        logging::log("[Security]", &format!("❌ 面板登录已锁定（{}）", source));
        crate::server::core::notifications::notify_login_failure(
            "账号密码",
            &username,
            &ip_text,
            "登录失败次数过多，处于 5 分钟临时锁定中",
        );
        return management_error(429, "登录失败次数过多，请 5 分钟后再试");
    }
    if let Err(response) = check_captcha(&payload, state.local_panel).await {
        return response;
    }
    let password = payload
        .get("password")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");

    if !access::verify_login(&username, password) {
        access::record_login_failure_for(source, &username);
        logging::log("[Security]", &format!("❌ 面板登录失败（{}）", source));
        let reason = if access::login_locked_for(source, &username) {
            "账号或密码不正确（连续失败已触发 5 分钟临时锁定）"
        } else {
            "账号或密码不正确"
        };
        crate::server::core::notifications::notify_login_failure(
            "账号密码",
            &username,
            &ip_text,
            reason,
        );
        return management_error(401, "账号或密码不正确");
    }
    access::clear_login_failures_for(source, &username);
    crate::server::core::notifications::notify_login_success("账号密码", &username, &ip_text);
    // 判定依据跟着日志走：中转环境下「令牌到底走没走响应体」是排查
    // 「登录成功却被弹回登录页」的第一个分叉点 —— 标记头有没有穿过来、
    // 两枚探针各回来了几条，一眼定位是中转剥头还是拼 cookie。
    let body_mode = tokens_in_body(&headers, &query);
    let session = access::IssuedSession::new_session();
    // 指纹是这条日志的全部意义：下一个请求的「面板会话无效」行会打印它**收到的**
    // access cookie 指纹，两行一比对就知道是"新 cookie 没存上"还是"存上了但
    // 服务端不认"——只看 cookie 名单分不出这两种（它们都显示"带 access cookie"）。
    logging::log(
        "[Security]",
        &format!(
            "✅ 面板登录成功（{}）令牌进响应体={} 标记={} 探针={} 本次会话指纹={}",
            source,
            body_mode,
            marker_source(&headers, &query),
            probe_shape(&headers),
            access::access_fingerprint(&session),
        ),
    );
    issue_response(session, body_mode)
}

/// `POST /api/panel/change-password` —— 修改管理员密码（设置页「账户」）。
///
/// body：`{oldPassword, newPassword}`。要求旧密码（不能只凭一条已登录会话改密码：
/// 会话令牌可能已经泄露）；成功后撤销**其他**会话链，当前这条保留（见
/// `access::change_password`）。
///
/// 挂 protected：调用方必须已登录 —— 这条端点的语义是「已登录的人改自己的密码」，
/// 不承担「忘记密码时重置」的职责（那是删库重注册，见 docs 的重置说明）。
pub async fn panel_change_password(headers: HeaderMap, body: Bytes) -> Response {
    if !access::admin_registered() {
        return management_error(400, "尚未注册管理员账号");
    }
    let payload = parse_body(&body).unwrap_or(serde_json::Value::Null);
    let old_password = body_str(&payload, "oldPassword");
    let new_password = body_str(&payload, "newPassword");
    if old_password.is_empty() {
        return management_error(400, "请输入当前密码");
    }
    if new_password.len() < 8 {
        return management_error(400, "新密码至少 8 位");
    }
    if new_password == old_password {
        return management_error(400, "新密码不能与当前密码相同");
    }
    let hash = match access::hash_password(&new_password) {
        Ok(hash) => hash,
        Err(error) => {
            logging::log("[Security]", &format!("❌ 修改密码失败：{error}"));
            return management_error(500, "密码加密失败，请重试");
        }
    };
    match access::change_password(&headers, &old_password, &hash) {
        Ok(true) => {
            logging::log("[Security]", "✅ 面板管理员密码已修改（其他会话已撤销）");
            ok_json(serde_json::json!({ "changed": true }))
        }
        Ok(false) => management_error(400, "当前密码不正确"),
        Err(reason) => {
            logging::log("[Security]", &format!("❌ 修改密码失败：{reason}"));
            management_error(500, &reason)
        }
    }
}

/// `GET /api/panel/account` —— 当前管理员信息（设置页「账户」）。
///
/// 只回用户名与「是否由环境变量播种」这类展示信息，**绝不回哈希**。
pub async fn panel_account() -> Response {
    let Some(username) = access::admin_username() else {
        return ok_json(serde_json::json!({ "registered": false }));
    };
    ok_json(serde_json::json!({
        "registered": true,
        "username": username,
        // 环境变量只在首次播种时参与；库里有记录就完全以库为准（改密码有效）
        "loginEnabled": access::panel_auth_enabled(),
    }))
}

/// `POST /api/panel/refresh` —— 用长效 refresh 轮换出新的双令牌。
///
/// 前端在 access 过期（401）后先静默调这里，成功则原请求重试、用户无感；
/// refresh 也失效（过期 / 重放检测触发）才真正跳登录页。
pub async fn panel_refresh(
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let Some(session) = access::rotate_session(&headers) else {
        return management_error(401, "登录已过期，请重新登录");
    };
    issue_response(session, tokens_in_body(&headers, &query))
}

/// `POST /api/panel/logout` —— 撤销当前会话链（会话 cookie 清除）。
pub async fn panel_logout(headers: HeaderMap) -> Response {
    access::revoke_session(&headers);
    let mut response = ok_json(serde_json::json!({ "loggedIn": false }));
    let clear = access::clear_cookie();
    if let Ok(value) = axum::http::HeaderValue::from_str(&clear) {
        response.headers_mut().append(SET_COOKIE, value);
    }
    response
}

fn management_error(status: i32, message: &str) -> Response {
    errors::management_error(status, message)
}

#[cfg(test)]
mod tokens_in_body_tests {
    use super::*;
    use axum::http::{HeaderMap, HeaderName, HeaderValue};
    use std::collections::HashMap;

    fn headers_with(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.insert(
                HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(value).unwrap(),
            );
        }
        headers
    }

    fn query_with(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    /// A2A-PLATFORM S-04：默认不进响应体。
    ///
    /// 旧契约是「探针 cookie 对不上就把令牌塞进 body」，于是 curl、日志、中转都能拿到
    /// 30 天 refresh。新契约是**只有显式标记才进 body**，与调用方是否带 cookie 无关。
    #[test]
    fn without_marker_tokens_stay_out_of_body() {
        let headers = headers_with(&[("cookie", "some=value")]);
        assert!(
            !tokens_in_body(&headers, &HashMap::new()),
            "没有 x-panel-auth-mode / auth-mode 标记时不应把令牌放进响应体"
        );
    }

    /// 标记两条通道都认（头 + query）：有的中转会剥自定义头，query 剥不掉。
    #[test]
    fn marker_by_header_or_query_is_honored() {
        let by_header = headers_with(&[(TOKEN_BODY_MODE, "body")]);
        assert!(tokens_in_body(&by_header, &HashMap::new()));

        let by_query = query_with(&[("auth-mode", "body")]);
        assert!(tokens_in_body(&HeaderMap::new(), &by_query));
    }

    /// 大小写不敏感（客户端可能写 `Body`）。
    #[test]
    fn marker_is_case_insensitive() {
        let by_header = headers_with(&[(TOKEN_BODY_MODE, "BODY")]);
        assert!(tokens_in_body(&by_header, &HashMap::new()));
    }
}
