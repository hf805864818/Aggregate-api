import { useCallback, useEffect, useState } from 'react'
import { t } from '../core/i18n'
import {
  keepAliveAvailable,
  readKeepAliveStatus,
  setKeepAliveMode,
  type KeepAliveStatus,
} from '../core/keepalive'
import { store } from '../core/store'
import { CommonSwitch, ListGroup, ListItem, SectionHeader, TonalChip } from '../ui/components'

/**
 * 设置页「后台保活」一节。
 *
 * ── 只在原生壳里出现 ────────────────────────────────────────
 * 网页形态没有 `KeepAlive` 插件，这一节整段不渲染（`keepAliveAvailable()`）。
 * 原生壳里插件没编进来时仍显示，但开关禁用、文案说明原因——比凭空消失更好排查。
 *
 * ── 两态 ────────────────────────────────────────────────────
 * 关闭 / 音频常驻。每次都从原生 `status()` 取真值，不在前端猜当前状态：
 * 应用被系统杀掉重启后，前端的 React state 早就没了，原生侧却可能还在跑。
 */
export function KeepAliveSection() {
  const visible = keepAliveAvailable()
  const [status, setStatus] = useState<KeepAliveStatus | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setStatus(await readKeepAliveStatus())
  }, [])

  useEffect(() => {
    if (!visible) return
    let alive = true
    void readKeepAliveStatus().then(next => {
      if (alive) setStatus(next)
    })
    return () => {
      alive = false
    }
  }, [visible])

  if (!visible) return null

  const on = status?.mode === 'audio'
  const supported = status?.supported !== false

  const handleToggle = async (next: boolean) => {
    if (busy || !supported) return
    setBusy(true)
    try {
      const updated = await setKeepAliveMode(next ? 'audio' : 'off')
      setStatus(updated)
      if (updated.lastError) store.toast(updated.lastError, 'danger')
      else if (next) store.toast(t('音频常驻已开启'), 'success')
      else store.toast(t('后台保活已关闭'), 'success')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <SectionHeader
        title={t('后台保活')}
        trailing={
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            disabled={busy}
            onClick={() => void refresh()}
          >
            {t('刷新')}
          </button>
        }
      />
      <ListGroup>
        <ListItem
          icon='bolt'
          title={t('后台保活')}
          subtitle={
            supported
              ? t('音频常驻会持续播放静音音频，耗电约 0.3–1.5%/h；被系统杀掉后不会自动恢复。')
              : t('此安装包未内置保活插件，开关不可用。')
          }
          trailing={
            <>
              {status ? (
                <TonalChip tone={on ? 'success' : 'neutral'}>
                  {on ? t('音频常驻') : t('关闭')}
                </TonalChip>
              ) : null}
              <CommonSwitch
                checked={on}
                disabled={busy || !supported || status === null}
                onChange={next => void handleToggle(next)}
              />
            </>
          }
        />
        {status ? (
          <ListItem
            icon='link'
            title={t('网关地址')}
            subtitle={
              status.gatewayBaseConfigured
                ? t('已配置，保活心跳会使用当前网关')
                : t('先在下面选一台网关，保活心跳才会启动')
            }
            trailing={
              <TonalChip tone={status.gatewayBaseConfigured ? 'success' : 'warning'}>
                {status.gatewayBaseConfigured ? t('已配置') : t('未配置')}
              </TonalChip>
            }
          />
        ) : null}
        {status?.summary ? (
          <ListItem icon='activity' title={t('保活状态')} subtitle={status.summary} />
        ) : null}
        {status?.lastError ? (
          <ListItem icon='alert' title={t('最近错误')} subtitle={status.lastError} />
        ) : null}
      </ListGroup>
    </>
  )
}
