type Translate = (key: string, params?: Record<string, string | number>) => string

/**
 * 登录方式是否属于「需要电脑本机浏览器」（插件自己 spawn Chrome/Edge + 回环 CDP，
 * 或仅桌面端可用的登录方式）。
 *
 * 字段来源（服务端 `api/session.rs::LoginMethodMetadata` + `script/host/login.mjs`）：
 *   · `browserMode === 'plugin'` —— 插件在网关机器上自行启动浏览器（wps-lingxi /
 *     intern-inkstone / mclaw 以及所有 `authorize` 返回 `opened: true` 的脚本插件，
 *     如 gogoqingxiang 的「浏览器登录」）；iOS 内嵌 QuickJS 引擎里没有 child_process，
 *     点了必然报「未找到 Chrome 或 Edge」。
 *   · `desktopOnly === true` —— 服务端只允许桌面端内嵌窗口发起（session.rs 校验）。
 * 说明：`browserMode === 'external'/'choice'/'none'` 只是「把授权链接交给系统浏览器打开」
 * 或不需要浏览器，手机端可以正常处理，直接 false；纯 `type/kind === 'browser'` 不是判据
 * （字段语义不明确，未来可能误伤），不再参与判定。
 */
export type LoginMethodLike = {
  type?: string
  kind?: string
  label?: string
  title?: string
  browserMode?: string
  desktopOnly?: boolean
  embeddedOnly?: boolean
  unavailableReason?: string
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
  const index = methods.findIndex(
    method => !method.unavailableReason && !isDesktopBrowserLoginMethod(method),
  )
  return index >= 0 ? index : 0
}

/** 错误文本是否命中「手机端无法启动电脑浏览器」的特征。 */
export function isDesktopBrowserLoginError(message: string): boolean {
  const text = message.trim()
  if (!text) return false
  const lower = text.toLowerCase()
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
  if (!text || !isDesktopBrowserLoginError(text)) return text
  if (text.includes('手机端无法启动电脑浏览器')) return text
  return `${text}${t('（手机端无法启动电脑浏览器：请改用该插件的「粘贴令牌 / 网页令牌」或「API Key」登录方式）')}`
}
