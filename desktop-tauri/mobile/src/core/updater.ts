import { Capacitor, registerPlugin } from '@capacitor/core'
import { apiCall } from './client'
import { nativePlatform } from './servers'
import { pickFastestMirror } from './update-mirror'

declare const __APP_VERSION__: string

export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : '3.5.0-beta.8'

const UPDATE_WEBSITE = 'https://agent2api.dev'
const UPDATE_CDN = 'https://cdn.agent2api.dev'
const OEM_REPO_PATH = '/hf805864818/Aggregate-api'

/** OEM 自建 fork 的 GitHub Release 下载地址（精确路径，不接受任意 GitHub URL）。 */
function isAllowedOemGithubDownload(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash) return false
    const prefix = `${OEM_REPO_PATH}/releases/download/`
    if (!url.pathname.startsWith(prefix)) return false
    const rest = url.pathname.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) return false
    const tag = rest.slice(0, slash).toLowerCase()
    const name = rest.slice(slash + 1)
    if (!tag.startsWith('oem-v') || !name || name.includes('/')) return false
    return name === 'SHA256SUMS' || (name.startsWith('Agent2API-') && (name.endsWith('.apk') || name.endsWith('.ipa')))
  } catch {
    return false
  }
}

function isAllowedOemReleasePage(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.origin === 'https://github.com' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname.startsWith(`${OEM_REPO_PATH}/releases/tag/oem-v`)
    )
  } catch {
    return false
  }
}

function isAllowedWebsiteDownload(value: string): boolean {
  if (isAllowedOemGithubDownload(value)) return true
  try {
    const url = new URL(value)
    if (url.username || url.password || url.search || url.hash) return false
    if (url.origin === UPDATE_WEBSITE) return url.pathname.startsWith('/downloads/')
    if (url.origin === UPDATE_CDN) {
      return (
        url.pathname.startsWith('/agent2api/installers/') ||
        url.pathname.startsWith('/agent2api/plugins/')
      )
    }
    return false
  } catch {
    return false
  }
}

export function resolveUpdatePageUrl(
  value?: string | null,
  options?: {
    platform?: 'android' | 'ios' | 'web'
    version?: string | null
    prerelease?: boolean
  },
): string {
  let target: URL
  try {
    if (value && isAllowedOemReleasePage(value)) return value
    const parsed = value ? new URL(value) : new URL(`${UPDATE_WEBSITE}/downloads`)
    target =
      parsed.origin === UPDATE_WEBSITE && !parsed.username && !parsed.password && !parsed.hash
        ? parsed
        : new URL(`${UPDATE_WEBSITE}/downloads`)
  } catch {
    target = new URL(`${UPDATE_WEBSITE}/downloads`)
  }
  if (target.pathname === '/downloads' || target.pathname === '/downloads/') {
    if (
      (options?.platform === 'android' || options?.platform === 'ios') &&
      !target.searchParams.has('platform')
    ) {
      target.searchParams.set('platform', options.platform)
    }
    if (options?.version && !target.searchParams.has('version')) {
      const normalized = options.version.replace(/^v/i, '')
      if (normalized) {
        target.searchParams.set('version', `v${normalized}`)
      }
    }
    if (options?.version && typeof options.prerelease === 'boolean' && !target.searchParams.has('channel')) {
      target.searchParams.set('channel', options.prerelease ? 'beta' : 'stable')
    }
  }
  return target.href
}

export type MobileUpdateAsset = { name?: string; size?: number; url?: string }

export type MobileUpdateInfo = {
  currentVersion: string
  latestVersion: string | null
  hasUpdate: boolean | null
  notes: string
  publishedAt: string
  pageUrl: string
  prerelease: boolean
  asset: MobileUpdateAsset | null
  /** 有新版本但当前平台没有可直接安装的资产（例如服务端过滤后缺 apk/ipa） */
  noAsset: boolean
  digest?: string | null
  /** 本地缓存最后一次成功检查的毫秒时间；旧缓存没有该字段时不信任。 */
  checkedAt?: number
}

export type ApkUpdateInfo = MobileUpdateInfo

type RawCheckResult = {
  updateSource?: string
  latestVersion?: string | null
  hasUpdate?: boolean | null
  notes?: string | null
  publishedAt?: string | null
  pageUrl?: string | null
  prerelease?: boolean
  androidAsset?: MobileUpdateAsset | null
  iosAsset?: MobileUpdateAsset | null
  checked?: boolean
  channelChanged?: boolean
}

function normalizeUpdateResult(raw: RawCheckResult): MobileUpdateInfo {
  const platform = nativePlatform()
  const rawAsset =
    platform === 'ios'
      ? raw.iosAsset
      : platform === 'android'
        ? raw.androidAsset
        : null
  if (rawAsset?.url && !isAllowedWebsiteDownload(rawAsset.url)) {
    throw new Error('官网安装包校验地址不合法，请重新检查')
  }
  const asset = rawAsset && rawAsset.url ? rawAsset : null
  const prerelease = Boolean(raw.prerelease)
  const latestVersion = raw.latestVersion || null
  const hasUpdate =
    platform === 'web'
      ? raw.hasUpdate === true
        ? true
        : raw.hasUpdate === false
          ? false
          : null
      : raw.hasUpdate === true && asset !== null
        ? true
        : raw.hasUpdate === false
          ? false
          : null
  return {
    currentVersion: APP_VERSION,
    latestVersion,
    hasUpdate,
    noAsset: raw.hasUpdate === true && asset === null,
    notes: raw.notes || '',
    publishedAt: raw.publishedAt || '',
    pageUrl: resolveUpdatePageUrl(raw.pageUrl, {
      platform,
      version: latestVersion,
      prerelease,
    }),
    prerelease,
    asset,
  }
}

// A2A-UPDATE-FIX: OEM 原生包的更新检测不能走当前业务网关。
// 远端网关可能是官方正式版或其他发行版，其 /api/update/* 会把官方版本当成升级目标。
// 手机自己读取固定 OEM 仓库的 Release API，按 oem-v* + SemVer 选最新版。
const OEM_REPO_API = 'https://api.github.com/repos/hf805864818/Aggregate-api/releases'

type OemReleaseAsset = {
  name?: string
  size?: number
  browser_download_url?: string
  digest?: string | null
}

type LocalizedReleaseNotes = Record<string, string> | null | undefined

export type OemRelease = {
  tag_name?: string
  name?: string
  name_i18n?: LocalizedReleaseNotes
  draft?: boolean
  prerelease?: boolean
  published_at?: string
  target_commitish?: string
  body?: string | null
  assets?: OemReleaseAsset[] | null
}

function parseOemVersion(value: string | null | undefined): number[] | null {
  const match = /^(?:oem-v)?(\d+)\.(\d+)\.(\d+)(?:-oem\.(\d+))?$/i.exec(String(value || '').trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] || 0)]
}

/** OEM SemVer 比较：主版本三段优先，oem.N 递增；不把官方正式版视作 OEM 新版本。 */
export function compareOemVersions(a: string | null | undefined, b: string | null | undefined): number {
  const left = parseOemVersion(a) || []
  const right = parseOemVersion(b) || []
  for (let i = 0; i < 4; i++) {
    const delta = (left[i] || 0) - (right[i] || 0)
    if (delta !== 0) return delta
  }
  return 0
}

function releaseVersionTag(release: OemRelease): string {
  const raw = String(release.tag_name || '').trim()
  const match = /^oem-v(\d+\.\d+\.\d+-oem\.\d+)$/i.exec(raw)
  return match ? match[1] : ''
}

function parseChecksumDigest(release: OemRelease, assetName: string): string {
  const asset = (release.assets || []).find(item => item.name === assetName)
  const digest = String(asset?.digest || '').trim().toLowerCase()
  const match = /^sha256:([0-9a-f]{64})$/.exec(digest)
  return match ? match[1] : ''
}

function localizedReleaseNotes(release: OemRelease): string {
  const raw = String(release.body || '')
  const blocks = raw.split(/\n<!--\s*a2a-lang:([a-zA-Z-]+)\s*-->\n/).slice(1)
  if (blocks.length) {
    const map: Record<string, string> = {}
    for (let i = 0; i + 1 < blocks.length; i += 2) map[blocks[i].toLowerCase()] = blocks[i + 1].trim()
    const locale = (typeof document !== 'undefined' && document.documentElement.lang) || (typeof navigator !== 'undefined' ? navigator.language : 'zh-CN')
    return map[locale.toLowerCase()] || map['zh-cn'] || map.en || raw
  }
  return raw
}

export function normalizeOemRelease(release: OemRelease, appVersion = APP_VERSION, platformOverride?: 'android' | 'ios' | 'web'): MobileUpdateInfo {
  const platform = platformOverride || nativePlatform()
  const tag = releaseVersionTag(release)
  const latestVersion = tag || null
  // 与旧 APP_VERSION 兼容：3.7.4-oem.12 / 3.7.4-oem.12 / oem-v3.7.4-oem.12 均归一。
  const hasUpdate = tag ? compareOemVersions(tag, appVersion) > 0 : null
  const suffix = platform === 'ios' ? '.ipa' : platform === 'android' ? '.apk' : ''
  const assetName = suffix ? `Agent2API-${tag}${suffix}` : ''
  const found = assetName ? (release.assets || []).find(item => item.name === assetName) : undefined
  const url = String(found?.browser_download_url || '').trim()
  const allowed = Boolean(url && isAllowedOemGithubDownload(url))
  const size = Number(found?.size || 0)
  const digest = parseChecksumDigest(release, assetName)
  const asset = allowed && digest && Number.isSafeInteger(size) && size > 0
    ? { name: assetName, size, url }
    : null
  return {
    currentVersion: appVersion,
    latestVersion,
    hasUpdate: hasUpdate === true && asset !== null ? true : hasUpdate === false ? false : null,
    noAsset: hasUpdate === true && asset === null,
    notes: localizedReleaseNotes(release),
    publishedAt: String(release.published_at || ''),
    pageUrl: tag ? `https://github.com/hf805864818/Aggregate-api/releases/tag/oem-v${tag}` : 'https://github.com/hf805864818/Aggregate-api/releases',
    prerelease: false,
    asset,
    digest: asset ? digest || null : null,
  }
}

const UPDATE_CACHE_KEY = 'agent2api.oemMobileUpdate'
const UPDATE_CACHE_TTL_MS = 15 * 60 * 1000
const UPDATE_TIMEOUT_MS = 20_000

async function fetchOemReleases(signal?: AbortSignal): Promise<MobileUpdateInfo> {
  const response = await fetch(`${OEM_REPO_API}?per_page=30`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agent2api-mobile' },
    signal,
  })
  if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) throw new Error('OEM 更新服务限流，请稍后重试')
  if (!response.ok) throw new Error(`无法连接 OEM 更新服务（HTTP ${response.status}）`)
  const list = (await response.json()) as OemRelease[]
  const candidates = (Array.isArray(list) ? list : [])
    .filter(item => !item.draft && !item.prerelease)
    .map(item => ({ item, tag: releaseVersionTag(item) }))
    .filter(entry => entry.tag)
    .sort((a, b) => compareOemVersions(b.tag, a.tag))
  if (!candidates.length) throw new Error('OEM 仓库暂无正式发布版本')
  return normalizeOemRelease(candidates[0].item)
}

function readUpdateCache(): MobileUpdateInfo | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(UPDATE_CACHE_KEY) : null
    if (!raw) return null
    const parsed = JSON.parse(raw) as MobileUpdateInfo
    const now = Date.now()
    if (!parsed || parsed.currentVersion !== APP_VERSION || !Number.isFinite(parsed.checkedAt) || now - Number(parsed.checkedAt) > UPDATE_CACHE_TTL_MS) return null
    const tag = parsed.latestVersion || ''
    if (tag && !/^\d+\.\d+\.\d+-oem\.\d+$/.test(tag)) return null
    if (typeof parsed.hasUpdate !== 'boolean' && parsed.hasUpdate !== null) return null
    if (typeof parsed.noAsset !== 'boolean') return null
    if (typeof parsed.publishedAt !== 'string' || typeof parsed.prerelease !== 'boolean') return null
    if (parsed.asset) {
      const a = parsed.asset
      if (!parsed.digest || !/^[0-9a-fA-F]{64}$/.test(parsed.digest)) return null
      if (!isAllowedOemGithubDownload(String(a.url || ''))) return null
      if (typeof a.name !== 'string' || !a.name.startsWith('Agent2API-') || !/^\d+\.\d+\.\d+-oem\.\d+$/.test(tag)) return null
      if (!Number.isSafeInteger(a.size) || Number(a.size) <= 0 || Number(a.size) > 600 * 1024 * 1024) return null
    }
    if (typeof parsed.digest === 'string' && !/^[0-9a-fA-F]{64}$/.test(parsed.digest)) return null
    if (typeof parsed.notes !== 'string' || typeof parsed.pageUrl !== 'string') return null
    return parsed
  } catch { return null }
}

function writeUpdateCache(info: MobileUpdateInfo): void {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(info)) } catch { /* ignore */ }
}

export async function getCachedMobileUpdate(
  signal?: AbortSignal,
): Promise<MobileUpdateInfo | null> {
  // A2A-UPDATE-FIX: 只读限时的 OEM 本地缓存；过期时从固定 OEM 仓库刷新，失败时清掉过期结果。
  const cached = readUpdateCache()
  if (cached) return cached
  try {
    return await checkMobileUpdate(signal)
  } catch (error) {
    try { if (typeof localStorage !== 'undefined') localStorage.removeItem(UPDATE_CACHE_KEY) } catch { /* ignore */ }
    throw error
  }
}

export async function checkMobileUpdate(signal?: AbortSignal): Promise<MobileUpdateInfo> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('当前网络不可用，无法检查 OEM 更新')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPDATE_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const info = { ...(await fetchOemReleases(controller.signal)), checkedAt: Date.now() }
    writeUpdateCache(info)
    return info
  } catch (error) {
    if (signal?.aborted) throw new DOMException('更新检查已取消', 'AbortError')
    if (controller.signal.aborted) throw new Error('检查 OEM 更新超时，请稍后重试')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export const checkApkUpdate = checkMobileUpdate

type PluginListenerHandle = { remove: () => Promise<void> }

type ApkUpdaterPlugin = {
  download(options: { url: string; sha256: string; size: number }): Promise<{
    path: string
    size: number
  }>
  cancel(): Promise<void>
  canInstall(): Promise<{ allowed: boolean }>
  openInstallPermissionSettings(): Promise<void>
  install(): Promise<void>
  share?: () => Promise<void>
  downloaded(): Promise<{ exists: boolean; size: number }>
  addListener(
    event: 'downloadProgress',
    handler: (data: { received: number; total: number; percent: number }) => void,
  ): Promise<PluginListenerHandle>
}

const ApkUpdater = registerPlugin<ApkUpdaterPlugin>('ApkUpdater')
const IosUpdater = registerPlugin<ApkUpdaterPlugin>('IosUpdater')

function updaterPlugin(): ApkUpdaterPlugin | null {
  const platform = nativePlatform()
  if (platform === 'android' && Capacitor.isPluginAvailable('ApkUpdater')) return ApkUpdater
  if (platform === 'ios' && Capacitor.isPluginAvailable('IosUpdater')) return IosUpdater
  return null
}

export function canSelfUpdate(): boolean {
  return updaterPlugin() !== null
}

export type DownloadProgress = {
  received: number
  total: number
  percent: number
}

export async function hasDownloadedApk(): Promise<{ exists: boolean; size: number }> {
  const api = updaterPlugin()
  if (!api) return { exists: false, size: 0 }
  return api.downloaded().catch(() => ({ exists: false, size: 0 }))
}

/** 下载前读取同 Release 的 SHA256SUMS，与 GitHub API 的 digest 交叉核验。 */
async function verifyOemChecksum(url: string, expectedDigest: string): Promise<void> {
  let releaseUrl: URL
  try { releaseUrl = new URL(url) } catch { throw new Error('OEM 安装包地址无效') }
  if (!isAllowedOemGithubDownload(releaseUrl.href)) throw new Error('OEM 安装包来源不在允许范围')
  const slash = releaseUrl.pathname.lastIndexOf('/')
  if (slash <= 0) throw new Error('OEM 安装包地址无效')
  const assetName = decodeURIComponent(releaseUrl.pathname.slice(slash + 1))
  if (!assetName.startsWith('Agent2API-') || !assetName.endsWith('.apk')) throw new Error('OEM 安装包名称无效')
  const sumsUrl = new URL(`SHA256SUMS`, releaseUrl.href.replace(/\/[^/]+$/, '/'))
  if (!isAllowedOemGithubDownload(sumsUrl.href)) throw new Error('OEM SHA256SUMS 地址无效')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPDATE_TIMEOUT_MS)
  try {
    // A2A-UPDATE-MIRROR-FIX: 并发探测「直连 + 公共 GitHub 加速镜像」，取最快通道下载
    // 校验和文件（镜像只改变取字节的地址；内容仍须与 GitHub API 的摘要完全一致）。
    const choice = await pickFastestMirror(sumsUrl.href, isAllowedOemGithubDownload, async (probeUrl, signal) => {
      const response = await fetch(probeUrl, { headers: { Accept: 'text/plain', Range: 'bytes=0-0' }, signal })
      return { status: response.status }
    })
    const target = choice?.requestUrl ?? sumsUrl.href
    const response = await fetch(target, { headers: { Accept: 'text/plain', 'User-Agent': 'agent2api-mobile' }, signal: controller.signal })
    if (!response.ok) throw new Error(`OEM SHA256SUMS 下载失败（HTTP ${response.status}）`)
    const text = await response.text()
    const escaped = assetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`^([0-9a-fA-F]{64})\\s+\\*?${escaped}\\s*$`, 'm')
    const match = pattern.exec(text)
    if (!match || match[1].toLowerCase() !== expectedDigest.toLowerCase()) throw new Error('OEM SHA256SUMS 与 GitHub 摘要不一致，已中止下载')
  } catch (error) {
    if (controller.signal.aborted) throw new Error('校验 OEM SHA256SUMS 超时，请稍后重试')
    throw error
  } finally { clearTimeout(timer) }
}

export async function downloadApk(
  url: string,
  onProgress?: (progress: DownloadProgress) => void,
): Promise<{ path: string; size: number }> {
  const api = updaterPlugin()
  if (!api) {
    throw new Error(
      nativePlatform() === 'ios'
        ? '当前 iOS 安装包未内置原生下载校验桥，请更新 App 或打开 OEM 发布页'
        : '当前运行在网页端，刷新页面即可获取最新界面',
    )
  }
  if (!isAllowedWebsiteDownload(url)) {
    throw new Error('更新包必须来自官网可信地址')
  }
  // A2A-UPDATE-FIX: OEM Release 的 GitHub API 直接给出 SHA-256；只有官网资产回退到当前网关的 download-plan。
  let plan: { url: string; sha256: string; size: number }
  if (isAllowedOemGithubDownload(url)) {
    const cached = await getCachedMobileUpdate()
    const info = cached?.asset?.url === url ? cached : await checkMobileUpdate()
    if (info.asset?.url !== url || !info.digest) throw new Error('OEM 安装包缺少可信校验摘要，已中止下载')
    await verifyOemChecksum(url, info.digest)
    plan = { url, sha256: info.digest, size: info.asset.size || 0 }
  } else {
    plan = await apiCall<{ url: string; sha256: string; size: number }>(
      '/api/update/download-plan',
      { method: 'POST', body: { url } },
    )
  }
  if (
    plan.url !== url ||
    !isAllowedWebsiteDownload(plan.url) ||
    !/^[0-9a-fA-F]{64}$/.test(plan.sha256 || '') ||
    !Number.isSafeInteger(plan.size) ||
    plan.size <= 0
  ) {
    throw new Error('安装包校验摘要无效，已中止下载')
  }

  let handle: PluginListenerHandle | null = null
  if (onProgress && nativePlatform() === 'android') {
    handle = await api.addListener('downloadProgress', data => onProgress(data))
  }
  try {
    onProgress?.({ received: 0, total: plan.size, percent: 0 })
    return await api.download(plan)
  } finally {
    if (handle) void handle.remove()
  }
}

export async function cancelApkDownload(): Promise<void> {
  await updaterPlugin()?.cancel().catch(() => {})
}

export async function installDownloadedApk(): Promise<'needs_permission' | 'launched'> {
  const api = updaterPlugin()
  if (!api) throw new Error('当前平台不支持应用内安装')
  if (nativePlatform() === 'ios') {
    if (!api.share) throw new Error('当前 iOS 安装包缺少分享安装能力，请更新 App')
    await api.share()
    return 'launched'
  }
  const { canInstall } = api
  if (!canInstall) throw new Error('当前平台不支持应用内安装')
  const { allowed } = await api.canInstall()
  if (!allowed) {
    await api.openInstallPermissionSettings()
    return 'needs_permission'
  }
  await api.install()
  return 'launched'
}
