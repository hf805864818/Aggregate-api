import { useEffect, useMemo, useState } from 'react'
import {
  fetchAccountSorting,
  fetchAccounts,
  fetchCustomProviders,
  fetchProviderGroups,
  reorderAccounts,
  saveAccountSorting,
  saveProviderGroups,
  type Account,
  type CustomProviderSummary,
} from '../core/api'
import {
  ALL_GROUP_FILTER,
  PROVIDER_GROUP_COLORS,
  UNGROUPED_FILTER,
  addProviderGroup,
  assignProviderToGroup,
  buildProviderGroupsSavePayload,
  buildReorderQueue,
  cleanAssignments,
  defaultGroupSortRules,
  deleteProviderGroup,
  effectiveGroupSortRules,
  groupProviderCounts,
  hasCustomGroupSort,
  isSortRuleSupported,
  makeProviderGroupId,
  moveSortRule,
  normalizeProviderGroups,
  normalizeSortRules,
  orderProviders,
  patchSortRule,
  providerGroupColorHex,
  providerGroupOf,
  renameProviderGroup,
  type AccountSortRule,
  type AccountSortRuleKey,
  type AccountSorting,
  type GroupActionError,
  type ProviderCustomGroup,
  type ProviderGroupsSettings,
} from '../core/accounts-groups'
import { formatRelativeTime, providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, EmptyBlock, SectionHeader, TonalChip } from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { PickerSheet, type PickerOption } from '../ui/pickers'

function groupActionErrorText(error: GroupActionError): string {
  if (error.reason === 'empty') return t('请输入分组名称')
  if (error.reason === 'too_long') return t('分组名称不能超过 48 个字')
  if (error.reason === 'too_many') return t('自定义分组最多允许创建 64 个')
  return t('已存在同名分组「{name}」', { name: error.name || '' })
}

function ruleName(key: AccountSortRuleKey): string {
  if (key === 'credit') return t('积分到期时间')
  if (key === 'balance') return t('可用余额')
  return t('账号添加时间')
}

function ruleHint(key: AccountSortRuleKey): string {
  if (key === 'credit') return t('按账号最早到期、且还有剩余的积分包比较')
  if (key === 'balance') return t('按账号总可用余额比较，不重复累加积分明细')
  return t('按账号添加到列表的时间排序')
}

function ruleDirectionOptions(key: AccountSortRuleKey): Array<{ value: string; label: string }> {
  if (key === 'credit') {
    return [
      { value: 'soon', label: t('最快到期优先') },
      { value: 'late', label: t('最晚到期优先') },
    ]
  }
  if (key === 'balance') {
    return [
      { value: 'high', label: t('余额大优先') },
      { value: 'low', label: t('余额小优先') },
    ]
  }
  return [
    { value: 'new', label: t('最新添加优先') },
    { value: 'old', label: t('最早添加优先') },
  ]
}

function directionLabel(key: AccountSortRuleKey, dir: string): string {
  return ruleDirectionOptions(key).find(item => item.value === dir)?.label || dir
}

function ruleSummary(rules: AccountSortRule[]): string {
  return rules
    .filter(rule => rule.on)
    .map(rule => {
      if (rule.key === 'credit') return rule.dir === 'soon' ? t('到期 近→远') : t('到期 远→近')
      if (rule.key === 'balance') return rule.dir === 'high' ? t('余额大优先') : t('余额小优先')
      return rule.dir === 'new' ? t('添加 新→旧') : t('添加 旧→新')
    })
    .join(' · ')
}

function usesGroupPrefix(provider: string): string {
  return provider || 'workbuddy'
}

function loadLabelMap(
  providers: Array<{ id?: string; label?: string }> | undefined,
  customProviders: CustomProviderSummary[],
): Map<string, string> {
  const map = new Map<string, string>()
  for (const item of providers || []) {
    if (item.id && item.label) map.set(item.id, item.label)
  }
  for (const item of customProviders) {
    if (!item.id) continue
    const label = item.label || item.name
    if (label) map.set(item.id, label)
  }
  return map
}

/* ─── 分组与排序弹层（N-01） ─────────────────────────────── */

export function AccountsGroupsSheet({ onClose }: { onClose: () => void }) {
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [accounts, setAccounts] = useState<Account[]>([])
  const [labels, setLabels] = useState<Map<string, string>>(() => new Map())
  const [sorting, setSorting] = useState<AccountSorting | null>(null)
  const [savedGroups, setSavedGroups] = useState<ProviderGroupsSettings>({ groups: [], assignments: {} })
  const [groups, setGroups] = useState<ProviderCustomGroup[]>([])
  const [assignments, setAssignments] = useState<Record<string, string>>({})
  const [order, setOrder] = useState<string[]>([])
  const [initialOrder, setInitialOrder] = useState<string[]>([])
  const [newName, setNewName] = useState('')
  const [newColor, setNewColor] = useState(PROVIDER_GROUP_COLORS[0].key)
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [assignFor, setAssignFor] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError('')
    Promise.all([
      fetchAccounts(controller.signal),
      fetchProviderGroups(controller.signal).catch(() => null),
      fetchAccountSorting(controller.signal).catch(() => null),
      fetchCustomProviders(controller.signal).catch(() => null),
    ])
      .then(([accountRes, groupRes, sortingRes, customRes]) => {
        if (controller.signal.aborted) return
        const list = Array.isArray(accountRes?.accounts) ? accountRes.accounts : []
        const custom = Array.isArray(customRes?.providers) ? customRes.providers : []
        const labelMap = loadLabelMap(accountRes?.providers, custom)
        setAccounts(list)
        setLabels(labelMap)
        setSorting(sortingRes || null)
        const normalized = normalizeProviderGroups(groupRes)
        setSavedGroups(normalized)
        setGroups(normalized.groups.map(group => ({ ...group })))
        setAssignments({ ...normalized.assignments })
        // 提供商清单：账号里出现过的（按 priority 升序首次出现）+ 摘要里剩余的家
        const byPriority = list
          .slice()
          .sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0))
        const encounter: string[] = []
        for (const account of byPriority) {
          const provider = usesGroupPrefix(account.provider || '')
          if (!encounter.includes(provider)) encounter.push(provider)
        }
        for (const item of accountRes?.providers || []) {
          if (item.id && !encounter.includes(item.id)) encounter.push(item.id)
        }
        for (const item of custom) {
          if (item.id && !encounter.includes(item.id)) encounter.push(item.id)
        }
        const ordered = orderProviders(encounter, sortingRes || null)
        setOrder(ordered)
        setInitialOrder(ordered)
      })
      .catch(err => {
        if (controller.signal.aborted) return
        setLoadError(err instanceof Error ? err.message : t('加载分组设置失败'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [])

  const draftSettings: ProviderGroupsSettings = useMemo(
    () => ({ groups, assignments }),
    [groups, assignments],
  )
  const cleanDraftAssignments = useMemo(() => cleanAssignments(draftSettings), [draftSettings])
  const countsByGroup = useMemo(() => {
    const map = new Map<string, number>()
    for (const provider of order) {
      const gid = cleanDraftAssignments[provider]
      if (gid) map.set(gid, (map.get(gid) || 0) + 1)
    }
    return map
  }, [order, cleanDraftAssignments])
  const accountCountByProvider = useMemo(() => {
    const map = new Map<string, number>()
    for (const account of accounts) {
      const provider = usesGroupPrefix(account.provider || '')
      map.set(provider, (map.get(provider) || 0) + 1)
    }
    return map
  }, [accounts])
  const groupsDirty = useMemo(() => {
    const a = JSON.stringify(buildProviderGroupsSavePayload({ groups, assignments: cleanDraftAssignments }))
    const b = JSON.stringify(buildProviderGroupsSavePayload(savedGroups))
    return a !== b
  }, [groups, cleanDraftAssignments, savedGroups])
  const orderDirty = order.some((provider, index) => provider !== initialOrder[index])
  const dirty = groupsDirty || orderDirty

  const labelOf = (provider: string): string => {
    const known = labels.get(provider)
    return providerDisplayName(provider, known)
  }

  const handleAddGroup = () => {
    const result = addProviderGroup(
      { groups, assignments: cleanDraftAssignments },
      { id: makeProviderGroupId(groups), name: newName, color: newColor },
    )
    if (!result.ok) {
      store.toast(groupActionErrorText(result), 'danger')
      return
    }
    setGroups(result.settings.groups)
    setNewName('')
  }

  const handleCommitRename = () => {
    if (!editingGroupId) return
    const trimmed = editingName.trim()
    if (!trimmed) {
      setEditingGroupId(null)
      return
    }
    const result = renameProviderGroup(draftSettings, editingGroupId, trimmed)
    if (!result.ok) {
      store.toast(groupActionErrorText(result), 'danger')
      return
    }
    setGroups(result.settings.groups)
    setEditingGroupId(null)
    setEditingName('')
  }

  const handleDeleteGroup = (groupId: string) => {
    const next = deleteProviderGroup(draftSettings, groupId)
    setGroups(next.groups)
    setAssignments(next.assignments)
    if (editingGroupId === groupId) {
      setEditingGroupId(null)
      setEditingName('')
    }
  }

  const handleAssign = (provider: string, value: string) => {
    const next = assignProviderToGroup(draftSettings, provider, value === UNGROUPED_FILTER ? null : value)
    setAssignments(next.assignments)
  }

  const handleMove = (from: number, to: number) => {
    setOrder(previous => {
      if (from < 0 || from >= previous.length || to < 0 || to >= previous.length || from === to) return previous
      const next = [...previous]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }

  const handleSave = async () => {
    if (busy || !dirty) return
    setBusy(true)
    try {
      const payload = buildProviderGroupsSavePayload({ groups, assignments: cleanDraftAssignments })
      if (groupsDirty) {
        const saved = await saveProviderGroups(payload)
        const normalized = normalizeProviderGroups(saved)
        setSavedGroups(normalized)
        setGroups(normalized.groups.map(group => ({ ...group })))
        setAssignments({ ...normalized.assignments })
      }
      if (orderDirty) {
        const queue = buildReorderQueue(order, accounts)
        if (!queue.length) {
          store.toast(t('没有可重排的账号'), 'info')
        } else {
          await reorderAccounts(queue)
        }
      }
      store.toast(t('已保存分组与排序'), 'success')
      void store.refresh(true)
      onClose()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('保存分组与排序失败'), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const assignOptions: PickerOption[] = [
    { value: UNGROUPED_FILTER, label: t('未分组') },
    ...groups.map(group => ({ value: group.id, label: group.name })),
  ]

  return (
    <BottomSheet
      open
      title={t('分组与排序')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={busy || !dirty}
            onClick={() => void handleSave()}
          >
            {busy ? t('保存中…') : t('保存')}
          </button>
        </div>
      }
    >
      {loading ? (
        <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)', padding: '18px 4px' }}>
          {t('正在加载…')}
        </div>
      ) : loadError ? (
        <EmptyBlock icon='alert' title={t('加载分组设置失败')} description={loadError} />
      ) : (
        <>
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('自定义分组')}</div>
              <TonalChip>{t('{n} 个', { n: groups.length })}</TonalChip>
            </div>
            {groups.length === 0 ? (
              <div className='fc-inner-block' style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                {t('暂无自定义分组')}
                <br />
                {t('例如：订阅组、免费组')}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {groups.map(group => {
                  const isEditing = editingGroupId === group.id
                  return (
                    <div
                      key={group.id}
                      className='fc-inner-block'
                      style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                    >
                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: 999,
                          flex: 'none',
                          background: providerGroupColorHex(group.color),
                        }}
                      />
                      {isEditing ? (
                        <input
                          type='text'
                          className='fc-input'
                          style={{ flex: 1, minWidth: 0 }}
                          value={editingName}
                          autoFocus
                          maxLength={48}
                          onChange={e => setEditingName(e.target.value)}
                          onBlur={handleCommitRename}
                          onKeyDown={e => {
                            if (e.key === 'Enter') handleCommitRename()
                            if (e.key === 'Escape') {
                              setEditingGroupId(null)
                              setEditingName('')
                            }
                          }}
                        />
                      ) : (
                        <span
                          style={{
                            flex: 1,
                            minWidth: 0,
                            fontSize: 13,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {group.name}
                        </span>
                      )}
                      <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', flex: 'none' }}>
                        {t('{n} 家', { n: countsByGroup.get(group.id) || 0 })}
                      </span>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        disabled={busy}
                        onClick={() => {
                          setEditingGroupId(group.id)
                          setEditingName(group.name)
                        }}
                      >
                        {t('改名')}
                      </button>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill is-danger'
                        disabled={busy}
                        onClick={() => handleDeleteGroup(group.id)}
                      >
                        {t('删除')}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type='text'
                className='fc-input'
                style={{ flex: 1, minWidth: 0 }}
                value={newName}
                maxLength={48}
                placeholder={t('输入分组名称…')}
                onChange={e => setNewName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') handleAddGroup()
                }}
              />
              <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={busy} onClick={handleAddGroup}>
                {t('添加')}
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('色标')}</span>
              {PROVIDER_GROUP_COLORS.map(color => (
                <button
                  key={color.key}
                  type='button'
                  disabled={busy}
                  aria-label={t(color.label)}
                  title={t(color.label)}
                  onClick={() => setNewColor(color.key)}
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 999,
                    border: 0,
                    padding: 0,
                    cursor: 'pointer',
                    background: color.hex,
                    boxShadow: newColor === color.key ? '0 0 0 2px var(--fc-page), 0 0 0 4px var(--fc-text)' : 'none',
                  }}
                />
              ))}
            </div>
          </CommonCard>

          <SectionHeader
            title={t('提供商归属与顺序')}
            trailing={
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('仅用于收纳筛选，不影响路由规则')}
              </span>
            }
          />
          {order.length === 0 ? (
            <EmptyBlock icon='accounts' title={t('还没有添加任何账号')} />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {order.map((provider, index) => {
                const gid = cleanDraftAssignments[provider] || ''
                const activeGroup = groups.find(group => group.id === gid)
                return (
                  <CommonCard key={provider}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span
                        style={{
                          width: 20,
                          textAlign: 'center',
                          fontSize: 12,
                          fontWeight: 700,
                          color: 'var(--fc-text-tertiary)',
                          flex: 'none',
                        }}
                      >
                        {index + 1}
                      </span>
                      <ProviderAvatar provider={provider} label={labelOf(provider)} size={30} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13.5,
                            fontWeight: 700,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {labelOf(provider)}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                          {t('{n} 个账号', { n: accountCountByProvider.get(provider) || 0 })}
                        </div>
                      </div>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        disabled={busy || index === 0}
                        aria-label={t('上移')}
                        onClick={() => handleMove(index, index - 1)}
                      >
                        <GlyphIcon name='arrow-up' size={14} />
                      </button>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        disabled={busy || index === order.length - 1}
                        aria-label={t('下移')}
                        onClick={() => handleMove(index, index + 1)}
                      >
                        <GlyphIcon name='arrow-down' size={14} />
                      </button>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        type='button'
                        className='fc-filter-pill'
                        style={{
                          flex: 1,
                          justifyContent: 'space-between',
                          borderColor: activeGroup ? providerGroupColorHex(activeGroup.color) : undefined,
                        }}
                        disabled={busy}
                        onClick={() => setAssignFor(provider)}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: 999,
                              background: activeGroup ? providerGroupColorHex(activeGroup.color) : 'var(--fc-line)',
                            }}
                          />
                          {activeGroup ? activeGroup.name : t('未分组')}
                        </span>
                        <GlyphIcon name='chevron-down' size={13} />
                      </button>
                    </div>
                  </CommonCard>
                )
              })}
            </div>
          )}
        </>
      )}

      <PickerSheet
        open={Boolean(assignFor)}
        title={t('所属分组')}
        options={assignOptions}
        value={assignFor ? cleanDraftAssignments[assignFor] || UNGROUPED_FILTER : UNGROUPED_FILTER}
        onSelect={value => {
          if (assignFor) handleAssign(assignFor, value)
          setAssignFor(null)
        }}
        onClose={() => setAssignFor(null)}
      />
    </BottomSheet>
  )
}

/* ─── 单个提供商的分组设置（消耗顺序） ─────────────────── */

export function AccountsGroupSettingsSheet({
  provider,
  label,
  onClose,
}: {
  provider: string
  label?: string
  onClose: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [sorting, setSorting] = useState<AccountSorting | null>(null)
  const [rules, setRules] = useState<AccountSortRule[]>(() => defaultGroupSortRules(provider, null))
  const [subtitle, setSubtitle] = useState(label || '')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    Promise.all([
      fetchAccounts(controller.signal).catch(() => null),
      fetchAccountSorting(controller.signal).catch(() => null),
      fetchCustomProviders(controller.signal).catch(() => null),
    ])
      .then(([accountRes, sortingRes, customRes]) => {
        if (controller.signal.aborted) return
        const list = Array.isArray(accountRes?.accounts) ? accountRes.accounts : []
        setAccounts(list)
        setSorting(sortingRes || null)
        setRules(effectiveGroupSortRules(provider, sortingRes || null))
        const fromAccounts = accountRes?.providers?.find(item => item.id === provider)?.label
        const fromCustom = (customRes?.providers || []).find(item => item.id === provider)
        const resolved = label || fromCustom?.label || fromCustom?.name || fromAccounts
        if (resolved) setSubtitle(resolved)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [provider, label])

  const members = useMemo(() => accounts.filter(acc => (acc.provider || 'workbuddy') === provider), [accounts, provider])
  const enabledCount = members.filter(acc => acc.enabled !== false).length
  const disabledCount = members.length - enabledCount
  const limitedCount = members.filter(acc => {
    const now = Date.now()
    if (acc.upstreamCooldownUntil && acc.upstreamCooldownUntil > now) return true
    if (acc.providerCooldown?.resetAt && acc.providerCooldown.resetAt > now) return true
    for (const map of [acc.rateLimits, acc.routingCooldowns]) {
      if (!map) continue
      for (const info of Object.values(map)) {
        if (info?.resetAt && info.resetAt > now) return true
      }
    }
    return false
  }).length
  const customized = hasCustomGroupSort(provider, sorting)
  const activeSummary = ruleSummary(rules)
  const title = `${t(providerDisplayName(provider, subtitle || undefined))} · ${t('分组设置')}`

  const persistRules = async (next: AccountSortRule[] | null) => {
    if (busy) return
    setBusy(true)
    const previous = rules
    if (next) setRules(next)
    try {
      const saved = await saveAccountSorting({ provider, rules: next })
      setSorting(saved)
      setRules(effectiveGroupSortRules(provider, saved))
      store.toast(next ? t('消耗顺序已保存') : t('已恢复默认规则'), 'success')
    } catch (err) {
      setRules(previous)
      store.toast(err instanceof Error ? err.message : t('保存排序规则失败'), 'danger')
    } finally {
      setBusy(false)
    }
  }

  const handleMoveRule = (key: AccountSortRuleKey, direction: 'up' | 'down') => {
    const next = moveSortRule(rules, key, direction)
    if (JSON.stringify(next) !== JSON.stringify(rules)) void persistRules(next)
  }

  const handleRulePatch = (key: AccountSortRuleKey, patch: Partial<Omit<AccountSortRule, 'key'>>) => {
    const next = patchSortRule(rules, key, patch)
    void persistRules(next)
  }

  return (
    <BottomSheet
      open
      title={title}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%', alignItems: 'center' }}>
          <button
            type='button'
            className='fc-btn is-sm'
            disabled={busy || !customized}
            onClick={() => void persistRules(null)}
          >
            {t('恢复默认')}
          </button>
          <span style={{ flex: 1, fontSize: 11.5, color: 'var(--fc-text-tertiary)', textAlign: 'center' }}>
            {busy ? t('保存中…') : t('改动即时生效')}
          </span>
          <button type='button' className='fc-btn is-primary is-sm' disabled={busy} onClick={onClose}>
            {t('完成')}
          </button>
        </div>
      }
    >
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <ProviderAvatar provider={provider} label={subtitle || undefined} size={36} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{providerDisplayName(provider, subtitle || undefined)}</div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {t('{total} 个账号 · 启用 {enabled} · 禁用 {disabled}{limited}', {
                total: members.length,
                enabled: enabledCount,
                disabled: disabledCount,
                limited: limitedCount > 0 ? t(' · 限流 {n}', { n: limitedCount }) : '',
              })}
            </div>
          </div>
        </div>
      </CommonCard>

      {loading ? (
        <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)', padding: '12px 4px' }}>
          {t('正在加载…')}
        </div>
      ) : (
        <>
          <SectionHeader
            title={t('消耗顺序')}
            trailing={<TonalChip tone='primary'>{t('持续生效')}</TonalChip>}
          />
          <CommonCard>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('按优先级从上到下依次比较，前一项相同时比较下一项。账号页与全局路由共用，对后续新增账号持续生效；模型独立顺序会覆盖全局。')}
            </div>
            {rules.map((rule, index) => {
              const supported = isSortRuleSupported(provider, rule, sorting)
              const blocked = !supported
              return (
                <div
                  key={rule.key}
                  className='fc-inner-block'
                  style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: blocked ? 0.65 : 1 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        width: 18,
                        textAlign: 'center',
                        fontSize: 12,
                        fontWeight: 700,
                        color: 'var(--fc-text-tertiary)',
                      }}
                    >
                      {index + 1}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{ruleName(rule.key)}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.4 }}>
                        {blocked ? t('不支持') : ruleHint(rule.key)}
                      </div>
                    </div>
                    <CommonSwitch
                      checked={rule.on && !blocked}
                      disabled={blocked || busy}
                      onChange={next => handleRulePatch(rule.key, { on: next })}
                    />
                  </div>
                  {!blocked ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div style={{ flex: 1, display: 'flex', gap: 6 }}>
                        {ruleDirectionOptions(rule.key).map(option => {
                          const active = rule.dir === option.value && rule.on
                          return (
                            <button
                              key={option.value}
                              type='button'
                              className={`fc-filter-pill ${active ? 'is-active' : ''}`}
                              style={{ flex: 1, justifyContent: 'center', padding: '0 8px' }}
                              disabled={busy || !rule.on}
                              onClick={() => handleRulePatch(rule.key, { dir: option.value })}
                            >
                              {option.label}
                            </button>
                          )
                        })}
                      </div>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        disabled={busy || index === 0}
                        aria-label={t('提高优先级')}
                        onClick={() => handleMoveRule(rule.key, 'up')}
                      >
                        <GlyphIcon name='arrow-up' size={13} />
                      </button>
                      <button
                        type='button'
                        className='fc-btn is-sm is-pill'
                        disabled={busy || index === rules.length - 1}
                        aria-label={t('降低优先级')}
                        onClick={() => handleMoveRule(rule.key, 'down')}
                      >
                        <GlyphIcon name='arrow-down' size={13} />
                      </button>
                    </div>
                  ) : (
                    <div style={{ fontSize: 11.5, color: 'var(--fc-warning)' }}>{t('不可用')}</div>
                  )}
                </div>
              )
            })}
            <div
              className='fc-inner-block'
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12.5,
                color: 'var(--fc-text-secondary)',
              }}
            >
              <span style={{ width: 18, textAlign: 'center', fontSize: 12, fontWeight: 700, color: 'var(--fc-text-tertiary)' }}>
                {rules.length + 1}
              </span>
              <GlyphIcon name='shield' size={14} />
              <span style={{ fontWeight: 600 }}>{t('组内手动顺序')}</span>
              <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('固定兜底')}
              </span>
            </div>
            <div
              className='fc-inner-block'
              style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}
            >
              {activeSummary
                ? t('生效中：{rules}（手动拖动已锁定）', { rules: activeSummary })
                : t('仅按手动顺序，可在列表中拖动调整')}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
              {t('严格按消耗顺序使用账号需选择「顺序优先」；轮询、会话粘性及账号保护仍按原设置生效。')}
            </div>
          </CommonCard>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5, padding: '0 4px' }}>
            {t('修改本组账号的代理请回到账号页多选本组账号后使用「批量操作」。')}
          </div>
        </>
      )}
    </BottomSheet>
  )
}
