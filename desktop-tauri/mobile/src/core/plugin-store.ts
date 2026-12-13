import { ApiError, CAPABILITY_REQUIRED_TYPE, apiCall, hasPanelSession } from './client'
import { t } from './i18n'
import { serverIdentity } from './servers'

/**
 * S3 插件商店 —— 手机端数据层。
 *
 * ── 服务端契约（`feat/s3-store` 起，`feat/store-remote` 加了远端源）──────
 *   GET    /api/plugin-store/catalog        → { items: [...], remoteUrl?, remoteError?,
 *                                               remotePartial?, localError? }
 *   GET    /api/plugin-store/{id}           → 详情（含 readme / permissions / source / canRollback）
 *   POST   /api/plugin-store/{id}/install   { version? } → { ok, installedVersion }
 *   POST   /api/plugin-store/{id}/update             → { ok, installedVersion }
 *   POST   /api/plugin-store/{id}/rollback           → { ok, installedVersion }
 *   DELETE /api/plugin-store/{id}                    → { ok }
 *
 * ── `source` 与远端那几个可选字段 ──────────────────────────────
 * 目录条目带 `source`（`tag` / `branch` / `remote` / `local` / `builtin` /
 * `official`），界面画来源角标。默认生产配置下前两层远端是 `tag`（版本目录）与
 * `branch`（主分支）—— 这两个取值曾经因为界面没翻而英文原值直出（D1），别再漏。
 * `official` 是官方目录并进来的定时任务条目（`category: scheduled_task`）：版本在
 * 各自 GitHub Releases 里，条目 `version` 为空时服务端附 `installMode:
 * "latest_release"`（与提供商侧同款标记），安装走官方发布路径。
 * `remoteError` 是**可选的**一行提示，只在远端源这一跳失败时出现 —— 出现它
 * 不代表商店不可用（服务端已退回本地 / 内置 / 上次成功的缓存）。
 *   · `remotePartial` = 那一轮「有候选成功、也有候选失败」：列出的条目正是远端
 *     来的，文案要说「部分远端候选失败」而不是「远端源不可用」（D4）；
 *   · `remoteUrl` = 当前生效 / 成功的那条远端地址，提示行尾带上它（D11）；
 *   · `localError` = 本机 `index.json` 在、但读不到 / 坏 JSON 的原因，与「文件不存在」
 *     分开说（D5）。
 * 条目默认**只来自远端**：手机端没有「手工放 index.json」这条路径，远端源
 * 是它唯一能真正列出可安装插件的通道。
 *
 * ── 为什么这里逐字段归一化 ──────────────────────────────────────
 * 商店后端还在并行开发，字段缺席、类型漂移（`installed` 给 0/1、`version` 给数字）都会
 * 直接炸渲染。这里把每条记录收成一个确定形状：缺的给默认值、类型不对的按默认处理，
 * 界面只吃归一化后的对象，不需要每处再判一次 undefined。
 *
 * ── 错误为什么按状态码归族 ──────────────────────────────────────
 * 四个状态码对应四件不同的事，用户要做的动作也不同：
 *   400 请求参数不被接受 —— 界面构造错了，刷新重来
 *   401 面板会话过期     —— 重新登录
 *   401 **能力令牌缺失** —— 重启本机网关 / App（登录治不好，登录页拿不到令牌）
 *   403 没有写权限       —— 缺面板会话或用了受限 Key，去登录（重试没用）；
 *                          带着会话仍 403 则改说「当前账号没有管理权限」
 *   404 插件不存在/下架  —— 目录过期，刷新列表
 *   409 状态已变化       —— 别人（或另一个端）先动了，刷新再操作
 * 统一成「插件操作失败」会把上面四种差别吃掉。文案键集中在 PLUGIN_STORE_ERROR_KEYS，
 * 渲染侧只需要 `describePluginStoreError(e).message`。
 *
 * ── 目录接口的 404 是第五种 ────────────────────────────────────
 * `GET /api/plugin-store/catalog` 自己 404 表示**网关没有这个接口**（版本旧），
 * 不是「某个插件不存在」。这一类用 `catalog-missing` 单列（`fetchPluginCatalog`
 * 打 `type` 标记），否则商店页会把版本问题显示成「插件不存在或已下架」。
 * 空目录则是 200 + `items: []`，是合法结果，界面显示「商店目录还是空的」。
 */

/* ─── 类型 ─────────────────────────────────────────────── */

/** 一条权限声明。`id` 用作 React key，`label` 给人看，`detail` 是补充说明（可空）。 */
export type PluginPermission = {
  id: string
  label: string
  detail: string
}

/** 目录条目（归一化后）。`permissions` 在目录接口里没有契约保证，详情接口才有。 */
export type PluginStoreItem = {
  id: string
  name: string
  version: string
  summary: string
  installed: boolean
  installedVersion: string | null
  updateAvailable: boolean
  verified: boolean
  /**
   * 条目来自哪一层目录（服务端 `CatalogSource`）：`tag` / `branch` / `remote` /
   * `local` / `builtin` / `official`。`official` = 官方目录并进来的定时任务条目。
   */
  source: string
  permissions: PluginPermission[]
  /**
   * `permissions` 是「读不出来」而不是「没有权限」。
   *
   * 服务端在包内清单（`wasm.json`）读不出来时给 `true`，此时 `permissions` 是空
   * 数组但**不代表这个插件不要权限**。旧版界面把这一态画成「未声明 / 这个插件
   * 没有声明任何权限」，正好与安全默认值相反（D2）—— 空数组配 `true` 时列表要画
   * 「权限未核对」，详情要写「无法读取包内清单」。
   */
  permissionsUnverified: boolean
  /**
   * 有没有回滚点（服务端判据 = 安装记录里的 `previous_version` 非空）。
   *
   * `false` 时「回滚」按钮该是灰的：没有回滚点时服务端回 409，点一下只是白跑
   * 一次并弹一条「插件状态已变化」（D9）。
   */
  canRollback: boolean
}

/**
 * 目录接口的完整响应（条目 + 远端源 / 本地目录状态）。
 *
 * ── 为什么 `remoteError` 和条目分开 ──────────────────────────
 * 远端源拉不到时服务端**仍是 200**：条目退到本地 / 内置 / 上次成功的缓存，
 * 失败原因单独放在 `remoteError`。这两种信息必须分开走两条路：
 *   · `items` 决定画什么；
 *   · `remoteError` 决定在列表上方补一行提示。
 * 合成一个错误态会把「离线时商店照常可用」变成「离线时商店打不开」。
 */
export type PluginCatalogSnapshot = {
  items: PluginStoreItem[]
  /** 远端这一跳的失败原因（已翻译好的中文原句，来自服务端）。空串 = 没失败。 */
  remoteError: string
  /** 当前生效的远端目录地址（远端源关闭时为空串）。 */
  remoteUrl: string
  /**
   * 那一轮「部分远端候选失败」：另有候选成功，`items` 里的远端条目就是它给的。
   *
   * 与 `remoteError` 一起读：`remoteError` 非空且 `remotePartial` 为真时说「部分远端
   * 候选失败」，否则才说「远端源不可用」（D4）。
   */
  remotePartial: boolean
  /** 本机 `index.json` 在、但读不到 / 坏 JSON 的原因。空串 = 没这回事（D5）。 */
  localError: string
}

/** 详情 = 条目 + README。README 是 Markdown 原文，手机端按纯文本折叠展示。 */
export type PluginStoreDetail = PluginStoreItem & {
  readme: string
}

/** 安装 / 更新 / 回滚的返回。`ok` 为 false 时 `installedVersion` 保持原值。 */
export type PluginStoreActionResult = {
  ok: boolean
  installedVersion: string | null
}

export type PluginStoreErrorKind =
  | 'bad-request'
  | 'forbidden'
  | 'not-found'
  | 'catalog-missing'
  /**
   * 目录请求自己超时（本机到网关这一跳，或网关到远端那一跳）。
   *
   * ── 为什么单独一族 ──────────────────────────────────────────
   * 旧版目录请求没有超时：弱网下 `fetch` 会一直挂着，`loading` 永远为真，界面
   * 就停在「正在读取插件目录…」，连刷新按钮都被禁用（D8）。超时与「连不上网关」
   * 的出路不同：前者该重发（服务端这一轮已把失败的远端候选记进负缓存，重发
   * 通常直接拿到本地 / 内置条目），后者该去查服务器地址。
   */
  | 'catalog-timeout'
  | 'conflict'
  | 'auth'
  /**
   * 本机能力令牌缺失 / 不符（服务端 `http.rs::capability_denied_response`）。
   *
   * ── 为什么不能并进 `auth` ────────────────────────────────────
   * 两者都是 401，但用户要做的事完全相反：`auth` 是「会话过期 → 重新登录」，
   * 而这一条是「App 与网关之间的进程内令牌没同步（网关重启后最常见）」——
   * 清凭证、跳登录页都治不好，只有重启本机网关（或重启 App）能让宿主把新令牌
   * 重新写进 `window.__A2A_CAPABILITY__`。归进 `auth` 会把人送去登录页，登录
   * 一遍回来还是 401，看起来就是「登录彻底坏了」。
   */
  | 'capability'
  | 'network'
  | 'unknown'
  /**
   * 安装 / 更新 / 回滚 / 卸载这一步本身失败（`describePluginStoreActionError` 产出）。
   *
   * ── 为什么单独一族 ──────────────────────────────────────────
   * 网关把「激活失败并回滚」也报 400（`api/plugin_store.rs` 的 `management_error(400,
   * …)`），于是点「安装」失败时顶部红条显示的是通用 4xx 文案「插件商店无法接受这次
   * 请求，请刷新后重试」—— 用户以为是自己刷新姿势不对，而真实原因（包没导出
   * `a2a_abi_version`）只写在下面那行详情里。这一族把「哪一步、哪个插件」提到标题上。
   */
  | 'action-failed'

export type PluginStoreFailure = {
  kind: PluginStoreErrorKind
  /** 文案键（中文即键）。渲染侧通常直接用 `message`。 */
  messageKey: string
  /** 已翻译的标题文案。 */
  message: string
  /** 服务端原始消息，一行，不翻译。 */
  detail: string
  /** HTTP 状态码；网络层失败为 0。 */
  status: number
  /**
   * 这次失败是不是「再登录一次就能解决」。
   *
   * 401（会话过期）/ 403（没有可写凭据）通常是 —— 界面据此显示「去登录」。
   * 两个例外：能力令牌缺失（重启网关，不是登录）与「已经有会话仍 403」
   * （账号角色不够，登录回来还是同一页）。判定见 `needsLoginFor`。
   */
  needsLogin: boolean
}

/**
 * 商店里的一次写操作。四个动作的失败要分别说清「哪一步、哪个插件」，
 * 所以错误描述入口按动作分派（见 `describePluginStoreActionError`）。
 */
export type PluginStoreAction = 'install' | 'update' | 'rollback' | 'uninstall'

/** 红条标题里那一句原因摘要的上限：够看出是「缺导出」还是「ABI 不符」，又不至于占满屏。 */
const ACTION_REASON_LIMIT = 96

/**
 * 服端原文压成一行摘要（红条标题用）。
 *
 * 全文仍然放在 `failure.detail` 里，由详情红块原样显示 —— 摘要只负责让用户
 * 在第一行就知道「是哪一步、因为什么」，不必先去读下面那行。
 */
function actionReason(detail: string): string {
  const line =
    detail
      .split(/[\r\n]+/)
      .map(part => part.trim())
      .find(Boolean) ?? ''
  return line.length > ACTION_REASON_LIMIT ? `${line.slice(0, ACTION_REASON_LIMIT)}…` : line
}

/** 动作 → 文案键（字面量：i18n 扫描器只认字面量首参）。 */
function actionFailureKey(action: PluginStoreAction): string {
  switch (action) {
    case 'install':
      return '安装「{name}」失败：{reason}'
    case 'update':
      return '更新「{name}」失败：{reason}'
    case 'rollback':
      return '回滚「{name}」失败：{reason}'
    default:
      return '卸载「{name}」失败：{reason}'
  }
}

function actionFailureText(action: PluginStoreAction, name: string, reason: string): string {
  switch (action) {
    case 'install':
      return t('安装「{name}」失败：{reason}', { name, reason })
    case 'update':
      return t('更新「{name}」失败：{reason}', { name, reason })
    case 'rollback':
      return t('回滚「{name}」失败：{reason}', { name, reason })
    default:
      return t('卸载「{name}」失败：{reason}', { name, reason })
  }
}

/**
 * 安装 / 更新 / 回滚 / 卸载的失败 → 红条文案。
 *
 * ── 与 `describePluginStoreError` 的分工 ────────────────────────
 * 通用入口按状态码归族，用来描述「这一次请求怎么了」；这个入口再叠一层语境：
 * 是**哪个动作**、**哪个插件**、**服务端说了什么原因**。四类仍然原样返回：
 *   · 401 / 403：鉴权问题，原文与「去登录」按钮已经说明白；
 *   · 404：插件不在目录里，用户要做的是刷新列表；
 *   · 没有服务端原文（网络断了 / 超时）：`network` 那句已经够具体。
 * 其余（含网关用 400 报上来的「激活失败并回滚」）一律换成
 * 「安装「X」失败：<原因摘要>」，全文继续走 `detail`。
 */
export function describePluginStoreActionError(
  error: unknown,
  action: PluginStoreAction,
  name: string,
): PluginStoreFailure {
  const failure = describePluginStoreError(error)
  if (
    failure.kind === 'auth' ||
    // 能力令牌缺失同样是「这一步之前就败了」：把它重写成「安装「X」失败：<原文>」
    // 会把「去重启本机网关」这条唯一有用的指引降级成下面那行灰色详情。
    failure.kind === 'capability' ||
    failure.kind === 'forbidden' ||
    failure.kind === 'not-found' ||
    !failure.detail
  ) {
    return failure
  }
  return {
    ...failure,
    kind: 'action-failed',
    messageKey: actionFailureKey(action),
    message: actionFailureText(action, name.trim() || failure.detail, actionReason(failure.detail)),
  }
}

/* ─── 写权限：面板会话 or role=admin 的 Key ─────────────── */

/**
 * 网关的插件写入口认两种凭据（S-40 之后的口径，见
 * `server/api/plugin_store.rs::may_write`）：
 *   · 面板管理员会话；
 *   · 显式 `role=admin` 的网关 Key（含环境变量 Key）。
 * `role=user` 的 Key 只读 —— 它本来就是「只用来调模型」的凭证。
 *
 * 手机端本地存的是裸 `webKey`，不是带 `role` 的 Key 对象，读不到角色，
 * 所以「这把 Key 是不是 admin」只能问服务端。问法选最省的一发：
 *     GET /api/keys      admin Key → 200；user Key → 403
 * （`key_scope.rs` 里 user 角色对 `/api/keys` 一律 403，这条差异是稳定的。）
 *
 * 结果只放内存，**不落盘**：它是一份会过期的判断，写进 localStorage 等于把
 * 「这曾是管理员」永久钉在设备上 —— 换了一把 user Key 之后最容易骗到一次放行。
 */
export type PluginWriteRole = 'admin' | 'user'

/** 探测结果保鲜期。60 秒够挡住「反复进出商店」的重复请求，也短到换 Key 后很快自愈。 */
const KEY_ROLE_TTL_MS = 60_000
/** 探测超时。只为给按钮定态，拖久了不如按保守值（user）先把界面放出去。 */
const KEY_ROLE_PROBE_TIMEOUT_MS = 4_000
/** 探测路径：管理面接口，admin 200 / user 403。 */
const KEY_ROLE_PROBE_PATH = '/api/keys'

type CachedKeyRole = { role: PluginWriteRole; at: number; identity: string }

let cachedKeyRole: CachedKeyRole | null = null

/** 清掉缓存（换 Key / 登出 / 换服务器后想立刻重判时用；也供测试）。 */
export function resetKeyRoleCache(): void {
  cachedKeyRole = null
}

/**
 * 面板会话是否存在 —— 写权限的第一条路。
 * 有会话就不必探测：会话本身就是管理员身份，网关的 `access::session_valid` 已判过。
 * 判定本体在 `client.hasPanelSession()`：首装向导（先登录、后建档）也要用同一条，
 * 两处各写一份迟早会漂。这里只做转出，历史调用方（PluginStoreView）不用改。
 */
export { hasPanelSession }

/**
 * 发一发 `GET /api/keys`，问「当前 Key 是不是 admin」。
 *
 * 失败一律按 `user`：403 是**预期答案**（user Key 就该被挡住），401 与网络失败是
 * 「问不出来」——两种都不该把写权限放出去。`quiet` 关掉 401 的全局登录拦截：
 * 探测只是给按钮定态，不该把用户弹到登录页，也不该弹 toast。
 */
async function probeKeyRole(): Promise<PluginWriteRole> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), KEY_ROLE_PROBE_TIMEOUT_MS)
  try {
    await apiCall<unknown>(KEY_ROLE_PROBE_PATH, { signal: controller.signal, quiet: true })
    return 'admin'
  } catch {
    // 403（user Key）/ 401（会话与 Key 都不认）/ 网络失败 / 超时 → 保守当 user。
    return 'user'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 当前 Key 的角色（60 秒内存缓存）。
 *
 * 缓存带上 `serverIdentity()`：换服务器立刻作废，免得把 A 网关的判断带到 B 上。
 * 换 Key 但地址不变时缓存会活到 TTL 结束 —— 这是有意的取舍，60 秒后会重探。
 */
export async function currentKeyRole(force = false): Promise<PluginWriteRole> {
  const identity = serverIdentity()
  const now = Date.now()
  if (
    !force &&
    cachedKeyRole &&
    cachedKeyRole.identity === identity &&
    now - cachedKeyRole.at < KEY_ROLE_TTL_MS
  ) {
    return cachedKeyRole.role
  }
  const role = await probeKeyRole()
  cachedKeyRole = { role, at: Date.now(), identity }
  return role
}

/**
 * 写权限总判定：`canWrite = hasPanelSession() || currentKeyRole === 'admin'`。
 * 界面只认这一个入口，别再各自拼条件 —— 口径要和网关一致。
 */
export async function resolveCanWrite(): Promise<boolean> {
  if (hasPanelSession()) return true
  return (await currentKeyRole()) === 'admin'
}

/* ─── 错误文案键 ───────────────────────────────────────── */

/**
 * 每种失败形态的文案键。对外暴露是为了让调用方（比如以后要区分展示的
 * toast / 内联提示）能拿到键本身，而不是只有一句翻译好的话。
 */
export const PLUGIN_STORE_ERROR_KEYS: Record<PluginStoreErrorKind, string> = {
  'bad-request': '插件商店无法接受这次请求，请刷新后重试',
  // 403 不再说「没有管理权限」：被挡下来的要么是 user Key、要么根本没有可写凭据，
  // 两种出路不同（换 Key / 去登录），所以正文按服务端原文再分一次（见 pluginStoreErrorText）。
  forbidden: '需要管理员会话或管理员 Key 才能安装或更新插件，请用管理员账号登录',
  'not-found': '插件不存在或已下架，请刷新列表',
  // 目录接口 404 与「某个插件 404」是两件事：前者是网关版本没有商店接口，
  // 把它说成「插件不存在或已下架」会让人去刷新列表，而刷新永远好不了。
  'catalog-missing': '当前网关版本还没有插件商店接口',
  // 超时不是「不可用」：把超时说成「连不上网关」会让人去改服务器地址，而实际
  // 该做的是重发（服务端这边已经把失败的远端候选记进负缓存，重发走本地 / 内置）。
  'catalog-timeout': '插件目录读取超时，远端长时间没有响应',
  conflict: '插件状态已变化，请刷新后重试',
  auth: '网关登录状态已失效，请重新登录',
  // 401 的第二种：能力令牌缺失。不能复用 auth 那句 —— 登录治不好，要重启本机网关。
  capability:
    '本机网关能力令牌缺失（通常是网关重启后未同步）：请在「设置 → 本机网关」停止后重新启动，或重启 App',
  network: '无法连接网关，请检查服务器地址',
  unknown: '插件操作失败，请稍后重试',
  // 这一族由 `describePluginStoreActionError` 按动作拼出「安装「X」失败：<原因>」，
  // 表里这条只是退路（与服务端没给原因时的 default 分支同值）。
  'action-failed': '插件操作失败，请稍后重试',
}

/**
 * 403 的原文是不是「Key 是 user 角色」那一种。
 *
 * 网关两种 403 的措辞（`plugin_store.rs::denied_message`）：
 *   · user 角色 ——「只读 API Key（role=user）不能写入插件商店…」
 *   · 没有可写凭据 ——「插件商店的写入需要面板管理员会话或本机壳会话…」
 * 旧版服务端把受限 Key 写成「受限 API Key」，一并认下来，免得对着旧网关掉到错的文案分支。
 */
function isUserKeyDenial(detail: string): boolean {
  return detail.includes('role=user') || detail.includes('只读') || detail.includes('受限')
}

/**
 * 文案键 → 已翻译文案。
 *
 * 这里每个 `t()` 都写字面量而不是 `t(PLUGIN_STORE_ERROR_KEYS[kind])`：i18n 扫描器
 * （`desktop-tauri/i18n/scan.mjs`）只认字面量首参，写成查表会让这几个键扫不到，
 * 在词典体检里变成孤儿键。表格里 forbidden 那一行与这里的默认分支必须同值。
 *
 * `detail` 只用来区分 403 的两种来源（Key 角色是 user / 根本没有可写凭据）：
 * 两条路给用户的动作不同（换一把 Key / 去登录），所以不能合并成一句「没有权限」。
 */
export function pluginStoreErrorText(kind: PluginStoreErrorKind, detail = ''): string {
  switch (kind) {
    case 'bad-request':
      return t('插件商店无法接受这次请求，请刷新后重试')
    case 'forbidden':
      // 服务端两种 403 的措辞见 `plugin_store.rs::denied_message`：
      //   · user 角色 ——「只读 API Key（role=user）不能写入插件商店…」
      //   · 没有可写凭据 ——「插件商店的写入需要面板管理员会话或本机壳会话…」
      // 前者换一把 admin Key 就能解决，后者只能去登录；合成一句用户没法动手。
      // 第三种来自管理面中间件（`http.rs` 的 `management_access_denied`）：带会话却
      // 仍被拒，说明是账号角色不够，**不是没登录** —— 这时再把人送去登录页，
      // 他登进来会落在同一个 403 上，看起来像「登录没用」。分开说。
      if (isUserKeyDenial(detail)) {
        return t('这把 Key 是只读角色（role=user），不能管理插件；请换一把管理员 Key，或用管理员账号登录')
      }
      if (hasPanelSession()) {
        return t('当前账号没有插件商店的管理权限')
      }
      return t('需要管理员会话或管理员 Key 才能安装或更新插件，请用管理员账号登录')
    case 'not-found':
      return t('插件不存在或已下架，请刷新列表')
    case 'catalog-missing':
      // 只出现在目录接口本身 404 时（网关没有 `GET /api/plugin-store/catalog`）。
      // 详情接口的 404 仍走上面那条 not-found。
      return t('当前网关版本还没有插件商店接口')
    case 'catalog-timeout':
      // 弱网下目录请求一直挂着会让人永远停在「正在读取插件目录…」（D8）；
      // 超时后说清是「远端没响应」，而不是「连不上网关」（那一族让人去改地址）。
      return t('插件目录读取超时，远端长时间没有响应')
    case 'conflict':
      return t('插件状态已变化，请刷新后重试')
    case 'auth':
      return t('网关登录状态已失效，请重新登录')
    case 'capability':
      // 401 的第二种，与 `auth` 只共享状态码：服务端返回的是
      // `{"error":{"type":"capability_required", ...}}`（`http.rs::capability_denied_response`），
      // 意思是 App 没带上宿主写进 `window.__A2A_CAPABILITY__` 的那枚令牌。
      // 重新登录不会让令牌出现，只有重启本机网关 / App 会 —— 文案必须指到那一步。
      return t(
        '本机网关能力令牌缺失（通常是网关重启后未同步）：请在「设置 → 本机网关」停止后重新启动，或重启 App',
      )
    case 'network':
      return t('无法连接网关，请检查服务器地址')
    case 'action-failed':
      // 正常路径下标题已由 `describePluginStoreActionError` 填好；这里只服务
      // 「拿到这一族但没拿到具体文案」的调用方（例如以后新增的动作忘了拼标题）。
      return t('插件操作失败，请稍后重试')
    default:
      return t('插件操作失败，请稍后重试')
  }
}

function kindOfStatus(status: number): PluginStoreErrorKind {
  switch (status) {
    case 400:
      return 'bad-request'
    case 401:
      return 'auth'
    case 403:
      return 'forbidden'
    case 404:
      return 'not-found'
    case 409:
      return 'conflict'
    default:
      return 'unknown'
  }
}

/**
 * 目录接口 404 的标记：`ApiError.type`。
 *
 * 为什么不用一个新的错误类：`plugin-store.ts` 的错误都靠 `instanceof ApiError`
 * 判状态码，多一个类只会让「哪些失败按状态码归族」多一处分支。`type` 字段本来
 * 就留给这种细分用途，`describePluginStoreError` 读它一次就够。
 */
const CATALOG_MISSING_TYPE = 'catalog-missing'

/**
 * 能力令牌缺失的标记 `error.type` = `CAPABILITY_REQUIRED_TYPE`，定义住在
 * `client.ts` —— 全局 401 拦截与这里要判同一件事，两处各写一个字面量迟早会漂。
 * 服务端出处：`http.rs::capability_denied_response`（状态 401）。
 */

/** 这条异常是不是「本机能力令牌」问题（而不是会话过期 / Key 无效）。 */
export function isCapabilityFailure(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  if (error.type === CAPABILITY_REQUIRED_TYPE) return true
  const message = (error.message || '').toLowerCase()
  return message.includes(CAPABILITY_REQUIRED_TYPE) || message.includes('capability') || message.includes('能力令牌')
}

/** 管理面中间件把「Key 只读 / 没有会话」报成 403 且带 type 的情形。 */
export const MANAGEMENT_ACCESS_DENIED_TYPE = 'management_access_denied'

/**
 * 异常 → 失败族：能力令牌 / 目录超时 / 目录 404 先按 type 判，其余按状态码。
 *
 * ── `network` 只认「请求没打到网关」 ──────────────────────────
 * `apiCall` 把 fetch 失败统一转成 **`ApiError` + `status: 0`**
 * （`client.ts::requestApi` 的 catch 分支）。而前端自己抛的裸 `Error`
 * （本地读文件失败、base64 编码失败、包超过上限……）根本没有状态码，按旧写法
 * 也会被当成 0 → `network`，于是「这个文件是空的」显示成
 * 「无法连接网关，请检查服务器地址」—— 用户会去翻服务器设置，方向全错。
 * 所以这里要求「是 `ApiError` 且状态码为 0」才算网络问题；其余裸 `Error`
 * 落到 `unknown`，由调用方（`describePluginFileError` 等）按语境说明。
 */
function kindOfError(error: unknown): PluginStoreErrorKind {
  if (isCapabilityFailure(error)) return 'capability'
  if (error instanceof ApiError && error.type === CATALOG_MISSING_TYPE) return 'catalog-missing'
  if (error instanceof ApiError && error.type === CATALOG_TIMEOUT_TYPE) return 'catalog-timeout'
  if (!(error instanceof ApiError)) return 'unknown'
  if (error.status === 0) return 'network'
  return kindOfStatus(error.status)
}

/**
 * 把任意异常收成一条可展示的失败。
 *
 * `AbortError` 不在这里翻译成「失败」——调用方要靠它的类型判断是主动取消，
 * 原样抛回去，避免把取消画成红字。
 */
export function describePluginStoreError(error: unknown): PluginStoreFailure {
  if (error instanceof DOMException && error.name === 'AbortError') throw error
  const status = error instanceof ApiError ? error.status : 0
  const kind = kindOfError(error)
  const detail = error instanceof Error ? error.message.trim() : String(error || '').trim()
  return {
    kind,
    messageKey: PLUGIN_STORE_ERROR_KEYS[kind],
    message: pluginStoreErrorText(kind, detail),
    detail,
    status,
    needsLogin: needsLoginFor(kind, status, error instanceof ApiError ? error.type : ''),
  }
}

/**
 * 「再登录一次」是不是这条失败的解药。
 *
 *   · 401 会话过期、403 没有可写凭据 —— 是（去登录能解决）；
 *   · 401 **能力令牌缺失** —— 不是。令牌由宿主进程写进页面，登录页拿不到它，
 *     只有重启本机网关 / App 会重新同步（见 `capability` 那一族）；
 *   · 403 且已经带着会话 —— 也不是。会话本身就是管理员身份，再登一次还是它，
 *     文案该说的是「当前账号没有权限」而不是「去登录」。
 */
function needsLoginFor(kind: PluginStoreErrorKind, status: number, type: string): boolean {
  if (kind === 'capability') return false
  if (type === MANAGEMENT_ACCESS_DENIED_TYPE && hasPanelSession()) return false
  if (kind === 'forbidden' && hasPanelSession()) return false
  return status === 401 || status === 403
}

/** 失败是否值得「重试」按钮：权限与登录问题重试没意义。 */
export function isRetriableFailure(failure: PluginStoreFailure | null): boolean {
  if (!failure) return false
  return (
    failure.kind === 'network' ||
    failure.kind === 'unknown' ||
    failure.kind === 'not-found' ||
    // 目录接口 404 多半是网关旧版本；重启/升级网关后重试有意义。
    failure.kind === 'catalog-missing' ||
    // 目录超时：服务端这一轮已把失败的远端候选记进 60 秒负缓存，重发一次通常
    // 直接拿到本地 / 内置条目 + 远端提示（D8）。
    failure.kind === 'catalog-timeout' ||
    // 能力令牌缺失：重启本机网关（或 App）后宿主会重新写入令牌，原地重试就有意义。
    failure.kind === 'capability'
  )
}

/* ─── 归一化 ───────────────────────────────────────────── */

type RawObject = Record<string, unknown>

function isObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** 布尔字段宽容处理：`true` / `"true"` / `1` / `"yes"` 都算真。 */
function flag(value: unknown): boolean {
  if (value === true) return true
  if (value === false || value === undefined || value === null) return false
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const lowered = value.trim().toLowerCase()
    return lowered === 'true' || lowered === '1' || lowered === 'yes'
  }
  return false
}

/**
 * 权限列表归一化。
 *
 * 后端可能给 `["读取账号列表", "发起网络请求"]`，也可能给
 * `[{ id, label, description }]`。两种都要能显示 —— 权限是安全相关的信息，
 * 因为形状对不上就整块不显示，等于把它藏起来。
 */
export function normalizePermissions(raw: unknown): PluginPermission[] {
  if (!Array.isArray(raw)) return []
  const out: PluginPermission[] = []
  const seen = new Set<string>()
  const push = (id: string, label: string, detail: string) => {
    const key = id || label
    if (!key || seen.has(key)) return
    seen.add(key)
    out.push({ id: key, label: label || key, detail })
  }
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const label = entry.trim()
      if (label) push(label, label, '')
      continue
    }
    if (!isObject(entry)) continue
    const id = text(entry.id) || text(entry.key) || text(entry.scope) || text(entry.name)
    const label = text(entry.label) || text(entry.title) || text(entry.name) || id
    const detail = text(entry.description) || text(entry.detail) || text(entry.note)
    if (id || label) push(id, label, detail)
  }
  return out
}

/** 目录条目归一化；没有 id 的记录直接丢弃（没法点、没法装）。 */
export function normalizeStoreItem(raw: unknown): PluginStoreItem | null {
  if (!isObject(raw)) return null
  const id = text(raw.id) || text(raw.pluginId) || text(raw.slug)
  if (!id) return null
  const installedVersion = text(raw.installedVersion) || null
  return {
    id,
    name: text(raw.name) || text(raw.label) || id,
    version: text(raw.version) || '',
    summary: text(raw.summary) || text(raw.description) || '',
    installed: flag(raw.installed) || Boolean(installedVersion),
    installedVersion,
    updateAvailable: flag(raw.updateAvailable),
    verified: flag(raw.verified),
    source: text(raw.source) || text(raw.registry) || '',
    permissions: normalizePermissions(raw.permissions),
    // 「读不出清单」与「没有权限」是两件事（D2）。旧版整体丢掉这个字段，于是
    // 服务端明确说的「没核对」被界面画成「未声明 Permission」—— 与安全默认值相反。
    permissionsUnverified: flag(raw.permissionsUnverified),
    // 没有回滚点就别让「回滚」亮着（D9）。旧网关不带这个字段时按「没有」处理。
    canRollback: flag(raw.canRollback),
  }
}

/** 详情归一化：优先用 `readme`，退到 `readmeMarkdown` / `documentation`。 */
export function normalizeStoreDetail(raw: unknown): PluginStoreDetail | null {
  const base = normalizeStoreItem(raw)
  if (!base) return null
  const obj = raw as RawObject
  return {
    ...base,
    readme: text(obj.readme) || text(obj.readmeMarkdown) || text(obj.documentation),
  }
}

/** 目录响应 → 条目数组。多包一层 `{data:{items}}` 也认。 */
export function normalizeCatalog(raw: unknown): PluginStoreItem[] {
  return normalizeCatalogSnapshot(raw).items
}

/**
 * 目录响应 → `{ items, remoteError, remoteUrl, remotePartial, localError }`。
 *
 * 内部的 `items` 解析与 [`normalizeCatalog`] 完全同一条路，区别只在于把远端源 /
 * 本地目录的状态一并带出来。除 `remotePartial` 外都是可选提示，缺失、类型不对
 * 都按空串 / `false` 处理：它们不是渲染必需品，缺了不该让整张列表判成非法。
 */
export function normalizeCatalogSnapshot(raw: unknown): PluginCatalogSnapshot {
  const container = isObject(raw) && !Array.isArray(raw.items) && isObject(raw.data) ? raw.data : raw
  const list = Array.isArray(container)
    ? container
    : isObject(container) && Array.isArray(container.items)
      ? container.items
      : []
  const out: PluginStoreItem[] = []
  for (const entry of list) {
    const item = normalizeStoreItem(entry)
    if (item) out.push(item)
  }
  const envelope = isObject(container) ? container : {}
  return {
    items: out,
    remoteError: text(envelope.remoteError),
    remoteUrl: text(envelope.remoteUrl),
    remotePartial: flag(envelope.remotePartial),
    localError: text(envelope.localError),
  }
}

function normalizeAction(raw: unknown, fallbackVersion: string | null): PluginStoreActionResult {
  if (!isObject(raw)) return { ok: true, installedVersion: fallbackVersion }
  return {
    ok: raw.ok === undefined ? true : flag(raw.ok),
    installedVersion: text(raw.installedVersion) || fallbackVersion,
  }
}

/**
 * `{ ok: false }` 配 HTTP 200 也是失败。
 *
 * 服务端把「拒绝」表达在 body 里时状态码还是 2xx，只看状态码会把失败画成成功，
 * 用户以为装上了、实际没装。统一在数据层抛出去，界面只处理异常这一条路。
 */
function ensureActionOk(result: PluginStoreActionResult): PluginStoreActionResult {
  if (!result.ok) throw new ApiError(t('插件操作失败，请稍后重试'), 500)
  return result
}

/* ─── 接口 ─────────────────────────────────────────────── */

const CATALOG_PATH = '/api/plugin-store/catalog'

/**
 * 目录请求的硬超时。
 *
 * ── 为什么必须有 ──────────────────────────────────────────────
 * 服务端自己给远端候选留了 2.5 秒 / 候选（两个候选最坏约 5 秒），正常情况远低于
 * 这个数。剩下的情形是「本机到网关这一跳挂住」：TCP 半开、弱网、网关卡在别处。
 * 没有这道闸时 `fetch` 会一直挂着，`loading` 永远为真，界面就停在「正在读取插件
 * 目录…」，连刷新按钮都是禁用的（D8）。
 *
 * 取值 9 秒：够覆盖「服务端两个候选各等满 2.5 秒再回落本地 / 内置」这条最慢的
 * 正常路径，又不至于让人对着转圈等到放弃。
 */
const CATALOG_TIMEOUT_MS = 9_000

/**
 * 目录超时的标记 `error.type`。
 *
 * 与 `CATALOG_MISSING_TYPE` 同一个用法：不为它加新异常类，只借 `ApiError.type`
 * 把「超时」从「连不上网关（status 0）」里分出来 —— 两者的出路不同（重发 vs 查地址）。
 */
const CATALOG_TIMEOUT_TYPE = 'catalog-timeout'

function itemPath(id: string, suffix = ''): string {
  return `/api/plugin-store/${encodeURIComponent(id)}${suffix}`
}

/** 读目录。空数组是合法结果（没有任何可用插件），不是错误。 */
export async function fetchPluginCatalog(signal?: AbortSignal): Promise<PluginStoreItem[]> {
  return (await fetchPluginCatalogSnapshot(signal)).items
}

/**
 * 读目录（含远端源状态）。
 *
 * 商店页用这一发：条目与「远端源是否可用」是两条信息，合成一条会把
 * 「远端挂了但本地还有目录」画成整页错误。
 *
 * 目录接口自己的 404 仍然按 `catalog-missing` 归族（网关版本没有这个接口），
 * 与「某个插件不存在」区分开 —— 这条历史行为保持不变。
 *
 * ── 超时（D8）────────────────────────────────────────────────
 * 内置一道 `timeoutMs` 硬超时：到点就 abort，抛 `catalog-timeout`（**不是**
 * `network`）。调用方（商店页）据此按「远端超时」处理：重发一次通常就能拿到
 * 服务端那一轮的本地 / 内置兜底；仍不行才把它画成可重试的错误。
 * 调用方传进来的 `signal` 仍然有效 —— 关页面 / 换来源时的取消照旧原样抛出
 * `AbortError`，不会被这里改写成「失败」。
 */
export async function fetchPluginCatalogSnapshot(
  signal?: AbortSignal,
  timeoutMs: number = CATALOG_TIMEOUT_MS,
): Promise<PluginCatalogSnapshot> {
  let timedOut = false
  const controller = new AbortController()
  const forwardAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', forwardAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const payload = await apiCall<unknown>(CATALOG_PATH, { signal: controller.signal })
    return normalizeCatalogSnapshot(payload)
  } catch (error) {
    // 调用方主动取消：原样抛回，界面按 `AbortError` 静默处理（不是失败）。
    if (signal?.aborted) throw error
    if (timedOut) {
      throw new ApiError(t('插件目录读取超时，远端长时间没有响应'), 0, CATALOG_TIMEOUT_TYPE)
    }
    // 目录接口自己的 404 = 网关没有这个接口（旧版本），**不是**「某个插件下架」。
    // 打上 type 标记让它归到 catalog-missing，否则界面会显示「插件不存在或已下架，
    // 请刷新列表」—— 而刷新永远好不了，用户会一直刷。
    // 详情接口的 404 不走这里，仍是 not-found。
    if (error instanceof ApiError && error.status === 404) {
      throw new ApiError(error.message, 404, CATALOG_MISSING_TYPE)
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', forwardAbort)
  }
}

/** 读详情。README 与权限只在这里有。 */
export async function fetchPluginDetail(
  id: string,
  signal?: AbortSignal,
): Promise<PluginStoreDetail> {
  const payload = await apiCall<unknown>(itemPath(id), { signal })
  const detail = normalizeStoreDetail(payload)
  if (!detail) {
    throw new ApiError(t('插件详情格式无法识别'), 500)
  }
  return detail
}

/** 安装。`version` 留空表示装目录里的当前版本。 */
export async function installPlugin(
  id: string,
  version?: string,
): Promise<PluginStoreActionResult> {
  const body = version && version.trim() ? { version: version.trim() } : {}
  const payload = await apiCall<unknown>(itemPath(id, '/install'), { method: 'POST', body })
  return ensureActionOk(
    normalizeAction(payload, version && version.trim() ? version.trim() : null),
  )
}

/** 更新到目录里的最新版本。 */
export async function updatePlugin(id: string): Promise<PluginStoreActionResult> {
  const payload = await apiCall<unknown>(itemPath(id, '/update'), { method: 'POST', body: {} })
  return ensureActionOk(normalizeAction(payload, null))
}

/** 回滚到上一版本。 */
export async function rollbackPlugin(id: string): Promise<PluginStoreActionResult> {
  const payload = await apiCall<unknown>(itemPath(id, '/rollback'), { method: 'POST', body: {} })
  return ensureActionOk(normalizeAction(payload, null))
}

/** 卸载。`{ ok: false }` 同样按失败抛出，理由见 `ensureActionOk`。 */
export async function uninstallPlugin(id: string): Promise<{ ok: boolean }> {
  const payload = await apiCall<unknown>(itemPath(id), { method: 'DELETE' })
  const ok = isObject(payload) && payload.ok !== undefined ? flag(payload.ok) : true
  if (!ok) throw new ApiError(t('插件操作失败，请稍后重试'), 500)
  return { ok }
}
