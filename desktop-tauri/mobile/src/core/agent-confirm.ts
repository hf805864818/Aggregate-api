/** 手机端原生确认框的薄封装：fail-closed，window.confirm 不可用时中止操作。 */
export function confirmNative(message: string): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return false
  try {
    return window.confirm(message)
  } catch {
    return false
  }
}
