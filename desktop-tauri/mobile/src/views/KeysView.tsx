import { useEffect, useMemo, useState } from 'react'
import { cloneKey, deleteKey, fetchKeys, updateKey, type GatewayKey, type KeysPayload } from '../core/api'
import { copyText, providerDisplayName, syncProviderLabels } from '../core/format'
import { t } from '../core/i18n'
import { serverIdentity } from '../core/servers'
import { store, useStore } from '../core/store'
import {
  CommonCard,
  CommonScaffold,
  CommonSwitch,
  EmptyBlock,
  RecordCard,
  SearchField,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import { ConfirmDialog } from '../ui/confirm-dialog'
import { GlyphIcon } from '../ui/icons'
import { PERIOD_KEYS, formatMetricShort, periodShort } from './KeyUsageLimitCard'
import { ccSwitchImportBlockReason } from '../core/cc-switch'

export function KeysView() {
  const { server, revision, navTabs } = useStore()
  const [keysData, setKeysData] = useState<KeysPayload | null>(null)
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({})
  const [keyword, setKeyword] = useState('')
  const [pendingConfirm, setPendingConfirm] = useState<
    { kind: 'delete' | 'disable'; item: GatewayKey } | null
  >(null)
  const [confirmBusy, setConfirmBusy] = useState(false)

  const loadKeys = async (signal?: AbortSignal) => {
    const id = serverIdentity()
    if (!server?.base) return
    try {
      const res = await fetchKeys(signal)
      if (serverIdentity() !== id) return
      syncProviderLabels(res.providers)
      setKeysData(res)
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    const ac = new AbortController()
    void loadKeys(ac.signal)
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, server?.base])

  const allKeys = keysData?.keys || []
  const filteredKeys = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    if (!q) return allKeys
    return allKeys.filter(k => {
      const name = (k.name || '').toLowerCase()
      const masked = (k.masked || k.key || '').toLowerCase()
      return name.includes(q) || masked.includes(q)
    })
  }, [allKeys, keyword])

  const handleToggleKey = async (item: GatewayKey, next: boolean) => {
    if (!item.id) return
    try {
      const updated = await updateKey(item.id, { enabled: next })
      setKeysData(updated)
      store.toast(next ? t('已启用 Key') : t('已停用 Key'), 'success')
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('更新 Key 失败'), 'danger')
    }
  }

  const handleDeleteKey = async (item: GatewayKey) => {
    if (!item.id) return
    try {
      const updated = await deleteKey(item.id)
      setKeysData(updated)
      store.toast(t('已删除 Key'), 'success')
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('删除 Key 失败'), 'danger')
    }
  }

  const keyRoleText = (item: GatewayKey) =>
    item.role === 'admin' ? t('管理员') : t('仅调模型')

  const keyScopeText = (item: GatewayKey): string => {
    const parts: string[] = []
    const providers = item.allowedProviders || []
    if (providers.length) {
      parts.push(
        item.providerListMode === 'deny'
          ? t('排除 {n} 个提供商', { n: providers.length })
          : t('限 {n} 个提供商', { n: providers.length }),
      )
    } else {
      parts.push(t('全提供商可用'))
    }
    const groups = item.allowedRoutingGroups || []
    if (groups.length) {
      parts.push(
        item.routingGroupListMode === 'deny'
          ? t('排除 {n} 个路由组', { n: groups.length })
          : t('限 {n} 个路由组', { n: groups.length }),
      )
    }
    const accounts = item.allowedAccounts || []
    if (accounts.length) {
      parts.push(
        item.accountListMode === 'deny'
          ? t('排除 {n} 个账号', { n: accounts.length })
          : t('限 {n} 个账号', { n: accounts.length }),
      )
    }
    const models = item.allowedModels || []
    if (models.length) {
      parts.push(
        item.modelListMode === 'deny'
          ? t('排除 {n} 个模型', { n: models.length })
          : t('限 {n} 个模型', { n: models.length }),
      )
    }
    return parts.join(t('、'))
  }

  const confirmDescription = (item: GatewayKey): string => {
    const name = item.name?.trim() || t('未命名 Key')
    return [
      t('Key 名称：{name}', { name }),
      t('角色：{role}', { role: keyRoleText(item) }),
      t('绑定范围：{scope}', { scope: keyScopeText(item) }),
    ].join('\n')
  }

  const confirmPending = async () => {
    if (!pendingConfirm || confirmBusy) return
    const current = pendingConfirm
    setConfirmBusy(true)
    try {
      if (current.kind === 'delete') await handleDeleteKey(current.item)
      else await handleToggleKey(current.item, false)
    } finally {
      setConfirmBusy(false)
      setPendingConfirm(null)
    }
  }

  const handleOpenCcSwitch = (item: GatewayKey) => {
    const blocked = ccSwitchImportBlockReason(item)
    if (blocked === 'disabled') {
      store.toast(t('请先启用此 Key 再导入'), 'danger')
      return
    }
    if (blocked === 'expired') {
      store.toast(t('此 Key 已过期，请先延长有效期'), 'danger')
      return
    }
    if (blocked === 'no-key') {
      store.toast(t('该 Key 未返回完整密钥，无法导入 CC Switch'), 'danger')
      return
    }
    store.openSheet({ kind: 'key-cc-switch', item })
  }

  const handleCloneKey = async (item: GatewayKey) => {
    if (!item.id) return
    try {
      const updated = await cloneKey(item.id)
      setKeysData(updated)
      const createdName = updated.created?.name?.trim()
      store.toast(
        createdName ? t('已克隆为「{name}」', { name: createdName }) : t('Key 已克隆'),
        'success',
      )
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('克隆 Key 失败'), 'danger')
    }
  }

  const stickyHeader =
    allKeys.length > 4 ? (
      <SearchField
        value={keyword}
        onChange={setKeyword}
        placeholder={t('搜索 Key 名称或内容…')}
      />
    ) : undefined

  const pendingItem = pendingConfirm?.item
  const pendingName = pendingItem?.name?.trim() || t('未命名 Key')
  return (
    <>
    <CommonScaffold
      title={t('Key')}
      badge={<TonalChip tone='primary'>{allKeys.length}</TonalChip>}
      onBack={navTabs.includes('keys') ? undefined : () => store.returnFromSubPage()}
      stickyHeader={stickyHeader}
      actions={
        <>
          <TonalIconButton
            icon='refresh'
            title={t('刷新')}
            onClick={() => void loadKeys()}
          />
          <TonalIconButton
            icon='plus'
            label={t('新建 Key')}
            primary
            onClick={() => store.openSheet({ kind: 'key-editor' })}
          />
        </>
      }
    >
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700 }}>{t('网关接口鉴权')}</div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {keysData?.authRequired
                ? t('已开启鉴权，调用接口须携带已启用的 Key')
                : t('当前未强制校验密钥，创建并启用后可分发给客户端')}
            </div>
          </div>
          <TonalChip tone={keysData?.authRequired ? 'success' : 'neutral'}>
            {keysData?.authRequired ? t('需 Key') : t('开放')}
          </TonalChip>
        </div>
      </CommonCard>

      {filteredKeys.length === 0 ? (
        <EmptyBlock
          icon='key'
          title={allKeys.length === 0 ? t('还没有创建网关 API Key') : t('没有匹配的 Key')}
          description={t('支持限制每把 Key 允许访问的提供商或模型范围')}
          action={
            allKeys.length === 0 ? (
              <button
                type='button'
                className='fc-btn is-primary is-pill'
                onClick={() => store.openSheet({ kind: 'key-editor' })}
              >
                <GlyphIcon name='plus' size={16} />
                <span>{t('创建第一把 Key')}</span>
              </button>
            ) : null
          }
        />
      ) : (
        filteredKeys.map((item, idx) => {
          const id = item.id || `key-${idx}`
          const revealed = Boolean(revealedIds[id])
          const secret = item.key || item.masked || ''
          const displaySecret = revealed
            ? secret
            : item.masked || (secret ? `${secret.slice(0, 6)}••••${secret.slice(-4)}` : '••••')
          const provList = item.allowedProviders || []

          return (
            <RecordCard key={id}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>{item.name || t('未命名 Key')}</div>
                  <div
                    className='fc-mono'
                    style={{
                      fontSize: 12,
                      color: 'var(--fc-text-secondary)',
                      marginTop: 2,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {displaySecret}
                  </div>
                </div>
                <CommonSwitch
                  checked={item.enabled !== false}
                  onChange={next => {
                    if (next) {
                      void handleToggleKey(item, true)
                    } else {
                      setPendingConfirm({ kind: 'disable', item })
                    }
                  }}
                />
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
                {t('停用或删除后，使用该 Key 的客户端会立即失败。')}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <TonalChip tone={item.role === 'admin' ? 'primary' : 'neutral'}>
                    {item.role === 'admin' ? t('管理员') : t('仅调模型')}
                  </TonalChip>
                  {item.expired || (item.expiresAt && item.expiresAt <= Date.now()) ? (
                    <TonalChip tone='danger'>{t('已过期')}</TonalChip>
                  ) : item.expiresAt ? (
                    <TonalChip tone='neutral'>
                      {t('到期 {date}', {
                        date: new Date(item.expiresAt).toLocaleString([], {
                          month: '2-digit',
                          day: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        }),
                      })}
                    </TonalChip>
                  ) : null}
                  {provList.length > 0 ? (
                    <TonalChip tone={item.providerListMode === 'deny' ? 'danger' : 'primary'}>
                      {item.providerListMode === 'deny' ? `${t('排除')} ` : ''}
                      {provList.slice(0, 2).map(p => providerDisplayName(p)).join('、')}
                      {provList.length > 2 ? ` +${provList.length - 2}` : ''}
                    </TonalChip>
                  ) : (
                    <TonalChip>{t('全提供商可用')}</TonalChip>
                  )}
                  {(item.allowedRoutingGroups?.length || 0) > 0 ? (
                    <TonalChip tone={item.routingGroupListMode === 'deny' ? 'danger' : 'primary'}>
                      {item.routingGroupListMode === 'deny'
                        ? t('排除 {n} 路由组', { n: item.allowedRoutingGroups?.length || 0 })
                        : t('限 {n} 路由组', { n: item.allowedRoutingGroups?.length || 0 })}
                    </TonalChip>
                  ) : null}
                  {(item.allowedAccounts?.length || 0) > 0 ? (
                    <TonalChip tone={item.accountListMode === 'deny' ? 'danger' : 'primary'}>
                      {item.accountListMode === 'deny'
                        ? t('排除 {n} 账号', { n: item.allowedAccounts?.length || 0 })
                        : t('限 {n} 账号', { n: item.allowedAccounts?.length || 0 })}
                    </TonalChip>
                  ) : null}
                  {(item.allowedModels?.length || 0) > 0 ? (
                    <TonalChip tone={item.modelListMode === 'deny' ? 'danger' : 'neutral'}>
                      {item.modelListMode === 'deny'
                        ? t('排除 {n} 模型', { n: item.allowedModels?.length || 0 })
                        : t('限 {n} 模型', { n: item.allowedModels?.length || 0 })}
                    </TonalChip>
                  ) : null}
                  {item.maxConcurrent && item.maxConcurrent > 0 ? (
                    <TonalChip
                      tone={
                        item.enabled !== false && (item.inFlight ?? 0) >= item.maxConcurrent
                          ? 'warning'
                          : 'neutral'
                      }
                    >
                      {t('并发 {cur}/{max}', {
                        cur: item.enabled !== false ? Math.max(0, item.inFlight ?? 0) : 0,
                        max: item.maxConcurrent,
                      })}
                    </TonalChip>
                  ) : null}
                  {item.usage?.exceeded ? (
                    <TonalChip tone='danger'>{t('已达上限')}</TonalChip>
                  ) : null}
                  {item.usageLimit ? (
                    PERIOD_KEYS.filter(period => Boolean(item.usageLimit?.[period])).map(period => {
                      const cap = item.usageLimit?.[period] as number
                      const used = item.usage
                        ? item.usageLimit?.metric === 'tokens'
                          ? item.usage[period].tokens
                          : item.usage[period].requests
                        : 0
                      const hit = used >= cap
                      return (
                        <TonalChip key={period} tone={hit ? 'danger' : 'neutral'}>
                          {`${periodShort(period)} ${formatMetricShort(item.usageLimit!.metric, used)} / ${formatMetricShort(item.usageLimit!.metric, cap)}`}
                        </TonalChip>
                      )
                    })
                  ) : null}
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {item.key ? (
                    <button
                      type='button'
                      className='fc-btn is-sm is-pill'
                      onClick={() => setRevealedIds(prev => ({ ...prev, [id]: !revealed }))}
                      aria-label={revealed ? t('隐藏密钥') : t('显示密钥')}
                    >
                      <GlyphIcon name={revealed ? 'eye-off' : 'eye'} size={14} />
                    </button>
                  ) : null}
                  {item.key ? (
                    <button
                      type='button'
                      className='fc-btn is-tonal is-sm is-pill'
                      onClick={async () => {
                        const ok = await copyText(item.key || '')
                        store.toast(ok ? t('已复制 API Key') : t('复制失败'), ok ? 'success' : 'danger')
                      }}
                    >
                      <GlyphIcon name='copy' size={13} />
                      <span>{t('复制')}</span>
                    </button>
                  ) : null}
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    onClick={() => void handleCloneKey(item)}
                    aria-label={t('克隆')}
                  >
                    <span>{t('克隆')}</span>
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    onClick={() => handleOpenCcSwitch(item)}
                    aria-label={t('一键导入到 CC Switch')}
                    title={t('一键导入到 CC Switch')}
                  >
                    <span>CC Switch</span>
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    onClick={() => store.openSheet({ kind: 'key-editor', item })}
                    aria-label={t('编辑')}
                  >
                    <GlyphIcon name='edit' size={14} />
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-danger is-sm is-pill'
                    onClick={() => setPendingConfirm({ kind: 'delete', item })}
                    aria-label={t('删除')}
                  >
                    <GlyphIcon name='trash' size={14} />
                  </button>
                </div>
              </div>
            </RecordCard>
          )
        })
      )}
    </CommonScaffold>
    {pendingConfirm && pendingItem ? (
      <ConfirmDialog
        title={
          pendingConfirm.kind === 'delete'
            ? pendingItem.role === 'admin'
              ? t('删除管理员 Key？')
              : t('删除这把 Key？')
            : t('停用这把 Key？')
        }
        message={
          pendingConfirm.kind === 'delete'
            ? `${confirmDescription(pendingItem)}\n\n${
                pendingItem.role === 'admin'
                  ? t('删除后使用该 Key 的客户端会立即失败，且不可恢复；该 Key 的管理面读写能力也会同步失效。')
                  : t('删除后使用该 Key 的客户端会立即失败，且不可恢复。')
              }`
            : `${confirmDescription(pendingItem)}\n\n${t('停用后使用该 Key 的客户端会立即失败，可随时重新启用。')}`
        }
        confirmLabel={pendingConfirm.kind === 'delete' ? t('删除 Key') : t('停用 Key')}
        danger
        busy={confirmBusy}
        requireText={
          pendingConfirm.kind === 'delete' && pendingItem.role === 'admin'
            ? pendingItem.name?.trim() || pendingName
            : undefined
        }
        onCancel={() => {
          if (!confirmBusy) setPendingConfirm(null)
        }}
        onConfirm={() => void confirmPending()}
      />
    ) : null}
    </>
  )
}
