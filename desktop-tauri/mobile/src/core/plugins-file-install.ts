import { ApiError, apiCall } from './client'
import { t } from './i18n'
import { describePluginStoreError, type PluginStoreFailure } from './plugin-store'
import {
  waitForProviderOperation,
  type ProviderOperation,
  type ProviderOperationState,
  type ProviderOperationWait,
} from './provider-plugins'

/**
 * 从本地文件安装插件（手机端）—— 数据层。
 *
 * ── 为什么要这条路径 ────────────────────────────────────────────
 * 桌面端插件页有「本地上传」：选一个 zip，网关校验清单、落地、激活。手机端此前
 * 只能装源里已发布的东西 —— 自己做的包、别人发来的包、商店里下架的包，一律装不了。
 * 本模块把这条路径接上，走系统文件选择器（`<input type="file">`，iOS WKWebView
 * 与 Android WebView 都支持），不引入任何新的原生插件。
 *
 * ── 服务端契约（`api/plugins.rs::install` / `api/task_plugins.rs::import_plugin`）──
 *   POST /api/plugins/install?background=true        正文 { packB64 }
 *        → 提供商 wasm 包：{ operation }（后台装，进度看 /api/plugins/progress）
 *        → 定时任务包：    { kind: 'task_script',     taskPlugin }
 *        → 用量采集包：    { kind: 'local_collector', collectorPack }
 *   正文也接受裸 zip 字节（`PK` 开头）与 `{ fileB64 }`，但手机端统一发 `packB64`
 *   JSON：`apiCall` 只发 JSON，多一条自定义 fetch 就得多抄一份鉴权与 401/403 处理。
 *
 *   POST /api/task-plugins/import                    正文 { rawScript }
 *        → 单文件任务脚本（`.js`）→ { plugin }
 *   这是**唯一**能吃裸 `.js` 的接口：`/api/plugins/install` 只认 zip，裸脚本会在
 *   `prepare_pack` 那一步报「不是 zip」。所以按扩展名分流，不按内容猜。
 *
 * ── 「前端不做类型判断」怎么落实 ────────────────────────────────
 * zip 进来以后**不判**它是 wasm 提供商包、定时任务包还是采集包 —— 服务端
 * `install` 依次试三种解析器（`looks_like_collector_zip` → `looks_like_task_plugin_zip`
 * → `prepare_pack`），谁认就按谁装，响应里的 `kind` 才是权威答案。前端只认扩展名
 * （`.js` 走单脚本接口，其余一律当 zip 发），因为那是「这条路走得通吗」的问题，
 * 不是「这个包是什么」的问题。
 *
 * ── 五个阶段 ────────────────────────────────────────────────────
 * `read`（读文件）→ `encode`（转 base64）→ `upload`（发请求）→ `verify`（服务端校验
 * 清单，400 在这里）→ `activate`（后台任务真正落地 + 启用）。失败必须说清停在哪一步：
 * 「安装失败」三个字对用户没有用，他要改的是文件、还是网络、还是这个包本身。
 */

/* ─── 类型 ─────────────────────────────────────────────── */

/** 安装推进到哪一步（界面据此画「正在…」）。 */
export type PluginFileStage = 'read' | 'encode' | 'upload' | 'verify' | 'activate'

export type PluginFileKind = 'provider' | 'task_plugin' | 'collector' | 'unknown'

export type PluginFileInstallResult = {
  kind: PluginFileKind
  /** 插件自己的名字（服务端清单里的 `name`；缺省退回文件名）。 */
  name: string
  /** 后台任务 id（只有 wasm 提供商包会给）；其它形态为空串。 */
  operationId: string
  /** 后台任务结束时服务端给的最后快照（没有任务时为 null）。 */
  operation: ProviderOperation | null
  /**
   * 后台任务停在哪：`done` 才是真装完。`timeout` / `unknown` / `failed` 都要让
   * 界面说「后台仍在安装，稍后刷新列表」，不能按成功处理（D6）。
   */
  operationState: ProviderOperationState
}

export type PluginFileFailure = {
  /** 失败发生在哪一步。 */
  stage: PluginFileStage
  failure: PluginStoreFailure
}

export type PluginFileHooks = {
  onStage?: (stage: PluginFileStage) => void
  signal?: AbortSignal
}

/* ─── 基础件 ───────────────────────────────────────────── */

type RawObject = Record<string, unknown>

function isObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/**
 * 二进制 → base64（分块 yield，不卡 UI）。
 *
 * 不用 `FileReader.readAsDataURL`：那条路要先在 JS 里留一整份 data URL 字符串
 * （比原文件大 1/3），40 MB 的包在手机上是几百兆的瞬时内存。这里按 32 KiB 分块
 * 走 `String.fromCharCode`，只多一份同尺寸的 binary 片段数组。
 * （`String.fromCharCode.apply` 一次传太多参数会爆栈，分块是必须的。）
 *
 * ── 为什么要 `await` ────────────────────────────────────────────
 * 96 MiB 的包要切约 3000 块。整段同步跑完是一秒级的**主线程独占**：进度文案
 * 停在「正在准备上传…」不动、返回键点不动、iOS 会开始算「无响应」。每 2 MiB
 * 让出一次宏任务，界面就能重绘一次，进度与取消都还活着。
 */
const BASE64_CHUNK = 0x8000
/** 每这么多块让出一次主线程（32 KiB × 64 = 2 MiB）。 */
const BASE64_YIELD_EVERY = 64

async function bytesToBase64(bytes: Uint8Array): Promise<string> {
  const parts: string[] = []
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
    const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK, bytes.length))
    parts.push(String.fromCharCode.apply(null, Array.from(slice)))
    if (parts.length % BASE64_YIELD_EVERY === 0) {
      await new Promise<void>(resolve => {
        setTimeout(resolve, 0)
      })
    }
  }
  return btoa(parts.join(''))
}

/** `.js` 走单脚本接口（裸脚本不是 zip）；其余按 zip 发，由服务端认形态。 */
function looksLikeScript(fileName: string): boolean {
  return /\.js$/i.test(fileName.trim())
}

/* ─── 上限 ─────────────────────────────────────────────── */

/**
 * 服务端上限的兜底值（`api::plugins` 的 `MAX_PACK_BYTES`，当前 24 MiB）。
 *
 * ── 为什么先读接口、兜底值还要贴着常量 ────────────────────────
 * `GET /api/plugins/progress` 的响应里带着 `maxPackBytes`，那才是这台网关的真实
 * 口径（不同版本会改），**优先用它**。读不到时用这里的兜底值：上一版写的是
 * 96 MiB，而服务端早已收紧到 24 MiB —— 24–33 MiB 的包会在手机上白传一整份
 * base64 才被 400 打回来（D8）。兜底值必须与服务端常量同一个数，且宁可报早了
 * 也不要报晚了。
 */
const FALLBACK_MAX_PACK_BYTES = 24 * 1024 * 1024
let cachedMaxPackBytes = 0

async function resolveMaxPackBytes(signal?: AbortSignal): Promise<number> {
  if (cachedMaxPackBytes > 0) return cachedMaxPackBytes
  try {
    const payload = await apiCall<unknown>('/api/plugins/progress', { signal, quiet: true })
    const value = isObject(payload) ? Number(payload.maxPackBytes) : 0
    if (Number.isFinite(value) && value > 0) {
      cachedMaxPackBytes = value
      return value
    }
  } catch {
    // 读不到就用兜底值：这条请求只为把上限读准，失败不该挡住安装本身。
  }
  return FALLBACK_MAX_PACK_BYTES
}

/* ─── 错误文案 ─────────────────────────────────────────── */

const REASON_LIMIT = 96

function reasonOf(detail: string): string {
  const line = detail.split(/[\r\n]+/).map(part => part.trim()).find(Boolean) ?? ''
  return line.length > REASON_LIMIT ? `${line.slice(0, REASON_LIMIT)}…` : line
}

/** 阶段 → 标题文案键（字面量：i18n 扫描器只认字面量首参）。 */
function stageFailureText(stage: PluginFileStage, reason: string): { messageKey: string; message: string } {
  switch (stage) {
    case 'read':
      return {
        messageKey: '读取文件失败：{reason}',
        message: t('读取文件失败：{reason}', { reason }),
      }
    case 'encode':
      return {
        messageKey: '读取文件失败：{reason}',
        message: t('读取文件失败：{reason}', { reason }),
      }
    case 'verify':
      return {
        messageKey: '插件包校验未通过：{reason}',
        message: t('插件包校验未通过：{reason}', { reason }),
      }
    case 'activate':
      return {
        messageKey: '插件激活失败：{reason}',
        message: t('插件激活失败：{reason}', { reason }),
      }
    default:
      return {
        messageKey: '上传插件包失败：{reason}',
        message: t('上传插件包失败：{reason}', { reason }),
      }
  }
}

/**
 * 一次文件安装失败 → 「停在哪一步 + 为什么」。
 *
 * 鉴权 / 能力令牌 / 403 / 网络四族原样返回：它们的下一步是「换 Key / 去登录 /
 * 重启网关 / 查服务器地址」，套一句「上传插件包失败」只会把这条线索盖掉。
 * 其余（服务端 400：清单缺字段、ABI 不符、包不是 zip）才补阶段前缀。
 */
export function describePluginFileError(error: unknown, stage: PluginFileStage): PluginFileFailure {
  const failure = describePluginStoreError(error)
  if (
    failure.kind === 'auth' ||
    failure.kind === 'capability' ||
    failure.kind === 'forbidden' ||
    failure.kind === 'not-found' ||
    failure.kind === 'network' ||
    !failure.detail
  ) {
    return { stage, failure }
  }
  const patched = stageFailureText(stage, reasonOf(failure.detail))
  return {
    stage,
    failure: {
      ...failure,
      kind: 'action-failed',
      messageKey: patched.messageKey,
      message: patched.message,
    },
  }
}

/* ─── 本地失败：不是网络问题 ───────────────────────────── */

/**
 * 前端自己判「这个文件装不了」时用的错误类型。
 *
 * ── 为什么要带 400 ──────────────────────────────────────────────
 * `describePluginStoreError` 按状态码归族，而裸 `Error` 的状态码是 0 —— 那是
 * 「请求没打到网关」这个位置，于是「文件是空的 / 超过上限」会被翻译成
 * **「无法连接网关，请检查服务器地址」**：用户会跑去翻服务器设置，怎么翻都不对，
 * 而真正该做的是换个文件。
 *
 * 抛成带 400 的 `ApiError` 之后：`plugin-store.ts` 按「请求参数不被接受」归族，
 * `describePluginFileError` 再补上「停在哪一步」，最终落到
 * 「读取文件失败：这个文件是空的」这种能直接动手的文案。
 * `type` 单独钉住，便于调用方与测试分辨这两种**本地**失败。
 */
const FILE_EMPTY_TYPE = 'file-empty'
const FILE_TOO_LARGE_TYPE = 'file-too-large'

/** 把阶段标记挂到错误上（调用方也自己跟踪 `onStage`，双保险）。 */
function stagedFileError(error: Error, stage: PluginFileStage): Error & { stage: PluginFileStage } {
  return Object.assign(error, { stage })
}

/** 本地失败统一出口：带 400 的 `ApiError` + 阶段，不再抛裸 `Error`。 */
function localFileFailure(
  message: string,
  type: string,
  stage: PluginFileStage,
): Error & { stage: PluginFileStage } {
  return stagedFileError(new ApiError(message, 400, type), stage)
}

/* ─── 安装 ─────────────────────────────────────────────── */

type ParsedResponse = { kind: PluginFileKind; name: string; operationId: string }

function readInstallResponse(payload: unknown, fallbackName: string): ParsedResponse {
  const container = isObject(payload) ? payload : {}
  const operation = isObject(container.operation) ? container.operation : null
  if (operation) {
    return {
      kind: 'provider',
      name: text(container.name) || fallbackName,
      operationId: text(operation.id),
    }
  }
  const kind = text(container.kind)
  if (kind === 'task_script') {
    const pack = isObject(container.taskPlugin) ? container.taskPlugin : {}
    return { kind: 'task_plugin', name: text(pack.name) || fallbackName, operationId: '' }
  }
  if (kind === 'local_collector') {
    const pack = isObject(container.collectorPack) ? container.collectorPack : {}
    return { kind: 'collector', name: text(pack.name) || fallbackName, operationId: '' }
  }
  // 非后台安装（`background` 没生效的老网关）会直接回安装结果，没有 `operation`：
  // 这里不猜它是哪一类，只把「装完了」这件事交回界面，刷新列表自然看得见。
  return { kind: 'unknown', name: fallbackName, operationId: '' }
}

/**
 * 从本地文件安装一个插件包。
 *
 * 抛出的错误请交给 `describePluginFileError(error, stage)` —— 本函数在抛之前
 * 已经把 `stage` 记进错误对象（`error.stage`），但调用方拿到的是同一个 error，
 * 所以更稳的做法是：调用方自己跟踪 `onStage` 的最后一次回调值。
 */
export async function installPluginFromFile(
  file: File,
  hooks: PluginFileHooks = {},
): Promise<PluginFileInstallResult> {
  const stage = (next: PluginFileStage) => hooks.onStage?.(next)
  const signal = hooks.signal
  const isScript = looksLikeScript(file.name)

  /*
   * ⓪ 上限先判，再读内容。
   *
   * `file.size` 是文件元数据，读它不碰内容；而 `new Uint8Array(await
   * file.arrayBuffer())` 会把整包读进 **JS 堆**，base64 再乘一份 4/3、UTF-16
   * 字符串按 2 字节算 —— 96 MiB 的包峰值能到四五百兆，中端机直接开始换页、
   * 界面冻住十几秒，最后才被告知「超过上限」。
   *
   * `resolveMaxPackBytes` 的结果模块级缓存（`cachedMaxPackBytes`），所以第二次
   * 选文件起就是纯本地判断，不多打一发 `/api/plugins/progress`。
   */
  if (!isScript) {
    const maxBytes = await resolveMaxPackBytes(signal)
    if (file.size > maxBytes) {
      throw localFileFailure(
        t('插件包超过网关上限（{size}）', { size: formatMiB(maxBytes) }),
        FILE_TOO_LARGE_TYPE,
        'read',
      )
    }
  }

  /* ① 读文件 */
  stage('read')
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch (error) {
    if (isAbort(error)) throw error
    throw stagedFileError(error instanceof Error ? error : new Error(String(error)), 'read')
  }
  if (bytes.length === 0) {
    // 空文件是**本地**判出来的：抛 400，别让它落进「无法连接网关」那一族。
    throw localFileFailure(t('这个文件是空的'), FILE_EMPTY_TYPE, 'read')
  }

  /* ② 编码 / 上传（`.js` 走单脚本接口，原文直发） */
  if (isScript) {
    stage('encode')
    let script = ''
    try {
      script = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    } catch (error) {
      if (isAbort(error)) throw error
      throw stagedFileError(error instanceof Error ? error : new Error(String(error)), 'encode')
    }
    stage('upload')
    let scriptPayload: unknown
    try {
      scriptPayload = await apiCall<unknown>('/api/task-plugins/import', {
        method: 'POST',
        body: { rawScript: script },
        signal,
      })
    } catch (error) {
      if (isAbort(error)) throw error
      // 单脚本没有「上传后异步安装」这一段：请求回来就是结果，400 全是脚本本身的
      // 问题（缺 `@agent2api-task-plugin` 头、版本号不合法），所以归到 `verify`。
      throw stagedFileError(error instanceof Error ? error : new Error(String(error)), 'verify')
    }
    const container = isObject(scriptPayload) ? scriptPayload : {}
    const plugin = isObject(container.plugin) ? container.plugin : {}
    return {
      kind: 'task_plugin',
      name: text(plugin.name) || file.name,
      operationId: '',
      operation: null,
      operationState: 'done',
    }
  }

  stage('encode')
  let packB64 = ''
  try {
    packB64 = await bytesToBase64(bytes)
  } catch (error) {
    if (isAbort(error)) throw error
    throw stagedFileError(error instanceof Error ? error : new Error(String(error)), 'encode')
  }

  /* ③ 上传：服务端先校验（400 都落在这里） */
  stage('upload')
  let payload: unknown
  try {
    payload = await apiCall<unknown>('/api/plugins/install?background=true', {
      method: 'POST',
      body: { packB64 },
      signal,
    })
  } catch (error) {
    if (isAbort(error)) throw error
    throw stagedFileError(error instanceof Error ? error : new Error(String(error)), 'verify')
  }

  const parsed = readInstallResponse(payload, file.name)

  /* ④ 后台任务：等它结束（下载 / 落地 / 激活都在后面跑） */
  if (!parsed.operationId) {
    return { ...parsed, operation: null, operationState: 'done' }
  }
  stage('activate')
  let settled: ProviderOperationWait = { state: 'done', operation: null }
  try {
    settled = await waitForProviderOperation(parsed.operationId, signal)
  } catch (error) {
    if (isAbort(error)) throw error
    throw stagedFileError(error instanceof Error ? error : new Error(String(error)), 'activate')
  }
  // 只有服务端明确说失败时才抛：超时 / 未见任务都不代表失败，交给界面说「仍在装」。
  if (settled.state === 'failed' && settled.operation?.error) {
    const failure = new Error(settled.operation.error)
    throw stagedFileError(failure, 'activate')
  }
  return {
    kind: parsed.kind,
    name: parsed.name,
    operationId: parsed.operationId,
    operation: settled.operation,
    operationState: settled.state,
  }
}

/** 上限文案里的尺寸（MiB，不带小数尾巴）。 */
function formatMiB(bytes: number): string {
  const mib = Math.round(bytes / (1024 * 1024))
  return `${mib} MiB`
}

/**
 * 文件安装成功后的一句话总结。
 *
 * 三种包落在三个地方：提供商包进「提供商插件」这一栏（本页），定时任务包进
 * 「定时任务插件」那一栏（同一页的另一个页签），采集包没有手机端入口。
 * 不说清楚的话，用户会在当前列表里找一个明明装成功了的插件。
 */
export function describeFileInstallResult(result: PluginFileInstallResult): string {
  // 等不到 `done` 就不能说「装好了」：后台可能还在下载 / 激活（D6）。
  if (result.operationState !== 'done') return t('后台仍在安装，稍后刷新列表')
  switch (result.kind) {
    case 'provider':
      return t('已从文件安装 {name}', { name: result.name })
    case 'task_plugin':
      return t('已安装定时任务插件 {name}（在「定时任务插件」页签）', { name: result.name })
    case 'collector':
      return t('已安装用量采集插件 {name}（手机端没有它的入口）', { name: result.name })
    default:
      return t('已安装 {name}', { name: result.name })
  }
}
