import { useEffect, useState } from 'react'

import { ApiError, hasPanelSession, readApiKey, storeApiKey } from '../core/client'
import { t } from '../core/i18n'
import {
  LOCAL_GATEWAY_BASE,
  PROFILE_BOOT_TIMEOUT_MS,
  ensureLocalGateway,
  localGatewayReasonText,
  readLocalGatewayStatus,
  type LocalGatewayStatus,
} from '../core/local-gateway'
import { connectToGateway } from '../core/profile-connect'
import { activateProfile, createProfile, type ProfileKind } from '../core/profiles'
import { openModePicker } from '../core/onboarding'
import { isLocalGatewayBase } from '../core/local-gateway'
import { store, useStore } from '../core/store'
import { DashboardCard, SegmentedControl } from '../ui/components'
import { InsecureHttpNotice } from '../ui/security-notice'
import { GlyphIcon } from '../ui/icons'
import { useReloadSoon } from '../ui/useReloadSoon'

/**
 * 首装向导（S2 双形态的入口）。
 *
 * ── 三个选项 ─────────────────────────────────────────────────
 *   gateway  用网关服务器：地址 + Key 都必填。创建后**串起五件事**：
 *            地址落库 → Key 落盘 → 建档 → 设为当前（服务端记录）→ 连接到这个网关
 *            （客户端地址表），然后整页重载。
 *   local    用本机：**按实际可用性决定**（不再写死禁用）。先
 *            `LocalGateway.start({home:'',ui:'',port:3065})` 再 10 秒轮询 `status()`，
 *            真进运行态才建档 / 激活，然后在没有管理员会话时把人送去登录。
 *            能不能选由安装包决定，见下面「local 三态」。
 *   later    稍后再说：创建本机档案但**不激活** —— 留空档案而不是什么都不建，
 *            让「当前没有接入方式」成为可枚举状态（主界面顶部提示条），
 *            而不是每次冷启动都再弹一次整页向导。
 *
 * ── local 三态：可用 / 明确不可用 / 网页形态 ──────────────────
 * `readLocalGatewayStatus()` 已经把三种「不能用」分开（`reason`）：
 *   ''        可用 —— 插件在注册表里，且 `status().available === true`
 *             （Android 的 .so 打进了包、iOS 的 .a 链上了）；
 *   'plugin'  安装包没把 `LocalGateway` 插件编进去；
 *   'library' 插件在、native 库没链上（iOS 缺 .a，Android 缺 .so）；
 *   'web'     网页形态压根没有本机网关这条路。
 * 后三种一律禁用提交，但文案按 `reason` 说清楚缺什么 —— 混成一句「尚未支持」
 * 会让三种人朝同一个错方向查。
 *
 * ── 为什么 Key 必须比建档先落盘 ────────────────────────────────
 * 下面 gateway 分支的顺序有硬约束，别调。`storeApiKey()` 写的是「**当前服务器**」
 * 那一格（`agent2api.webKey.<id>`），而建档 / 激活这两条请求本身就走
 * `buildHeaders()` —— 它们带的是**当时已有**的凭据。首装时本机没有任何凭据，
 * 先建档就是 401 `panel_login_required`：用户填了 Key 却被要求「先登录」。所以顺序：
 *
 *     upsertServer({name, base})  →  storeApiKey(key)  →  createProfile  →  activateProfile
 *
 * 且 `upsertServer` 与 `storeApiKey` 之间**不能有 await**：`upsertServer` 会顺手
 * 触发一次会话刷新（`void store.refresh(true)`），那次刷新在同一个 tick 的微任务里
 * 读 header，Key 必须已经在那里了。
 *
 * local 分支没有 Key，但顺序同样是硬的：本机网关先真的跑起来 → 把客户端指到
 * 127.0.0.1:3065 → 建档 → 激活。反过来的话，建档请求会发给一台还没监听的本机端口。
 *
 * ── 失败怎么收 ────────────────────────────────────────────────
 *   网关起不来                       → 原样报（含库缺失 / 插件缺失的具体原因）；
 *   Key 没写进本机（localStorage 拒写）→ 回滚刚建的地址，报错；
 *   Key 写进去了、建档失败            → **保留 Key**，重试不用重填；
 *   401 panel_login_required        → 没凭据 / Key 不被认可：提示用管理员账号登录，
 *                                      并把人送到登录页；
 *   403 含「受限」                    → 受限 Key 没有管理权限，改接入方式这条路走不通；
 *   其他 403                         → 需要管理员会话。
 * 后端把拒绝原因放在 `error` 字段（如「受限 API Key 不能访问管理接口」），client 的
 * ApiError 已经把它抬成 message，这里只做**归类**，不改写原文。
 */

type WizardMode = 'gateway' | 'local' | 'later'

/**
 * 选项名不写「尚未支持」：本机到底能不能用是**这个安装包**决定的，进页面读一次
 * `status()` 才知道，把结论写死进标签等于替用户先下结论。不可用时的原因由下方
 * 说明块按 `reason` 给出。
 */
const MODE_OPTIONS: ReadonlyArray<{ id: WizardMode; label: string }> = [
  { id: 'gateway', label: '用网关服务器' },
  { id: 'local', label: '本机' },
  { id: 'later', label: '稍后再说' },
]

/**
 * 401 会把人送去登录页（整页换成 AuthGateView），向导随之卸载。
 * 登录完回到向导时不该让用户重填地址和 Key —— 存一份内存草稿，
 * 只在本次会话有效，不落盘（Key 本身由 `storeApiKey` 另行保管）。
 */
const draft = { label: '', address: '', key: '' }

type Failure = { text: string; canLogin: boolean }

/** 把异常收成一句可展示的话 + 是否需要「去登录」这条路。 */
function classifyFailure(error: unknown): Failure {
  const status = error instanceof ApiError ? error.status : 0
  const type = error instanceof ApiError ? error.type : ''
  const detail = error instanceof Error ? error.message.trim() : String(error ?? '').trim()
  if (status === 401 && type === 'panel_login_required') {
    return { text: t('请用管理员账号登录'), canLogin: true }
  }
  if (status === 401) {
    // 走到这里说明 Key 被服务端明确否掉（invalid_api_key），不是「没带凭据」。
    return { text: t('网关没有接受这把 Key，请检查 Key 是否正确'), canLogin: false }
  }
  if (status === 403) {
    if (detail.includes('受限')) {
      return { text: t('这把 Key 是受限 Key，不能改接入方式'), canLogin: true }
    }
    return { text: t('需要管理员会话才能修改接入方式，请用管理员账号登录'), canLogin: true }
  }
  return { text: detail || t('创建接入方式失败，请稍后重试'), canLogin: false }
}

/** Key 已经写好、但建档/激活失败：原样归类，另外说清「不用重填」。 */
function keepKeyFailure(error: unknown): Failure {
  const base = classifyFailure(error)
  return { text: `${base.text}（${t('Key 已保存到本机，重试即可，不用重新填写')}）`, canLogin: base.canLogin }
}

export function ProfileOnboardingView() {
  const { profiles, server, profileWizardOpen, profileWizardPreset } = useStore()
  const { reloadStuck, reload } = useReloadSoon()
  /** 从首装页「用本机网关」进来时预置 local；否则回落到网关形态。 */
  const [mode, setMode] = useState<WizardMode>(profileWizardPreset === 'local' || isLocalGatewayBase(server?.base || '') ? 'local' : 'gateway')
  const [label, setLabel] = useState(draft.label)
  // 地址只填一次：已经配好的服务器直接用它的 base（首装页刚写过的那条），
  // 用户不用在两张表单里各输一遍。
  const [address, setAddress] = useState(draft.address || server?.base || '')
  const [key, setKey] = useState(draft.key)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  /** 读不到状态时是 null：还没结论，按「不可提交」处理，文案说正在检查。 */
  const [localGateway, setLocalGateway] = useState<LocalGatewayStatus | null>(null)

  // 本机网关能不能用是「安装包 + native 库」决定的，和用户点没点过无关 ——
  // 进页面读一次就够，`available` 不会在会话中途变。
  useEffect(() => {
    let alive = true
    void readLocalGatewayStatus().then(next => {
      if (alive) setLocalGateway(next)
    })
    return () => {
      alive = false
    }
  }, [])

  const canCancel = profiles.length > 0
  /**
   * 门禁外硬打开的向导（首装页「用本机网关」、提示条回到向导）没有下文可退：
   * 给一个左上角返回，关掉向导并回到二选一，避免整页向导变成第二个死角。
   */
  const canBack = profileWizardOpen
  /**
   * 已有管理面板会话时，网关档案的 Key 可以留空：`POST /api/profiles` 只要求
   * 地址，凭据来自会话本身。首装时没有会话才必须填 Key（或先去登录）。
   */
  const signedIn = hasPanelSession()
  const gateway = mode === 'gateway'
  /**
   * 本机可用 = 插件在注册表里（`supported`，网页形态为 false）且 native 库能用
   * （`available`，缺 .so / .a 时为 false）。两个条件缺一不可：只看 supported
   * 会把「库是占位桩」的包也放进来，点了才发现起不来。
   */
  const localReady = localGateway?.supported === true && localGateway.available === true
  const local = mode === 'local'
  const localDisabled = local && !localReady

  const rememberDraft = (next: { label?: string; address?: string; key?: string }) => {
    if (next.label !== undefined) {
      draft.label = next.label
      setLabel(next.label)
    }
    if (next.address !== undefined) {
      draft.address = next.address
      setAddress(next.address)
    }
    if (next.key !== undefined) {
      draft.key = next.key
      setKey(next.key)
    }
  }

  const goLogin = () => {
    // 走可取消的登录覆盖层（AuthGateView + onClose → dismissAuth）：向导里的
    // 「去登录」是用户可放弃的一步，不是凭证失守后的强制拦截。用 authLost 会把
    // 向导整页换掉（组件卸载、失败提示与进行中的状态全丢），登录回来还得从头再点。
    // authLost 只留给 client.ts 的 401 处理器（真实凭证失守）。
    store.openAuth()
  }

  /** 左上角返回：关向导；本来就没有可回的档案时，退回二选一。 */
  const handleBack = () => {
    store.closeProfileWizard()
    if (!canCancel) openModePicker()
  }

  /**
   * 收口一个失败：展示文案；401 这类「本机没凭据」的情况直接送登录页
   * （只有 401 才跳，403 是权限/角色问题，跳过去也解决不了，给个「去登录」就够了）。
   */
  const failWith = (failure: Failure, error: unknown) => {
    setFailure(failure)
    if (failure.canLogin && error instanceof ApiError && error.status === 401) goLogin()
    setBusy(false)
  }

  /** 本机那一段说明：检查中 / 具体缺什么 / 可用时讲清地址与管理员账号。 */
  const localNote = (): string => {
    if (!localGateway) return t('正在检查本机网关…')
    if (localReady) return t('本机网关首次使用需要创建管理员账号，本机档案不需要 Key。')
    return localGatewayReasonText(localGateway.reason)
  }

  const handleSubmit = async () => {
    if (busy || localDisabled) return
    setFailure(null)
    // 从提示条回到向导时档案已经存在，「稍后再说」只是放弃这次选择 ——
    // 再建一份本机档案只会多出一条永远不会被激活的噪音记录。
    if (mode === 'later' && canCancel) {
      store.closeProfileWizard()
      return
    }
    if (gateway) {
      if (!address.trim()) {
        setFailure({ text: t('请填写网关地址'), canLogin: false })
        return
      }
      // Key 不是必填：已有管理面板会话时凭据来自会话，后端只要求网关地址。
      // 没有会话才需要一把管理员 Key —— 或者先去登录，登录回来同样可以不填。
      if (!key.trim() && !signedIn) {
        setFailure({ text: t('请填写网关 Key'), canLogin: true })
        return
      }
    }
    const kind: ProfileKind = gateway ? 'gateway' : 'local'
    const trimmedKey = key.trim()
    setBusy(true)
    try {
      if (gateway) {
        // ① 地址先落库并设为当前：`storeApiKey` 写的是「当前服务器」的槽位，
        //    顺序反了 Key 会落到上一台（或空槽）里，建档那条请求依旧裸奔。
        const entry = store.upsertServer({ name: label.trim(), base: address.trim() })
        // ② 同一个 tick 内写 Key，见文件头的顺序说明。
        //    留空 = 这轮不带 Key（会话已能写管理接口）：不要顺手把该地址原有的 Key 清掉，
        //    会话过期后还得靠它。
        if (trimmedKey) {
          storeApiKey(trimmedKey)
          if (readApiKey() !== trimmedKey) {
            // 没写进去（localStorage 拒绝写入）：留着这条地址只会变成一台「没凭据」的死地址，
            // 下一次会话刷新必然 401。回滚掉，让用户知道本机存储不可用。
            store.deleteServer(entry.id)
            throw new ApiError(t('无法在本机保存 Key，已撤销刚添加的服务器'), 0)
          }
        }
      } else if (local) {
        // ① 先把本机网关真拉起来。`start()` 只代表「已提交」，服务是异步起的，
        //    所以这里等到 running 为止（最多 10 秒）；起不来就整段失败，
        //    绝不让「当前档案指向一个还没监听的端口」这种状态落地。
        await ensureLocalGateway(PROFILE_BOOT_TIMEOUT_MS)
        // ② 客户端先指到 127.0.0.1:3065：下面的建档 / 激活是发给它自己的。
        //    首装时还没有任何服务器，不先落这条地址，那两条请求没有收件人。
        //    `saveServer` 按 base 去重，后面 connectToGateway 再写一次不会多出一条。
        //    这里**不触发会话刷新**：无凭据时会先撞 401，把人强制弹去登录页，
        //    而这一步要的是「可取消的登录」，不是没有退路的拦截。
        const entry = store.upsertServer(
          { name: label.trim() || t('本机网关'), base: LOCAL_GATEWAY_BASE },
          true,
          { deferRefresh: true },
        )
        // ③ 建档要管理面板会话（`profiles::guard`），没有就先登录 / 注册管理员。
        //    登录成功后 AuthGateView 会读取这条待续跑状态，自动把 ③–⑤ 跑完。
        if (!hasPanelSession()) {
          store.queuePendingLocalProfile({ label: label.trim(), serverId: entry.id })
          store.openAuth()
          store.toast(t('本机网关首次使用需要创建管理员账号'), 'info')
          setBusy(false)
          return
        }
      }

      // ③ 服务端建档。Key 在手，这条请求才带得上凭据。
      let created: Awaited<ReturnType<typeof createProfile>>
      try {
        created = await createProfile({
          kind,
          label: label.trim(),
          // local 不需要 Key：本机网关的凭据是它自己的管理员账号，不是网关 Key。
          // 地址落常量而不是空串：档案里存的就是客户端真正连的那台（127.0.0.1:3065）。
          ...(gateway
            ? { gatewayUrl: address.trim(), gatewayKey: trimmedKey }
            : { gatewayUrl: LOCAL_GATEWAY_BASE, gatewayKey: '' }),
        })
      } catch (error) {
        // Key 已经落盘：不回滚、不清凭据，用户重试时不用再粘贴一遍。
        failWith(gateway ? keepKeyFailure(error) : classifyFailure(error), error)
        return
      }
      const profile = created?.profile
      if (!profile?.id) {
        failWith({ text: t('网关没有返回新建的档案'), canLogin: false }, null)
        return
      }

      if (mode === 'later') {
        // 不激活：档案先落库，主界面的提示条负责把用户领回来。
        await store.refreshProfiles()
        store.closeProfileWizard()
        store.toast(t('已创建本机档案，可随时在设置里选择接入方式'), 'info')
        setBusy(false)
        return
      }

      // ④ 服务端记录：让这条档案成为「当前档案」（generation 推进，缓存按代失效）。
      //    local 这里已经是「网关在跑」之后了，顺序不会反。
      try {
        await activateProfile(profile.id)
      } catch (error) {
        failWith(gateway ? keepKeyFailure(error) : classifyFailure(error), error)
        return
      }
      // ⑤ 客户端连接：真正把请求切到这条网关地址上。local 固定 127.0.0.1:3065
      //    （档案里存的那条不作数）；网页形态会直接跳转，打包形态写入地址表后
      //    由下面的 reload 生效。
      const target = gateway ? profile.gatewayUrl : LOCAL_GATEWAY_BASE
      const outcome = connectToGateway({
        label: profile.label || target,
        gatewayUrl: target,
      })
      draft.label = ''
      draft.address = ''
      draft.key = ''
      // 向导若是被门禁 / 首装页硬打开的，办完就关掉：否则 `profileWizardOpen`
      // 会让整页向导继续盖着主界面（档案已经建好，没道理再点一次）。
      store.closeProfileWizard()
      store.toast(t('已连接到该网关，正在重新加载'), 'success')
      setBusy(false)
      if (outcome.kind === 'switched') reload()
    } catch (error) {
      // 走到这里的是「起网关 / 落库 / 写 Key」阶段的失败：401 同样送登录页。
      failWith(classifyFailure(error), error)
    }
  }

  return (
    <div className='fc-app-shell'>
      <div
        className='fc-scroll-body no-dock'
        style={{ paddingTop: 'calc(var(--fc-safe-top) + 24px)' }}
      >
        <div style={{ margin: 'auto 0', width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {canBack ? (
            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={busy}
                onClick={handleBack}
              >
                <GlyphIcon name='arrow-left' size={14} />
                <span>{t('返回')}</span>
              </button>
            </div>
          ) : null}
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
                setFailure(null)
                // 用户自己改过形态：预置完成使命，别在登录回来重挂时又掰回 local。
                store.clearProfileWizardPreset()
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
            ) : local ? (
              <>
                <input
                  type='text'
                  className='fc-input'
                  value={label}
                  onChange={e => rememberDraft({ label: e.target.value })}
                  placeholder={t('备注名（选填）')}
                />
                <div
                  className='fc-inner-block'
                  style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
                >
                  <GlyphIcon name={localReady ? 'server' : 'alert'} size={16} />
                  <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                    {localNote()}
                  </span>
                </div>
                {localReady ? (
                  <div
                    className='fc-inner-block'
                    style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}
                  >
                    <span className='fc-mono'>{LOCAL_GATEWAY_BASE}</span>
                    {' · '}
                    {t('本机网关的地址固定 http://127.0.0.1:3065。')}
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <input
                  type='text'
                  className='fc-input'
                  value={label}
                  onChange={e => rememberDraft({ label: e.target.value })}
                  placeholder={t('备注名（选填）')}
                />
                <input
                  type='text'
                  className='fc-input fc-mono'
                  value={address}
                  onChange={e => rememberDraft({ address: e.target.value })}
                  placeholder={t('例如 192.168.1.10:3065 或 https://gw.example.com')}
                  autoCapitalize='off'
                  autoCorrect='off'
                />
                <InsecureHttpNotice base={address} />
                <input
                  type='password'
                  className='fc-input fc-mono'
                  value={key}
                  onChange={e => rememberDraft({ key: e.target.value })}
                  placeholder={
                    signedIn
                      ? t('已登录管理员会话，可留空')
                      : t('粘贴网关管理员 Key 或面板 API Key')
                  }
                />
              </>
            )}

            {failure ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: 'var(--fc-danger)',
                }}
              >
                <span>{failure.text}</span>
                {failure.canLogin ? (
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={busy}
                    onClick={goLogin}
                  >
                    {t('去登录')}
                  </button>
                ) : null}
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
              disabled={
                busy
                || localDisabled
                || (gateway && (!address.trim() || (!signedIn && !key.trim())))
              }
              onClick={() => void handleSubmit()}
            >
              <GlyphIcon name={mode === 'later' ? 'clock' : 'check'} size={16} />
              <span>
                {localDisabled
                  ? t('本机接入尚未开放')
                  : busy
                    ? local
                      ? t('正在启动本机网关…')
                      : t('正在创建…')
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
