import { useEffect, useState } from 'react'

import { hasPanelSession } from '../core/client'
import { t } from '../core/i18n'
import {
  LOCAL_GATEWAY_BASE,
  PROFILE_BOOT_TIMEOUT_MS,
  ensureLocalGateway,
  localGatewayReasonText,
  readLocalGatewayStatus,
  type LocalGatewayStatus,
} from '../core/local-gateway'
import { connectToGateway, resolveGatewayBase } from '../core/profile-connect'
import {
  activateProfile,
  createProfile,
  deleteProfile,
  updateProfile,
  type ProfileEntry,
  type ProfileKind,
} from '../core/profiles'
import { clearModePicked, openModePicker } from '../core/onboarding'
import { store, useStore } from '../core/store'
import {
  BottomSheet,
  ListGroup,
  ListItem,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { useConfirm } from '../ui/confirm-dialog'
import { InsecureHttpNotice } from '../ui/security-notice'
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
 * ── local 档案：能不能用是运行时判定的 ───────────────────────
 * 不再写死「本机（尚未支持）」。判据只有一条：
 *   `Capacitor.isPluginAvailable('LocalGateway')` 为真且 `status().available === true`
 * `readLocalGatewayStatus()` 把三种「不能用」分在 `reason` 里（`web` / `plugin` /
 * `library`），界面按它说清楚缺什么，而不是一律「尚未支持」。可用时：
 *   · 「连接到这个网关」先把本机网关拉起来（最多等 10 秒进 running）→ 设为当前档案
 *     → 再把客户端切到 `http://127.0.0.1:3065`；
 *   · 新建 local 档案同理：先起网关，建档后直接设为当前；
 *   · 本机网关首次使用还没有管理员账号，切过去之后没有会话就地把登录页推上来。
 * 顺序不能反 —— 先切连接再启动，中间那一瞬客户端连的是一台没在监听的端口。
 */

const KIND_OPTIONS: ReadonlyArray<{ id: ProfileKind; label: string }> = [
  { id: 'gateway', label: '用网关服务器' },
  { id: 'local', label: '本机' },
]

function kindLabel(profile: ProfileEntry): string {
  return profile.kind === 'local' ? t('本机') : t('网关')
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** local 档案能不能连 / 能不能新建：插件在注册表里且 native 库可用。 */
function localGatewayReady(status: LocalGatewayStatus | null): boolean {
  return status?.supported === true && status.available === true
}

/**
 * local 那一段说明。可用时讲清「不需要 Key + 要先有管理员账号」，
 * 不可用时按 `reason` 说缺的是插件、native 库，还是网页形态根本没有这条路。
 */
function localGatewayNote(status: LocalGatewayStatus | null): string {
  if (!status) return t('正在检查本机网关…')
  if (localGatewayReady(status)) return t('本机网关首次使用需要创建管理员账号，本机档案不需要 Key。')
  return localGatewayReasonText(status.reason)
}

export function ProfileSettingsSection() {
  const { profiles, profilesStatus, profilesError, server } = useStore()
  const { reloadStuck, reload } = useReloadSoon()
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<ProfileEntry | null>(null)
  const [actionError, setActionError] = useState('')
  const [connecting, setConnecting] = useState('')
  const [localGateway, setLocalGateway] = useState<LocalGatewayStatus | null>(null)

  // 本机网关能不能用是「安装包 + native 库」决定的，和用户点没点过无关，
  // 所以进页面读一次就够了；available 不会在会话中途变。
  useEffect(() => {
    let alive = true
    void readLocalGatewayStatus().then(next => {
      if (alive) setLocalGateway(next)
    })
    return () => {
      alive = false
    }
  }, [])

  const localReady = localGatewayReady(localGateway)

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

  /**
   * 「连接到这个网关」：先把它设为当前档案，再切客户端连接。
   *
   * 两种形态共用同一个顺序 —— 以前 gateway 只 `connectToGateway`、local 才先
   * `activateProfile`，结果网关档案「客户端连过去了，服务端当前档案却没变」，
   * generation 不推进，按代缓存的模型目录 / 会话仍是旧的。local 多一步「先确认网关在跑」。
   */
  const handleConnect = async (profile: ProfileEntry) => {
    setActionError('')
    setConnecting(profile.id)
    const local = profile.kind === 'local'
    try {
      if (local) {
        // 10 秒：档案这一步没有别的退路，早判失败只会把人推回去填服务器地址。
        await ensureLocalGateway(PROFILE_BOOT_TIMEOUT_MS)
      }
      await activateProfile(profile.id)
      const outcome = connectToGateway({
        label: profile.label || (local ? t('本机') : profile.gatewayUrl),
        gatewayUrl: local ? LOCAL_GATEWAY_BASE : profile.gatewayUrl,
      })
      // 本机网关首次使用还没有管理员账号：把登录页推上来，别让人对着 401 猜。
      // 判据取**目标服务器**的 `hasPanelSession()`，不是 store 里的 `session`：
      // `upsertServer` 以前不清旧网关的 session，切到本机后这个判断会拿到上一台的结果。
      if (local && !hasPanelSession()) {
        store.openAuth()
        store.toast(t('本机网关首次使用需要创建管理员账号'), 'info')
        return
      }
      store.toast(t('已连接到该网关，正在重新加载'), 'success')
      if (outcome.kind === 'switched') reload()
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setConnecting('')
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
            // local 档案的地址以本机网关常量为准：档案里存的那条可能是历史遗留
            // 的端口，连过去只会得到「拒绝连接」。
            const base = resolveGatewayBase(local ? LOCAL_GATEWAY_BASE : item.gatewayUrl)
            const connected = Boolean(base) && base === currentBase
            const connectable = local ? localReady : Boolean(item.gatewayUrl)
            // 第二行：网关档案给地址，local 给「固定地址」或「为什么用不了」——
            // 只说「尚未支持」等于把「缺 .so」和「网页形态」混成一句。
            const endpoint = local
              ? localReady
                ? LOCAL_GATEWAY_BASE
                : localGateway
                  ? localGatewayNote(localGateway)
                  : null
              : item.gatewayUrl || null
            return (
              <ListItem
                key={item.id}
                icon={local ? 'server' : 'globe'}
                title={item.label || kindLabel(item)}
                subtitle={[kindLabel(item), endpoint, item.hasKey ? t('已保存密钥') : t('未设置密钥')]
                  .filter(Boolean)
                  .join(' · ')}
                trailing={
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {local && !localReady ? (
                      <TonalChip tone='warning'>{t('不可用')}</TonalChip>
                    ) : null}
                    {!local && item.active ? (
                      <TonalChip tone='success'>{t('当前档案')}</TonalChip>
                    ) : null}
                    {connectable ? (
                      connected ? (
                        <TonalChip tone='primary'>{t('已连接')}</TonalChip>
                      ) : (
                        <button
                          type='button'
                          className='fc-btn is-tonal is-sm is-pill'
                          disabled={connecting === item.id}
                          onClick={event => {
                            event.stopPropagation()
                            void handleConnect(item)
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
          title={t('重新选择连接方式')}
          subtitle={t('回到首装页，重新选「用本机网关」还是「用网关服务器」。')}
          chevron
          onClick={() => {
            // 清掉「已经选过」的标记，再硬打开首装页：已配好服务器的设备也能回到
            // 「本机 / 网关服务器」这一步重新决定，而不是只能换地址。
            clearModePicked()
            openModePicker()
          }}
        />
      </ListGroup>

      {editorOpen ? (
        <ProfileEditorSheet
          key={editing?.id || 'new'}
          profile={editing}
          localGateway={localGateway}
          onClose={() => setEditorOpen(false)}
        />
      ) : null}
    </>
  )
}

function ProfileEditorSheet({
  profile,
  localGateway,
  onClose,
}: {
  profile: ProfileEntry | null
  localGateway: LocalGatewayStatus | null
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
  const { confirm, dialog: confirmDialog } = useConfirm()

  const local = kind === 'local'
  const gateway = !local
  // 新建 local 档案 = 现在就要用本机网关，所以和列表同一判据，不写死禁用。
  const localReady = localGatewayReady(localGateway)

  const handleSave = async () => {
    if (busy || (local && !localReady)) return
    setError('')
    if (gateway && !address.trim()) {
      setError(t('请填写网关地址'))
      return
    }
    setBusy(true)
    try {
      if (creating) {
        if (local) {
          // ① 本机网关先真起来（最多 10 秒）：档案建出来就是给它的，
          //    网关没跑起来就激活，只会得到一个指向未监听端口的「当前档案」。
          await ensureLocalGateway(PROFILE_BOOT_TIMEOUT_MS)
          const made = await createProfile({
            kind,
            label: label.trim(),
            // local 不需要 Key：本机网关的凭据是它自己的管理员账号，不是网关 Key。
            // 地址写常量而不是空串：档案里存的就是真正连的那台（127.0.0.1:3065）。
            gatewayUrl: LOCAL_GATEWAY_BASE,
            gatewayKey: '',
          })
          // ② 建完直接设为当前：用户在这一步的意图就是「用它」。
          if (made?.profile?.id) {
            await activateProfile(made.profile.id)
            // ③ 本机网关首次使用还没有管理员账号：切过去之后没有会话就推登录页。
            // 判据同样取目标服务器的 `hasPanelSession()`（见 handleConnect 的说明）。
            if (!hasPanelSession()) {
              store.openAuth()
              store.toast(t('本机网关首次使用需要创建管理员账号'), 'info')
            }
          }
        } else {
          await createProfile({
            kind,
            label: label.trim(),
            gatewayUrl: address.trim(),
            gatewayKey: key.trim(),
          })
        }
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
    if (!profile || busy) return
    setError('')
    setBusy(true)
    try {
      // local：「设为当前」之前得先确认网关在跑，不然当前档案指向的是个没监听的端口。
      if (local) await ensureLocalGateway(PROFILE_BOOT_TIMEOUT_MS)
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
    const ok = await confirm({
      title: t('清除密钥？'),
      message: t('清除后该接入方式将无法访问网关，需要重新填写 Key。'),
      confirmLabel: t('清除密钥'),
      danger: true,
    })
    if (!ok) return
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
            disabled={busy || (local && !localReady) || (gateway && !address.trim())}
            onClick={() => void handleSave()}
          >
            {local && !localReady
              ? t('本机接入尚未开放')
              : busy
                ? t('保存中…')
                : t('保存')}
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
            <InsecureHttpNotice base={address} />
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
            {localGatewayNote(localGateway)}
            {localReady ? (
              <>
                {' '}
                <span className='fc-mono'>{LOCAL_GATEWAY_BASE}</span>
              </>
            ) : null}
          </div>
        )}

        {!creating ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {profile && !profile.active ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={busy || (local && !localReady)}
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
      {confirmDialog}
    </BottomSheet>
  )
}
