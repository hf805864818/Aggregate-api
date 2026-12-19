/**
 * 单飞确认队列（`useConfirm` 的纯逻辑内核）。
 *
 * 同一时刻只保留一个待确认请求：
 *   · 已有 pending 时，新的请求立即 resolve(false) 且不覆盖旧请求；
 *   · `settle` 只结算当前请求并清空槽位；
 *   · `cancelAll` 在组件卸载时把未决请求 resolve(false)，保证调用方的 await 一定结束。
 */
export type ConfirmQueueEntry<T> = {
  options: T
  resolve: (ok: boolean) => void
}

export type ConfirmQueue<T> = {
  /** 尝试占位；若已有 pending 则直接以 false 结算新请求并返回 false。 */
  request: (options: T, resolve: (ok: boolean) => void) => boolean
  /** 当前待确认请求（没有则为 null）。 */
  current: () => ConfirmQueueEntry<T> | null
  /** 结算当前请求；没有 pending 时返回 false。 */
  settle: (ok: boolean) => boolean
  /** 卸载 / 关闭时把所有未决请求以 false 结算。 */
  cancelAll: () => void
}

export function createConfirmQueue<T>(): ConfirmQueue<T> {
  let pending: ConfirmQueueEntry<T> | null = null
  return {
    request(options, resolve) {
      if (pending) {
        resolve(false)
        return false
      }
      pending = { options, resolve }
      return true
    },
    current() {
      return pending
    },
    settle(ok) {
      if (!pending) return false
      const entry = pending
      pending = null
      entry.resolve(ok)
      return true
    },
    cancelAll() {
      if (!pending) return
      const entry = pending
      pending = null
      entry.resolve(false)
    },
  }
}
