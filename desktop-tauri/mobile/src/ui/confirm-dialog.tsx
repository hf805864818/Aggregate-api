import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { createConfirmQueue, type ConfirmQueue, type ConfirmQueueEntry } from '../core/confirm-queue'
import { t } from '../core/i18n'

export type ConfirmDialogProps = {
  title: string
  message: ReactNode
  confirmLabel: string
  cancelLabel?: string
  danger?: boolean
  busy?: boolean
  /** 非空时要求用户原样输入该文本，确认按钮才可用。 */
  requireText?: string
  requireLabel?: string
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger,
  busy = false,
  requireText,
  requireLabel,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState('')
  const requirement = requireText ?? ''

  useEffect(() => {
    setTyped('')
  }, [title, requirement])

  if (typeof document === 'undefined') return null
  const matched = !requirement || typed.trim() === requirement.trim()
  const dialog = (
    <div
      className='fc-confirm-backdrop'
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        background: 'rgba(8, 10, 14, 0.52)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
      onClick={event => {
        event.stopPropagation()
        if (!busy) onCancel()
      }}
    >
      <div
        role='alertdialog'
        aria-modal='true'
        style={{
          width: '100%',
          maxWidth: 360,
          background: 'var(--fc-card)',
          borderRadius: 'var(--fc-r-xl)',
          padding: 18,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          boxShadow: 'var(--fc-shadow-sheet)',
        }}
        onClick={event => event.stopPropagation()}
      >
        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--fc-text)' }}>{title}</div>
        <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--fc-text-secondary)', whiteSpace: 'pre-wrap' }}>
          {message}
        </div>
        {requirement ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label
              htmlFor='fc-confirm-require-input'
              style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}
            >
              {requireLabel || t('请输入「{text}」以确认', { text: requirement })}
            </label>
            <input
              id='fc-confirm-require-input'
              type='text'
              className='fc-input fc-mono'
              value={typed}
              disabled={busy}
              autoCapitalize='off'
              autoCorrect='off'
              autoComplete='off'
              onChange={event => setTyped(event.target.value)}
            />
          </div>
        ) : null}
        <div style={{ display: 'flex', gap: 10 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onCancel}>
            {cancelLabel || t('取消')}
          </button>
          <button
            type='button'
            className={`fc-btn ${danger ? 'is-danger' : 'is-primary'}`}
            style={{ flex: 1 }}
            disabled={busy || !matched}
            onClick={onConfirm}
          >
            {busy ? t('处理中…') : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
  return createPortal(dialog, document.body)
}

export type ConfirmOptions = {
  title: string
  message: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  requireText?: string
  requireLabel?: string
}

/** 应用内确认弹层的 Promise 封装：取消返回 false，确认返回 true。 */
export function useConfirm(): {
  confirm: (options: ConfirmOptions) => Promise<boolean>
  dialog: ReactNode
} {
  const queueRef = useRef<ConfirmQueue<ConfirmOptions> | null>(null)
  if (!queueRef.current) queueRef.current = createConfirmQueue<ConfirmOptions>()
  const [pending, setPending] = useState<ConfirmQueueEntry<ConfirmOptions> | null>(null)
  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>(resolve => {
        const queue = queueRef.current
        if (!queue) {
          resolve(false)
          return
        }
        // 已有确认弹层待处理：新请求立即 false，绝不覆盖旧 Promise（旧请求必然被结算）。
        if (!queue.request(options, resolve)) return
        setPending(queue.current())
      }),
    [],
  )
  // 组件卸载（或 hook 所在页面被关闭）时结算未决请求，避免 await 永久挂起。
  useEffect(
    () => () => {
      queueRef.current?.cancelAll()
    },
    [],
  )
  const close = (ok: boolean) => {
    if (!queueRef.current?.settle(ok)) return
    setPending(null)
  }
  const dialog = pending ? (
    <ConfirmDialog
      title={pending.options.title}
      message={pending.options.message}
      confirmLabel={pending.options.confirmLabel || t('确认')}
      cancelLabel={pending.options.cancelLabel}
      danger={pending.options.danger}
      requireText={pending.options.requireText}
      requireLabel={pending.options.requireLabel}
      onCancel={() => close(false)}
      onConfirm={() => close(true)}
    />
  ) : null
  return { confirm, dialog }
}
