import { useCallback, useState } from 'react'

/**
 * 「重载页面」的带兜底版本。
 *
 * 切换网关之后必须整页重载（后端 generation 变了，模型目录 / 头像 / 会话
 * 都按代缓存，前端没有按代重建的路径）。但重载**不保证发生**：某些 WebView
 * 会吞掉 `location.reload()`，此时页面看着像卡住，用户以为按钮没生效。
 *
 * 做法：调用后 800ms 内页面没卸载，就把 `reloadStuck` 立起来，界面上给出
 * 「请手动刷新」的提示。重载成功时页面已经走了，这个定时器不会有人看到。
 */
const STUCK_AFTER_MS = 800

export function useReloadSoon(): { reloadStuck: boolean; reload: () => void } {
  const [stuck, setStuck] = useState(false)

  const reload = useCallback(() => {
    setStuck(false)
    window.setTimeout(() => setStuck(true), STUCK_AFTER_MS)
    try {
      window.location.reload()
    } catch {
      setStuck(true)
    }
  }, [])

  return { reloadStuck: stuck, reload }
}
