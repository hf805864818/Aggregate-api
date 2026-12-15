import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { fetchGatewaySystemInfo } from '../core/api-gateway'
import { copyText, formatBytes } from '../core/format'
import { t } from '../core/i18n'
import { openExternalUrl } from '../core/servers'
import { store } from '../core/store'
import {
  buildSystemInfoText,
  channelLabel,
  deploymentLabel,
  formatCount,
  formatInfoTime,
  formatOs,
  formatUptime,
  installerLabel,
  onOff,
  textValue,
  updateSupportLabel,
  type SystemInfo,
} from '../core/system-info'
import {
  CommonCard,
  CommonScaffold,
  CommonSwitch,
  SectionHeader,
  TonalChip,
  TonalIconButton,
} from '../ui/components'

function InfoRow({ label, children, mono = true }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 0', borderBottom: '1px solid var(--fc-divider)' }}>
      <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{label}</span>
      <span
        className={mono ? 'fc-mono' : undefined}
        style={{ fontSize: 12.5, color: 'var(--fc-text)', wordBreak: 'break-all', lineHeight: 1.5 }}
      >
        {children}
      </span>
    </div>
  )
}

function InfoGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SectionHeader title={title} />
      <CommonCard>
        <div style={{ display: 'flex', flexDirection: 'column' }}>{children}</div>
      </CommonCard>
    </>
  )
}

export function SystemInfoView({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [hideUsername, setHideUsername] = useState(false)
  const [refreshNonce, setRefreshNonce] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    fetchGatewaySystemInfo(controller.signal, { hideUsername })
      .then(next => {
        if (controller.signal.aborted) return
        setInfo(next)
        setError('')
      })
      .catch(cause => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [hideUsername, refreshNonce])

  const handleCopyAll = async () => {
    if (!info) {
      store.toast(t('还没有读到版本信息'), 'danger')
      return
    }
    const ok = await copyText(buildSystemInfoText(info, t))
    if (ok) store.toast(t('已复制全部版本信息'), 'success')
    else store.toast(t('复制失败，请手动选择复制'), 'danger')
  }

  const app = info?.app || {}
  const runtime = info?.runtime || {}
  const deployment = info?.deployment || {}
  const security = info?.security || {}
  const features = info?.features || {}
  const stats = info?.stats || {}
  const schemaMismatch =
    app.schemaVersion != null && app.dbSchemaVersion != null && app.schemaVersion !== app.dbSchemaVersion
  const osFull = formatOs(runtime.os, runtime.osVersion, t)
  const depLabel = deploymentLabel(runtime.deployment, t)

  const content = (
    <div className='fc-info-overlay'>
      <CommonScaffold
        title={t('版本信息')}
        onBack={onClose}
        actions={
          <>
            <TonalIconButton
              icon='refresh'
              title={loading ? t('读取中…') : t('刷新')}
              disabled={loading}
              onClick={() => setRefreshNonce(value => value + 1)}
            />
            <TonalIconButton
              icon='copy'
              title={t('复制全部信息')}
              disabled={!info}
              onClick={() => void handleCopyAll()}
            />
          </>
        }
      >
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <TonalChip tone='primary'>{depLabel}</TonalChip>
            <span className='fc-mono' style={{ fontSize: 16, fontWeight: 700 }}>
              {app.version ? `v${app.version}` : '—'}
            </span>
            <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{osFull}</span>
            {schemaMismatch ? <TonalChip tone='warning'>{t('不一致')}</TonalChip> : null}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
            {t('出问题时把这一页截图，或点「复制全部信息」把文本贴进反馈，一般就能定位到大致原因。')}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {app.copyright || 'Copyright (c) 2026 Agent2API'}
            </span>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              onClick={() => void openExternalUrl(app.licenseUrl || 'https://github.com/aimod-cc/Agent2API/blob/main/LICENSE')}
            >
              AGPL-3.0
            </button>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              onClick={() => void openExternalUrl(app.sourceUrl || 'https://github.com/aimod-cc/Agent2API')}
            >
              {t('源代码')}
            </button>
            <button type='button' className='fc-btn is-primary is-sm is-pill' onClick={() => void handleCopyAll()} disabled={!info}>
              {t('复制全部信息')}
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingTop: 4 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{t('隐藏用户名')}</span>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                {t('把路径里的主目录（如 C:\\Users\\你的用户名）显示成 ~，截图分享时不暴露用户名。只影响本页显示与复制，不改任何文件。')}
              </span>
            </div>
            <CommonSwitch checked={hideUsername} onChange={setHideUsername} />
          </div>
          {error ? (
            <div role='status' style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
              {t('读取失败：{message}', { message: error })}
            </div>
          ) : null}
          {loading && !info ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('读取中…')}</div>
          ) : null}
        </CommonCard>

        {info ? (
          <>
            <InfoGroup title={t('版本')}>
              <InfoRow label={t('服务端版本')}>{textValue(app.version)}</InfoRow>
              <InfoRow label={t('开源许可')}>{textValue(app.license)}</InfoRow>
              <InfoRow label={t('源代码')}>{textValue(app.sourceUrl)}</InfoRow>
              <InfoRow label={t('版权声明')}>{textValue(app.copyright)}</InfoRow>
              <InfoRow label={t('更新通道')}>
                {channelLabel(app.channel, t)}
                {app.minDesktopClientVersion ? ` · ${t('桌面客户端版本')} ≥ ${app.minDesktopClientVersion}` : ''}
              </InfoRow>
              <InfoRow label={t('数据库 schema')}>
                {textValue(app.schemaVersion)}
                {app.dbSchemaVersion != null ? ` / ${app.dbSchemaVersion}` : ''}
                {schemaMismatch ? ` · ${t('不一致')}` : ''}
              </InfoRow>
              <InfoRow label={t('库中 schema')}>{textValue(app.dbSchemaVersion)}</InfoRow>
            </InfoGroup>

            <InfoGroup title={t('环境')}>
              <InfoRow label={t('运行形态')}>{depLabel}</InfoRow>
              <InfoRow label={t('当前界面')} mono={false}>{t('移动端')}</InfoRow>
              <InfoRow label={t('操作系统')} mono={false}>{osFull}</InfoRow>
              <InfoRow label={t('架构')}>{textValue(runtime.arch)}</InfoRow>
              <InfoRow label={t('WebView / 浏览器内核')}>{textValue(runtime.webviewVersion)}</InfoRow>
              <InfoRow label={t('进程 PID')}>{textValue(runtime.pid)}</InfoRow>
              <InfoRow label={t('启动时间')}>{formatInfoTime(runtime.startedAt)}</InfoRow>
              <InfoRow label={t('已运行')} mono={false}>{formatUptime(runtime.uptimeSeconds, t)}</InfoRow>
              <InfoRow label={t('开发构建')} mono={false}>{onOff(runtime.debugBuild, t)}</InfoRow>
              <InfoRow label={t('详细日志')} mono={false}>{onOff(runtime.verbose, t)}</InfoRow>
            </InfoGroup>

            <InfoGroup title={t('位置与端口')}>
              <InfoRow label={t('监听地址')}>{`${textValue(deployment.host)}:${textValue(deployment.port)}`}</InfoRow>
              <InfoRow label={t('面板端口')}>{textValue(deployment.panelPort)}</InfoRow>
              <InfoRow label={t('托管网页界面')} mono={false}>{onOff(deployment.uiHosted, t)}</InfoRow>
              <InfoRow label={t('数据目录')}>{textValue(deployment.configDir)}</InfoRow>
              <InfoRow label={t('数据库文件')}>
                {textValue(deployment.dbFile)}
                {`（${formatBytes(Number(deployment.dbBytes) || 0)}）`}
                {deployment.dbAvailable === false ? ` · ${t('不可用')}` : ''}
              </InfoRow>
              <InfoRow label={t('日志文件')}>{textValue(deployment.logFile)}</InfoRow>
              <InfoRow label={t('程序路径')}>{textValue(deployment.exePath)}</InfoRow>
              <InfoRow label={t('安装包形态')} mono={false}>{installerLabel(deployment.installerKind, t)}</InfoRow>
              <InfoRow label={t('面板自动安装')} mono={false}>{updateSupportLabel(deployment, t)}</InfoRow>
            </InfoGroup>

            <InfoGroup title={t('安全')}>
              <InfoRow label={t('管理员已注册')} mono={false}>{onOff(security.adminRegistered, t)}</InfoRow>
              <InfoRow label={t('面板登录')} mono={false}>{onOff(security.panelAuth, t)}</InfoRow>
              <InfoRow label={t('网关 Key 数量')}>{textValue(security.apiKeyCount)}</InfoRow>
              <InfoRow label={t('/v1 拒绝无 Key 请求')} mono={false}>{onOff(security.v1FailClosed, t)}</InfoRow>
              <InfoRow label={t('未注册闸门')} mono={false}>{onOff(security.panelGate, t)}</InfoRow>
              <InfoRow label={t('允许无 Key 裸跑')} mono={false}>{onOff(security.allowNoKey, t)}</InfoRow>
              <InfoRow label={t('更新出网线路')} mono={false}>{security.updateProxy ? t('已指定出口') : t('系统代理')}</InfoRow>
            </InfoGroup>

            <InfoGroup title={t('开关')}>
              <InfoRow label={t('调试模式')} mono={false}>{onOff(features.debugMode, t)}</InfoRow>
              <InfoRow label={t('关键词替换')} mono={false}>{onOff(features.sanitizeFingerprints, t)}</InfoRow>
              <InfoRow label={t('隐私脱敏')} mono={false}>{onOff(features.privacyRedaction, t)}</InfoRow>
              <InfoRow label={t('跨域访问')} mono={false}>{onOff(features.cors, t)}</InfoRow>
              <InfoRow label={t('开发者角色兼容')} mono={false}>{onOff(features.developerRoleCompat, t)}</InfoRow>
              <InfoRow label={t('第三方模型回答完自动折叠过程')} mono={false}>{onOff(features.thirdPartyReasoningCollapse, t)}</InfoRow>
              <InfoRow label={t('保活换行丢弃')} mono={false}>{onOff(features.keepaliveStrip, t)}</InfoRow>
              <InfoRow label={t('自动续写')} mono={false}>
                {features.autoContinue
                  ? t('开（最多 {n} 轮）', { n: textValue(features.autoContinueMaxRounds) })
                  : t('关')}
              </InfoRow>
              <InfoRow label={t('models.dev 元数据')} mono={false}>{onOff(features.modelsDev, t)}</InfoRow>
              <InfoRow label={t('登录人机验证')} mono={false}>{onOff(features.captchaEnabled, t)}</InfoRow>
            </InfoGroup>

            <InfoGroup title={t('计数')}>
              <InfoRow label={t('账号')}>{`${textValue(stats.enabledAccounts)} / ${textValue(stats.accounts)}`}</InfoRow>
              <InfoRow label={t('限流中账号')}>{textValue(stats.limitedAccounts)}</InfoRow>
              <InfoRow label={t('模型')}>{textValue(stats.models)}</InfoRow>
              <InfoRow label={t('在途请求')}>{textValue(stats.inFlight)}</InfoRow>
              <InfoRow label={t('累计请求')}>{formatCount(stats.requests)}</InfoRow>
              <InfoRow label={t('事件日志')}>{formatCount(stats.logs)}</InfoRow>
              <InfoRow label={t('待迁移旧数据')} mono={false}>{onOff(stats.upgradePending, t)}</InfoRow>
            </InfoGroup>
          </>
        ) : null}
      </CommonScaffold>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
}
