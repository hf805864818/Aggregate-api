import type { ScriptBunEngine } from './plugins-bun-model'

/**
 * 商城里的「插件实际在哪运行」与「目录来源是否可信」是两件事。
 *
 * 手机界面所在设备不一定是插件运行位置：连接局域网/公网网关时，插件运行在
 * 那台远程 Windows/macOS/Linux 上；只有 App 内置的 iOS/Android 本机网关才由
 * 手机直接运行。这里全部是纯判定，平台信息只取网关返回值和本机接入形态，
 * 不用手机 UA 或目录 `verified` 标记猜测插件兼容性。
 */

export type StoreEnvironmentKind =
  | 'ios-local'
  | 'android-local'
  | 'windows-remote'
  | 'macos-remote'
  | 'linux-remote'
  | 'unknown'

export type StoreEnvironmentInput = {
  packaged?: boolean
  nativePlatform?: string
  gatewayBase?: string
  activeProfileKind?: string | null
  /** `/api/system-info` 的 `runtime.os`；undefined 表示还在读，null 表示读取失败/未声明。 */
  gatewayOs?: string | null
}

export type StoreEnvironment = {
  kind: StoreEnvironmentKind
  /** 运行时目标系统；unknown 表示现有信息不足以判断，不能按手机平台回填。 */
  runtimeTarget: 'ios' | 'android' | 'windows' | 'macos' | 'linux' | 'unknown'
  /** local = App 内置手机网关；remote = 连接其它网关；unknown = 未确认。 */
  placement: 'local' | 'remote' | 'unknown'
  label: string
  hint: string
}

function normalizeTarget(value: unknown): StoreEnvironment['runtimeTarget'] {
  const raw = String(value ?? '').trim().toLowerCase()
  if (raw === 'ios' || raw === 'iphoneos') return 'ios'
  if (raw === 'android') return 'android'
  if (raw === 'windows' || raw === 'win32') return 'windows'
  if (raw === 'macos' || raw === 'darwin' || raw === 'osx') return 'macos'
  if (raw === 'linux') return 'linux'
  return 'unknown'
}

/** 与 local-gateway 的本机地址口径一致；仅 App 打包形态才可以判定为手机本机网关。 */
function isMobileLocalGatewayBase(raw: string): boolean {
  try {
    const url = new URL(String(raw || '').trim())
    if (url.protocol !== 'http:' || url.username || url.password) return false
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return false
    return (url.port || '80') === '3065'
  } catch {
    return false
  }
}

export function classifyStoreEnvironment(input: StoreEnvironmentInput): StoreEnvironment {
  const native = normalizeTarget(input.nativePlatform)
  const mobileNative = native === 'ios' || native === 'android'
  const local = Boolean(
    input.packaged &&
      mobileNative &&
      (input.activeProfileKind === 'local' || isMobileLocalGatewayBase(String(input.gatewayBase || ''))),
  )
  if (local) {
    const target = native as 'ios' | 'android'
    return {
      kind: target === 'ios' ? 'ios-local' : 'android-local',
      runtimeTarget: target,
      placement: 'local',
      label: target === 'ios' ? 'iOS 本机网关' : 'Android 本机网关',
      hint:
        target === 'ios'
          ? '插件实际运行在手机 App 内置的 iOS 本机网关中。'
          : '插件实际运行在手机 App 内置的 Android 本机网关中。',
    }
  }

  const gateway = normalizeTarget(input.gatewayOs)
  if (gateway === 'windows' || gateway === 'macos' || gateway === 'linux') {
    const display = gateway === 'windows' ? 'Windows' : gateway === 'macos' ? 'macOS' : 'Linux'
    return {
      kind: gateway === 'windows' ? 'windows-remote' : gateway === 'macos' ? 'macos-remote' : 'linux-remote',
      runtimeTarget: gateway,
      placement: 'remote',
      label: `${display} 远程网关`,
      hint: `插件实际运行在 ${display} 远程网关上，不是在 iOS/Android 手机本地运行。`,
    }
  }

  return {
    kind: 'unknown',
    runtimeTarget: gateway,
    placement: 'unknown',
    label: '网关运行环境待确认',
    hint: '尚不能确认插件实际运行在手机本机还是远程桌面网关；请检查网关连接与系统信息。',
  }
}

export type PluginRuntimeInput = {
  source?: string
  installMode?: string
  error?: boolean
  reason?: string
  unavailableReason?: string
  supportState?: string
  installed?: boolean
  enabled?: boolean
}

export type PluginRuntimeVerdict = {
  /** blocked = 目录/网关已明确不可用；constrained = 有已知运行约束；confirm = 尚无足够证据，不能宣称兼容。 */
  tone: 'blocked' | 'constrained' | 'confirm'
  label: string
  detail: string
}

export const RUNTIME_COMPATIBILITY_NOTE =
  '来源已验证、目录可安装与当前网关运行兼容是不同判据；已验证不代表适配当前手机或网关，实际可用性需安装、加载与调用后确认。'

/** 定时任务/采集器卡片通用：只给出未知或按运行位置分级，不伪装成平台兼容矩阵。 */
export function classifyAuxiliaryRuntime(
  item: { supportState?: string; error?: boolean; reason?: string; unavailableReason?: string; [key: string]: unknown },
  environment?: StoreEnvironment,
): PluginRuntimeVerdict {
  const reason = String(item.unavailableReason || (item.error ? item.reason : '') || '').trim()
  if (item.supportState === 'legacy_unsupported') {
    return { tone: 'blocked', label: '当前网关不支持', detail: reason || '当前网关已标记该插件协议不兼容。' }
  }
  if (reason) return { tone: 'blocked', label: '当前目录暂不可用', detail: reason }
  if (environment?.placement === 'local') {
    return {
      tone: 'confirm',
      label: '本机网关运行 · 兼容待验证',
      detail: '插件运行在手机 App 内置网关；来源已验证不代表已适配当前手机，需安装并执行验证。',
    }
  }
  if (environment?.placement === 'remote') {
    return {
      tone: 'confirm',
      label: `${environment.label} · 兼容待验证`,
      detail: '插件运行在远程网关所在机器；已在目录中或通过签名验证不代表适配该平台，需安装并执行验证。',
    }
  }
  return {
    tone: 'confirm',
    label: '运行兼容待验证',
    detail: '尚不能确认当前网关运行环境；来源和目录可安装不代表已适配当前设备。',
  }
}

/** 采集器卡片：服务器侧采集插件运行在网关所在机器，已安装错误与当前环境分开。 */
export function classifyCollectorRuntime(
  item: { signed?: boolean; lastError?: string; installed?: boolean },
  environment?: StoreEnvironment,
): PluginRuntimeVerdict {
  const error = String(item.lastError || '').trim()
  if (error) {
    return { tone: 'blocked', label: '采集运行异常', detail: error }
  }
  const placement = environment?.placement
  if (placement === 'local') {
    return {
      tone: 'confirm',
      label: '网关本机采集 · 兼容待验证',
      detail: '采集器运行在手机 App 内置网关，而不是手机本机系统进程；文件路径、标签页与进程采集能力仍需以实际安装和检测结果为准。',
    }
  }
  if (placement === 'remote') {
    return {
      tone: 'confirm',
      label: `${environment?.label || '远程网关'} · 兼容待验证`,
      detail: '采集器运行在远程网关所在机器，只可读取该机器的目录；已签名不代表适配手机或该桌面系统，需安装并核对检测目录。',
    }
  }
  return {
    tone: 'confirm',
    label: '采集运行环境待确认',
    detail: '尚不能确认采集器运行在哪台网关；签名和来源验证不代表可读取当前设备的数据目录。',
  }
}

/**
 * 只根据已观察到的元数据分级。目录没有逐插件平台矩阵，也没有依赖级兼容声明；
 * 因此除明确的不可用 / QJS 已知约束外保持 confirm，不把未知误画成兼容或不可用。
 */
export function classifyPluginRuntime(
  item: PluginRuntimeInput,
  context: { environment?: StoreEnvironment; engine?: ScriptBunEngine },
): PluginRuntimeVerdict {
  const script = item.source === 'magpie' || item.installMode === 'script'
  const reason = String(item.unavailableReason || (item.error ? item.reason : '') || '').trim()
  if (item.supportState === 'legacy_unsupported') {
    return {
      tone: 'blocked',
      label: '当前网关不支持',
      detail: reason || '当前网关已将该插件标记为旧协议不兼容。',
    }
  }
  if (reason) {
    return {
      tone: 'blocked',
      label: '当前目录暂不可用',
      detail: reason,
    }
  }
  if (script && context.engine === 'unavailable') {
    return {
      tone: 'blocked',
      label: '脚本运行环境不可用',
      detail: '当前网关没有可用的脚本运行环境。',
    }
  }
  if (script && context.engine === 'qjs') {
    return {
      tone: 'constrained',
      label: '内置 QuickJS 运行约束',
      detail:
        '脚本必须已内联依赖或随包携带必需依赖；需要现场 npm 安装、原生扩展或桌面客户端的脚本不兼容。目录元数据不足以判定具体条目是否满足，安装前校验与实际加载才是依据。',
    }
  }
  if (script) {
    return {
      tone: 'confirm',
      label: '运行兼容待验证',
      detail:
        context.engine === 'bun'
          ? '当前网关脚本引擎为 Bun；实际依赖安装、原生扩展、账号授权与平台专属能力仍需安装并验证。'
          : '网关未报告脚本引擎；使用前请确认它能运行该插件所需的依赖与平台能力。',
    }
  }
  return {
    tone: 'confirm',
    label: '运行兼容待验证',
    detail:
      context.environment?.placement === 'unknown'
        ? '尚未确认当前网关运行环境；来源与签名验证不代表适配当前手机或网关。'
        : '来源与签名验证不代表适配当前手机或网关的账号授权、流式、设备或平台专属能力。',
  }
}
