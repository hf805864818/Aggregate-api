/** 手机端原生确认框的薄封装：测试 / 无 window 环境下直接放行。 */
export function confirmNative(message: string): boolean {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') return window.confirm(message)
  return true
}
