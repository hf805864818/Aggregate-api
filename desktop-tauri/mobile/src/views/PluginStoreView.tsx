import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { panelStatus } from '../core/client'
import { fetchGatewaySystemInfo } from '../core/api-gateway'
import { activeServer, isPackaged, nativePlatform } from '../core/servers'
import { classifyStoreEnvironment, classifyAuxiliaryRuntime, RUNTIME_COMPATIBILITY_NOTE, type StoreEnvironment } from '../core/store-environment'
import { installFeedback } from '../core/plugin-install-feedback'
import { t } from '../core/i18n'
import {
  describePluginStoreActionError,
  describePluginStoreError,
  fetchPluginCatalogSnapshot,
  fetchPluginDetail,
  hasPanelSession,
  installPlugin,
  isRetriableFailure,
  resolveCanWrite,
  rollbackPlugin,
  uninstallPlugin,
  updatePlugin,
  type PluginCatalogSnapshot,
  type PluginStoreAction,
  type PluginStoreDetail,
  type PluginStoreFailure,
  type PluginStoreItem,
} from '../core/plugin-store'
import { pushBackHandler, store, useStore } from '../core/store'
import {
  CommonScaffold,
  EmptyBlock,
  ListGroup,
  ListItem,
  SegmentedControl,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PluginCollectorsSection } from './PluginCollectorsSection'
import { ProviderPluginsSection, type ProviderWriteProps } from './ProviderPluginsSection'

/**
 * S3 插件商店 —— 手机端界面（列表 + 详情）。
 *
 * ── 两个来源，同一页 ────────────────────────────────────────────
 * 商店有**两个互不相干的目录**，手机端原来只有后者：
 *   · **提供商插件**（`/api/plugins?scope=…`，桌面「插件页 → 提供商插件」那一栏）——
 *     官方 / 社区 / 自定义源的 Agent、网页插件，装完就是网关里的模型提供商；
 *   · **定时任务插件**（`/api/plugin-store/*`，S3 起就在手机上的这一栏）——
 *     跑在沙箱里的任务脚本，与提供商插件是两套协议、两套接口。
 * 顶部用 `SegmentedControl` 切来源，默认落在提供商插件（本轮新增的那一栏，
 * 也是用户从桌面过来最想找的东西）。两个来源各自维护自己的列表与详情状态，
 * 切来源等于换一屏，互不干扰。
 *
 * ── 为什么整屏覆盖而不是 BottomSheet ────────────────────────────
 * 商店是「目录 → 详情」两级，详情里还有 README 与权限清单；塞进底部抽屉会让
 * 抽屉高度和内容互相拉扯。这里用 `position: fixed` 覆盖层，内部仍是
 * `CommonScaffold`，所以顶部栏、返回手势与其它页面完全一致。
 *
 * ── 权限为什么要单独一路数据 ────────────────────────────────────
 * 目录接口现在也带 `permissions` / `permissionsUnverified`，但**补读**仍然留着：
 * 老网关的目录接口不带权限（只有详情带），而权限恰恰是装之前最该看的东西，
 * 藏到详情里等于默认用户不会看。所以列表这边对「目录没带权限」的条目补读一次
 * 详情，把权限数量提到行首角标（见 `probePermissions`）。
 * 补读有上限，不为一屏列表打上百个请求。
 * `permissionsUnverified` 为真时**不画数量**、画「权限未核对」：服务端说的
 * 「清单读不出来」不是「这个插件不要权限」（D2）。
 *
 * ── 动作的状态机 ────────────────────────────────────────────────
 * 同一时刻只允许一个动作在跑（`busy` 只有一个），按钮全部禁用 —— 商店的
 * 安装/更新/回滚/卸载改的是同一份磁盘状态，允许并发只会把服务端推到 409。
 * 动作成功后重拉目录与详情：`installedVersion` 只有服务端知道，本地改状态
 * 迟早和服务端对不上。
 *
 * ── 为什么写操作要先问「能不能写」────────────────────────────────
 * 网关的插件写入口认两种凭据：面板会话，或 `role=admin` 的网关 Key（S-40 之后）。
 * 手机端存的是裸 Key，读不到 role，所以「能不能写」要在进店时实测一次
 * （`GET /api/keys`：admin 200 / user 403，见 `core/plugin-store.ts`）。
 * 判定结果是 `canWrite = hasPanelSession() || role === 'admin'`：
 *   · `canWrite=false` —— 四个写按钮置灰，说明条写「需要管理员会话或管理员 Key」，
 *     点任何一个都把人送到登录页（`AuthGateView`，`store.setAuthLost('login')`）；
 *     唯一的例外是**首启**（网关还没有管理员账号，`panelStatus().registered === false`）：
 *     那时「去登录」无解，动作换成「还没有管理员账号 · 立即创建」，直接进可取消的注册页。
 *   · `canWrite=true` —— 按钮可用，admin Key 用户不必再登一次面板。
 * 旧版只看「有没有会话」，把 `role=admin` 的 Key 用户也一起挡在门外，和服务端口径对不上。
 */

/** 补读权限的上限：一屏列表最多这么多条，超出的等用户点进详情再看。 */
const PERMISSION_PROBE_LIMIT = 24
/** 补读并发的详情请求数。 */
const PERMISSION_PROBE_CONCURRENCY = 3

/** 写操作的类型与数据层同一份定义（少一处会漂的枚举）。 */
type ActionKind = PluginStoreAction

/**
 * 商店的两个来源。
 *   · `provider` —— 提供商插件（`/api/plugins*`，桌面「插件页 → 提供商插件」）；
 *   · `tasks`    —— 定时任务插件（`/api/plugin-store/*`，手机端原有那一栏）。
 */
type PluginSource = 'provider' | 'tasks' | 'collectors'

type BusyState = { id: string; kind: ActionKind } | null

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function busyLabel(kind: ActionKind): string {
  switch (kind) {
    case 'install':
      return t('安装中…')
    case 'update':
      return t('更新中…')
    case 'rollback':
      return t('回滚中…')
    default:
      return t('卸载中…')
  }
}

/**
 * `source` 是服务端给的枚举串，已知值翻成文案，未知值原样显示。
 *
 * 取值见服务端 `CatalogSource`（`plugin_host/store.rs`）**六个**：`tag` / `branch` /
 * `remote` / `local` / `builtin` / `official`。`tag` 与 `branch` 是**默认生产配置**
 * 下的两层远端来源（版本 tag 目录 ∪ main 分支目录），旧版这里没认它们，于是列表上
 * 直接露出英文原值 `tag` / `branch`（D1）。`official` 是官方目录并进来的定时任务
 * 条目（`category: scheduled_task`），角标要画「官方」—— 官方条目装的是仓库最新
 * Release，来源不写清用户会以为它和 `index.json` 里那几条一样来自自建目录。
 */
function sourceLabel(source: string): string {
  if (!source) return ''
  if (source === 'tag') return t('版本目录')
  if (source === 'branch') return t('主分支')
  if (source === 'remote') return t('远端源')
  if (source === 'builtin') return t('内置')
  if (source === 'local') return t('本地')
  if (source === 'official') return t('官方')
  if (source === 'registry' || source === 'store') return t('插件源')
  return source
}

/** 和 `.fc-btn:disabled` 同一套观感（0.48 透明度），但按钮仍可点 —— 点了去登录。 */
const LOCKED_BUTTON_STYLE = { opacity: 0.48, cursor: 'not-allowed' } as const

export function PluginStoreView({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<PluginStoreItem[]>([])
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<PluginStoreFailure | null>(null)
  /**
   * 当前来源。默认落在**提供商插件**：这一栏是本轮新补的，也是用户从桌面端过来
   * 最先找的东西；定时任务插件商店仍在同一个分段控件里，一点就切回去。
   */
  const [source, setSource] = useState<PluginSource>('provider')
  /** 提供商插件栏里打开的详情（null = 列表态）。它只用来画标题与决定返回键行为。 */
  const [providerDetailName, setProviderDetailName] = useState<string | null>(null)
  /** 顶部刷新按钮 → 提供商插件栏重拉目录（计数器变一次拉一次）。 */
  const [providerReload, setProviderReload] = useState(0)
  /** 返回键 → 提供商插件栏清掉选中项回到列表（计数器变一次清一次）。 */
  const [providerReset, setProviderReset] = useState(0)
  /** 用量采集栏（服务器侧 local-collectors）：详情标题 / 刷新 / 返回与提供商插件同一套。 */
  const [collectorDetailName, setCollectorDetailName] = useState<string | null>(null)
  const [collectorReload, setCollectorReload] = useState(0)
  const [collectorReset, setCollectorReset] = useState(0)
  /**
   * 远端源这一跳的失败原因（服务端 `remoteError`）。
   *
   * 与 `listError` 是两件事：远端挂了不等于商店挂了 —— 服务端会退回本地 /
   * 内置 / 上次成功的缓存，条目照样有。所以这里只画**一行**提示，不占据整个
   * 列表区，也不提供「重试」（刷新按钮本来就在，且远端有 10 分钟缓存）。
   *
   * 三个字段是一组：
   *   · `remoteError` —— 失败原因（空串 = 这一跳没失败）；
   *   · `remotePartial` —— 那一轮「有候选成功、也有候选失败」，条目正是远端来的；
   *   · `remoteUrl` —— 生效 / 成功的那条地址，提示行尾带上它（D11）。
   */
  const [remoteError, setRemoteError] = useState('')
  const [remotePartial, setRemotePartial] = useState(false)
  const [remoteUrl, setRemoteUrl] = useState('')
  /**
   * 本地 `index.json` 在、但读不到 / 坏 JSON 的原因（服务端 `localError`）。
   *
   * 与「文件不存在」分开：那种情况服务端回落内置目录、不带这个字段，界面照常
   * 列条目；这一条要单独说一句「本地目录无法解析」，否则用户对着已经放好的文件
   * 反复看到「把 index.json 放进去」（D5）。
   */
  const [localError, setLocalError] = useState('')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<PluginStoreDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<PluginStoreFailure | null>(null)

  const [busy, setBusy] = useState<BusyState>(null)
  const [actionError, setActionError] = useState<PluginStoreFailure | null>(null)
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null)
  const [readmeOpen, setReadmeOpen] = useState(false)
  /**
   * 写权限 = 面板会话 || `role=admin` 的网关 Key —— 与网关 `may_write` 同一口径。
   * 判定本身（`GET /api/keys` 探测 + 60 秒内存缓存）在 `core/plugin-store.ts::resolveCanWrite`，
   * 这里只负责进店时触发一次；探测没回来时按钮先按不可写画，多灰几秒好过让 user Key 点出 403。
   *
   * `useStore()` 这行是为了「登录后自己亮回来」：登录成功会触发 `store.refresh`，
   * 面板会话随之出现，置灰的按钮要跟着解锁，不能等用户退出商店再重进。
   */
  const { server, profiles, profilesActiveId } = useStore()
  const sessionReady = hasPanelSession()
  /** null = 还没判完；false 才是「判过了，不能写」。 */
  const [writable, setWritable] = useState<boolean | null>(null)

  useEffect(() => {
    if (sessionReady) {
      setWritable(true)
      return
    }
    let cancelled = false
    void resolveCanWrite()
      .then(next => {
        if (!cancelled) setWritable(next)
      })
      .catch(() => {
        // 数据层已把失败收口成「不可写」；这里再兜一次，免得探测函数自己坏掉时按钮永远灰着。
        if (!cancelled) setWritable(false)
      })
    return () => {
      cancelled = true
    }
  }, [sessionReady, server?.id])

  const canWrite = sessionReady || writable === true
  const locked = !canWrite
  /**
   * 判定还没回来。这时按钮已经是灰的，但不能点着去登录 —— 对方可能是 `role=admin`
   * 的 Key 用户，判定一回来按钮就亮，点一下等于白跳一次登录页。
   */
  const probing = !sessionReady && writable === null

  /** 运行环境：按当前网关系统信息与本机接入形态区分手机本机与远程桌面网关。 */
  const [gatewayOs, setGatewayOs] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    setGatewayOs(undefined)
    void fetchGatewaySystemInfo(controller.signal)
      .then(info => {
        if (!controller.signal.aborted) setGatewayOs(info.runtime?.os ?? null)
      })
      .catch(() => {
        if (!controller.signal.aborted) setGatewayOs(null)
      })
    return () => controller.abort()
  }, [server?.id, server?.base])
  const activeProfile = profiles.find(profile => profile.id === profilesActiveId)
  const storeEnvironment: StoreEnvironment = classifyStoreEnvironment({
    packaged: isPackaged(),
    nativePlatform: nativePlatform(),
    gatewayBase: server?.base || activeServer()?.base || '',
    activeProfileKind: activeProfile?.kind ?? null,
    gatewayOs,
  })

  /**
   * 网关是不是**还没有管理员账号**（首启）。
   *
   * `null` = 还不知道（读不到状态、或不需要这条信息）。只在「判定为不可写」之后
   * 才去问 —— 可写说明已经有管理员会话 / 管理员 Key，注册状态对界面没有影响。
   * 读失败保持 `null`：把未知画成「首启」会误导已经有账号的用户。
   */
  const [gatewayRegistered, setGatewayRegistered] = useState<boolean | null>(null)

  useEffect(() => {
    if (!locked || probing) {
      setGatewayRegistered(null)
      return
    }
    let cancelled = false
    void panelStatus()
      .then(status => {
        if (cancelled) return
        setGatewayRegistered(typeof status.registered === 'boolean' ? status.registered : null)
      })
      .catch(() => {
        if (!cancelled) setGatewayRegistered(null)
      })
    return () => {
      cancelled = true
    }
  }, [locked, probing, server?.id])

  /** id → 权限清单。目录带来的直接用，没带的靠补读填。 */
  const [permissionsById, setPermissionsById] = useState<Record<string, PluginStoreItem['permissions']>>({})
  const probedRef = useRef<Set<string>>(new Set())

  const selectedItem = selectedId ? items.find(item => item.id === selectedId) || null : null

  /* ─── 目录 ───────────────────────────────────────────── */

  /**
   * 当前这一发目录请求的取消开关。
   *
   * 由 `loadCatalog` 自己持有（而不是 effect 里建一个）：刷新按钮、动作成功后的
   * 重拉、超时重发都会发起新的请求，旧的那一发必须被 abort —— 否则两发竞速，
   * 后回来的那发会盖掉先回来的结果。
   */
  const catalogAbort = useRef<AbortController | null>(null)

  const loadCatalog = useCallback(async () => {
    catalogAbort.current?.abort()
    const controller = new AbortController()
    catalogAbort.current = controller
    setLoading(true)
    setListError(null)
    try {
      let snapshot: PluginCatalogSnapshot
      try {
        snapshot = await fetchPluginCatalogSnapshot(controller.signal)
      } catch (error) {
        if (isAbort(error) || controller.signal.aborted) return
        const failure = describePluginStoreError(error)
        if (failure.kind !== 'catalog-timeout') throw error
        /**
         * 弱网下第一发超时（D8）：按「远端超时」处理 —— **立刻重发一次**。
         * 服务端那一轮已经把失败 / 超时的远端候选记进 60 秒负缓存，重发通常直接
         * 拿到「本地 + 内置」条目并附一行远端提示，而不是让人一直转圈。
         * 第二发还超时才落到下面的 `listError`（带「重试」按钮），不再无限挂着。
         */
        snapshot = await fetchPluginCatalogSnapshot(controller.signal)
      }
      if (controller.signal.aborted) return
      setItems(snapshot.items)
      setRemoteError(snapshot.remoteError)
      setRemotePartial(snapshot.remotePartial)
      setRemoteUrl(snapshot.remoteUrl)
      setLocalError(snapshot.localError)
    } catch (error) {
      if (isAbort(error)) return
      // 整个目录接口失败（网关不通 / 版本没有商店接口 / 连超时都没等到）时不再谈
      // 远端那一跳与本地目录：三行错误叠在一起只会让人以为有三个问题。
      setRemoteError('')
      setRemotePartial(false)
      setRemoteUrl('')
      setLocalError('')
      setListError(describePluginStoreError(error))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadCatalog()
    return () => {
      catalogAbort.current?.abort()
    }
  }, [loadCatalog])

  /**
   * 目录的最新快照。
   *
   * 详情 effect 只以 `selectedId` 为依赖（目录一刷新就重读详情会和服务端多打一轮），
   * 但详情回来时要拿目录里的 `source` 兜底，所以走 ref 取当次最新值，不进依赖数组。
   */
  const itemsRef = useRef<PluginStoreItem[]>([])
  useEffect(() => {
    itemsRef.current = items
  }, [items])

  /* ─── 详情 ───────────────────────────────────────────── */

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      setDetailError(null)
      setDetailLoading(false)
      setReadmeOpen(false)
      // 「确认卸载」是挂在某个条目上的二次确认；退回列表（含卸载成功后自动退回）
      // 时不清，下次点进同一个插件会直接看到红色「确认卸载」，把一次误触留在那里。
      setConfirmUninstall(null)
      return
    }
    const controller = new AbortController()
    setDetailLoading(true)
    setDetailError(null)
    setActionError(null)
    setConfirmUninstall(null)
    setReadmeOpen(false)
    void fetchPluginDetail(selectedId, controller.signal)
      .then(next => {
        if (controller.signal.aborted) return
        // 详情接口不带 `source`（只有目录带）。不补一下，列表上写的「本地」会在详情里
        // 凭空消失，看起来像两个数据源。用当前条目的来源兜住。
        const fallbackSource = itemsRef.current.find(item => item.id === next.id)?.source || ''
        setDetail({ ...next, source: next.source || fallbackSource })
        if (next.permissions.length > 0) {
          setPermissionsById(prev => ({ ...prev, [next.id]: next.permissions }))
        }
      })
      .catch(error => {
        if (isAbort(error) || controller.signal.aborted) return
        setDetailError(describePluginStoreError(error))
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })
    return () => controller.abort()
  }, [selectedId])

  /* ─── 权限补读 ───────────────────────────────────────── */

  useEffect(() => {
    const targets = items
      .filter(item => item.permissions.length === 0 && !probedRef.current.has(item.id))
      .slice(0, PERMISSION_PROBE_LIMIT)
    if (targets.length === 0) return

    const controller = new AbortController()
    let cancelled = false
    const queue = [...targets]

    const worker = async (): Promise<void> => {
      for (;;) {
        const next = queue.shift()
        if (!next || cancelled) return
        probedRef.current.add(next.id)
        try {
          const fetched = await fetchPluginDetail(next.id, controller.signal)
          if (cancelled) return
          if (fetched.permissions.length > 0) {
            setPermissionsById(prev => ({ ...prev, [fetched.id]: fetched.permissions }))
          }
        } catch {
          // 补读只为列表角标：失败就退回「详情里再看」，不弹错误、不打断列表。
        }
      }
    }

    void Promise.all(
      Array.from({ length: PERMISSION_PROBE_CONCURRENCY }, () => worker()),
    )
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [items])

  /* ─── 动作 ───────────────────────────────────────────── */

  const runAction = async (kind: ActionKind, item: PluginStoreItem): Promise<void> => {
    if (busy) return
    setBusy({ id: item.id, kind })
    setActionError(null)
    try {
      if (kind === 'install') {
        await installPlugin(item.id, item.version || undefined)
        store.toast(t('已安装 {name}', { name: item.name }), 'success')
      } else if (kind === 'update') {
        await updatePlugin(item.id)
        store.toast(t('已更新 {name}', { name: item.name }), 'success')
      } else if (kind === 'rollback') {
        await rollbackPlugin(item.id)
        store.toast(t('已回滚 {name}', { name: item.name }), 'success')
      } else {
        await uninstallPlugin(item.id)
        store.toast(t('已卸载 {name}', { name: item.name }), 'success')
      }
      setConfirmUninstall(null)
      await loadCatalog()
      if (selectedId === item.id) {
        const refreshed = await fetchPluginDetail(item.id).catch(() => null)
        if (refreshed) setDetail(refreshed)
      }
    } catch (error) {
      if (isAbort(error)) return
      // 动作失败要说清「哪一步、哪个插件、为什么」：网关把「激活失败并回滚」也报
      // 400，用通用 4xx 文案（「无法接受这次请求，请刷新后重试」）会把人引到刷新上，
      // 而真实原因（例如包没导出 `a2a_abi_version`）只写在下面那行详情里。
      // A2A-MOBILE-STORE-FIX: 任务插件共享错误去重，不套用 Magpie 运行时判断。
      const name = item.name || item.id
      const failure = installFeedback(describePluginStoreActionError(error, kind, name), kind, name, t)
      setActionError(failure)
      /**
       * 同一句话只说一遍。
       *
       * 失败时详情里会在动作按钮正下方画一块红色错误（含服务端原文与「去登录」
       * 按钮），再弹一条顶部红条就是真机上看到的「同一句话出现两次」——
       * `已安装 usage-digest 的 1.0.0 版本；…` 上面一条、下面一条。
       * 红块是持久的、信息更全，详情打开时以它为准；只有详情没打开（动作没有
       * 落点可画）时才退回头条提示。`ProviderPluginsSection` 用同一条判断。
       */
      if (selectedId !== item.id) store.toast(failure.message, 'danger')
    } finally {
      setBusy(null)
    }
  }

  /* ─── 会话：去登录 ───────────────────────────────────── */

  /**
   * 唯一的登录入口就是 `AuthGateView`（`authLost` 非空时整页显示）。
   * 先把商店这层覆盖层关掉，再切过去，避免登录页压在商店下面。
   */
  const goLogin = () => {
    store.closeSheet()
    store.setAuthLost('login')
  }

  /**
   * 写操作按钮的公共属性：锁定（判定为不可写）时保持禁用观感、但仍可点击 ——
   * 点击不是执行动作，而是把人送到登录页；探测未返回时点击给一句说明（见 `probing`）。
   *
   * 返回形状与 `ProviderPluginsSection` 的 `ProviderWriteProps` 同一份，
   * 两类插件（提供商 / 定时任务）共用这条口径，不各写一套。
   */
  const writeProps = (action: () => void): ProviderWriteProps => {
    if (!locked) return { onClick: action }
    return {
      // 探测期按钮已经是灰的，但还没判完「是不是 admin Key」：这时跳登录页可能白跳
      // （admin Key 用户一进来就有写权限）。给一句 toast 说明为什么点了没反应，
      // 比一个完全不响的按钮好 —— 否则用户会以为界面卡死。
      onClick: probing ? () => store.toast(t('正在确认写权限…')) : goLogin,
      'aria-disabled': true as const,
      style: LOCKED_BUTTON_STYLE,
    }
  }

  /**
   * 用户主动打开的注册页。与 `goLogin` 的区别是**不带** `authLost`：注册是一条
   * 正常的路，取消得掉（`AuthGateView` 的 `onClose` → `store.dismissAuth()`）。
   */
  const createAdmin = () => {
    store.closeSheet()
    store.openAuth()
  }

  /**
   * 首启：网关还没有管理员账号（`registered === false`）。
   *
   * iOS 内嵌网关没有本机会话，`may_write` 只认 Owner / Admin，首启时按钮必然是灰的 ——
   * 这是**正确的安全取舍**，但「灰 + 去登录」读起来像「本机禁止安装」。这时「去登录」
   * 本来也无解（没账号可登），把动作换成直接进注册页。
   */
  const firstRun = locked && !probing && gatewayRegistered === false

  /**
   * 不可写时的说明条：写操作要管理员会话或管理员 Key，不是「权限不足」。
   *
   * 判定还没回来（`probing`）时先给一条「正在确认」：这段时间按钮已经是灰的，
   * 但**不是**「不可写」，写成「需要管理员 Key」等于先把 admin Key 用户冤一遍。
   */
  const renderSessionNotice = () => {
    if (!locked) return null
    if (probing) {
      return (
        <div className='fc-plugin-note' style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <GlyphIcon name='shield' size={14} />
          <span>{t('正在确认写权限…')}</span>
        </div>
      )
    }
    return (
      <div
        className='fc-plugin-note'
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <GlyphIcon name='shield' size={14} />
          {firstRun
            ? t('这个网关还没有管理员账号，创建后即可安装插件')
            : t('需要管理员会话或管理员 Key')}
        </span>
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          onClick={firstRun ? createAdmin : goLogin}
        >
          {firstRun ? t('还没有管理员账号 · 立即创建') : t('去登录')}
        </button>
      </div>
    )
  }

  /* ─── 渲染：权限角标 ─────────────────────────────────── */

  const permissionCountOf = (item: PluginStoreItem): number => {
    const known = permissionsById[item.id]
    return (known || item.permissions).length
  }

  /**
   * 权限角标：**「读不出来」优先于「几项」**。
   *
   * ── 为什么这一条排在数量前面 ──────────────────────────────────
   * 服务端在包内清单读不出来时给 `permissionsUnverified: true` + 空 `permissions`。
   * 旧版把这一态当成「零权限」，于是列表画成「没有权限角标」、详情写「这个插件
   * 没有声明任何权限」—— 与安全默认值正好相反（D2）。空数组配 `true` 时必须说
   * 「权限未核对」，而且不能被后面补读到的详情权限盖掉这一句。
   */
  const renderPermissionBadge = (item: PluginStoreItem, compact: boolean) => {
    if (item.permissionsUnverified) {
      return (
        <span className={`fc-plugin-perm-chip ${compact ? 'is-compact' : ''}`}>
          <GlyphIcon name='alert' size={compact ? 11 : 12} />
          <span>{t('权限未核对')}</span>
        </span>
      )
    }
    const count = permissionCountOf(item)
    if (count === 0) return null
    return (
      <span className={`fc-plugin-perm-chip ${compact ? 'is-compact' : ''}`}>
        <GlyphIcon name='shield' size={compact ? 11 : 12} />
        <span>{t('{count} 项权限', { count })}</span>
      </span>
    )
  }

  /* ─── 渲染：列表 ─────────────────────────────────────── */

  /**
   * 远端源的一行提示。
   *
   * 只在「远端这一跳失败、但目录还有内容」时出现 —— 远端不可用不是致命错误：
   * 服务端已经退回本地目录 / 内置目录 / 上次成功的缓存。用中性提示条而不是
   * 红色错误块，因为它不阻断任何操作；`remoteError` 的原文（含超时 / 404 /
   * 地址被拒等具体原因）原样展示，翻译不了的细节交给用户自己看。
   *
   * ── 三种形态（D4 / D11）────────────────────────────────────
   *   · 部分候选失败（`remotePartial`）—— 列出的条目**正是成功的那条远端给的**，
   *     说「远端源不可用」会和自己下面的列表打脸；
   *   · 全失败 —— 才是「远端源不可用」；
   *   · 行尾带 `remoteUrl` —— 让人知道到底在拉哪个目录（有多个候选时尤其重要）。
   */
  const renderRemoteNotice = () => {
    if (!remoteError) return null
    let text: string
    if (remotePartial) {
      text = remoteUrl
        ? t('部分远端候选失败：{error}（源：{url}）', { error: remoteError, url: remoteUrl })
        : t('部分远端候选失败：{error}', { error: remoteError })
    } else {
      text = remoteUrl
        ? t('远端源不可用：{error}（源：{url}）', { error: remoteError, url: remoteUrl })
        : t('远端源不可用：{error}', { error: remoteError })
    }
    return (
      <div className='fc-plugin-note' style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <GlyphIcon name='alert' size={14} />
        <span>{text}</span>
      </div>
    )
  }

  /**
   * 本地目录坏掉的一行提示（D5）。
   *
   * 服务端只在「文件在、但读不到 / 不是合法 JSON / 缺 plugins 数组」时给
   * `localError`；文件不存在是「没配置」，不带这个字段。两句必须分开：
   * 前者让用户改内容，后者才让用户放文件。
   */
  const renderLocalNotice = () =>
    localError ? (
      <div className='fc-plugin-note' style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <GlyphIcon name='alert' size={14} />
        <span>{t('本地目录无法解析：{error}', { error: localError })}</span>
      </div>
    ) : null

  const renderList = () => {
    if (listError) {
      return (
        <EmptyBlock
          icon='alert'
          title={listError.message}
          description={listError.detail || undefined}
          action={
            isRetriableFailure(listError) ? (
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={loading}
                onClick={() => void loadCatalog()}
              >
                {t('重试')}
              </button>
            ) : null
          }
        />
      )
    }
    if (loading && items.length === 0) {
      return <EmptyBlock icon='cube' title={t('正在读取插件目录…')} />
    }
    /**
     * 三态在这里分开：
     *   · 空目录（200 + `plugins: []`）—— 网关确实没配置任何插件，给「放什么、放哪里」；
     *   · 目录缺失 / 内置回落 —— 服务端已回落到内置目录，`items` 非空，正常列表；
     *   · HTTP 错误 —— 上面 `listError` 分支（catalog 的 404 是 `catalog-missing`，
     *     不会显示「插件不存在或已下架」）。
     * 空态文案不再说「网关还没有公布任何可安装的插件」：手机端读的是网关容器里的
     * 目录文件，用户要做的动作是「把文件放进去」，而不是等网关公布。
     * 远端源上线后手机端默认就有目录（服务端默认指本仓库的商店目录），所以这一段
     * 只在**远端与本地都空**时出现。
     *
     * 本地文件坏了时（`localError`）空态的说明要换一句：文件其实在，让人再放一次
     * 只会让他对着同一个文件反复试（D5）。
     */
    if (items.length === 0) {
      return (
        <>
          {renderRemoteNotice()}
          {renderLocalNotice()}
          <EmptyBlock
            icon='cube'
            title={t('商店目录还是空的')}
            description={
              localError
                ? t('本地 index.json 在，但内容无法解析；改好它再刷新')
                : t('把插件包与 index.json 放到网关的 plugin-store 目录')
            }
            action={
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                onClick={() => void loadCatalog()}
              >
                {t('刷新')}
              </button>
            }
          />
        </>
      )
    }
    return (
      <>
        {renderRemoteNotice()}
        {renderLocalNotice()}
        <ListGroup>
        {items.map(item => {
          const pending = busy && busy.id === item.id ? busy.kind : null
          const runtime = classifyAuxiliaryRuntime(item, storeEnvironment)
          return (
            <button
              key={item.id}
              type='button'
              className='fc-plugin-row'
              onClick={() => setSelectedId(item.id)}
            >
              <div className='fc-plugin-row-head'>
                <span className='fc-plugin-row-name'>{item.name}</span>
                {item.version ? <span className='fc-plugin-row-version'>v{item.version}</span> : null}
                {/*
                  「已验证 / 未验证」只在**已安装**时画（D3）。
                  `verified` 是「已装包的签名状态」，未安装的条目必然是 false ——
                  旧版无条件画它，于是目录里每一行都挂着「未验证」，把「还没装」
                  说成「签名有问题」。三态：已装且签名 / 已装未签名 / 未安装（不画）。
                */}
                {item.installed ? (
                  item.verified ? (
                    <TonalChip tone='success'>{t('已验证')}</TonalChip>
                  ) : (
                    <TonalChip>{t('未验证')}</TonalChip>
                  )
                ) : null}
              </div>
              {item.summary ? <div className='fc-plugin-row-summary'>{item.summary}</div> : null}
              <div className='fc-plugin-note'>{t('运行兼容：{detail}', { detail: t(runtime.detail) })}</div>
              <div className='fc-plugin-row-foot'>
                {renderPermissionBadge(item, true)}
                {item.source ? (
                  <span className='fc-plugin-row-source'>{sourceLabel(item.source)}</span>
                ) : null}
                <TonalChip tone={runtime.tone === 'blocked' ? 'warning' : 'neutral'}>{t(runtime.label)}</TonalChip>
                <span className='fc-plugin-row-state'>
                  {pending ? (
                    <span className='fc-plugin-pending'>{busyLabel(pending)}</span>
                  ) : item.updateAvailable && item.installedVersion ? (
                    <TonalChip tone='primary'>
                      {t('可更新 {from} → {to}', {
                        from: item.installedVersion,
                        to: item.version || '—',
                      })}
                    </TonalChip>
                  ) : item.installed ? (
                    <TonalChip tone='success'>
                      {item.installedVersion
                        ? t('已安装 {version}', { version: item.installedVersion })
                        : t('已安装')}
                    </TonalChip>
                  ) : (
                    <span className='fc-plugin-row-installable'>{t('可安装')}</span>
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
    const item = detail || selectedItem
    if (!item) return <EmptyBlock icon='cube' title={t('插件已不在目录里')} />

    const permissions = (detail?.permissions.length ? detail.permissions : permissionsById[item.id]) || item.permissions
    /**
     * 包内清单读不出来：**「未核对」而不是「没有权限」**（D2）。
     *
     * 详情接口与目录接口同口径（服务端 `permissionsUnverified` 见
     * `plugin_host/store.rs::installed_permissions`）。用 `detail || selectedItem`
     * 取：详情还没回来时先按列表那条的说法画，不会先说「没有权限」再改成「未核对」。
     */
    const permissionsUnverified = Boolean((detail || item).permissionsUnverified)
    const readme = detail?.readme || ''
    const pending = busy && busy.id === item.id ? busy.kind : null
    const disabled = Boolean(busy)
    /** 没有回滚点就不要让「回滚」可点（D9）：服务端会回 409。 */
    const canRollback = Boolean(item.canRollback)
    const taskRuntime = classifyAuxiliaryRuntime(item, storeEnvironment)

    return (
      <>
        <div className='fc-plugin-hero'>
          <div className='fc-plugin-hero-head'>
            <span className='fc-plugin-row-name is-large'>{item.name}</span>
            {item.version ? <span className='fc-plugin-row-version'>v{item.version}</span> : null}
          </div>
          <div className='fc-plugin-hero-chips'>
            {/* 与列表同一口径（D3）：只有已安装的条目才有「签名状态」可谈。 */}
            {item.installed ? (
              item.verified ? (
                <TonalChip tone='success'>{t('已验证')}</TonalChip>
              ) : (
                <TonalChip>{t('未验证')}</TonalChip>
              )
            ) : null}
            {item.installed ? (
              <TonalChip tone='primary'>
                {item.installedVersion
                  ? t('已安装 {version}', { version: item.installedVersion })
                  : t('已安装')}
              </TonalChip>
            ) : null}
            {item.updateAvailable ? <TonalChip tone='warning'>{t('有新版本')}</TonalChip> : null}
            {item.source ? <TonalChip>{sourceLabel(item.source)}</TonalChip> : null}
          </div>
          {item.summary ? <div className='fc-plugin-hero-summary'>{item.summary}</div> : null}
          <div className='fc-plugin-note'>{t('兼容性：{detail}', { detail: t(taskRuntime.detail) })}</div>
        </div>

        {detailLoading ? (
          <div className='fc-plugin-note'>{t('正在读取插件详情…')}</div>
        ) : null}

        {detailError ? (
          <div className='fc-plugin-error'>
            <GlyphIcon name='alert' size={14} />
            <div>
              <div>{detailError.message}</div>
              {detailError.detail ? <div className='fc-plugin-error-detail'>{detailError.detail}</div> : null}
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
                  title={t('已经是最新版本')}
                >
                  {t('已是最新')}
                </button>
              )}
              {/*
                「回滚」只在**有回滚点**时可用（D9）。
                判据在服务端（安装记录里 `previous_version` 非空）：没有回滚点时
                回滚接口回 409，点了只会白跑一次并弹「插件状态已变化」。灰着并给出
                原因，比让人猜「为什么点了没反应」好。
              */}
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={disabled || !canRollback}
                title={canRollback ? undefined : t('没有可回滚的版本')}
                {...(canRollback ? writeProps(() => void runAction('rollback', item)) : {})}
              >
                {pending === 'rollback' ? t('回滚中…') : t('回滚')}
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
          ) : (
            <button
              type='button'
              className='fc-btn is-primary is-sm is-pill'
              disabled={disabled}
              {...writeProps(() => void runAction('install', item))}
            >
              {pending === 'install' ? t('安装中…') : t('安装')}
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
                  onClick={goLogin}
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
              {permissionsUnverified
                ? t('未核对')
                : permissions.length > 0
                  ? t('共 {count} 项', { count: permissions.length })
                  : t('未声明')}
            </span>
          </div>
          {permissionsUnverified ? (
            /*
              清单读不出来（D2）：这一句必须和「没有声明任何权限」分开写。
              空权限数组 + `permissionsUnverified` 的真实含义是「我们不知道它要
              什么」，把它画成「不需要权限」正好是安全默认值的反面。
            */
            <div className='fc-plugin-note'>
              {t('无法读取插件包内的权限清单，这个插件实际申请的权限未核对')}
            </div>
          ) : permissions.length === 0 ? (
            <div className='fc-plugin-note'>{t('这个插件没有声明任何权限')}</div>
          ) : (
            <>
              <div className='fc-plugin-note'>
                {t('以下是插件向宿主声明的能力标识，安装前逐条确认能接受。')}
              </div>
              <ul className='fc-plugin-perm-list'>
                {permissions.map(permission => (
                  <li key={permission.id} className='fc-plugin-perm-item'>
                    <span className='fc-plugin-perm-bullet'>
                      <GlyphIcon name='shield' size={12} />
                    </span>
                    <div className='fc-plugin-perm-body'>
                      {/* 能力标识本身（`http.v1` 这类）是服务端声明的原文，照抄不改写：
                          它是清单里逐字比对的那一项，翻译过的名字反而对不上号。 */}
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

        {readme ? (
          <div className='fc-plugin-readme-block'>
            <button
              type='button'
              className='fc-plugin-block-head is-button'
              onClick={() => setReadmeOpen(open => !open)}
            >
              <span className='fc-plugin-block-title'>
                <GlyphIcon name='terminal' size={14} />
                {t('说明文档')}
              </span>
              <span className='fc-plugin-block-count'>
                {readmeOpen ? t('收起') : t('展开')}
                <GlyphIcon name={readmeOpen ? 'chevron-down' : 'chevron-right'} size={13} />
              </span>
            </button>
            {readmeOpen ? (
              <div className='fc-plugin-readme'>{readme}</div>
            ) : (
              <div className='fc-plugin-readme is-clamped' onClick={() => setReadmeOpen(true)}>
                {readme}
              </div>
            )}
          </div>
        ) : null}

        <ListItem
          icon='cube'
          title={t('插件 ID')}
          subtitle={item.id}
          trailing={<span className='fc-mono'>{item.version ? `v${item.version}` : ''}</span>}
        />
      </>
    )
  }

  /* ─── 来源切换 ───────────────────────────────────────── */

  const sourceOptions = [
    { id: 'provider' as const, label: t('提供商插件') },
    { id: 'tasks' as const, label: t('定时任务插件') },
    { id: 'collectors' as const, label: t('用量采集') },
  ]

  /** 列表态 = 当前来源没有打开详情。分段控件只在列表态出现（详情页留给内容）。 */
  const atListLevel =
    source === 'provider'
      ? !providerDetailName
      : source === 'collectors'
        ? !collectorDetailName
        : !selectedId

  const changeSource = (next: PluginSource) => {
    if (next === source) return
    setSource(next)
    if (next === 'provider') {
      // 切回提供商插件时回到列表：别停在上一轮打开的那个插件上。
      setProviderDetailName(null)
      setProviderReset(token => token + 1)
    } else if (next === 'collectors') {
      setCollectorDetailName(null)
      setCollectorReset(token => token + 1)
    } else {
      setSelectedId(null)
    }
  }

  /**
   * 返回键：两层含义 —— 详情里返回列表，列表里关闭商店。
   * 两个来源各自的「选中项」状态不同（提供商插件在子组件里、定时任务在这里），
   * 所以这里按来源分派，而不是把两套状态合并成一个 id。
   */
  const goBack = () => {
    if (source === 'provider') {
      if (providerDetailName) {
        setProviderDetailName(null)
        setProviderReset(token => token + 1)
        return
      }
      onClose()
      return
    }
    if (source === 'collectors') {
      if (collectorDetailName) {
        setCollectorDetailName(null)
        setCollectorReset(token => token + 1)
        return
      }
      onClose()
      return
    }
    if (selectedId) setSelectedId(null)
    else onClose()
  }

  /**
   * 把「后退一级」交给返回键。
   *
   * ── 为什么压栈只能做一次 ────────────────────────────────────────
   * `goBack` 闭包着 `source` / `providerDetailName` / `selectedId`，每次渲染都是
   * 一个新函数。每渲染一次压一层会立刻把栈撑爆；更糟的是压实例的话，按返回键时
   * 跑的是**最早那一版**闭包（那时永远是「列表态」），一按就退出商店 —— 正是要修的
   * 那个 bug 换了个形状。所以这里压一个只读 ref 的稳定包装，ref 由下面的 effect
   * 每次渲染后刷新。
   */
  const goBackRef = useRef<() => void>(goBack)
  useEffect(() => {
    goBackRef.current = goBack
  })
  useEffect(() => pushBackHandler(() => goBackRef.current()), [])

  /** 顶部刷新：提供商插件栏重拉目录，定时任务商店重拉自己的目录。 */
  const refreshCurrent = () => {
    if (source === 'provider') setProviderReload(token => token + 1)
    else if (source === 'collectors') setCollectorReload(token => token + 1)
    else void loadCatalog()
  }

  const title =
    source === 'provider'
      ? providerDetailName || t('插件商店')
      : source === 'collectors'
        ? collectorDetailName || t('插件商店')
      : selectedItem || detail
        ? detail?.name || selectedItem?.name || t('插件商店')
        : t('插件商店')

  const scaffold = (
    <div className='fc-plugin-store-overlay'>
      <CommonScaffold
        title={title}
        onBack={goBack}
        actions={
          atListLevel ? (
            /*
              刷新按钮只在**真正的动作**进行中禁用（D8）。
              旧版写的是 `source === 'tasks' && loading`：目录请求一挂住（弱网、没有
              超时的旧实现），按钮就永远灰着 —— 用户既等不到列表，也刷不动。
              重发由 `loadCatalog` 自己 abort 上一发，所以刷新在加载中点是安全的。
            */
            <TonalIconButton
              icon='refresh'
              label={loading && source === 'tasks' ? t('读取中') : t('刷新')}
              disabled={Boolean(busy)}
              onClick={refreshCurrent}
            />
          ) : null
        }
      >
        {renderSessionNotice()}
        {atListLevel ? (
          <div className='fc-plugin-note' style={{ marginBottom: 8 }}>
            {t('运行位置：{environment}。{hint} 来源可信与运行时兼容分别判断，{note}', {
              environment: t(storeEnvironment.label),
              hint: t(storeEnvironment.hint),
              note: t(RUNTIME_COMPATIBILITY_NOTE),
            })}
          </div>
        ) : null}
        {atListLevel ? (
          <div className='fc-plugin-source-switch'>
            <SegmentedControl options={sourceOptions} value={source} onChange={changeSource} />
          </div>
        ) : null}
        {/*
          两个来源**都保持挂载**，只切显隐。
          切页签就卸载 `ProviderPluginsSection` 会连带丢掉三样东西：安装 / 轮询中的
          `busy`、文件安装的 `fileStage`、以及那个 `AbortController`（组件没了，
          没人 abort）。回来后按钮已恢复可点，用户再点一次安装就是**第二个写动作**，
          服务端只会回 409 —— 而真正在跑的那一次还在后台改磁盘。
          `hidden` 属性而非只写 `display:none`：它同时把子树移出可访问性树与 Tab 序，
          不会留下能被读屏 / 键盘够到的隐藏按钮。
        */}
        <div hidden={source !== 'provider'}>
          <ProviderPluginsSection
            reloadToken={providerReload}
            resetToken={providerReset}
            writeProps={writeProps}
            locked={locked}
            onGoLogin={goLogin}
            onDetailName={setProviderDetailName}
            environment={storeEnvironment}
          />
        </div>
        <div hidden={source !== 'collectors'}>
          <PluginCollectorsSection
            reloadToken={collectorReload}
            resetToken={collectorReset}
            writeProps={writeProps}
            locked={locked}
            onGoLogin={goLogin}
            onDetailName={setCollectorDetailName}
            environment={storeEnvironment}
          />
        </div>
        <div hidden={source !== 'tasks'}>
          {selectedId ? renderDetail() : renderList()}
        </div>
      </CommonScaffold>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(scaffold, document.body) : scaffold
}
