// N-06：未显示账号抽屉。
//
// 列出因插件未就绪 / 未安装 / 已停用 / 加载异常 / 已改用 API 模板而暂未在列表显示的账号：
// 按原因筛选、显示保留账号数、刷新插件启动态、移除已下线旧账号、跳转插件页 / API 模板。

import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchPluginStartup, removeRetiredAccounts } from '../core/api'
import {
  hiddenFailed,
  hiddenAction,
  hiddenDetail,
  hiddenFootText,
  hiddenInFilter,
  hiddenLabel,
  hiddenLeadText,
  isReplacedByTemplate,
  allHiddenReplacedByTemplate,
  retiredRemoveConfirmText,
  type HiddenFilter,
} from '../../../ui-shared/plugin-hidden'
import type { HiddenAccountsSummary } from '../../../ui-shared/plugins'
import {
  HIDDEN_FILTERS,
  hiddenBrokenCount,
  hiddenFilterCounts,
  hiddenLoadingCount,
  hiddenOpensMissing,
  mergeHiddenWithStartup,
} from '../core/accounts-hidden'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { BottomSheet, CommonCard, EmptyBlock, TonalChip } from '../ui/components'
import { ProviderAvatar } from '../ui/icons'

const FILTER_LABELS: Record<HiddenFilter, string> = {
  all: '全部',
  loading: '待就绪',
  missing: '未安装',
  disabled: '已停用',
  broken: '加载异常',
}

export function AccountsHiddenSheet({
  open,
  hidden,
  onClose,
  onRefreshHidden,
  onChanged,
  onOpenPlugins,
  onOpenMissing,
  onOpenTemplate,
}: {
  open: boolean
  hidden: HiddenAccountsSummary
  onClose: () => void
  onRefreshHidden: () => Promise<void>
  onChanged: () => void
  onOpenPlugins: () => void
  /** 「去安装」：打开手机端「补全缺失的插件」层（带该提供商 id 聚焦）。 */
  onOpenMissing?: (providerId: string) => void
  onOpenTemplate: (item: ReturnType<typeof mergeHiddenWithStartup>['providers'][number]) => void
}) {
  const [filter, setFilter] = useState<HiddenFilter>('all')
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof fetchPluginStartup>> | null>(null)
  const [startupError, setStartupError] = useState('')
  const [startupBusy, setStartupBusy] = useState(false)
  const [removingId, setRemovingId] = useState('')
  const [confirmItem, setConfirmItem] = useState<HiddenAccountsSummary['providers'][number] | null>(null)
  const refreshRef = useRef(onRefreshHidden)
  refreshRef.current = onRefreshHidden

  const refreshStartup = async (signal?: AbortSignal) => {
    setStartupBusy(true)
    try {
      const next = await fetchPluginStartup(signal)
      if (!signal?.aborted) {
        setSnapshot(next)
        setStartupError('')
      }
    } catch (error) {
      if (!signal?.aborted) {
        setStartupError(error instanceof Error ? error.message : t('暂时无法获取插件状态'))
      }
    } finally {
      if (!signal?.aborted) setStartupBusy(false)
    }
  }

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setConfirmItem(null)
    void refreshStartup(controller.signal)
    void refreshRef.current().catch(() => {})
    const timer = window.setInterval(() => {
      if (!controller.signal.aborted) void refreshStartup(controller.signal)
    }, 5000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [open])

  const merged = useMemo(() => mergeHiddenWithStartup(hidden, snapshot), [hidden, snapshot])
  const onlyRetired = allHiddenReplacedByTemplate(merged.providers)
  const activeFilter: HiddenFilter = onlyRetired ? 'all' : filter
  const counts = useMemo(() => hiddenFilterCounts(merged), [merged])
  const shown = merged.providers.filter(item => hiddenInFilter(item, activeFilter))
  const loadingCount = hiddenLoadingCount(merged)
  const brokenCount = hiddenBrokenCount(merged)

  const handleRemove = async (item: HiddenAccountsSummary['providers'][number]) => {
    if (removingId) return
    setRemovingId(item.id)
    try {
      await removeRetiredAccounts(item.id)
      store.toast(t('✅ 已移除 {name} 旧账号', { name: t(item.label) }), 'success')
      setConfirmItem(null)
      await refreshRef.current().catch(() => {})
      onChanged()
      void refreshStartup()
    } catch (error) {
      store.toast(
        t('移除失败：{message}', { message: error instanceof Error ? error.message : String(error) }),
        'danger',
      )
    } finally {
      setRemovingId('')
    }
  }

  return (
    <BottomSheet
      open={open}
      title={t('未显示的账号')}
      onClose={onClose}
      actions={
        <button
          type='button'
          className='fc-btn is-sm is-tonal'
          disabled={startupBusy}
          onClick={() => {
            void refreshStartup()
            void refreshRef.current().catch(() => {})
          }}
        >
          {startupBusy ? t('刷新中…') : t('刷新状态')}
        </button>
      }
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>
            {t('知道了')}
          </button>
          {!onlyRetired ? (
            <button type='button' className='fc-btn is-primary' style={{ flex: 1 }} onClick={onOpenPlugins}>
              {t('去「插件」页')}
            </button>
          ) : null}
        </div>
      }
    >
      <CommonCard>
        <div style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--fc-text-secondary)' }}>
          {hiddenLeadText(merged.providers, merged.total, t)}
        </div>
        {loadingCount > 0 ? (
          <div role='status' style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
            {t('正在加载 · {n} 家提供商的账号暂未显示，就绪后自动恢复。', { n: loadingCount })}
          </div>
        ) : null}
        {startupError && !onlyRetired ? (
          <div role='status' style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
            {t('暂时无法获取插件状态，显示上次结果；这不代表插件启动失败。')}
            <button
              type='button'
              className='fc-btn is-sm is-tonal'
              style={{ marginLeft: 8 }}
              disabled={startupBusy}
              onClick={() => void refreshStartup()}
            >
              {t('刷新状态')}
            </button>
          </div>
        ) : null}
        {merged.total > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <TonalChip tone={brokenCount > 0 ? 'warning' : 'neutral'}>
              {t('共 {n} 个账号暂未显示', { n: merged.total })}
            </TonalChip>
            <TonalChip tone='neutral'>{t('{n} 家提供商', { n: merged.providers.length })}</TonalChip>
          </div>
        ) : null}
      </CommonCard>

      {!onlyRetired ? (
        <div className='fc-filter-bar' style={{ flexWrap: 'wrap' }}>
          {HIDDEN_FILTERS.map(id => (
            <button
              key={id}
              type='button'
              className={`fc-filter-pill ${activeFilter === id ? 'is-active' : ''}`}
              onClick={() => setFilter(id)}
            >
              <span>{t(FILTER_LABELS[id])}</span>
              <span style={{ opacity: 0.72 }}>{counts[id]}</span>
            </button>
          ))}
        </div>
      ) : null}

      {merged.providers.length === 0 ? (
        <EmptyBlock icon='eye' title={t('当前没有未显示的账号')} />
      ) : shown.length === 0 ? (
        <EmptyBlock icon='eye' title={t('这一类现在没有账号')} />
      ) : (
        shown.map(item => {
          const replaced = isReplacedByTemplate(item)
          const failed = hiddenFailed(item)
          const confirming = confirmItem?.id === item.id
          return (
            <CommonCard key={item.id}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <ProviderAvatar provider={item.id} size={36} />
                <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <span style={{ fontSize: 14, fontWeight: 700 }}>{t(item.label)}</span>
                    <TonalChip tone={failed ? 'warning' : replaced ? 'neutral' : 'neutral'}>
                      {hiddenLabel(item, t)}
                    </TonalChip>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                    {t('保留 {n} 个账号', { n: item.count })}
                    {' · '}
                    {hiddenDetail(item, t, snapshot?.now)}
                  </div>
                  {!confirming ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                      {replaced ? (
                        <button
                          type='button'
                          className='fc-btn is-sm is-tonal'
                          onClick={() => onOpenTemplate(item)}
                        >
                          {hiddenAction(item, t)}
                        </button>
                      ) : (
                        <button
                          type='button'
                          className='fc-btn is-sm is-tonal'
                          onClick={() => {
                            if (onOpenMissing && hiddenOpensMissing(item)) onOpenMissing(item.id)
                            else onOpenPlugins()
                          }}
                        >
                          {hiddenAction(item, t)}
                        </button>
                      )}
                      {replaced ? (
                        <button
                          type='button'
                          className='fc-btn is-sm'
                          disabled={Boolean(removingId)}
                          onClick={() => setConfirmItem(item)}
                        >
                          {removingId === item.id ? t('移除中…') : t('移除')}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
              {confirming ? (
                <div
                  className='fc-inner-block'
                  style={{ display: 'flex', flexDirection: 'column', gap: 8, borderColor: 'var(--fc-warning)' }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.5 }}>
                    {retiredRemoveConfirmText(item, t)}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type='button'
                      className='fc-btn is-sm'
                      style={{ flex: 1 }}
                      disabled={Boolean(removingId)}
                      onClick={() => setConfirmItem(null)}
                    >
                      {t('取消')}
                    </button>
                    <button
                      type='button'
                      className='fc-btn is-sm is-danger'
                      style={{ flex: 1 }}
                      disabled={Boolean(removingId)}
                      onClick={() => void handleRemove(item)}
                    >
                      {removingId === item.id ? t('移除中…') : t('移除')}
                    </button>
                  </div>
                </div>
              ) : null}
            </CommonCard>
          )
        })
      )}

      {merged.providers.length > 0 ? (
        <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)', padding: '0 2px' }}>
          {hiddenFootText(merged.providers, t)}
        </div>
      ) : null}
    </BottomSheet>
  )
}
