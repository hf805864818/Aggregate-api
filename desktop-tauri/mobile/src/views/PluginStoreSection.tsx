import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../core/i18n'
import {
  describePluginStoreError,
  fetchPluginCatalog,
  type PluginStoreFailure,
  type PluginStoreItem,
} from '../core/plugin-store'
import { store, useStore } from '../core/store'
import { ListGroup, ListItem, SectionHeader, TonalChip } from '../ui/components'

/**
 * 设置页「插件商店」入口。
 *
 * ── 为什么这里也要读一次目录 ────────────────────────────────────
 * 入口要显示「已装 N · 可更新 M」，而这两个数只有目录接口知道。读失败不能让
 * 设置页跟着出事：错误只落在这一行的副标题上，其它设置项照常可点。
 *
 * ── 什么时候重读 ────────────────────────────────────────────────
 * 三个时机：进设置页（挂载）、从商店返回（sheet 从有到无）、网关会话刷新
 * （`revision` 变化，比如切了服务器）。商店里的安装动作会改磁盘状态，返回时
 * 必须重读，否则入口上的数字会停在进店前。
 *
 * ── 404 要单独说 ────────────────────────────────────────────────
 * 网关还没实现这条接口时返回 404。对它显示「插件不存在或已下架」会把人带偏，
 * 这里按「当前网关版本没有插件商店」来讲。
 */
export function PluginStoreSection() {
  const { sheet, revision } = useStore()
  const [items, setItems] = useState<PluginStoreItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<PluginStoreFailure | null>(null)

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    try {
      const next = await fetchPluginCatalog(signal)
      if (signal?.aborted) return
      setItems(next)
      setError(null)
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === 'AbortError') return
      if (signal?.aborted) return
      setError(describePluginStoreError(failure))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load, revision])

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
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [storeOpen, load])

  const installed = items.filter(item => item.installed).length
  const updatable = items.filter(item => item.updateAvailable).length

  const subtitle = (() => {
    if (error) {
      if (error.kind === 'not-found') return t('当前网关版本还没有插件商店接口')
      return error.message
    }
    if (loading && items.length === 0) return t('正在读取插件目录…')
    if (items.length === 0) return t('目录为空，点进来看网关公布了什么')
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
      </ListGroup>
    </>
  )
}