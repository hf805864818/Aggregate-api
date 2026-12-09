import { useState } from 'react'
import { t } from '../core/i18n'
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

/**
 * 设置页「接入方式」一节（S2 双形态的管理面）。
 *
 * ── 为什么切换后整页重载 ─────────────────────────────────────
 * 激活会让后端 `generation + 1`，模型目录 / 头像 / 会话都按代缓存。前端没有
 * 一套「按代失效」的重建路径，所以切完直接重载页面 —— 最小实现，不会留下
 * 一半旧数据一半新数据的中间态。
 *
 * ── 为什么删除失败要原样展示 ─────────────────────────────────
 * 生效中的档案后端会拒绝（「不能删除正在使用的档案，请先切换到其它档案」）。
 * 这条拒绝是产品语义的一部分，吞掉它用户只会看到「点了没反应」。
 */

const KIND_OPTIONS: ReadonlyArray<{ id: ProfileKind; label: string }> = [
  { id: 'gateway', label: '用网关服务器' },
  { id: 'local', label: '用本机' },
]

function kindLabel(profile: ProfileEntry): string {
  return profile.kind === 'local' ? t('本机') : t('网关')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function ProfileSettingsSection() {
  const { profiles, profilesStatus, profilesError } = useStore()
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<ProfileEntry | null>(null)
  const [actionError, setActionError] = useState('')
  const [switching, setSwitching] = useState('')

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

  const handleActivate = async (id: string) => {
    setActionError('')
    setSwitching(id)
    try {
      await activateProfile(id)
      store.toast(t('已切换，正在重新加载'), 'success')
      window.setTimeout(() => window.location.reload(), 600)
    } catch (error) {
      setActionError(errorText(error))
      setSwitching('')
    }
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

      {profilesStatus === 'error' && profilesError ? (
        <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
          {profilesError}
        </div>
      ) : null}

      {profiles.length === 0 ? (
        <ListGroup>
          <ListItem
            icon='server'
            title={t('还没选择接入方式')}
            subtitle={t('用网关服务器，或直接用本机内嵌网关')}
            chevron
            onClick={openCreate}
          />
        </ListGroup>
      ) : (
        <ListGroup>
          {profiles.map(item => (
            <ListItem
              key={item.id}
              icon={item.kind === 'local' ? 'server' : 'globe'}
              title={item.label || kindLabel(item)}
              subtitle={[
                kindLabel(item),
                item.gatewayUrl || null,
                item.hasKey ? t('已保存密钥') : t('未设置密钥'),
              ]
                .filter(Boolean)
                .join(' · ')}
              trailing={
                item.active ? (
                  <TonalChip tone='success'>{t('当前生效')}</TonalChip>
                ) : (
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={Boolean(switching)}
                    onClick={event => {
                      event.stopPropagation()
                      void handleActivate(item.id)
                    }}
                  >
                    {switching === item.id ? t('切换中…') : t('切换')}
                  </button>
                )
              }
              chevron
              onClick={() => openEdit(item)}
            />
          ))}
        </ListGroup>
      )}

      {actionError ? (
        <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-danger)', padding: '0 4px' }}>
          {actionError}
        </div>
      ) : null}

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

  const gateway = kind === 'gateway'

  const handleSave = async () => {
    if (busy) return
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

  const handleDelete = async () => {
    if (!profile || busy) return
    setError('')
    setBusy(true)
    try {
      await deleteProfile(profile.id)
      await store.refreshProfiles()
      store.toast(t('接入方式已删除'), 'success')
      onClose()
    } catch (err) {
      setError(errorText(err))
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
              className='fc-btn is-danger is-pill'
              disabled={busy}
              onClick={() => void handleDelete()}
            >
              {t('删除')}
            </button>
          ) : null}
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={busy || (gateway && !address.trim())}
            onClick={() => void handleSave()}
          >
            {busy ? t('保存中…') : t('保存')}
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
              placeholder={profile?.hasKey ? t('留空则保持原密钥') : t('粘贴网关管理员 Key 或面板 API Key')}
            />
          </>
        ) : (
          <div className='fc-inner-block' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
            {t('本机内嵌网关，不需要地址与密钥，直接在本机运行。')}
          </div>
        )}

        {error ? (
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-danger)' }}>{error}</div>
        ) : null}
      </div>
    </BottomSheet>
  )
}
