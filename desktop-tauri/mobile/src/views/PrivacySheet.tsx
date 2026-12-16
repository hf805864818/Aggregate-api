import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../core/client'
import { privacyApi } from '../core/api-privacy-sanitize'
import { t } from '../core/i18n'
import {
  INITIAL_PRIVACY,
  PRIVACY_ACTION_OPTIONS,
  PRIVACY_ACTION_SHORT_LABELS,
  PRIVACY_NOTES,
  PRIVACY_SECRET_KINDS,
  PRIVACY_TIPS,
  newPrivacyRule,
  parsePrivacyPreview,
  privacyActionLabel,
  privacyKindLabel,
  privacyPatchFrom,
  privacyRuleForApply,
  privacyStateFrom,
  privacyTestPatchFrom,
  privacyTestTextError,
  samePrivacyDraft,
  sanitizeKindInput,
  setKindAction,
  splitTerms,
  toggleProvider,
  validatePrivacyDraft,
  validatePrivacyRule,
  type PrivacyAction,
  type PrivacyCustomRule,
  type PrivacyLimits,
  type PrivacyPreviewResult,
  type PrivacyState,
} from '../core/privacy-rules'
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
import { PickerSheet, PickerTrigger } from '../ui/pickers'
import { AdminLockCard } from '../ui/admin-lock'
import { useConfirm } from '../ui/confirm-dialog'
import { useCanWrite } from '../ui/useCanWrite'

function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure)
}

type ActionPickerState =
  | { kind: 'default' }
  | { kind: 'kind'; ruleKind: string; title: string }
  | null

function FieldLabel({ children }: { children: string }) {
  return <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{children}</span>
}

function ErrorBox({
  message,
  conflict,
  busy,
  onReloadKeepDraft,
}: {
  message: string
  conflict: boolean
  busy: boolean
  onReloadKeepDraft: () => void
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{message}</div>
      {conflict ? (
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          disabled={busy}
          onClick={onReloadKeepDraft}
        >
          {t('保留草稿并读取最新配置')}
        </button>
      ) : null}
    </div>
  )
}

/**
 * 手机端「设置 → 安全 → 隐私脱敏」完整编辑器。
 *
 * 服务端契约与桌面 `PrivacyPanel` 一致：
 *   · GET  /api/privacy 取全量状态（含 revision / options / limits / vaultEntries）
 *   · PUT  /api/privacy 带 revision 乐观锁保存，409 时保留草稿并可读取最新配置
 *   · POST /api/privacy/test 用当前草稿跑实时预览（不落盘、不写日志）
 *
 * 版式：一级 BottomSheet 展示开关/默认动作/检测范围/作用范围/规则/词表/预览；
 * 自定义规则编辑与各类下拉都在二级 BottomSheet / PickerSheet 中完成。
 */
export function PrivacySheet({ onClose }: { onClose: () => void }) {
  const [server, setServer] = useState<PrivacyState | null>(null)
  const [draft, setDraft] = useState<PrivacyState | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [denied, setDenied] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [wordsText, setWordsText] = useState('')
  const [allowText, setAllowText] = useState('')
  const [editor, setEditor] = useState<{ rule: PrivacyCustomRule; isNew: boolean } | null>(null)
  const [actionPicker, setActionPicker] = useState<ActionPickerState>(null)
  const [sample, setSample] = useState('')
  const [testing, setTesting] = useState(false)
  const [testError, setTestError] = useState('')
  const [result, setResult] = useState<PrivacyPreviewResult | null>(null)
  const canWrite = useCanWrite()
  const { confirm, dialog: confirmDialog } = useConfirm()

  const alive = useRef(true)
  const seq = useRef(0)
  const busyRef = useRef(false)
  const actionPickerRef = useRef<ActionPickerState>(null)
  const editorRef = useRef<{ rule: PrivacyCustomRule; isNew: boolean } | null>(null)
  busyRef.current = busy
  actionPickerRef.current = actionPicker
  editorRef.current = editor

  function applyDraft(next: PrivacyState): void {
    setDraft(next)
    setWordsText(next.words.join('\n'))
    setAllowText(next.allowlist.join('\n'))
  }

  useEffect(() => {
    alive.current = true
    let token = ++seq.current
    ;(async () => {
      setLoading(true)
      try {
        const raw = await privacyApi.load()
        if (!alive.current || token !== seq.current) return
        setDenied(false)
        const next = privacyStateFrom(raw, INITIAL_PRIVACY)
        setServer(next)
        if (next.status === 'ready') {
          applyDraft(next)
          setLoadError('')
        } else {
          setDraft(null)
          setLoadError(t('未能读取隐私脱敏设置，请稍后重试'))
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
      if (actionPickerRef.current) {
        setActionPicker(null)
        return
      }
      if (editorRef.current) return
      if (busyRef.current) return
      onClose()
    })
  }, [onClose])

  const ready = Boolean(server && server.status === 'ready' && draft)
  const editable = canWrite && !denied
  const disabled = !ready || busy || !editable
  const dirty = Boolean(ready && server && draft && !samePrivacyDraft(draft, server))

  function updateDraft(patch: Partial<PrivacyState>): void {
    // 409 冲突提示保留到读取最新配置为止，避免编辑一下就把「保留草稿并读取最新配置」入口弄丢。
    if (!conflict) setError('')
    setTestError('')
    setDraft(current => (current ? { ...current, ...patch } : current))
  }

  async function reload(): Promise<void> {
    if (busyRef.current) return
    const token = ++seq.current
    setLoading(true)
    setBusy(true)
    try {
      const raw = await privacyApi.load()
      if (!alive.current || token !== seq.current) return
      setDenied(false)
      const next = privacyStateFrom(raw, INITIAL_PRIVACY)
      setServer(next)
      if (next.status === 'ready') {
        applyDraft(next)
        setLoadError('')
        setError('')
        setConflict(false)
        setResult(null)
        setTestError('')
      } else {
        setLoadError(t('未能读取隐私脱敏设置，请稍后重试'))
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

  async function reloadKeepDraft(): Promise<void> {
    if (busyRef.current) return
    setBusy(true)
    setError('')
    try {
      const raw = await privacyApi.load()
      if (!alive.current) return
      const next = privacyStateFrom(raw, INITIAL_PRIVACY)
      if (next.status !== 'ready') {
        setError(t('未能读取隐私脱敏设置，请稍后重试'))
        return
      }
      setServer(next)
      setDraft(current => {
        if (!current) return next
        const allowed = new Set(next.providerOptions.map(option => option.id))
        return {
          ...current,
          revision: next.revision,
          providerOptions: next.providerOptions,
          categoryOptions: next.categoryOptions,
          limits: next.limits,
          providers: next.providerOptions.length
            ? current.providers.filter(id => allowed.has(id))
            : current.providers,
        }
      })
      setConflict(false)
      store.toast(t('已读取最新配置，当前草稿已保留'), 'success')
    } catch (failure) {
      if (alive.current) setError(errorText(failure))
    } finally {
      if (alive.current) setBusy(false)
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
    applyDraft(server)
    setError('')
    setConflict(false)
    setTestError('')
  }

  async function handleSave(): Promise<void> {
    if (!draft || !server || busy || !editable) return
    const invalid = validatePrivacyDraft(draft)
    if (invalid) {
      setError(invalid)
      return
    }
    if (
      !(await confirm({
        title: t('保存隐私脱敏设置？'),
        message: t('保存后立即对出站请求生效，确定保存隐私脱敏设置？'),
        confirmLabel: t('保存设置'),
      }))
    ) {
      return
    }
    setBusy(true)
    setError('')
    setConflict(false)
    try {
      const raw = await privacyApi.save(privacyPatchFrom(draft, { includeRevision: true }))
      if (!alive.current) return
      const next = privacyStateFrom(raw, server)
      if (next.status !== 'ready') {
        setError(t('隐私脱敏设置保存失败：返回数据不可用'))
        return
      }
      setServer(next)
      applyDraft(next)
      store.toast(t('已保存'), 'success')
    } catch (failure) {
      if (!alive.current) return
      const status = failure instanceof ApiError ? failure.status : 0
      if (status === 401 || status === 403) {
        setDenied(true)
        setError('')
        setConflict(false)
        return
      }
      setError(errorText(failure))
      setConflict(status === 409)
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  async function runTest(): Promise<void> {
    if (!draft || disabled || testing || !editable) return
    const textError = privacyTestTextError(sample, draft.limits)
    if (textError) {
      setTestError(textError)
      return
    }
    const invalid = validatePrivacyDraft(draft)
    if (invalid) {
      setTestError(invalid)
      return
    }
    setTesting(true)
    setTestError('')
    try {
      const raw = await privacyApi.test(sample, privacyTestPatchFrom(draft))
      if (!alive.current) return
      setResult(parsePrivacyPreview(raw))
    } catch (failure) {
      if (!alive.current) return
      setResult(null)
      if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) {
        setDenied(true)
        setTestError('')
        return
      }
      setTestError(errorText(failure))
    } finally {
      if (alive.current) setTesting(false)
    }
  }

  const stateSummary = !server || server.status !== 'ready'
    ? loading
      ? t('检测中…')
      : t('未能读取隐私脱敏设置，请稍后重试')
    : !server.enabled
      ? t('已关闭；敏感信息不会自动遮罩。建议在使用公开或第三方模型时开启。')
      : server.ephemeralPlaceholders
        ? t('已开启（单次随机隐藏类型占位符；映射随请求结束自动销毁）')
        : server.vaultEntries > 0
          ? t('已开启（内存映射 {count} 条；仅内存保留，不落盘）', { count: server.vaultEntries })
          : t('已开启；出站请求将按规则识别并保护敏感信息。')

  const defaultActionLabel = draft
    ? t(PRIVACY_ACTION_OPTIONS.find(item => item.value === draft.action)?.label ?? PRIVACY_ACTION_OPTIONS[0].label)
    : ''

  function kindActionLabel(kindActions: Record<string, PrivacyAction>, kind: string): string {
    const action = kindActions[kind]
    return action ? t(PRIVACY_ACTION_SHORT_LABELS[action]) : t('跟随全局')
  }

  function selectDefaultAction(value: string): void {
    if (value === 'mask' || value === 'warn' || value === 'block') updateDraft({ action: value })
    setActionPicker(null)
  }

  function selectKindAction(value: string): void {
    if (!draft || !actionPicker || actionPicker.kind !== 'kind') return
    const action = value === 'mask' || value === 'warn' || value === 'block' ? value : undefined
    updateDraft({ kindActions: setKindAction(draft.kindActions, actionPicker.ruleKind, action) })
    setActionPicker(null)
  }

  return (
    <BottomSheet
      open
      title={t('隐私脱敏')}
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
      footer={ready && editable ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {dirty ? t('有未保存的修改') : t('当前设置已保存')}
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
          {t(PRIVACY_TIPS.panel)}
        </div>

        {editable ? null : (
          <AdminLockCard onLogin={() => { onClose(); store.openAuth() }} />
        )}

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

        {ready && draft && server ? (
          <>
            <CommonCard>
              <div style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
                {stateSummary}
              </div>
            </CommonCard>

            {!server.saved ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
                {t('隐私脱敏设置仅本次运行生效，写入数据库失败，请检查配置目录')}
              </div>
            ) : null}

            {error ? (
              <ErrorBox
                message={error}
                conflict={conflict}
                busy={busy}
                onReloadKeepDraft={() => void reloadKeepDraft()}
              />
            ) : null}

            <SectionHeader title={t('基本开关')} />
            <ListGroup>
              <ListItem
                icon='shield'
                title={t('开启隐私脱敏（请求离开本机前识别并保护密钥、隐私信息与保密词）')}
                trailing={
                  <CommonSwitch
                    checked={draft.enabled}
                    disabled={disabled}
                    onChange={enabled => updateDraft({ enabled })}
                  />
                }
              />
              <ListItem
                icon='repeat'
                title={t('自动还原响应中的占位符（支持流式输出、JSON 输出与工具调用参数）')}
                trailing={
                  <CommonSwitch
                    checked={draft.reversible}
                    disabled={disabled}
                    onChange={reversible => updateDraft({ reversible })}
                  />
                }
              />
              <ListItem
                icon='eye-off'
                title={t('每次请求使用随机且隐藏类型的占位符（隐私更强，会降低提示词缓存命中，且不支持引用上游历史会话）')}
                trailing={
                  <CommonSwitch
                    checked={draft.ephemeralPlaceholders}
                    disabled={disabled || !draft.reversible}
                    onChange={ephemeralPlaceholders => updateDraft({ ephemeralPlaceholders })}
                  />
                }
              />
            </ListGroup>

            <SectionHeader title={t('默认处理方式')} />
            <PickerTrigger
              valueLabel={defaultActionLabel}
              disabled={disabled}
              ariaLabel={t('默认处理方式')}
              onClick={() => setActionPicker({ kind: 'default' })}
            />

            <SectionHeader title={t('检测范围')} />
            <ListGroup>
              <ListItem
                icon='key'
                title={t('自动识别密钥、钱包与凭据（API Key、私钥、助记词、JWT、密码字段与工具 JSON 敏感字段）')}
                trailing={
                  <CommonSwitch
                    checked={draft.secrets}
                    disabled={disabled}
                    onChange={secrets => updateDraft({ secrets })}
                  />
                }
              />
              <ListItem
                icon='accounts'
                title={t('识别个人隐私信息（PII）')}
                subtitle={t(PRIVACY_TIPS.personal)}
                trailing={
                  <CommonSwitch
                    checked={draft.personal}
                    disabled={disabled}
                    onChange={personal => updateDraft({ personal })}
                  />
                }
              />
            </ListGroup>

            {draft.personal ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('个人隐私类别与命中动作')}</div>
                {draft.categoryOptions.map(cat => {
                  const kind = cat.id.toUpperCase()
                  const checked = draft.categories[cat.id] ?? cat.defaultOn
                  return (
                    <div
                      key={cat.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        paddingTop: 8,
                        borderTop: '1px solid var(--fc-hairline, rgba(127,127,127,.18))',
                      }}
                    >
                      <CommonSwitch
                        checked={checked}
                        disabled={disabled}
                        onChange={next => updateDraft({
                          categories: { ...draft.categories, [cat.id]: next },
                        })}
                      />
                      <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>{t(cat.label)}</div>
                      <button
                        type='button'
                        className='fc-btn is-tonal is-sm is-pill'
                        disabled={disabled || !checked}
                        onClick={() => setActionPicker({
                          kind: 'kind',
                          ruleKind: kind,
                          title: `${t(cat.label)} · ${t('命中动作')}`,
                        })}
                      >
                        {kindActionLabel(draft.kindActions, kind)}
                      </button>
                    </div>
                  )
                })}
              </CommonCard>
            ) : null}

            {draft.secrets ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('密钥凭据命中动作')}</div>
                {PRIVACY_SECRET_KINDS.map(kind => (
                  <div
                    key={kind}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      paddingTop: 8,
                      borderTop: '1px solid var(--fc-hairline, rgba(127,127,127,.18))',
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>{privacyKindLabel(kind)}</div>
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      disabled={disabled}
                      onClick={() => setActionPicker({
                        kind: 'kind',
                        ruleKind: kind,
                        title: `${privacyKindLabel(kind)} · ${t('命中动作')}`,
                      })}
                    >
                      {kindActionLabel(draft.kindActions, kind)}
                    </button>
                  </div>
                ))}
              </CommonCard>
            ) : null}

            <SectionHeader title={t('作用范围')} />
            <SegmentedControl
              options={[
                { id: 'exclude', label: t('全部提供商（排除选中）') },
                { id: 'include', label: t('仅指定提供商') },
              ]}
              value={draft.providerMode}
              onChange={value => {
                if (value === 'include' && !draft.providerOptions.length) return
                updateDraft({ providerMode: value as PrivacyState['providerMode'] })
              }}
            />
            {draft.providerOptions.length ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {draft.providerMode === 'exclude'
                    ? t('排除的提供商（留空表示保护全部）')
                    : t('启用脱敏的提供商')}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {draft.providerMode === 'exclude'
                    ? t('可选：选择信任而不脱敏的提供商（如本地模型）')
                    : t('请至少选择一个提供商')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 260, overflowY: 'auto' }}>
                  {draft.providerOptions.map(option => (
                    <div
                      key={option.id}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 8 }}
                    >
                      <CommonSwitch
                        checked={draft.providers.includes(option.id)}
                        disabled={disabled}
                        onChange={checked => updateDraft({
                          providers: toggleProvider(draft.providers, option.id, checked),
                        })}
                      />
                      <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>{option.label}</div>
                    </div>
                  ))}
                </div>
              </CommonCard>
            ) : null}

            <SectionHeader
              title={t('自定义识别规则')}
              trailing={<TonalChip>{`${draft.customRules.length} / ${draft.limits.maxCustomRules}`}</TonalChip>}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={disabled || draft.customRules.length >= draft.limits.maxCustomRules}
                onClick={() => setEditor({ isNew: true, rule: newPrivacyRule() })}
              >
                {t('新增规则')}
              </button>
            </div>
            {draft.customRules.length ? (
              <ListGroup>
                {draft.customRules.map(rule => (
                  <ListItem
                    key={rule.id}
                    leading={
                      <CommonSwitch
                        checked={rule.enabled}
                        disabled={disabled}
                        onChange={enabled => updateDraft({
                          customRules: draft.customRules.map(item => item.id === rule.id ? { ...item, enabled } : item),
                        })}
                      />
                    }
                    title={rule.name || t('未命名规则')}
                    subtitle={
                      <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                        <TonalChip>{rule.matchType === 'prefix' ? t('密钥前缀') : t('正则表达式')}</TonalChip>
                        <TonalChip>{rule.kind}</TonalChip>
                        <TonalChip>{rule.action ? privacyActionLabel(rule.action) : t('跟随全局')}</TonalChip>
                        <code style={{ fontSize: 11, wordBreak: 'break-all' }}>{rule.pattern}</code>
                      </span>
                    }
                    trailing={
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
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
                                title: t('删除识别规则？'),
                                message: t('确定删除这条自定义识别规则？'),
                                confirmLabel: t('删除'),
                                danger: true,
                              })
                              if (ok) {
                                updateDraft({ customRules: draft.customRules.filter(item => item.id !== rule.id) })
                              }
                            })()
                          }}
                        >
                          {t('删除')}
                        </button>
                      </span>
                    }
                  />
                ))}
              </ListGroup>
            ) : (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', textAlign: 'center', padding: '10px 0' }}>
                  {t('支持密钥前缀或正则表达式，已添加 {count} 条', { count: 0 })}
                </div>
              </CommonCard>
            )}

            <SectionHeader title={t('保密词与白名单')} />
            <CommonCard>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <FieldLabel>{t('自定义保密词（每行一条）')}</FieldLabel>
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                  {draft.words.length} / {draft.limits.maxWords}
                </span>
              </div>
              <textarea
                className='fc-textarea'
                rows={4}
                spellCheck={false}
                disabled={disabled}
                aria-label={t('自定义保密词（每行一条）')}
                value={wordsText}
                placeholder={t('例如：内部项目代号、姓名、私密域名或日期（1990-05-20 会自动匹配同日多种写法）')}
                onChange={event => {
                  const raw = event.currentTarget.value
                  setWordsText(raw)
                  updateDraft({ words: splitTerms(raw) })
                }}
              />
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t(PRIVACY_TIPS.words)}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <CommonSwitch
                    checked={draft.wordsIgnoreCase}
                    disabled={disabled}
                    onChange={wordsIgnoreCase => updateDraft({ wordsIgnoreCase })}
                  />
                  <span style={{ fontSize: 12.5 }}>{t('忽略大小写')}</span>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <CommonSwitch
                    checked={draft.wordsWholeWord}
                    disabled={disabled}
                    onChange={wordsWholeWord => updateDraft({ wordsWholeWord })}
                  />
                  <span style={{ fontSize: 12.5 }}>{t('仅全词匹配')}</span>
                </span>
              </div>
            </CommonCard>
            <CommonCard>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <FieldLabel>{t('白名单（每行一条，永不脱敏）')}</FieldLabel>
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                  {draft.allowlist.length} / {draft.limits.maxAllowlist}
                </span>
              </div>
              <textarea
                className='fc-textarea'
                rows={4}
                spellCheck={false}
                disabled={disabled}
                aria-label={t('白名单（每行一条，永不脱敏）')}
                value={allowText}
                placeholder={t('例如：example@company.com 或测试示例手机号')}
                onChange={event => {
                  const raw = event.currentTarget.value
                  setAllowText(raw)
                  updateDraft({ allowlist: splitTerms(raw) })
                }}
              />
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t(PRIVACY_TIPS.allowlist)}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('命中白名单的内容会原样发送给上游，不进行遮罩或拦截。')}
              </div>
            </CommonCard>

            <SectionHeader title={t('试一试（实时预览）')} />
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', flex: 1, minWidth: 180 }}>
                  {t('使用临时映射测试当前草稿效果，不会污染运行中映射或写入日志')}
                </span>
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={disabled || testing}
                  onClick={() => setSample(t('请帮我查看 sk-proj-demo1234567890abcd，password=mysecret，联系人 alice@company.com / 13800138000，订单 order_id=13800138000'))}
                >
                  {t('填入示例')}
                </button>
              </div>
              <textarea
                className='fc-textarea'
                rows={3}
                spellCheck={false}
                disabled={disabled || testing}
                aria-label={t('试一试（实时预览）')}
                value={sample}
                placeholder={t('输入包含密钥、邮箱、手机号或保密词的文本进行模拟测试')}
                onChange={event => {
                  setSample(event.currentTarget.value)
                  setTestError('')
                }}
              />
              <button
                type='button'
                className='fc-btn is-tonal'
                disabled={disabled || testing || !sample.trim()}
                onClick={() => void runTest()}
              >
                {testing ? t('检测中…') : t('立即测试')}
              </button>
              {testError ? (
                <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{testError}</div>
              ) : null}
              {result ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                      {t('检测命中：')}
                    </span>
                    {result.matches.length ? result.matches.map((match, index) => (
                      <TonalChip
                        key={`${match.kind}-${index}`}
                        tone={match.action === 'block' ? 'danger' : match.action === 'warn' ? 'warning' : 'primary'}
                      >
                        {privacyKindLabel(match.kind)} · {privacyActionLabel(match.action)} × {match.count}
                      </TonalChip>
                    )) : (
                      <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('未命中敏感内容')}</span>
                    )}
                  </div>
                  {result.blocked ? (
                    <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
                      {result.blockMessage || t('该请求将被拦截')}
                    </div>
                  ) : (
                    <>
                      <div>
                        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginBottom: 4 }}>
                          {t('发往上游预览')}
                        </div>
                        <pre style={{
                          margin: 0,
                          maxHeight: 140,
                          overflow: 'auto',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-all',
                          background: 'var(--fc-block)',
                          borderRadius: 8,
                          padding: 8,
                          fontSize: 11.5,
                          fontFamily: 'var(--fc-mono, monospace)',
                        }}>{result.maskedText}</pre>
                      </div>
                      <div>
                        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginBottom: 4 }}>
                          {t('还原回客户端预览')}
                        </div>
                        <pre style={{
                          margin: 0,
                          maxHeight: 140,
                          overflow: 'auto',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-all',
                          background: 'var(--fc-block)',
                          borderRadius: 8,
                          padding: 8,
                          fontSize: 11.5,
                          fontFamily: 'var(--fc-mono, monospace)',
                        }}>{result.restoredText}</pre>
                      </div>
                    </>
                  )}
                </div>
              ) : null}
            </CommonCard>

            <div style={{ fontSize: 11.5, lineHeight: 1.7, color: 'var(--fc-text-tertiary)' }}>
              {t(PRIVACY_NOTES.panel)}
            </div>
          </>
        ) : null}
      </div>

      {ready && draft ? (
        <>
          <PickerSheet
            open={actionPicker?.kind === 'default'}
            title={t('默认处理方式')}
            value={draft.action}
            options={PRIVACY_ACTION_OPTIONS.map(item => ({ value: item.value, label: t(item.label) }))}
            onSelect={selectDefaultAction}
            onClose={() => setActionPicker(null)}
          />
          <PickerSheet
            open={actionPicker?.kind === 'kind'}
            title={actionPicker?.kind === 'kind' ? actionPicker.title : t('命中动作')}
            value={actionPicker?.kind === 'kind' ? (draft.kindActions[actionPicker.ruleKind] ?? 'default') : 'default'}
            options={[
              { value: 'default', label: t('跟随全局处理方式') },
              { value: 'mask', label: t('遮罩替换') },
              { value: 'warn', label: t('仅提醒') },
              { value: 'block', label: t('拦截请求') },
            ]}
            onSelect={selectKindAction}
            onClose={() => setActionPicker(null)}
          />
        </>
      ) : null}

      {editor ? (
        <PrivacyRuleEditorSheet
          rule={editor.rule}
          isNew={editor.isNew}
          limits={(draft ?? INITIAL_PRIVACY).limits}
          onClose={() => setEditor(null)}
          onApply={nextRule => {
            if (!draft) return
            updateDraft({
              customRules: editor.isNew
                ? [...draft.customRules, nextRule]
                : draft.customRules.map(item => item.id === nextRule.id ? nextRule : item),
            })
            setEditor(null)
          }}
        />
      ) : null}
      {confirmDialog}
    </BottomSheet>
  )
}

function PrivacyRuleEditorSheet({
  rule,
  isNew,
  limits,
  onApply,
  onClose,
}: {
  rule: PrivacyCustomRule
  isNew: boolean
  limits: PrivacyLimits
  onApply: (rule: PrivacyCustomRule) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<PrivacyCustomRule>(rule)
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<'type' | 'action' | null>(null)

  useEffect(() => {
    return pushBackHandler(() => {
      if (picker) {
        setPicker(null)
        return
      }
      onClose()
    })
  }, [picker, onClose])

  function update(patch: Partial<PrivacyCustomRule>): void {
    setDraft(current => ({ ...current, ...patch }))
    setError('')
  }

  function apply(): void {
    const message = validatePrivacyRule(draft, limits)
    if (message) {
      setError(message)
      return
    }
    onApply(privacyRuleForApply(draft, limits))
  }

  const matchTypes = [
    { value: 'prefix' as const, label: t('密钥前缀') },
    { value: 'regex' as const, label: t('正则表达式') },
  ]
  const actionOptions = [
    { value: 'default', label: t('跟随全局处理方式') },
    { value: 'mask', label: t('遮罩替换') },
    { value: 'warn', label: t('仅提醒') },
    { value: 'block', label: t('拦截请求') },
  ]
  const actionValue = draft.action ?? 'default'
  const matchLabel = matchTypes.find(item => item.value === draft.matchType)?.label ?? t('密钥前缀')
  const actionLabel = actionOptions.find(item => item.value === actionValue)?.label ?? t('跟随全局处理方式')

  return (
    <BottomSheet
      open
      title={isNew ? t('新增识别规则') : t('编辑识别规则')}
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
            placeholder={t('例如：内部访问令牌')}
            aria-label={t('规则名称')}
            onChange={event => update({ name: event.currentTarget.value })}
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{t('占位符类别名')}</FieldLabel>
          <input
            type='text'
            className='fc-input'
            value={draft.kind}
            maxLength={limits.maxKindChars * 2}
            placeholder='CUSTOM'
            aria-label={t('占位符类别名')}
            onChange={event => update({ kind: event.currentTarget.value })}
          />
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('仅用大写字母、数字或下划线；用于生成 {{类别_xxxxxxxx}}')}
            {' · '}
            {sanitizeKindInput(draft.kind, limits.maxKindChars)}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{t('匹配方式')}</FieldLabel>
          <PickerTrigger
            valueLabel={matchLabel}
            ariaLabel={t('匹配方式')}
            onClick={() => setPicker('type')}
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{t('命中动作')}</FieldLabel>
          <PickerTrigger
            valueLabel={actionLabel}
            ariaLabel={t('命中动作')}
            onClick={() => setPicker('action')}
          />
        </div>
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CommonSwitch
              checked={draft.enabled}
              onChange={enabled => update({ enabled })}
            />
            <span style={{ fontSize: 14, fontWeight: 600 }}>{t('启用')}</span>
          </div>
        </CommonCard>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{draft.matchType === 'prefix' ? t('密钥前缀') : t('正则表达式')}</FieldLabel>
          <textarea
            className='fc-textarea'
            rows={3}
            spellCheck={false}
            value={draft.pattern}
            aria-label={draft.matchType === 'prefix' ? t('密钥前缀') : t('正则表达式')}
            placeholder={draft.matchType === 'prefix' ? 'corp_sec_' : '(?i)internal_secret_[a-z0-9]{12,}'}
            onChange={event => update({ pattern: event.currentTarget.value })}
          />
          <div style={{ fontSize: 11.5, lineHeight: 1.6, color: 'var(--fc-text-tertiary)' }}>
            {draft.matchType === 'prefix'
              ? t('输入前缀后，网关会自动匹配该前缀及后面至少 8 位的字母/数字/下划线字符。')
              : t('保存或测试时由后端校验语法；不支持环视和反向引用。')}
          </div>
        </div>
        {error ? <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{error}</div> : null}
      </div>

      <PickerSheet
        open={picker === 'type'}
        title={t('匹配方式')}
        value={draft.matchType}
        options={matchTypes.map(item => ({ value: item.value, label: item.label }))}
        onSelect={value => {
          update({ matchType: value })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'action'}
        title={t('命中动作')}
        value={actionValue}
        options={actionOptions}
        onSelect={value => {
          if (value === 'mask' || value === 'warn' || value === 'block') update({ action: value })
          else update({ action: undefined })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
    </BottomSheet>
  )
}
