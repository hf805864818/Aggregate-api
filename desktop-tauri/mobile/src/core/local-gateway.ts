import { registerPlugin } from '@capacitor/core'
import { isPackaged } from './servers'

/**
 * 本机网关（原生插件 `LocalGateway`）的 JS 侧 —— iOS 与 Android 共用同一份契约。
 *
 * ── 契约（Android: LocalGatewayPlugin.kt / iOS: LocalGatewayPlugin.swift）──
 *   start({ home?, ui?, port? }) → { accepted, available, running, lastError }
 *   stop()                       → { available, running, lastError }
 *   status()                     → { available, running, lastError }
 *
 * `available` 是「这个安装包里到底有没有可用的 native 库」——不是「网关在不在跑」。
 *   · Android：`System.loadLibrary("agent2api_server")` 是否成功，没打进 .so、
 *     ABI 不匹配时恒 false。
 *   · iOS：IPA 有没有链上 `libagent2api_server.a`，静态库没链进包时恒 false。
 * 两端都是「没库就任何 start 都会失败」，界面据此把按钮禁掉，而不是让人点了才报错。
 *
 * ── 地址两端相同 ─────────────────────────────────────────────
 * 都只用 `http://127.0.0.1:3065`：网关绑的是 loopback，不从局域网可达；
 * 差别只在原生侧的沙箱布局（`home` / `ui` 传空串 = 用插件自己的默认值）。
 *
 * ── start 是「提交」不是「已在跑」────────────────────────────
 * 插件只保证启动请求被宿主接受；服务本身异步起来，返回瞬间的 `running` 常是 false。
 * 所以启动后要轮询 `status()` 一小段，拿最终状态；`ensureLocalGateway()` 更要等到
 * 真在跑才允许切过去（否则客户端会指到一个还没监听的端口）。
 *
 * ── 端口固定 3065 ────────────────────────────────────────────
 * 与桌面端默认端口一致；网关只绑 127.0.0.1，不从局域网可达。
 */

export const LOCAL_GATEWAY_PORT = 3065
export const LOCAL_GATEWAY_BASE = `http://127.0.0.1:${LOCAL_GATEWAY_PORT}`
/** available=false 时给用户看的那句话；也是提前失败的错误文案。 */
export const LOCAL_GATEWAY_UNSUPPORTED = '本机网关尚未编入此安装包'

export type LocalGatewayStatus = {
  /** 插件在这个安装包里存不存在（网页形态 / 没编进插件的宿主为 false） */
  supported: boolean
  /** native 库是否可用；false 时 start 必失败 */
  available: boolean
  running: boolean
  lastError: string
}

export type LocalGatewayStartResult = LocalGatewayStatus & {
  /** 原生层是否接受了启动请求。true 只代表「已提交」，不代表已经在跑。 */
  accepted: boolean
}

type LocalGatewayPayload = {
  accepted?: boolean
  available?: boolean
  running?: boolean
  lastError?: string
  port?: number
}

type LocalGatewayPlugin = {
  start(options: { home: string; ui: string; port: number }): Promise<LocalGatewayPayload>
  stop(): Promise<LocalGatewayPayload>
  status(): Promise<LocalGatewayPayload>
}

/** 插件名按 Capacitor 约定与类名一致：`LocalGatewayPlugin` → `LocalGateway`。 */
const LocalGateway = registerPlugin<LocalGatewayPlugin>('LocalGateway')

/**
 * 启动参数。三个都传，但 `home` / `ui` 传空串表示「用插件的默认值」：
 *   · home —— 空串 → `context.filesDir`（网关数据目录，对应桌面端的 AGENT2API_PROXY_HOME）
 *   · ui   —— 空串 → 只跑 API，不托管静态资源
 * 不硬编码 Android 的文件系统路径：那属于原生侧，JS 猜不出沙箱布局。
 */
const START_ARGS = { home: '', ui: '', port: LOCAL_GATEWAY_PORT }
/** 连接 local 档案前必须确认在跑，给的时间更宽一点。 */
const CONNECT_SETTLE_MS = 5000
const POLL_INTERVAL_MS = 250

let cached: LocalGatewayStatus | null = null

function unavailable(): LocalGatewayStatus {
  return { supported: false, available: false, running: false, lastError: '' }
}

function normalize(payload: LocalGatewayPayload | null | undefined): LocalGatewayStatus {
  return {
    supported: true,
    available: payload?.available === true,
    running: payload?.running === true,
    lastError: typeof payload?.lastError === 'string' ? payload.lastError : '',
  }
}

/** Capacitor 在没编进插件的宿主上抛的是英文 "not implemented"，换成界面原话。 */
function friendly(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/not implemented|no web implementation|does not have/i.test(message)) {
    return LOCAL_GATEWAY_UNSUPPORTED
  }
  return message
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

/** 最近一次读到的状态（同步），没读过返回 null。 */
export function localGatewaySnapshot(): LocalGatewayStatus | null {
  return cached
}

/**
 * 读状态。`force` 为 true 时绕过缓存——启动 / 停止之后必须走这条路，
 * 否则界面还停在旧状态上。
 */
export async function readLocalGatewayStatus(force = false): Promise<LocalGatewayStatus> {
  if (!isPackaged()) return unavailable()
  if (cached && !force) return cached
  try {
    cached = normalize(await LocalGateway.status())
    return cached
  } catch {
    cached = null
    return unavailable()
  }
}

/** 轮询到 running 为 true 或超时；返回最后一次读到的状态。 */
async function waitUntilRunning(timeoutMs: number): Promise<LocalGatewayStatus> {
  const deadline = Date.now() + timeoutMs
  let status = await readLocalGatewayStatus(true)
  while (!status.running && Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS)
    status = await readLocalGatewayStatus(true)
  }
  return status
}

/**
 * 启动网关。系统拒绝（插件 reject）时抛错，文案已是可展示的中文；
 * 被接受但还没进入运行态时返回 `accepted:true` + 当前状态（`running:false`），
 * 由调用方按自己的节奏轮询 `status()` —— 设置页等 5 秒，连接档案等 5 秒。
 */
export async function startLocalGateway(): Promise<LocalGatewayStartResult> {
  if (!isPackaged()) throw new Error(LOCAL_GATEWAY_UNSUPPORTED)
  let payload: LocalGatewayPayload = {}
  try {
    payload = (await LocalGateway.start(START_ARGS)) || {}
  } catch (error) {
    throw new Error(friendly(error))
  }
  const status = await readLocalGatewayStatus(true)
  const reported = typeof payload.lastError === 'string' ? payload.lastError : ''
  return {
    ...status,
    accepted: payload.accepted === true,
    ...(reported && reported !== status.lastError ? { lastError: reported } : {}),
  }
}

/** 停止网关。没在跑时原生侧也当成功，这里同样不报错。 */
export async function stopLocalGateway(): Promise<LocalGatewayStatus> {
  if (!isPackaged()) return unavailable()
  try {
    await LocalGateway.stop()
  } catch (error) {
    throw new Error(friendly(error))
  }
  return readLocalGatewayStatus(true)
}

/**
 * ── 首装页：提交启动，再等到真的在跑 ─────────────────────────
 * 门禁页（`ModePickerView`）按 1.5s 一轮、最多 10s 轮询 `status()`。比设置页
 * 的 5s 宽，因为首装没有别的路可走：早判失败只会把人推去填服务器地址。
 *
 * 失败不抛异常，而是把最后读到的状态与 `lastError` 一起交回页面 —— 抛出去
 * 调用方只能拿到一句话，页面还需要 `running` / `available` 决定按钮形态。
 */
export const ONBOARDING_POLL_MS = 1500
export const ONBOARDING_TIMEOUT_MS = 10000

export type LocalGatewayBoot = {
  /** 真的进了运行态 */
  ok: boolean
  /** 最后读到的状态（失败时页面据此决定是禁用还是重试） */
  status: LocalGatewayStatus
  /** 给用户看的一句话；ok 时为 '' */
  error: string
}

export async function bootLocalGatewayForOnboarding(): Promise<LocalGatewayBoot> {
  if (!isPackaged()) {
    return { ok: false, status: unavailable(), error: LOCAL_GATEWAY_UNSUPPORTED }
  }
  let started: LocalGatewayStartResult
  try {
    started = await startLocalGateway()
  } catch (error) {
    return { ok: false, status: unavailable(), error: friendly(error) }
  }
  // 库没加载上：start 被拒是必然的，别让用户等 10 秒。
  if (!started.available) {
    return { ok: false, status: started, error: started.lastError || LOCAL_GATEWAY_UNSUPPORTED }
  }
  if (started.running) return { ok: true, status: started, error: '' }
  const deadline = Date.now() + ONBOARDING_TIMEOUT_MS
  let status: LocalGatewayStatus = started
  while (!status.running && Date.now() < deadline) {
    await sleep(ONBOARDING_POLL_MS)
    status = await readLocalGatewayStatus(true)
  }
  if (status.running) return { ok: true, status, error: '' }
  return { ok: false, status, error: status.lastError || '本机网关没有启动成功' }
}

/**
 * 「先确保本机网关在跑」——S2 的 local 档案连接走这里。
 * 不可用（没编进包 / 库没加载上）或等不到运行态时抛错，调用方把消息上屏即可。
 */
export async function ensureLocalGateway(): Promise<LocalGatewayStatus> {
  const current = await readLocalGatewayStatus(true)
  if (!current.supported || !current.available) throw new Error(LOCAL_GATEWAY_UNSUPPORTED)
  if (current.running) return current
  const started = await startLocalGateway()
  if (started.running) return started
  if (!started.accepted) throw new Error(started.lastError || LOCAL_GATEWAY_UNSUPPORTED)
  const status = await waitUntilRunning(CONNECT_SETTLE_MS)
  if (status.running) return status
  throw new Error(status.lastError || '本机网关没有启动成功')
}
