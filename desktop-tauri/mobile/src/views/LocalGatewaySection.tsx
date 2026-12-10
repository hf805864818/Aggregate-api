import { useCallback, useEffect, useState } from 'react'
import { t } from '../core/i18n'
import {
  LOCAL_GATEWAY_BASE,
  readLocalGatewayStatus,
  startLocalGateway,
  stopLocalGateway,
  type LocalGatewayStatus,
} from '../core/local-gateway'
import { store } from '../core/store'
import { ListGroup, ListItem, SectionHeader, TonalChip } from '../ui/components'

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
 * 设置页「本机网关」一节（Android）。
 *
 * ── 不自动启动 ──────────────────────────────────────────────
 * 只在用户点「启动」时调 `LocalGateway.start(...)`。理由很实在：跑起来就是常驻
 * 进程 + 3065 端口监听，用户没点过就开，等于替他做了个耗电决定。
 *
 * ── available 是「编没编进去」，不是「跑没跑」 ────────────────
 * 为 false 时（老安装包 / 没打 jniLibs / iOS）按钮直接禁用，并说明原因；
 * 不让用户点了才知道。「跑没跑」看 `running`。
 */
export function LocalGatewaySection() {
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

  const ready = status?.available === true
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

  const subtitle = !status
    ? t('正在读取本机网关状态…')
    : status.available
      ? `${LOCAL_GATEWAY_BASE} · ${status.running ? t('运行中') : t('未启动')}`
      : t('本机网关尚未编入此安装包（缺 libagent2api_server.so）')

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
            icon='link'
            title={t('只监听本机')}
            subtitle={t('网关只绑 127.0.0.1:3065，且不会自动启动。')}
          />
        ) : null}
        {status?.lastError ? (
          <ListItem icon='alert' title={t('最近错误')} subtitle={status.lastError} />
        ) : null}
      </ListGroup>
    </>
  )
}
