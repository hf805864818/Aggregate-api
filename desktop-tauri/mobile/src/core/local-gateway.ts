import { registerPlugin } from '@capacitor/core'
import { t } from './i18n'
import { isPackaged, nativePlatform } from './servers'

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
 * ── 「不可用」有两种，必须分开说 ───────────────────────────────
 * `Capacitor.isPluginAvailable('LocalGateway') === false`（插件没注册）与
 * 「插件在、但 `available === false`」（库没链上）是两种失败：
 *   · 前者是这个安装包压根没把插件编进去，JS 侧任何调用都抛 not implemented，
 *     升级/重装带插件的包才有救；
 *   · 后者插件正常应答，只是 native 库是占位桩/不存在，要补的是构建链里那份库
 *     （iOS 的 `libagent2api_server.a`、Android 的 `libagent2api_server.so`）。
 * iOS 上这两种此前被混成同一句「当前安装包未链接内嵌网关」，用户无从判断该找谁。
 * `LocalGatewayStatus.reason` 就是为这个区分的：`plugin` / `library` / `web`。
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
/**
 * 建 / 切 local 档案时等网关进入 running 的上限。
 *
 * 比设置页的 5 秒宽：档案那一步要连着「起网关 → 建档 → 激活 → 切连接」，
 * 网关还没起来就往下走会得到一个指向未监听端口的当前档案。给到 10 秒，
 * 起不来就整段失败并说清原因，不硬往下推。
 */
export const PROFILE_BOOT_TIMEOUT_MS = 10000
/**
 * 「App 启动时自动启动」偏好的存储键，默认**开**。
 *
 * 冷启动后网关进程不会自己回来（iOS 侧只有 KeepAlive 看门狗，它负责在后台
 * 保活 / 被系统杀掉后重启心跳，不负责重启网关进程），所以「杀 App 再打开」
 * 曾经等于「127.0.0.1:3065 上没人监听」：界面只会说「无法连接网关」，用户
 * 会以为是登录不上或插件打不开。自动拉起是这件事的默认解。
 *
 * 但这毕竟是一个常驻进程 + 端口监听，得留一个关掉的口子：关掉之后行为回到
 * 「只有点『启动』才起」。存储值是 `'1'` / `'0'`；**没有这条记录时按开处理**，
 * 老用户升级上来就是新行为，不需要额外迁移。
 */
export const LOCAL_GATEWAY_AUTOSTART_KEY = 'agent2api.localGateway.autoStart'

/** 读偏好：没有记录 / 存储不可用都按「开」。 */
export function readLocalGatewayAutoStart(): boolean {
  try {
    return localStorage.getItem(LOCAL_GATEWAY_AUTOSTART_KEY) !== '0'
  } catch {
    return true
  }
}

/** 写偏好。存储不可用时只影响下次启动，不阻塞当前这一下。 */
export function writeLocalGatewayAutoStart(enabled: boolean): void {
  try {
    localStorage.setItem(LOCAL_GATEWAY_AUTOSTART_KEY, enabled ? '1' : '0')
  } catch {
    /* 忽略 */
  }
}

/** 这个地址是不是本机网关（`http://127.0.0.1:3065`）—— 自动拉起的判据之一。 */
export function isLocalGatewayBase(base: string): boolean {
  return (base || '').trim().replace(/\/+$/, '') === LOCAL_GATEWAY_BASE
}
/** available=false 时给用户看的那句话；也是提前失败的错误文案。 */
export const LOCAL_GATEWAY_UNSUPPORTED = '本机网关尚未编入此安装包'

/**
 * 插件**根本没注册**时的文案（`Capacitor.isPluginAvailable('LocalGateway') === false`）。
 *
 * 与「插件在、但 native 库没链上」是两种失败，补救方式完全不同：
 * 前者是安装包没把插件编进去（JS 侧任何调用都会抛 "not implemented"），
 * 后者要补的是构建链里的那份 native 库。混成一句话会让两种人都查错方向。
 */
export const LOCAL_GATEWAY_PLUGIN_MISSING = '此安装包未内置本机网关插件'
/** 插件在、但 iOS 的静态库没链上（占位桩链接时 `available` 恒 false）。 */
export const LOCAL_GATEWAY_LIBRARY_MISSING_IOS = '本机网关库未链接（libagent2api_server.a）'
/** 插件在、但 Android 的动态库没打进包。 */
export const LOCAL_GATEWAY_LIBRARY_MISSING_ANDROID = '本机网关尚未编入此安装包（缺 libagent2api_server.so）'

/** 不可用原因：`''` 可用 / `web` 网页形态 / `plugin` 插件未注册 / `library` 库没链上 */
export type LocalGatewayUnavailableReason = '' | 'web' | 'plugin' | 'library'

export type LocalGatewayStatus = {
  /** 插件在这个安装包里存不存在（网页形态 / 没编进插件的宿主为 false） */
  supported: boolean
  /** native 库是否可用；false 时 start 必失败（`supported` 为 true 时同样成立） */
  available: boolean
  running: boolean
  lastError: string
  /**
   * 不可用原因。`supported` / `available` 两个布尔只能表达「能不能用」，
   * 表达不了「为什么不能用」—— 界面要按它挑「未内置插件」还是「库没链上」。
   */
  reason: LocalGatewayUnavailableReason
}

/** 把原因翻译成一句可直接上屏的中文（库缺失按平台说：iOS 是 .a、Android 是 .so）。 */
export function localGatewayUnavailableText(reason: LocalGatewayUnavailableReason): string {
  if (reason === 'plugin') return LOCAL_GATEWAY_PLUGIN_MISSING
  if (reason === 'library') {
    return nativePlatform() === 'ios' ? LOCAL_GATEWAY_LIBRARY_MISSING_IOS : LOCAL_GATEWAY_LIBRARY_MISSING_ANDROID
  }
  return LOCAL_GATEWAY_UNSUPPORTED
}

/**
 * 同一个 `reason`，走 `t()` 的版本 —— 界面上一律用这条。
 *
 * `localGatewayUnavailableText` 回的是中文字面量，进不了词典（`t()` 只扫字面量
 * 实参），所以它只适合错误消息；凡是要显示在页面上的地方都必须走这里，
 * 否则四语里那一行会永远是中文：「本机不可用」这种事至少要说清楚缺的是哪一份库。
 *
 * 词条必须写成**字面量**（不能拼字符串），`i18n/scan.mjs` 才扫得到键。
 */
export function localGatewayReasonText(reason: LocalGatewayUnavailableReason): string {
  if (reason === 'plugin') return t('此安装包未内置本机网关插件')
  if (reason === 'library') {
    return nativePlatform() === 'ios'
      ? t('本机网关库未链接（libagent2api_server.a）')
      : t('本机网关尚未编入此安装包（缺 libagent2api_server.so）')
  }
  if (reason === 'web') return t('网页版没有本机网关，请用网关服务器')
  return t('本机网关尚未编入此安装包')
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

function unavailable(reason: LocalGatewayUnavailableReason): LocalGatewayStatus {
  return { supported: false, available: false, running: false, lastError: '', reason }
}

/**
 * 这个安装包里到底有没有 `LocalGateway` 插件。
 *
 * 走 `Capacitor.isPluginAvailable`，和 `servers.ts` 的 `isPackaged()` /
 * `nativePlatform()` 同一个来源（原生壳注入的 `window.Capacitor`）。
 * 它答的是「插件注册表里有没有这个名字」，与 native 库链没链上是两件事：
 * iOS 上插件没注册时任何调用都抛 "not implemented"，而插件在、库是占位桩时
 * `status()` 能正常 resolve、只是 `available === false`。
 */
function pluginRegistered(): boolean {
  if (typeof window === 'undefined') return false
  const cap = (window as Window & { Capacitor?: { isPluginAvailable?: (name: string) => boolean } }).Capacitor
  try {
    return cap?.isPluginAvailable?.('LocalGateway') === true
  } catch {
    return false
  }
}

function normalize(payload: LocalGatewayPayload | null | undefined): LocalGatewayStatus {
  const available = payload?.available === true
  return {
    supported: true,
    available,
    running: payload?.running === true,
    lastError: typeof payload?.lastError === 'string' ? payload.lastError : '',
    reason: available ? '' : 'library',
  }
}

/** Capacitor 在没编进插件的宿主上抛的是英文 "not implemented"，换成界面原话。 */
function friendly(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/not implemented|no web implementation|does not have/i.test(message)) {
    return LOCAL_GATEWAY_PLUGIN_MISSING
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
 *
 * 三道判断按顺序来，对应三种完全不同的失败：
 *   1. 不是原生包      → `web`     （网页版压根没有这个能力，连插件都谈不上）
 *   2. 插件不在注册表  → `plugin`  （安装包没把插件编进去，调用必抛 not implemented）
 *   3. 插件在但库不可用 → `library`（`status()` 正常回，`available === false`）
 */
export async function readLocalGatewayStatus(force = false): Promise<LocalGatewayStatus> {
  if (!isPackaged()) return unavailable('web')
  if (!pluginRegistered()) {
    // 不缓存：插件表在进程生命周期内不变，但缓存成 supported:false 会让
    // 「先网页后原生」的热重载场景读到上一轮结论。
    cached = null
    return unavailable('plugin')
  }
  if (cached && !force) return cached
  try {
    cached = normalize(await LocalGateway.status())
    return cached
  } catch {
    // 插件在注册表里、调用却抛了：JS 侧拿不到任何 native 结论，按「未注册」上屏
    // （这种形态在真机上通常就是插件表里有名字、实现没链上）。
    cached = null
    return unavailable('plugin')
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
 * 由调用方按自己的节奏轮询 `status()` —— 设置页等 5 秒，建 / 切档案等 10 秒
 * （`PROFILE_BOOT_TIMEOUT_MS`）。
 */
export async function startLocalGateway(): Promise<LocalGatewayStartResult> {
  const current = await readLocalGatewayStatus(true)
  // 插件不在 / 库没链上：start 必失败，且失败文案要分清是哪一种，不要一律
  // 甩一句「未编入此安装包」——iOS 上那两件事的补救完全不同。
  // 走 `localGatewayReasonText`：这条消息会直接进 toast / 表单错误行，要能被翻译。
  if (current.reason) throw new Error(localGatewayReasonText(current.reason))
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
  if (!isPackaged()) return unavailable('web')
  if (!pluginRegistered()) return unavailable('plugin')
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
    return { ok: false, status: unavailable('web'), error: LOCAL_GATEWAY_UNSUPPORTED }
  }
  // 插件没注册 / 库没链上：start 必定失败，且要等 reject 才能拿到原因。先读一次
  // 状态把原因分出来，直接把「未内置插件」或「库没链上」交回页面 —— 不让用户在
  // 首装页对着 10 秒的转圈等一句本来立刻就知道的结论。
  const current = await readLocalGatewayStatus(true)
  if (current.reason) {
    return { ok: false, status: current, error: localGatewayReasonText(current.reason) }
  }
  let started: LocalGatewayStartResult
  try {
    started = await startLocalGateway()
  } catch (error) {
    return { ok: false, status: current, error: friendly(error) }
  }
  // 库没加载上：start 被拒是必然的，别让用户等 10 秒。
  if (!started.available) {
    return {
      ok: false,
      status: started,
      error: started.lastError || localGatewayReasonText('library'),
    }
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
 * 不可用（插件没注册 / 库没加载上）或等不到运行态时抛错，调用方把消息上屏即可；
 * `reason` 决定抛的是「未内置插件」还是「库没链上」。
 *
 * `timeoutMs` 由调用方给：建 / 切 local 档案走 `PROFILE_BOOT_TIMEOUT_MS`（10 秒），
 * 比设置页的 5 秒宽 —— 档案那一步没有别的退路，早判失败只会把人推回去填服务器地址。
 */
export async function ensureLocalGateway(timeoutMs = CONNECT_SETTLE_MS): Promise<LocalGatewayStatus> {
  const current = await readLocalGatewayStatus(true)
  if (current.reason) throw new Error(localGatewayReasonText(current.reason))
  if (current.running) return current
  const started = await startLocalGateway()
  if (started.running) return started
  if (!started.accepted) throw new Error(started.lastError || localGatewayReasonText('library'))
  const status = await waitUntilRunning(timeoutMs)
  if (status.running) return status
  throw new Error(status.lastError || '本机网关没有启动成功')
}
