import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  fetchAccounts,
  fetchRoutingGroups,
  fetchRoutingWorkspace,
  previewRouting,
  saveRoutingGroup,
  type Account,
  type RouteGroups,
  type RouteGroup,
  type RouteMember,
  type RouteModelChoice,
  type RoutePreview,
  type RouteWorkspaceSorting,
} from '../core/api'
import { providerDisplayName } from '../core/format'
import { t } from '../core/i18n'
import {
  addRouteMembers,
  accountDisplayName,
  accountProvider,
  activeRouteMembers,
  blankRouteGroup,
  createRouteMembers,
  editRouteMember,
  groupCallExample,
  memberAccountOrderMode,
  moveMemberAccount,
  moveRouteMember,
  normalizeRouteGroupForSave,
  orderedMemberAccounts,
  removeRouteMember,
  routeChoiceKey,
  routeModelKey,
  setMemberAccountOrderMode,
  setRouteMemberIncluded,
  toggleMemberAccount,
  updateRouteGroupFields,
  validateRouteGroupDraft,
  type RouteGroupValidationCode,
} from '../core/routing-groups'
import { store, useStore } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  SearchField,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'

const STRATEGY_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'order', label: '顺序优先' },
  { value: 'rotate', label: '负载均衡' },
  { value: 'provider', label: '成员内轮询' },
]

const STICKY_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'auto', label: '自动' },
  { value: 'session', label: '会话内' },
  { value: 'turn', label: '每轮' },
  { value: 'off', label: '已停用' },
]

const PRIORITY_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: '', label: '跟随全局优先级' },
  { value: 'sticky', label: '会话粘滞 > 消耗顺序' },
  { value: 'consumption', label: '消耗顺序 > 会话粘滞' },
]

const ACCOUNT_ORDER_OPTIONS: ReadonlyArray<PickerOption> = [
  { value: 'followGroup', label: '跟随提供商组' },
  { value: 'manual', label: '本路由手动' },
]

type GroupDraft = {
  group: RouteGroup
  baseline: RouteGroup | null
  revision: string
  originalModel: string
}

function groupValidationText(code: RouteGroupValidationCode): string {
  switch (code) {
    case 'missing_name': return t('请填写组名')
    case 'name_too_long': return t('组名不能超过 64 个字符或含控制字符')
    case 'description_too_long': return t('说明不能超过 500 个字符')
    case 'owned_by_invalid': return t('归属厂商不能超过 64 个字符或含控制字符')
    case 'missing_model': return t('请填写对外模型 ID')
    case 'model_invalid': return t('对外模型 ID 格式不正确')
    case 'model_conflict': return t('对外模型 ID 已被占用，请换一个名称')
    case 'too_many_members': return t('一个路由组最多允许 256 个成员')
    case 'duplicate_member': return t('同一提供商的同一模型不能重复加入')
    case 'member_invalid': return t('成员信息不完整')
    case 'member_is_group': return t('路由组不能包含自己或其他路由组')
    case 'too_many_accounts': return t('路由组的账号候选数量过多')
    case 'duplicate_account': return t('成员账号重复')
    default: return t('路由组配置无效')
  }
}

function optionLabel(options: ReadonlyArray<PickerOption>, value: string, fallback: string): string {
  return options.find(option => option.value === value)?.label || fallback
}

function SmallButton({
  children,
  onClick,
  disabled,
  primary,
  danger,
}: {
  children: React.ReactNode
  onClick: () => void
  disabled?: boolean
  primary?: boolean
  danger?: boolean
}) {
  return (
    <button
      type='button'
      className={`fc-btn is-sm ${primary ? 'is-primary' : danger ? 'is-danger' : 'is-tonal'}`}
      style={{ height: 30, padding: '0 10px', fontSize: 12 }}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function MemberPickerSheet({
  open,
  choices,
  accounts,
  existingKeys,
  onAdd,
  onClose,
}: {
  open: boolean
  choices: RouteModelChoice[]
  accounts: Account[]
  existingKeys: Set<string>
  onAdd: (members: RouteMember[]) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  useEffect(() => {
    if (open) {
      setQuery('')
      setSelected([])
    }
  }, [open])
  const available = useMemo(() => choices.filter(choice => !existingKeys.has(routeChoiceKey(choice))), [choices, existingKeys])
  const byKey = useMemo(() => new Map(available.map(choice => [routeChoiceKey(choice), choice])), [available])
  const q = query.trim().toLowerCase()
  const visible = useMemo(() => {
    const list = q
      ? available.filter(choice =>
          `${choice.provider} ${choice.providerLabel} ${choice.model} ${choice.name}`.toLowerCase().includes(q))
      : available
    return list.slice(0, 120)
  }, [available, q])
  const toggle = (key: string) => {
    setSelected(current => (current.includes(key) ? current.filter(item => item !== key) : [...current, key]))
  }
  const picked = selected.flatMap(key => {
    const choice = byKey.get(key)
    return choice ? [choice] : []
  })
  const remaining = Math.max(0, 256 - existingKeys.size - selected.length)
  const confirm = () => {
    if (!picked.length) return
    onAdd(createRouteMembers(picked.slice(0, Math.max(0, 256 - existingKeys.size)), accounts))
    onClose()
  }
  return (
    <BottomSheet
      open={open}
      title={t('添加模型')}
      onClose={onClose}
      fixedHeader={
        <>
          <SearchField value={query} onChange={setQuery} placeholder={t('搜索提供商或模型')} inSheet />
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {t('已选 {n} 项', { n: picked.length })}
          </div>
        </>
      }
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>{t('取消')}</button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1.4 }}
            disabled={!picked.length || remaining < 0}
            onClick={confirm}
          >
            {picked.length ? t('添加 {n} 个模型', { n: picked.length }) : t('添加模型')}
          </button>
        </div>
      }
    >
      {visible.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visible.map(choice => {
            const key = routeChoiceKey(choice)
            const on = selected.includes(key)
            return (
              <div
                key={key}
                className='fc-inner-block'
                role='button'
                tabIndex={0}
                onClick={() => toggle(key)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  cursor: 'pointer',
                  borderColor: on ? 'var(--fc-primary)' : undefined,
                }}
              >
                <span
                  className='fc-chip'
                  style={{
                    width: 22, height: 22, padding: 0, justifyContent: 'center',
                    background: on ? 'var(--fc-primary)' : 'var(--fc-card)',
                    color: on ? '#fff' : 'var(--fc-text-tertiary)',
                  }}
                >
                  {on ? <GlyphIcon name='check' size={13} /> : null}
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {choice.model}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                    {providerDisplayName(choice.provider, choice.providerLabel)} · {t('{n} 个账号', { n: choice.accountCount })}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <EmptyBlock icon='search' title={t('没有匹配的候选')} />
      )}
    </BottomSheet>
  )
}

function MemberAccountsSheet({
  open,
  member,
  accounts,
  sorting,
  onSave,
  onClose,
}: {
  open: boolean
  member: RouteMember | null
  accounts: Account[]
  sorting?: RouteWorkspaceSorting | null
  onSave: (member: RouteMember) => void
  onClose: () => void
}) {
  const [local, setLocal] = useState<RouteMember | null>(member)
  const [modePicker, setModePicker] = useState(false)
  useEffect(() => {
    if (open && member) setLocal(structuredClone(member))
  }, [open, member])
  if (!member || !local) return null
  const mode = memberAccountOrderMode(local)
  const view = orderedMemberAccounts(local, accounts, sorting)
  const pool = accounts.filter(account => accountProvider(account) === member.provider)
  const byId = new Map(pool.map(account => [account.id, account]))
  const label = (id: string) => {
    const account = byId.get(id)
    return account ? accountDisplayName(account) : id
  }
  const status = (id: string, joined: boolean) => {
    const account = byId.get(id)
    if (!account) return joined ? t('账号已移除') : ''
    if (account.enabled === false) return t('账号已禁用')
    return joined ? t('参与本路由') : t('未参与本路由')
  }
  return (
    <>
      <BottomSheet
        open={open}
        title={t('参与账号')}
        onClose={onClose}
        fixedHeader={
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            {providerDisplayName(member.provider)} · {member.model}
          </div>
        }
        footer={
          <div style={{ display: 'flex', gap: 10, width: '100%' }}>
            <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>{t('取消')}</button>
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1.4 }}
              onClick={() => { onSave(local); onClose() }}
            >
              {t('应用到草稿')}
            </button>
          </div>
        }
      >
        <CommonCard>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55, marginBottom: 8 }}>
            {t('只影响这个路由成员，不改变账号启用状态，也不影响其他模型。新增账号需要手动加入。')}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{ flex: 1, fontSize: 12.5, fontWeight: 600 }}>{t('消耗顺序')}</div>
            <div style={{ width: 170 }}>
              <PickerTrigger
                valueLabel={t(optionLabel(ACCOUNT_ORDER_OPTIONS, mode, mode))}
                onClick={() => setModePicker(true)}
                ariaLabel={t('消耗顺序')}
              />
            </div>
          </div>
          {mode === 'followGroup' ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', marginTop: 6 }}>
              {t('当前跟随提供商组顺序，切为「本路由手动」后可单独调整')}
            </div>
          ) : null}
        </CommonCard>

        <SectionHeader title={t('已参与账号（{n}）', { n: view.joined.length })} />
        {view.joined.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {view.joined.map((id, index) => (
              <div key={id} className='fc-inner-block' style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    #{index + 1} {label(id)}
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{status(id, true)}</div>
                </div>
                <SmallButton
                  disabled={mode === 'followGroup' || index === 0}
                  onClick={() => setLocal(current => current ? moveMemberAccount(current, id, -1) : current)}
                >
                  {t('上移')}
                </SmallButton>
                <SmallButton
                  disabled={mode === 'followGroup' || index === view.joined.length - 1}
                  onClick={() => setLocal(current => current ? moveMemberAccount(current, id, 1) : current)}
                >
                  {t('下移')}
                </SmallButton>
                <SmallButton onClick={() => setLocal(current => current ? toggleMemberAccount(current, id) : current)}>
                  {t('移出')}
                </SmallButton>
              </div>
            ))}
          </div>
        ) : (
          <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('还没有参与账号')}
          </div>
        )}

        <SectionHeader title={t('未参与账号（{n}）', { n: view.excluded.length })} />
        {view.excluded.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {view.excluded.map(id => (
              <div key={id} className='fc-inner-block' style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{label(id)}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{status(id, false)}</div>
                </div>
                <SmallButton onClick={() => setLocal(current => current ? toggleMemberAccount(current, id) : current)}>
                  {t('加入路由')}
                </SmallButton>
              </div>
            ))}
          </div>
        ) : (
          <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {pool.length ? t('该提供商没有其他账号') : t('该提供商没有账号，请先到账号页添加。')}
          </div>
        )}
      </BottomSheet>
      <PickerSheet
        open={modePicker}
        title={t('选择消耗顺序')}
        options={[...ACCOUNT_ORDER_OPTIONS].map(option => ({ ...option, label: t(option.label) }))}
        value={mode}
        onSelect={next => setLocal(current => current
          ? setMemberAccountOrderMode(current, next === 'manual' ? 'manual' : 'followGroup', sorting)
          : current)}
        onClose={() => setModePicker(false)}
      />
    </>
  )
}

export function RoutingGroupsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { server } = useStore()
  const [data, setData] = useState<RouteGroups | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [reservedModels, setReservedModels] = useState<string[]>([])
  const [sorting, setSorting] = useState<RouteWorkspaceSorting | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useState<'list' | 'edit'>('list')
  const [draft, setDraft] = useState<GroupDraft | null>(null)
  const [picker, setPicker] = useState<'strategy' | 'sticky' | 'priority' | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [accountMemberId, setAccountMemberId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [preview, setPreview] = useState<RoutePreview | null>(null)
  const [previewing, setPreviewing] = useState(false)

  const allGroupModels = useMemo(
    () => (data?.groups || []).map(row => row.group.model),
    [data],
  )
  const existingKeys = useMemo(
    () => new Set(draft ? draft.group.members.map(routeChoiceKey) : []),
    [draft],
  )

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setError('')
    try {
      const [groupsRes, accountsRes, workspaceRes] = await Promise.all([
        fetchRoutingGroups(signal),
        fetchAccounts(signal).catch(() => null),
        fetchRoutingWorkspace(undefined, signal).catch(() => null),
      ])
      setData(groupsRes)
      setAccounts(Array.isArray(accountsRes?.accounts) ? accountsRes.accounts : [])
      setSorting(workspaceRes?.sorting || null)
      setReservedModels([
        ...(workspaceRes?.models || []),
        ...(workspaceRes?.configuredModels || []),
        ...groupsRes.groups.map(row => row.group.model),
        ...groupsRes.catalog.map(choice => choice.model),
      ])
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : t('读取路由组失败'))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const ac = new AbortController()
    setView('list')
    setDraft(null)
    setPreview(null)
    setConfirmDelete(false)
    setAccountMemberId(null)
    void load(ac.signal)
    return () => ac.abort()
  }, [open, load])

  const mutate = (mutateGroup: (group: RouteGroup) => RouteGroup) => {
    setDraft(current => (current ? { ...current, group: mutateGroup(structuredClone(current.group)) } : current))
    setPreview(null)
  }

  const startCreate = () => {
    if (!data) return
    setError('')
    setPreview(null)
    setConfirmDelete(false)
    setDraft({
      group: blankRouteGroup(),
      baseline: null,
      revision: data.newRevision,
      originalModel: '',
    })
    setView('edit')
  }

  const startEdit = (group: RouteGroup, revision: string) => {
    setError('')
    setPreview(null)
    setConfirmDelete(false)
    setDraft({
      group: structuredClone(group),
      baseline: structuredClone(group),
      revision,
      originalModel: group.model,
    })
    setView('edit')
  }

  const applyReloadedDraft = async () => {
    if (busy) return
    setLoading(true)
    setError('')
    try {
      const groupsRes = await fetchRoutingGroups()
      setData(groupsRes)
      setPreview(null)
      if (draft) {
        const row = groupsRes.groups.find(item => item.group.id === draft.group.id)
        if (row) {
          setDraft({ group: structuredClone(row.group), baseline: structuredClone(row.group), revision: row.revision, originalModel: row.group.model })
        } else {
          setView('list')
          setDraft(null)
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('读取路由组失败'))
    } finally {
      setLoading(false)
    }
  }

  const currentValidation = draft
    ? validateRouteGroupDraft(normalizeRouteGroupForSave(draft.group), {
        reservedModels,
        groupModels: allGroupModels,
        originalModel: draft.originalModel,
      })
    : ({ ok: true } as const)
  const validationText = currentValidation.ok ? '' : groupValidationText(currentValidation.code)
  const dirty = draft ? (draft.baseline ? JSON.stringify(draft.group) !== JSON.stringify(draft.baseline) : true) : false

  const save = async () => {
    if (!data || !draft || busy) return
    const normalized = normalizeRouteGroupForSave(draft.group)
    const check = validateRouteGroupDraft(normalized, {
      reservedModels,
      groupModels: allGroupModels,
      originalModel: draft.originalModel,
    })
    if (!check.ok) {
      setError(groupValidationText(check.code))
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await saveRoutingGroup({
        id: normalized.id,
        group: normalized,
        revision: draft.baseline ? draft.revision : data.newRevision,
      })
      setData(res)
      const row = res.groups.find(item => item.group.id === normalized.id)
      if (row) {
        setDraft({
          group: structuredClone(row.group),
          baseline: structuredClone(row.group),
          revision: row.revision,
          originalModel: row.group.model,
        })
        setReservedModels(current => [...new Set([...current.filter(model => routeModelKey(model) !== routeModelKey(draft.originalModel)), row.group.model])])
      }
      setPreview(null)
      store.toast(t('路由配置已保存，仅影响后续选路'), 'success')
    } catch (err) {
      const message = err instanceof Error ? err.message : t('保存失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setBusy(false)
    }
  }

  const removeGroup = async () => {
    if (!draft || busy) return
    if (!draft.baseline) {
      setView('list')
      setDraft(null)
      setConfirmDelete(false)
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await saveRoutingGroup({ id: draft.group.id, group: null, revision: draft.revision })
      setData(res)
      setReservedModels(current => current.filter(model => routeModelKey(model) !== routeModelKey(draft.originalModel)))
      store.toast(t('路由组已删除'), 'success')
      setDraft(null)
      setView('list')
      setConfirmDelete(false)
    } catch (err) {
      const message = err instanceof Error ? err.message : t('删除失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setBusy(false)
    }
  }

  const runPreview = async () => {
    if (!draft || previewing) return
    const normalized = normalizeRouteGroupForSave(draft.group)
    const check = validateRouteGroupDraft(normalized, {
      reservedModels,
      groupModels: allGroupModels,
      originalModel: draft.originalModel,
    })
    if (!check.ok) {
      setError(groupValidationText(check.code))
      return
    }
    setPreviewing(true)
    setError('')
    try {
      const result = await previewRouting({ model: normalized.model, group: normalized })
      setPreview(result)
    } catch (err) {
      const message = err instanceof Error ? err.message : t('预演失败')
      setError(message)
      store.toast(message, 'danger')
    } finally {
      setPreviewing(false)
    }
  }

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      store.toast(t('已复制'), 'success')
    } catch {
      store.toast(t('复制失败，请手动选择并复制'), 'danger')
    }
  }

  const active = draft ? activeRouteMembers(draft.group) : []
  const accountMember = draft && accountMemberId
    ? draft.group.members.find(member => member.id === accountMemberId) || null
    : null
  const baseUrl = server?.base || (typeof window !== 'undefined' ? window.location.origin : '')

  const pickerValue = picker === 'strategy'
    ? draft?.group.strategy || 'order'
    : picker === 'sticky'
      ? draft?.group.sticky || 'auto'
      : draft?.group.priority || ''
  const pickerOptions = picker === 'strategy' ? STRATEGY_OPTIONS : picker === 'sticky' ? STICKY_OPTIONS : PRIORITY_OPTIONS

  return (
    <>
      <BottomSheet
        open={open}
        title={view === 'list' ? t('自定义路由组') : draft?.baseline ? t('编辑路由组') : t('新建路由组')}
        onClose={onClose}
        actions={
          view === 'edit' ? (
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={loading || busy}
              onClick={() => void applyReloadedDraft()}
            >
              {t('重新读取')}
            </button>
          ) : (
            <button type='button' className='fc-btn is-sm is-pill' disabled={loading || busy} onClick={() => void load()}>
              {t('刷新')}
            </button>
          )
        }
        footer={
          view === 'list' ? (
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={onClose}>{t('关闭')}</button>
              <button
                type='button'
                className='fc-btn is-primary'
                style={{ flex: 1.4 }}
                disabled={!data || loading}
                onClick={startCreate}
              >
                {t('新建路由组')}
              </button>
            </div>
          ) : confirmDelete ? (
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={() => setConfirmDelete(false)}>
                {t('取消')}
              </button>
              <button type='button' className='fc-btn is-danger' style={{ flex: 1.4 }} disabled={busy} onClick={() => void removeGroup()}>
                {t('确认删除路由组')}
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <button type='button' className='fc-btn' style={{ flex: 0.8 }} onClick={() => { setView('list'); setDraft(null); setError('') }}>
                {t('返回列表')}
              </button>
              {draft?.baseline ? (
                <button type='button' className='fc-btn is-danger' style={{ flex: 0.8 }} disabled={busy} onClick={() => setConfirmDelete(true)}>
                  {t('删除')}
                </button>
              ) : null}
              <button
                type='button'
                className='fc-btn is-primary'
                style={{ flex: 1.4 }}
                disabled={busy || loading || !draft || !dirty || Boolean(validationText)}
                onClick={() => void save()}
              >
                {busy ? t('保存中…') : t('保存路由组')}
              </button>
            </div>
          )
        }
      >
        {view === 'list' ? (
          <>
            {loading && !data ? (
              <EmptyBlock icon='route' title={t('正在加载路由组…')} />
            ) : error && !data ? (
              <EmptyBlock icon='alert' title={t('读取路由组失败')} description={error} />
            ) : !data?.groups.length ? (
              <EmptyBlock
                icon='route'
                title={t('还没有自定义路由组')}
                description={t('把不同提供商、不同模型组合成一个对外入口')}
              />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {t('共 {n} 个路由组 · 点击查看或编辑', { n: data.groups.length })}
                </div>
                {data.groups.map(row => {
                  const group = row.group
                  const activeCount = activeRouteMembers(group).length
                  return (
                    <div
                      key={group.id}
                      className='fc-inner-block'
                      role='button'
                      tabIndex={0}
                      onClick={() => startEdit(group, row.revision)}
                      style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 6 }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ fontSize: 14, fontWeight: 700, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {group.name}
                        </div>
                        <TonalChip tone='primary'>{t('{n} 个成员', { n: activeCount })}</TonalChip>
                      </div>
                      <div className='fc-mono' style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{group.model}</div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <TonalChip>{t(optionLabel(STRATEGY_OPTIONS, group.strategy, group.strategy))}</TonalChip>
                        <TonalChip>{t(optionLabel(STICKY_OPTIONS, group.sticky, group.sticky))}</TonalChip>
                        {group.description ? <TonalChip>{group.description}</TonalChip> : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        ) : !draft ? null : (
          <>
            {error ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }} role='alert'>
                {error}
              </div>
            ) : null}

            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>
                    {t('组名')}
                  </div>
                  <input
                    className='fc-input'
                    maxLength={64}
                    value={draft.group.name}
                    placeholder={t('例如：日常省钱')}
                    onChange={e => mutate(group => updateRouteGroupFields(group, { name: e.target.value }))}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>
                    {t('对外模型 ID')}
                  </div>
                  <input
                    className='fc-input fc-mono'
                    value={draft.group.model}
                    placeholder='budget-chat'
                    onChange={e => mutate(group => updateRouteGroupFields(group, { model: e.target.value.slice(0, 256) }))}
                  />
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 4 }}>
                    {t('客户端使用这个模型 ID 发起请求；保存时会自动转成小写。')}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>
                    {t('说明（可选）')}
                  </div>
                  <textarea
                    className='fc-input'
                    rows={2}
                    maxLength={500}
                    value={draft.group.description}
                    onChange={e => mutate(group => updateRouteGroupFields(group, { description: e.target.value }))}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 4 }}>
                    {t('归属厂商（可选）')}
                  </div>
                  <input
                    className='fc-input fc-mono'
                    maxLength={64}
                    value={draft.group.ownedBy || ''}
                    placeholder='openai'
                    onChange={e => mutate(group => updateRouteGroupFields(group, { ownedBy: e.target.value }))}
                  />
                </div>
              </div>
            </CommonCard>

            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 6 }}>
                    {t('路由策略')}
                  </div>
                  <PickerTrigger
                    valueLabel={t(optionLabel(STRATEGY_OPTIONS, draft.group.strategy, draft.group.strategy))}
                    onClick={() => setPicker('strategy')}
                    ariaLabel={t('路由策略')}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 6 }}>
                    {t('会话粘滞')}
                  </div>
                  <PickerTrigger
                    valueLabel={t(optionLabel(STICKY_OPTIONS, draft.group.sticky, draft.group.sticky))}
                    onClick={() => setPicker('sticky')}
                    ariaLabel={t('会话粘滞')}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', fontWeight: 600, marginBottom: 6 }}>
                    {t('生效优先级')}
                  </div>
                  <PickerTrigger
                    valueLabel={t(optionLabel(PRIORITY_OPTIONS, draft.group.priority || '', t('跟随全局优先级')))}
                    onClick={() => setPicker('priority')}
                    ariaLabel={t('生效优先级')}
                  />
                </div>
              </div>
            </CommonCard>

            <SectionHeader
              title={t('成员模型（{n} 项参与）', { n: active.length })}
              trailing={
                <SmallButton primary onClick={() => setAddOpen(true)}>{t('添加模型')}</SmallButton>
              }
            />
            {draft.group.members.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {draft.group.members.map(member => {
                  const activeIndex = active.findIndex(item => item.id === member.id)
                  const totalAccounts = accounts.filter(account => accountProvider(account) === member.provider).length
                  const mode = memberAccountOrderMode(member)
                  return (
                    <div key={member.id} className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: member.included ? 1 : 0.68 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 13.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {member.included && activeIndex >= 0 ? `#${activeIndex + 1} ` : ''}{member.model}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                            {providerDisplayName(member.provider)} · {t('{selected} / {total} 个账号参与', { selected: member.accounts.length, total: totalAccounts })}
                            {mode === 'manual' ? ` · ${t('本路由手动')}` : ''}
                          </div>
                        </div>
                        <CommonSwitch
                          checked={member.included}
                          onChange={next => mutate(group => setRouteMemberIncluded(group, member.id, next))}
                        />
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <SmallButton
                          disabled={!member.included || activeIndex <= 0}
                          onClick={() => mutate(group => moveRouteMember(group, member.id, -1))}
                        >
                          {t('上移')}
                        </SmallButton>
                        <SmallButton
                          disabled={!member.included || activeIndex < 0 || activeIndex >= active.length - 1}
                          onClick={() => mutate(group => moveRouteMember(group, member.id, 1))}
                        >
                          {t('下移')}
                        </SmallButton>
                        <SmallButton onClick={() => setAccountMemberId(member.id)}>
                          {t('参与账号')}
                        </SmallButton>
                        <SmallButton danger onClick={() => mutate(group => removeRouteMember(group, member.id))}>
                          {t('移除')}
                        </SmallButton>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                {t('还没有参与模型。可以保存空路由，但请求会明确失败，不会回退全局。')}
              </div>
            )}

            {validationText ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }} role='alert'>
                {validationText}
              </div>
            ) : null}

            {draft.baseline ? (
              <>
                <SectionHeader title={t('调用示例')} />
                <CommonCard>
                  <pre className='fc-mono' style={{ margin: 0, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.55 }}>
                    {groupCallExample(draft.group, baseUrl || 'http://127.0.0.1:3065')}
                  </pre>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm'
                    style={{ width: '100%', marginTop: 8 }}
                    onClick={() => void copyText(groupCallExample(draft.group, baseUrl || 'http://127.0.0.1:3065'))}
                  >
                    {t('复制')}
                  </button>
                </CommonCard>
              </>
            ) : null}

            <SectionHeader title={t('草稿预演')} />
            <CommonCard>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55, marginBottom: 8 }}>
                {t('预演只读，不发送真实请求，也不保存配置。')}
              </div>
              <button
                type='button'
                className='fc-btn is-tonal is-sm'
                style={{ width: '100%' }}
                disabled={previewing || !draft.group.model.trim()}
                onClick={() => void runPreview()}
              >
                {previewing ? t('预演中…') : t('预演该路由组')}
              </button>
              {preview ? (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                    {t('可用候选（{n}）', { n: preview.queue.ordered?.length || 0 })}
                  </div>
                  {(preview.queue.ordered || []).slice(0, 8).map((entry, index) => (
                    <div key={`${entry.id}-${index}`} style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {index === 0 ? t('首选') : `#${index + 1}`} {entry.name || entry.id}
                      </span>
                      <span style={{ color: 'var(--fc-text-secondary)', flex: 'none' }}>
                        {providerDisplayName(entry.provider, entry.providerLabel)}
                      </span>
                    </div>
                  ))}
                  {(preview.queue.ordered || []).length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--fc-warning)' }}>{t('当前没有可用候选')}</div>
                  ) : null}
                  {(preview.queue.blocked || []).length ? (
                    <div style={{ fontSize: 12, color: 'var(--fc-warning)' }}>
                      {t('已跳过 {n} 个候选', { n: preview.queue.blocked?.length || 0 })}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </CommonCard>

            {confirmDelete ? (
              <div className='fc-inner-block' style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600 }}>
                {t('删除后此入口将不再接受请求。不会删除成员模型、提供商或账号。')}
              </div>
            ) : null}
          </>
        )}
      </BottomSheet>

      {draft ? (
        <>
          <PickerSheet
            open={picker !== null}
            title={
              picker === 'strategy'
                ? t('选择路由策略')
                : picker === 'sticky'
                  ? t('选择会话粘滞')
                  : t('选择生效优先级')
            }
            options={pickerOptions.map(option => ({ ...option, label: t(option.label) }))}
            value={pickerValue}
            onSelect={value => {
              if (picker === 'strategy') mutate(group => { const next = structuredClone(group); next.strategy = value; return next })
              else if (picker === 'sticky') mutate(group => { const next = structuredClone(group); next.sticky = value; return next })
              else mutate(group => {
                const next = structuredClone(group)
                if (value) next.priority = value
                else delete next.priority
                return next
              })
              setPicker(null)
            }}
            onClose={() => setPicker(null)}
          />

          <MemberPickerSheet
            open={addOpen}
            choices={data?.catalog || []}
            accounts={accounts}
            existingKeys={existingKeys}
            onAdd={members => mutate(group => addRouteMembers(group, members))}
            onClose={() => setAddOpen(false)}
          />

          <MemberAccountsSheet
            open={Boolean(accountMember)}
            member={accountMember}
            accounts={accounts}
            sorting={sorting}
            onSave={updated => mutate(group => editRouteMember(group, updated.id, () => updated))}
            onClose={() => setAccountMemberId(null)}
          />
        </>
      ) : null}
    </>
  )
}
