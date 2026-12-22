import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties } from 'react'
import { t } from '../core/i18n'
import {
  countProviderSources,
  filterProviderPlugins,
  providerSourceOf,
  type ProviderSourceFilter,
} from '../core/provider-plugin-filter'
import {
  countSearchMatchesEverywhere,
  normalizeProviderSearchQuery,
  searchProviderPlugins,
} from '../core/provider-plugin-search'
import {
  describeProviderActionError,
  describeProviderInstallFailureText,
  fetchProviderCatalogSnapshotWithMissing,
  installProviderPlugin,
  installScriptPlugin,
  isInstallable,
  isLatestReleaseInstall,
  isScriptPlugin,
  needsScriptTrustConfirm,
  providerMutationBlocked,
  refreshProviderCatalog,
  reloadProviderPlugin,
  reloadScriptPlugin,
  setProviderPluginEnabled,
  setProviderEnabled,
  setScriptProviderEnabled,
  setScriptPluginEnabled,
  uninstallProviderPlugin,
  uninstallScriptPlugin,
  updateProviderPlugin,
  waitForProviderOperation,
  waitForScriptOperation,
  type ProviderCatalogSnapshot,
  type ProviderAction,
  type ProviderOperationWait,
  type ProviderPlugin,
  type ScriptOperationWait,
} from '../core/provider-plugins'
import { startupFailures, type StartupFailure } from '../core/plugins-diagnostics'
import { useConfirm } from '../ui/confirm-dialog'
import { formatDateTime } from '../core/format'
import {
  describeFileInstallResult,
  describePluginFileError,
  installPluginFromFile,
  type PluginFileFailure,
  type PluginFileStage,
} from '../core/plugins-file-install'
import { describePluginStoreError, type PluginStoreFailure } from '../core/plugin-store'
import { isEmbeddedScriptEngine, type ScriptRuntimeState } from '../core/plugins-bun-model'
import { installFeedback, scriptInstallNotice } from '../core/plugin-install-feedback'
import {
  classifyPluginRuntime,
  RUNTIME_COMPATIBILITY_NOTE,
  type StoreEnvironment,
} from '../core/store-environment'
import { store } from '../core/store'
import { CommonSwitch, EmptyBlock, ListGroup, ListItem, SearchField, SegmentedControl, TonalChip } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { showsClineHeaders, showsZcodeCaptchaPool } from '../core/plugins-pack-admin-model'
import {
  ClineHeadersSection,
  PluginPackTasksSection,
  ZCodeCaptchaPoolSection,
} from './PluginPackAdminSections'
import { PluginsSourcesSheet } from './PluginsSourcesSheet'
import { PluginsMissingSheet } from './PluginsMissingSheet'
import { mergeMissingPluginsPayload } from '../core/plugins-missing'
import {
  missingAccountsTotal,
  missingPluginItems,
  pluginBatchItems,
} from '../core/plugins-missing-model'

/**
 * 插件商店 → **提供商插件**栏（手机端）。
 *
 * ── 这是桌面「插件页 → 提供商插件」的手机版 ──────────────────────
 * 桌面那一栏（`ui-islands/src/islands/plugins-gallery-pane.tsx`）能看官方 / 社区 /
 * 自定义源目录，并安装 / 更新 / 启停 / 卸载。手机端此前只有定时任务插件商店，
 * 提供商插件一个入口都没有 —— 这个组件把它补上，数据层在
 * `core/provider-plugins.ts`（字段口径与桌面 `StorePlugin` / `PackSummary` 对齐）。
 *
 * ── 为什么列表与详情共用一个组件 ────────────────────────────────
 * 详情不发第二发请求：目录条目已经带齐发布说明、权限、来源、版本，已装状态在合并
 * 时就从 `packs` 补进了同一条记录。桌面端详情要另拉一次是因为它有 README 文件与
 * 逐提供商文档；提供商插件在手机上的详情只需要上面这些字段，多打一发只会让
 * 「点进去」有一瞬间空白。
 *
 * ── 动作的状态机 ────────────────────────────────────────────────
 * 同一时刻只允许一个动作（`busy` 只有一个）—— 四个接口改的是同一份磁盘状态，
 * 并发只会把服务端推到 409。安装 / 更新是后台任务：POST 立刻返回，真正的下载与
 * 激活在后面跑，所以这里等 `waitForProviderOperation` 结束后再重拉目录，
 * 而不是点完就把按钮点亮（那会让用户以为秒装好了）。
 *
 * ── 不可写时 ────────────────────────────────────────────────────
 * `role=user` 的 Key 能读目录（网关已对 `/api/plugins*` 的 GET 放行），但四个写
 * 动作仍要管理员会话或 `role=admin` 的 Key。判定与提示条由外层
 * `PluginStoreView` 统一给（与定时任务插件商店同一套「去登录 / 立即创建」引导），
 * 这里只负责把按钮画成「点了会去登录」的样子。
 *
 * ── 本轮补的两个入口（桌面有、手机原来没有）──────────────────────
 *   · **插件源**：列表顶部那一行打开 `PluginsSourcesSheet`（自定义源的增删改刷，
 *     服务端 `/api/plugins/sources`）。只读身份照样能看源，写按钮沿用上面的锁定口径。
 *   · **从文件安装**：系统文件选择器（`<input type="file" accept=".zip,.js">`，
 *     iOS WKWebView 与 Android WebView 都支持，不引入新的原生插件）→ 读成 base64
 *     走 `POST /api/plugins/install?background=true` → 与网络安装同一套进度轮询
 *     （`/api/plugins/progress`）→ 重拉目录。zip 里到底是 wasm 提供商包、定时任务
 *     包还是采集包，**由服务端判**（依次试三种解析器），前端不猜。
 */

/** 外层给出的写按钮属性（锁定态点一下是去登录，不是执行动作）。 */
export type ProviderWriteProps = {
  onClick: () => void
  'aria-disabled'?: true
  style?: CSSProperties
}

/** 文件安装阶段 → 「正在…」文案（失败时同一套措辞说明停在哪一步）。 */
function fileStageLabel(stage: PluginFileStage): string {
  switch (stage) {
    case 'read':
      return t('正在读取文件…')
    case 'encode':
      return t('正在准备上传…')
    case 'upload':
      return t('正在上传插件包…')
    case 'verify':
      return t('正在校验插件包…')
    default:
      return t('正在激活插件…')
  }
}

type BusyState = { id: string; kind: ProviderAction } | null

/**
 * 空列表的自动重试间隔。
 *
 * 网关刚起来时后台那一轮目录刷新往往还没跑完（宿主要握手、CDN 要回包），
 * 首次进来空着并不等于「真的没有插件」。8 秒后再读一次缓存，正好盖住这段
 * 冷启动窗口：既不让用户一直对着空屏，也不至于把网关当轮询打。
 */
const EMPTY_RETRY_DELAY_MS = 8_000

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/**
 * 安装 / 更新没等到 `done` 时的统一说法。
 *
 * 轮询超时、整段时间没看到任务、进度读不到，都**不等于**「装好了」—— 上一版
 * 一律弹「已安装 / 已更新」，用户回到列表才发现版本没变。这里只报「仍在装」，
 * 目录由 `runAction` 末尾的 `load(undefined, true)` 再拉一次（静默重拉，不闪
 * 整屏 loading）。任务结束时服务端已经给出原因（`failed`）就照抄它，不再套一层
 * 「安装失败」。
 */
function reportSettledOperation(settled: ProviderOperationWait): void {
  if (settled.state === 'failed' && settled.operation?.error) {
    // 服务端原文照抄，但「镜像通道也挂了」要换成能指导下一步的说法
    // （`describeProviderInstallFailureText` 里那句「可在桌面端配置插件镜像」）。
    store.toast(describeProviderInstallFailureText(settled.operation.error), 'danger')
    return
  }
  store.toast(t('后台仍在安装，稍后刷新列表'), 'info')
}

/**
 * 脚本插件（Magpie）安装 / 更新的结局上报。
 *
 * 脚本任务失败原因在 scripts.operation.error。由调用方按当前页选择红块或 toast。
 */
function reportScriptSettled(
  settled: ScriptOperationWait | null,
  kind: ProviderAction,
  item: ProviderPlugin,
  onFailure: (failure: PluginStoreFailure) => void,
): void {
  if (settled?.state === 'failed') {
    const error = settled.operation?.error || ''
    const label = item.name || item.id
    const reason = error || t('未知错误')
    const message = t(
      kind === 'update' ? '更新「{name}」失败：{reason}' : '安装「{name}」失败：{reason}',
      { name: label, reason },
    )
    onFailure({
      kind: 'action-failed',
      messageKey: kind === 'update' ? '更新「{name}」失败：{reason}' : '安装「{name}」失败：{reason}',
      message,
      detail: error,
      status: 0,
      needsLogin: false,
    })
    return
  }
  store.toast(t('后台仍在安装，稍后刷新列表'), 'info')
}

function busyLabel(kind: ProviderAction): string {
  switch (kind) {
    case 'install':
      return t('安装中…')
    case 'update':
      return t('更新中…')
    case 'uninstall':
      return t('卸载中…')
    default:
      return t('启停中…')
  }
}

/** 来源角标文案：官方 / 社区 / Magpie（按档位）/ 自定义源名 / 本地 / GitHub。 */
function sourceLabel(item: ProviderPlugin): string {
  // 服务端 `catalog` 可能把启用自定义源的条目并进官方目录（见 providerSourceOf），
  // 那些条目 source 落成 'official' 但自带 sourceKind / sourceId，按源名显示。
  const bucketSource = providerSourceOf(item)
  if (bucketSource !== item.source) return item.sourceName || t('自定义')
  switch (item.source) {
    case 'official':
      return t('官方')
    case 'community_wasm':
      return t('社区')
    case 'magpie':
      // 桌面「Magpie 插件」栏同款三档文案（`scriptSourceLabel`）。
      if (item.publisher === 'official') return t('Magpie 官方')
      if (item.publisher === 'recommended') return t('Magpie 推荐')
      return t('Magpie 社区')
    case 'custom_source':
      // 自定义源有名字就显示源名（用户自己配的，比「自定义」有用），否则退回通用词。
      return item.sourceName || t('自定义')
    case 'github_repo':
      return t('GitHub 仓库')
    default:
      return t('本地安装')
  }
}

/** 分类：`agent` / `web`（服务端已在列表里过滤掉定时任务与采集插件）。 */
function categoryLabel(category: string): string {
  if (category === 'agent') return 'Agent'
  if (category === 'web') return 'Web'
  return ''
}

/**
 * 分段筛选的**本次打开期间**记忆。
 *
 * 组件自己的 `useState` 能扛住「点进详情 → 返回」（详情是同一个组件的另一条渲染
 * 分支，状态本来就活着），但扛不住「切到别的页签再切回来」—— 那时外层会重新挂载，
 * 状态回到默认值，用户刚选的「社区」白选了。模块级变量活到这一轮页面会话结束，
 * 正好是「本次打开期间」；不用 localStorage，因为下次打开本来就该从「全部」开始。
 */
let rememberedSourceFilter: ProviderSourceFilter = 'all'

/**
 * 某个分段空结果时的空态文案。
 *
 * 三层空态是**三件事**：目录一条都没有（总空态，说明还没拉到）、这一层目录里没有
 * 条目（社区源为空）、筛选结果为空（别的来源有，只是这个桶没有）。复用总空态会让
 * 人以为「插件全没了」，所以每格各写一句。
 */
function filterEmptyCopy(filter: ProviderSourceFilter): { title: string; description: string } {
  switch (filter) {
    case 'installed':
      return {
        title: t('还没有已安装的插件'),
        description: t('在全部 / 官方 / 社区 / Magpie / 自定义 里找到插件并安装后，会出现在这里'),
      }
    case 'official':
      return {
        title: t('官方源里还没有插件'),
        description: t('官方目录当前没有可安装的提供商插件，刷新一次目录再看看'),
      }
    case 'community':
      return {
        title: t('社区源里还没有插件'),
        description: t('社区目录里还没有提供商插件，可以在桌面端提交作品后再刷新'),
      }
    case 'magpie':
      return {
        title: t('Magpie 目录里还没有插件'),
        description: t('Magpie 推荐目录还没有可安装的脚本插件，刷新一次目录再看看'),
      }
    case 'custom':
      return {
        title: t('自定义源里还没有插件'),
        description: t('还没有添加自定义插件源，或已有源里没有提供商插件'),
      }
    default:
      return { title: t('提供商插件目录还是空的'), description: '' }
  }
}

export function ProviderPluginsSection({
  reloadToken,
  resetToken,
  writeProps,
  locked,
  onGoLogin,
  onDetailName,
  environment,
}: {
  /** 外层刷新按钮的计数器：变一次就重拉一次目录。 */
  reloadToken: number
  /**
   * 外层返回键的计数器：变一次就把选中项清掉、退回列表。
   *
   * 详情页的返回键画在 `CommonScaffold` 上（外层），而选中项在组件内部 ——
   * 用这个计数器把「外层按了返回」传进来，比把选中状态提到外层再传回更省事，
   * 也不会让两个组件各存一份 id。
   */
  resetToken: number
  /** 写按钮属性（可写 → 执行；锁定 → 去登录；探测中 → 不动作）。 */
  writeProps: (action: () => void) => ProviderWriteProps
  /**
   * 外层判定的「不可写」。这里不自己判一遍（两处判据会漂），只用它把
   * 「插件源」这一层的开关 / 全部刷新也按同一口径挡在写权限后面。
   */
  locked: boolean
  /** 动作失败且需要重新登录时的出口（与商店页其它位置同一个入口）。 */
  onGoLogin: () => void
  /** 选中条目的名字（外层用来画标题 / 返回键）。 */
  onDetailName: (name: string | null) => void
  /** 由商城入口读取的当前网关运行环境；未知时不猜测手机平台。 */
  environment?: StoreEnvironment
}) {
  const [items, setItems] = useState<ProviderPlugin[]>([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<PluginStoreFailure | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const currentDetail = useRef(selectedId)
  currentDetail.current = selectedId
  /**
   * 来源筛选：全部 / 官方 / 社区 / Magpie / 自定义（默认「全部」）。
   *
   * 只筛**目录这一层已经给出的** `source` —— 它是 `mergeProviderPlugins` 合并时按
   * 「这一条从哪层目录读出来 / 安装记录写的是哪儿」定的，服务端不需要再答一遍。
   */
  const [sourceFilter, setSourceFilter] = useState<ProviderSourceFilter>(rememberedSourceFilter)
  const changeSourceFilter = useCallback((next: ProviderSourceFilter) => {
    rememberedSourceFilter = next
    setSourceFilter(next)
  }, [])
  /**
   * 搜索词（手机端此前漏了搜索框，桌面端有 —— `plugins-toolbar.tsx` 的
   * `SearchInput` + `plugins-rows.ts` 的 `searchText`）。
   *
   * 与来源分段做 AND：先按当前分段过、再按搜索词过（桌面 `filterAndSortRows`
   * 同序）。不跨页签记忆：切到别处再回来回到空搜索，和桌面刷新页面一致。
   */
  const [searchQuery, setSearchQuery] = useState('')
  const [busy, setBusy] = useState<BusyState>(null)
  const [actionError, setActionError] = useState<PluginStoreFailure | null>(null)
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null)
  /** 自定义源管理层（整屏覆盖）开没开。 */
  const [sourcesOpen, setSourcesOpen] = useState(false)
  /** 文件安装当前停在哪一步；`null` 表示没在装。 */
  const [fileStage, setFileStage] = useState<PluginFileStage | null>(null)
  const [fileError, setFileError] = useState<PluginFileFailure | null>(null)
  /** 缺失插件补全：来自 installed+store 合并 payload（含 hiddenAccounts / identities）。 */
  const [missingPayload, setMissingPayload] = useState<Record<string, any> | null>(null)
  const [missingOpen, setMissingOpen] = useState(false)
  /** 批量更新（全部更新）在不在跑。 */
  const [bulkBusy, setBulkBusy] = useState(false)
  /** 目录「立即刷新」在不在跑（服务端出网那一发，与列表 loading 分开）。 */
  const [refreshing, setRefreshing] = useState(false)
  /**
   * 目录上次成功刷新的时间（毫秒），来自 `scope=store` 的 `catalog.checkedAt`。
   *
   * 空列表上必须能回答「是没拉到，还是真没有」：显示这个时间，用户才好判断
   * 是等一等还是点「立即刷新」。0 表示从来没成功刷过。
   */
  const [catalogCheckedAt, setCatalogCheckedAt] = useState(0)
  /** Magpie 脚本目录的上次失败原因（空串 = 没失败 / 还没拉过）。空态用它区分「拉取失败」。 */
  const [magpieError, setMagpieError] = useState('')
  /**
   * 脚本插件运行环境（`scope=installed` 的 `scripts.runtime`）。
   * iOS 本机内嵌网关：`engine === 'qjs'`，脚本宿主由 App 内置的 QuickJS 执行，不需要 Bun，
   * 也没有 Bun 可执行文件可下载。界面据此给已装脚本插件一句说明；其它平台为 null / 'bun'。
   */
  const [scriptRuntime, setScriptRuntime] = useState<ScriptRuntimeState | null>(null)
  /** iOS 内置脚本引擎模式：Magpie 条目照常可装，只是说明「跑在 App 内嵌引擎上」。 */
  const embeddedScriptEngine = isEmbeddedScriptEngine(scriptRuntime)
  /** 插件启动快照（来自 `scope=installed` 的 `startup` 字段），用于「启动异常」分区。 */
  const [startupSnapshot, setStartupSnapshot] = useState<ProviderCatalogSnapshot['startup']>(null)
  /** 正在重试的启动失败插件 id。 */
  const [startupBusy, setStartupBusy] = useState<string | null>(null)
  /** 脚本信任二次确认弹层（第三方 Magpie 脚本安装 / 更新前）。 */
  const { confirm, dialog: confirmDialog } = useConfirm()
  const confirmingRef = useRef(false)
  /** 空列表的 8 秒自动重试跑过没有（只自动重试一次，别变成轮询）。 */
  const [emptyRetryDone, setEmptyRetryDone] = useState(false)
  /** 8 秒等待窗口内：界面显示「正在从官方目录拉取…」。 */
  const [emptyRetryPending, setEmptyRetryPending] = useState(false)
  /** Magpie 推荐目录后台自动重试（首进商城为空 / 服务端目录刷新在途时轮询）。 */
  const [magpieAutoPending, setMagpieAutoPending] = useState(false)
  const [magpiePollTick, setMagpiePollTick] = useState(0)
  const magpieAutoTriesRef = useRef(0)
  /**
   * 自动重试后仍然空着，是否已经自动帮用户点过一次「立即刷新」。
   *
   * 只自动点一次：写身份不具备时（只读 Key）这一发必然 403，反复重试只会刷一片
   * 红条；具备时这一发通常就够了。之后交给用户手动点。
   */
  const autoRefreshTriedRef = useRef(false)
  /**
   * 文件选择器是隐藏的原生 input（不是 Capacitor 插件）：iOS WKWebView 与
   * Android WebView 都原生支持 `<input type="file">`，点一下弹系统选择器。
   * 加原生插件会把「打个前端包」变成「重新签一次 App」，不值得。
   */
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  /**
   * 当前在途的写动作 / 文件安装的取消句柄。
   *
   * 组件被卸载（父层换页签、商店被关掉）时，请求不该继续挂在网上：它改的是网关
   * 那份磁盘状态，界面已经没了 → 失败没人看见，成功也没人刷新。更要紧的是
   * 「卸载 → 重新挂载」会渲染出一个 `busy = null` 的新实例，用户能立刻再点一次
   * 同一个安装，而第一发还在跑 —— 服务端只会回 409。所以卸载时统一 abort。
   */
  const actionControllerRef = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      actionControllerRef.current?.abort()
      actionControllerRef.current = null
    },
    [],
  )

  const selected = useMemo(
    () => (selectedId ? items.find(item => item.id === selectedId) ?? null : null),
    [items, selectedId],
  )

  /** 分段条数（官方 / 社区 / 自定义 + 全部）。搜索不改变分段条数 —— 筛选条始终是全量口径。 */
  const sourceCounts = useMemo(() => countProviderSources(items), [items])
  /** 归一化后的搜索词（去空白 + 小写）；空串表示没在搜。 */
  const normalizedQuery = useMemo(() => normalizeProviderSearchQuery(searchQuery), [searchQuery])
  /**
   * 当前分段 + 搜索词要画的条目。详情不受影响：详情按 id 在**全量** `items` 里找。
   * 搜索覆盖全量 `items`（官方目录 / 社区 wasm / Magpie 推荐 / 自定义源），
   * 「全部」分段下即跨全部数据源。
   */
  const visibleItems = useMemo(() => {
    const matched = searchProviderPlugins(items, sourceFilter, searchQuery)
    if (sourceFilter !== 'installed') return matched
    return [...matched].sort((left, right) => {
      const lu = left.updateAvailable ? 0 : 1
      const ru = right.updateAvailable ? 0 : 1
      if (lu !== ru) return lu - ru
      const le = left.enabled ? 0 : 1
      const re = right.enabled ? 0 : 1
      if (le !== re) return le - re
      return left.name.localeCompare(right.name)
    })
  }, [items, sourceFilter, searchQuery])
  const missingSummary = useMemo(() => {
    if (!missingPayload) return { count: 0, accounts: 0 }
    const missing = missingPluginItems(missingPayload, pluginBatchItems(missingPayload, t), t)
    return {
      count: missing.required.length + missing.bindable.length + missing.unresolved.length,
      accounts: missingAccountsTotal(missing),
    }
  }, [missingPayload])
  const updatableItems = useMemo(
    () => items.filter(item => item.installed && item.updateAvailable),
    [items],
  )
  /** 当前分段内 0 命中、但其它分段有匹配时，空态给「查看全部」出口。 */
  const searchMatchesEverywhere = useMemo(
    () => (normalizedQuery ? countSearchMatchesEverywhere(items, searchQuery) : 0),
    [items, normalizedQuery, searchQuery],
  )

  /** 目录加载。`silent` 用于动作完成后的重拉：不把整屏切回 loading。 */
  const load = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) setLoading(true)
    setListError(null)
    try {
      // 同一次请求同时取回目录快照与原始 store / installed 响应，缺失插件摘要直接
      // 从同一份数据合并，不再重复打两份目录接口，也统一挂在同一个 signal 上。
      const { snapshot, store: storeRaw, installed: installedRaw } =
        await fetchProviderCatalogSnapshotWithMissing(signal)
      if (signal?.aborted) return
      setItems(snapshot.plugins)
      setCatalogCheckedAt(snapshot.lastCheckedAt)
      setMagpieError(snapshot.scriptCatalogError)
      setScriptRuntime(snapshot.scriptRuntime)
      setStartupSnapshot(snapshot.startup)
      setMissingPayload(mergeMissingPluginsPayload(installedRaw, storeRaw))
      setMagpiePollTick(t => t + 1)
    } catch (error) {
      if (isAbort(error)) return
      // 目录级失败不带动作前缀：这里本来就没有「安装哪个插件」这回事，
      // 用 `describePluginStoreError` 保留鉴权 / 网络 / 版本几族的分辨度。
      setListError(describePluginStoreError(error))
    } finally {
      if (!signal?.aborted && !silent) setLoading(false)
    }
  }, [])

  /**
   * 立刻让网关把三路目录拉一轮，然后重拉列表。
   *
   * 写身份由服务端判（管理员会话 / `role=admin` 的 Key）：403 的文案已经说清了
   * 「用管理员账号登录」，这里照抄，不自己再编一句。
   */
  const refreshCatalog = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      const result = await refreshProviderCatalog()
      store.toast(
        t('目录已刷新：官方 {official} 个 / 社区 {community} 个', {
          official: result.official,
          community: result.community,
        }),
        result.errors.length > 0 ? 'info' : 'success',
      )
      if (result.errors.length > 0) {
        store.toast(t('刷新目录失败：{reason}', { reason: result.errors[0] }), 'danger')
      }
      if (result.magpie) {
        if (result.magpie.error) {
          store.toast(t('Magpie 目录刷新失败：{reason}', { reason: result.magpie.error }), 'danger')
        } else {
          store.toast(t('Magpie 目录已刷新'), 'success')
        }
      } else {
        // 那条接口整体失败（旧网关没有它 / 网络断了）：不打断主流程，但要让用户知道
        // Magpie 桶这次没刷，空态的「拉取失败，点重试」才有出处。
        store.toast(t('Magpie 目录刷新失败，可稍后重试'), 'info')
      }
    } catch (error) {
      if (isAbort(error)) return
      store.toast(describePluginStoreError(error).message, 'danger')
    } finally {
      setRefreshing(false)
      await load(undefined, true)
    }
  }, [load, refreshing])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load, reloadToken])

  /**
   * Magpie 推荐目录自动刷新：首次进入商城时网关可能还在后台拉目录（或启动时网络未就绪
   * 首拉失败），`scope=store` 先返回空 recommendations。这里在 Magpie 条数为 0 时每隔
   * 1.2s→2.5s 静默重拉（GET 会触发服务端 ensure_loaded 的空缓存快速重试），最多 12 次，
   * 目录到达后自动出现，不需要用户手点「重试」。
   */
  useEffect(() => {
    if (loading || listError || items.length === 0) { setMagpieAutoPending(false); return }
    if (sourceCounts.magpie > 0) {
      magpieAutoTriesRef.current = 0
      setMagpieAutoPending(false)
      return
    }
    if (magpieAutoTriesRef.current >= 12) { setMagpieAutoPending(false); return }
    setMagpieAutoPending(true)
    const delay = magpieAutoTriesRef.current === 0 ? 1200 : 2500
    const timer = setTimeout(() => {
      magpieAutoTriesRef.current += 1
      void load(undefined, true)
    }, delay)
    return () => clearTimeout(timer)
  }, [loading, listError, items.length, sourceCounts.magpie, magpiePollTick, reloadToken, load])

  /** 外层刷新重新计时。 */
  useEffect(() => { magpieAutoTriesRef.current = 0 }, [reloadToken])

  /**
   * 首次进来就是空的：8 秒后自动再读一次缓存。
   *
   * 目录由网关后台排期拉取（`catalog::spawn` / `third_party::catalog::spawn`），
   * 手机端连上来的那一刻那一轮很可能还在跑 —— 第一次读到的空列表不代表没有
   * 插件。这一条只重试一次，期间界面上写「正在从官方目录拉取…」，让用户知道
   * 该等，而不是以为插件商店坏了。
   */
  useEffect(() => {
    if (loading || listError || items.length > 0 || emptyRetryDone) return
    setEmptyRetryPending(true)
    const timer = setTimeout(() => {
      setEmptyRetryPending(false)
      setEmptyRetryDone(true)
      void load(undefined, true)
    }, EMPTY_RETRY_DELAY_MS)
    return () => {
      clearTimeout(timer)
      setEmptyRetryPending(false)
    }
  }, [emptyRetryDone, items.length, listError, loading, load])

  /**
   * 自动重试之后仍然是空的，而且当前身份**可写**：替用户点一次「立即刷新」。
   *
   * 只点一次。不可写时（只读 Key）这一发必然 403，重试只会刷一片红条 —— 那种
   * 情况交给空态里的「去登录」，由用户自己决定要不要换身份。
   */
  useEffect(() => {
    if (loading || listError || items.length > 0) return
    if (!emptyRetryDone || locked || autoRefreshTriedRef.current) return
    autoRefreshTriedRef.current = true
    void refreshCatalog()
  }, [emptyRetryDone, items.length, listError, loading, locked, refreshCatalog])

  /** 外层刷新按钮（`reloadToken`）重新给一次自动重试的机会。 */
  useEffect(() => {
    autoRefreshTriedRef.current = false
    setEmptyRetryDone(false)
  }, [reloadToken])

  /** 外层按了返回：清掉选中项，退回列表。 */
  useEffect(() => {
    setSelectedId(null)
    setConfirmUninstall(null)
    setActionError(null)
  }, [resetToken])

  /** 标题跟着选中项走；关掉详情时把标题还给外层。 */
  useEffect(() => {
    onDetailName(selected ? selected.name : null)
  }, [selected, onDetailName])

  /** 选中的插件被卸载后，详情自动退回列表。 */
  useEffect(() => {
    if (!selectedId) return
    if (loading) return
    if (items.some(item => item.id === selectedId)) return
    setSelectedId(null)
  }, [items, loading, selectedId])

  /**
   * 退回列表时清掉「确认卸载」的二次确认。
   *
   * 它是挂在某一条上的状态：不跟着 `selectedId` 走，下次点进同一个插件会直接
   * 看到红色「确认卸载」，一次误触就留在那里。外层返回键（`resetToken`）那条
   * 分支本来就清了，这里补的是「选中项自己变空」的路径（卸载成功、条目消失）。
   */
  useEffect(() => {
    if (!selectedId) setConfirmUninstall(null)
  }, [selectedId])

  /**
   * 第三方 Magpie 脚本的信任二次确认（对齐桌面 `ScriptTrustConfirmDialog` 文案）。
   *
   * 只对非 official / recommended 档位的脚本弹；官方 / 推荐档位直接放行。
   * 返回 true 表示用户确认继续，false 表示取消（或被另一次确认挡住）。
   */
  const confirmScriptTrust = async (
    item: ProviderPlugin,
    action: 'install' | 'update',
  ): Promise<boolean> => {
    if (!needsScriptTrustConfirm(item)) return true
    if (confirmingRef.current) return false
    confirmingRef.current = true
    try {
      const lines = [
        t('脚本不是安全沙箱，可以访问网关所在电脑的文件和网络。不要安装来历不明的插件。'),
        item.origins.length > 0
          ? t('该脚本声明可访问的联网域名：{origins}', { origins: item.origins.join('、') })
          : t('该脚本未声明联网域名白名单，运行时可能访问网关所在电脑的本地数据与网络。'),
        t('Magpie 官方和社区插件均通过兼容方式接入 Agent2API，不保证 100% 可用。'),
        t('我信任本次所选脚本插件的来源，并允许它们在网关电脑上运行。'),
      ]
      return await confirm({
        title: action === 'update' ? t('确认更新脚本插件') : t('确认安装脚本插件'),
        message: `${item.name}\n\n${lines.join('\n\n')}`,
        confirmLabel: action === 'update' ? t('继续更新') : t('继续安装'),
        cancelLabel: t('取消'),
        danger: true,
      })
    } finally {
      confirmingRef.current = false
    }
  }

  const runAction = async (kind: ProviderAction, item: ProviderPlugin): Promise<void> => {
    if (providerMutationBlocked(busy, bulkBusy)) return
    // A2A-MOBILE-STORE-FIX: 同步拒绝和后台任务失败共用出口，离开详情后不污染其他插件。
    const showFailure = (raw: PluginStoreFailure) => {
      const failure = installFeedback(raw, kind, item.name || item.id, t)
      if (currentDetail.current === item.id) setActionError(failure)
      else store.toast(failure.message, 'danger')
    }
    if ((kind === 'install' || kind === 'update') && isScriptPlugin(item)) {
      const trusted = await confirmScriptTrust(item, kind)
      if (!trusted || providerMutationBlocked(busy, bulkBusy)) return
    }
    setBusy({ id: item.id, kind })
    setActionError(null)
    const controller = new AbortController()
    actionControllerRef.current = controller
    try {
      // Magpie 脚本插件的安装 / 更新 / 启停 / 卸载走 `/api/plugins/scripts/*`：
      // 服务端同步校验并在后台安装，响应即算提交成功；进度由桌面 SSE / 重拉目录
      // 观察，手机端不轮询 wasm 那条 `/api/plugins/progress`（那是另一套任务表）。
      if (kind === 'install' && isScriptPlugin(item)) {
        const operation = await installScriptPlugin(item, controller.signal)
        const settled = operation
          ? await waitForScriptOperation(operation, controller.signal)
          : null
        if (settled?.state === 'done') {
          store.toast(t('已安装 {name}', { name: item.name }), 'success')
        } else {
          reportScriptSettled(settled, kind, item, showFailure)
        }
      } else if (kind === 'update' && isScriptPlugin(item)) {
        const operation = await installScriptPlugin(item, controller.signal)
        const settled = operation
          ? await waitForScriptOperation(operation, controller.signal)
          : null
        if (settled?.state === 'done') {
          store.toast(t('已更新 {name}', { name: item.name }), 'success')
        } else {
          reportScriptSettled(settled, kind, item, showFailure)
        }
      } else if (kind === 'install') {
        await installProviderPlugin(item.id, controller.signal)
        const settled = await waitForProviderOperation(item.id, controller.signal)
        if (settled.state === 'done') {
          store.toast(t('已安装 {name}', { name: item.name }), 'success')
        } else {
          reportSettledOperation(settled)
        }
      } else if (kind === 'update') {
        await updateProviderPlugin(item.id, controller.signal)
        const settled = await waitForProviderOperation(item.id, controller.signal)
        if (settled.state === 'done') {
          store.toast(t('已更新 {name}', { name: item.name }), 'success')
        } else {
          reportSettledOperation(settled)
        }
      } else if (kind === 'toggle') {
        if (isScriptPlugin(item)) {
          await setScriptPluginEnabled(item.id, !item.enabled, controller.signal)
        } else {
          await setProviderPluginEnabled(item.id, !item.enabled, controller.signal)
        }
        store.toast(
          item.enabled
            ? t('已停用 {name}', { name: item.name })
            : t('已启用 {name}', { name: item.name }),
          'success',
        )
      } else {
        if (isScriptPlugin(item)) {
          await uninstallScriptPlugin(item.id, controller.signal)
        } else {
          await uninstallProviderPlugin(item.id, controller.signal)
        }
        store.toast(t('已卸载 {name}', { name: item.name }), 'success')
      }
      setConfirmUninstall(null)
      await load(undefined, true)
      // 装 / 启停 / 卸载之后必须重读一次会话： 「添加账号 → 选择提供商」那份
      // 摘要来自 `/api/session` 的 `accounts.providers`，不重读的话新装的家一直
      // 不在下拉里（要到下次冷启动才出现）——手机端实测就是这个现象。
      void store.refresh(true)
    } catch (error) {
      if (isAbort(error)) return
      // 失败要说清「哪一步、哪个插件、为什么」：网关把「激活失败并回滚」也报 400，
      // 只显示通用 4xx 文案会把人引到「刷新重试」上，而真实原因在后面那行详情里。
      showFailure(describeProviderActionError(error, kind, item.name || item.id))
    } finally {
      if (actionControllerRef.current === controller) actionControllerRef.current = null
      setBusy(null)
    }
  }

  /** 包内单个提供商启停（wasm：`POST /api/plugins/provider`；脚本：`/api/plugins/scripts/change`）。 */
  const runProviderToggle = async (item: ProviderPlugin, providerId: string, enabled: boolean): Promise<void> => {
    if (locked) return onGoLogin()
    if (providerMutationBlocked(busy, bulkBusy)) return
    setBusy({ id: item.id, kind: 'provider' })
    setActionError(null)
    const controller = new AbortController()
    actionControllerRef.current = controller
    try {
      if (isScriptPlugin(item)) {
        await setScriptProviderEnabled(item.id, providerId, enabled, controller.signal)
      } else {
        await setProviderEnabled(item.id, providerId, enabled, controller.signal)
      }
      store.toast(
        enabled
          ? t('已启用提供商 {name}', { name: providerId })
          : t('已停用提供商 {name}', { name: providerId }),
        'success',
      )
      await load(undefined, true)
      void store.refresh(true)
    } catch (error) {
      if (isAbort(error)) return
      const failure = describeProviderActionError(error, 'provider', item.name || item.id)
      setActionError(failure)
      if (selectedId !== item.id) store.toast(failure.message, 'danger')
    } finally {
      if (actionControllerRef.current === controller) actionControllerRef.current = null
      setBusy(null)
    }
  }

  /** 全部更新：对每个可更新的已装插件顺序执行更新，单项失败不中断其它项。 */
  const runUpdateAll = async (): Promise<void> => {
    if (locked) return onGoLogin()
    if (providerMutationBlocked(busy, bulkBusy) || updatableItems.length === 0) return
    setBulkBusy(true)
    setActionError(null)
    const riskyScripts = updatableItems.filter(item => needsScriptTrustConfirm(item))
    if (riskyScripts.length > 0) {
      const trusted = await confirm({
        title: t('确认更新脚本插件'),
        message: t(
          '以下脚本插件来自第三方来源：{names}\n\n脚本不是安全沙箱，可以访问网关所在电脑的文件和网络。不要安装来历不明的插件。\n\n我信任本次所选脚本插件的来源，并允许它们在网关电脑上运行。',
          { names: riskyScripts.map(item => item.name).join('、') },
        ),
        confirmLabel: t('继续更新'),
        cancelLabel: t('取消'),
        danger: true,
      })
      if (!trusted) {
        setBulkBusy(false)
        return
      }
    }
    const controller = new AbortController()
    actionControllerRef.current = controller
    let ok = 0
    let failed = 0
    for (const item of updatableItems) {
      if (controller.signal.aborted) break
      try {
        if (isScriptPlugin(item)) {
          const operation = await installScriptPlugin(item, controller.signal)
          const settled = operation ? await waitForScriptOperation(operation, controller.signal) : null
          if (settled?.state === 'done') ok += 1
          else failed += 1
        } else {
          await updateProviderPlugin(item.id, controller.signal)
          const settled = await waitForProviderOperation(item.id, controller.signal)
          if (settled.state === 'done') ok += 1
          else failed += 1
        }
      } catch (error) {
        if (isAbort(error)) break
        failed += 1
      }
    }
    if (actionControllerRef.current === controller) actionControllerRef.current = null
    setBulkBusy(false)
    if (controller.signal.aborted) return
    store.toast(
      failed > 0
        ? t('更新完成：成功 {ok} 个，失败 {failed} 个', { ok, failed })
        : t('已更新 {ok} 个插件', { ok }),
      failed > 0 ? 'danger' : 'success',
    )
    await load(undefined, true)
    void store.refresh(true)
  }

  /**
   * 启动异常「重试」：按插件类型调用真实可用接口。
   *   · wasm 包：`POST /api/plugins/reload` `{ id }`
   *   · Magpie 脚本：`POST /api/plugins/scripts/change` `{ id, action: 'reload' }`，并等后台任务结局
   */
  const runStartupReload = async (failure: StartupFailure): Promise<void> => {
    if (locked) return onGoLogin()
    if (startupBusy || providerMutationBlocked(busy, bulkBusy)) return
    setStartupBusy(failure.id)
    setActionError(null)
    const controller = new AbortController()
    actionControllerRef.current = controller
    try {
      if (failure.script) {
        const operation = await reloadScriptPlugin(failure.id, controller.signal)
        const settled = operation
          ? await waitForScriptOperation(operation, controller.signal)
          : null
        if (settled?.state === 'failed') {
          throw new Error(settled.operation?.error || t('重新加载失败'))
        }
        if (settled?.state === 'done') {
          store.toast(t('已重新加载 {name}', { name: failure.name }), 'success')
        } else {
          store.toast(t('已请求重新加载 {name}，请稍后刷新', { name: failure.name }), 'info')
        }
      } else {
        const result = await reloadProviderPlugin(failure.id, controller.signal)
        if (result.hostError) {
          // 响应里的 hostError 表示宿主加载失败：按失败提示，不能误报成功。
          const label = failure.name || failure.id
          const detail = result.hostError
          const info: PluginStoreFailure = {
            kind: 'action-failed',
            messageKey: '重新加载「{name}」失败：{reason}',
            message: t('重新加载「{name}」失败：{reason}', {
              name: label,
              reason: detail.length > 120 ? `${detail.slice(0, 120)}…` : detail,
            }),
            detail,
            status: 0,
            needsLogin: false,
          }
          setActionError(info)
          store.toast(info.message, 'danger')
        } else {
          store.toast(t('已重新加载 {name}', { name: failure.name }), 'success')
        }
      }
      await load(undefined, true)
      void store.refresh(true)
    } catch (error) {
      if (isAbort(error)) return
      const label = failure.name || failure.id
      const base = describeProviderActionError(error, 'toggle', label)
      const detail = base.detail || ''
      const info =
        base.kind === 'action-failed' && detail
          ? {
              ...base,
              messageKey: '重新加载「{name}」失败：{reason}',
              message: t('重新加载「{name}」失败：{reason}', {
                name: label,
                reason: detail.length > 120 ? `${detail.slice(0, 120)}…` : detail,
              }),
            }
          : base
      setActionError(info)
      store.toast(info.message, 'danger')
    } finally {
      if (actionControllerRef.current === controller) actionControllerRef.current = null
      setStartupBusy(null)
    }
  }

  /* ─── 从文件安装 ─────────────────────────────────────── */

  /**
   * 选中文件 → 上传 → 等后台任务 → 重拉目录。
   *
   * 与网络安装共用同一个 `busy` 闸门：两边改的是同一份磁盘状态，允许并发只会把
   * 服务端推到 409。失败按阶段说清（读文件 / 上传 / 校验 / 激活），因为用户要改的
   * 东西不一样 —— 换文件、查网络、还是等网关。
   */
  const runFileInstall = async (file: File): Promise<void> => {
    if (providerMutationBlocked(busy, bulkBusy) || fileStage) return
    setFileError(null)
    setActionError(null)
    let stage: PluginFileStage = 'read'
    // 文件安装同样是写动作，同样挂到那一个取消句柄上：卸载时一并 abort，
    // 免得「界面已经关了、上传还在跑」。
    const controller = new AbortController()
    actionControllerRef.current = controller
    try {
      const result = await installPluginFromFile(file, {
        signal: controller.signal,
        onStage: next => {
          stage = next
          setFileStage(next)
        },
      })
      store.toast(
        describeFileInstallResult(result),
        result.operationState === 'done' ? 'success' : 'info',
      )
      await load(undefined, true)
      // 从文件装的包同样要重读会话，理由见 `runAction` 里那一处。
      void store.refresh(true)
    } catch (error) {
      if (isAbort(error)) return
      // 阶段以最后一次回调为准：`installPluginFromFile` 抛的错可能是网络层的，
      // 也可能是服务端 400，只有当时那一步才知道「该叫什么名字」。
      const failure = describePluginFileError(error, stage)
      setFileError(failure)
      // 与其它动作同一条判断：详情页上的红块已经写了同一句话，再弹顶部红条就是重复。
      if (selectedId === null) store.toast(failure.failure.message, 'danger')
    } finally {
      if (actionControllerRef.current === controller) actionControllerRef.current = null
      setFileStage(null)
    }
  }

  const openFilePicker = (): void => {
    setFileError(null)
    fileInputRef.current?.click()
  }

  const onFileChosen = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0] ?? null
    // 先把 value 抹掉：同一个文件再选一次也要能触发 change（否则「就这样，再试一次」
    // 会毫无反应，看起来像按钮坏了）。
    event.target.value = ''
    if (!file) return
    void runFileInstall(file)
  }

  /* ─── 渲染：来源分段筛选 + 入口行 + 文件安装状态 ─────── */

  /**
   * 搜索框：带搜索图标与清除按钮（`SearchField` 自带），实时过滤当前列表。
   *
   * 目录为空时不画（没有可搜的东西）；与来源分段同条件。改搜索词不重置分段，
   * 改分段不重置搜索词 —— 两个状态相互独立、AND 组合。
   */
  const renderSearch = () => {
    if (items.length === 0) return null
    return (
      <div className='fc-plugin-search'>
        <SearchField
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder={t('搜索插件')}
        />
      </div>
    )
  }

  /**
   * `全部 | 官方 n | 社区 n | Magpie n | 自定义 n`。
   *
   * 条数直接写在分段标签上：这是用户唯一一眼能看出「我想要的插件到底在不在这一层」
   * 的地方 —— 点进去才发现是空列表最费时间。目录为空时整行不画（没有可筛的东西，
   * 画一排「0」只是噪音）。Magpie 桶与桌面「Magpie 插件」栏同源（539 条推荐目录）。
   */
  const renderSourceFilter = () => {
    if (items.length === 0) return null
    return (
      <div className='fc-plugin-source-switch'>
        <SegmentedControl<ProviderSourceFilter>
          scrollable
          options={[
            { id: 'all', label: t('全部 {count}', { count: sourceCounts.all }) },
            { id: 'installed', label: t('已安装 {count}', { count: sourceCounts.installed }) },
            { id: 'official', label: t('官方 {count}', { count: sourceCounts.official }) },
            { id: 'community', label: t('社区 {count}', { count: sourceCounts.community }) },
            { id: 'magpie', label: t('Magpie {count}', { count: sourceCounts.magpie }) },
            { id: 'custom', label: t('自定义 {count}', { count: sourceCounts.custom }) },
          ]}
          value={sourceFilter}
          onChange={changeSourceFilter}
        />
        {/*
          官方目录 51 条里只有 provider 类别进这一栏：3 条 scheduled_task 并进了
          「定时任务插件」页签的商店目录（`/api/plugin-store` 的 official 层），
          8 条 local_collector 是本机采集器包，手机端没有它的消费方（服务端
          `is_provider_store_item` 两边同口径过滤）。用户拿官网目录对条数时，
          「官方 40 ≠ 51」会被当成漏了条目 —— 一行小字把减法说清。
        */}
        {sourceCounts.official > 0 ? (
          <div
            className='fc-plugin-note'
            style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}
          >
            <GlyphIcon name='globe' size={13} />
            <span>
              {t('官方 {count} = 目录 51 条里除 3 条定时任务、8 条本机采集器', {
                count: sourceCounts.official,
              })}
            </span>
          </div>
        ) : null}
      </div>
    )
  }

  /**
   * 「启动异常」分区：仅当 `GET /api/plugins/startup` 快照里有 failed / timeout 插件
   * （或全局启动错误）时出现。逐条给插件名、错误摘要与真实可用的重试入口。
   */
  const renderStartupFailures = () => {
    const failures = startupFailures(startupSnapshot)
    const globalError = startupSnapshot?.error?.trim() || ''
    if (failures.length === 0 && !globalError) return null
    return (
      <div className='fc-plugin-error' style={{ borderColor: 'var(--fc-warning)' }}>
        <GlyphIcon name='alert' size={14} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600 }}>{t('启动异常')}</div>
          {globalError ? <div className='fc-plugin-error-detail'>{globalError}</div> : null}
          {failures.map(failure => (
            <div
              key={failure.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                marginTop: 6,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ flex: 1, minWidth: 140 }}>
                <div>
                  {failure.name}
                  {failure.script ? ` · ${t('脚本插件')}` : ''}
                </div>
                <div className='fc-plugin-error-detail'>
                  {failure.error ||
                    (failure.phase === 'timeout' ? t('初始化超时') : t('加载失败'))}
                </div>
              </div>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={providerMutationBlocked(busy, bulkBusy) || Boolean(startupBusy)}
                {...writeProps(() => void runStartupReload(failure))}
              >
                {startupBusy === failure.id ? t('重试中…') : t('重试')}
              </button>
            </div>
          ))}
          <div style={{ marginTop: 8 }}>
            <button
              type='button'
              className='fc-btn is-sm is-pill'
              disabled={loading}
              onClick={() => void load(undefined, true)}
            >
              {t('刷新状态')}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const renderEntry = () => (
    <>
      {renderStartupFailures()}
      {missingSummary.count > 0 ? (
        <div className='fc-plugin-error' style={{ borderColor: 'var(--fc-warning)' }}>
          <GlyphIcon name='alert' size={14} />
          <div style={{ flex: 1, minWidth: 0 }}>
            {missingSummary.accounts > 0
              ? t('有 {accounts} 个账号因插件缺失暂未显示', { accounts: missingSummary.accounts })
              : t('有 {count} 个插件缺失，部分账号暂不可用', { count: missingSummary.count })}
          </div>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            onClick={() => setMissingOpen(true)}
          >
            {missingSummary.accounts > 0
              ? t('补全缺失插件（{count} 个账号）', { count: missingSummary.accounts })
              : t('补全缺失插件（{count} 个）', { count: missingSummary.count })}
          </button>
        </div>
      ) : null}
      <div className='fc-plugin-entry-row'>
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          onClick={() => setSourcesOpen(true)}
        >
          <GlyphIcon name='globe' size={14} />
          {t('插件源')}
        </button>
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          disabled={providerMutationBlocked(busy, bulkBusy) || Boolean(fileStage)}
          {...writeProps(openFilePicker)}
        >
          <GlyphIcon name='plus' size={14} />
          {fileStage ? t('安装中…') : t('从文件安装')}
        </button>
        {updatableItems.length > 0 ? (
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            disabled={Boolean(busy) || Boolean(fileStage) || bulkBusy}
            {...writeProps(() => void runUpdateAll())}
          >
            <GlyphIcon name='refresh' size={14} />
            {bulkBusy
              ? t('更新中…')
              : t('全部更新（{count}）', { count: updatableItems.length })}
          </button>
        ) : null}
      </div>

      {fileStage ? (
        <div className='fc-plugin-note' style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <GlyphIcon name='cube' size={13} />
          <span>{fileStageLabel(fileStage)}</span>
        </div>
      ) : null}

      {fileError ? (
        <div className='fc-plugin-error'>
          <GlyphIcon name='alert' size={14} />
          <div>
            <div>{fileError.failure.message}</div>
            {fileError.failure.detail ? (
              <div className='fc-plugin-error-detail'>{fileError.failure.detail}</div>
            ) : null}
            {fileError.failure.needsLogin ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                style={{ marginTop: 8 }}
                onClick={onGoLogin}
              >
                {t('去登录')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )

  /* ─── 渲染：权限角标 ─────────────────────────────────── */

  const permissionBadge = (item: ProviderPlugin, compact: boolean) => {
    if (item.permissions.length === 0) return null
    return (
      <span className={`fc-plugin-perm-chip ${compact ? 'is-compact' : ''}`}>
        <GlyphIcon name='shield' size={compact ? 11 : 12} />
        <span>{t('{count} 项权限', { count: item.permissions.length })}</span>
      </span>
    )
  }

  /* ─── 渲染：列表 ─────────────────────────────────────── */

  const renderList = () => {
    if (listError && items.length === 0) {
      return (
        <EmptyBlock
          icon='alert'
          title={listError.message}
          description={listError.detail || undefined}
          action={
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled={loading}
              onClick={() => void load()}
            >
              {t('重试')}
            </button>
          }
        />
      )
    }
    if (loading && items.length === 0) {
      return <EmptyBlock icon='cube' title={t('读取提供商插件目录…')} />
    }
    if (items.length === 0) {
      // 空列表有三种解释，界面必须分开说：不可写（得换身份）、正在拉（等一会儿）、
      // 可写但这一轮还没拉下来（点一下）。上一版统一写「目录还是空的」+「刷新」，
      // 而那个「刷新」只是重读缓存 —— 缓存本来就是空的，点了还是空。
      const lastChecked = catalogCheckedAt > 0
        ? t('上次刷新：{time}', { time: formatDateTime(catalogCheckedAt) })
        : ''
      const hint = locked
        ? t('需要管理员会话或管理员 Key 才能刷新目录')
        : emptyRetryPending || refreshing
          ? t('正在从官方目录拉取…')
          : t('官方目录由网关运行时拉取，点「立即刷新」马上拉一次')
      return (
        <EmptyBlock
          icon='cube'
          title={t('还没有拉到插件目录')}
          description={lastChecked ? `${hint} · ${lastChecked}` : hint}
          action={
            locked ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={onGoLogin}
              >
                {t('去登录')}
              </button>
            ) : (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                disabled={refreshing}
                onClick={() => void refreshCatalog()}
              >
                {refreshing ? (
                  <span className='fc-plugin-spinner' aria-hidden='true' />
                ) : (
                  <GlyphIcon name='refresh' size={14} />
                )}
                {refreshing ? t('刷新中…') : t('立即刷新')}
              </button>
            )
          }
        />
      )
    }
    // 目录里有东西、只是当前这一格没有：给这一格自己的空态，并留一个「看全部」出口。
    if (visibleItems.length === 0 && normalizedQuery) {
      // 搜索词非空：这是「搜索没命中」，不是「这一格没东西」—— 空态说的是换词 / 清词。
      // 当前分段之外有匹配时，再给一个「查看全部」出口（保留搜索词，切回全部即可看到）。
      const elsewhere = sourceFilter !== 'all' && searchMatchesEverywhere > 0
      return (
        <EmptyBlock
          icon='search'
          title={t('没有匹配的插件')}
          description={t('试试更换搜索词，或切换到其他来源查看。')}
          action={
            <>
              {elsewhere ? (
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  onClick={() => changeSourceFilter('all')}
                >
                  {t('查看全部 {count}', { count: sourceCounts.all })}
                </button>
              ) : null}
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                style={elsewhere ? { marginLeft: 8 } : undefined}
                onClick={() => setSearchQuery('')}
              >
                {t('清除搜索')}
              </button>
            </>
          }
        />
      )
    }
    if (visibleItems.length === 0) {
      const copy = filterEmptyCopy(sourceFilter)
      // Magpie 桶的三态：正在拉取 / 拉取失败（可重试）/ 真的还没有条目。
      // 失败与否只有 `scripts.catalog.marketError` 知道，`load` 时带进了 `magpieError`。
      const isMagpie = sourceFilter === 'magpie'
      const magpieCopy = refreshing || (magpieAutoPending && !magpieError)
        ? t('正在拉取 Magpie 目录…')
        : magpieError
          ? t('Magpie 目录拉取失败，点重试')
          : copy.description
      return (
        <EmptyBlock
          icon='cube'
          title={copy.title}
          description={isMagpie ? magpieCopy || undefined : copy.description || undefined}
          action={
            isMagpie && !locked ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={refreshing}
                onClick={() => void refreshCatalog()}
              >
                {refreshing ? t('刷新中…') : t('重试')}
              </button>
            ) : (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => changeSourceFilter('all')}
              >
                {t('查看全部 {count}', { count: sourceCounts.all })}
              </button>
            )
          }
        />
      )
    }
    const runtimeNotice = visibleItems.some(isScriptPlugin) ? scriptInstallNotice(scriptRuntime?.engine) : ''
    return (
      <>
        {/* A2A-MOBILE-STORE-FIX: 列表直接安装也能提前看到网关脚本引擎约束。 */}
        {runtimeNotice ? <div className='fc-plugin-note' style={{ marginBottom: 8 }}>{t(runtimeNotice)}</div> : null}
        {environment ? (
          <div className='fc-plugin-note' style={{ marginBottom: 8 }}>
            {t('运行位置：{environment}。{hint} 目录来源已验证与运行兼容分别判断，{note}', {
              environment: t(environment.label),
              hint: t(environment.hint),
              note: t(RUNTIME_COMPATIBILITY_NOTE),
            })}
          </div>
        ) : null}
      <ListGroup>
        {visibleItems.map(item => {
          const pending = busy && busy.id === item.id ? busy.kind : null
          const runtime = classifyPluginRuntime(item, { environment, engine: scriptRuntime?.engine })
          return (
            <button
              key={item.id}
              type='button'
              className='fc-plugin-row'
              onClick={() => setSelectedId(item.id)}
            >
              <div className='fc-plugin-row-head'>
                {item.icon ? (
                  <img className='fc-plugin-icon' src={item.icon} alt='' loading='lazy' />
                ) : (
                  <span className='fc-plugin-icon is-fallback'>
                    <GlyphIcon name='cube' size={16} />
                  </span>
                )}
                <span className='fc-plugin-row-name'>{item.name}</span>
                {item.version ? <span className='fc-plugin-row-version'>v{item.version}</span> : null}
                {categoryLabel(item.category) ? <TonalChip>{categoryLabel(item.category)}</TonalChip> : null}
              </div>
              {item.summary ? <div className='fc-plugin-row-summary'>{item.summary}</div> : null}
              <div className='fc-plugin-row-foot'>
                {permissionBadge(item, true)}
                <span className='fc-plugin-row-source'>{sourceLabel(item)}</span>
                <TonalChip tone={runtime.tone === 'blocked' ? 'warning' : 'neutral'}>
                  {t(runtime.label)}
                </TonalChip>
                <span className='fc-plugin-row-state'>
                  {pending ? (
                    <span className='fc-plugin-pending'>{busyLabel(pending)}</span>
                  ) : item.updateAvailable && item.installedVersion ? (
                    <TonalChip tone='primary'>
                      {t('可更新 {from} → {to}', {
                        from: item.installedVersion,
                        to: item.latestVersion || item.version || '—',
                      })}
                    </TonalChip>
                  ) : item.installed ? (
                    <TonalChip tone={item.enabled ? 'success' : 'neutral'}>
                      {item.enabled ? t('插件已启用') : t('插件已停用')}
                    </TonalChip>
                  ) : isInstallable(item) ? (
                    <span className='fc-plugin-row-installable'>
                      {/* 官方条目只有仓库、没有目录版本时，装的是仓库最新版。 */}
                      {isLatestReleaseInstall(item) ? t('可安装最新版') : t('可安装')}
                    </span>
                  ) : (
                    // 目录里有这一条、但装不了：Magpie 目录的 `installable:false`
                    // 有明确原因，别的来源多半是「作者还没发这个平台的版本」。
                    <span className='fc-plugin-row-installable'>
                      {isScriptPlugin(item) ? t('暂不可安装') : t('未发布')}
                    </span>
                  )}
                </span>
                <GlyphIcon name='chevron-right' size={15} />
              </div>
            </button>
          )
        })}
      </ListGroup>
      </>
    )
  }

  /* ─── 渲染：详情 ─────────────────────────────────────── */

  const renderDetail = () => {
    if (!selected) return <EmptyBlock icon='cube' title={t('插件已不在目录里')} />
    const item = selected
    const notice = isScriptPlugin(item) && (!item.installed || item.updateAvailable)
      ? scriptInstallNotice(scriptRuntime?.engine) : ''
    const pending = busy && busy.id === item.id ? busy.kind : null
    const disabled = providerMutationBlocked(busy, bulkBusy)
    const installable = isInstallable(item)
    const runtime = classifyPluginRuntime(item, { environment, engine: scriptRuntime?.engine })

    return (
      <>
        {renderStartupFailures()}
        <div className='fc-plugin-hero'>
          <div className='fc-plugin-hero-head'>
            {item.icon ? (
              <img className='fc-plugin-icon is-large' src={item.icon} alt='' />
            ) : null}
            <span className='fc-plugin-row-name is-large'>{item.name}</span>
            {item.version ? <span className='fc-plugin-row-version'>v{item.version}</span> : null}
          </div>
          <div className='fc-plugin-hero-chips'>
            <TonalChip>{sourceLabel(item)}</TonalChip>
            {item.verified ? <TonalChip tone='success'>{t('已验证')}</TonalChip> : null}
            {item.installed ? (
              <TonalChip tone='primary'>
                {item.installedVersion
                  ? t('已安装 {version}', { version: item.installedVersion })
                  : t('已安装')}
              </TonalChip>
            ) : null}
            {item.installed ? (
              <TonalChip tone={item.enabled ? 'success' : 'neutral'}>
                {item.enabled ? t('插件已启用') : t('插件已停用')}
              </TonalChip>
            ) : null}
            {item.updateAvailable ? (
              <TonalChip tone='warning'>
                {t('可更新 {from} → {to}', {
                  from: item.installedVersion,
                  to: item.latestVersion || item.version || '—',
                })}
              </TonalChip>
            ) : null}
          </div>
          {item.summary ? <div className='fc-plugin-hero-summary'>{item.summary}</div> : null}
          {runtime ? (
            <div className='fc-plugin-note'>
              {t('{label}：{detail}', { label: t(runtime.label), detail: t(runtime.detail) })}
            </div>
          ) : null}
          {item.unavailableReason ? <div className='fc-plugin-note'>{item.unavailableReason}</div> : null}
          {notice ? <div className='fc-plugin-note'>{t(notice)}</div> : null}
          {!notice && item.installed && isScriptPlugin(item) && embeddedScriptEngine ? (
            <div className='fc-plugin-note'>
              {t('此脚本插件由 App 内置脚本引擎（QuickJS）运行，无需下载 Bun 运行时。')}
            </div>
          ) : null}
          {item.installed && (item.protocol > 0 || item.installedAt > 0) ? (
            <div className='fc-plugin-note' style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {item.protocol > 0 ? (
                <span>{t('协议版本')} {item.protocol}</span>
              ) : null}
              {item.installedAt > 0 ? (
                <span>{t('安装于 {time}', { time: formatDateTime(item.installedAt) })}</span>
              ) : null}
            </div>
          ) : null}
        </div>

        {item.error && item.reason ? (
          <div className='fc-plugin-error'>
            <GlyphIcon name='alert' size={14} />
            <div>
              <div>{item.reason}</div>
            </div>
          </div>
        ) : null}

        <div className='fc-plugin-actions'>
          {item.installed ? (
            <>
              {item.updateAvailable ? (
                <button
                  type='button'
                  className='fc-btn is-primary is-sm is-pill'
                  disabled={disabled}
                  {...writeProps(() => void runAction('update', item))}
                >
                  {pending === 'update' ? t('更新中…') : t('更新')}
                </button>
              ) : (
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled
                  title={t('已是最新')}
                >
                  {t('已是最新')}
                </button>
              )}
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={disabled}
                {...writeProps(() => void runAction('toggle', item))}
              >
                {pending === 'toggle'
                  ? t('启停中…')
                  : item.enabled
                    ? t('停用插件')
                    : t('启用插件')}
              </button>
              {confirmUninstall === item.id ? (
                <>
                  <button
                    type='button'
                    className='fc-btn is-danger is-sm is-pill'
                    disabled={disabled}
                    {...writeProps(() => void runAction('uninstall', item))}
                  >
                    {pending === 'uninstall' ? t('卸载中…') : t('确认卸载')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    disabled={disabled}
                    onClick={() => setConfirmUninstall(null)}
                  >
                    {t('取消')}
                  </button>
                </>
              ) : (
                <button
                  type='button'
                  className='fc-btn is-danger is-sm is-pill'
                  disabled={disabled}
                  {...writeProps(() => setConfirmUninstall(item.id))}
                >
                  {t('卸载')}
                </button>
              )}
            </>
          ) : installable ? (
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              disabled={disabled}
              {...writeProps(() => void runAction('install', item))}
            >
              {/* 目录没有版本（官方条目普遍如此）时按钮说「安装最新版」：
                  版本由服务端按仓库的 GitHub Release 解析，解析不出来会在下面
                  的红块里说明是 GitHub 不可达还是没有本平台资产。 */}
              {pending === 'install'
                ? t('安装中…')
                : isLatestReleaseInstall(item)
                  ? t('安装最新版')
                  : t('安装')}
            </button>
          ) : (
            <button
              type='button'
              className='fc-btn is-tonal is-sm is-pill'
              disabled
              title={item.reason || t('目录暂未提供可安装的版本')}
            >
              {item.reason || t('目录暂未提供可安装的版本')}
            </button>
          )}
        </div>

        {actionError ? (
          <div className='fc-plugin-error'>
            <GlyphIcon name='alert' size={14} />
            <div>
              <div>{actionError.message}</div>
              {actionError.detail ? (
                <div className='fc-plugin-error-detail'>{actionError.detail}</div>
              ) : null}
              {actionError.needsLogin ? (
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  style={{ marginTop: 8 }}
                  onClick={onGoLogin}
                >
                  {t('去登录')}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className='fc-plugin-perm-block'>
          <div className='fc-plugin-block-head'>
            <span className='fc-plugin-block-title'>
              <GlyphIcon name='shield' size={14} />
              {t('权限')}
            </span>
            <span className='fc-plugin-block-count'>
              {item.permissions.length > 0
                ? t('共 {count} 项', { count: item.permissions.length })
                : t('未声明')}
            </span>
          </div>
          {item.permissions.length === 0 ? (
            <div className='fc-plugin-note'>{t('这个插件没有声明任何权限')}</div>
          ) : (
            <>
              <div className='fc-plugin-note'>
                {t('以下是插件向宿主声明的能力标识，安装前逐条确认能接受。')}
              </div>
              <ul className='fc-plugin-perm-list'>
                {item.permissions.map(permission => (
                  <li key={permission.id} className='fc-plugin-perm-item'>
                    <span className='fc-plugin-perm-bullet'>
                      <GlyphIcon name='shield' size={12} />
                    </span>
                    <div className='fc-plugin-perm-body'>
                      {/* 能力标识是清单里逐字比对的那一项，照抄不改写。 */}
                      <div className='fc-plugin-perm-label fc-mono'>{permission.label}</div>
                      {permission.detail ? (
                        <div className='fc-plugin-perm-detail'>{permission.detail}</div>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {item.providers.length > 0 ? (
          <div className='fc-plugin-perm-block'>
            <div className='fc-plugin-block-head'>
              <span className='fc-plugin-block-title'>
                <GlyphIcon name='cube' size={14} />
                {item.installed ? t('提供商启停') : t('提供商')}
              </span>
              <span className='fc-plugin-block-count'>
                {item.installed
                  ? `${item.providers.filter(provider => provider.enabled && !provider.overriddenBy).length}/${item.providers.length} ${t('已启用')}`
                  : t('{count} 个', { count: item.providers.length })}
              </span>
            </div>
            <div className='fc-plugin-note'>
              {item.installed
                ? t('这个包提供的提供商（可单独停用某一家）')
                : t('这个包声明的提供商')}
            </div>
            {item.providers.map(provider => {
              const overridden = Boolean(provider.overriddenBy)
              const checked = item.enabled && provider.enabled && !overridden
              return (
                <div
                  key={provider.id}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '4px 0' }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, wordBreak: 'break-word' }}>{t(provider.label)}</div>
                    <div className='fc-plugin-row-source fc-mono'>{provider.id}</div>
                    {overridden ? (
                      <div className='fc-plugin-row-source'>
                        {t('已由其他插件接管，请到对应插件中管理。')}
                      </div>
                    ) : item.installed && provider.enabled && !provider.loaded ? (
                      <div className='fc-plugin-row-source'>{t('未加载')}</div>
                    ) : null}
                  </div>
                  {item.installed ? (
                    <CommonSwitch
                      checked={checked}
                      disabled={
                        providerMutationBlocked(busy, bulkBusy) ||
                        !item.enabled ||
                        Boolean(item.unavailableReason) ||
                        overridden
                      }
                      locked={locked}
                      onChange={next => void runProviderToggle(item, provider.id, next)}
                    />
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : null}

        <div className='fc-plugin-perm-block'>
          <div className='fc-plugin-block-head'>
            <span className='fc-plugin-block-title'>
              <GlyphIcon name='globe' size={14} />
              {t('可访问域名（{count}）', { count: item.origins.length })}
            </span>
          </div>
          <div className='fc-plugin-note'>
            {isScriptPlugin(item) && item.origins.length === 0
              ? t('脚本插件未声明联网域名白名单；脚本可访问网关所在电脑的文件和网络。')
              : t('插件运行时可访问的域名清单（来自包内声明）。')}
          </div>
          {item.origins.length > 0 ? (
            <ul className='fc-plugin-perm-list'>
              {item.origins.map(origin => (
                <li key={origin} className='fc-plugin-perm-item'>
                  <span className='fc-plugin-perm-bullet'>
                    <GlyphIcon name='globe' size={12} />
                  </span>
                  <div className='fc-plugin-perm-body'>
                    <div className='fc-plugin-perm-label fc-mono'>{origin}</div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className='fc-plugin-note'>{t('未声明')}</div>
          )}
        </div>

        {item.installed && !isScriptPlugin(item) ? (
          <>
            {showsZcodeCaptchaPool(item.providers.map(provider => provider.id)) ? (
              <ZCodeCaptchaPoolSection locked={locked} writeProps={writeProps} onGoLogin={onGoLogin} />
            ) : null}
            {showsClineHeaders(item.providers.map(provider => provider.id)) ? (
              <ClineHeadersSection locked={locked} writeProps={writeProps} onGoLogin={onGoLogin} />
            ) : null}
            <PluginPackTasksSection
              providerIds={item.providers.map(provider => provider.id)}
              locked={locked}
              writeProps={writeProps}
              onGoLogin={onGoLogin}
            />
          </>
        ) : null}

        {item.notes ? (
          <div className='fc-plugin-readme-block'>
            <div className='fc-plugin-block-head'>
              <span className='fc-plugin-block-title'>
                <GlyphIcon name='terminal' size={14} />
                {t('发布说明')}
              </span>
            </div>
            <div className='fc-plugin-readme'>{item.notes}</div>
          </div>
        ) : null}

        <ListItem
          icon='cube'
          title={t('插件 ID')}
          subtitle={item.id}
          trailing={<span className='fc-mono'>{item.version ? `v${item.version}` : ''}</span>}
        />
        <ListItem icon='globe' title={t('来源')} subtitle={sourceLabel(item)} />
        {environment ? (
          <ListItem icon='globe' title={t('实际运行位置')} subtitle={`${t(environment.label)} · ${t(environment.hint)}`} />
        ) : null}
        <ListItem
          icon='history'
          title={t('版本')}
          subtitle={
            item.installedVersion
              ? `v${item.installedVersion}`
              : item.version
                ? `v${item.version}`
                : // 目录没给版本、但可在安装时解析：别画成「—」（那是「不存在」），
                  // 说清「装的时候才定版本」。
                  isLatestReleaseInstall(item)
                  ? t('最新版（安装时解析）')
                  : '—'
          }
        />
      </>
    )
  }

  /**
   * 锁定态由外层 `writeProps` 统一处理（点了去登录 / 探测中不动作），
   * 这里不再自己判一次 —— 两处判据并行会漂，而写权限口径只有网关那一份。
   *
   * 入口行（插件源 / 从文件安装）只在**列表态**出现：详情页的顶栏是「返回 + 插件名」，
   * 再塞两排按钮会把「这个插件能不能装」这条主线挤掉。
   */
  return (
    <>
      {selectedId ? (
        renderDetail()
      ) : (
        <>
          {renderEntry()}
          {renderSearch()}
          {renderSourceFilter()}
          {renderList()}
        </>
      )}

      {/* 隐藏的原生文件选择器：`.zip` 走 `/api/plugins/install`（服务端判形态），
          `.js` 走 `/api/task-plugins/import`（裸脚本只有那条接口吃）。 */}
      <input
        ref={fileInputRef}
        type='file'
        accept='.zip,.js'
        style={{ display: 'none' }}
        onChange={onFileChosen}
      />

      <PluginsMissingSheet
        open={missingOpen}
        onClose={() => setMissingOpen(false)}
        onBack={() => setMissingOpen(false)}
        onChanged={() => {
          void load(undefined, true)
        }}
      />

      <PluginsSourcesSheet
        open={sourcesOpen}
        onClose={() => setSourcesOpen(false)}
        writeProps={writeProps}
        locked={locked}
        onGoLogin={onGoLogin}
        onSourcesChanged={() => {
          // 源一变，目录就要重拉：启用 / 停用 / 删除都会改「有哪些条目」。
          void load(undefined, true)
        }}
      />

      {confirmDialog}
    </>
  )
}
