/**
 * A2A-MOBILE-AUTH-PLUGIN-FIX
 *
 * 手机 App 内 WebView 授权完成的兼容层。
 *
 * 插件可以在登录方式上声明 mobileAuth（和可选的 completeMobile）让手机打开官方
 * 网页完成登录。市场里已经安装的 Agnes / AStudio 旧包没有这些声明：它们只会在
 * 网关电脑上 spawn Chrome/Edge + CDP。这里为这两个既有插件提供等价的声明与换票
 * 实现，不依赖网关机器上安装浏览器；将来插件自己声明 mobileAuth 时以插件为准。
 */

const AGNES_PLATFORM = "https://platform-backend.agnes-ai.com/api"
const AGNES_LOGIN = "https://platform.agnes-ai.com/login?redirect=%2Fsettings%2FapiKeys"
const AGNES_HOSTS = ["platform.agnes-ai.com"]
const AGNES_ORIGINS = ["https://platform.agnes-ai.com"]

const ASTUDIO_STUDIO_API = "https://agent.xfyun.cn/xingchen-studio/"
const ASTUDIO_WEB_URL = "https://agent.xfyun.cn/studio-credits"
const ASTUDIO_HOSTS = ["agent.xfyun.cn", "xfyun.cn"]
const ASTUDIO_CLIENT_TYPE = "21"
const ASTUDIO_VERSION = "3.5.5"

const str = value => typeof value === "string" ? value.trim() : ""

function agnesProfile(method) {
  const pinned = method?.mobileAuth?.profile
  if (pinned === "plan" || pinned === "default" || pinned === "enterprise") return pinned
  const label = str(method?.sourceLabel || method?.label).toLowerCase()
  if (label.includes("personal")) return "default"
  if (label.includes("enterprise")) return "enterprise"
  return "plan"
}

export function builtinMobileAuth(providerId, method) {
  if (method?.type !== "oauth" || typeof method?.authorize !== "function") return null
  const label = str(method.label)
  if (providerId === "agnes" && /^Agnes browser sign-in\b/i.test(label)) {
    return {
      url: AGNES_LOGIN,
      allowedHosts: [...AGNES_HOSTS],
      allowedOrigins: [...AGNES_ORIGINS],
      profile: /personal/i.test(label) ? "default" : /enterprise/i.test(label) ? "enterprise" : "plan",
      capture: { kind: "localStorage", keys: ["token"] },
    }
  }
  if (providerId === "astudio" && /浏览器登录/.test(label)) {
    return {
      url: ASTUDIO_WEB_URL,
      allowedHosts: [...ASTUDIO_HOSTS],
      allowedOrigins: ["https://agent.xfyun.cn"],
      capture: { kind: "cookies", keys: ["ssoSessionId", "account_id", "token"], required: ["ssoSessionId", "account_id"], optional: ["token"] },
    }
  }
  return null
}

export function validateMobileCapture(mobileAuth, rawCapture) {
  let capture
  try { capture = typeof rawCapture === "string" ? JSON.parse(rawCapture) : rawCapture } catch { throw new Error("手机登录凭据格式无效，请重新发起登录") }
  if (!capture || typeof capture !== "object" || Array.isArray(capture)) throw new Error("手机登录未返回凭据，请重新发起登录")
  const declared = mobileAuth?.capture
  if (declared?.kind === "localStorage") {
    if (capture.kind !== "localStorage") throw new Error("手机登录返回了不匹配的凭据类型")
    const origin = str(capture.origin).toLowerCase()
    const originAllowed = Array.isArray(mobileAuth.allowedOrigins) && mobileAuth.allowedOrigins.includes(origin)
      || (() => { try { const host = new URL(origin).hostname.toLowerCase(); return (mobileAuth.allowedHosts || []).some(h => host === h || host.endsWith("." + h)) } catch { return false } })()
    if (!originAllowed) throw new Error("手机登录页来源不在允许范围内")
    const values = capture.values && typeof capture.values === "object" && !Array.isArray(capture.values) ? capture.values : {}
    const picked = {}
    for (const key of declared.keys || []) {
      const value = str(values[key])
      if (!value || value.length > 16384 || /[\u0000-\u001f\u007f]/.test(value)) {
        throw new Error("手机登录页尚未返回登录凭据，请完成登录后再试")
      }
      picked[key] = value
    }
    return { kind: "localStorage", origin, values: picked }
  }
  if (capture.kind !== "cookie") throw new Error("手机登录返回了不匹配的凭据类型")
  const cookies = Array.isArray(capture.cookies) ? capture.cookies : []
  const allowed = Array.isArray(mobileAuth.allowedHosts) ? mobileAuth.allowedHosts : []
  const keepNames = new Set([...(declared.keys || []), ...(declared.required || []), ...(declared.optional || [])])
  const result = []
  for (const item of cookies.slice(0, 128)) {
    if (!item || typeof item !== "object") continue
    const name = str(item.name)
    const value = str(item.value)
    const domain = str(item.domain).toLowerCase().replace(/^\./, "")
    if (!name || !value || value.length > 8192 || /[\u0000-\u001f\u007f]/.test(value)) continue
    if (keepNames.size && !keepNames.has(name)) continue
    if (!allowed.some(host => domain === host || domain.endsWith("." + host))) continue
    result.push({ name, value, domain, path: str(item.path) || "/", secure: item.secure !== false, httpOnly: item.httpOnly === true })
  }
  for (const name of declared.required || []) {
    if (!result.some(cookie => cookie.name === name)) {
      throw new Error(`手机登录页尚未返回所需凭据（${(declared.required || []).join(" / ")}），请完成登录后再试`)
    }
  }
  return { kind: "cookie", url: str(capture.url), cookies: result }
}

function agnesHeaders(token, method) {
  return {
    authorization: `Bearer ${token}`,
    accept: "application/json",
    "x-user-language": "en-US",
    ...(method === "POST" ? { "content-type": "application/json" } : {}),
  }
}

async function agnesPlatform(path, token, { method = "GET", fetchImpl, signal } = {}) {
  let res
  try {
    res = await fetchImpl(`${AGNES_PLATFORM}${path}`, {
      method, headers: agnesHeaders(token, method),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      redirect: "error",
    })
  } catch {
    return { error: "无法连接 Agnes 登录服务，请检查网关网络后重试" }
  }
  if (res.status === 401 || res.status === 403) return { lapsed: true }
  if (!res.ok) return { error: `Agnes 登录服务返回 HTTP ${res.status}` }
  let body
  try { body = await res.json() } catch { return { error: "Agnes 登录服务返回了无法解析的数据" } }
  if (body?.code === 401 || body?.code === 403) return { lapsed: true }
  if (body?.code === 404) return { missing: true }
  if (body?.code !== 200) return { error: "Agnes 登录服务未能确认本次登录" }
  return { data: body.data }
}

async function agnesPlanKey(token, deps) {
  const agent = await agnesPlatform("/user/agentplan/subscription", token, deps)
  if (agent?.data) {
    const reveal = await agnesPlatform("/user/agentplan/key/reveal", token, { ...deps, method: "POST" })
    if (reveal?.data?.key) return reveal.data.key
  }
  const legacy = await agnesPlatform("/user/subscription/key/reveal", token, { ...deps, method: "POST" })
  if (legacy?.data?.key) return legacy.data.key
  const again = await agnesPlatform("/user/agentplan/key/reveal", token, { ...deps, method: "POST" })
  if (again?.data?.key) return again.data.key
  throw new Error("Agnes 当前账号没有可用的套餐 API Key；请确认该账号已开通套餐，或使用 Agnes API key 方式登录")
}

async function agnesProfileKey(token, profile, deps) {
  const list = await agnesPlatform(`/token?key_profile=${encodeURIComponent(profile)}`, token, deps)
  const items = Array.isArray(list?.data?.items) ? list.data.items : []
  const active = items.find(item => item && item.status === 1 && Number.isInteger(item.id))
  if (!active) throw new Error(`Agnes 当前账号没有可用的 ${profile} API Key，请先在 Agnes 平台创建后重试`)
  const revealed = await agnesPlatform(`/token/${active.id}/key`, token, { ...deps, method: "POST" })
  if (!revealed?.data?.key) throw new Error("Agnes 未能取出该账号的 API Key，请重新登录")
  return revealed.data.key
}

async function completeAgnes(method, capture, { signal, fetchImpl = globalThis.fetch } = {}) {
  const token = str(capture?.values?.token).replace(/^Bearer\s+/i, "")
  if (!token) throw new Error("手机登录页没有返回 Agnes 登录凭据，请重新登录")
  const deps = { fetchImpl, signal }
  const self = await agnesPlatform("/user/self", token, deps)
  if (self?.lapsed) throw new Error("Agnes 登录会话已过期，请重新登录")
  if (self?.error) throw new Error(self.error)
  const profile = agnesProfile(method)
  const key = profile === "plan" ? await agnesPlanKey(token, deps) : await agnesProfileKey(token, profile, deps)
  if (!str(key)) throw new Error("Agnes 未能取得账号 API Key，请重新登录")
  return {
    type: "success",
    refresh: "",
    access: str(key),
    expires: 0,
    consoleToken: token,
    accountId: profile === "default" ? "Agnes Personal" : profile === "enterprise" ? "Agnes Enterprise" : "Agnes Plan",
    source: "mobile",
    keyProfile: profile,
  }
}

function astudioCookieHeader(session) {
  const parts = []
  if (session?.ssoSessionId) parts.push(`ssoSessionId=${session.ssoSessionId}`, `sso_sessionid=${session.ssoSessionId}`)
  if (session?.accountId) parts.push(`account_id=${session.accountId}`)
  if (session?.token) parts.push(`token=${session.token}`)
  return parts.join("; ")
}

function astudioPickCookie(cookies, names) {
  const rank = domain => domain === "agent.xfyun.cn" ? 3 : domain === "xfyun.cn" ? 2 : 1
  return cookies
    .filter(cookie => names.includes(cookie.name) && /(^|\.)xfyun\.cn$/i.test(cookie.domain || "") && cookie.value)
    .sort((a, b) => rank(b.domain) - rank(a.domain))[0]
}

async function astudioJson(path, { session, signal, fetchImpl = globalThis.fetch, method = "GET" }) {
  const url = new URL(path, ASTUDIO_STUDIO_API)
  let res
  try {
    res = await fetchImpl(url, {
      method,
      headers: {
        accept: "application/json",
        clientType: ASTUDIO_CLIENT_TYPE,
        studioVersion: ASTUDIO_VERSION,
        cookie: astudioCookieHeader(session),
      },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      redirect: "error",
    })
  } catch {
    throw new Error("无法连接 AStudio 登录服务，请检查网关网络后重试")
  }
  if (res.status === 401 || res.status === 403) throw new Error("AStudio 登录会话已失效，请重新登录")
  let payload
  try { payload = await res.json() } catch { throw new Error("AStudio 登录服务返回了无法解析的数据") }
  const envelope = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}
  if (!res.ok || envelope.flag === false || (envelope.code !== undefined && envelope.code !== 0)) {
    throw new Error(`AStudio 登录服务未能确认本次登录（HTTP ${res.status}）`)
  }
  return envelope.data
}

function astudioUidFromModelToken(key) {
  try {
    const part = String(key || "").split(".")[1]
    if (!part) return ""
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    const uid = claims?.uid ?? claims?.user_id ?? claims?.sub
    return uid === undefined || uid === null ? "" : String(uid).trim()
  } catch { return "" }
}

async function completeAStudio(_method, capture, { signal, fetchImpl = globalThis.fetch } = {}) {
  const cookies = capture?.cookies || []
  const account = astudioPickCookie(cookies, ["account_id", "accountId"])
  const sso = astudioPickCookie(cookies, ["ssoSessionId", "sso_sessionid"])
  const token = astudioPickCookie(cookies, ["token"])
  if (!account?.value || !sso?.value) throw new Error("AStudio 登录页尚未返回所需会话，请完成登录后再试")
  const session = {
    ...(token?.value ? { token: token.value } : {}),
    accountId: account.value,
    ssoSessionId: sso.value,
  }
  // A2A-MOBILE-AUTH-PLUGIN-FIX：membership/me 在新版/部分账号上可能不返回 uid，
  // 但换发模型凭据仍成功。不能因为会员信息缺 uid 就拒绝已完成的登录：依次取
  // membership.uid、modelBearerToken JWT 的 uid/user_id/sub、最后回退 Cookie 的
  // account_id（与上游注释「实测 uid === account_id」一致）。
  const membership = await astudioJson("membership/me", { session, signal, fetchImpl })
  const membershipUid = str(membership?.uid)
  if (membershipUid && membershipUid !== session.accountId) throw new Error("AStudio 账号与登录会话不匹配")
  const data = await astudioJson("auth/bearer-token", { session, signal, fetchImpl, method: "POST" })
  const key = str(data?.modelBearerToken)
  if (!key) throw new Error("AStudio 换发模型凭据失败，返回里没有 modelBearerToken")
  const tokenUid = astudioUidFromModelToken(key)
  const uid = membershipUid || tokenUid || session.accountId
  if (tokenUid && tokenUid !== session.accountId) throw new Error("AStudio 账号与登录会话不匹配")
  if (!uid) throw new Error("AStudio 账号信息里没有 uid，无法确定账号")
  return {
    type: "success",
    key,
    accountId: uid,
    metadata: {
      uid,
      method: "web",
      source: ASTUDIO_WEB_URL,
      session,
    },
  }
}

export async function completeBuiltinMobileAuth(providerId, method, capture, options = {}) {
  if (providerId === "agnes") return completeAgnes(method, capture, options)
  if (providerId === "astudio") return completeAStudio(method, capture, options)
  throw new Error("当前插件未提供手机登录的凭据换票实现")
}
