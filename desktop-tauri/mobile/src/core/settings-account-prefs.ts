import { useEffect, useState } from 'react'
import { ACCOUNT_PREFS_EVENT, readAccountListPrefs, type AccountListPrefs } from './settings-misc'

/** 账号列表本地偏好（隐藏账号名 / 合计按筛选）：跨设置页与账号页实时同步。 */
export function useAccountListPrefs(): AccountListPrefs {
  const [prefs, setPrefs] = useState<AccountListPrefs>(() => readAccountListPrefs())
  useEffect(() => {
    const sync = () => setPrefs(readAccountListPrefs())
    window.addEventListener(ACCOUNT_PREFS_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(ACCOUNT_PREFS_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])
  return prefs
}
