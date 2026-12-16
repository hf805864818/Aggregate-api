import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  blankRule,
  clientSettingsError,
  notifyIdentificationChanged,
  randomId,
  type ClientIdentificationView,
  type ClientRule,
  type ClientSettings,
  type IdentificationPreview,
} from '../../../ui-shared/client-identification'
import { clientIdentificationApi } from '../core/api-gateway'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { useConfirm } from '../ui/confirm-dialog'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  ListGroup,
  ListItem,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger } from '../ui/pickers'

/**
 * 手机端「设置 → 网关 → 客户端识别」。
 *
 * 与桌面 `ui-shared/client-identification-panel.tsx` 同一套数据口径：
 * load / save / preview 三个调用、保存带 revision 并发校验、规则顺序即匹配
 * 优先级（上移/下移直接落盘）、保存成功派 `IDENTIFICATION_CHANGED`。差异只在
 * 版式：桌面是宽屏双栏分组卡，手机是 BottomSheet 里的纵向分组列表；规则编辑
 * 桌面开 Dialog，手机叠第二层 BottomSheet，下拉选择全部走 PickerSheet。
 *
 * 服务端契约（`/api/client-identification` GET/PUT + `/preview` POST）与桌面
 * 共用，本组件不引入任何新端点，也不改 Rust。
 */

const CHIP: CSSProperties = {
  fontFamily: 'var(--fc-mono, monospace)',
  fontSize: 11,
  color: 'var(--fc-text-secondary)',
  background: 'var(--fc-inset, rgba(127,127,127,.12))',
  borderRadius: 4,
  padding: '1px 5px',
  wordBreak: 'break-all',
}

function matchLabel(matchType: ClientRule['matchType']): string {
  switch (matchType) {
    case 'product': return t('产品名')
    case 'prefix': return t('前缀')
    case 'contains': return t('包含')
    default: return t('完全相同')
  }
}

function ErrorLine({ error, onReload }: { error: string; onReload: () => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{error}</div>
      <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={onReload}>
        {t('保留草稿并读取最新设置')}
      </button>
    </div>
  )
}

export function ClientIdentificationSheet({ onClose }: { onClose: () => void }) {
  const [view, setView] = useState<ClientIdentificationView | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<ClientRule | null | undefined>(undefined)
  const { confirm, dialog: confirmDialog } = useConfirm()
  const seq = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; seq.current += 1 }
  }, [])

  const load = useCallback(async () => {
    const token = ++seq.current
    try {
      const next = await clientIdentificationApi.load()
      if (alive.current && token === seq.current) { setView(next); setError('') }
    } catch (failure) {
      if (alive.current && token === seq.current) setError(failure instanceof Error ? failure.message : String(failure))
    }
  }, [])

  useEffect(() => {
    void load()
    const changed = () => { void load() }
    window.addEventListener('wb:client-identification-changed', changed)
    return () => window.removeEventListener('wb:client-identification-changed', changed)
  }, [load])

  const save = async (config: ClientSettings, revision?: string) => {
    if (!view || busy || !revision) return
    const invalid = clientSettingsError(config, view, t)
    if (invalid) { setError(invalid); return }
    seq.current += 1
    setBusy(true)
    setError('')
    try {
      const next = await clientIdentificationApi.save({ config, revision })
      notifyIdentificationChanged()
      if (alive.current) { setView(next); setEditor(undefined) }
      store.toast(t('已保存'), 'success')
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const move = (index: number, direction: number) => {
    if (!view) return
    const rules = [...view.config.rules]
    const target = index + direction
    if (target < 0 || target >= rules.length) return
    ;[rules[index], rules[target]] = [rules[target], rules[index]]
    void save({ ...view.config, rules }, view.revision)
  }

  const names = view
    ? new Map([...view.builtins, ...view.config.clients].map(client => [client.id, client.name] as const))
    : new Map<string, string>()
  const rules = view?.config.rules || []

  return (
    <BottomSheet
      open
      title={t('客户端识别')}
      onClose={onClose}
      actions={
        <>
          <button type='button' className='fc-btn is-sm is-pill' disabled={busy} onClick={() => void load()}>
            {t('刷新')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary is-sm is-pill'
            disabled={!view || busy || rules.length >= (view?.maxRules ?? 0)}
            onClick={() => setEditor(null)}
          >
            {t('添加规则')}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
        <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--fc-text-secondary)' }}>
          {t('按每条请求的软件标识识别客户端，不依赖 API Key。规则修改只影响新请求，内置规则随软件更新，自定义规则参与备份与云同步。')}
        </div>

        {error ? <ErrorLine error={error} onReload={() => void load()} /> : null}

        {!view ? (
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>
            {error ? t('客户端识别设置读取失败') : t('加载中…')}
          </div>
        ) : (
          <>
            {/* ── 来源声明 ── */}
            <SectionHeader title={t('来源声明')} />
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <CommonSwitch
                  checked={view.config.acceptDeclarations}
                  disabled={busy}
                  onChange={enabled => {
                    if (!enabled) {
                      void save({ ...view.config, acceptDeclarations: false }, view.revision)
                      return
                    }
                    void (async () => {
                      const ok = await confirm({
                        title: t('开启来源声明？'),
                        message: t('开启后，调用方可声明已登记的客户端名称，用于日志、统计和提示词规则。这不是身份认证，不会获得额外权限。'),
                        confirmLabel: t('开启'),
                      })
                      if (ok) void save({ ...view.config, acceptDeclarations: true }, view.revision)
                    })()
                  }}
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{t('接受调用方来源声明')}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
                    {t('开启后，调用方可声明已登记的客户端名称，用于日志、统计和提示词规则。这不是身份认证，不会获得额外权限。')}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 4 }}>
                    {t('示例请求头')} <code style={CHIP}>{view.declarationHeader}: hermes</code>
                  </div>
                </div>
              </div>
            </CommonCard>

            {/* ── 识别顺序 ── */}
            <SectionHeader title={t('识别顺序')} />
            <ListGroup>
              <ListItem title={`1 · ${t('来源声明')}`} subtitle={view.config.acceptDeclarations ? t('已开启') : t('已关闭')} />
              <ListItem title={`2 · ${t('自定义识别规则')}`} subtitle={t('按列表自上而下匹配')} />
              <ListItem title={`3 · ${t('内置规则')}`} subtitle={t('随软件更新')} />
            </ListGroup>

            {/* ── 自定义识别规则 ── */}
            <SectionHeader
              title={t('自定义识别规则')}
              trailing={rules.length ? <TonalChip>{t('{n} 条', { n: rules.length })}</TonalChip> : null}
            />
            {!rules.length ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', textAlign: 'center', padding: '14px 0' }}>
                  {t('暂无自定义规则，正在使用内置识别。也可以从请求详情直接添加规则。')}
                </div>
              </CommonCard>
            ) : (
              <ListGroup>
                {rules.map((rule, index) => (
                  <ListItem
                    key={rule.id}
                    title={names.get(rule.clientId) || rule.clientId}
                    subtitle={
                      <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                        <code style={CHIP}>{rule.header}</code>
                        <span>{matchLabel(rule.matchType)}</span>
                        <code style={CHIP}>{rule.pattern}</code>
                      </span>
                    }
                    leading={
                      <CommonSwitch
                        checked={rule.enabled}
                        disabled={busy}
                        onChange={enabled => {
                          void save(
                            { ...view.config, rules: view.config.rules.map(item => item.id === rule.id ? { ...item, enabled } : item) },
                            view.revision,
                          )
                        }}
                      />
                    }
                    trailing={
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <button type='button' className='fc-tonal-icon-btn' style={{ width: 30, minWidth: 30, padding: 0 }} disabled={busy || index === 0} aria-label={t('上移')} onClick={() => move(index, -1)}>
                          <GlyphIcon name='arrow-up' size={14} />
                        </button>
                        <button type='button' className='fc-tonal-icon-btn' style={{ width: 30, minWidth: 30, padding: 0 }} disabled={busy || index === rules.length - 1} aria-label={t('下移')} onClick={() => move(index, 1)}>
                          <GlyphIcon name='arrow-down' size={14} />
                        </button>
                        <button type='button' className='fc-btn is-sm is-pill' disabled={busy} onClick={() => setEditor(rule)}>{t('编辑')}</button>
                        <button
                          type='button'
                          className='fc-btn is-danger is-sm is-pill'
                          disabled={busy}
                          onClick={() => {
                            void (async () => {
                              const ok = await confirm({
                                title: t('删除识别规则？'),
                                message: t('删除后，新请求不再使用这条规则；历史记录保持不变。'),
                                confirmLabel: t('删除'),
                                danger: true,
                              })
                              if (ok) {
                                void save({ ...view.config, rules: view.config.rules.filter(item => item.id !== rule.id) }, view.revision)
                              }
                            })()
                          }}
                        >
                          <GlyphIcon name='trash' size={12} />
                        </button>
                      </span>
                    }
                  />
                ))}
              </ListGroup>
            )}

            {/* ── 自定义客户端分类 ── */}
            {view.config.clients.length ? (
              <>
                <SectionHeader title={t('自定义客户端分类')} />
                <ListGroup>
                  {view.config.clients.map(client => (
                    <ListItem
                      key={client.id}
                      title={client.name}
                      trailing={
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <button
                            type='button'
                            className='fc-btn is-sm is-pill'
                            disabled={busy}
                            onClick={() => {
                              const name = typeof window !== 'undefined' && typeof window.prompt === 'function'
                                ? window.prompt(t('重命名客户端分类'), client.name)
                                : null
                              const trimmed = (name || '').trim()
                              if (!trimmed || trimmed === client.name || trimmed.length > 80) return
                              void save(
                                { ...view.config, clients: view.config.clients.map(item => item.id === client.id ? { ...item, name: trimmed } : item) },
                                view.revision,
                              )
                            }}
                          >
                            {t('重命名')}
                          </button>
                          <button
                            type='button'
                            className='fc-btn is-danger is-sm is-pill'
                            disabled={busy || view.config.rules.some(rule => rule.clientId === client.id)}
                            onClick={() => {
                              void (async () => {
                                const ok = await confirm({
                                  title: t('删除客户端分类？'),
                                  message: t('删除后不再接受这个分类的来源声明，历史记录保留原来的名称和用量。'),
                                  confirmLabel: t('删除'),
                                  danger: true,
                                })
                                if (ok) {
                                  void save({ ...view.config, clients: view.config.clients.filter(item => item.id !== client.id) }, view.revision)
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
              </>
            ) : null}

            {/* ── 内置客户端（只读目录） ── */}
            <SectionHeader title={`${t('内置客户端')} ${view.builtins.length}`} />
            <ListGroup>
              {view.builtins.map(client => (
                <ListItem key={client.id} title={client.name} subtitle={client.products.join(' / ')} />
              ))}
            </ListGroup>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('这些名称可以直接写进来源声明，不能编辑。')}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('中转丢失原始标识时，无法自动推断背后的软件。')}
            </div>
          </>
        )}
      </div>

      {view && editor !== undefined ? (
        <RuleEditor
          view={view}
          rule={editor}
          busy={busy}
          onClose={() => setEditor(undefined)}
          onSaved={next => { setView(next); setEditor(undefined) }}
          onReload={() => void load()}
        />
      ) : null}
      {confirmDialog}
    </BottomSheet>
  )
}

const NEW_CLIENT = '__new_client__'

function RuleEditor({
  view,
  rule,
  busy,
  onClose,
  onSaved,
  onReload,
}: {
  view: ClientIdentificationView
  rule: ClientRule | null
  busy: boolean
  onClose: () => void
  onSaved: (view: ClientIdentificationView) => void
  onReload: () => void
}) {
  const [draft, setDraft] = useState<ClientRule>(() => (rule ? { ...rule } : blankRule()))
  const [name, setName] = useState('')
  const [customId] = useState(() => `custom:${randomId()}`)
  const [preview, setPreview] = useState<IdentificationPreview | null>(null)
  const [localBusy, setLocalBusy] = useState(false)
  const [error, setError] = useState('')
  const [picker, setPicker] = useState<'header' | 'match' | 'client' | null>(null)
  const clients = [...view.builtins, ...view.config.clients]
  const disabled = busy || localBusy
  const update = (patch: Partial<ClientRule>) => {
    setDraft(previous => ({ ...previous, ...patch }))
    setPreview(null)
    setError('')
  }
  const config = (): ClientSettings => {
    const next = { ...draft, pattern: draft.pattern.trim(), clientId: draft.clientId === NEW_CLIENT ? customId : draft.clientId }
    return {
      ...view.config,
      clients: draft.clientId === NEW_CLIENT ? [...view.config.clients, { id: customId, name: name.trim() }] : view.config.clients,
      // 新规则放最前（与桌面编辑器一致：新规则优先级最高）。
      rules: rule ? view.config.rules.map(item => item.id === rule.id ? next : item) : [next, ...view.config.rules],
    }
  }
  const execute = async (operation: 'preview' | 'save') => {
    if (rule && !view.config.rules.some(item => item.id === rule.id)) {
      setError(t('这条规则已被删除，请关闭编辑后重新添加。'))
      return
    }
    const next = config()
    const invalid = clientSettingsError(next, view, t)
    if (invalid) { setError(invalid); return }
    setLocalBusy(true)
    setError('')
    try {
      if (operation === 'preview') {
        setPreview(await clientIdentificationApi.preview({ config: next, ruleId: draft.id }))
      } else {
        if (!preview) {
          // 手机端把「预览 → 保存」合成一次点击：先取预览样本，成功才落盘。
          setPreview(await clientIdentificationApi.preview({ config: next, ruleId: draft.id }))
        }
        const saved = await clientIdentificationApi.save({ config: next, revision: view.revision })
        notifyIdentificationChanged()
        onSaved(saved)
        store.toast(t('已保存'), 'success')
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setLocalBusy(false)
    }
  }
  const modes: ReadonlyArray<{ value: ClientRule['matchType']; label: string }> = [
    ...(draft.header === 'user-agent' ? [{ value: 'product' as const, label: t('产品名') }] : []),
    { value: 'prefix', label: t('前缀') },
    { value: 'contains', label: t('包含') },
    { value: 'exact', label: t('完全相同') },
  ]
  const clientName =
    draft.clientId === NEW_CLIENT
      ? t('新建客户端分类')
      : clients.find(client => client.id === draft.clientId)?.name || t('请选择归属客户端')
  const running = disabled || Boolean(busy)

  return (
    <BottomSheet
      open
      title={rule ? t('编辑识别规则') : t('设置识别规则')}
      onClose={() => { if (!running) onClose() }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={running} onClick={onClose}>
            {t('取消')}
          </button>
          <button type='button' className='fc-btn is-tonal' style={{ flex: 1 }} disabled={running} onClick={() => void execute('preview')}>
            {localBusy && !preview ? t('预览中…') : t('预览匹配')}
          </button>
          <button type='button' className='fc-btn is-primary' style={{ flex: 1 }} disabled={running} onClick={() => void execute('save')}>
            {localBusy && preview ? t('保存中…') : t('保存规则')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 8 }}>
        <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--fc-text-secondary)' }}>
          {t('规则忽略大小写，对新请求的客户端分类和提示词规则生效，不改变模型选择或权限。')}
        </div>
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CommonSwitch checked={draft.enabled} disabled={running} onChange={enabled => update({ enabled })} />
            <span style={{ fontSize: 14, fontWeight: 600 }}>{t('启用规则')}</span>
            <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
              {draft.enabled ? t('已启用') : t('已停用')}
            </span>
          </div>
        </CommonCard>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('识别依据')}</span>
          <PickerTrigger
            valueLabel={draft.header}
            disabled={running}
            ariaLabel={t('识别依据')}
            onClick={() => setPicker('header')}
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('匹配方式')}</span>
          <PickerTrigger
            valueLabel={modes.find(mode => mode.value === draft.matchType)?.label}
            disabled={running}
            ariaLabel={t('匹配方式')}
            onClick={() => setPicker('match')}
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('匹配内容')}</span>
          <input
            type='text'
            className='fc-input'
            value={draft.pattern}
            maxLength={256}
            disabled={running}
            aria-label={t('匹配内容')}
            placeholder={draft.header === 'user-agent' ? 'magpie' : 'Cline'}
            onChange={event => update({ pattern: event.currentTarget.value })}
          />
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('归属客户端')}</span>
          <PickerTrigger
            valueLabel={clientName}
            disabled={running}
            ariaLabel={t('归属客户端')}
            onClick={() => setPicker('client')}
          />
        </div>
        {draft.clientId === NEW_CLIENT ? (
          <input
            type='text'
            className='fc-input'
            value={name}
            maxLength={80}
            disabled={running}
            aria-label={t('客户端名称')}
            placeholder={t('客户端名称')}
            onChange={event => { setName(event.currentTarget.value); setPreview(null); setError('') }}
          />
        ) : null}

        {draft.header === view.declarationHeader && !view.config.acceptDeclarations ? (
          <div style={{ fontSize: 12.5, color: 'var(--fc-warning, #b45309)' }}>
            {t('来源声明当前关闭，这条规则不会生效。请先在客户端识别设置中开启。')}
          </div>
        ) : null}

        {error ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{error}</div>
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={running}
              onClick={() => {
                // 409 冲突后的出路：保留草稿、从服务端取最新 revision。
                // 草稿留在本地 state 不动，读回来的最新 view 由下一轮 props 传入。
                onReload()
              }}
            >
              {t('保留草稿并读取最新设置')}
            </button>
          </div>
        ) : null}

        {preview ? (
          <CommonCard>
            <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--fc-text-secondary)' }}>
              {t('最近 {window} 条请求中，{scanned} 条有识别依据，{matched} 条符合条件，{applied} 条会采用本规则。', {
                window: preview.window,
                scanned: preview.scanned,
                matched: preview.matched,
                applied: preview.applied,
              })}
            </div>
            {preview.sample ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 6 }}>
                {t('当前样本结果：{name}', { name: preview.sample.clientLabel || preview.sample.evidence.candidate || t('未知客户端') })}
                {!preview.sample.ruleApplied ? ` · ${t('未采用本规则，请检查开关、来源声明或规则顺序')}` : ''}
              </div>
            ) : null}
            {preview.samples.slice(0, 3).map((sample, index) => (
              <div key={index} style={{ borderTop: '1px solid var(--fc-hairline, rgba(127,127,127,.2))', marginTop: 6, paddingTop: 6, fontSize: 11.5, wordBreak: 'break-all' }}>
                <div style={{ color: 'var(--fc-text)' }}>{sample.evidence.userAgent || sample.evidence.headers[draft.header] || '—'}</div>
                <div style={{ color: 'var(--fc-text-tertiary)' }}>
                  {sample.clientLabel || t('未知客户端')} · {sample.ruleApplied ? t('采用本规则') : t('被更高优先级覆盖')}
                </div>
              </div>
            ))}
            {!preview.matched ? (
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 6 }}>
                {t('近期没有命中样本，不代表未来请求不会命中。')}
              </div>
            ) : null}
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 6 }}>
              {t('预览不发送模型请求，也不修改历史记录。')}
            </div>
          </CommonCard>
        ) : null}
      </div>

      <PickerSheet
        open={picker === 'header'}
        title={t('识别依据')}
        value={draft.header}
        options={view.headers.map(header => ({ value: header, label: header }))}
        onSelect={value => {
          update({ header: value, matchType: value === 'user-agent' ? 'product' : 'exact' })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'match'}
        title={t('匹配方式')}
        value={draft.matchType}
        options={modes.map(mode => ({ value: mode.value, label: mode.label }))}
        onSelect={value => {
          update({ matchType: value })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'client'}
        title={t('归属客户端')}
        value={draft.clientId}
        options={[
          ...clients.map(client => ({ value: client.id, label: client.name })),
          { value: NEW_CLIENT, label: t('新建客户端分类') },
        ]}
        searchable
        onSelect={value => {
          update({ clientId: value })
          setPicker(null)
        }}
        onClose={() => setPicker(null)}
      />
    </BottomSheet>
  )
}
