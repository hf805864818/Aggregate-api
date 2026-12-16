import { t } from '../core/i18n'
import { CommonCard } from './components'
import { GlyphIcon } from './icons'

/** 只读 Key / 会话过期时统一的锁定态卡片：说明 + 「用管理员账号登录」。 */
export function AdminLockCard({
  onLogin,
  message,
}: {
  onLogin: () => void
  message?: string
}) {
  return (
    <CommonCard>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span className='fc-list-icon-well'>
          <GlyphIcon name='shield' size={18} />
        </span>
        <div style={{ minWidth: 0, flex: 1, fontSize: 14, fontWeight: 600 }}>
          {message || t('这些设置需要管理员会话或管理员 Key')}
        </div>
      </div>
      <button type='button' className='fc-btn is-tonal is-pill' onClick={onLogin}>
        {t('用管理员账号登录')}
      </button>
    </CommonCard>
  )
}
