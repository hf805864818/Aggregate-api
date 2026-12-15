import { useState, type CSSProperties, type ReactNode } from 'react'
import { t } from '../core/i18n'
import { nextKvRowId, type McpKvRow } from '../core/tools-data'
import { store } from '../core/store'

/** 复制文本：优先 Clipboard API，不可用（非安全上下文 / WebView）时退回 execCommand。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 落到兜底路径
  }
  if (typeof document === 'undefined') return false
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type='button'
      className='fc-btn is-tonal is-sm is-pill'
      disabled={busy || !text}
      onClick={event => {
        event.stopPropagation()
        setBusy(true)
        void copyText(text).then(ok => {
          setBusy(false)
          store.toast(ok ? t('已复制') : t('复制失败，请手动选择后复制'), ok ? 'success' : 'danger')
        })
      }}
    >
      {label || t('复制')}
    </button>
  )
}

export function Field({
  label,
  hint,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  children: ReactNode
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{label}</span>
      {children}
      {hint ? <span style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>{hint}</span> : null}
    </label>
  )
}

export function FieldBlock({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{label}</span>
      {children}
      {hint ? <span style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)' }}>{hint}</span> : null}
    </div>
  )
}

export function ErrorBox({ message }: { message: string }) {
  if (!message) return null
  return (
    <div
      style={{
        borderRadius: 12,
        padding: '10px 12px',
        background: 'var(--fc-danger-soft)',
        color: 'var(--fc-danger)',
        fontSize: 12.5,
        lineHeight: 1.55,
        whiteSpace: 'pre-wrap',
      }}
    >
      {message}
    </div>
  )
}

export function NoticeBox({ message, tone = 'success' }: { message: string; tone?: 'success' | 'warning' | 'info' }) {
  if (!message) return null
  const style: CSSProperties =
    tone === 'warning'
      ? { background: 'var(--fc-warning-soft)', color: 'var(--fc-warning)' }
      : tone === 'info'
        ? { background: 'var(--fc-inset)', color: 'var(--fc-text-secondary)' }
        : { background: 'var(--fc-success-soft)', color: 'var(--fc-success)' }
  return (
    <div style={{ borderRadius: 12, padding: '10px 12px', fontSize: 12.5, lineHeight: 1.55, whiteSpace: 'pre-wrap', ...style }}>
      {message}
    </div>
  )
}

export function ToolCard({
  title,
  actions,
  children,
}: {
  title?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className='fc-common-card' style={{ gap: 10 }}>
      {title || actions ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {title ? <div style={{ fontSize: 15, fontWeight: 700 }}>{title}</div> : null}
          {actions ? <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  )
}

export function MetaLine({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
      {children}
    </div>
  )
}

export function CodeBlock({ text, maxHeight }: { text: string; maxHeight?: number }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: 12,
        borderRadius: 12,
        background: 'var(--fc-inset)',
        color: 'var(--fc-text)',
        fontSize: 11.5,
        lineHeight: 1.55,
        overflow: 'auto',
        maxHeight: maxHeight ?? 320,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      }}
    >
      {text}
    </pre>
  )
}

export function CodeChip({ children }: { children: ReactNode }) {
  return (
    <code
      style={{
        display: 'inline-block',
        padding: '2px 7px',
        borderRadius: 8,
        background: 'var(--fc-inset)',
        color: 'var(--fc-text)',
        fontSize: 11.5,
        wordBreak: 'break-all',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      }}
    >
      {children}
    </code>
  )
}

export function KvEditor({
  label,
  keyPlaceholder,
  valuePlaceholder,
  rows,
  onChange,
}: {
  label: string
  keyPlaceholder: string
  valuePlaceholder: string
  rows: McpKvRow[]
  onChange: (rows: McpKvRow[]) => void
}) {
  const addRow = () => onChange([...rows, { id: nextKvRowId(), key: '', value: '' }])
  const removeRow = (id: number) => onChange(rows.filter(item => item.id !== id))
  const updateRow = (id: number, patch: Partial<McpKvRow>) =>
    onChange(rows.map(item => (item.id === id ? { ...item, ...patch } : item)))

  return (
    <FieldBlock label={label}>
      {rows.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map(row => (
            <div key={row.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 12, background: 'var(--fc-inset)' }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className='fc-input'
                  style={{ height: 38, fontSize: 13, flex: 1 }}
                  value={row.key}
                  placeholder={keyPlaceholder}
                  onChange={event => updateRow(row.id, { key: event.currentTarget.value })}
                />
                <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => removeRow(row.id)}>
                  {t('移除')}
                </button>
              </div>
              <input
                className='fc-input'
                style={{ height: 38, fontSize: 13 }}
                type='password'
                value={row.value}
                placeholder={
                  row.maskedValue
                    ? t('已保存（{hint}），留空保持不变', { hint: row.maskedValue })
                    : valuePlaceholder
                }
                onChange={event => updateRow(row.id, { value: event.currentTarget.value })}
              />
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('暂无配置项，可按需添加')}</div>
      )}
      <div>
        <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={addRow}>
          + {t('添加一项')}
        </button>
      </div>
    </FieldBlock>
  )
}

export function CheckRow({
  checked,
  disabled = false,
  title,
  subtitle,
  note,
  onToggle,
}: {
  checked: boolean
  disabled?: boolean
  title: ReactNode
  subtitle?: ReactNode
  note?: ReactNode
  onToggle: () => void
}) {
  return (
    <button
      type='button'
      disabled={disabled}
      onClick={onToggle}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        width: '100%',
        textAlign: 'left',
        border: 'none',
        background: 'transparent',
        padding: '8px 4px',
        color: 'var(--fc-text)',
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      <span
        aria-hidden='true'
        style={{
          width: 20,
          height: 20,
          marginTop: 1,
          borderRadius: 6,
          border: `2px solid ${checked ? 'var(--fc-primary)' : 'var(--fc-border)'}`,
          background: checked ? 'var(--fc-primary)' : 'transparent',
          color: 'var(--fc-on-primary)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 12,
          fontWeight: 700,
          flexShrink: 0,
        }}
      >
        {checked ? '✓' : ''}
      </span>
      <span style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <span style={{ fontSize: 13.5, fontWeight: 600, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          {title}
          {subtitle}
        </span>
        {note ? <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', wordBreak: 'break-all' }}>{note}</span> : null}
      </span>
    </button>
  )
}
