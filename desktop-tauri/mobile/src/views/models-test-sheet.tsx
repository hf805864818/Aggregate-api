import { useEffect, useMemo, useState } from 'react'
import {
  fetchAccounts,
  testModelOnline,
  type Account,
  type ManageModel,
  type ModelTestResponse,
} from '../core/api'
import { fetchModelAccessKeys, type ModelAccessKeyChoice } from '../core/models-api'
import {
  appendTestHistory,
  clampConcurrency,
  clampRounds,
  classifyTestFailure,
  clearTestHistory,
  collectHistoryImages,
  historyEntryFromSlot,
  historyModelKey,
  isModelTestOk,
  loadTestHistory,
  modelAccessKeyCanTest,
  normalizeTestResponse,
  planTestJobs,
  runWithConcurrency,
  summarizeSlots,
  usableTestAccounts,
  type FailureCategory,
  type TestHistoryEntry,
  type TestSlotState,
} from '../core/models-test-logic'
import { formatDateTime, formatDuration, providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  ConnectedButtonGroup,
  EmptyBlock,
  RecordCard,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import {
  DEFAULT_MOBILE_IMAGE_EDIT_PROMPT,
  DEFAULT_MOBILE_IMAGE_GENERATE_PROMPT,
  ModelTestImageParams,
  ModelTestImageResults,
} from './ModelTestImageView'

type ProtocolType =
  | 'chat_completions'
  | 'responses'
  | 'anthropic'
  | 'gemini'
  | 'images_generations'
  | 'images_edits'
  | 'embeddings'
  | 'rerank'
  | 'decisions'
  | 'systemone'

const PROTOCOL_OPTIONS: ReadonlyArray<{ id: ProtocolType; label: string }> = [
  { id: 'chat_completions', label: 'OpenAI Chat' },
  { id: 'responses', label: 'Responses' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'gemini', label: 'Gemini' },
]
const EMBEDDING_PROTOCOL_OPTIONS: ReadonlyArray<{ id: ProtocolType; label: string }> = [
  { id: 'embeddings', label: 'Embeddings' },
]
const RERANK_PROTOCOL_OPTIONS: ReadonlyArray<{ id: ProtocolType; label: string }> = [
  { id: 'rerank', label: 'Rerank' },
]
const DECISION_PROTOCOL_OPTIONS: ReadonlyArray<{ id: ProtocolType; label: string }> = [
  { id: 'decisions', label: 'Decisions' },
  { id: 'systemone', label: 'System One' },
]

function isModelTestAdminRequired(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const shaped = err as { type?: unknown; code?: unknown; status?: unknown; message?: unknown }
  const marker = (value: unknown) => typeof value === 'string' && value === 'model_test_admin_required'
  if (marker(shaped.type) || marker(shaped.code)) return true
  return shaped.status === 403
    && typeof shaped.message === 'string'
    && shaped.message.includes('role=admin')
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function failureHint(category: FailureCategory | null): string {
  switch (category) {
    case 'rate_limit':
      return t('该账号对这个模型正在限额冷却，等一会儿再试，或先测别的账号。')
    case 'auth':
      return t('上游拒绝了这条登录态：重新登录账号，或检查 Key 权限。')
    case 'not_found':
      return t('上游不认识这个模型名：先点「获取模型」刷新清单，或核对模型配置里的上游模型。')
    case 'timeout':
      return t('上游超时未返回：可减少账号数量或稍后重试。')
    case 'server':
      return t('上游服务异常（5xx）：稍后重试；若所有账号都报错，先检查模型目录与映射。')
    case 'network':
      return t('无法连接网关：检查网络或服务器状态。')
    case 'client':
      return t('请求被拒绝：检查测试协议、提示词或账号权限。')
    default:
      return t('调用失败，请查看下方错误详情。')
  }
}

function ResultDetail({ result, transportError }: { result?: ModelTestResponse; transportError?: string }) {
  const info = normalizeTestResponse(result)
  const failed = Boolean(transportError) || !isModelTestOk(result)
  const category = classifyTestFailure({
    status: info.status,
    error: transportError || info.error,
  })
  const metaParts: string[] = []
  const usageParts: string[] = []
  if (info.usage.promptTokens !== undefined) usageParts.push(`${t('输入')} ${info.usage.promptTokens}`)
  if (info.usage.completionTokens !== undefined) usageParts.push(`${t('输出')} ${info.usage.completionTokens}`)
  if (info.usage.totalTokens !== undefined) usageParts.push(`${t('合计')} ${info.usage.totalTokens}`)
  if (info.status) metaParts.push(`HTTP ${info.status}`)
  if (info.durationMs !== undefined) metaParts.push(formatDuration(info.durationMs))
  if (info.ttfbMs !== undefined) metaParts.push(`${t('首字')} ${formatDuration(info.ttfbMs)}`)
  if (info.attempts > 1) metaParts.push(t('尝试 {n} 次', { n: info.attempts }))
  if (info.upstreamModel && info.upstreamModel !== '') metaParts.push(`${t('上游模型')} ${info.upstreamModel}`)
  if (info.upstreamReasoning) metaParts.push(`${t('思考等级')} ${info.upstreamReasoning}`)
  if (info.apiKeyName) metaParts.push(`Key: ${info.apiKeyName}`)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <TonalChip tone={failed ? 'danger' : 'success'}>{failed ? t('调用失败') : t('连通正常')}</TonalChip>
        {metaParts.map(part => <TonalChip key={part}>{part}</TonalChip>)}
      </div>
      {failed ? (
        <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, wordBreak: 'break-word' }}>
          {transportError || info.error || t('上游没有给出可读的错误说明')}
          {category ? (
            <div style={{ color: 'var(--fc-text-secondary)', marginTop: 4 }}>{failureHint(category)}</div>
          ) : null}
        </div>
      ) : null}
      {usageParts.length > 0 ? (
        <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
          {t('用量')}：{usageParts.join(' · ')}
        </div>
      ) : null}
      {info.reasoning ? (
        <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {t('思考过程')}：{info.reasoning}
        </div>
      ) : null}
      {info.images.length > 0 ? (
        <ModelTestImageResults images={info.images} />
      ) : info.reply ? (
        <div className='fc-inner-block' style={{ fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {info.reply}
        </div>
      ) : null}
    </div>
  )
}

export function ModelTestSheet({ model, onClose }: { model: ManageModel; onClose: () => void }) {
  const modelId = model.id || model.name || ''
  const provider = model.provider || ''
  const isImage = model.kind === 'image'
    || model.supports_image_generation === true
    || model.supports_image_editing === true
    || model.effectiveProtocol === 'images'
  const supportsImageGen = isImage && (
    model.supports_image_generation === true
    || (model.supports_image_generation !== false && model.supports_image_editing !== true)
  )
  const supportsImageEdit = isImage && model.supports_image_editing === true
  const imageUnavailable = isImage && !supportsImageGen && !supportsImageEdit
  const isEmbedding = model.kind === 'embedding' || model.supports_embeddings === true
  const isRerank = model.kind === 'rerank' || model.supports_rerank === true
  const isDecision = model.kind === 'decision' || model.supports_decisions === true
  const imageProtocolOptions: ReadonlyArray<{ id: ProtocolType; label: string }> = [
    ...(supportsImageGen ? [{ id: 'images_generations' as const, label: t('图片生成') }] : []),
    ...(supportsImageEdit ? [{ id: 'images_edits' as const, label: t('图片编辑') }] : []),
  ]
  const initialProtocol: ProtocolType = isImage
    ? (supportsImageGen ? 'images_generations' : 'images_edits')
    : isEmbedding ? 'embeddings' : isRerank ? 'rerank' : isDecision ? 'decisions' : 'chat_completions'
  const defaultPromptFor = (proto: ProtocolType): string => (
    proto === 'images_generations'
      ? DEFAULT_MOBILE_IMAGE_GENERATE_PROMPT
      : proto === 'images_edits'
        ? DEFAULT_MOBILE_IMAGE_EDIT_PROMPT
        : isEmbedding ? t('你好') : isRerank ? t('人工智能') : isDecision ? t('订单破损，请尽快退款') : t('你好，请用一句话回答1+1等于几？')
  )

  const [protocol, setProtocol] = useState<ProtocolType>(() => initialProtocol)
  const [prompt, setPrompt] = useState(() => defaultPromptFor(initialProtocol))
  const [imageSize, setImageSize] = useState('')
  const [refImages, setRefImages] = useState<string[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [keys, setKeys] = useState<ModelAccessKeyChoice[]>([])
  const [selectedKeyId, setSelectedKeyId] = useState('')
  const [keyPickerOpen, setKeyPickerOpen] = useState(false)
  const [accountSelection, setAccountSelection] = useState<'auto' | 'all' | string[]>('auto')
  const [rounds, setRounds] = useState(1)
  const [concurrency, setConcurrency] = useState(2)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [slots, setSlots] = useState<TestSlotState[]>([])
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [adminRequired, setAdminRequired] = useState(false)
  const [history, setHistory] = useState<TestHistoryEntry[]>([])
  const [expandedHistory, setExpandedHistory] = useState('')

  const historyKey = historyModelKey(provider, modelId)
  const accountOptions = useMemo(() => usableTestAccounts(accounts, provider), [accounts, provider])
  const testableKeys = useMemo(() => keys.filter(modelAccessKeyCanTest).filter(key => Boolean(key.key)), [keys])
  const selectedKey = testableKeys.find(key => (key.id || key.name || '') === selectedKeyId)
  const isImageEdit = isImage && protocol === 'images_edits'

  useEffect(() => {
    setProtocol(initialProtocol)
    setPrompt(defaultPromptFor(initialProtocol))
    setImageSize('')
    setRefImages([])
    setSlots([])
    setAdminRequired(false)
    setAccountSelection('auto')
    setRounds(1)
    setProgress(null)
  }, [modelId, provider, initialProtocol])

  useEffect(() => {
    let alive = true
    void fetchAccounts()
      .then(res => {
        if (alive) setAccounts(Array.isArray(res?.accounts) ? res.accounts : [])
      })
      .catch(() => { /* ignore */ })
    void fetchModelAccessKeys()
      .then(res => {
        if (alive) setKeys(Array.isArray(res?.keys) ? res.keys : [])
      })
      .catch(() => { /* ignore */ })
    setHistory(loadTestHistory(historyKey))
    return () => {
      alive = false
    }
  }, [historyKey])

  const handleProtocolChange = (next: ProtocolType) => {
    const prevDefault = defaultPromptFor(protocol)
    setProtocol(next)
    if (!prompt.trim() || prompt.trim() === prevDefault) {
      setPrompt(defaultPromptFor(next))
    }
  }

  const effectiveProtocol = (): ProtocolType => (
    isImage
      ? (protocol === 'images_edits' && supportsImageEdit ? 'images_edits' : (supportsImageGen ? 'images_generations' : 'images_edits'))
      : isEmbedding
        ? 'embeddings'
        : isRerank
          ? 'rerank'
          : isDecision
            ? (protocol === 'systemone' ? 'systemone' : 'decisions')
            : protocol
  )

  const selectedAccountIds = Array.isArray(accountSelection) ? accountSelection : []
  const toggleAccount = (id: string) => {
    const base = Array.isArray(accountSelection)
      ? accountSelection
      : (accountSelection === 'all' ? accountOptions.map(option => option.id) : [])
    const next = base.includes(id) ? base.filter(item => item !== id) : [...base, id]
    setAccountSelection(next.length ? next : 'auto')
  }

  const handleRun = async () => {
    if (!modelId || !provider || busy || imageUnavailable) return
    // A2A-MODEL-TEST-KEY-FIX：模型测试必须用一把可用的网关 API Key（服务端不认面板
    // 会话）。没选中时不要空发请求 —— 否则服务端会把面板 token 当 Key 判成
    // invalid_api_key，界面误报「所选 API Key 已失效」。
    if (!selectedKey?.key) {
      store.toast(
        testableKeys.length === 0
          ? t('没有可用的管理员 API Key：请先在「网关 Key」页创建一把 role=admin 的 Key 后再测试')
          : t('请先在上方「管理员 API Key」里选择一把可用 Key 再测试'),
        'danger',
      )
      return
    }
    if (isImageEdit && !refImages.length) {
      store.toast(t('图片编辑需要至少选择 1 张参考图'), 'danger')
      return
    }
    const jobs = planTestJobs({
      accounts: accountOptions,
      selection: accountSelection,
      rounds,
    })
    if (!jobs.length) {
      store.toast(t('至少选一个测试账号'), 'danger')
      return
    }
    const proto = effectiveProtocol()
    const started = Date.now()
    setBusy(true)
    setAdminRequired(false)
    setProgress({ done: 0, total: jobs.length })
    const initialSlots: TestSlotState[] = jobs.map(job => ({
      id: job.id,
      accountId: job.accountId,
      accountLabel: job.accountLabel,
      round: job.round,
      state: 'running',
      startedAt: started,
    }))
    setSlots(initialSlots)
    try {
      const results = await runWithConcurrency(
        jobs,
        clampConcurrency(concurrency),
        async job => {
          try {
            const result = await testModelOnline(
              {
                provider,
                model: modelId,
                ...(job.accountId ? { account_id: job.accountId } : {}),
                prompt: prompt.trim() || defaultPromptFor(proto),
                protocol: proto,
                ...(isImage && imageSize ? { size: imageSize } : {}),
                ...(proto === 'images_edits' ? { images: refImages } : {}),
              },
              undefined,
              selectedKey?.key ? { apiKey: selectedKey.key } : undefined,
            )
            return { result }
          } catch (error) {
            return { error }
          }
        },
        (done, total, job, _index, value, error) => {
          setProgress({ done, total })
          setSlots(prev => prev.map(slot => {
            if (slot.id !== job.id) return slot
            const outcome = value as { result?: ModelTestResponse; error?: unknown } | undefined
            if (outcome?.result) {
              return { ...slot, state: 'done', finishedAt: Date.now(), result: outcome.result }
            }
            const transportError = errText(outcome?.error ?? error ?? t('请求失败'))
            if (isModelTestAdminRequired(outcome?.error ?? error)) setAdminRequired(true)
            return { ...slot, state: 'done', finishedAt: Date.now(), transportError }
          }))
        },
      )
      const finishedAt = Date.now()
      const finalSlots: TestSlotState[] = jobs.map((job, index) => {
        const outcome = results[index]
        if (outcome && outcome.ok) {
          const value = outcome.value as { result?: ModelTestResponse; error?: unknown }
          if (value?.result) {
            return { ...initialSlots[index], state: 'done', finishedAt, result: value.result }
          }
          const transportError = errText(value?.error ?? t('请求失败'))
          if (isModelTestAdminRequired(value?.error)) setAdminRequired(true)
          return { ...initialSlots[index], state: 'done', finishedAt, transportError }
        }
        const transportError = errText(outcome && !outcome.ok ? outcome.error : t('请求失败'))
        return { ...initialSlots[index], state: 'done', finishedAt, transportError }
      })
      setSlots(finalSlots)
      const entries = finalSlots.map(slot => historyEntryFromSlot({
        slot,
        modelId,
        provider,
        protocol: proto,
        prompt: prompt.trim() || defaultPromptFor(proto),
        now: finishedAt,
      }))
      const nextHistory = appendTestHistory(historyKey, entries)
      setHistory(nextHistory)
      const summary = summarizeSlots(finalSlots)
      if (summary.failed === 0) {
        store.toast(t('测试完成：{ok} 个成功', { ok: summary.ok }), 'success')
      } else {
        store.toast(t('测试完成：{ok} 个成功，{failed} 个失败', { ok: summary.ok, failed: summary.failed }), summary.ok > 0 ? 'info' : 'danger')
      }
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  const summary = summarizeSlots(slots)
  const historyImages = useMemo(() => collectHistoryImages(history).slice(0, 24), [history])

  const keyOptions: PickerOption[] = [
    { value: '', label: t('当前凭据（跟随登录 Key）'), subtitle: t('使用当前管理会话或 API Key') },
    ...testableKeys.map(key => {
      const id = key.id || key.name || ''
      return {
        value: id,
        label: key.name || id,
        subtitle: `${key.masked || ''}${key.source === 'env' ? ` · ${t('环境变量 Key')}` : key.role === 'admin' ? ` · ${t('管理员')}` : ''}`,
      }
    }),
  ]

  const clearHistory = () => {
    clearTestHistory(historyKey)
    setHistory([])
    setExpandedHistory('')
  }

  return (
    <BottomSheet open title={t('在线模型连通测试')} onClose={onClose}>
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <ProviderAvatar provider={provider} label={model.providerLabel} size={42} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className='fc-mono' style={{ fontSize: 14.5, fontWeight: 700, wordBreak: 'break-all' }}>
              {modelId}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {providerDisplayName(provider, model.providerLabel)}
            </div>
          </div>
        </div>

        {!imageUnavailable ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
              {t('调用协议')}
            </span>
            <ConnectedButtonGroup
              inCard
              options={
                isImage
                  ? imageProtocolOptions
                  : isEmbedding ? EMBEDDING_PROTOCOL_OPTIONS : isRerank ? RERANK_PROTOCOL_OPTIONS : isDecision ? DECISION_PROTOCOL_OPTIONS : PROTOCOL_OPTIONS
              }
              value={protocol}
              onChange={handleProtocolChange}
            />
          </div>
        ) : (
          <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5 }}>
            {t('该提供商当前未启用图片生成或图片编辑通道，请检查并更新提供商插件。')}
          </div>
        )}

        <textarea
          className='fc-textarea'
          rows={2}
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          placeholder={
            isImage
              ? (isImageEdit ? t('输入图片编辑指令…') : t('输入生图提示词…'))
              : isEmbedding ? t('输入测试文本…') : isRerank ? t('输入测试查询语句…') : isDecision ? t('输入待评估材料…') : t('输入测试提示词…')
          }
        />

        {isImage && !imageUnavailable ? (
          <ModelTestImageParams
            editing={isImageEdit}
            size={imageSize}
            onSizeChange={setImageSize}
            images={refImages}
            onImagesChange={setRefImages}
          />
        ) : null}

        <button
          type='button'
          className='fc-btn is-sm is-pill'
          style={{ width: '100%', justifyContent: 'space-between' }}
          onClick={() => setAdvancedOpen(open => !open)}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <GlyphIcon name='sliders' size={14} />
            {t('高级选项（Key / 账号 / 轮次 / 并发）')}
          </span>
          <GlyphIcon name={advancedOpen ? 'chevron-down' : 'chevron-right'} size={15} />
        </button>

        {advancedOpen ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('管理员 API Key')}
              </span>
              <PickerTrigger
                valueLabel={selectedKey ? (selectedKey.name || selectedKey.id || '') : t('当前凭据（跟随登录 Key）')}
                disabled={busy}
                onClick={() => setKeyPickerOpen(true)}
                ariaLabel={t('选择测试使用的 API Key')}
              />
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {testableKeys.length > 0
                  ? t('列出可用管理员 Key，未选择时使用当前登录凭据')
                  : t('未找到可用管理员 Key，将使用当前登录凭据')}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('测试账号（{n} 个可用）', { n: accountOptions.length })}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type='button'
                  className={accountSelection === 'auto' ? 'fc-btn is-tonal is-sm is-pill' : 'fc-btn is-sm is-pill'}
                  disabled={busy}
                  onClick={() => setAccountSelection('auto')}
                >
                  {t('自动（单个）')}
                </button>
                <button
                  type='button'
                  className={accountSelection === 'all' ? 'fc-btn is-tonal is-sm is-pill' : 'fc-btn is-sm is-pill'}
                  disabled={busy || accountOptions.length === 0}
                  onClick={() => setAccountSelection('all')}
                >
                  {t('全部账号')}
                </button>
                {accountOptions.map(account => {
                  const active = Array.isArray(accountSelection) && accountSelection.includes(account.id)
                  return (
                    <button
                      key={account.id}
                      type='button'
                      className={active ? 'fc-btn is-tonal is-sm is-pill' : 'fc-btn is-sm is-pill'}
                      disabled={busy}
                      onClick={() => toggleAccount(account.id)}
                    >
                      {account.label}
                    </button>
                  )
                })}
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {accountOptions.length === 0
                  ? t('该提供商没有可用账号，将按网关默认路由发送')
                  : accountSelection === 'auto'
                    ? t('默认只发送一次请求，由网关自动选择账号')
                    : accountSelection === 'all'
                      ? t('每个可用账号各发送一遍')
                      : t('已选 {n} 个账号', { n: selectedAccountIds.length })}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('轮次')}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  disabled={busy || rounds <= 1}
                  onClick={() => setRounds(value => clampRounds(value - 1))}
                >
                  −
                </button>
                <span className='fc-mono' style={{ minWidth: 20, textAlign: 'center', fontWeight: 700 }}>{rounds}</span>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  disabled={busy || rounds >= 5}
                  onClick={() => setRounds(value => clampRounds(value + 1))}
                >
                  +
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('并发数')}
              </span>
              <ConnectedButtonGroup
                options={[
                  { id: '1', label: '1' },
                  { id: '2', label: '2' },
                  { id: '3', label: '3' },
                ]}
                value={String(clampConcurrency(concurrency))}
                onChange={value => setConcurrency(clampConcurrency(value))}
              />
            </div>

            <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
              {t('默认仅发送一次请求。选择全部账号、指定账号或多轮会批量发送并消耗额度。')}
            </span>
          </div>
        ) : null}

        <button
          type='button'
          className='fc-btn is-primary'
          disabled={busy || imageUnavailable || (isImageEdit && !refImages.length)}
          onClick={() => void handleRun()}
        >
          <GlyphIcon name='bolt' size={16} />
          <span>
            {busy
              ? (progress
                ? t('正在测试（{done}/{total}）…', { done: progress.done, total: progress.total })
                : t('正在请求上游模型…'))
              : t('发送测试请求')}
          </span>
        </button>
      </CommonCard>

      {adminRequired ? (
        <CommonCard>
          <div style={{ fontSize: 13, fontWeight: 700 }}>{t('模型测试需要管理员 Key')}</div>
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('到「网关 Key」页新建一把 Key 并把角色选为「管理员」，或在「高级选项」里选择一把管理员 Key 后再测。')}
          </div>
          <button
            type='button'
            className='fc-btn is-primary'
            onClick={() => {
              onClose()
              store.setTab('keys')
            }}
          >
            <GlyphIcon name='key' size={16} />
            <span>{t('去换 Key')}</span>
          </button>
        </CommonCard>
      ) : null}

      {slots.length > 0 ? (
        <>
          <SectionHeader
            title={t('测试结果')}
            trailing={
              <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {busy
                  ? t('已完成 {done}/{total}', { done: summary.done, total: summary.total })
                  : t('成功 {ok} · 失败 {failed}', { ok: summary.ok, failed: summary.failed })}
              </span>
            }
          />
          {slots.map(slot => {
            const ok = !slot.transportError && isModelTestOk(slot.result)
            return (
              <RecordCard key={slot.id}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <TonalChip tone={slot.state === 'running' ? 'neutral' : ok ? 'success' : 'danger'}>
                    {slot.state === 'running' ? t('测试中') : ok ? t('成功') : t('失败')}
                  </TonalChip>
                  <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                    {slot.accountLabel || t('网关默认路由')}
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                    #{slot.round}
                  </span>
                </div>
                {slot.state === 'running' ? (
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                    {t('等待上游响应…')}
                  </div>
                ) : (
                  <ResultDetail result={slot.result} transportError={slot.transportError} />
                )}
              </RecordCard>
            )
          })}
        </>
      ) : null}

      {history.length > 0 ? (
        <>
          <SectionHeader
            title={t('测试历史（{n}）', { n: history.length })}
            trailing={
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={busy}
                onClick={clearHistory}
              >
                {t('清空历史')}
              </button>
            }
          />
          {historyImages.length > 0 ? (
            <CommonCard>
              <div style={{ fontSize: 12.5, fontWeight: 700 }}>{t('图片历史（{n}）', { n: historyImages.length })}</div>
              <ModelTestImageResults images={historyImages} />
            </CommonCard>
          ) : null}
          {history.map(entry => {
            const expanded = expandedHistory === entry.id
            const category = classifyTestFailure({ status: entry.status, error: entry.error })
            return (
              <RecordCard key={entry.id} onClick={() => setExpandedHistory(expanded ? '' : entry.id)}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <TonalChip tone={entry.ok ? 'success' : 'danger'}>{entry.ok ? t('成功') : t('失败')}</TonalChip>
                  <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                    {entry.accountLabel || t('网关默认路由')}
                  </span>
                  {entry.round ? <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>#{entry.round}</span> : null}
                  {entry.durationMs !== undefined ? (
                    <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{formatDuration(entry.durationMs)}</span>
                  ) : null}
                  <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
                    {formatDateTime(entry.at)}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', wordBreak: 'break-word' }}>
                  {entry.prompt ? `${t('提示词')}：${entry.prompt.slice(0, 80)}${entry.prompt.length > 80 ? '…' : ''}` : entry.protocol || ''}
                </div>
                {expanded ? (
                  <ResultDetail
                    result={{
                      ok: entry.ok,
                      status: entry.status,
                      error: entry.error,
                      reply: entry.reply,
                      reasoning: entry.reasoning,
                      images: entry.images,
                      accountId: entry.accountId,
                      accountName: entry.accountLabel,
                      protocol: entry.protocol,
                      duration_ms: entry.durationMs,
                      ttfb_ms: entry.ttfbMs,
                      upstream_model: entry.upstreamModel,
                      upstream_reasoning: entry.upstreamReasoning,
                      attempts: entry.attempts,
                      apiKeyName: entry.apiKeyName,
                      usage: entry.usage,
                    }}
                  />
                ) : null}
                {!expanded && !entry.ok && entry.error ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>
                    {entry.error}
                    {category ? ` · ${failureHint(category)}` : ''}
                  </div>
                ) : null}
                {!expanded && entry.images && entry.images.length > 0 && historyImages.length === 0 ? (
                  <ModelTestImageResults images={entry.images} />
                ) : null}
              </RecordCard>
            )
          })}
        </>
      ) : null}

      <PickerSheet
        open={keyPickerOpen}
        title={t('选择测试使用的 API Key')}
        options={keyOptions}
        value={selectedKeyId}
        onSelect={value => {
          setSelectedKeyId(value)
          setKeyPickerOpen(false)
        }}
        onClose={() => setKeyPickerOpen(false)}
      />
      {slots.length === 0 && history.length === 0 ? (
        <EmptyBlock
          icon='bolt'
          title={t('尚无测试记录')}
          description={t('发送一次测试请求后，结果明细与历史会显示在这里')}
        />
      ) : null}
    </BottomSheet>
  )
}
