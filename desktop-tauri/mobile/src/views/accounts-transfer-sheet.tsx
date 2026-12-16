import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fetchAccounts, type Account } from '../core/api'
import {
  ALL_ACCOUNTS_EXPORT_FILE,
  TransferError,
  ccSwitchProtocolLabel,
  defaultCcSwitchSelection,
  exportCounts,
  exportDocumentText,
  importErrorsOf,
  importSummaryCounts,
  importableCcSwitchProviders,
  mergeImportFileErrors,
  normalizeExportFiles,
  prepareImportFiles,
  previewImport,
  type CcSwitchProvider,
  type CcSwitchScan,
  type ExportFileItem,
  type ImportFileError,
  type ImportPreview,
  type ImportResponse,
  type PreparedImport,
  type TransferErrorCode,
} from '../core/accounts-transfer'
import {
  createProviderFromCcSwitch,
  fetchAccountExportFiles,
  fetchAccountsExport,
  fetchCcSwitchScan,
  importAccountsPayload,
} from '../core/accounts-transfer-api'
import {
  importAccountLimitExceeded,
  importSelectionLimitError,
  MAX_IMPORT_ACCOUNTS,
  readPickedFileText,
  shareOrDownloadTextFile,
} from '../core/accounts-transfer-file'
import { copyText, providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  ConnectedButtonGroup,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'

type TransferTab = 'export' | 'import' | 'ccswitch'
type ExportScope = 'all' | 'provider' | 'account'
type ImportPhase = 'pick' | 'preview' | 'confirm' | 'result'

type ExportFailure = { id?: string; name?: string; error?: string }
type GeneratedExportFile = { id: string; name: string; fileName: string; text: string }

function transferErrorText(error: unknown): string {
  if (error instanceof TransferError) {
    const code: TransferErrorCode = error.code
    switch (code) {
      case 'not-json':
        return t('文件不是有效 JSON：{reason}', { reason: error.detail || '' })
      case 'missing-accounts':
        return t('文件中缺少 accounts 数组')
      case 'invalid-document':
        return t('文件内容既不是导出文件、单账号文件，也不是账号数组')
      case 'custom-providers-not-array':
        return t('customProviders 必须是数组')
      case 'no-accounts':
        return t('所选文件中没有可导入的账号')
      case 'empty-file':
        return t('这个文件是空的')
      case 'read-failed':
        return t('读取文件失败：{reason}', { reason: error.detail || '' })
    }
  }
  return t(error instanceof Error ? error.message : String(error))
}

function accountLabel(account: Account): string {
  return (
    account.name?.trim() ||
    account.displayName?.trim() ||
    account.nickname?.trim() ||
    account.email?.trim() ||
    account.id
  )
}

function previewActionLabel(action: ImportPreview['items'][number]): string {
  if (action.action === 'update') return t('预计更新')
  if (action.action === 'add') return t('预计新增')
  return t('预计跳过')
}

function previewActionTone(action: ImportPreview['items'][number]): 'primary' | 'success' | 'warning' {
  if (action.action === 'update') return 'primary'
  if (action.action === 'add') return 'success'
  return 'warning'
}

/** 顶部统计小格：数字 + 标签。 */
function StatCell({ value, label, tone }: { value: number; label: string; tone?: 'danger' | 'warning' | 'success' }) {
  return (
    <div
      className='fc-inner-block'
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 2,
        padding: '8px 6px',
        minWidth: 0,
        flex: '1 1 72px',
      }}
    >
      <span
        style={{
          fontSize: 18,
          fontWeight: 800,
          color:
            tone === 'danger'
              ? 'var(--fc-danger)'
              : tone === 'warning'
                ? 'var(--fc-warning)'
                : tone === 'success'
                  ? 'var(--fc-primary)'
                  : 'var(--fc-text)',
        }}
      >
        {value}
      </span>
      <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', textAlign: 'center' }}>{label}</span>
    </div>
  )
}

export function AccountsTransferSheet({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<TransferTab>('export')
  const [accounts, setAccounts] = useState<Account[]>([])
  const [accountsLoaded, setAccountsLoaded] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    fetchAccounts(controller.signal)
      .then(res => {
        setAccounts(Array.isArray(res?.accounts) ? res.accounts : [])
        setAccountsLoaded(true)
      })
      .catch(() => {
        setAccountsLoaded(true)
      })
    return () => controller.abort()
  }, [])

  /* ─── 导出状态 ─────────────────────────────────────── */
  const [exportScope, setExportScope] = useState<ExportScope>('all')
  const [exportProvider, setExportProvider] = useState('')
  const [exportAccountId, setExportAccountId] = useState('')
  const [exportConfirm, setExportConfirm] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportedFiles, setExportedFiles] = useState<GeneratedExportFile[]>([])
  const [exportFailures, setExportFailures] = useState<ExportFailure[]>([])
  const [exportOpenIds, setExportOpenIds] = useState<Record<string, boolean>>({})
  const [providerPickerOpen, setProviderPickerOpen] = useState(false)
  const [accountPickerOpen, setAccountPickerOpen] = useState(false)

  const providerOptions: PickerOption[] = useMemo(() => {
    const seen = new Set<string>()
    const list: PickerOption[] = []
    for (const account of accounts) {
      const id = (account.provider || '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      list.push({ value: id, label: providerDisplayName(id) })
    }
    return list
  }, [accounts])

  const accountOptions: PickerOption[] = useMemo(
    () => accounts.map(account => ({
      value: account.id,
      label: accountLabel(account),
      subtitle: providerDisplayName(account.provider),
    })),
    [accounts],
  )

  useEffect(() => {
    if (!exportProvider && providerOptions.length) setExportProvider(providerOptions[0].value)
  }, [exportProvider, providerOptions])

  useEffect(() => {
    if (!exportAccountId && accounts.length) setExportAccountId(accounts[0].id)
  }, [exportAccountId, accounts])

  const scopeLabel = (() => {
    if (exportScope === 'all') return t('全部账号')
    if (exportScope === 'provider') {
      const found = providerOptions.find(option => option.value === exportProvider)
      return found ? t('提供商 {name}', { name: found.label }) : t('按提供商')
    }
    const found = accounts.find(account => account.id === exportAccountId)
    return found ? t('账号 {name}', { name: accountLabel(found) }) : t('单账号')
  })()

  async function handleExport(): Promise<void> {
    if (exportBusy) return
    if (exportScope === 'provider' && !exportProvider) {
      store.toast(t('请选择要导出的提供商'), 'danger')
      return
    }
    if (exportScope === 'account' && !exportAccountId) {
      store.toast(t('请选择要导出的账号'), 'danger')
      return
    }
    setExportBusy(true)
    try {
      if (exportScope === 'all') {
        const data = await fetchAccountsExport()
        const counts = exportCounts(data)
        if (!counts.accounts && !counts.customProviders) {
          store.toast(t('没有可导出的账号'), 'danger')
          setExportConfirm(false)
          return
        }
        const generated: GeneratedExportFile = {
          id: 'all',
          name: '',
          fileName: ALL_ACCOUNTS_EXPORT_FILE,
          text: exportDocumentText(data),
        }
        setExportedFiles([generated])
        setExportFailures([])
        setExportOpenIds({ all: true })
        store.toast(
          t('✅ 已导出 {count} 个账号{note}', {
            count: counts.accounts,
            note: counts.customProviders
              ? t('、{n} 个自定义提供商', { n: counts.customProviders })
              : '',
          }),
          'success',
        )
      } else {
        const selection = exportScope === 'provider' ? { provider: exportProvider } : { id: exportAccountId }
        const response = await fetchAccountExportFiles(selection)
        const { files, failed } = normalizeExportFiles(response)
        if (!files.length) {
          const first = failed[0]
          const detail = [first?.name || first?.id, first?.error].filter(Boolean).join(t('：'))
          if (failed.length) {
            store.toast(t('账号导出失败：{reason}', { reason: detail || t('没有可导出的账号') }), 'danger')
          } else {
            store.toast(t('没有可导出的账号'), 'danger')
          }
          setExportedFiles([])
          setExportFailures(failed)
          setExportConfirm(false)
          return
        }
        const generated: GeneratedExportFile[] = files.map((file: ExportFileItem) => ({
          id: file.id,
          name: file.name,
          fileName: file.fileName,
          text: exportDocumentText(file.content),
        }))
        setExportedFiles(generated)
        setExportFailures(failed)
        setExportOpenIds(generated.length === 1 ? { [generated[0].id]: true } : {})
        if (failed.length) {
          const first = failed[0]
          const detail = [first?.name || first?.id, first?.error].filter(Boolean).join(t('：'))
          store.toast(
            t('已导出 {count} 个账号文件，{failed} 个未导出：{reason}', {
              count: files.length,
              failed: failed.length,
              reason: detail,
            }),
            'danger',
          )
        } else {
          store.toast(t('✅ 已导出 {count} 个账号文件', { count: files.length }), 'success')
        }
      }
      setExportConfirm(false)
    } catch (error) {
      store.toast(t('账号导出失败：{reason}', { reason: transferErrorText(error) }), 'danger')
    } finally {
      setExportBusy(false)
    }
  }

  async function handleSaveExport(file: GeneratedExportFile): Promise<void> {
    try {
      const outcome = await shareOrDownloadTextFile(file.fileName, file.text, 'application/json')
      if (outcome.via === 'canceled') return
      if (outcome.via === 'share') store.toast(t('已打开系统分享'), 'success')
      else if (outcome.via === 'download') store.toast(t('已开始下载 {file}', { file: file.fileName }), 'success')
      else store.toast(t('当前设备不支持直接保存，请复制内容后手动保存'), 'info')
    } catch (error) {
      store.toast(t('保存失败：{reason}', { reason: transferErrorText(error) }), 'danger')
    }
  }

  async function handleCopyExport(file: GeneratedExportFile): Promise<void> {
    const ok = await copyText(file.text)
    store.toast(ok ? t('已复制到剪贴板') : t('复制失败'), ok ? 'success' : 'danger')
  }

  /* ─── 导入状态 ─────────────────────────────────────── */
  const [importPhase, setImportPhase] = useState<ImportPhase>('pick')
  const [prepared, setPrepared] = useState<PreparedImport | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importResult, setImportResult] = useState<ImportResponse | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState('')
  const [importFileNames, setImportFileNames] = useState<string[]>([])
  const importInputRef = useRef<HTMLInputElement | null>(null)

  function resetImport(): void {
    setImportPhase('pick')
    setPrepared(null)
    setImportPreview(null)
    setImportResult(null)
    setImportError('')
    setImportFileNames([])
    if (importInputRef.current) importInputRef.current.value = ''
  }

  async function handleImportFiles(list: FileList | null): Promise<void> {
    if (!list || !list.length || importBusy) return
    const picked = Array.from(list)
    const limitError = importSelectionLimitError(picked)
    if (limitError) {
      const message = limitError.code === 'too_many_files'
        ? t('一次最多选择 {n} 个导入文件。', { n: limitError.max })
        : t('文件「{name}」超过 {size} MiB 上限，无法导入。', {
            name: limitError.name || t('未知文件'),
            size: Math.round(limitError.maxBytes / 1024 / 1024),
          })
      setImportError(message)
      store.toast(message, 'danger')
      if (importInputRef.current) importInputRef.current.value = ''
      return
    }
    setImportError('')
    setImportBusy(true)
    try {
      const texts: Array<{ name: string; text: string }> = []
      const readErrors: ImportFileError[] = []
      for (const file of picked) {
        const name = file.name || t('未知文件')
        try {
          const raw = await readPickedFileText(file)
          if (!raw.trim()) {
            throw new TransferError('empty-file', '这个文件是空的')
          }
          texts.push({ name, text: raw })
        } catch (error) {
          if (picked.length === 1) throw error
          readErrors.push({ id: name, message: transferErrorText(error) })
        }
      }
      let next: PreparedImport
      if (texts.length) {
        next = prepareImportFiles(texts, { multi: picked.length > 1 })
        if (next.payload && importAccountLimitExceeded(next.payload.accounts.length)) {
          throw new Error(
            t('导入文件包含 {n} 个账号，超过单次上限 {max} 个。', {
              n: next.payload.accounts.length,
              max: MAX_IMPORT_ACCOUNTS,
            }),
          )
        }
      } else {
        next = {
          files: [],
          payload: null,
          fileErrors: [],
          accountCount: 0,
          customProviderCount: 0,
        }
      }
      if (readErrors.length) {
        next = {
          ...next,
          files: [
            ...readErrors.map(err => ({
              fileName: err.id,
              accountCount: 0,
              customProviderCount: 0,
              error: err.message,
            })),
            ...next.files,
          ],
          fileErrors: [...readErrors, ...next.fileErrors],
        }
      }
      const preview = next.payload ? previewImport(next.payload.accounts, accounts) : null
      setPrepared(next)
      setImportPreview(preview)
      setImportFileNames(picked.map(file => file.name || t('未知文件')))
      setImportPhase('preview')
    } catch (error) {
      const message = transferErrorText(error)
      setImportError(message)
      store.toast(message, 'danger')
    } finally {
      setImportBusy(false)
      if (importInputRef.current) importInputRef.current.value = ''
    }
  }

  async function handleExecuteImport(): Promise<void> {
    if (!prepared?.payload || importBusy) return
    setImportBusy(true)
    setImportError('')
    try {
      const raw = await importAccountsPayload(prepared.payload)
      const merged = mergeImportFileErrors(raw, prepared.fileErrors)
      setImportResult(merged)
      setImportPhase('result')
      const counts = importSummaryCounts(merged)
      const summary =
        t('新增 {added} 个、更新 {updated} 个', { added: counts.added, updated: counts.updated }) +
        (counts.skipped ? t('、跳过 {skipped} 个', { skipped: counts.skipped }) : '') +
        (counts.failed ? t('、失败 {failed} 个', { failed: counts.failed }) : '')
      store.toast(
        counts.failed
          ? t('导入完成：{summary}', { summary })
          : t('✅ 导入完成：{summary}', { summary }),
        counts.failed ? 'danger' : 'success',
      )
      if (counts.added || counts.updated || counts.customAdded || counts.customUpdated) {
        void store.refresh(true)
      }
    } catch (error) {
      const message = transferErrorText(error)
      setImportError(message)
      store.toast(message, 'danger')
    } finally {
      setImportBusy(false)
    }
  }

  /* ─── cc-switch 状态 ──────────────────────────────── */
  const [ccPhase, setCcPhase] = useState<'idle' | 'scanning' | 'ready'>('idle')
  const [ccScan, setCcScan] = useState<CcSwitchScan | null>(null)
  const [ccChecked, setCcChecked] = useState<Set<string>>(() => new Set())
  const [ccFailures, setCcFailures] = useState<Record<string, string>>({})
  const [ccConfirm, setCcConfirm] = useState(false)
  const [ccBusy, setCcBusy] = useState(false)
  const [ccResult, setCcResult] = useState<{ ok: number; fail: number; modelsFailed: number } | null>(null)

  async function runCcScan(): Promise<void> {
    if (ccBusy) return
    setCcPhase('scanning')
    setCcFailures({})
    setCcResult(null)
    try {
      const scan = await fetchCcSwitchScan()
      const next = scan || { available: false }
      setCcScan(next)
      setCcChecked(defaultCcSwitchSelection(next))
    } catch (error) {
      setCcScan({ available: false, reason: transferErrorText(error) })
      setCcChecked(new Set())
    } finally {
      setCcPhase('ready')
    }
  }

  useEffect(() => {
    if (tab === 'ccswitch' && ccPhase === 'idle') void runCcScan()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, ccPhase])

  const ccProviders: CcSwitchProvider[] = useMemo(() => {
    if (!Array.isArray(ccScan?.providers)) return []
    return ccScan.providers.filter((item): item is CcSwitchProvider => Boolean(item) && item.id !== undefined)
  }, [ccScan])
  const ccImportable = useMemo(() => importableCcSwitchProviders(ccScan), [ccScan])

  function toggleCcChecked(id: string): void {
    setCcChecked(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function handleExecuteCcImport(): Promise<void> {
    if (ccBusy) return
    const selected = ccImportable.filter(item => ccChecked.has(String(item.id)))
    if (!selected.length) return
    setCcBusy(true)
    setCcConfirm(false)
    setCcResult(null)
    const failures: Record<string, string> = { ...ccFailures }
    const checked = new Set(ccChecked)
    let ok = 0
    let fail = 0
    let modelsFailed = 0
    let firstError = ''
    for (const item of selected) {
      const id = String(item.id)
      try {
        const created = await createProviderFromCcSwitch(item)
        checked.delete(id)
        delete failures[id]
        ok += 1
        if (created.modelsError) {
          modelsFailed += 1
          console.warn('导入时写入初始模型清单失败:', created.modelsError)
        }
      } catch (error) {
        const message = transferErrorText(error)
        failures[id] = message
        fail += 1
        if (!firstError) firstError = message
      }
    }
    setCcChecked(checked)
    setCcFailures(failures)
    setCcResult({ ok, fail, modelsFailed })
    if (ok > 0) {
      void store.refresh(true)
      try {
        const fresh = await fetchCcSwitchScan()
        if (fresh) {
          setCcScan(fresh)
          const stillImportable = new Set(importableCcSwitchProviders(fresh).map(item => String(item.id)))
          setCcChecked(new Set([...checked].filter(id => stillImportable.has(id))))
        }
      } catch {
        // 重扫失败不影响已完成的导入结果
      }
    }
    if (ok > 0 && fail === 0) {
      store.toast(t('✅ 已从 cc-switch 导入 {n} 个供应商', { n: ok }), 'success')
    } else if (ok > 0) {
      store.toast(t('已导入 {ok} 个，失败 {fail} 个（失败项已标注在列表里）', { ok, fail }), 'danger')
    } else {
      store.toast(firstError || t('导入失败'), 'danger')
    }
    setCcBusy(false)
  }

  const tabTitle = tab === 'export' ? t('导出账号') : tab === 'import' ? t('导入账号') : t('cc-switch 导入')

  /* ─── 渲染：导出 ──────────────────────────────────── */
  function renderExport(): ReactNode {
    return (
      <>
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('导出范围')}</div>
          <ConnectedButtonGroup
            inCard
            options={[
              { id: 'all', label: t('全部账号') },
              { id: 'provider', label: t('按提供商') },
              { id: 'account', label: t('单账号') },
            ]}
            value={exportScope}
            onChange={next => {
              if (next === exportScope) return
              setExportScope(next)
              setExportConfirm(false)
            }}
          />
          {exportScope === 'provider' ? (
            <>
              <PickerTrigger
                valueLabel={providerOptions.find(option => option.value === exportProvider)?.label}
                placeholder={t('选择提供商')}
                disabled={exportBusy || !providerOptions.length}
                onClick={() => setProviderPickerOpen(true)}
                ariaLabel={t('选择提供商')}
              />
              <PickerSheet
                open={providerPickerOpen}
                title={t('选择提供商')}
                options={providerOptions}
                value={exportProvider}
                onSelect={value => {
                  setExportProvider(value)
                  setExportConfirm(false)
                }}
                onClose={() => setProviderPickerOpen(false)}
              />
            </>
          ) : null}
          {exportScope === 'account' ? (
            <>
              <PickerTrigger
                valueLabel={
                  accounts.find(account => account.id === exportAccountId)
                    ? accountLabel(accounts.find(account => account.id === exportAccountId) as Account)
                    : undefined
                }
                placeholder={t('选择账号')}
                disabled={exportBusy || !accountOptions.length}
                onClick={() => setAccountPickerOpen(true)}
                ariaLabel={t('选择账号')}
              />
              <PickerSheet
                open={accountPickerOpen}
                title={t('选择账号')}
                searchable
                options={accountOptions}
                value={exportAccountId}
                onSelect={value => {
                  setExportAccountId(value)
                  setExportConfirm(false)
                }}
                onClose={() => setAccountPickerOpen(false)}
              />
            </>
          ) : null}
          <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, lineHeight: 1.5 }}>
            {t('导出文件内含 accessToken / refreshToken / apiKey 等凭证与自定义提供商定义，可直接用于登录。请妥善保管，不要外传或上传到公共位置。')}
          </div>
          {exportScope === 'provider' ? (
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('本组每个账号会分别保存为一个 JSON 文件，包含被筛选隐藏的账号。')}
            </div>
          ) : null}

          {exportConfirm ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>
                {t('确认导出 {scope}？', { scope: scopeLabel })}
              </div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                {t('导出结果包含明文登录凭证，请妥善保管，不要外传或上传到公共位置。')}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type='button'
                  className='fc-btn is-sm'
                  style={{ flex: 1 }}
                  disabled={exportBusy}
                  onClick={() => setExportConfirm(false)}
                >
                  {t('取消')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-danger is-sm'
                  style={{ flex: 1.4 }}
                  disabled={exportBusy}
                  onClick={() => void handleExport()}
                >
                  {exportBusy ? t('导出中…') : t('确认导出')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ width: '100%' }}
              disabled={exportBusy || (exportScope === 'provider' && !providerOptions.length) || (exportScope === 'account' && !accountOptions.length)}
              onClick={() => {
                if (exportScope === 'provider' && !exportProvider) {
                  store.toast(t('请选择要导出的提供商'), 'danger')
                  return
                }
                if (exportScope === 'account' && !exportAccountId) {
                  store.toast(t('请选择要导出的账号'), 'danger')
                  return
                }
                setExportConfirm(true)
              }}
            >
              <GlyphIcon name='database' size={16} />
              <span>{t('导出账号')}</span>
            </button>
          )}
        </CommonCard>

        {exportedFiles.length ? (
          <CommonCard>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>
              {t('导出结果（{n} 个文件）', { n: exportedFiles.length })}
            </div>
            {exportedFiles.map(file => {
              const open = exportOpenIds[file.id] === true
              return (
                <div key={`${file.id}:${file.fileName}`} className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, wordBreak: 'break-all' }}>{file.fileName}</div>
                    {file.name ? (
                      <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{file.name}</div>
                    ) : null}
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
                      {t('{n} 字节 · 含明文凭证', { n: file.text.length })}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type='button'
                      className='fc-btn is-primary is-sm is-pill'
                      onClick={() => void handleSaveExport(file)}
                    >
                      {t('保存 / 分享')}
                    </button>
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      onClick={() => void handleCopyExport(file)}
                    >
                      <GlyphIcon name='copy' size={14} />
                      <span>{t('复制 JSON')}</span>
                    </button>
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      onClick={() => setExportOpenIds(prev => ({ ...prev, [file.id]: !open }))}
                    >
                      {open ? t('收起内容') : t('查看内容')}
                    </button>
                  </div>
                  {open ? (
                    <textarea
                      readOnly
                      className='fc-input'
                      aria-label={file.fileName}
                      value={file.text}
                      rows={6}
                      onFocus={event => event.currentTarget.select()}
                      style={{
                        width: '100%',
                        fontSize: 11,
                        lineHeight: 1.45,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                        resize: 'vertical',
                        maxHeight: 260,
                        whiteSpace: 'pre',
                        overflow: 'auto',
                      }}
                    />
                  ) : null}
                </div>
              )
            })}
            {exportFailures.length ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12, lineHeight: 1.5 }}>
                {t('失败 {n} 个：{detail}', {
                  n: exportFailures.length,
                  detail: exportFailures
                    .map(item => [item.name || item.id, item.error].filter(Boolean).join(t('：')))
                    .join(t('；')),
                })}
              </div>
            ) : null}
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('未安装原生文件插件时，「保存 / 分享」会优先调用系统分享，再回退浏览器下载；内容也可直接复制保存。')}
            </div>
          </CommonCard>
        ) : null}
      </>
    )
  }

  /* ─── 渲染：导入 ──────────────────────────────────── */
  function renderImport(): ReactNode {
    const failedPreviewFiles = prepared?.fileErrors || []
    const counts = importSummaryCounts(importResult)
    const errors = importErrorsOf(importResult)

    return (
      <>
        <input
          ref={importInputRef}
          type='file'
          accept='.json'
          multiple
          aria-hidden='true'
          tabIndex={-1}
          style={{
            position: 'fixed',
            left: '-9999px',
            top: 0,
            width: 1,
            height: 1,
            opacity: 0,
          }}
          onChange={event => {
            const files = event.currentTarget.files
            void handleImportFiles(files)
          }}
        />

        {importError ? (
          <div
            className='fc-inner-block'
            role='alert'
            style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600, lineHeight: 1.5 }}
          >
            {importError}
          </div>
        ) : null}

        {importPhase === 'pick' ? (
          <CommonCard>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('导入账号文件')}</div>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
              {t('支持选择多个 .json 文件：桌面端 / 网页端的账号导出文件、单账号导出文件或账号数组均可。单个坏文件不阻断其余有效文件。')}
            </div>
            <div className='fc-inner-block' style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
              {t('冲突处理与桌面端一致：按提供商 + 业务身份合并。命中已有账号则更新凭证与配置；未命中则追加为新账号；桌面端实时登录态账号会跳过。')}
            </div>
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ width: '100%' }}
              disabled={importBusy || !accountsLoaded}
              onClick={() => {
                const input = importInputRef.current
                if (!input) return
                input.value = ''
                input.click()
              }}
            >
              <GlyphIcon name='database' size={16} />
              <span>{importBusy ? t('读取中…') : t('选择 JSON 文件')}</span>
            </button>
          </CommonCard>
        ) : null}

        {importPhase === 'preview' && prepared ? (
          <>
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('导入预览')}</div>
                <button type='button' className='fc-btn is-sm is-pill' onClick={resetImport}>
                  {t('重新选择')}
                </button>
              </div>
              {importFileNames.length ? (
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', wordBreak: 'break-all' }}>
                  {importFileNames.join(t('、'))}
                </div>
              ) : null}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <StatCell value={prepared.accountCount} label={t('账号')} />
                <StatCell value={prepared.customProviderCount} label={t('自定义提供商定义')} />
                {importPreview ? (
                  <>
                    <StatCell value={importPreview.updateCount} label={t('预计更新')} />
                    <StatCell value={importPreview.addCount} label={t('预计新增')} tone='success' />
                    <StatCell value={importPreview.skipCount} label={t('预计跳过')} tone='warning' />
                  </>
                ) : null}
              </div>
              {prepared.files.length ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {prepared.files.map((file, index) => (
                    <div
                      key={`${file.fileName}:${index}`}
                      style={{
                        fontSize: 12,
                        color: file.error ? 'var(--fc-danger)' : 'var(--fc-text-secondary)',
                        lineHeight: 1.5,
                      }}
                    >
                      {file.error
                        ? t('{file}：{reason}', { file: file.fileName, reason: file.error })
                        : t('{file}：{accounts} 个账号、{providers} 个自定义提供商定义', {
                            file: file.fileName,
                            accounts: file.accountCount,
                            providers: file.customProviderCount,
                          })}
                    </div>
                  ))}
                </div>
              ) : null}
              {failedPreviewFiles.length && !prepared.payload ? (
                <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, lineHeight: 1.5 }}>
                  {t('所选文件都无法导入（失败 {n} 个）', { n: failedPreviewFiles.length })}
                </div>
              ) : null}
              <div className='fc-inner-block' style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                {t('冲突处理与桌面端一致：按提供商 + 业务身份合并。命中已有账号则更新凭证与配置；未命中则追加为新账号；桌面端实时登录态账号会跳过。')}
              </div>
              {prepared.payload ? (
                <button
                  type='button'
                  className='fc-btn is-primary'
                  style={{ width: '100%' }}
                  onClick={() => {
                    setImportError('')
                    setImportPhase('confirm')
                  }}
                >
                  {t('下一步：确认导入')}
                </button>
              ) : null}
            </CommonCard>

            {importPreview && importPreview.items.length ? (
              <CommonCard>
                <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('账号列表（预计处理方式）')}</div>
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('预计结果仅供参考，实际合并结果以服务端为准。')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
                  {importPreview.items.map(item => (
                    <div
                      key={`${item.index}:${item.id}`}
                      className='fc-inner-block'
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.name}
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: 'var(--fc-text-secondary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {providerDisplayName(item.provider)} · {item.id}
                        </div>
                        {item.action === 'skip' ? (
                          <div style={{ fontSize: 11, color: 'var(--fc-warning)' }}>
                            {item.reasonCode === 'reserved-desktop-id'
                              ? t('保留的桌面端账号 ID 不导入')
                              : t('桌面端实时登录态账号不随导出文件迁移')}
                          </div>
                        ) : null}
                      </div>
                      <TonalChip tone={previewActionTone(item)}>{previewActionLabel(item)}</TonalChip>
                    </div>
                  ))}
                </div>
              </CommonCard>
            ) : null}
          </>
        ) : null}

        {importPhase === 'confirm' && prepared?.payload ? (
          <CommonCard>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('确认导入账号？')}</div>
            <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
              {t('将导入 {accounts} 个账号{providers}。写入后不可自动撤销：命中已有账号会覆盖更新其凭证与配置。', {
                accounts: prepared.accountCount,
                providers: prepared.customProviderCount
                  ? t('、{n} 个自定义提供商定义', { n: prepared.customProviderCount })
                  : '',
              })}
            </div>
            {importPreview ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <StatCell value={importPreview.updateCount} label={t('预计更新')} />
                <StatCell value={importPreview.addCount} label={t('预计新增')} tone='success' />
                <StatCell value={importPreview.skipCount} label={t('预计跳过')} tone='warning' />
              </div>
            ) : null}
            {importError ? (
              <div style={{ color: 'var(--fc-danger)', fontSize: 12.5, lineHeight: 1.5 }} role='alert'>
                {importError}
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type='button'
                className='fc-btn is-sm'
                style={{ flex: 1 }}
                disabled={importBusy}
                onClick={() => {
                  setImportError('')
                  setImportPhase('preview')
                }}
              >
                {t('返回预览')}
              </button>
              <button
                type='button'
                className='fc-btn is-danger is-sm'
                style={{ flex: 1.4 }}
                disabled={importBusy}
                onClick={() => void handleExecuteImport()}
              >
                {importBusy ? t('导入中…') : t('确认导入')}
              </button>
            </div>
          </CommonCard>
        ) : null}

        {importPhase === 'result' && importResult ? (
          <>
            <CommonCard>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('导入结果')}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <StatCell value={counts.added} label={t('新增')} tone='success' />
                <StatCell value={counts.updated} label={t('更新')} />
                <StatCell value={counts.skipped} label={t('跳过')} tone={counts.skipped ? 'warning' : undefined} />
                <StatCell value={counts.failed} label={t('失败')} tone={counts.failed ? 'danger' : undefined} />
              </div>
              {counts.customAdded || counts.customUpdated ? (
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {t('自定义提供商：新增 {added} 个、更新 {updated} 个', {
                    added: counts.customAdded,
                    updated: counts.customUpdated,
                  })}
                </div>
              ) : null}
              {importResult.importNotice ? (
                <div className='fc-inner-block' style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                  {t(importResult.importNotice)}
                </div>
              ) : null}
              {importResult.warning ? (
                <div className='fc-inner-block' style={{ fontSize: 12, color: 'var(--fc-warning)', lineHeight: 1.5 }}>
                  {t(importResult.warning)}
                </div>
              ) : null}
            </CommonCard>

            {errors.failures.length || errors.skipped.length || errors.customProviderWarnings.length ? (
              <CommonCard>
                {errors.failures.length ? (
                  <>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fc-danger)' }}>
                      {t('失败 {n} 个', { n: errors.failures.length })}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
                      {errors.failures.map((item, index) => (
                        <div key={`fail:${index}`} style={{ fontSize: 12, lineHeight: 1.5 }}>
                          {item.id || t('未知文件')}：{t(item.message || t('未知原因'))}
                        </div>
                      ))}
                    </div>
                  </>
                ) : null}
                {errors.skipped.length ? (
                  <>
                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--fc-warning)' }}>
                      {t('跳过 {n} 个', { n: errors.skipped.length })}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto' }}>
                      {errors.skipped.map((item, index) => (
                        <div key={`skip:${index}`} style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                          {item.id || t('未知账号')}：{t(item.message || t('未知原因'))}
                        </div>
                      ))}
                    </div>
                  </>
                ) : null}
                {errors.customProviderWarnings.length ? (
                  <>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>{t('自定义提供商警告')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {errors.customProviderWarnings.map((item, index) => (
                        <div key={`cp:${index}`} style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                          {t('自定义提供商 {id}', { id: item.id || t('(无 id)') })}：{t(item.message || t('未知原因'))}
                        </div>
                      ))}
                    </div>
                  </>
                ) : null}
              </CommonCard>
            ) : null}

            <div style={{ display: 'flex', gap: 8 }}>
              <button type='button' className='fc-btn is-sm' style={{ flex: 1 }} onClick={resetImport}>
                {t('重新选择文件')}
              </button>
              <button type='button' className='fc-btn is-primary is-sm' style={{ flex: 1 }} onClick={onClose}>
                {t('完成')}
              </button>
            </div>
          </>
        ) : null}
      </>
    )
  }

  /* ─── 渲染：cc-switch ─────────────────────────────── */
  function renderCcSwitch(): ReactNode {
    const scan = ccScan
    const importableCount = ccImportable.length
    return (
      <>
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('从 cc-switch 导入')}</div>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={ccPhase === 'scanning' || ccBusy}
              onClick={() => void runCcScan()}
            >
              {t('重新扫描')}
            </button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
            {t('扫描的是网关所在机器的 ~/.cc-switch/cc-switch.db（不是手机本机）。每条配置会创建一个自定义提供商与其首个账号。')}
          </div>
          {scan?.path ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
              {scan.path}
            </div>
          ) : null}
          {ccPhase === 'scanning' ? (
            <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在扫描本机 cc-switch…')}</div>
          ) : !scan?.available ? (
            <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {scan?.reason || t('未能读取 cc-switch 数据')}
            </div>
          ) : (
            <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>
              {t('在 cc-switch 里找到 {total} 条配置，其中 {importable} 条可导入', {
                total: ccProviders.length,
                importable: importableCount,
              })}
            </div>
          )}
        </CommonCard>

        {ccPhase === 'ready' && scan?.available && ccProviders.length ? (
          <CommonCard>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {ccProviders.map(item => {
                const id = String(item.id)
                const canImport = item.importable === true
                const checked = ccChecked.has(id)
                const failure = ccFailures[id]
                const models = (Array.isArray(item.models) ? item.models : [])
                  .map(entry => String(entry || '').trim())
                  .filter(Boolean)
                const meta = failure
                  ? t('导入失败：{reason}', { reason: failure })
                  : canImport
                    ? `${String(item.baseUrl || '')}${models.length ? ` · ${t('{n} 个模型', { n: models.length })}` : ''}`
                    : String(item.reason || t('不支持导入'))
                return (
                  <div
                    key={id}
                    className='fc-inner-block'
                    role={canImport ? 'checkbox' : undefined}
                    aria-checked={canImport ? checked : undefined}
                    onClick={() => {
                      if (canImport && !ccBusy) toggleCcChecked(id)
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      cursor: canImport ? 'pointer' : 'default',
                      opacity: canImport ? 1 : 0.62,
                    }}
                  >
                    {canImport ? (
                      <span className={`fc-select-dot ${checked ? 'is-selected' : ''}`} aria-hidden='true'>
                        {checked ? <GlyphIcon name='check' size={14} /> : null}
                      </span>
                    ) : (
                      <span
                        style={{
                          width: 22,
                          height: 22,
                          flexShrink: 0,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: 'var(--fc-text-tertiary)',
                          fontSize: 16,
                        }}
                        aria-hidden='true'
                      >
                        –
                      </span>
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13.5, fontWeight: 700 }}>{String(item.name || id)}</span>
                        {canImport ? (
                          <TonalChip>{ccSwitchProtocolLabel(item.protocol)}</TonalChip>
                        ) : null}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: failure ? 'var(--fc-danger)' : 'var(--fc-text-secondary)',
                          lineHeight: 1.45,
                          wordBreak: 'break-all',
                        }}
                      >
                        {meta}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </CommonCard>
        ) : null}

        {ccResult ? (
          <CommonCard>
            <div style={{ fontSize: 13, fontWeight: 700 }}>{t('导入结果')}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <StatCell value={ccResult.ok} label={t('已导入')} tone='success' />
              <StatCell value={ccResult.fail} label={t('失败')} tone={ccResult.fail ? 'danger' : undefined} />
              {ccResult.modelsFailed ? (
                <StatCell value={ccResult.modelsFailed} label={t('模型清单未写入')} tone='warning' />
              ) : null}
            </div>
            {ccResult.modelsFailed ? (
              <div style={{ fontSize: 12, color: 'var(--fc-warning)', lineHeight: 1.5 }}>
                {t('有 {n} 个供应商已创建，但初始模型清单写入失败，可稍后到模型管理补登记。', { n: ccResult.modelsFailed })}
              </div>
            ) : null}
          </CommonCard>
        ) : null}

        {ccPhase === 'ready' && scan?.available ? (
          ccConfirm ? (
            <CommonCard>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('确认导入所选供应商？')}</div>
              <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                {t('将导入 {n} 个供应商：每个会新建一个自定义提供商和首个账号（含模型清单）。', {
                  n: ccImportable.filter(item => ccChecked.has(String(item.id))).length,
                })}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type='button'
                  className='fc-btn is-sm'
                  style={{ flex: 1 }}
                  disabled={ccBusy}
                  onClick={() => setCcConfirm(false)}
                >
                  {t('取消')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-primary is-sm'
                  style={{ flex: 1.4 }}
                  disabled={ccBusy}
                  onClick={() => void handleExecuteCcImport()}
                >
                  {ccBusy ? t('导入中…') : t('确认导入')}
                </button>
              </div>
            </CommonCard>
          ) : (
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ width: '100%' }}
              disabled={ccBusy || importableCount === 0 || ccChecked.size === 0}
              onClick={() => setCcConfirm(true)}
            >
              <GlyphIcon name='database' size={16} />
              <span>
                {ccBusy
                  ? t('导入中…')
                  : ccChecked.size
                    ? t('导入所选（{n}）', { n: ccChecked.size })
                    : t('导入所选')}
              </span>
            </button>
          )
        ) : null}
      </>
    )
  }

  return (
    <BottomSheet
      open
      title={tabTitle}
      onClose={onClose}
      fixedHeader={
        <ConnectedButtonGroup
          options={[
            { id: 'export', label: t('导出账号') },
            { id: 'import', label: t('导入账号') },
            { id: 'ccswitch', label: t('cc-switch 导入') },
          ]}
          value={tab}
          onChange={next => {
            if (next === tab) return
            setTab(next)
          }}
        />
      }
    >
      {tab === 'export' ? renderExport() : tab === 'import' ? renderImport() : renderCcSwitch()}
    </BottomSheet>
  )
}
