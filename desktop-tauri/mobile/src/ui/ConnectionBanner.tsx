import { t } from '../core/i18n'
import {
  dismissMobileConnectionBanner,
  probeMobileBackend,
  useMobileConnection,
} from '../core/network'
import { openModePicker } from '../core/onboarding'
import { store, useStore } from '../core/store'
import { GlyphIcon } from './icons'

export function ConnectionBanner() {
  const { packaged, server, localGateway } = useStore()
  const conn = useMobileConnection()

  // 首装页选了「稍后」：一台服务器都没有。这时既不白屏、也不假装在等连接，
  // 用同一条横幅把人领回接入选页。
  if (packaged && !server) {
    return (
      <div className='fc-conn-banner-wrap' role='status' aria-live='polite'>
        <div className='fc-conn-banner is-warning'>
          <GlyphIcon name='alert' size={16} />
          <span className='fc-conn-text'>{t('还没有接入方式，请先选择')}</span>
          <div className='fc-conn-actions'>
            <button type='button' className='fc-conn-retry' onClick={openModePicker}>
              {t('去选择')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  /**
   * 本机网关没起来（`store.refresh()` 的冷启动自启失败了）。
   *
   * 这条横幅存在的理由：此时客户端连的是 `127.0.0.1:3065`，而那个端口上没人
   * 监听 —— 下面那条「未连接上服务器」会一直转，用户会以为是网络或登录的问题。
   * 所以先把真正的原因和「重试」摆出来。
   *
   * **不进登录页**：登录解决不了「网关进程没起来」。只有「重试」一个动作，
   * 失败原因原样上屏（`lastError`，来自 `ensureLocalGateway`，已是可读中文）。
   */
  if (localGateway.phase === 'failed') {
    return (
      <div className='fc-conn-banner-wrap' role='status' aria-live='polite'>
        <div
          className='fc-conn-banner is-warning'
          title={localGateway.lastError || undefined}
        >
          <GlyphIcon name='alert' size={16} />
          <span className='fc-conn-text'>
            {t('本机网关没起来')}：{localGateway.lastError}
          </span>
          <div className='fc-conn-actions'>
            <button
              type='button'
              className='fc-conn-retry'
              onClick={() => store.retryLocalGatewayAutoStart()}
            >
              {t('重试')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!conn.visible || conn.dismissed) {
    return null
  }

  return (
    <div className='fc-conn-banner-wrap' role='status' aria-live='polite'>
      <div className='fc-conn-banner' title={conn.reason || undefined}>
        <span className='fc-conn-spinner' aria-hidden='true' />
        <span className='fc-conn-text'>{t('未连接上服务器，正在等待连接…')}</span>
        <div className='fc-conn-actions'>
          <button
            type='button'
            className='fc-conn-retry'
            disabled={conn.probing}
            onClick={() => void probeMobileBackend()}
          >
            {t('重试')}
          </button>
          <button
            type='button'
            className='fc-conn-close'
            aria-label={t('关闭')}
            title={t('关闭')}
            onClick={dismissMobileConnectionBanner}
          >
            <GlyphIcon name='close' size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
