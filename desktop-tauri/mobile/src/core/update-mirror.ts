/**
 * A2A-UPDATE-MIRROR-FIX: OEM 安装包下载的 GitHub 加速镜像并发测速。
 *
 * ── 为什么需要 ────────────────────────────────────────────────
 * OEM 安装包托管在本 fork 的 GitHub Release 上。部分网络下直连 `github.com`
 * 很慢甚至超时，而各公共加速镜像的可用性随时间、地区明显波动（同一个镜像
 * 此刻很快、过一会可能连 DNS 都解析不到）。所以这里不写死镜像顺序，而是
 * **每次下载前并发探测**，谁先给出有效响应就用谁。
 *
 * ── 安全边界（重要）──────────────────────────────────────────
 * 镜像只改变「从哪里取字节」，**不改变**「什么地址是可信的」：
 * - 调用方仍只拿 `github.com/hf805864818/Aggregate-api/releases/download/...`
 *   这个可信地址做来源校验（见 `updater.ts` 的 `isAllowedOemGithubDownload`），
 *   本模块只在真正发请求前把它改写成 `<mirror><可信地址>`；
 * - 探测只接受 `206 Partial Content`（镜像必须支持 Range，且必须真的在转发
 *   目标文件，而不是返回一个 200 的 HTML 落地页）；
 * - 下载完成后仍由原生下载器按可信发布记录校验 **大小与 SHA-256**，所以
 *   即便某个镜像返回被篡改或截断的内容，也会在校验处被拒绝。
 *
 * 本文件只含纯逻辑（不碰 DOM / Capacitor），便于单测；原生下载器各自实现
 * 同样的「改写 + 测速」规则（见 Android `ApkUpdateConnection` 与 iOS
 * `IosUpdaterPlugin`），三端共用下面这份镜像列表。
 */

/** 公共 GitHub 加速镜像前缀。顺序无意义（并发探测，先到先用）。 */
export const GITHUB_MIRRORS: readonly string[] = [
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://gh-proxy.org/',
  'https://ghproxy.net/',
]

/** 探测整体时间预算（毫秒）：超时仍无候选胜出则放弃镜像加速。 */
export const MIRROR_PROBE_TIMEOUT_MS = 6000

/** 单个候选的探测超时（连接 + 首字节，毫秒）。 */
export const MIRROR_PROBE_PER_ATTEMPT_MS = 5000

export type MirrorChoice = {
  /** 实际发请求用的地址（直连时与 `trustedUrl` 相同）。 */
  requestUrl: string
  /** 被改写的可信地址。 */
  trustedUrl: string
  /** 命中的镜像前缀；`null` 表示直连。 */
  mirror: string | null
}

export type IsTrustedAsset = (url: string) => boolean

/**
 * 把可信的 GitHub 地址改写为镜像地址。
 * `isTrustedAsset` 由调用方传入（本模块不重复实现来源校验）；非可信地址或
 * 未配置的镜像前缀都返回 `null`，保证镜像不会被用于任意 URL。
 */
export function mirrorUrl(mirror: string, trustedUrl: string, isTrustedAsset: IsTrustedAsset): string | null {
  if (!isTrustedAsset(trustedUrl)) return null
  if (!GITHUB_MIRRORS.includes(mirror)) return null
  return `${mirror}${trustedUrl}`
}

/** 地址是否落在配置的镜像域名下（用于放行镜像内部的重定向）。 */
export function isMirrorUrl(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) return false
  if (url.port && url.port !== '443') return false
  return GITHUB_MIRRORS.some(mirror => {
    try {
      return new URL(mirror).host === url.host
    } catch {
      return false
    }
  })
}

/** 列出某个可信地址的全部候选通道（镜像 + 直连）。 */
export function listCandidates(trustedUrl: string, isTrustedAsset: IsTrustedAsset): MirrorChoice[] {
  const out: MirrorChoice[] = []
  for (const mirror of GITHUB_MIRRORS) {
    const requestUrl = mirrorUrl(mirror, trustedUrl, isTrustedAsset)
    if (requestUrl) out.push({ requestUrl, trustedUrl, mirror })
  }
  // 直连始终参与竞速：网络好时它往往最快，而且不依赖第三方。
  out.push({ requestUrl: trustedUrl, trustedUrl, mirror: null })
  return out
}

/** 探测用的小段请求：只需返回 HTTP 状态码；网络异常由实现方自行抛出。 */
export type ProbeFetch = (url: string, signal: AbortSignal) => Promise<{ status: number }>

/** 单个候选的探测：只认 `206`，其余（含 200 的落地页、403、5xx）都算失败。 */
async function probeChoice(
  candidate: MirrorChoice,
  probeFetch: ProbeFetch,
  signal: AbortSignal,
): Promise<MirrorChoice> {
  const response = await probeFetch(candidate.requestUrl, signal)
  if (response.status !== 206) throw new Error(`probe rejected: HTTP ${response.status}`)
  return candidate
}

type ProbeOutcome = { ok: true; choice: MirrorChoice } | { ok: false; choice: MirrorChoice; error: unknown }

/**
 * 并发探测「直连 + 全部镜像」，返回最先给出有效 `206` 的通道。
 *
 * - 某个候选先成功 → 立刻返回它，并取消其余探测（不浪费流量）；
 * - 某个候选先失败 → 丢弃它，继续等其余候选（**不会重发**已失败的请求）；
 * - 全部失败或整体超时 → 返回 `null`，由调用方回退到原有直连逻辑。
 */
export async function pickFastestMirror(
  trustedUrl: string,
  isTrustedAsset: IsTrustedAsset,
  probeFetch: ProbeFetch,
): Promise<MirrorChoice | null> {
  if (!isTrustedAsset(trustedUrl)) return null
  const candidates = listCandidates(trustedUrl, isTrustedAsset)
  if (candidates.length === 0) return null

  const controller = new AbortController()
  const overall = setTimeout(() => controller.abort(), MIRROR_PROBE_TIMEOUT_MS)
  const attemptControllers = new Set<AbortController>()
  const onOverallAbort = () => {
    for (const attempt of attemptControllers) attempt.abort()
  }
  controller.signal.addEventListener('abort', onOverallAbort, { once: true })
  try {
    // 每个候选只发一次请求，结果带候选身份；永不 reject，所以 race 一定
    // 拿到「最先完成」的那个（成功失败都算完成）。待测集合按条目挑出
    // 已完成的那条，不会重发任何请求。
    let pending: { promise: Promise<ProbeOutcome>; choice: MirrorChoice }[] = candidates.map(choice => ({
      choice,
      promise: (async (): Promise<ProbeOutcome> => {
        // 不用 AbortSignal.any / AbortSignal.timeout：部分旧 WebView / Safari 不支持。
        const attempt = new AbortController()
        attemptControllers.add(attempt)
        const timer = setTimeout(() => attempt.abort(), MIRROR_PROBE_PER_ATTEMPT_MS)
        try {
          await probeChoice(choice, probeFetch, attempt.signal)
          return { ok: true, choice }
        } catch (error) {
          return { ok: false, choice, error }
        } finally {
          clearTimeout(timer)
          attemptControllers.delete(attempt)
        }
      })(),
    }))
    while (pending.length > 0) {
      const first = await Promise.race(pending.map(entry => entry.promise))
      const doneIndex = pending.findIndex(entry => entry.choice === first.choice)
      if (doneIndex >= 0) pending.splice(doneIndex, 1)
      if (first.ok) {
        controller.abort()
        return first.choice
      }
      if (controller.signal.aborted) return null
    }
    return null
  } finally {
    clearTimeout(overall)
    controller.signal.removeEventListener('abort', onOverallAbort)
    controller.abort()
  }
}
