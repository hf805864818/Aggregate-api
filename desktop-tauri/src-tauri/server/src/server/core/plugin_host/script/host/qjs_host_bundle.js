(function(){
const __modules = {}; const __cache = {};
globalThis.__modules = __modules;
globalThis.__define = function(name, fn){ __modules[name] = fn; };
globalThis.__reexport = function(exports, mod){ for (const k in mod) { if (k !== "default" && !(k in exports)) exports[k] = mod[k]; } };
globalThis.__require = function(name){
  const key = typeof name === "string" && name.indexOf("./") === 0 ? name.slice(2) : name;
  if (Object.prototype.hasOwnProperty.call(__cache, key)) return __cache[key];
  const fn = __modules[key];
  if (!fn) {
    if (typeof globalThis.__a2a_require === "function") return globalThis.__a2a_require(name);
    throw new Error("module not found: " + name);
  }
  const module = { exports: {} }; __cache[key] = module.exports;
  try { fn(module, module.exports, globalThis.__require); } catch (e) { delete __cache[key]; throw e; }
  __cache[key] = module.exports; return __cache[key];
};
const __preludeImport = globalThis.__import;
globalThis.__import = function(spec){ return Promise.resolve().then(function(){
  if (typeof spec === "string") {
    const key = spec.indexOf("./") === 0 ? spec.slice(2) : spec;
    if (spec.indexOf("node:") === 0 || Object.prototype.hasOwnProperty.call(__modules, key)) {
      const m = __require(spec); return m && m.__esModule ? m : Object.assign({ default: m }, m);
    }
  }
  if (typeof __preludeImport === "function") return __preludeImport(spec);
  const m = __require(spec); return m && m.__esModule ? m : Object.assign({ default: m }, m);
}); };
__define("accounts.mjs", function(module, exports, __require){
const __m0 = __require("node:crypto");
const __m1 = __require("./wire.mjs");
const __m2 = __require("./fetch.mjs");
const __m3 = __require("./auth-record.mjs");
return (async function(){





const known = new Map()
const refreshing = new Map()

const clone = value => value === undefined ? undefined : structuredClone(value)
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
const fingerprint = value => __m0["createHash"]("sha256").update(JSON.stringify(canonical(value))).digest("hex")

async function getAuth() {
  const context = __m2["scope"].getStore()
  if (!context?.provider || !context?.account) return context?.loginAuth
  const record = await __m1["rpc"]("store.get", { provider: context.provider, account: context.account })
  if (!record?.secret) throw new Error("Account credentials are unavailable")
  const key = context.provider + "\n" + context.account
  const cached = known.get(key)
  const stamp = fingerprint(record.secret)
  if (cached?.persisted === stamp) {
    const saved = await __m1["rpc"]("store.update", { account: context.account, expect: record.secret, secret: cached.auth, public: __m3["publicAccount"](cached.auth) })
    known.delete(key)
    if (!saved.updated) return getAuth()
    record.secret = cached.auth
  } else if (cached) known.delete(key)
  const auth = record.secret
  context.maxConcurrent = record.maxConcurrentConfigured ?? record.public?.maxConcurrent
  context.expect = clone(record.secret)
  context.auth = clone(auth)
  context.userAgent = typeof record.public?.userAgent === "string" ? record.public.userAgent.trim() : ""
  if (context.proxy === undefined) {
    const proxy = record.proxy
    if (proxy?.state === "failed") throw new Error(proxy.message || "Account proxy is unavailable")
    if (proxy?.state === "resolved") context.proxy = proxy.proxy
    else if (proxy?.state === "static") {
      context.proxy = await __m1["rpc"]("script.proxy.resolve", { config: proxy.config })
    } else context.proxy = null
  }
  return auth?.agent2apiAuthRemoved === true ? undefined : clone(auth)
}

async function setAuth(id, auth) {
  const context = __m2["scope"].getStore()
  if (!context?.provider || (id !== context.provider && id !== context.originalProvider && id !== context.account)) throw new Error("Plugin attempted to save credentials outside its account")
  if (!context.account) { context.loginAuth = clone(auth); return }
  if (!context.expect) await getAuth()
  const expected = clone(context.expect)
  const next = clone(auth)
  const key = context.provider + "\n" + context.account
  known.set(key, { persisted: fingerprint(expected), auth: next })
  const result = await __m1["rpc"]("store.update", { account: context.account, expect: expected, secret: next, public: __m3["publicAccount"](next) })
  if (!result.updated) {
    const current = await __m1["rpc"]("store.get", { provider: context.provider, account: context.account })
    known.delete(key)
    if (!current?.secret || fingerprint(current.secret) !== fingerprint(next)) throw new Error("Account changed while credentials were being saved")
  }
  context.expect = clone(next)
  context.auth = clone(next)
  known.delete(key)
}

async function refresh(provider, force = false) {
  const context = __m2["scope"].getStore()
  const key = context.provider + "\n" + context.account
  if (refreshing.has(key)) { await refreshing.get(key); return getAuth() }
  const work = (async () => {
    const auth = await getAuth()
    if (auth?.type !== "oauth") return auth
    const lead = refreshLead(provider)
    if (!force && (!auth.expires || auth.expires - Date.now() > lead)) return auth
    const method = provider.hooks.auth?.refresh
    if (typeof method !== "function") return auth
    try {
      const result = await method(clone(auth), provider.originalID || provider.id)
      if (result) await setAuth(provider.id, { ...auth, ...result, type: "oauth", agent2apiSignIn: "renewed" })
    } catch (error) {
      const current = await getAuth()
      if (fingerprint(current ?? {}) !== fingerprint(auth)) return current
      await noteSignIn(error?.signIn)
      throw error
    }
    return getAuth()
  })()
  refreshing.set(key, work)
  try { return await work } finally { refreshing.delete(key) }
}

function refreshLead(provider) {
  const lead = provider.hooks.auth?.refreshLead
  return Number.isFinite(lead) && lead >= 0 ? Math.min(lead, 86400_000) : 300_000
}

async function noteSignIn(said) {
  if (!["expired", "renewed"].includes(said)) return
  const context = __m2["scope"].getStore()
  if (!context?.account) return
  const auth = await getAuth()
  if (!auth || auth.agent2apiSignIn === said) return
  await setAuth(context.provider, { ...auth, agent2apiSignIn: said })
}

function client(configuration = () => ({ provider: {} })) {
  const noop = () => new Proxy(async () => ({ data: undefined }), {
    get: (_target, key) => key === "then" ? undefined : noop(),
  })
  const known = {
    auth: {
      get: async (options = {}) => {
        const context = __m2["scope"].getStore()
        const id = options.path?.id ?? options.id ?? options.providerID
        if (id && ![context?.provider, context?.originalProvider, context?.account].includes(id)) throw new Error("Account is outside the current provider")
        return { data: await getAuth() }
      },
      set: async (options = {}) => {
        await setAuth(options.path?.id ?? options.id ?? options.providerID, options.body ?? options.auth)
        return { data: true }
      },
      remove: async (options = {}) => {
        const context = __m2["scope"].getStore()
        const id = options.path?.id ?? options.id
        if (![context?.provider, context?.originalProvider, context?.account].includes(id)) throw new Error("Account is outside the current provider")
        if (context?.account) {
          await getAuth()
          await setAuth(id, { ...context.auth, agent2apiAuthRemoved: true, agent2apiSignIn: "expired" })
        } else if (context) { context.loginAuth = undefined }
        return { data: true }
      },
    },
    config: { get: async () => ({ data: configuration() }) },
    app: { log: async (options = {}) => {
      const body = options.body ?? options
      console[body.level === "error" ? "error" : body.level === "warn" ? "warn" : "info"](body.message || "")
      return { data: true }
    } },
    tui: { showToast: async (options = {}) => {
      const body = options.body ?? options
      console.info([body.title, body.message].filter(Boolean).join(": "))
      return { data: true }
    } },
  }
  const wrap = object => new Proxy(object, {
    get(target, key) {
      if (key === "then") return undefined
      if (!(key in target)) return noop()
      const value = target[key]
      return value && typeof value === "object" ? wrap(value) : value
    },
  })
  return wrap(known)
}
exports.__esModule = true;
exports.normalized = __m3["normalized"];
exports.publicAccount = __m3["publicAccount"];
exports.getAuth = getAuth;
exports.setAuth = setAuth;
exports.refresh = refresh;
exports.refreshLead = refreshLead;
exports.noteSignIn = noteSignIn;
exports.client = client;
})();
});
__define("allowance.mjs", function(module, exports, __require){
const __m0 = __require("./accounts.mjs");
const __m1 = __require("./wire.mjs");
const __m2 = __require("./fetch.mjs");
return (async function(){



function applies(window, model) {
  const id = model.replace(/@[^@]+$/, "").toLowerCase()
  const matches = value => typeof value === "string" && value.replace(/@[^@]+$/, "").toLowerCase() === id
  if (window.model && !id.includes(window.model.toLowerCase())) return false
  if (window.models?.length && !window.models.some(matches)) return false
  if (window.notModels?.some(matches)) return false
  return window.aside !== true && window.routingAside !== true && window.unlimited !== true
}

async function checkAllowance(model) {
  const context = __m2["scope"].getStore()
  if (!context?.account) return
  const cached = await __m1["rpc"]("store.ledger_get", { account: context.account, kind: "magpieUsage" }).catch(() => null)
  if (!cached || Date.now() - cached.at > 300_000) return
  for (const window of cached.report?.windows ?? []) {
    if (!applies(window, model) || window.resetsAt && window.resetsAt <= Date.now()) continue
    if (!(window.remainingPercent === 0 || window.balance === 0)) continue
    const resetAt = window.resetsAt || Date.now() + 60_000
    throw Object.assign(new Error(`${window.label || "Allowance"} has no remaining quota`), {
      code: "provider_http:" + JSON.stringify({ status: 429, code: "quota_exceeded", resetAt }),
    })
  }
}

async function preserveRefreshableSignIn(response, provider, before) {
  if (response.status !== 401 || response.headers.has("x-magpie-sign-in") || before?.type !== "oauth"
    || !before.refresh || !before.expires || before.expires <= Date.now()) return response
  const current = await __m0["getAuth"]()
  if (current?.access !== before.access || current?.refresh !== before.refresh) return response
  await __m0["setAuth"](provider.id, { ...current, expires: 1 })
  const headers = new Headers(response.headers)
  headers.set("x-magpie-sign-in", "kept")
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
exports.__esModule = true;
exports.checkAllowance = checkAllowance;
exports.preserveRefreshableSignIn = preserveRefreshableSignIn;
})();
});
__define("auth-record.mjs", function(module, exports, __require){
const __m0 = __require("node:crypto");
const __m1 = __require("./fetch.mjs");
return (async function(){


const text = value => typeof value === "string" ? value.trim() : ""
const fingerprint = value => __m0["createHash"]("sha256").update(value).digest("hex")

function publicAccount(auth) {
  if (auth?.localProvider && auth.localProvider === __m1["scope"].getStore()?.provider) return {
    name: text(auth.name) || text(auth.metadata?.email) || text(auth.metadata?.name) || auth.localProvider,
    uid: "", tokenTail: "", hasToken: false, longLived: true, credentialReference: true,
  }
  const metadata = auth?.metadata ?? {}
  const token = auth?.agent2apiAuthRemoved ? "" : text(auth?.access) || text(auth?.key)
  const indirect = auth?.type === "oauth" && !token && "refresh" in auth
  return {
    name: text(auth?.name) || text(auth?.email) || text(auth?.accountId) || text(auth?.uid)
      || text(metadata.email) || text(metadata.name),
    uid: text(auth?.uid) || text(auth?.realUserID) || text(metadata.userId),
    email: text(auth?.email) || text(metadata.email) || undefined,
    tokenTail: token.slice(-6), hasToken: !!token, credentialReference: indirect,
    expiresAt: Number.isFinite(auth?.expires) && auth.expires > 0 ? auth.expires : undefined,
    longLived: auth?.type === "api" || indirect || (!auth?.expires && !!auth?.refresh),
    needsRelogin: auth?.agent2apiSignIn === "expired" || auth?.agent2apiAuthRemoved === true,
    needsReloginReason: auth?.agent2apiSignIn === "expired" || auth?.agent2apiAuthRemoved === true ? "插件确认登录已过期，请重新登录" : "",
  }
}

function normalized(provider, value, name, single = false) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Plugin returned no credentials")
  const auth = { ...value }
  delete auth.error
  delete auth.provider
  auth.type = "refresh" in value ? "oauth" : value.type === "api" || "key" in value ? "api" : "oauth"
  if (auth.type === "oauth") {
    if (typeof auth.refresh !== "string" || typeof auth.access !== "string"
      || !Number.isFinite(auth.expires) || auth.expires < 0) throw new Error("Plugin returned invalid OAuth credentials")
  } else if (typeof auth.key !== "string") throw new Error("Plugin returned no API key")
  const metadata = auth.metadata ?? {}
  const identifier = text(auth.uid) || text(auth.realUserID) || text(auth.accountId) || text(auth.email)
    || text(metadata.userId) || text(metadata.email)
  const identity = single ? "single" : identifier || fingerprint(text(auth.key) || text(auth.refresh) || text(auth.access)
    || JSON.stringify([provider, auth.source, auth.project, auth.account, metadata]))
  const view = publicAccount(auth)
  if (name) view.name = name
  return { identity, secret: auth, public: view, desktop: false }
}
exports.__esModule = true;
exports.publicAccount = publicAccount;
exports.normalized = normalized;
})();
});
__define("catalog.mjs", function(module, exports, __require){
const __m0 = __require("node:fs/promises");
const __m1 = __require("./wire.mjs");
return (async function(){


const TTL = 3_600_000
let catalog = {}
let source = ""
let path
let loadedAt = 0
let checkedAt = 0
let refreshAt = 0
let reading

async function loadCatalog(file = path) {
  path = file
  if (reading) return reading
  reading = (async () => {
    try {
      const info = await __m0["stat"](path)
      const modifiedAt = Math.trunc(info.mtimeMs)
      if (info.size > 32 * 1024 * 1024 || source && modifiedAt === loadedAt) return
      const text = await __m0["readFile"](path, "utf8")
      const value = JSON.parse(text)
      if (!value || Array.isArray(value) || typeof value !== "object"
        || !Object.values(value).some(provider => provider?.models && typeof provider.models === "object" && !Array.isArray(provider.models))) return
      catalog = value
      source = text
      loadedAt = modifiedAt
    } catch { /* 更新失败时保留最后一次可用目录。 */ }
  })()
  try { await reading } finally { reading = undefined; checkedAt = Date.now() }
}

async function cachedCatalogResponse(url, method, headers, context) {
  if (url.origin !== "https://models.dev" || url.pathname !== "/api.json" || url.search || url.username || url.password
    || !["GET", "HEAD"].includes(method.toUpperCase()) || headers.authorization || headers.cookie) return null
  const now = Date.now()
  if (now - checkedAt >= 1000) await loadCatalog()
  if ((!source || now - loadedAt >= TTL) && now >= refreshAt) {
    refreshAt = now + 60_000
    void __m1["rpc"]("script.catalog.refresh", { missing: !source }).catch(() => {})
  }
  if (!source) {
    if (context.network) context.network.tried = true
    throw new Error("公共模型目录缓存尚未就绪，正在后台下载，请稍后刷新模型")
  }
  context.catalogCached = true
  context.catalogCacheAt = loadedAt
  if (context.catalogAccess) context.catalogAccess.at = loadedAt
  return new Response(method.toUpperCase() === "HEAD" ? null : source, {
    headers: { "content-type": "application/json", "x-agent2api-catalog-cache": "1" },
  })
}

function catalogProvider(id) {
  const provider = catalog[id]
  if (!provider || typeof provider !== "object") return null
  return { ...provider, models: Object.fromEntries(Object.entries(provider.models ?? {}).map(([id, model]) => [id, {
    ...model, id,
    provider: { npm: model.provider?.npm || provider.npm, api: model.provider?.api || provider.api },
  }])) }
}

function sdkDefault(npm) {
  return {
    "@ai-sdk/openai": "https://api.openai.com/v1",
    "@ai-sdk/openai-compatible": "https://api.openai.com/v1",
    "@ai-sdk/anthropic": "https://api.anthropic.com/v1",
    "@ai-sdk/google": "https://generativelanguage.googleapis.com/v1beta",
    "@ai-sdk/groq": "https://api.groq.com/openai/v1",
    "@ai-sdk/deepseek": "https://api.deepseek.com/v1",
    "@ai-sdk/xai": "https://api.x.ai/v1",
  }[npm]
}
exports.__esModule = true;
exports.loadCatalog = loadCatalog;
exports.cachedCatalogResponse = cachedCatalogResponse;
exports.catalogProvider = catalogProvider;
exports.sdkDefault = sdkDefault;
})();
});
__define("concurrency.mjs", function(module, exports, __require){
const __m0 = __require("./accounts.mjs");
const __m1 = __require("./fetch.mjs");
return (async function(){


const gates = new Map()

function pump(key, gate) {
  for (let index = 0; index < gate.waiters.length;) {
    const next = gate.waiters[index]
    if (next.signal.aborted) { gate.waiters.splice(index, 1); next.cancel(); continue }
    const active = gate.accounts.get(next.account) || 0
    if (next.limit > 0 && active >= next.limit || !active && next.accounts > 0 && gate.accounts.size >= next.accounts) { index++; continue }
    gate.waiters.splice(index, 1)
    next.signal.removeEventListener("abort", next.cancel)
    gate.accounts.set(next.account, active + 1)
    let released = false
    next.resolve(() => {
      if (released) return
      released = true
      const count = (gate.accounts.get(next.account) || 1) - 1
      if (count) gate.accounts.set(next.account, count)
      else gate.accounts.delete(next.account)
      pump(key, gate)
    })
  }
  if (!gate.accounts.size && !gate.waiters.length) gates.delete(key)
}

async function acquire(provider) {
  await __m0["getAuth"]()
  const context = __m1["scope"].getStore()
  context.signal.throwIfAborted()
  const configured = context.maxConcurrent
  const limit = Number.isSafeInteger(configured) && configured > 0 ? configured : provider.concurrencyDefault
  const key = provider.id
  const gate = gates.get(key) ?? { accounts: new Map(), waiters: [] }
  gates.set(key, gate)
  return new Promise((resolve, reject) => {
    const waiter = { limit, accounts: provider.maxAccounts || 0, account: context.account, signal: context.signal, resolve, cancel: null }
    waiter.cancel = () => {
      const index = gate.waiters.indexOf(waiter)
      if (index >= 0) gate.waiters.splice(index, 1)
      context.signal.removeEventListener("abort", waiter.cancel)
      reject(context.signal.reason ?? new DOMException("Request cancelled", "AbortError"))
      pump(key, gate)
    }
    gate.waiters.push(waiter)
    context.signal.addEventListener("abort", waiter.cancel, { once: true })
    pump(key, gate)
  })
}
exports.__esModule = true;
exports.acquire = acquire;
})();
});
__define("diagnostics.mjs", function(module, exports, __require){
const __m0 = __require("./fetch.mjs");
return (async function(){

function safeMessage(error, context = __m0["scope"].getStore()) {
  let message = String(error?.message || error || "Script plugin failed")
  if (context?.localProvider && context.action === "conversation") {
    message = message.replace(/stderr tail:[\s\S]*/i, "stderr tail: [redacted]")
      .replace(/(["']?(?:prompt|messages|content|system|tool_result)["']?\s*[:=])[\s\S]*/i, "$1 [redacted]")
  }
  const values = [context?.auth, context?.expect, context?.loginAuth]
  const secrets = new Set(context?.inputSecrets ?? [])
  for (const value of values) {
    for (const record of [value, value?.metadata]) {
      for (const field of ["access", "refresh", "key", "accessToken", "refreshToken", "cookie", "sid", "password"]) {
        if (typeof record?.[field] === "string" && record[field]) secrets.add(record[field])
      }
    }
  }
  if (context?.proxy?.password) secrets.add(context.proxy.password)
  for (const secret of [...secrets].sort((left, right) => right.length - left.length)) {
    if (secret) message = message.replaceAll(secret, "[redacted]")
  }
  message = message.replace(/([?&](?:code|authorization_code|pt_key|authKey|access_token|refresh_token|token)=)[^&\s]+/gi, "$1[redacted]")
    .replace(/((?:wps_sid|cookie|authorization|x-api-key)\s*[:=]\s*)[^\r\n;]+/gi, "$1[redacted]")
  return message.slice(0, 2000)
}
exports.__esModule = true;
exports.safeMessage = safeMessage;
})();
});
__define("entries.mjs", function(module, exports, __require){
const __m0 = __require("node:fs/promises");
const __m1 = __require("node:path");
const __m2 = __require("node:url");
const __m3 = __require("./opencode-v2.mjs");
return (async function(){




const indexes = [
  "server.ts", "server.tsx", "server.js", "server.mjs", "server.cjs",
  "index.ts", "index.tsx", "index.js", "index.mjs", "index.cjs",
]
const pick = value => typeof value === "string" ? value : value && typeof value === "object"
  ? pick(value.import) || pick(value.default) || pick(value.node) || pick(value.require) || pick(value.bun) : undefined

async function manifestEntries(root, manifest) {
  const exports = manifest.exports
  const paths = [pick(exports?.["./server"]), manifest.main, pick(exports?.["."]), pick(exports), ...indexes]
  const found = []
  for (const entry of paths) {
    if (typeof entry !== "string" || !entry.trim()) continue
    const file = await __m0["realpath"](__m1["resolve"](root, entry)).catch(() => null)
    if (!file) continue
    const inside = __m1["relative"](root, file)
    if (__m1["isAbsolute"](inside) || inside === ".." || inside.startsWith("../") || inside.startsWith("..\\")) throw new Error("Plugin entry is outside its package")
    if ((await __m0["stat"](file)).isFile() && !found.includes(file)) found.push(file)
  }
  if (!found.length) throw new Error("Package has no OpenCode provider entry")
  return found
}

function servers(module) {
  const main = module.default
  if (main && typeof main === "object" && ("server" in main || "id" in main || "tui" in main)) {
    return typeof main.server === "function" ? [main.server] : []
  }
  return [...new Set(Object.values(module).map(value => typeof value === "function" ? value : value?.server)
    .filter(value => typeof value === "function"))]
}

async function importOpenCode(root, manifest) {
  let failure
  for (const entry of await manifestEntries(root, manifest)) {
    try {
      const module = await __import(__m2["pathToFileURL"](entry).href)
      const v2 = __m3["extractV2Definitions"](module)
      const v1 = servers(module)
      if (v1.length || v2.length) return { v1, v2 }
    } catch (error) { failure = error }
  }
  throw failure || new Error("Package exports no OpenCode (v1/v2) provider")
}

async function importProvider(root, manifest) {
  const { v1 } = await importOpenCode(root, manifest)
  if (!v1.length) throw new Error("Package exports no OpenCode v1 provider")
  return v1
}

async function bounded(work, milliseconds, description) {
  let timer
  try {
    return await Promise.race([Promise.resolve().then(work), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${description} timed out`)), milliseconds)
    })])
  } finally { clearTimeout(timer) }
}

async function readManifest(directory) {
  const root = await __m0["realpath"](directory)
  return { root, manifest: JSON.parse(await __m0["readFile"](__m1["resolve"](root, "package.json"), "utf8")) }
}
exports.__esModule = true;
exports.manifestEntries = manifestEntries;
exports.servers = servers;
exports.importOpenCode = importOpenCode;
exports.importProvider = importProvider;
exports.bounded = bounded;
exports.readManifest = readManifest;
})();
});
__define("environment.mjs", function(module, exports, __require){
const __m0 = __require("./fetch.mjs");
const __m1 = __require("./wire.mjs");
return (async function(){


const text = (value, size) => typeof value === "string" ? value.trim().slice(0, size) : ""
const words = (value, size) => Object.fromEntries(Object.entries(value ?? {}).filter(([key, value]) => key.length <= 16 && typeof value === "string")
  .slice(0, 16).map(([key, value]) => [key, text(value, size)]))

function optionDefinitions(auth) {
  const found = new Set()
  return (Array.isArray(auth?.options) ? auth.options : []).filter(option => {
    if (!option || !/^[a-z0-9_-]{1,40}$/.test(option.key) || !text(option.label, 60) || found.has(option.key)) return false
    found.add(option.key)
    return true
  }).slice(0, 16).map(option => ({ key: option.key, label: text(option.label, 60), description: text(option.description, 300),
    default: option.default === true, confirm: text(option.confirm, 300), filtersModels: option.filtersModels === true,
    labels: words(option.labels, 60), descriptions: words(option.descriptions, 300), confirms: words(option.confirms, 300) }))
}

function pluginEnvironment(record) {
  const own = id => record.items?.find(provider => provider.originalID === id || provider.id === id)
  const options = id => {
    const provider = own(id)
    if (!provider) return {}
    const values = record.providerOptions?.[provider.id] ?? record.providerOptions?.[provider.originalID] ?? {}
    return Object.fromEntries(optionDefinitions(provider.hooks.auth).map(option => [option.key,
      typeof values[option.key] === "boolean" ? values[option.key] : option.default]))
  }
  return {
    option: (id, key) => options(id)[key] === true,
    options,
    account: id => {
      const provider = own(id)
      const context = __m0["scope"].getStore()
      return provider && context?.provider === provider.id ? context.account : provider?.id || id
    },
    load(id, loads) {
      const provider = own(id)
      if (!provider || !loads || typeof loads !== "object" || Array.isArray(loads)) throw new TypeError("Invalid provider load report")
      const at = Date.now()
      provider.loads ??= new Map()
      for (const [key, value] of Object.entries(loads).slice(0, 1000)) {
        if (key.length > 200 || value !== null && !Number.isFinite(value)) continue
        provider.loads.set(key, { value: value === null ? null : Math.max(0, Math.min(value, 10000)), at })
      }
      return provider.loads.size
    },
    usage(id, value) {
      const provider = own(id)
      const context = __m0["scope"].getStore()
      if (!provider || !value || !/^[a-z0-9_-]{1,40}$/.test(value.kind) || !text(value.model, 200)) throw new TypeError("Invalid provider usage report")
      const number = value => Number.isFinite(value) ? Math.max(0, Math.min(1e12, Math.floor(value))) : 0
      const account = value.account || (context?.provider === provider.id ? context.account : "")
      void __m1["rpc"]("script.usage", { provider: provider.id, account, kind: value.kind, model: text(value.model, 200),
        input: number(value.input), output: number(value.output), cacheRead: number(value.cacheRead),
        cacheWrite: number(value.cacheWrite), status: Math.min(999, number(value.status)), ms: number(value.ms), error: text(value.error, 500) }).catch(() => {})
      return true
    },
  }
}

function packageSettings(record) {
  return { id: record.id, optionsExample: record.optionsExample ?? {},
    providerOptions: Object.fromEntries((record.items ?? []).map(provider => [provider.id,
      optionDefinitions(provider.hooks.auth).map(option => ({ ...option, on: record.environment.option(provider.id, option.key) }))])) }
}

function updateSettings(record, values) {
  record.providerOptions = values ?? {}
  for (const provider of record.items ?? []) {
    provider.catalogs?.clear()
    provider.loaders?.clear()
    provider.models = provider.seedModels
    provider.catalogRevision = JSON.stringify(record.providerOptions?.[provider.id] ?? record.providerOptions?.[provider.originalID] ?? {})
  }
  return packageSettings(record)
}
exports.__esModule = true;
exports.optionDefinitions = optionDefinitions;
exports.pluginEnvironment = pluginEnvironment;
exports.packageSettings = packageSettings;
exports.updateSettings = updateSettings;
})();
});
__define("errors.mjs", function(module, exports, __require){
const __m0 = __require("./diagnostics.mjs");
return (async function(){

function retryAt(value) {
  if (typeof value !== "string") return null
  const seconds = Number(value)
  const at = Number.isFinite(seconds) && seconds >= 0 ? Date.now() + seconds * 1000 : Date.parse(value)
  return Number.isFinite(at) && at > Date.now() ? at : null
}

function classify(status, body, provider) {
  const detail = body?.error ?? body
  const message = __m0["safeMessage"](detail?.message ?? (typeof detail === "string" ? detail : `Upstream HTTP ${status}`))
  const code = detail?.code ?? detail?.type
  const said = body?.signIn ?? detail?.signIn
  const reset = body?.resetAt ?? detail?.resetAt
  const reset_at = Number.isFinite(reset) && reset > Date.now() ? reset : null
  const base = { status, message, upstream_code: typeof code === "number" ? code : null }
  if (provider === "joycode" && String(code) === "9033") {
    return { ...base, status: 429, kind: "quota_limited", message: "JoyCode 当前账号积分余额不足", upstream_code: 9033, reset_at }
  }
  if (provider === "joycode" && code === "AI_GRAY_ACCESS_DENIED") {
    return { ...base, status: 403, kind: "fatal", message: "JoyCode 当前账号访问受限，请在官方页面联系管理员开通；这不是登录过期" }
  }
  if (said === "expired") return { kind: "token_expired", message }
  if (status === 401) return said === "kept" || said === "renewed" ? { ...base, kind: "fatal" } : { kind: "token_expired", message }
  if (status === 429 || status === 402) return { ...base, kind: "quota_limited", reset_at }
  if (["content_filter", "content_policy_violation", "safety"].includes(code)) return { ...base, kind: "content_blocked" }
  return { ...base, kind: "fatal" }
}

function responseError(status, text, headers) {
  let body
  try { body = JSON.parse(text) } catch { body = { error: { message: text } } }
  if (!body || typeof body !== "object" || Array.isArray(body)) body = { error: { message: String(body || text) } }
  const signIn = headers.get("x-magpie-sign-in")
  if (["expired", "kept", "renewed"].includes(signIn)) body.signIn = signIn
  const reset = retryAt(headers.get("retry-after"))
  if (reset) body.resetAt = reset
  if (status === 429 && !reset && /rate.?limit|too many requests|频率|频繁/i.test(text)
    && !/quota|credit|balance|额度|积分|余额|usage.limit/i.test(text)) body.resetAt = Date.now() + 60_000
  return body
}
exports.__esModule = true;
exports.retryAt = retryAt;
exports.classify = classify;
exports.responseError = responseError;
})();
});
__define("fetch.mjs", function(module, exports, __require){
const __m0 = __require("node:async_hooks");
const __m1 = __require("node:crypto");
const __m2 = __require("./wire.mjs");
const __m3 = __require("./usage-policy.mjs");
const __m4 = __require("./login-network.mjs");
const __m5 = __require("./catalog.mjs");
return (async function(){






const scope = new __m0["AsyncLocalStorage"]()
const BACKGROUND_CLEANUP_GRACE_MS = 30_000

function hasOpenResources(context) {
  return (context?.resources?.size ?? 0) > 0
    || (context?.localCleanups?.size ?? 0) > 0
    || (context?.sockets?.size ?? 0) > 0
}

function notifyDrained(context) {
  if (!hasOpenResources(context)) context?.onDrain?.()
}

function headersOf(input, init) {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  const outgoingBody = init?.body !== undefined ? init.body : (input instanceof Request ? input._body : undefined)
  if (outgoingBody instanceof FormData && !headers.has("content-type")) headers.set("content-type", "multipart/form-data; boundary=" + outgoingBody._boundary)
  for (const name of ["x-panel-token", "x-magpie-work-dir", "x-magpie-work-git", "x-magpie-fallback", "x-magpie-session", "x-magpie-subagent"]) headers.delete(name)
  headers.set("accept-encoding", "identity")
  const userAgent = scope.getStore()?.userAgent
  if (userAgent) headers.set("user-agent", userAgent)
  return Object.fromEntries(headers)
}

function responseHeaders(head) {
  const headers = new Headers()
  if (Array.isArray(head.headers_raw)) {
    for (const entry of head.headers_raw) {
      if (Array.isArray(entry) && entry.length >= 2 && entry[1] !== undefined && entry[1] !== null) {
        headers.append(String(entry[0]), String(entry[1]))
      }
    }
  } else if (head.headers && typeof head.headers === "object") {
    for (const [name, value] of Object.entries(head.headers)) {
      if (value !== undefined && value !== null) headers.append(name, String(value))
    }
  }
  headers.delete("content-encoding")
  headers.delete("content-length")
  return headers
}

async function perform(input, init = {}) {
  const inherited = scope.getStore()
  if (!inherited) throw new Error("Plugin network access requires a provider context")
  if (inherited.closed) {
    if (!inherited.provider || !inherited.lifetime || inherited.lifetime.aborted) throw new Error("Plugin request context has ended")
    const record = await __m2["rpc"]("store.get", { provider: inherited.provider, account: inherited.account })
    if (!record?.secret || record.public?.enabled === false || record.public?.needsRelogin) throw new Error("Plugin account is unavailable")
    const selected = record.proxy
    if (selected?.state === "failed") throw new Error(selected.message || "Account proxy is unavailable")
    const proxy = selected?.state === "resolved" ? selected.proxy : selected?.state === "static"
      ? await __m2["rpc"]("script.proxy.resolve", { config: selected.config }) : null
    const context = { ...inherited, closed: false, chat: null, action: "background", signal: inherited.lifetime,
      userAgent: typeof record.public?.userAgent === "string" ? record.public.userAgent.trim() : "",
      proxy, resources: new Set(), sockets: new Set(), localCleanups: new Set() }
    return scope.run(context, () => perform(input, init))
  }
  const context = inherited
  const request = input instanceof Request ? input : null
  const url = request ? request.url : String(input)
  const own = init.signal ?? request?.signal
  const signal = own ? AbortSignal.any([own, context.signal]) : context.signal
  signal.throwIfAborted()
  const method = init.method ?? request?.method ?? "GET"
  let body = init.body
  if (body === undefined && request && !["GET", "HEAD"].includes(method.toUpperCase())) body = await request.clone().arrayBuffer()
  let encoded
  if (body !== undefined && body !== null) encoded = Buffer.from(await new Response(body).arrayBuffer()).toString("base64")
  const at = new URL(url)
  const requestHeaders = headersOf(input, init)
  const cached = await __m5["cachedCatalogResponse"](at, method, requestHeaders, context)
  signal.throwIfAborted()
  if (cached) return cached
  const loginExchange = __m4["observeLoginRequest"](context, at, method)
  const trace = context.chat?.origin === at.origin && context.chat?.pathname === at.pathname ? context.chat.trace : undefined
  const id = __m1["randomUUID"]()
  signal.throwIfAborted()
  const opening = __m2["rpc"]("script.http.open", { id, url, method, headers: requestHeaders, body: encoded, proxy: context.proxy ?? null, trace, provider: context.provider })
  const cancelOpening = () => { void __m2["rpc"]("script.http.close", { id }).catch(() => {}) }
  signal.addEventListener("abort", cancelOpening, { once: true })
  context.resources?.add(id)
  let head
  try {
    head = await untilCancelled(opening, signal)
  } catch (error) {
    cancelOpening()
    context.resources?.delete(id)
    notifyDrained(context)
    void opening.then(() => __m2["rpc"]("script.http.close", { id })).catch(() => {})
    if (context.network) context.network.tried = true
    if (loginExchange) __m4["loginNetworkError"](context)
    throw error
  } finally { signal.removeEventListener("abort", cancelOpening) }
  if (head.id !== id) context.resources?.delete(id)
  context.resources?.add(head.id)
  if (context.network) {
    context.network.tried = true
    context.network.anyOk ||= head.status >= 200 && head.status < 300
  }
  let closed = false
  let controller
  const close = () => {
    if (closed) return
    closed = true
    context.resources?.delete(head.id)
    context.localCleanups?.delete(dispose)
    signal.removeEventListener("abort", abort)
    void __m2["rpc"]("script.http.close", { id: head.id }).catch(() => {})
    notifyDrained(context)
  }
  const abort = () => {
    close()
    if (loginExchange) __m4["loginNetworkError"](context)
    try { controller?.error(signal.reason) } catch {}
  }
  const dispose = () => {
    close()
    try { controller?.error(new Error("Plugin request context has ended")) } catch {}
  }
  context.localCleanups ??= new Set()
  context.localCleanups.add(dispose)
  const stream = new ReadableStream({
    start(value) { controller = value; signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort() },
    async pull(value) {
      if (closed) return
      try {
        const part = await untilCancelled(__m2["rpc"]("script.http.read", { id: head.id }), signal)
        if (closed) return
        if (part.done) { close(); value.close() }
        else value.enqueue(Buffer.from(part.data, "base64"))
      } catch (error) {
        close()
        if (loginExchange) __m4["loginNetworkError"](context)
        try { value.error(error) } catch {}
      }
    },
    cancel() { close() },
  }, { highWaterMark: 0 })
  const headers = responseHeaders(head)
  const noBody = [101, 204, 205, 304].includes(head.status) || method.toUpperCase() === "HEAD"
  if (noBody) close()
  const response = new Response(noBody ? null : stream, { status: head.status, headers })
  Object.defineProperty(response, "url", { value: head.url || url })
  return __m3["observeUsageResponse"](response, new URL(head.url || url), context)
}

function untilCancelled(promise, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("Request cancelled"))
    signal.addEventListener("abort", abort, { once: true })
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

function installFetch() {
  globalThis.fetch = Object.assign(perform, { preconnect() {} })
}

async function cleanup(context) {
  context.closed = true
  for (const close of context.localCleanups ?? []) close()
  context.localCleanups?.clear()
  await Promise.allSettled([...context.sockets ?? []].map(close => close()))
  context.sockets?.clear()
  await Promise.allSettled([...context.resources ?? []].map(id => __m2["rpc"]("script.http.close", { id })))
  context.resources?.clear()
  notifyDrained(context)
}

function deferCleanup(context, graceMs = BACKGROUND_CLEANUP_GRACE_MS) {
  if (!context) return Promise.resolve()
  if (context.signal?.aborted || !hasOpenResources(context) || !(graceMs > 0)) {
    return cleanup(context)
  }
  context.closed = true
  let settled = false
  let timer
  const finish = () => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    context.lifetime?.removeEventListener("abort", onLifetimeAbort)
    if (context.onDrain === checkDrain) context.onDrain = undefined
  }
  const checkDrain = () => {
    if (!hasOpenResources(context)) finish()
  }
  const onLifetimeAbort = () => {
    finish()
    context.controller?.abort(context.lifetime?.reason)
    void cleanup(context)
  }
  context.onDrain = checkDrain
  if (context.lifetime) {
    if (context.lifetime.aborted) {
      finish()
      return cleanup(context)
    }
    context.lifetime.addEventListener("abort", onLifetimeAbort, { once: true })
  }
  timer = setTimeout(() => {
    finish()
    void cleanup(context)
  }, graceMs)
  timer.unref?.()
  return Promise.resolve()
}
exports.__esModule = true;
exports.scope = scope;
exports.untilCancelled = untilCancelled;
exports.installFetch = installFetch;
exports.cleanup = cleanup;
exports.deferCleanup = deferCleanup;
})();
});
__define("gemini.mjs", function(module, exports, __require){
const __m0 = __require("./wire.mjs");
return (async function(){

const dataURL = value => {
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64,(.*)$/s.exec(value || "")
  return match ? { inlineData: { mimeType: match[1], data: match[2] } } : null
}

function parts(content) {
  if (typeof content === "string") return content ? [{ text: content }] : []
  return (Array.isArray(content) ? content : []).flatMap(part => {
    if (typeof part?.text === "string") return [{ text: part.text }]
    const image = part?.image_url?.url || (typeof part?.image_url === "string" ? part.image_url : "")
    const file = part?.file?.file_data || part?.file_data || part?.source?.data
    if (image) return [dataURL(image) || { fileData: { mimeType: "image/jpeg", fileUri: image } }]
    if (part?.input_audio) return [{ inlineData: { mimeType: `audio/${part.input_audio.format || "wav"}`, data: part.input_audio.data } }]
    if (file) {
      const encoded = dataURL(file)
      if (encoded) return [encoded]
      if (part.source?.media_type) return [{ inlineData: { mimeType: part.source.media_type, data: file } }]
    }
    return []
  })
}

function json(value) {
  if (typeof value !== "string") return value ?? {}
  try { return JSON.parse(value) } catch { return { output: value } }
}

function schema(value) {
  if (Array.isArray(value)) return value.map(schema)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !["$schema", "$id", "$comment"].includes(key))
    .map(([key, value]) => [key, schema(value)]))
}

async function geminiRequest(chat, session) {
  const contents = [], system = [], toolsByID = new Map()
  const append = (role, content) => {
    if (!content.length) return
    const previous = contents.at(-1)
    if (previous?.role === role) previous.parts.push(...content)
    else contents.push({ role, parts: content })
  }
  for (const message of chat.messages ?? []) {
    if (message.role === "system" || message.role === "developer") { system.push(...parts(message.content)); continue }
    if (message.role === "tool" || message.role === "function") {
      const name = toolsByID.get(message.tool_call_id) || message.name || message.tool_call_id
      if (!name) throw new Error("Tool result has no matching name")
      const response = json(message.content)
      append("user", [{ functionResponse: { name, ...(message.tool_call_id ? { id: message.tool_call_id } : {}),
        response: response && typeof response === "object" && !Array.isArray(response) ? response : { output: response } } }])
      continue
    }
    const content = parts(message.content)
    for (const call of message.tool_calls ?? []) {
      const name = call.function?.name
      if (!name) continue
      toolsByID.set(call.id, name)
      const explicit = call.extra_content?.google?.thought_signature || call.thoughtSignature || call.thought_signature
      const signature = explicit || (await __m0["rpc"]("script.signature", { session, call: call.id }).catch(() => null))
      content.push({ functionCall: { name, args: json(call.function.arguments), ...(call.id ? { id: call.id } : {}) },
        ...(signature ? { thoughtSignature: signature } : {}) })
    }
    append(message.role === "assistant" ? "model" : "user", content)
  }
  const generationConfig = {}
  for (const [source, target] of Object.entries({ temperature: "temperature", top_p: "topP", top_k: "topK", max_tokens: "maxOutputTokens", max_completion_tokens: "maxOutputTokens", seed: "seed", n: "candidateCount", presence_penalty: "presencePenalty", frequency_penalty: "frequencyPenalty" })) {
    if (chat[source] !== undefined) generationConfig[target] = chat[source]
  }
  if (chat.stop) generationConfig.stopSequences = Array.isArray(chat.stop) ? chat.stop : [chat.stop]
  if (chat.response_format?.type === "json_object" || chat.response_format?.type === "json_schema") {
    generationConfig.responseMimeType = "application/json"
    if (chat.response_format.json_schema?.schema) generationConfig.responseJsonSchema = schema(chat.response_format.json_schema.schema)
  }
  const declarations = [], native = []
  for (const tool of chat.tools ?? []) {
    if (tool.type === "function" || tool.function) {
      const value = tool.function || tool
      declarations.push({ name: value.name, description: value.description || "", parametersJsonSchema: schema(value.parameters || { type: "object", properties: {} }) })
    } else if (tool.type === "web_search" || tool.type === "web_search_preview") native.push({ googleSearch: {} })
    else if (tool.googleSearch || tool.codeExecution || tool.urlContext) native.push(tool)
  }
  const result = { contents, generationConfig }
  if (system.length) result.systemInstruction = { parts: system }
  if (declarations.length || native.length) result.tools = [...(declarations.length ? [{ functionDeclarations: declarations }] : []), ...native]
  const choice = chat.tool_choice
  if (choice === "none") result.toolConfig = { functionCallingConfig: { mode: "NONE" } }
  else if (choice === "required" || choice?.function?.name) result.toolConfig = {
    functionCallingConfig: { mode: "ANY", ...(choice?.function?.name ? { allowedFunctionNames: [choice.function.name] } : {}) },
  }
  for (const key of ["safetySettings", "cachedContent"]) if (chat[key] !== undefined) result[key] = chat[key]
  return result
}
exports.__esModule = true;
exports.geminiRequest = geminiRequest;
})();
});
__define("http2.mjs", function(module, exports, __require){
const __m0 = __require("node:net");
const __m1 = __require("node:tls");
const __m2 = __require("node:http2");
const __m3 = __require("node:stream");
const __m4 = __require("node:events");
const __m5 = __require("./fetch.mjs");
return (async function(){






async function exact(socket, size) {
  for (;;) {
    const data = socket.read(size)
    if (data) return data
    if (socket.destroyed || socket.readableEnded) throw new Error("Proxy closed the connection")
    await new Promise((resolve, reject) => {
      const ready = () => { clear(); resolve() }
      const failed = error => { clear(); reject(error) }
      const closed = () => failed(new Error("Proxy closed the connection"))
      const clear = () => { socket.off("readable", ready); socket.off("error", failed); socket.off("close", closed); socket.off("end", closed) }
      socket.once("readable", ready); socket.once("error", failed); socket.once("close", closed); socket.once("end", closed)
    })
  }
}

async function connect(proxy, host, port, signal) {
  signal?.throwIfAborted()
  const address = { host: proxy.host.replace(/^\[|\]$/g, ""), port: proxy.port }
  const socket = proxy.protocol === "https" ? __m1.default.connect({ ...address, servername: __m0.default.isIP(address.host) ? undefined : address.host }) : __m0.default.connect(address)
  const abort = () => socket.destroy(signal.reason instanceof Error ? signal.reason : new Error("Request cancelled"))
  signal?.addEventListener("abort", abort, { once: true })
  socket.setTimeout(30_000, () => socket.destroy(new Error("Proxy connection timed out")))
  try {
    await __m4["once"](socket, proxy.protocol === "https" ? "secureConnect" : "connect")
    if (["socks5", "socks5h"].includes(proxy.protocol)) {
      socket.write(Buffer.from(proxy.username ? [5, 2, 0, 2] : [5, 1, 0]))
      const hello = await exact(socket, 2)
      if (hello[0] !== 5 || ![0, 2].includes(hello[1])) throw new Error("SOCKS proxy rejected authentication")
      if (hello[1] === 2) {
        const user = Buffer.from(proxy.username || ""), password = Buffer.from(proxy.password || "")
        if (user.length > 255 || password.length > 255) throw new Error("SOCKS credentials are too long")
        socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([password.length]), password]))
        const authenticated = await exact(socket, 2)
        if (authenticated[1] !== 0) throw new Error("SOCKS proxy rejected authentication")
      }
      const target = Buffer.from(host)
      if (target.length > 255) throw new Error("SOCKS target is too long")
      socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, target.length]), target, Buffer.from([port >> 8, port & 255])]))
      const response = await exact(socket, 4)
      if (response[0] !== 5 || response[1] !== 0) throw new Error(`SOCKS proxy connection failed (${response[1]})`)
      const length = response[3] === 1 ? 4 : response[3] === 4 ? 16 : response[3] === 3 ? (await exact(socket, 1))[0] : -1
      if (length < 0) throw new Error("Invalid SOCKS proxy response")
      await exact(socket, length + 2)
    } else {
      const target = `${host.includes(":") ? `[${host}]` : host}:${port}`
      let request = `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n`
      if (proxy.username) request += `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password || ""}`).toString("base64")}\r\n`
      socket.write(request + "\r\n")
      let response = ""
      while (!response.endsWith("\r\n\r\n")) {
        response += (await exact(socket, 1)).toString("latin1")
        if (response.length > 16384) throw new Error("Proxy response headers exceeded their limit")
      }
      if (!/^HTTP\/\d(?:\.\d)? 2\d\d\b/.test(response)) throw new Error("Proxy refused the HTTP tunnel")
    }
    socket.setTimeout(0)
    return socket
  } catch (error) { socket.destroy(); throw error }
  finally { signal?.removeEventListener("abort", abort) }
}

function tunnel(proxy, host, port, signal) {
  let socket, ready = false, ended = false
  const queued = []
  const stream = new __m3["Duplex"]({
    read() { socket?.resume() },
    write(chunk, encoding, callback) { if (ready) socket.write(chunk, callback); else queued.push([chunk, callback]) },
    final(callback) { ended = true; if (ready) socket.end(callback); else callback() },
    destroy(error, callback) {
      signal?.removeEventListener("abort", abort)
      socket?.destroy()
      for (const [, done] of queued.splice(0)) done(error || new Error("Tunnel closed"))
      callback(error)
    },
  })
  const abort = () => stream.destroy(signal.reason instanceof Error ? signal.reason : new Error("Request cancelled"))
  signal?.addEventListener("abort", abort, { once: true })
  if (signal?.aborted) abort()
  void connect(proxy, host, port, signal).then(value => {
    socket = value
    if (stream.destroyed) { socket.destroy(); return }
    socket.on("data", chunk => { if (!stream.push(chunk)) socket.pause() })
    socket.on("end", () => stream.push(null))
    socket.on("error", error => stream.destroy(error))
    ready = true
    for (const [chunk, callback] of queued.splice(0)) socket.write(chunk, callback)
    if (ended) socket.end()
  }).catch(error => stream.destroy(error))
  return stream
}

function installHTTP2() {
  const original = __m2.default.connect
  __m2.default.connect = function (authority, options, listener) {
    if (typeof options === "function") { listener = options; options = undefined }
    const context = __m5["scope"].getStore()
    const proxy = context?.proxy
    const url = new URL(typeof authority === "string" ? authority : authority.href)
    const host = url.hostname.replace(/^\[|\]$/g, "")
    if (!proxy || options?.createConnection || ["localhost", "127.0.0.1", "::1"].includes(host)) return original.call(this, authority, options, listener)
    const raw = tunnel(proxy, host, Number(url.port) || (url.protocol === "https:" ? 443 : 80), context.closed ? context.lifetime : context.signal)
    const createConnection = () => url.protocol === "http:" ? raw : __m1.default.connect({ ...options, socket: raw,
      servername: options?.servername || (__m0.default.isIP(host) ? undefined : host), ALPNProtocols: ["h2"] })
    const session = original.call(this, authority, { ...options, createConnection }, listener)
    raw.on("error", error => session.destroy(error))
    return session
  }
}
exports.__esModule = true;
exports.installHTTP2 = installHTTP2;
})();
});
__define("identity.mjs", function(module, exports, __require){
const __m0 = __require("node:crypto");
return (async function(){

const valid = id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id)

function allocateProvider(original, entry, occupied, claimed = {}) {
  if (!valid(original)) throw new Error("Invalid plugin provider id")
  const available = id => valid(id) && !id.startsWith("custom-") && !occupied.has(id)
    && (!Object.hasOwn(claimed, id) || claimed[id] === entry.id)
  const saved = entry.aliases?.[original]
  if (typeof saved === "string") {
    if (!available(saved)) throw new Error("Saved plugin provider identity is already in use")
    occupied.add(saved)
    return saved
  }
  let id = original
  if (!available(id)) {
    id = (original.startsWith("custom-") ? "magpie-" : "") + original.slice(0, 90) + "-plugin"
    if (!available(id)) id += "-" + __m0["createHash"]("sha256").update(entry.id).digest("hex").slice(0, 12)
  }
  if (!available(id)) throw new Error("Duplicated provider in plugin package")
  occupied.add(id)
  return id
}
exports.__esModule = true;
exports.allocateProvider = allocateProvider;
})();
});
__define("images.mjs", function(module, exports, __require){
const __m0 = __require("./accounts.mjs");
const __m1 = __require("./fetch.mjs");
const __m2 = __require("./catalog.mjs");
const __m3 = __require("./local-provider.mjs");
const __m4 = __require("./local-process.mjs");
const __m5 = __require("./models.mjs");
const __m6 = __require("./errors.mjs");
const __m7 = __require("./allowance.mjs");
const __m8 = __require("./wire.mjs");
const __m9 = __require("./diagnostics.mjs");
return (async function(){










const MAX_IMAGE_RESPONSE_BYTES = 96 * 1024 * 1024
const MAX_ERROR_BYTES = 2 * 1024 * 1024

function resolveImageUrl(origin, operation) {
  const trimmed = String(origin || "").trim().replace(/\/+$/, "")
  const lower = trimmed.toLowerCase()
  const base = lower.endsWith("/images/generations")
    ? trimmed.slice(0, -"/images/generations".length)
    : lower.endsWith("/images/edits")
      ? trimmed.slice(0, -"/images/edits".length)
      : trimmed
  return base + (operation === "edit" ? "/images/edits" : "/images/generations")
}

function isGptImageModel(model) {
  const bare = String(model || "").trim().split("/").pop()?.toLowerCase() || ""
  return bare.startsWith("gpt-image")
}

function decodeDataUrl(raw) {
  if (typeof raw !== "string" || !raw.startsWith("data:")) return null
  const comma = raw.indexOf(",")
  if (comma < 0) return null
  const header = raw.slice(5, comma)
  if (!/;base64$/i.test(header)) return null
  const mime = header.replace(/;base64$/i, "").trim().toLowerCase() || "image/png"
  const bytes = Buffer.from(raw.slice(comma + 1), "base64")
  const ext = mime === "image/jpeg" || mime === "image/jpg" ? "jpg"
    : mime === "image/webp" ? "webp"
      : mime === "image/gif" ? "gif"
        : "png"
  return { mime, ext, bytes }
}

function cleanImageFields(rawBody, wireModel) {
  const omitResponseFormat = isGptImageModel(wireModel)
  const payload = {}
  for (const [key, value] of Object.entries(rawBody ?? {})) {
    if (key.startsWith("_wb_") || value === null || value === undefined) continue
    if (key === "stream" || key === "partial_images") continue
    if (omitResponseFormat && key === "response_format") continue
    payload[key] = value
  }
  if (wireModel) payload.model = wireModel
  return payload
}

function buildImageRequestBody(operation, rawBody, wireModel) {
  const payload = cleanImageFields(rawBody, wireModel)
  if (operation !== "edit") {
    return { contentType: "application/json", body: JSON.stringify(payload) }
  }
  const items = Array.isArray(payload.images) ? payload.images : []
  const decoded = items.map(item => decodeDataUrl(typeof item === "string" ? item : item?.image_url))
  if (!decoded.length || decoded.some(item => !item)) {
    return { contentType: "application/json", body: JSON.stringify(payload) }
  }
  const form = new FormData()
  const fieldName = decoded.length === 1 ? "image" : "image[]"
  decoded.forEach((file, index) => {
    const name = decoded.length === 1 ? `image.${file.ext}` : `image_${index}.${file.ext}`
    form.append(fieldName, new Blob([file.bytes], { type: file.mime }), name)
  })
  const maskDecoded = decodeDataUrl(typeof payload.mask === "string" ? payload.mask : payload.mask?.image_url)
  if (maskDecoded) {
    form.append("mask", new Blob([maskDecoded.bytes], { type: maskDecoded.mime }), `mask.${maskDecoded.ext}`)
  }
  for (const [key, value] of Object.entries(payload)) {
    if (key === "images" || key === "mask") continue
    form.append(key, typeof value === "string" ? value : String(value))
  }
  return { contentType: null, body: form }
}

async function forwardImages(provider, operation, params, call, helpers) {
  await __m0["refresh"](provider)
  const auth = await __m0["getAuth"]()
  if (!auth) throw Object.assign(new Error("Account is signed out"), { signIn: "expired" })
  if (__m3["isLocalProvider"](provider)) __m4["checkLocalProxy"](provider, __m1["scope"].getStore())
  const modelID = params.wire_model || params.body?.model
  if (!modelID) throw new Error("Model is required")
  const model = await __m5["modelForRequest"](provider, modelID)
  await __m7["checkAllowance"](modelID)
  const info = __m5["providerInfo"](provider)
  const options = await __m5["authOptions"](provider, info)
  const origin = options.baseURL || model.api?.url || model.provider?.api || provider.config.api || __m2["sdkDefault"](model.api?.npm || provider.config.npm)
  if (typeof origin !== "string" || !origin) throw new Error("Plugin did not declare an upstream address")
  const url = new URL(resolveImageUrl(origin, operation))
  if (!["https:", "http:"].includes(url.protocol) && !helpers.localAddress(provider, options, url)) {
    throw new Error("Invalid upstream protocol")
  }
  const wireModel = model.api?.id || modelID
  const { contentType, body } = buildImageRequestBody(operation, params.body, wireModel)
  const headers = new Headers({ accept: "application/json" })
  if (contentType) headers.set("content-type", contentType)
  const key = options.apiKey || auth?.key
  if (key) headers.set("authorization", `Bearer ${key}`)
  for (const source of [options.headers, model.headers]) {
    for (const [name, value] of Object.entries(source ?? {})) {
      if (!contentType && name.toLowerCase() === "content-type") continue
      headers.set(name, String(value))
    }
  }
  helpers.pluginHeaders(headers, params, params.body ?? {})
  const sessionID = params.session || ""
  const input = {
    sessionID,
    agent: "build",
    model: { ...model, id: modelID, providerID: provider.originalID || provider.id },
    provider: { source: "custom", info, options },
    message: { id: "", sessionID, role: "user", time: { created: Date.now() }, agent: "build", model: { providerID: provider.originalID || provider.id, modelID } },
  }
  for (const hooks of provider.hooksForHeaders ?? [provider.hooks]) {
    if (typeof hooks["chat.headers"] !== "function") continue
    const output = { headers: {} }
    try { await hooks["chat.headers"](input, output) }
    catch (error) { console.error(__m9["safeMessage"](error)) }
    for (const [name, value] of Object.entries(output.headers)) {
      if (!contentType && name.toLowerCase() === "content-type") continue
      headers.set(name, String(value))
    }
  }
  call.signal.throwIfAborted()
  const context = __m1["scope"].getStore()
  context.chat = { origin: url.origin, pathname: url.pathname, trace: params.script_trace }
  const fetching = (options.fetch || fetch)(url.href, { method: "POST", headers, body, signal: call.signal })
  void Promise.resolve(fetching).then(response => {
    if (call.signal.aborted) void response?.body?.cancel().catch(() => {})
  }, () => {})
  try {
    let response = helpers.normalizePluginResponse(await helpers.untilCancelled(fetching, call.signal))
    if (!response) throw new Error("Plugin did not return an HTTP response")
    response = await __m7["preserveRefreshableSignIn"](response, provider, auth)
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      throw new Error("Upstream redirected without a compatible plugin redirect handler")
    }
    await __m0["noteSignIn"](response.headers.get("x-magpie-sign-in"))
    const upstreamProtocol = operation === "edit" ? "images_edits" : "images_generations"
    await __m8["send"]({
      id: call.id,
      event: "head",
      status: response.status,
      headers: {
        ...Object.fromEntries([...response.headers].filter(([name]) => name !== "set-cookie")),
        "x-agent2api-upstream-protocol": upstreamProtocol,
      },
      upstream: "images",
    })
    const reader = response.body?.getReader()
    if (!response.ok) {
      const parts = []
      let length = 0
      try {
        if (reader) for (;;) {
          const { value, done } = await helpers.untilCancelled(reader.read(), call.signal)
          if (done) break
          length += value.byteLength
          if (length > MAX_ERROR_BYTES) throw new Error("Upstream error body exceeded its limit")
          parts.push(Buffer.from(value))
        }
      } finally { await reader?.cancel().catch(() => {}) }
      await __m8["chunk"](call, Buffer.from(JSON.stringify(__m6["responseError"](response.status, Buffer.concat(parts).toString("utf8"), response.headers))))
      return null
    }
    if (!reader) throw new Error("Upstream returned no response body")
    let total = 0
    try {
      for (;;) {
        const { value, done } = await helpers.untilCancelled(reader.read(), call.signal)
        if (done) break
        total += value.byteLength
        if (total > MAX_IMAGE_RESPONSE_BYTES) throw new Error("Upstream image response exceeded its 96 MiB limit")
        for (let start = 0; start < value.byteLength; start += __m8["MAX_CHUNK"]) {
          await __m8["chunk"](call, value.subarray(start, start + __m8["MAX_CHUNK"]))
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    return null
  } finally {
    context.chat = null
  }
}
exports.__esModule = true;
exports.resolveImageUrl = resolveImageUrl;
exports.buildImageRequestBody = buildImageRequestBody;
exports.forwardImages = forwardImages;
})();
});
__define("loader.mjs", function(module, exports, __require){
const __m0 = __require("node:fs/promises");
const __m1 = __require("node:path");
const __m2 = __require("./accounts.mjs");
const __m3 = __require("./models.mjs");
const __m4 = __require("./model-records.mjs");
const __m5 = __require("./wire.mjs");
const __m6 = __require("./local-provider.mjs");
const __m7 = __require("./environment.mjs");
const __m8 = __require("./entries.mjs");
const __m9 = __require("./opencode-v2.mjs");
const __m10 = __require("./pi-adapter.mjs");
const __m11 = __require("./identity.mjs");
const __m12 = __require("./catalog.mjs");
const __m13 = __require("./fetch.mjs");
return (async function(){














const providers = new Map()
const packages = []

const icon = value => typeof value === "string" && value.length <= 3 << 19 && /^(https:\/\/|data:image\/)/i.test(value.trim()) ? value.trim() : null
const displayName = value => typeof value === "string" && value.trim() && Buffer.byteLength(value) <= 160 && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : ""

function packageList() {
  return packages.map(record => ({ id: record.id, providers: record.providers, aliases: record.aliases,
    execution: Object.fromEntries(record.items.map(provider => [provider.id, __m6["executionMetadata"](provider)])),
    icon: record.icon, providerIcons: record.providerIcons, error: record.error, settings: __m7["packageSettings"](record) }))
}

async function load(entries, options = {}) {
  await __m12["loadCatalog"](options.catalogPath)
  const occupied = new Set(options.reserved ?? [])
  const progress = (id, phase, error = null) => __m5["send"]({ id: 0, event: "startup", params: { package: id, phase, error } })
  const prepared = await Promise.all((entries ?? []).map(async entry => {
    const record = { id: entry.id, providers: [], aliases: {}, items: [], icon: null, providerIcons: {}, error: null,
      providerOptions: entry.providerOptions ?? {}, options: entry.options ?? {}, optionsExample: {}, catalogAccess: { at: 0 } }
    packages.push(record)
    record.environment = __m7["pluginEnvironment"](record)
    const controller = new AbortController()
    record.controller = controller
    const context = { signal: controller.signal, provider: "", account: "", package: entry.id, action: "init",
      resources: new Set(), sockets: new Set(), localCleanups: new Set(), catalogAccess: record.catalogAccess }
    await progress(entry.id, "loading")
    try {
      const result = await __m8["bounded"](() => __m13["scope"].run(context, async () => {
        const { root, manifest } = await __m8["readManifest"](entry.directory)
        record.icon = icon(manifest.magpie?.icon)
        record.optionsExample = manifest.magpie?.options ?? {}
        const directory = __m1["join"](options.dataDir || root, "work", entry.id)
        await __m0["mkdir"](directory, { recursive: true })
        const configuration = { provider: structuredClone(entry.options?.provider ?? {}) }
        const loaded = [], headerHooks = []
        const input = { client: __m2["client"](() => configuration), directory, worktree: directory,
          project: { id: "agent2api", worktree: directory, vcs: undefined, time: { created: Date.now() } },
          experimental_workspace: { register() {} }, serverUrl: new URL(options.serverURL || "http://127.0.0.1:4096"),
          $: Bun.$, magpie: record.environment }
        if (__m10["isPiPackage"](root, manifest)) {
          const piHooks = await __m10["loadPiPackage"]({
            root, manifest, dataDir: options.dataDir, piRuntimeDir: options.piRuntimeDir,
            configuration, packageId: entry.id,
          })
          controller.signal.throwIfAborted()
          for (const hooks of piHooks) {
            if (typeof hooks.auth?.provider === "string") loaded.push(hooks)
          }
        } else {
          __m9["ensureOpenCodeV2Resolver"]()
          const { v1, v2 } = await __m8["importOpenCode"](root, manifest)
          for (const candidate of v1) {
            const hooks = await candidate(input, entry.options ?? {})
            controller.signal.throwIfAborted()
            if (!hooks || typeof hooks !== "object") continue
            if (typeof hooks.config === "function") await hooks.config(configuration)
            if (typeof hooks["chat.headers"] === "function") headerHooks.push(hooks)
            if (typeof hooks.auth?.provider === "string") loaded.push(hooks)
          }
          if (!loaded.length && v2.length) {
            const v2Hooks = await __m9["loadOpenCodeV2"](v2, {
              entry, directory, client: input.client, configuration, controller,
            })
            controller.signal.throwIfAborted()
            for (const hooks of v2Hooks) {
              if (typeof hooks["chat.headers"] === "function") headerHooks.push(hooks)
              if (typeof hooks.auth?.provider === "string") loaded.push(hooks)
            }
          }
        }
        return { manifest, configuration, loaded, headerHooks }
      }), 20_000, "Provider plugin initialization")
      await progress(entry.id, "waiting")
      return { entry, record, context, result }
    } catch (error) {
      controller.abort()
      await __m13["cleanup"](context)
      record.error = `脚本插件加载失败：${String(error?.message ?? error).slice(0, 500)}`
      await progress(entry.id, "failed", record.error)
      return { entry, record, context }
    }
  }))
  for (const { entry, record, context, result } of prepared) {
    if (!result) continue
    await progress(entry.id, "registering")
    try {
      const { manifest, configuration, loaded, headerHooks } = result
      for (const hooks of loaded) {
        const originalID = hooks.auth.provider
        if (Object.hasOwn(record.aliases, originalID)) throw new Error("Duplicated provider in plugin package")
        const id = __m11["allocateProvider"](originalID, entry, occupied, options.claimed)
        record.providers.push(id)
        record.aliases[originalID] = id
        const base = __m12["catalogProvider"](originalID) ?? {}
        const declaration = hooks.provider?.id === originalID ? hooks.provider : {}
        const config = { ...base, npm: declaration.npm || base.npm, api: declaration.api || base.api, ...configuration.provider[originalID] }
        config.models = { ...base.models, ...configuration.provider[originalID]?.models }
        config.api ||= __m12["sdkDefault"](config.npm)
        const declared = [hooks.auth.maxConcurrency, manifest.magpie?.maxConcurrency].find(value => Number.isSafeInteger(value) && value > 0)
        const maxAccounts = [hooks.auth.maxAccounts, manifest.magpie?.maxAccounts].find(value => Number.isSafeInteger(value) && value > 0)
        const provider = { id, originalID, package: entry.id, packageName: manifest.name, hooks, config, record,
          catalogSource: !!__m12["catalogProvider"](originalID), concurrencyDefault: declared === undefined ? 0 : Math.min(1000, declared),
          maxAccounts: maxAccounts || 0, hooksForHeaders: headerHooks,
          name: displayName(config.name) || displayName(declaration.name)
            || (loaded.length === 1 ? displayName(entry.displayName) || displayName(manifest.magpie?.name) : "") || originalID,
          models: {}, remote: false, refreshedAt: 0, catalogs: new Map(),
          configuredModels: configuration.provider[originalID]?.models,
          catalogRevision: JSON.stringify(record.providerOptions?.[id] ?? record.providerOptions?.[originalID] ?? {}) }
        if (id !== originalID) {
          const suffix = hooks.__agent2apiFormat === "pi" ? " · Pi"
            : hooks.__agent2apiFormat === "opencode-v2" ? " · OpenCode" : " · Magpie"
          provider.name += suffix
        }
        provider.models = __m4["normalizeModels"](provider, config.models)
        provider.seedModels = provider.models
        provider.records = __m4["modelRecords"](provider.models)
        providers.set(id, provider)
        record.items.push(provider)
        const artwork = icon(hooks.auth.icon)
        if (artwork) record.providerIcons[id] = artwork
      }
      if (!record.providers.length) throw new Error("No compatible OpenCode (v1/v2) or Pi provider was exported")
    } catch (error) {
      for (const id of record.providers) { providers.delete(id); occupied.delete(id) }
      record.providers = []; record.items = []; record.aliases = {}; record.controller.abort()
      await __m13["cleanup"](context)
      record.error = `脚本插件加载失败：${String(error?.message ?? error).slice(0, 500)}`
    }
    await progress(entry.id, record.error ? "failed" : "registering", record.error)
  }
  return [...providers.values()].map(__m3["metadata"])
}

async function reloadCatalog() {
  await __m12["loadCatalog"]()
  return [...providers.values()].map(provider => {
    const base = __m12["catalogProvider"](provider.originalID)
    if (base) {
      const models = __m4["normalizeModels"](provider, { ...base.models, ...provider.configuredModels })
      provider.seedModels = models
      if (!provider.remote && !provider.catalogs.size) {
        provider.models = models
        provider.records = __m4["modelRecords"](models)
      }
    }
    return { id: provider.id, models: __m4["modelRecords"](provider.seedModels) }
  })
}

function provider(id) {
  const item = providers.get(id)
  if (!item) throw new Error("Provider is not loaded")
  return item
}
exports.__esModule = true;
exports.providers = providers;
exports.packages = packages;
exports.packageList = packageList;
exports.load = load;
exports.reloadCatalog = reloadCatalog;
exports.provider = provider;
})();
});
__define("local-process.mjs", function(module, exports, __require){
const __m0 = __require("node:child_process");
const __m1 = __require("node:path");
const __m2 = __require("./fetch.mjs");
return (async function(){



const children = new Set()
let nodeSpawnDepth = 0

function normalizePathValue(value) {
  if (typeof value !== "string" || !value.trim()) return ""
  const resolved = __m1.default.resolve(value.trim())
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

function readEnvValue(env, envPairs, key) {
  if (env && typeof env[key] === "string" && env[key].trim()) return env[key]
  if (Array.isArray(envPairs)) {
    const prefix = `${key}=`
    const hit = envPairs.find(entry => typeof entry === "string" && entry.startsWith(prefix))
    if (hit) return hit.slice(prefix.length)
  }
  return ""
}

function resolveScopeHome(env, envPairs) {
  const home = readEnvValue(env, envPairs, "HOME")
    || readEnvValue(env, envPairs, "USERPROFILE")
    || process.env.HOME
    || process.env.USERPROFILE
    || ""
  const xdg = readEnvValue(env, envPairs, "XDG_CONFIG_HOME")
  return `${normalizePathValue(home)}|${normalizePathValue(xdg)}`
}

function commandBaseName(command) {
  if (typeof command !== "string" || !command.trim()) return ""
  return __m1.default.basename(command.trim()).replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase()
}

function isUtilityCommand(command, args) {
  const base = commandBaseName(command)
  if (["which", "where", "powershell", "pwsh", "cmd", "taskkill", "kill", "security"].includes(base)) return true
  if (!Array.isArray(args)) return false
  return args.some(arg => typeof arg === "string" && /^(?:--version|-v|-V|--help|-h|help|version)$/i.test(arg.trim()))
}

function sameProxyScope(item, current) {
  if (item.account && current.account) return item.account === current.account && item.home === current.home
  return item.home === current.home
}

function proxyAddress(proxy) {
  if (!proxy) return ""
  const protocol = proxy.protocol || "http"
  if (!["http", "https", "socks5", "socks5h"].includes(protocol) || !proxy.host || !Number.isInteger(proxy.port)
    || proxy.port < 1 || proxy.port > 65535) throw new Error("本机客户端代理配置无效，请重新选择代理。")
  const host = proxy.host.includes(":") && !proxy.host.startsWith("[") ? `[${proxy.host}]` : proxy.host
  const url = new URL(`${protocol}://${host}:${proxy.port}`)
  if (proxy.username) url.username = proxy.username
  if (proxy.password) url.password = proxy.password
  return url.href.replace(/\/$/, "")
}

function checkLocalProxy(provider, context, options = {}) {
  const address = proxyAddress(context?.proxy)
  if (!provider || !options.checkLive || isUtilityCommand(options.command, options.args)) return address
  const current = {
    account: typeof context?.account === "string" ? context.account : "",
    home: resolveScopeHome(options.env, options.envPairs),
  }
  for (const item of children) {
    if (item.providerId !== provider.id || item.utility) continue
    if (!sameProxyScope(item, current)) continue
    if (item.proxy !== address) {
      throw new Error("本机客户端进程仍使用原来的代理。请先在插件页停用再启用该插件，再使用新的代理。")
    }
  }
  return address
}

function environment(env, context) {
  const result = { ...(env || process.env) }
  for (const key of Object.keys(result)) if (/^(?:https?|all|no)_proxy$|^NODE_USE_ENV_PROXY$/i.test(key)) delete result[key]
  const address = proxyAddress(context.proxy)
  if (address) {
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
      result[name] = address
      if (process.platform !== "win32") result[name.toLowerCase()] = address
    }
    result.NODE_USE_ENV_PROXY = "1"
  }
  result.NO_PROXY = "localhost,127.0.0.1,::1"
  if (process.platform !== "win32") result.no_proxy = result.NO_PROXY
  return result
}

function stop(child) {
  if (child.exitCode !== null && child.exitCode !== undefined) return
  try { child.stdin?.end?.() } catch {}
  try { child.kill() } catch {}
  const timer = setTimeout(() => { try { child.kill("SIGKILL") } catch {} }, 1500)
  timer.unref?.()
  if (typeof child.once === "function") child.once("close", () => clearTimeout(timer))
  else child.exited?.finally?.(() => clearTimeout(timer))
}

function attachChildLifecycle(item, stopChild, attachClose) {
  const { child, context } = item
  children.add(item)
  const abort = () => stopChild(child)
  if (context.action !== "conversation") context.signal.addEventListener("abort", abort, { once: true })
  context.lifetime?.addEventListener("abort", abort, { once: true })
  if (context.action === "login.start") {
    context.localCleanups ??= new Set()
    context.localCleanups.add(abort)
  }
  const complete = () => {
    children.delete(item)
    context.signal.removeEventListener("abort", abort)
    context.lifetime?.removeEventListener("abort", abort)
    context.localCleanups?.delete(abort)
  }
  attachClose(child, complete)
  if (context.signal.aborted || context.lifetime?.aborted) abort()
}

function installLocalProcesses() {
  const spawn = __m0["ChildProcess"].prototype.spawn
  __m0["ChildProcess"].prototype.spawn = function (options) {
    const context = __m2["scope"].getStore()
    if (!context?.localProvider) return spawn.call(this, options)
    context.signal.throwIfAborted()
    context.lifetime?.throwIfAborted()
    const command = options?.file || (Array.isArray(options?.args) ? options.args[0] : "")
    const args = Array.isArray(options?.args) ? options.args.slice(1) : []
    const address = checkLocalProxy(context.localProvider, context, {
      env: options?.env,
      envPairs: options?.envPairs,
      command,
      args,
      checkLive: true,
    })
    nodeSpawnDepth += 1
    let result
    try {
      result = spawn.call(this, options)
    } finally {
      nodeSpawnDepth -= 1
    }
    const item = {
      child: this,
      context,
      providerId: context.localProvider.id,
      account: typeof context.account === "string" ? context.account : "",
      home: resolveScopeHome(options?.env, options?.envPairs),
      proxy: address,
      utility: isUtilityCommand(command, args),
    }
    attachChildLifecycle(item, stop, (child, complete) => {
      child.once("close", complete)
      child.once("error", complete)
    })
    return result
  }
  // 子进程与插件请求使用同一出口，stdout 保留给宿主通信。
  for (const name of ["spawn", "spawnSync"]) {
    const run = Bun[name]
    Bun[name] = function (input, options) {
      const context = __m2["scope"].getStore()
      if (!context) return run.call(this, input, options)
      const next = { ...(Array.isArray(input) ? options : input) }
      const rawCmd = Array.isArray(input) ? input : next.cmd
      const command = Array.isArray(rawCmd) ? rawCmd[0] : rawCmd
      const args = Array.isArray(rawCmd) ? rawCmd.slice(1) : []
      next.env = environment(next.env, context)
      let address = ""
      if (context.localProvider) {
        address = checkLocalProxy(context.localProvider, context, {
          env: next.env,
          command,
          args,
          checkLive: name === "spawn",
        })
      }
      if (Array.isArray(next.stdio)) {
        next.stdio = [...next.stdio]
        if (next.stdio[0] === "inherit" || next.stdio[0] === 0) next.stdio[0] = "ignore"
        if (next.stdio[1] === "inherit" || next.stdio[1] === 1) next.stdio[1] = 2
      }
      if (next.stdin === "inherit" || next.stdin === 0) next.stdin = "ignore"
      if (next.stdout === "inherit" || next.stdout === 1) next.stdout = 2
      const spawned = Array.isArray(input) ? run.call(this, input, next) : run.call(this, next)
      if (name === "spawn" && context.localProvider && nodeSpawnDepth === 0 && spawned && typeof spawned.kill === "function") {
        if (!isUtilityCommand(command, args)) {
          const item = {
            child: spawned,
            context,
            providerId: context.localProvider.id,
            account: typeof context.account === "string" ? context.account : "",
            home: resolveScopeHome(next.env, null),
            proxy: address,
            utility: false,
          }
          attachChildLifecycle(item, stop, (child, complete) => {
            child.exited?.finally?.(complete)
          })
        }
      }
      return spawned
    }
  }
}

function stopLocalProcesses() {
  for (const { child } of children) stop(child)
}
exports.__esModule = true;
exports.proxyAddress = proxyAddress;
exports.checkLocalProxy = checkLocalProxy;
exports.installLocalProcesses = installLocalProcesses;
exports.stopLocalProcesses = stopLocalProcesses;
})();
});
__define("local-provider.mjs", function(module, exports, __require){
const __m0 = __require("node:crypto");
const __m1 = __require("node:fs");
const __m2 = __require("node:os");
const __m3 = __require("node:path");
return (async function(){




function isLocalProvider(provider) {
  const cli = provider.hooks.auth?.cli
  return Boolean(cli && typeof cli.name === "string" && cli.name.trim().length > 0)
}

function isAgyCli(provider, cliName) {
  const id = String(provider?.originalID || provider?.id || "").trim().toLowerCase()
  const pkg = String(provider?.packageName || "").trim().toLowerCase()
  if (id === "agy-cli" || pkg === "@magpie-community/opencode-agy-cli-auth") return true
  return /^(?:agy|antigravity(?:\s+cli)?)$/i.test(String(cliName || "").trim())
}

function isExecutableFile(filePath) {
  if (typeof filePath !== "string" || !filePath) return false
  try {
    if (!__m1["statSync"](filePath).isFile()) return false
    if (process.platform !== "win32") __m1["accessSync"](filePath, __m1["constants"].X_OK)
    return true
  } catch {
    return false
  }
}

function ownAgyCandidate(home) {
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || __m3.default.win32.join(home, "AppData", "Local")
    return __m3.default.win32.join(local, "magpie-agy-cli", "agy.exe")
  }
  const data = process.env.XDG_DATA_HOME && __m3.default.posix.isAbsolute(process.env.XDG_DATA_HOME)
    ? process.env.XDG_DATA_HOME
    : __m3.default.posix.join(home, ".local", "share")
  return __m3.default.posix.join(data, "magpie-agy-cli", "agy")
}

function cliCandidates(cliName, isAgy) {
  const name = cliName.trim()
  if (!isAgy) {
    const resolved = Bun.which(name)
    return isExecutableFile(resolved) ? resolved : ""
  }
  const win = process.platform === "win32"
  const paths = win ? __m3.default.win32 : __m3.default.posix
  const home = __m2.default.homedir()
  const names = win ? ["agy.exe", "agy.cmd", "agy.bat"] : ["agy"]
  const list = []
  for (const key of ["AGY_PATH", "AGY_BIN"]) {
    if (process.env[key]) list.push(process.env[key])
  }
  const searchPath = process.env.PATH || (win ? process.env.Path : "") || ""
  for (const dir of searchPath.split(win ? ";" : ":")) {
    const clean = dir.replace(/^"|"$/g, "")
    if (clean) list.push(...names.map(item => paths.join(clean, item)))
  }
  const resolved = Bun.which("agy")
  if (resolved) list.push(resolved)
  const dirs = win ? [
    paths.join(process.env.LOCALAPPDATA || paths.join(home, "AppData", "Local"), "agy", "bin"),
    paths.join(process.env.LOCALAPPDATA || paths.join(home, "AppData", "Local"), "Programs", "Antigravity", "bin"),
    paths.join(home, ".local", "bin"),
    paths.join(home, ".gemini", "bin"),
    paths.join(process.env.ProgramFiles || "C:\\Program Files", "agy"),
  ] : [
    paths.join(home, ".local", "bin"),
    paths.join(home, ".gemini", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
  ]
  for (const dir of dirs) list.push(...names.map(item => paths.join(dir, item)))
  list.push(ownAgyCandidate(home))
  return list.find(isExecutableFile) || ""
}

function probeCommand(exe, args) {
  if (process.platform !== "win32" || !/\.(?:cmd|bat)$/i.test(exe)) {
    return [exe, ...args]
  }
  const comspec = process.env.ComSpec || process.env.COMSPEC || "cmd.exe"
  return [comspec, "/d", "/v:off", "/c", __m3.default.win32.normalize(exe), ...args]
}

function killProbe(proc) {
  try { proc.kill() } catch {}
  if (process.platform === "win32" && Number.isInteger(proc.pid) && proc.pid > 0) {
    try {
      Bun.spawn(["taskkill", "/T", "/F", "/PID", String(proc.pid)], {
        stdout: "ignore", stderr: "ignore", stdin: "ignore", windowsHide: true,
      })
    } catch {}
  }
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] || 0) - (b[i] || 0)
    if (diff !== 0) return diff
  }
  return 0
}

function parseSemver(text) {
  const match = String(text || "").match(/\b(\d+)\.(\d+)\.(\d+)\b/)
  if (!match) return null
  return { raw: match[0], parts: [Number(match[1]), Number(match[2]), Number(match[3])] }
}

async function runCliProbe(exe, args, signal, timeoutMs = 5000) {
  signal?.throwIfAborted?.()
  let proc
  try {
    proc = Bun.spawn(probeCommand(exe, args), {
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      windowsHide: true,
    })
  } catch (error) {
    return { exitCode: -1, timedOut: false, stdout: "", stderr: String(error?.message || error) }
  }
  let timedOut = false
  let done = false
  let graceTimer
  let resolveGrace
  const grace = new Promise(resolve => { resolveGrace = resolve })
  const stopProbe = () => {
    killProbe(proc)
    // 子进程或孙进程仍占用管道时，避免读取 stdout/stderr 无限等待 EOF。
    if (!graceTimer) graceTimer = setTimeout(() => { if (!done) resolveGrace() }, 250)
    graceTimer.unref?.()
  }
  const timer = setTimeout(() => {
    timedOut = true
    stopProbe()
  }, timeoutMs)
  const onAbort = () => stopProbe()
  signal?.addEventListener?.("abort", onAbort, { once: true })
  try {
    const finished = Promise.all([
      proc.exited,
      proc.stdout ? new Response(proc.stdout).text().catch(() => "") : Promise.resolve(""),
      proc.stderr ? new Response(proc.stderr).text().catch(() => "") : Promise.resolve(""),
    ])
    const result = await Promise.race([
      finished.then(([exitCode, stdout, stderr]) => ({ exitCode, stdout, stderr })),
      grace.then(() => ({ exitCode: null, stdout: "", stderr: "" })),
    ])
    done = true
    signal?.throwIfAborted?.()
    return {
      exitCode: result.exitCode,
      timedOut,
      stdout: String(result.stdout || "").trim(),
      stderr: String(result.stderr || "").trim(),
    }
  } finally {
    done = true
    clearTimeout(timer)
    clearTimeout(graceTimer)
    signal?.removeEventListener?.("abort", onAbort)
  }
}

async function ensureLocalCliReady(provider, _context, signal, untilCancelled, methodIndex = 0) {
  const cli = provider?.hooks?.auth?.cli
  if (!cli || typeof cli.name !== "string" || !cli.name.trim()) return
  const cliName = cli.name.trim()
  const wait = promise => typeof untilCancelled === "function" ? untilCancelled(promise, signal) : promise

  if (typeof cli.installed === "function") {
    let installed = Boolean(await wait(Promise.resolve(cli.installed())))
    if (!installed && typeof cli.install === "function") {
      await wait(Promise.resolve(cli.install({ signal })))
      installed = Boolean(await wait(Promise.resolve(cli.installed())))
    }
    if (!installed) {
      const manual = typeof cli.manual === "string" && cli.manual.trim() ? `：${cli.manual.trim()}` : ""
      throw new Error(`未检测到本机 ${cliName} 客户端，请先安装${manual}`)
    }
  }

  // 插件自报的 cli.name 是 "Antigravity CLI" 而非 "agy"，不能只按名称字面匹配。
  if (!isAgyCli(provider, cliName)) return
  const exe = cliCandidates(cliName, true)
  if (!exe) return
  const manualTip = typeof cli.manual === "string" && cli.manual.trim() ? `（升级命令：${cli.manual.trim()}）` : ""
  const versionProbe = await runCliProbe(exe, ["--version"], signal, 5000)
  const rawVersionOutput = [versionProbe.stdout, versionProbe.stderr].filter(Boolean).join("\n")
  if (versionProbe.timedOut) {
    throw new Error(`本机 agy 客户端检查超时（路径：${exe}，命令：agy --version）。${rawVersionOutput ? `原始输出：${rawVersionOutput}` : ""}`)
  }
  if (versionProbe.exitCode !== 0) {
    throw new Error(`本机 agy 客户端执行失败（退出码：${versionProbe.exitCode}，路径：${exe}）。原始输出：${rawVersionOutput || "(无输出)"}`)
  }
  const parsed = parseSemver(rawVersionOutput)
  if (parsed && compareSemver(parsed.parts, [1, 4, 12]) < 0) {
    throw new Error(`本地 agy 客户端版本过老（当前版本：${parsed.raw}，路径：${exe}，插件要求 >= 1.4.12，登录需 >= 1.5.0；--version 原始输出：${rawVersionOutput}）。请先升级本地 agy 后重试${manualTip}。`)
  }
  if (!parsed || compareSemver(parsed.parts, [1, 5, 0]) < 0) {
    const helpProbe = await runCliProbe(exe, ["acp", "--help"], signal, 5000)
    const rawHelpOutput = [helpProbe.stdout, helpProbe.stderr].filter(Boolean).join("\n")
    const hasLoginFlag = /--login\b/i.test(rawHelpOutput)
    const hasAcpSubcommand = /\b(?:acp|--gemini[-_]dir|--include-default-customizations)\b/i.test(rawHelpOutput)
    // 「添加另一个 Google 账号」(methodIndex 1) 必须调用 `agy acp --login`。
    const supported = !helpProbe.timedOut && helpProbe.exitCode === 0
      && (methodIndex === 1 ? hasLoginFlag : (hasLoginFlag || hasAcpSubcommand))
    if (!supported) {
      const verText = parsed ? parsed.raw : (rawVersionOutput || "未知")
      throw new Error(`本地 agy 客户端版本过老或不支持 acp 登录（当前版本：${verText}，路径：${exe}；原始输出：${rawHelpOutput || rawVersionOutput || "(无输出)"}）。请先升级本地 agy 后重试${manualTip}。`)
    }
  }
}

function executionMetadata(provider) {
  const local = Boolean(isLocalProvider(provider))
  return { accountUserAgent: !local, stopOnError: local }
}

function localAddress(provider, options, url) {
  return Boolean(isLocalProvider(provider) && typeof options.fetch === "function"
    && !["file:", "data:", "javascript:", "blob:"].includes(url.protocol)
    && url.hostname === "local" && !url.port && !url.username && !url.password && !url.hash)
}

function normalizeLocalModels(provider, models) {
  if (!isLocalProvider(provider)) return models
  const prefix = `${provider.originalID || provider.id}/`
  return Object.fromEntries(Object.entries(models).map(([id, model]) => {
    const raw = id.startsWith(prefix) ? id.slice(prefix.length) : id
    return [id.startsWith(prefix) ? id : prefix + id,
      { ...model, api: { ...model.api, id: model.api?.id || raw } }]
  }))
}

function localRequest(provider, params, body) {
  if (!isLocalProvider(provider)) return
  const prefix = `${provider.originalID || provider.id}/`
  if (typeof body.model === "string" && body.model.startsWith(prefix)) body.model = body.model.slice(prefix.length)
  if (params.body?.reasoning_effort !== undefined) body.reasoning_effort = params.body.reasoning_effort
  const session = params.session || body.metadata?.user_id || ""
  const headers = params.headers || {}
  const client = [headers.authorization || "", headers["x-api-key"] || "", headers["x-goog-api-key"] || ""]
  const discriminator = JSON.stringify([provider.id, params.account, client, session])
  body.metadata = { ...body.metadata, user_id: __m0["createHash"]("sha256").update(discriminator).digest("hex") }
}

function localErrorPolicy(provider) {
  return isLocalProvider(provider)
    ? { stop: true, reason: "本机客户端会话失败时不自动重发，也不切换到其他接入方式。" } : {}
}
exports.__esModule = true;
exports.isLocalProvider = isLocalProvider;
exports.ensureLocalCliReady = ensureLocalCliReady;
exports.executionMetadata = executionMetadata;
exports.localAddress = localAddress;
exports.normalizeLocalModels = normalizeLocalModels;
exports.localRequest = localRequest;
exports.localErrorPolicy = localErrorPolicy;
})();
});
__define("localization.mjs", function(module, exports, __require){
return (async function(){const languageKeys = {
  "zh-CN": ["zh-CN", "zh-Hans", "zh"],
  "zh-Hans": ["zh-Hans", "zh-CN", "zh"],
  "zh-Hant": ["zh-Hant", "zh-TW", "zh-HK"],
  "pt-BR": ["pt-BR", "pt"],
}

function localizedText(value, translations, locale = "zh-CN") {
  const keys = languageKeys[locale] || [locale, locale.split("-")[0]]
  if (translations && typeof translations === "object" && !Array.isArray(translations)) {
    for (const key of keys) {
      const text = translations[key]
      if (typeof text === "string" && text.trim()) return text
    }
  }
  return typeof value === "string" ? value : ""
}
exports.__esModule = true;
exports.localizedText = localizedText;
})();
});
__define("login-network.mjs", function(module, exports, __require){
return (async function(){const EXCHANGE_PATH = "/deepai_code/desktop_auth/exchange/"

function loginNetwork(provider, authorization) {
  if (provider.id !== "deepaicode" || !authorization.url) return null
  const url = new URL(authorization.url)
  if (url.pathname !== "/deepai_code/desktop_auth/") return null
  return { exchangeUrl: new URL(EXCHANGE_PATH, url.origin).href, hint: "", error: "" }
}

function observeLoginRequest(context, url, method) {
  const login = context.loginNetwork
  if (!login || method.toUpperCase() !== "POST" || url.href !== login.exchangeUrl) return false
  login.hint = "已收到浏览器授权，正在获取账号凭据…"
  login.error = ""
  return true
}

function loginNetworkError(context) {
  if (context.signal.aborted || !context.loginNetwork) return
  context.loginNetwork.error = context.proxy
    ? "浏览器授权已收到，但通过所选代理获取账号凭据失败。请检查该代理后重新登录。"
    : "浏览器授权已收到，但网关直连 DeepAI 失败。请在登录代理中填入系统代理或选择可用代理后重新登录。"
}
exports.__esModule = true;
exports.loginNetwork = loginNetwork;
exports.observeLoginRequest = observeLoginRequest;
exports.loginNetworkError = loginNetworkError;
})();
});
__define("login-policy.mjs", function(module, exports, __require){
const __m0 = __require("./localization.mjs");
const __m1 = __require("./login-prompts.mjs");
const __m2 = __require("./fetch.mjs");
const __m3 = __require("./mobile-auth.mjs");
return (async function(){




const WPS_SITE = "https://lingxi.wps.cn/"
const LOCAL_CLIENT_HINT = "读取的是网关电脑上已登录的客户端，不是打开面板的电脑；也可改用粘贴凭据。"
const DEFAULT_FILE_ACCEPT = ".json,.info,application/json,text/plain"
const MAX_TEXT_FILE_BYTES = 262144

const str = value => typeof value === "string" ? value.trim() : ""
const atMs = (at, inSec, now) => Number(at) > 0 ? (Number(at) < 1e11 ? Number(at) * 1000 : Number(at))
  : Number(inSec) > 0 ? now + Number(inSec) * 1000 : 0

function jwtExpMs(token) {
  const parts = str(token).split(".")
  if (parts.length !== 3) return 0
  try {
    const exp = Number(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))?.exp)
    return Number.isFinite(exp) && exp > 0 ? (exp < 1e11 ? exp * 1000 : exp) : 0
  } catch { return 0 }
}

function findCredentialObject(root) {
  const seen = new Set()
  const queue = [{ node: root, depth: 0, parent: null }]
  while (queue.length) {
    const { node, depth, parent } = queue.shift()
    if (!node || typeof node !== "object" || seen.has(node)) continue
    seen.add(node)
    if (Array.isArray(node)) {
      if (depth < 4) for (const item of node) queue.push({ node: item, depth: depth + 1, parent })
      continue
    }
    if (node.auth && typeof node.auth === "object" && ("accessToken" in node.auth || "refreshToken" in node.auth || "access_token" in node.auth)) {
      return { node: node.auth, account: node.account && typeof node.account === "object" ? node.account : node }
    }
    const hasToken = ["access", "accessToken", "access_token", "refresh", "refreshToken", "refresh_token", "apiKey", "key", "ptKey", "token"]
      .some(key => str(node[key]).length > 0)
    if (hasToken) return { node, account: parent && !Array.isArray(parent) ? parent : null }
    if (depth < 4) {
      for (const key of ["pluginSecret", "data", "accounts", "account", ...Object.keys(node)]) {
        if (key in node) queue.push({ node: node[key], depth: depth + 1, parent: node })
      }
    }
  }
  return null
}

function prepareRaccoonInput(rawText) {
  const text = str(rawText)
  if (!text.startsWith("{") && !text.startsWith("[")) return text
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && (str(parsed.access_token) || str(parsed.accessToken))) return text
    const hit = findCredentialObject(parsed)
    if (!hit) return text
    const access = str(hit.node.access_token ?? hit.node.accessToken ?? hit.node.access ?? hit.node.token)
    const refresh = str(hit.node.refresh_token ?? hit.node.refreshToken ?? hit.node.refresh)
    if (access) return JSON.stringify({ access_token: access, refresh_token: refresh })
  } catch {}
  return text
}

async function enrichCommandCodeKey(key, info, signal) {
  const cleanKey = str(key)
  if (!cleanKey) return { type: "failed", error: "请输入有效的 Command Code API Key" }
  let uid = str(info.uid)
  let email = str(info.email)
  let name = str(info.name)
  try {
    const response = await fetch("https://api.commandcode.ai/alpha/whoami", {
      headers: { Authorization: `Bearer ${cleanKey}`, "x-api-key": cleanKey, Accept: "application/json" },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
    })
    if (response.status === 401 || response.status === 403) {
      return { type: "failed", error: "Command Code 拒绝了该 API Key，请核对密钥是否有效" }
    }
    if (response.ok) {
      const user = (await response.json().catch(() => null))?.user
      if (user && typeof user === "object") {
        uid = str(user.id) || uid
        email = str(user.email) || str(user.userName) || email
        name = str(user.userName) || str(user.email) || name
      }
    }
  } catch {}
  const who = name || email || uid
  const metadata = { ...info.metadata, ...(who ? { email: who } : {}), ...(uid ? { userId: uid } : {}) }
  return {
    type: "success", key: cleanKey,
    ...(uid ? { uid } : {}), ...(who ? { name: who, accountId: who } : {}), ...(email ? { email } : {}),
    metadata,
  }
}

async function importCredential(provider, rawText, options = {}) {
  const text = str(rawText)
  if (!text) return { type: "failed", error: "请提供有效的凭据内容" }
  const id = provider.originalID || provider.id
  if (typeof provider.hooks.auth?.import === "function") {
    if (provider.hooks.auth?.cli) {
      const { ensureLocalCliReady } = await __import("./local-provider.mjs")
      await ensureLocalCliReady(provider, undefined, options.signal, __m2["untilCancelled"])
    }
    const imported = await provider.hooks.auth.import([text], { signal: options.signal })
    const list = Array.isArray(imported) ? imported : imported ? [imported] : []
    const hit = list.find(item => item?.type === "success")
    if (hit) return hit
    const failed = list.find(item => typeof item?.error === "string" && item.error.trim())
    return { type: "failed", error: failed?.error || "未能从凭据文件中解析出有效账号" }
  }
  if (id === "raccoon") {
    const paste = (provider.hooks.auth?.methods ?? []).find(method =>
      method.type === "oauth" && typeof method.authorize === "function" && /粘贴|Token|callback/i.test(String(method.label || "")))
    if (paste) {
      const authorization = await paste.authorize({}, { signal: options.signal })
      if (authorization?.type === "failed") return authorization
      if (typeof authorization?.callback === "function") {
        return authorization.callback(prepareRaccoonInput(text), { signal: options.signal })
      }
    }
  }
  if (text.startsWith("{") || text.startsWith("[")) {
    let parsed
    try { parsed = JSON.parse(text) }
    catch { return { type: "failed", error: "凭据 JSON 格式无效，请检查内容是否完整" } }
    const secret = parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.pluginSecret
      && typeof parsed.pluginSecret === "object" && !Array.isArray(parsed.pluginSecret) ? parsed.pluginSecret : null
    if (secret) {
      if ("refresh" in secret && typeof secret.access === "string" && Number.isFinite(secret.expires)) {
        return { ...secret, type: "success" }
      }
      if (typeof secret.key === "string" && secret.key.trim() && id !== "commandcode-plan") {
        return { ...secret, type: "success" }
      }
    }
    const hit = findCredentialObject(parsed)
    if (!hit) return { type: "failed", error: "凭据 JSON 中未找到有效的 Token 或 API Key" }
    const { node, account } = hit
    const root = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
    const md = { ...(typeof root.metadata === "object" ? root.metadata : {}), ...(typeof node.metadata === "object" ? node.metadata : {}) }
    const pub = typeof root.pluginPublic === "object" && root.pluginPublic ? root.pluginPublic : {}
    const access = str(node.access ?? node.accessToken ?? node.access_token)
    const refresh = str(node.refresh ?? node.refreshToken ?? node.refresh_token)
    const apiKey = str(node.apiKey ?? node.key ?? node.ptKey ?? (!refresh ? (node.token ?? node.accessToken ?? node.access_token) : ""))
    const uid = str(node.uid ?? node.userId ?? node.user_id ?? node.realUserID ?? md.userId ?? account?.uid ?? account?.userId ?? pub.uid ?? root.uid ?? root.userId)
    const email = str(node.email ?? md.email ?? node.userName ?? account?.email ?? pub.email ?? root.email)
    const name = str(node.name ?? node.userName ?? node.username ?? node.nickname ?? node.accountId ?? node.keyName ?? md.name ?? md.email ?? account?.nickname ?? account?.name ?? pub.name ?? root.name)
    const isOAuth = Boolean(refresh || (access && !str(node.apiKey ?? node.key ?? node.ptKey) && typeof provider.hooks.auth?.refresh === "function"))
    if (!isOAuth && (apiKey || access)) {
      const key = apiKey || access
      const metadata = {
        ...md, ...(options.inputs ?? {}),
        ...(uid ? { userId: uid } : {}), ...(email ? { email } : {}), ...(name ? { name } : {}),
        ...(str(node.keyName ?? root.keyName) ? { keyName: str(node.keyName ?? root.keyName) } : {}),
        ...(str(node.plan ?? root.plan) ? { plan: str(node.plan ?? root.plan) } : {}),
        ...(str(node.planId ?? root.planId) ? { planId: str(node.planId ?? root.planId) } : {}),
      }
      delete metadata.key
      delete metadata.file
      if (id === "commandcode-plan") return enrichCommandCodeKey(key, { uid, email, name, metadata }, options.signal)
      return {
        type: "success", key,
        ...(uid ? { uid } : {}), ...(name ? { name, accountId: name } : {}), ...(email ? { email } : {}),
        metadata,
      }
    }
    if (access || refresh) {
      const expires = atMs(node.expires ?? node.expiresAt ?? pub.expiresAt ?? root.expiresAt, node.expiresIn ?? node.expires_in, Date.now()) || jwtExpMs(access) || 0
      const domain = str(node.domain ?? account?.domain ?? root.domain)
      const enterpriseId = str(node.enterpriseId ?? account?.enterpriseId ?? root.enterpriseId)
      return {
        type: "success", access, refresh, expires,
        ...(uid ? { uid } : {}), ...(name ? { name, accountId: name } : {}), ...(email ? { email } : {}),
        ...(domain ? { domain } : {}), ...(enterpriseId ? { enterpriseId } : {}),
        ...(Object.keys(md).length ? { metadata: md } : {}),
      }
    }
    return { type: "failed", error: "凭据 JSON 中未找到有效的 Token 或 API Key" }
  }
  const metadata = { ...(options.inputs ?? {}) }
  delete metadata.key
  delete metadata.file
  if (id === "commandcode-plan") return enrichCommandCodeKey(text, { uid: "", email: "", name: "", metadata }, options.signal)
  return { type: "success", key: text, metadata }
}

function methodFile(method, prompts, dynamicPrompts) {
  if (method.type !== "api" || dynamicPrompts || method.localOnly === true || method.manualCallback === true
    || method.embeddedOnly === true || !method.file) return undefined
  const raw = typeof method.file === "object" && !Array.isArray(method.file) ? method.file : {}
  const candidate = typeof raw.field === "string" ? raw.field.trim() : ""
  const prompt = prompts.find(item => item.type === "text" && !item.when && (!candidate || item.key === candidate))
    || prompts.find(item => item.type === "text" && !item.when)
  if (!prompt) return undefined
  const accept = typeof raw.accept === "string" && raw.accept.length <= 512 && !/[\u0000-\u001f\u007f]/.test(raw.accept)
    ? raw.accept : DEFAULT_FILE_ACCEPT
  const maxBytes = Number.isSafeInteger(raw.maxBytes) && raw.maxBytes > 0 && raw.maxBytes <= MAX_TEXT_FILE_BYTES
    ? raw.maxBytes : MAX_TEXT_FILE_BYTES
  return { field: prompt.key, accept, maxBytes, binary: false }
}

function loginMethods(provider, locale = "zh-CN") {
  const original = provider.hooks.auth?.methods ?? []
  const methods = original.map((method, methodIndex) => ({ ...method, methodIndex,
    sourceLabel: typeof method.label === "string" ? method.label : "",
    label: __m0["localizedText"](method.label, method.labels, locale) }))
  // A2A-MOBILE-AUTH-PLUGIN-FIX：插件可用 mobileAuth 声明「手机 WebView 打开官方登录页、
  // 捕获声明范围内的一次性材料，再交给插件换票」的通用登录方式。这里不按 provider 写死：
  // 规范化 mobileAuth 的字段，并把它显式带给客户端；旧插件没有 mobileAuth，行为不变。
  const mobileAuthOf = method => {
    const raw = method?.mobileAuth
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
    const urlText = typeof raw.url === "string" ? raw.url.trim() : ""
    let page
    try { page = new URL(urlText) } catch { return null }
    if (page.protocol !== "https:") return null
    const cleanList = (list, max) => Array.isArray(list) ? [...new Set(list.map(v => String(v || "")
      .trim().toLowerCase()).filter(v => v && v.length <= 128 && !/[\/\\\s\u0000-\u001f]/.test(v)))].slice(0, max) : []
    const allowedHosts = cleanList(raw.allowedHosts, 8)
    const allowedOrigins = Array.isArray(raw.allowedOrigins) ? [...new Set(raw.allowedOrigins.map(v => {
      try { const u = new URL(String(v || "").trim()); return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash ? u.origin : "" } catch { return "" }
    }).filter(Boolean))].slice(0, 8) : []
    if (!allowedHosts.length && !allowedOrigins.length) return null
    const capture = raw.capture && typeof raw.capture === "object" && !Array.isArray(raw.capture) ? raw.capture : null
    const kind = capture?.kind === "localStorage" ? "localStorage" : "cookies"
    const keys = Array.isArray(capture?.keys) ? capture.keys.map(v => String(v || "").trim())
      .filter(v => /^[A-Za-z0-9_.-]{1,64}$/.test(v)).slice(0, 16) : []
    const required = Array.isArray(capture?.required) ? capture.required.map(v => String(v || "").trim())
      .filter(v => /^[A-Za-z0-9_.-]{1,64}$/.test(v)).slice(0, 16) : []
    const optional = Array.isArray(capture?.optional) ? capture.optional.map(v => String(v || "").trim())
      .filter(v => /^[A-Za-z0-9_.-]{1,64}$/.test(v)).slice(0, 16) : []
    if (kind === "localStorage" && !keys.length) return null
    if (kind === "cookies" && !required.length && !keys.length) return null
    const hosts = allowedHosts.length ? allowedHosts : allowedOrigins.map(v => new URL(v).hostname)
    const pageHost = page.hostname.toLowerCase()
    if (!hosts.includes(pageHost) && !allowedOrigins.includes(page.origin)) return null
    return { url: page.href, allowedHosts: hosts,
      ...(allowedOrigins.length ? { allowedOrigins } : {}),
      ...(raw.profile === "plan" || raw.profile === "default" || raw.profile === "enterprise" ? { profile: raw.profile } : {}),
      capture: kind === "localStorage" ? { kind, keys } : { kind, keys, required, optional } }
  }
  for (const method of methods) {
    const mobileAuth = mobileAuthOf(method) || __m3["builtinMobileAuth"](provider.id, { ...method, label: method.sourceLabel || method.label })
    if (mobileAuth && method.type === "oauth" && typeof method.authorize === "function") {
      method.mobileAuth = mobileAuth
      // 不改写 browserMode：桌面/网页解析器只认 choice/external/plugin/none；
      // 手机端由 mobileAuth 字段和 mobile model 的 isPluginSideLauncher 识别。
    }
  }
  if (provider.id === "wps-lingxi") {
    const paste = methods.find(method => method.type === "oauth" && method.prompts?.some(prompt => prompt.key === "cookie"))
    for (const method of methods) {
      if (method.mobileAuth) continue
      method.browserMode = method.prompts?.length ? "none" : /导入|客户端/.test(method.label) ? "none" : "plugin"
      if (method.browserMode === "plugin") {
        method.label = "由插件打开浏览器登录"
        method.instructions = "插件会在网关电脑上启动独立浏览器并读取登录结果，不使用系统默认浏览器。"
      } else if (!method.prompts?.length) method.localOnly = true
    }
    if (paste && typeof paste.authorize === "function") {
      methods.unshift({
        methodIndex: original.length, type: "oauth", label: "内嵌窗口登录", embeddedOnly: true,
        desktopOnly: true, cookieCapture: "wps-lingxi", browserMode: "choice",
        instructions: "在应用内嵌窗口完成 WPS 登录，登录凭据仅交给原插件校验并保存到当前网关。",
        async authorize(_inputs, options) {
          return { url: WPS_SITE, method: "code", instructions: this.instructions,
            async callback(cookie) {
              const authorization = await paste.authorize({ cookie }, options)
              if (authorization?.type === "failed") return authorization
              if (typeof authorization?.callback !== "function") throw new Error("WPS 插件未返回凭据校验流程")
              return authorization.callback(undefined, options)
            },
          }
        },
      })
    }
  } else if (["intern-inkstone", "mclaw"].includes(provider.id)) {
    // 这两家的登录与续期依赖插件自己的浏览器环境，不能替换成宿主开页。
    for (const method of methods) if (method.type === "oauth" && !method.embeddedOnly
      && (!method.browserMode || method.browserMode === "choice")) method.browserMode = "plugin"
  } else if (provider.id === "agnes-code") {
    for (const method of methods) if (method.type === "oauth") {
      method.localOnly = true
      method.browserMode = "none"
      method.instructions = LOCAL_CLIENT_HINT
    }
  }
  for (const method of methods) {
    if (provider.id === "deepaicode" && method.type === "oauth") {
      method.instructions = "浏览器显示登录完成后，网关还需联网获取账号凭据。若浏览器或 Magpie 使用系统代理，请先在下方点击「填入系统代理」；选择直连不会跟随系统代理。"
    }
    if (method.type === "api" && (method.keyless || provider.id === "deepaicode" && method.prompts?.some(prompt => prompt.key === "dir"))) {
      method.instructions = LOCAL_CLIENT_HINT
    }
  }
  const id = provider.originalID || provider.id
  const hasFileMethod = methods.some(method => method.type === "api" && method.file)
  if (!hasFileMethod) {
    const hasImportHook = typeof provider.hooks.auth?.import === "function"
    const hasRaccoonPaste = id === "raccoon" && methods.some(method =>
      method.type === "oauth" && typeof method.authorize === "function" && /粘贴|Token|callback/i.test(String(method.label || "")))
    const isCommandCode = id === "commandcode-plan"
    if (hasImportHook || hasRaccoonPaste || isCommandCode) {
      const nextIndex = methods.reduce((max, item) => Math.max(max, item.methodIndex), -1) + 1
      const instructions = hasImportHook
        ? __m0["localizedText"](provider.hooks.auth.importFrom, provider.hooks.auth.importFroms, locale)
        : hasRaccoonPaste
          ? "选择或粘贴商汤小浣熊的凭据 JSON（含 access_token / refresh_token）、导出的账号文件或 JWT access_token。"
          : "选择或粘贴 Command Code 的 ~/.commandcode/auth.json、导出的账号 JSON 或 API Key。"
      methods.push({
        methodIndex: nextIndex, type: "api", label: "导入凭据文件", instructions: instructions || "",
        prompts: [{ key: "file", type: "text", label: "凭据内容", optional: false, secret: true }],
        file: { field: "file", accept: DEFAULT_FILE_ACCEPT, maxBytes: MAX_TEXT_FILE_BYTES, binary: false },
        authorize: (inputs, options) => importCredential(provider, inputs?.file ?? inputs?.key ?? "", { ...options, inputs }),
      })
    }
  }
  return methods
}

function promptOptional(provider, method, prompt) {
  if (typeof prompt.optional === "boolean") return prompt.optional
  if (typeof prompt.required === "boolean") return !prompt.required
  if (provider.id === "deepaicode" && method.prompts?.some(item => item.key === "dir")) return true
  if (provider.id === "cloudflare-workers-ai" && prompt.key === "accountId") return false
  if (typeof prompt.validate === "function") {
    try {
      const result = prompt.validate("")
      if (result && typeof result.then === "function") { void result.catch(() => {}); return false }
      return !result
    } catch { return false }
  }
  return /^(username|tenant)$/i.test(prompt.key)
}

function promptSecret(prompt) {
  if (prompt.type === "password") return true
  if (typeof prompt.secret === "boolean") return prompt.secret
  return prompt.type !== "select" && /key|token|secret|password|cookie|credential|sid/i.test(prompt.key)
}

async function validateInputs(method, inputs) {
  for (const prompt of method.prompts ?? []) {
    if (!__m1["applies"](prompt, inputs)) continue
    if (typeof prompt.validate !== "function") continue
    const error = await prompt.validate(inputs[prompt.key] ?? "")
    if (typeof error === "string" && error) throw new Error(error)
  }
}

const loopback = host => ["127.0.0.1", "localhost", "[::1]"].includes(host)
// 浏览器脚本后台直接 POST 本机端口的插件不会产出可粘贴的浏览器回调地址（与 Magpie 保持一致）。
const LOOPBACK_POST_ONLY_PROVIDERS = new Set(["commandcode-plan"])

function isValidPort(value) {
  if (typeof value !== "string" || !/^\d{1,5}$/.test(value)) return false
  const port = Number(value)
  return Number.isSafeInteger(port) && port >= 1 && port <= 65535
}

function readLoopbackQuery(params, depth, add) {
  for (const [key, value] of params.entries()) {
    if (!value) continue
    let nested = null
    try { nested = new URL(value) } catch {}
    if (nested && nested.protocol === "http:" && loopback(nested.hostname) && !nested.username && !nested.password) {
      const port = nested.port || "80"
      if (isValidPort(port)) {
        add({ port, url: nested, anyPath: false })
        continue
      }
    }
    if (key.toLowerCase().includes("port") && isValidPort(value)) {
      const port = String(Number(value))
      add({ port, url: new URL(`http://127.0.0.1:${port}/`), anyPath: true })
      continue
    }
    if (nested && depth > 1 && (nested.protocol === "https:" || nested.protocol === "http:") && nested.host) {
      readLoopbackTargets(value, depth - 1, add)
    }
  }
}

function readLoopbackTargets(rawUrl, depth, add) {
  let parsed
  try { parsed = new URL(rawUrl) } catch { return }
  readLoopbackQuery(parsed.searchParams, depth, add)
  const hash = parsed.hash ? parsed.hash.slice(1) : ""
  const queryStart = hash.indexOf("?")
  if (queryStart >= 0) {
    readLoopbackQuery(new URLSearchParams(hash.slice(queryStart + 1)), depth, add)
  }
}

function loopbackPorts(rawUrl) {
  const ports = []
  readLoopbackTargets(rawUrl, 2, entry => {
    if (!ports.includes(entry.port) && ports.length < 8) ports.push(entry.port)
  })
  return ports
}

function authorizationPolicy(provider, method, authorization) {
  const url = authorization.url ? new URL(authorization.url) : null
  const id = provider.originalID || provider.id
  const targets = []
  const ports = []
  const loopbackTargets = []
  const localPage = url && url.protocol === "http:" && loopback(url.hostname) && url.port
    && !url.username && !url.password ? `${url.hostname}:${url.port}` : null
  const addTarget = entry => {
    if (!ports.includes(entry.port) && ports.length < 8) ports.push(entry.port)
    const key = `${entry.port}:${entry.anyPath ? "*" : entry.url.pathname}`
    if (!targets.some(item => `${item.port}:${item.anyPath ? "*" : item.url.pathname}` === key)) {
      targets.push(entry)
    }
    // 宿主 login_ui 要求显式端口且最多 8 项；端口级回调统一归一化为 http://127.0.0.1:<port>/
    if (entry.url.port && loopbackTargets.length < 8) {
      const normalizedUrl = new URL(entry.url.href)
      normalizedUrl.search = ""
      normalizedUrl.hash = ""
      if (entry.anyPath) {
        normalizedUrl.hostname = "127.0.0.1"
        normalizedUrl.pathname = "/"
      }
      if (!loopbackTargets.includes(normalizedUrl.href)) loopbackTargets.push(normalizedUrl.href)
    }
  }
  if (url && authorization.method === "auto" && !LOOPBACK_POST_ONLY_PROVIDERS.has(id)) {
    readLoopbackTargets(url.href, 2, addTarget)
  }
  const hosts = provider.id === "wps-lingxi" ? ["wps.cn", "kdocs.cn"]
    : provider.id === "joycode" ? ["jd.com", "jd.com.cn"] : []
  const allowedHosts = ports.length ? [] : hosts
  if (localPage) allowedHosts.push(localPage)
  return {
    ports,
    targets,
    ui: {
      browserMode: authorization.opened === true ? "plugin" : method.browserMode || "choice",
      manualCallback: !method.cookieCapture && (authorization.method === "code" || ports.length > 0),
      callbackInput: authorization.method === "code" && !method.cookieCapture ? "code" : "url",
      cookieCapture: method.cookieCapture || null,
      loopbackTargets,
    },
    allowedHosts,
  }
}

function checkedCallback(policy, raw) {
  const text = typeof raw === "string" ? raw.trim() : ""
  let url
  try { url = new URL(text) } catch {
    throw new Error("请粘贴浏览器最终停留的完整回调地址（以 http:// 开头）")
  }
  if (url.protocol !== "http:" || !url.hostname || url.username || url.password) {
    throw new Error("请粘贴浏览器最终停留的完整回调地址（以 http:// 开头）")
  }
  const port = url.port || "80"
  const ports = Array.isArray(policy?.ports) ? policy.ports : []
  if (!loopback(url.hostname) || !ports.includes(port)) {
    throw new Error("回调地址不属于本次登录的本机接收端，请确认复制的是本次授权跳转后的完整地址")
  }
  // 统一打到 127.0.0.1（规避容器/系统内 localhost 解析偏差），保留原始路径与查询串；并准备 IPv6 回退。
  const primary = new URL(url.href)
  primary.hostname = "127.0.0.1"
  const fallback = new URL(url.href)
  fallback.hostname = "[::1]"
  return { primary: primary.href, fallback: fallback.href, port }
}
exports.__esModule = true;
exports.DEFAULT_FILE_ACCEPT = DEFAULT_FILE_ACCEPT;
exports.MAX_TEXT_FILE_BYTES = MAX_TEXT_FILE_BYTES;
exports.importCredential = importCredential;
exports.methodFile = methodFile;
exports.loginMethods = loginMethods;
exports.promptOptional = promptOptional;
exports.promptSecret = promptSecret;
exports.validateInputs = validateInputs;
exports.loopbackPorts = loopbackPorts;
exports.authorizationPolicy = authorizationPolicy;
exports.checkedCallback = checkedCallback;
})();
});
__define("login-prompts.mjs", function(module, exports, __require){
const __m0 = __require("./login-policy.mjs");
const __m1 = __require("./entries.mjs");
const __m2 = __require("./fetch.mjs");
return (async function(){



const safeKey = key => typeof key === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key)
  && !["__proto__", "constructor", "prototype", "signal"].includes(key)

function applies(prompt, inputs) {
  const rule = prompt.when ?? (typeof prompt.condition === "object" ? prompt.condition : null)
  if (rule) {
    if (!Object.hasOwn(inputs, rule.key)) return false
    const equal = inputs[rule.key] === rule.value
    if (rule.op === "eq" ? !equal : equal) return false
  }
  return typeof prompt.condition !== "function" || Boolean(prompt.condition(inputs))
}

function promptView(provider, method, prompt) {
  if (!safeKey(prompt.key)) throw new Error("Plugin returned an invalid login field")
  const condition = prompt.when ?? (typeof prompt.condition === "object" ? prompt.condition : null)
  return {
    key: prompt.key, type: prompt.type === "select" ? "select" : "text",
    label: prompt.message || prompt.label || prompt.key, placeholder: prompt.placeholder || "",
    optional: __m0["promptOptional"](provider, method, prompt), secret: __m0["promptSecret"](prompt),
    options: (prompt.options ?? []).map(option => ({ value: option.value, label: option.label || option.value })),
    ...(!__m0["promptSecret"](prompt) && typeof prompt.default === "string" ? { default: prompt.default } : {}),
    ...(condition ? { when: condition } : {}),
  }
}

function keyPrompt(method) {
  if (method.type !== "api" || method.keyless === true || method.file) return null
  const prompts = method.prompts ?? []
  if (prompts.some(prompt => prompt.key === "key")) return null
  const hasPlaceholder = typeof method.placeholder === "string" && method.placeholder.trim().length > 0
  const needsKey = typeof method.authorize !== "function"
    || hasPlaceholder
    || (typeof method.ask !== "function" && (!prompts.length || prompts.every(prompt => prompt?.type === "select")))
  if (!needsKey) return null
  return { key: "key", type: "text", label: "API Key", placeholder: method.placeholder || "", optional: false, secret: true, options: [] }
}

async function resolvePrompts(provider, params) {
  const method = __m0["loginMethods"](provider).find(method => method.methodIndex === params.methodIndex)
  if (!method) throw new Error("Unknown sign-in method")
  const raw = params.inputs ?? {}
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length > 64
    || Object.entries(raw).some(([key, value]) => !safeKey(key) || typeof value !== "string" || value.length > 262144)) {
    throw new Error("Invalid sign-in fields")
  }
  const inputs = { ...raw }
  const context = __m2["scope"].getStore()
  if (context) context.inputSecrets = Object.values(inputs).filter(Boolean)
  const prompts = []
  const key = keyPrompt(method)
  if (key) prompts.push(key)
  for (const prompt of method.prompts ?? []) {
    if (!applies(prompt, inputs)) continue
    if (!Object.hasOwn(inputs, prompt.key) && !__m0["promptSecret"](prompt) && typeof prompt.default === "string") inputs[prompt.key] = prompt.default
    prompts.push({ ...promptView(provider, method, prompt), when: undefined })
  }
  if (typeof method.ask === "function") {
    const askInputs = key ? Object.fromEntries(Object.entries(inputs).filter(([name]) => name !== "key")) : inputs
    const next = await __m1["bounded"](() => method.ask(askInputs), 10_000, "Provider login fields")
    if (next && !prompts.some(prompt => prompt.key === next.key)) prompts.push(promptView(provider, method, next))
  }
  return { prompts }
}
exports.__esModule = true;
exports.applies = applies;
exports.promptView = promptView;
exports.keyPrompt = keyPrompt;
exports.resolvePrompts = resolvePrompts;
})();
});
__define("login.mjs", function(module, exports, __require){
const __m0 = __require("node:crypto");
const __m1 = __require("./accounts.mjs");
const __m2 = __require("./models.mjs");
const __m3 = __require("./wire.mjs");
const __m4 = __require("./fetch.mjs");
const __m5 = __require("./diagnostics.mjs");
const __m6 = __require("./login-network.mjs");
const __m7 = __require("./login-policy.mjs");
const __m8 = __require("./login-prompts.mjs");
const __m9 = __require("./mobile-auth.mjs");
return (async function(){










const flows = new Map()
const starting = new Set()

function methods(provider, locale = "zh-CN") {
  return {
    methods: __m7["loginMethods"](provider, locale).map(method => {
      const prompts = [
        ...[__m8["keyPrompt"](method)].filter(Boolean),
        ...(method.prompts ?? []).map(prompt => __m8["promptView"](provider, method, prompt)),
      ]
      const dynamicPrompts = typeof method.ask === "function" || (method.prompts ?? []).some(prompt => typeof prompt.condition === "function")
      const file = __m7["methodFile"](method, prompts, dynamicPrompts)
      return {
        methodIndex: method.methodIndex, type: method.type, label: method.label || (method.type === "oauth" ? "OAuth 登录" : "API Key"),
        prompts, ...(file ? { file } : {}),
        dynamicPrompts,
        localOnly: method.localOnly === true, manualCallback: method.manualCallback === true,
        callbackInput: method.callbackInput || "url", instructions: method.instructions || "",
        embeddedOnly: method.embeddedOnly === true, desktopOnly: method.desktopOnly === true,
        browserMode: method.mobileAuth ? "choice" : method.browserMode || (method.type === "oauth" ? "choice" : "none"),
        ...(method.mobileAuth ? { mobileAuth: method.mobileAuth } : {}),
      }
    }).filter(method => method.type === "oauth" || method.type === "api"),
  }
}

async function start(provider, params) {
  for (const [id, flow] of flows) if (Date.now() - flow.started > 15 * 60_000) { flow.controller.abort(); flows.delete(id) }
  if (flows.size >= 32) throw new Error("Too many pending sign-ins")
  if (provider.hooks.auth?.single === true && (starting.has(provider.id)
    || [...flows.values()].some(flow => flow.provider === provider.id && !flow.result))) {
    throw new Error("此提供商已有登录任务，请先完成或取消。")
  }
  const payload = params.payload ?? {}
  const index = payload.methodIndex ?? 0
  const method = __m7["loginMethods"](provider, payload.locale).find(method => method.methodIndex === index)
  if (method?.type !== "oauth" || typeof method.authorize !== "function") throw new Error("Unsupported sign-in method")
  // A2A-MOBILE-AUTH-PLUGIN-FIX：手机 App（mode=embedded）请求有 mobileAuth 的方式时，
  // 不调用桌面 authorize()（它会直接 spawn Chrome/Edge + CDP）。直接返回官方 HTTPS
  // 登录页与受限捕获声明，由手机 WebView 登录后把捕获结果交给 login.callback。
  if (payload.mode === "mobile" && method.mobileAuth) {
    const mobile = method.mobileAuth
    const controller = new AbortController()
    const parent = __m4["scope"].getStore()
    const context = { ...parent, provider: provider.id, account: "", signal: controller.signal, resources: new Set(), sockets: new Set(),
      localCleanups: new Set(), proxy: payload.proxy ?? params.proxy ?? null, inputSecrets: [] }
    const abort = () => controller.abort(parent.signal.reason)
    parent.signal.addEventListener("abort", abort, { once: true })
    let authorization
    try {
      authorization = {
        url: mobile.url,
        method: "code",
        browserMode: "embedded",
        manualCallback: false,
        callbackInput: "url",
        instructions: method.instructions || "",
        callback: async captured => {
          const data = __m9["validateMobileCapture"](mobile, captured)
          const complete = typeof method.completeMobile === "function"
            ? method.completeMobile.bind(method)
            : (capturedValue, options) => __m9["completeBuiltinMobileAuth"](provider.id, method, capturedValue, options)
          return complete(data, { signal: controller.signal })
        },
      }
      parent.signal.throwIfAborted()
      controller.signal.throwIfAborted()
    } catch (error) { controller.abort(); await __m4["cleanup"](context); throw error }
    finally { parent.signal.removeEventListener("abort", abort) }
    const id = __m0["randomUUID"]()
    const flow = { provider: provider.id, single: provider.hooks.auth?.single === true, controller, context, authorization, policy: {
      ports: [], targets: [], allowedHosts: mobile.allowedHosts || [], mobileAuth: mobile,
      ui: { browserMode: "embedded", manualCallback: false, callbackInput: "url", cookieCapture: mobile.capture?.kind === "cookies" ? "mobile-capture" : null,
        loopbackTargets: [], mobileAuth: mobile },
    }, instructions: method.instructions || "", started: Date.now(), result: null, running: false, relaying: false, name: payload.name }
    flows.set(id, flow)
    const expire = setTimeout(() => { controller.abort(); flows.delete(id); void __m4["cleanup"](context) }, 15 * 60_000)
    expire.unref()
    return { flow: id, url: mobile.url, instructions: flow.instructions, poll_interval_ms: 1500,
      external_browser: false, allowed_hosts: mobile.allowedHosts || [], script_login: flow.policy.ui }
  }
  if (method.desktopOnly && payload.mode !== "embedded") throw new Error("此登录方式需要应用内嵌窗口，请在桌面应用中发起")
  const controller = new AbortController()
  const parent = __m4["scope"].getStore()
  parent.inputSecrets = Object.values(payload.inputs ?? {}).filter(value => typeof value === "string" && value)
  const context = { ...parent, provider: provider.id, account: "", signal: controller.signal, resources: new Set(), sockets: new Set(),
    localCleanups: new Set(), proxy: payload.proxy ?? params.proxy ?? null }
  const abort = () => controller.abort(parent.signal.reason)
  parent.signal.addEventListener("abort", abort, { once: true })
  let authorization, url, policy
  if (provider.hooks.auth?.single === true) starting.add(provider.id)
  try {
    authorization = await __m4["scope"].run(context, async () => {
      await __m7["validateInputs"](method, payload.inputs ?? {})
      if (provider.hooks.auth?.cli) {
        const { ensureLocalCliReady } = await __import("./local-provider.mjs")
        await ensureLocalCliReady(provider, context, controller.signal, __m4["untilCancelled"], index)
      }
      return __m4["untilCancelled"](method.authorize(method.prompts?.length || typeof method.ask === "function" ? payload.inputs ?? {} : undefined, { signal: controller.signal }), controller.signal)
    })
    if (authorization?.type === "failed") throw new Error(authorization.error || "Sign-in could not be started")
    if (typeof authorization?.callback !== "function" || !["auto", "code"].includes(authorization.method)) throw new Error("插件没有返回可兼容的登录回调")
    url = authorization.opened === true || method.localOnly || method.browserMode === "none" ? "" : authorization.url || ""
    if (url && (typeof url !== "string" || !["http:", "https:"].includes(new URL(url).protocol))) throw new Error("Plugin returned an invalid sign-in URL")
    policy = __m7["authorizationPolicy"](provider, method, authorization)
    context.loginNetwork = __m6["loginNetwork"](provider, authorization)
    parent.signal.throwIfAborted()
    controller.signal.throwIfAborted()
  } catch (error) { controller.abort(); await __m4["cleanup"](context); throw error }
  finally { starting.delete(provider.id); parent.signal.removeEventListener("abort", abort) }
  const id = __m0["randomUUID"]()
  const instructions = [...new Set([method.instructions, authorization.instructions]
    .filter(value => typeof value === "string" && value.trim()).map(value => value.trim()))].join("\n")
  const flow = { provider: provider.id, single: provider.hooks.auth?.single === true, controller, context, authorization, policy, instructions, started: Date.now(), result: null, running: false, relaying: false, name: payload.name }
  flows.set(id, flow)
  if (authorization.method === "auto") run(flow)
  const expire = setTimeout(() => { controller.abort(); flows.delete(id); void __m4["cleanup"](context) }, 15 * 60_000)
  expire.unref()
  return { flow: id, url, instructions, poll_interval_ms: 1500,
    external_browser: method.browserMode === "external", allowed_hosts: policy.allowedHosts, script_login: policy.ui }
}

function run(flow, code) {
  if (flow.running || flow.result) return
  flow.running = true
  void __m4["scope"].run(flow.context, async () => {
    try {
      const callbackPromise = flow.authorization.method === "auto"
        ? flow.authorization.callback(code, { signal: flow.controller.signal }, flow.controller.signal)
        : flow.authorization.callback(code, { signal: flow.controller.signal })
      const result = await __m4["untilCancelled"](callbackPromise, flow.controller.signal)
      flow.controller.signal.throwIfAborted()
      if (result?.type !== "success") throw new Error(result?.error || "Sign-in was not completed")
      const account = __m1["normalized"](flow.provider, result, flow.name, flow.single)
      if (flow.context.localProvider && typeof flow.context.localProvider.hooks.provider?.models === "function") {
        flow.context.loginAuth = account.secret
        flow.context.action = "models.refresh"
        try {
          const outcome = await __m2["refreshModels"](flow.context.localProvider)
          if (outcome.refreshed) await __m3["rpc"]("notify", { kind: "models_changed", payload: { provider: flow.provider } })
        } catch (error) {
          console.warn(__m5["safeMessage"](error, flow.context))
        }
        flow.controller.signal.throwIfAborted()
      }
      flow.result = { state: "done", account }
    } catch (error) {
      flow.result = { state: "failed", message: __m5["safeMessage"](flow.context.loginNetwork?.error || error, flow.context).slice(0, 1000) }
    } finally { await __m4["cleanup"](flow.context) }
  })
}

function find(provider, id) {
  const flow = flows.get(id)
  if (!flow || flow.provider !== provider.id) throw new Error("Sign-in flow is no longer available")
  return flow
}

function poll(provider, id) {
  const flow = find(provider, id)
  if (flow.result) return flow.result
  if (Date.now() - flow.started > 10 * 60_000) {
    flow.controller.abort()
    flow.result = { state: "failed", message: "登录等待超时，请重新发起" }
    return flow.result
  }
  const instructions = typeof flow.authorization.instructions === "string" ? flow.authorization.instructions.trim() : ""
  const hint = flow.context.loginNetwork?.hint || (instructions && !flow.instructions.includes(instructions)
    ? instructions : flow.policy.ui.browserMode === "plugin" ? "等待插件完成登录" : "等待浏览器完成登录")
  return { state: "pending", hint }
}

async function callback(provider, params) {
  const flow = find(provider, params.flow)
  if (flow.result) {
    // A2A-MOBILE-AUTH-PLUGIN-FIX：手机网页可能停留很久，换票瞬态失败后允许同一
    // 仍存活的 flow 由用户再次点「完成登录」重试；成功终态保持幂等。
    if (!(flow.policy.mobileAuth && flow.result.state === "failed")) return flow.result
    flow.result = null
  }
  if (flow.policy.mobileAuth) {
    const raw = params.url ?? params.code
    if (typeof raw !== "string" || !raw.trim()) {
      return { state: "pending", retryable: true, hint: "手机登录页尚未提交凭据，请完成登录后再试" }
    }
    if (flow.relaying || flow.running) return { state: "pending", hint: "正在完成手机登录，请稍候…" }
    let captured
    try {
      captured = __m9["validateMobileCapture"](flow.policy.mobileAuth, raw)
      flow.context.inputSecrets.push(raw)
    } catch (error) {
      return { state: "pending", retryable: true, hint: __m5["safeMessage"](error, flow.context) }
    }
    flow.relaying = true
    run(flow, captured)
    flow.relaying = false
    return poll(provider, params.flow)
  }
  if (flow.authorization.method === "code") {
    const code = flow.policy.ui.cookieCapture ? params.url : params.code
    if (typeof code !== "string" || !code.trim()) {
      return { state: "pending", retryable: true, hint: "请提交本次登录要求的完整回调或授权码" }
    }
    flow.context.inputSecrets.push(code)
    run(flow, code)
    return poll(provider, params.flow)
  }
  if (!flow.policy.ports?.length) {
    return { state: "pending", retryable: true, hint: "当前登录方式不支持手动粘贴回调地址" }
  }
  if (flow.relaying) {
    return { state: "pending", hint: "正在向插件提交回调地址，请稍候…" }
  }
  let target
  try {
    target = __m7["checkedCallback"](flow.policy, params.url)
  } catch (error) {
    return { state: "pending", retryable: true, hint: __m5["safeMessage"](error, flow.context) }
  }
  flow.context.inputSecrets.push(params.url, params.code)
  flow.relaying = true
  // 本机回环回调绝不经账号代理转发；与宿主 transport 策略双保险。
  const relay = { ...flow.context, proxy: null, resources: new Set(), sockets: new Set(), closed: false }
  try {
    let response
    try {
      response = await __m4["scope"].run(relay, () => fetch(target.primary, { signal: flow.controller.signal }))
    } catch (primaryError) {
      if (flow.controller.signal.aborted || flow.result) throw primaryError
      response = await __m4["scope"].run(relay, () => fetch(target.fallback, { signal: flow.controller.signal }))
    }
    const status = response.status
    const location = response.headers.get("location") || ""
    await response.body?.cancel().catch(() => {})
    if (flow.result) return flow.result
    if (status >= 300 && status < 400 && location.startsWith("https://")) {
      const nextPorts = __m7["loopbackPorts"](location)
      if (nextPorts.some(port => flow.policy.ports.includes(port))) {
        return {
          state: "pending",
          nextUrl: location,
          hint: "还需继续授权，请打开下一步授权页，完成后回填新的完整回调地址。",
        }
      }
    }
    if (status === 404 || status >= 400) {
      return {
        state: "pending",
        retryable: true,
        hint: "回调地址未被当前登录接受，请确认复制的是本次授权跳转后的完整地址",
      }
    }
  } catch (error) {
    if (flow.result) return flow.result
    if (flow.controller.signal.aborted) throw error
    return {
      state: "pending",
      retryable: true,
      hint: "本机回调接收端无响应；请确认粘贴的是本次登录的完整回调地址，如已超时请取消后重新发起。",
    }
  } finally {
    flow.relaying = false
    await __m4["cleanup"](relay)
  }
  return poll(provider, params.flow)
}

async function cancel(provider, id) {
  const flow = find(provider, id)
  flow.controller.abort()
  flows.delete(id)
  await __m4["cleanup"](flow.context)
  return null
}

function stop() { for (const flow of flows.values()) { flow.controller.abort(); void __m4["cleanup"](flow.context) } flows.clear() }
function active() { return [...flows.values()].some(flow => !flow.result) }
exports.__esModule = true;
exports.methods = methods;
exports.start = start;
exports.poll = poll;
exports.callback = callback;
exports.cancel = cancel;
exports.stop = stop;
exports.active = active;
})();
});
__define("main.mjs", function(module, exports, __require){
const __m0 = __require("./wire.mjs");
const __m1 = __require("./fetch.mjs");
const __m2 = __require("./loader.mjs");
const __m3 = __require("./environment.mjs");
const __m4 = __require("./provider.mjs");
const __m5 = __require("./login.mjs");
const __m6 = __require("./websocket.mjs");
const __m7 = __require("./accounts.mjs");
const __m8 = __require("./local-process.mjs");
const __m9 = __require("./http2.mjs");
return (async function(){










__m8["installLocalProcesses"]()

__m1["installFetch"]()
__m9["installHTTP2"]()
__m6["installWebSocket"]()
for (const level of ["log", "info", "warn", "error", "debug"]) {
  console[level] = (...values) => {
    const context = __m1["scope"].getStore()
    const message = __m4["safeMessage"](values.map(value => typeof value === "string" ? value : "[plugin diagnostic]").join(" "))
    void __m0["send"]({ id: 0, event: "log", level: level === "log" ? "info" : level, message,
      params: { provider: context?.provider, account: context?.account, action: context?.action, callId: context?.id } }).catch(() => {})
  }
}

let initialized = false
let stopping = false

async function handle(frame) {
  let call
  try {
    if (stopping) throw new Error("Script host is shutting down")
    call = __m0["makeCall"](frame.id, ["ping", "shutdown", "login.poll", "login.cancel", "classify", "retry_decision", "retry_advice"].includes(frame.method))
    const params = frame.params ?? {}
    Object.assign(call, { provider: params.provider, account: params.account || "", proxy: params.proxy, action: frame.method })
    await __m1["scope"].run(call, async () => {
      let reply
      let failed = false
      try {
        let result
        if (frame.method === "init") {
          if (initialized) throw new Error("Script host is already initialized")
          result = await __m2["load"](params.packages, { ...params, dataDir: params.env?.data_dir })
          initialized = true
        } else if (!initialized) throw new Error("Script host is not initialized")
        else if (frame.method === "ping") result = null
        else if (frame.method === "script.packages") result = __m2["packageList"]()
        else if (frame.method === "script.catalog") result = await __m2["reloadCatalog"]()
        else if (frame.method === "script.settings") {
          const record = __m2["packages"].find(record => record.id === params.package)
          if (!record) throw new Error("Plugin package is not loaded")
          result = __m3["updateSettings"](record, params.providerOptions)
        }
        else if (frame.method === "shutdown") { stopping = true; for (const item of __m2["packages"]) item.controller.abort(); __m5["stop"](); __m0["cancelAll"](); __m8["stopLocalProcesses"](); result = null }
        else {
          const item = __m2["provider"](params.provider)
          call.originalProvider = item.originalID || item.id
          call.package = item.package
          call.lifetime = item.record.controller.signal
          call.catalogAccess = item.record.catalogAccess
          if (call.account && ["conversation", "models.refresh", "token.ensure", "token.refresh", "usage.query", "checkin.claim", "claim", "claim.status", "admin.action"].includes(frame.method)) await __m7["getAuth"]()
          result = await __m4["dispatch"](item, frame.method, params, call)
        }
        reply = { id: frame.id, result: result ?? null }
      } catch (error) {
        failed = true
        const code = error?.signIn === "expired" ? "provider_http:" + JSON.stringify({ status: 401, signIn: "expired" })
          : typeof error?.code === "string" && error.code.startsWith("provider_http:") ? error.code
            : ["unsupported", "account_model_unavailable", "account_model_permissions_unknown", "local_precondition"].includes(error?.code) ? error.code : "internal"
        reply = { id: frame.id, error: { code, message: __m4["safeMessage"](error, call) } }
      } finally {
        if (frame.method === "usage.query" && !failed) await __m1["deferCleanup"](call)
        else await __m1["cleanup"](call)
      }
      await __m0["send"](reply)
    })
  } catch (error) {
    await __m0["send"]({ id: frame.id, error: { code: error?.code === "local_precondition" ? error.code : "internal", message: __m4["safeMessage"](error, call) } }).catch(() => {})
  } finally {
    __m0["forgetCall"](frame.id)
    if (stopping && frame.method === "shutdown") process.exit(0)
  }
}

try { await __m0["listen"](handle) }
catch { process.exitCode = 1 }
finally { for (const item of __m2["packages"]) item.controller.abort(); __m5["stop"](); __m0["cancelAll"](); __m8["stopLocalProcesses"]() }
process.exit(process.exitCode || 0)
exports.__esModule = true;
})();
});
__define("mobile-auth.mjs", function(module, exports, __require){
return (async function(){/**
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

function builtinMobileAuth(providerId, method) {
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

function validateMobileCapture(mobileAuth, rawCapture) {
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

async function completeBuiltinMobileAuth(providerId, method, capture, options = {}) {
  if (providerId === "agnes") return completeAgnes(method, capture, options)
  if (providerId === "astudio") return completeAStudio(method, capture, options)
  throw new Error("当前插件未提供手机登录的凭据换票实现")
}
exports.__esModule = true;
exports.builtinMobileAuth = builtinMobileAuth;
exports.validateMobileCapture = validateMobileCapture;
exports.completeBuiltinMobileAuth = completeBuiltinMobileAuth;
})();
});
__define("model-records.mjs", function(module, exports, __require){
return (async function(){const kinds = ["text", "image", "audio", "video", "pdf"]
const modalities = values => Object.fromEntries(kinds.map(kind => [kind, (values ?? ["text"]).includes(kind)]))

function normalizeModels(provider, models) {
  const original = provider.originalID || provider.id
  return Object.fromEntries(Object.entries(models ?? {}).filter(([id, model]) => id && model && typeof model === "object"
    && !Array.isArray(model) && model.disabled !== true && model.status !== "deprecated").map(([id, model]) => {
    const base = provider.seedModels?.[id] ?? {}
    const api = { id: model.id || base.api?.id || id,
      url: model.provider?.api || model.api?.url || base.api?.url || provider.config.api || "",
      npm: model.provider?.npm || model.npm || model.api?.npm || base.api?.npm || provider.config.npm || "@ai-sdk/openai-compatible",
      ...model.api }
    const capabilities = { temperature: true, toolcall: true, input: { text: true }, output: { text: true }, ...base.capabilities,
      ...(model.temperature !== undefined ? { temperature: model.temperature } : {}),
      ...(model.tool_call !== undefined ? { toolcall: model.tool_call } : {}),
      ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
      ...(model.modalities?.input ? { input: modalities(model.modalities.input) } : {}),
      ...(model.modalities?.output ? { output: modalities(model.modalities.output) } : {}), ...model.capabilities }
    return [id, { ...base, ...model, id, providerID: original, name: model.name || base.name || id, api, capabilities,
      limit: { context: 0, output: 0, ...base.limit, ...model.limit }, options: { ...base.options, ...model.options },
      headers: { ...base.headers, ...model.headers }, variants: model.variants ?? base.variants ?? {} }]
  }))
}

function modelRecords(models, loads, privateRecord = false) {
  return Object.entries(models ?? {}).map(([id, model]) => {
    const caps = model.capabilities ?? {}
    const input = model.modalities?.input ?? []
    const levels = Object.keys(model.variants ?? {})
    const load = loads?.get(id)
    return {
      id, name: model.name || id,
      ...(typeof model.kind === "string" && model.kind ? { kind: model.kind } : {}),
      maxOutputTokens: model.limit?.output ?? 0, maxInputTokens: model.limit?.context ?? 0,
      supportsToolCall: caps.toolcall ?? model.tool_call ?? true,
      supportsImages: caps.input?.image ?? input.includes("image"),
      supportsVideo: caps.input?.video ?? input.includes("video"),
      supportsReasoning: caps.reasoning ?? model.reasoning ?? false,
      input_modalities: kinds.filter(kind => caps.input?.[kind] === true || input.includes(kind)),
      output_modalities: kinds.filter(kind => caps.output?.[kind] === true || model.modalities?.output?.includes(kind)),
      reasoningLevels: levels, reasoningBindingSupported: levels.length > 0, reasoningSource: "plugin",
      scriptApi: { npm: model.api?.npm },
      ...(privateRecord ? { scriptModel: model, variants: model.variants ?? {} } : {}),
      cost: model.cost, free: model.free, rate: model.rate, rateWas: model.rateWas,
      temperature: model.temperature, serviceTiers: model.serviceTiers, fast: model.fast,
      searches: model.searches, decides: model.decides,
      ...(load && Date.now() - load.at < 300_000 ? { load: load.value } : {}),
    }
  })
}

function modelsFromRecords(records, provider) {
  return normalizeModels(provider, Object.fromEntries((records ?? []).filter(row => typeof row.id === "string").map(row => [row.id,
    row.scriptModel ?? { ...(provider.seedModels?.[row.id] ?? {}), name: row.name || row.id,
      ...(row.scriptApi ? { api: row.scriptApi } : {}), ...(row.scriptOptions ? { options: row.scriptOptions } : {}),
      ...(row.scriptProvider ? { provider: row.scriptProvider } : {}), cost: row.cost,
      limit: { context: row.maxInputTokens, output: row.maxOutputTokens }, tool_call: row.supportsToolCall,
      ...(typeof row.kind === "string" && row.kind ? { kind: row.kind } : {}),
      reasoning: row.supportsReasoning,
      modalities: {
        input: Array.isArray(row.input_modalities) && row.input_modalities.length ? row.input_modalities : (row.supportsImages ? ["text", "image"] : ["text"]),
        output: Array.isArray(row.output_modalities) && row.output_modalities.length ? row.output_modalities : ["text"],
      },
      variants: row.variants ?? {} } ])))
}
exports.__esModule = true;
exports.normalizeModels = normalizeModels;
exports.modelRecords = modelRecords;
exports.modelsFromRecords = modelsFromRecords;
})();
});
__define("models.mjs", function(module, exports, __require){
const __m0 = __require("node:crypto");
const __m1 = __require("./accounts.mjs");
const __m2 = __require("./fetch.mjs");
const __m3 = __require("./wire.mjs");
const __m4 = __require("./local-provider.mjs");
const __m5 = __require("./local-process.mjs");
const __m6 = __require("./model-records.mjs");
const __m7 = __require("./catalog.mjs");
const __m8 = __require("./entries.mjs");
return (async function(){










const CATALOG_KEY = "magpieModels"
const stamp = auth => __m0["createHash"]("sha256").update(JSON.stringify(auth ?? {})).digest("hex")

function metadata(provider) {
  const auth = provider.hooks.auth ?? {}
  const methods = Array.isArray(auth.methods) ? auth.methods : []
  return {
    id: provider.id, label: provider.name, order: 0,
    capabilities: {
      chat: true, stateful: true, refresh: typeof auth.refresh === "function" && auth.keepAlive !== false,
      model_refresh: typeof provider.hooks.provider?.models === "function" || provider.catalogSource || provider.originalID === "github-copilot",
      refresh_uses_account: true, usage: typeof auth.usage === "function", checkin: typeof auth.checkin === "function",
      web_login: methods.some(method => method.type === "oauth"), sse_model_rewrite: true, supports_default_model: false,
    },
    login_methods: methods.filter(method => method.type === "oauth").map(method => ({ kind: "browser", button: method.label || "登录", hint: null })),
    default_models: provider.records, needs_proxy: false, refusal_finishes: [], refusal_markers: [], admin_panels: [],
    account_features: {
      usage: typeof auth.usage === "function", identifier: ["uid", "email"], expiry: ["expiresAt"],
      email_as_name: true, default_limiters: [], concurrency_default: provider.concurrencyDefault || null,
    },
    checkin: typeof auth.checkin === "function" ? {
      description: provider.originalID === "wps-lingxi" ? "每日签到及一次性任务；可能消耗智点、发送对话并创建及解散群聊"
        : provider.originalID === "codar" ? "滚动 24 小时签到；按插件返回的时间等待下一次领取，不以自然日重复领取"
          : provider.originalID === "agnes-code" ? "触发会话活跃并观测积分变化；未观测到新发放时不会标为已签到"
            : "签到及插件附带任务；可能消耗额度，具体行为由插件决定",
      modes: ["checkin"], onboarding: false, plans: false, growth: false, ui_hooks: [],
    } : null,
  }
}

function providerInfo(provider, models) {
  const account = __m2["scope"].getStore()?.account || ""
  const base = { id: provider.originalID || provider.id, name: provider.name, api: provider.config.api, npm: provider.config.npm,
    models: models ?? provider.catalogs?.get(account)?.models ?? provider.seedModels ?? provider.models,
    source: "custom", env: provider.config.env || [], options: provider.config.options ?? {},
    searches: provider.config.searches === true, decide: provider.config.decide === true }
  return structuredClone(base)
}

function protocolOf(provider, model) {
  const npm = model?.api?.npm || model?.provider?.npm || model?.npm || provider.config.npm || "@ai-sdk/openai-compatible"
  if (npm === "@ai-sdk/anthropic") return "anthropic"
  if (npm === "@ai-sdk/openai") return "responses"
  if (["@ai-sdk/google", "@ai-sdk/google-vertex"].includes(npm)) return "gemini"
  if (["@ai-sdk/openai-compatible", "@ai-sdk/groq", "@ai-sdk/deepseek", "@ai-sdk/xai", "@ai-sdk/mistral", "@ai-sdk/togetherai", "@ai-sdk/fireworks"].includes(npm)) return "chat"
  if (["images", "@ai-sdk/images"].includes(npm)) return "images"
  throw Object.assign(new Error(`Unsupported provider protocol: ${npm}`), { code: "unsupported" })
}

async function authOptions(provider, info = providerInfo(provider)) {
  const auth = await __m1["getAuth"]()
  const context = __m2["scope"].getStore()
  const account = context.account || ""
  const version = JSON.stringify([stamp(auth), provider.catalogRevision, provider.catalogs?.get(account)?.at || 0, context.proxy ?? null])
  provider.loaders ??= new Map()
  const cached = provider.loaders.get(account)
  if (cached?.version === version) return cached.value
  const value = (async () => {
    const loader = provider.hooks.auth?.loader
    const options = typeof loader === "function" && auth ? await loader(__m1["getAuth"], info) : {}
    return { ...provider.config.options, ...options }
  })()
  const entry = { version, value }
  provider.loaders.set(account, entry)
  try { return await value }
  catch (error) {
    if (provider.loaders.get(account) === entry) provider.loaders.delete(account)
    throw error
  }
}

async function copilotModels(provider, auth) {
  const options = await authOptions(provider)
  const base = options.baseURL || "https://api.githubcopilot.com"
  const response = await (options.fetch || fetch)(base.replace(/\/+$/, "") + "/models", { headers: { accept: "application/json" }, signal: __m2["scope"].getStore().signal })
  if (!response.ok) throw new Error(`Copilot model catalog HTTP ${response.status}`)
  const body = await response.json()
  if (!Array.isArray(body.data)) throw new Error("Copilot returned no model list")
  return Object.fromEntries(body.data.filter(model => typeof model.id === "string").map(model => {
    const capabilities = model.capabilities ?? {}
    const endpoints = model.supported_endpoints ?? []
    const anthropic = endpoints.includes("/v1/messages")
    const responses = endpoints.includes("/responses")
    return [model.id, { id: model.id, name: model.name || model.id,
      api: { id: model.id, url: base.replace(/\/+$/, "") + (anthropic ? "/v1" : ""),
        npm: anthropic ? "@ai-sdk/anthropic" : responses ? "@ai-sdk/openai" : "@ai-sdk/openai-compatible" },
      limit: { context: capabilities.limits?.max_context_window_tokens || 0, output: capabilities.limits?.max_output_tokens || 0 },
      tool_call: capabilities.supports?.tool_calls !== false, reasoning: capabilities.supports?.reasoning_effort === true,
      modalities: { input: capabilities.supports?.vision ? ["text", "image"] : ["text"], output: ["text"] } }]
  }))
}

async function restoreModels(provider) {
  const context = __m2["scope"].getStore()
  const account = context?.account || ""
  const known = provider.catalogs.get(account)
  if (!account || known?.revision === provider.catalogRevision) return
  const cached = await __m3["rpc"]("store.ledger_get", { account, kind: CATALOG_KEY }).catch(() => null)
  if (cached?.revision !== provider.catalogRevision || !Array.isArray(cached?.models)) return
  provider.catalogs.set(account, { models: __m6["modelsFromRecords"](cached.models, provider), at: cached.at || 0,
    stamp: cached.stamp || "", confirmed: cached.confirmed === true, revision: cached.revision })
}

async function refreshModels(provider) {
  await __m1["refresh"](provider)
  const auth = await __m1["getAuth"]()
  const context = __m2["scope"].getStore()
  const account = context.account || ""
  await restoreModels(provider)
  provider.refreshing ??= new Map()
  if (provider.refreshing.has(account)) return provider.refreshing.get(account)
  const work = refreshModelCatalog(provider, auth, context)
  provider.refreshing.set(account, work)
  try { return await work } finally { provider.refreshing.delete(account) }
}

async function refreshModelCatalog(provider, auth, context) {
  const account = context.account || ""
  const revision = provider.catalogRevision
  const method = provider.hooks.provider?.models
  if (__m4["isLocalProvider"](provider)) __m5["checkLocalProxy"](provider, context)
  context.network = { tried: false, anyOk: false }
  context.catalogCached = false
  const info = structuredClone(providerInfo(provider))
  const ask = () => typeof method === "function" ? method(info, { auth, signal: context.signal })
    : provider.originalID === "github-copilot" ? copilotModels(provider, auth)
      : Promise.resolve(__m7["catalogProvider"](provider.originalID)?.models ?? info.models)
  let models
  try {
    const warming = provider.hooks.provider?.warming
    const deadline = Date.now() + (__m4["isLocalProvider"](provider) ? 35_000 : 20_000)
    models = await __m8["bounded"](ask, Math.max(1, deadline - Date.now()), "Provider model list")
    if (typeof warming === "function") {
      const pending = warming()
      if (pending) {
        await __m8["bounded"](() => pending, Math.max(1, deadline - Date.now()), "Provider model catalog preparation")
        models = await __m8["bounded"](ask, Math.max(1, deadline - Date.now()), "Provider model list")
      }
    }
  } catch (error) { await __m1["noteSignIn"](error?.signIn); throw error }
  context.signal.throwIfAborted()
  if (revision !== provider.catalogRevision) throw new Error("Provider options changed during model refresh")
  if (!models || typeof models !== "object" || Array.isArray(models)
    || Object.entries(models).some(([id, model]) => !id.trim() || !model || typeof model !== "object" || Array.isArray(model))) throw new Error("插件返回的模型目录格式无效")
  const fellBack = models[Symbol.for("magpie.fellBack")] === true
    || models === info.models && context.network.tried && !context.network.anyOk
  if (fellBack) return { refreshed: false, count: Object.keys(providerInfo(provider).models).length,
    message: "在线目录未能确认，保留插件的现有模型清单" }
  const original = models
  models = __m6["normalizeModels"](provider, __m4["normalizeLocalModels"](provider, models))
  const at = Date.now()
  const cachedAt = context.catalogCached ? context.catalogCacheAt : context.catalogAccess?.at
  const cachedCatalog = Boolean(cachedAt) && !context.network.anyOk
  const confirmed = context.network.anyOk || !cachedCatalog && original !== info.models
  const fetchedAt = cachedCatalog ? cachedAt : at
  const currentStamp = stamp(await __m1["getAuth"]())
  const value = { models, at: fetchedAt, stamp: currentStamp, confirmed, revision }
  provider.catalogs.set(account, value)
  provider.models = models
  provider.records = __m6["modelRecords"](models, provider.loads)
  provider.remote = true
  provider.refreshedAt = fetchedAt
  if (account) await __m3["rpc"]("store.ledger_put", { account, kind: CATALOG_KEY,
    value: { ...value, models: __m6["modelRecords"](models, undefined, true), stamp: value.stamp } })
  const records = listModels(provider).models
  if (cachedCatalog) void __m3["rpc"]("notify", { kind: "models_changed", payload: { provider: provider.id, account } }).catch(() => {})
  return { refreshed: !cachedCatalog, count: records.length, models: records,
    concurrency_default: provider.concurrencyDefault || null, meta: { remote: true, refreshed_at: fetchedAt } }
}

async function modelForRequest(provider, id) {
  await restoreModels(provider)
  const context = __m2["scope"].getStore()
  const account = context.account || ""
  let catalog = provider.catalogs.get(account)
  const hasCatalog = typeof provider.hooks.provider?.models === "function" || provider.originalID === "github-copilot"
  const auth = await __m1["getAuth"]()
  if (hasCatalog && (!catalog || catalog.revision !== provider.catalogRevision || catalog.stamp !== stamp(auth))) {
    try { await refreshModels(provider) }
    catch (error) {
      if (!catalog || error?.signIn === "expired" || catalog.revision !== provider.catalogRevision || catalog.stamp !== stamp(auth)) throw error
    }
    catalog = provider.catalogs.get(account)
  }
  const models = catalog?.models ?? provider.seedModels ?? provider.models
  if (catalog?.confirmed && !Object.hasOwn(models, id)) throw Object.assign(new Error("当前账号未提供所选模型"), { code: "account_model_unavailable" })
  return structuredClone(models[id] ?? { id, api: { id, url: provider.config.api || __m7["sdkDefault"](provider.config.npm), npm: provider.config.npm } })
}

async function warmCatalogs(provider) {
  const parent = __m2["scope"].getStore()
  const accounts = await __m3["rpc"]("store.list", { provider: provider.id })
  const active = new Set((Array.isArray(accounts) ? accounts : []).map(account => account.id))
  for (const id of provider.catalogs.keys()) if (!active.has(id)) provider.catalogs.delete(id)
  for (const id of provider.loaders?.keys() ?? []) if (!active.has(id)) provider.loaders.delete(id)
  for (const record of Array.isArray(accounts) ? accounts : []) {
    await __m2["scope"].run({ ...parent, account: record.id, proxy: undefined }, () => restoreModels(provider))
  }
  return listModels(provider)
}

function listModels(provider) {
  const models = {}
  for (const catalog of provider.catalogs.values()) Object.assign(models, catalog.models)
  const selected = provider.catalogs.size ? models : provider.models
  return { models: __m6["modelRecords"](selected, provider.loads), meta: { remote: provider.remote || provider.catalogs.size > 0, refreshed_at: provider.refreshedAt } }
}
exports.__esModule = true;
exports.modelRecords = __m6["modelRecords"];
exports.metadata = metadata;
exports.providerInfo = providerInfo;
exports.protocolOf = protocolOf;
exports.authOptions = authOptions;
exports.restoreModels = restoreModels;
exports.refreshModels = refreshModels;
exports.modelForRequest = modelForRequest;
exports.warmCatalogs = warmCatalogs;
exports.listModels = listModels;
})();
});
__define("opencode-v2.mjs", function(module, exports, __require){
const __m0 = __require("node:fs/promises");
const __m1 = __require("node:path");
const __m2 = __require("./accounts.mjs");
const __m3 = __require("./fetch.mjs");
const __m4 = __require("./wire.mjs");
const __m5 = __require("./diagnostics.mjs");
return (async function(){






let fallbackPluginRegistered = false

/**
 * 为未预装 `@opencode/plugin` 的本地或精简 OpenCode v2 插件提供最小兼容导出。
 * 若插件包自身已安装真实的 `@opencode/plugin`，优先加载包内版本，不抢占解析。
 */
function ensureOpenCodeV2Resolver() {
  if (fallbackPluginRegistered || typeof globalThis.Bun?.plugin !== "function") return
  fallbackPluginRegistered = true
  const Plugin = { define(definition) { return definition } }
  const definePlugin = definition => definition
  const exportsObj = { Plugin, definePlugin, default: { Plugin, definePlugin } }
  globalThis.Bun.plugin({
    name: "agent2api-opencode-v2-fallback",
    setup(build) {
      if (typeof build.module === "function") {
        build.module("@opencode/plugin", () => ({ exports: exportsObj, loader: "object" }))
      }
    },
  })
}

function isV2Definition(value) {
  return Boolean(value && typeof value === "object" && typeof value.id === "string" && value.id.trim() && typeof value.setup === "function")
}

function extractV2Definitions(module) {
  const found = []
  const seen = new Set()
  const add = item => {
    if (!isV2Definition(item) || seen.has(item)) return
    seen.add(item)
    found.push(item)
  }
  add(module?.default)
  for (const value of Object.values(module ?? {})) add(value)
  return found
}

function mapV2Package(pkg) {
  const raw = typeof pkg === "string" ? pkg.trim().toLowerCase() : ""
  if (!raw) return "@ai-sdk/openai-compatible"
  if (raw.startsWith("@ai-sdk/")) return pkg.trim()
  if (raw.includes("anthropic")) return "@ai-sdk/anthropic"
  if (raw.includes("google") || raw.includes("gemini")) return "@ai-sdk/google"
  if (raw.includes("openai-compatible")) return "@ai-sdk/openai-compatible"
  if (raw.includes("openai")) return "@ai-sdk/openai"
  return "@ai-sdk/openai-compatible"
}

function normalizeV2Variants(raw) {
  if (!raw) return {}
  if (Array.isArray(raw)) {
    const out = {}
    for (const item of raw) {
      const id = typeof item?.id === "string" ? item.id.trim() : ""
      if (!id) continue
      out[id] = {
        ...(item.settings && typeof item.settings === "object" ? item.settings : {}),
        ...(item.body && typeof item.body === "object" ? item.body : {}),
      }
    }
    return out
  }
  return typeof raw === "object" ? raw : {}
}

function normalizeV2Model(providerID, raw, providerBaseURL, providerPkg) {
  const id = typeof raw?.id === "string" ? raw.id.trim() : ""
  if (!id) return null
  const settings = raw.settings && typeof raw.settings === "object" ? raw.settings : {}
  const baseURL = typeof settings.baseURL === "string" && settings.baseURL.trim()
    ? settings.baseURL.trim()
    : typeof raw.api?.url === "string" && raw.api.url.trim()
      ? raw.api.url.trim()
      : providerBaseURL
  const npm = mapV2Package(raw.package || raw.api?.npm || providerPkg)
  const headers = {
    ...(settings.headers && typeof settings.headers === "object" ? settings.headers : {}),
    ...(raw.headers && typeof raw.headers === "object" ? raw.headers : {}),
  }
  const limit = {
    context: Number(raw.limit?.context ?? raw.context ?? raw.contextWindow ?? 0) || 0,
    output: Number(raw.limit?.output ?? raw.maxOutput ?? raw.maxTokens ?? 0) || 0,
  }
  const caps = raw.capabilities && typeof raw.capabilities === "object" ? raw.capabilities : {}
  return {
    id,
    providerID,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
    api: { id: typeof raw.api?.id === "string" && raw.api.id.trim() ? raw.api.id.trim() : id, url: baseURL || "", npm },
    headers,
    options: settings,
    limit,
    cost: raw.cost && typeof raw.cost === "object" ? raw.cost : undefined,
    capabilities: {
      temperature: caps.temperature !== false,
      reasoning: Boolean(caps.reasoning || raw.reasoning || (Array.isArray(raw.variants) && raw.variants.length > 0)),
      attachment: Boolean(caps.attachment || caps.input?.image || raw.modalities?.input?.includes?.("image")),
      toolcall: caps.toolcall !== false && raw.tool_call !== false,
      input: caps.input ?? { text: true, image: Boolean(caps.attachment || raw.modalities?.input?.includes?.("image")) },
      output: caps.output ?? { text: true, image: false },
    },
    variants: normalizeV2Variants(raw.variants),
  }
}

function normalizeV2ModelsMap(providerID, rawModels, providerBaseURL, providerPkg) {
  const out = {}
  const items = Array.isArray(rawModels)
    ? rawModels
    : rawModels && typeof rawModels === "object"
      ? Object.entries(rawModels).map(([key, value]) => ({ id: key, ...(value && typeof value === "object" ? value : {}) }))
      : []
  for (const item of items) {
    const normalized = normalizeV2Model(providerID, item, providerBaseURL, providerPkg)
    if (normalized) out[normalized.id] = normalized
  }
  return out
}

function createStorage(directory) {
  const file = __m1["join"](directory, "opencode-v2-storage.json")
  let cache = null
  const load = async () => {
    if (cache) return cache
    try {
      const parsed = JSON.parse(await __m0["readFile"](file, "utf8"))
      cache = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
    } catch {
      cache = {}
    }
    return cache
  }
  const save = async data => {
    await __m0["mkdir"](directory, { recursive: true })
    await __m0["writeFile"](file, JSON.stringify(data, null, 2), { mode: 0o600 })
  }
  return {
    async get(key) { return (await load())[String(key)] },
    async set(key, value) { const data = await load(); data[String(key)] = value; await save(data) },
    async delete(key) { const data = await load(); delete data[String(key)]; await save(data) },
    async keys() { return Object.keys(await load()) },
    async clear() { cache = {}; await save(cache) },
  }
}

function normalizeV2Credential(value) {
  if (!value || typeof value !== "object") return value
  if (value.type === "success" || value.type === "failed") return value
  if (value.type === "oauth" || typeof value.access === "string" || typeof value.refresh === "string") {
    return { ...value, type: "success" }
  }
  if (value.type === "key" || value.type === "api" || typeof value.key === "string") {
    return { ...value, type: "success" }
  }
  return value
}

function normalizeV2AuthMethod(entry) {
  const methodObj = entry?.method && typeof entry.method === "object" ? entry.method : entry
  if (!methodObj || typeof methodObj !== "object") return null
  const rawType = String(methodObj.type || "").toLowerCase()
  const label = typeof entry?.label === "function"
    ? (() => { try { return String(entry.label() || "") } catch { return "" } })()
    : (typeof methodObj.label === "string" && methodObj.label) || (typeof entry?.label === "string" && entry.label) || ""
  if (rawType === "oauth") {
    const rawAuthorize = typeof entry?.authorize === "function" ? entry.authorize : methodObj.authorize
    const rawRefresh = typeof entry?.refresh === "function" ? entry.refresh : methodObj.refresh
    if (typeof rawAuthorize !== "function") return null
    return {
      type: "oauth",
      label: label || "OAuth 登录",
      prompts: Array.isArray(methodObj.prompts) ? methodObj.prompts : [],
      instructions: typeof methodObj.instructions === "string" ? methodObj.instructions : "",
      refresh: typeof rawRefresh === "function" ? rawRefresh : undefined,
      async authorize(inputs, options) {
        const result = await rawAuthorize(inputs, options)
        if (!result || typeof result !== "object") return { type: "failed", error: "插件未返回有效的登录流程" }
        // 兼容直接返回凭据对象的 OpenCode v2 authorize 实现
        if (typeof result.callback !== "function" && (result.access || result.key || result.type === "oauth" || result.type === "success")) {
          const credential = normalizeV2Credential(result)
          return { url: "", method: "auto", instructions: "", callback: async () => credential }
        }
        if (typeof result.callback === "function") {
          const rawCallback = result.callback
          return {
            ...result,
            method: ["auto", "code"].includes(result.method) ? result.method : "auto",
            async callback(...args) {
              return normalizeV2Credential(await rawCallback(...args))
            },
          }
        }
        return result
      },
    }
  }
  if (rawType === "key" || rawType === "api" || rawType === "pat" || rawType === "token") {
    const rawAuthorize = typeof entry?.authorize === "function" ? entry.authorize : methodObj.authorize
    return {
      type: "api",
      label: label || "API Key",
      prompts: Array.isArray(methodObj.prompts) ? methodObj.prompts : [],
      instructions: typeof methodObj.instructions === "string" ? methodObj.instructions : "",
      ...(typeof rawAuthorize === "function" ? {
        async authorize(inputs, options) {
          return normalizeV2Credential(await rawAuthorize(inputs, options))
        },
      } : {}),
    }
  }
  return null
}

function noopDomain() {
  const dispose = async () => ({ dispose: async () => {} })
  return new Proxy({}, {
    get(_target, key) {
      if (key === "then") return undefined
      if (key === "reload") return async () => {}
      return dispose
    },
  })
}

async function loadOpenCodeV2(definitions, { entry, directory, client, configuration, controller }) {
  const storage = createStorage(directory)
  const providerTransforms = []
  const modelTransforms = []
  const integrationTransforms = []
  const aisdkHooks = new Map()
  const cleanups = []

  const state = {
    providers: new Map(),
    integrations: new Map(),
    started: false,
  }

  const upsertProvider = (id, payload) => {
    const cleanId = typeof id === "string" ? id.trim() : ""
    if (!cleanId) return null
    const info = payload?.info && typeof payload.info === "object" ? payload.info : (payload && typeof payload === "object" ? payload : {})
    const settings = info.settings && typeof info.settings === "object" ? info.settings : {}
    const baseURL = typeof settings.baseURL === "string" && settings.baseURL.trim()
      ? settings.baseURL.trim()
      : typeof info.baseURL === "string" && info.baseURL.trim()
        ? info.baseURL.trim()
        : typeof info.api === "string" && info.api.trim()
          ? info.api.trim()
          : ""
    const pkg = info.package || info.npm || ""
    const headers = {
      ...(settings.headers && typeof settings.headers === "object" ? settings.headers : {}),
      ...(info.headers && typeof info.headers === "object" ? info.headers : {}),
    }
    const existing = state.providers.get(cleanId)
    const rawModels = payload?.models !== undefined ? payload.models : info.models
    const models = rawModels !== undefined
      ? normalizeV2ModelsMap(cleanId, rawModels, baseURL || existing?.baseURL || "", pkg || existing?.package || "")
      : (existing?.models ?? {})
    const next = {
      id: cleanId,
      name: typeof info.name === "string" && info.name.trim() ? info.name.trim() : (existing?.name || cleanId),
      package: pkg || existing?.package || "",
      npm: mapV2Package(pkg || existing?.package || ""),
      baseURL: baseURL || existing?.baseURL || "",
      apiKey: typeof settings.apiKey === "string" && settings.apiKey ? settings.apiKey : (existing?.apiKey || ""),
      headers: { ...(existing?.headers ?? {}), ...headers },
      settings: { ...(existing?.settings ?? {}), ...settings },
      models,
    }
    state.providers.set(cleanId, next)
    return next
  }

  const runProviderTransforms = async () => {
    state.providers.clear()
    const editor = {
      add(payload) {
        const id = payload?.info?.id ?? payload?.id
        return upsertProvider(id, payload)
      },
      update(id, updater) {
        const current = state.providers.get(id) ?? upsertProvider(id, { id, name: id, settings: {}, models: {} })
        if (!current) return
        if (typeof updater === "function") {
          const returned = updater(current)
          if (returned && typeof returned === "object" && returned !== current) upsertProvider(id, returned)
          else upsertProvider(id, current)
        } else if (updater && typeof updater === "object") {
          upsertProvider(id, { ...current, ...updater })
        }
      },
      remove(id) { state.providers.delete(id) },
      delete(id) { state.providers.delete(id) },
      get(id) { return state.providers.get(id) },
      has(id) { return state.providers.has(id) },
      list() { return [...state.providers.values()] },
    }
    for (const cb of providerTransforms) {
      try { await cb(editor) } catch (error) { console.warn(__m5["safeMessage"](error)) }
    }
    const modelEditor = {
      add(model) {
        const providerID = model?.providerID || model?.provider
        const prov = providerID ? state.providers.get(providerID) : null
        if (!prov) return
        const normalized = normalizeV2Model(providerID, model, prov.baseURL, prov.package)
        if (normalized) prov.models[normalized.id] = normalized
      },
      update(providerID, modelID, updater) {
        const prov = state.providers.get(providerID)
        const target = prov?.models?.[modelID]
        if (!target) return
        if (typeof updater === "function") updater(target)
        else if (updater && typeof updater === "object") Object.assign(target, updater)
      },
      remove(providerID, modelID) {
        const prov = state.providers.get(providerID)
        if (prov?.models) delete prov.models[modelID]
      },
      list() { return [...state.providers.values()].flatMap(prov => Object.values(prov.models)) },
    }
    for (const cb of modelTransforms) {
      try { await cb(modelEditor) } catch (error) { console.warn(__m5["safeMessage"](error)) }
    }
  }

  const ensureIntegration = id => {
    const cleanId = typeof id === "string" ? id.trim() : ""
    if (!cleanId) return null
    let item = state.integrations.get(cleanId)
    if (!item) {
      item = { id: cleanId, name: cleanId, methods: [], envNames: [] }
      state.integrations.set(cleanId, item)
    }
    return item
  }

  const runIntegrationTransforms = async () => {
    state.integrations.clear()
    const upsertMethod = input => {
      const id = input?.integrationID || input?.providerID || input?.id
      const item = ensureIntegration(id)
      if (!item) return
      const methodObj = input?.method && typeof input.method === "object" ? input.method : input
      if (String(methodObj?.type || "").toLowerCase() === "env" && Array.isArray(methodObj.names)) {
        for (const name of methodObj.names) {
          if (typeof name === "string" && name && !item.envNames.includes(name)) item.envNames.push(name)
        }
        return
      }
      const normalized = normalizeV2AuthMethod(input)
      if (!normalized) return
      const key = methodObj?.id || `${normalized.type}:${normalized.label}`
      const idx = item.methods.findIndex(existing => existing._key === key)
      const stored = { ...normalized, _key: key }
      if (idx >= 0) item.methods[idx] = stored
      else item.methods.push(stored)
    }
    const draft = {
      add(integration) {
        const item = ensureIntegration(integration?.id)
        if (!item) return
        if (typeof integration.name === "string" && integration.name.trim()) item.name = integration.name.trim()
        for (const method of integration.methods ?? []) upsertMethod({ integrationID: item.id, method })
      },
      update(id, updater) {
        const item = ensureIntegration(id)
        if (!item) return
        if (typeof updater === "function") {
          const snapshot = { id: item.id, name: item.name, methods: [...item.methods] }
          const returned = updater(snapshot)
          const finalObj = returned && typeof returned === "object" ? returned : snapshot
          if (typeof finalObj.name === "string" && finalObj.name.trim()) item.name = finalObj.name.trim()
          if (Array.isArray(finalObj.methods)) {
            item.methods = []
            for (const method of finalObj.methods) upsertMethod({ integrationID: item.id, method })
          }
        } else if (updater && typeof updater === "object") {
          if (typeof updater.name === "string" && updater.name.trim()) item.name = updater.name.trim()
          if (Array.isArray(updater.methods)) {
            for (const method of updater.methods) upsertMethod({ integrationID: item.id, method })
          }
        }
      },
      remove(id) { state.integrations.delete(id) },
      get(id) { return state.integrations.get(id) },
      method: {
        add: upsertMethod,
        update: upsertMethod,
        remove(input) {
          const id = input?.integrationID || input?.providerID || input?.id
          const item = state.integrations.get(id)
          if (!item) return
          const targetId = input?.methodID || input?.method?.id
          if (targetId) item.methods = item.methods.filter(method => method._key !== targetId)
        },
      },
    }
    for (const cb of integrationTransforms) {
      try {
        const returned = await cb(draft)
        if (Array.isArray(returned)) {
          for (const integration of returned) draft.add(integration)
        }
      } catch (error) { console.warn(__m5["safeMessage"](error)) }
    }
  }

  const ctx = {
    options: structuredClone(entry.options ?? {}),
    directory,
    worktree: directory,
    client,
    storage,
    provider: {
      async transform(cb) {
        if (typeof cb !== "function") return { dispose: async () => {} }
        providerTransforms.push(cb)
        await runProviderTransforms()
        return {
          async dispose() {
            const idx = providerTransforms.indexOf(cb)
            if (idx >= 0) providerTransforms.splice(idx, 1)
            await runProviderTransforms()
          },
        }
      },
      async reload() {
        await runProviderTransforms()
        if (state.started) {
          for (const prov of state.providers.values()) {
            void __m4["rpc"]("notify", { kind: "models_changed", payload: { provider: prov.id } }).catch(() => {})
          }
        }
      },
    },
    model: {
      async transform(cb) {
        if (typeof cb !== "function") return { dispose: async () => {} }
        modelTransforms.push(cb)
        await runProviderTransforms()
        return {
          async dispose() {
            const idx = modelTransforms.indexOf(cb)
            if (idx >= 0) modelTransforms.splice(idx, 1)
            await runProviderTransforms()
          },
        }
      },
      async reload() { await ctx.provider.reload() },
    },
    integration: {
      async transform(cb) {
        if (typeof cb !== "function") return { dispose: async () => {} }
        integrationTransforms.push(cb)
        await runIntegrationTransforms()
        return {
          async dispose() {
            const idx = integrationTransforms.indexOf(cb)
            if (idx >= 0) integrationTransforms.splice(idx, 1)
            await runIntegrationTransforms()
          },
        }
      },
      async reload() { await runIntegrationTransforms() },
      connection: {
        async active(integrationID) {
          const activeScope = __m3["scope"].getStore()
          if (!activeScope?.provider || !activeScope?.account) return undefined
          try {
            const auth = await __m2["getAuth"]()
            if (!auth) return undefined
            return { id: activeScope.account, integrationID, auth }
          } catch {
            return undefined
          }
        },
        async resolve(connection) {
          const auth = connection?.auth ?? (await __m2["getAuth"]().catch(() => undefined))
          if (!auth) return undefined
          if (auth.type === "api" && typeof auth.key === "string") return { type: "key", key: auth.key }
          if (auth.type === "oauth") return { ...auth, type: "oauth" }
          return undefined
        },
      },
    },
    aisdk: {
      async hook(name, cb) {
        if (typeof name !== "string" || typeof cb !== "function") return { dispose: async () => {} }
        const list = aisdkHooks.get(name) ?? []
        list.push(cb)
        aisdkHooks.set(name, list)
        return {
          async dispose() {
            const current = aisdkHooks.get(name)
            if (!current) return
            const idx = current.indexOf(cb)
            if (idx >= 0) current.splice(idx, 1)
          },
        }
      },
    },
    session: noopDomain(),
    tool: noopDomain(),
    permission: noopDomain(),
    event: noopDomain(),
    command: noopDomain(),
  }

  for (const def of definitions) {
    const dispose = await def.setup(ctx)
    controller.signal.throwIfAborted()
    if (typeof dispose === "function") cleanups.push(dispose)
    else if (typeof dispose?.dispose === "function") cleanups.push(() => dispose.dispose())
  }
  await runProviderTransforms()
  await runIntegrationTransforms()
  state.started = true

  controller.signal.addEventListener("abort", () => {
    for (const fn of cleanups.splice(0)) void Promise.resolve().then(fn).catch(() => {})
  }, { once: true })

  const allProviderIDs = [...new Set([...state.providers.keys(), ...state.integrations.keys()])]
  const loaded = []
  for (const originalID of allProviderIDs) {
    const prov = state.providers.get(originalID)
    const integration = state.integrations.get(originalID)
    const methods = (integration?.methods ?? []).map(({ _key, refresh: _r, ...method }) => method)
    if (!methods.length) {
      methods.push({ type: "api", label: "API Key" })
    }
    const refreshFn = (integration?.methods ?? []).find(method => typeof method.refresh === "function")?.refresh
    const hooks = {
      __agent2apiFormat: "opencode-v2",
      auth: {
        provider: originalID,
        get methods() {
          const latest = state.integrations.get(originalID)
          const current = (latest?.methods ?? []).map(({ _key, refresh: _r, ...method }) => method)
          return current.length ? current : [{ type: "api", label: "API Key" }]
        },
        async loader(readAuth, info) {
          const auth = await readAuth()
          const latest = state.providers.get(originalID) ?? prov
          const opts = {
            ...(latest?.baseURL ? { baseURL: latest.baseURL } : {}),
            ...(latest?.headers && Object.keys(latest.headers).length ? { headers: { ...latest.headers } } : {}),
            ...(auth?.type === "api" && auth.key ? { apiKey: auth.key }
              : auth?.type === "oauth" && auth.access ? { apiKey: auth.access }
                : latest?.apiKey ? { apiKey: latest.apiKey } : {}),
          }
          const sdkCallbacks = aisdkHooks.get("sdk") ?? []
          if (sdkCallbacks.length) {
            const firstModel = Object.values(info?.models ?? {})[0]
            const hookInput = {
              model: { providerID: originalID, id: firstModel?.id || "" },
              package: latest?.npm || "@ai-sdk/openai-compatible",
              options: { ...opts },
            }
            for (const cb of sdkCallbacks) {
              try { await cb(hookInput) } catch (error) { console.warn(__m5["safeMessage"](error)) }
            }
            if (hookInput.options?.headers && typeof hookInput.options.headers === "object") {
              opts.headers = { ...(opts.headers ?? {}), ...hookInput.options.headers }
            }
            if (typeof hookInput.options?.baseURL === "string" && hookInput.options.baseURL) opts.baseURL = hookInput.options.baseURL
            if (typeof hookInput.options?.apiKey === "string" && hookInput.options.apiKey) opts.apiKey = hookInput.options.apiKey
            if (typeof hookInput.options?.fetch === "function") opts.fetch = hookInput.options.fetch
          }
          return opts
        },
        ...(refreshFn ? {
          async refresh(stored) {
            return refreshFn(stored)
          },
        } : {}),
      },
      provider: {
        id: originalID,
        name: prov?.name || integration?.name || originalID,
        npm: prov?.npm || "@ai-sdk/openai-compatible",
        api: prov?.baseURL || "",
        async models() {
          await runProviderTransforms()
          const latest = state.providers.get(originalID)
          return structuredClone(latest?.models ?? {})
        },
      },
      async "chat.headers"(input, output) {
        const headerCallbacks = aisdkHooks.get("headers") ?? []
        if (!headerCallbacks.length) return
        const payload = { model: input?.model, provider: input?.provider, headers: output.headers }
        for (const cb of headerCallbacks) {
          try { await cb(payload, output) } catch (error) { console.warn(__m5["safeMessage"](error)) }
        }
      },
      config(cfg) {
        const latest = state.providers.get(originalID)
        cfg.provider ??= {}
        cfg.provider[originalID] ??= {}
        cfg.provider[originalID].name ??= latest?.name || integration?.name || originalID
        if (latest?.npm) cfg.provider[originalID].npm ??= latest.npm
        if (latest?.baseURL) cfg.provider[originalID].api ??= latest.baseURL
        if (latest?.headers && Object.keys(latest.headers).length) {
          cfg.provider[originalID].options = {
            ...(cfg.provider[originalID].options ?? {}),
            headers: { ...(cfg.provider[originalID].options?.headers ?? {}), ...latest.headers },
          }
        }
        if (latest?.models && Object.keys(latest.models).length) {
          cfg.provider[originalID].models = { ...(cfg.provider[originalID].models ?? {}), ...latest.models }
        }
        if (integration?.envNames?.length) {
          cfg.provider[originalID].env = [...new Set([...(cfg.provider[originalID].env ?? []), ...integration.envNames])]
        }
      },
    }
    hooks.config(configuration)
    loaded.push(hooks)
  }
  return loaded
}
exports.__esModule = true;
exports.ensureOpenCodeV2Resolver = ensureOpenCodeV2Resolver;
exports.isV2Definition = isV2Definition;
exports.extractV2Definitions = extractV2Definitions;
exports.mapV2Package = mapV2Package;
exports.loadOpenCodeV2 = loadOpenCodeV2;
})();
});
__define("pi-adapter.mjs", function(module, exports, __require){
const __m0 = __require("node:async_hooks");
const __m1 = __require("node:fs");
const __m2 = __require("node:path");
const __m3 = __require("node:url");
const __m4 = __require("./accounts.mjs");
const __m5 = __require("./fetch.mjs");
const __m6 = __require("./login-policy.mjs");
const __m7 = __require("./wire.mjs");
const __m8 = __require("./pi-protocol.mjs");
return (async function(){









const CODING_AGENT = "@earendil-works/pi-coding-agent"
const PI_AI = "@earendil-works/pi-ai"
const OLD_SCOPE = "@mariozechner/pi-"
const LOGIN_WAIT = 10 * 60 * 1000
const JS_EXT = /\.[cm]?[jt]sx?$/i

const registeredPiSpecifiers = new Set()

function registerVirtualModules(entries) {
  if (typeof globalThis.Bun?.plugin !== "function") return
  const fresh = entries.filter(([spec]) => !registeredPiSpecifiers.has(spec))
  if (!fresh.length) return
  for (const [spec] of fresh) registeredPiSpecifiers.add(spec)
  globalThis.Bun.plugin({
    name: `agent2api-pi-runtime-${registeredPiSpecifiers.size}`,
    setup(build) {
      if (typeof build.module !== "function") return
      for (const [spec, mod] of fresh) {
        build.module(spec, () => ({ exports: mod, loader: "object" }))
      }
    },
  })
}

async function registerPiRuntimeModules(searchDirs, piMod, aiMod) {
  const entries = [
    [CODING_AGENT, piMod],
    [`${OLD_SCOPE}coding-agent`, piMod],
    [PI_AI, aiMod],
    [`${OLD_SCOPE}ai`, aiMod],
  ]
  const extras = [
    ["@earendil-works/pi-ai/oauth", "@mariozechner/pi-ai/oauth"],
    ["@earendil-works/pi-tui", "@mariozechner/pi-tui"],
    ["@earendil-works/pi-agent-core", "@mariozechner/pi-agent-core"],
    ["@sinclair/typebox", null],
  ]
  for (const [primary, legacy] of extras) {
    const resolved = resolveModule(primary, searchDirs)
    if (!resolved) continue
    try {
      const mod = await __import(__m3["pathToFileURL"](resolved).href)
      entries.push([primary, mod])
      if (legacy) entries.push([legacy, mod])
    } catch {}
  }
  registerVirtualModules(entries)
}

function readJSON(file) {
  try { return JSON.parse(__m1.default.readFileSync(file, "utf8")) } catch { return undefined }
}

function hasExtensionScript(dir) {
  try {
    for (const entry of __m1.default.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && JS_EXT.test(entry.name)) return true
      if (entry.isDirectory() && !["node_modules", ".git"].includes(entry.name)) {
        const sub = __m2.default.join(dir, entry.name)
        for (const child of __m1.default.readdirSync(sub, { withFileTypes: true })) {
          if (child.isFile() && JS_EXT.test(child.name)) return true
        }
      }
    }
  } catch {}
  return false
}

function isPiPackage(directory, manifest) {
  if (manifest?.pi && typeof manifest.pi === "object") return true
  if (Array.isArray(manifest?.keywords) && manifest.keywords.includes("pi-package")) return true
  const deps = { ...(manifest?.peerDependencies ?? {}), ...(manifest?.dependencies ?? {}) }
  if (Object.keys(deps).some(name => name === CODING_AGENT || name === `${OLD_SCOPE}coding-agent`)) return true
  if (!manifest?.main && !manifest?.exports) {
    const extDir = __m2.default.join(directory, "extensions")
    const hasRootEntry = ["index.ts", "index.tsx", "index.js", "index.mjs", "index.cjs", "server.ts", "server.js"]
      .some(name => __m1.default.existsSync(__m2.default.join(directory, name)))
    if (!hasRootEntry && hasExtensionScript(extDir)) return true
  }
  return false
}

function resolveModule(name, dirs) {
  if (typeof globalThis.Bun?.resolveSync !== "function") return null
  const candidates = [name]
  if (name.startsWith("@earendil-works/pi-")) candidates.push(OLD_SCOPE + name.slice("@earendil-works/pi-".length))
  for (const candidate of candidates) {
    for (const dir of dirs) {
      if (!dir) continue
      try { return globalThis.Bun.resolveSync(candidate, dir) } catch {}
    }
  }
  return null
}

function toPi(auth) {
  if (!auth || typeof auth !== "object") return undefined
  if (auth.type === "oauth") return { ...auth, type: "oauth" }
  if (auth.type === "api" && typeof auth.key === "string") {
    return { type: "api_key", key: auth.key, ...(auth.metadata?.env ? { env: auth.metadata.env } : {}) }
  }
  return undefined
}

function fromPi(credential, previous) {
  if (credential.type === "api_key") {
    return {
      type: "api",
      key: credential.key,
      ...(credential.env
        ? { metadata: { ...(previous?.metadata ?? {}), env: credential.env } }
        : previous?.metadata ? { metadata: previous.metadata } : {}),
    }
  }
  const { type: _type, ...rest } = credential
  return { type: "oauth", ...rest }
}

// ---- Pi 交互式 UI（ctx.ui / ctx.ui.custom）桥接到登录问答 ----

const asking = new __m0["AsyncLocalStorage"]()
const plain = new Proxy({}, {
  get: (_target, key) => (key === "then" ? undefined : (...args) => [...args].reverse().find(x => typeof x === "string") ?? ""),
})
const stripAnsi = text => String(text).replace(/\x1b\[[0-9;]*m/g, "").trim()

function controlOf(root) {
  const seen = []
  const original = Array.prototype[Symbol.iterator]
  Array.prototype[Symbol.iterator] = function () {
    for (let i = 0; i < this.length; i += 1) {
      const item = this[i]
      if (item && typeof item === "object" && typeof item.render === "function" && !seen.includes(item)) seen.push(item)
    }
    return original.call(this)
  }
  try { root?.render?.(100) } catch {} finally { Array.prototype[Symbol.iterator] = original }
  const at = seen.findIndex(item => (Array.isArray(item.items) && typeof item.onSelect === "function") || typeof item.onSubmit === "function")
  if (at < 0) return undefined
  const target = seen[at]
  const above = seen.slice(0, at)
    .filter(item => typeof item.text === "string")
    .map(item => stripAnsi(item.text))
    .filter(line => line && !/^[\s─━│┃┌┐└┘├┤┬┴┼╭╮╯╰═║-]*$/.test(line))
  return { [typeof target.onSelect === "function" ? "list" : "input"]: target, message: above.join("\n") }
}

async function shown(interaction, factory) {
  let result
  let over = false
  let finish
  const done = new Promise(resolve => { finish = resolve })
  const tui = new Proxy({ terminal: { columns: 100, rows: 40 } }, {
    get: (target, key) => (key in target ? target[key] : key === "then" ? undefined : () => {}),
  })
  const component = await factory(tui, plain, plain, value => {
    if (over) return
    over = true
    result = value
    finish()
  })
  try {
    while (!over) {
      await new Promise(resolve => setTimeout(resolve, 0))
      if (over) break
      const ctl = controlOf(component)
      if (!ctl) { await done; break }
      if (ctl.list) {
        const items = ctl.list.filteredItems ?? ctl.list.items
        const value = await interaction.prompt({
          type: "select",
          message: ctl.message,
          options: items.map(item => ({ id: String(item.value), label: item.label ?? String(item.value), description: item.description ?? "" })),
        })
        const picked = items.find(item => String(item.value) === String(value))
        if (picked) ctl.list.onSelect?.(picked)
        else ctl.list.onCancel?.()
      } else {
        const value = String((await interaction.prompt({ type: "text", message: ctl.message, placeholder: "" })) ?? "")
        ctl.input.setValue?.(value)
        ctl.input.onSubmit?.(value)
      }
    }
  } finally {
    component?.dispose?.()
  }
  return result
}

function uiOf(base) {
  const ask = question => asking.getStore().prompt(question)
  return {
    ...base,
    get theme() { return plain },
    async select(title, options) {
      if (!asking.getStore() || !options?.length) return undefined
      return ask({ type: "select", message: title, options: options.map(opt => ({ id: opt, label: opt })) })
    },
    async confirm(title, message) {
      if (!asking.getStore()) return false
      const answer = await ask({
        type: "select",
        message: [title, message].filter(Boolean).join("\n"),
        options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
      })
      return answer === "yes"
    },
    async input(title, placeholder) {
      if (!asking.getStore()) return undefined
      return ask({ type: "text", message: title, placeholder: placeholder ?? "" })
    },
    async editor(title, prefill) {
      if (!asking.getStore()) return undefined
      return ask({ type: "text", message: title, placeholder: prefill ?? "" })
    },
    notify(message) { asking.getStore()?.notify({ type: "info", message: String(message) }) },
    async custom(factory) {
      const store = asking.getStore()
      return store ? shown(store, factory) : undefined
    },
  }
}

// ---- Pi OAuth 登录桥接（复用统一回环端口识别与问答） ----

function startPiOAuth(oauth) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(new Error("the sign-in timed out")), LOGIN_WAIT)
  const run = { ctl, n: 0, asked: null, url: null, shown: [], waiters: [], result: null, done: false }
  const wake = () => { for (const resolve of run.waiters.splice(0)) resolve() }
  run.next = () => new Promise(resolve => {
    run.waiters.push(resolve)
    if (run.asked || run.url || run.done) wake()
  })
  const interaction = {
    signal: ctl.signal,
    prompt(question) {
      return new Promise((resolve, reject) => {
        run.asked = { q: question, ok: resolve, key: "pi" + run.n++ }
        ctl.signal.addEventListener("abort", () => reject(ctl.signal.reason ?? new Error("Login cancelled")), { once: true })
        wake()
      })
    },
    notify(event) {
      if (event?.type === "auth_url" && event.url) run.url ??= { url: event.url, instructions: event.instructions ?? "" }
      else if (event?.type === "device_code") {
        run.url ??= {
          url: event.verificationUriComplete ?? event.verificationUri ?? event.verificationUrl ?? "",
          instructions: `Enter the code ${event.userCode}`,
        }
      } else if (event?.type === "info" && event.message) run.shown.push(String(event.message))
      wake()
    },
    onPrompt(question) { return interaction.prompt(question) },
    onAuth(info) { interaction.notify({ type: "auth_url", url: info?.url, instructions: info?.instructions }) },
    onProgress(message) { interaction.notify({ type: "info", message }) },
  }
  const loginFn = typeof oauth.login === "function" ? oauth.login : oauth.authorize
  run.promise = Promise.resolve()
    .then(() => asking.run(interaction, () => loginFn.call(oauth, interaction)))
    .then(
      credential => { run.result = { ...credential, type: "success" } },
      error => { run.result = { type: "failed", error: String(error?.message ?? error) } },
    )
    .finally(() => {
      clearTimeout(timer)
      run.done = true
      wake()
    })
  return run
}

function promptOf(run) {
  const { q, key } = run.asked
  const select = q.type === "select" && Array.isArray(q.options) && q.options.length
  return {
    type: select ? "select" : "text",
    key,
    message: q.message ?? "",
    placeholder: q.placeholder ?? "",
    options: select
      ? q.options.map(opt => (typeof opt === "string"
        ? { label: opt, value: opt, hint: "" }
        : { label: opt.label ?? String(opt.id ?? opt.value), value: String(opt.id ?? opt.value ?? opt.label), hint: opt.hint ?? opt.description ?? "" }))
      : undefined,
  }
}

function buildOAuthMethod(oauth, providerName, id, runs, index) {
  const method = {
    type: "oauth",
    label: oauth.loginLabel ?? `Sign in with ${oauth.name ?? providerName ?? id}`,
  }
  method.ask = async (inputs = {}) => {
    let run = runs.get(index)
    const answered = Boolean(run?.asked && run.asked.key in inputs)
    if (!run || run.done || (!answered && !Object.keys(inputs).length)) {
      run?.ctl.abort(new Error("Login cancelled"))
      run = startPiOAuth(oauth)
      runs.set(index, run)
    }
    if (answered) {
      const { ok, key } = run.asked
      run.asked = null
      ok(String(inputs[key] ?? ""))
    }
    await run.next()
    return run.asked && !run.url ? promptOf(run) : null
  }
  method.authorize = async () => {
    let run = runs.get(index)
    if (!run || (run.done && run.result?.type !== "success" && !run.url)) {
      run = startPiOAuth(oauth)
      runs.set(index, run)
    }
    while (!run.url && !run.done) {
      if (run.asked) {
        const { ok } = run.asked
        run.asked = null
        ok("")
      }
      await run.next()
    }
    if (run.done && run.result?.type !== "success" && !run.url) {
      runs.delete(index)
      throw new Error(run.result?.error ?? "the sign-in failed")
    }
    const url = run.url?.url ?? ""
    await Promise.race([run.next(), new Promise(resolve => setTimeout(resolve, 300))])
    const code = Boolean(url && !__m6["loopbackPorts"](url).length && run.asked && !run.done)
    const instructions = [run.url?.instructions, ...run.shown].filter(Boolean).join("\n")
    return {
      url,
      instructions: code && !instructions ? run.asked.q.message ?? "" : instructions,
      method: code ? "code" : "auto",
      callback: async pasted => {
        runs.delete(index)
        if (pasted && run.asked) {
          const { ok } = run.asked
          run.asked = null
          ok(String(pasted))
        }
        await run.promise
        return run.result
      },
    }
  }
  return method
}

// ---- 离线/轻量 Pi 扩展直连加载（仅调用 pi.registerProvider 时无需下载完整 pi-coding-agent） ----

function mapPiApiToNpm(api) {
  const raw = String(api || "").toLowerCase()
  if (raw.includes("anthropic")) return "@ai-sdk/anthropic"
  if (raw.includes("google") || raw.includes("gemini")) return "@ai-sdk/google"
  if (raw.includes("responses")) return "@ai-sdk/openai"
  return "@ai-sdk/openai-compatible"
}

function collectExtensionFiles(root, manifest) {
  const files = []
  const addPath = rel => {
    if (typeof rel !== "string") return
    const clean = rel.trim()
    if (!clean || clean.startsWith("!")) return
    const full = __m2.default.resolve(root, clean)
    const relativePath = __m2.default.relative(root, full)
    if (__m2.default.isAbsolute(relativePath) || relativePath === ".." || relativePath.startsWith(".." + __m2.default.sep)) return
    const stat = __m1.default.statSync(full, { throwIfNoEntry: false })
    if (!stat) return
    if (stat.isFile() && JS_EXT.test(full)) {
      if (!files.includes(full)) files.push(full)
    } else if (stat.isDirectory()) {
      for (const item of __m1.default.readdirSync(full, { withFileTypes: true })) {
        if (item.isFile() && JS_EXT.test(item.name)) {
          const child = __m2.default.join(full, item.name)
          if (!files.includes(child)) files.push(child)
        } else if (item.isDirectory() && !["node_modules", ".git"].includes(item.name)) {
          const idx = ["index.ts", "index.tsx", "index.js", "index.mjs", "index.cjs"]
            .map(name => __m2.default.join(full, item.name, name))
            .find(candidate => __m1.default.existsSync(candidate))
          if (idx && !files.includes(idx)) files.push(idx)
        }
      }
    }
  }
  if (Array.isArray(manifest?.pi?.extensions)) {
    for (const item of manifest.pi.extensions) addPath(item)
  }
  if (!files.length) addPath("extensions")
  if (!files.length && typeof manifest?.main === "string") addPath(manifest.main)
  return files
}

async function loadPiDirect(root, manifest, configuration) {
  const files = collectExtensionFiles(root, manifest)
  if (!files.length) throw new Error("Pi 扩展包缺少可加载的扩展文件")
  const registered = new Map()
  const miniPi = {
    registerProvider(name, config) {
      if (typeof name === "string" && name.trim() && config && typeof config === "object") {
        registered.set(name.trim(), config)
      }
    },
    unregisterProvider(name) { registered.delete(name) },
    registerTool() {},
    registerCommand() {},
    registerShortcut() {},
    registerFlag() {},
    on() {},
  }
  for (const file of files) {
    const mod = await __import(__m3["pathToFileURL"](file).href)
    const entryFn = typeof mod.default === "function" ? mod.default : Object.values(mod).find(v => typeof v === "function")
    if (typeof entryFn === "function") await entryFn(miniPi)
  }
  const loaded = []
  for (const [id, config] of registered) {
    const runs = new Map()
    const baseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : ""
    const npm = mapPiApiToNpm(config.api)
    const models = Object.fromEntries((config.models ?? []).filter(m => typeof m?.id === "string").map(m => [
      m.id,
      {
        id: m.id,
        providerID: id,
        name: m.name ?? m.id,
        api: { id: m.id, url: m.baseUrl || baseUrl, npm: mapPiApiToNpm(m.api || config.api) },
        headers: { ...(config.headers ?? {}), ...(m.headers ?? {}) },
        limit: { context: m.contextWindow ?? 0, output: m.maxTokens ?? 0 },
        cost: m.cost,
        capabilities: {
          temperature: true,
          reasoning: Boolean(m.reasoning),
          attachment: Array.isArray(m.input) && m.input.includes("image"),
          toolcall: true,
          input: { text: true, image: Array.isArray(m.input) && m.input.includes("image") },
          output: { text: true, image: false },
        },
        variants: m.reasoning ? { low: { effort: "low" }, medium: { effort: "medium" }, high: { effort: "high" } } : {},
      },
    ]))
    const methods = () => {
      const out = []
      if (config.oauth && (typeof config.oauth.login === "function" || typeof config.oauth.authorize === "function")) {
        out.push(buildOAuthMethod(config.oauth, config.name, id, runs, out.length))
      }
      if (!config.oauth || config.apiKey !== false) out.push({ type: "api", label: "API Key" })
      return out
    }
    const hooks = {
      __agent2apiFormat: "pi",
      auth: {
        provider: id,
        get methods() { return methods() },
        async loader(readAuth) {
          const auth = await readAuth()
          return {
            ...(baseUrl ? { baseURL: baseUrl } : {}),
            ...(config.headers ? { headers: { ...config.headers } } : {}),
            ...(auth?.type === "api" && auth.key ? { apiKey: auth.key }
              : auth?.type === "oauth" && auth.access ? { apiKey: auth.access }
                : typeof config.apiKey === "string" ? { apiKey: config.apiKey } : {}),
          }
        },
        ...(typeof config.oauth?.refresh === "function" ? {
          async refresh(stored) {
            const { type: _t, ...rest } = await config.oauth.refresh({ ...stored, type: "oauth" })
            return rest
          },
        } : {}),
      },
      provider: {
        id,
        name: config.name || id,
        npm,
        api: baseUrl,
        async models() { return structuredClone(models) },
      },
      config(cfg) {
        cfg.provider ??= {}
        cfg.provider[id] ??= {}
        cfg.provider[id].name ??= config.name || id
        cfg.provider[id].npm ??= npm
        if (baseUrl) cfg.provider[id].api ??= baseUrl
        if (Object.keys(models).length) cfg.provider[id].models = { ...(cfg.provider[id].models ?? {}), ...models }
      },
    }
    hooks.config(configuration)
    loaded.push(hooks)
  }
  return loaded
}

// ---- 完整 Pi Coding Agent 运行时加载 ----

function bindExtensionRunner(pi, loadedExt, mr, cwd, spec, registeredIds) {
  const flush = () => {
    for (const item of loadedExt.runtime?.pendingProviderRegistrations ?? []) {
      registeredIds.add(item.name)
      mr.registerProvider(item.name, item.config)
    }
    for (const item of loadedExt.runtime?.pendingNativeProviderRegistrations ?? []) {
      if (item.provider?.id) registeredIds.add(item.provider.id)
      mr.registerNativeProvider(item.provider)
    }
    return null
  }
  if (!pi.ExtensionRunner || !pi.ModelRegistry || !pi.SessionManager?.inMemory || !loadedExt.runtime) return flush()
  const nothing = () => {}
  let runner
  try {
    runner = new pi.ExtensionRunner(
      loadedExt.extensions ?? [],
      loadedExt.runtime,
      cwd,
      pi.SessionManager.inMemory(cwd),
      new pi.ModelRegistry(mr),
    )
    runner.bindCore(
      {
        sendMessage: nothing, sendUserMessage: nothing, appendEntry: nothing,
        setSessionName: nothing, getSessionName: () => undefined, setLabel: nothing,
        getActiveTools: () => [], getAllTools: () => [], getSettings: () => ({}),
        setActiveTools: nothing, refreshTools: nothing, getCommands: () => [],
        setModel: async () => false, getThinkingLevel: () => "off", setThinkingLevel: nothing,
      },
      {
        getModel: () => undefined, getScopedModels: () => [], isIdle: () => true,
        isProjectTrusted: () => false, getSignal: () => undefined, abort: nothing,
        hasPendingMessages: () => false, shutdown: nothing, getContextUsage: () => undefined,
        compact: nothing, getSystemPrompt: () => "",
        executeTool: async () => { throw new Error("Agent2API does not execute Pi session tools") },
        getCallableTools: () => [],
      },
      {
        registerProvider: (name, config) => { registeredIds.add(name); return mr.registerProvider(name, config) },
        registerNativeProvider: provider => { if (provider?.id) registeredIds.add(provider.id); return mr.registerNativeProvider(provider) },
        unregisterProvider: name => { registeredIds.delete(name); return mr.unregisterProvider(name) },
        registerVirtualModel: def => mr.registerVirtualModel?.(def),
        unregisterVirtualModel: (provider, id) => mr.unregisterVirtualModel?.(provider, id),
      },
    )
  } catch (error) {
    console.warn(`${spec}: pi runner fallback: ${error?.message ?? error}`)
    return flush()
  }
  runner.onError(event => console.warn(`${spec}: ${event.event}: ${event.error}`))
  try { runner.setUIContext?.(uiOf(runner.getUIContext()), "rpc") } catch {}
  return runner
}

async function resolvePiEntries(pi, target, none) {
  if (!__m1.default.statSync(target, { throwIfNoEntry: false })?.isDirectory() || !pi.DefaultPackageManager || !pi.SettingsManager?.inMemory) {
    return [target]
  }
  try {
    const pm = new pi.DefaultPackageManager({ cwd: none, agentDir: none, settingsManager: pi.SettingsManager.inMemory() })
    const resolved = await pm.resolveExtensionSources([target], { temporary: true })
    const files = (resolved?.extensions ?? []).filter(item => item.enabled).map(item => item.path)
    if (files.length) return files
  } catch {}
  return [target]
}

async function loadPiPackage({ root, manifest, dataDir, piRuntimeDir, configuration, packageId }) {
  const searchDirs = [root, piRuntimeDir].filter(Boolean)
  const piEntry = resolveModule(CODING_AGENT, searchDirs)
  const aiEntry = piEntry ? resolveModule(PI_AI, [__m2.default.dirname(piEntry), ...searchDirs]) : null
  if (!piEntry || !aiEntry) {
    // 完整 Pi 底座不可用时，尝试以轻量直连模式加载仅调用 registerProvider 的扩展
    return loadPiDirect(root, manifest, configuration)
  }

  const home = __m2.default.join(dataDir || root, "pi-home")
  process.env.PI_CODING_AGENT_DIR = home
  __m1.default.mkdirSync(home, { recursive: true })
  __m8["watchFetch"]()

  const pi = await __import(__m3["pathToFileURL"](piEntry).href)
  const ai = await __import(__m3["pathToFileURL"](aiEntry).href)
  await registerPiRuntimeModules([__m2.default.dirname(piEntry), ...searchDirs], pi, ai)
  const none = __m2.default.join(home, "none")
  const authFile = __m2.default.join(home, "auth.json")
  const chains = new Map()
  const runners = new Map()

  const mirrorAuth = (id, auth) => {
    const credential = toPi(auth)
    const file = readJSON(authFile) ?? {}
    if (credential) file[id] = credential
    else delete file[id]
    try {
      const tmp = `${authFile}.${process.pid}.tmp`
      __m1.default.writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 })
      __m1.default.renameSync(tmp, authFile)
    } catch {}
  }

  const credentials = {
    async read() {
      try { return toPi(await __m4["getAuth"]()) } catch { return undefined }
    },
    async list() {
      const current = __m5["scope"].getStore()
      if (!current?.provider || !current?.account) return []
      try {
        const parsed = toPi(await __m4["getAuth"]())
        return parsed ? [{ providerId: current.originalProvider || current.provider, type: parsed.type }] : []
      } catch { return [] }
    },
    modify(id, fn) {
      const current = __m5["scope"].getStore()
      const key = `${current?.provider || id}\n${current?.account || ""}`
      const prev = chains.get(key) ?? Promise.resolve()
      const next = prev.catch(() => {}).then(async () => {
        const was = await __m4["getAuth"]().catch(() => undefined)
        const updated = await fn(toPi(was))
        if (updated === undefined) return toPi(was)
        const stored = fromPi(updated, was)
        if (current?.provider) await __m4["setAuth"](current.provider, stored)
        mirrorAuth(id, stored)
        return updated
      })
      chains.set(key, next)
      return next
    },
    async delete(id) {
      const current = __m5["scope"].getStore()
      if (current?.provider && current?.account) {
        const was = await __m4["getAuth"]().catch(() => undefined)
        if (was) await __m4["setAuth"](current.provider, { ...was, agent2apiAuthRemoved: true, agent2apiSignIn: "expired" })
      }
      mirrorAuth(id, undefined)
    },
  }

  const mr = await pi.ModelRuntime.create({ credentials, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false })
  const entryFiles = await resolvePiEntries(pi, root, none)
  const loadedExt = await pi.discoverAndLoadExtensions(entryFiles, none, none, pi.createEventBus())
  const registeredIds = new Set([
    ...(loadedExt.runtime?.pendingProviderRegistrations ?? []).map(item => item.name),
    ...(loadedExt.runtime?.pendingNativeProviderRegistrations ?? []).map(item => item.provider.id),
  ])
  if (loadedExt.errors?.length && !loadedExt.extensions?.length) {
    throw new Error(loadedExt.errors.map(err => err.error).join("; "))
  }
  const runner = bindExtensionRunner(pi, loadedExt, mr, none, manifest.name || packageId, registeredIds)
  if (runner) {
    await runner.emit({ type: "session_start", reason: "startup" }).catch(() => {})
  }
  if (!registeredIds.size) throw new Error("Pi 扩展包未注册任何提供商")

  const mapPiModels = (id, list) => {
    const levels = model => {
      try { return ai.getSupportedThinkingLevels(model).filter(level => level !== "off") }
      catch { return model.reasoning ? ["low", "medium", "high"] : [] }
    }
    return Object.fromEntries(
      (list ?? []).filter(model => !model.type || model.type === "chat").map(model => [
        model.id,
        {
          id: model.id,
          providerID: id,
          name: model.name ?? model.id,
          api: { id: model.id, url: "", npm: "@ai-sdk/anthropic" },
          status: "active",
          headers: {},
          options: {},
          cost: {
            input: model.cost?.input ?? 0,
            output: model.cost?.output ?? 0,
            cache: { read: model.cost?.cacheRead ?? 0, write: model.cost?.cacheWrite ?? 0 },
          },
          limit: { context: model.contextWindow ?? 0, output: model.maxTokens ?? 0 },
          capabilities: {
            temperature: true,
            reasoning: Boolean(model.reasoning),
            attachment: (model.input ?? []).includes("image"),
            toolcall: true,
            input: { text: true, image: (model.input ?? []).includes("image"), audio: false, video: false, pdf: false },
            output: { text: true, image: false, audio: false, video: false, pdf: false },
            interleaved: false,
          },
          variants: model.reasoning ? Object.fromEntries(levels(model).map(level => [level, { effort: level }])) : {},
        },
      ]),
    )
  }

  const loaded = []
  for (const id of registeredIds) {
    if (runner) runners.set(id, runner)
    const prov = () => mr.getProvider(id)
    const runs = new Map()
    const methods = () => {
      const authDecl = prov()?.auth ?? {}
      const out = []
      if (authDecl.oauth) out.push(buildOAuthMethod(authDecl.oauth, prov()?.name, id, runs, out.length))
      if (authDecl.apiKey || !authDecl.oauth) out.push({ type: "api", label: "API Key" })
      return out
    }
    const piFetch = async (_url, init) => {
      let body
      try {
        body = JSON.parse(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body ?? new Uint8Array()))
      } catch {
        return __m8["failure"](400, "pi's providers take Anthropic's Messages requests")
      }
      const model = mr.getModel(id, body.model)
      if (!model) return __m8["failure"](404, `${prov()?.name ?? id} has no model ${body.model}`)
      let context
      try { context = await __m8["contextOf"](body, model) } catch (error) { return __m8["failure"](400, String(error?.message ?? error)) }
      let res
      const seen = {}
      const max = Number(body.max_tokens) > 0 ? Number(body.max_tokens) : undefined
      const opts = {
        signal: init?.signal,
        maxTokens: max && model.maxTokens > 0 ? Math.min(max, model.maxTokens) : max ?? (model.maxTokens || undefined),
        reasoning: __m8["levelOf"](body, model, ai.clampThinkingLevel),
        ...(typeof body.temperature === "number" ? { temperature: body.temperature } : {}),
        ...(body.tool_choice?.type === "none" ? { toolChoice: "none" } : body.tools?.length ? { toolChoice: "auto" } : {}),
        onResponse: response => { res = response },
      }
      let events
      try {
        events = __m8["said"].run(seen, () => mr.streamSimple(model, context, opts))
      } catch (error) {
        const msg = String(error?.message ?? error)
        return __m8["failure"](__m8["statusOf"](undefined, msg), msg)
      }
      return __m8["answer"](events, { model: body.model, stream: body.stream !== false, res: () => res, seen })
    }
    const hooks = {
      __agent2apiFormat: "pi",
      auth: {
        provider: id,
        get methods() { return methods() },
        async loader() {
          return { apiKey: "pi", baseURL: "http://pi.agent2api/v1", fetch: (url, init) => piFetch(url, init) }
        },
        async refresh(stored) {
          const oauth = prov()?.auth?.oauth
          if (!oauth?.refresh) return undefined
          const { type: _t, ...rest } = await oauth.refresh({ ...stored, type: "oauth" })
          return rest
        },
      },
      provider: {
        id,
        name: prov()?.name || id,
        npm: "@ai-sdk/anthropic",
        async models(_given, { auth: stored }) {
          if (stored) mirrorAuth(id, stored)
          if (stored && runners.get(id)) {
            await runners.get(id).emit({ type: "session_start", reason: "new" }).catch(() => {})
          }
          if (stored && prov()?.refreshModels) {
            await mr.refresh({ providers: [id], allowNetwork: true }).catch(() => {})
          }
          let list = mr.getModels(id) ?? []
          if (stored) {
            try {
              const available = await mr.getAvailable(id)
              if (available?.length) list = available
            } catch {}
          }
          return mapPiModels(id, list)
        },
      },
      config(cfg) {
        cfg.provider ??= {}
        cfg.provider[id] ??= {}
        cfg.provider[id].name ??= prov()?.name ?? id
        cfg.provider[id].npm ??= "@ai-sdk/anthropic"
        const initial = mapPiModels(id, mr.getModels(id) ?? [])
        if (Object.keys(initial).length) cfg.provider[id].models = { ...(cfg.provider[id].models ?? {}), ...initial }
      },
    }
    hooks.config(configuration)
    loaded.push(hooks)
  }
  if (!loaded.length) throw new Error("Pi 扩展包未注册任何可用提供商")
  return loaded
}
exports.__esModule = true;
exports.isPiPackage = isPiPackage;
exports.loadPiPackage = loadPiPackage;
})();
});
__define("pi-protocol.mjs", function(module, exports, __require){
const __m0 = __require("node:async_hooks");
return (async function(){

// Gemini 等上游在工具调用中附带的思考签名，Anthropic tool_use 本身无对应字段，按调用 id 短期记忆。
const callSigs = new Map()
const SIGS_KEPT = 4000

function keepSig(id, sig) {
  if (!id || !sig) return
  callSigs.delete(id)
  callSigs.set(id, sig)
  if (callSigs.size > SIGS_KEPT) callSigs.delete(callSigs.keys().next().value)
}

const zeroUsage = () => ({
  input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
})

async function imageOf(block) {
  const source = block.source ?? {}
  if (source.type === "base64") return { type: "image", data: source.data, mimeType: source.media_type ?? "image/png" }
  if (source.type === "url" && typeof source.url === "string") {
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(source.url)
    if (match) return { type: "image", data: match[2], mimeType: match[1] }
    const response = await fetch(source.url)
    if (!response.ok) throw new Error(`couldn't fetch the image ${source.url}: ${response.status}`)
    return {
      type: "image",
      data: Buffer.from(await response.arrayBuffer()).toString("base64"),
      mimeType: response.headers.get("content-type")?.split(";")[0] || "image/png",
    }
  }
  return undefined
}

function textOf(block) {
  if (block.type === "text") return block.text ?? ""
  if (block.type === "document") {
    const source = block.source ?? {}
    if (source.type === "text") return source.data ?? ""
    if (source.type === "content" && Array.isArray(source.content)) {
      return source.content.map(item => item.text ?? "").join("\n")
    }
  }
  return undefined
}

async function contentOf(content) {
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : []
  const out = []
  for (const block of blocks) {
    if (block?.type === "image") {
      const image = await imageOf(block)
      if (image) out.push(image)
      continue
    }
    const text = textOf(block ?? {})
    if (text !== undefined) out.push({ type: "text", text })
  }
  return out
}

async function contextOf(body, model) {
  const now = Date.now()
  const system = typeof body.system === "string"
    ? body.system
    : Array.isArray(body.system)
      ? body.system.map(block => block?.text ?? "").filter(Boolean).join("\n\n")
      : ""
  const names = new Map()
  const messages = []
  for (const message of body.messages ?? []) {
    const blocks = typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : Array.isArray(message.content) ? message.content : []
    if (message.role === "assistant") {
      const content = []
      for (const block of blocks) {
        if (block.type === "text") content.push({ type: "text", text: block.text ?? "" })
        else if (block.type === "thinking") {
          content.push({
            type: "thinking",
            thinking: block.thinking ?? "",
            ...(block.signature ? { thinkingSignature: block.signature } : {}),
          })
        } else if (block.type === "redacted_thinking") {
          content.push({ type: "thinking", thinking: "", thinkingSignature: block.data, redacted: true })
        } else if (block.type === "tool_use") {
          names.set(block.id, block.name)
          const sig = callSigs.get(block.id)
          content.push({
            type: "toolCall",
            id: block.id,
            name: block.name,
            arguments: block.input ?? {},
            ...(sig ? { thoughtSignature: sig } : {}),
          })
        }
      }
      if (!content.length) continue
      messages.push({
        role: "assistant",
        content,
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: zeroUsage(),
        stopReason: content.some(item => item.type === "toolCall") ? "toolUse" : "stop",
        timestamp: now,
      })
      continue
    }
    let user = []
    const flush = () => {
      if (user.length) messages.push({ role: "user", content: user, timestamp: now })
      user = []
    }
    for (const block of blocks) {
      if (block.type === "tool_result") {
        flush()
        messages.push({
          role: "toolResult",
          toolCallId: block.tool_use_id,
          toolName: names.get(block.tool_use_id) ?? "",
          content: await contentOf(block.content),
          isError: Boolean(block.is_error),
          timestamp: now,
        })
      } else if (block.type === "image") {
        const image = await imageOf(block)
        if (image) user.push(image)
      } else {
        const text = textOf(block)
        if (text !== undefined) user.push({ type: "text", text })
      }
    }
    flush()
  }
  const tools = (body.tools ?? [])
    .filter(tool => tool && tool.name && (tool.input_schema || !tool.type || tool.type === "custom"))
    .map(tool => ({
      name: tool.name,
      description: tool.description ?? "",
      parameters: tool.input_schema ?? { type: "object", properties: {} },
    }))
  return { ...(system ? { systemPrompt: system } : {}), messages, ...(tools.length ? { tools } : {}) }
}

function levelOf(body, model, clamp) {
  if (!model.reasoning) return undefined
  const thinking = body.thinking
  const effort = body.output_config?.effort
  const validEffort = ["minimal", "low", "medium", "high", "xhigh", "max"].includes(effort) ? effort : undefined
  if (thinking?.type === "disabled" || (!thinking && !validEffort)) {
    if (model.thinkingLevelMap?.off !== null || !clamp) return undefined
    const level = clamp(model, "minimal")
    return level === "off" ? undefined : level
  }
  let level = validEffort
  if (!level) {
    if (thinking?.type === "enabled" && thinking.budget_tokens > 0) {
      const budget = thinking.budget_tokens
      level = budget <= 4096 ? "low" : budget <= 12000 ? "medium" : budget <= 24000 ? "high" : "xhigh"
    } else {
      level = "high"
    }
  }
  const clamped = clamp ? clamp(model, level) : level
  return clamped === "off" ? undefined : clamped
}

const STOP = { stop: "end_turn", length: "max_tokens", toolUse: "tool_use" }

function usageOf(usage) {
  return {
    input_tokens: usage?.input ?? 0,
    output_tokens: usage?.output ?? 0,
    cache_read_input_tokens: usage?.cacheRead ?? 0,
    cache_creation_input_tokens: usage?.cacheWrite ?? 0,
  }
}

function startUsage(events) {
  const start = events.find(event => event.type === "start")?.partial?.usage
  const prompt = events.map(event => event.partial?.usage ?? event.message?.usage)
    .find(usage => usage && (usage.input || usage.cacheRead || usage.cacheWrite))
  return usageOf({
    input: prompt?.input,
    cacheRead: prompt?.cacheRead,
    cacheWrite: prompt?.cacheWrite,
    output: start?.output,
  })
}

const sse = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

function statusOf(res, message) {
  if (res?.status >= 400) return res.status
  if (/prompt is too long|context (length|window)|too many tokens|maximum context/i.test(message)) return 400
  const match = /\b(4\d\d|5\d\d)\b/.exec(message)
  if (match) return Number(match[1])
  if (/not configured|no api key|unauthori[sz]ed|sign in|log ?in again|invalid_grant/i.test(message)) return 401
  if (/quota|rate.?limit|too many requests|usage limit/i.test(message)) return 429
  return 502
}

function errorType(status) {
  return {
    400: "invalid_request_error",
    401: "authentication_error",
    403: "permission_error",
    404: "not_found_error",
    413: "request_too_large",
    429: "rate_limit_error",
    529: "overloaded_error",
  }[status] ?? "api_error"
}

function failure(status, message, headers = {}) {
  return new Response(JSON.stringify({ type: "error", error: { type: errorType(status), message } }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

function keptHeaders(res) {
  const out = {}
  for (const [key, value] of Object.entries(res?.headers ?? {})) {
    if (/^(retry-after|x-ratelimit-|anthropic-ratelimit-)/i.test(key)) out[key] = String(value)
  }
  return out
}

function emptyMessage(message) {
  return !(message?.content ?? []).some(item =>
    (item.type === "text" && item.text)
    || (item.type === "thinking" && (item.thinking || item.thinkingSignature))
    || item.type === "toolCall")
}

// 观测某些只读流的 Pi 扩展吞掉的小体积 JSON 报错响应体，避免空成功掩盖限额或鉴权错误。
const said = new __m0["AsyncLocalStorage"]()
let watching = false

function watchFetch() {
  if (watching) return
  watching = true
  const previous = globalThis.fetch
  globalThis.fetch = Object.assign(function watchedFetch(input, init) {
    const store = said.getStore()
    const pending = previous(input, init)
    if (!store) return pending
    return pending.then(response => {
      if (/json|text\/plain/i.test(response.headers.get("content-type") ?? "")
        && Number(response.headers.get("content-length") ?? 0) <= 65536 && response.body) {
        store.body = response.clone().text().catch(() => "")
      }
      return response
    })
  }, previous)
}

async function whyOf(store) {
  if (!store?.body) return ""
  const text = await Promise.race([store.body, new Promise(resolve => setTimeout(() => resolve(""), 1000))])
  let parsed
  try { parsed = JSON.parse(text) } catch { return "" }
  const err = parsed?.error ?? parsed
  const msg = typeof err === "string" ? err : err?.message ?? err?.msg ?? parsed?.msg ?? parsed?.message ?? parsed?.detail
  if (typeof msg !== "string" || !msg) return ""
  const code = (typeof err === "object" ? err?.code : undefined) ?? parsed?.code
  return code === undefined || code === null || code === "" ? msg : `${msg} (${code})`
}

async function answer(events, { model, stream, res, seen }) {
  const iterator = events[Symbol.asyncIterator]()
  const first = []
  for (;;) {
    const next = await iterator.next()
    if (next.done) break
    first.push(next.value)
    const type = next.value.type
    if (type === "error") {
      const msg = next.value.error?.errorMessage || "the request failed"
      if (next.value.reason === "aborted") return failure(499, msg)
      const status = statusOf(res(), msg)
      const detail = status === 400 && !/prompt is too long/i.test(msg) && /context|too long|too many tokens/i.test(msg)
        ? "prompt is too long: " + msg : msg
      return failure(status, detail, keptHeaders(res()))
    }
    if (type !== "start") break
  }
  const last = first.at(-1)
  if (last?.type === "done" && emptyMessage(last.message)) {
    const why = await whyOf(seen)
    if (why) return failure(statusOf(res(), why), why, keptHeaders(res()))
  }
  const id = "msg_pi_" + Math.random().toString(36).slice(2, 14)
  async function* all() {
    yield* first
    for (;;) {
      const next = await iterator.next()
      if (next.done) return
      yield next.value
    }
  }
  if (!stream) {
    const content = []
    let stop = "end_turn"
    let usage = usageOf()
    for await (const event of all()) {
      if (event.type === "error") {
        const msg = event.error?.errorMessage || "the request failed"
        return failure(statusOf(res(), msg), msg, keptHeaders(res()))
      }
      if (event.type !== "done") continue
      for (const item of event.message.content ?? []) {
        if (item.type === "text" && item.text) content.push({ type: "text", text: item.text })
        else if (item.type === "thinking") {
          if (item.redacted) content.push({ type: "redacted_thinking", data: item.thinkingSignature ?? "" })
          else if (item.thinking || item.thinkingSignature) {
            content.push({ type: "thinking", thinking: item.thinking ?? "", signature: item.thinkingSignature ?? "" })
          }
        } else if (item.type === "toolCall") {
          keepSig(item.id, item.thoughtSignature)
          content.push({ type: "tool_use", id: item.id, name: item.name, input: item.arguments ?? {} })
        }
      }
      stop = STOP[event.reason] ?? "end_turn"
      usage = usageOf(event.message.usage)
    }
    return new Response(
      JSON.stringify({ id, type: "message", role: "assistant", model, content, stop_reason: stop, stop_sequence: null, usage }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    async start(controller) {
      const put = (type, data) => controller.enqueue(encoder.encode(sse(type, data)))
      put("message_start", {
        message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: startUsage(first) },
      })
      let index = -1
      const open = new Map()
      const begin = (ci, block) => {
        index += 1
        open.set(ci, index)
        put("content_block_start", { index, content_block: block })
        return index
      }
      const end = ci => {
        if (!open.has(ci)) return
        put("content_block_stop", { index: open.get(ci) })
        open.delete(ci)
      }
      try {
        for await (const event of all()) {
          switch (event.type) {
            case "text_start":
            case "thinking_start":
              break
            case "text_delta":
              if (!event.delta) break
              if (!open.has(event.contentIndex)) begin(event.contentIndex, { type: "text", text: "" })
              put("content_block_delta", { index: open.get(event.contentIndex), delta: { type: "text_delta", text: event.delta } })
              break
            case "text_end":
              end(event.contentIndex)
              break
            case "thinking_delta":
              if (!event.delta) break
              if (!open.has(event.contentIndex)) begin(event.contentIndex, { type: "thinking", thinking: "" })
              put("content_block_delta", { index: open.get(event.contentIndex), delta: { type: "thinking_delta", thinking: event.delta } })
              break
            case "thinking_end": {
              const part = event.partial?.content?.[event.contentIndex]
              if (part?.redacted) {
                end(event.contentIndex)
                if (part.thinkingSignature) begin(event.contentIndex, { type: "redacted_thinking", data: part.thinkingSignature })
                end(event.contentIndex)
                break
              }
              if (!open.has(event.contentIndex) && part?.thinkingSignature) begin(event.contentIndex, { type: "thinking", thinking: "" })
              if (open.has(event.contentIndex) && part?.thinkingSignature) {
                put("content_block_delta", { index: open.get(event.contentIndex), delta: { type: "signature_delta", signature: part.thinkingSignature } })
              }
              end(event.contentIndex)
              break
            }
            case "toolcall_end": {
              const call = event.toolCall
              keepSig(call.id, call.thoughtSignature)
              const blockIndex = begin(event.contentIndex, { type: "tool_use", id: call.id, name: call.name, input: {} })
              put("content_block_delta", { index: blockIndex, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.arguments ?? {}) } })
              end(event.contentIndex)
              break
            }
            case "done":
              for (const ci of [...open.keys()]) end(ci)
              put("message_delta", { delta: { stop_reason: STOP[event.reason] ?? "end_turn", stop_sequence: null }, usage: usageOf(event.message?.usage) })
              put("message_stop", {})
              break
            case "error": {
              for (const ci of [...open.keys()]) end(ci)
              const msg = event.error?.errorMessage || "the request failed"
              put("error", { error: { type: errorType(statusOf(res(), msg)), message: msg } })
              break
            }
          }
        }
      } catch (error) {
        put("error", { error: { type: "api_error", message: String(error?.message ?? error) } })
      }
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } })
}
exports.__esModule = true;
exports.contextOf = contextOf;
exports.levelOf = levelOf;
exports.statusOf = statusOf;
exports.failure = failure;
exports.said = said;
exports.watchFetch = watchFetch;
exports.answer = answer;
})();
});
__define("provider.mjs", function(module, exports, __require){
const __m0 = __require("./accounts.mjs");
const __m1 = __require("./login-prompts.mjs");
const __m2 = __require("./fetch.mjs");
const __m3 = __require("./login.mjs");
const __m4 = __require("./models.mjs");
const __m5 = __require("./gemini.mjs");
const __m6 = __require("./request.mjs");
const __m7 = __require("./catalog.mjs");
const __m8 = __require("./errors.mjs");
const __m9 = __require("./allowance.mjs");
const __m10 = __require("./wire.mjs");
const __m11 = __require("./concurrency.mjs");
const __m12 = __require("./diagnostics.mjs");
const __m13 = __require("./images.mjs");
const __m14 = __require("./login-policy.mjs");
const __m15 = __require("./reports.mjs");
const __m16 = __require("./usage-policy.mjs");
const __m17 = __require("./local-provider.mjs");
const __m18 = __require("./local-process.mjs");
return (async function(){





















function unsupported(message = "Plugin does not provide this capability") {
  return Object.assign(new Error(message), { code: "unsupported" })
}

function normalizePluginResponse(value) {
  if (value instanceof Response) return value
  if (!value || typeof value !== "object") return null
  const status = Number(value.status)
  if (!Number.isInteger(status) || status < 100 || status > 599) return null
  let headers
  try {
    headers = value.headers instanceof Headers ? new Headers(value.headers) : new Headers(value.headers ?? {})
  } catch {
    return null
  }
  if ([101, 204, 205, 304].includes(status)) return new Response(null, { status, headers })
  const body = value.body
  if (body instanceof ReadableStream || typeof body === "string" || body instanceof Uint8Array || body instanceof ArrayBuffer || body == null) {
    return new Response(body ?? null, { status, headers })
  }
  if (typeof value.arrayBuffer === "function" || typeof value.text === "function") {
    const stream = new ReadableStream({
      async start(controller) {
        try {
          const data = typeof value.arrayBuffer === "function"
            ? new Uint8Array(await value.arrayBuffer())
            : new TextEncoder().encode(String(await value.text()))
          if (data.byteLength > 0) controller.enqueue(data)
          controller.close()
        } catch (error) {
          controller.error(error)
        }
      },
    })
    return new Response(stream, { status, headers })
  }
  return null
}

async function conversation(provider, params, call) {
  await __m0["refresh"](provider)
  const auth = await __m0["getAuth"]()
  if (!auth) throw Object.assign(new Error("Account is signed out"), { signIn: "expired" })
  if (__m17["isLocalProvider"](provider)) __m18["checkLocalProxy"](provider, __m2["scope"].getStore())
  const modelID = params.wire_model || params.body?.model
  if (!modelID) throw new Error("Model is required")
  const model = await __m4["modelForRequest"](provider, modelID)
  await __m9["checkAllowance"](modelID)
  const protocol = __m4["protocolOf"](provider, model)
  const info = __m4["providerInfo"](provider)
  const options = await __m4["authOptions"](provider, info)
  let origin = options.baseURL || model.api?.url || model.provider?.api || provider.config.api || __m7["sdkDefault"](model.api?.npm || provider.config.npm)
  if (typeof origin !== "string" || !origin) throw new Error("Plugin did not declare an upstream address")
  if (protocol === "anthropic" && options.baseURL && /\/v1\/?$/.test(model.api?.url || "") && !/\/v1\/?$/.test(origin)) origin = origin.replace(/\/+$/, "") + "/v1"
  const suffix = protocol === "gemini" ? `models/${encodeURIComponent(model.api?.id || modelID)}:streamGenerateContent?alt=sse`
    : { anthropic: "messages", responses: "responses", chat: "chat/completions" }[protocol]
  const url = new URL(origin.replace(/\/+$/, "") + "/" + suffix)
  if (!["https:", "http:"].includes(url.protocol) && !__m17["localAddress"](provider, options, url)) throw new Error("Invalid upstream protocol")
  const nativeProtocol = params.native_protocol === "chat_completions" ? "chat" : params.native_protocol
  const native = nativeProtocol === protocol
  if (params.native_protocol && !native) throw unsupported("Account model protocol differs from the requested native protocol")
  const source = { ...params.body, stream: true }
  if (protocol === "anthropic" && model.variants?.[source.reasoning_effort]?.thinking) delete source.reasoning_effort
  const signatureSession = __m6["signatureScope"](provider, params)
  const body = native ? { ...source, model: model.api?.id || modelID } : protocol === "gemini" ? await __m5["geminiRequest"](source, signatureSession)
    : await __m10["rpc"]("script.protocol.request", { protocol, model: model.api?.id || modelID, body: source })
  __m6["variantOptions"](protocol, model, params.body?.reasoning_effort, body)
  __m17["localRequest"](provider, params, body)
  if (protocol === "chat") body.stream_options = { ...body.stream_options, include_usage: true }
  const headers = new Headers({ "content-type": "application/json", accept: provider.originalID === "joycode" ? "*/*" : "text/event-stream" })
  const key = options.apiKey || auth?.key
  if (key) headers.set(protocol === "gemini" ? "x-goog-api-key" : protocol === "anthropic" ? "x-api-key" : "authorization",
    protocol === "chat" || protocol === "responses" ? `Bearer ${key}` : key)
  if (protocol === "anthropic") headers.set("anthropic-version", "2023-06-01")
  for (const source of [options.headers, model.headers]) {
    for (const [name, value] of Object.entries(source ?? {})) headers.set(name, String(value))
  }
  __m6["pluginHeaders"](headers, params, source)
  const sessionID = params.session || ""
  const input = { sessionID, agent: "build", model: { ...model, id: modelID, providerID: provider.originalID || provider.id },
    provider: { source: "custom", info, options }, message: { id: "", sessionID, role: "user", time: { created: Date.now() }, agent: "build", model: { providerID: provider.originalID || provider.id, modelID } } }
  for (const hooks of provider.hooksForHeaders ?? [provider.hooks]) {
    if (typeof hooks["chat.headers"] !== "function") continue
    const output = { headers: {} }
    try { await hooks["chat.headers"](input, output) }
    catch (error) { console.error(__m12["safeMessage"](error)) }
    for (const [name, value] of Object.entries(output.headers)) headers.set(name, String(value))
  }
  call.signal.throwIfAborted()
  const context = __m2["scope"].getStore()
  context.chat = { origin: url.origin, pathname: url.pathname, trace: params.script_trace }
  const fetching = (options.fetch || fetch)(url.href, { method: "POST", headers, body: JSON.stringify(body), signal: call.signal })
  void Promise.resolve(fetching).then(response => {
    if (call.signal.aborted) void response?.body?.cancel().catch(() => {})
  }, () => {})
  let response = normalizePluginResponse(await __m2["untilCancelled"](fetching, call.signal))
  if (!response) throw new Error("Plugin did not return an HTTP response")
  response = await __m9["preserveRefreshableSignIn"](response, provider, auth)
  if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new Error("Upstream redirected without a compatible plugin redirect handler") }
  if (response.ok && !response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
    await response.body?.cancel()
    throw new Error("Upstream did not return the requested event stream")
  }
  await __m0["noteSignIn"](response.headers.get("x-magpie-sign-in"))
  await __m10["send"]({ id: call.id, event: "head", status: response.status,
    headers: { ...Object.fromEntries([...response.headers].filter(([name]) => name !== "set-cookie")),
      "x-agent2api-upstream-protocol": protocol,
      ...(native ? { "x-agent2api-native": params.native_protocol } : {}) }, upstream: "chat" })
  if (!response.ok) {
    const reader = response.body?.getReader()
    const parts = []
    let length = 0
    try {
      if (reader) for (;;) {
        const { value, done } = await __m2["untilCancelled"](reader.read(), call.signal)
        if (done) break
        length += value.byteLength
        if (length > 2 * 1024 * 1024) throw new Error("Upstream error body exceeded its limit")
        parts.push(Buffer.from(value))
      }
    } finally { await reader?.cancel().catch(() => {}) }
    await __m10["chunk"](call, Buffer.from(JSON.stringify(__m8["responseError"](response.status, Buffer.concat(parts).toString("utf8"), response.headers))))
    return null
  }
  const convert = response.ok && !native ? await __m10["rpc"]("script.stream.open", { protocol, model: modelID, session: signatureSession }) : null
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Upstream returned no response body")
  let count = 0
  try {
    for (;;) {
      const { value, done } = await __m2["untilCancelled"](reader.read(), call.signal)
      if (done) break
      count += value.byteLength
      if (!response.ok && count > 2 * 1024 * 1024) throw new Error("Upstream error body exceeded its limit")
      for (let start = 0; start < value.byteLength; start += __m10["MAX_CHUNK"]) {
        const part = value.subarray(start, start + __m10["MAX_CHUNK"])
        const bytes = convert ? Buffer.from((await __m10["rpc"]("script.stream.push", { id: convert.id, data: Buffer.from(part).toString("base64") })).data, "base64") : part
        await __m10["chunk"](call, bytes)
      }
    }
    if (convert) await __m10["chunk"](call, Buffer.from((await __m10["rpc"]("script.stream.push", { id: convert.id, finish: true })).data, "base64"))
  } finally {
    await reader.cancel().catch(() => {})
    if (convert) await __m10["rpc"]("script.stream.close", { id: convert.id }).catch(() => {})
    context.chat = null
  }
  return null
}

async function normalize(provider, params) {
  const source = params.source ?? {}
  const context = __m2["scope"].getStore()
  if (source.kind === "file_text" || source.kind === "file_base64") {
    let content = ""
    if (source.kind === "file_base64") {
      try { content = Buffer.from(String(source.content ?? ""), "base64").toString("utf8").replace(/^\uFEFF/, "") }
      catch { throw new Error("凭据文件无法按 UTF-8 文本解码") }
    } else {
      content = String(source.content ?? "").replace(/^\uFEFF/, "")
    }
    if (!content.trim() || content.includes("\0")) throw new Error("此脚本插件只接受有效的文本凭据文件")
    context.inputSecrets = [content]
    context.loginAuth = { key: content }
    const allMethods = __m14["loginMethods"](provider)
    const fileMethod = allMethods.find(method => method.type === "api" && method.file)
    const apiMethod = fileMethod || allMethods.find(method => method.type === "api" && !method.keyless)
    let result
    if (apiMethod && typeof apiMethod.authorize === "function") {
      const field = typeof apiMethod.file?.field === "string" ? apiMethod.file.field : (apiMethod.prompts?.[0]?.key || "key")
      const inputs = { [field]: content, ...(field !== "key" ? { key: content } : {}) }
      await __m14["validateInputs"](apiMethod, inputs)
      result = await apiMethod.authorize(inputs, { signal: context.signal, fileName: source.file_name })
    } else {
      result = await __m14["importCredential"](provider, content, { signal: context.signal })
    }
    if (result?.type !== "success") throw new Error(result?.error || "Plugin rejected the credentials")
    context.signal.throwIfAborted()
    return __m0["normalized"](provider.id, result, params.name, provider.hooks.auth?.single === true)
  }
  if (source.kind !== "manual") throw unsupported("Use the plugin's sign-in method to add this account")
  const payload = source.payload ?? {}
  if (payload.methodIndex === undefined) {
    const raw = JSON.stringify(payload)
    context.inputSecrets = Object.values(payload).filter(value => typeof value === "string" && value)
    const result = await __m14["importCredential"](provider, raw, { signal: context.signal })
    if (result?.type !== "success") throw new Error(result?.error || "Plugin rejected the credentials")
    context.signal.throwIfAborted()
    return __m0["normalized"](provider.id, result, params.name, provider.hooks.auth?.single === true)
  }
  const method = __m14["loginMethods"](provider).find(method => method.methodIndex === payload.methodIndex)
  if (method?.type !== "api") throw unsupported("Select an API key method declared by this plugin")
  const inputs = payload.inputs ?? {}
  context.inputSecrets = Object.values(inputs).filter(value => typeof value === "string" && value)
  if (typeof inputs.key === "string") context.loginAuth = { key: inputs.key }
  await __m14["validateInputs"](method, inputs)
  const synthesizedKey = Boolean(__m1["keyPrompt"](method))
  const rawKey = typeof inputs.key === "string" ? inputs.key.trim() : ""
  if (synthesizedKey && !rawKey) throw new Error("请填写 API Key")
  const isJsonKey = rawKey.startsWith("{") || rawKey.startsWith("[")
  const cleanInputs = { ...inputs }
  if (method.file?.field) delete cleanInputs[method.file.field]
  if (isJsonKey || synthesizedKey) delete cleanInputs.key
  const authorizeInputs = synthesizedKey && (method.prompts?.length || typeof method.ask === "function")
    ? Object.fromEntries(Object.entries(inputs).filter(([name]) => name !== "key"))
    : inputs
  const result = typeof method.authorize === "function"
    ? await method.authorize(authorizeInputs, { signal: context.signal })
    : (isJsonKey || (provider.originalID || provider.id) === "commandcode-plan")
      ? await __m14["importCredential"](provider, inputs.key, { signal: context.signal, inputs })
      : { type: "success", key: rawKey, metadata: cleanInputs }
  if (result?.type !== "success") throw new Error(result?.error || "Plugin rejected the credentials")
  context.signal.throwIfAborted()
  if (!("refresh" in result)) {
    result.metadata = { ...cleanInputs, ...result.metadata }
    if (!("key" in result)) {
      if (rawKey && !isJsonKey) result.key = rawKey
      else throw new Error("Plugin returned no API key")
    }
  }
  return __m0["normalized"](provider.id, result, params.name, provider.hooks.auth?.single === true)
}

const USAGE_CATALOG_WARM_TIMEOUT_MS = 2000

async function warmUsageModels(provider) {
  if (!__m17["isLocalProvider"](provider) || typeof provider.hooks.provider?.models !== "function") return
  const account = String(__m2["scope"].getStore()?.account ?? "")
  if (!provider.usageCatalogWarmed) provider.usageCatalogWarmed = new Set()
  if (provider.usageCatalogWarmed.has(account)) return
  const controller = new AbortController()
  let timer = null
  try {
    const auth = await __m0["getAuth"]()
    if (!auth) return
    provider.usageCatalogWarmed.add(account)
    const work = Promise.resolve(
      provider.hooks.provider.models(structuredClone(__m4["providerInfo"](provider)), { auth, signal: controller.signal }),
    )
    await Promise.race([
      work.catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          resolve()
        }, USAGE_CATALOG_WARM_TIMEOUT_MS)
      }),
    ])
  } catch {
    // Usage display still falls back to pool windows when model discovery is unavailable.
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function dispatch(provider, method, params, call) {
  if (__m17["isLocalProvider"](provider)) call.localProvider = provider
  if (["conversation", "images.generate", "images.edit", "models.list", "models.refresh", "reasoning_patch"].includes(method)) await __m4["restoreModels"](provider)
  switch (method) {
    case "provider.info": return __m4["metadata"](provider)
    case "conversation": {
      const release = await __m11["acquire"](provider)
      try { return await conversation(provider, params, call) } finally { release() }
    }
    case "images.capabilities": {
      const enabled = !__m17["isLocalProvider"](provider)
      return { generation: enabled, editing: enabled }
    }
    case "images.generate":
    case "images.edit": {
      const release = await __m11["acquire"](provider)
      const operation = method === "images.edit" ? "edit" : "generate"
      try {
        return await __m13["forwardImages"](provider, operation, params, call, {
          normalizePluginResponse,
          pluginHeaders: __m6["pluginHeaders"],
          untilCancelled: __m2["untilCancelled"],
          localAddress: __m17["localAddress"],
        })
      } finally { release() }
    }
    case "models.list": return __m4["warmCatalogs"](provider)
    case "models.refresh": { await __m4["warmCatalogs"](provider); return __m4["refreshModels"](provider) }
    case "models.meta": return __m4["listModels"](provider).meta
    case "token.ensure": { const auth = await __m0["refresh"](provider); return auth?.access || auth?.key || "" }
    case "token.refresh": { const auth = await __m0["refresh"](provider, true); return auth?.access || auth?.key || "" }
    case "token.expiring": {
      const auth = await __m0["getAuth"]()
      const requested = Number.isFinite(params?.minLeadMs) && params.minLeadMs > 0 ? params.minLeadMs : 0
      const lead = Math.max(__m0["refreshLead"](provider), requested)
      return auth?.type === "oauth" && Number.isFinite(auth.expires) && auth.expires > 0
        && provider.hooks.auth?.keepAlive !== false && auth.expires <= Date.now() + lead
    }
    case "usage.query": {
      if (typeof provider.hooks.auth?.usage !== "function") throw unsupported()
      await __m0["refresh"](provider)
      await warmUsageModels(provider)
      const context = __m2["scope"].getStore()
      context.emptyUsage = null
      const value = __m16["compatibleUsageResult"](await provider.hooks.auth.usage(__m0["getAuth"], structuredClone(__m4["providerInfo"](provider))), context)
      await __m0["noteSignIn"](value?.signIn)
      const report = __m15["usageReport"](value, provider.id)
      if (context.account) await __m10["rpc"]("store.ledger_put", { account: context.account, kind: "magpieUsage", value: { at: Date.now(), report } })
      return report
    }
    case "checkin.claim": {
      if (typeof provider.hooks.auth?.checkin !== "function") throw unsupported()
      await __m0["refresh"](provider)
      return __m15["checkinReport"](await provider.hooks.auth.checkin(__m0["getAuth"], structuredClone(__m4["providerInfo"](provider))))
    }
    case "account.normalize": return normalize(provider, params)
    case "account.view": return __m0["publicAccount"](params.secret)
    case "account.identity": return { identity: __m0["normalized"](provider.id, params.secret, undefined, provider.hooks.auth?.single === true).identity }
    case "login.start": return __m3["start"](provider, params)
    case "login.poll": return __m3["poll"](provider, params.flow)
    case "login.callback": return __m3["callback"](provider, params)
    case "login.cancel": return __m3["cancel"](provider, params.flow)
    case "admin.action":
      if (params.action === "auth.methods") return __m3["methods"](provider, params.payload?.locale)
      if (params.action === "auth.prompts") return __m1["resolvePrompts"](provider, params.payload ?? {})
      throw unsupported()
    case "classify": return __m8["classify"](params.status, params.body, provider.originalID || provider.id)
    case "is_error_response": return params.status < 200 || params.status >= 300
    case "refusal_markers": return { finishes: [], markers: [] }
    case "retry_advice": return null
    case "error.policy": return __m17["localErrorPolicy"](provider)
    case "cooldown_models": return { models: [] }
    case "reasoning_patch": return Object.hasOwn(provider.models[params.model]?.variants ?? {}, params.level)
      ? { action: "set", field: "reasoning_effort", value: params.level }
      : { action: "skip", reason: "插件模型未声明该思考档位" }
    default: throw unsupported(`Unsupported plugin operation: ${method}`)
  }
}
exports.__esModule = true;
exports.safeMessage = __m12["safeMessage"];
exports.dispatch = dispatch;
})();
});
__define("reports.mjs", function(module, exports, __require){
const __m0 = __require("./diagnostics.mjs");
return (async function(){

const number = value => typeof value === "number" && Number.isFinite(value) ? value : null
function timestamp(value) {
  const raw = typeof value === "string" ? Date.parse(value) : number(value)
  const time = typeof value === "number" && raw > 0 && raw < 1e11 ? raw * 1000 : raw
  return Number.isFinite(time) && time > 0 && time <= 8.64e15 ? Math.round(time) : null
}
const text = value => typeof value === "string" && value ? __m0["safeMessage"](value).slice(0, 2000) : ""

const BALANCE_STRING_RE = /^([+-])?\s*(?:(US\$|HK\$|NT\$|CN¥|[$¥￥€£])\s*)?([+-])?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?:\s*([^\d/\-+~·:|,;()（）\s][^\d/\-+~·:|,;()（）]*))?$/
const PERCENT_UNIT_RE = /^(?:%|percent(?:age)?)$/i
const MAGNITUDE_UNIT_RE = /^(?:[kKmMbB](?:$|\s)|[十百千万亿])/

function parseBalance(value) {
  const direct = number(value)
  if (direct !== null) return { available: direct, unit: "" }
  if (typeof value !== "string") return { available: null, unit: "" }
  if (!value.trim()) return { available: null, unit: "" }
  const raw = text(value).trim()
  if (!raw) return { available: null, unit: "" }
  const match = raw.match(BALANCE_STRING_RE)
  if (!match) return { available: null, unit: "" }
  const [, leadingSign, prefix = "", innerSign, digits, rawSuffix = ""] = match
  if (leadingSign && innerSign) return { available: null, unit: "" }
  const suffix = rawSuffix.trim()
  const unit = suffix || prefix
  if (unit && (PERCENT_UNIT_RE.test(unit) || MAGNITUDE_UNIT_RE.test(unit))) {
    return { available: null, unit: "" }
  }
  const sign = leadingSign || innerSign || ""
  const parsed = Number(`${sign}${digits.replace(/,/g, "")}`)
  return Number.isFinite(parsed) ? { available: parsed, unit } : { available: null, unit: "" }
}

const WINDOW_DISPLAY = { "5h": "5 小时", daily: "每日", weekly: "每周", monthly: "每月" }
const WINDOW_SPAN = { "5h": 5 * 3600, daily: 24 * 3600, weekly: 7 * 24 * 3600, monthly: 30 * 24 * 3600 }

function windowCode(name, span) {
  const raw = text(name)
  if (/^(?:5h|5\s*hours?|five[_ -]?hours?|five_hour)$/i.test(raw)) return "5h"
  if (/^(?:daily|day|24h|24\s*hours?|1\s*day)$/i.test(raw)) return "daily"
  if (/^(?:weekly|week|7d|7\s*days?|seven[_ -]?days?)$/i.test(raw)) return "weekly"
  if (/^(?:monthly|month|30d|30\s*days?|1\s*month)$/i.test(raw)) return "monthly"
  if (!raw && span !== null && span > 0) {
    if (span === 5 * 3600) return "5h"
    if (span === 24 * 3600) return "daily"
    if (span === 7 * 24 * 3600) return "weekly"
    if (span >= 28 * 86400 && span <= 31 * 86400) return "monthly"
  }
  return raw
}

function poolRank(name) {
  if (!name) return 4
  if (/\d/.test(name)) return 3
  const lower = name.toLowerCase()
  if (lower.startsWith("gemini")) return 0
  if (lower.includes("claude")) return 1
  return 2
}

function sortPoolWindows(windows) {
  const groupOrder = new Map()
  for (const row of windows) {
    if (!groupOrder.has(row.group)) groupOrder.set(row.group, groupOrder.size)
  }
  return windows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const rankDiff = poolRank(left.row.group) - poolRank(right.row.group)
      if (rankDiff !== 0) return rankDiff
      const groupDiff = (groupOrder.get(left.row.group) ?? 0) - (groupOrder.get(right.row.group) ?? 0)
      if (groupDiff !== 0) return groupDiff
      const spanLeft = WINDOW_SPAN[left.row.window] ?? (left.row.span > 0 ? left.row.span : Number.POSITIVE_INFINITY)
      const spanRight = WINDOW_SPAN[right.row.window] ?? (right.row.span > 0 ? right.row.span : Number.POSITIVE_INFINITY)
      if (spanLeft !== spanRight) return spanLeft - spanRight
      return left.index - right.index
    })
    .map(({ row }) => row)
}

function parseWindowMetrics(row) {
  const used = number(row.used), amount = number(row.amount), limit = number(row.limit), balance = number(row.balance)
  const remaining = balance ?? (amount !== null && limit !== null ? Math.max(0, limit - amount) : null)
  const percent = used ?? (amount !== null && limit !== null && limit > 0 ? amount / limit * 100 : null)
  const remainingPercent = percent === null ? null : Math.max(0, Math.min(100, Math.round((100 - percent) * 1e6) / 1e6))
  const resetSecs = number(row.resetSecs)
  const resetsAt = timestamp(row.resetsAt) || (resetSecs > 0 ? Math.round(Date.now() + resetSecs * 1000) : null)
  const span = number(row.span)
  const models = Array.isArray(row.models) ? row.models.filter(value => typeof value === "string") : []
  const notModels = Array.isArray(row.notModels) ? row.notModels.filter(value => typeof value === "string") : []
  return { used: percent, remaining, limit, balance, remainingPercent, resetsAt, resetSecs, span, models, notModels }
}

function buildQuotaSources(windows, providerId) {
  if (!providerId) return []
  return windows
    .filter(row => !row.aside && (row.remainingPercent !== null || row.remaining !== null || row.unlimited))
    .map(row => {
      const unit = row.unit || (row.remainingPercent !== null && row.remaining === null ? "%" : "")
      const source = {
        id: `window:${row.key}`.slice(0, 512),
        label: row.label,
        provider: providerId,
        unit,
        remaining: row.remaining,
        total: row.limit,
        used: row.remaining !== null && row.limit !== null ? Math.max(0, row.limit - row.remaining) : null,
        remainingPercent: row.remainingPercent,
        unlimited: row.unlimited,
        models: row.models,
      }
      if (Number.isInteger(row.resetsAt) && row.resetsAt > 0) source.resetsAt = row.resetsAt
      if (Number.isInteger(row.expiresAt) && row.expiresAt > 0) source.expiresAt = row.expiresAt
      if (row.expiresAmount !== null && row.expiresAmount >= 0) source.expiresAmount = row.expiresAmount
      return source
    })
}

const EFFORT_ID_RE = /[-_](?:extra[-_]?low|xlow|minimal|xhigh|medium|high|low)$/i
const EFFORT_ANY_ID_RE = /[-_](?:extra[-_]?low|xlow|minimal|xhigh|medium|high|low|max)$/i
const EFFORT_PAREN_NAME_RE = /\s*[（(]\s*(?:extra[- ]?low|xlow|minimal|xhigh|medium|high|low|max)\s*[)）]$/i
const EFFORT_WORD_NAME_RE = /\s+(?:extra[- ]?low|xlow|minimal|xhigh|medium|high|low)$/i
const EFFORT_ANY_WORD_NAME_RE = /\s+(?:extra[- ]?low|xlow|minimal|xhigh|medium|high|low|max)$/i

function stripEffort(value, re, trimTrailingHyphen = false) {
  let next = value.replace(re, "")
  if (trimTrailingHyphen) next = next.replace(/[-_]+$/, "")
  else next = next.trimEnd()
  return next && next !== value ? { value: next, stripped: true } : { value, stripped: false }
}

function preferModelQuota(existing, incoming) {
  const ep = existing.remainingPercent, ip = incoming.remainingPercent
  if (ep === null && ip !== null) return true
  if (ep !== null && ip === null) return false
  if (ep !== null && ip !== null) {
    if (ip + 1e-6 < ep) return true
    if (Math.abs(ip - ep) > 1e-6) return false
  }
  if (!existing.window && incoming.window) return true
  if (existing.window && !incoming.window) return false
  if (existing.resetsAt == null && incoming.resetsAt != null) return true
  if (existing.resetsAt != null && incoming.resetsAt != null) return incoming.resetsAt < existing.resetsAt
  return false
}

function collapseModelQuotas(rows) {
  if (!rows.length) return []
  const idCounts = new Map()
  const nameCounts = new Map()
  for (const row of rows) {
    const idKey = stripEffort(row.id, EFFORT_ANY_ID_RE, true).value.toLowerCase()
    const nameKey = stripEffort(stripEffort(row.name, EFFORT_PAREN_NAME_RE).value, EFFORT_ANY_WORD_NAME_RE).value.toLowerCase()
    idCounts.set(idKey, (idCounts.get(idKey) ?? 0) + 1)
    if (nameKey) nameCounts.set(nameKey, (nameCounts.get(nameKey) ?? 0) + 1)
  }
  const merged = []
  const byId = new Map()
  const byGroupName = new Map()
  for (const row of rows) {
    const paren = stripEffort(row.name, EFFORT_PAREN_NAME_RE)
    const maxIdKey = stripEffort(row.id, EFFORT_ANY_ID_RE, true).value.toLowerCase()
    const maxNameKey = stripEffort(paren.value, EFFORT_ANY_WORD_NAME_RE).value.toLowerCase()
    const allowMax = paren.stripped || (idCounts.get(maxIdKey) ?? 0) > 1 || (maxNameKey ? (nameCounts.get(maxNameKey) ?? 0) > 1 : false)
    const idRes = stripEffort(row.id, allowMax ? EFFORT_ANY_ID_RE : EFFORT_ID_RE, true)
    const nameRes = paren.stripped ? paren : stripEffort(row.name, allowMax || idRes.stripped ? EFFORT_ANY_WORD_NAME_RE : EFFORT_WORD_NAME_RE)
    const id = idRes.value
    const name = row.name.toLowerCase() === row.id.toLowerCase() ? id : nameRes.value
    const idKey = id.toLowerCase()
    const nameKey = name ? `${row.group.toLowerCase()}::${name.toLowerCase()}` : ""
    const barePriority = idRes.stripped ? 1 : 0
    const next = { ...row, id, name, barePriority }
    const idx = byId.get(idKey) ?? (nameKey ? byGroupName.get(nameKey) : undefined)
    if (idx === undefined) {
      byId.set(idKey, merged.length)
      if (nameKey) byGroupName.set(nameKey, merged.length)
      merged.push(next)
      continue
    }
    const existing = merged[idx]
    if (next.barePriority < existing.barePriority) {
      existing.id = next.id
      existing.name = next.name
      existing.barePriority = next.barePriority
    }
    if (preferModelQuota(existing, next)) {
      existing.window = next.window
      existing.remainingPercent = next.remainingPercent
      if (next.resetsAt !== undefined) existing.resetsAt = next.resetsAt
      else delete existing.resetsAt
      if (next.view !== undefined) existing.view = next.view
      else delete existing.view
    } else {
      if (!existing.window && next.window) existing.window = next.window
      if (existing.resetsAt == null && next.resetsAt != null) existing.resetsAt = next.resetsAt
    }
    if (!existing.group && next.group) existing.group = next.group
    byId.set(idKey, idx)
    if (nameKey) byGroupName.set(nameKey, idx)
  }
  return merged.map(({ barePriority: _barePriority, ...rest }) => rest)
}

function usageReport(value, providerId = "") {
  if (!value || typeof value !== "object") throw new Error("Plugin returned no usage information")
  const rawWindows = (Array.isArray(value.windows) ? value.windows : []).filter(row => row && typeof row === "object")
  const hasPools = rawWindows.some(row => text(row.pool) && !text(row.model) && !text(row.family))
  const hasSummaryRows = rawWindows.some(row => !text(row.model) && !text(row.family))
  const splitModels = hasPools || (hasSummaryRows && rawWindows.some(row => text(row.model) && text(row.family)))
  const seenKeys = new Set()
  let windows = []
  const modelQuotas = []
  for (const row of rawWindows) {
    const model = text(row.model)
    const pool = text(row.pool)
    const family = text(row.family)
    const metrics = parseWindowMetrics(row)
    if (splitModels && model) {
      const code = windowCode(text(row.window), metrics.span)
      const display = text(row.display)
      modelQuotas.push({
        id: model,
        name: text(row.name) || model,
        group: text(row.group) || pool || family,
        window: code,
        remainingPercent: metrics.remainingPercent,
        ...(metrics.resetsAt !== null ? { resetsAt: metrics.resetsAt } : {}),
        ...(display ? { view: display } : {}),
      })
      continue
    }
    const rawName = text(row.name)
    const group = text(row.group) || pool
    const isPoolRow = Boolean(pool && !model && !family)
    const code = windowCode(text(row.window) || rawName, metrics.span) || "Allowance"
    const displayName = WINDOW_DISPLAY[code] || rawName || "Allowance"
    const label = group ? `${group} · ${displayName}` : (rawName || "Allowance")
    // 无 group 的窗口改用稳定窗口名派生 key，避免可选窗口出现/消失导致源 id 按下标漂移（#1027）。
    const stableWindow = rawName.trim() || code || "Allowance"
    const baseKey = group ? `${group}:${code}` : `script:${stableWindow}`
    let key = baseKey
    if (seenKeys.has(key)) {
      let seq = 2
      while (seenKeys.has(`${baseKey}-${seq}`)) seq += 1
      key = `${baseKey}-${seq}`
    }
    seenKeys.add(key)
    windows.push({
      key,
      label,
      window: code,
      group,
      remainingPercent: metrics.remainingPercent,
      remaining: metrics.remaining,
      limit: metrics.limit,
      unit: text(row.unit),
      resetsAt: metrics.resetsAt,
      unlimited: row.unlimited === true,
      resetSecs: metrics.resetSecs,
      span: metrics.span,
      model,
      models: metrics.models,
      notModels: metrics.notModels,
      balance: metrics.balance,
      used: metrics.used,
      // 仅用于展示的池窗口保留 routingAside 给本地选路跳过，界面上仍按真实读数呈现。
      ...(isPoolRow ? { aside: false, ...(row.aside === true ? { routingAside: true } : {}) } : { aside: row.aside === true }),
      expiresAt: timestamp(row.runsOutAt),
      expiresAmount: number(row.runsOut),
      ...(text(row.display) ? { view: text(row.display) } : {}),
    })
  }
  if (hasPools) windows = sortPoolWindows(windows)
  const hasReadings = !!windows.length || value.balance != null || value.plan != null
  if (value.signIn === "expired" || value.error && !hasReadings) {
    throw Object.assign(new Error(text(value.error) || "登录已过期，请重新登录"), { signIn: value.signIn })
  }
  const balanceView = value.balance == null ? null : text(String(value.balance))
  const parsedBalance = parseBalance(value.balance)
  const explicitUnit = typeof value.unit === "string" && value.unit.trim() ? text(value.unit).trim() : ""
  const balanceUnit = explicitUnit || parsedBalance.unit
  const percentOnly = value.balance == null && windows.length > 0
    && windows.some(row => row.remainingPercent !== null)
    && windows.every(row => row.remaining === null && row.limit === null && !row.unit && !row.unlimited)
  const unit = percentOnly ? "%" : balanceUnit
  const quotaSources = buildQuotaSources(windows, text(providerId))
  const collapsedModelQuotas = collapseModelQuotas(modelQuotas)
  const empty = value.empty === true && !hasReadings && !value.error
  return {
    success: true,
    windows,
    ...(collapsedModelQuotas.length ? { modelQuotas: collapsedModelQuotas } : {}),
    ...(unit ? { unit } : {}),
    ...(quotaSources.length ? { quotaSources } : {}),
    user: text(value.user),
    signIn: text(value.signIn),
    resets: value.resets && typeof value.resets === "object" ? value.resets : null,
    subscription: value.plan ? { planName: text(value.plan), expiresAt: timestamp(value.until), renew: text(value.renew) } : null,
    available: parsedBalance.available,
    availableView: balanceView,
    balanceView,
    warnings: value.error ? [text(value.error)] : [],
    ...(empty ? { empty: true, emptyText: text(value.emptyText) } : {}),
  }
}

function checkinReport(value) {
  if (!value || typeof value !== "object") throw new Error("Plugin returned no check-in result")
  if (!["claimed", "done", "inactive", "ineligible", "captcha", "failed"].includes(value.outcome)) throw new Error("插件返回的签到状态无效")
  const at = Date.now()
  const until = timestamp(value.until)
  const hold = until && until > at && until <= at + 7 * 86400_000 ? until : null
  return { outcome: value.outcome,
    message: text(value.message),
    credit: number(value.credit) !== null ? String(value.credit) : typeof value.credit === "string" ? text(value.credit) : null,
    streak: Number.isSafeInteger(value.streak) && value.streak >= 0 && value.streak <= 4294967295 ? value.streak : null,
    ...(hold ? { until: hold } : {}),
    ...(timestamp(value.retryAt) ? { retryAt: timestamp(value.retryAt) } : {}),
  }
}
exports.__esModule = true;
exports.timestamp = timestamp;
exports.usageReport = usageReport;
exports.checkinReport = checkinReport;
})();
});
__define("request.mjs", function(module, exports, __require){
const __m0 = __require("node:crypto");
return (async function(){

function pluginHeaders(headers, params, body) {
  const source = new Headers(params.headers || {})
  if (params.session) headers.set("x-magpie-session", params.session)
  const subagent = source.get("x-claude-code-agent-id")
  if (subagent) headers.set("x-magpie-subagent", subagent)
  if (params.fallback === true) headers.set("x-magpie-fallback", "1")
  const parts = value => typeof value === "string" ? value : Array.isArray(value)
    ? value.map(part => typeof part?.text === "string" ? part.text : "").join("\n") : ""
  const contents = [parts(body.system), parts(body.instructions),
    ...(body.messages ?? []).filter(message => message.role === "system" || message.role === "developer").map(message => parts(message.content))].join("\n")
  const work = /(?:Working directory|Current working directory|cwd|工作目录):\s*([^\r\n<]+)/i.exec(contents)?.[1]?.trim()
  if (work && work.length <= 4096) headers.set("x-magpie-work-dir", encodeURIComponent(work))
  const git = /(?:Is a git repository|Is directory a git repo):\s*(true|false|yes|no)/i.exec(contents)?.[1]
  if (git) headers.set("x-magpie-work-git", /true|yes/i.test(git) ? "yes" : "no")
}

function signatureScope(provider, params) {
  const headers = params.headers || {}
  return __m0["createHash"]("sha256").update(JSON.stringify([provider.id, params.account, params.session || "",
    headers.authorization || headers["x-api-key"] || ""])).digest("hex")
}

function variantOptions(protocol, model, level, body) {
  const variant = model?.variants?.[level]
  const options = { ...model?.options, ...(variant && typeof variant === "object" ? variant : {}) }
  if (protocol === "gemini") {
    body.generationConfig ??= {}
    if (options.thinkingConfig) body.generationConfig.thinkingConfig = options.thinkingConfig
    for (const key of ["temperature", "topK", "topP", "maxOutputTokens", "responseModalities", "mediaResolution"]) {
      if (options[key] !== undefined) body.generationConfig[key] = options[key]
    }
    if (options.safetySettings) body.safetySettings = options.safetySettings
  } else if (protocol === "anthropic") {
    if (options.thinking) body.thinking = options.thinking
    if (options.effort) body.output_config = { ...body.output_config, effort: options.effort }
    for (const key of ["topK", "topP", "temperature"]) if (options[key] !== undefined) body[{ topK: "top_k", topP: "top_p", temperature: "temperature" }[key]] = options[key]
    if (body.thinking?.type !== "disabled" && body.thinking) { delete body.temperature; delete body.top_p }
  } else if (protocol === "responses") {
    if (options.reasoningEffort) body.reasoning = { ...body.reasoning, effort: options.reasoningEffort }
    if (options.reasoningSummary) body.reasoning = { ...body.reasoning, summary: options.reasoningSummary }
  } else {
    if (options.reasoningEffort) body.reasoning_effort = options.reasoningEffort
    if (options.chatTemplateKwargs) body.chat_template_kwargs = options.chatTemplateKwargs
  }
  if (model.temperature === false || model.capabilities?.temperature === false) {
    delete body.temperature; delete body.top_p
    if (body.generationConfig) { delete body.generationConfig.temperature; delete body.generationConfig.topP }
  }
  return body
}
exports.__esModule = true;
exports.pluginHeaders = pluginHeaders;
exports.signatureScope = signatureScope;
exports.variantOptions = variantOptions;
})();
});
__define("usage-policy.mjs", function(module, exports, __require){
return (async function(){const JOYCODE_EMPTY_ERROR = "JoyCode 暂未返回额度数据"

function observeUsageResponse(response, url, context) {
  if (context.provider !== "joycode" || context.action !== "usage.query"
    || url.origin !== "https://api-ai.jd.com" || url.pathname !== "/api"
    || url.searchParams.get("functionId") !== "get_newpoint_ide") return response

  const parse = response.json.bind(response)
  // 复用插件本次读取的 JSON，不额外查询或复制响应流；只记录明确的空额度结果。
  response.json = async () => {
    context.emptyUsage = null
    const value = await parse()
    const data = value?.data
    if (response.ok && [0, "0"].includes(value?.code) && !value.error && value.success !== false
      && !data?.error && Array.isArray(data?.usageItems) && data.usageItems.length === 0
      && typeof data.emptyText === "string" && data.emptyText.trim()) {
      context.emptyUsage = data.emptyText.trim().slice(0, 2000)
    }
    return value
  }
  return response
}

function compatibleUsageResult(value, context) {
  if (context?.provider !== "joycode" || context.action !== "usage.query" || !context.emptyUsage
    || value?.error !== JOYCODE_EMPTY_ERROR || value.signIn !== "kept"
    || !Array.isArray(value.windows) || value.windows.length > 0
    || value.balance != null || value.plan != null) return value
  return { windows: [], empty: true, emptyText: context.emptyUsage }
}
exports.__esModule = true;
exports.observeUsageResponse = observeUsageResponse;
exports.compatibleUsageResult = compatibleUsageResult;
})();
});
__define("websocket.mjs", function(module, exports, __require){
const __m0 = __require("node:crypto");
const __m1 = __require("./wire.mjs");
const __m2 = __require("./fetch.mjs");
return (async function(){



const MAX_MESSAGE = 2 * 1024 * 1024
const MAX_BUFFERED = 8 * 1024 * 1024

class GatewayWebSocket extends EventTarget {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  onopen = null
  onmessage = null
  onerror = null
  onclose = null
  #id = __m0["randomUUID"]()
  #url
  #protocol = ""
  #state = 0
  #binaryType = "blob"
  #buffered = 0
  #tail = Promise.resolve()
  #context
  #timer
  #abort
  #dispose

  constructor(address, protocolsOrOptions, options = {}) {
    super()
    const url = new URL(String(address))
    if (url.protocol === "http:") url.protocol = "ws:"
    if (url.protocol === "https:") url.protocol = "wss:"
    if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.hash) throw new DOMException("Invalid WebSocket URL", "SyntaxError")
    if (protocolsOrOptions && typeof protocolsOrOptions === "object" && !Array.isArray(protocolsOrOptions)) {
      options = protocolsOrOptions
      protocolsOrOptions = options.protocols
    }
    const protocols = protocolsOrOptions === undefined ? [] : typeof protocolsOrOptions === "string" ? [protocolsOrOptions] : protocolsOrOptions
    if (!Array.isArray(protocols) || protocols.length > 32 || new Set(protocols).size !== protocols.length
      || protocols.some(value => typeof value !== "string" || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value) || value.length > 256)) {
      throw new DOMException("Invalid WebSocket protocols", "SyntaxError")
    }
    if (options.proxy !== undefined || options.tls !== undefined || options.rejectUnauthorized !== undefined || options.perMessageDeflate) {
      throw new Error("WebSocket proxy and TLS settings are managed by the gateway")
    }
    const context = __m2["scope"].getStore()
    if (!context || context.closed) throw new Error("Plugin WebSocket requires an active request")
    context.signal.throwIfAborted()
    const headers = new Headers(options.headers)
    if (context.userAgent) headers.set("user-agent", context.userAgent)
    for (const name of ["x-panel-token", "x-magpie-work-dir", "x-magpie-work-git", "x-magpie-fallback", "x-magpie-session", "x-magpie-subagent"]) headers.delete(name)
    this.#context = context
    this.#url = url.href
    this.#abort = () => this.#finish(1006, "", false)
    this.#dispose = () => this.#finish(1001, "", false)
    context.signal.addEventListener("abort", this.#abort, { once: true })
    context.sockets.add(this.#dispose)
    void this.#run(protocols, Object.fromEntries(headers)).catch(() => this.#fail())
  }

  get CONNECTING() { return 0 }
  get OPEN() { return 1 }
  get CLOSING() { return 2 }
  get CLOSED() { return 3 }
  get url() { return this.#url }
  get protocol() { return this.#protocol }
  get extensions() { return "" }
  get readyState() { return this.#state }
  get bufferedAmount() { return this.#buffered }
  get binaryType() { return this.#binaryType }
  set binaryType(value) { if (["blob", "arraybuffer", "nodebuffer"].includes(value)) this.#binaryType = value }

  #emit(event) {
    __m2["scope"].run(this.#context, () => {
      const handler = this[`on${event.type}`]
      if (typeof handler === "function") {
        try { handler.call(this, event) } catch { console.error("Plugin WebSocket event handler failed") }
      }
      this.dispatchEvent(event)
    })
  }

  async #run(protocols, headers) {
    const opening = __m1["rpc"]("script.ws.open", { id: this.#id, url: this.#url, protocols, headers, proxy: this.#context.proxy ?? null })
    let head
    try { head = await __m2["untilCancelled"](opening, this.#context.signal) }
    catch (error) {
      void opening.then(() => __m1["rpc"]("script.ws.abort", { id: this.#id })).catch(() => {})
      throw error
    }
    if (this.#state !== 0) { await __m1["rpc"]("script.ws.abort", { id: this.#id }).catch(() => {}); return }
    this.#protocol = head.protocol || ""
    this.#state = 1
    this.#emit(new Event("open"))
    while (this.#state !== 3) {
      const part = await __m2["untilCancelled"](__m1["rpc"]("script.ws.read", { id: this.#id }), this.#context.signal)
      if (this.#state === 3) return
      if (part.type === "pending") continue
      if (part.type === "close") { this.#finish(part.code, part.reason || "", part.clean === true); return }
      if (part.type === "error") { this.#fail(); return }
      if (this.#state !== 1) continue
      let data = part.data
      if (part.type === "binary") {
        const bytes = Buffer.from(part.data, "base64")
        data = this.#binaryType === "nodebuffer" ? bytes : this.#binaryType === "arraybuffer"
          ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : new Blob([bytes])
      }
      this.#emit(new MessageEvent("message", { data, origin: new URL(this.#url).origin }))
    }
  }

  send(value) {
    if (this.#state === 0) throw new DOMException("WebSocket is not open", "InvalidStateError")
    if (this.#state !== 1) return
    let data
    let size
    let type
    if (typeof value === "string") { type = "text"; data = value; size = Buffer.byteLength(value) }
    else if (value instanceof Blob) { type = "binary"; data = value; size = value.size }
    else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      type = "binary"
      data = Buffer.from(value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
      size = data.byteLength
    } else { type = "text"; data = String(value); size = Buffer.byteLength(data) }
    if (size > MAX_MESSAGE || this.#buffered + size > MAX_BUFFERED) {
      this.#fail()
      throw new Error("WebSocket send buffer exceeded its limit")
    }
    this.#buffered += size
    this.#tail = this.#tail.then(async () => {
      if (this.#state === 3) return
      if (data instanceof Blob) data = Buffer.from(await data.arrayBuffer())
      await __m1["rpc"]("script.ws.send", { id: this.#id, type, data: type === "binary" ? data.toString("base64") : data })
    }).catch(() => this.#fail()).finally(() => { this.#buffered = Math.max(0, this.#buffered - size) })
  }

  close(code = 1000, reason = "") {
    if (!Number.isInteger(code) || (code !== 1000 && (code < 3000 || code > 4999))) throw new DOMException("Invalid WebSocket close code", "InvalidAccessError")
    reason = String(reason)
    if (Buffer.byteLength(reason) > 123) throw new DOMException("WebSocket close reason is too long", "SyntaxError")
    if (this.#state >= 2) return
    if (this.#state === 0) { this.#finish(1006, "", false); return }
    this.#state = 2
    this.#timer = setTimeout(() => this.#finish(1006, "", false), 10_000)
    this.#timer.unref()
    this.#tail = this.#tail.then(() => {
      if (this.#state !== 3) return __m1["rpc"]("script.ws.send", { id: this.#id, type: "close", code, reason })
    }).catch(() => this.#fail())
  }

  #fail() {
    if (this.#state === 3) return
    this.#emit(new Event("error"))
    this.#finish(1006, "", false)
  }

  #finish(code, reason, clean) {
    if (this.#state === 3) return
    this.#state = 3
    clearTimeout(this.#timer)
    this.#context.signal.removeEventListener("abort", this.#abort)
    this.#context.sockets?.delete(this.#dispose)
    const closed = __m1["rpc"]("script.ws.abort", { id: this.#id }).catch(() => {})
    const event = new Event("close")
    Object.defineProperties(event, { code: { value: code }, reason: { value: reason }, wasClean: { value: clean } })
    this.#emit(event)
    return closed
  }
}

function installWebSocket() { globalThis.WebSocket = GatewayWebSocket }
exports.__esModule = true;
exports.installWebSocket = installWebSocket;
})();
});
__define("wire.mjs", function(module, exports, __require){
const __m0 = __require("node:events");
return (async function(){

const MAX_LINE = 128 * 1024 * 1024
const MAX_CHUNK = 64 * 1024
const WINDOW = 512 * 1024
const OVERHEAD = 2048
const pending = new Map()
const calls = new Map()
let next = 1
let output = Promise.resolve()
let buffered = 0

function send(frame) {
  const text = JSON.stringify(frame) + "\n"
  const size = Buffer.byteLength(text)
  if (size > MAX_LINE || buffered + size > MAX_LINE * 2) return Promise.reject(new Error("Plugin output exceeded its limit"))
  buffered += size
  const task = output.then(async () => {
    globalThis.__a2a_send(text)
  }).finally(() => { buffered -= size })
  output = task.catch(() => {})
  return task
}

function rpc(method, params) {
  if (pending.size >= 512) return Promise.reject(new Error("Too many host callbacks"))
  const id = next++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("Host callback timed out")) }, 600_000)
    pending.set(id, { resolve, reject, timer })
    send({ id, method, params }).catch(error => {
      clearTimeout(timer); pending.delete(id); reject(error)
    })
  })
}

function makeCall(id, control = false) {
  if (calls.size >= (control ? 160 : 128)) throw Object.assign(new Error("Too many plugin requests"), { code: "local_precondition" })
  const controller = new AbortController()
  const call = { id, controller, signal: controller.signal, credit: WINDOW, waiters: [], resources: new Set(), sockets: new Set() }
  calls.set(id, call)
  return call
}

function forgetCall(id) {
  const call = calls.get(id)
  if (!call) return
  calls.delete(id)
  for (const resume of call.waiters.splice(0)) resume()
}

async function chunk(call, bytes) {
  for (let start = 0; start < bytes.byteLength; start += MAX_CHUNK) {
    const part = bytes.subarray(start, start + MAX_CHUNK)
    const cost = part.byteLength + OVERHEAD
    while (call.credit < cost && !call.signal.aborted) await new Promise(resolve => call.waiters.push(resolve))
    call.signal.throwIfAborted()
    call.credit -= cost
    await send({ id: call.id, event: "chunk", data: Buffer.from(part).toString("base64") })
  }
}

function cancel(id) {
  const call = calls.get(id)
  if (!call) return
  call.controller.abort(new DOMException("Request cancelled", "AbortError"))
  for (const resume of call.waiters.splice(0)) resume()
}

function cancelAll() { for (const id of calls.keys()) cancel(id) }

async function listen(handler) {
  globalThis.__a2a_handler = handler
  if (globalThis.__a2a_ready) globalThis.__a2a_ready()
  for (;;) {
    const text = await globalThis.__a2a_take()
    await __a2a_process_line(text, handler)
  }
}

async function __a2a_process_line(text, handler) {
  const raw = Buffer.from(typeof text === "string" ? text : String(text), "utf8")
  if (!raw.length) return
  const bytes = raw[raw.length - 1] === 10 ? raw : Buffer.concat([raw, Buffer.from("\n")])
  let start = 0
  for (;;) {
    const end = bytes.indexOf(10, start)
    if (end < 0) break
    if (end - start + 1 > MAX_LINE) throw new Error("Plugin input exceeded its limit")
    const line = bytes.subarray(start, end)
    start = end + 1
    if (!line.length) continue
    const frame = JSON.parse(line.toString("utf8"))
    if (!frame.method) {
      const callback = pending.get(frame.id)
      if (!callback) continue
      pending.delete(frame.id); clearTimeout(callback.timer)
      if (frame.error) callback.reject(Object.assign(new Error(frame.error.message), { code: frame.error.code }))
      else callback.resolve(frame.result)
      continue
    }
    if (frame.method === "credit") {
      const call = calls.get(frame.params?.id)
      if (call && Number.isSafeInteger(frame.params?.n) && frame.params.n > 0) {
        call.credit = Math.min(WINDOW, call.credit + frame.params.n)
        for (const resume of call.waiters.splice(0)) resume()
      }
      continue
    }
    if (frame.method === "abort") {
      cancel(frame.params?.id)
      await send({ id: frame.id, result: null })
      continue
    }
    try {
      const result = handler(frame)
      if (result && typeof result.catch === "function") void result.catch(() => {})
    } catch {}
  }
}

exports.__esModule = true;
exports.MAX_CHUNK = MAX_CHUNK;
exports.send = send;
exports.rpc = rpc;
exports.makeCall = makeCall;
exports.forgetCall = forgetCall;
exports.chunk = chunk;
exports.cancel = cancel;
exports.cancelAll = cancelAll;
exports.listen = listen;
})();
});
})();