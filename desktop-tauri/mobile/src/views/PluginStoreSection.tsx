import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../core/i18n'
import { mergePluginStoreCounts } from '../core/plugin-counts'
import {
  describePluginStoreError,
  fetchPluginCatalog,
  type PluginStoreFailure,
  type PluginStoreItem,
} from '../core/plugin-store'
import { fetchProviderCatalogSnapshot, type ProviderPlugin } from '../core/provider-plugins'
import { store, useStore } from '../core/store'
import { ListGroup, ListItem, SectionHeader, TonalChip } from '../ui/components'
import { PluginsMissingSheet } from './PluginsMissingSheet'
import { PluginDiagnosticsSheet } from './PluginDiagnosticsSheet'

/**
 * 设置页「插件商店」入口。
 *
 * ── 为什么这里也要读一次目录 ────────────────────────────────────
 * 入口要显示「已装 N · 可更新 M」，而这两个数只有目录接口知道。读失败不能让
 * 设置页跟着出事：错误只落在这一行的副标题上，其它设置项照常可点。
 *
 * ── 为什么要同时读两套目录 ──────────────────────────────────────
 * 旧接口 `GET /api/plugin-store/catalog`（`fetchPluginCatalog`）只包含官方 WASM /
 * 定时任务目录 + 本地 index + builtin，**完全没有** Magpie 脚本插件、社区 wasm、
 * 自定义源。提供商插件的权威列表在 `fetchProviderCatalogSnapshot`（合并
 * `/api/plugins?scope=store` 与 `scope=installed`，带 `installed` / `updateAvailable`）。
 * 两发各自独立降级：任一份成功就用它算数，两份都失败才显示 `describePluginStoreError`。
 * 计数按 id 取并集（见 `core/plugin-counts.ts`），同一插件被两份同时报到不重复计。
 *
 * ── 什么时候重读 ────────────────────────────────────────────────
 * 三个时机：进设置页（挂载）、从商店返回（sheet 从有到无）、网关会话刷新
 * （`revision` 变化，比如切了服务器）。商店里的安装动作会改磁盘状态，返回时
 * 必须重读，否则入口上的数字会停在进店前。
 *
 * ── 404 要单独说 ────────────────────────────────────────────────
 * 网关还没实现旧接口时返回 404。但若另一份提供商目录读成功，仍有真实数字可显示；
 * 两份都失败时按 `describePluginStoreError` 归族，「catalog-missing」会说「当前网关
 * 版本还没有插件商店接口」。
 */
export function PluginStoreSection() {
  const { sheet, revision } = useStore()
  const [items, setItems] = useState<PluginStoreItem[]>([])
  const [providerPlugins, setProviderPlugins] = useState<ProviderPlugin[]>([])
  const [loadedOnce, setLoadedOnce] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<PluginStoreFailure | null>(null)
  const [missingAccounts, setMissingAccounts] = useState(0)
  const [missingOpen, setMissingOpen] = useState(false)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)
  /** 当前在途的目录读取 controller：每次新 load / 卸载都 abort 旧的。 */
  const loadControllerRef = useRef<AbortController | null>(null)
  /** 请求序号：即使旧请求已越过 abort 检查，也不允许过期结果覆盖新计数。 */
  const loadSeqRef = useRef(0)

  const load = useCallback(async (signal?: AbortSignal) => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    const legacyResult = fetchPluginCatalog(signal)
      .then(value => ({ ok: true as const, value }))
      .catch((failure: unknown) => ({ ok: false as const, failure }))
    const providerResult = fetchProviderCatalogSnapshot(signal)
      .then(value => ({ ok: true as const, value }))
      .catch((failure: unknown) => ({ ok: false as const, failure }))
    const [legacy, provider] = await Promise.all([legacyResult, providerResult])
    if (signal?.aborted || seq !== loadSeqRef.current) return
    const isAbort = (failure: unknown) =>
      failure instanceof DOMException && failure.name === 'AbortError'
    if (!legacy.ok && isAbort(legacy.failure)) return
    if (!provider.ok && isAbort(provider.failure)) return
    if (legacy.ok) setItems(legacy.value)
    if (provider.ok) {
      setProviderPlugins(provider.value.plugins)
      setMissingAccounts(provider.value.missingAccounts)
    }
    if (!legacy.ok && !provider.ok) {
      setError(describePluginStoreError(legacy.failure ?? provider.failure))
    } else {
      setError(null)
      setLoadedOnce(true)
    }
    setLoading(false)
  }, [])

  const startLoad = useCallback(() => {
    loadControllerRef.current?.abort()
    const controller = new AbortController()
    loadControllerRef.current = controller
    void load(controller.signal)
      .catch(() => {})
      .finally(() => {
        if (loadControllerRef.current === controller) loadControllerRef.current = null
      })
  }, [load])

  useEffect(() => {
    startLoad()
    return () => {
      loadControllerRef.current?.abort()
      loadControllerRef.current = null
    }
  }, [startLoad, revision])

  // 从商店返回（sheet 关掉）后重读一次：安装/卸载改的是服务端状态，
  // 入口上的「已装 / 可更新」必须跟着变。
  // 只在「打开过 → 关掉了」这一次变化上重读；挂载时不算（那时上面那条 effect
  // 已经读过一次，再来一次就是同一份数据的两个请求）。
  const storeOpen = sheet?.kind === 'plugin-store'
  const wasOpenRef = useRef(false)
  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = storeOpen
    if (!wasOpen || storeOpen) return
    startLoad()
  }, [storeOpen, startLoad])

  const counts = mergePluginStoreCounts(items, providerPlugins)
  const { installed, updatable } = counts
  const total = counts.total

  const subtitle = (() => {
    if (error) {
      if (error.kind === 'not-found') return t('当前网关版本还没有插件商店接口')
      return error.message
    }
    if (loading && total === 0) return t('正在读取插件目录…')
    if (total === 0) {
      return loadedOnce || !loading
        ? t('目录为空，点进来看网关公布了什么')
        : t('正在读取插件目录…')
    }
    return t('已装 {installed} · 可更新 {updatable}', { installed, updatable })
  })()

  return (
    <>
      <SectionHeader title={t('插件')} />
      <ListGroup>
        <ListItem
          icon='cube'
          title={t('插件商店')}
          subtitle={subtitle}
          trailing={
            <>
              {updatable > 0 ? (
                <TonalChip tone='warning'>{t('可更新 {count}', { count: updatable })}</TonalChip>
              ) : null}
              {installed > 0 ? (
                <TonalChip tone='success'>{t('已装 {count}', { count: installed })}</TonalChip>
              ) : null}
            </>
          }
          chevron
          onClick={() => store.openSheet({ kind: 'plugin-store' })}
        />
        {missingAccounts > 0 ? (
          <ListItem
            icon='alert'
            title={t('补全缺失插件（{count} 个账号缺失）', { count: missingAccounts })}
            subtitle={t('因插件缺失而暂未显示的账号')}
            trailing={<TonalChip tone='warning'>{t('缺失 {count}', { count: missingAccounts })}</TonalChip>}
            chevron
            onClick={() => setMissingOpen(true)}
          />
        ) : null}
        <ListItem
          icon='terminal'
          title={t('诊断信息')}
          subtitle={t('插件目录、当前平台、脚本运行时与操作状态')}
          chevron
          onClick={() => setDiagnosticsOpen(true)}
        />
      </ListGroup>

      <PluginsMissingSheet
        open={missingOpen}
        onClose={() => setMissingOpen(false)}
        onBack={() => setMissingOpen(false)}
        onChanged={() => {
          // 补全 / 关联成功后重读入口计数（账号恢复显示后缺失数会归零）。
          startLoad()
        }}
      />

      <PluginDiagnosticsSheet open={diagnosticsOpen} onClose={() => setDiagnosticsOpen(false)} />
    </>
  )
}
