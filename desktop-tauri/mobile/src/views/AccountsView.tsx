import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  fetchAccountConnections,
  fetchAccountSorting,
  fetchAccounts,
  fetchCustomProviders,
  fetchProviderGroups,
  fetchUsageSnapshot,
  queryAccounts,
  reorderAccounts,
  refreshExpiringAccounts,
  setAccountEnabled,
  type Account,
  type AccountQueryCounts,
  type UsageRow,
  type AccountQueryGroup,
  type AccountStatusFilter,
} from '../core/api'
import {
  ALL_GROUP_FILTER,
  UNGROUPED_FILTER,
  groupAccountsForView,
  groupProviderCounts,
  normalizeGroupFilter,
  orderProviders,
  providerGroupColorHex,
  providerGroupMeta,
  providerMatchesGroup,
  type AccountSorting,
  type ProviderGroupsSettings,
} from '../core/accounts-groups'
import { formatRelativeTime, formatUsageNumber, providerDisplayName, syncProviderLabels } from '../core/format'
import { t } from '../core/i18n'
import { limiterBadgeOf, type LimiterSnapshot } from '../core/account-limiter'
import { invalidateCheckinCache, invalidateRoutingQueueCache } from '../core/page-cache'
import { serverIdentity } from '../core/servers'
import { useAccountListPrefs } from '../core/settings-account-prefs'
import {
  displayAccountName,
  selectGroupTotalAccounts,
  summarizeGroupBalance,
  type UsageBalanceInput,
} from '../core/settings-misc'
import { usageDisplayOf } from '../core/usage'
import { parseMobileQuota, supportsAccountUsage } from '../core/usage-model'
import {
  cancelAllUsageQueries,
  queryBatchUsage,
  setUsageSettledHandler,
  syncUsageSnapshot,
  useUsageClock,
  useUsageStore,
} from '../core/usage-controller'
import { store, useStore } from '../core/store'
import {
  ACCOUNT_PAGE_SIZES,
  dailyBurnChipText,
  isAllPageSize,
  moveInGroupQueue,
  normalizeAccountViewPrefs,
  parseConnectionCounts,
  parseDailyBurnSnapshot,
  queryPageSizeOf,
  readAccountViewPrefs,
  saveAccountViewPrefs,
  updateCollapsedGroup,
  type AccountViewPrefs,
  type DailyBurnSummary,
} from '../core/accounts-view'
import {
  hiddenBrokenCount,
  normalizeHiddenSummary,
} from '../core/accounts-hidden'
import type { HiddenAccountsSummary } from '../../../ui-shared/plugins'
import {
  BottomSheet,
  CommonCard,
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
import { usageTaskPending } from '../../../ui-shared/usage-query-task'
import {
  AccountsFilterSheet,
  activeAdvancedFilterCount,
  DEFAULT_ACCOUNT_FILTERS,
  type AccountFilters,
} from './AccountsFilterSheet'
import { AccountsHiddenSheet } from './AccountsHiddenSheet'
import { PluginsMissingSheet } from './PluginsMissingSheet'
import { AccountsWarmupBanner, AccountsWarmupSheet, WarmupRecordSheet } from './AccountsWarmupSheet'
import { CreditDetailSheet } from './AccountUsageSheets'
import {
  AccountQuotaSection,
  BatchQuotaBanner,
  GroupQuotaHeader,
} from './MobileQuotaCard'

const MAX_AUTO_PAGES = 50
const COLLAPSED_PROVIDERS_KEY = 'agent2api.mobile.accounts.collapsed'

function loadCollapsedProviders(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_PROVIDERS_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(
      parsed
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(Boolean),
    )
  } catch {
    return new Set()
  }
}

function persistCollapsedProviders(next: ReadonlySet<string>): void {
  try {
    localStorage.setItem(COLLAPSED_PROVIDERS_KEY, JSON.stringify([...next]))
  } catch {
    /* ignore storage failures in private browsing */
  }
}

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

export function AccountsView({ active = true }: { active?: boolean }) {
  const { server, session, revision, refreshSeq, navTabs, sheet } = useStore()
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
  const usageState = useUsageStore()
  const [keyword, setKeyword] = useState('')
  const [filters, setFilters] = useState<AccountFilters>(DEFAULT_ACCOUNT_FILTERS)
  const [filterOpen, setFilterOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsedProviders())
  const [expandingProviders, setExpandingProviders] = useState<Set<string>>(() => new Set())
  const customLabelsRef = useRef<Map<string, string>>(new Map())
  const querySeqRef = useRef(0)
  const lastMetaRefreshSeqRef = useRef(-1)
  const lastQuerySigRef = useRef('')
  const lastQueryAtRef = useRef(0)
  const activeRef = useRef(active)
  activeRef.current = active
  const [busyId, setBusyId] = useState<string | null>(null)
  const [refreshingTokens, setRefreshingTokens] = useState(false)
  const [matchedTotal, setMatchedTotal] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [providerGroups, setProviderGroups] = useState<ProviderGroupsSettings>({ groups: [], assignments: {} })
  const [sorting, setSorting] = useState<AccountSorting | null>(null)
  const [groupFilter, setGroupFilter] = useState<string>(ALL_GROUP_FILTER)
  const [prefs, setPrefs] = useState<AccountViewPrefs>(() => readAccountViewPrefs())
  const [viewSheetOpen, setViewSheetOpen] = useState(false)
  const [sortMode, setSortMode] = useState(false)
  const [queueIds, setQueueIds] = useState<string[]>([])
  const [queueAccounts, setQueueAccounts] = useState<Account[]>([])
  const [sortingBusy, setSortingBusy] = useState(false)
  const [connections, setConnections] = useState<Record<string, number>>({})
  const [dailyBurn, setDailyBurn] = useState<Record<string, DailyBurnSummary>>({})
  const [hidden, setHidden] = useState<HiddenAccountsSummary>(() =>
    normalizeHiddenSummary(session?.accounts?.hiddenAccounts),
  )
  const [hiddenOpen, setHiddenOpen] = useState(false)
  const [missingOpen, setMissingOpen] = useState(false)
  const [missingFocusProvider, setMissingFocusProvider] = useState<string | undefined>(undefined)
  const [warmupOpen, setWarmupOpen] = useState(false)
  const [warmupAccountIds, setWarmupAccountIds] = useState<string[]>([])
  const [recordRunId, setRecordRunId] = useState('')
  const [recordOpen, setRecordOpen] = useState(false)
  const [burnDetailAccount, setBurnDetailAccount] = useState<Account | null>(null)
  const [clockNow, setClockNow] = useState(() => Date.now())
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

  const collapsedLower = useMemo(
    () => new Set([...collapsed].map(item => item.toLowerCase())),
    [collapsed],
  )
  const collapsedList = useMemo(() => [...collapsed].sort(), [collapsed])
  const collapsedKey = collapsedList.join(',')

  const queryPayload = (offset: number) => ({
    q: keyword.trim() || undefined,
    status: filters.status,
    providers: filters.providers.length ? filters.providers : undefined,
    collapsed: collapsedList.length ? collapsedList : undefined,
    expiry: filters.expiry,
    usage: filters.usage,
    offset,
    pageSize: queryPageSizeOf(prefs),
  })

  const loadAccounts = async (signal?: AbortSignal, clearedExpanding?: ReadonlySet<string>) => {
    const id = serverIdentity()
    if (!server?.base) return
    const seq = ++querySeqRef.current
    try {
      const [qFirst, baseRes, groupRes, sortingRes] = await Promise.all([
        queryAccounts(queryPayload(0), signal).catch(() => null),
        fetchAccounts(signal).catch(() => null),
        fetchProviderGroups(signal).catch(() => null),
        fetchAccountSorting(signal).catch(() => null),
      ])
      if (serverIdentity() !== id || seq !== querySeqRef.current) return
      if (groupRes) {
        setProviderGroups({
          groups: Array.isArray(groupRes.groups) ? groupRes.groups : [],
          assignments: groupRes.assignments && typeof groupRes.assignments === 'object' ? groupRes.assignments : {},
        })
      }
      if (sortingRes) setSorting(sortingRes)
      if (baseRes?.hiddenAccounts) {
        setHidden(normalizeHiddenSummary(baseRes.hiddenAccounts))
      } else if (session?.accounts?.hiddenAccounts) {
        setHidden(normalizeHiddenSummary(session.accounts.hiddenAccounts))
      }
      let qRes = qFirst
      // 「全部」分页大小：首屏拿第 0 页后继续按 200 / 页拉完剩余匹配账号。
      if (qFirst?.accounts && isAllPageSize(prefs)) {
        let list = qFirst.accounts
        const total = typeof qFirst.displayTotal === 'number'
          ? qFirst.displayTotal
          : typeof qFirst.total === 'number'
            ? qFirst.total
            : list.length
        let guard = 0
        while (list.length < total && guard < MAX_AUTO_PAGES) {
          if (signal?.aborted || seq !== querySeqRef.current) return
          guard++
          const next = await queryAccounts({ ...queryPayload(list.length), pageSize: 200 }, signal)
            .catch(() => null)
          if (!next?.accounts?.length) break
          const seen = new Set(list.map(item => item.id))
          const appended = next.accounts.filter(item => !seen.has(item.id))
          if (!appended.length) break
          list = [...list, ...appended]
        }
        qRes = { ...qFirst, accounts: list }
      }
      if (serverIdentity() !== id || seq !== querySeqRef.current) return
      if (qRes?.providers) syncProviderLabels(qRes.providers)
      if (baseRes?.providers) syncProviderLabels(baseRes.providers)
      if (session?.accounts?.providers) syncProviderLabels(session.accounts.providers)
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
        const labelById = new Map<string, string>(customLabelsRef.current)
        for (const p of session?.accounts?.providers || []) {
          if (p.id && p.label) labelById.set(p.id.toLowerCase(), p.label)
        }
        for (const p of qRes.providers || []) {
          if (p.id && p.label) labelById.set(p.id.toLowerCase(), p.label)
        }
        setGroups(
          (qRes.groups || []).map(g => {
            const rawId = (g.id || g.provider || '').trim()
            const gid = rawId.toLowerCase()
            return {
              ...g,
              label: g.label || labelById.get(gid) || providerDisplayName(rawId),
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
    } finally {
      if (!signal?.aborted && seq === querySeqRef.current) {
        setExpandingProviders(prev => {
          if (prev.size === 0) return prev
          if (!clearedExpanding) return new Set()
          const next = new Set(prev)
          for (const key of clearedExpanding) next.delete(key)
          return next.size === prev.size ? prev : next
        })
      }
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

  // 余额快照与自定义提供商标签仅在页面可见且数据过期/全局刷新时拉取
  useEffect(() => {
    if (!active || !server?.base) return
    if (lastMetaRefreshSeqRef.current === refreshSeq) return
    lastMetaRefreshSeqRef.current = refreshSeq
    const controller = new AbortController()
    const id = serverIdentity()
    fetchUsageSnapshot(controller.signal)
      .then(snap => {
        if (serverIdentity() !== id) return
        const next: Record<string, UsageRow> = {}
        for (const row of snap.results || []) {
          if (row.id) next[row.id] = row
        }
        setUsageMap(next)
        setDailyBurn(parseDailyBurnSnapshot(snap).dailyBurn)
        setLimiterSnapshot(snap)
      })
      .catch(() => {})
    fetchCustomProviders(controller.signal)
      .then(customRes => {
        if (serverIdentity() !== id) return
        if (!customRes?.providers) return
        syncProviderLabels(customRes.providers)
        const nextLabels = new Map<string, string>()
        for (const p of customRes.providers) {
          const pname = p.label || p.name
          if (p.id && pname) nextLabels.set(p.id.toLowerCase(), pname)
        }
        customLabelsRef.current = nextLabels
        if (nextLabels.size > 0) {
          setGroups(prev => prev.map(g => {
            const rawId = (g.id || g.provider || '').trim()
            const customLabel = nextLabels.get(rawId.toLowerCase())
            return customLabel && !g.label ? { ...g, label: customLabel } : g
          }))
        }
      })
      .catch(() => {})
    return () => controller.abort()
  }, [active, refreshSeq, server?.base])

  const querySignature = JSON.stringify({
    refreshSeq,
    base: server?.base || '',
    keyword,
    filters,
    collapsedKey,
  })

  useEffect(() => {
    if (!active || !server?.base) return
    const now = Date.now()
    if (
      lastQuerySigRef.current === querySignature
      && lastQueryAtRef.current > 0
      && now - lastQueryAtRef.current < 45_000
    ) {
      return
    }
    lastQuerySigRef.current = querySignature
    lastQueryAtRef.current = now
    const controller = new AbortController()
    void loadAccounts(controller.signal, new Set(expandingProviders))
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, querySignature, revision, server?.base, keyword, filters, prefs.pageSize, collapsedKey])

  // N-05：实时连接数（此刻正在使用该账号的请求数），显示开关打开时轮询。
  useEffect(() => {
    if (!prefs.showConnections || !server?.base) {
      setConnections({})
      return
    }
    let alive = true
    const controller = new AbortController()
    const load = async () => {
      try {
        const res = await fetchAccountConnections(controller.signal)
        if (alive) setConnections(parseConnectionCounts(res))
      } catch {
        /* 下一次轮询重试 */
      }
    }
    void load()
    const timer = window.setInterval(() => {
      void load()
    }, 4000)
    return () => {
      alive = false
      controller.abort()
      window.clearInterval(timer)
    }
  }, [prefs.showConnections, server?.base, revision])

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  // 额度查询任务完成后自动刷新分组汇总与筛选计数；后台时先标脏，切回时再刷新
  const loadAccountsRef = useRef(loadAccounts)
  loadAccountsRef.current = loadAccounts
  useEffect(() => {
    setUsageSettledHandler(() => {
      if (activeRef.current) {
        lastQueryAtRef.current = Date.now()
        void loadAccountsRef.current()
      } else {
        lastQueryAtRef.current = 0
      }
    })
    return () => setUsageSettledHandler(null)
  }, [])

  const accountFeatures = session?.accountFeatures
  const hasPendingUsage = useMemo(
    () => Object.values(usageState.tasks).some(usageTaskPending),
    [usageState.tasks],
  )
  const startingAllUsage = usageState.startingKeys.includes('batch:*')
  const hasVisibleCountdowns = useMemo(
    () => accounts.some(acc => {
      const row = usageState.rows[acc.id]
      if (!row) return false
      return parseMobileQuota(row, usageState.dailyBurn[acc.id]).hasLiveCountdown
    }),
    [accounts, usageState.rows, usageState.dailyBurn],
  )
  const quotaNow = useUsageClock(
    active && (hasPendingUsage || hasVisibleCountdowns),
    hasPendingUsage ? 1_000 : 30_000,
  )

  const queryableIdsByProvider = useMemo(() => {
    const byId = new Map<string, Account>()
    for (const acc of session?.accounts?.accounts || []) {
      if (acc.id) byId.set(acc.id, acc)
    }
    for (const acc of accounts) {
      if (acc.id) byId.set(acc.id, acc)
    }
    const map = new Map<string, string[]>()
    for (const acc of byId.values()) {
      if (acc.available === false || !supportsAccountUsage(acc, accountFeatures)) continue
      const key = (acc.provider || 'other').trim().toLowerCase()
      const list = map.get(key)
      if (list) list.push(acc.id)
      else map.set(key, [acc.id])
    }
    return map
  }, [session?.accounts?.accounts, accounts, accountFeatures])

  const totalQueryableCount = useMemo(() => {
    let n = 0
    for (const ids of queryableIdsByProvider.values()) n += ids.length
    return n
  }, [queryableIdsByProvider])

  const [breakerNow, setBreakerNow] = useState(() => Date.now())
  const hasActiveBreaker = useMemo(
    () => accounts.some(acc => (Number(acc.breakerUntil) || 0) > breakerNow),
    [accounts, breakerNow],
  )
  useEffect(() => {
    if (!active || !hasActiveBreaker) return
    const timer = window.setInterval(() => setBreakerNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active, hasActiveBreaker])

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

  const grouped = useMemo<Array<{
    provider: string
    group: ReturnType<typeof providerGroupMeta>
    accounts: Account[]
    total: number
    matchedCount: number
    isCollapsed: boolean
    label?: string
  }>>(() => {
    const base = groupAccountsForView(filtered, {
      sorting,
      groups: providerGroups,
      groupFilter,
    })
    const byProvider = new Map<string, (typeof base)[number]>()
    for (const section of base) byProvider.set(section.provider.toLowerCase(), section)
    const sections: Array<{
      provider: string
      group: ReturnType<typeof providerGroupMeta>
      accounts: Account[]
      total: number
      matchedCount: number
      isCollapsed: boolean
      label?: string
    }> = []
    const seen = new Set<string>()
    if (groups.length > 0) {
      for (const g of groups) {
        const rawProvider = (g.provider || g.id || '').trim()
        const key = rawProvider.toLowerCase()
        if (!key || seen.has(key)) continue
        if (!providerMatchesGroup(providerGroups, rawProvider, groupFilter)) continue
        const existing = byProvider.get(key)
        const list = existing?.accounts || []
        const matchedCount = Math.max(typeof g.matched === 'number' ? g.matched : 0, list.length)
        if (matchedCount === 0 && list.length === 0) continue
        const isCollapsedNow = collapsedLower.has(key)
        const isExpanding = expandingProviders.has(key)
        if (list.length === 0 && !isCollapsedNow && !isExpanding) continue
        seen.add(key)
        sections.push({
          provider: existing?.provider || rawProvider,
          group: existing?.group ?? providerGroupMeta(providerGroups, rawProvider),
          accounts: list,
          total: existing?.total ?? list.length,
          matchedCount,
          isCollapsed: isCollapsedNow,
          label: g.label,
        })
      }
    }
    for (const section of base) {
      const key = section.provider.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      sections.push({
        ...section,
        matchedCount: section.accounts.length,
        isCollapsed: collapsedLower.has(key),
      })
    }
    const ordered = orderProviders(sections.map(section => section.provider), sorting)
    const orderIndex = new Map(ordered.map((provider, index) => [provider.toLowerCase(), index]))
    return sections.sort(
      (a, b) =>
        (orderIndex.get(a.provider.toLowerCase()) ?? 0)
        - (orderIndex.get(b.provider.toLowerCase()) ?? 0),
    )
  }, [filtered, sorting, providerGroups, groupFilter, groups, collapsedLower, expandingProviders])

  useEffect(() => {
    const normalized = normalizeGroupFilter(groupFilter, providerGroups)
    if (normalized !== groupFilter) setGroupFilter(normalized)
  }, [providerGroups, groupFilter])

  const groupFilterChips = useMemo(() => {
    if (!providerGroups.groups.length) return []
    const providerIds = new Set<string>()
    for (const acc of accounts) providerIds.add(acc.provider || 'workbuddy')
    for (const g of groups) {
      const gid = g.id || g.provider
      if (gid) providerIds.add(gid)
    }
    const counts = groupProviderCounts(providerGroups, [...providerIds])
    const chips: Array<{ id: string; label: string; count: number; color?: string }> = [
      { id: ALL_GROUP_FILTER, label: t('全部分组'), count: counts[ALL_GROUP_FILTER] || 0 },
      ...providerGroups.groups.map(group => ({
        id: group.id,
        label: group.name,
        count: counts[group.id] || 0,
        color: providerGroupColorHex(group.color),
      })),
    ]
    if ((counts[UNGROUPED_FILTER] || 0) > 0) {
      chips.push({ id: UNGROUPED_FILTER, label: t('未分组'), count: counts[UNGROUPED_FILTER] || 0 })
    }
    return chips
  }, [providerGroups, accounts, groups])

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

  /* ─── N-05：视图偏好 / 折叠 / 排序 ─────────────────────── */

  const updatePrefs = (patch: Partial<AccountViewPrefs>) => {
    setPrefs(prev => {
      const next = normalizeAccountViewPrefs({ ...prev, ...patch })
      saveAccountViewPrefs(next)
      return next
    })
  }

  const allGroupProviders = useMemo(() => {
    if (groups.length > 0) {
      const seen = new Set<string>()
      const list: string[] = []
      for (const g of groups) {
        const rawProvider = (g.provider || g.id || '').trim()
        const providerKey = rawProvider.toLowerCase()
        const count = g.total ?? g.count ?? g.matched ?? 0
        if (!providerKey || count <= 0 || seen.has(providerKey)) continue
        seen.add(providerKey)
        list.push(rawProvider)
      }
      return list
    }
    const seen = new Set<string>()
    const list: string[] = []
    for (const acc of accounts) {
      const rawProvider = (acc.provider || 'other').trim() || 'other'
      const providerKey = rawProvider.toLowerCase()
      if (seen.has(providerKey)) continue
      seen.add(providerKey)
      list.push(rawProvider)
    }
    return list
  }, [groups, accounts])

  const allCollapsed =
    allGroupProviders.length > 0
    && allGroupProviders.every(provider => collapsedLower.has(provider.toLowerCase()))

  const handleToggleGroup = (provider: string) => {
    const raw = provider.trim()
    const key = raw.toLowerCase()
    const wasCollapsed = collapsedLower.has(key)
    const next = new Set([...collapsed].filter(item => item.toLowerCase() !== key))
    if (!wasCollapsed) next.add(raw)
    persistCollapsedProviders(next)
    if (wasCollapsed) {
      setExpandingProviders(prev => {
        const updated = new Set(prev)
        updated.add(key)
        return updated
      })
    }
    setCollapsed(next)
  }

  const handleToggleAllCollapsed = () => {
    if (allGroupProviders.length === 0) return
    const targetKeys = new Set(allGroupProviders.map(item => item.toLowerCase()))
    const next = new Set([...collapsed].filter(item => !targetKeys.has(item.toLowerCase())))
    if (allCollapsed) {
      setExpandingProviders(new Set(targetKeys))
    } else {
      for (const provider of allGroupProviders) next.add(provider)
      setExpandingProviders(new Set())
    }
    persistCollapsedProviders(next)
    setCollapsed(next)
  }

  const exitSortMode = () => {
    setSortMode(false)
    setQueueIds([])
    setQueueAccounts([])
  }

  const enterSortMode = async () => {
    if (sortingBusy) return
    setSortingBusy(true)
    try {
      const res = await fetchAccounts()
      const list = [...(res.accounts || [])].sort(
        (left, right) => (Number(left.priority) || 0) - (Number(right.priority) || 0),
      )
      setQueueAccounts(list)
      setQueueIds(list.map(item => item.id))
      setSortMode(true)
      setViewSheetOpen(false)
      if (!list.length) {
        store.toast(t('当前没有可排序的账号'), 'info')
      }
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('读取账号顺序失败'), 'danger')
    } finally {
      setSortingBusy(false)
    }
  }

  const handleMoveAccount = async (acc: Account, direction: 'up' | 'down') => {
    if (sortingBusy || !queueIds.length) return
    const providerKey = (acc.provider || 'other').toLowerCase()
    const groupIds = queueAccounts
      .filter(item => (item.provider || 'other').toLowerCase() === providerKey)
      .map(item => item.id)
    const nextQueue = moveInGroupQueue(queueIds, groupIds, acc.id, direction)
    if (!nextQueue) {
      store.toast(direction === 'up' ? t('已在分组内最前') : t('已在分组内最后'), 'info')
      return
    }
    setSortingBusy(true)
    try {
      await reorderAccounts(nextQueue)
      setQueueIds(nextQueue)
      setQueueAccounts(prev => {
        const byId = new Map(prev.map(item => [item.id, item]))
        return nextQueue.map(id => byId.get(id)).filter((item): item is Account => Boolean(item))
      })
      store.toast(t('已调整账号顺序'), 'success')
      await loadAccounts()
      void store.refresh(true)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('调整顺序失败'), 'danger')
    } finally {
      setSortingBusy(false)
    }
  }

  /* ─── N-06 / S-124：隐藏账号与预热入口 ─────────────────── */

  const refreshHidden = async () => {
    const res = await fetchAccounts()
    if (res?.hiddenAccounts) setHidden(normalizeHiddenSummary(res.hiddenAccounts))
  }

  const openWarmup = () => {
    const enabledIds = accounts.filter(acc => acc.enabled !== false).map(acc => acc.id)
    if (!enabledIds.length) {
      const fallback = (session?.accounts?.accounts || [])
        .filter(acc => acc.enabled !== false)
        .map(acc => acc.id)
      if (!fallback.length) {
        store.toast(t('没有可预热的启用账号'), 'info')
        return
      }
      setWarmupAccountIds(fallback)
    } else {
      setWarmupAccountIds(enabledIds)
    }
    setWarmupOpen(true)
  }

  const handleHiddenOpenPlugins = () => {
    setHiddenOpen(false)
    store.openSheet({ kind: 'plugin-store' })
  }

  const handleHiddenOpenMissing = (providerId: string) => {
    setMissingFocusProvider(providerId)
    setMissingOpen(true)
  }

  const handleHiddenOpenTemplate = () => {
    setHiddenOpen(false)
    store.openSheet({ kind: 'add-account', initialTab: 'preset' })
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
      invalidateRoutingQueueCache()
      invalidateCheckinCache()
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
      lastQueryAtRef.current = Date.now()
      invalidateRoutingQueueCache()
      invalidateCheckinCache()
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
    for (const section of grouped) {
      const provider = section.provider
      const list = section.accounts
      const key = provider.toLowerCase()
      const allInGroup = allAccountsPool.filter(
        acc => (acc.provider || 'other').toLowerCase() === key,
      )
      const fallbackPool = allInGroup.length > 0 ? allInGroup : list
      const members = selectGroupTotalAccounts(
        list.length > 0 ? list : fallbackPool,
        fallbackPool,
        list.length > 0 && accountPrefs.groupTotalFiltered,
      )
      const balance = summarizeGroupBalance(
        members,
        usageMap as Record<string, UsageBalanceInput | undefined>,
      )
      const totalMembers = Math.max(
        allInGroup.length,
        list.length,
        groupMatchedMap.get(provider) ?? 0,
        section.matchedCount,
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
      <div className='fc-filter-bar'>
        <button
          type='button'
          className='fc-filter-pill'
          onClick={() => store.openSheet({ kind: 'accounts-groups' })}
        >
          <GlyphIcon name='sliders' size={14} />
          <span>{t('分组与排序')}</span>
        </button>
        {groupFilterChips.map(chip => {
          const active = groupFilter === chip.id
          return (
            <button
              key={chip.id}
              type='button'
              className={`fc-filter-pill ${active ? 'is-active' : ''}`}
              onClick={() => setGroupFilter(chip.id)}
            >
              {chip.color ? (
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 999,
                    background: chip.color,
                    display: 'inline-block',
                  }}
                />
              ) : null}
              <span>{chip.label}</span>
              <span style={{ opacity: 0.72 }}>{chip.count}</span>
            </button>
          )
        })}
      </div>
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
        {allGroupProviders.length > 0 ? (
          <button
            type='button'
            className={`fc-filter-pill ${allCollapsed ? 'is-active' : ''}`}
            style={{ flex: 'none' }}
            title={allCollapsed ? t('展开全部分组') : t('折叠全部分组（只留组头）')}
            onClick={handleToggleAllCollapsed}
          >
            <GlyphIcon name={allCollapsed ? 'chevron-down' : 'chevron-right'} size={14} />
            <span>{allCollapsed ? t('展开') : t('折叠')}</span>
          </button>
        ) : null}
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
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <button
          type='button'
          className={`fc-filter-pill ${sortMode ? 'is-active' : ''}`}
          disabled={sortingBusy}
          onClick={() => {
            if (sortMode) exitSortMode()
            else void enterSortMode()
          }}
        >
          <GlyphIcon name='arrow-up' size={14} />
          <span>{sortMode ? t('完成排序') : t('排序')}</span>
        </button>
        <button
          type='button'
          className='fc-filter-pill'
          onClick={() => setViewSheetOpen(true)}
        >
          <GlyphIcon name='eye' size={14} />
          <span>{t('显示设置')}</span>
        </button>
        <button
          type='button'
          className='fc-filter-pill'
          disabled={sortingBusy}
          onClick={openWarmup}
        >
          <GlyphIcon name='bolt' size={14} />
          <span>{t('预热')}</span>
        </button>
        {hidden.total > 0 ? (
          <button
            type='button'
            className={`fc-filter-pill ${hiddenBrokenCount(hidden) > 0 ? 'is-active' : ''}`}
            onClick={() => setHiddenOpen(true)}
          >
            <GlyphIcon name='eye-off' size={14} />
            <span>{t('未显示账号 {n}', { n: hidden.total })}</span>
          </button>
        ) : null}
      </div>
      <BatchQuotaBanner
        batch={usageState.batch}
        tasks={usageState.tasks}
        rows={usageState.rows}
        onlyFailedActive={filters.usage === 'failed'}
        onToggleOnlyFailed={() =>
          setFilters(prev => ({
            ...prev,
            usage: prev.usage === 'failed' ? 'all' : 'failed',
          }))
        }
      />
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
            icon={hasPendingUsage ? 'stop' : 'gauge'}
            primary={hasPendingUsage}
            spinning={startingAllUsage}
            disabled={startingAllUsage || (!hasPendingUsage && totalQueryableCount === 0)}
            onClick={() => {
              if (hasPendingUsage) void cancelAllUsageQueries()
              else void queryBatchUsage(undefined, t('全部'))
            }}
            title={hasPendingUsage ? t('取消额度查询') : t('查询全部账号额度')}
          />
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
      <AccountsWarmupBanner
        onOpenRecord={runId => {
          setRecordRunId(runId)
          setRecordOpen(true)
        }}
      />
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
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                <button
                  type='button'
                  className='fc-btn is-primary is-pill'
                  onClick={() => store.openSheet({ kind: 'add-account' })}
                >
                  <GlyphIcon name='plus' size={16} />
                  <span>{t('添加第一个账号')}</span>
                </button>
                {hidden.total > 0 ? (
                  <button
                    type='button'
                    className='fc-btn is-sm is-tonal'
                    onClick={() => setHiddenOpen(true)}
                  >
                    {t('查看未显示的 {n} 个账号', { n: hidden.total })}
                  </button>
                ) : null}
              </div>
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
        grouped.map(section => {
          const provider = section.provider
          const list = section.accounts
          const groupMeta = section.group
          const isCollapsed = section.isCollapsed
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

          const providerKey = provider.toLowerCase()
          const groupQueryableIds = queryableIdsByProvider.get(providerKey) || []
          let groupBusyCount = 0
          for (const id of groupQueryableIds) {
            if (usageTaskPending(usageState.tasks[id])) groupBusyCount++
          }
          return (
          <div
            key={provider}
            className='fc-account-group'
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <SectionHeader
              title={
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <ProviderAvatar provider={provider} size={20} />
                  {groupMeta ? (
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 999,
                        flex: 'none',
                        background: providerGroupColorHex(groupMeta.color),
                      }}
                    />
                  ) : null}
                  <span>{providerDisplayName(provider, section.label)}</span>
                  {groupMeta ? (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: 'var(--fc-text-tertiary)',
                        padding: '1px 6px',
                        borderRadius: 999,
                        background: 'var(--fc-card)',
                        border: '1px solid var(--fc-line)',
                      }}
                    >
                      {groupMeta.name}
                    </span>
                  ) : null}
                </span>
              }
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
                    {hasMore && section.matchedCount > list.length && !isCollapsed
                      ? t('{shown} / {total} 个', { shown: list.length, total: section.matchedCount })
                      : t('{n} 个', { n: section.matchedCount })}
                  </span>
                  <button
                    type='button'
                    className='fc-tonal-icon-btn'
                    style={{ width: 28, height: 28, background: 'var(--fc-card)' }}
                    aria-label={t('分组设置')}
                    title={t('分组设置')}
                    onClick={() =>
                      store.openSheet({
                        kind: 'accounts-group-settings',
                        provider,
                        label: providerDisplayName(provider),
                      })
                    }
                  >
                    <GlyphIcon name='sliders' size={14} />
                  </button>
                  <button
                    type='button'
                    className='fc-tonal-icon-btn'
                    style={{ width: 28, height: 28, background: 'var(--fc-card)' }}
                    aria-expanded={!isCollapsed}
                    aria-label={isCollapsed ? t('展开分组') : t('折叠分组')}
                    title={isCollapsed ? t('展开分组') : t('折叠分组')}
                    onClick={() => handleToggleGroup(provider)}
                  >
                    <GlyphIcon name={isCollapsed ? 'chevron-right' : 'chevron-down'} size={15} />
                  </button>
                </span>
              }
            />
            {isCollapsed ? null : list.map(acc => {
              const usageRow = usageState.rows[acc.id]
              const usageTask = usageState.tasks[acc.id]
              const usageStarting = usageState.startingKeys.includes(`single:${acc.id}`)
              const accSupportsUsage = supportsAccountUsage(acc, accountFeatures)
              const quotaNow = useUsageClock(
                Boolean(usageRow && parseMobileQuota(usageRow, usageState.dailyBurn[acc.id]).hasLiveCountdown) || usageTaskPending(usageTask),
                usageTaskPending(usageTask) ? 1_000 : 30_000,
              )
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
                            fontSize: prefs.compact ? 14 : 15,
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
                    {prefs.showConnections && (connections[acc.id] || 0) > 0 ? (
                      <TonalChip tone='primary'>
                        {t('连接 {n}', { n: connections[acc.id] })}
                      </TonalChip>
                    ) : null}
                    {prefs.showDailyBurn && dailyBurn[acc.id] ? (
                      <button
                        type='button'
                        className='fc-chip tone-primary'
                        style={{ border: 0, cursor: 'pointer', font: 'inherit', fontSize: 12 }}
                        onClick={event => {
                          event.stopPropagation()
                          setBurnDetailAccount(acc)
                        }}
                      >
                        {dailyBurnChipText(dailyBurn[acc.id])}
                      </button>
                    ) : null}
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
                  {sortMode ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        marginTop: 8,
                        paddingTop: 8,
                        borderTop: '1px solid var(--fc-inset)',
                      }}
                    >
                      <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                        {t('调整分组内顺序')}
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type='button'
                          className='fc-btn is-sm is-tonal'
                          disabled={sortingBusy}
                          onClick={event => {
                            event.stopPropagation()
                            void handleMoveAccount(acc, 'up')
                          }}
                        >
                          <GlyphIcon name='arrow-up' size={14} />
                          <span>{t('上移')}</span>
                        </button>
                        <button
                          type='button'
                          className='fc-btn is-sm is-tonal'
                          disabled={sortingBusy}
                          onClick={event => {
                            event.stopPropagation()
                            void handleMoveAccount(acc, 'down')
                          }}
                        >
                          <GlyphIcon name='arrow-down' size={14} />
                          <span>{t('下移')}</span>
                        </button>
                      </div>
                    </div>
                  ) : null}
                <AccountQuotaSection
                        account={acc}
                        row={usageRow}
                        task={usageTask}
                        allTasks={usageState.tasks}
                        starting={usageStarting}
                        dailyBurn={usageState.dailyBurn[acc.id]}
                        supportsUsage={accSupportsUsage}
                        now={quotaNow}
                      />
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

      {hidden.total > 0 ? (
        <div
          className='fc-common-card'
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 12px',
          }}
        >
          <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('共有 {n} 个账号暂未显示', { n: hidden.total })}
          </span>
          <button
            type='button'
            className='fc-btn is-sm is-tonal'
            style={{ flex: 'none' }}
            onClick={() => setHiddenOpen(true)}
          >
            {t('查看')}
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

      <BottomSheet
        open={viewSheetOpen}
        title={t('列表显示设置')}
        onClose={() => setViewSheetOpen(false)}
        footer={
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ width: '100%' }}
            onClick={() => setViewSheetOpen(false)}
          >
            {t('完成')}
          </button>
        }
      >
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('显示内容')}</div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('显示连接数')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('在账号卡片上显示此刻正在使用该账号的请求数')}
              </div>
            </div>
            <CommonSwitch
              checked={prefs.showConnections}
              onChange={showConnections => updatePrefs({ showConnections })}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('显示今日消耗')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('显示今日实测消耗积分，点击可查看明细与采样记录')}
              </div>
            </div>
            <CommonSwitch
              checked={prefs.showDailyBurn}
              onChange={showDailyBurn => updatePrefs({ showDailyBurn })}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('紧凑视图')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('缩小卡片标题字号，在一屏内显示更多账号')}
              </div>
            </div>
            <CommonSwitch checked={prefs.compact} onChange={compact => updatePrefs({ compact })} />
          </div>
        </CommonCard>

        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('每页数量')}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {ACCOUNT_PAGE_SIZES.map(size => {
              const active = prefs.pageSize === size
              return (
                <button
                  key={String(size)}
                  type='button'
                  className={`fc-filter-pill ${active ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ pageSize: size })}
                >
                  {size === 'all' ? t('全部') : t('{n} 条', { n: size })}
                </button>
              )
            })}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
            {prefs.pageSize === 'all'
              ? t('将自动连续分页加载全部匹配账号（每批 200 个）')
              : t('每页加载 {n} 个账号，加载更多按相同数量继续', { n: prefs.pageSize })}
          </div>
        </CommonCard>

        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('分组折叠')}</div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
            {t('点击分组标题可折叠或展开该提供商；折叠状态会保留')}
          </div>
          <button
            type='button'
            className='fc-btn is-sm'
            disabled={allGroupProviders.length === 0}
            onClick={handleToggleAllCollapsed}
          >
            {allCollapsed
              ? t('展开全部分组')
              : t('折叠全部分组（只留组头）')}
          </button>
        </CommonCard>

        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('账号排序')}</div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
            {t('排序模式下用卡片上的「上移 / 下移」调整同分组内顺序，保存到网关账号队列。')}
          </div>
          <button
            type='button'
            className={`fc-btn is-sm ${sortMode ? 'is-primary' : ''}`}
            disabled={sortingBusy}
            onClick={() => {
              if (sortMode) {
                exitSortMode()
                setViewSheetOpen(false)
              } else {
                void enterSortMode()
              }
            }}
          >
            {sortingBusy ? t('读取中…') : sortMode ? t('完成排序') : t('开始调整顺序')}
          </button>
        </CommonCard>
      </BottomSheet>

      <AccountsHiddenSheet
        open={hiddenOpen}
        hidden={hidden}
        onClose={() => setHiddenOpen(false)}
        onRefreshHidden={refreshHidden}
        onChanged={() => {
          void loadAccounts()
          void store.refresh(true)
        }}
        onOpenPlugins={handleHiddenOpenPlugins}
        onOpenMissing={handleHiddenOpenMissing}
        onOpenTemplate={handleHiddenOpenTemplate}
      />

      <PluginsMissingSheet
        open={missingOpen}
        focusProvider={missingFocusProvider}
        onClose={() => setMissingOpen(false)}
        onBack={() => setMissingOpen(false)}
        onChanged={() => {
          void loadAccounts()
          void refreshHidden().catch(() => {})
          void store.refresh(true)
        }}
      />

      <AccountsWarmupSheet
        open={warmupOpen}
        accountIds={warmupAccountIds}
        onClose={() => setWarmupOpen(false)}
        onFinished={() => {
          void loadAccounts()
        }}
      />

      <WarmupRecordSheet
        open={recordOpen}
        runId={recordRunId}
        onClose={() => setRecordOpen(false)}
        onOpenScheduled={() => store.setTab('scheduled')}
      />

      <CreditDetailSheet
        open={Boolean(burnDetailAccount)}
        title={
          burnDetailAccount
            ? t('额度与积分明细 · {name}', { name: accountTitle(burnDetailAccount) })
            : ''
        }
        row={burnDetailAccount ? usageMap[burnDetailAccount.id] || null : null}
        dailyBurn={burnDetailAccount ? dailyBurn[burnDetailAccount.id] || null : null}
        now={clockNow}
        onClose={() => setBurnDetailAccount(null)}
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
