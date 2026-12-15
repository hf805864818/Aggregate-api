import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { t } from '../core/i18n'
import {
  AGENT_MODEL_LIMIT,
  blankModel,
  buildApplyPayload,
  buildPreviewPayload,
  buildRestorePayload,
  buildSaveConfigurationPayload,
  buildSavePathPayload,
  catalogModel,
  cloneProfile,
  collectUnavailableModels,
  detectClaudeDefaultTier,
  fillDefaultProfile,
  gatewayUrlFor,
  modelFields,
  modelLevels,
  normalizeCatalog,
  operationConfirmLabel,
  operationTitle,
  prepareClaudeForSubmit,
  previewCanConfirm,
  profileSignature,
  profileStatusLabel,
  protocolLabel,
  selectProfileModels,
  validateDraft,
  type AgentClient,
  type AgentModel,
  type AgentOperation,
  type AgentPreview,
  type AgentProfile,
  type AgentPayload,
  type CatalogModel,
  type ClaudeTierKey,
} from '../core/agent-config'
import {
  applyAgentConfig as applyAgentConfigApi,
  fetchAgentModels,
  previewAgentConfig,
  restoreAgentConfig,
  saveAgentConfig,
} from '../core/agent-api'
import { BottomSheet, CommonSwitch, EmptyBlock, SegmentedControl, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function confirmNative(message: string): boolean {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') return window.confirm(message)
  return true
}

function SelectInput<T extends string>({
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
}: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (value: T) => void
  disabled?: boolean
  ariaLabel?: string
}) {
  return (
    <select
      className='fc-input'
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={event => onChange(event.target.value as T)}
    >
      {options.map(option => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
      <span style={{ color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{label}</span>
      {children}
      {hint ? <span style={{ color: 'var(--fc-text-tertiary)', fontSize: 11.5, lineHeight: 1.45 }}>{hint}</span> : null}
    </label>
  )
}

/* ─── 写入预览（应用 / 恢复 / 资源共用） ──────────────────── */

export function AgentWritePreview({
  warnings,
  files,
  secretNote = true,
}: {
  warnings: string[]
  files: Array<{
    path: string
    before?: string
    text?: string
    created?: boolean
    deleted?: boolean
    changed?: boolean
    diff: Array<{ kind: string; text: string; oldLine?: number; newLine?: number }>
  }>
  secretNote?: boolean
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {warnings.map((warning, index) => (
        <div key={index} className='fc-alert-warning' style={warningStyle}>
          {warning}
        </div>
      ))}
      {secretNote ? (
        <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
          {t('密钥已隐藏；绿色为新增，红色为删除。所有实际写入文件都列在这里。')}
        </p>
      ) : null}
      {files.map(file => (
        <div
          key={file.path}
          style={{
            border: '1px solid var(--fc-border, rgba(127,127,127,.22))',
            borderRadius: 12,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 10px',
              fontSize: 11.5,
              background: 'var(--fc-inset, rgba(127,127,127,.08))',
            }}
          >
            <code className='fc-mono' style={{ wordBreak: 'break-all', flex: 1 }}>
              {file.path}
            </code>
            <span style={{ color: 'var(--fc-text-tertiary)', flexShrink: 0 }}>
              {file.created ? t('新建文件') : file.deleted ? t('删除新建文件') : file.changed ? t('有改动') : t('无改动')}
            </span>
          </div>
          <pre
            className='fc-mono'
            style={{
              margin: 0,
              padding: '8px 10px',
              fontSize: 11.5,
              lineHeight: 1.5,
              maxHeight: 260,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {file.diff.map((line, index) => (
              <span
                key={index}
                style={{
                  display: 'block',
                  color:
                    line.kind === 'added'
                      ? 'var(--fc-success, #1a7f37)'
                      : line.kind === 'removed'
                        ? 'var(--fc-danger, #cf222e)'
                        : undefined,
                }}
              >
                {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '} {line.text || ' '}
              </span>
            ))}
          </pre>
        </div>
      ))}
    </div>
  )
}

const warningStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 10,
  fontSize: 12.5,
  lineHeight: 1.5,
  background: 'var(--fc-warning-bg, rgba(210,153,34,.14))',
  color: 'var(--fc-text)',
}

/* ─── 应用 / 恢复 / 停用 / 删除 预览确认 ───────────────────── */

export function AgentApplySheet({
  client,
  profile,
  operation,
  creating = false,
  onClose,
  onDone,
}: {
  client: AgentClient
  profile?: AgentProfile
  operation: AgentOperation
  creating?: boolean
  onClose: () => void
  onDone: (message: string, payload?: AgentPayload) => void
}) {
  const [preview, setPreview] = useState<AgentPreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [generation, setGeneration] = useState(0)
  const [showDiff, setShowDiff] = useState(false)
  const deleting = operation === 'config-delete' || operation === 'native-delete'

  useEffect(() => {
    let alive = true
    setLoading(true)
    setPreview(null)
    setError('')
    void previewAgentConfig(buildPreviewPayload(client, profile, operation, creating))
      .then(result => {
        if (alive) setPreview(result)
      })
      .catch(failure => {
        if (alive) setError(errorText(failure))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [client, profile, operation, creating, generation])

  const summary =
    operation === 'config-delete'
      ? t('将删除此配置及客户端中的对应条目，其他配置不受影响。')
      : operation === 'config-disable'
        ? t('停用后将从客户端可选项中关闭此配置，其他配置不受影响。')
        : operation === 'config-use'
          ? client.supportsDefault
            ? t('确认后将切换到此配置，原配置会保留在列表中。')
            : t('确认后将此配置加入客户端，已有配置会保留。')
          : operation === 'disconnect'
            ? t('解除接入本网关会恢复客户端原先的网关配置。')
            : operation === 'restore'
              ? t('确认后恢复应用前的配置备份。')
              : t('确认后将更新 {name} 的配置文件，原配置会自动备份。', { name: client.name })

  const apply = async () => {
    if (!preview || saving || loading) return
    setSaving(true)
    setError('')
    try {
      if (operation === 'restore' || operation === 'disconnect') {
        const result = await restoreAgentConfig(buildRestorePayload(client, operation, preview))
        onDone(t('配置已恢复并校验'), result)
        return
      }
      if (!profile) throw new Error(t('没有选中配置'))
      const result = await applyAgentConfigApi(buildApplyPayload(client, profile, operation, preview, creating))
      if (!result.applied?.verified) throw new Error(t('客户端配置写入后未通过校验'))
      if (operation === 'config-delete') {
        onDone(t('配置已删除，客户端文件已同步更新'), result)
        return
      }
      const message = result.applied.changed
        ? client.id === 'dsh'
          ? t('配置文件已写入并校验；尚未验证 DSH 是否加载，请在所选客户端新建会话确认。')
          : t('配置已应用并读回校验；请重开客户端或会话')
        : t('客户端配置已经一致，无需写入')
      onDone(message, result)
    } catch (failure) {
      setError(errorText(failure))
      setPreview(null)
      setSaving(false)
    }
  }

  return (
    <BottomSheet
      open
      title={`${operationTitle(client, operation)} · ${client.name}`}
      onClose={() => {
        if (!saving) onClose()
      }}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type='button'
            className='fc-btn'
            disabled={saving || loading}
            onClick={() => setGeneration(value => value + 1)}
          >
            {t('重新生成预览')}
          </button>
          <span style={{ flex: 1 }} />
          <button type='button' className='fc-btn' disabled={saving} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className={`fc-btn is-primary ${deleting ? 'is-danger' : ''}`}
            disabled={!previewCanConfirm(preview, operation) || loading || saving}
            onClick={() => void apply()}
          >
            {saving ? t('处理中…') : operationConfirmLabel(operation)}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {profile ? <div style={{ fontSize: 14, fontWeight: 700 }}>{profile.name || profile.id}</div> : null}
        {loading ? (
          <EmptyBlock icon='refresh' title={t('正在生成准确预览…')} />
        ) : preview ? (
          <>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>{summary}</p>
            {preview.warnings.map((warning, index) => (
              <div key={index} style={warningStyle}>
                {warning}
              </div>
            ))}
            <button
              type='button'
              className='fc-btn'
              style={{ alignSelf: 'flex-start' }}
              onClick={() => setShowDiff(value => !value)}
            >
              <GlyphIcon name={showDiff ? 'chevron-down' : 'chevron-right'} size={15} />
              {showDiff ? t('收起文件改动') : t('查看文件改动')}
            </button>
            {showDiff ? <AgentWritePreview warnings={[]} files={preview.files} /> : null}
          </>
        ) : null}
        {error ? <div className='fc-alert-danger' style={errorStyle}>{error}</div> : null}
      </div>
    </BottomSheet>
  )
}

const errorStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 10,
  fontSize: 12.5,
  lineHeight: 1.5,
  background: 'var(--fc-danger-bg, rgba(207,34,46,.12))',
  color: 'var(--fc-danger, #cf222e)',
  wordBreak: 'break-word',
}

/* ─── 指定配置路径（手机端只允许手输 / 选择 DSH 目标） ───── */

export function AgentPathSheet({
  client,
  onClose,
  onSaved,
}: {
  client: AgentClient
  onClose: () => void
  onSaved: (payload?: AgentPayload) => void
}) {
  const initial = client.pathOverride || client.configTargets?.[0]?.path || client.configPath || ''
  const [path, setPath] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const targets = client.configTargets || []

  const save = async (nextPath: string) => {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const result = await saveAgentConfig(buildSavePathPayload(client, nextPath))
      onSaved(result)
    } catch (failure) {
      setError(errorText(failure))
      setSaving(false)
    }
  }

  return (
    <BottomSheet
      open
      title={`${client.id === 'dsh' ? t('选择配置目标') : t('指定配置路径')} · ${client.name}`}
      onClose={() => {
        if (!saving) onClose()
      }}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button type='button' className='fc-btn' disabled={saving} onClick={() => void save('')}>
            {t('恢复自动检测')}
          </button>
          <span style={{ flex: 1 }} />
          <button type='button' className='fc-btn' disabled={saving} onClick={onClose}>
            {t('取消')}
          </button>
          <button type='button' className='fc-btn is-primary' disabled={saving} onClick={() => void save(path)}>
            {saving ? t('保存中…') : t('保存路径')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={warningStyle}>{t('路径属于网关所在机器，不是浏览器所在设备。只改变检测目标，不修改客户端文件。')}</div>
        {client.id === 'dsh' && targets.length > 0 ? (
          <Field label={t('DSH 配置目标')}>
            <SelectInput
              value={targets.some(item => item.path === path) ? path : '__custom__'}
              options={[
                ...targets.map(item => ({
                  value: item.path,
                  label: `${item.profile || item.label}${item.version ? ` · ${item.version}` : ''}${item.label ? ` · ${item.label}` : ''}`,
                })),
                { value: '__custom__', label: t('自定义路径') },
              ]}
              onChange={next => {
                if (next !== '__custom__') setPath(next)
              }}
            />
            <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
              {t('新版网页版和桌面版分别保存模型配置；旧版模型设置共享，MCP 始终只写入所选运行方式。')}
            </span>
          </Field>
        ) : null}
        <Field label={t('完整配置文件路径')} hint={t('只改变本页读取与写入的目标文件，不修改客户端自身启动设置。')}>
          <input
            className='fc-input fc-mono'
            type='text'
            autoComplete='off'
            spellCheck={false}
            value={path}
            disabled={saving}
            onChange={event => setPath(event.target.value)}
          />
        </Field>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
          {t('当前生效路径')}：<code className='fc-mono'>{client.resolvedPath || client.configPath}</code>
        </div>
        {error ? <div style={errorStyle}>{error}</div> : null}
      </div>
    </BottomSheet>
  )
}

/* ─── 新增 / 编辑配置表单 ─────────────────────────────────── */

export function AgentProfileSheet({
  client,
  payload,
  profile,
  creating,
  onClose,
  onSaved,
  onRequestApply,
}: {
  client: AgentClient
  payload: AgentPayload
  profile: AgentProfile
  creating: boolean
  onClose: () => void
  onSaved: (message: string, next?: AgentPayload) => void
  onRequestApply: (draft: AgentProfile, operation: AgentOperation) => void
}) {
  const native = Boolean(profile.liveId)
  const isClaude = client.id === 'claude-code'
  const canApplyDirectly = !native && client.writable && client.detected
  const [draft, setDraft] = useState<AgentProfile>(() => cloneProfile(profile))
  const [claudeDefaultTier, setClaudeDefaultTier] = useState<ClaudeTierKey>(() => detectClaudeDefaultTier(profile))
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [catalog, setCatalog] = useState<CatalogModel[]>([])
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [catalogError, setCatalogError] = useState('')
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  const [modelSearch, setModelSearch] = useState('')
  const [customModelId, setCustomModelId] = useState('')
  const [customModelName, setCustomModelName] = useState('')
  const [bulkModel, setBulkModel] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const initial = useRef(profileSignature(profile))
  const initialized = useRef(!creating)
  const dirty = profileSignature(draft) !== initial.current

  const single = ['codex', 'claude-code'].includes(client.id) && !draft.baseUrl && draft.authMode === 'preserve' && !draft.models.length
  const validationClient: AgentClient = {
    ...client,
    supportsModels: client.supportsModels && !single,
    ...(native && !profile.enabled && !profile.models.length && !profile.model ? { supportsDefault: false } : {}),
  }

  const gatewayMode = draft.kind === 'gateway'
  const isZed = client.id === 'zed'
  const requiresGatewayKey = gatewayMode && draft.authMode === 'gateway' && !isZed && payload.gateway.requiresKey
  const gatewayKeys = payload.gateway.keys || []
  const selectedGatewayKey = draft.gatewayKeyId ? gatewayKeys.find(key => key.id === draft.gatewayKeyId) : gatewayKeys[0]
  const missingGatewayKey = requiresGatewayKey && !selectedGatewayKey

  useEffect(() => {
    if (!gatewayMode) {
      setCatalog([])
      setCatalogError('')
      setCatalogLoading(false)
      return
    }
    const controller = new AbortController()
    setCatalogLoading(true)
    setCatalogError('')
    void fetchAgentModels(draft.gatewayKeyId || undefined, controller.signal)
      .then(raw => {
        if (controller.signal.aborted) return
        setCatalog(normalizeCatalog(raw))
      })
      .catch(failure => {
        if (controller.signal.aborted) return
        setCatalog([])
        setCatalogError(errorText(failure))
      })
      .finally(() => {
        if (!controller.signal.aborted) setCatalogLoading(false)
      })
    return () => controller.abort()
  }, [gatewayMode, draft.gatewayKeyId, catalogAttempt])

  useEffect(() => {
    if (catalogLoading || catalogError) return
    if (draft.kind !== 'gateway') return
    if (!initialized.current) {
      initialized.current = true
      if (isClaude) {
        setDraft(current => {
          if (current.model || Object.values(current.claudeModels).some(Boolean)) return current
          const preferred = catalog.find(item => item.id === payload.gateway.defaultModel)
            || catalog.find(item => item.routingGroup)
            || catalog.find(item => item.supportsTools === true)
            || catalog[0]
          if (!preferred) return current
          const next = {
            ...current,
            model: preferred.id,
            claudeModels: { opus: preferred.id, sonnet: preferred.id, haiku: preferred.id, subagent: preferred.id },
          }
          if (profileSignature(current) === initial.current) initial.current = profileSignature(next)
          return next
        })
        return
      }
      setDraft(current => {
        if (current.models.length || current.model) return current
        const next = fillDefaultProfile(client, current, catalog, payload.gateway.defaultModel || '')
        if (profileSignature(current) === initial.current) initial.current = profileSignature(next)
        return next
      })
    }
  }, [catalogLoading, catalogError, catalog, client, isClaude, draft.kind, payload.gateway.defaultModel])

  const update = (values: Partial<AgentProfile>) => {
    setDraft(current => ({ ...current, ...values }))
    setError('')
  }

  const updateTier = (tier: ClaudeTierKey, value: string) => {
    update({ claudeModels: { ...draft.claudeModels, [tier]: value.trim() } })
  }

  const switchMode = (mode: 'gateway' | 'custom') => {
    if (mode === 'gateway') {
      update({
        kind: 'gateway',
        baseUrl: gatewayUrlFor(client.id, payload.gateway.baseUrl, draft.protocol),
        authMode: isZed ? 'preserve' : 'gateway',
      })
      return
    }
    const preservedKind = profile.kind !== 'gateway' ? profile.kind : 'relay'
    update({
      kind: preservedKind,
      baseUrl: draft.kind === 'gateway' ? '' : draft.baseUrl,
      authMode: isZed ? 'preserve' : draft.authMode === 'gateway' ? 'key' : draft.authMode,
    })
  }

  const toggleCatalogModel = (item: CatalogModel) => {
    if (draft.models.some(model => model.id === item.id)) {
      const nextModels = draft.models.filter(model => model.id !== item.id)
      update(selectProfileModels(draft, nextModels))
      return
    }
    if (draft.models.length >= AGENT_MODEL_LIMIT) {
      setError(t('最多选择 {n} 个模型', { n: AGENT_MODEL_LIMIT }))
      return
    }
    update(selectProfileModels(draft, [...draft.models, catalogModel(client, item)]))
  }

  const toggleSelectedModel = (item: AgentModel) => {
    const nextModels = draft.models.filter(model => model.id !== item.id)
    update(selectProfileModels(draft, nextModels))
  }

  const addCustomModel = () => {
    const id = customModelId.trim()
    if (!id) return
    if (draft.models.some(model => model.id === id)) {
      setError(t('模型 ID 不能为空或重复'))
      return
    }
    if (draft.models.length >= AGENT_MODEL_LIMIT) {
      setError(t('最多选择 {n} 个模型', { n: AGENT_MODEL_LIMIT }))
      return
    }
    const entry: AgentModel = {
      ...blankModel(),
      id,
      name: customModelName.trim() || id,
      reasoningLevels: modelLevels(client, [], draft.protocol),
    }
    update(selectProfileModels(draft, [...draft.models, entry]))
    setCustomModelId('')
    setCustomModelName('')
  }

  const patchModelEffort = (index: number, effort: string) => {
    const nextModels = draft.models.map((model, i) => (i === index ? { ...model, effort } : model))
    const resetDefault = ['claude-code', 'codex'].includes(client.id)
    update({ models: nextModels, ...(resetDefault ? { effort: '' } : {}) })
  }

  const filteredCatalog = useMemo(() => {
    const keyword = modelSearch.trim().toLowerCase()
    if (!keyword) return catalog
    return catalog.filter(item => item.id.toLowerCase().includes(keyword) || item.name.toLowerCase().includes(keyword))
  }, [catalog, modelSearch])

  const prepared = prepareClaudeForSubmit(draft, claudeDefaultTier, catalog, client)
  const unavailableModels = collectUnavailableModels(prepared, catalog, client)

  const saveOnly = async () => {
    if (saving) return
    const message = validateDraft(validationClient, prepared)
    if (message) {
      setError(message)
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await saveAgentConfig(buildSaveConfigurationPayload(client, prepared, creating))
      onSaved(t('配置已保存，可在列表中点击使用'), result)
    } catch (failure) {
      setError(errorText(failure))
      setSaving(false)
    }
  }

  const saveAndApply = () => {
    if (saving) return
    if (missingGatewayKey) {
      setError(t('请先在「网关 Key」页创建并启用一把 Key'))
      return
    }
    const message = validateDraft(validationClient, prepared)
    if (message) {
      setError(message)
      return
    }
    if (unavailableModels.length) {
      setError(t('部分已选模型已不可用或所选 Key 无权使用，请移除或更换 Key。'))
      return
    }
    onRequestApply(prepared, native ? 'config-edit' : 'config-save-use')
  }

  const close = () => {
    if (saving) return
    if (dirty && !confirmNative(t('放弃未保存的修改？'))) return
    onClose()
  }

  const authOptions = isZed
    ? [{ value: 'preserve', label: t('在客户端管理认证') }]
    : [
      { value: 'key', label: t('API Key') },
      ...(client.supportsEnvKey ? [{ value: 'env', label: t('环境变量') }] : []),
      { value: 'none', label: t('无需认证') },
      ...(draft.sourceId ? [{ value: 'preserve', label: t('保留现有认证') }] : []),
    ]

  const protocolOptions = client.protocols.map(value => ({ value, label: protocolLabel(value) }))
  const gatewayKeyOptions = [
    { value: '', label: t('第一把启用的 Key') },
    ...gatewayKeys.map(key => ({ value: key.id, label: key.name || key.id })),
  ]
  const summaryText = isClaude
    ? (() => {
      const filled = Object.values(draft.claudeModels).filter(Boolean).length
      const activeId = draft.claudeModels[claudeDefaultTier] || draft.model
      const label = catalog.find(item => item.id === activeId)?.name || activeId
      return activeId
        ? t('已配置 {n}/4 个档位映射 · 默认启动 {model}', { n: filled, model: label })
        : t('已配置 {n}/4 个档位映射', { n: filled })
    })()
    : validationClient.supportsModels
      ? (() => {
        const count = draft.models.filter(model => model.id).length
        const label = catalog.find(item => item.id === draft.model)?.name || draft.model
        return draft.model ? t('已选 {n} 项 · 默认 {model}', { n: count, model: label }) : t('已选 {n} 项', { n: count })
      })()
      : draft.model ? t('当前模型：{model}', { model: draft.model }) : t('请选择或填写模型')

  const modelEffortOptions = (item: AgentModel) => {
    const levels = modelLevels(client, item.reasoningLevels, draft.protocol)
    return [{ value: '', label: t('模型默认') }, ...[...new Set([...levels, ...(item.effort ? [item.effort] : [])])].map(value => ({ value, label: value }))]
  }

  const footerButtons = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', flex: '1 1 140px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {summaryText}
      </span>
      <button type='button' className='fc-btn' disabled={saving} onClick={close}>
        {t('取消')}
      </button>
      {canApplyDirectly ? (
        <>
          <button
            type='button'
            className='fc-btn'
            disabled={saving || (!creating && !dirty)}
            onClick={() => void saveOnly()}
          >
            {saving ? t('保存中…') : t('仅保存')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            disabled={saving || (gatewayMode && catalogLoading)}
            onClick={saveAndApply}
          >
            {t('保存并应用')}
          </button>
        </>
      ) : native ? (
        <button type='button' className='fc-btn is-primary' disabled={saving || !dirty} onClick={saveAndApply}>
          {t('预览并保存')}
        </button>
      ) : (
        <button type='button' className='fc-btn is-primary' disabled={saving || (!creating && !dirty)} onClick={() => void saveOnly()}>
          {saving ? t('保存中…') : t('保存')}
        </button>
      )}
    </div>
  )

  return (
    <BottomSheet
      open
      title={`${creating ? t('新增配置') : t('编辑配置')} · ${client.name}`}
      onClose={close}
      footer={footerButtons}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {native ? (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <TonalChip tone='primary'>{t('使用中 · 保存前会预览改动')}</TonalChip>
            <TonalChip tone={profileStatusLabel(profile.status) ? 'success' : 'neutral'}>{profileStatusLabel(profile.status)}</TonalChip>
          </div>
        ) : null}

        {client.supportsGateway ? (
          <Field label={t('连接方式')}>
            <SegmentedControl<'gateway' | 'custom'>
              value={gatewayMode ? 'gateway' : 'custom'}
              onChange={switchMode}
              options={[
                { id: 'gateway', label: t('本网关') },
                { id: 'custom', label: t('自定义服务') },
              ]}
            />
          </Field>
        ) : null}

        <Field label={t('配置名称')}>
          <input
            className='fc-input'
            value={draft.name}
            autoComplete='off'
            placeholder={client.supportsGateway ? 'Agent2API' : t('填写配置名称')}
            onChange={event => update({ name: event.target.value })}
          />
        </Field>

        {gatewayMode ? (
          <>
            {requiresGatewayKey ? (
              <Field label={t('网关 Key')}>
                <SelectInput<string>
                  value={draft.gatewayKeyId}
                  options={gatewayKeyOptions}
                  onChange={gatewayKeyId => update({ gatewayKeyId })}
                  ariaLabel={t('网关 Key')}
                />
              </Field>
            ) : null}
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span>{t('网关地址')}</span>
              <code className='fc-mono' style={{ wordBreak: 'break-all' }}>{draft.baseUrl}</code>
              <span>· {protocolLabel(draft.protocol)}</span>
              {!payload.gateway.requiresKey ? <span>· {t('网关未启用 Key 鉴权')}</span> : null}
              {isZed ? <span>· {t('API Key 在 Zed 中管理')}</span> : null}
            </div>
          </>
        ) : (
          <>
            <Field
              label={t('接口地址')}
              hint={
                draft.protocol === 'anthropic'
                  ? t('https://api.anthropic.com（不要附加 /v1/messages）')
                  : draft.protocol === 'gemini'
                    ? t('https://generativelanguage.googleapis.com（不要附加 /v1beta）')
                    : t('https://api.example.com/v1（通常以 /v1 结尾）')
              }
            >
              <input
                className='fc-input fc-mono'
                value={draft.baseUrl}
                autoComplete='off'
                spellCheck={false}
                onChange={event => update({ baseUrl: event.target.value })}
              />
            </Field>
            <Field label={t('认证方式')}>
              <SelectInput<string>
                value={draft.authMode === 'gateway' ? 'key' : draft.authMode}
                options={authOptions}
                onChange={authMode => update({ authMode })}
                ariaLabel={t('认证方式')}
              />
            </Field>
            {draft.authMode === 'key' ? (
              <Field label={t('API Key')}>
                <input
                  className='fc-input fc-mono'
                  type='password'
                  autoComplete='new-password'
                  spellCheck={false}
                  value={draft.apiKey}
                  placeholder={draft.hasApiKey ? t('留空保留已保存密钥') : t('请输入密钥')}
                  onChange={event => update({ apiKey: event.target.value })}
                />
              </Field>
            ) : draft.authMode === 'env' ? (
              <Field label={t('环境变量名')}>
                <input
                  className='fc-input fc-mono'
                  value={draft.envKey}
                  autoComplete='off'
                  spellCheck={false}
                  placeholder='OPENAI_API_KEY'
                  onChange={event => update({ envKey: event.target.value })}
                />
              </Field>
            ) : isZed ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
                {t('请在 Zed 提供商设置中保存 API Key；本页不修改系统凭证存储。')}
              </div>
            ) : null}
            {client.protocols.length > 1 ? (
              <Field label={t('客户端协议')}>
                <SelectInput<string>
                  value={draft.protocol}
                  options={protocolOptions}
                  onChange={protocol => update({ protocol })}
                  ariaLabel={t('客户端协议')}
                />
              </Field>
            ) : null}
          </>
        )}

        <button
          type='button'
          className='fc-btn'
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setAdvancedOpen(value => !value)}
        >
          <GlyphIcon name={advancedOpen ? 'chevron-down' : 'chevron-right'} size={15} />
          {t('更多')}
        </button>
        {advancedOpen ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Field label={t('备注')}>
              <input
                className='fc-input'
                value={draft.note}
                autoComplete='off'
                placeholder={t('例如：主力写代码、省钱备用')}
                onChange={event => update({ note: event.target.value })}
              />
            </Field>
            <Field label={t('客户端协议')}>
              <SelectInput<string>
                value={draft.protocol}
                options={protocolOptions}
                disabled={client.protocols.length === 1 && client.protocols.includes(draft.protocol)}
                onChange={protocol => update({
                  protocol,
                  ...(gatewayMode ? { baseUrl: gatewayUrlFor(client.id, payload.gateway.baseUrl, protocol) } : {}),
                })}
                ariaLabel={t('客户端协议')}
              />
            </Field>
            {gatewayMode ? (
              <Field label={t('自定义接口地址')}>
                <input
                  className='fc-input fc-mono'
                  value={draft.baseUrl}
                  autoComplete='off'
                  spellCheck={false}
                  onChange={event => update({ baseUrl: event.target.value })}
                />
              </Field>
            ) : null}
            {client.supportsToggle && native ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 13 }}>{t('启用此配置')}</span>
                <CommonSwitch checked={draft.enabled} onChange={enabled => update({ enabled })} />
              </div>
            ) : null}
          </div>
        ) : null}

        {missingGatewayKey ? (
          <div style={warningStyle}>{t('请先在「网关 Key」页创建并启用一把 Key')}</div>
        ) : gatewayMode && catalogError ? (
          <div style={warningStyle}>
            <div>{t('模型目录读取失败，可手动填写真实模型 ID。')} {catalogError}</div>
            <button type='button' className='fc-btn' style={{ marginTop: 8 }} onClick={() => setCatalogAttempt(value => value + 1)}>
              {t('重试')}
            </button>
          </div>
        ) : gatewayMode && !catalogLoading && !catalog.length ? (
          <div style={warningStyle}>{t('所选 Key 下没有可用的对话模型，请先启用模型或更换 Key。')}</div>
        ) : unavailableModels.length > 0 ? (
          <div style={warningStyle}>
            {t('部分已选模型已不可用或所选 Key 无权使用，请移除或更换 Key。')}
            <code className='fc-mono' style={{ display: 'block', marginTop: 4, wordBreak: 'break-all' }}>{unavailableModels.join('、')}</code>
          </div>
        ) : null}

        {gatewayMode && catalogLoading ? (
          <EmptyBlock icon='refresh' title={t('正在读取网关模型与路由组目录…')} />
        ) : isClaude ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('四档模型映射')}</div>
            <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('Claude Code 的 Opus / Sonnet / Haiku / 子 Agent 四档默认都指向上面选的模型；要让某一档用别的模型，在这里单独改。')}
            </p>
            {(['opus', 'sonnet', 'haiku', 'subagent'] as ClaudeTierKey[]).map(tier => {
              const label = tier === 'subagent' ? t('子 Agent') : tier[0].toUpperCase() + tier.slice(1)
              const value = draft.claudeModels[tier] || ''
              const inCatalog = catalog.some(item => item.id === value)
              return (
                <div
                  key={tier}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '8px 10px',
                    borderRadius: 12,
                    border: '1px solid var(--fc-border, rgba(127,127,127,.22))',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 700 }}>{label}</span>
                    {claudeDefaultTier === tier ? <TonalChip tone='primary'>{t('默认启动')}</TonalChip> : null}
                  </div>
                  {gatewayMode && catalog.length > 0 ? (
                    <SelectInput<string>
                      value={inCatalog ? value : value ? '__custom__' : ''}
                      options={[
                        { value: '', label: t('不写入（留空）') },
                        ...catalog.map(item => ({ value: item.id, label: item.label })),
                        ...(value && !inCatalog ? [{ value: '__custom__', label: value }] : []),
                      ]}
                      onChange={next => {
                        if (next === '__custom__') return
                        updateTier(tier, next)
                      }}
                      ariaLabel={`${label} ${t('模型 ID')}`}
                    />
                  ) : null}
                  <input
                    className='fc-input fc-mono'
                    value={value}
                    placeholder={t('填写 {name} 对应的模型 ID', { name: label })}
                    onChange={event => updateTier(tier, event.target.value)}
                  />
                  {claudeDefaultTier !== tier ? (
                    <button type='button' className='fc-btn' style={{ alignSelf: 'flex-start' }} onClick={() => setClaudeDefaultTier(tier)}>
                      {t('设为默认')}
                    </button>
                  ) : null}
                </div>
              )
            })}
            {gatewayMode && catalog.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t('一键四档统一指向')}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <SelectInput<string>
                    value={bulkModel}
                    options={[{ value: '', label: t('批量套用到全部 4 档…') }, ...catalog.map(item => ({ value: item.id, label: item.label }))]}
                    onChange={setBulkModel}
                    ariaLabel={t('一键四档统一指向')}
                  />
                  <button
                    type='button'
                    className='fc-btn is-primary'
                    disabled={!bulkModel}
                    onClick={() => {
                      updateTier('opus', bulkModel)
                      update({ claudeModels: { opus: bulkModel, sonnet: bulkModel, haiku: bulkModel, subagent: bulkModel } })
                    }}
                  >
                    {t('套用')}
                  </button>
                </div>
              </div>
            ) : null}

            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('/model 菜单（可选）')}</div>
            <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('Claude Code 支持多模型菜单和逐模型思考等级；上下文及输入能力由客户端识别，不把自动压缩阈值冒充上下文窗口。')}
            </p>
            <SelectedModelsEditor
              client={validationClient}
              draft={draft}
              catalog={catalog}
              gatewayMode={gatewayMode}
              disabled={saving}
              update={update}
              toggleSelectedModel={toggleSelectedModel}
              patchModelEffort={patchModelEffort}
              modelEffortOptions={modelEffortOptions}
            />
            <CatalogPicker
              client={client}
              gatewayMode={gatewayMode}
              catalog={catalog}
              filteredCatalog={filteredCatalog}
              draft={draft}
              modelSearch={modelSearch}
              setModelSearch={setModelSearch}
              toggleCatalogModel={toggleCatalogModel}
              customModelId={customModelId}
              setCustomModelId={setCustomModelId}
              customModelName={customModelName}
              setCustomModelName={setCustomModelName}
              addCustomModel={addCustomModel}
            />
          </div>
        ) : validationClient.supportsModels ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <SelectedModelsEditor
              client={validationClient}
              draft={draft}
              catalog={catalog}
              gatewayMode={gatewayMode}
              disabled={saving}
              update={update}
              toggleSelectedModel={toggleSelectedModel}
              patchModelEffort={patchModelEffort}
              modelEffortOptions={modelEffortOptions}
            />
            <CatalogPicker
              client={client}
              gatewayMode={gatewayMode}
              catalog={catalog}
              filteredCatalog={filteredCatalog}
              draft={draft}
              modelSearch={modelSearch}
              setModelSearch={setModelSearch}
              toggleCatalogModel={toggleCatalogModel}
              customModelId={customModelId}
              setCustomModelId={setCustomModelId}
              customModelName={customModelName}
              setCustomModelName={setCustomModelName}
              addCustomModel={addCustomModel}
            />
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Field label={t('模型 ID')}>
              <input
                className='fc-input fc-mono'
                value={draft.model}
                placeholder={client.id === 'gemini-cli' ? 'gemini-2.5-pro' : t('填写真实模型 ID')}
                onChange={event => update({ model: event.target.value, effort: '' })}
              />
            </Field>
            {gatewayMode && catalog.length > 0 ? (
              <SelectInput<string>
                value={catalog.some(item => item.id === draft.model) ? draft.model : ''}
                options={[
                  { value: '', label: t('从目录选择模型') },
                  ...catalog.map(item => ({ value: item.id, label: item.label })),
                ]}
                onChange={model => update({ model, effort: '' })}
                ariaLabel={t('从目录选择模型')}
              />
            ) : null}
            {client.supportsEffort ? (
              <Field label={t('思考等级')}>
                <SelectInput<string>
                  value={draft.effort}
                  options={[
                    { value: '', label: t('模型默认') },
                    ...[...new Set([...modelLevels(client, [], draft.protocol), ...(draft.effort ? [draft.effort] : [])])].map(value => ({ value, label: value })),
                  ]}
                  onChange={effort => update({ effort })}
                  ariaLabel={t('思考等级')}
                />
              </Field>
            ) : null}
          </div>
        )}

        {error ? <div style={errorStyle}>{error}</div> : null}
      </div>
    </BottomSheet>
  )
}

function SelectedModelsEditor({
  client,
  draft,
  catalog,
  gatewayMode,
  disabled,
  update,
  toggleSelectedModel,
  patchModelEffort,
  modelEffortOptions,
}: {
  client: AgentClient
  draft: AgentProfile
  catalog: CatalogModel[]
  gatewayMode: boolean
  disabled: boolean
  update: (values: Partial<AgentProfile>) => void
  toggleSelectedModel: (item: AgentModel) => void
  patchModelEffort: (index: number, effort: string) => void
  modelEffortOptions: (item: AgentModel) => Array<{ value: string; label: string }>
}) {
  const fields = modelFields(client, draft)
  const showContext = fields.includes('contextWindow')
  const showOutput = fields.includes('maxOutputTokens')
  const showTools = fields.includes('supportsTools')
  const showImages = fields.includes('supportsImages')
  const showReasoning = fields.includes('supportsReasoning')
  const total = draft.models.filter(model => model.id).length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>{t('已选模型')}</span>
        <TonalChip>{total}</TonalChip>
      </div>
      {draft.models.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', padding: '10px 0' }}>
          {gatewayMode ? t('从左侧勾选路由组或模型') : t('在左侧输入模型 ID 并添加')}
        </div>
      ) : (
        draft.models.map((item, index) => {
          const known = catalog.find(candidate => candidate.id === item.id)
          const isGroup = Boolean(known?.routingGroup)
          const isDefault = draft.model === item.id
          const levels = modelEffortOptions(item)
          const usage = [
            showContext && item.contextWindow != null ? `${t('上下文')} ${item.contextWindow}` : '',
            showOutput && item.maxOutputTokens != null ? `${t('输出')} ${item.maxOutputTokens}` : '',
            showTools ? `${t('工具')} ${item.supportsTools ? '✓' : item.supportsTools === false ? '✕' : '—'}` : '',
            showImages ? `${t('图片')} ${item.supportsImages ? '✓' : item.supportsImages === false ? '✕' : '—'}` : '',
            showReasoning ? `${t('思考')} ${item.supportsReasoning ? '✓' : item.supportsReasoning === false ? '✕' : '—'}` : '',
          ].filter(Boolean).join(' · ')
          return (
            <div
              key={item.id}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: '8px 10px',
                borderRadius: 12,
                border: '1px solid var(--fc-border, rgba(127,127,127,.22))',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <code className='fc-mono' style={{ fontSize: 12.5, fontWeight: 700, wordBreak: 'break-all' }}>{item.id || item.name || t('模型 {n}', { n: index + 1 })}</code>
                {isGroup ? <TonalChip tone='primary'>{t('路由组')}</TonalChip> : null}
                {isDefault ? <TonalChip tone='success'>{t('默认')}</TonalChip> : null}
                <span style={{ flex: 1 }} />
                {!disabled && !isDefault ? (
                  <button type='button' className='fc-btn' onClick={() => update({ model: item.id, effort: '' })}>
                    {t('设为默认')}
                  </button>
                ) : null}
                {!disabled ? (
                  <button type='button' className='fc-btn' onClick={() => toggleSelectedModel(item)} aria-label={t('移除')}>
                    {t('移除')}
                  </button>
                ) : null}
              </div>
              {known?.groupSummary ? <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{known.groupSummary}</div> : null}
              {usage ? <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{usage}</div> : null}
              {client.supportsEffort && item.supportsReasoning !== false && levels.length > 1 ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', flexShrink: 0 }}>{t('模型思考等级')}</span>
                  <SelectInput<string>
                    value={item.effort || ''}
                    options={levels}
                    disabled={disabled}
                    onChange={effort => patchModelEffort(index, effort)}
                    ariaLabel={t('模型思考等级')}
                  />
                </div>
              ) : null}
            </div>
          )
        })
      )}
    </div>
  )
}

function CatalogPicker({
  client,
  gatewayMode,
  catalog,
  filteredCatalog,
  draft,
  modelSearch,
  setModelSearch,
  toggleCatalogModel,
  customModelId,
  setCustomModelId,
  customModelName,
  setCustomModelName,
  addCustomModel,
}: {
  client: AgentClient
  gatewayMode: boolean
  catalog: CatalogModel[]
  filteredCatalog: CatalogModel[]
  draft: AgentProfile
  modelSearch: string
  setModelSearch: (value: string) => void
  toggleCatalogModel: (item: CatalogModel) => void
  customModelId: string
  setCustomModelId: (value: string) => void
  customModelName: string
  setCustomModelName: (value: string) => void
  addCustomModel: () => void
}) {
  const selectedIds = new Set(draft.models.map(model => model.id))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {gatewayMode && catalog.length > 0 ? (
        <>
          <input
            className='fc-input'
            value={modelSearch}
            placeholder={t('搜索模型名称或 ID…')}
            onChange={event => setModelSearch(event.target.value)}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 240, overflow: 'auto' }}>
            {filteredCatalog.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', padding: 8 }}>{t('没有匹配的模型')}</div>
            ) : (
              filteredCatalog.map(item => {
                const checked = selectedIds.has(item.id)
                return (
                  <button
                    key={item.id}
                    type='button'
                    onClick={() => toggleCatalogModel(item)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      textAlign: 'left',
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: `1px solid ${checked ? 'var(--fc-primary, #2563eb)' : 'var(--fc-border, rgba(127,127,127,.22))'}`,
                      background: checked ? 'var(--fc-primary-soft, rgba(37,99,235,.08))' : 'transparent',
                      color: 'inherit',
                    }}
                  >
                    <GlyphIcon name={checked ? 'check' : 'plus'} size={15} />
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span className='fc-mono' style={{ display: 'block', fontSize: 12.5, wordBreak: 'break-all' }}>{item.id}</span>
                      {item.name && item.name !== item.id ? (
                        <span style={{ display: 'block', fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{item.name}</span>
                      ) : null}
                    </span>
                    {item.routingGroup ? <TonalChip tone='primary'>{t('路由组')}</TonalChip> : null}
                  </button>
                )
              })
            )}
          </div>
        </>
      ) : null}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{t('添加自定义模型')}</span>
        <input
          className='fc-input fc-mono'
          value={customModelId}
          placeholder={t('例如：gpt-5.3-codex')}
          onChange={event => setCustomModelId(event.target.value)}
        />
        <input
          className='fc-input'
          value={customModelName}
          placeholder={t('展示名称（选填）')}
          onChange={event => setCustomModelName(event.target.value)}
        />
        <button type='button' className='fc-btn' disabled={!customModelId.trim()} onClick={addCustomModel}>
          {t('添加到右侧列表')}
        </button>
      </div>
    </div>
  )
}
