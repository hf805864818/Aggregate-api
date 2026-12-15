/**
 * 用量采集插件（local-collectors，服务端侧）的纯数据归一与判定。
 *
 * 数据来自 `GET /api/local-collectors`（`api/local_collectors.rs::list`）：
 *   { enabled, packs, store, updates, updatableCount }
 * 字段形状见 `core/local_direct/registry.rs::installed_packs_json` 与
 * `core/local_direct/store_remote.rs::store_snapshot_with_catalog_and_states`。
 *
 * 本文件零 import，单测直接跑 TS。所有读接口的容错原则：缺字段 / 类型不对
 * 一律回落安全默认值，不因旧网关少一个字段把整栏打崩。
 */

type Translate = (key: string, params?: Record<string, string | number>) => string

type RawObject = Record<string, unknown>

function isObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function flag(value: unknown): boolean {
  if (value === true) return true
  if (typeof value === 'string') {
    const lowered = value.trim().toLowerCase()
    return lowered === 'true' || lowered === '1' || lowered === 'yes'
  }
  return false
}

function count(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Number(text(value))
  return Number.isFinite(parsed) ? parsed : 0
}

export type CollectorDetectedRoot = {
  path: string
  kind: string
  kindLabel: string
  custom: boolean
  exists: boolean
}

export type LocalCollectorPack = {
  /** 采集器 id（`collector_id`，与服务端用量统计分组键一致）。 */
  id: string
  /** 包 id（安装在 `local-collectors/` 下的目录名，也是启用 / 卸载接口的 `id`）。 */
  packId: string
  name: string
  description: string
  version: string
  signed: boolean
  verified: boolean
  /** 归一后的来源枚举：official / community_wasm / custom_source / github_repo / local。 */
  sourceKind: string
  sourceName: string
  homepage: string
  iconUrl: string
  enabled: boolean
  detected: boolean
  detectedRoots: CollectorDetectedRoot[]
  requests: number
  totalTokens: number
  lastTs: number | null
  lastError: string
}

export type CollectorStoreItem = {
  id: string
  name: string
  description: string
  version: string
  icon: string
  downloads: number
  stars: number
  repository: string
  homepage: string
  page: string
  notes: string
  prerelease: boolean
  sourceKind: string
  sourceId: string
  sourceName: string
  installed: boolean
  updatable: boolean
  assetSize: number | null
}

export type CollectorUpdate = {
  id: string
  current: string
  latest: string
  notes: string
  page: string
  prerelease: boolean
  sourceKind: string
  sourceId: string
  sourceName: string
}

export type LocalCollectorsPayload = {
  enabled: boolean
  packs: LocalCollectorPack[]
  store: CollectorStoreItem[]
  updates: CollectorUpdate[]
  updatableCount: number
}

function normalizeSource(raw: unknown, sourceInfo: unknown): { kind: string; name: string } {
  const info = isObject(sourceInfo) ? sourceInfo : null
  const rawKind = info ? text(info.kind) : text(raw)
  const known = rawKind === 'official' || rawKind === 'community_wasm' || rawKind === 'custom_source' || rawKind === 'github_repo' || rawKind === 'local'
  const kind = known ? rawKind : 'local'
  const name = info ? text(info.source_name) || text(info.sourceName) : ''
  return { kind, name }
}

function normalizeRoots(raw: unknown): CollectorDetectedRoot[] {
  if (!Array.isArray(raw)) return []
  const roots: CollectorDetectedRoot[] = []
  for (const entry of raw) {
    if (!isObject(entry)) continue
    const path = text(entry.path)
    if (!path) continue
    roots.push({
      path,
      kind: text(entry.kind),
      kindLabel: text(entry.kindLabel),
      custom: flag(entry.custom),
      exists: entry.exists !== false,
    })
  }
  return roots
}

function normalizePack(raw: unknown): LocalCollectorPack | null {
  if (!isObject(raw)) return null
  const packId = text(raw.packId) || text(raw.id)
  if (!packId) return null
  const id = text(raw.id) || packId
  const source = normalizeSource(raw.source, raw.sourceInfo)
  const lastTsRaw = raw.lastTs
  const lastTs = typeof lastTsRaw === 'number' && Number.isFinite(lastTsRaw) && lastTsRaw > 0 ? lastTsRaw : null
  return {
    id,
    packId,
    name: text(raw.name) || packId,
    description: text(raw.description),
    version: text(raw.version),
    signed: flag(raw.signed),
    verified: flag(raw.verified),
    sourceKind: source.kind,
    sourceName: source.name,
    homepage: text(raw.homepage),
    iconUrl: text(raw.iconUrl) || text(raw.icon),
    enabled: flag(raw.enabled),
    detected: flag(raw.detected),
    detectedRoots: normalizeRoots(raw.detectedRoots),
    requests: count(raw.requests),
    totalTokens: count(raw.totalTokens),
    lastTs,
    lastError: text(raw.lastError),
  }
}

function normalizeStoreItem(raw: unknown): CollectorStoreItem | null {
  if (!isObject(raw)) return null
  const id = text(raw.id)
  if (!id) return null
  const asset = isObject(raw.asset) ? raw.asset : null
  const assetSize = asset ? count(asset.size) : 0
  return {
    id,
    name: text(raw.name) || id,
    description: text(raw.description),
    version: text(raw.version),
    icon: text(raw.icon),
    downloads: count(raw.downloads),
    stars: count(raw.stars),
    repository: text(raw.repository),
    homepage: text(raw.homepage),
    page: text(raw.page),
    notes: text(raw.notes),
    prerelease: flag(raw.prerelease),
    sourceKind: text(raw.sourceKind) || 'official',
    sourceId: text(raw.sourceId),
    sourceName: text(raw.sourceName),
    installed: flag(raw.installed),
    updatable: flag(raw.updatable),
    assetSize: assetSize > 0 ? assetSize : null,
  }
}

function normalizeUpdate(raw: unknown): CollectorUpdate | null {
  if (!isObject(raw)) return null
  const id = text(raw.id)
  if (!id) return null
  return {
    id,
    current: text(raw.current),
    latest: text(raw.latest),
    notes: text(raw.notes),
    page: text(raw.page),
    prerelease: flag(raw.prerelease),
    sourceKind: text(raw.sourceKind),
    sourceId: text(raw.sourceId),
    sourceName: text(raw.sourceName),
  }
}

/** `GET /api/local-collectors` → 归一后的负载（缺字段一律给空 / 默认）。 */
export function normalizeLocalCollectors(raw: unknown): LocalCollectorsPayload {
  const container = isObject(raw) ? raw : {}
  const packs = (Array.isArray(container.packs) ? container.packs : [])
    .map(normalizePack)
    .filter((item): item is LocalCollectorPack => item !== null)
  const store = (Array.isArray(container.store) ? container.store : [])
    .map(normalizeStoreItem)
    .filter((item): item is CollectorStoreItem => item !== null)
  const updates = (Array.isArray(container.updates) ? container.updates : [])
    .map(normalizeUpdate)
    .filter((item): item is CollectorUpdate => item !== null)
  const updatableCount = count(container.updatableCount) || updates.length
  return {
    enabled: container.enabled !== false,
    packs,
    store,
    updates,
    updatableCount,
  }
}

/** 来源标签：官方 / 社区 / 自定义源名 / GitHub 仓库 / 本地导入。 */
export function collectorSourceLabel(
  kind: string,
  sourceName: string,
  signed: boolean,
  t: Translate,
): string {
  if (kind === 'official') return t('官方')
  if (kind === 'community_wasm') return t('社区')
  if (kind === 'custom_source') return sourceName || t('自定义源')
  if (kind === 'github_repo') return t('GitHub 仓库')
  if (kind === 'local') return signed ? t('官方') : t('本地导入')
  return t('本地导入')
}

/** 已装包的来源桶（与桌面 `resolveInstalledSourceMeta` 同一分桶：官方 / 社区 / 自定义 / 本地）。 */
export function collectorSourceBucket(kind: string, signed: boolean): 'official' | 'community' | 'custom' | 'local' {
  if (kind === 'official') return 'official'
  if (kind === 'community_wasm') return 'community'
  if (kind === 'custom_source' || kind === 'github_repo') return 'custom'
  return signed ? 'official' : 'local'
}

/** 某已装包对应的可用更新（服务端 `updates[].id` 是包 id）。 */
export function collectorUpdateFor(
  payload: LocalCollectorsPayload | null,
  packId: string,
): CollectorUpdate | null {
  if (!payload) return null
  return payload.updates.find(item => item.id === packId) ?? null
}

export type CollectorStatus = 'disabled' | 'error' | 'running'

export function collectorStatus(pack: Pick<LocalCollectorPack, 'enabled' | 'lastError'>): CollectorStatus {
  if (!pack.enabled) return 'disabled'
  return pack.lastError ? 'error' : 'running'
}

/** 已存在的识别目录数（桌面卡片同口径：只数 `exists !== false` 的）。 */
export function collectorExistingRootCount(pack: Pick<LocalCollectorPack, 'detectedRoots'>): number {
  return pack.detectedRoots.filter(root => root.exists).length
}

/** 列表摘要：`已装 N · 可更新 M`。 */
export function collectorSummary(payload: LocalCollectorsPayload | null, t: Translate): string {
  if (!payload) return '—'
  return t('已装 {installed} · 可更新 {updatable}', {
    installed: payload.packs.length,
    updatable: payload.updatableCount,
  })
}

/** 列表页分桶：已装（按更新标记排序）与未装的商店条目。 */
export function splitCollectorStore(payload: LocalCollectorsPayload | null): {
  installedStore: CollectorStoreItem[]
  availableStore: CollectorStoreItem[]
} {
  const store = payload?.store ?? []
  return {
    installedStore: store.filter(item => item.installed),
    availableStore: store.filter(item => !item.installed),
  }
}
