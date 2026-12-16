import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchCompactRoutes,
  fetchTitleRoutes,
  fetchVisionCompatibility,
  saveCompactRoutes,
  saveTitleRoutes,
  saveVisionCompatibility,
  type CompactConfig,
  type CompactRoute,
  type CompactRoutesView,
  type RouteModelOption,
  type TitleConfig,
  type TitleRule,
  type TitleRoutesView,
  type VisionConfig,
  type VisionModelChoice,
  type VisionModelRef,
  type VisionTarget,
  type VisionView,
} from '../core/api'
import { t } from '../core/i18n'
import {
  addVisionTarget,
  buildVisionSaveConfig,
  compactModelLabel,
  compactModelOptions,
  compactRuleError,
  isDirtyJson,
  moveVisionTarget,
  newCompactRule,
  newTitleRule,
  normalizeVisionModelRefs,
  parseVisionTargetKey,
  parseVisionTargetKeyToTarget,
  removeVisionTarget,
  titleClientLabel,
  titleModelIds,
  toggleTitleClient,
  validateCompactConfig,
  validateTitleConfig,
  validateVisionConfig,
  visionModelLabel,
  visionModelRefKey,
  visionTargetCandidates,
  visionTargetKey,
  type CompactErrorCode,
  type TitleErrorCode,
  type VisionErrorCode,
} from '../core/routing-special'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  SearchField,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'

function compactErrorText(code: CompactErrorCode): string {
  switch (code) {
    case 'compact_too_many': return t('压缩路由规则数量已达上限')
    case 'compact_source_required': return t('请选择原模型')
    case 'compact_target_required': return t('请选择压缩模型')
    case 'compact_model_invalid': return t('模型 ID 不能含首尾空格、控制字符或超过 256 个字符')
    case 'compact_same_model': return t('原模型和压缩模型不能相同')
    case 'compact_duplicate_source': return t('同一客户端的原模型不能重复配置')
    default: return t('压缩路由配置无效')
  }
}

function titleErrorText(code: TitleErrorCode): string {
  switch (code) {
    case 'title_too_many': return t('标题生成路由最多支持 32 条规则')
    case 'title_rule_clients_too_many': return t('单条规则最多支持 32 个客户端')
    case 'title_rule_client_invalid': return t('标题生成路由包含不支持的客户端')
    case 'title_rule_client_duplicate': return t('同一客户端在一条规则里重复出现')
    case 'title_rule_clients_required': return t('启用规则前请先选择客户端')
    case 'title_rule_model_required': return t('启用规则前请先选择标题模型')
    case 'title_rule_model_invalid': return t('标题模型 ID 不能含首尾空格、控制字符或超过 256 个字符')
    default: return t('标题生成路由配置无效')
  }
}

function visionErrorText(code: VisionErrorCode): string {
  switch (code) {
    case 'vision_timeout_range': return t('最长等待必须在 5 到 120 秒之间')
    case 'vision_model_invalid': return t('模型名单里有不完整的条目')
    case 'vision_model_duplicate': return t('同一个模型在名单里只能出现一次')
    case 'vision_target_invalid': return t('视觉模型选择不完整')
    case 'vision_target_duplicate': return t('备选视觉模型不能重复')
    case 'vision_too_many_targets': return t('备选视觉模型数量已达上限')
    case 'vision_too_many_models': return t('图片兼容的模型数量已达上限')
    case 'vision_assist_target_required': return t('请选择辅助识图的视觉模型')
    case 'vision_shared_missing': return t('请先在工具服务中配置视觉分析模型')
    case 'vision_reroute_route_required': return t('请选择优先使用当前路由内的视觉模型，或指定接管回答的视觉模型')
    case 'vision_reroute_target_required': return t('请至少添加一个视觉模型作为备选')
    default: return t('图片兼容配置无效')
  }
}

function SmallButton({
  children,
  onClick,
  disabled,
  danger,
}: {
  children: React.ReactNode
  onClick: () => void
  disabled?: boolean
  danger?: boolean
}) {
  return (
    <button
      type='button'
      className={`fc-btn is-sm ${danger ? 'is-danger' : 'is-tonal'}`}
      style={{ height: 30, padding: '0 10px', fontSize: 12 }}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function PanelFooter({
  loading,
  busy,
  dirty,
  onReload,
  onDiscard,
  onSave,
}: {
  loading: boolean
  busy: boolean
  dirty: boolean
  onReload: () => void
  onDiscard: () => void
  onSave: () => void
}) {
  return (
    <div style={{ display: 'flex', gap: 8, width: '100%' }}>
      <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={loading || busy} onClick={onReload}>
        {t('重新读取')}
      </button>
      <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={!dirty || busy} onClick={onDiscard}>
        {t('撤销修改')}
      </button>
      <button
        type='button'
        className='fc-btn is-primary'
        style={{ flex: 1.2 }}
        disabled={!dirty || busy || loading}
        onClick={onSave}
      >
        {busy ? t('保存中…') : t('保存')}
      </button>
    </div>
  )
}

function RuleSwitchRow({
  enabled,
  disabled,
  onChange,
}: {
  enabled: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className='fc-inner-block' style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ fontSize: 13.5, fontWeight: 600, flex: 1 }}>{t('启用规则')}</span>
      <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{enabled ? t('已启用') : t('已停用')}</span>
      <CommonSwitch checked={enabled} disabled={disabled} onChange={onChange} />
    </div>
  )
}

function MultiModelPicker({
  open,
  title,
  options,
  selectedKeys,
  onApply,
  onClose,
}: {
  open: boolean
  title: string
  options: Array<{ key: string; label: string; subtitle?: string }>
  selectedKeys: string[]
  onApply: (keys: string[]) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>(selectedKeys)
  useEffect(() => {
    if (open) {
      setQuery('')
      setSelected(selectedKeys)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const q = query.trim().toLowerCase()
  const visible = useMemo(
    () => (q ? options.filter(item => `${item.label} ${item.subtitle || ''}`.toLowerCase().includes(q)) : options).slice(0, 120),
    [options, q],
  )
  const toggle = (key: string) => {
    setSelected(current => (current.includes(key) ? current.filter(item => item !== key) : [...current, key]))
  }
  return (
    <BottomSheet
      open={open}
      title={title}
      onClose={onClose}
      fixedHeader={
        <>
          <SearchField value={query} onChange={setQuery} placeholder={t('搜索模型')} inSheet />
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('已选 {n} 项', { n: selected.length })}
          </div>
        </>
      }
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>{t('取消')}</button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1.4 }}
            onClick={() => { onApply(selected); onClose() }}
          >
            {t('应用选择')}
          </button>
        </div>
      }
    >
      {visible.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visible.map(item => {
            const on = selected.includes(item.key)
            return (
              <div
                key={item.key}
                className='fc-inner-block'
                role='button'
                tabIndex={0}
                onClick={() => toggle(item.key)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer',
                  borderColor: on ? 'var(--fc-primary)' : undefined,
                }}
              >
                <span
                  className='fc-chip'
                  style={{
                    width: 22, height: 22, padding: 0, justifyContent: 'center',
                    background: on ? 'var(--fc-primary)' : 'var(--fc-card)',
                    color: on ? '#fff' : 'var(--fc-text-tertiary)',
                  }}
                >
                  {on ? '✓' : null}
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{item.label}</div>
                  {item.subtitle ? (
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{item.subtitle}</div>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <EmptyBlock icon='search' title={t('没有匹配的模型')} />
      )}
    </BottomSheet>
  )
}

/* ─── 压缩上下文路由 ─────────────────────────────────────── */

function CompactRuleEditor({
  rule,
  index,
  clients,
  models,
  onSave,
  onDelete,
  onClose,
}: {
  rule: CompactRoute
  index: number
  clients: CompactRoutesView['clients']
  models: RouteModelOption[]
  onSave: (rule: CompactRoute) => void
  onDelete?: () => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<CompactRoute>(structuredClone(rule))
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<'client' | 'source' | 'target' | null>(null)
  const clientLabel = clients.find(client => client.id === draft.client)?.label || draft.client
  const sourceOptions = compactModelOptions(models, draft.target, draft.source)
  const targetOptions = compactModelOptions(models, draft.source, draft.target)
  const pickerOptions: PickerOption[] = picker === 'client'
    ? clients.map(client => ({ value: client.id, label: client.label }))
    : (picker === 'source' ? sourceOptions : targetOptions).map(id => ({
        value: id,
        label: compactModelLabel(models, id),
      }))
  const pickerValue = picker === 'client' ? draft.client : picker === 'source' ? draft.source : draft.target
  const confirm = () => {
    const code = compactRuleError(draft)
    if (code) {
      setError(compactErrorText(code))
      return
    }
    onSave({ ...draft, source: draft.source.trim(), target: draft.target.trim() })
  }
  return (
    <>
      <BottomSheet
        open
        title={index >= 0 ? t('编辑规则') : t('添加规则')}
        onClose={onClose}
        footer={
          <div style={{ display: 'flex', gap: 8, width: '100%' }}>
            {onDelete ? (
              <button type='button' className='fc-btn is-danger' style={{ flex: 0.9 }} onClick={onDelete}>
                {t('删除规则')}
              </button>
            ) : null}
            <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>{t('取消')}</button>
            <button type='button' className='fc-btn is-primary' style={{ flex: 1.3 }} onClick={confirm}>
              {t('保存规则')}
            </button>
          </div>
        }
      >
        <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
          {t('命中这条规则的压缩请求会改用「压缩模型」重发一次；改写之后按新模型自己的路由挑账号。')}
        </div>
        {error ? (
          <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }} role='alert'>
            {error}
          </div>
        ) : null}
        <RuleSwitchRow enabled={draft.enabled} onChange={enabled => setDraft(current => ({ ...current, enabled }))} />
        <CommonCard>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>{t('触发客户端')}</div>
              <PickerTrigger valueLabel={clientLabel || t('请选择')} onClick={() => setPicker('client')} ariaLabel={t('触发客户端')} />
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>{t('原模型')}</div>
              <PickerTrigger valueLabel={draft.source ? compactModelLabel(models, draft.source) : ''} placeholder={t('请选择模型')} onClick={() => setPicker('source')} ariaLabel={t('原模型')} />
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>{t('压缩模型')}</div>
              <PickerTrigger valueLabel={draft.target ? compactModelLabel(models, draft.target) : ''} placeholder={t('请选择模型')} onClick={() => setPicker('target')} ariaLabel={t('压缩模型')} />
            </div>
          </div>
        </CommonCard>
      </BottomSheet>
      <PickerSheet
        open={picker !== null}
        title={picker === 'client' ? t('选择触发客户端') : picker === 'source' ? t('选择原模型') : t('选择压缩模型')}
        options={pickerOptions}
        value={pickerValue}
        searchable
        onSelect={value => {
          if (picker === 'client') setDraft(current => ({ ...current, client: value }))
          else if (picker === 'source') setDraft(current => ({ ...current, source: value }))
          else setDraft(current => ({ ...current, target: value }))
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
    </>
  )
}

export function RoutingCompactSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [view, setView] = useState<CompactRoutesView | null>(null)
  const [draft, setDraft] = useState<CompactConfig | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{ index: number; rule: CompactRoute; nonce: number } | null>(null)

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setError('')
    try {
      const res = await fetchCompactRoutes(signal)
      setView(res)
      setDraft(structuredClone(res.config))
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : t('读取压缩上下文路由失败'))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const ac = new AbortController()
    setEditing(null)
    void load(ac.signal)
    return () => ac.abort()
  }, [open, load])

  const dirty = Boolean(view && draft && isDirtyJson(draft, view.config))
  const clients = view?.clients || []
  const models = view?.models || []
  const maxRules = view?.maxRules || 0

  const save = async () => {
    if (!view || !draft || saving) return
    const code = validateCompactConfig(draft, maxRules || 200)
    if (code) {
      const message = compactErrorText(code)
      setError(message)
      store.toast(message, 'danger')
      return
    }
    setSaving(true)
    setError('')
    try {
      const res = await saveCompactRoutes(draft, view.revision)
      setView(res)
      setDraft(structuredClone(res.config))
      store.toast(t('压缩上下文路由已保存'), 'success')
    } catch (err) {
      const message = err instanceof Error ? err.message : t('保存失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setSaving(false)
    }
  }

  const removeRule = (index: number) => {
    setDraft(current => current
      ? { ...current, rules: current.rules.filter((_, at) => at !== index) }
      : current)
    setEditing(null)
  }

  return (
    <>
      <BottomSheet
        open={open}
        title={t('压缩上下文路由')}
        onClose={onClose}
        actions={
          <button type='button' className='fc-btn is-sm is-pill' disabled={loading || saving} onClick={() => void load()}>
            {t('重新读取')}
          </button>
        }
        fixedHeader={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('启用压缩上下文路由')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                {draft?.enabled ? t('已启用') : t('已关闭')}
              </div>
            </div>
            <CommonSwitch
              checked={Boolean(draft?.enabled)}
              disabled={!draft || loading || saving}
              onChange={next => setDraft(current => (current ? { ...current, enabled: next } : current))}
            />
          </div>
        }
        footer={
          <PanelFooter
            loading={loading}
            busy={saving}
            dirty={dirty}
            onReload={() => void load()}
            onDiscard={() => view && setDraft(structuredClone(view.config))}
            onSave={() => void save()}
          />
        }
      >
        {loading && !view ? (
          <EmptyBlock icon='clock' title={t('正在加载…')} />
        ) : !view || !draft ? (
          <EmptyBlock icon='alert' title={t('读取压缩上下文路由失败')} description={error} />
        ) : (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
              {t('规则全局生效，不受原路由池限制；指定模型按自己的路由选账号，网关 Key 权限仍然生效。')}
            </div>
            {error ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }} role='alert'>
                {error}
              </div>
            ) : null}
            <SectionHeader
              title={t('规则（{n} 条）', { n: draft.rules.length })}
              trailing={
                <SmallButton
                  disabled={maxRules > 0 && draft.rules.length >= maxRules}
                  onClick={() => setEditing({ index: -1, rule: newCompactRule(clients), nonce: Date.now() })}
                >
                  {t('添加规则')}
                </SmallButton>
              }
            />
            {draft.rules.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {draft.rules.map((rule, index) => (
                  <div
                    key={`${rule.client}-${rule.source}-${index}`}
                    className='fc-inner-block'
                    role='button'
                    tabIndex={0}
                    onClick={() => setEditing({ index, rule: structuredClone(rule), nonce: Date.now() })}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', opacity: rule.enabled ? 1 : 0.65 }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className='fc-mono' style={{ fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all' }}>
                        {rule.source} → {rule.target}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                        {clients.find(client => client.id === rule.client)?.label || rule.client} · {rule.enabled ? t('已启用') : t('已停用')}
                      </div>
                    </div>
                    <TonalChip tone={rule.enabled ? 'success' : 'neutral'}>{rule.enabled ? t('启用') : t('停用')}</TonalChip>
                  </div>
                ))}
              </div>
            ) : (
              <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                {t('还没有压缩上下文路由规则')}
              </div>
            )}
            {maxRules > 0 && draft.rules.length >= maxRules ? (
              <div style={{ fontSize: 12, color: 'var(--fc-warning)' }}>{t('规则最多 {n} 条。', { n: maxRules })}</div>
            ) : null}
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {dirty ? t('有未保存的修改') : t('已保存')}
            </div>
          </>
        )}
      </BottomSheet>
      {editing ? (
        <CompactRuleEditor
          key={`${editing.index}-${editing.nonce}`}
          rule={editing.rule}
          index={editing.index}
          clients={clients}
          models={models}
          onSave={rule => {
            setDraft(current => {
              if (!current) return current
              const rules = editing.index < 0
                ? [...current.rules, rule]
                : current.rules.map((item, at) => (at === editing.index ? rule : item))
              return { ...current, rules }
            })
            setEditing(null)
          }}
          onDelete={editing.index >= 0 ? () => removeRule(editing.index) : undefined}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  )
}

/* ─── 标题生成路由 ───────────────────────────────────────── */

const FALLBACK_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'original', label: '失败后退回原模型' },
  { value: 'error', label: '失败后明确报错' },
]

function TitleRuleEditor({
  rule,
  index,
  clients,
  models,
  configEnabled,
  onSave,
  onDelete,
  onClose,
}: {
  rule: TitleRule
  index: number
  clients: TitleRoutesView['clients']
  models: RouteModelOption[]
  configEnabled: boolean
  onSave: (rule: TitleRule) => void
  onDelete?: () => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<TitleRule>(structuredClone(rule))
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<'model' | 'fallback' | null>(null)
  const modelIds = titleModelIds(models)
  const modelOptions: PickerOption[] = modelIds.map(id => ({
    value: id,
    label: compactModelLabel(models, id),
  }))
  const fallbackLabel = (value: string) =>
    t(FALLBACK_OPTIONS.find(option => option.value === value)?.label || value)
  const confirm = () => {
    const code = validateTitleConfig(
      { enabled: configEnabled, rules: [{ ...draft, model: draft.model.trim() }] },
      clients.map(client => client.id),
    )
    if (code) {
      setError(titleErrorText(code))
      return
    }
    onSave({ ...draft, model: draft.model.trim() })
  }
  return (
    <>
      <BottomSheet
        open
        title={index >= 0 ? t('编辑规则') : t('添加规则')}
        onClose={onClose}
        footer={
          <div style={{ display: 'flex', gap: 8, width: '100%' }}>
            {onDelete ? (
              <button type='button' className='fc-btn is-danger' style={{ flex: 0.9 }} onClick={onDelete}>
                {t('删除规则')}
              </button>
            ) : null}
            <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>{t('取消')}</button>
            <button type='button' className='fc-btn is-primary' style={{ flex: 1.3 }} onClick={confirm}>
              {t('保存规则')}
            </button>
          </div>
        }
      >
        <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
          {t('按列表顺序匹配，第一条命中的规则会把标题请求改写到指定模型。')}
        </div>
        {error ? (
          <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }} role='alert'>
            {error}
          </div>
        ) : null}
        <RuleSwitchRow enabled={draft.enabled} onChange={enabled => setDraft(current => ({ ...current, enabled }))} />
        <CommonCard>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 6 }}>{t('触发客户端')}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {clients.map(client => {
                  const on = draft.clients.includes(client.id)
                  return (
                    <button
                      key={client.id}
                      type='button'
                      className={`fc-btn is-sm is-pill ${on ? 'is-primary' : 'is-tonal'}`}
                      onClick={() => setDraft(current => toggleTitleClient(current, client.id))}
                    >
                      {client.label}{client.supported === false ? t('（不支持）') : ''}
                    </button>
                  )
                })}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>{t('标题模型')}</div>
              <PickerTrigger
                valueLabel={draft.model ? compactModelLabel(models, draft.model) : ''}
                placeholder={t('请选择模型')}
                onClick={() => setPicker('model')}
                ariaLabel={t('标题模型')}
              />
            </div>
            <div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>{t('失败策略')}</div>
              <PickerTrigger
                valueLabel={fallbackLabel(draft.fallback)}
                onClick={() => setPicker('fallback')}
                ariaLabel={t('失败策略')}
              />
            </div>
          </div>
        </CommonCard>
      </BottomSheet>
      <PickerSheet
        open={picker === 'model'}
        title={t('选择标题模型')}
        options={modelOptions}
        value={draft.model}
        searchable
        onSelect={value => setDraft(current => ({ ...current, model: value }))}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'fallback'}
        title={t('选择失败策略')}
        options={FALLBACK_OPTIONS.map(option => ({ ...option, label: t(option.label) }))}
        value={draft.fallback}
        onSelect={value => setDraft(current => ({ ...current, fallback: value === 'error' ? 'error' : 'original' }))}
        onClose={() => setPicker(null)}
      />
    </>
  )
}

export function RoutingTitleSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [view, setView] = useState<TitleRoutesView | null>(null)
  const [draft, setDraft] = useState<TitleConfig | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<{ index: number; rule: TitleRule; nonce: number } | null>(null)

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setError('')
    try {
      const res = await fetchTitleRoutes(signal)
      setView(res)
      setDraft(structuredClone(res.config))
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : t('读取标题生成路由失败'))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const ac = new AbortController()
    setEditing(null)
    void load(ac.signal)
    return () => ac.abort()
  }, [open, load])

  const dirty = Boolean(view && draft && isDirtyJson(draft, view.config))
  const clients = view?.clients || []
  const models = view?.models || []

  const save = async () => {
    if (!view || !draft || saving) return
    const code = validateTitleConfig(draft, clients.map(client => client.id))
    if (code) {
      const message = titleErrorText(code)
      setError(message)
      store.toast(message, 'danger')
      return
    }
    setSaving(true)
    setError('')
    try {
      const res = await saveTitleRoutes(draft, view.revision)
      setView(res)
      setDraft(structuredClone(res.config))
      store.toast(t('标题生成路由已保存'), 'success')
    } catch (err) {
      const message = err instanceof Error ? err.message : t('保存失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setSaving(false)
    }
  }

  const removeRule = (index: number) => {
    setDraft(current => current ? { ...current, rules: current.rules.filter((_, at) => at !== index) } : current)
    setEditing(null)
  }

  return (
    <>
      <BottomSheet
        open={open}
        title={t('标题生成路由')}
        onClose={onClose}
        actions={
          <button type='button' className='fc-btn is-sm is-pill' disabled={loading || saving} onClick={() => void load()}>
            {t('重新读取')}
          </button>
        }
        fixedHeader={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('启用标题生成路由')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                {draft?.enabled ? t('已启用') : t('已关闭')}
              </div>
            </div>
            <CommonSwitch
              checked={Boolean(draft?.enabled)}
              disabled={!draft || loading || saving}
              onChange={next => setDraft(current => (current ? { ...current, enabled: next } : current))}
            />
          </div>
        }
        footer={
          <PanelFooter
            loading={loading}
            busy={saving}
            dirty={dirty}
            onReload={() => void load()}
            onDiscard={() => view && setDraft(structuredClone(view.config))}
            onSave={() => void save()}
          />
        }
      >
        {loading && !view ? (
          <EmptyBlock icon='clock' title={t('正在加载…')} />
        ) : !view || !draft ? (
          <EmptyBlock icon='alert' title={t('读取标题生成路由失败')} description={error} />
        ) : (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
              {t('规则全局生效，不受原路由池限制；指定模型按自己的路由选账号，网关 Key 权限仍然生效。')}
            </div>
            {error ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }} role='alert'>
                {error}
              </div>
            ) : null}
            <SectionHeader
              title={t('规则（{n} 条）', { n: draft.rules.length })}
              trailing={
                <SmallButton
                  disabled={draft.rules.length >= 32}
                  onClick={() => setEditing({ index: -1, rule: newTitleRule(), nonce: Date.now() })}
                >
                  {t('添加规则')}
                </SmallButton>
              }
            />
            {draft.rules.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {draft.rules.map((rule, index) => (
                  <div
                    key={`${rule.model}-${index}`}
                    className='fc-inner-block'
                    role='button'
                    tabIndex={0}
                    onClick={() => setEditing({ index, rule: structuredClone(rule), nonce: Date.now() })}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', opacity: rule.enabled ? 1 : 0.65 }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className='fc-mono' style={{ fontSize: 12.5, fontWeight: 600, wordBreak: 'break-all' }}>
                        {rule.model || t('未选择标题模型')}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                        {rule.clients.length
                          ? rule.clients.map(id => titleClientLabel(clients, id)).join('、')
                          : t('未选择客户端')}
                        {' · '}
                        {t(FALLBACK_OPTIONS.find(option => option.value === rule.fallback)?.label || rule.fallback)}
                      </div>
                    </div>
                    <TonalChip tone={rule.enabled ? 'success' : 'neutral'}>{rule.enabled ? t('启用') : t('停用')}</TonalChip>
                  </div>
                ))}
              </div>
            ) : (
              <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                {t('还没有标题生成路由规则')}
              </div>
            )}
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {dirty ? t('有未保存的修改') : t('已保存')}
            </div>
          </>
        )}
      </BottomSheet>
      {editing ? (
        <TitleRuleEditor
          key={`${editing.index}-${editing.nonce}`}
          rule={editing.rule}
          index={editing.index}
          clients={clients}
          models={models}
          configEnabled={Boolean(draft?.enabled)}
          onSave={rule => {
            setDraft(current => {
              if (!current) return current
              const rules = editing.index < 0
                ? [...current.rules, rule]
                : current.rules.map((item, at) => (at === editing.index ? rule : item))
              return { ...current, rules }
            })
            setEditing(null)
          }}
          onDelete={editing.index >= 0 ? () => removeRule(editing.index) : undefined}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  )
}

/* ─── 图片兼容 ────────────────────────────────────────────── */

const VISION_SOURCE_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'shared', label: '沿用工具服务的视觉模型' },
  { value: 'custom', label: '指定视觉模型' },
]

const VISION_FALLBACK_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'stop', label: '不切换备选' },
  { value: 'designated', label: '尝试指定备选模型' },
]

const VISION_UNKNOWN_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'try_original', label: '直接尝试原模型' },
  { value: 'compat', label: '按兼容设置处理' },
]

export function RoutingVisionSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [view, setView] = useState<VisionView | null>(null)
  const [draft, setDraft] = useState<VisionConfig | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<'source' | 'fallback' | 'unknown' | 'assist-target' | null>(null)
  const [modelPicker, setModelPicker] = useState<'assist' | 'reroute' | 'targets' | null>(null)

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setError('')
    try {
      const res = await fetchVisionCompatibility(signal)
      setView(res)
      setDraft(structuredClone(res.config))
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : t('读取图片兼容配置失败'))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const ac = new AbortController()
    setPicker(null)
    setModelPicker(null)
    void load(ac.signal)
    return () => ac.abort()
  }, [open, load])

  const dirty = Boolean(view && draft && isDirtyJson(draft, view.config))
  const models = view?.models || []
  const modelRefOptions = useMemo(() => {
    const seen = new Set<string>()
    const options: Array<{ key: string; label: string; subtitle?: string }> = []
    for (const item of models) {
      if (!item.provider || !item.model) continue
      const ref = { provider: item.provider, model: item.model }
      const key = visionModelRefKey(ref)
      if (seen.has(key)) continue
      seen.add(key)
      options.push({
        key,
        label: `${item.providerLabel || item.provider} · ${item.model}`,
        subtitle: item.name && item.name !== item.model ? item.name : undefined,
      })
    }
    return options
  }, [models])
  const targetOptions = useMemo(
    () => visionTargetCandidates(models).map(item => ({
      key: visionTargetKey({ provider: item.provider, model: item.model, reasoning: '' }),
      label: `${item.providerLabel || item.provider} · ${item.model}`,
      subtitle: item.name && item.name !== item.model ? item.name : undefined,
    })),
    [models],
  )

  const assistRuleCount = (view?.config.rules || []).filter(rule => rule.mode === 'assist').length
  const rerouteRuleCount = (view?.config.rules || []).filter(rule => rule.mode === 'reroute').length

  const save = async () => {
    if (!view || !draft || saving) return
    const code = validateVisionConfig(draft, {
      sharedTarget: view.sharedTarget,
      maxTargets: view.maxTargets || 8,
      maxModels: view.maxModels || 2000,
    })
    if (code) {
      const message = visionErrorText(code)
      setError(message)
      store.toast(message, 'danger')
      return
    }
    setSaving(true)
    setError('')
    try {
      const res = await saveVisionCompatibility(buildVisionSaveConfig(draft), view.revision)
      setView(res)
      setDraft(structuredClone(res.config))
      store.toast(t('图片兼容设置已保存'), 'success')
    } catch (err) {
      const message = err instanceof Error ? err.message : t('保存失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setSaving(false)
    }
  }

  const mutate = (fn: (current: VisionConfig) => VisionConfig) => {
    setDraft(current => (current ? fn(structuredClone(current)) : current))
  }

  const fallbackLabel = (value: string) =>
    t(VISION_FALLBACK_OPTIONS.find(option => option.value === value)?.label || value)
  const sourceLabel = (value: string) =>
    t(VISION_SOURCE_OPTIONS.find(option => option.value === value)?.label || value)
  const unknownLabel = (value: string) =>
    t(VISION_UNKNOWN_OPTIONS.find(option => option.value === value)?.label || value)

  const pickerOptions: PickerOption[] = picker === 'source'
    ? VISION_SOURCE_OPTIONS.map(option => ({ ...option, label: t(option.label) }))
    : picker === 'fallback'
      ? VISION_FALLBACK_OPTIONS.map(option => ({ ...option, label: t(option.label) }))
      : picker === 'unknown'
        ? VISION_UNKNOWN_OPTIONS.map(option => ({ ...option, label: t(option.label) }))
        : targetOptions.map(option => ({ value: option.key, label: option.label, subtitle: option.subtitle }))

  const pickerValue = !draft || picker === 'source'
    ? draft?.assist.source || 'shared'
    : picker === 'fallback'
      ? draft.reroute.fallback
      : picker === 'unknown'
        ? draft.unknownCapability
        : visionTargetKey(draft.assist.target)

  return (
    <>
      <BottomSheet
        open={open}
        title={t('图片兼容')}
        onClose={onClose}
        actions={
          <button type='button' className='fc-btn is-sm is-pill' disabled={loading || saving} onClick={() => void load()}>
            {t('重新读取')}
          </button>
        }
        fixedHeader={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('启用图片兼容')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                {draft?.enabled ? t('已启用') : t('已关闭')}
              </div>
            </div>
            <CommonSwitch
              checked={Boolean(draft?.enabled)}
              disabled={!draft || loading || saving}
              onChange={next => mutate(current => ({ ...current, enabled: next }))}
            />
          </div>
        }
        footer={
          <PanelFooter
            loading={loading}
            busy={saving}
            dirty={dirty}
            onReload={() => void load()}
            onDiscard={() => view && setDraft(structuredClone(view.config))}
            onSave={() => void save()}
          />
        }
      >
        {loading && !view ? (
          <EmptyBlock icon='clock' title={t('正在加载…')} />
        ) : !view || !draft ? (
          <EmptyBlock icon='alert' title={t('读取图片兼容配置失败')} description={error} />
        ) : (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
              {t('为不支持图片的模型配置辅助识图或整体接管；规则全局生效，网关 Key 权限仍然生效。')}
            </div>
            {error ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }} role='alert'>
                {error}
              </div>
            ) : null}
            {assistRuleCount > 1 || rerouteRuleCount > 1 ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-warning)', fontSize: 12.5, fontWeight: 600 }}>
                {t('检测到该方式存在多条规则，手机端仅支持两块汇总编辑；保存可能被服务端拒绝，请到桌面端修改。')}
              </div>
            ) : null}

            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>
                    {t('图片能力未知时')}
                  </div>
                  <PickerTrigger
                    valueLabel={unknownLabel(draft.unknownCapability)}
                    onClick={() => setPicker('unknown')}
                    ariaLabel={t('图片能力未知时')}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>
                    {t('最长等待（秒）')}
                  </div>
                  <input
                    className='fc-input fc-mono'
                    type='number'
                    min={5}
                    max={120}
                    value={String(draft.timeoutSeconds ?? '')}
                    onChange={e => mutate(current => ({ ...current, timeoutSeconds: Number(e.target.value) }))}
                  />
                </div>
              </div>
            </CommonCard>

            <SectionHeader title={t('辅助识图')} />
            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                  {t('名单里的模型看不了图片时，先用视觉模型读图再回答；名单为空时不参与。')}
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <div style={{ flex: 1, fontSize: 12.5, fontWeight: 600 }}>
                      {t('适用模型（{n}）', { n: draft.assist.models.length })}
                    </div>
                    <SmallButton onClick={() => setModelPicker('assist')}>{t('选择模型')}</SmallButton>
                  </div>
                  {draft.assist.models.length ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {draft.assist.models.map(ref => (
                        <div key={visionModelRefKey(ref)} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {visionModelLabel(models, ref)}
                          </span>
                          <SmallButton
                            danger
                            onClick={() => mutate(current => ({
                              ...current,
                              assist: { ...current.assist, models: current.assist.models.filter(item => visionModelRefKey(item) !== visionModelRefKey(ref)) },
                            }))}
                          >
                            {t('移除')}
                          </SmallButton>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('未选择模型，本方式不参与')}</div>
                  )}
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>{t('视觉模型来源')}</div>
                  <PickerTrigger
                    valueLabel={sourceLabel(draft.assist.source)}
                    onClick={() => setPicker('source')}
                    ariaLabel={t('视觉模型来源')}
                  />
                </div>
                {draft.assist.source === 'shared' ? (
                  <div className='fc-inner-block' style={{ fontSize: 12, color: view.sharedTarget ? 'var(--fc-text-secondary)' : 'var(--fc-warning)' }}>
                    {view.sharedTarget
                      ? t('当前共享视觉模型：{model}', { model: visionModelLabel(models, view.sharedTarget) })
                      : t('尚未在工具服务中配置视觉分析模型，沿用共享模型前请先配置。')}
                  </div>
                ) : (
                  <div>
                    <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>{t('指定视觉模型')}</div>
                    <PickerTrigger
                      valueLabel={draft.assist.target ? visionModelLabel(models, draft.assist.target) : ''}
                      placeholder={t('请选择模型')}
                      onClick={() => setPicker('assist-target')}
                      ariaLabel={t('指定视觉模型')}
                    />
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1, fontSize: 12.5 }}>{t('复用相同图片的识图结果')}</span>
                  <CommonSwitch
                    checked={Boolean(draft.assist.reuseResults)}
                    onChange={next => mutate(current => ({ ...current, assist: { ...current.assist, reuseResults: next } }))}
                  />
                </div>
              </div>
            </CommonCard>

            <SectionHeader title={t('整体接管')} />
            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                  {t('名单里的模型收到图片请求时，整次请求改交视觉模型回答；名单为空时不参与。')}
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <div style={{ flex: 1, fontSize: 12.5, fontWeight: 600 }}>
                      {t('适用模型（{n}）', { n: draft.reroute.models.length })}
                    </div>
                    <SmallButton onClick={() => setModelPicker('reroute')}>{t('选择模型')}</SmallButton>
                  </div>
                  {draft.reroute.models.length ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {draft.reroute.models.map(ref => (
                        <div key={visionModelRefKey(ref)} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {visionModelLabel(models, ref)}
                          </span>
                          <SmallButton
                            danger
                            onClick={() => mutate(current => ({
                              ...current,
                              reroute: { ...current.reroute, models: current.reroute.models.filter(item => visionModelRefKey(item) !== visionModelRefKey(ref)) },
                            }))}
                          >
                            {t('移除')}
                          </SmallButton>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('未选择模型，本方式不参与')}</div>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1, fontSize: 12.5 }}>{t('优先使用当前路由范围内的视觉模型')}</span>
                  <CommonSwitch
                    checked={Boolean(draft.reroute.preferCurrentRoute)}
                    onChange={next => mutate(current => ({ ...current, reroute: { ...current.reroute, preferCurrentRoute: next } }))}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>{t('当前路由没有可用视觉模型时')}</div>
                  <PickerTrigger
                    valueLabel={fallbackLabel(draft.reroute.fallback)}
                    onClick={() => setPicker('fallback')}
                    ariaLabel={t('失败策略')}
                  />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <div style={{ flex: 1, fontSize: 12.5, fontWeight: 600 }}>
                      {t('指定接管模型（{n} / {max}）', { n: draft.reroute.targets.length, max: view.maxTargets || 8 })}
                    </div>
                    <SmallButton
                      disabled={draft.reroute.targets.length >= (view.maxTargets || 8)}
                      onClick={() => setModelPicker('targets')}
                    >
                      {t('添加视觉模型')}
                    </SmallButton>
                  </div>
                  {draft.reroute.targets.length ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {draft.reroute.targets.map((target, index) => (
                        <div key={`${visionTargetKey(target)}-${index}`} className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                            {index === 0 ? t('首选：{model}', { model: visionModelLabel(models, target) }) : t('备选 {n}：{model}', { n: index, model: visionModelLabel(models, target) })}
                          </div>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <SmallButton
                              disabled={index === 0}
                              onClick={() => mutate(current => ({ ...current, reroute: { ...current.reroute, targets: moveVisionTarget(current.reroute.targets, index, -1) } }))}
                            >
                              {t('上移')}
                            </SmallButton>
                            <SmallButton
                              disabled={index === draft.reroute.targets.length - 1}
                              onClick={() => mutate(current => ({ ...current, reroute: { ...current.reroute, targets: moveVisionTarget(current.reroute.targets, index, 1) } }))}
                            >
                              {t('下移')}
                            </SmallButton>
                            <SmallButton
                              danger
                              onClick={() => mutate(current => ({ ...current, reroute: { ...current.reroute, targets: removeVisionTarget(current.reroute.targets, index) } }))}
                            >
                              {t('移除')}
                            </SmallButton>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('还没有指定视觉模型')}</div>
                  )}
                </div>
              </div>
            </CommonCard>

            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {dirty ? t('有未保存的修改') : t('已保存')}
            </div>
          </>
        )}
      </BottomSheet>

      <PickerSheet
        open={picker !== null}
        title={
          picker === 'source'
            ? t('选择视觉模型来源')
            : picker === 'fallback'
              ? t('选择失败策略')
              : picker === 'unknown'
                ? t('图片能力未知时')
                : t('选择视觉模型')
        }
        options={pickerOptions}
        value={pickerValue}
        searchable={picker === 'assist-target'}
        onSelect={value => {
          if (picker === 'source') {
            mutate(current => ({ ...current, assist: { ...current.assist, source: value === 'custom' ? 'custom' : 'shared' } }))
          } else if (picker === 'fallback') {
            mutate(current => ({ ...current, reroute: { ...current.reroute, fallback: value === 'designated' ? 'designated' : 'stop' } }))
          } else if (picker === 'unknown') {
            mutate(current => ({ ...current, unknownCapability: value === 'compat' ? 'compat' : 'try_original' }))
          } else if (picker === 'assist-target') {
            const target = parseVisionTargetKeyToTarget(value)
            mutate(current => ({ ...current, assist: { ...current.assist, target: target || null } }))
          }
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />

      {draft ? (
        <MultiModelPicker
          open={modelPicker !== null}
          title={
            modelPicker === 'assist'
              ? t('选择适用模型（辅助识图）')
              : modelPicker === 'reroute'
                ? t('选择适用模型（整体接管）')
                : t('选择视觉模型')
          }
          options={modelPicker === 'targets' ? targetOptions : modelRefOptions}
          selectedKeys={
            modelPicker === 'assist'
              ? draft.assist.models.map(visionModelRefKey)
              : modelPicker === 'reroute'
                ? draft.reroute.models.map(visionModelRefKey)
                : draft.reroute.targets.map(visionTargetKey)
          }
          onApply={keys => {
            if (modelPicker === 'assist') {
              const refs = keys.map(parseVisionTargetKey).filter((ref): ref is VisionModelRef => Boolean(ref))
              mutate(current => ({ ...current, assist: { ...current.assist, models: normalizeVisionModelRefs(refs) } }))
            } else if (modelPicker === 'reroute') {
              const refs = keys.map(parseVisionTargetKey).filter((ref): ref is VisionModelRef => Boolean(ref))
              mutate(current => ({ ...current, reroute: { ...current.reroute, models: normalizeVisionModelRefs(refs) } }))
            } else if (modelPicker === 'targets') {
              const existing = new Map(draft.reroute.targets.map(target => [visionTargetKey(target), target]))
              let targets: VisionTarget[] = []
              for (const key of keys) {
                const target = existing.get(key) || parseVisionTargetKeyToTarget(key)
                if (target) targets = addVisionTarget(targets, target)
              }
              mutate(current => ({ ...current, reroute: { ...current.reroute, targets } }))
            }
            setModelPicker(null)
          }}
          onClose={() => setModelPicker(null)}
        />
      ) : null}
    </>
  )
}
