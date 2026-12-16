import { t } from '../core/i18n'
import { isInsecureHttpBase } from '../core/servers'
import { GlyphIcon } from './icons'

/** 非回环 http:// 地址的明文传输警示（不改网络层，只做显著提示）。 */
export function InsecureHttpNotice({ base }: { base: string }) {
  if (!isInsecureHttpBase(base)) return null
  return (
    <div
      role='alert'
      style={{
        display: 'flex',
        gap: 8,
        alignItems: 'flex-start',
        border: '1px solid var(--fc-warning)',
        borderRadius: 10,
        padding: '8px 10px',
        fontSize: 12,
        lineHeight: 1.5,
        color: 'var(--fc-warning)',
      }}
    >
      <GlyphIcon name='alert' size={15} />
      <span>
        {t('正在通过明文 HTTP 传输，密码、API Key 与备份密码可能被同一网络内他人窃听；建议改用 HTTPS。')}
      </span>
    </div>
  )
}
