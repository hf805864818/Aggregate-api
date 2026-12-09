import { useState } from 'react'
import { t } from '../core/i18n'
import { connectToGateway, resolveGatewayBase, type ConnectOutcome } from '../core/profile-connect'
import {
  activateProfile,
  createProfile,
  deleteProfile,
  updateProfile,
  type ProfileEntry,
  type ProfileKind,
} from '../core/profiles'
import { store, useStore } from '../core/store'
import {
  BottomSheet,
  ListGroup,
  ListItem,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { useReloadSoon } from '../ui/useReloadSoon'

/**
 * 设置页「接入方式」一节（S2 双形态的管理面）。
 *
 * ── 两种动作是分开的，别混 ───────────────────────────────────
 *   · 设为当前 = 服务端记录（`active` + generation+1），不改变客户端连哪台网关；
 *   · 连接到这个网关 = 写 `agent2api.servers` + 切 activeServer，才真正换连接。
 * 上一版把「设为当前」当成「切换」并整页重载，界面说切了、客户端还连着旧的 ——
 * 这是本次修掉的 P0。
 *
 * ── local 是占位，不是可用项 ─────────────────────────────────
 * 内嵌网关（native crate）还没实现：激活一条 local 档案不会启动任何东西。
 * 所以列表里标「尚未支持」、不提供「连接到这个网关」、也不提供「设为当前」。
 */

const KIND_OPTIONS: ReadonlyArray<{ id: ProfileKind; label: string }> = [
  { id: 'gateway', label: '用网关服务器' },
  { id: 'local', label: '本机（尚未支持）' },
]

function kindLabel(profile: ProfileEntry): string {
  return profile.kind === 'local' ? t('本机') : t('网关')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ProfileSettingsSection() {
  const { profiles, profilesStatus, profilesError, server } = useStore()
  const { reloadStuck, reload } = useReloadSoon()
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<ProfileEntry | null>(null)
  const [actionError, setActionError] = useState('')
  const [connecting, setConnecting] = useState('')

  const currentBase = server?.base || ''
  const loading = profilesStatus === 'idle' || profilesStatus === 'loading'

  const openCreate = () => {
    setEditing(null)
    setActionError('')
    setEditorOpen(true)
  }

  const openEdit = (profile: ProfileEntry) => {
    setEditing(profile)
    setActionError('')
    setEditorOpen(true)
  }

  const handleConnect = (profile: ProfileEntry) => {
    setActionError('')
    setConnecting(profile.id)
    let outcome: ConnectOutcome
    try {
      outcome = connectToGateway({
        label: profile.label || profile.gatewayUrl,
        gatewayUrl: profile.gatewayUrl,
      })
      store.toast(t('已连接到该网关，正在重新加载'), 'success')
    } catch (error) {
      setActionError(errorText(error))
      setConnecting('')
      return
    }
    setConnecting('')
    // 网页形态已经在 connectToGateway 里发起跨 origin 跳转，这里不能再 reload
    // （会把跳转打回去）。
    if (outcome.kind === 'switched') reload()
  }

  return (
    <>
      <SectionHeader
        title={t('接入方式')}
        trailing={
          <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={openCreate}>
            {t('新建')}
          </button>
        }
      />

      {loading ? (
        <div
          role='status'
          aria-label={t('正在读取接入方式…')}
          className='fc-inner-block'
          style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
        >
          <span style={{ height: 12, width: '42%', borderRadius: 6, background: 'var(--fc-inset)' }} />
          <span style={{ height: 12, width: '66%', borderRadius: 6, background: 'var(--fc-inset)' }} />
        </div>
      ) : null}

      {profilesStatus === 'error' ? (
        <ListGroup>
          <ListItem
            icon='alert'
            title={t('读取接入方式失败')}
            subtitle={t(profilesError || '')}
            trailing={
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => void store.refreshProfiles()}
              >
                {t('重试')}
              </button>
            }
          />
        </ListGroup>
      ) : null}

      {profilesStatus === 'ready' && profiles.length === 0 ? (
        <ListGroup>
          <ListItem
            icon='server'
            title={t('还没选择接入方式')}
            subtitle={t('用网关服务器，或直接用本机内嵌网关')}
            chevron
            onClick={openCreate}
          />
        </ListGroup>
      ) : null}

      {profilesStatus === 'ready' && profiles.length > 0 ? (
        <ListGroup>
          {profiles.map(item => {
            const local = item.kind === 'local'
            const base = resolveGatewayBase(item.gatewayUrl)
            const connected = Boolean(base) && base === currentBase
            return (
              <ListItem
                key={item.id}
                icon={local ? 'server' : 'globe'}
                title={item.label || kindLabel(item)}
                subtitle={[
                  kindLabel(item),
                  item.gatewayUrl || null,
                  item.hasKey ? t('已保存密钥') : t('未设置密钥'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                trailing={
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {local ? <TonalChip tone='warning'>{t('尚未支持')}</TonalChip> : null}
                    {!local && item.active ? (
                      <TonalChip tone='success'>{t('当前档案')}</TonalChip>
                    ) : null}
                    {!local && item.gatewayUrl ? (
                      connected ? (
                        <TonalChip tone='primary'>{t('已连接')}</TonalChip>
                      ) : (
                        <button
                          type='button'
                          className='fc-btn is-tonal is-sm is-pill'
                          disabled={connecting === item.id}
                          onClick={event => {
                            event.stopPropagation()
                            handleConnect(item)
                          }}
                        >
                          {connecting === item.id ? t('正在连接…') : t('连接到这个网关')}
                        </button>
                      )
                    ) : null}
                  </div>
                }
                chevron
                onClick={() => openEdit(item)}
              />
            )
          })}
        </ListGroup>
      ) : null}

      {actionError ? (
        <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-danger)', padding: '0 4px' }}>
          {actionError}
        </div>
      ) : null}

      {reloadStuck ? (
        <div style={{ fontSize: 12.5, color: 'var(--fc-warning)', padding: '0 4px' }}>
          {t('页面没能自动重新加载，请手动刷新。')}
        </div>
      ) : null}

      <ListGroup>
        <ListItem
          icon='repeat'
          title={t('重新选择接入方式')}
          subtitle={t('重新打开首装向导，选择这台设备怎么接入。')}
          chevron
          onClick={() => store.openProfileWizard()}
        />
      </ListGroup>

      {editorOpen ? (
        <ProfileEditorSheet
          key={editing?.id || 'new'}
          profile={editing}
          onClose={() => setEditorOpen(false)}
        />
      ) : null}
    </>
  )
}

function ProfileEditorSheet({
  profile,
  onClose,
}: {
  profile: ProfileEntry | null
  onClose: () => void
}) {
  const creating = !profile
  const [kind, setKind] = useState<ProfileKind>(profile?.kind === 'local' ? 'local' : 'gateway')
  const [label, setLabel] = useState(profile?.label || '')
  const [address, setAddress] = useState(profile?.gatewayUrl || '')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  const local = kind === 'local'
  const gateway = !local

  const handleSave = async () => {
    if (busy || local) return
    setError('')
    if (gateway && !address.trim()) {
      setError(t('请填写网关地址'))
      return
    }
    setBusy(true)
    try {
      if (creating) {
        await createProfile({
          kind,
          label: label.trim(),
          ...(gateway ? { gatewayUrl: address.trim(), gatewayKey: key.trim() } : {}),
        })
      } else if (profile) {
        await updateProfile(profile.id, {
          label: label.trim(),
          ...(gateway
            ? { gatewayUrl: address.trim(), ...(key.trim() ? { gatewayKey: key.trim() } : {}) }
            : {}),
        })
      }
      await store.refreshProfiles()
      store.toast(t('接入方式已保存'), 'success')
      onClose()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleActivate = async () => {
    if (!profile || busy || local) return
    setError('')
    setBusy(true)
    try {
      await activateProfile(profile.id)
      await store.refreshProfiles()
      store.toast(t('已设为当前档案'), 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleClearKey = async () => {
    if (!profile || busy) return
    setError('')
    setBusy(true)
    try {
      // 显式传空串：后端把 `Some("")` 当「清空」，不传才是「保持原密钥」。
      await updateProfile(profile.id, { gatewayKey: '' })
      await store.refreshProfiles()
      store.toast(t('密钥已清除'), 'success')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    if (!profile || busy) return
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    setError('')
    setBusy(true)
    try {
      await deleteProfile(profile.id)
      await store.refreshProfiles()
      store.toast(t('接入方式已删除'), 'success')
      onClose()
    } catch (err) {
      setError(errorText(err))
      setConfirmDelete(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={creating ? t('新建接入方式') : t('编辑接入方式')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 8, width: '100%' }}>
          {!creating ? (
            <button
              type='button'
              className={`fc-btn ${confirmDelete ? 'is-primary' : 'is-danger'} is-pill`}
              disabled={busy}
              onClick={() => void handleDelete()}
            >
              {confirmDelete ? t('确认删除') : t('删除')}
            </button>
          ) : null}
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={busy || local || (gateway && !address.trim())}
            onClick={() => void handleSave()}
          >
            {local ? t('本机接入尚未开放') : busy ? t('保存中…') : t('保存')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {creating ? (
          <SegmentedControl
            inCard
            options={KIND_OPTIONS.map(item => ({ id: item.id, label: t(item.label) }))}
            value={kind}
            onChange={next => setKind(next)}
          />
        ) : null}

        <input
          type='text'
          className='fc-input'
          value={label}
          onChange={event => setLabel(event.target.value)}
          placeholder={t('备注名（选填）')}
        />

        {gateway ? (
          <>
            <input
              type='text'
              className='fc-input fc-mono'
              value={address}
              onChange={event => setAddress(event.target.value)}
              placeholder={t('例如 192.168.1.10:3065 或 https://gw.example.com')}
              autoCapitalize='off'
              autoCorrect='off'
            />
            <input
              type='password'
              className='fc-input fc-mono'
              value={key}
              onChange={event => setKey(event.target.value)}
              placeholder={
                profile?.hasKey ? t('留空则保持原密钥') : t('粘贴网关管理员 Key 或面板 API Key')
              }
            />
          </>
        ) : (
          <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('本机接入尚未开放：需要内嵌网关，S5 完成后可用。')}
          </div>
        )}

        {!creating && !local ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {profile && !profile.active ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={busy}
                onClick={() => void handleActivate()}
              >
                {t('设为当前')}
              </button>
            ) : null}
            {profile?.hasKey ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={busy}
                onClick={() => void handleClearKey()}
              >
                {t('清除密钥')}
              </button>
            ) : null}
          </div>
        ) : null}

        {confirmDelete ? (
          <div style={{ fontSize: 12.5, color: 'var(--fc-warning)' }}>
            {t('删除后不可恢复，确认再点一次。')}
          </div>
        ) : null}

        {error ? (
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-danger)' }}>{error}</div>
        ) : null}
      </div>
    </BottomSheet>
  )
}
