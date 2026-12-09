import { useState } from 'react'
import { t } from '../core/i18n'
import { connectToGateway } from '../core/profile-connect'
import { activateProfile, createProfile, type ProfileKind } from '../core/profiles'
import { store, useStore } from '../core/store'
import { DashboardCard, SegmentedControl } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { useReloadSoon } from '../ui/useReloadSoon'

/**
 * 首装向导（S2 双形态的入口）。
 *
 * ── 三个选项 ─────────────────────────────────────────────────
 *   gateway  用网关服务器：地址 + Key 都必填。创建后**串起三件事**：
 *            建档案 → 设为当前（服务端记录）→ 连接到这个网关（客户端地址表），
 *            然后整页重载。只做前两件是空承诺 —— 界面会显示「当前档案」，
 *            但客户端连的还是原来那台。
 *   local    用本机：**占位、不可提交**。内嵌网关（native crate）还没实现，
 *            选它就是「提示已切换、其实什么都没发生」。保留选项是为了让用户
 *            看得到 S5 的位置，而不是把这条路藏起来。
 *   later    稍后再说：创建本机档案但**不激活** —— 留空档案而不是什么都不建，
 *            让「当前没有接入方式」成为可枚举状态（主界面顶部提示条），
 *            而不是每次冷启动都再弹一次整页向导。
 *
 * ── 失败处理 ─────────────────────────────────────────────────
 * 后端把拒绝原因放在 `error` 字段（如「网关形态必须填写网关地址」），client 的
 * ApiError 已经把它抬成 message，这里原样展示，不吞、不改写。
 */

type WizardMode = 'gateway' | 'local' | 'later'

const MODE_OPTIONS: ReadonlyArray<{ id: WizardMode; label: string }> = [
  { id: 'gateway', label: '用网关服务器' },
  { id: 'local', label: '本机（尚未支持）' },
  { id: 'later', label: '稍后再说' },
]

export function ProfileOnboardingView() {
  const { profiles } = useStore()
  const { reloadStuck, reload } = useReloadSoon()
  const [mode, setMode] = useState<WizardMode>('gateway')
  const [label, setLabel] = useState('')
  const [address, setAddress] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const canCancel = profiles.length > 0
  const gateway = mode === 'gateway'
  const localDisabled = mode === 'local'

  const handleSubmit = async () => {
    if (busy || localDisabled) return
    setError('')
    // 从提示条回到向导时档案已经存在，「稍后再说」只是放弃这次选择 ——
    // 再建一份本机档案只会多出一条永远不会被激活的噪音记录。
    if (mode === 'later' && canCancel) {
      store.closeProfileWizard()
      return
    }
    if (gateway) {
      if (!address.trim()) {
        setError(t('请填写网关地址'))
        return
      }
      if (!key.trim()) {
        setError(t('请填写网关 Key'))
        return
      }
    }
    const kind: ProfileKind = gateway ? 'gateway' : 'local'
    setBusy(true)
    try {
      const created = await createProfile({
        kind,
        label: label.trim(),
        ...(gateway
          ? { gatewayUrl: address.trim(), gatewayKey: key.trim() }
          : { gatewayUrl: '', gatewayKey: '' }),
      })
      const profile = created?.profile
      if (!profile?.id) throw new Error(t('网关没有返回新建的档案'))

      if (mode === 'later') {
        // 不激活：档案先落库，主界面的提示条负责把用户领回来。
        await store.refreshProfiles()
        store.closeProfileWizard()
        store.toast(t('已创建本机档案，可随时在设置里选择接入方式'), 'info')
        setBusy(false)
        return
      }

      // 服务端记录：让这条档案成为「当前档案」（generation 推进，缓存按代失效）。
      await activateProfile(profile.id)
      // 客户端连接：真正把请求切到这条网关地址上。网页形态会直接跳转，
      // 打包形态写入地址表后由下面的 reload 生效。
      const outcome = connectToGateway({
        label: profile.label || profile.gatewayUrl,
        gatewayUrl: profile.gatewayUrl,
      })
      store.toast(t('已连接到该网关，正在重新加载'), 'success')
      setBusy(false)
      if (outcome.kind === 'switched') reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <div className='fc-app-shell'>
      <div
        className='fc-scroll-body no-dock'
        style={{ paddingTop: 'calc(var(--fc-safe-top) + 24px)' }}
      >
        <div style={{ margin: 'auto 0', width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <DashboardCard
            icon='server'
            title={canCancel ? t('添加接入方式') : t('选择接入方式')}
            subtitle={t('这台设备要用哪种方式接入？选择后可以随时在设置里切换。')}
          >
            <SegmentedControl
              inCard
              options={MODE_OPTIONS.map(item => ({ id: item.id, label: t(item.label) }))}
              value={mode}
              onChange={next => {
                setMode(next)
                setError('')
              }}
            />

            {mode === 'later' ? (
              <div
                className='fc-inner-block'
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
              >
                <GlyphIcon name='alert' size={16} />
                <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {t('先创建一份本机档案但不激活，主界面顶部会提示你回来选择接入方式。')}
                </span>
              </div>
            ) : localDisabled ? (
              <div
                className='fc-inner-block'
                style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
              >
                <GlyphIcon name='alert' size={16} />
                <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {t('本机接入尚未开放：需要内嵌网关，S5 完成后可用。')}
                </span>
              </div>
            ) : (
              <>
                <input
                  type='text'
                  className='fc-input'
                  value={label}
                  onChange={e => setLabel(e.target.value)}
                  placeholder={t('备注名（选填）')}
                />
                <input
                  type='text'
                  className='fc-input fc-mono'
                  value={address}
                  onChange={e => setAddress(e.target.value)}
                  placeholder={t('例如 192.168.1.10:3065 或 https://gw.example.com')}
                  autoCapitalize='off'
                  autoCorrect='off'
                />
                <input
                  type='password'
                  className='fc-input fc-mono'
                  value={key}
                  onChange={e => setKey(e.target.value)}
                  placeholder={t('粘贴网关管理员 Key 或面板 API Key')}
                />
              </>
            )}

            {error ? (
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-danger)' }}>
                {error}
              </div>
            ) : null}

            {reloadStuck ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-warning)' }}>
                {t('页面没能自动重新加载，请手动刷新。')}
              </div>
            ) : null}

            <button
              type='button'
              className='fc-btn is-primary'
              disabled={busy || localDisabled || (gateway && (!address.trim() || !key.trim()))}
              onClick={() => void handleSubmit()}
            >
              <GlyphIcon name={mode === 'later' ? 'clock' : 'check'} size={16} />
              <span>
                {localDisabled
                  ? t('本机接入尚未开放')
                  : busy
                    ? t('正在创建…')
                    : mode === 'later'
                      ? t('稍后再说')
                      : t('创建并进入')}
              </span>
            </button>

            {canCancel ? (
              <button
                type='button'
                className='fc-btn is-tonal is-pill'
                disabled={busy}
                onClick={() => store.closeProfileWizard()}
              >
                {t('取消')}
              </button>
            ) : null}
          </DashboardCard>
        </div>
      </div>
    </div>
  )
}
