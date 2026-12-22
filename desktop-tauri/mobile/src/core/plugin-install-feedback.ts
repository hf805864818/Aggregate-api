import type { PluginStoreFailure } from './plugin-store'
import type { ScriptBunEngine } from './plugins-bun-model'

// A2A-MOBILE-STORE-FIX: 引擎属于当前网关，不能用手机 UA、目录验证标记推断包兼容性。
export function scriptInstallNotice(engine?: ScriptBunEngine): string {
  if (engine === 'qjs') return '当前网关使用内置 QuickJS，只支持已内联依赖或随包提供依赖的脚本插件；需要现场安装 npm 依赖、Pi 共享运行库、原生扩展或桌面客户端的插件无法在此安装或运行。已验证不代表已适配此平台。'
  if (engine === 'unavailable') return '当前网关没有可用的脚本运行环境。请先切换到支持脚本插件的网关。'
  if (engine === 'bun') return ''
  return '网关未报告脚本引擎，安装前请确认它能运行此插件所需的依赖。'
}

export function dependencyHint(reason: string): string {
  if (!/插件依赖安装|(?:npm|bun) install|install(?:ing)? dependencies/i.test(reason)) return ''
  if (/operation not permitted|permission denied|\b(?:EPERM|EACCES)\b|os error 1\)/i.test(reason)) {
    return '网关系统拒绝安装依赖。请检查网关执行权限，或选择已打包依赖的兼容版本。'
  }
  if (/EBADPLATFORM|unsupported platform|不支持当前平台/i.test(reason)) return '依赖与网关平台不兼容，请选择适配当前系统的版本。'
  if (/ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|依赖安装超时/i.test(reason)) return '依赖安装超时或连接失败，请检查网关到依赖源的连接。'
  if (/ETARGET|no matching version/i.test(reason)) return '依赖源中没有匹配的版本，请检查依赖版本或更换插件版本。'
  return ''
}

export function installFeedback(
  failure: PluginStoreFailure, action: string, name: string,
  translate: (key: string, params?: Record<string, string>) => string,
): PluginStoreFailure {
  if (failure.kind !== 'action-failed' || failure.needsLogin || !['install', 'update'].includes(action)) return failure
  const detail = failure.detail.trim()
  const hint = dependencyHint(detail)
  if (hint) {
    const messageKey = action === 'update' ? '更新「{name}」失败：{reason}' : '安装「{name}」失败：{reason}'
    return { ...failure, messageKey, message: translate(messageKey, { name, reason: translate(hint) }), detail }
  }
  return detail && failure.message.includes(detail) ? { ...failure, detail: '' } : failure
}
