type Translate = (key: string, params?: Record<string, string | number>) => string

/**
 * 登录方式是否属于「需要电脑本机浏览器」（插件自己 spawn Chrome/Edge + 回环 CDP，
 * 或仅桌面端可用的登录方式）。
 *
 * 字段来源（服务端 `api/session.rs::LoginMethodMetadata` + `script/host/login.mjs`）：
 *   · `browserMode === 'plugin'` —— 插件在网关机器上自行启动浏览器（wps-lingxi /
 *     intern-inkstone / mclaw 以及所有 `authorize` 返回 `opened: true` 的脚本插件，
 *     如 gogoqingxiang 的「浏览器登录」/ antmaas 的「一键浏览器登录」）；
 *   · `desktopOnly === true` —— 服务端只允许内嵌窗口发起（session.rs 校验）。
 * 说明：`browserMode === 'external'/'choice'/'none'` 只是「把授权链接交给浏览器打开」
 * 或不需要浏览器，直接 false；纯 `type/kind === 'browser'` 不是判据。
 */
export type LoginMethodLike = {
  type?: string
  kind?: string
  label?: string
  title?: string
  browserMode?: string
  desktopOnly?: boolean
  embeddedOnly?: boolean
  localOnly?: boolean
  unavailableReason?: string
  prompts?: unknown[]
}

export function isDesktopBrowserLoginMethod(method: LoginMethodLike | null | undefined): boolean {
  if (!method) return false
  if (
    method.browserMode === 'external' ||
    method.browserMode === 'choice' ||
    method.browserMode === 'none'
  ) {
    return false
  }
  if (method.browserMode === 'plugin') return true
  if (method.desktopOnly === true) return true
  if (method.type === 'desktop' || method.kind === 'desktop') return true
  return false
}

export function desktopBrowserLoginHint(t: Translate): string {
  return t('此方式需要电脑上的 Chrome / Edge；手机请改用「粘贴令牌 / 网页令牌」或「API Key」登录')
}

/** 默认选中的登录方式下标：内嵌引擎上跳过需要电脑浏览器的项（含不可用项），退回 0。 */
export function pickDefaultLoginMethodIndex(
  methods: readonly LoginMethodLike[],
  embedded: boolean,
): number {
  if (!embedded || methods.length === 0) return 0
  // 优先选「手机可完成」的方式：排除 plugin/desktopOnly/不可用；优先带输入项（粘贴令牌/Cookie/API Key）的方式。
  const usable = methods.map((method, index) => ({ method, index })).filter(
    ({ method }) => !method.unavailableReason && !isDesktopBrowserLoginMethod(method),
  )
  if (usable.length === 0) return 0
  const withPrompts = usable.find(({ method }) => Array.isArray(method.prompts) && method.prompts.length > 0)
  // 若提供方还给了显式提示（如「粘贴 Cookie / API Key」），优先它；否则取第一个可用的。
  return (withPrompts ?? usable[0]).index
}

/** 错误文本是否命中「手机端无法启动电脑浏览器」的特征。 */
export function isDesktopBrowserLoginError(message: string): boolean {
  const text = message.trim()
  if (!text) return false
  const lower = text.toLowerCase()
  if (/需要.{0,12}chromium\s*系浏览器/i.test(text) && /没找到|未找到|找不到/.test(text)) return true
  if (text.includes('未找到 Chrome') || lower.includes('未找到 chrome')) return true
  if (text.includes('Chrome 或 Edge') || lower.includes('chrome 或 edge')) return true
  if (text.includes('找不到 Chrome') || lower.includes('找不到 chrome')) return true
  if (/chrome\s*\/\s*edge/i.test(text)) return true
  if (lower.includes('gogoqingxiang_browser') || lower.includes('astudio_chrome_path')) return true
  if (/_(CHROME|BROWSER|EDGE)_PATH/.test(text)) return true
  if (lower.includes('browserexecutable')) return true
  if (/spawn[^\n]*not supported/i.test(text)) return true
  if (lower.includes('enoent') && (lower.includes('chrome') || lower.includes('edge'))) return true
  return false
}

/** 命中桌面浏览器失败特征时追加统一兜底指引；其余原文返回。 */
export function formatLoginError(message: string, t: Translate): string {
  const text = (message || '').trim()
  if (!text) return text
  // A2A-MOBILE-AUTH-CLI-PLATFORM-FIX：部分登录方式依赖网关机器上的原生 CLI（如
  // Antigravity agy）；本机 iOS 网关没有对应可执行构建。原文保留以便诊断，但
  // 明确告知用户改用远程/桌面网关或其他登录方式，别把它误当成浏览器故障。
  if (/has\s+no\s+build\s+for\s+iOS|Antigravity.*no build.*iOS/i.test(text)) {
    return `${text}\n${t('此登录方式依赖网关机器上的原生 CLI，当前 iOS 本机网关没有可用构建。请连接桌面/服务器网关完成登录，或改用其他登录方式（粘贴令牌 / Cookie / API Key）。')}`
  }
  if (!isDesktopBrowserLoginError(text)) return text
  if (text.includes('手机端无法启动电脑浏览器')) return text
  return `${text}${t('（手机端无法启动电脑浏览器：请改用该插件的「粘贴令牌 / 网页令牌」或「API Key」登录方式）')}`
}

/** 内嵌引擎上该登录方式被拦截时的替代指引（用于自动切换时给用户解释）。 */
export function desktopBrowserAutoSwitchHint(t: Translate, fallbackName?: string): string {
  if (!fallbackName) return t('此方式需要电脑上的 Chrome / Edge，已跳过；请改用下方其他登录方式')
  return t('此方式需要电脑上的 Chrome / Edge，已自动切换到「{name}」', { name: fallbackName })
}

/**
 * 手机 App 内无法直接发起的登录方式的说明：
 *   - 网关侧插件自启浏览器（脚本 opened:true）：没有可交给手机打开的授权地址；
 *   - 网关本机桌面客户端/本地凭据读取：手机没有对应客户端；
 *   - 需要内嵌窗口但当前客户端不提供（Web/PWA）。
 */
export function mobileLoginBlockedHint(t: Translate, reason: 'plugin-side' | 'local-client' | 'embedded-only'): string {
  if (reason === 'local-client') {
    return t('此方式需要读取网关电脑上的桌面客户端或本地凭据；手机端请改用该插件提供的粘贴令牌 / Cookie / API Key 登录方式')
  }
  if (reason === 'embedded-only') {
    return t('此方式需要内嵌登录窗口；请使用手机 App 的「在 App 内登录」或该插件提供的粘贴令牌 / Cookie / API Key 登录方式')
  }
  return t('此方式由网关上运行的插件自行启动浏览器；手机端请改用该插件提供的粘贴令牌 / Cookie / API Key 登录方式')
}
