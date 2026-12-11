import { useEffect, useState } from 'react'
import { t } from '../core/i18n'
import {
  LOCAL_GATEWAY_BASE,
  LOCAL_GATEWAY_UNSUPPORTED,
  bootLocalGatewayForOnboarding,
  localGatewayReasonText,
  readLocalGatewayStatus,
  type LocalGatewayStatus,
} from '../core/local-gateway'
import { closeModePicker, markModePicked, markSetupPending } from '../core/onboarding'
import { isPackaged } from '../core/servers'
import { store } from '../core/store'
import { DashboardCard, ListGroup, ListItem, TonalChip } from '../ui/components'

/**
 * 首装二选一（S2 门禁页）。
 *
 * ── 为什么单独一页 ───────────────────────────────────────────
 * 打包形态第一次打开时没有任何「可用服务器」，以前直接落在 `ServerSetupView`
 * 上，等于替用户决定了「一定连别的机器」。但 Android 包里能跑内嵌网关
 * （`LocalGateway` + libagent2api_server.so），这条路必须先被看见 —— 否则
 * 用户要先编一个地址才能进界面，再回头去设置里改成本机。
 *
 * ── 三个动作 ────────────────────────────────────────────────
 *   local   用本机网关：`LocalGateway.start({ home:'', ui:'', port:3065 })` 提交
 *           启动，然后 1.5s 一轮、最多 10s 轮询 `status()`。真进运行态才写入
 *           服务器表（`http://127.0.0.1:3065`）并把它设为当前，随后由 App 的
 *           门禁自动放行。失败把 `lastError` 原样上屏，给「重试 / 改用网关服务器」。
 *   server  用网关服务器：交回原来的 `ServerSetupView`（地址 + Key），行为不变。
 *   later   稍后：直接进主界面，由 `ConnectionBanner` 挂一条「还没有接入方式」。
 *
 * ── 能不能选本机，是安装包决定的 ─────────────────────────────
 * 这里要区分**两种**「不能选」，它们的补救方式完全不同：
 *   · 插件没注册（`status.supported === false`）：安装包没把 `LocalGateway` 插件编进去，
 *     iOS 与 Android 都是「这个包不行」，只能换带插件的包；
 *   · 插件在、库没链上（`status.available === false`）：插件正常应答，缺的是构建链里的
 *     那份 native 库 —— iOS 是 `libagent2api_server.a`，Android 是 `libagent2api_server.so`。
 * 混成一句「不支持」会让两种人查错方向，所以文案按 `status.reason` 分。
 * 两端走的是同一条判断 —— iOS 不是「永不支持」，而是「这个包缺了什么」。
 */

export function ModePickerView() {
  const [status, setStatus] = useState<LocalGatewayStatus | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')

  const native = isPackaged()
  // iOS 与 Android 同一判据：插件在注册表里（supported），且 native 库可用。
  // iOS 上 `available` 等价于「IPA 有没有链上 libagent2api_server.a」，不按平台写死。
  const localReady = native && status?.supported === true && status.available === true
  const localRunning = localReady && status?.running === true

  useEffect(() => {
    let alive = true
    void readLocalGatewayStatus().then(next => {
      if (alive) setStatus(next)
    })
    return () => {
      alive = false
    }
  }, [])

  const localHint = (): string => {
    if (!native) return t('网页版没有本机网关，请用网关服务器')
    if (!status) return t('正在检查本机网关…')
    if (status.available) return t('在手机上直接跑网关，不需要再找一台服务器')
    // 两种「不可用」分开说：插件没注册 ≠ 库没链上。补救方式不同，
    // 一句笼统的「不支持」帮不到任何一边的人。词条统一走 core/local-gateway.ts。
    return localGatewayReasonText(status.reason)
  }

  const useLocal = async () => {
    if (!localReady || starting) return
    setError('')
    setStarting(true)
    const boot = await bootLocalGatewayForOnboarding()
    if (boot.ok) {
      try {
        // 地址固定 127.0.0.1:3065：网关只绑回环，不从局域网可达。
        store.upsertServer({ name: t('本机网关'), base: LOCAL_GATEWAY_BASE }, true)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
        setStarting(false)
        return
      }
      markModePicked()
      markSetupPending(false)
      closeModePicker()
      // 只写服务器不建档时，登录回来 `profiles` 仍是空 —— 门禁会再拦一次，
      // 用户等于把首装流程走两遍。这里直接把 S2 向导拉起来（预置 local），
      // 让「启动网关 → 建档 → 激活 → 切连接」在同一条路上走完。
      store.openProfileWizard('local')
      store.toast(t('已切到本机网关'), 'success')
      setStarting(false)
      return
    }
    setStatus(boot.status)
    // 失败原因若已定位到「插件没注册 / 库没链上」，用界面语言说；其余（启动被 native
    // 拒绝之类）保留原生给的原话，那里往往带错误码，翻译反而丢信息。
    setError(boot.status.reason ? localGatewayReasonText(boot.status.reason) : boot.error || LOCAL_GATEWAY_UNSUPPORTED)
    setStarting(false)
  }

  const useServer = () => {
    if (starting) return
    markModePicked()
    markSetupPending(true)
    closeModePicker()
  }

  const useLater = () => {
    if (starting) return
    markModePicked()
    markSetupPending(false)
    closeModePicker()
  }

  return (
    <div className='fc-app-shell'>
      <div
        className='fc-scroll-body no-dock'
        style={{ paddingTop: 'calc(var(--fc-safe-top) + 24px)' }}
      >
        <div
          style={{
            margin: 'auto 0',
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <DashboardCard
            icon='link'
            title={t('选择接入方式')}
            subtitle={t('这台设备怎么接网关？用本机内嵌网关，或连一台网关服务器。')}
          >
            <ListGroup>
              <ListItem
                icon='server'
                title={t('用本机网关')}
                subtitle={starting ? t('正在启动本机网关…') : localHint()}
                trailing={
                  starting ? (
                    <TonalChip tone='primary'>{t('启动中…')}</TonalChip>
                  ) : localRunning ? (
                    <TonalChip tone='success'>{t('运行中')}</TonalChip>
                  ) : localReady || !status ? undefined : (
                    <TonalChip tone='warning'>{t('不可用')}</TonalChip>
                  )
                }
                chevron={localReady && !starting}
                onClick={localReady && !starting ? () => void useLocal() : undefined}
              />
              <ListItem
                icon='globe'
                title={t('用网关服务器')}
                subtitle={t('填一台电脑或服务器上运行的网关地址，需要地址和 Key')}
                chevron={!starting}
                onClick={starting ? undefined : useServer}
              />
              <ListItem
                icon='clock'
                title={t('稍后')}
                subtitle={t('先进入界面，顶部会提示你回来选择接入方式')}
                chevron={!starting}
                onClick={starting ? undefined : useLater}
              />
            </ListGroup>
          </DashboardCard>

          {error ? (
            <DashboardCard icon='alert' title={t('本机网关启动失败')} subtitle={error}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type='button'
                  className='fc-btn is-primary'
                  disabled={starting}
                  onClick={() => void useLocal()}
                >
                  {t('重试')}
                </button>
                <button type='button' className='fc-btn is-tonal is-pill' onClick={useServer}>
                  {t('改用网关服务器')}
                </button>
              </div>
            </DashboardCard>
          ) : null}
        </div>
      </div>
    </div>
  )
}
