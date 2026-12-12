import { useCallback, useEffect, useState } from 'react'
import { t } from '../core/i18n'
import {
  LOCAL_GATEWAY_BASE,
  localGatewayReasonText,
  readLocalGatewayStatus,
  startLocalGateway,
  stopLocalGateway,
  type LocalGatewayStatus,
} from '../core/local-gateway'
import { store, useStore } from '../core/store'
import { CommonSwitch, ListGroup, ListItem, SectionHeader, TonalChip } from '../ui/components'

/** 启动请求被接受后按这个间隔读 status()；2.5s 一次，5s 内没起来就如实报超时。 */
const START_POLL_MS = 2500
const START_TIMEOUT_MS = 5000

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

/**
 * 等前台服务真正进入 running。
 *
 * `start()` 只保证「请求被系统接受」：GatewayForegroundService 是异步起的，
 * 返回瞬间 `running` 通常还是 false。这里按 2.5s 轮询原生 `status()`，
 * 最多等 5s —— 再久就是起不来了，继续转只会让按钮一直停在「处理中」。
 */
async function waitForGatewayRunning(initial: LocalGatewayStatus): Promise<LocalGatewayStatus> {
  const deadline = Date.now() + START_TIMEOUT_MS
  let latest = initial
  while (!latest.running && Date.now() < deadline) {
    await sleep(START_POLL_MS)
    latest = await readLocalGatewayStatus(true)
  }
  return latest
}

/**
 * 设置页「本机网关」一节（Android / iOS，两端同一份插件契约）。
 *
 * ── 冷启动默认自动启动，开关在这里 ───────────────────────────
 * 以前只在用户点「启动」时调 `LocalGateway.start(...)`，理由是「跑起来就是常驻
 * 进程 + 3065 端口监听，替用户做耗电决定不合适」。代价是杀 App 再打开之后网关
 * 不回来：客户端连着 `127.0.0.1:3065` 而那个端口上没人监听，界面只说「无法
 * 连接网关」，用户以为是登录不上或插件打不开 —— 而登录根本解决不了这件事。
 *
 * 现在的口径：**默认开**（`readLocalGatewayAutoStart()`，老用户升级上来也是开），
 * 冷启动时由 `store.refresh()` 在首个 `/api/session` 之前拉起一次（并发闸见
 * `ensureLocalGatewayOnBoot`）。这一节给出开关「App 启动时自动启动」，关掉之后
 * 行为回到「只有点『启动』才起」—— 常驻进程这个决定仍然交回用户。
 *
 * ── available 是「编没编进去」，不是「跑没跑」 ────────────────
 * 为 false 时（老安装包 / 没打 jniLibs / iOS 的 IPA 没链上静态库）按钮直接禁用，
 * 并说明**缺的是哪一份库**；不让用户点了才知道。「跑没跑」看 `running`。
 * iOS 用户在这一节就能确认「这个包只能用网关服务器」，不必再回首装页试一遍。
 *
 * ── 两种不可用要分开说 ──────────────────────────────────────
 *   · 插件没注册（`supported === false`）：这个安装包没把 `LocalGateway` 编进去，
 *     换包才有救 —— 文案「此安装包未内置本机网关插件」；
 *   · 插件在、库没链上（`available === false`）：缺的是构建链里那份 native 库，
 *     iOS 是 `libagent2api_server.a`、Android 是 `libagent2api_server.so`。
 * 两者混成一句会让用户查错方向，所以按 `status.reason` 分。
 */
export function LocalGatewaySection() {
  const { localGateway } = useStore()
  const [status, setStatus] = useState<LocalGatewayStatus | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setStatus(await readLocalGatewayStatus(true))
  }, [])

  useEffect(() => {
    let alive = true
    void readLocalGatewayStatus().then(next => {
      if (alive) setStatus(next)
    })
    return () => {
      alive = false
    }
  }, [])

  const ready = status?.supported === true && status.available === true
  const running = status?.running === true

  const handleToggle = async () => {
    if (busy || !ready) return
    setBusy(true)
    try {
      if (running) {
        setStatus(await stopLocalGateway())
        store.toast(t('本机网关已停止'), 'success')
      } else {
        const next = await startLocalGateway()
        setStatus(next)
        // 插件只保证「请求被接受」，服务是异步起来的：等它进入 running，
        // 等不到就报超时，不把 accepted 当成已启动。
        if (next.running) {
          store.toast(t('本机网关已启动'), 'success')
        } else if (!next.accepted) {
          store.toast(next.lastError || t('本机网关已提交启动，但尚未进入运行状态'), 'danger')
        } else {
          const settled = await waitForGatewayRunning(next)
          setStatus(settled)
          if (settled.running) store.toast(t('本机网关已启动'), 'success')
          else store.toast(t('已提交启动，但 5 秒内未进入运行状态，请查看日志'), 'danger')
        }
      }
    } catch (error) {
      store.toast(error instanceof Error ? error.message : String(error), 'danger')
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  // 不可用的原因按 `status.reason` 说，不按平台猜：
  //   plugin  —— 这个安装包没内置插件（换包才有救）；
  //   library —— 插件在、native 库没链上（iOS 缺 .a，Android 缺 .so）；
  //   web     —— 网页形态没有这条路。
  // 词条统一在 core/local-gateway.ts 的 `localGatewayReasonText`，三处在用同一份。
  const subtitle = !status
    ? t('正在读取本机网关状态…')
    : status.available
      ? `${LOCAL_GATEWAY_BASE} · ${status.running ? t('运行中') : t('未启动')}`
      : localGatewayReasonText(status.reason)

  return (
    <>
      <SectionHeader title={t('本机网关')} />
      <ListGroup>
        <ListItem
          icon='server'
          title={t('本机网关')}
          subtitle={subtitle}
          trailing={
            <>
              {status ? (
                <TonalChip tone={running ? 'success' : ready ? 'neutral' : 'warning'}>
                  {running ? t('运行中') : ready ? t('未启动') : t('不可用')}
                </TonalChip>
              ) : null}
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={busy || !ready}
                onClick={() => void handleToggle()}
              >
                {busy ? t('处理中…') : running ? t('停止') : t('启动')}
              </button>
            </>
          }
        />
        {status?.available ? (
          <ListItem
            icon='bolt'
            title={t('App 启动时自动启动')}
            subtitle={t('打开 App 时自动把本机网关拉起来，避免冷启动后连不上。')}
            trailing={
              <CommonSwitch
                checked={localGateway.enabled}
                onChange={next => store.setLocalGatewayAutoStart(next)}
              />
            }
          />
        ) : null}
        {/* 自启失败：提示条已经在上屏一条，这里给同一件事一个常驻入口 +
            重试 —— 提示条可能在别的页面被盖住，设置页这一条是「我该去哪儿看」。 */}
        {localGateway.phase === 'failed' ? (
          <ListItem
            icon='alert'
            title={t('本机网关没起来')}
            subtitle={localGateway.lastError}
            trailing={
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => store.retryLocalGatewayAutoStart()}
              >
                {t('重试')}
              </button>
            }
          />
        ) : null}
        {status?.available ? (
          <ListItem
            icon='link'
            title={t('只监听本机')}
            subtitle={t('网关只绑 127.0.0.1:3065，不监听局域网。')}
          />
        ) : null}
        {status?.lastError ? (
          <ListItem icon='alert' title={t('最近错误')} subtitle={status.lastError} />
        ) : null}
      </ListGroup>
    </>
  )
}
