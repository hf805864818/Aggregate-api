import { useEffect, useState } from 'react'
import { t } from '../core/i18n'
import { resolveGatewayBase } from '../core/profile-connect'
import { store, useStore } from '../core/store'
import { GlyphIcon } from './icons'

/**
 * 「还没选择接入方式」提示条。
 *
 * 只在「有档案、但一条既没被设为当前、也不是客户端此刻连着的网关」时出现 ——
 * 那正是首装向导里选了「稍后再说」的结果：档案已经落库，所以不该再弹整页
 * 向导；但设备确实还没有生效的接入方式，于是用一条可关闭的顶部提示把人领回。
 *
 * 「客户端此刻连着的网关」也算数：用户点了「连接到这个网关」之后，就算没在
 * 设置里点过「设为当前」，这条提示也不该继续挂着。
 *
 * 关闭状态按「当前档案 id + 档案数量」做签名存进 localStorage：档案集合变了
 * （新建 / 设为当前 / 换服务器）时重新问一次，同一次状态下则不再打扰。
 */

const DISMISS_KEY = 'agent2api.mobile.profileHintDismissed'

function readDismissed(signature: string): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === signature
  } catch {
    return false
  }
}

function writeDismissed(signature: string): void {
  try {
    localStorage.setItem(DISMISS_KEY, signature)
  } catch {
    /* 存储不可用时只关掉本次，不阻塞界面 */
  }
}

export function ProfileHintBanner() {
  const { profiles, profilesActiveId, profilesStatus, server } = useStore()
  const signature = `${profilesActiveId || 'none'}:${profiles.length}`
  const [dismissed, setDismissed] = useState(() => readDismissed(signature))
  const currentBase = server?.base || ''

  // 档案集合变了（新建 / 设为当前 / 换服务器）就重新问一次「关过没有」：
  // 只靠 useState 初值会在切服务器后沿用上一台的关闭状态，提示条再也不出现。
  useEffect(() => {
    setDismissed(readDismissed(signature))
  }, [signature])

  if (profilesStatus !== 'ready' || profiles.length === 0 || profilesActiveId) return null
  // 已经连到某条档案的网关：选择其实做过，只是没点「设为当前」。
  const connectedToProfile = profiles.some(item => {
    const base = resolveGatewayBase(item.gatewayUrl)
    return Boolean(base) && base === currentBase
  })
  if (connectedToProfile) return null
  if (dismissed) return null

  return (
    <div className='fc-conn-banner-wrap' role='status' aria-live='polite'>
      <div className='fc-conn-banner is-warning'>
        <GlyphIcon name='alert' size={16} />
        <span className='fc-conn-text'>{t('还没选择接入方式')}</span>
        <div className='fc-conn-actions'>
          <button
            type='button'
            className='fc-conn-retry'
            onClick={() => store.openProfileWizard()}
          >
            {t('去选择')}
          </button>
          <button
            type='button'
            className='fc-conn-close'
            aria-label={t('关闭')}
            title={t('关闭')}
            onClick={() => {
              writeDismissed(signature)
              setDismissed(true)
            }}
          >
            <GlyphIcon name='close' size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
