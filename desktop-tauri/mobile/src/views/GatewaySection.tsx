import { useEffect, useState } from 'react'
import { fetchGatewaySystemInfo, setGatewayLanPanel, type GatewaySystemInfo } from '../core/api-gateway'
import { t } from '../core/i18n'
import { openExternalUrl, serverIdentity } from '../core/servers'
import { store, useStore } from '../core/store'
import { ListGroup, ListItem, SectionHeader, TonalChip } from '../ui/components'

/**
 * 设置页「网关」一节（手机端补齐桌面「设置 → 网关」的可看部分）。
 *
 * ── 为什么这一节全是只读 ────────────────────────────────────
 * 「允许其他设备访问网关」「同时开放网页管理面板」是桌面壳的启动参数：
 * 改动要走桌面 Tauri 的 `change_lan_access` 命令并**重启桌面应用**，服务端
 * 没有 HTTP 端点能碰它。手机端如实呈现当前状态 + 引导回桌面端修改，不画
 * 一个点了会 404 的假开关。
 *
 * 与手机本机的关系：关掉「允许其他设备访问网关」断开的是**局域网/远程设备**，
 * 网关所在机器的本机访问（127.0.0.1）不受影响 —— 也就是说开关不会把手机自己
 * 那条本机网关连接弄断；但手机如果连的是那台网关的**局域网地址**（192.168.x.x），
 * 关掉后就连不上了。这条差异写成常驻提示。
 *
 * 地址展示口径：手机连哪台网关，地址就是哪台的 base（手机侧本来就知道），不需要
 * 服务端再报局域网 IP；提示文案沿用桌面端「本机地址不代表公网可达」那句。
 * 网页管理地址只在网关真的托管了面板（`uiHosted`）时展示，与桌面端一致。
 */

function statusText(info: GatewaySystemInfo | null): { on: boolean | null; label: string } {
  const host = info?.deployment?.host
  if (host === '0.0.0.0') return { on: true, label: t('已开启：监听 0.0.0.0，允许其他设备访问。') }
  if (host === '127.0.0.1' || host === 'localhost') return { on: false, label: t('未开启：网关只监听 127.0.0.1，仅本机可以访问。') }
  return { on: null, label: t('检测中…') }
}

export function GatewaySection() {
  const { server, revision } = useStore()
  const [info, setInfo] = useState<GatewaySystemInfo | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!server?.base) return
    const controller = new AbortController()
    const id = serverIdentity()
    setFailed(false)
    fetchGatewaySystemInfo(controller.signal)
      .then(next => {
        if (serverIdentity() === id) setInfo(next)
      })
      .catch(() => {
        // 只读展示：读不到（离线 / 只读 Key 被挡）不报红，把状态画成未知即可。
        if (serverIdentity() === id) setFailed(true)
      })
    return () => controller.abort()
  }, [server?.base, revision])

  const status = statusText(info)
  const [panelBusy, setPanelBusy] = useState(false)
  const [panelError, setPanelError] = useState('')
  // 手机端（本机网关 / 远程手机）读取 lanPanel 配置：手机内嵌网关的 ui 目录与
  // lanPanel 持久化在网关 config.json 里（见 server config::lan_panel_enabled），
  // 由本开关直接切换，不再显示「需在桌面端修改」。
  const lanPanel = info?.deployment?.lanPanel === true
  const uiHosted = info?.deployment?.uiHosted === true || lanPanel
  const base = (server?.base || '').replace(/\/$/, '')
  // A2A-WEB-ENTRY-FIX：手机内嵌网关把移动管理页挂在站点根路径（public/index.html）；
  // 地址展示与打开均使用 base 根入口，不再拼接并不存在的 `/m` 子路径。
  const openPanel = () => { if (base && uiHosted) void openExternalUrl(`${base}/`) }
  const toggleLanPanel = async (next: boolean) => {
    if (panelBusy) return
    setPanelBusy(true)
    setPanelError('')
    try {
      const result = await setGatewayLanPanel(next)
      setInfo(prev => prev ? { ...prev, deployment: { ...(prev.deployment || {}), ...(result.deployment || {}), lanPanel: next } } : prev)
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : String(error))
    } finally {
      setPanelBusy(false)
    }
  }

  return (
    <>
      <SectionHeader title={t('网关')} />
      <ListGroup>
        <ListItem
          icon='shield'
          title={t('允许其他设备访问网关')}
          subtitle={`${status.label}${status.on === null ? '' : ` · ${t('需在桌面端修改')}`}`}
          trailing={
            status.on === null ? (
              <TonalChip tone='neutral'>{failed ? t('不可用') : t('检测中…')}</TonalChip>
            ) : (
              <TonalChip tone={status.on ? 'success' : 'neutral'}>{status.on ? t('已开启') : t('仅本机')}</TonalChip>
            )
          }
        />
        <ListItem
          icon='globe'
          title={t('同时开放网页管理面板')}
          subtitle={
            panelError
              ? t('修改失败：{error}', { error: panelError })
              : info
                ? `${uiHosted ? t('已开启') : t('已关闭')} · ${t('手机端可直接切换')}`
                : t('检测中…')
          }
          trailing={
            info ? (
              <button
                type='button'
                className={`fc-btn is-sm is-pill ${lanPanel ? 'is-primary' : 'is-tonal'}`}
                disabled={panelBusy}
                onClick={() => void toggleLanPanel(!lanPanel)}
              >
                {panelBusy ? t('处理中…') : lanPanel ? t('关闭') : t('开启')}
              </button>
            ) : (
              <TonalChip tone='neutral'>{failed ? t('不可用') : t('检测中…')}</TonalChip>
            )
          }
        />
        {base ? (
          <ListItem icon='link' title={t('本机 API 地址')} subtitle={`${base}/v1`} />
        ) : null}
        {base && uiHosted ? (
          <ListItem
            icon='eye'
            title={t('网页管理地址')}
            subtitle={base}
            trailing={<button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={event => { event.stopPropagation(); openPanel() }}>{t('打开网页管理面板')}</button>}
            onClick={openPanel}
            chevron
          />
        ) : null}
        <ListItem
          icon='accounts'
          title={t('客户端识别')}
          subtitle={t('按每条请求的软件标识识别客户端')}
          chevron
          onClick={() => store.openSheet({ kind: 'client-identification' })}
        />
        <ListItem
          icon='sliders'
          title={t('网关转发增强')}
          subtitle={t('心跳保活、图片压缩、models.dev 元数据与网页工具调用')}
          chevron
          onClick={() => store.openSheet({ kind: 'gateway-advanced' })}
        />
      </ListGroup>
      <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', padding: '0 4px' }}>
        {t('访问时请使用目标设备能连接到的地址；这里显示的本机地址不代表公网可达。')}
        {t('关闭网络访问后，其他设备（包括这台手机）将无法连接网关；网关所在机器的本机访问不受影响。')}
      </div>
    </>
  )
}
