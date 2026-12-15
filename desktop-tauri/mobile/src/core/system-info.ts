/**
 * 版本信息页（G-24）纯逻辑：完整 `/api/system-info` 类型、字段格式化与
 * 「复制全部信息」纯文本生成（口径对齐桌面 `system-info-pane.tsx::toPlainText`）。
 */

export type UpdateCapability = {
  installSupported?: boolean
  reason?: string
  missing?: string[]
  [key: string]: unknown
}

export type SystemInfo = {
  app?: {
    version?: string | null
    minDesktopClientVersion?: string | null
    license?: string | null
    sourceUrl?: string | null
    licenseUrl?: string | null
    copyright?: string | null
    channel?: string | null
    schemaVersion?: number | null
    dbSchemaVersion?: number | null
  }
  runtime?: {
    deployment?: string | null
    container?: boolean | null
    os?: string | null
    osVersion?: string | null
    arch?: string | null
    webviewVersion?: string | null
    startedAt?: number | null
    uptimeSeconds?: number | null
    pid?: number | null
    debugBuild?: boolean | null
    verbose?: boolean | null
  }
  deployment?: {
    host?: string | null
    port?: number | null
    panelPort?: number | null
    uiHosted?: boolean | null
    localPanel?: boolean | null
    configDir?: string | null
    dbFile?: string | null
    dbBytes?: number | null
    dbAvailable?: boolean | null
    logFile?: string | null
    exePath?: string | null
    installerKind?: string | null
    selfUpdate?: boolean | null
    updateCapability?: UpdateCapability | null
  }
  security?: {
    adminRegistered?: boolean | null
    panelAuth?: boolean | null
    apiKeyCount?: number | null
    allowNoKey?: boolean | null
    v1FailClosed?: boolean | null
    panelGate?: boolean | null
    updateProxy?: boolean | null
  }
  features?: {
    debugMode?: boolean | null
    sanitizeFingerprints?: boolean | null
    privacyRedaction?: boolean | null
    cors?: boolean | null
    developerRoleCompat?: boolean | null
    thirdPartyReasoningCollapse?: boolean | null
    keepaliveStrip?: boolean | null
    autoContinue?: boolean | null
    autoContinueMaxRounds?: number | null
    modelsDev?: boolean | null
    captchaEnabled?: boolean | null
    updateBeta?: boolean | null
  }
  stats?: {
    accounts?: number | null
    enabledAccounts?: number | null
    limitedAccounts?: number | null
    models?: number | null
    inFlight?: number | null
    requests?: number | null
    logs?: number | null
    upgradePending?: boolean | null
  }
  capacity?: Record<string, unknown> | null
  [key: string]: unknown
}

/** 桌面端同名文案的键；UI 侧用 t(labelKey) 取值。 */
export const DEPLOYMENT_LABELS: Record<string, string> = {
  desktop: '桌面端',
  'windows-service': 'Windows 服务',
  docker: 'Docker 容器',
  systemd: 'systemd 服务',
  foreground: '前台运行',
}

export const INSTALLER_LABELS: Record<string, string> = {
  nsis: 'Windows 安装包（NSIS）',
  dmg: 'macOS 安装包（dmg）',
  deb: 'Linux 安装包（deb）',
  appimage: 'AppImage',
  server: '服务端压缩包',
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

export function formatCount(value: unknown): string {
  const count = Number(value)
  if (!Number.isFinite(count) || count < 0) return '—'
  return count.toLocaleString('en-US')
}

/** 时间戳（毫秒）→ 本地时间串；0 / 非法给「—」 */
export function formatInfoTime(ms: number | null | undefined): string {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return '—'
  const date = new Date(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 任意值 → 可展示文本（空 / null 一律「—」） */
export function textValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  const result = String(value).trim()
  return result || '—'
}

export type Translate = (key: string, params?: Record<string, string | number>) => string

export function onOff(value: boolean | null | undefined, t: Translate): string {
  if (value === true) return t('开')
  if (value === false) return t('关')
  return '—'
}

export function formatUptime(seconds: number | null | undefined, t: Translate): string {
  const total = Number(seconds)
  if (!Number.isFinite(total) || total <= 0) return '—'
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (days > 0) return t('{d} 天 {h} 小时', { d: days, h: hours })
  if (hours > 0) return t('{h} 小时 {m} 分钟', { h: hours, m: minutes })
  if (minutes > 0) return t('{m} 分钟', { m: minutes })
  return t('不到 1 分钟')
}

export function formatOs(os: string | null | undefined, version: string | null | undefined, t: Translate): string {
  const OS_LABEL: Record<string, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' }
  const name = OS_LABEL[String(os)] || textValue(os)
  const detail = textValue(version)
  if (detail === '—') return name
  if (name !== '—' && detail.toLowerCase().startsWith(name.toLowerCase())) return detail
  return `${name} ${detail}`
}

export function deploymentLabel(value: string | null | undefined, t: Translate): string {
  const key = String(value || '')
  return DEPLOYMENT_LABELS[key] ? t(DEPLOYMENT_LABELS[key]) : textValue(value)
}

/** 安装包形态：dmg / AppImage 在桌面端也是原样展示、不走翻译键。 */
export function installerLabel(value: string | null | undefined, t: Translate): string {
  const key = String(value || '')
  if (key === 'dmg') return 'macOS 安装包（dmg）'
  if (key === 'appimage') return 'AppImage'
  return INSTALLER_LABELS[key] ? t(INSTALLER_LABELS[key]) : textValue(value)
}

/** 与桌面 `ui-shared/updates.ts::updateUnavailableReason` 同一套原因文案。 */
export function updateUnavailableReason(reason: string | undefined, t: Translate): string {
  switch (reason) {
    case 'windows_setup_required':
      return t('当前 Windows 服务尚未接入一键更新。请解压新版服务端包，以管理员身份运行一次 install-service.ps1，原有账号、目录、端口和配置会保留。')
    case 'windows_update_permissions':
      return t('Windows 服务升级权限或目录保护不符合要求。请以管理员身份重跑新版 install-service.ps1；自定义服务账号或外部托管环境请按原方式升级。')
    case 'disabled':
      return t('管理员已关闭面板一键更新，请使用手动升级方式。')
    case 'helper_missing':
      return t('当前安装尚未接入一键更新。请下载新版服务端包，执行一次 sudo bash install.sh --upgrade；之后即可在面板更新。')
    case 'helper_unavailable':
      return t('一键更新组件不可用或权限配置不正确。请使用新版安装包执行 sudo bash install.sh --upgrade 修复。')
    case 'custom_installation':
      return t('检测到自定义程序或界面路径，一键更新不会覆盖这些位置。请按原部署方式升级。')
    case 'unsupported_arch':
      return t('当前系统或架构暂不支持面板自动安装，请查看发布页。')
    case 'windows_service':
      return t('Windows 服务部署需要手动升级。请解压新版服务端包，以管理员身份运行 install-service.ps1；账号与配置会保留。')
    default:
      return t('当前为直接运行的服务端，请停止程序后替换服务端包，再重新启动。')
  }
}

export function updateSupportLabel(deployment: NonNullable<SystemInfo['deployment']>, t: Translate): string {
  const capability = deployment.updateCapability
  if (!capability) return onOff(deployment.selfUpdate, t)
  if (capability.installSupported) return onOff(true, t)
  return `${onOff(false, t)} · ${updateUnavailableReason(capability.reason, t)}`
}

export function channelLabel(channel: string | null | undefined, t: Translate): string {
  if (channel === 'both') return t('正式版与 beta 版')
  if (channel === 'beta') return t('仅 beta 版')
  return t('仅正式版')
}

/**
 * 把完整版本信息摊平成「[分组] + 键: 值」纯文本（与桌面端复制格式一致）。
 * `hideUsername` 的脱敏由后端 `?hideUsername=1` 完成，这里直接使用 `info`。
 */
export function buildSystemInfoText(info: SystemInfo, t: Translate): string {
  const app = info.app || {}
  const runtime = info.runtime || {}
  const deployment = info.deployment || {}
  const security = info.security || {}
  const features = info.features || {}
  const stats = info.stats || {}

  const lines: string[] = []
  const section = (title: string, rows: Array<[string, string]>) => {
    lines.push(`[${title}]`)
    rows.forEach(([key, value]) => lines.push(`${key}: ${value}`))
    lines.push('')
  }

  section(t('版本'), [
    [t('服务端版本'), textValue(app.version)],
    [t('开源许可'), textValue(app.license)],
    [t('源代码'), textValue(app.sourceUrl)],
    [t('版权声明'), textValue(app.copyright)],
    [t('更新通道'), channelLabel(app.channel, t)],
    [t('数据库 schema'), textValue(app.schemaVersion)],
    [t('库中 schema'), textValue(app.dbSchemaVersion)],
  ])
  section(t('环境'), [
    [t('运行形态'), deploymentLabel(runtime.deployment, t)],
    [t('当前界面'), t('移动端')],
    [t('操作系统'), formatOs(runtime.os, runtime.osVersion, t)],
    [t('架构'), textValue(runtime.arch)],
    [t('WebView / 浏览器内核'), textValue(runtime.webviewVersion)],
    [t('进程 PID'), textValue(runtime.pid)],
    [t('启动时间'), formatInfoTime(runtime.startedAt)],
    [t('已运行'), formatUptime(runtime.uptimeSeconds, t)],
    [t('开发构建'), onOff(runtime.debugBuild, t)],
    [t('详细日志'), onOff(runtime.verbose, t)],
  ])
  section(t('位置与端口'), [
    [t('监听地址'), `${textValue(deployment.host)}:${textValue(deployment.port)}`],
    [t('面板端口'), textValue(deployment.panelPort)],
    [t('托管网页界面'), onOff(deployment.uiHosted, t)],
    [t('数据目录'), textValue(deployment.configDir)],
    [t('数据库文件'), `${textValue(deployment.dbFile)}（${formatBytes(Number(deployment.dbBytes) || 0)}）`],
    [t('日志文件'), textValue(deployment.logFile)],
    [t('程序路径'), textValue(deployment.exePath)],
    [t('安装包形态'), installerLabel(deployment.installerKind, t)],
    [t('面板自动安装'), updateSupportLabel(deployment, t)],
  ])
  section(t('安全'), [
    [t('管理员已注册'), onOff(security.adminRegistered, t)],
    [t('面板登录'), onOff(security.panelAuth, t)],
    [t('网关 Key 数量'), textValue(security.apiKeyCount)],
    [t('/v1 拒绝无 Key 请求'), onOff(security.v1FailClosed, t)],
    [t('未注册闸门'), onOff(security.panelGate, t)],
    [t('允许无 Key 裸跑'), onOff(security.allowNoKey, t)],
    [t('更新出网线路'), security.updateProxy ? t('已指定出口') : t('系统代理')],
  ])
  section(t('开关'), [
    [t('调试模式'), onOff(features.debugMode, t)],
    [t('关键词替换'), onOff(features.sanitizeFingerprints, t)],
    [t('隐私脱敏'), onOff(features.privacyRedaction, t)],
    [t('跨域访问'), onOff(features.cors, t)],
    [t('开发者角色兼容'), onOff(features.developerRoleCompat, t)],
    [t('第三方模型回答完自动折叠过程'), onOff(features.thirdPartyReasoningCollapse, t)],
    [t('保活换行丢弃'), onOff(features.keepaliveStrip, t)],
    [t('自动续写'), features.autoContinue
      ? t('开（最多 {n} 轮）', { n: textValue(features.autoContinueMaxRounds) })
      : t('关')],
    [t('models.dev 元数据'), onOff(features.modelsDev, t)],
    [t('登录人机验证'), onOff(features.captchaEnabled, t)],
  ])
  section(t('计数'), [
    [t('账号'), `${textValue(stats.enabledAccounts)} / ${textValue(stats.accounts)} ${t('启用')}`],
    [t('限流中账号'), textValue(stats.limitedAccounts)],
    [t('模型'), textValue(stats.models)],
    [t('在途请求'), textValue(stats.inFlight)],
    [t('累计请求'), formatCount(stats.requests)],
    [t('事件日志'), formatCount(stats.logs)],
    [t('待迁移旧数据'), onOff(stats.upgradePending, t)],
  ])
  return lines.join('\n').trimEnd()
}
