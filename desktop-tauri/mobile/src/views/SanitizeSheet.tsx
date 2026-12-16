import { useEffect, useRef, useState } from 'react'
import { sanitizeApi } from '../core/api-privacy-sanitize'
import { t } from '../core/i18n'
import {
  INITIAL_SANITIZE,
  SANITIZE_ROLES,
  computeSanitizeSavePatch,
  initialSanitizeDraft,
  isDefaultRulesLabel,
  moveSanitizeRule,
  newSanitizeRule,
  sanitizeDraftError,
  sanitizePatchEmpty,
  sanitizeProvidersDefault,
  sanitizeRuleForApply,
  sanitizeStateFrom,
  toggleSanitizeRole,
  validateSanitizeRule,
  visibleRuleText,
  type SanitizeDraft,
  type SanitizeRole,
  type SanitizeRule,
  type SanitizeState,
} from '../core/sanitize-rules'
import { pushBackHandler, store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  ListGroup,
  ListItem,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger } from '../ui/pickers'
import { toggleProvider } from '../core/privacy-rules'
import { ApiError } from '../core/client'
import { AdminLockCard } from '../ui/admin-lock'
import { useConfirm } from '../ui/confirm-dialog'
import { useCanWrite } from '../ui/useCanWrite'

function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

function FieldLabel({ children }: { children: string }) {
  return <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{children}</span>
}

const SANITIZE_TIP = '关键词替换会在转发前按词表顺序改写或删除请求中的指定文本与表头，包括对话内容、思考内容和工具调用参数。默认词表包含常见客户端特征句与计费表头的精确替换、正则删除规则，可以新增、编辑、删除、启停和调整顺序；替换内容留空表示删除匹配内容。默认仅应用 WorkBuddy 国内版与国际版，也可切换为全部提供商或指定多家。改动只作用于发给上游的副本，响应内容不变。编辑后点击「保存设置」，下一次请求生效；清空词表表示不做任何改写，恢复默认只重置词表。'
const SANITIZE_NOTE = '默认开启并仅应用 WorkBuddy 国内版与国际版。编辑词表或应用范围后点击「保存设置」，下一次请求立即生效，不用重启。命中明细仍记进请求日志的「替换」标签。'

/**
 * 手机端「设置 → 安全 → 关键词替换」完整编辑器。
 *
 * 服务端契约与桌面 `SanitizePanel` 一致：
 *   · GET /api/sanitize 取当前词表、内置默认词表、提供商选项与上限；
 *   · PUT /api/sanitize 局部更新：开关 / 规则数组 / 应用提供商，null 恢复默认。
 *
 * 版式：一级 BottomSheet 管开关、应用范围与词表列表；规则编辑叠二级 BottomSheet；
 * 所有改动先进入本地草稿，点「保存设置」才落盘生效，写操作前二次确认。
 */
export function SanitizeSheet({ onClose }: { onClose: () => void }) {
  const [server, setServer] = useState<SanitizeState | null>(null)
  const [draft, setDraft] = useState<SanitizeDraft | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [denied, setDenied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [editor, setEditor] = useState<{ rule: SanitizeRule; isNew: boolean } | null>(null)
  const canWrite = useCanWrite()
  const { confirm, dialog: confirmDialog } = useConfirm()

  const alive = useRef(true)
  const seq = useRef(0)
  const busyRef = useRef(false)
  const editorRef = useRef<{ rule: SanitizeRule; isNew: boolean } | null>(null)
  busyRef.current = busy
  editorRef.current = editor

  useEffect(() => {
    alive.current = true
    const token = ++seq.current
    ;(async () => {
      setLoading(true)
      try {
        const raw = await sanitizeApi.load()
        if (!alive.current || token !== seq.current) return
        setDenied(false)
        const next = sanitizeStateFrom(raw, INITIAL_SANITIZE)
        setServer(next)
        if (next.status === 'ready') {
          setDraft(initialSanitizeDraft(next))
          setLoadError('')
        } else {
          setDraft(null)
          setLoadError(t('未能读取关键词替换设置，请稍后重试'))
        }
      } catch (failure) {
        if (!alive.current || token !== seq.current) return
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          setDenied(true)
          setLoadError('')
        } else {
          setLoadError(errorText(failure))
        }
      } finally {
        if (alive.current && token === seq.current) setLoading(false)
      }
    })()
    return () => {
      alive.current = false
      seq.current += 1
    }
  }, [])

  useEffect(() => {
    return pushBackHandler(() => {
      if (editorRef.current) return
      if (busyRef.current) return
      onClose()
    })
  }, [onClose])

  const ready = Boolean(server && server.status === 'ready' && draft)
  const writable = canWrite && !denied
  const disabled = !ready || busy || !writable
  const supportsVocabularyEdit = Boolean(server && server.editable)
  const patch = ready && server && draft ? computeSanitizeSavePatch(server, draft) : {}
  const dirty = ready && !sanitizePatchEmpty(patch)
  const defaultLabel = ready && server && draft ? isDefaultRulesLabel(server, draft) : false

  function updateDraft(updater: (current: SanitizeDraft) => SanitizeDraft): void {
    setError('')
    setDraft(current => (current ? updater(current) : current))
  }

  function changeRules(rules: SanitizeRule[]): void {
    updateDraft(current => ({ ...current, rules, restoreRules: false }))
  }

  async function reload(): Promise<void> {
    if (busyRef.current) return
    const token = ++seq.current
    setLoading(true)
    setBusy(true)
    try {
      const raw = await sanitizeApi.load()
      if (!alive.current || token !== seq.current) return
      setDenied(false)
      const next = sanitizeStateFrom(raw, INITIAL_SANITIZE)
      setServer(next)
      if (next.status === 'ready') {
        setDraft(initialSanitizeDraft(next))
        setLoadError('')
        setError('')
      } else {
        setLoadError(t('未能读取关键词替换设置，请稍后重试'))
      }
    } catch (failure) {
      if (alive.current && token === seq.current) {
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          setDenied(true)
          setError('')
          setLoadError('')
        } else if (ready) setError(errorText(failure))
        else setLoadError(errorText(failure))
      }
    } finally {
      if (alive.current) {
        setLoading(false)
        setBusy(false)
      }
    }
  }

  async function handleRefresh(): Promise<void> {
    if (busy) return
    if (
      dirty &&
      !(await confirm({
        title: t('放弃未保存的修改？'),
        message: t('刷新会丢弃未保存的草稿，继续？'),
        confirmLabel: t('刷新'),
        danger: true,
      }))
    ) {
      return
    }
    void reload()
  }

  function handleDiscard(): void {
    if (!server || server.status !== 'ready') return
    setDraft(initialSanitizeDraft(server))
    setError('')
  }

  async function handleSave(): Promise<void> {
    if (!server || !draft || busy || !writable) return
    if (!supportsVocabularyEdit && Object.keys(patch).length === 0) return
    const invalid = sanitizeDraftError(draft, server)
    if (invalid) {
      setError(invalid)
      return
    }
    if (sanitizePatchEmpty(patch)) return
    if (
      !(await confirm({
        title: t('保存关键词替换设置？'),
        message: t('保存后下一次请求立即生效，确定保存关键词替换设置？'),
        confirmLabel: t('保存设置'),
      }))
    ) {
      return
    }
    setBusy(true)
    setError('')
    try {
      const raw = await sanitizeApi.save(patch)
      if (!alive.current) return
      const next = sanitizeStateFrom(raw, server)
      if (next.status !== 'ready') {
        setError(t('关键词替换设置保存失败：返回数据不可用'))
        return
      }
      setServer(next)
      setDraft(initialSanitizeDraft(next))
      setEditor(null)
      store.toast(t('已保存'), 'success')
    } catch (failure) {
      if (alive.current) {
        if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
          setDenied(true)
          setError('')
        } else {
          setError(errorText(failure))
        }
      }
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  function providerLabel(id: string): string {
    return server?.options.find(option => option.id === id)?.label ?? id
  }

  async function restoreDefaultRules(): Promise<void> {
    if (!server || !draft) return
    if (
      !(await confirm({
        title: t('恢复默认词表？'),
        message: t('恢复默认词表会丢弃当前词表修改，改为内置默认词表，确定继续？'),
        confirmLabel: t('恢复默认词表'),
        danger: true,
      }))
    ) {
      return
    }
    updateDraft(current => ({
      ...current,
      rules: server.defaults.map(rule => ({ ...rule, roles: [...rule.roles] })),
      restoreRules: true,
    }))
  }

  async function restoreDefaultProviders(): Promise<void> {
    if (!server || !draft) return
    if (
      !(await confirm({
        title: t('恢复默认应用范围？'),
        message: t('恢复默认应用范围会改为仅应用 WorkBuddy 国内版与国际版，确定继续？'),
        confirmLabel: t('恢复默认范围'),
        danger: true,
      }))
    ) {
      return
    }
    const defaults = sanitizeProvidersDefault(server)
    updateDraft(current => ({
      ...current,
      scope: 'selected',
      providers: defaults.length ? defaults : server.defaultProviders,
      restoreProviders: true,
    }))
  }

  const summary = !server || server.status !== 'ready'
    ? loading
      ? t('加载中…')
      : t('未能读取关键词替换设置，请稍后重试')
    : !server.on
      ? t('未开启，请求文本与特征表头会原样发往上游。')
      : t('已启用 {count} 条规则，应用于{scope}。', {
          count: server.rules.filter(rule => rule.enabled).length,
          scope: server.providers.length
            ? server.providers.map(id => providerLabel(id)).join(t('、'))
            : t('全部提供商'),
        })

  return (
    <BottomSheet
      open
      title={t('关键词替换')}
      onClose={() => { if (!busy) onClose() }}
      actions={
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          disabled={busy}
          onClick={() => void handleRefresh()}
        >
          {t('刷新')}
        </button>
      }
      footer={ready && writable ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {dirty ? t('有未保存的修改') : t('当前设置已保存')}
            {server && !server.on ? t('；开关关闭时词表不执行') : ''}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {dirty ? (
              <button
                type='button'
                className='fc-btn'
                style={{ flex: 1 }}
                disabled={busy}
                onClick={handleDiscard}
              >
                {t('放弃修改')}
              </button>
            ) : null}
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1 }}
              disabled={busy || !dirty}
              onClick={() => void handleSave()}
            >
              {busy ? t('保存中…') : t('保存设置')}
            </button>
          </div>
        </div>
      ) : undefined}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
        <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--fc-text-secondary)' }}>
          {t(SANITIZE_TIP)}
        </div>

        {writable ? null : <AdminLockCard onLogin={() => { onClose(); store.openAuth() }} />}

        {loadError && !ready && !denied ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{loadError}</div>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={busy}
              onClick={() => void reload()}
            >
              {t('重试')}
            </button>
          </div>
        ) : null}

        {!ready && !loadError ? (
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('加载中…')}</div>
        ) : null}

        {ready && server && draft ? (
          <>
            <CommonCard>
              <div style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
                {summary}
              </div>
            </CommonCard>

            {!server.saved ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
                {t('关键词替换设置仅本次运行生效，写入数据库失败，请检查配置目录')}
              </div>
            ) : null}

            {error ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{error}</div>
            ) : null}

            <SectionHeader title={t('总开关')} />
            <ListGroup>
              <ListItem
                icon='sliders'
                title={t('按词表替换或删除出站请求中的指定文本与表头')}
                trailing={
                  <CommonSwitch
                    checked={draft.on}
                    disabled={disabled}
                    onChange={on => updateDraft(current => ({ ...current, on }))}
                  />
                }
              />
            </ListGroup>

            {!supportsVocabularyEdit ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                {t('当前后端不支持词表编辑与提供商范围，请更新后端后重试。')}
              </div>
            ) : (
              <>
                <SectionHeader title={t('应用提供商')} />
                <SegmentedControl
                  options={[
                    { id: 'all', label: t('全部提供商') },
                    { id: 'selected', label: t('指定提供商') },
                  ]}
                  value={draft.scope}
                  onChange={value => {
                    if (value === 'all') {
                      updateDraft(current => ({ ...current, scope: 'all', providers: [], restoreProviders: false }))
                      return
                    }
                    if (!server.options.length) return
                    updateDraft(current => {
                      if (current.providers.length) return { ...current, scope: 'selected', restoreProviders: false }
                      const defaults = sanitizeProvidersDefault(server)
                      return {
                        ...current,
                        scope: 'selected',
                        providers: defaults.length ? defaults : server.options.map(option => option.id),
                        restoreProviders: false,
                      }
                    })
                  }}
                />
                {draft.scope === 'selected' ? (
                  <CommonCard>
                    <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                      {t('选择提供商（可多选）')}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 260, overflowY: 'auto' }}>
                      {server.options.map(option => (
                        <div
                          key={option.id}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 8 }}
                        >
                          <CommonSwitch
                            checked={draft.providers.includes(option.id)}
                            disabled={disabled}
                            onChange={checked => {
                              const next = toggleProvider(draft.providers, option.id, checked)
                              updateDraft(current => ({
                                ...current,
                                providers: next,
                                scope: next.length ? 'selected' : 'all',
                                restoreProviders: false,
                              }))
                            }}
                          />
                          <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>{option.label}</div>
                        </div>
                      ))}
                    </div>
                  </CommonCard>
                ) : null}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)', flex: 1, minWidth: 200 }}>
                    {t('默认仅应用 WorkBuddy 国内版与国际版。指定范围后，未选中的提供商不做关键词替换；切到「全部提供商」或清空选择则应用于全部提供商（包含之后新增的插件与自定义提供商）。')}
                  </span>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={disabled}
                    onClick={() => void restoreDefaultProviders()}
                  >
                    {t('恢复默认范围')}
                  </button>
                </div>
                {draft.restoreProviders ? (
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                    {t('保存后恢复默认应用范围：')}
                    {server.defaultProviders.map(id => providerLabel(id)).join(t('、'))}
                  </div>
                ) : null}

                <SectionHeader
                  title={t('替换词表')}
                  trailing={
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <TonalChip>{defaultLabel ? t('内置默认') : t('自定义')}</TonalChip>
                      <TonalChip>{`${draft.rules.length} / ${server.limits.maxRules}`}</TonalChip>
                    </span>
                  }
                />
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', flex: 1, minWidth: 140 }}>
                    {t('{count} 条规则，按列表顺序执行', { count: draft.rules.length })}
                  </span>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={disabled || draft.rules.length >= server.limits.maxRules}
                    onClick={() => setEditor({ isNew: true, rule: newSanitizeRule() })}
                  >
                    {t('新增规则')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    disabled={disabled}
                    onClick={() => void restoreDefaultRules()}
                  >
                    {t('恢复默认词表')}
                  </button>
                </div>

                {draft.rules.length ? (
                  <ListGroup>
                    {draft.rules.map((rule, index) => {
                      const builtin = server.defaults.some(item => item.id === rule.id)
                      return (
                        <ListItem
                          key={rule.id}
                          leading={
                            <CommonSwitch
                              checked={rule.enabled}
                              disabled={disabled}
                              onChange={enabled => changeRules(draft.rules.map(item => item.id === rule.id ? { ...item, enabled } : item))}
                            />
                          }
                          title={rule.name || t('未命名规则')}
                          subtitle={
                            <span style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                                <TonalChip>{rule.matchType === 'regex' ? t('正则表达式') : t('精确文本')}</TonalChip>
                                {builtin ? <TonalChip>{t('内置')}</TonalChip> : null}
                                {rule.repeat ? <TonalChip>{t('重复清理')}</TonalChip> : null}
                                <TonalChip>{rule.roles.length ? rule.roles.join(', ') : t('全部角色')}</TonalChip>
                              </span>
                              <span style={{
                                fontFamily: 'var(--fc-mono, monospace)',
                                fontSize: 11.5,
                                wordBreak: 'break-all',
                                whiteSpace: 'pre-wrap',
                              }}>
                                {visibleRuleText(rule.pattern)}
                              </span>
                              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
                                {rule.replacement
                                  ? `${t('替换为：')}${visibleRuleText(rule.replacement)}`
                                  : t('删除匹配内容')}
                              </span>
                            </span>
                          }
                          trailing={
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                              <button
                                type='button'
                                className='fc-tonal-icon-btn'
                                style={{ width: 30, minWidth: 30, padding: 0 }}
                                disabled={disabled || index === 0}
                                aria-label={t('上移规则')}
                                onClick={() => changeRules(moveSanitizeRule(draft.rules, index, -1))}
                              >
                                <GlyphIcon name='arrow-up' size={14} />
                              </button>
                              <button
                                type='button'
                                className='fc-tonal-icon-btn'
                                style={{ width: 30, minWidth: 30, padding: 0 }}
                                disabled={disabled || index === draft.rules.length - 1}
                                aria-label={t('下移规则')}
                                onClick={() => changeRules(moveSanitizeRule(draft.rules, index, 1))}
                              >
                                <GlyphIcon name='arrow-down' size={14} />
                              </button>
                              <button
                                type='button'
                                className='fc-btn is-sm is-pill'
                                disabled={disabled}
                                onClick={() => setEditor({ isNew: false, rule })}
                              >
                                {t('编辑')}
                              </button>
                              <button
                                type='button'
                                className='fc-btn is-danger is-sm is-pill'
                                disabled={disabled}
                                onClick={() => {
                                  void (async () => {
                                    const ok = await confirm({
                                      title: t('删除替换规则？'),
                                      message: t('确定删除这条替换规则？'),
                                      confirmLabel: t('删除'),
                                      danger: true,
                                    })
                                    if (ok) {
                                      setEditor(null)
                                      changeRules(draft.rules.filter(item => item.id !== rule.id))
                                    }
                                  })()
                                }}
                              >
                                {t('删除')}
                              </button>
                            </span>
                          }
                        />
                      )
                    })}
                  </ListGroup>
                ) : (
                  <CommonCard>
                    <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', textAlign: 'center', padding: '10px 0' }}>
                      {t('词表为空，不会改写任何关键词。可以新增规则或恢复默认词表。')}
                    </div>
                  </CommonCard>
                )}
                <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
                  {t('规则可以增删改、启停和调整顺序；替换内容留空表示删除匹配内容。恢复默认只重置词表，不改开关和提供商范围。')}
                </div>
              </>
            )}

            <div style={{ fontSize: 11.5, lineHeight: 1.7, color: 'var(--fc-text-tertiary)' }}>
              {t(SANITIZE_NOTE)}
            </div>
          </>
        ) : null}
      </div>

      {editor && server ? (
        <SanitizeRuleEditorSheet
          rule={editor.rule}
          isNew={editor.isNew}
          limits={server.limits}
          roleScopeEditable={server.roleScopeEditable}
          onClose={() => setEditor(null)}
          onApply={rule => {
            changeRules(editor.isNew
              ? [...(draft?.rules ?? []), rule]
              : (draft?.rules ?? []).map(item => item.id === rule.id ? rule : item))
            setEditor(null)
          }}
        />
      ) : null}
      {confirmDialog}
    </BottomSheet>
  )
}

function SanitizeRuleEditorSheet({
  rule,
  isNew,
  limits,
  roleScopeEditable,
  onApply,
  onClose,
}: {
  rule: SanitizeRule
  isNew: boolean
  limits: SanitizeState['limits']
  roleScopeEditable: boolean
  onApply: (rule: SanitizeRule) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<SanitizeRule>({ ...rule, roles: [...rule.roles] })
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<'type' | null>(null)

  useEffect(() => {
    return pushBackHandler(() => {
      if (picker) {
        setPicker(null)
        return
      }
      onClose()
    })
  }, [picker, onClose])

  function update(patch: Partial<SanitizeRule>): void {
    setDraft(current => ({ ...current, ...patch }))
    setError('')
  }

  function apply(): void {
    const message = validateSanitizeRule(draft, limits)
    if (message) {
      setError(message)
      return
    }
    onApply(sanitizeRuleForApply(draft))
  }

  const types = [
    { value: 'literal' as const, label: t('精确文本') },
    { value: 'regex' as const, label: t('正则表达式') },
  ]

  return (
    <BottomSheet
      open
      title={isNew ? t('新增替换规则') : t('编辑替换规则')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>
            {t('取消')}
          </button>
          <button type='button' className='fc-btn is-primary' style={{ flex: 1 }} onClick={apply}>
            {t('确定')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 8 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{t('规则名称')}</FieldLabel>
          <input
            type='text'
            className='fc-input'
            value={draft.name}
            maxLength={limits.maxNameChars}
            aria-label={t('规则名称')}
            onChange={event => update({ name: event.currentTarget.value })}
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{t('匹配方式')}</FieldLabel>
          <PickerTrigger
            valueLabel={types.find(item => item.value === draft.matchType)?.label}
            ariaLabel={t('匹配方式')}
            onClick={() => setPicker('type')}
          />
        </div>
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CommonSwitch
              checked={draft.enabled}
              onChange={enabled => update({ enabled })}
            />
            <span style={{ fontSize: 14, fontWeight: 600 }}>{t('启用规则')}</span>
          </div>
        </CommonCard>

        {roleScopeEditable ? (
          <>
            <SegmentedControl
              options={[
                { id: 'all', label: t('全部角色') },
                { id: 'selected', label: t('指定角色') },
              ]}
              value={draft.roles.length ? 'selected' : 'all'}
              onChange={value => update({
                roles: value === 'selected'
                  ? ['system', 'developer', 'assistant']
                  : [],
              })}
            />
            {draft.roles.length ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('消息角色')}</div>
                {SANITIZE_ROLES.map((role: SanitizeRole) => (
                  <div
                    key={role}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 8 }}
                  >
                    <CommonSwitch
                      checked={draft.roles.includes(role)}
                      onChange={checked => setDraft(current => toggleSanitizeRole(current, role, checked))}
                    />
                    <span style={{ fontSize: 13 }}>{role}</span>
                  </div>
                ))}
              </CommonCard>
            ) : null}
            <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
              {t('全部角色沿用原有行为，包含思考内容和工具参数；指定角色时只改消息正文，未选角色及思考内容、工具参数保持原样。')}
            </div>
          </>
        ) : null}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{t('匹配内容')}</FieldLabel>
          <textarea
            className='fc-textarea'
            rows={4}
            spellCheck={false}
            value={draft.pattern}
            aria-label={t('匹配内容')}
            onChange={event => update({ pattern: event.currentTarget.value })}
          />
          <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
            {draft.matchType === 'literal'
              ? t('按原文精确匹配，区分大小写；不会自动去掉首尾空白。')
              : t('使用 Rust 正则语法，保存时由后端校验；不支持环视和反向引用。')}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{t('替换内容')}</FieldLabel>
          <textarea
            className='fc-textarea'
            rows={3}
            spellCheck={false}
            value={draft.replacement}
            aria-label={t('替换内容')}
            onChange={event => {
              const replacement = event.currentTarget.value
              update({ replacement, repeat: replacement ? false : draft.repeat })
            }}
          />
          <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
            {t('留空表示删除匹配内容；替换内容按原文写入，$ 不作为捕获组引用。')}
          </div>
        </div>

        {draft.matchType === 'regex' && !draft.replacement ? (
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <CommonSwitch
                checked={draft.repeat}
                onChange={repeat => update({ repeat })}
              />
              <span style={{ fontSize: 13 }}>{t('重复清理直到不再变化（仅正则删除）')}</span>
            </div>
          </CommonCard>
        ) : null}

        {/\u200b/.test(draft.pattern) ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('匹配原文含零宽空格，词表预览用 \\u{200b} 标出；编辑时保留该字符。')}
          </div>
        ) : null}

        {error ? <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{error}</div> : null}
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
          {t('确定后加入当前草稿，点击「保存设置」才会生效。')}
        </div>
      </div>

      <PickerSheet
        open={picker === 'type'}
        title={t('匹配方式')}
        value={draft.matchType}
        options={types.map(item => ({ value: item.value, label: item.label }))}
        onSelect={value => {
          update({ matchType: value, repeat: false })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
    </BottomSheet>
  )
}
