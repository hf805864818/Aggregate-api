import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../core/i18n'
import { describePluginStoreError, type PluginStoreFailure } from '../core/plugin-store'
import {
  bindProviderAlias,
  bindScriptAlias,
  fetchMissingPluginsPayload,
  installMissingPluginItem,
  isUnconfirmedMissingInstallError,
} from '../core/plugins-missing'
import {
  aliasTargetOptions,
  missingPluginItems,
  pluginBatchItems,
  scopedMissingPlugins,
  unresolvedProviderSummary,
  type AliasTargetOption,
  type MissingPluginResult,
  type PluginBatchItem,
} from '../core/plugins-missing-model'
import { needsScriptTrustConfirm } from '../core/provider-plugins'
import { pushBackHandler, store } from '../core/store'
import { CommonScaffold, EmptyBlock, TonalChip } from '../ui/components'
import { useConfirm } from '../ui/confirm-dialog'
import { GlyphIcon } from '../ui/icons'

/**
 * 手机端「补全缺失的插件」整屏层（对齐桌面 `ui-shared/plugins-missing.tsx`）。
 *
 * ── 数据 ────────────────────────────────────────────────────────
 * `fetchMissingPluginsPayload` 并行读 `/api/plugins?scope=installed` 与
 * `scope=store` 并合并；`pluginBatchItems` + `missingPluginItems` 算出
 * `{ required, bindable, unresolved }`，判定与桌面 `ui-shared/plugins-batch-items.ts`
 * 同一套（见 `core/plugins-missing-model.ts`）。
 *
 * ── 安装 ────────────────────────────────────────────────────────
 * 底部主按钮对选中项**顺序**执行：pack → `/api/plugins/install-from-release` 并轮询
 * `/api/plugins/progress`；script → `/api/plugins/scripts/install` 并轮询
 * `scripts.operation`。单项失败只标记该项，不中断其它项；全部跑完后重拉列表，
 * 通过 `onChanged` 通知父层刷新账号 / 隐藏账号 / 插件目录。
 *
 * ── 关联恢复 ────────────────────────────────────────────────────
 * 两种路径：
 *   · `bindable`（`scripts.identities` 精确映射 / 冲突派生名的脚本包别名）：先走桌面同源
 *     接口 `POST /api/plugins/scripts/change` `{ id, action: 'bind_alias', original, alias }`
 *     （会写入身份注册表，重装 / 升级后别名仍保留）；失败时回退到通用接口
 *     `POST /api/plugins/provider-alias` `{ from: 隐藏 provider id, to: 目标 provider id, packageId }`。
 *   · `unresolved`（目录里找不到可安装插件的未知 provider id，如 `phanthycode-plugin`）：
 *     由用户从「已安装且有 providers 的插件」里选一个目标，走
 *     `POST /api/plugins/provider-alias`，把 `from` 下全部账号重映射到 `to`。
 */

type ItemState = {
  state: 'waiting' | 'working' | 'done' | 'failed'
  message?: string
}

type BusyBind = string

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  return String(error || '')
}

/** 关联失败文案：400 等业务拒绝保留服务端原文（如「目标下已有同身份账号」），其余按错误族给指引。 */
function aliasErrorText(error: unknown): string {
  const failure = describePluginStoreError(error)
  if (
    failure.detail &&
    (failure.kind === 'bad-request' ||
      failure.kind === 'conflict' ||
      failure.kind === 'action-failed' ||
      failure.kind === 'not-found' ||
      failure.kind === 'unknown')
  ) {
    return t('关联失败：{reason}', { reason: failure.detail })
  }
  return failure.message || t('插件操作失败，请稍后重试')
}

export function PluginsMissingSheet({
  open,
  onClose,
  onBack,
  focusProvider,
  onChanged,
}: {
  open: boolean
  onClose: () => void
  /** 外层按住返回键时的回调；缺省回落到 onClose。 */
  onBack?: () => void
  /** 从「未显示账号」的某个提供商点「去安装」进来时，只筛这一项相关的缺失项。 */
  focusProvider?: string
  /** 安装 / 关联成功后通知父层刷新账号、隐藏账号与插件目录。 */
  onChanged?: () => void
}) {
  const [payload, setPayload] = useState<Record<string, any> | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<PluginStoreFailure | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [running, setRunning] = useState(false)
  const [itemStates, setItemStates] = useState<Record<string, ItemState>>({})
  const [actionError, setActionError] = useState('')
  const [bindingKey, setBindingKey] = useState<BusyBind>('')
  const [aliasTargets, setAliasTargets] = useState<Record<string, string>>({})
  const runControllerRef = useRef<AbortController | null>(null)
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  /** 脚本信任二次确认（第三方 Magpie 脚本安装前，与 ProviderPluginsSection 同款弹层）。 */
  const { confirm, dialog: confirmDialog } = useConfirm()
  const confirmingRef = useRef(false)

  const load = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) setLoading(true)
    try {
      const next = await fetchMissingPluginsPayload(signal)
      if (signal?.aborted) return
      setPayload(next)
      setLoadError(null)
    } catch (error) {
      if (isAbort(error) || signal?.aborted) return
      setLoadError(describePluginStoreError(error))
    } finally {
      if (!signal?.aborted && !silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) {
      runControllerRef.current?.abort()
      runControllerRef.current = null
      setItemStates({})
      setActionError('')
      setBindingKey('')
      setAliasTargets({})
      setRunning(false)
      return
    }
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [open, load])

  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  })
  useEffect(() => {
    if (!open) return undefined
    return pushBackHandler(() => (onBack ?? onCloseRef.current)())
  }, [open, onBack])

  const rows = useMemo(() => pluginBatchItems(payload, t), [payload])
  const missing: MissingPluginResult = useMemo(
    () => missingPluginItems(payload, rows, t),
    [payload, rows],
  )
  const targets: AliasTargetOption[] = useMemo(() => aliasTargetOptions(rows), [rows])

  const focusActive = Boolean((focusProvider || '').trim())
  const scoped = useMemo(() => scopedMissingPlugins(missing, focusProvider), [missing, focusProvider])

  const required = scoped.required
  const bindable = scoped.bindable
  const unresolved = scoped.unresolved
  const unresolvedRows = useMemo(() => unresolvedProviderSummary(unresolved), [unresolved])

  const knownKeysRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    const valid = new Set(required.map(item => item.key))
    const newlyInstallable = required
      .filter(item => !knownKeysRef.current.has(item.key) && item.installable && !item.active)
      .map(item => item.key)
    knownKeysRef.current = valid
    setSelected(previous => {
      const next = new Set([...previous].filter(key => valid.has(key)))
      newlyInstallable.forEach(key => next.add(key))
      return next
    })
  }, [required])

  const selectable = required.filter(item => item.installable && !item.active)
  const picked = required.filter(item => selected.has(item.key) && item.installable && !item.active)
  const pickedAccounts = picked.reduce((sum, item) => sum + item.accounts, 0)
  const allSelected = selectable.length > 0 && selectable.every(item => selected.has(item.key))

  const toggleAll = () => {
    if (running) return
    setSelected(allSelected ? new Set() : new Set(selectable.map(item => item.key)))
  }

  const toggleOne = (key: string) => {
    if (running) return
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const runInstall = async () => {
    if (running || picked.length === 0) return
    // 第三方（非官方 / 非推荐档位）Magpie 脚本安装前必须先过信任二次确认。
    const riskyScripts = picked.filter(item =>
      needsScriptTrustConfirm({
        source: item.kind === 'script' ? 'magpie' : '',
        publisher: item.publisher,
      }),
    )
    if (riskyScripts.length > 0) {
      if (confirmingRef.current) return
      confirmingRef.current = true
      try {
        const origins = Array.from(
          new Set(
            riskyScripts.flatMap(item => {
              const raw = item.recommendation?.origins ?? item.script?.origins
              return Array.isArray(raw)
                ? raw.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
                : []
            }),
          ),
        )
        const lines = [
          t('脚本不是安全沙箱，可以访问网关所在电脑的文件和网络。不要安装来历不明的插件。'),
          origins.length > 0
            ? t('该脚本声明可访问的联网域名：{origins}', { origins: origins.join(t('、')) })
            : t('该脚本未声明联网域名白名单，运行时可能访问网关所在电脑的本地数据与网络。'),
          t('Magpie 官方和社区插件均通过兼容方式接入 Agent2API，不保证 100% 可用。'),
          t('我信任本次所选脚本插件的来源，并允许它们在网关电脑上运行。'),
        ]
        const trusted = await confirm({
          title: t('确认安装脚本插件'),
          message: `${riskyScripts.map(item => item.name).join(t('、'))}\n\n${lines.join('\n\n')}`,
          confirmLabel: t('继续安装'),
          cancelLabel: t('取消'),
          danger: true,
        })
        if (!trusted) return
      } finally {
        confirmingRef.current = false
      }
    }
    if (running) return
    setRunning(true)
    setActionError('')
    const controller = new AbortController()
    runControllerRef.current = controller
    setItemStates(prev => {
      const next = { ...prev }
      for (const item of picked) next[item.key] = { state: 'waiting' }
      return next
    })
    let ok = 0
    let failed = 0
    let paused = false
    for (const item of picked) {
      if (controller.signal.aborted) break
      setItemStates(prev => ({ ...prev, [item.key]: { state: 'working', message: t('正在处理…') } }))
      try {
        await installMissingPluginItem(item, controller.signal)
        ok += 1
        setItemStates(prev => ({ ...prev, [item.key]: { state: 'done', message: t('已安装') } }))
      } catch (error) {
        if (isAbort(error)) break
        if (isUnconfirmedMissingInstallError(error)) {
          // 后台仍在安装 / 等待无关或超时：继续装下一项只会叠出更多不确定状态。
          paused = true
          const message = t('网络/后台安装未确认，已暂停，刷新后可继续')
          setActionError(message)
          setItemStates(prev => ({
            ...prev,
            [item.key]: { state: 'failed', message: errorMessage(error) || message },
          }))
          break
        }
        failed += 1
        const message = errorMessage(error) || t('插件操作失败，请稍后重试')
        setItemStates(prev => ({ ...prev, [item.key]: { state: 'failed', message } }))
      }
    }
    if (controller.signal.aborted) {
      setRunning(false)
      runControllerRef.current = null
      return
    }
    try {
      await load(undefined, true)
    } catch {
      /* 重拉失败不回滚已完成的安装结果 */
    }
    onChangedRef.current?.()
    void store.refresh(true)
    if (paused) {
      const pausedText = t('网络/后台安装未确认，已暂停，刷新后可继续')
      store.toast(
        ok > 0 ? `${pausedText}${t('（已成功 {ok} 个）', { ok })}` : pausedText,
        'danger',
      )
    } else {
      store.toast(
        failed > 0
          ? t('安装完成：成功 {ok} 个，失败 {failed} 个', { ok, failed })
          : t('已安装 {ok} 个插件', { ok }),
        failed > 0 ? 'danger' : 'success',
      )
    }
    setRunning(false)
    runControllerRef.current = null
  }

  const runBind = async (
    packageId: string,
    original: string,
    alias: string,
    targetProvider: string,
    displayName: string,
  ) => {
    const key = `${packageId}:${alias}`
    if (bindingKey || running) return
    setBindingKey(key)
    setActionError('')
    try {
      let restored: number | null = null
      try {
        await bindScriptAlias(packageId, original, alias)
      } catch (primaryError) {
        if (isAbort(primaryError)) return
        if (!targetProvider || targetProvider === alias) throw primaryError
        // bind_alias 不受理时的回退：通用接口直接把隐藏账号重映射到已安装脚本包的 provider。
        const result = await bindProviderAlias(alias, targetProvider, undefined, packageId)
        restored = result.moved > 0 ? result.moved : result.accounts.length
      }
      store.toast(
        restored === null
          ? t('已关联恢复「{name}」', { name: displayName })
          : t('已恢复 {count} 个账号', { count: restored }),
        'success',
      )
      await load(undefined, true)
      onChangedRef.current?.()
      void store.refresh(true)
    } catch (error) {
      if (isAbort(error)) return
      setActionError(aliasErrorText(error))
    } finally {
      setBindingKey('')
    }
  }

  const runProviderBind = async (providerId: string, count: number) => {
    const selected = aliasTargets[providerId] || ''
    const option = targets.find(item => item.value === selected)
    if (!option) return
    const key = `provider:${providerId}`
    if (bindingKey || running) return
    setBindingKey(key)
    setActionError('')
    try {
      const result = await bindProviderAlias(providerId, option.value, undefined, option.packageId)
      const restored = result.moved > 0 ? result.moved : result.accounts.length || count
      store.toast(t('已恢复 {count} 个账号', { count: restored }), 'success')
      setAliasTargets(prev => {
        const next = { ...prev }
        delete next[providerId]
        return next
      })
      await load(undefined, true)
      onChangedRef.current?.()
      void store.refresh(true)
    } catch (error) {
      if (isAbort(error)) return
      setActionError(aliasErrorText(error))
    } finally {
      setBindingKey('')
    }
  }

  const renderRequiredRow = (item: PluginBatchItem) => {
    const state = itemStates[item.key]
    const disabled = running || !item.installable || item.active
    return (
      <div key={item.key} className='fc-plugin-row' style={{ cursor: 'default' }}>
        <div className='fc-plugin-row-head' style={{ alignItems: 'flex-start' }}>
          <input
            type='checkbox'
            checked={selected.has(item.key)}
            disabled={disabled}
            aria-label={t('选择插件 {name}', { name: item.name })}
            style={{ marginTop: 3, width: 18, height: 18, flex: 'none' }}
            onChange={() => toggleOne(item.key)}
          />
          {item.icon ? (
            <img className='fc-plugin-icon' src={item.icon} alt='' loading='lazy' />
          ) : (
            <span className='fc-plugin-icon is-fallback'>
              <GlyphIcon name='cube' size={16} />
            </span>
          )}
          <span className='fc-plugin-row-name'>{item.name}</span>
          {item.version ? <span className='fc-plugin-row-version'>v{item.version}</span> : null}
        </div>
        <div className='fc-plugin-row-summary'>
          {item.sourceLabel} · {item.version || t('暂未发布')}
        </div>
        {item.kind === 'script' && item.source ? (
          <div className='fc-plugin-row-summary fc-mono' style={{ wordBreak: 'break-all' }}>
            {item.source}
          </div>
        ) : null}
        {item.required ? (
          <div style={{ fontSize: 12, color: 'var(--fc-warning)', marginTop: 4 }}>
            {item.accounts
              ? t('{count} 个账号等待插件恢复', { count: item.accounts })
              : t('插件文件缺失，请重新安装')}
          </div>
        ) : null}
        {item.reason ? (
          <div className='fc-plugin-row-summary'>{item.reason}</div>
        ) : null}
        <div className='fc-plugin-row-foot'>
          {item.active || state?.state === 'working' ? (
            <TonalChip tone='primary'>{t('正在处理…')}</TonalChip>
          ) : state?.state === 'done' ? (
            <TonalChip tone='success'>{t('已安装')}</TonalChip>
          ) : state?.state === 'failed' ? (
            <TonalChip tone='warning'>{t('安装失败')}</TonalChip>
          ) : !item.installable ? (
            <TonalChip>{t('暂不可安装')}</TonalChip>
          ) : null}
          {item.size ? (
            <span className='fc-plugin-row-source'>{(item.size / 1048576).toFixed(1)} MiB</span>
          ) : null}
        </div>
        {state?.state === 'failed' && state.message ? (
          <div className='fc-plugin-error' style={{ marginTop: 6 }}>
            <GlyphIcon name='alert' size={14} />
            <div>{state.message}</div>
          </div>
        ) : null}
      </div>
    )
  }

  const renderBody = () => {
    if (loadError && !payload) {
      return (
        <EmptyBlock
          icon='alert'
          title={loadError.message}
          description={loadError.detail || undefined}
          action={
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={loading}
              onClick={() => void load()}
            >
              {t('重试')}
            </button>
          }
        />
      )
    }
    if (loading && !payload) {
      return <EmptyBlock icon='cube' title={t('正在读取缺失的插件…')} />
    }
    const empty = required.length === 0 && bindable.length === 0 && unresolved.length === 0
    return (
      <>
        <div className='fc-plugin-note'>
          {t('安装并成功加载后，现有账号和原有计划会自动恢复。')}
        </div>

        {loadError && payload ? (
          <div className='fc-plugin-error'>
            <GlyphIcon name='alert' size={14} />
            <div>{loadError.message}</div>
          </div>
        ) : null}

        {unresolved.length > 0 ? (
          <>
            <div className='fc-plugin-error' style={{ borderColor: 'var(--fc-warning)' }}>
              <GlyphIcon name='alert' size={14} />
              <div>
                {t('以下提供商暂未找到对应的可安装插件：{names}', {
                  names: unresolvedRows.map(item => item.label).join(t('、')),
                })}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {unresolvedRows.map(item => {
                const key = `provider:${item.id}`
                const busy = bindingKey === key
                const selected = aliasTargets[item.id] || ''
                const disabled = running || Boolean(bindingKey) || !selected || targets.length === 0
                return (
                  <div key={item.id} className='fc-plugin-row' style={{ cursor: 'default' }}>
                    <div className='fc-plugin-row-head'>
                      <span className='fc-plugin-icon is-fallback'>
                        <GlyphIcon name='alert' size={16} />
                      </span>
                      <span className='fc-plugin-row-name'>
                        {item.label}（{t('{count} 个账号', { count: item.count })}）
                      </span>
                    </div>
                    <div className='fc-plugin-row-summary fc-mono' style={{ wordBreak: 'break-all' }}>
                      {item.id}
                    </div>
                    <div style={{ marginTop: 8 }}>
                      <select
                        className='fc-input'
                        style={{ width: '100%' }}
                        value={selected}
                        disabled={running || Boolean(bindingKey) || targets.length === 0}
                        aria-label={t('关联到已安装插件…')}
                        onChange={event =>
                          setAliasTargets(prev => ({ ...prev, [item.id]: event.target.value }))
                        }
                      >
                        <option value=''>
                          {targets.length > 0 ? t('关联到已安装插件…') : t('没有可关联的已安装插件')}
                        </option>
                        {targets.map(option => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className='fc-plugin-row-foot'>
                      <button
                        type='button'
                        className='fc-btn is-tonal is-sm is-pill'
                        disabled={disabled}
                        onClick={() => void runProviderBind(item.id, item.count)}
                      >
                        {busy ? t('正在关联…') : t('关联恢复')}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        ) : null}

        {actionError ? (
          <div className='fc-plugin-error'>
            <GlyphIcon name='alert' size={14} />
            <div>{actionError}</div>
          </div>
        ) : null}

        {bindable.length > 0 ? (
          <>
            <div className='fc-plugin-note'>
              {t('以下同步账号的提供商标识与本机已安装插件不一致，确认属于同一插件后可直接关联恢复：')}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {bindable.map(entry =>
                entry.candidates.map(candidate => {
                  const key = `${candidate.packageId}:${entry.provider.id}`
                  const busy = bindingKey === key
                  return (
                    <div key={key} className='fc-plugin-row' style={{ cursor: 'default' }}>
                      <div className='fc-plugin-row-head'>
                        {candidate.icon ? (
                          <img className='fc-plugin-icon' src={candidate.icon} alt='' loading='lazy' />
                        ) : (
                          <span className='fc-plugin-icon is-fallback'>
                            <GlyphIcon name='cube' size={16} />
                          </span>
                        )}
                        <span className='fc-plugin-row-name'>{candidate.name}</span>
                      </div>
                      <div className='fc-plugin-row-summary'>
                        {candidate.sourceLabel} · {t(entry.provider.label)}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--fc-warning)', marginTop: 4 }}>
                        {t('{count} 个账号等待插件恢复', { count: entry.provider.count })}
                      </div>
                      <div className='fc-plugin-row-foot'>
                        <button
                          type='button'
                          className='fc-btn is-tonal is-sm is-pill'
                          disabled={running || Boolean(bindingKey) || candidate.active}
                          onClick={() =>
                            void runBind(
                              candidate.packageId,
                              candidate.original,
                              entry.provider.id,
                              candidate.current,
                              candidate.name,
                            )
                          }
                        >
                          {busy ? t('正在关联…') : t('关联恢复')}
                        </button>
                      </div>
                    </div>
                  )
                }),
              )}
            </div>
          </>
        ) : null}

        {required.length > 0 ? (
          <>
            <div className='fc-plugin-entry-row' style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <span className='fc-plugin-note'>
                {t('已选 {count} 个插件', { count: picked.length })}
                {pickedAccounts > 0 ? ` · ${t('{count} 个账号等待恢复', { count: pickedAccounts })}` : ''}
              </span>
              {selectable.length > 0 ? (
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={running}
                  onClick={toggleAll}
                >
                  {allSelected ? t('取消全选') : t('全选')}
                </button>
              ) : null}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {required.map(renderRequiredRow)}
            </div>
          </>
        ) : null}

        {empty ? (
          focusActive ? (
            <EmptyBlock
              icon='cube'
              title={t('未找到与该提供商相关的缺失插件')}
              description={t('该提供商的账号可能已经恢复，或缺失原因不是插件未安装。')}
            />
          ) : (
            <EmptyBlock icon='cube' title={t('没有缺失的插件')} />
          )
        ) : null}

        {running ? (
          <div className='fc-plugin-note'>{t('正在安装所选插件，请稍候…')}</div>
        ) : null}
      </>
    )
  }

  if (!open) return null

  const scaffold = (
    <div className='fc-plugin-sources-overlay'>
      <CommonScaffold title={t('补全缺失的插件')} onBack={onBack ?? onClose}>
        {renderBody()}
      </CommonScaffold>
      {required.length > 0 || picked.length > 0 ? (
        <div style={{ position: 'sticky', bottom: 0, padding: '12px 16px', background: 'var(--fc-bg-elevated, var(--fc-bg))', borderTop: '1px solid var(--fc-divider, rgba(127,127,127,0.18))' }}>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ width: '100%' }}
            disabled={running || picked.length === 0}
            onClick={() => void runInstall()}
          >
            {running
              ? t('正在安装…')
              : t('安装所选（{count}）', { count: picked.length })}
          </button>
        </div>
      ) : null}
      {confirmDialog}
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(scaffold, document.body) : scaffold
}
