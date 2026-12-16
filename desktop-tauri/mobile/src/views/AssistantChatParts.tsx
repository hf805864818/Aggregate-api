import { useEffect, useState } from 'react'
import {
  loadAssistantImage,
  type AssistantImageAsset,
} from '../core/api'
import { downloadBlob } from '../core/assistant-media'
import { mobileToolById, type ReplayToolItem } from '../core/assistant-chat'
import { mobileToolById as runtimeToolById, toolDisplayArguments } from '../core/assistant-tools'
import { t } from '../core/i18n'
import { TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'

export function GeneratedImageCard({ image }: { image: AssistantImageAsset }) {
  const [src, setSrc] = useState('')
  const [blob, setBlob] = useState<Blob | null>(null)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(false)

  useEffect(() => {
    const ac = new AbortController()
    let objectUrl = ''
    setSrc('')
    setBlob(null)
    setError('')
    loadAssistantImage(image.id, ac.signal)
      .then(data => {
        if (ac.signal.aborted) return
        objectUrl = URL.createObjectURL(data)
        setSrc(objectUrl)
        setBlob(data)
      })
      .catch(err => {
        if (!ac.signal.aborted) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      ac.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [image.id])

  const handleDownload = () => {
    if (!blob) return
    const ext = image.mime === 'image/jpeg' ? 'jpg' : image.mime === 'image/webp' ? 'webp' : 'png'
    downloadBlob(blob, `image-${image.id.slice(0, 8)}.${ext}`)
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        borderRadius: 14,
        overflow: 'hidden',
        border: '1px solid var(--fc-border)',
        background: 'var(--fc-inset)',
        padding: 8,
      }}
    >
      {error ? (
        <div style={{ color: 'var(--fc-danger)', fontSize: 12 }}>{t('读取图片失败：{message}', { message: error })}</div>
      ) : src ? (
        <button
          type='button'
          onClick={() => setZoom(true)}
          aria-label={t('查看图片')}
          style={{ border: 'none', padding: 0, background: 'transparent', cursor: 'zoom-in' }}
        >
          <img
            src={src}
            alt={t('生成的图片')}
            loading='lazy'
            decoding='async'
            style={{
              display: 'block',
              width: '100%',
              maxHeight: 260,
              objectFit: 'contain',
              borderRadius: 10,
              background: 'var(--fc-card)',
            }}
          />
        </button>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', padding: '18px 0', textAlign: 'center' }}>
          {t('正在读取图片…')}
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span className='fc-mono' style={{ fontSize: 11, color: 'var(--fc-text-secondary)' }}>
          {image.width && image.height ? `${image.width} × ${image.height}` : image.mime}
        </span>
        {src ? (
          <button type='button' className='fc-btn is-sm is-pill' onClick={handleDownload}>
            <GlyphIcon name='download' size={13} />
            <span>{t('下载图片')}</span>
          </button>
        ) : null}
      </div>
      {zoom && src ? (
        <div
          onClick={() => setZoom(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(0,0,0,0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <img
            src={src}
            alt={t('生成的图片')}
            decoding='async'
            style={{ maxWidth: '100%', maxHeight: '88vh', objectFit: 'contain', borderRadius: 8 }}
          />
        </div>
      ) : null}
    </div>
  )
}

export function AssistantImageGrid({ images }: { images: AssistantImageAsset[] }) {
  if (!images.length) return null
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))',
        gap: 8,
        marginTop: 8,
      }}
    >
      {images.map(image => <GeneratedImageCard key={image.id} image={image} />)}
    </div>
  )
}

export function AssistantToolCard({
  item,
  onConfirm,
  confirmDisabled,
}: {
  item: ReplayToolItem
  onConfirm?: (run: boolean) => void
  confirmDisabled?: boolean
}) {
  const meta = mobileToolById(item.call.name)
  const label = meta ? t(meta.label) : item.call.name
  const runtimeTool = runtimeToolById(item.call.name)
  const argsText = toolDisplayArguments(runtimeTool, item.call.arguments)
  const stateLabel =
    item.state === 'done'
      ? t('完成')
      : item.state === 'failed'
        ? t('失败')
        : item.state === 'cancelled'
          ? t('已取消')
          : item.state === 'running'
            ? t('执行中')
            : t('待确认')
  const tone =
    item.state === 'done'
      ? 'success'
      : item.state === 'failed'
        ? 'danger'
        : item.state === 'confirm'
          ? 'warning'
          : item.state === 'running'
            ? 'primary'
            : 'neutral'
  const detail = item.detail || (item.state === 'cancelled'
    ? t('这次工具调用没有保存完成结果，历史回放不会重新执行。')
    : '')
  const expandable = Boolean(argsText || detail || item.error)
  const plan = item.plan
  const planRows = plan?.table?.rows || []
  const planRowCount = plan ? (plan.table?.rows.length ?? 1) : 0

  if (item.state === 'confirm' && plan) {
    return (
      <div
        style={{
          maxWidth: '94%',
          width: '100%',
          borderRadius: 16,
          border: '1.5px solid var(--fc-warning, var(--fc-border))',
          background: 'var(--fc-card)',
          boxShadow: 'var(--fc-shadow-card)',
          padding: '12px 13px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          fontSize: 12.5,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <GlyphIcon name='terminal' size={14} />
          <span style={{ fontWeight: 700, color: 'var(--fc-text)' }}>
            {t('待确认')} · {label}
          </span>
          <TonalChip tone='warning'>{t('{n} 条改动', { n: planRowCount })}</TonalChip>
          {meta?.tag === 'cost' ? <TonalChip tone='warning'>{t('消耗额度')}</TonalChip> : null}
          {meta?.tag === 'danger' ? <TonalChip tone='danger'>{t('高危')}</TonalChip> : null}
        </div>
        <div style={{ color: 'var(--fc-text)', lineHeight: 1.5 }}>{plan.lead}</div>
        {plan.table && planRows.length ? (
          <div
            style={{
              overflowX: 'auto',
              borderRadius: 10,
              border: '1px solid var(--fc-border)',
              background: 'var(--fc-inset)',
            }}
          >
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 11.5 }}>
              <thead>
                <tr>
                  {plan.table.head.map((cell, i) => (
                    <th
                      key={i}
                      style={{
                        textAlign: 'left',
                        padding: '6px 8px',
                        fontWeight: 700,
                        color: 'var(--fc-text-secondary)',
                        borderBottom: '1px solid var(--fc-border)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {cell}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {planRows.slice(0, 20).map((row, i) => (
                  <tr key={i}>
                    {row.map((cell, j) => (
                      <td
                        key={j}
                        className={j === row.length - 1 ? 'fc-mono' : undefined}
                        style={{
                          padding: '6px 8px',
                          borderBottom: i < Math.min(planRows.length, 20) - 1 ? '1px solid var(--fc-border)' : 'none',
                          wordBreak: 'break-word',
                          verticalAlign: 'top',
                        }}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {plan.table && planRows.length > 20 ? (
          <div style={{ color: 'var(--fc-text-tertiary)', fontSize: 11.5 }}>
            {t('（仅显示前 20 条，共 {n} 条）', { n: planRows.length })}
          </div>
        ) : null}
        {plan.note ? (
          <div style={{ color: 'var(--fc-text-secondary)', fontSize: 11.5, lineHeight: 1.45 }}>{plan.note}</div>
        ) : null}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: 11.5,
              color: runtimeTool?.kind === 'run' ? 'var(--fc-danger)' : 'var(--fc-text-secondary)',
              flex: 1,
              minWidth: 120,
            }}
          >
            {runtimeTool?.kind === 'run' ? t('这会真实发起上游请求并消耗额度') : t('确认后立即生效')}
          </span>
          <span style={{ display: 'inline-flex', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={confirmDisabled}
              onClick={() => onConfirm?.(false)}
            >
              {t('取消')}
            </button>
            <button
              type='button'
              className={`fc-btn is-sm is-pill ${runtimeTool?.kind === 'run' ? 'is-danger' : 'is-primary'}`}
              disabled={confirmDisabled}
              onClick={() => onConfirm?.(true)}
            >
              {t('确认执行')}
            </button>
          </span>
        </div>
      </div>
    )
  }

  return (
    <div
      style={{
        maxWidth: '92%',
        borderRadius: 16,
        background: 'var(--fc-card)',
        boxShadow: 'var(--fc-shadow-card)',
        padding: '10px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        fontSize: 12.5,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <GlyphIcon name='terminal' size={14} />
        <span style={{ fontWeight: 700, color: 'var(--fc-text)' }}>{label}</span>
        <TonalChip tone={tone}>{stateLabel}</TonalChip>
        {item.auto ? <TonalChip tone='warning'>{t('已自动执行')}</TonalChip> : null}
        {meta?.tag === 'cost' ? <TonalChip tone='warning'>{t('消耗额度')}</TonalChip> : null}
        {meta?.tag === 'danger' ? <TonalChip tone='danger'>{t('高危')}</TonalChip> : null}
      </div>
      {item.summary ? (
        <div style={{ color: 'var(--fc-text-secondary)', fontSize: 12 }}>{item.summary}</div>
      ) : null}
      {item.error ? (
        <div style={{ color: 'var(--fc-danger)', fontSize: 12, whiteSpace: 'pre-wrap' }}>{item.error}</div>
      ) : null}
      <AssistantImageGrid images={item.images} />
      {expandable ? (
        <details open={item.state === 'failed' && Boolean(item.error || detail)}>
          <summary style={{ cursor: 'pointer', color: 'var(--fc-text-tertiary)', fontSize: 11.5 }}>
            {t('查看详情')}
          </summary>
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {argsText ? (
              <div>
                <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', marginBottom: 2 }}>{t('参数')}</div>
                <pre
                  className='fc-mono'
                  style={{
                    margin: 0,
                    padding: 8,
                    borderRadius: 10,
                    background: 'var(--fc-inset)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    fontSize: 11,
                    maxHeight: 220,
                    overflow: 'auto',
                  }}
                >
                  {argsText}
                </pre>
              </div>
            ) : null}
            {detail ? (
              <div>
                <div style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', marginBottom: 2 }}>{t('结果')}</div>
                <pre
                  className='fc-mono'
                  style={{
                    margin: 0,
                    padding: 8,
                    borderRadius: 10,
                    background: 'var(--fc-inset)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    fontSize: 11,
                    maxHeight: 260,
                    overflow: 'auto',
                  }}
                >
                  {detail}
                </pre>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </div>
  )
}
