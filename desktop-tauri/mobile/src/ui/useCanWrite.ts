import { useEffect, useState } from 'react'
import { hasPanelSession } from '../core/client'
import { resolveCanWrite } from '../core/plugin-store'
import { serverIdentity } from '../core/servers'

/** 读写口径与网关一致：有面板会话或当前 Key 为 admin 才能写。 */
export function useCanWrite(): boolean {
  const identity = serverIdentity()
  const [canWrite, setCanWrite] = useState(() => hasPanelSession())
  useEffect(() => {
    let alive = true
    const check = () => {
      setCanWrite(hasPanelSession())
      void resolveCanWrite()
        .then(next => {
          if (alive) setCanWrite(next)
        })
        .catch(() => {
          if (alive) setCanWrite(hasPanelSession())
        })
    }
    check()
    const onChanged = () => check()
    window.addEventListener('wb:management-session-changed', onChanged)
    window.addEventListener('wb:settings-load', onChanged)
    return () => {
      alive = false
      window.removeEventListener('wb:management-session-changed', onChanged)
      window.removeEventListener('wb:settings-load', onChanged)
    }
  }, [identity])
  return canWrite
}
