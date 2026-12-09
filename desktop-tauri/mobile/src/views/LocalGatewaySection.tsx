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
        // 插件只保证「请求被接受」，服务是异步起来的：没等到运行态就如实说，
        // 不假装已经起来。
        if (next.running) store.toast(t('本机网关已启动'), 'success')
        else store.toast(next.lastError || t('本机网关已提交启动，但尚未进入运行状态'), 'info')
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
      : t('本机网关尚未编入此安装包')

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
