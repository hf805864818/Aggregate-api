import { registerPlugin } from '@capacitor/core'
import { isPackaged } from './servers'

/**
 * iOS 后台保活（原生插件 `KeepAlive`，类名 `KeepAlivePlugin`）的 JS 侧。
 *
 * ── 契约 ────────────────────────────────────────────────────
 *   setMode({ mode })  'off' | 'audio'，返回切换后的状态
 *   getMode()          → { mode }
 *   status()           → { mode, summary, lastError }
 *
 * `summary` 是原生侧写给人看的一句话状态（「正在播放静音音频」「已停止」），
 * `lastError` 是最后一次失败的原因；两个都直接上屏，前端不再翻译。
 *
 * ── 为什么所有调用都兜住异常 ─────────────────────────────────
 * 网页形态和没编进插件的安装包里，Capacitor 会直接抛「not implemented」。
 * 设置页是同一份产物，不能因为这个白屏——统一翻译成 `supported: false`，
 * 由界面显示「未内置」。
 */

export type KeepAliveMode = 'off' | 'audio'

export type KeepAliveStatus = {
  /** 插件在这个安装包里存不存在（网页形态恒为 false） */
  supported: boolean
  mode: KeepAliveMode
  summary: string
  lastError: string
}

type KeepAlivePayload = {
  mode?: string
  summary?: string
  lastError?: string
}

type KeepAlivePlugin = {
  setMode(options: { mode: KeepAliveMode }): Promise<KeepAlivePayload>
  getMode(): Promise<KeepAlivePayload>
  status(): Promise<KeepAlivePayload>
}

/** Capacitor 的插件名按约定用类名去后缀：`KeepAlivePlugin` → `KeepAlive`。 */
const KeepAlive = registerPlugin<KeepAlivePlugin>('KeepAlive')

/** 只在 Capacitor 原生壳里显示这一节；网页产物同一份代码，这里恒 false。 */
export function keepAliveAvailable(): boolean {
  return isPackaged()
}

function toMode(raw: string | undefined): KeepAliveMode {
  return raw === 'audio' ? 'audio' : 'off'
}

function unsupported(): KeepAliveStatus {
  return { supported: false, mode: 'off', summary: '', lastError: '' }
}

function normalize(payload: KeepAlivePayload | null | undefined): KeepAliveStatus {
  return {
    supported: true,
    mode: toMode(payload?.mode),
    summary: typeof payload?.summary === 'string' ? payload.summary : '',
    lastError: typeof payload?.lastError === 'string' ? payload.lastError : '',
  }
}

/** 读一次状态。插件不存在时返回 supported:false，绝不抛。 */
export async function readKeepAliveStatus(): Promise<KeepAliveStatus> {
  if (!isPackaged()) return unsupported()
  try {
    return normalize(await KeepAlive.status())
  } catch {
    // status() 是这一版新增的；老插件只有 getMode()，退一步读它。
    try {
      const payload = await KeepAlive.getMode()
      return normalize(payload)
    } catch {
      return unsupported()
    }
  }
}

/**
 * 切换保活方式。成功返回新状态；失败把原因挂到 `lastError` 上返回，
 * 让界面统一从状态里取错误，而不是各写一套 toast。
 */
export async function setKeepAliveMode(mode: KeepAliveMode): Promise<KeepAliveStatus> {
  if (!isPackaged()) return unsupported()
  try {
    await KeepAlive.setMode({ mode })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ...(await readKeepAliveStatus()), lastError: message }
  }
  // 切完再读一次：summary 是原生侧按当前播放状态写的，只有 status() 里最新。
  return readKeepAliveStatus()
}
