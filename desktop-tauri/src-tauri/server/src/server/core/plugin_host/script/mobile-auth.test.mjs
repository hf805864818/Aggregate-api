import test from "node:test"
import assert from "node:assert/strict"
import { builtinMobileAuth, validateMobileCapture, completeBuiltinMobileAuth } from "./host/mobile-auth.mjs"
import { loginMethods } from "./host/login-policy.mjs"

const scriptMethod = (id, label) => ({ type: "oauth", label, authorize: async () => ({ url: "", opened: true, method: "auto", callback: async () => ({ type: "failed" }) }) })

test("mobileAuth 声明只认 agnes/astudio 的浏览器方式", () => {
  const agnes = builtinMobileAuth("agnes", scriptMethod("agnes", "Agnes browser sign-in (personal key)"))
  assert.equal(agnes.capture.kind, "localStorage")
  assert.deepEqual(agnes.capture.keys, ["token"])
  assert.equal(agnes.url, "https://platform.agnes-ai.com/login?redirect=%2Fsettings%2FapiKeys")
  assert.equal(builtinMobileAuth("agnes", { type: "api", label: "Agnes API key" }), null)
  const astudio = builtinMobileAuth("astudio", scriptMethod("astudio", "浏览器登录（推荐，可多账号）"))
  assert.equal(astudio.capture.kind, "cookies")
  assert.deepEqual(astudio.capture.required, ["ssoSessionId", "account_id"])
  assert.deepEqual(astudio.allowedHosts, ["agent.xfyun.cn", "xfyun.cn"])
  assert.equal(builtinMobileAuth("astudio", scriptMethod("astudio", "读取 AStudio 桌面端登录态")), null)
})

test("loginMethods 给旧插件补 mobileAuth 且保留桌面 authorize", () => {
  const p = { id: "astudio", hooks: { auth: { methods: [scriptMethod("astudio", "浏览器登录（推荐，可多账号）")] } } }
  const m = loginMethods(p)[0]
  assert.notEqual(m.browserMode, "embedded")
  assert.equal(m.mobileAuth.capture.kind, "cookies")
  assert.equal(typeof m.authorize, "function")
  const custom = { id: "custom", hooks: { auth: { methods: [{ ...scriptMethod("custom", "Web login"), mobileAuth: {
    url: "https://login.example.com/a", allowedHosts: ["login.example.com"], capture: { kind: "localStorage", keys: ["sid"] } } }] } } }
  assert.equal(loginMethods(custom)[0].mobileAuth.capture.kind, "localStorage")
  assert.equal(loginMethods({ id: "x", hooks: { auth: { methods: [scriptMethod("x", "plain")] } } })[0].mobileAuth, undefined)
})

test("capture 只接受声明来源和声明的 key/字段", () => {
  const mobile = builtinMobileAuth("agnes", scriptMethod("agnes", "Agnes browser sign-in"))
  const good = validateMobileCapture(mobile, JSON.stringify({ kind: "localStorage", origin: "https://platform.agnes-ai.com", values: { token: "abc.def.ghi", extra: "ignored" } }))
  assert.deepEqual(good.values, { token: "abc.def.ghi" })
  assert.throws(() => validateMobileCapture(mobile, { kind: "localStorage", origin: "https://evil.example", values: { token: "x" } }), /来源/)
  assert.throws(() => validateMobileCapture(mobile, { kind: "localStorage", origin: "https://platform.agnes-ai.com", values: {} }))
  const ast = builtinMobileAuth("astudio", scriptMethod("astudio", "浏览器登录（推荐，可多账号）"))
  const ck = validateMobileCapture(ast, { kind: "cookie", cookies: [{ name: "ssoSessionId", value: "s1", domain: "agent.xfyun.cn" }, { name: "account_id", value: "u1", domain: "agent.xfyun.cn" }, { name: "token", value: "t", domain: ".xfyun.cn" }, { name: "evil", value: "x", domain: "notxfyun.cn" }] })
  assert.equal(ck.cookies.length, 3)
  assert.ok(ck.cookies.every(c => /xfyun\.cn$/.test(c.domain)))
  assert.throws(() => validateMobileCapture(ast, { kind: "cookie", cookies: [{ name: "ssoSessionId", value: "s1", domain: "agent.xfyun.cn" }] }), /所需凭据/)
})

test("completeBuiltinMobileAuth 用手机捕获 token 换出 Agnes API key", async () => {
  const mobile = builtinMobileAuth("agnes", scriptMethod("agnes", "Agnes browser sign-in (plan key)"))
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push([String(url), init?.method || "GET", init?.headers?.authorization])
    if (String(url).endsWith("/user/self")) return new Response(JSON.stringify({ code: 200, data: { id: 1 } }), { status: 200 })
    if (String(url).endsWith("/user/agentplan/subscription")) return new Response(JSON.stringify({ code: 200, data: { active: true } }), { status: 200 })
    if (String(url).endsWith("/user/agentplan/key/reveal")) return new Response(JSON.stringify({ code: 200, data: { key: "cpk-test" } }), { status: 200 })
    throw new Error("unexpected " + url)
  }
  const result = await completeBuiltinMobileAuth("agnes", { label: "Agnes browser sign-in (plan key)" }, {
    kind: "localStorage", origin: "https://platform.agnes-ai.com", values: { token: "console-token" },
  }, { fetchImpl, signal: new AbortController().signal })
  assert.equal(result.type, "success")
  assert.equal(result.access, "cpk-test")
  assert.equal(result.consoleToken, "console-token")
  assert.equal(result.keyProfile, "plan")
  assert.ok(calls.every(c => c[2] === "Bearer console-token"))
})

test("completeBuiltinMobileAuth 用手机捕获 Cookie 换出 AStudio modelBearerToken", async () => {
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith("membership/me")) return new Response(JSON.stringify({ flag: true, code: 0, data: { uid: "uid-9" } }), { status: 200 })
    if (String(url).endsWith("auth/bearer-token")) return new Response(JSON.stringify({ flag: true, code: 0, data: { modelBearerToken: "jwt-model-token" } }), { status: 200 })
    throw new Error("unexpected " + url)
  }
  const result = await completeBuiltinMobileAuth("astudio", { label: "浏览器登录（推荐，可多账号）" }, { kind: "cookie", cookies: [
    { name: "ssoSessionId", value: "sso-1", domain: "agent.xfyun.cn" }, { name: "account_id", value: "uid-9", domain: "agent.xfyun.cn" },
  ] }, { fetchImpl, signal: new AbortController().signal })
  assert.equal(result.type, "success")
  assert.equal(result.key, "jwt-model-token")
  assert.equal(result.accountId, "uid-9")
  assert.equal(result.metadata.session.accountId, "uid-9")
})



test("自定义插件 localStorage 声明只有 allowedHosts 时仍可校验 origin", () => {
  const method = { type: "oauth", label: "Web login", mobileAuth: { url: "https://login.example.com/a", allowedHosts: ["login.example.com"], capture: { kind: "localStorage", keys: ["sid"] } } }
  const m = loginMethods({ id: "custom", hooks: { auth: { methods: [method] } } })[0]
  assert.deepEqual(m.mobileAuth.allowedHosts, ["login.example.com"])
  assert.equal(m.browserMode, undefined)
  const ok = validateMobileCapture(m.mobileAuth, { kind: "localStorage", origin: "https://login.example.com", values: { sid: "s" } })
  assert.equal(ok.values.sid, "s")
  assert.throws(() => validateMobileCapture(m.mobileAuth, { kind: "localStorage", origin: "https://evil.example", values: { sid: "s" } }))
})

test("本地化 label 不改变 Agnes mobileAuth 的 key profile", () => {
  const m = loginMethods({ id: "agnes", hooks: { auth: { methods: [{ type: "oauth", label: "Agnes browser sign-in (personal key)", labels: { "zh-CN": "Agnes 网页登录" }, authorize: async () => ({ url: "", opened: true, method: "auto", callback: async () => ({ type: "failed" }) }) }] } } }, "zh-CN")[0]
  assert.equal(m.mobileAuth.profile, "default")
})

test("AStudio uid 与 account_id 不一致时拒绝保存", async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith("membership/me")) return new Response(JSON.stringify({ flag: true, code: 0, data: { uid: "different-uid" } }), { status: 200 })
    throw new Error("unexpected " + url)
  }
  await assert.rejects(() => completeBuiltinMobileAuth("astudio", {}, { kind: "cookie", cookies: [
    { name: "ssoSessionId", value: "sso-1", domain: "agent.xfyun.cn" }, { name: "account_id", value: "uid-9", domain: "agent.xfyun.cn" },
  ] }, { fetchImpl, signal: new AbortController().signal }), /不匹配/)
})



test("AStudio membership/me 缺 uid 时回退 account_id 并用 modelBearerToken 完成登录", async () => {
  const payload = Buffer.from(JSON.stringify({ uid: "uid-9" })).toString("base64url")
  const fetchImpl = async (url) => {
    if (String(url).endsWith("membership/me")) return new Response(JSON.stringify({ flag: true, code: 0, data: { level: "free" } }), { status: 200 })
    if (String(url).endsWith("auth/bearer-token")) return new Response(JSON.stringify({ flag: true, code: 0, data: { modelBearerToken: "h." + payload + ".s" } }), { status: 200 })
    throw new Error("unexpected " + url)
  }
  const result = await completeBuiltinMobileAuth("astudio", { label: "浏览器登录（推荐，可多账号）" }, { kind: "cookie", cookies: [
    { name: "ssoSessionId", value: "sso-1", domain: "agent.xfyun.cn" }, { name: "account_id", value: "uid-9", domain: "agent.xfyun.cn" },
  ] }, { fetchImpl, signal: new AbortController().signal })
  assert.equal(result.type, "success")
  assert.equal(result.key, "h." + payload + ".s")
  assert.equal(result.accountId, "uid-9")
})
