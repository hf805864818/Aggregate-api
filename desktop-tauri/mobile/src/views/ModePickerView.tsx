import { useEffect, useState } from 'react'
import { t } from '../core/i18n'
import {
  LOCAL_GATEWAY_BASE,
  LOCAL_GATEWAY_UNSUPPORTED,
  bootLocalGatewayForOnboarding,
  readLocalGatewayStatus,
  type LocalGatewayStatus,
} from '../core/local-gateway'
import { closeModePicker, markModePicked, markSetupPending } from '../core/onboarding'
import { isPackaged, nativePlatform } from '../core/servers'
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
 * `available=false` 表示这个包里没有可用的 native 库（Android 缺 .so / ABI 不匹配，
 * iOS 是 IPA 没链上 `libagent2api_server.a`），此时任何 start 都会失败，所以整行
 * 禁用并把原因写在副标题里。两端走的是同一条判断 —— iOS 不是「永不支持」，而是
 * 「这个包装没装」：链了静态库的 IPA 上这一行照常可点，没链的包上写清缺的是哪一份库。
 */

export function ModePickerView() {
  const [status, setStatus] = useState<LocalGatewayStatus | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')

  const native = isPackaged()
  const platform = nativePlatform()
  // iOS 与 Android 同一判据：插件在包里、native 库可用。iOS 上 `available`
  // 等价于「IPA 有没有链上 libagent2api_server.a」，所以不按平台写死。
  const localReady = native && status?.available === true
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
    // 不可用的原因按平台说：iOS 缺的是静态库 .a、Android 缺的是动态库 .so，
    // 两种包的补救方式不同，一句笼统的「不支持」帮不到任何一边的人。
    if (platform === 'ios') return t('当前安装包未链接内嵌网关')
    return t('本机网关尚未编入此安装包（缺 libagent2api_server.so）')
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
      store.toast(t('已切到本机网关'), 'success')
      setStarting(false)
      return
    }
    setStatus(boot.status)
    setError(boot.error || LOCAL_GATEWAY_UNSUPPORTED)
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
