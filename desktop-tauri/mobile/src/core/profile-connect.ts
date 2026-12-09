import { isPackaged, normalizeBase } from './servers'
import { store } from './store'

/**
 * 「连接到这个网关」—— 档案里那条地址真正落地成一次连接。
 *
 * ── 为什么单独一层 ────────────────────────────────────────────
 * 「设为当前档案」只是服务端的一条记录（`active` 标记 + generation+1），
 * 它**不会**改变客户端连的是哪台网关。用户点「切换」时期待的是后者，
 * 所以真正的动作在这里：写 `agent2api.servers` + 切 `activeServer`，
 * 之后走现有的会话刷新 / 登录流程。
 *
 * 两种形态的落点不同：
 *   · 打包（Capacitor）形态：多网关地址表 + activeServer，重载后生效；
 *   · 网页形态：页面本身就由某一个网关托管，换网关 = 换 origin，
 *     直接跳到目标网关的 `/m` 入口。
 */

export type ConnectOutcome =
  /** 已写入本地地址表并切到该网关，调用方应当重载页面 */
  | { kind: 'switched'; base: string }
  /** 网页形态已发起跨 origin 跳转，调用方不要再做任何事 */
  | { kind: 'navigating'; href: string }

export function resolveGatewayBase(url: string): string {
  return normalizeBase(url)
}

export function resolveGatewayHref(url: string): string {
  const base = resolveGatewayBase(url)
  if (!base) return ''
  try {
    return new URL('/m', base).href
  } catch {
    return ''
  }
}

export function connectToGateway(input: { label: string; gatewayUrl: string }): ConnectOutcome {
  const base = resolveGatewayBase(input.gatewayUrl)
  if (!base) throw new Error('这个档案里的网关地址不合法')
  if (isPackaged()) {
    store.upsertServer({ name: input.label, base }, true)
    return { kind: 'switched', base }
  }
  const href = resolveGatewayHref(input.gatewayUrl)
  if (!href) throw new Error('这个档案里的网关地址不合法')
  window.location.assign(href)
  return { kind: 'navigating', href }
}
