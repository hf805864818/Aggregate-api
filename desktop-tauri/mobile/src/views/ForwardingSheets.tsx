import { useEffect, useMemo, useRef, useState } from 'react'
import {
  createKey,
  fetchKeys,
  fetchManageModels,
  removeModelMapping,
  resetKeyUsage,
  saveModelMapping,
  testModelOnline,
  updateKey,
  type GatewayKey,
  type GatewayKeyRole,
  type ManageMapping,
  type ManageModel,
  type ModelTestResponse,
  type ProviderSummary,
} from '../core/api'
import { KeyUsageLimitCard, mobileDraftFromLimit, parseMobileUsageDraft } from './KeyUsageLimitCard'
import {
  DEFAULT_MOBILE_IMAGE_EDIT_PROMPT,
  DEFAULT_MOBILE_IMAGE_GENERATE_PROMPT,
  ModelTestImageParams,
  ModelTestImageResults,
} from './ModelTestImageView'
import { readApiKey } from '../core/client'
import { formatDuration, providerDisplayName } from '../core/format'
import {
  danglingMappingKey,
  danglingMappings,
  danglingState,
  isDanglingDefault,
  removeDanglingMappings,
} from '../core/models-batch'
import { t } from '../core/i18n'
import {
  fetchModelAccessKeys,
  isNonChatModel,
  modelApiKeyAllowsTest,
  modelApiKeyLabel,
  readRememberedModelTestKeyId,
  saveRememberedModelTestKeyId,
  type ModelApiKey,
} from '../core/model-fingerprint'
import { getCachedModels, loadCachedModels, updateCachedModels } from '../core/page-cache'
import { serverIdentity } from '../core/servers'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  ConnectedButtonGroup,
  EmptyBlock,
  RecordCard,
  SearchField,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { useConfirm } from '../ui/confirm-dialog'
import {
  buildModelCandidates,
  canonicalModelSelection,
  filterModelCandidates,
  modelScopeCounts,
  normalizeListMode,
  type ListMode,
} from '../core/key-model-scope'
import { ModelFingerprintPanel } from './ModelFingerprintPanel'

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
  | 'tts'
  | 'transcription'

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

const TTS_PROTOCOL_OPTIONS: ReadonlyArray<{ id: ProtocolType; label: string }> = [
  { id: 'tts', label: 'Speech' },
]

const TRANSCRIPTION_PROTOCOL_OPTIONS: ReadonlyArray<{ id: ProtocolType; label: string }> = [
  { id: 'transcription', label: 'Transcription' },
]

/* ─── 1. 在线模型测试抽屉 ────────────────────────────────── */

export function ModelTestSheet({
  model,
  initialMode = 'connectivity',
  onClose,
}: {
  model: ManageModel
  initialMode?: 'connectivity' | 'fingerprint'
  onClose: () => void
}) {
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
  const isTts = model.kind === 'speech' || model.effectiveProtocol === 'tts' || model.effectiveProtocol === 'gemini_tts'
  const isTranscription = model.kind === 'transcription' || model.effectiveProtocol === 'transcription'
  const isNonChat = isNonChatModel(model)
  const [mode, setMode] = useState<'connectivity' | 'fingerprint'>(() =>
    !isNonChat && initialMode === 'fingerprint' ? 'fingerprint' : 'connectivity',
  )
  const [apiKeys, setApiKeys] = useState<ModelApiKey[]>([])
  const [apiKeyId, setApiKeyId] = useState(() => readRememberedModelTestKeyId())
  const [keysLoading, setKeysLoading] = useState(true)
  const [keyPickerOpen, setKeyPickerOpen] = useState(false)
  const imageProtocolOptions: ReadonlyArray<{ id: ProtocolType; label: string }> = [
    ...(supportsImageGen ? [{ id: 'images_generations' as const, label: '图片生成' }] : []),
    ...(supportsImageEdit ? [{ id: 'images_edits' as const, label: '图片编辑' }] : []),
  ]
  const initialProtocol: ProtocolType = isImage
    ? (supportsImageGen ? 'images_generations' : 'images_edits')
    : isEmbedding
      ? 'embeddings'
      : isRerank
        ? 'rerank'
        : isDecision
          ? 'decisions'
          : isTts
            ? 'tts'
            : isTranscription
              ? 'transcription'
              : 'chat_completions'
  const defaultPromptFor = (proto: ProtocolType): string => (
    proto === 'images_generations'
      ? DEFAULT_MOBILE_IMAGE_GENERATE_PROMPT
      : proto === 'images_edits'
        ? DEFAULT_MOBILE_IMAGE_EDIT_PROMPT
        : isEmbedding
          ? '你好'
          : isRerank
            ? '人工智能'
            : isDecision
              ? '订单破损，请尽快退款'
              : isTts
                ? '你好，这是一次语音合成连通性测试。'
                : isTranscription
                  ? ''
                  : '你好，请用一句话回答1+1等于几？'
  )
  const [protocol, setProtocol] = useState<ProtocolType>(() => initialProtocol)
  const [prompt, setPrompt] = useState(() => defaultPromptFor(initialProtocol))
  const [imageSize, setImageSize] = useState('')
  const [refImages, setRefImages] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ModelTestResponse | null>(null)
  const isImageEdit = isImage && protocol === 'images_edits'

  useEffect(() => {
    setMode(!isNonChat && initialMode === 'fingerprint' ? 'fingerprint' : 'connectivity')
    setProtocol(initialProtocol)
    setPrompt(defaultPromptFor(initialProtocol))
    setImageSize('')
    setRefImages([])
    setResult(null)
  }, [modelId, provider, initialProtocol, initialMode, isNonChat])

  useEffect(() => {
    const ac = new AbortController()
    setKeysLoading(true)
    fetchModelAccessKeys(ac.signal)
      .then(list => {
        if (ac.signal.aborted) return
        setApiKeys(list)
        setApiKeyId(prev => {
          if (prev && list.some(k => k.id === prev)) return prev
          const allowedFirst = list.find(k => modelApiKeyAllowsTest(k, modelId, provider))?.id
          const chosen = allowedFirst || list[0]?.id || ''
          if (chosen) saveRememberedModelTestKeyId(chosen)
          return chosen
        })
      })
      .catch(() => {})
      .finally(() => {
        if (!ac.signal.aborted) setKeysLoading(false)
      })
    return () => ac.abort()
  }, [modelId, provider])

  const selectedKey = useMemo(
    () => apiKeys.find(item => item.id === apiKeyId) || null,
    [apiKeys, apiKeyId],
  )
  const keyAllowed = Boolean(selectedKey && modelApiKeyAllowsTest(selectedKey, modelId, provider))
  const hasFallbackKey = !apiKeys.length && Boolean(readApiKey())
  const keyOptions: PickerOption[] = useMemo(
    () => apiKeys.map(k => ({ value: k.id, label: modelApiKeyLabel(k) })),
    [apiKeys],
  )
  const apiKeyField = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
        {t('API Key')}
      </span>
      <PickerTrigger
        valueLabel={
          selectedKey
            ? modelApiKeyLabel(selectedKey)
            : keysLoading
              ? t('正在读取 API Key…')
              : hasFallbackKey
                ? t('当前登录 API Key')
                : ''
        }
        placeholder={t('请选择 API Key')}
        disabled={keysLoading || !apiKeys.length}
        onClick={() => setKeyPickerOpen(true)}
        ariaLabel={t('API Key')}
      />
      {selectedKey && !keyAllowed ? (
        <span style={{ fontSize: 12, color: 'var(--fc-danger)' }}>
          {t('所选 API Key 无权调用此模型或提供商')}
        </span>
      ) : null}
    </div>
  )

  const handleProtocolChange = (next: ProtocolType) => {
    const prevDefault = defaultPromptFor(protocol)
    setProtocol(next)
    if (!prompt.trim() || prompt.trim() === prevDefault) {
      setPrompt(defaultPromptFor(next))
    }
  }

  const handleRunTest = async () => {
    if (!modelId || !provider || busy || imageUnavailable) return
    if (!selectedKey && !hasFallbackKey) {
      store.toast(t('请先选择一把 API Key'), 'danger')
      return
    }
    if (selectedKey && !keyAllowed) {
      store.toast(t('所选 API Key 无权调用此模型或提供商'), 'danger')
      return
    }
    if (isImageEdit && !refImages.length) {
      store.toast(t('图片编辑需要至少选择 1 张参考图'), 'danger')
      return
    }
    setBusy(true)
    setResult(null)
    try {
      const effectiveProtocol: ProtocolType = isImage
        ? (protocol === 'images_edits' && supportsImageEdit ? 'images_edits' : (supportsImageGen ? 'images_generations' : 'images_edits'))
        : isEmbedding
          ? 'embeddings'
          : isRerank
            ? 'rerank'
            : isDecision
              ? (protocol === 'systemone' ? 'systemone' : 'decisions')
              : isTts
                ? 'tts'
                : isTranscription
                  ? 'transcription'
                  : protocol
      const res = await testModelOnline(
        {
          provider,
          model: modelId,
          prompt: prompt.trim() || defaultPromptFor(effectiveProtocol),
          protocol: effectiveProtocol,
          ...(isImage && imageSize ? { size: imageSize } : {}),
          ...(effectiveProtocol === 'images_edits' ? { images: refImages } : {}),
        },
        selectedKey?.key ? { apiKey: selectedKey.key } : undefined,
      )
      setResult(res)
    } catch (err) {
      setResult({
        ok: false,
        error: err instanceof Error ? err.message : t('请求失败'),
      })
    } finally {
      setBusy(false)
    }
  }

  const images = Array.isArray(result?.images) ? result.images : []
  const durationMs = result?.durationMs ?? result?.duration_ms
  const accountLabel = result?.accountName || result?.account_name || result?.accountId || result?.account_id
  const succeeded = Boolean(result && !result.error && (result.ok || result.success || result.reply || result.content || images.length > 0))
  const effectiveMode = isNonChat ? 'connectivity' : mode

  return (
    <BottomSheet
      open
      title={effectiveMode === 'fingerprint' ? t('模型指纹检测') : t('在线模型连通测试')}
      onClose={onClose}
    >
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <ProviderAvatar provider={provider} label={model.providerLabel} size={42} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              className='fc-mono'
              style={{
                fontSize: 14.5,
                fontWeight: 700,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {modelId}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
              {providerDisplayName(provider, model.providerLabel)}
            </div>
          </div>
        </div>

        {!isNonChat ? (
          <SegmentedControl
            inCard
            options={[
              { id: 'connectivity', label: t('连通性测试') },
              { id: 'fingerprint', label: t('指纹检测') },
            ]}
            value={effectiveMode}
            onChange={setMode}
          />
        ) : null}
      </CommonCard>

      {effectiveMode === 'fingerprint' ? (
        <ModelFingerprintPanel
          model={model}
          selectedKey={selectedKey}
          keyAllowed={keyAllowed}
          hasFallbackKey={hasFallbackKey}
          apiKeyField={apiKeyField}
        />
      ) : (
        <>
          <CommonCard>
            {apiKeyField}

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
                      : isEmbedding
                        ? EMBEDDING_PROTOCOL_OPTIONS
                        : isRerank
                          ? RERANK_PROTOCOL_OPTIONS
                          : isDecision
                            ? DECISION_PROTOCOL_OPTIONS
                            : isTts
                              ? TTS_PROTOCOL_OPTIONS
                              : isTranscription
                                ? TRANSCRIPTION_PROTOCOL_OPTIONS
                                : PROTOCOL_OPTIONS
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
                  : isEmbedding
                    ? t('输入测试文本…')
                    : isRerank
                      ? t('输入测试查询语句…')
                      : isDecision
                        ? t('输入待评估材料…')
                        : isTts
                          ? t('输入待合成文本…')
                          : isTranscription
                            ? t('留空即可，将自动上传内置短测试音频…')
                            : t('输入测试提示词…')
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
              className='fc-btn is-primary'
              disabled={
                busy
                || imageUnavailable
                || (!selectedKey && !hasFallbackKey)
                || (Boolean(selectedKey) && !keyAllowed)
                || (isImageEdit && !refImages.length)
              }
              onClick={handleRunTest}
            >
              <GlyphIcon name='bolt' size={16} />
              <span>{busy ? (isImage ? t('正在等待上游出图…') : t('正在请求上游模型…')) : t('发送测试请求')}</span>
            </button>
          </CommonCard>

          {result ? (
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 14, fontWeight: 700 }}>{t('测试结果')}</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {durationMs !== undefined ? (
                    <TonalChip>{formatDuration(durationMs)}</TonalChip>
                  ) : null}
                  <TonalChip tone={succeeded ? 'success' : 'danger'}>
                    {succeeded ? t('连通正常') : t('调用失败')}
                  </TonalChip>
                </div>
              </div>

              {accountLabel ? (
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                  {t('命中账号：{account}', { account: accountLabel })}
                </div>
              ) : null}

              {result.error ? (
                <div
                  className='fc-inner-block'
                  style={{ color: 'var(--fc-danger)', fontSize: 13, wordBreak: 'break-word' }}
                >
                  {result.error}
                </div>
              ) : null}

              {result.reasoning ? (
                <div
                  className='fc-inner-block'
                  style={{
                    fontSize: 12.5,
                    color: 'var(--fc-text-secondary)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {t('思考过程：')}{result.reasoning}
                </div>
              ) : null}

              {images.length > 0 ? (
                <ModelTestImageResults images={images} />
              ) : result.reply || result.content ? (
                <div
                  className='fc-inner-block'
                  style={{
                    fontSize: 13.5,
                    color: 'var(--fc-text)',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {result.reply || result.content}
                </div>
              ) : null}
            </CommonCard>
          ) : null}
        </>
      )}

      <PickerSheet
        open={keyPickerOpen}
        title={t('选择 API Key')}
        options={keyOptions}
        value={apiKeyId}
        onSelect={next => {
          setApiKeyId(next)
          saveRememberedModelTestKeyId(next)
        }}
        onClose={() => setKeyPickerOpen(false)}
      />
    </BottomSheet>
  )
}

/* ─── 2. 模型别名映射抽屉 ────────────────────────────────── */

export function ModelMappingSheet({ onClose }: { onClose: () => void }) {
  const initialManage = getCachedModels()?.manage
  const [mappings, setMappings] = useState<ManageMapping[]>(() => initialManage?.mappings || [])
  const [models, setModels] = useState<ManageModel[]>(() => initialManage?.models || [])
  const [alias, setAlias] = useState('')
  const [target, setTarget] = useState(() => initialManage?.models?.[0]?.id || '')
  /** 当前选中的平台（provider）筛选：只影响「选择目标模型」的候选范围；空串 = 全部平台。 */
  const [providerFilter, setProviderFilter] = useState('')
  const [providerPickerOpen, setProviderPickerOpen] = useState(false)
  const [mapSearch, setMapSearch] = useState('')
  const [targetPickerOpen, setTargetPickerOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const { confirm, dialog: confirmDialog } = useConfirm()
  const [danglingConfirm, setDanglingConfirm] = useState('')
  const [removeAllConfirm, setRemoveAllConfirm] = useState(false)
  const [danglingBusy, setDanglingBusy] = useState(false)

  const reload = async () => {
    try {
      const bundle = await loadCachedModels()
      const view = bundle.manage
      setMappings(view.mappings || [])
      setModels(view.models || [])
      if (!target && view.models?.[0]?.id) {
        setTarget(view.models[0].id)
      }
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleAdd = async () => {
    if (!alias.trim() || !target.trim() || busy) return
    setBusy(true)
    try {
      const matchedModel = models.find(
        m => (m.id || m.name) === target.trim() && (!providerFilter || String(m.provider || '') === providerFilter),
      ) || models.find(m => (m.id || m.name) === target.trim())
      const provider = providerFilter || matchedModel?.provider
      // 「按平台前缀」：选了平台时别名自动带 `<provider>/` 前缀（已带则不重复加）；
      // 后端映射按 (alias, target, provider) 存储，provider 限定该别名只走这个平台。
      const rawAlias = alias.trim()
      const finalAlias = providerFilter && !rawAlias.startsWith(`${providerFilter}/`)
        ? `${providerFilter}/${rawAlias}`
        : rawAlias
      const updated = await saveModelMapping({
        alias: finalAlias,
        target: target.trim(),
        provider,
        enabled: true,
        create: true,
      })
      setMappings(updated.mappings || [])
      updateCachedModels({ manage: updated })
      setAlias('')
      store.toast(providerFilter ? t('已添加模型别名映射：{alias}（平台 {name}）', { alias: finalAlias, name: selectedProviderLabel }) : t('已添加模型别名映射：{alias}', { alias: finalAlias }), 'success')
      void store.refresh(true)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '保存映射失败', 'danger')
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async (m: ManageMapping) => {
    if (!m.alias || !m.target || busy) return
    setBusy(true)
    try {
      const updated = await removeModelMapping({
        alias: m.alias,
        target: m.target,
        provider: m.provider,
      })
      setMappings(updated.mappings || [])
      updateCachedModels({ manage: updated })
      store.toast('已移除映射', 'success')
      void store.refresh(true)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '移除映射失败', 'danger')
    } finally {
      setBusy(false)
    }
  }

  const requestRemove = async (m: ManageMapping) => {
    const ok = await confirm({
      title: t('删除模型映射？'),
      message: t('将移除别名「{alias}」到「{target}」的映射，之后使用该别名的请求不再转发到目标模型。', {
        alias: m.alias || '',
        target: m.target || '',
      }),
      confirmLabel: t('删除'),
      danger: true,
    })
    if (ok) await handleRemove(m)
  }

  const dangling = useMemo(() => danglingMappings(mappings), [mappings])
  const activeMappings = useMemo(() => mappings.filter(m => m.dangling !== true), [mappings])
  const filteredMappings = activeMappings.filter(m => {
    const q = mapSearch.trim().toLowerCase()
    if (!q) return true
    return (
      (m.alias || '').toLowerCase().includes(q) ||
      (m.target || '').toLowerCase().includes(q) ||
      (m.provider || '').toLowerCase().includes(q)
    )
  })

  const handleRemoveDangling = async (m: ManageMapping) => {
    if (!m.alias || !m.target || danglingBusy) return
    setDanglingBusy(true)
    try {
      const updated = await removeModelMapping({
        alias: m.alias,
        target: m.target,
        provider: m.provider,
      })
      setMappings(updated.mappings || [])
      setDanglingConfirm('')
      store.toast(t('已移除映射'), 'success')
      void store.refresh(true)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setDanglingBusy(false)
    }
  }

  const handleRemoveAllDangling = async () => {
    if (danglingBusy || dangling.length === 0) return
    setDanglingBusy(true)
    try {
      const items = [...dangling]
      const outcome = await removeDanglingMappings(items, async item => {
        const updated = await removeModelMapping({
          alias: item.alias,
          target: item.target,
          provider: item.provider,
        })
        setMappings(updated.mappings || [])
      })
      if (outcome.failed === 0) {
        store.toast(t('已删除 {n} 条未挂载映射', { n: outcome.removed }), 'success')
      } else {
        const fresh = await fetchManageModels().catch(() => null)
        if (fresh) {
          setMappings(fresh.mappings || [])
          setModels(fresh.models || [])
        }
        store.toast(
          t('未挂载映射：已删除 {removed} 条，失败 {failed} 条。首个失败：{error}', {
            removed: outcome.removed,
            failed: outcome.failed,
            error: outcome.firstError,
          }),
          'danger',
        )
      }
      setRemoveAllConfirm(false)
      void store.refresh(true)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setDanglingBusy(false)
    }
  }

  // 平台（provider）清单：按 models 的 provider 去重，供「平台前缀」选择用。
  const providerEntries = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>()
    for (const m of models) {
      const id = String(m.provider || '')
      if (!id || map.has(id)) continue
      map.set(id, { id, label: providerDisplayName(id, m.providerLabel) })
    }
    return [...map.values()].sort((a, b) => a.label.localeCompare(b.label))
  }, [models])
  const providerPickerOptions: PickerOption[] = [
    { value: '', label: '全部平台', subtitle: '不限定归属平台' },
    ...providerEntries.map(p => ({ value: p.id, label: p.label, subtitle: p.id })),
  ]
  // 目标模型候选：按选中的平台过滤 —— 即「对对应平台下的模型」做映射。
  const scopedModels = providerFilter
    ? models.filter(m => String(m.provider || '') === providerFilter)
    : models
  const modelOptions: PickerOption[] = scopedModels
    .map(m => {
      const id = m.id || m.name || ''
      return {
        value: id,
        label: id,
        subtitle: providerDisplayName(m.provider, m.providerLabel),
      }
    })
    .filter(item => Boolean(item.value))
  /** 平台前缀：把别名写成 `<provider>/<alias>` 这种带平台前缀的对外名。
   *  勾选后在新增映射时自动把 alias 加上 `<provider>/` 前缀（若还没带）。 */
  const selectedProviderLabel = providerFilter
    ? providerDisplayName(providerFilter)
    : ''

  return (
    <BottomSheet
      open
      title='模型别名映射'
      onClose={onClose}
      fixedHeader={
        mappings.length > 0 ? (
          <SearchField
            inSheet
            value={mapSearch}
            onChange={setMapSearch}
            placeholder='搜索别名或目标模型…'
          />
        ) : undefined
      }
    >
      <CommonCard>
        <div style={{ fontSize: 13.5, fontWeight: 700 }}>新增映射规则</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            type='button'
            className={`fc-btn is-sm is-pill ${providerFilter ? 'is-primary' : 'is-tonal'}`}
            style={{ flex: 1, justifyContent: 'space-between' }}
            onClick={() => setProviderPickerOpen(true)}
          >
            <span>{providerFilter ? `平台：${selectedProviderLabel}` : '全部平台（不限定归属）'}</span>
            <GlyphIcon name='chevron-down' size={14} />
          </button>
        </div>
        <input
          type='text'
          className='fc-input'
          value={alias}
          onChange={e => {
            const raw = e.target.value
            setAlias(raw)
          }}
          placeholder={providerFilter ? '客户端请求的模型名（如 my-alias），将带平台前缀' : '客户端请求的模型名（例如 gpt-4o）'}
        />
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            type='text'
            className='fc-input'
            style={{ flex: 1 }}
            value={target}
            onChange={e => setTarget(e.target.value)}
            placeholder={providerFilter ? `平台 ${selectedProviderLabel} 下的目标模型 ID` : '转发到的目标上游模型 ID'}
          />
          {modelOptions.length > 0 ? (
            <button
              type='button'
              className='fc-btn is-tonal is-sm'
              onClick={() => setTargetPickerOpen(true)}
            >
              选择
            </button>
          ) : null}
        </div>
        {providerFilter ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
            {t('已限定平台「{name}」：别名会写成 {name}/{alias} 形式并归属该平台，仅对该平台下的目标模型生效。', {
              name: selectedProviderLabel,
            })}
            <div style={{ marginTop: 2 }} className='fc-mono'>
              {t('实际别名：{alias}', {
                alias: alias.trim() && !alias.trim().startsWith(`${providerFilter}/`)
                  ? `${providerFilter}/${alias.trim()}`
                  : (alias.trim() || `${providerFilter}/…`),
              })}
            </div>
          </div>
        ) : null}
        <button
          type='button'
          className='fc-btn is-primary'
          disabled={!alias.trim() || !target.trim() || busy}
          onClick={handleAdd}
        >
          <GlyphIcon name='plus' size={16} />
          <span>添加映射</span>
        </button>
      </CommonCard>

      {dangling.length > 0 ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span style={{ fontSize: 13.5, fontWeight: 700 }}>{t('未挂载的模型映射')}</span>
              <TonalChip tone='warning'>{dangling.length}</TonalChip>
            </div>
            {!removeAllConfirm ? (
              <button
                type='button'
                className='fc-btn is-danger is-sm is-pill'
                style={{ flexShrink: 0 }}
                disabled={danglingBusy}
                onClick={() => {
                  setRemoveAllConfirm(true)
                  setDanglingConfirm('')
                }}
              >
                {t('删除全部未挂载映射')}
              </button>
            ) : null}
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
            {t('这些映射指向的上游模型已不在当前清单里，挂不到任何模型行上：它们不会出现在 /v1/models，用对应别名发请求也会失败。删除后该对外名即可重新使用。')}
          </div>
          {removeAllConfirm ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', fontWeight: 600, lineHeight: 1.55 }}>
                {t('确定删除此区域列出的全部 {n} 条未挂载映射？此操作不可撤销，不会删除正常挂载的映射或模型。', {
                  n: dangling.length,
                })}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type='button'
                  className='fc-btn is-sm'
                  style={{ flex: 1 }}
                  disabled={danglingBusy}
                  onClick={() => setRemoveAllConfirm(false)}
                >
                  {t('取消')}
                </button>
                <button
                  type='button'
                  className='fc-btn is-danger is-sm'
                  style={{ flex: 1 }}
                  disabled={danglingBusy}
                  onClick={() => void handleRemoveAllDangling()}
                >
                  {danglingBusy ? t('删除中…') : t('确认删除')}
                </button>
              </div>
            </div>
          ) : null}
          {dangling.map((m, idx) => {
            const key = danglingMappingKey(m)
            const isDefault = isDanglingDefault(m)
            const state = danglingState(m)
            const confirming = danglingConfirm === key
            return (
              <div
                key={`${key}-${idx}`}
                style={{
                  borderTop: '1px solid var(--fc-border, rgba(128,128,128,0.18))',
                  paddingTop: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                      {m.provider ? providerDisplayName(m.provider) : t('全部提供商')}
                    </div>
                    <div
                      className='fc-mono'
                      style={{ fontSize: 12.5, fontWeight: 700, wordBreak: 'break-all', marginTop: 2 }}
                    >
                      {isDefault ? m.alias : `${m.alias} → ${m.target}`}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                      {isDefault ? <TonalChip>{t('默认绑定')}</TonalChip> : null}
                      <TonalChip tone={state === 'offline' ? 'danger' : 'warning'}>
                        {state === 'offline' ? t('目标已下线') : t('未接入')}
                      </TonalChip>
                    </div>
                  </div>
                  {!confirming ? (
                    <button
                      type='button'
                      className='fc-btn is-danger is-sm is-pill'
                      disabled={danglingBusy}
                      aria-label={t('删除未挂载的映射')}
                      title={t('删除未挂载的映射')}
                      onClick={() => {
                        setDanglingConfirm(key)
                        setRemoveAllConfirm(false)
                      }}
                    >
                      <GlyphIcon name='trash' size={14} />
                    </button>
                  ) : null}
                </div>
                {confirming ? (
                  <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', fontWeight: 600, lineHeight: 1.55 }}>
                      {t('确定删除映射「{alias} → {target}」？它指向的上游模型已不在清单里。', {
                        alias: String(m.alias || ''),
                        target: String(m.target || ''),
                      })}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type='button'
                        className='fc-btn is-sm'
                        style={{ flex: 1 }}
                        disabled={danglingBusy}
                        onClick={() => setDanglingConfirm('')}
                      >
                        {t('取消')}
                      </button>
                      <button
                        type='button'
                        className='fc-btn is-danger is-sm'
                        style={{ flex: 1 }}
                        disabled={danglingBusy}
                        onClick={() => void handleRemoveDangling(m)}
                      >
                        {danglingBusy ? t('删除中…') : t('确认删除')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
        </CommonCard>
      ) : null}

      <SectionHeader title={`当前映射 (${filteredMappings.length})`} />

      {filteredMappings.length === 0 ? (
        <EmptyBlock
          icon='route'
          title={mappings.length === 0 ? '暂无自定义模型映射' : '没有匹配的映射规则'}
          description='通过别名映射可将外部工具固定的模型名无缝指向任意可用上游模型'
        />
      ) : (
        filteredMappings.map((m, idx) => (
          <RecordCard key={`${m.alias}-${m.target}-${idx}`}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div className='fc-mono' style={{ fontSize: 14, fontWeight: 700 }}>
                  {m.alias}
                </div>
                <div
                  className='fc-mono'
                  style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}
                >
                  → {m.target}
                  {m.provider ? ` (${providerDisplayName(m.provider)})` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type='button'
                  className='fc-btn is-danger is-sm is-pill'
                  disabled={busy}
                  onClick={() => void requestRemove(m)}
                >
                  <GlyphIcon name='trash' size={14} />
                </button>
              </div>
            </div>
          </RecordCard>
        ))
      )}
      <PickerSheet
        open={providerPickerOpen}
        title='选择平台（provider）'
        searchable
        searchPlaceholder='搜索平台名称或 ID'
        options={providerPickerOptions}
        value={providerFilter}
        onSelect={value => {
          setProviderFilter(value)
          // 切换平台时，若目标模型不在该平台下则清空，避免误选
          if (value) {
            const match = models.find(m => (m.id || m.name) === target.trim())
            if (match && String(match.provider || '') !== value) setTarget('')
          }
        }}
        onClose={() => setProviderPickerOpen(false)}
      />
      <PickerSheet
        open={targetPickerOpen}
        title={providerFilter ? `选择 ${selectedProviderLabel} 下的目标模型` : '选择目标模型'}
        searchable
        searchPlaceholder='搜索模型 ID 或提供商'
        options={modelOptions}
        value={target}
        onSelect={setTarget}
        onClose={() => setTargetPickerOpen(false)}
      />
      {confirmDialog}
    </BottomSheet>
  )
}

/* ─── 3. 网关 API Key 编辑 / 新建抽屉 ───────────────────── */

function toMobileDateTimeInput(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

type KeyAccountOption = {
  id: string
  name?: string
  provider: string
  providerLabel?: string
  enabled?: boolean
}

function filterAccountsByProviders(
  list: KeyAccountOption[],
  allowedProviders: string[],
  allowedAccounts: string[],
  providerListMode: 'allow' | 'deny',
): KeyAccountOption[] {
  return list.filter(a => {
    if (allowedProviders.length === 0 || allowedAccounts.includes(a.id)) return true
    return providerListMode === 'deny'
      ? !allowedProviders.includes(a.provider)
      : allowedProviders.includes(a.provider)
  })
}

function computeInitialExpandedProviders(
  list: KeyAccountOption[],
  allowedProviders: string[],
  allowedAccounts: string[],
  providerListMode: 'allow' | 'deny',
): Set<string> {
  const initial = new Set<string>()
  const selectedSet = new Set(allowedAccounts)
  const filtered = filterAccountsByProviders(
    list,
    allowedProviders,
    allowedAccounts,
    providerListMode,
  )
  const distinctProviders = new Set<string>()
  for (const acc of filtered) {
    const providerKey = acc.provider || 'unknown'
    distinctProviders.add(providerKey)
    if (selectedSet.has(acc.id)) initial.add(providerKey)
  }
  if (distinctProviders.size === 1 || filtered.length <= 6) {
    for (const providerKey of distinctProviders) initial.add(providerKey)
  }
  return initial
}

export function KeyEditorSheet({
  item,
  onClose,
}: {
  item?: GatewayKey
  onClose: () => void
}) {
  const isEdit = Boolean(item?.id)
  const [currentItem, setCurrentItem] = useState<GatewayKey | undefined>(item)
  const [name, setName] = useState(item?.name || '')
  const [role, setRole] = useState<GatewayKeyRole>(() =>
    item ? (item.role === 'user' ? 'user' : 'admin') : 'user',
  )
  const [customKey, setCustomKey] = useState('')
  const [expiresAtInput, setExpiresAtInput] = useState<string>(() => toMobileDateTimeInput(item?.expiresAt))
  const [allowedProviders, setAllowedProviders] = useState<string[]>(
    () => item?.allowedProviders || [],
  )
  const [allowedAccounts, setAllowedAccounts] = useState<string[]>(
    () => item?.allowedAccounts || [],
  )
  const [allowedRoutingGroups, setAllowedRoutingGroups] = useState<string[]>(
    () => item?.allowedRoutingGroups || [],
  )
  const [providerListMode, setProviderListMode] = useState<'allow' | 'deny'>(
    () => (item?.providerListMode === 'deny' ? 'deny' : 'allow'),
  )
  const [accountListMode, setAccountListMode] = useState<'allow' | 'deny'>(
    () => (item?.accountListMode === 'deny' ? 'deny' : 'allow'),
  )
  const [routingGroupListMode, setRoutingGroupListMode] = useState<'allow' | 'deny'>(
    () => (item?.routingGroupListMode === 'deny' ? 'deny' : 'allow'),
  )
  const [allowedModels, setAllowedModels] = useState<string[]>(
    () => (item?.allowedModels || []).filter(v => typeof v === 'string' && v.trim()),
  )
  const [modelListMode, setModelListMode] = useState<ListMode>(() =>
    normalizeListMode(item?.modelListMode),
  )
  const [modelSearch, setModelSearch] = useState('')
  const [maxConcurrentInput, setMaxConcurrentInput] = useState<string>(() =>
    item?.maxConcurrent && item.maxConcurrent > 0 ? String(item.maxConcurrent) : '',
  )
  const [usageDraft, setUsageDraft] = useState(() => mobileDraftFromLimit(item?.usageLimit))
  const cachedKeys = store.getState().keysData
  const [providers, setProviders] = useState<ProviderSummary[]>(() => cachedKeys?.providers || [])
  const [accounts, setAccounts] = useState<KeyAccountOption[]>(
    () => cachedKeys?.accounts || [],
  )
  const [routingGroups, setRoutingGroups] = useState<Array<{ id: string; name: string; model: string }>>(
    () => cachedKeys?.routingGroups || [],
  )
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, string[]>>(
    () => cachedKeys?.modelsByProvider || {},
  )
  const [optionsLoading, setOptionsLoading] = useState(() => !cachedKeys)
  const [accountKeyword, setAccountKeyword] = useState('')
  const [expandedProviders, setExpandedProviders] = useState<Set<string>>(() =>
    computeInitialExpandedProviders(
      cachedKeys?.accounts || [],
      item?.allowedProviders || [],
      item?.allowedAccounts || [],
      item?.providerListMode === 'deny' ? 'deny' : 'allow',
    ),
  )
  const [busy, setBusy] = useState(false)
  const [resetting, setResetting] = useState(false)
  const { confirm, dialog: confirmDialog } = useConfirm()
  const mountAbortRef = useRef<AbortController | null>(null)
  const mountSeqRef = useRef(0)
  const expandedInitializedRef = useRef(Boolean(cachedKeys?.accounts?.length))
  const userToggledExpandedRef = useRef(false)

  const invalidateMountFetch = () => {
    mountSeqRef.current += 1
    mountAbortRef.current?.abort()
    mountAbortRef.current = null
    setOptionsLoading(false)
  }

  useEffect(() => {
    const ac = new AbortController()
    mountAbortRef.current = ac
    const seq = ++mountSeqRef.current
    const startMutationSeq = store.getKeysMutationSeq()
    const identity = serverIdentity()
    fetchKeys(ac.signal)
      .then(res => {
        if (
          ac.signal.aborted
          || seq !== mountSeqRef.current
          || startMutationSeq !== store.getKeysMutationSeq()
          || serverIdentity() !== identity
        ) return
        const nextAccounts = res.accounts || []
        setProviders(res.providers || [])
        setAccounts(nextAccounts)
        setRoutingGroups(res.routingGroups || [])
        setModelsByProvider(res.modelsByProvider || {})
        store.setKeysData(res, { expectedSeq: startMutationSeq })
        if (!userToggledExpandedRef.current) {
          if (!expandedInitializedRef.current) {
            setExpandedProviders(
              computeInitialExpandedProviders(
                nextAccounts,
                item?.allowedProviders || [],
                item?.allowedAccounts || [],
                item?.providerListMode === 'deny' ? 'deny' : 'allow',
              ),
            )
            if (nextAccounts.length > 0) expandedInitializedRef.current = true
          } else if (item?.allowedAccounts?.length) {
            const selectedSet = new Set(item.allowedAccounts)
            setExpandedProviders(prev => {
              let changed = false
              const next = new Set(prev)
              for (const acc of nextAccounts) {
                const providerKey = acc.provider || 'unknown'
                if (selectedSet.has(acc.id) && !next.has(providerKey)) {
                  next.add(providerKey)
                  changed = true
                }
              }
              return changed ? next : prev
            })
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mountAbortRef.current === ac) mountAbortRef.current = null
        if (seq === mountSeqRef.current && !ac.signal.aborted && serverIdentity() === identity) {
          setOptionsLoading(false)
        }
      })
    return () => {
      mountSeqRef.current += 1
      ac.abort()
      if (mountAbortRef.current === ac) mountAbortRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const providerFilteredAccounts = useMemo(
    () =>
      filterAccountsByProviders(
        accounts,
        allowedProviders,
        allowedAccounts,
        providerListMode,
      ),
    [accounts, allowedAccounts, allowedProviders, providerListMode],
  )

  const accountGroups = useMemo(() => {
    const q = accountKeyword.trim().toLowerCase()
    const map = new Map<
      string,
      {
        provider: string
        label: string
        items: KeyAccountOption[]
      }
    >()
    for (const acc of providerFilteredAccounts) {
      const providerKey = acc.provider || 'unknown'
      const label = providerDisplayName(providerKey, acc.providerLabel)
      if (q) {
        const hay = `${acc.name || ''} ${acc.id} ${label} ${providerKey}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      let group = map.get(providerKey)
      if (!group) {
        group = { provider: providerKey, label, items: [] }
        map.set(providerKey, group)
      }
      group.items.push(acc)
    }
    return [...map.values()]
  }, [providerFilteredAccounts, accountKeyword])

  const allGroupsExpanded =
    accountGroups.length > 0 && accountGroups.every(g => expandedProviders.has(g.provider))

  const toggleAccountGroup = (provider: string) => {
    userToggledExpandedRef.current = true
    setExpandedProviders(prev => {
      const next = new Set(prev)
      if (next.has(provider)) next.delete(provider)
      else next.add(provider)
      return next
    })
  }

  const toggleGroupAccounts = (groupAccountIds: string[]) => {
    const allSelected = groupAccountIds.every(id => allowedAccounts.includes(id))
    setAllowedAccounts(prev => {
      if (allSelected) {
        const drop = new Set(groupAccountIds)
        return prev.filter(id => !drop.has(id))
      }
      const next = new Set(prev)
      for (const id of groupAccountIds) next.add(id)
      return [...next]
    })
  }

  const toggleProvider = (id: string) => {
    setAllowedProviders(prev =>
      prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id],
    )
  }

  const toggleAccount = (id: string) => {
    setAllowedAccounts(prev =>
      prev.includes(id) ? prev.filter(a => a !== id) : [...prev, id],
    )
  }

  const toggleRoutingGroup = (id: string) => {
    setAllowedRoutingGroups(prev =>
      prev.includes(id) ? prev.filter(g => g !== id) : [...prev, id],
    )
  }

  const modelCandidates = buildModelCandidates(
    modelsByProvider,
    allowedProviders,
    providerListMode,
    allowedModels,
  )
  const filteredModelCandidates = filterModelCandidates(modelCandidates, modelSearch)
  const modelScope = modelScopeCounts(modelCandidates, allowedModels)
  const effectiveAllowedModels = canonicalModelSelection(allowedModels, modelCandidates)
  const modelPlaceholder = modelListMode === 'deny'
    ? t('不排除任何模型（{n} 个可选）', { n: modelCandidates.length })
    : t('全部模型（{n} 个可选）', { n: modelCandidates.length })
  const toggleModel = (value: string) => {
    setAllowedModels(prev =>
      prev.some(v => v.toLowerCase() === value.toLowerCase())
        ? prev.filter(v => v.toLowerCase() !== value.toLowerCase())
        : [...prev, value],
    )
  }

  const handleResetUsage = async () => {
    if (!item?.id || busy || resetting) return
    const ok = await confirm({
      title: t('清零用量？'),
      message: t('将把这把 API Key 的累计 Token 与请求数统计清零，此操作不可恢复。'),
      confirmLabel: t('清零用量'),
      danger: true,
    })
    if (!ok) return
    const identity = serverIdentity()
    setResetting(true)
    try {
      const updated = await resetKeyUsage(item.id)
      if (serverIdentity() !== identity) return
      invalidateMountFetch()
      if (updated.providers) setProviders(updated.providers)
      if (updated.accounts) {
        setAccounts(updated.accounts)
        if (!userToggledExpandedRef.current && !expandedInitializedRef.current && updated.accounts.length > 0) {
          setExpandedProviders(
            computeInitialExpandedProviders(
              updated.accounts,
              item.allowedProviders || [],
              item.allowedAccounts || [],
              item.providerListMode === 'deny' ? 'deny' : 'allow',
            ),
          )
          expandedInitializedRef.current = true
        }
      }
      if (updated.routingGroups) setRoutingGroups(updated.routingGroups)
      store.setKeysData(updated, { mutation: true })
      const latest = updated.keys?.find(k => k.id === item.id)
      if (latest) setCurrentItem(latest)
      store.toast('已清零 API Key 用量', 'success')
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '清零失败', 'danger')
    } finally {
      setResetting(false)
    }
  }

  const handleSave = async () => {
    if (!name.trim() || busy) return
    const concTrimmed = maxConcurrentInput.trim()
    let parsedConcurrent: number | null = null
    if (concTrimmed) {
      const n = Number(concTrimmed)
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
        store.toast('最大并发必须是非负整数（0 或留空表示不限制）', 'danger')
        return
      }
      if (n > 10_000) {
        store.toast('最大并发不能超过 10,000', 'danger')
        return
      }
      parsedConcurrent = n === 0 ? null : n
    }
    let parsedExpiresAt: number | null = null
    if (expiresAtInput.trim()) {
      const ms = new Date(expiresAtInput.trim()).getTime()
      if (!Number.isFinite(ms) || ms <= 0) {
        store.toast('请输入有效的到期时间', 'danger')
        return
      }
      parsedExpiresAt = Math.round(ms)
    }
    const parsedUsage = parseMobileUsageDraft(usageDraft)
    if (!parsedUsage.ok) {
      store.toast(parsedUsage.error, 'danger')
      return
    }
    const identity = serverIdentity()
    setBusy(true)
    try {
      if (isEdit && item?.id) {
        const updated = await updateKey(item.id, {
          name: name.trim(),
          role,
          allowedProviders,
          allowedAccounts,
          allowedRoutingGroups,
          allowedModels: effectiveAllowedModels,
          providerListMode,
          accountListMode,
          routingGroupListMode,
          modelListMode,
          expiresAt: parsedExpiresAt,
          maxConcurrent: parsedConcurrent,
          usageLimit: parsedUsage.value,
        })
        if (serverIdentity() !== identity) return
        invalidateMountFetch()
        store.setKeysData(updated, { mutation: true })
        store.toast('已更新 API Key', 'success')
      } else {
        const created = await createKey({
          name: name.trim(),
          key: customKey.trim() || undefined,
          role,
          allowedProviders,
          allowedAccounts,
          allowedRoutingGroups,
          allowedModels: effectiveAllowedModels,
          providerListMode,
          accountListMode,
          routingGroupListMode,
          modelListMode,
          expiresAt: parsedExpiresAt,
          maxConcurrent: parsedConcurrent,
          usageLimit: parsedUsage.value,
        })
        if (serverIdentity() !== identity) return
        invalidateMountFetch()
        store.setKeysData(created, { mutation: true })
        store.toast('已创建 API Key', 'success')
      }
      onClose()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '保存失败', 'danger')
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={isEdit ? '编辑 API Key' : '新建 API Key'}
      onClose={onClose}
      footer={
        <button
          type='button'
          className='fc-btn is-primary'
          style={{ width: '100%' }}
          disabled={!name.trim() || busy}
          onClick={handleSave}
        >
          {busy ? '保存中…' : isEdit ? '保存更改' : '立即创建'}
        </button>
      }
    >
      <CommonCard>
        <div style={{ fontSize: 13, fontWeight: 700 }}>基本信息</div>
        <input
          type='text'
          className='fc-input'
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder='名称（如 Cursor 专用、手机端调用）'
        />
        {!isEdit ? (
          <input
            type='text'
            className='fc-input fc-mono'
            value={customKey}
            onChange={e => setCustomKey(e.target.value)}
            placeholder='自定义密钥串（留空则自动随机生成）'
          />
        ) : null}
      </CommonCard>

      <CommonCard>
        <div style={{ fontSize: 13, fontWeight: 700 }}>{t('权限')}</div>
        <ConnectedButtonGroup
          inCard
          options={[
            { id: 'user', label: t('仅调用模型') },
            { id: 'admin', label: t('管理员') },
          ]}
          value={role}
          onChange={setRole}
        />
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
          {t('仅调用模型的 Key 只能调用模型接口，不能访问管理面；管理员 Key 可读写全部管理接口。')}
        </div>
      </CommonCard>

      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>有效期</span>
          {!expiresAtInput.trim() ? <TonalChip tone='success'>永久有效</TonalChip> : null}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {([null, 1, 7, 30] as const).map(days => (
            <button
              key={days === null ? 'forever' : days}
              type='button'
              className={`fc-btn is-sm is-pill ${days === null && !expiresAtInput.trim() ? 'is-primary' : ''}`}
              onClick={() =>
                setExpiresAtInput(
                  days === null ? '' : toMobileDateTimeInput(Date.now() + days * 24 * 60 * 60 * 1000),
                )
              }
            >
              {days === null ? '永久' : `${days} 天`}
            </button>
          ))}
        </div>
        <input
          type='datetime-local'
          className='fc-input'
          value={expiresAtInput}
          onChange={e => setExpiresAtInput(e.target.value)}
        />
      </CommonCard>

      {providers.length > 0 ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>提供商范围</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type='button'
                className={`fc-btn is-sm is-pill ${providerListMode === 'allow' ? 'is-primary' : ''}`}
                onClick={() => setProviderListMode('allow')}
              >
                白名单
              </button>
              <button
                type='button'
                className={`fc-btn is-sm is-pill ${providerListMode === 'deny' ? 'is-danger' : ''}`}
                onClick={() => setProviderListMode('deny')}
              >
                黑名单
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {providers.map(p => {
              const id = p.id || ''
              if (!id) return null
              const active = allowedProviders.includes(id)
              return (
                <button
                  key={id}
                  type='button'
                  className={`fc-btn is-sm is-pill ${active ? 'is-primary' : ''}`}
                  onClick={() => toggleProvider(id)}
                >
                  {providerDisplayName(id, p.label)}
                </button>
              )
            })}
          </div>
        </CommonCard>
      ) : null}

      {routingGroups.length > 0 || allowedRoutingGroups.length > 0 ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>路由组</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type='button'
                className={`fc-btn is-sm is-pill ${routingGroupListMode === 'allow' ? 'is-primary' : ''}`}
                onClick={() => setRoutingGroupListMode('allow')}
              >
                白名单
              </button>
              <button
                type='button'
                className={`fc-btn is-sm is-pill ${routingGroupListMode === 'deny' ? 'is-danger' : ''}`}
                onClick={() => setRoutingGroupListMode('deny')}
              >
                黑名单
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {routingGroups.map(g => {
              const active = allowedRoutingGroups.includes(g.id)
              return (
                <button
                  key={g.id}
                  type='button'
                  className={`fc-btn is-sm is-pill ${active ? 'is-primary' : ''}`}
                  onClick={() => toggleRoutingGroup(g.id)}
                >
                  {`${g.name} (${g.model})`}
                </button>
              )
            })}
          </div>
        </CommonCard>
      ) : null}

      {optionsLoading && accounts.length === 0 ? (
        <CommonCard>
          <div className='fc-inline-loading' style={{ padding: '10px 0' }}>
            <span className='fc-inline-spinner' aria-hidden='true' />
            <span>正在加载账号与范围选项…</span>
          </div>
        </CommonCard>
      ) : accounts.length > 0 || allowedAccounts.length > 0 ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 700 }}>账号</span>
              {allowedAccounts.length > 0 ? (
                <TonalChip tone={accountListMode === 'deny' ? 'danger' : 'primary'}>
                  已选 {allowedAccounts.length}
                </TonalChip>
              ) : null}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type='button'
                className={`fc-btn is-sm is-pill ${accountListMode === 'allow' ? 'is-primary' : ''}`}
                onClick={() => setAccountListMode('allow')}
              >
                白名单
              </button>
              <button
                type='button'
                className={`fc-btn is-sm is-pill ${accountListMode === 'deny' ? 'is-danger' : ''}`}
                onClick={() => setAccountListMode('deny')}
              >
                黑名单
              </button>
            </div>
          </div>

          {providerFilteredAccounts.length > 6 ? (
            <SearchField
              inSheet
              value={accountKeyword}
              onChange={setAccountKeyword}
              placeholder='搜索账号名称或提供商…'
            />
          ) : null}

          {accountGroups.length > 1 && !accountKeyword.trim() ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 12,
                color: 'var(--fc-text-secondary)',
              }}
            >
              <span>
                共 {accountGroups.length} 个提供商 · {providerFilteredAccounts.length} 个账号
              </span>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                onClick={() => {
                  userToggledExpandedRef.current = true
                  setExpandedProviders(
                    allGroupsExpanded ? new Set() : new Set(accountGroups.map(g => g.provider)),
                  )
                }}
              >
                {allGroupsExpanded ? '全部折叠' : '全部展开'}
              </button>
            </div>
          ) : null}

          {accountGroups.length === 0 ? (
            <div
              style={{
                textAlign: 'center',
                padding: '12px 0',
                fontSize: 12.5,
                color: 'var(--fc-text-secondary)',
              }}
            >
              没有匹配的账号
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {accountGroups.map(group => {
                const isSingleGroup = accountGroups.length === 1
                const isExpanded =
                  Boolean(accountKeyword.trim()) ||
                  isSingleGroup ||
                  expandedProviders.has(group.provider)
                const groupIds = group.items.map(a => a.id)
                const selectedInGroup = groupIds.filter(id => allowedAccounts.includes(id)).length
                const allInGroupSelected =
                  groupIds.length > 0 && selectedInGroup === groupIds.length

                return (
                  <div
                    key={group.provider}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      borderRadius: 12,
                      background: 'var(--fc-block)',
                      padding: 8,
                    }}
                  >
                    <button
                      type='button'
                      className='fc-group-header-btn'
                      style={{ background: 'transparent', padding: '4px 4px' }}
                      aria-expanded={isExpanded}
                      onClick={() => {
                        if (!isSingleGroup) toggleAccountGroup(group.provider)
                      }}
                    >
                      <span
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        <GlyphIcon
                          name={isExpanded ? 'chevron-down' : 'chevron-right'}
                          size={15}
                        />
                        <ProviderAvatar provider={group.provider} size={20} />
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 700,
                            color: 'var(--fc-text)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {group.label}
                        </span>
                      </span>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          flexShrink: 0,
                        }}
                      >
                        {selectedInGroup > 0 ? (
                          <TonalChip tone={accountListMode === 'deny' ? 'danger' : 'primary'}>
                            已选 {selectedInGroup}
                          </TonalChip>
                        ) : null}
                        <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                          {group.items.length} 个
                        </span>
                      </span>
                    </button>

                    {isExpanded ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 2 }}>
                        {group.items.length >= 2 ? (
                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type='button'
                              className='fc-btn is-sm is-pill'
                              onClick={() => toggleGroupAccounts(groupIds)}
                            >
                              {allInGroupSelected ? '清空本组' : '全选本组'}
                            </button>
                          </div>
                        ) : null}
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          {group.items.map(a => {
                            const active = allowedAccounts.includes(a.id)
                            const activeClass = active
                              ? accountListMode === 'deny'
                                ? 'is-danger'
                                : 'is-primary'
                              : ''
                            return (
                              <button
                                key={a.id}
                                type='button'
                                className={`fc-btn is-sm is-pill ${activeClass}`}
                                onClick={() => toggleAccount(a.id)}
                              >
                                {a.name || a.id}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </CommonCard>
      ) : null}

      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>{t('模型范围')}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type='button'
              className={`fc-btn is-sm is-pill ${modelListMode === 'allow' ? 'is-primary' : ''}`}
              onClick={() => setModelListMode('allow')}
            >
              {t('白名单')}
            </button>
            <button
              type='button'
              className={`fc-btn is-sm is-pill ${modelListMode === 'deny' ? 'is-danger' : ''}`}
              onClick={() => setModelListMode('deny')}
            >
              {t('黑名单')}
            </button>
          </div>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
          {modelPlaceholder}
          {modelScope.selected > 0
            ? ` · ${t('已选')} ${modelScope.selected}${modelScope.removed > 0 ? ` · ${t('（已移除）')} ${modelScope.removed}` : ''}`
            : ''}
        </div>
        {modelScope.selected > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {modelCandidates
              .filter(option => allowedModels.some(v => v.toLowerCase() === option.value.toLowerCase()))
              .map(option => (
                <button
                  key={`picked-${option.value}`}
                  type='button'
                  className={`fc-btn is-sm is-pill ${option.removed ? 'is-danger' : 'is-primary'}`}
                  onClick={() => toggleModel(option.value)}
                  aria-label={`${option.value} ${t('移除')}`}
                >
                  {option.value}
                  {option.removed ? t('（已移除）') : ''}
                  <GlyphIcon name='close' size={12} />
                </button>
              ))}
          </div>
        ) : null}
        <SearchField
          value={modelSearch}
          onChange={setModelSearch}
          placeholder={t('搜索模型…')}
          inSheet
        />
        {modelCandidates.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('当前没有可用模型（账号未登录或清单为空）')}
          </div>
        ) : filteredModelCandidates.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('没有匹配的选项')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, maxHeight: 220, overflowY: 'auto' }}>
            {filteredModelCandidates.map(option => {
              const active = allowedModels.some(v => v.toLowerCase() === option.value.toLowerCase())
              return (
                <button
                  key={`cand-${option.value}`}
                  type='button'
                  className={`fc-btn is-sm is-pill ${active ? 'is-primary' : ''}`}
                  onClick={() => toggleModel(option.value)}
                  aria-pressed={active}
                >
                  {option.value}
                  {option.removed ? t('（已移除）') : ''}
                </button>
              )
            })}
          </div>
        )}
      </CommonCard>

      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>最大并发</span>
          {isEdit && currentItem?.maxConcurrent ? (
            <TonalChip tone='primary'>
              {`当前 ${currentItem.enabled !== false ? Math.max(0, currentItem.inFlight ?? 0) : 0} / ${currentItem.maxConcurrent}`}
            </TonalChip>
          ) : null}
        </div>
        <input
          type='number'
          min={0}
          max={10000}
          step={1}
          inputMode='numeric'
          className='fc-input fc-mono'
          value={maxConcurrentInput}
          disabled={busy}
          onChange={e => setMaxConcurrentInput(e.target.value)}
          placeholder='留空或 0 表示不限制'
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {[null, 1, 3, 5, 10].map(preset => {
            const label = preset === null ? '不限' : String(preset)
            const active = preset === null
              ? (!maxConcurrentInput.trim() || maxConcurrentInput.trim() === '0')
              : maxConcurrentInput.trim() === String(preset)
            return (
              <button
                key={label}
                type='button'
                disabled={busy}
                className={`fc-btn is-sm is-pill ${active ? 'is-primary' : ''}`}
                onClick={() => setMaxConcurrentInput(preset === null ? '' : String(preset))}
              >
                {label}
              </button>
            )
          })}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
          同一时刻最多同时处理的请求数，超出直接返回 429 拦截。
        </div>
      </CommonCard>

      <KeyUsageLimitCard
        draft={usageDraft}
        onChange={setUsageDraft}
        usage={currentItem?.usage}
        isEdit={isEdit}
        busy={busy}
        resetting={resetting}
        onResetUsage={isEdit ? () => void handleResetUsage() : undefined}
      />
      {confirmDialog}
    </BottomSheet>
  )
}
