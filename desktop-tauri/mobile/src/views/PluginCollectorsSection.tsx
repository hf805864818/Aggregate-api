import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { resolveUrl } from '../core/client'
import { formatDateTime, formatNumber } from '../core/format'
import { t } from '../core/i18n'
import {
  collectorExistingRootCount,
  collectorSourceLabel,
  collectorStatus,
  collectorSummary,
  collectorUpdateFor,
  fetchLocalCollectors,
  installStoreCollector,
  setLocalCollectorEnabled,
  splitCollectorStore,
  uninstallLocalCollector,
  type CollectorStoreItem,
  type CollectorUpdate,
  type LocalCollectorPack,
  type LocalCollectorsPayload,
} from '../core/plugins-collectors'
import { describePluginStoreError, type PluginStoreFailure } from '../core/plugin-store'
import { classifyCollectorRuntime, type StoreEnvironment } from '../core/store-environment'
import { store } from '../core/store'
import {
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  ListItem,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import type { ProviderWriteProps } from './ProviderPluginsSection'

/**
 * 插件商店 → **用量采集** 栏（服务器侧 local-collectors，S-85 / S-86）。
 *
 * ── 只做服务器侧 ────────────────────────────────────────────────
 * 桌面端有两个采集范围：
 *   · `local-collectors`（服务器侧，`GET/POST /api/local-collectors*`）——网关所在机器
 *     的采集插件；手机连的就是网关，这一侧完整可管（列表 / 启停 / 安装商店包 / 更新 /
 *     卸载 / 识别目录与 Token 读数 / 更新日志）；
 *   · `client-collectors`（当前电脑本机，`/api/client-collectors*`）——只在桌面端有
 *     消费方（本机桌面进程、系统托盘、桌面文件目录都在这边），手机端没有可安装对象，
 *     明确标注「桌面专属，不适用」，不画假按钮、不调接口。
 *
 * ── 读写权限 ────────────────────────────────────────────────────
 * 读 `/api/local-collectors` 不在只读 Key 白名单里：401/403 画锁定态（与插件源管理
 * 同一套「需要管理员会话或管理员 Key」+ 登录入口），不报红字。写动作（启停 / 安装 /
 * 卸载）沿用外层的 `writeProps`：锁定态点了去登录。
 *
 * ── 数据加载 ────────────────────────────────────────────────────
 * 外层刷新按钮通过 `reloadToken` 触发重拉；动作完成后静默重拉（不闪整屏 loading）。
 * 整份负载经 `normalizeLocalCollectors` 归一，旧网关缺字段不崩。
 */

type BusyState = { key: string; kind: 'toggle' | 'install' | 'uninstall' } | null

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function packIconSrc(pack: LocalCollectorPack): string {
  if (!pack.iconUrl) return ''
  if (pack.iconUrl.startsWith('http') || pack.iconUrl.startsWith('data:')) return pack.iconUrl
  return resolveUrl(pack.iconUrl)
}

function packSourceText(pack: LocalCollectorPack): string {
  return collectorSourceLabel(pack.sourceKind, pack.sourceName, pack.signed, t)
}

function storeSourceText(item: CollectorStoreItem): string {
  return collectorSourceLabel(item.sourceKind, item.sourceName, true, t)
}

function statusChip(pack: LocalCollectorPack) {
  const status = collectorStatus(pack)
  if (status === 'disabled') return <TonalChip>{t('已停用')}</TonalChip>
  if (status === 'error') return <TonalChip tone='warning'>{t('异常')}</TonalChip>
  return <TonalChip tone='success'>{t('运行中')}</TonalChip>
}

export function PluginCollectorsSection({
  reloadToken,
  resetToken,
  writeProps,
  locked,
  onGoLogin,
  onDetailName,
  environment,
}: {
  reloadToken: number
  resetToken: number
  writeProps: (action: () => void) => ProviderWriteProps
  locked: boolean
  onGoLogin: () => void
  onDetailName: (name: string | null) => void
  environment?: StoreEnvironment
}) {
  const [payload, setPayload] = useState<LocalCollectorsPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [accessDenied, setAccessDenied] = useState(false)
  const [listError, setListError] = useState<PluginStoreFailure | null>(null)
  const [actionError, setActionError] = useState<PluginStoreFailure | null>(null)
  const [busy, setBusy] = useState<BusyState>(null)
  const [selectedPackId, setSelectedPackId] = useState<string | null>(null)
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null)
  const actionControllerRef = useRef<AbortController | null>(null)

  useEffect(
    () => () => {
      actionControllerRef.current?.abort()
      actionControllerRef.current = null
    },
    [],
  )

  const load = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) setLoading(true)
    try {
      const next = await fetchLocalCollectors(signal)
      if (signal?.aborted) return
      setPayload(next)
      setAccessDenied(false)
      setListError(null)
    } catch (error) {
      if (isAbort(error)) return
      if (signal?.aborted) return
      const failure = describePluginStoreError(error)
      if (failure.status === 401 || failure.status === 403) {
        setAccessDenied(true)
        setPayload(null)
        setListError(null)
      } else {
        setListError(failure)
      }
    } finally {
      if (!signal?.aborted && !silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load, reloadToken])

  useEffect(() => {
    setSelectedPackId(null)
    setConfirmUninstall(null)
    setActionError(null)
  }, [resetToken])

  const selected = useMemo(
    () => (selectedPackId && payload ? payload.packs.find(pack => pack.packId === selectedPackId) ?? null : null),
    [payload, selectedPackId],
  )

  useEffect(() => {
    onDetailName(selected ? selected.name : null)
  }, [selected, onDetailName])

  useEffect(() => {
    if (!selectedPackId) return
    if (loading) return
    if (payload?.packs.some(pack => pack.packId === selectedPackId)) return
    setSelectedPackId(null)
  }, [payload, loading, selectedPackId])

  const { availableStore } = useMemo(() => splitCollectorStore(payload), [payload])
  const selectedUpdate = selected ? collectorUpdateFor(payload, selected.packId) : null

  const startAction = (key: string, kind: NonNullable<BusyState>['kind']) => {
    const controller = new AbortController()
    actionControllerRef.current = controller
    setBusy({ key, kind })
    setActionError(null)
    return controller
  }

  const finishAction = (controller: AbortController) => {
    if (actionControllerRef.current === controller) actionControllerRef.current = null
    setBusy(null)
  }

  const runToggle = async (pack: LocalCollectorPack, enabled: boolean) => {
    if (locked) return onGoLogin()
    if (busy) return
    const controller = startAction(`toggle:${pack.packId}`, 'toggle')
    try {
      await setLocalCollectorEnabled(pack.packId, enabled, controller.signal)
      store.toast(
        enabled
          ? t('已启用「{name}」', { name: pack.name })
          : t('已停用「{name}」', { name: pack.name }),
        'success',
      )
      await load(undefined, true)
    } catch (error) {
      if (isAbort(error)) return
      const failure = describePluginStoreError(error)
      setActionError(failure)
      store.toast(failure.message, 'danger')
    } finally {
      finishAction(controller)
    }
  }

  const runInstall = async (id: string, name: string, update: boolean) => {
    if (locked) return onGoLogin()
    if (busy) return
    const controller = startAction(`install:${id}`, 'install')
    try {
      await installStoreCollector(id, controller.signal)
      store.toast(update ? t('已更新「{name}」', { name }) : t('本机采集插件安装成功'), 'success')
      await load(undefined, true)
      void store.refresh(true)
    } catch (error) {
      if (isAbort(error)) return
      const failure = describePluginStoreError(error)
      setActionError(failure)
      store.toast(failure.message, 'danger')
    } finally {
      finishAction(controller)
    }
  }

  const runUninstall = async (pack: LocalCollectorPack) => {
    if (locked) return onGoLogin()
    if (busy) return
    const controller = startAction(`uninstall:${pack.packId}`, 'uninstall')
    try {
      await uninstallLocalCollector(pack.packId, controller.signal)
      setConfirmUninstall(null)
      setSelectedPackId(null)
      store.toast(t('已卸载「{name}」', { name: pack.name }), 'success')
      await load(undefined, true)
      void store.refresh(true)
    } catch (error) {
      if (isAbort(error)) return
      const failure = describePluginStoreError(error)
      setActionError(failure)
      store.toast(failure.message, 'danger')
    } finally {
      finishAction(controller)
    }
  }

  const errorBlock = actionError ? (
    <div className='fc-plugin-error'>
      <GlyphIcon name='alert' size={14} />
      <div>
        <div>{actionError.message}</div>
        {actionError.detail ? <div className='fc-plugin-error-detail'>{actionError.detail}</div> : null}
        {actionError.needsLogin ? (
          <button type='button' className='fc-btn is-tonal is-sm is-pill' style={{ marginTop: 8 }} onClick={onGoLogin}>
            {t('去登录')}
          </button>
        ) : null}
      </div>
    </div>
  ) : null

  const renderDetail = (pack: LocalCollectorPack, update: CollectorUpdate | null) => {
    const pending = busy && busy.key.endsWith(pack.packId) ? busy.kind : null
    const disabled = Boolean(busy)
    const roots = pack.detectedRoots
    const runtime = classifyCollectorRuntime(pack, environment)
    const iconSrc = packIconSrc(pack)
    return (
      <>
        <div className='fc-plugin-hero'>
          <div className='fc-plugin-hero-head'>
            {iconSrc ? <img className='fc-plugin-icon is-large' src={iconSrc} alt='' /> : null}
            <span className='fc-plugin-row-name is-large'>{pack.name}</span>
            {pack.version ? <span className='fc-plugin-row-version'>v{pack.version}</span> : null}
          </div>
          <div className='fc-plugin-hero-chips'>
            <TonalChip>{packSourceText(pack)}</TonalChip>
            {statusChip(pack)}
            <TonalChip tone={runtime.tone === 'blocked' ? 'warning' : 'neutral'}>{t(runtime.label)}</TonalChip>
            {pack.signed ? <TonalChip tone='success'>{t('已验证')}</TonalChip> : null}
            {update ? (
              <TonalChip tone='warning'>
                {t('可更新 {from} → {to}', { from: pack.version, to: update.latest })}
              </TonalChip>
            ) : null}
          </div>
          {pack.description ? <div className='fc-plugin-hero-summary'>{pack.description}</div> : null}
          <div className='fc-plugin-note'>{t('运行兼容：{detail}', { detail: t(runtime.detail) })}</div>
        </div>

        <div className='fc-plugin-actions'>
          <CommonSwitch
            checked={pack.enabled}
            disabled={disabled}
            locked={locked}
            onChange={next => void runToggle(pack, next)}
          />
          {update ? (
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              disabled={disabled}
              {...writeProps(() => void runInstall(pack.packId, pack.name, true))}
            >
              {pending === 'install' ? t('更新中…') : t('更新 v{version}', { version: update.latest })}
            </button>
          ) : null}
          {confirmUninstall === pack.packId ? (
            <>
              <button
                type='button'
                className='fc-btn is-danger is-sm is-pill'
                disabled={disabled}
                {...writeProps(() => void runUninstall(pack))}
              >
                {pending === 'uninstall' ? t('卸载中…') : t('确认卸载')}
              </button>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={disabled}
                onClick={() => setConfirmUninstall(null)}
              >
                {t('取消')}
              </button>
            </>
          ) : (
            <button
              type='button'
              className='fc-btn is-danger is-sm is-pill'
              disabled={disabled}
              {...writeProps(() => setConfirmUninstall(pack.packId))}
            >
              {t('卸载')}
            </button>
          )}
        </div>

        {errorBlock}

        <CommonCard>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', rowGap: 6, columnGap: 14, fontSize: 12.5 }}>
            <span style={{ color: 'var(--fc-text-secondary)' }}>{t('已识别目录')}</span>
            <span>{collectorExistingRootCount(pack)} / {roots.length}</span>
            <span style={{ color: 'var(--fc-text-secondary)' }}>{t('累计 Token')}</span>
            <span>{formatNumber(pack.totalTokens)}</span>
            <span style={{ color: 'var(--fc-text-secondary)' }}>{t('采集请求数')}</span>
            <span>{formatNumber(pack.requests)}</span>
            <span style={{ color: 'var(--fc-text-secondary)' }}>{t('最近采集')}</span>
            <span>{pack.lastTs ? formatDateTime(pack.lastTs) : '—'}</span>
          </div>
          {roots.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {roots.map(root => (
                <div key={`${root.path}:${root.kind}`} style={{ fontSize: 12, wordBreak: 'break-all' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <GlyphIcon name={root.exists ? 'check' : 'close'} size={12} />
                    <span style={{ color: root.exists ? 'var(--fc-text)' : 'var(--fc-text-tertiary)' }}>
                      {root.path}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginLeft: 18 }}>
                    {[root.kindLabel || root.kind, root.custom ? t('自定义') : '', root.exists ? '' : t('不存在')]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className='fc-plugin-note'>{t('未检测到目录')}</div>
          )}
          {pack.lastError ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{pack.lastError}</div>
          ) : null}
        </CommonCard>

        {update?.notes ? (
          <div className='fc-plugin-readme-block'>
            <div className='fc-plugin-block-head'>
              <span className='fc-plugin-block-title'>
                <GlyphIcon name='history' size={14} />
                {t('更新日志')}
              </span>
              <span className='fc-plugin-block-count'>v{update.latest}</span>
            </div>
            <div className='fc-plugin-readme'>{update.notes}</div>
          </div>
        ) : null}

        <ListItem icon='cube' title={t('插件 ID')} subtitle={pack.packId} trailing={<span className='fc-mono'>{pack.id}</span>} />
        <ListItem icon='globe' title={t('来源')} subtitle={packSourceText(pack)} />
        {environment ? (
          <ListItem icon='activity' title={t('实际运行位置')} subtitle={`${t(environment.label)} · ${t(environment.hint)}`} />
        ) : null}
      </>
    )
  }

  const renderList = () => {
    if (accessDenied) {
      return (
        <EmptyBlock
          icon='shield'
          title={t('需要管理员会话或管理员 Key')}
          description={t('用量采集插件的管理接口只对管理员会话或管理员 Key 开放。')}
          action={
            <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={onGoLogin}>
              {t('用管理员账号登录')}
            </button>
          }
        />
      )
    }
    if (listError && !payload) {
      return (
        <EmptyBlock
          icon='alert'
          title={listError.message}
          description={listError.detail || undefined}
          action={
            <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={loading} onClick={() => void load()}>
              {t('重试')}
            </button>
          }
        />
      )
    }
    if (loading && !payload) {
      return <EmptyBlock icon='activity' title={t('正在读取用量采集插件…')} />
    }
    const data = payload
    const packs = data?.packs ?? []
    const totalCount = packs.length + availableStore.length
    return (
      <>
        {listError ? (
          <div className='fc-plugin-error'>
            <GlyphIcon name='alert' size={14} />
            <div>
              <div>{listError.message}</div>
              {listError.detail ? <div className='fc-plugin-error-detail'>{listError.detail}</div> : null}
            </div>
          </div>
        ) : null}
        {errorBlock}

        {/* S-86：当前电脑的 client-collectors 是桌面专属，手机端只做说明，不画假入口。 */}
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <span className='fc-list-icon-well'>
                <GlyphIcon name='accounts' size={18} />
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{t('本机采集（当前电脑）')}</div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.45 }}>
                  {t('安装 / 卸载当前电脑上的采集插件只在桌面端提供，手机端管理服务器侧的用量采集插件。')}
                </div>
              </div>
            </div>
            <TonalChip>{t('桌面专属，不适用')}</TonalChip>
          </div>
        </CommonCard>

        {data ? (
          <div className='fc-plugin-note' style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>{t('服务器用量采集')} · {collectorSummary(data, t)}</span>
            {!data.enabled ? <TonalChip tone='warning'>{t('采集总开关已关闭')}</TonalChip> : null}
          </div>
        ) : null}

        <SectionHeader title={t('服务器已安装')} />
        {packs.length === 0 ? (
          <div className='fc-plugin-note'>{t('服务器还没有安装用量采集插件')}</div>
        ) : (
          packs.map(pack => {
            const update = collectorUpdateFor(data, pack.packId)
            const pending = busy && busy.key.endsWith(pack.packId) ? busy.kind : null
            const disabled = Boolean(busy)
            const iconSrc = packIconSrc(pack)
            const rootCount = collectorExistingRootCount(pack)
            const runtime = classifyCollectorRuntime(pack, environment)
            return (
              <CommonCard key={pack.packId}>
                <div className='fc-plugin-row-head'>
                  {iconSrc ? (
                    <img className='fc-plugin-icon' src={iconSrc} alt='' loading='lazy' />
                  ) : (
                    <span className='fc-plugin-icon is-fallback'>
                      <GlyphIcon name='activity' size={16} />
                    </span>
                  )}
                  <span className='fc-plugin-row-name'>{pack.name}</span>
                  {pack.version ? <span className='fc-plugin-row-version'>v{pack.version}</span> : null}
                  {statusChip(pack)}
                  <TonalChip tone={runtime.tone === 'blocked' ? 'warning' : 'neutral'}>{t(runtime.label)}</TonalChip>
                  <span style={{ marginLeft: 'auto' }}>
                    <CommonSwitch
                      checked={pack.enabled}
                      disabled={disabled}
                      locked={locked}
                      onChange={next => void runToggle(pack, next)}
                    />
                  </span>
                </div>
                {pack.description ? (
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                    {pack.description}
                  </div>
                ) : null}
                <div className='fc-plugin-note'>{t('运行兼容：{detail}', { detail: t(runtime.detail) })}</div>
                <div className='fc-plugin-row-foot'>
                  <span className='fc-plugin-row-source'>{packSourceText(pack)}</span>
                  <span className='fc-plugin-row-source'>
                    {rootCount > 0
                      ? t('已识别 {n} 个目录', { n: rootCount })
                      : t('未检测到目录')}
                    {pack.totalTokens > 0 ? ` · ${formatNumber(pack.totalTokens)} Tokens` : ''}
                  </span>
                  <span className='fc-plugin-row-state'>
                    {update ? (
                      <button
                        type='button'
                        className='fc-btn is-primary is-sm is-pill'
                        disabled={disabled}
                        {...writeProps(() => void runInstall(pack.packId, pack.name, true))}
                      >
                        {pending === 'install' ? t('更新中…') : t('更新 v{version}', { version: update.latest })}
                      </button>
                    ) : null}
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      onClick={() => setSelectedPackId(pack.packId)}
                    >
                      {t('详情')}
                    </button>
                  </span>
                </div>
                {pack.lastError ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{pack.lastError}</div>
                ) : null}
                {update?.notes ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                    {t('更新日志')}：{update.notes}
                  </div>
                ) : null}
              </CommonCard>
            )
          })
        )}

        <SectionHeader title={t('商店可安装')} />
        {availableStore.length === 0 ? (
          <div className='fc-plugin-note'>{t('商店里没有可安装的用量采集插件')}</div>
        ) : (
          availableStore.map(item => {
            const pending = busy && busy.key === `install:${item.id}` ? busy.kind : null
            const disabled = Boolean(busy)
            const runtime = classifyCollectorRuntime({ installed: false }, environment)
            return (
              <CommonCard key={item.id}>
                <div className='fc-plugin-row-head'>
                  {item.icon ? (
                    <img className='fc-plugin-icon' src={item.icon} alt='' loading='lazy' />
                  ) : (
                    <span className='fc-plugin-icon is-fallback'>
                      <GlyphIcon name='cube' size={16} />
                    </span>
                  )}
                  <span className='fc-plugin-row-name'>{item.name}</span>
                  {item.version ? <span className='fc-plugin-row-version'>v{item.version}</span> : null}
                  <TonalChip tone='neutral'>{t(runtime.label)}</TonalChip>
                </div>
                {item.description ? (
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                    {item.description}
                  </div>
                ) : null}
                <div className='fc-plugin-note'>{t('运行兼容：{detail}', { detail: t(runtime.detail) })}</div>
                <div className='fc-plugin-row-foot'>
                  <span className='fc-plugin-row-source'>{storeSourceText(item)}</span>
                  <span className='fc-plugin-row-state'>
                    <button
                      type='button'
                      className='fc-btn is-primary is-sm is-pill'
                      disabled={disabled}
                      {...writeProps(() => void runInstall(item.id, item.name, false))}
                    >
                      {pending === 'install' ? t('安装中…') : t('安装')}
                    </button>
                  </span>
                </div>
                {item.notes ? (
                  <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                    {item.notes}
                  </div>
                ) : null}
              </CommonCard>
            )
          })
        )}

        {totalCount === 0 ? (
          <div className='fc-plugin-note'>{t('服务器没有已安装的采集插件，商店目录也还没有可用条目')}</div>
        ) : null}
      </>
    )
  }

  return (
    <>
      {selected ? renderDetail(selected, selectedUpdate) : renderList()}
    </>
  )
}
