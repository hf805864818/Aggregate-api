import { useEffect, useMemo, useState } from 'react'
import {
  createCustomProvider,
  fetchCcSwitchImport,
  saveCustomProviderModels,
  type CcSwitchImportProvider,
  type CcSwitchImportScan,
} from '../core/api'
import { buildImportedProviderModels } from '../core/custom-provider-advanced'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { EmptyBlock, SectionHeader, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'

function protocolLabel(protocol?: string): string {
  if (protocol === 'anthropic') return 'Anthropic'
  if (protocol === 'gemini') return 'Gemini'
  if (protocol === 'responses') return 'Responses'
  if (protocol === 'images') return 'Images'
  if (protocol === 'embeddings') return 'Embeddings'
  if (protocol === 'rerank') return 'Rerank'
  if (protocol === 'decisions') return 'Decisions'
  if (protocol === 'systemone') return 'System One'
  return String(protocol || '')
}

function modelNote(item: CcSwitchImportProvider): string {
  const models = (Array.isArray(item.models) ? item.models : [])
    .map(entry => String(entry || '').trim())
    .filter(Boolean)
  if (!models.length) return ''
  const head = models.slice(0, 2).join(t('、'))
  const rest = models.length > 2 ? t(' 等 {n} 个', { n: models.length }) : ''
  return t(' · 模型 {head}{rest}', { head, rest })
}

/** 添加账号抽屉 → 「导入」页：扫描本机 cc-switch 并批量导入为自定义提供商 + 首个账号（N-08）。 */
export function CcSwitchImportPanel({ onDone }: { onDone: () => void }) {
  const [scan, setScan] = useState<CcSwitchImportScan | null>(null)
  const [scanning, setScanning] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [failures, setFailures] = useState<Map<string, string>>(() => new Map())
  const [footHint, setFootHint] = useState('')

  const loadScan = () => {
    if (scanning || busy) return
    setScanning(true)
    setFootHint('')
    setFailures(new Map())
    fetchCcSwitchImport()
      .then(data => {
        const next = data || { available: false, reason: t('响应为空') }
        setScan(next)
        setSelected(prev => {
          if (prev.size) return prev
          const ids = new Set<string>()
          for (const item of next.providers || []) {
            if (item.importable === true) ids.add(String(item.id))
          }
          return ids
        })
      })
      .catch(err => {
        setScan({
          available: false,
          reason: err instanceof Error ? err.message : t('未能读取 cc-switch 数据'),
        })
      })
      .finally(() => setScanning(false))
  }

  useEffect(() => {
    loadScan()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const providers = Array.isArray(scan?.providers) ? scan!.providers! : []
  const importable = useMemo(() => providers.filter(item => item.importable === true), [providers])
  const selectedItems = useMemo(
    () => importable.filter(item => selected.has(String(item.id))),
    [importable, selected],
  )

  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const runImport = async () => {
    if (busy || !selectedItems.length) return
    setBusy(true)
    setFootHint('')
    const nextFailures = new Map(failures)
    const nextSelected = new Set(selected)
    let ok = 0
    for (const item of selectedItems) {
      const id = String(item.id)
      nextFailures.delete(id)
      try {
        const created = await createCustomProvider({
          name: String(item.name || ''),
          protocol: String(item.protocol || 'chat_completions'),
          baseUrl: String(item.baseUrl || ''),
          apiKey: String(item.apiKey || ''),
        })
        const providerId = created?.provider?.id
        const { models, mappings } = buildImportedProviderModels(item)
        if (providerId && models.length) {
          try {
            await saveCustomProviderModels({ providerId, models, mappings })
          } catch {
            /* 模型登记失败不推翻已创建的提供商与账号（桌面同口径） */
          }
        }
        nextSelected.delete(id)
        ok += 1
      } catch (err) {
        nextFailures.set(id, err instanceof Error ? err.message : t('导入失败'))
      }
    }
    setFailures(nextFailures)
    setSelected(nextSelected)
    setBusy(false)
    const failedCount = selectedItems.length - ok
    if (ok > 0) {
      void store.refresh(true)
      if (scan) setScan({ ...scan })
    }
    if (ok > 0 && failedCount === 0) {
      store.toast(t('✅ 已从 cc-switch 导入 {n} 个供应商', { n: ok }), 'success')
      onDone()
      return
    }
    if (ok > 0) {
      store.toast(t('已导入 {ok} 个，失败 {fail} 个（失败项已标注在列表里）', { ok, fail: failedCount }), 'danger')
      return
    }
    const first = [...nextFailures.values()][0]
    setFootHint(first || t('导入失败'))
  }

  if (scanning && !scan) {
    return (
      <EmptyBlock
        icon='repeat'
        title={t('正在扫描本机 cc-switch…')}
        description={t('cc-switch 的数据位于网关所在电脑（~/.cc-switch/cc-switch.db）')}
      />
    )
  }

  if (!scan || !scan.available) {
    return (
      <>
        <EmptyBlock
          icon='alert'
          title={t('未能读取 cc-switch 数据')}
          description={scan?.reason || t('未能读取 cc-switch 数据')}
          action={
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={scanning}
              onClick={loadScan}
            >
              {scanning ? t('正在扫描本机 cc-switch…') : t('重新扫描')}
            </button>
          }
        />
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5, padding: '0 4px' }}>
          {t('cc-switch 的数据位于网关所在电脑（~/.cc-switch/cc-switch.db）')}
        </div>
      </>
    )
  }

  return (
    <>
      <SectionHeader
        title={t('从 cc-switch 导入')}
        trailing={
          <button
            type='button'
            className='fc-btn is-sm is-pill'
            disabled={scanning || busy}
            onClick={loadScan}
          >
            {scanning ? t('正在扫描本机 cc-switch…') : t('重新扫描')}
          </button>
        }
      />
      <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
        {t('在 cc-switch 里找到')} <b>{providers.length}</b> {t('条配置，其中')} <b>{importable.length}</b> {t('条可导入')}
      </div>
      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
        {t('cc-switch 的数据位于网关所在电脑（~/.cc-switch/cc-switch.db）')}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {providers.map(item => {
          const id = String(item.id)
          const canImport = item.importable === true
          const isSelected = selected.has(id)
          const failed = failures.get(id)
          const meta = failed
            ? t('导入失败：{reason}', { reason: failed })
            : canImport
              ? `${String(item.baseUrl || '')}${modelNote(item)}`
              : String(item.reason || t('不支持导入'))
          return (
            <button
              key={id}
              type='button'
              disabled={!canImport || busy}
              onClick={() => {
                if (canImport) toggle(id)
              }}
              className={`fc-batch-card-wrap ${isSelected ? 'is-selected' : ''}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                textAlign: 'left',
                border: '1px solid var(--fc-line)',
                borderRadius: 14,
                background: 'var(--fc-card)',
                padding: 12,
                opacity: canImport ? 1 : 0.62,
                color: 'inherit',
              }}
            >
              {canImport ? (
                <span className={`fc-select-dot ${isSelected ? 'is-selected' : ''}`} aria-hidden='true'>
                  {isSelected ? <GlyphIcon name='check' size={14} /> : null}
                </span>
              ) : (
                <span style={{ width: 22, flex: 'none' }} />
              )}
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700 }}>{String(item.name || id)}</span>
                  {canImport ? <TonalChip>{protocolLabel(item.protocol)}</TonalChip> : null}
                </span>
                <span
                  style={{
                    fontSize: 11.5,
                    color: failed ? 'var(--fc-danger)' : 'var(--fc-text-secondary)',
                    wordBreak: 'break-all',
                  }}
                >
                  {meta}
                </span>
              </span>
            </button>
          )
        })}
      </div>

      <button
        type='button'
        className='fc-btn is-primary'
        disabled={busy || selectedItems.length === 0}
        onClick={() => void runImport()}
      >
        {busy
          ? t('导入中…')
          : selectedItems.length
            ? t('导入所选（{n}）', { n: selectedItems.length })
            : t('导入所选')}
      </button>
      {footHint ? (
        <div style={{ fontSize: 12, color: 'var(--fc-danger)' }}>{footHint}</div>
      ) : null}
    </>
  )
}
