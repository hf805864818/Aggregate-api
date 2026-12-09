import { useState } from 'react'
import { t } from '../core/i18n'
import { store, useStore } from '../core/store'
import { GlyphIcon } from './icons'

/**
 * 「还没选择接入方式」提示条。
 *
 * 只在「有档案但一条都没激活」时出现 —— 那正是首装向导里选了「稍后再说」的
 * 结果：档案已经落库，所以不该再弹整页向导；但设备确实还没有生效的接入方式，
 * 于是用一条可关闭的顶部提示把人领回向导。
 *
 * 关闭状态按「档案数量 + 当前生效 id」做签名存进 localStorage：档案集合变了
 * （又新建 / 切换成功）时提示条会重新出现，同一次状态下则不再打扰。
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
  const { profiles, profilesActiveId, profilesStatus } = useStore()
  const signature = `${profilesActiveId || 'none'}:${profiles.length}`
  const [dismissed, setDismissed] = useState(() => readDismissed(signature))

  if (profilesStatus !== 'ready' || profiles.length === 0 || profilesActiveId) return null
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
