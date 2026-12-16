import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  fetchAccounts,
  fetchCustomProviders,
  fetchUsageSnapshot,
  queryAccounts,
  refreshExpiringAccounts,
  setAccountEnabled,
  type Account,
  type AccountQueryCounts,
  type AccountQueryGroup,
  type AccountStatusFilter,
  type UsageRow,
} from '../core/api'
import { formatRelativeTime, formatUsageNumber, providerDisplayName, syncProviderLabels } from '../core/format'
import { t } from '../core/i18n'
import { limiterBadgeOf, type LimiterSnapshot } from '../core/account-limiter'
import { serverIdentity } from '../core/servers'
import { useAccountListPrefs } from '../core/settings-account-prefs'
import {
  displayAccountName,
  selectGroupTotalAccounts,
  summarizeGroupBalance,
  type UsageBalanceInput,
} from '../core/settings-misc'
import { usageDisplayOf } from '../core/usage'
import { store, useStore } from '../core/store'
import {
  CommonScaffold,
  CommonSwitch,
  EmptyBlock,
  RecordCard,
  SearchField,
  SectionHeader,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import {
  AccountsFilterSheet,
  activeAdvancedFilterCount,
  DEFAULT_ACCOUNT_FILTERS,
  type AccountFilters,
} from './AccountsFilterSheet'

const PAGE_SIZE = 50

const QUICK_FILTERS: ReadonlyArray<{ id: AccountStatusFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'enabled', label: '已启用' },
  { id: 'limited', label: '限流中' },
  { id: 'relogin', label: '需重登' },
]

export function isAccountBalancePaused(acc: Account): boolean {
  const entry = acc.routingCooldowns?.['@account']
  return entry?.kind === 'balance' && Boolean(entry.resetAt && entry.resetAt > Date.now())
}

export function isAccountRateLimited(acc: Account): boolean {
  const now = Date.now()
  if (acc.upstreamCooldownUntil && acc.upstreamCooldownUntil > now) return true
  if (acc.providerCooldown?.resetAt && acc.providerCooldown.resetAt > now) return true
  const checks = [acc.rateLimits, acc.routingCooldowns]
  for (const map of checks) {
    if (!map) continue
    for (const info of Object.values(map)) {
      if (info?.resetAt && info.resetAt > now) return true
    }
  }
  return false
}

export function accountTitle(acc: Account): string {
  return (
    acc.name?.trim() ||
    acc.displayName?.trim() ||
    acc.nickname?.trim() ||
    acc.email?.trim() ||
    acc.id
  )
}

export function AccountsView() {
  const { server, session, revision, navTabs, sheet } = useStore()
  const accountPrefs = useAccountListPrefs()
  const [accounts, setAccounts] = useState<Account[]>(() => session?.accounts?.accounts || [])
  const [counts, setCounts] = useState<AccountQueryCounts | null>(null)
  const [groups, setGroups] = useState<AccountQueryGroup[]>([])
  const [currentId, setCurrentId] = useState<string | null>(
    () => session?.accounts?.currentAccountId || null,
  )
  const [currentByProvider, setCurrentByProvider] = useState<Record<string, string | null>>(
    () => session?.accounts?.currentAccountIds || {},
  )
  const [usageMap, setUsageMap] = useState<Record<string, UsageRow>>({})
  const [limiterSnapshot, setLimiterSnapshot] = useState<LimiterSnapshot>({})
  const [keyword, setKeyword] = useState('')
  const [filters, setFilters] = useState<AccountFilters>(DEFAULT_ACCOUNT_FILTERS)
  const [filterOpen, setFilterOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [refreshingTokens, setRefreshingTokens] = useState(false)
  const [matchedTotal, setMatchedTotal] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const longPressTimer = useRef<number | null>(null)
  const longPressStart = useRef<{ x: number; y: number } | null>(null)
  const longPressFired = useRef(false)
  const prevSheetKind = useRef<string | null>(null)

  // 批量操作面板关闭后退出多选并清空选择（成功完成 / 用户取消都一致）。
  useEffect(() => {
    const prev = prevSheetKind.current
    const next = sheet?.kind ?? null
    prevSheetKind.current = next
    if (prev === 'accounts-batch' && next !== 'accounts-batch') {
      setSelectionMode(false)
      setSelectedIds(new Set())
    }
  }, [sheet])

  useEffect(
    () => () => {
      if (longPressTimer.current !== null) window.clearTimeout(longPressTimer.current)
    },
    [],
  )

  const queryPayload = (offset: number) => ({
    q: keyword.trim() || undefined,
    status: filters.status,
    providers: filters.providers.length ? filters.providers : undefined,
    expiry: filters.expiry,
    usage: filters.usage,
    offset,
    pageSize: PAGE_SIZE,
  })

  const loadAccounts = async (signal?: AbortSignal) => {
    const id = serverIdentity()
    if (!server?.base) return
    try {
      const [qRes, customRes] = await Promise.all([
        queryAccounts(queryPayload(0), signal).catch(() => null),
        fetchCustomProviders(signal).catch(() => null),
      ])
      const baseRes = qRes?.accounts ? null : await fetchAccounts(signal).catch(() => null)
      if (serverIdentity() !== id) return
      if (qRes?.providers) syncProviderLabels(qRes.providers)
      if (baseRes?.providers) syncProviderLabels(baseRes.providers)
      if (session?.accounts?.providers) syncProviderLabels(session.accounts.providers)
      if (customRes?.providers) syncProviderLabels(customRes.providers)
      if (qRes?.accounts) {
        setAccounts(qRes.accounts)
        setMatchedTotal(
          typeof qRes.displayTotal === 'number'
            ? qRes.displayTotal
            : typeof qRes.total === 'number'
              ? qRes.total
              : qRes.accounts.length,
        )
        if (qRes.currentAccountId !== undefined) setCurrentId(qRes.currentAccountId)
        if (qRes.currentAccountIds) setCurrentByProvider(qRes.currentAccountIds)
        if (qRes.counts) {
          const st = { ...qRes.counts.status }
          if (!st.enabled && !keyword.trim() && typeof qRes.summary?.enabled === 'number') {
            st.enabled = qRes.summary.enabled
          }
          if (!st.disabled && !keyword.trim() && typeof qRes.summary?.disabled === 'number') {
            st.disabled = qRes.summary.disabled
          }
          setCounts({ ...qRes.counts, status: st })
        } else {
          setCounts(null)
        }
        const labelById = new Map<string, string>()
        for (const p of session?.accounts?.providers || []) {
          if (p.id && p.label) labelById.set(p.id.toLowerCase(), p.label)
        }
        for (const p of qRes.providers || []) {
          if (p.id && p.label) labelById.set(p.id.toLowerCase(), p.label)
        }
        for (const p of customRes?.providers || []) {
          const pname = p.label || p.name
          if (p.id && pname) labelById.set(p.id.toLowerCase(), pname)
        }
        setGroups(
          (qRes.groups || []).map(g => {
            const gid = (g.id || g.provider || '').toLowerCase()
            return {
              ...g,
              label: g.label || labelById.get(gid) || providerDisplayName(gid),
            }
          }),
        )
      } else if (baseRes?.accounts) {
        setAccounts(baseRes.accounts)
        setCounts(null)
        setMatchedTotal(null)
      }
      if (baseRes) {
        if (baseRes.currentAccountId !== undefined) setCurrentId(baseRes.currentAccountId)
        if (baseRes.currentAccountIds) setCurrentByProvider(baseRes.currentAccountIds)
      }
    } catch {
      /* handled by store or fallback to session */
    }
  }

  const handleLoadMore = async () => {
    if (loadingMore || matchedTotal === null || accounts.length >= matchedTotal) return
    const id = serverIdentity()
    setLoadingMore(true)
    try {
      const nextRes = await queryAccounts(queryPayload(accounts.length))
      if (serverIdentity() !== id) return
      if (nextRes?.accounts?.length) {
        setAccounts(prev => {
          const seen = new Set(prev.map(item => item.id))
          const appended = nextRes.accounts.filter(item => !seen.has(item.id))
          return appended.length ? [...prev, ...appended] : prev
        })
      }
      if (typeof nextRes?.displayTotal === 'number') setMatchedTotal(nextRes.displayTotal)
      else if (typeof nextRes?.total === 'number') setMatchedTotal(nextRes.total)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('加载更多失败'), 'danger')
    } finally {
      setLoadingMore(false)
    }
  }

  useEffect(() => {
    if (session?.accounts?.accounts?.length && accounts.length === 0 && !counts) {
      setAccounts(session.accounts.accounts)
    }
  }, [session, accounts.length, counts])

  useEffect(() => {
    const controller = new AbortController()
    void loadAccounts(controller.signal)
    fetchUsageSnapshot(controller.signal)
      .then(snap => {
        const next: Record<string, UsageRow> = {}
        for (const row of snap.results || []) {
          if (row.id) next[row.id] = row
        }
        setUsageMap(next)
        setLimiterSnapshot(snap)
      })
      .catch(() => {})
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, server?.base, keyword, filters])

  const [breakerNow, setBreakerNow] = useState(() => Date.now())
  const hasActiveBreaker = useMemo(
    () => accounts.some(acc => (Number(acc.breakerUntil) || 0) > breakerNow),
    [accounts, breakerNow],
  )
  useEffect(() => {
    if (!hasActiveBreaker) return
    const timer = window.setInterval(() => setBreakerNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasActiveBreaker])

  const filtered = useMemo(() => {
    if (counts) return accounts
    const q = keyword.trim().toLowerCase()
    return accounts.filter(acc => {
      if (filters.status === 'enabled' && acc.enabled === false) return false
      if (filters.status === 'disabled' && acc.enabled !== false) return false
      if (filters.status === 'limited' && !(isAccountRateLimited(acc) || Boolean(limiterBadgeOf(acc, limiterSnapshot)))) {
        return false
      }
      if (filters.status === 'relogin' && !acc.needsRelogin) return false
      if (filters.providers.length > 0 && !filters.providers.includes((acc.provider || '').toLowerCase())) {
        return false
      }
      if (!q) return true
      const title = accountTitle(acc).toLowerCase()
      const email = (acc.email || '').toLowerCase()
      const prov = (acc.provider || '').toLowerCase()
      const provLabel = providerDisplayName(acc.provider).toLowerCase()
      return (
        title.includes(q) ||
        email.includes(q) ||
        prov.includes(q) ||
        provLabel.includes(q) ||
        acc.id.toLowerCase().includes(q)
      )
    })
  }, [accounts, counts, keyword, filters, limiterSnapshot])

  const grouped = useMemo(() => {
    const map = new Map<string, Account[]>()
    for (const acc of filtered) {
      const key = (acc.provider || 'other').toLowerCase()
      const list = map.get(key) || []
      list.push(acc)
      map.set(key, list)
    }
    return Array.from(map.entries())
  }, [filtered])

  const selectedAccounts = useMemo(
    () => accounts.filter(acc => selectedIds.has(acc.id)),
    [accounts, selectedIds],
  )
  const filteredIdSet = useMemo(() => new Set(filtered.map(acc => acc.id)), [filtered])
  const hiddenSelectedCount = useMemo(
    () => selectedAccounts.filter(acc => !filteredIdSet.has(acc.id)).length,
    [selectedAccounts, filteredIdSet],
  )
  const allFilteredSelected = filtered.length > 0 && filtered.every(acc => selectedIds.has(acc.id))

  const clearLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
    longPressStart.current = null
  }

  const enterSelection = (initialId?: string) => {
    clearLongPress()
    setSelectionMode(true)
    setSelectedIds(initialId ? new Set([initialId]) : new Set())
  }

  const exitSelection = () => {
    clearLongPress()
    setSelectionMode(false)
    setSelectedIds(new Set())
  }

  const toggleSelected = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectAllFiltered = () => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      for (const acc of filtered) next.add(acc.id)
      return next
    })
  }

  const clearSelection = () => setSelectedIds(new Set())

  const openBatchSheet = () => {
    if (!selectedAccounts.length) return
    store.openSheet({ kind: 'accounts-batch', accounts: selectedAccounts, allAccounts: accounts })
  }

  const onCardPointerDown = (event: ReactPointerEvent, acc: Account) => {
    if (selectionMode) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, a, input, select, textarea')) return
    clearLongPress()
    longPressFired.current = false
    longPressStart.current = { x: event.clientX, y: event.clientY }
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null
      longPressFired.current = true
      enterSelection(acc.id)
    }, 480)
  }

  const onCardPointerMove = (event: ReactPointerEvent) => {
    if (!longPressStart.current) return
    if (
      Math.hypot(event.clientX - longPressStart.current.x, event.clientY - longPressStart.current.y) > 10
    ) {
      clearLongPress()
    }
  }

  const onCardClick = (acc: Account) => {
    if (longPressFired.current) {
      longPressFired.current = false
      return
    }
    if (selectionMode) toggleSelected(acc.id)
    else store.openSheet({ kind: 'account-detail', account: acc })
  }

  const handleToggle = async (acc: Account, next: boolean) => {
    setBusyId(acc.id)
    setAccounts(prev => prev.map(item => (item.id === acc.id ? { ...item, enabled: next } : item)))
    try {
      await setAccountEnabled(acc.id, next)
      store.toast(next ? '已启用账号' : '已停用账号', 'success')
      void store.refresh(true)
    } catch (err) {
      setAccounts(prev =>
        prev.map(item => (item.id === acc.id ? { ...item, enabled: !next } : item)),
      )
      store.toast(err instanceof Error ? err.message : '操作失败', 'danger')
    } finally {
      setBusyId(null)
    }
  }

  const handleRefreshExpiring = async () => {
    if (refreshingTokens) return
    setRefreshingTokens(true)
    try {
      await refreshExpiringAccounts()
      store.toast('已触发临期令牌刷新', 'success')
      await loadAccounts()
      void store.refresh(true)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : '刷新令牌失败', 'danger')
    } finally {
      setRefreshingTokens(false)
    }
  }

  const advCount = activeAdvancedFilterCount(filters)
  const totalCount = counts?.status?.all ?? accounts.length
  const groupMatchedMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const g of groups) {
      const gid = (g.id || g.provider || '').toLowerCase()
      if (gid && typeof g.matched === 'number') map.set(gid, g.matched)
    }
    return map
  }, [groups])
  const hasMore = matchedTotal !== null && accounts.length < matchedTotal
  /**
   * 分组头「可用合计」：口径由本地偏好 `groupTotalFiltered` 决定 ——
   * 默认整组（偏好关闭）用会话里的整份账号池按提供商取全组成员；
   * 开启后只统计当前筛选 / 搜索后可见的行（分页不参与）。
   */
  const allAccountsPool = useMemo(() => {
    const sessionAccounts = session?.accounts?.accounts
    return Array.isArray(sessionAccounts) && sessionAccounts.length > 0
      ? sessionAccounts
      : accounts
  }, [session, accounts])
  const groupBalanceMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof summarizeGroupBalance> & { totalMembers: number }>()
    for (const [provider, list] of grouped) {
      const key = provider.toLowerCase()
      const allInGroup = allAccountsPool.filter(
        acc => (acc.provider || 'other').toLowerCase() === key,
      )
      const members = selectGroupTotalAccounts(
        list,
        allInGroup.length > 0 ? allInGroup : list,
        accountPrefs.groupTotalFiltered,
      )
      const balance = summarizeGroupBalance(
        members,
        usageMap as Record<string, UsageBalanceInput | undefined>,
      )
      const totalMembers = Math.max(
        allInGroup.length,
        list.length,
        groupMatchedMap.get(provider) ?? 0,
      )
      map.set(provider, { ...balance, totalMembers })
    }
    return map
  }, [grouped, allAccountsPool, accountPrefs.groupTotalFiltered, usageMap, groupMatchedMap])

  const stickyHeader = selectionMode ? (
    <div className='fc-batch-select-head'>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
        <span className='fc-batch-select-count'>
          {t('已选 {count} 个', { count: selectedAccounts.length })}
        </span>
        {hiddenSelectedCount > 0 ? (
          <span className='fc-batch-select-hint'>
            {t('含 {count} 个筛选外', { count: hiddenSelectedCount })}
          </span>
        ) : null}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
        <button
          type='button'
          className='fc-filter-pill'
          disabled={allFilteredSelected}
          onClick={selectAllFiltered}
        >
          {t('全选')}
        </button>
        <button
          type='button'
          className='fc-filter-pill'
          disabled={selectedAccounts.length === 0}
          onClick={clearSelection}
        >
          {t('清空')}
        </button>
      </div>
    </div>
  ) : (
    <>
      <SearchField
        value={keyword}
        onChange={setKeyword}
        placeholder={t('搜索账号名称、邮箱或提供商…')}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div className='fc-filter-bar' style={{ flex: 1, minWidth: 0 }}>
          {QUICK_FILTERS.map(opt => {
            const active = filters.status === opt.id
            const c = counts?.status?.[opt.id]
            return (
              <button
                key={opt.id}
                type='button'
                className={`fc-filter-pill ${active ? 'is-active' : ''}`}
                onClick={() => setFilters(prev => ({ ...prev, status: opt.id }))}
              >
                <span>{t(opt.label)}</span>
                {typeof c === 'number' ? <span style={{ opacity: 0.72 }}>{c}</span> : null}
              </button>
            )
          })}
        </div>
        <button
          type='button'
          className={`fc-filter-pill ${advCount > 0 ? 'is-active' : ''}`}
          style={{ flex: 'none' }}
          onClick={() => setFilterOpen(true)}
        >
          <GlyphIcon name='filter' size={14} />
          <span>{t('筛选')}</span>
          {advCount > 0 ? <span className='fc-filter-badge'>{advCount}</span> : null}
        </button>
        <button
          type='button'
          className='fc-filter-pill'
          style={{ flex: 'none' }}
          disabled={filtered.length === 0}
          onClick={() => enterSelection()}
        >
          <GlyphIcon name='check' size={14} />
          <span>{t('批量')}</span>
        </button>
      </div>
    </>
  )

  return (
    <CommonScaffold
      title={t('账号')}
      badge={<TonalChip tone='primary'>{totalCount}</TonalChip>}
      onBack={navTabs.includes('accounts') ? undefined : () => store.returnFromSubPage()}
      stickyHeader={stickyHeader}
      actions={
        selectionMode ? (
          <TonalIconButton icon='close' label={t('取消')} onClick={exitSelection} />
        ) : (
          <>
          <TonalIconButton
            icon='calendar'
            onClick={() => store.setTab('checkin')}
            title={t('签到中心')}
          />
          <TonalIconButton
            icon='refresh'
            disabled={refreshingTokens}
            onClick={handleRefreshExpiring}
            title={t('刷新临期令牌')}
          />
          <TonalIconButton
            icon='plus'
            label={t('添加')}
            primary
            onClick={() => store.openSheet({ kind: 'add-account' })}
          />
          </>
        )
      }
    >
      {grouped.length === 0 ? (
        <EmptyBlock
          icon='accounts'
          title={totalCount === 0 ? t('还没有添加任何账号') : t('没有匹配的账号')}
          description={
            totalCount === 0
              ? t('添加上游 Agent 或网页端账号后，即可通过网关统一路由与调用')
              : t('尝试更换筛选条件或搜索关键词')
          }
          action={
            totalCount === 0 ? (
              <button
                type='button'
                className='fc-btn is-primary is-pill'
                onClick={() => store.openSheet({ kind: 'add-account' })}
              >
                <GlyphIcon name='plus' size={16} />
                <span>{t('添加第一个账号')}</span>
              </button>
            ) : (
              <button
                type='button'
                className='fc-btn is-sm'
                onClick={() => {
                  setKeyword('')
                  setFilters(DEFAULT_ACCOUNT_FILTERS)
                }}
              >
                {t('重置筛选')}
              </button>
            )
          }
        />
      ) : (
        grouped.map(([provider, list]) => {
          const groupBalance = groupBalanceMap.get(provider)
          const showGroupBalance = Boolean(
            groupBalance &&
              groupBalance.totalMembers > 1 &&
              (groupBalance.sum !== null || groupBalance.unlimited > 0),
          )
          const balanceAmount = !groupBalance
            ? '—'
            : groupBalance.unlimited > 0
              ? '∞'
              : groupBalance.sum !== null
                ? formatUsageNumber(groupBalance.sum)
                : '—'
          const balanceUnit =
            groupBalance?.additive && groupBalance.unit && groupBalance.unit !== '积分'
              ? groupBalance.unit
              : ''
          const balanceNote =
            groupBalance &&
            groupBalance.unlimited === 0 &&
            groupBalance.counted < groupBalance.total
              ? t('计入 {counted}/{total}', {
                  counted: groupBalance.counted,
                  total: groupBalance.total,
                })
              : ''
          const balanceTitle = groupBalance
            ? accountPrefs.groupTotalFiltered
              ? t('当前筛选下 {n} 个账号的可用余额之和（随筛选、搜索变化，不受分页影响）', {
                  n: groupBalance.total,
                })
              : t('本组 {n} 个账号的可用余额之和，按整组统计（不受筛选、搜索影响）', {
                  n: groupBalance.total,
                })
            : ''
          return (
          <div
            key={provider}
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <SectionHeader
              title={providerDisplayName(provider)}
              trailing={
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    justifyContent: 'flex-end',
                  }}
                >
                  {showGroupBalance ? (
                    <span
                      title={balanceTitle}
                      style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}
                    >
                      {t('可用合计')}{' '}
                      <b style={{ color: 'var(--fc-text)' }}>{balanceAmount}</b>
                      {balanceUnit ? ` ${balanceUnit}` : ''}
                      {balanceNote ? ` · ${balanceNote}` : ''}
                    </span>
                  ) : null}
                  <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>
                    {hasMore && (groupMatchedMap.get(provider) ?? 0) > list.length
                      ? t('{shown} / {total} 个', { shown: list.length, total: groupMatchedMap.get(provider) ?? list.length })
                      : t('{n} 个', { n: list.length })}
                  </span>
                </span>
              }
            />
            {list.map(acc => {
              const title = accountTitle(acc)
              const shownTitle = displayAccountName(title, accountPrefs.namesHidden)
              const enabled = acc.enabled !== false
              const selected = selectedIds.has(acc.id)
              const limited = isAccountRateLimited(acc)
              const limiterBadge = limiterBadgeOf(acc, limiterSnapshot)
              const isPrimary =
                currentId === acc.id ||
                (acc.provider ? currentByProvider[acc.provider] === acc.id : false)
              const usage = usageMap[acc.id]
              const usageDisplay = usage ? usageDisplayOf(usage) : null
              const usageText = usageDisplay?.summary || ''
              const usageTone = usageDisplay?.tone === 'danger'
                ? 'danger'
                : usageDisplay?.tone === 'warning'
                  ? 'warning'
                  : usageDisplay?.tone === 'ok'
                    ? 'primary'
                    : 'neutral'
              const expiresAt = acc.accessTokenExpiresAt || acc.tokenExpiresAt || acc.expiresAt

              return (
                <div
                  key={acc.id}
                  className={`fc-batch-card-wrap ${selectionMode && selected ? 'is-selected' : ''}`}
                  onPointerDown={event => onCardPointerDown(event, acc)}
                  onPointerMove={onCardPointerMove}
                  onPointerUp={clearLongPress}
                  onPointerLeave={clearLongPress}
                  onPointerCancel={clearLongPress}
                  onContextMenu={event => event.preventDefault()}
                >
                <RecordCard onClick={() => onCardClick(acc)}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 12,
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      <ProviderAvatar provider={acc.provider} size={40} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 15,
                            fontWeight: 700,
                            color: 'var(--fc-text)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {shownTitle}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            color: 'var(--fc-text-secondary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            marginTop: 2,
                          }}
                        >
                          {acc.email && acc.email !== title
                            ? displayAccountName(acc.email, accountPrefs.namesHidden)
                            : providerDisplayName(acc.provider)}
                          {acc.editionLabel ? ` · ${acc.editionLabel}` : ''}
                        </div>
                      </div>
                    </div>

                    {selectionMode ? (
                      <span
                        className={`fc-select-dot ${selected ? 'is-selected' : ''}`}
                        aria-hidden='true'
                      >
                        {selected ? <GlyphIcon name='check' size={14} /> : null}
                      </span>
                    ) : (
                      <CommonSwitch
                        checked={enabled}
                        disabled={busyId === acc.id}
                        onChange={next => void handleToggle(acc, next)}
                      />
                    )}
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    {isPrimary ? <TonalChip tone='primary'>首选</TonalChip> : null}
                    {(() => {
                      const breakerUntil = Number(acc.breakerUntil) || 0
                      const breakerRemaining = breakerUntil > breakerNow
                        ? Math.max(1, Math.ceil((breakerUntil - breakerNow) / 1000))
                        : 0
                      if (acc.needsRelogin) return <TonalChip tone='danger'>需重新登录</TonalChip>
                      if (breakerRemaining > 0) {
                        return <TonalChip tone='warning'>{t('熔断中 · 剩余 {seconds} 秒', { seconds: breakerRemaining })}</TonalChip>
                      }
                      if (isAccountBalancePaused(acc)) return <TonalChip tone='warning'>{t('余额不足暂停')}</TonalChip>
                      if (limited) return <TonalChip tone='warning'>限流冷却中</TonalChip>
                      if (enabled) return <TonalChip tone='success'>就绪</TonalChip>
                      return <TonalChip>已停用</TonalChip>
                    })()}
                    {limiterBadge ? (
                      <span title={limiterBadge.title}>
                        <TonalChip tone='warning'>{limiterBadge.label}</TonalChip>
                      </span>
                    ) : null}
                    {usageText ? <TonalChip tone={usageTone}>{usageText}</TonalChip> : null}
                    {expiresAt ? (
                      <TonalChip>令牌 {formatRelativeTime(expiresAt)}</TonalChip>
                    ) : null}
                  </div>
                </RecordCard>
                </div>
              )
            })}
          </div>
          )
        })
      )}

      {hasMore ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '4px 0 8px' }}>
          <button
            type='button'
            className='fc-btn is-sm'
            style={{ width: '100%' }}
            disabled={loadingMore}
            onClick={() => void handleLoadMore()}
          >
            {loadingMore
              ? t('正在加载…')
              : t('加载更多（已显示 {shown} / {total}）', { shown: accounts.length, total: matchedTotal ?? accounts.length })}
          </button>
        </div>
      ) : null}

      {selectionMode ? <div style={{ height: 56, flex: 'none' }} aria-hidden='true' /> : null}

      <AccountsFilterSheet
        open={filterOpen}
        filters={filters}
        counts={counts}
        groups={groups}
        onChange={setFilters}
        onReset={() => setFilters(DEFAULT_ACCOUNT_FILTERS)}
        onClose={() => setFilterOpen(false)}
      />

      {selectionMode ? (
        <div className='fc-batch-bar'>
          <div className='fc-batch-bar-inner'>
            <span className='fc-batch-bar-count'>
              {t('已选 {count} 个', { count: selectedAccounts.length })}
            </span>
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              disabled={selectedAccounts.length === 0}
              onClick={openBatchSheet}
            >
              {t('批量操作')}
            </button>
          </div>
        </div>
      ) : null}
    </CommonScaffold>
  )
}
