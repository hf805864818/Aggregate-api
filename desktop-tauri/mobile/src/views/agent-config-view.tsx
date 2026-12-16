import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { t } from '../core/i18n'
import { store, pushBackHandler, useStore } from '../core/store'
import { confirmNative } from '../core/agent-confirm'
import {
  blankProfile,
  buildImportPayload,
  buildLocalDirectPatch,
  buildSavePathPayload,
  clientCounts,
  clientSubtitle,
  configActionLabel,
  detectionLabel,
  formatDetectedTime,
  kindLabel,
  profileIsActive,
  profileStatusLabel,
  protocolLabel,
  summarizeLocalDirect,
  visibleClients,
  type AgentClient,
  type AgentFilter,
  type AgentOperation,
  type AgentPayload,
  type AgentProfile,
  type LocalDirectStatus,
  type ResourceKind,
} from '../core/agent-config'
import {
  fetchAgents,
  fetchLocalDirectStatus,
  importAgentClient,
  saveAgentConfig,
  saveLocalDirectSettings,
  syncLocalDirect,
} from '../core/agent-api'
import {
  CommonCard,
  CommonScaffold,
  CommonSwitch,
  EmptyBlock,
  ListGroup,
  ListItem,
  SearchField,
  SectionHeader,
  SegmentedControl,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import {
  AgentApplySheet,
  AgentPathSheet,
  AgentProfileSheet,
} from './agent-config-sheets'
import { AgentResourcesView } from './agent-config-resources'

type DetailTab = 'config' | ResourceKind

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function statusTone(client: AgentClient): 'success' | 'warning' | 'danger' | 'neutral' {
  if (client.readError) return 'danger'
  if (client.applied.pendingRecovery) return 'warning'
  if (client.viaGateway) return 'success'
  return 'neutral'
}

export function AgentConfigView({ onClose }: { onClose: () => void }) {
  const { revision } = useStore()
  const [payload, setPayload] = useState<AgentPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<AgentFilter>('all')
  const [selectedId, setSelectedId] = useState('')
  const [tab, setTab] = useState<DetailTab>('config')
  const [editor, setEditor] = useState<{ profile: AgentProfile; creating: boolean } | null>(null)
  const [applyRequest, setApplyRequest] = useState<{ profile?: AgentProfile; operation: AgentOperation; creating?: boolean } | null>(null)
  const [pathOpen, setPathOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [localDirect, setLocalDirect] = useState<LocalDirectStatus | null>(null)
  const [localDirectError, setLocalDirectError] = useState('')
  const loadSeq = useRef(0)
  const backRef = useRef<() => boolean>(() => false)

  const loadPanel = useCallback(async (force = false, silent = false) => {
    const seq = ++loadSeq.current
    if (force) setRefreshing(true)
    else setLoading(true)
    if (!silent) setError('')
    try {
      const next = await fetchAgents(force)
      if (seq !== loadSeq.current) return
      if (!next || !Array.isArray(next.clients)) throw new Error(t('客户端列表响应无效'))
      setPayload(next)
      setError('')
      setSelectedId(current => (current && !next.clients.some(client => client.id === current) ? '' : current))
    } catch (failure) {
      if (seq !== loadSeq.current) return
      if (!silent) setError(errorText(failure))
    } finally {
      if (seq === loadSeq.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  const loadLocalDirect = useCallback(async () => {
    try {
      const status = await fetchLocalDirectStatus()
      setLocalDirect(status)
      setLocalDirectError('')
    } catch (failure) {
      setLocalDirect(null)
      setLocalDirectError(errorText(failure))
    }
  }, [])

  useEffect(() => {
    void loadPanel(false)
    void loadLocalDirect()
  }, [loadPanel, loadLocalDirect, revision])

  useEffect(() => {
    if (!selectedId) return
    setTab('config')
  }, [selectedId])

  backRef.current = () => {
    if (applyRequest) {
      if (!busy) setApplyRequest(null)
      return true
    }
    if (editor) {
      if (!busy) setEditor(null)
      return true
    }
    if (pathOpen) {
      if (!busy) setPathOpen(false)
      return true
    }
    if (selectedId) {
      setSelectedId('')
      return true
    }
    return false
  }

  useEffect(() => pushBackHandler(() => backRef.current()), [])

  const clients = payload?.clients || []
  const counts = useMemo(() => clientCounts(clients), [clients])
  const list = useMemo(() => visibleClients(clients, query, filter), [clients, query, filter])
  const detected = list.filter(client => client.detected)
  const missing = list.filter(client => !client.detected)
  const client = clients.find(item => item.id === selectedId) || null
  const detectedTime = formatDetectedTime(payload?.detectedAt || 0)

  const handleLocalDirectPatch = async (patch: Record<string, unknown>) => {
    if (busy) return
    setBusy('local-direct')
    setLocalDirectError('')
    try {
      const next = await saveLocalDirectSettings(patch)
      setLocalDirect(next)
      const nextCount = next.enabled ? (next.agents || []).filter(agent => agent.enabled).length : 0
      store.toast(next.enabled ? t('本机直连采集已开启（{n} 个采集插件）', { n: nextCount }) : t('本机直连采集已关闭'), 'success')
    } catch (failure) {
      const message = errorText(failure)
      setLocalDirectError(message)
      store.toast(message, 'danger')
    } finally {
      setBusy('')
    }
  }

  const handleLocalDirectSync = async () => {
    if (busy) return
    setBusy('local-direct-sync')
    setLocalDirectError('')
    try {
      const result = await syncLocalDirect(false)
      if (result?.status) setLocalDirect(result.status)
      else await loadLocalDirect()
      const inserted = Number(result?.report?.inserted) || 0
      const deduped = Number(result?.report?.dedupedGateway) || 0
      if (inserted > 0) {
        store.toast(
          deduped > 0
            ? t('已导入 {n} 条本机直连请求（去重网关同源 {d} 条）', { n: inserted, d: deduped })
            : t('已导入 {n} 条本机直连请求', { n: inserted }),
          'success',
        )
      } else {
        store.toast(t('已是最新，暂无新增记录'), 'info')
      }
    } catch (failure) {
      const message = errorText(failure)
      setLocalDirectError(message)
      store.toast(message, 'danger')
    } finally {
      setBusy('')
    }
  }

  const handleImport = async (target: AgentClient) => {
    if (busy) return
    if (!confirmNative(t('从客户端导入配置？'))) return
    setBusy(target.id)
    try {
      const result = await importAgentClient(buildImportPayload(target))
      setPayload(result)
      const count = result.imported?.count || 0
      store.toast(count ? t('已导入 {n} 套方案', { n: count }) : t('没有新的配置可以导入'), count ? 'success' : 'info')
    } catch (failure) {
      store.toast(errorText(failure), 'danger')
    } finally {
      setBusy('')
    }
  }

  const handlePathSaved = (result?: AgentPayload) => {
    setPathOpen(false)
    if (result) setPayload(result)
    store.toast(t('配置路径已保存'), 'success')
  }

  const handleEditorSaved = (message: string, result?: AgentPayload) => {
    setEditor(null)
    if (result) setPayload(result)
    store.toast(message, 'success')
  }

  const handleApplyDone = (message: string, result?: AgentPayload) => {
    setApplyRequest(null)
    setEditor(null)
    if (result) setPayload(result)
    store.toast(message, 'success')
  }

  const openCreate = (target: AgentClient) => {
    if (!payload) return
    const profile = {
      ...blankProfile(target, payload.gateway.baseUrl),
      name: target.supportsGateway ? 'Agent2API' : '',
      gatewayKeyId: payload.gateway.keys[0]?.id || '',
    }
    setEditor({ profile, creating: true })
  }

  /* ─── 列表页 ─────────────────────────────────────────────── */

  if (!client) {
    const stickyHeader = clients.length > 0 ? (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <SearchField
          value={query}
          onChange={setQuery}
          inSheet
          placeholder={t('搜索客户端 / 配置文件…')}
        />
        <SegmentedControl<AgentFilter>
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'all', label: `${t('全部')} ${counts.all}` },
            { id: 'via', label: `${t('接入本网关')} ${counts.via}` },
            { id: 'direct', label: `${t('未接入')} ${counts.direct}` },
            { id: 'missing', label: `${t('未检测到')} ${counts.missing}` },
          ]}
        />
      </div>
    ) : undefined

    return (
      <div className='fc-app-shell fc-fixed-overlay' style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'var(--fc-bg)' }}>
        <CommonScaffold
          title={t('Agent 配置')}
          badge={clients.length > 0 ? <TonalChip tone='primary'>{clients.length}</TonalChip> : undefined}
          onBack={onClose}
          stickyHeader={stickyHeader}
          actions={
            <TonalIconButton
              icon='refresh'
              title={t('重新检测')}
              disabled={loading || refreshing || Boolean(busy)}
              onClick={() => void loadPanel(true)}
            />
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={machineNoteStyle}>
              {t('操作目标：网关所在机器')}
              {payload?.host?.name ? ` · ${payload.host.name}` : ''}
              {detectedTime ? ` · ${t('上次检测 {time}', { time: detectedTime })}` : ''}
            </div>

            {error ? (
              <CommonCard>
                <div style={{ fontSize: 13, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{error}</div>
                <button
                  type='button'
                  className='fc-btn is-primary'
                  style={{ alignSelf: 'flex-start' }}
                  disabled={refreshing}
                  onClick={() => void loadPanel(true)}
                >
                  {t('重新检测')}
                </button>
              </CommonCard>
            ) : null}

            {loading && !payload ? (
              <EmptyBlock icon='refresh' title={t('正在检测网关所在机的客户端与配置文件…')} />
            ) : !clients.length ? (
              <EmptyBlock
                icon='spark'
                title={t('暂无客户端数据')}
                description={t('未读取到可识别的客户端配置')}
                action={
                  <button type='button' className='fc-btn is-primary' disabled={refreshing} onClick={() => void loadPanel(true)}>
                    {t('重新检测')}
                  </button>
                }
              />
            ) : !list.length ? (
              <EmptyBlock
                icon='search'
                title={t('没有找到匹配的客户端')}
                description={t('试试调整搜索关键词，或切换到其他筛选分类')}
                action={
                  <button
                    type='button'
                    className='fc-btn'
                    onClick={() => {
                      setQuery('')
                      setFilter('all')
                    }}
                  >
                    {t('清除筛选')}
                  </button>
                }
              />
            ) : (
              <>
                {detected.length > 0 ? (
                  <>
                    <SectionHeader title={`${t('已检测到')}（${detected.length}）`} />
                    <ListGroup>
                      {detected.map(item => (
                        <ClientListItem
                          key={item.id}
                          client={item}
                          onPick={() => setSelectedId(item.id)}
                        />
                      ))}
                    </ListGroup>
                  </>
                ) : null}
                {missing.length > 0 ? (
                  <>
                    <SectionHeader title={`${t('未检测到')}（${missing.length}）`} />
                    <ListGroup>
                      {missing.map(item => (
                        <ClientListItem
                          key={item.id}
                          client={item}
                          onPick={() => setSelectedId(item.id)}
                        />
                      ))}
                    </ListGroup>
                  </>
                ) : null}
              </>
            )}

            <SectionHeader title={t('本机直连采集')} />
            <CommonCard>
              {localDirect ? (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 700 }}>{summarizeLocalDirect(localDirect)}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                        {t('读取网关所在机上绕过网关的客户端本地记录，去重后汇总入库')}
                      </div>
                    </div>
                    <CommonSwitch
                      checked={localDirect.enabled}
                      disabled={Boolean(busy)}
                      onChange={enabled => void handleLocalDirectPatch(buildLocalDirectPatch({ enabled }))}
                    />
                  </div>
                  {(localDirect.agents || []).map(agent => (
                    <div
                      key={agent.id}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 6 }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span>{agent.name || agent.id}</span>
                          <TonalChip tone={agent.detected ? 'success' : 'neutral'}>
                            {agent.detected ? t('已检测到') : t('未检测到')}
                          </TonalChip>
                          {agent.requests ? <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{t('{n} 条', { n: agent.requests })}</span> : null}
                        </div>
                        {agent.lastError ? (
                          <div style={{ fontSize: 11.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{agent.lastError}</div>
                        ) : agent.description ? (
                          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.45 }}>{agent.description}</div>
                        ) : null}
                      </div>
                      <CommonSwitch
                        checked={Boolean(agent.enabled)}
                        disabled={Boolean(busy) || !localDirect.enabled}
                        onChange={agentEnabled => void handleLocalDirectPatch(buildLocalDirectPatch({ agentId: agent.id, agentEnabled }))}
                      />
                    </div>
                  ))}
                  {localDirect.lastError ? (
                    <div style={{ fontSize: 11.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{localDirect.lastError}</div>
                  ) : null}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', paddingTop: 4 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                      {localDirect.lastSyncAt
                        ? t('上次同步 {time}', { time: formatDetectedTime(localDirect.lastSyncAt) })
                        : t('尚未同步')}
                      {localDirect.lastInserted ? ` · +${localDirect.lastInserted}` : ''}
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type='button' className='fc-btn' disabled={Boolean(busy)} onClick={() => void loadLocalDirect()}>
                        {t('刷新')}
                      </button>
                      <button
                        type='button'
                        className='fc-btn is-primary'
                        disabled={Boolean(busy) || !localDirect.enabled}
                        onClick={() => void handleLocalDirectSync()}
                      >
                        {busy === 'local-direct-sync' ? t('扫描中…') : t('立即扫描')}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                    {localDirectError || t('读取本机直连采集状态失败')}
                  </span>
                  <button type='button' className='fc-btn' onClick={() => void loadLocalDirect()}>
                    {t('重试')}
                  </button>
                </div>
              )}
            </CommonCard>

            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
              {t('状态来自客户端配置文件，已打开的会话可能需要重新加载')}
            </div>
          </div>
        </CommonScaffold>
      </div>
    )
  }

  /* ─── 详情页 ─────────────────────────────────────────────── */

  const detailBusy = Boolean(busy)
  const addReason = client.readError || client.storeError || (!client.writable ? client.supportNote : '')
  const dshTargets = client.configTargets || []

  return (
    <div className='fc-app-shell' style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'var(--fc-bg)' }}>
      <CommonScaffold
        title={client.name}
        badge={<TonalChip tone={statusTone(client)}>{client.viaGateway ? t('接入中') : detectionLabel(client)}</TonalChip>}
        onBack={() => setSelectedId('')}
        actions={
          <>
            <TonalIconButton
              icon='refresh'
              title={t('重新检测')}
              disabled={refreshing || detailBusy}
              onClick={() => void loadPanel(true)}
            />
            <TonalIconButton
              icon='plus'
              label={t('新增配置')}
              primary
              disabled={detailBusy || Boolean(addReason)}
              onClick={() => openCreate(client)}
            />
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                className='fc-list-icon-well'
                style={{ background: `hsl(${client.hue || 220} 70% 50% / 0.14)`, fontWeight: 700 }}
              >
                {client.letter || client.name.slice(0, 2).toUpperCase()}
              </span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 15, fontWeight: 700 }}>{client.name}</div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
                  {client.vendor ? <span>{client.vendor}</span> : null}
                  {client.version ? <span>{client.version}</span> : <span>{t('版本未识别')}</span>}
                  {!client.writable ? <span>{detectionLabel(client)}</span> : null}
                </div>
              </div>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
              {t('操作目标：网关所在机器')}{payload?.host?.name ? ` · ${payload.host.name}` : ''}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <TonalChip tone={client.viaGateway ? 'success' : 'neutral'}>
                {client.viaGateway ? t('接入本网关') : t('未接入本网关')}
              </TonalChip>
              {!client.detected ? <TonalChip tone='warning'>{t('尚未安装')}</TonalChip> : null}
              {client.applied.modifiedExternally ? <TonalChip tone='warning'>{t('外部修改')}</TonalChip> : null}
              {client.applied.pendingRecovery ? <TonalChip tone='warning'>{t('上次应用待恢复')}</TonalChip> : null}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type='button'
                className='fc-btn'
                disabled={detailBusy}
                onClick={() => setPathOpen(true)}
              >
                {client.id === 'dsh' ? t('选择配置目标') : t('指定配置路径')}
              </button>
              <button
                type='button'
                className='fc-btn'
                disabled={detailBusy || !client.writable || client.detected === false}
                onClick={() => void handleImport(client)}
              >
                {t('从客户端导入')}
              </button>
              {client.applied.canUndo ? (
                <button type='button' className='fc-btn' disabled={detailBusy} onClick={() => setApplyRequest({ operation: 'restore' })}>
                  {t('撤销上次应用')}
                </button>
              ) : null}
              {client.applied.canDisconnect ? (
                <button type='button' className='fc-btn' disabled={detailBusy} onClick={() => setApplyRequest({ operation: 'disconnect' })}>
                  {t('解除接入本网关')}
                </button>
              ) : null}
            </div>
          </CommonCard>

          {client.readError ? (
            <CommonCard>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--fc-danger)' }}>{t('配置文件读取失败')}</div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', wordBreak: 'break-word' }}>{client.readError}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type='button' className='fc-btn' disabled={detailBusy} onClick={() => void loadPanel(true)}>{t('重新检测')}</button>
                <button type='button' className='fc-btn' disabled={detailBusy} onClick={() => setPathOpen(true)}>{t('指定配置文件')}</button>
              </div>
            </CommonCard>
          ) : null}
          {client.storeError ? (
            <div style={errorBoxStyle}>{client.storeError}</div>
          ) : null}
          {client.applied.error ? <div style={errorBoxStyle}>{client.applied.error}</div> : null}
          {!client.writable && !client.readError && client.supportNote ? (
            <div style={warnBoxStyle}>{client.supportNote}</div>
          ) : null}
          {client.applied.pendingRecovery ? (
            <CommonCard>
              <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>{t('上次应用未完整结束，请先查看恢复预览。')}</div>
              <button type='button' className='fc-btn is-primary' style={{ alignSelf: 'flex-start' }} disabled={detailBusy} onClick={() => setApplyRequest({ operation: 'restore' })}>
                {t('撤销上次应用')}
              </button>
            </CommonCard>
          ) : null}
          {!client.detected ? (
            <div style={machineNoteStyle}>
              {t('未找到客户端程序或配置文件')}{client.writable ? ` · ${t('可先新增配置，安装后再使用')}` : ''}
            </div>
          ) : null}
          {client.applied.modifiedExternally ? (
            <div style={machineNoteStyle}>{t('客户端文件已有外部修改，自动恢复会拒绝覆盖。')}</div>
          ) : null}

          <SegmentedControl<DetailTab>
            value={tab}
            onChange={setTab}
            options={[
              { id: 'config', label: t('模型配置') },
              { id: 'prompt', label: t('提示词') },
              { id: 'skills', label: 'Skill' },
              { id: 'mcp', label: 'MCP' },
            ]}
          />

          {tab === 'config' ? (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 14, fontWeight: 700 }}>{t('配置列表')}</span>
                <TonalChip>{client.configurations.length}</TonalChip>
              </div>
              {!client.storeError && !client.configurations.length ? (
                <EmptyBlock
                  icon='spark'
                  title={t('还没有配置')}
                  description={client.writable ? t('新增一套配置后即可应用到客户端') : t('未读取到可识别的客户端配置')}
                  action={
                    client.writable ? (
                      <button type='button' className='fc-btn is-primary' disabled={detailBusy || Boolean(addReason)} onClick={() => openCreate(client)}>
                        <GlyphIcon name='plus' size={16} />
                        {t('新增配置')}
                      </button>
                    ) : null
                  }
                />
              ) : null}
              {client.configurations.map(profile => {
                const active = profileIsActive(profile)
                const status = profileStatusLabel(profile.status)
                const name = profile.name || profile.id
                const duplicateName = client.configurations.some(other => other !== profile && (other.name || other.id) === name)
                const claudeTierSummary = client.id === 'claude-code'
                  ? (['opus', 'sonnet', 'haiku', 'subagent'] as const)
                    .map(tier => {
                      const value = profile.claudeModels?.[tier]
                      if (!value) return ''
                      const label = tier === 'subagent' ? t('子 Agent') : tier[0].toUpperCase() + tier.slice(1)
                      return `${label} → ${value}`
                    })
                    .filter(Boolean)
                  : []
                const uniqueClaudeTargets = new Set(Object.values(profile.claudeModels || {}).filter(Boolean))
                const models = client.id === 'claude-code' && uniqueClaudeTargets.size > 1
                  ? claudeTierSummary
                  : profile.models.length
                    ? profile.models.map(model => model.id)
                    : profile.model
                      ? [profile.model]
                      : claudeTierSummary
                return (
                  <CommonCard key={`${profile.liveId || 'saved'}:${profile.id}`}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 14, fontWeight: 700, wordBreak: 'break-all', flex: 1, minWidth: 0 }}>{name}</span>
                      {status ? <TonalChip tone={active ? 'success' : 'neutral'}>{status}</TonalChip> : null}
                    </div>
                    {duplicateName ? <code className='fc-mono' style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>{profile.sourceId || profile.id}</code> : null}
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <code className='fc-mono' style={{ wordBreak: 'break-all' }}>{profile.baseUrl || t('客户端默认地址')}</code>
                      <span>· {kindLabel(profile.kind)}</span>
                      <span>· {protocolLabel(profile.protocol)}</span>
                    </div>
                    {models.length > 0 ? (
                      <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', wordBreak: 'break-all' }}>
                        {models.slice(0, 3).join(' · ')}{models.length > 3 ? ` · +${models.length - 3}` : ''}
                      </div>
                    ) : null}
                    {profile.note ? <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{profile.note}</div> : null}
                    {profile.validationError ? (
                      <div style={{ fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>
                        {t('请补全配置后使用')} · {profile.validationError}
                      </div>
                    ) : null}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      {!active && profile.editable ? (
                        <button
                          type='button'
                          className='fc-btn is-primary'
                          disabled={detailBusy || Boolean(profile.validationError)}
                          onClick={() => setApplyRequest({ profile, operation: 'config-use' })}
                        >
                          {configActionLabel(client, profile)}
                        </button>
                      ) : null}
                      {profile.editable ? (
                        <button type='button' className='fc-btn' disabled={detailBusy} onClick={() => setEditor({ profile, creating: false })}>
                          {t('编辑')}
                        </button>
                      ) : null}
                      {client.supportsToggle && profile.status === 'enabled' && profile.deletable ? (
                        <button
                          type='button'
                          className='fc-btn'
                          disabled={detailBusy}
                          onClick={() => setApplyRequest({ profile, operation: 'config-disable' })}
                        >
                          {t('停用')}
                        </button>
                      ) : null}
                      {profile.deletable ? (
                        <button
                          type='button'
                          className='fc-btn'
                          style={{ color: 'var(--fc-danger)' }}
                          disabled={detailBusy || Boolean(client.readError)}
                          onClick={() => setApplyRequest({ profile, operation: 'config-delete' })}
                        >
                          {t('删除')}
                        </button>
                      ) : null}
                    </div>
                  </CommonCard>
                )
              })}
              {dshTargets.length > 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
                  {t('当前生效路径')}：<code className='fc-mono'>{client.resolvedPath || client.configPath}</code>
                </div>
              ) : (
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-all' }}>
                  {t('当前生效路径')}：<code className='fc-mono'>{client.resolvedPath || client.configPath}</code>
                </div>
              )}
              {client.evidence.length > 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                  {client.evidence.map((item, index) => (
                    <div key={index}>· {item}</div>
                  ))}
                </div>
              ) : null}
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
                {client.supportNote}
              </div>
            </>
          ) : (
            <AgentResourcesView key={`${client.id}:${tab}:${client.pathOverride}:${client.configPath}`} client={client} kind={tab} />
          )}
        </div>
      </CommonScaffold>

      {editor && payload ? (
        <AgentProfileSheet
          key={`${client.id}:${editor.profile.id}:${editor.creating ? 'new' : 'edit'}`}
          client={client}
          payload={payload}
          profile={editor.profile}
          creating={editor.creating}
          onClose={() => setEditor(null)}
          onSaved={handleEditorSaved}
          onRequestApply={(draft, operation) => setApplyRequest({ profile: draft, operation, creating: editor.creating })}
        />
      ) : null}

      {applyRequest ? (
        <AgentApplySheet
          client={client}
          profile={applyRequest.profile}
          operation={applyRequest.operation}
          creating={applyRequest.creating}
          onClose={() => setApplyRequest(null)}
          onDone={handleApplyDone}
        />
      ) : null}

      {pathOpen ? (
        <AgentPathSheet client={client} onClose={() => setPathOpen(false)} onSaved={handlePathSaved} />
      ) : null}
    </div>
  )
}

function ClientListItem({ client, onPick }: { client: AgentClient; onPick: () => void }) {
  const tone = statusTone(client)
  return (
    <ListItem
      leading={
        <span
          className='fc-list-icon-well'
          style={{ background: `hsl(${client.hue || 220} 70% 50% / 0.14)`, fontWeight: 700 }}
        >
          {client.letter || client.name.slice(0, 2).toUpperCase()}
        </span>
      }
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span>{client.name}</span>
          {client.version ? (
            <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)', fontWeight: 400 }}>{client.version}</span>
          ) : null}
        </span>
      }
      subtitle={clientSubtitle(client)}
      trailing={
        <span
          style={{
            width: 9,
            height: 9,
            borderRadius: '50%',
            display: 'inline-block',
            background:
              tone === 'danger'
                ? 'var(--fc-danger, #cf222e)'
                : tone === 'warning'
                  ? 'var(--fc-warning, #d29922)'
                  : tone === 'success'
                    ? 'var(--fc-success, #1a7f37)'
                    : 'var(--fc-text-tertiary, #999)',
          }}
          aria-hidden='true'
        />
      }
      chevron
      onClick={onPick}
    />
  )
}

const machineNoteStyle: CSSProperties = {
  fontSize: 11.5,
  color: 'var(--fc-text-tertiary)',
  lineHeight: 1.5,
}

const errorBoxStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 10,
  fontSize: 12.5,
  lineHeight: 1.5,
  background: 'var(--fc-danger-bg, rgba(207,34,46,.12))',
  color: 'var(--fc-danger, #cf222e)',
  wordBreak: 'break-word',
}

const warnBoxStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 10,
  fontSize: 12.5,
  lineHeight: 1.5,
  background: 'var(--fc-warning-bg, rgba(210,153,34,.14))',
  color: 'var(--fc-text)',
  wordBreak: 'break-word',
}
