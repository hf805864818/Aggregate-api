import { useEffect, useRef, useState } from 'react'
import {
  blankRule,
  conditionText,
  configPayload,
  modeHint,
  modeLabel,
  PROMPT_CHANGED,
  sourceLabel,
  type GatewayBlocks,
  type PromptConfigView,
  type PromptContent,
  type PromptContentView,
  type PromptMode,
  type PromptPreview,
  type PromptProviderOption,
  type PromptRuleView,
  type PromptSample,
  type PromptView,
} from '../../../ui-shared/settings-prompt-types'
import { promptRestApi } from '../core/api-prompt'
import { ApiError } from '../core/client'
import { t } from '../core/i18n'
import {
  appendRule,
  captureActive,
  conditionSummaryText,
  defaultSample,
  gatewayEnabled,
  gatewayOptions,
  gatewayOverrideCount,
  hiddenConditionCount,
  modelCandidates,
  moveRule,
  previewSummary,
  promptValidationMessage,
  removeRule,
  replaceRule,
  resolvedUpstream,
  PROMPT_MODES,
} from '../core/prompt-rules'
import { pushBackHandler, store } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, SectionHeader, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger } from '../ui/pickers'
import { useConfirm } from '../ui/confirm-dialog'
import {
  PromptBodySheet,
  PromptGatewaySheet,
  PromptRuleEditorSheet,
  type PromptSaveResult,
} from './PromptEditorSheets'

type BodyTarget = { kind: 'rule'; ruleId: string } | { kind: 'fallback' }

type EditorState =
  | { kind: 'rule'; isNew: boolean; rule: PromptRuleView }
  | { kind: 'body'; target: BodyTarget; title: string; content: PromptContentView }
  | { kind: 'gateway'; provider: PromptProviderOption; overrides: Partial<GatewayBlocks> | undefined }
  | null

type SampleField = 'provider' | 'client' | 'model' | 'upstream'

type MainPicker =
  | { kind: 'fallback-mode' }
  | { kind: 'sample'; field: SampleField }
  | null

function dispatchPromptChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PROMPT_CHANGED))
}

function localizeView(next: PromptView): PromptView {
  return {
    ...next,
    clients: next.clients.map(client =>
      client.id === 'other' ? { ...client, label: t('未识别客户端') } : client,
    ),
  }
}

/**
 * 手机端「设置 → 监控与转发 → 系统提示词」。
 *
 * 与桌面 `ui-shared/settings-prompt-panel.tsx` 同一套端点和语义：
 *   · `GET/PUT /api/prompt/rules` 整配置提交（带 revision，409 保留草稿）；
 *   · `POST /api/prompt/rules/preview` 对当前草稿做命中测试；
 *   · `PUT /api/prompt` 改网关自带提示词开关/三段覆盖/解除降级；
 *   · 提交前统一经 `configPayload()` 剥掉视图字段（服务端 deny_unknown_fields）。
 *
 * 版式为两级 BottomSheet：一级看规则/兜底/测试/网关/降级，二级编辑规则、
 * 正文与网关三段；Android 返回键先退二级再退一级。
 */
export function PromptRulesSheet({ onClose }: { onClose: () => void }) {
  const [view, setView] = useState<PromptView | null>(null)
  const [draft, setDraft] = useState<PromptConfigView | null>(null)
  const [busy, setBusy] = useState(false)
  const [locked, setLocked] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState>(null)
  const [picker, setPicker] = useState<MainPicker>(null)
  const [sample, setSample] = useState<PromptSample | null>(null)
  const [previewResult, setPreviewResult] = useState<PromptPreview | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const { confirm, dialog: confirmDialog } = useConfirm()

  const alive = useRef(true)
  const seq = useRef(0)
  const previewSeq = useRef(0)
  const viewRef = useRef<PromptView | null>(null)
  const draftRef = useRef<PromptConfigView | null>(null)
  const sampleRef = useRef<PromptSample | null>(null)
  const dirtyRef = useRef(false)
  const busyRef = useRef(false)
  const editorRef = useRef<EditorState>(null)
  const pickerRef = useRef<MainPicker>(null)
  const loadRef = useRef<() => Promise<void>>(async () => {})
  const ruleNodes = useRef(new Map<string, HTMLDivElement>())

  editorRef.current = editor
  pickerRef.current = picker

  const markBusy = (next: boolean) => {
    busyRef.current = next
    if (alive.current) setBusy(next)
  }

  const applyDraft = (next: PromptConfigView | null, nextDirty: boolean) => {
    draftRef.current = next
    dirtyRef.current = nextDirty
    setDraft(next)
    setDirty(nextDirty)
  }

  const updateSampleState = (next: PromptSample) => {
    sampleRef.current = next
    setSample(next)
  }

  const applyView = (next: PromptView) => {
    const localized = localizeView(next)
    viewRef.current = localized
    setView(localized)
    const current = sampleRef.current
    if (!current) {
      updateSampleState(defaultSample(localized))
    } else {
      const providerIds = localized.providers.map(option => option.id)
      const clientIds = localized.clients.map(option => option.id)
      const provider = providerIds.includes(current.provider) ? current.provider : (providerIds[0] || '')
      const client = clientIds.includes(current.client) ? current.client : (clientIds[0] || 'other')
      if (provider !== current.provider || client !== current.client) {
        updateSampleState({ ...current, provider, client })
      }
    }
  }

  const adopt = (next: PromptView) => {
    applyView(next)
    applyDraft(structuredClone(viewRef.current!.config), false)
    setError('')
    setConflict(false)
  }

  async function loadLatest(options?: { keepDraft?: boolean }): Promise<PromptView | null> {
    if (busyRef.current) return null
    const token = ++seq.current
    markBusy(true)
    try {
      const next = await promptRestApi.load()
      if (!alive.current || token !== seq.current) return null
      applyView(next)
      setLocked(false)
      if (!(options?.keepDraft && draftRef.current)) {
        applyDraft(structuredClone(viewRef.current!.config), false)
        setExpandedId(current =>
          current && viewRef.current!.config.rules.some(rule => rule.id === current) ? current : null,
        )
      }
      setError('')
      setConflict(false)
      return viewRef.current
    } catch (failure) {
      if (!alive.current || token !== seq.current) return null
      const status = failure instanceof ApiError ? failure.status : 0
      if (status === 401 || status === 403) {
        setLocked(true)
        setView(null)
        viewRef.current = null
        applyDraft(null, false)
        setError('')
        setConflict(false)
      } else {
        setError(failure instanceof Error ? failure.message : String(failure))
        setConflict(false)
      }
      return null
    } finally {
      if (token === seq.current) markBusy(false)
    }
  }
  loadRef.current = async () => {
    await loadLatest()
  }

  useEffect(() => {
    alive.current = true
    void loadRef.current()
    const refresh = () => {
      if (!dirtyRef.current && !editorRef.current && !busyRef.current) void loadRef.current()
    }
    window.addEventListener('wb:client-identification-changed', refresh)
    window.addEventListener('wb:settings-load', refresh)
    return () => {
      alive.current = false
      seq.current += 1
      previewSeq.current += 1
      window.removeEventListener('wb:client-identification-changed', refresh)
      window.removeEventListener('wb:settings-load', refresh)
    }
  }, [])

  useEffect(() => {
    previewSeq.current += 1
    setPreviewResult(null)
    setPreviewError('')
    setPreviewBusy(false)
  }, [draft])

  useEffect(() => {
    return pushBackHandler(() => {
      if (pickerRef.current) {
        setPicker(null)
        return
      }
      if (busyRef.current) return
      onClose()
    })
  }, [onClose])

  async function commitConfig(next: PromptConfigView, toastSuccess = false): Promise<PromptSaveResult> {
    const current = viewRef.current
    if (!current) return { ok: false, error: t('系统提示词设置读取失败') }
    if (busyRef.current) return { ok: false, error: t('保存中…') }
    applyDraft(next, true)
    setError('')
    setConflict(false)
    markBusy(true)
    try {
      const saved = await promptRestApi.save({
        config: configPayload(next),
        revision: current.revision,
      })
      if (!alive.current) return { ok: false, error: t('系统提示词设置读取失败') }
      adopt(saved)
      dispatchPromptChanged()
      if (toastSuccess) store.toast(t('已保存'), 'success')
      return { ok: true }
    } catch (failure) {
      const status = failure instanceof ApiError ? failure.status : 0
      const message = failure instanceof Error ? failure.message : String(failure)
      if (alive.current) {
        if (status === 401 || status === 403) setLocked(true)
        setError(message)
        setConflict(status === 409)
      }
      return { ok: false, error: message, conflict: status === 409 }
    } finally {
      markBusy(false)
    }
  }

  async function reloadKeepDraft(): Promise<boolean> {
    const next = await loadLatest({ keepDraft: true })
    return Boolean(next)
  }

  async function refreshAll(): Promise<void> {
    if (busyRef.current) return
    if (
      dirtyRef.current &&
      !(await confirm({
        title: t('放弃未保存的修改？'),
        message: t('刷新会丢弃未保存的草稿，继续？'),
        confirmLabel: t('刷新'),
        danger: true,
      }))
    ) {
      return
    }
    await loadLatest()
  }

  async function saveGatewayPayload(
    payload: Parameters<typeof promptRestApi.saveGateway>[0],
    toastSuccess = false,
  ): Promise<PromptSaveResult> {
    if (!viewRef.current) return { ok: false, error: t('系统提示词设置读取失败') }
    if (busyRef.current) return { ok: false, error: t('保存中…') }
    setError('')
    setConflict(false)
    markBusy(true)
    try {
      await promptRestApi.saveGateway(payload)
      if (!alive.current) return { ok: false, error: t('系统提示词设置读取失败') }
      const next = await promptRestApi.load()
      if (!alive.current) return { ok: false, error: t('系统提示词设置读取失败') }
      adopt(next)
      dispatchPromptChanged()
      if (toastSuccess) store.toast(t('已保存'), 'success')
      return { ok: true }
    } catch (failure) {
      const status = failure instanceof ApiError ? failure.status : 0
      const message = failure instanceof Error ? failure.message : String(failure)
      if (alive.current) {
        if (status === 401 || status === 403) setLocked(true)
        setError(message)
        setConflict(status === 409)
      }
      return { ok: false, error: message, conflict: status === 409 }
    } finally {
      markBusy(false)
    }
  }

  async function clearDegrade(): Promise<void> {
    if (busyRef.current) return
    setError('')
    setConflict(false)
    markBusy(true)
    try {
      await promptRestApi.saveGateway({ clearDegrade: true })
      if (!alive.current) return
      const next = await promptRestApi.load()
      if (!alive.current) return
      // 与桌面一致：解除降级只刷新视图，不丢弃正在编辑的草稿。
      const localized = localizeView(next)
      viewRef.current = localized
      setView(localized)
      dispatchPromptChanged()
    } catch (failure) {
      if (alive.current) {
        const status = failure instanceof ApiError ? failure.status : 0
        if (status === 401 || status === 403) setLocked(true)
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    } finally {
      markBusy(false)
    }
  }

  async function saveRule(rule: PromptRuleView, isNew: boolean): Promise<PromptSaveResult> {
    const base = draftRef.current
    const current = viewRef.current
    if (!base || !current) return { ok: false, error: t('系统提示词设置读取失败') }
    if (isNew && base.rules.length >= current.maxRules) {
      return {
        ok: false,
        error: promptValidationMessage({ code: 'ruleLimitReached', params: { max: current.maxRules } }, t),
      }
    }
    if (!isNew && !base.rules.some(item => item.id === rule.id)) {
      return { ok: false, error: t('这条规则已被删除，请关闭编辑后重新添加。') }
    }
    // 409 后草稿会先写进 draft（保留未保存修改）；再次保存同一条新规则时按 id 替换，
    // 避免把同一 id 追加两次（服务端会因重复 id 返回 400）。
    const exists = base.rules.some(item => item.id === rule.id)
    const rules = isNew && !exists ? appendRule(base.rules, rule) : replaceRule(base.rules, rule)
    return commitConfig({ ...base, rules }, true)
  }

  async function saveBody(target: BodyTarget, content: PromptContent): Promise<PromptSaveResult> {
    const base = draftRef.current
    if (!base) return { ok: false, error: t('系统提示词设置读取失败') }
    if (target.kind === 'rule') {
      const rule = base.rules.find(item => item.id === target.ruleId)
      if (!rule) return { ok: false, error: t('这条规则已被删除，请关闭编辑后重新添加。') }
      return commitConfig({ ...base, rules: replaceRule(base.rules, { ...rule, ...content }) }, true)
    }
    return commitConfig({ ...base, fallback: { ...base.fallback, ...content } }, true)
  }

  function toggleRule(rule: PromptRuleView, enabled: boolean): void {
    const base = draftRef.current
    if (!base) return
    void commitConfig({ ...base, rules: base.rules.map(item => (item.id === rule.id ? { ...item, enabled } : item)) })
  }

  function moveAt(index: number, delta: -1 | 1): void {
    const base = draftRef.current
    if (!base) return
    const target = index + delta
    if (target < 0 || target >= base.rules.length) return
    void commitConfig({ ...base, rules: moveRule(base.rules, index, delta) })
  }

  async function deleteRule(rule: PromptRuleView): Promise<void> {
    const base = draftRef.current
    if (!base) return
    if (
      !(await confirm({
        title: t('删除提示词规则？'),
        message: t('删除后，新请求不再使用这条规则；历史记录保持不变。'),
        confirmLabel: t('删除'),
        danger: true,
      }))
    ) {
      return
    }
    if (expandedId === rule.id) setExpandedId(null)
    void commitConfig({ ...base, rules: removeRule(base.rules, rule.id) })
  }

  function changeFallbackMode(mode: PromptMode): void {
    const base = draftRef.current
    if (!base || base.fallback.mode === mode) return
    void commitConfig({ ...base, fallback: { ...base.fallback, mode } })
  }

  function toggleGateway(id: string, enabled: boolean): void {
    void saveGatewayPayload({ promptGateway: { [id]: enabled } })
  }

  function updateSample(patch: Partial<PromptSample>): void {
    const current = sampleRef.current
    if (!current) return
    previewSeq.current += 1
    setPreviewBusy(false)
    setPreviewResult(null)
    setPreviewError('')
    updateSampleState({ ...current, ...patch })
  }

  async function runPreview(): Promise<void> {
    const currentDraft = draftRef.current
    const currentSample = sampleRef.current
    if (!currentDraft || !currentSample) return
    if (!currentSample.provider) {
      setPreviewError(t('请选择提供商'))
      return
    }
    const token = ++previewSeq.current
    setPreviewBusy(true)
    setPreviewError('')
    try {
      const result = await promptRestApi.preview({
        config: configPayload(currentDraft),
        sample: { ...currentSample, upstreamModel: currentSample.upstreamModel.trim() },
      })
      if (!alive.current || token !== previewSeq.current) return
      setPreviewResult(result)
    } catch (failure) {
      if (!alive.current || token !== previewSeq.current) return
      setPreviewResult(null)
      setPreviewError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (alive.current && token === previewSeq.current) setPreviewBusy(false)
    }
  }

  function locateRule(id: string): void {
    setExpandedId(id)
    requestAnimationFrame(() => {
      ruleNodes.current.get(id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }

  function openBodyForRule(rule: PromptRuleView): void {
    setEditor({
      kind: 'body',
      target: { kind: 'rule', ruleId: rule.id },
      title: t('编辑提示词 · {name}', { name: rule.name || t('未命名规则') }),
      content: rule,
    })
  }

  const capture = view ? captureActive(view.config) : false
  const gatewayList = view ? gatewayOptions(view) : []
  const sampleField = picker?.kind === 'sample' ? picker.field : null
  const providerLabel = sample
    ? view?.providers.find(option => option.id === sample.provider)?.label || sample.provider || ''
    : ''
  const clientLabel = sample
    ? view?.clients.find(option => option.id === sample.client)?.label || sample.client || ''
    : ''
  const ready = Boolean(view && draft)

  const samplePickerOptions = (() => {
    if (!view || !sampleField) return []
    if (sampleField === 'provider') return view.providers.map(option => ({ value: option.id, label: option.label }))
    if (sampleField === 'client') return view.clients.map(option => ({ value: option.id, label: option.label }))
    if (sampleField === 'model') return modelCandidates(view, 'model').map(model => ({ value: model, label: model }))
    return modelCandidates(view, 'upstream_model').map(model => ({ value: model, label: model }))
  })()
  const samplePickerValue = sample && sampleField
    ? sampleField === 'upstream'
      ? sample.upstreamModel
      : sample[sampleField]
    : ''

  return (
    <BottomSheet
      open
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>{t('系统提示词')}</span>
          {ready ? (
            <TonalChip tone={capture ? 'success' : 'neutral'}>{capture ? t('已接管') : t('透传')}</TonalChip>
          ) : null}
        </span>
      }
      onClose={onClose}
      actions={
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          disabled={busy}
          onClick={() => void refreshAll()}
        >
          {t('刷新')}
        </button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
        {locked ? (
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span className='fc-list-icon-well'>
                <GlyphIcon name='shield' size={18} />
              </span>
              <div style={{ minWidth: 0, flex: 1, fontSize: 14, fontWeight: 600 }}>
                {t('这些设置需要管理员会话或管理员 Key')}
              </div>
            </div>
            <button
              type='button'
              className='fc-btn is-tonal is-pill'
              onClick={() => {
                onClose()
                store.openAuth()
              }}
            >
              {t('用管理员账号登录')}
            </button>
          </CommonCard>
        ) : !view || !draft ? (
          <CommonCard>
            {error ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{error}</div>
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={busy}
                  onClick={() => void loadLatest()}
                >
                  {t('刷新')}
                </button>
              </div>
            ) : (
              <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('加载中…')}</div>
            )}
          </CommonCard>
        ) : (
          <>
            {error ? (
              <CommonCard>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{error}</div>
                  {conflict ? (
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      disabled={busy}
                      onClick={() => void reloadKeepDraft()}
                    >
                      {t('读取最新设置')}
                    </button>
                  ) : null}
                </div>
              </CommonCard>
            ) : null}

            {view.configError ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-warning, #b45309)', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                  {view.configError}
                </div>
              </CommonCard>
            ) : null}

            {dirty ? (
              <CommonCard>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontSize: 12.5, color: 'var(--fc-warning, #b45309)' }}>
                    {t('有未保存的修改')}
                  </span>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={busy}
                    onClick={() => void commitConfig(draft)}
                  >
                    {t('重试保存')}
                  </button>
                </div>
              </CommonCard>
            ) : null}

            <SectionHeader
              title={`${t('匹配规则')} · ${t('{n} 条', { n: draft.rules.length })}`}
              trailing={
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={busy || draft.rules.length >= view.maxRules}
                  onClick={() => setEditor({ kind: 'rule', isNew: true, rule: blankRule(t) })}
                >
                  {t('＋ 新建规则')}
                </button>
              }
            />
            <div style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
              {t('从上到下匹配，第一条命中的生效')}
            </div>

            {draft.rules.map((rule, index) => {
              const expanded = expandedId === rule.id
              return (
                <div
                  key={rule.id}
                  ref={node => {
                    if (node) ruleNodes.current.set(rule.id, node)
                    else ruleNodes.current.delete(rule.id)
                  }}
                >
                  <CommonCard>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <CommonSwitch
                        checked={rule.enabled}
                        disabled={busy}
                        onChange={enabled => toggleRule(rule, enabled)}
                      />
                      <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', minWidth: 16, textAlign: 'center' }}>
                        {index + 1}
                      </span>
                      <button
                        type='button'
                        style={{
                          flex: 1,
                          minWidth: 0,
                          textAlign: 'left',
                          background: 'none',
                          border: 0,
                          padding: 0,
                          color: 'inherit',
                          cursor: 'pointer',
                          fontSize: 14,
                          fontWeight: 600,
                          wordBreak: 'break-word',
                        }}
                        aria-expanded={expanded}
                        onClick={() => setExpandedId(current => (current === rule.id ? null : rule.id))}
                      >
                        {rule.name || t('未命名规则')}
                      </button>
                      <TonalChip
                        tone={rule.mode === 'custom' ? 'primary' : rule.mode === 'append' ? 'success' : 'neutral'}
                      >
                        {modeLabel(rule.mode, t)}
                      </TonalChip>
                      <button
                        type='button'
                        className='fc-tonal-icon-btn'
                        style={{ width: 28, minWidth: 28, padding: 0 }}
                        aria-expanded={expanded}
                        aria-label={expanded ? t('收起规则') : t('展开规则')}
                        onClick={() => setExpandedId(current => (current === rule.id ? null : rule.id))}
                      >
                        <GlyphIcon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} />
                      </button>
                    </div>

                    {rule.conditions.length ? (
                      <div className='prompt-rule-summary-list'>
                        {rule.conditions.slice(0, 2).map((condition, position) => (
                          <span
                            key={condition.id}
                            className='prompt-rule-summary-item'
                          >
                            {position ? (
                              <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', flex: 'none' }}>
                                {rule.logic === 'all' ? t('且') : t('或')}
                              </span>
                            ) : null}
                            <span className='prompt-rule-summary-chip'>
                              {conditionSummaryText(condition, view, t, 3)}
                            </span>
                          </span>
                        ))}
                        {hiddenConditionCount(rule.conditions, 2) > 0 ? (
                          <button
                            type='button'
                            className='prompt-rule-summary-more'
                            aria-label={t('展开全部')}
                            onClick={() => setExpandedId(current => (current === rule.id ? null : rule.id))}
                          >
                            +{hiddenConditionCount(rule.conditions, 2)}
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('未设置条件')}</span>
                    )}

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{sourceLabel(rule, t)}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                        <button
                          type='button'
                          className='fc-tonal-icon-btn'
                          style={{ width: 30, minWidth: 30, padding: 0 }}
                          disabled={busy || index === 0}
                          aria-label={t('上移规则')}
                          onClick={() => moveAt(index, -1)}
                        >
                          <GlyphIcon name='arrow-up' size={14} />
                        </button>
                        <button
                          type='button'
                          className='fc-tonal-icon-btn'
                          style={{ width: 30, minWidth: 30, padding: 0 }}
                          disabled={busy || index === draft.rules.length - 1}
                          aria-label={t('下移规则')}
                          onClick={() => moveAt(index, 1)}
                        >
                          <GlyphIcon name='arrow-down' size={14} />
                        </button>
                        <button
                          type='button'
                          className='fc-btn is-sm is-pill'
                          disabled={busy}
                          onClick={() => setEditor({ kind: 'rule', isNew: false, rule })}
                        >
                          {t('编辑')}
                        </button>
                        <button
                          type='button'
                          className='fc-btn is-sm is-pill'
                          disabled={busy}
                          onClick={() => openBodyForRule(rule)}
                        >
                          {t('编辑正文')}
                        </button>
                        <button
                          type='button'
                          className='fc-tonal-icon-btn'
                          style={{ width: 30, minWidth: 30, padding: 0, color: 'var(--fc-danger)' }}
                          disabled={busy}
                          aria-label={t('删除规则')}
                        onClick={() => void deleteRule(rule)}
                        >
                          <GlyphIcon name='trash' size={14} />
                        </button>
                      </div>
                    </div>

                    {expanded ? (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          paddingTop: 6,
                          borderTop: '1px solid var(--fc-hairline, rgba(127,127,127,.2))',
                        }}
                      >
                        <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                          {t('条件组合')}：{rule.logic === 'all' ? t('全部满足') : t('任一满足')}
                        </div>
                        <div className='prompt-rule-condition-details'>
                          {rule.conditions.map((condition, position) => (
                            <div key={condition.id} className='prompt-rule-condition-line'>
                              {position + 1}. {conditionText(condition, view, t)}
                            </div>
                          ))}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.6 }}>
                          {modeHint(rule.mode, t)}
                        </div>
                        {rule.fileError ? (
                          <div style={{ fontSize: 12, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                            {rule.fileError}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </CommonCard>
                </div>
              )
            })}

            {!draft.rules.length ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', textAlign: 'center', padding: '10px 0' }}>
                  {t('没有规则，所有请求使用兜底设置。')}
                </div>
              </CommonCard>
            ) : null}

            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <TonalChip tone='primary'>{t('兜底')}</TonalChip>
                <span style={{ fontSize: 14, fontWeight: 600, flex: 1 }}>{t('未命中任何规则')}</span>
                <TonalChip
                  tone={
                    draft.fallback.mode === 'custom'
                      ? 'primary'
                      : draft.fallback.mode === 'append'
                        ? 'success'
                        : 'neutral'
                  }
                >
                  {modeLabel(draft.fallback.mode, t)}
                </TonalChip>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 120 }}>
                  <PickerTrigger
                    valueLabel={modeLabel(draft.fallback.mode, t)}
                    disabled={busy}
                    ariaLabel={t('兜底动作')}
                    onClick={() => setPicker({ kind: 'fallback-mode' })}
                  />
                </div>
                <button
                  type='button'
                  className='fc-btn is-sm is-pill'
                  disabled={busy}
                  onClick={() =>
                    setEditor({
                      kind: 'body',
                      target: { kind: 'fallback' },
                      title: t('编辑提示词 · 兜底'),
                      content: draft.fallback,
                    })
                  }
                >
                  {t('编辑正文')}
                </button>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {sourceLabel(draft.fallback, t)}
                </span>
              </div>
              {draft.fallback.fileError ? (
                <div style={{ fontSize: 12, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                  {draft.fallback.fileError}
                </div>
              ) : null}
            </CommonCard>

            <SectionHeader title={t('命中测试')} />
            <CommonCard>
              {sample ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('提供商')}</span>
                    <PickerTrigger
                      valueLabel={providerLabel}
                      placeholder={t('选择提供商')}
                      disabled={busy}
                      ariaLabel={t('提供商')}
                      onClick={() => setPicker({ kind: 'sample', field: 'provider' })}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('客户端')}</span>
                    <PickerTrigger
                      valueLabel={clientLabel}
                      placeholder={t('选择客户端')}
                      disabled={busy}
                      ariaLabel={t('客户端')}
                      onClick={() => setPicker({ kind: 'sample', field: 'client' })}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('请求模型')}</span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input
                        type='text'
                        className='fc-input'
                        style={{ flex: 1, minWidth: 0, fontFamily: 'var(--fc-mono, monospace)', fontSize: 12.5 }}
                        value={sample.model}
                        spellCheck={false}
                        disabled={busy}
                        aria-label={t('请求模型')}
                        placeholder={t('客户端请求的模型名')}
                        onChange={event => updateSample({ model: event.currentTarget.value })}
                      />
                      <button
                        type='button'
                        className='fc-btn is-tonal is-sm is-pill'
                        disabled={busy || modelCandidates(view, 'model').length === 0}
                        onClick={() => setPicker({ kind: 'sample', field: 'model' })}
                      >
                        {t('选择候选')}
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('上游模型')}</span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input
                        type='text'
                        className='fc-input'
                        style={{ flex: 1, minWidth: 0, fontFamily: 'var(--fc-mono, monospace)', fontSize: 12.5 }}
                        value={sample.upstreamModel}
                        spellCheck={false}
                        disabled={busy}
                        aria-label={t('上游模型')}
                        placeholder={t('留空按映射自动解析')}
                        onChange={event => updateSample({ upstreamModel: event.currentTarget.value })}
                      />
                      <button
                        type='button'
                        className='fc-btn is-tonal is-sm is-pill'
                        disabled={busy || modelCandidates(view, 'upstream_model').length === 0}
                        onClick={() => setPicker({ kind: 'sample', field: 'upstream' })}
                      >
                        {t('选择候选')}
                      </button>
                    </div>
                  </div>
                  <button
                    type='button'
                    className='fc-btn is-primary is-pill'
                    disabled={busy || previewBusy || !sample.provider}
                    onClick={() => void runPreview()}
                  >
                    {previewBusy ? t('匹配中…') : t('测试')}
                  </button>
                  <div aria-live='polite' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {previewError ? (
                      <span style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>
                        {previewError}
                      </span>
                    ) : previewResult ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.5 }}>
                          {previewSummary(previewResult, t)}
                        </div>
                        {resolvedUpstream(previewResult, sample) ? (
                          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
                            {t('上游：{model}', { model: resolvedUpstream(previewResult, sample) })}
                          </div>
                        ) : null}
                        {previewResult.ruleId ? (
                          <div>
                            <button
                              type='button'
                              className='fc-btn is-tonal is-sm is-pill'
                              onClick={() => locateRule(previewResult.ruleId!)}
                            >
                              {t('定位')}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </CommonCard>

            {gatewayList.length ? (
              <>
                <SectionHeader title={t('网关自带提示词')} />
                {gatewayList.map(option => {
                  const enabled = gatewayEnabled(view, option.id)
                  const overridesCount = gatewayOverrideCount(view, option.id)
                  return (
                    <CommonCard key={option.id}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 14, fontWeight: 600 }}>{option.label}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
                            {typeof option.gatewayChars === 'number'
                              ? `${t('约 {count} 字符', { count: option.gatewayChars })} · `
                              : ''}
                            {overridesCount > 0
                              ? t('已修改正文（{count}/3 段）', { count: overridesCount })
                              : t('官方原文')}
                          </div>
                        </div>
                        <CommonSwitch
                          checked={enabled}
                          disabled={busy || dirty}
                          onChange={next => toggleGateway(option.id, next)}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        {option.gatewayBlocks ? (
                          <button
                            type='button'
                            className='fc-btn is-sm is-pill'
                            disabled={busy || dirty}
                            onClick={() =>
                              setEditor({
                                kind: 'gateway',
                                provider: option,
                                overrides: view.gatewayText[option.id],
                              })
                            }
                          >
                            {t('编辑正文')}
                          </button>
                        ) : null}
                        {!enabled ? (
                          <span style={{ fontSize: 11.5, color: 'var(--fc-warning, #b45309)' }}>
                            {t('已关闭，上游可能拒绝请求。')}
                          </span>
                        ) : null}
                      </div>
                    </CommonCard>
                  )
                })}
              </>
            ) : null}

            {view.degradeActive ? (
              <CommonCard>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-warning, #b45309)', lineHeight: 1.6 }}>
                    {t('内容拦截降级中，将于 {until} 自动解除。', { until: view.degradeUntilText })}
                  </div>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={busy}
                    onClick={() => void clearDegrade()}
                  >
                    {t('立即解除')}
                  </button>
                </div>
              </CommonCard>
            ) : null}
          </>
        )}
      </div>

      <PickerSheet
        open={picker?.kind === 'fallback-mode'}
        title={t('兜底动作')}
        value={draft?.fallback.mode ?? 'custom'}
        options={PROMPT_MODES.map(mode => ({ value: mode, label: modeLabel(mode, t) }))}
        onSelect={value => {
          setPicker(null)
          changeFallbackMode(value as PromptMode)
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={sampleField !== null}
        title={
          sampleField === 'provider'
            ? t('选择提供商')
            : sampleField === 'client'
              ? t('选择客户端')
              : t('选择候选')
        }
        value={samplePickerValue}
        options={samplePickerOptions}
        searchable
        onSelect={value => {
          const field = sampleField
          setPicker(null)
          if (field === 'provider') updateSample({ provider: value })
          else if (field === 'client') updateSample({ client: value })
          else if (field === 'model') updateSample({ model: value })
          else if (field === 'upstream') updateSample({ upstreamModel: value })
        }}
        onClose={() => setPicker(null)}
      />

      {view && draft && editor?.kind === 'rule' ? (
        <PromptRuleEditorSheet
          key={editor.isNew ? 'new' : editor.rule.id}
          view={view}
          initialRule={editor.rule}
          isNew={editor.isNew}
          busy={busy}
          onClose={() => setEditor(null)}
          onSave={rule => saveRule(rule, editor.isNew)}
          onReload={reloadKeepDraft}
        />
      ) : null}
      {view && draft && editor?.kind === 'body' ? (
        <PromptBodySheet
          key={editor.target.kind === 'rule' ? editor.target.ruleId : 'fallback'}
          title={editor.title}
          content={editor.content}
          maxTextBytes={view.maxTextBytes}
          onClose={() => setEditor(null)}
          onSave={content => saveBody(editor.target, content)}
          onReload={reloadKeepDraft}
        />
      ) : null}
      {view && draft && editor?.kind === 'gateway' && editor.provider.gatewayBlocks ? (
        <PromptGatewaySheet
          key={editor.provider.id}
          providerLabel={editor.provider.label}
          blocks={editor.provider.gatewayBlocks}
          overrides={editor.overrides}
          onClose={() => setEditor(null)}
          onSave={value =>
            saveGatewayPayload({ promptGatewayText: { [editor.provider.id]: value } }, true)
          }
          onReload={reloadKeepDraft}
        />
      ) : null}
      {confirmDialog}
    </BottomSheet>
  )
}
