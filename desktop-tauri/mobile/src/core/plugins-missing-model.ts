/**
 * 手机端「补全缺失插件」纯逻辑（对齐桌面 `ui-shared/plugins-batch-items.ts`）。
 *
 * 为什么移植而不是直接 import 桌面模块：
 *   `ui-shared/plugins-batch-items.ts` 运行期依赖 `plugins-script-display.ts`
 *   → `plugins-script-catalog.tsx`（含 JSX / React）与 `plugins-store.tsx`，手机端
 *   Vite 打包与 `node --test` 都不适合吃 .tsx；这里保留同一套判定（包 / 脚本 / 身份
 *   映射 / 别名关联 / 文件缺失修复），只依赖纯函数，便于单测。
 *
 * 数据形状：
 *   · `GET /api/plugins?scope=installed&icons=url` → packs / updates / operations /
 *     accountCounts / hiddenAccounts / scripts.packages / scripts.identities /
 *     scripts.updates / scripts.operation（本仓库服务端已全部返回）；
 *   · `GET /api/plugins?scope=store&icons=url` → catalog.plugins / communityWasmCatalog /
 *     customSources / scripts.recommendations。
 *   两发在 `core/plugins-missing.ts` 合并成同一个 payload；缺失字段这里一律容错。
 */

type Translate = (key: string, params?: Record<string, string | number>) => string
type Loose = Record<string, any>

export type PluginBatchAction = 'install' | 'update' | 'uninstall' | 'enable' | 'disable'

export type PluginAliasCandidate = {
  packageId: string
  name: string
  icon?: string | null
  original: string
  current: string
  sourceLabel: string
  active: boolean
}

export type PluginAliasBinding = {
  provider: HiddenAccountProviderLike
  candidates: PluginAliasCandidate[]
}

export type HiddenAccountProviderLike = {
  id: string
  label: string
  count: number
  reason: string
  packId?: string | null
  templateKey?: string | null
}

export type PluginBatchItem = {
  key: string
  kind: 'pack' | 'script' | 'task' | 'collector'
  id?: string
  name: string
  icon?: string | null
  version?: string | null
  latest?: string | null
  sourceLabel: string
  source?: string
  selector?: string
  providers: string[]
  installed: boolean
  enabled: boolean
  installable: boolean
  updatable: boolean
  enableable: boolean
  active: boolean
  reason?: string
  size?: number
  accounts: number
  required?: boolean
  pack?: Loose
  store?: Loose
  script?: Loose
  recommendation?: Loose
  /**
   * 脚本插件来源档位（`official` / `recommended` / `third-party`）。
   * 结构化字段，供信任二次确认判定使用，不从展示文案反推。
   */
  publisher?: 'official' | 'recommended' | 'third-party'
}

/** 缺失项里的脚本插件安装前是否需要信任二次确认（与 `needsScriptTrustConfirm` 同口径）。 */
export function missingItemNeedsScriptTrust(item: PluginBatchItem | null | undefined): boolean {
  if (!item || item.kind !== 'script') return false
  return item.publisher !== 'official' && item.publisher !== 'recommended'
}

/**
 * 按 `focusProvider` 聚焦缺失项：只保留与该提供商相关的 required / bindable / unresolved。
 * 过滤后为空就保持为空（不回落成全部缺失项），由界面显示「未找到与该提供商相关的缺失插件」。
 */
export function scopedMissingPlugins(
  missing: MissingPluginResult,
  focusProvider?: string,
): MissingPluginResult {
  const focus = (focusProvider || '').trim()
  if (!focus) return missing
  return {
    required: missing.required.filter(item => item.providers.includes(focus)),
    bindable: missing.bindable.filter(entry => entry.provider.id === focus),
    unresolved: missing.unresolved.filter(item => item.id === focus),
  }
}

export type MissingPluginResult = {
  required: PluginBatchItem[]
  bindable: PluginAliasBinding[]
  unresolved: HiddenAccountProviderLike[]
}

/** 「关联到已安装插件」选择器的一项：把隐藏账号的旧 provider id 重映射到某个已安装插件声明的 provider id。 */
export type AliasTargetOption = {
  /** 提交给 `POST /api/plugins/provider-alias` 的 `to`（目标 provider id）。 */
  value: string
  /** 选择器展示文案：`插件名 · provider id`。 */
  label: string
  pluginName: string
  /** 声明该 provider 的插件包 id（提交为 `packageId`，防止多个包声明同名 provider 时绑错）。 */
  packageId: string
  kind: PluginBatchItem['kind']
}

export type UnresolvedProviderSummary = {
  id: string
  label: string
  count: number
}

function obj(value: unknown): Loose {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Loose)
    : {}
}

function list(value: unknown): Loose[] {
  return Array.isArray(value) ? (value.filter(item => typeof item === 'object' && item !== null) as Loose[]) : []
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function bool(value: unknown): boolean {
  return value === true
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number(str(value)) || 0
}

const packSelectionKey = (id: string) => `pack:${id}`

function scriptSelectionKey(item: Loose): string {
  return str(item.id) ? `script:${str(item.id)}` : `recommendation:${recommendationKey(item)}`
}

function recommendationKey(item: Loose): string {
  return `${str(item.name)}|${str(item.source) || str(item.name)}`
}

/* ─── 图标 / 来源文案 ─────────────────────────────────────── */

function iconPath(value: unknown): string | undefined {
  const path = str(value)
  if (!path) return undefined
  if (path.startsWith('/plugins/') || path.startsWith('data:image/')) return path
  return undefined
}

export function storeProviderIds(item: Loose): string[] {
  const declared = (Array.isArray(item.providers) ? item.providers : [])
    .map((provider: unknown) => (typeof provider === 'string' ? str(provider) : str(obj(provider).id)))
    .filter(Boolean)
  if (declared.length) return declared
  const id = str(item.id)
  return id.startsWith('agent2api-wasm-') ? [id.slice('agent2api-wasm-'.length)] : []
}

function scriptPublisherOf(item: Loose): 'official' | 'recommended' | 'third-party' {
  const publisher = str(item.publisher)
  if (publisher === 'official' || publisher === 'recommended' || publisher === 'third-party') return publisher
  if (item.magpieOfficial === true) return 'official'
  return item.magpieRecommended === true ? 'recommended' : 'third-party'
}

function scriptSourceLabel(item: Loose, t: Translate): string {
  switch (scriptPublisherOf(item)) {
    case 'official':
      return t('Magpie 官方')
    case 'recommended':
      return t('Magpie 推荐')
    default:
      return t('Magpie 社区')
  }
}

function scriptRecommendations(scripts: Loose): Loose[] {
  const items: Loose[] = Array.isArray(scripts.recommendations)
    ? scripts.recommendations.map(obj)
    : obj(scripts.recommended) && Object.keys(obj(scripts.recommended)).length
      ? [obj(scripts.recommended)]
      : []
  return items.filter(item => {
    const kind = str(item.kind)
    return (!kind || kind === 'provider') && (item.providerVerified === true || (Array.isArray(item.providers) && item.providers.length > 0))
  })
}

function isRecommendationInstalled(item: Loose, packages: Loose[]): boolean {
  return packages.some(pack => {
    if (str(pack.name) !== str(item.name) || obj(pack.source).kind === 'local') return false
    if (obj(pack.source).kind === 'github') {
      return Boolean(str(item.repository) && str(obj(pack.source).repository).toLowerCase() === str(item.repository).toLowerCase())
    }
    if (obj(pack.source).kind === 'magpie') return scriptPublisherOf(item) !== 'third-party'
    return !str(item.source).startsWith('github:')
  })
}

function scriptPluginName(pack: Loose, recommended: Loose[]): string {
  return str(pack.displayName) || str(recommended.find(item => isRecommendationInstalled(item, [pack]))?.label) || str(pack.name)
}

function reinstallRequest(pack: Loose): { id: string; name: string; version: string } {
  const source = obj(pack.source)
  const name = source.kind === 'local'
    ? `file:${str(source.path)}`
    : source.kind === 'github'
      ? `github:${str(source.repository)}`
      : source.kind === 'magpie'
        ? `magpie:${str(pack.name)}`
        : str(pack.name)
  return {
    id: str(pack.id),
    name,
    version: source.kind === 'github' ? str(source.ref) : '',
  }
}

function scriptUnavailableReason(item: Loose, t: Translate): string {
  switch (str(item.unavailableReason)) {
    case '此插件不是提供商插件，当前无法安装':
      return t('此插件不是提供商插件，当前无法安装')
    case '仓库没有已提交的可加载入口，请等待作者发布构建产物':
      return t('仓库没有已提交的可加载入口，请等待作者发布构建产物')
    case '插件尚未声明有效版本，暂时无法安装':
      return t('插件尚未声明有效版本，暂时无法安装')
    case '插件尚未提供可下载的发布包':
      return t('插件尚未提供可下载的发布包')
    case '插件发布信息读取失败，请稍后刷新':
      return t('插件发布信息读取失败，请稍后刷新')
    default:
      return str(item.unavailableReason) || t('当前暂不可安装')
  }
}

function packSourceLabel(pack: Loose, t: Translate): string {
  const kind = str(obj(pack.source).kind)
  if (kind === 'community_wasm') return t('Agent2API 社区')
  if (kind === 'custom_source') return str(obj(pack.source).source_name) || t('自定义源')
  if (kind === 'github_repo') return t('GitHub 仓库')
  if (kind === 'local') return t('本地导入')
  return t('Agent2API 官方')
}

function storeSourceLabel(store: Loose, t: Translate): string {
  const kind = str(store.sourceKind)
  if (kind === 'community_wasm') return t('Agent2API 社区')
  if (kind === 'custom_source') return str(store.sourceName) || t('自定义源')
  return t('Agent2API 官方')
}

/* ─── 列表行（pluginBatchItems） ─────────────────────────── */

export function pluginBatchItems(payload: Loose | null, t: Translate): PluginBatchItem[] {
  if (!payload) return []
  const counts = obj(payload.accountCounts)
  const accountCount = (providers: string[]) =>
    providers.reduce((total, id) => total + num(counts[id]), 0)
  const packs = list(payload.packs)
  const catalogPlugins = list(obj(payload.catalog).plugins)
  const storeById = new Map(catalogPlugins.map(item => [str(item.id), item]))
  const updates = list(payload.updates)
  const updateById = new Map(updates.map(item => [str(item.id), item]))
  const installedPackIds = new Set(packs.map(pack => str(pack.id)))
  const activeOpIds = new Set(
    list(payload.operations)
      .filter(operation => operation.active === true)
      .map(operation => str(operation.id)),
  )
  const rows: PluginBatchItem[] = []
  for (const pack of packs) {
    const id = str(pack.id)
    if (!id) continue
    const store = storeById.get(id)
    const update = updateById.get(id)
    const providers = list(pack.providers).map(provider => str(provider.id)).filter(Boolean)
    const supported = str(pack.supportState) !== 'legacy_unsupported'
    const officialUpdate = !update || !str(update.sourceKind) || str(update.sourceKind) === 'official'
    rows.push({
      key: packSelectionKey(id),
      kind: 'pack',
      id,
      name: str(store?.name) || str(pack.name) || id,
      icon: iconPath(pack.icon) || iconPath(store?.icon),
      version: str(pack.version),
      latest: str(update?.latest) || null,
      sourceLabel: packSourceLabel(pack, t),
      providers,
      installed: true,
      enabled: bool(pack.enabled),
      installable: false,
      enableable: supported && bool(pack.entryPresent) && !str(pack.unavailableReason) && !bool(pack.updateRequired),
      updatable: officialUpdate && update?.available === true && !update?.error && !update?.repairing && supported,
      active: activeOpIds.has(id),
      size: num(obj(update?.asset).size) || undefined,
      accounts: accountCount(providers),
      pack,
      store,
    })
  }
  for (const store of catalogPlugins) {
    const id = str(store.id)
    if (!id) continue
    const category = str(store.category)
    if (category === 'scheduled_task' || category === 'local_collector') continue
    if (installedPackIds.has(id)) continue
    const platforms = list(store.platforms)
    const asset = platforms.find(platform => str(platform.target) === 'wasm32-unknown-unknown')
    const providers = storeProviderIds(store)
    const installable = Boolean(str(store.version) && asset && !store.error)
    rows.push({
      key: packSelectionKey(id),
      kind: 'pack',
      id,
      name: str(store.name) || id,
      icon: iconPath(store.icon),
      version: str(store.version),
      sourceLabel: storeSourceLabel(store, t),
      providers,
      installed: false,
      enabled: false,
      installable,
      enableable: false,
      updatable: false,
      active: activeOpIds.has(id),
      size: num(asset?.size) || undefined,
      reason: installable ? undefined : str(store.reason) || t('当前通道暂无可安装的版本'),
      accounts: accountCount(providers),
      store,
    })
  }
  const scripts = obj(payload.scripts)
  if (!Object.keys(scripts).length) return rows
  const recommendations = scriptRecommendations(scripts)
  const packages = list(scripts.packages)
  const recsByName = new Map<string, Loose[]>()
  for (const item of recommendations) {
    const name = str(item.name)
    const bucket = recsByName.get(name)
    if (bucket) bucket.push(item)
    else recsByName.set(name, [item])
  }
  const packagesByName = new Map<string, Loose[]>()
  for (const script of packages) {
    const name = str(script.name)
    const bucket = packagesByName.get(name)
    if (bucket) bucket.push(script)
    else packagesByName.set(name, [script])
  }
  const scriptUpdateById = new Map<string, Loose>()
  for (const item of list(obj(scripts.updates).updates)) {
    if (item.available === true) scriptUpdateById.set(str(item.id), item)
  }
  const scriptActive = obj(scripts.operation).active === true
  const icon = (value: unknown) => iconPath(value)
  for (const script of packages) {
    const id = str(script.id)
    if (!id) continue
    const providers = list(script.providers).map(provider => str(provider.id)).filter(Boolean)
    const update = scriptUpdateById.get(id)
    const matched = recsByName.get(str(script.name))?.find(item => isRecommendationInstalled(item, [script]))
    const reinstall = reinstallRequest(script)
    rows.push({
      key: scriptSelectionKey(script),
      kind: 'script',
      id,
      name: scriptPluginName(script, matched ? [matched] : []),
      icon: icon(script.icon),
      version: str(script.version),
      latest: str(update?.latest) || null,
      sourceLabel: scriptSourceLabel(script, t),
      source: reinstall.name,
      selector: reinstall.version,
      providers,
      installed: true,
      enabled: bool(script.enabled),
      installable: false,
      enableable: true,
      updatable: Boolean(update),
      active: scriptActive,
      accounts: accountCount(providers),
      script,
      publisher: scriptPublisherOf(script),
    })
  }
  for (const recommendation of recommendations) {
    const sameNamePacks = packagesByName.get(str(recommendation.name))
    if (sameNamePacks && isRecommendationInstalled(recommendation, sameNamePacks)) continue
    const providers = (Array.isArray(recommendation.providers) ? recommendation.providers : [])
      .map((provider: unknown) => str(provider))
      .filter(Boolean)
    const installable = recommendation.installable !== false
    rows.push({
      key: scriptSelectionKey(recommendation),
      kind: 'script',
      name: str(recommendation.label) || str(recommendation.name),
      icon: icon(recommendation.icon),
      version: str(recommendation.version),
      sourceLabel: scriptSourceLabel(recommendation, t),
      source: str(recommendation.source) || str(recommendation.name),
      selector: str(recommendation.selector) || str(recommendation.version),
      providers,
      installed: false,
      enabled: false,
      installable,
      enableable: false,
      updatable: false,
      active: scriptActive,
      reason: !installable ? scriptUnavailableReason(recommendation, t) : undefined,
      accounts: accountCount(providers),
      recommendation,
      publisher: scriptPublisherOf(recommendation),
    })
  }
  return rows
}

/* ─── 缺失项（missingPluginItems） ───────────────────────── */

function parseConflictOriginal(id: string): string | null {
  const match = /^(.+)-plugin(?:-[0-9a-f]{12})?$/.exec(id)
  if (!match) return null
  const base = match[1]
  return base.startsWith('magpie-custom-') ? base.slice('magpie-'.length) : base
}

function packageAliasesOf(pack: Loose): Record<string, string> {
  const aliases = obj(pack.providerAliases)
  if (Object.keys(aliases).length) return aliases as Record<string, string>
  return Object.fromEntries(
    list(pack.providers).map(provider => [str(provider.id), str(provider.id)]).filter(([id]) => Boolean(id)),
  )
}

function identityMatchesScriptRow(record: Loose, row: PluginBatchItem): boolean {
  if (row.kind !== 'script') return false
  const rec = row.recommendation
  if (str(record.repository) && str(rec?.repository)) {
    if (str(record.repository).toLowerCase() !== str(rec?.repository).toLowerCase()) return false
    return !str(record.name) || !str(rec?.name) || str(record.name) === str(rec?.name)
  }
  if (str(record.source) && row.source && str(record.source).toLowerCase() === row.source!.toLowerCase()) {
    return !str(record.name) || !str(rec?.name) || str(record.name) === str(rec?.name)
  }
  return Boolean(str(record.name) && str(rec?.name) && str(record.name) === str(rec?.name) && !str(record.repository))
}

export function missingPluginItems(
  payload: Loose | null,
  rows: PluginBatchItem[],
  t: Translate = key => key,
): MissingPluginResult {
  const hiddenAll = list(obj(payload?.hiddenAccounts).providers) as HiddenAccountProviderLike[]
  const hidden = hiddenAll.filter(item => item && (item.reason === 'not_installed' || item.reason === 'legacy_unsupported'))
  const missing = rows.filter(
    item => !item.installed || (item.pack?.entryPresent === false && item.pack?.enabled === true && item.pack?.supportState !== 'legacy_unsupported'),
  )
  const claimed = new Set<string>()
  const required: PluginBatchItem[] = []
  const bindable: PluginAliasBinding[] = []
  const counts = obj(payload?.accountCounts)
  const scripts = obj(payload?.scripts)
  const hasScripts = Object.keys(scripts).length > 0
  const recommendations = hasScripts ? scriptRecommendations(scripts) : []
  const packages = hasScripts ? list(scripts.packages) : []
  const identities = hasScripts && scripts.identities && typeof scripts.identities === 'object'
    ? (scripts.identities as Record<string, Loose>)
    : undefined
  const scriptActive = obj(scripts.operation).active === true

  const appendRequired = (row: PluginBatchItem, matched: HiddenAccountProviderLike[], repairFile = false) => {
    const existing = required.find(item => item.key === row.key)
    const selectedProviders = matched.map(item => item.id)
    matched.forEach(item => claimed.add(item.id))
    if (existing) {
      for (const id of selectedProviders) {
        if (!existing.providers.includes(id)) existing.providers.push(id)
      }
      existing.accounts += matched.reduce((sum, item) => sum + item.count, 0)
      return
    }
    const platforms = list(row.store?.platforms)
    const asset = platforms.find(platform => str(platform.target) === 'wasm32-unknown-unknown')
    required.push({
      ...row,
      required: true,
      providers: matched.length ? selectedProviders : row.providers,
      accounts: matched.reduce((sum, item) => sum + item.count, 0) || row.accounts,
      installable: repairFile
        ? Boolean(row.store && str(row.store.version) && asset && !row.store.error)
        : row.installable,
      reason: repairFile && !asset ? str(row.store?.reason) || undefined : row.reason,
    })
  }

  const toCandidate = (pack: Loose, original: string, current: string): PluginAliasCandidate => ({
    packageId: str(pack.id),
    name: scriptPluginName(pack, recommendations),
    icon: iconPath(pack.icon),
    original,
    current,
    sourceLabel: scriptSourceLabel(pack, t),
    active: scriptActive,
  })

  // 1. 优先按云同步带回的精确脚本包身份映射匹配（区分同原名的不同第三方脚本插件）。
  if (identities) {
    for (const item of hidden) {
      if (claimed.has(item.id)) continue
      const found = Object.entries(identities).find(([, record]) =>
        Object.values(obj(record?.aliases)).includes(item.id),
      )
      if (!found) continue
      const [pkgId, record] = found
      const entry = Object.entries(obj(record.aliases)).find(([, allocated]) => allocated === item.id)
      if (!entry) continue
      const [original] = entry
      const installed = packages.find(pack => str(pack.id) === pkgId)
      if (installed) {
        const aliases = packageAliasesOf(installed)
        const current = aliases[original] || str(list(installed.providers)[0]?.id) || original
        if (current !== item.id && num(counts[current]) === 0) {
          claimed.add(item.id)
          bindable.push({ provider: item, candidates: [toCandidate(installed, original, current)] })
        }
        continue
      }
      const catalogRow = missing.find(row => identityMatchesScriptRow(record, row))
      if (catalogRow) {
        appendRequired(catalogRow, [item])
      } else if (str(record.source)) {
        const source = str(record.source)
        const sourceLabel = source.startsWith('magpie:') ? t('Magpie 社区') : t('第三方')
        appendRequired(
          {
            key: `script:${pkgId}`,
            kind: 'script',
            id: pkgId,
            name: str(record.name) || str(record.repository) || item.label,
            sourceLabel,
            source,
            selector: str(record.selector),
            providers: [item.id],
            installed: false,
            enabled: false,
            installable: true,
            updatable: false,
            enableable: false,
            active: scriptActive,
            accounts: item.count,
            publisher: scriptPublisherOf(record),
          },
          [item],
        )
      }
    }
  }

  // 2. 常规按提供商 ID 匹配未安装的原生/WASM 包与商店脚本推荐。
  const ordered = missing.filter(item => item.kind === 'pack').concat(missing.filter(item => item.kind === 'script'))
  for (const row of ordered) {
    const matched = hidden.filter(item => !claimed.has(item.id) && row.providers.includes(item.id))
    const repairFile = row.pack?.entryPresent === false && row.pack?.enabled === true
    if (!matched.length && !repairFile) continue
    appendRequired(row, matched, repairFile)
  }

  // 3. 兼容旧版同步快照（不含 identities 元数据）：冲突改名后的隐藏账号列出同源候选。
  if (packages.length) {
    for (const item of hidden) {
      if (claimed.has(item.id)) continue
      const parsedOriginal = parseConflictOriginal(item.id)
      const candidates: PluginAliasCandidate[] = []
      for (const pack of packages) {
        const aliases = packageAliasesOf(pack)
        for (const [original, current] of Object.entries(aliases)) {
          if (current === item.id || num(counts[current]) > 0) continue
          if (original === parsedOriginal || original === item.id) {
            candidates.push(toCandidate(pack, original, current))
            break
          }
        }
      }
      if (candidates.length) {
        claimed.add(item.id)
        bindable.push({ provider: item, candidates })
      }
    }
  }

  return { required, bindable, unresolved: hidden.filter(item => !claimed.has(item.id)) }
}

/** 缺失插件涉及的账号数（required + bindable + unresolved）。 */
export function missingAccountsTotal(missing: MissingPluginResult): number {
  return (
    missing.required.reduce((total, item) => total + item.accounts, 0) +
    missing.bindable.reduce((total, item) => total + item.provider.count, 0) +
    missing.unresolved.reduce((total, item) => total + item.count, 0)
  )
}

/**
 * 「关联到已安装插件…」的候选列表。
 *
 * 后端 `bind_provider_alias` 要求目标 provider 由**已安装**插件声明（wasm 需 supported、
 * 脚本包含停用包），并且拒绝 `custom-` 前缀的自定义提供商；所以这里只取
 * `installed === true && providers.length > 0` 的行，逐 provider id 展开并按 id 去重
 * （保留首个声明它的插件包）。
 */
export function aliasTargetOptions(rows: PluginBatchItem[]): AliasTargetOption[] {
  const seen = new Set<string>()
  const options: AliasTargetOption[] = []
  for (const row of rows || []) {
    if (!row || row.installed !== true) continue
    if (!Array.isArray(row.providers) || row.providers.length === 0) continue
    for (const raw of row.providers) {
      const providerId = str(raw)
      if (!providerId || seen.has(providerId)) continue
      if (providerId.startsWith('custom-')) continue
      seen.add(providerId)
      const pluginName = str(row.name) || str(row.id) || providerId
      options.push({
        value: providerId,
        label: `${pluginName} · ${providerId}`,
        pluginName,
        packageId: str(row.id),
        kind: row.kind,
      })
    }
  }
  return options
}

/**
 * 从 `missingPluginItems` 结果（或 hiddenAccounts.providers 列表）提取 unresolved 项，
 * 归一化为 `{ id, label, count }`：label 缺省回落 id，按 id 去重。
 */
export function unresolvedProviderSummary(
  input: MissingPluginResult | HiddenAccountProviderLike[] | null | undefined,
): UnresolvedProviderSummary[] {
  const items: unknown[] = Array.isArray(input) ? input : list((input as MissingPluginResult | null | undefined)?.unresolved)
  const seen = new Set<string>()
  const out: UnresolvedProviderSummary[] = []
  for (const raw of items) {
    const item = obj(raw)
    const id = str(item.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const count = num(item.count)
    out.push({ id, label: str(item.label) || id, count: count > 0 ? count : 0 })
  }
  return out
}
