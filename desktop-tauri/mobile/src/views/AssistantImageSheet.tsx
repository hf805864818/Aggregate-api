import { useEffect, useRef, useState } from 'react'
import type { ManageModel } from '../core/api'
import { prepareImage } from '../core/assistant-media'
import { MAX_IMAGE_BYTES } from '../core/assistant-chat'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { BottomSheet, EmptyBlock, ListGroup, ListItem, TonalChip } from '../ui/components'

const MAX_REF_IMAGES = 4
const SIZE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: '自动' },
  { value: '1024x1024', label: '1024×1024' },
  { value: '1024x1536', label: '1024×1536' },
  { value: '1536x1024', label: '1536×1024' },
  { value: '512x512', label: '512×512' },
]
const COUNT_OPTIONS = [1, 2, 3, 4]
const QUALITY_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: '自动' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
]

export type AssistantImageInput = {
  mode: 'generate' | 'edit'
  prompt: string
  model: string
  n: number
  size: string
  quality: string
  images: string[]
}

function modelId(model: ManageModel): string {
  return model.id || model.name || ''
}

function modelList(models: ManageModel[], mode: 'generate' | 'edit'): ManageModel[] {
  return models.filter(model => {
    if (model.enabled === false) return false
    const flag = mode === 'edit' ? model.supports_image_editing : model.supports_image_generation
    if (flag === true) return true
    return model.kind === 'image' && flag !== false
  })
}

const fieldStyle = {
  width: '100%',
  boxSizing: 'border-box' as const,
  border: '1px solid var(--fc-border)',
  borderRadius: 12,
  background: 'var(--fc-card)',
  color: 'var(--fc-text)',
  fontSize: 13,
  lineHeight: 1.5,
  padding: '9px 11px',
  outline: 'none',
  resize: 'vertical' as const,
  fontFamily: 'inherit',
}

export function AssistantImageSheet({
  open,
  onClose,
  models,
  apiKeyReady,
  onSubmit,
}: {
  open: boolean
  onClose: () => void
  models: ManageModel[]
  apiKeyReady: boolean
  onSubmit: (input: AssistantImageInput) => Promise<boolean>
}) {
  const [mode, setMode] = useState<'generate' | 'edit'>('generate')
  const [model, setModel] = useState('')
  const [prompt, setPrompt] = useState('')
  const [count, setCount] = useState(1)
  const [size, setSize] = useState('')
  const [quality, setQuality] = useState('')
  const [refs, setRefs] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [attaching, setAttaching] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const candidates = modelList(models, mode)

  useEffect(() => {
    if (!open) return
    const list = modelList(models, mode)
    if (!list.some(item => modelId(item) === model)) {
      setModel(list[0] ? modelId(list[0]) : '')
    }
  }, [open, mode, models, model])

  const handleRefs = async (files: FileList | null) => {
    if (!files || !files.length) return
    const room = MAX_REF_IMAGES - refs.length
    if (room <= 0) {
      store.toast(t('一次最多 {n} 张图片。', { n: MAX_REF_IMAGES }), 'danger')
      return
    }
    setAttaching(true)
    try {
      const next = [...refs]
      for (const file of Array.from(files).slice(0, room)) {
        if (!/^image\/(png|jpeg|webp)$/i.test(file.type) && !/\.(png|jpe?g|webp)$/i.test(file.name)) {
          store.toast(t('只支持图片文件（PNG / JPG / WebP / GIF）。'), 'danger')
          continue
        }
        if (Number(file.size) > MAX_IMAGE_BYTES) {
          store.toast(
            t('「{name}」超过 {n} MB，换一张小一点的。', {
              name: file.name || t('未知文件'),
              n: MAX_IMAGE_BYTES / 1024 / 1024,
            }),
            'danger',
          )
          continue
        }
        try {
          next.push(await prepareImage(file))
        } catch (err) {
          store.toast(t('读取图片失败：{message}', { message: err instanceof Error ? err.message : String(err) }), 'danger')
        }
      }
      setRefs(next.slice(0, MAX_REF_IMAGES))
    } finally {
      setAttaching(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const submit = async () => {
    if (busy) return
    if (!apiKeyReady) {
      store.toast(t('请先选择一把 API Key'), 'danger')
      return
    }
    if (!model) {
      store.toast(t('请先选择图片模型'), 'danger')
      return
    }
    if (!prompt.trim()) {
      store.toast(t('请先填写提示词'), 'danger')
      return
    }
    if (mode === 'edit' && !refs.length) {
      store.toast(t('图片编辑需要至少 1 张参考图'), 'danger')
      return
    }
    setBusy(true)
    try {
      const ok = await onSubmit({
        mode,
        prompt: prompt.trim(),
        model,
        n: count,
        size,
        quality,
        images: refs,
      })
      if (ok) {
        setPrompt('')
        setRefs([])
        onClose()
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open={open}
      title={mode === 'edit' ? t('编辑图片') : t('生成图片')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ flex: 1, fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
            {t('这会真实发起上游请求并消耗额度')}
          </span>
          <button
            type='button'
            className='fc-btn is-tonal is-pill'
            disabled={busy || attaching || !apiKeyReady || !model}
            onClick={() => void submit()}
          >
            {busy
              ? (mode === 'edit' ? t('编辑中…') : t('生成中…'))
              : (mode === 'edit' ? t('编辑图片') : t('生成图片'))}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: 8 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          {(['generate', 'edit'] as const).map(value => (
            <button
              key={value}
              type='button'
              className={`fc-btn is-sm is-pill ${mode === value ? 'is-tonal' : ''}`}
              disabled={busy}
              onClick={() => setMode(value)}
            >
              {value === 'edit' ? t('编辑图片') : t('生成图片')}
            </button>
          ))}
        </div>

        {!apiKeyReady ? (
          <div style={{ fontSize: 12, color: 'var(--fc-warning, var(--fc-danger))' }}>
            {t('请先选择一把 API Key')}
          </div>
        ) : null}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
            {t('图片模型')}
          </span>
          {candidates.length === 0 ? (
            <EmptyBlock icon='image' title={t('没有可用的图片模型')} />
          ) : (
            <ListGroup>
              {candidates.slice(0, 40).map(item => {
                const id = modelId(item)
                const active = id === model
                return (
                  <ListItem
                    key={`${item.provider || ''}-${id}`}
                    icon='image'
                    title={id}
                    subtitle={item.providerLabel || item.provider || ''}
                    trailing={active ? <TonalChip tone='primary'>{t('当前')}</TonalChip> : null}
                    onClick={() => {
                      if (!busy) setModel(id)
                    }}
                  />
                )
              })}
            </ListGroup>
          )}
        </div>

        {mode === 'edit' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('参考图（{n}/{max}）', { n: refs.length, max: MAX_REF_IMAGES })}
              </span>
              <input
                ref={fileRef}
                type='file'
                accept='image/png,image/jpeg,image/webp'
                multiple
                style={{ display: 'none' }}
                onChange={e => void handleRefs(e.currentTarget.files)}
              />
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={busy || attaching || refs.length >= MAX_REF_IMAGES}
                onClick={() => fileRef.current?.click()}
              >
                {attaching ? t('处理中…') : t('添加参考图')}
              </button>
            </div>
            {refs.length ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {refs.map((src, index) => (
                  <div
                    key={`${index}-${src.slice(0, 24)}`}
                    style={{
                      position: 'relative',
                      width: 64,
                      height: 64,
                      borderRadius: 10,
                      overflow: 'hidden',
                      border: '1px solid var(--fc-border)',
                    }}
                  >
                    <img
                      src={src}
                      alt={t('图片 {n}', { n: index + 1 })}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                    <button
                      type='button'
                      aria-label={t('移除图片 {n}', { n: index + 1 })}
                      onClick={() => setRefs(prev => prev.filter((_, idx) => idx !== index))}
                      style={{
                        position: 'absolute',
                        top: 2,
                        right: 2,
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        border: 'none',
                        background: 'rgba(0,0,0,0.65)',
                        color: '#fff',
                        fontSize: 12,
                        lineHeight: '18px',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className='fc-inner-block' style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {t('图片编辑需要至少 1 张参考图')}
              </div>
            )}
          </div>
        ) : null}

        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
          <span>{t('提示词')}</span>
          <textarea
            rows={4}
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            placeholder={t('描述要生成或编辑的图片…')}
            style={fieldStyle}
          />
        </label>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
            {t('尺寸')}
          </span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {SIZE_OPTIONS.map(option => (
              <button
                key={option.value || '__auto__'}
                type='button'
                className={`fc-btn is-sm is-pill ${size === option.value ? 'is-tonal' : ''}`}
                disabled={busy}
                onClick={() => setSize(option.value)}
              >
                {option.value ? option.label : t(option.label)}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
              {t('数量')}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              {COUNT_OPTIONS.map(value => (
                <button
                  key={value}
                  type='button'
                  className={`fc-btn is-sm is-pill ${count === value ? 'is-tonal' : ''}`}
                  disabled={busy}
                  onClick={() => setCount(value)}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
              {t('质量')}
            </span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {QUALITY_OPTIONS.map(option => (
                <button
                  key={option.value || '__auto__'}
                  type='button'
                  className={`fc-btn is-sm is-pill ${quality === option.value ? 'is-tonal' : ''}`}
                  disabled={busy}
                  onClick={() => setQuality(option.value)}
                >
                  {option.value ? option.label : t(option.label)}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </BottomSheet>
  )
}
