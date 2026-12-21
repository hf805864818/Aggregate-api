import { apiCall } from './client'
import { t } from './i18n'
import {
  describePluginStoreError,
  normalizePermissions,
  type PluginPermission,
  type PluginStoreFailure,
} from './plugin-store'
import { isEmbeddedScriptEngine, normalizeBunRuntime, sameScriptOperation, type ScriptOperation, type ScriptRuntimeState } from './plugins-bun-model'
import type { PluginStartupSnapshot } from '../../../ui-shared/plugin-startup'
import { countHiddenMissingAccounts, normalizePluginStartup } from './plugins-diagnostics'

/**
 * 提供商插件（Agent / 网页插件）—— 手机端数据层。
 *
 * ── 桌面端的那一栏，手机端原来一个都没有 ───────────────────────
 * 桌面「插件页」的**提供商插件**栏（`ui-islands/src/islands/plugins-gallery-pane.tsx`
 * + `plugins-page.tsx`）能浏览官方 / 社区 / 自定义源目录，并安装 / 更新 / 启停 / 卸载。
 * 手机端此前只有定时任务插件（`/api/plugin-store/*`），提供商插件完全没有入口 ——
 * 本模块把桌面那批接口接到手机，字段口径与桌面 `StorePlugin` / `PackSummary` /
 * `PluginUpdate` 一一对应（见 `ui-shared/plugins.ts`）。
 *
 * ── 服务端契约（`desktop-tauri/src-tauri/server/src/server/api/`）─────────
 *   GET  /api/plugins?scope=store&icons=url      → 目录三层：官方 / 社区 / 自定义源 + scripts 推荐目录
 *   GET  /api/plugins?scope=installed&icons=url  → 已装包（packs）+ 更新（updates）+ 操作（operations）+ 已装脚本（scripts.packages）
 *   GET  /api/plugins/progress                   → 安装 / 更新任务进度（`operations`）
 *   POST /api/plugins/install-from-release       { id }            → { operation }
 *   POST /api/plugins/update                     { id }            → { operation }
 *   POST /api/plugins/enable                     { id, enabled }  → 结果
 *   POST /api/plugins/uninstall                  { id }            → 结果
 *   POST /api/plugins/scripts/install            { source, version, trusted } → { operation }（Magpie 脚本）
 *   POST /api/plugins/scripts/change             { id, action: enable|remove, enabled? } → { operation }（Magpie 脚本启停 / 卸载）
 *
 * ── 为什么目录要读两发 ──────────────────────────────────────────
 * `scope=store` 只给目录（`catalog` / `communityWasmCatalog` / `customSources` /
 * `scripts`），**不带**已装状态与更新信息；`scope=installed` 反过来只保留「已装过的」
 * 目录条目与已装脚本包（`scripts.packages`）。
 * 界面上「能不能装」看目录、「装没装 / 是否启用」看已装清单 ——
 * 两条信息缺一条，列表就会把已装插件画成「可安装」，或者把可更新的画成最新。
 * 所以这里并发两发再按 id 合并，不让界面自己拼。
 *
 * ── Magpie 脚本插件 ─────────────────────────────────────────────
 * `scope=store` 的 `scripts.recommendations`（`script::snapshot_store`）是上游脚本
 * 生态的推荐目录（OpenCode / Pi / Magpie 提供商脚本，桌面端「Magpie 插件」栏同源），
 * 条目形状见 `script/catalog/types.rs::Entry::public()`。归一化成同一张列表，
 * `source` 标 `magpie`；安装 / 启停 / 卸载走 `/api/plugins/scripts/*`。
 *
 * ── 为什么不在前端判 `role=user` ────────────────────────────────
 * 读已经由网关放行（`http.rs::user_key_may_access` 对 `/api/plugins*` 的 GET 放行，
 * 与 `/api/plugin-store/*` 同款）；写仍要管理员会话或 `role=admin` 的 Key，判定复用
 * `plugin-store.ts::resolveCanWrite`，手机端不重复实现第二套。
 */

/* ─── 类型 ─────────────────────────────────────────────── */

/**
 * 条目来自哪一层目录 / 装自哪里。
 *
 * 取值直接对齐服务端 `PackInstallSource`（`core/plugin_host/install.rs`）与目录的
 * `sourceKind`（`ui-shared/plugins.ts::StorePlugin`）—— 两个枚举本来就同名同义，
 * 合并成一个前端类型，避免界面里出现两套「来源」概念。
 * `magpie` 是手机端的扩展值：Magpie 脚本插件（`scope=store` 的 `scripts` 层 +
 * `scope=installed` 的 `scripts.packages`），服务端 wasm 包来源枚举里没有它。
 */
export type ProviderPluginSource =
  | 'official'
  | 'community_wasm'
  | 'magpie'
  | 'custom_source'
  | 'github_repo'
  | 'local'

/** 目录条目 + 已装状态合并后的一条提供商插件（归一化，界面只吃这个形状）。 */
export type ProviderPlugin = {
  id: string
  name: string
  /** 目录里的最新版本；目录没有发布版本时为空串。 */
  version: string
  /**
   * 目录这一条怎么装：
   *   · `''`（缺省）—— 按目录给的那一版装，没有版本就装不了；
   *   · `'latest_release'` —— 官方条目只有 `repository` 没有 `version` 时服务端给
   *     的标记，安装时按该仓库的最新 Release 解析版本（见 `catalog.rs` 的
   *     `mark_unversioned_official` / `resolve_release_platform`）。
   * 界面据此把按钮画成「安装最新版」，而不是灰着说「没有版本」。
   */
  installMode: string
  /** 一句话说明（服务端字段叫 `description`，桌面端也这么显示）。 */
  summary: string
  source: ProviderPluginSource
  /** 目录条目自带的来源种类（服务端把启用自定义源条目并进官方目录时会带 `custom_source`）。 */
  sourceKind?: string
  /** 自定义源的名字（`source === 'custom_source'` 时有值）。 */
  sourceName: string
  /** 自定义源的 id，用于区分同名源；其它来源为空串。 */
  sourceId: string
  installed: boolean
  /** 已装版本；未装为空串。 */
  installedVersion: string
  /** 已装且启用。未装时恒为 false。 */
  enabled: boolean
  updateAvailable: boolean
  /** 更新检查给出的最新版本；没有可用更新时为空串。 */
  latestVersion: string
  /** 签名 / 目录标记为已验证。 */
  verified: boolean
  /** 图标：`icons=url` 时是 `/plugins/pack-icons/{sha}.png` 这类站内链接。 */
  icon: string
  /** 目录分类：`agent` / `web`（定时任务与采集插件在服务端已被过滤掉）。 */
  category: string
  homepage: string
  repository: string
  /** 发布说明（Markdown 原文），详情页的「发布说明」块。 */
  notes: string
  prerelease: boolean
  /** 目录这一条自身报错（拉不到 release / 校验失败），`reason` 是原因。 */
  error: boolean
  reason: string
  /**
   * 包声明的提供商（一个包可以带多个提供商）。
   * 已装包里带启停 / 加载态 / 被接管标记；仅目录条目时 `enabled=true` 只是占位。
   */
  providers: Array<{ id: string; label: string; enabled: boolean; loaded: boolean; overriddenBy: string }>
  /** 包声明的联网域名白名单（`wasmOrigins`）。 */
  origins: string[]
  /** 插件协议版本（已装包才有，目录条目为 0）。 */
  protocol: number
  /** 包声明的宿主能力（`requires` / `wasmRequires`），详情页的权限清单。 */
  permissions: PluginPermission[]
  installedAt: number
  /** 服务端支持状态：`supported` / `legacy_unsupported`。 */
  supportState: string
  /** 不可用的原因（归属冲突 / 兼容性），空串表示没有。 */
  unavailableReason: string
  /**
   * Magpie 档位：`official` / `recommended` / `third-party`（`Entry.publisher`）。
   * 仅 `source === 'magpie'` 时有值；其它来源为空串。
   */
  publisher: string
  /**
   * 安装时要提交的来源串（`/api/plugins/scripts/install` 的 `source`，即桌面
   * `item.source || item.name`）：npm 包名 / `github:owner/repo` / `magpie:包名`。
   * 仅 Magpie 条目有值；已装脚本用重装来源（`reinstallSource` 同款语义）。
   */
  installSource: string
  /** 安装时要提交的版本（`item.selector ?? item.version`；空串 = 后端取最新）。 */
  installVersion: string
}

/** `GET /api/plugins/progress` 的一条任务（服务端 `operations::Operation`）。 */
export type ProviderOperation = {
  id: string
  action: string
  stage: string
  active: boolean
  done: boolean
  /** 0–100，服务端算不出时为 null。 */
  percent: number | null
  version: string
  error: string
}

/** 安装 / 更新 / 启停 / 包内单提供商启停 / 卸载 —— 失败文案要能说清是哪一个。 */
export type ProviderAction = 'install' | 'update' | 'toggle' | 'provider' | 'uninstall'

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

function count(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Number(text(value))
  return Number.isFinite(parsed) ? parsed : 0
}

/** 字符串数组（`requires` 也可能是 `[{id,label}]`，两种都收）。 */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry === 'string') {
      const item = entry.trim()
      if (item) out.push(item)
      continue
    }
    if (isObject(entry)) {
      const id = text(entry.id) || text(entry.label) || text(entry.name)
      if (id) out.push(id)
    }
  }
  return out
}

/**
 * `packs[].source` → 来源枚举。
 *
 * 服务端是标签联合（`{ kind: 'custom_source', source_id, source_name, … }`），
 * 也见过只给字符串的旧形状 —— 两种都认，认不出的落 `local`（「不知道从哪装的」
 * 比硬塞进官方目录更诚实）。
 */
function readSource(raw: unknown): { source: ProviderPluginSource; sourceName: string; sourceId: string } {
  if (typeof raw === 'string') {
    const kind = raw.trim()
    if (
      kind === 'official' ||
      kind === 'community_wasm' ||
      kind === 'custom_source' ||
      kind === 'github_repo' ||
      kind === 'local'
    ) {
      return { source: kind, sourceName: '', sourceId: '' }
    }
    return { source: 'local', sourceName: '', sourceId: '' }
  }
  if (!isObject(raw)) return { source: 'local', sourceName: '', sourceId: '' }
  const kind = text(raw.kind)
  const source: ProviderPluginSource =
    kind === 'official' || kind === 'community_wasm' || kind === 'custom_source' || kind === 'github_repo'
      ? kind
      : 'local'
  return {
    source,
    sourceName: text(raw.source_name) || text(raw.sourceName),
    sourceId: text(raw.source_id) || text(raw.sourceId),
  }
}

/**
 * 目录里这一条是不是**提供商**插件。
 *
 * 服务端把三类插件放在同一份目录里（`plugins_list.rs::is_provider_store_item` 的反面）：
 * 提供商插件（`agent` / `web`）、定时任务插件（`scheduled_task`）、用量采集插件
 * （`local_collector`）。后两类在手机端各有自己的入口（定时任务插件商店 / 采集插件），
 * 混进「提供商插件」这一栏会让人以为装错了东西 —— 桌面端也是在同一处过滤的
 * （`plugins-catalog-model.ts` 里那两行 `filter`），这里照抄同一条口径。
 */
function isProviderEntry(category: string): boolean {
  return category !== 'scheduled_task' && category !== 'local_collector'
}

/** 提供商列表归一：目录条目只有 id/label；已装包额外带 enabled / loaded / overriddenBy。 */
function normalizeProviderEntries(raw: unknown, installed: boolean): ProviderPlugin['providers'] {
  if (!Array.isArray(raw)) return []
  const out: ProviderPlugin['providers'] = []
  for (const entry of raw) {
    const id = typeof entry === 'string' ? text(entry) : isObject(entry) ? text(entry.id) : ''
    if (!id) continue
    const object = isObject(entry) ? entry : {}
    out.push({
      id,
      label: text(object.label) || id,
      enabled: installed ? flag(object.enabled) : true,
      loaded: installed ? flag(object.loaded) : false,
      overriddenBy: installed ? text(object.overriddenBy) || text(object.overridden_by) : '',
    })
  }
  return out
}

/** 目录条目：官方目录 / 社区目录 / 自定义源共用一套形状（`StorePlugin`）。 */
function fromCatalogEntry(
  raw: unknown,
  source: ProviderPluginSource,
  sourceName: string,
  sourceId: string,
): ProviderPlugin | null {
  if (!isObject(raw)) return null
  const id = text(raw.id)
  if (!id) return null
  const category = text(raw.category)
  if (!isProviderEntry(category)) return null
  const providers = normalizeProviderEntries(raw.providers, false)
  return {
    id,
    name: text(raw.name) || id,
    version: text(raw.version),
    installMode: text(raw.installMode),
    summary: text(raw.description) || text(raw.summary),
    // 来源取「这一条是从哪层目录读出来的」，不信条目自带的 `sourceKind`：
    // 服务端把三层目录分开给，调用点已经知道答案，条目里的字段只是冗余。
    source,
    sourceKind: text(raw.sourceKind),
    sourceName,
    sourceId,
    installed: false,
    installedVersion: '',
    enabled: false,
    updateAvailable: false,
    latestVersion: '',
    // 目录没给 `verified` 时退回 `requireSigned`：官方 / 社区目录都强制签名，
    // 自定义源可以不签 —— 这里只表达「服务端认可这条的来源」，不代表已装包签名状态。
    verified: flag(raw.verified) || flag(raw.requireSigned),
    icon: text(raw.icon),
    category,
    homepage: text(raw.homepage),
    repository: text(raw.repository),
    notes: text(raw.notes) || text(raw.releaseNotes) || text(raw.changelog),
    prerelease: flag(raw.prerelease),
    error: flag(raw.error),
    reason: text(raw.reason),
    providers,
    origins: stringList(raw.origins ?? raw.wasmOrigins),
    protocol: 0,
    permissions: normalizePermissions(raw.requires),
    installedAt: 0,
    supportState: '',
    unavailableReason: '',
    publisher: '',
    installSource: '',
    installVersion: '',
  }
}

/** 已装包（`PackSummary`）：已装状态、启用开关、签名、图标、能力清单都在这里。 */
function fromInstalledPack(raw: unknown): ProviderPlugin | null {
  if (!isObject(raw)) return null
  const id = text(raw.id)
  if (!id) return null
  const source = readSource(raw.source)
  const providers = normalizeProviderEntries(raw.providers, true)
  return {
    id,
    name: text(raw.name) || id,
    version: '',
    installMode: '',
    summary: text(raw.description),
    source: source.source,
    sourceKind: '',
    sourceName: source.sourceName,
    sourceId: source.sourceId,
    installed: true,
    installedVersion: text(raw.version),
    enabled: flag(raw.enabled),
    updateAvailable: false,
    latestVersion: '',
    verified: flag(raw.signed),
    icon: text(raw.icon),
    category: text(raw.providerCategory),
    homepage: text(raw.homepage),
    repository: '',
    notes: text(raw.notes) || text(raw.releaseNotes) || text(raw.changelog),
    prerelease: false,
    error: false,
    reason: '',
    providers,
    origins: stringList(raw.wasmOrigins ?? raw.origins),
    protocol: count(raw.protocol),
    // 已装包的能力清单以包内 `wasm.json` 为准（服务端 `wasmRequires`）；
    // 目录那条可能只是「作者写的」，装完以实际声明覆盖。
    permissions: normalizePermissions(stringList(raw.wasmRequires)),
    installedAt: count(raw.installedAt),
    supportState: text(raw.supportState),
    unavailableReason: text(raw.unavailableReason),
    publisher: '',
    installSource: '',
    installVersion: '',
  }
}

/* ─── Magpie 脚本插件（scope=store 的 scripts 层 + scope=installed 的 scripts.packages）─ */

/**
 * 已装脚本包的来源（`script/storage.rs::PackageSource`，tag = "kind" 小写）。
 * `github` 携带 `repository` / `ref`，`magpie` 与 npm 类来源只认包名。
 */
type ScriptPackSource =
  | { kind: 'local'; path: string }
  | { kind: 'magpie' }
  | { kind: 'github'; repository: string; ref: string }
  | { kind: string; repository?: string; ref?: string; path?: string }

/** 读已装包的来源标签联合，形状不对时返回 null（调用方按「npm 来源」兜底）。 */
function readScriptPackSource(raw: unknown): ScriptPackSource | null {
  if (!isObject(raw)) return null
  const kind = text(raw.kind)
  if (!kind) return null
  if (kind === 'local') return { kind: 'local', path: text(raw.path) }
  if (kind === 'github') return { kind: 'github', repository: text(raw.repository), ref: text(raw.ref) }
  if (kind === 'magpie') return { kind: 'magpie' }
  return { kind, repository: text(raw.repository), ref: text(raw.ref), path: text(raw.path) }
}

/** `summary` 是按 locale 的字典（`Entry.summary: BTreeMap<String,String>`），挑一份。 */
function scriptSummary(raw: unknown): string {
  if (!isObject(raw)) return ''
  const preferred = ['zh-CN', 'zh', 'en']
  for (const key of preferred) {
    const value = text(raw[key])
    if (value) return value
  }
  for (const value of Object.values(raw)) {
    const picked = text(value)
    if (picked) return picked
  }
  return ''
}

/**
 * 安装要提交的来源串。与桌面 `plugins-script-display.ts::reinstallSource` 同语义：
 * `magpie:` 走官方分发索引的 latest、`github:` 带原来的分支 / 标签、npm 直接包名。
 */
function scriptReinstallSource(packName: string, raw: unknown): string {
  if (!isObject(raw)) return text(packName) || ''
  const kind = text(raw.kind)
  if (kind === 'local') return `file:${text(raw.path)}`
  if (kind === 'github') return `github:${text(raw.repository)}`
  if (kind === 'magpie') return `magpie:${text(packName) || text(raw.file) || ''}`
  return text(packName) || text(raw.file) || ''
}

/**
 * 推荐目录条目（`Entry::public()`）→ 列表条目。
 *
 * 收**整个脚本生态**的条目（与桌面 `script::catalog::ecosystem_counts` 同口径）：
 * 不按 `kind` 过滤 —— 桌面「Magpie 插件」栏显示的就是全部生态条目（provider /
 * page / agent / middleware / tools / 纯签到脚本都算），手机端此前误以为只收
 * `kind === 'provider'`，导致 Magpie 桶恒为 0。`providerVerified` 只用来标
 * 「可作为提供商登录」角标（`verified` 字段），不是入桶条件。
 * `installable === false` 的条目仍画成「暂不可安装」。
 */
export function fromScriptRecommendation(raw: unknown): ProviderPlugin | null {
  if (!isObject(raw)) return null
  const providers = normalizeProviderEntries(
    Array.isArray(raw.providers)
      ? raw.providers.map(entry => (isObject(entry) ? entry : { id: text(entry) }))
      : [],
    false,
  )
  const providerVerified = flag(raw.providerVerified)
  const name = text(raw.name)
  const installSource = text(raw.source) || name
  if (!installSource) return null
  const installable = raw.installable !== false
  const unavailableReason = text(raw.unavailableReason)
  const repository = text(raw.repository)
  const publisher =
    text(raw.publisher) ||
    (flag(raw.magpieOfficial) ? 'official' : flag(raw.magpieRecommended) ? 'recommended' : 'third-party')
  return {
    id: `magpie:${installSource}`,
    name: text(raw.label) || name || installSource,
    version: text(raw.version),
    installMode: 'script',
    summary: scriptSummary(raw.summary),
    source: 'magpie',
    sourceKind: '',
    sourceName: '',
    sourceId: '',
    installed: false,
    installedVersion: '',
    enabled: false,
    updateAvailable: false,
    latestVersion: '',
    verified: providerVerified,
    icon: text(raw.icon),
    category: 'agent',
    homepage: '',
    repository: repository ? `https://github.com/${repository}` : text(raw.repositoryUrl),
    notes: text(raw.notes) || text(raw.releaseNotes) || text(raw.changelog),
    prerelease: false,
    // `installable === false` 的目录条目画成「暂不可安装」：复用 `error` 通道，
    // `isInstallable` 对 magpie 条目以 `error` / `unavailableReason` 判不可装。
    error: installable === false,
    reason: unavailableReason,
    providers,
    origins: stringList(raw.origins ?? raw.wasmOrigins),
    protocol: 0,
    permissions: [],
    installedAt: 0,
    supportState: '',
    unavailableReason,
    publisher,
    installSource,
    installVersion: text(raw.selector) || text(raw.version),
  }
}

/** 已装脚本包（`script::build_installed_items`）→ 列表条目（未匹配到目录的兜底形状）。 */
function fromScriptPackage(raw: unknown): ProviderPlugin | null {
  if (!isObject(raw)) return null
  const id = text(raw.id)
  if (!id) return null
  const source = readScriptPackSource(raw.source)
  const repository = isObject(raw.repository) ? '' : text(raw.repository)
  const repositoryUrl = text(raw.repositoryUrl) || (repository ? `https://github.com/${repository}` : '')
  const providers = normalizeProviderEntries(raw.providers, true)
  const metadataSummary = scriptSummary(raw.summary)
  const packName = text(raw.name) || id
  const publisher =
    text(raw.publisher) ||
    (flag(raw.magpieOfficial) ? 'official' : flag(raw.magpieRecommended) ? 'recommended' : 'third-party')
  return {
    id,
    name: text(raw.displayName) || text(raw.label) || packName,
    version: '',
    installMode: 'script',
    summary: metadataSummary,
    source: 'magpie',
    sourceKind: '',
    sourceName: '',
    sourceId: '',
    installed: true,
    installedVersion: text(raw.version),
    enabled: flag(raw.enabled),
    updateAvailable: false,
    latestVersion: '',
    verified: publisher === 'official' || publisher === 'recommended',
    icon: text(raw.icon),
    category: 'agent',
    homepage: '',
    repository: repositoryUrl,
    notes: text(raw.notes) || text(raw.releaseNotes) || text(raw.changelog),
    prerelease: false,
    error: Boolean(text(raw.error)),
    reason: text(raw.error),
    providers,
    origins: stringList(raw.origins ?? raw.wasmOrigins),
    protocol: 0,
    permissions: [],
    installedAt: count(raw.installedAt),
    supportState: '',
    unavailableReason: text(raw.error),
    publisher,
    installSource: source
      ? source.kind === 'local'
        ? `file:${source.path}`
        : source.kind === 'github'
          ? `github:${text((source as { repository?: string }).repository)}`
          : source.kind === 'magpie'
            ? `magpie:${packName}`
            : packName
      : packName,
    installVersion:
      source && source.kind === 'github' ? text((source as { ref?: string }).ref) : '',
  }
}

/**
 * 已装脚本包 ↔ 推荐目录条目匹配（与桌面 `isRecommendationInstalled` 同口径）：
 * npm 名字相等且不是本地安装；GitHub 按仓库小写比对；magpie 分发只看档位。
 */
function scriptRecommendationMatchesPackage(
  recommendation: { name: string; source: string; repository: string; publisher: string },
  packSource: unknown,
  packName: string,
  packRepository: string,
): boolean {
  if (packName !== recommendation.name) return false
  const kind = isObject(packSource) ? text(packSource.kind) : ''
  if (kind === 'local') return false
  if (kind === 'github') {
    return Boolean(
      recommendation.repository &&
      packRepository.toLowerCase() === recommendation.repository.toLowerCase(),
    )
  }
  if (kind === 'magpie') return recommendation.publisher !== 'third-party'
  return !recommendation.source.startsWith('github:')
}

/** 合并 Magpie 脚本层：目录条目先落位，已装包再按桌面口径回填已装状态。 */
function mergeScriptPlugins(
  storeRaw: unknown,
  installedRaw: unknown,
  byId: Map<string, ProviderPlugin>,
  put: (item: ProviderPlugin) => void,
): void {
  const store = isObject(storeRaw) ? storeRaw : {}
  const scripts = isObject(store.scripts) ? store.scripts : {}
  const installed = isObject(installedRaw) ? installedRaw : {}
  const installedScripts = isObject(installed.scripts) ? installed.scripts : {}
  const packs = Array.isArray(installedScripts.packages) ? installedScripts.packages : []
  // 已装包连同原始 `source` 一起留住：匹配（`kind` 分支）要用原始标签联合。
  const parsedPacks: Array<{ item: ProviderPlugin; source: unknown; name: string; repository: string }> = []
  for (const raw of packs) {
    const pack = fromScriptPackage(raw)
    if (pack) {
      parsedPacks.push({
        item: pack,
        source: isObject(raw) ? raw.source : null,
        name: pack.installSource && !pack.installSource.startsWith('github:') ? pack.installSource : pack.name,
        repository: pack.repository.replace(/^https:\/\/github\.com\//i, ''),
      })
    }
  }
  const recommendations = Array.isArray(scripts.recommendations) ? scripts.recommendations : []
  const matchedPackIds = new Set<string>()
  for (const raw of recommendations) {
    const item = fromScriptRecommendation(raw)
    if (!item) continue
    const recName = item.installSource && !item.installSource.startsWith('github:') ? item.installSource : item.name
    const recRepository = item.repository.replace(/^https:\/\/github\.com\//i, '')
    const pack = parsedPacks.find(
      candidate =>
        !matchedPackIds.has(candidate.item.id) &&
        scriptRecommendationMatchesPackage(
          { name: recName, source: item.installSource, repository: recRepository, publisher: item.publisher },
          candidate.source,
          candidate.name,
          candidate.repository,
        ),
    )
    if (pack) {
      matchedPackIds.add(pack.item.id)
      // 以已装包为权威：版本 / 启用 / 安装时间；目录条目补名字与介绍。
      put({
        ...item,
        // OEM：已装匹配到的脚本包以包 id 为权威（与桌面端一致）——
        // scripts/change（启停/卸载/单提供商）要的是 package.id，不是 `magpie:<来源>`；
        // 更新列表 `scripts.updates[].id` 也是 package.id。
        id: pack.item.id,
        name: item.name || pack.item.name,
        summary: item.summary || pack.item.summary,
        repository: item.repository || pack.item.repository,
        installed: true,
        installedVersion: pack.item.installedVersion,
        enabled: pack.item.enabled,
        verified: pack.item.verified || item.verified,
        icon: pack.item.icon || item.icon,
        providers: pack.item.providers.length ? pack.item.providers : item.providers,
        origins: pack.item.origins.length ? pack.item.origins : item.origins,
        notes: item.notes || pack.item.notes,
        publisher: item.publisher !== 'third-party' ? item.publisher : pack.item.publisher,
        protocol: pack.item.protocol || item.protocol,
        installedAt: pack.item.installedAt,
      })
      continue
    }
    if (!byId.has(item.id)) put(item)
  }
  // 目录里没有的已装脚本（目录条目下架 / 第三方自装）补一条，保证「已装就能管理」。
  for (const pack of parsedPacks) {
    if (!matchedPackIds.has(pack.item.id) && !byId.has(pack.item.id)) put(pack.item)
  }
  /* 更新：`scripts.updates`（`script::updates::snapshot`，`{ updates: [...] }`）。 */
  const updatesRaw = installedScripts.updates
  const updates = Array.isArray(updatesRaw)
    ? updatesRaw
    : isObject(updatesRaw) && Array.isArray(updatesRaw.updates)
      ? updatesRaw.updates
      : []
  for (const raw of updates) {
    if (!isObject(raw)) continue
    const item = byId.get(text(raw.id))
    if (!item) continue
    if (!flag(raw.available)) continue
    byId.set(item.id, { ...item, updateAvailable: true, latestVersion: text(raw.latest) })
  }
}

/** `updates[]` 一条：只关心「有没有更新 / 最新版本是多少 / 为什么没有」。 */
function readUpdate(raw: unknown): { id: string; available: boolean; latest: string; reason: string } | null {
  if (!isObject(raw)) return null
  const id = text(raw.id)
  if (!id) return null
  return {
    id,
    available: flag(raw.available),
    latest: text(raw.latest),
    reason: text(raw.reason),
  }
}

/**
 * 目录三层 + 已装清单 → 一张扁平列表。
 *
 * 顺序：已装优先（用户最常看自己装了什么），其次官方 / 社区 / 自定义目录顺序，
 * 未装且没有发布版本的条目**保留**（桌面端也这么画：显示为「未发布」而不是消失，
 * 否则作者刚提交、release 还没出来的插件会凭空不见）。
 */
export function mergeProviderPlugins(storeRaw: unknown, installedRaw: unknown): ProviderPlugin[] {
  const byId = new Map<string, ProviderPlugin>()
  const order: string[] = []
  const put = (item: ProviderPlugin) => {
    if (!byId.has(item.id)) order.push(item.id)
    byId.set(item.id, item)
  }

  /* ① 目录：官方 → 社区 → 自定义源（同名 id 先到先得，与服务端 `storeById` 一致） */
  const store = isObject(storeRaw) ? storeRaw : {}
  const catalog = isObject(store.catalog) ? store.catalog : {}
  const official = Array.isArray(catalog.plugins) ? catalog.plugins : []
  for (const entry of official) {
    const item = fromCatalogEntry(entry, 'official', '', '')
    if (item) put(item)
  }
  const community = isObject(store.communityWasmCatalog) ? store.communityWasmCatalog : {}
  // `enabled === false` 表示用户在设置里关掉了社区目录：照桌面端的做法整层不列。
  if (community.enabled !== false) {
    const items = Array.isArray(community.plugins) ? community.plugins : []
    for (const entry of items) {
      const item = fromCatalogEntry(entry, 'community_wasm', '', '')
      if (item && !byId.has(item.id)) put(item)
    }
  }
  const customSources = Array.isArray(store.customSources) ? store.customSources : []
  for (const source of customSources) {
    if (!isObject(source)) continue
    if (source.enabled === false) continue
    const sourceId = text(source.id)
    const sourceName = text(source.name) || sourceId
    const items = Array.isArray(source.plugins) ? source.plugins : []
    for (const entry of items) {
      const item = fromCatalogEntry(entry, 'custom_source', sourceName, sourceId)
      if (!item) continue
      const existing = byId.get(item.id)
      if (!existing) { put(item); continue }
      // 自定义源里显式列出的条目若与官方 / 社区目录撞了同一个 id：来源标记让给自定义源。
      // 否则条目永远被前面的社区条目占住 → 「自定义」分段恒为 0（插件源页面却显示有 N 个条目）。
      // 其余字段仍以先到的目录条目为准（社区条目通常带更完整的发布包与图标信息）。
      byId.set(item.id, {
        ...existing,
        source: 'custom_source',
        sourceKind: 'custom_source',
        sourceId,
        sourceName,
      })
    }
  }

  /* ①b Magpie 脚本层：`store.scripts.recommendations` + `installed.scripts.packages`。 */
  mergeScriptPlugins(store, installedRaw, byId, put)

  /* ② 已装清单：覆盖版本 / 启用 / 签名 / 能力；目录里没有的（本地装的）补一条 */
  const installed = isObject(installedRaw) ? installedRaw : {}
  const packs = Array.isArray(installed.packs) ? installed.packs : []
  for (const raw of packs) {
    const pack = fromInstalledPack(raw)
    if (!pack) continue
    const existing = byId.get(pack.id)
    if (!existing) {
      put(pack)
      continue
    }
    byId.set(pack.id, {
      ...existing,
      // 已装信息覆盖目录：版本以磁盘为准，能力以包内清单为准。
      name: existing.name || pack.name,
      summary: existing.summary || pack.summary,
      // 来源以安装记录为准（`PackInstallSource` 是权威口径）：目录里可能已经
      // 下架或换了层，磁盘上那份记录才知道它当初装自哪里。`local` 表示
      // 安装记录里没有来源（手工放进去的包），这时保留目录给的来源。
      source: pack.source === 'local' ? existing.source : pack.source,
      sourceKind: pack.source === 'local' ? existing.sourceKind : '',
      sourceName: pack.sourceName || existing.sourceName,
      sourceId: pack.sourceId || existing.sourceId,
      installed: true,
      installedVersion: pack.installedVersion,
      enabled: pack.enabled,
      verified: pack.verified || existing.verified,
      icon: existing.icon || pack.icon,
      homepage: existing.homepage || pack.homepage,
      notes: existing.notes,
      providers: pack.providers.length ? pack.providers : existing.providers,
      origins: pack.origins.length ? pack.origins : existing.origins,
      protocol: pack.protocol || existing.protocol,
      permissions: pack.permissions.length ? pack.permissions : existing.permissions,
      installedAt: pack.installedAt,
      supportState: pack.supportState,
      unavailableReason: pack.unavailableReason,
      category: existing.category || pack.category,
    })
  }

  /* ③ 更新：`updates[]` 是权威口径（服务端已按通道 / 平台筛过） */
  const updates = Array.isArray(installed.updates) ? installed.updates : []
  for (const raw of updates) {
    const update = readUpdate(raw)
    if (!update) continue
    const item = byId.get(update.id)
    if (!item) continue
    byId.set(update.id, {
      ...item,
      updateAvailable: update.available,
      latestVersion: update.latest,
      // 目录没有发布版本时，用更新检查拿到的 latest 兜住「可更新到哪个版本」。
      version: item.version || update.latest,
      reason: item.reason || update.reason,
    })
  }

  const list = order.map(id => byId.get(id)).filter((item): item is ProviderPlugin => Boolean(item))
  // 已装在前；同组内保持目录顺序（服务端已按 `order` 排过）。
  return [...list.filter(item => item.installed), ...list.filter(item => !item.installed)]
}

/** 进度响应 → 操作列表。字段缺省一律按「没有任务」处理，不让渲染崩。 */
export function normalizeOperations(raw: unknown): ProviderOperation[] {
  const container = isObject(raw) ? raw : {}
  const list = Array.isArray(container.operations) ? container.operations : []
  const out: ProviderOperation[] = []
  for (const entry of list) {
    if (!isObject(entry)) continue
    const id = text(entry.id)
    if (!id) continue
    const percent = entry.percent
    out.push({
      id,
      action: text(entry.action),
      stage: text(entry.stage),
      active: flag(entry.active),
      done: flag(entry.done),
      percent: typeof percent === 'number' && Number.isFinite(percent) ? percent : null,
      version: text(entry.version),
      error: text(entry.error),
    })
  }
  return out
}

/* ─── 错误文案 ─────────────────────────────────────────── */

/**
 * 服务端「直连与插件镜像均不可用」的稳定标记。
 *
 * 与 Rust 侧 `third_party::net::MIRROR_EXHAUSTED_MARKER` 是同一个字面量：服务端在
 * 所有候选（直连 + 各镜像前缀）都失败时，会把「插件镜像」和配置方式写进错误文案。
 * 手机端不解析整句话（那种解析改一次服务端文案就断），只认这个标记。
 */
const MIRROR_EXHAUSTED_MARKER = '插件镜像'

/** 这条服务端错误是不是「镜像通道也失败了」。 */
export function isMirrorExhausted(detail: string): boolean {
  return detail.includes(MIRROR_EXHAUSTED_MARKER)
}

/**
 * 后台任务失败（`operation.error`）→ 顶部 toast 文案。
 *
 * 安装是后台任务，失败原因从 `/api/plugins/progress` 的 `error` 字段回来，走不到
 * `describeProviderActionError`。镜像全挂时换成一句**能指导下一步**的话：
 * 用户在国内网络装官方插件失败，真正能改的东西在桌面端的插件镜像配置里，
 * 「下载失败」四个字帮不上忙。其余情况照抄服务端原文。
 */
export function describeProviderInstallFailureText(detail: string): string {
  const text = detail.trim()
  if (!isMirrorExhausted(text)) return text
  return t('插件下载失败：直连与插件镜像都不可用，可在桌面端配置插件镜像后重试')
}

/** 服务端原文压成一行摘要（红条标题用），全文仍放在 `failure.detail`。 */
const REASON_LIMIT = 96

function reasonOf(detail: string): string {
  const line = detail.split(/[\r\n]+/).map(part => part.trim()).find(Boolean) ?? ''
  return line.length > REASON_LIMIT ? `${line.slice(0, REASON_LIMIT)}…` : line
}

/**
 * 四个动作的失败 → 红条文案。
 *
 * 与 `plugin-store.ts::describePluginStoreActionError` 同一思路：401 / 403 / 404 /
 * 能力令牌这几族原样返回（它们本身已经说清了下一步），其余（网关把「激活失败并
 * 回滚」也报 400）换成「安装「X」失败：<原因>」。启停单独一条键，因为
 * `PluginStoreAction` 里没有这个动作，而复用「安装失败」会把人指向错误的操作。
 */
export function describeProviderActionError(
  error: unknown,
  action: ProviderAction,
  name: string,
): PluginStoreFailure {
  const failure = describePluginStoreError(error)
  if (
    failure.kind === 'auth' ||
    failure.kind === 'capability' ||
    failure.kind === 'forbidden' ||
    failure.kind === 'not-found' ||
    !failure.detail
  ) {
    return failure
  }
  const label = name.trim() || failure.detail
  const reason = reasonOf(failure.detail)
  switch (action) {
    case 'install':
      // 服务端说的是「直连与 N 个插件镜像都不通，去桌面端配镜像」——这句话本身
      // 就带着下一步，别用「安装失败：<压成一行>」把指路压没。
      if (isMirrorExhausted(failure.detail)) {
        return {
          ...failure,
          kind: 'action-failed',
          messageKey: '安装「{name}」失败：插件镜像也不可用，可在桌面端配置插件镜像后重试',
          message: t('安装「{name}」失败：插件镜像也不可用，可在桌面端配置插件镜像后重试', {
            name: label,
          }),
        }
      }
      return {
        ...failure,
        kind: 'action-failed',
        messageKey: '安装「{name}」失败：{reason}',
        message: t('安装「{name}」失败：{reason}', { name: label, reason }),
      }
    case 'update':
      return {
        ...failure,
        kind: 'action-failed',
        messageKey: '更新「{name}」失败：{reason}',
        message: t('更新「{name}」失败：{reason}', { name: label, reason }),
      }
    case 'uninstall':
      return {
        ...failure,
        kind: 'action-failed',
        messageKey: '卸载「{name}」失败：{reason}',
        message: t('卸载「{name}」失败：{reason}', { name: label, reason }),
      }
    default:
      return {
        ...failure,
        kind: 'action-failed',
        messageKey: '启停「{name}」失败：{reason}',
        message: t('启停「{name}」失败：{reason}', { name: label, reason }),
      }
  }
}

/* ─── 接口 ─────────────────────────────────────────────── */

const PLUGINS_PATH = '/api/plugins'
const PROGRESS_PATH = '/api/plugins/progress'
/** 目录「立即刷新」（写接口，服务端会真的出网拉三路目录）。 */
const CATALOG_REFRESH_PATH = '/api/plugins/catalog/refresh'
/** Magpie 脚本目录「立即刷新」（`script/catalog` 的 status 信封，桌面 Magpie 栏刷新按钮同源）。 */
const SCRIPT_CATALOG_REFRESH_PATH = '/api/plugins/scripts/catalog/refresh'

/**
 * `icons=url` 让服务端把内联 `data:image/...` 换成站内静态链接
 * （`/plugins/pack-icons/{sha256}.{ext}`）—— 一条目录十几张图标时，内联 base64
 * 会把响应撑到几 MB，手机流量与首屏都受不了。手机端 `<img>` 直接吃这个相对路径。
 */
function listPath(scope: 'store' | 'installed'): string {
  return `${PLUGINS_PATH}?scope=${scope}&icons=url`
}

/** 目录快照：条目本体 + 服务端那一轮的「上次刷新」与「正在刷新」。 */
export type ProviderCatalogSnapshot = {
  plugins: ProviderPlugin[]
  /** 官网 / 社区目录上次成功刷新的时间（毫秒）；都没成功过为 0。 */
  lastCheckedAt: number
  /** 服务端此刻是否正在跑一轮目录刷新（后台排期或别人的手动触发）。 */
  checking: boolean
  /** Magpie 脚本目录的上次失败原因（空串 = 没失败过或还没拉过）。 */
  scriptCatalogError: string
  /**
   * 脚本插件运行环境（`scope=installed` 的 `scripts.runtime`）。iOS 本机内嵌网关没有 Bun，
   * 由内置 QuickJS 执行脚本宿主（`engine === 'qjs'`）—— 界面据此把「Bun 运行环境」改称
   * 「内置脚本引擎」；旧服务端 / 未返回时为 null，界面按 Bun 原口径走。
   */
  scriptRuntime: ScriptRuntimeState | null
  /**
   * 插件启动快照（`scope=installed` 的 `startup` 字段，形状同 `GET /api/plugins/startup`）。
   * 旧服务端没有该字段时为 null；界面据此展示「启动异常」分区。
   */
  startup: PluginStartupSnapshot | null
  /** 因插件缺失而暂未显示的账号数（`hiddenAccounts.providers`，reason=未安装 / 旧插件）。 */
  missingAccounts: number
}

export { isEmbeddedScriptRuntime, readCatalogMeta, readScriptCatalogStatus, readScriptRuntime } from './script-catalog-meta'
import { readCatalogMeta, readScriptCatalogStatus } from './script-catalog-meta'

/**
 * 读目录 + 已装清单，合并成一张列表，外加目录自己的刷新状态。
 *
 * 空列表有两种原因，界面必须能分开：**真的没有插件**，与**这一轮还没拉下来**
 * （网关刚起来、后台排期还没跑到）。后者要靠 `lastCheckedAt` / `checking` 说清，
 * 否则用户只看到「目录是空的」，不知道是等一等还是点一下刷新。
 */
function catalogSnapshotFromRaw(store: unknown, installed: unknown): ProviderCatalogSnapshot {
  const scripts = isObject(installed) && isObject(installed.scripts) ? installed.scripts : null
  const scriptRuntime = scripts && isObject(scripts.runtime) ? normalizeBunRuntime(scripts.runtime) : null
  const startup = isObject(installed) ? normalizePluginStartup(installed.startup) : null
  const missingAccounts = countHiddenMissingAccounts(installed)
  return {
    plugins: mergeProviderPlugins(store, installed),
    ...readCatalogMeta(store),
    scriptRuntime,
    startup,
    missingAccounts,
  }
}

export async function fetchProviderCatalogSnapshot(signal?: AbortSignal): Promise<ProviderCatalogSnapshot> {
  const [store, installed] = await Promise.all([
    apiCall<unknown>(listPath('store'), { signal }),
    apiCall<unknown>(listPath('installed'), { signal }),
  ])
  return catalogSnapshotFromRaw(store, installed)
}

/**
 * 同一次请求同时取回目录快照与原始 store / installed 响应：
 * 供 `ProviderPluginsSection` 复用同一份数据计算「缺失插件」摘要，避免重复请求
 * 两份目录（旧实现并发打了 4 个列表接口，且缺失项请求未 await / 未 abort）。
 */
export async function fetchProviderCatalogSnapshotWithMissing(signal?: AbortSignal): Promise<{
  snapshot: ProviderCatalogSnapshot
  store: unknown
  installed: unknown
}> {
  const [store, installed] = await Promise.all([
    apiCall<unknown>(listPath('store'), { signal }),
    apiCall<unknown>(listPath('installed'), { signal }),
  ])
  return { snapshot: catalogSnapshotFromRaw(store, installed), store, installed }
}

/** 读目录 + 已装清单，合并成一张列表。空列表是合法结果（没有任何插件）。 */
export async function fetchProviderPlugins(signal?: AbortSignal): Promise<ProviderPlugin[]> {
  return (await fetchProviderCatalogSnapshot(signal)).plugins
}

/** 「立即刷新」的结果：三路目录各拉到几条，失败的逐条原因。 */
export type ProviderCatalogRefresh = {
  official: number
  community: number
  /** 刷过的自定义源个数（0 表示没配置自定义源）。 */
  sources: number
  errors: string[]
  /** Magpie 脚本目录刷新后的状态；那条接口整体失败时为 null。 */
  magpie: { refreshing: boolean; checkedAt: number; error: string } | null
}

/**
 * 立刻让网关把三路目录 + Magpie 脚本目录各拉一轮。
 *
 * ── 为什么手机端非要这一发 ──────────────────────────────────
 * 官方 / 社区目录是网关**运行时**拉取后缓存的，不是编进安装包的；而
 * `GET /api/plugins/update` 对只读身份只读缓存、不出网（网关侧 D4）。于是
 * 「刚装好、后台那一轮还没跑完」时，界面自己重拉多少次都还是空 —— 必须有一个
 * 明确要求网关去拉的写动作。写身份由服务端判（管理员会话 / `role=admin` Key），
 * 这里不重复实现第二套判据。
 *
 * ── Magpie 层为什么单独一发 ─────────────────────────────────
 * `/api/plugins/catalog/refresh` 只管 wasm 提供商目录；Magpie 脚本目录
 * （`script::catalog`）是另一套缓存，刷新入口是 `POST /api/plugins/scripts/catalog/refresh`
 * （桌面「Magpie 插件」栏刷新按钮同源）。两发并行（`allSettled`）：Magpie 层失败
 * 不影响主目录的计数上报，失败原因带回去给空态的「拉取失败，点重试」。
 */
export async function refreshProviderCatalog(signal?: AbortSignal): Promise<ProviderCatalogRefresh> {
  const [mainResult, scriptResult] = await Promise.allSettled([
    apiCall<unknown>(CATALOG_REFRESH_PATH, { method: 'POST', body: {}, signal }),
    apiCall<unknown>(SCRIPT_CATALOG_REFRESH_PATH, { method: 'POST', body: {}, signal }),
  ])
  if (mainResult.status === 'rejected') throw mainResult.reason
  const payload = mainResult.value
  const container = isObject(payload) ? payload : {}
  const errors = Array.isArray(container.errors)
    ? container.errors.map(entry => text(entry)).filter(Boolean)
    : []
  const magpie = scriptResult.status === 'fulfilled' ? readScriptCatalogStatus(scriptResult.value) : null
  return {
    official: count(container.official),
    community: count(container.community),
    sources: count(container.sources),
    errors,
    magpie,
  }
}

/** 读任务进度（安装 / 更新是后台任务，POST 只负责启动）。 */
export async function fetchProviderOperations(signal?: AbortSignal): Promise<ProviderOperation[]> {
  const payload = await apiCall<unknown>(PROGRESS_PATH, { signal })
  return normalizeOperations(payload)
}

/** 安装目录里的当前版本。`id` 走服务端默认 host target。 */
export async function installProviderPlugin(id: string, signal?: AbortSignal): Promise<void> {
  await apiCall<unknown>('/api/plugins/install-from-release', { method: 'POST', body: { id }, signal })
}

/** 更新到目录里的最新版本。 */
export async function updateProviderPlugin(id: string, signal?: AbortSignal): Promise<void> {
  await apiCall<unknown>('/api/plugins/update', { method: 'POST', body: { id }, signal })
}

/** 启用 / 停用（不动磁盘，只改加载状态）。 */
export async function setProviderPluginEnabled(
  id: string,
  enabled: boolean,
  signal?: AbortSignal,
): Promise<void> {
  await apiCall<unknown>('/api/plugins/enable', { method: 'POST', body: { id, enabled }, signal })
}

/** 包内某个提供商单独启停（`POST /api/plugins/provider`）。 */
export async function setProviderEnabled(
  packId: string,
  providerId: string,
  enabled: boolean,
  signal?: AbortSignal,
): Promise<void> {
  await apiCall<unknown>('/api/plugins/provider', {
    method: 'POST',
    body: { id: packId, provider: providerId, enabled },
    signal,
  })
}

/** 卸载（删目录 + 清注册表）。 */
export async function uninstallProviderPlugin(id: string, signal?: AbortSignal): Promise<void> {
  await apiCall<unknown>('/api/plugins/uninstall', { method: 'POST', body: { id }, signal })
}

/* ─── Magpie 脚本插件动作（/api/plugins/scripts/*）────────────── */

/** 这条是不是 Magpie 脚本插件（动作要走 `/api/plugins/scripts/*`）。 */
export function isScriptPlugin(item: ProviderPlugin): boolean {
  return item.source === 'magpie'
}

/**
 * 安装 / 更新 Magpie 脚本插件前是否需要二次确认（脚本信任确认）。
 *
 * 桌面 `ScriptTrustConfirmDialog` 的口径：只有 `official` / `recommended` 档位视为
 * 官方 / 推荐来源；`third-party`（以及缺失 publisher 的旧数据）一律要求确认。
 * `verified` 对脚本条目表示「可作为提供商登录」（`providerVerified`），不是来源签名，
 * 所以不参与判定；wasm 包不走脚本引擎确认。
 */
export function needsScriptTrustConfirm(item: { source?: string; publisher?: string } | null | undefined): boolean {
  if (!item || item.source !== 'magpie') return false
  return item.publisher !== 'official' && item.publisher !== 'recommended'
}

/**
 * 提供商插件写动作统一闸门：单条动作（`busy`）与「全部更新」（`bulkBusy`）
 * 以及文件安装共用同一份磁盘状态，任一在跑时其它入口都必须被挡住。
 */
export function providerMutationBlocked(busy: unknown, bulkBusy: boolean): boolean {
  return Boolean(busy) || bulkBusy
}

/**
 * 安装 / 更新（按原来源重装）一个脚本插件。
 *
 * 请求形状与桌面 `plugins-scripts.tsx::confirmInstall` 一致：`source` 是安装来源串
 * （npm 包名 / `github:owner/repo` / `magpie:包名`），`version` 留空让后端取最新；
 * `trusted` 与 `checkinAllowed` 是桌面同一份语义（旧网关还读后者）。服务端同步校验
 * 并返回 `{ operation }`（后台在装），手机端拿到响应即算提交成功，随后重拉目录。
 */
export async function installScriptPlugin(
  item: ProviderPlugin,
  signal?: AbortSignal,
): Promise<ScriptOperation | null> {
  const source = item.installSource || item.name
  // 带 `id` = 按原来源更新 / 重装已装包（桌面 `reinstallRequest` 语义）。
  return installScriptPluginSource(
    {
      id: item.installed && !item.id.startsWith('magpie:') ? item.id : undefined,
      name: source,
      source,
      version: item.installVersion,
    },
    signal,
  )
}

/**
 * 直接按来源串安装 Magpie 脚本插件（缺失插件补全 / 批量安装用，不依赖完整的
 * `ProviderPlugin` 归一对象）。请求形状与桌面 `plugins-batch-runner.ts` 同口径：
 * `{ name, source, version, trusted, checkinAllowed }`，带 `id` 表示按已装包重装。
 */
export async function installScriptPluginSource(
  input: { id?: string; name?: string; source: string; version?: string },
  signal?: AbortSignal,
): Promise<ScriptOperation | null> {
  const source = input.source || input.name || ''
  const body: Record<string, unknown> = {
    name: input.name || source,
    source,
    version: input.version || '',
    trusted: true,
    checkinAllowed: true,
  }
  if (input.id) body.id = input.id
  const payload = await apiCall<unknown>('/api/plugins/scripts/install', { method: 'POST', body, signal })
  return readScriptOperation(isObject(payload) ? payload.operation : null)
}

/** 读一个脚本插件后台任务（服务端 `script::operations` 的状态值）。 */
function readScriptOperation(raw: unknown): ScriptOperation | null {
  if (!isObject(raw)) return null
  return {
    operationId: text(raw.operationId) || undefined,
    startedAt: count(raw.startedAt),
    active: flag(raw.active),
    action: text(raw.action) || undefined,
    stage: text(raw.stage) || undefined,
    message: text(raw.message) || undefined,
    error: text(raw.error) || null,
    target: isObject(raw.target) ? (raw.target as ScriptOperation['target']) : null,
  }
}

/**
 * 等一次脚本插件安装 / 更新任务结束，并给出结局。
 *
 * 与 wasm 提供商包不同，脚本插件的进度挂在 `GET /api/plugins?scope=installed&icons=url`
 * 的 `scripts.operation` 上（服务端 `script::operations::state`），不在 `/api/plugins/progress`
 * 的 `operations[]` 里 —— 所以 `waitForProviderOperation` 永远等不到它，旧代码提交后直接
 * 弹「已在后台安装」而不看结局：下载 / 校验 / 加载失败全被吞掉，列表当然刷不出新插件。
 * 还要同时覆盖提交那一发就失败的情形：`POST /api/plugins/scripts/install` 同步校验不过
 * 会回 400，由 `apiCall` 抛出，调用方照常显示错误。
 *
 * 结局语义沿用 `waitForProviderOperation`：只有 `done` 可以弹成功；`failed` 带服务端
 * 原文（`operation.error`）；超时与「整段时间没看到这条任务」都算不确定，不算成功。
 */
export async function waitForScriptOperation(
  initial: ScriptOperation,
  signal?: AbortSignal,
): Promise<ScriptOperationWait> {
  const startedAt = Date.now()
  let operation: ScriptOperation = initial
  while (operation.active !== false) {
    if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
    if (Date.now() - startedAt >= OPERATION_TIMEOUT_MS) {
      return { state: 'timeout', operation }
    }
    await delay(OPERATION_POLL_MS, signal)
    let next: ScriptOperation | null
    try {
      next = await fetchInstalledScriptOperation(signal)
    } catch (error) {
      if (isAbort(error)) throw error
      return { state: 'unknown', operation }
    }
    if (!next || !sameScriptOperation(initial, next)) {
      return { state: 'unknown', operation }
    }
    operation = next
  }
  if (operation.error || operation.stage === 'failed') return { state: 'failed', operation }
  return { state: 'done', operation }
}

/** 读已装清单里的 `scripts.operation`（同一份接口，桌面 `plugins-scripts` 也这么轮询）。 */
async function fetchInstalledScriptOperation(signal?: AbortSignal): Promise<ScriptOperation | null> {
  const payload = await apiCall<unknown>(`${PLUGINS_PATH}?scope=installed&icons=url`, { signal })
  return readScriptOperation(isObject(payload) && isObject(payload.scripts) ? payload.scripts.operation : null)
}

/** 启用 / 停用脚本插件（`action: enable` + `enabled`，与桌面同一形状）。 */
export async function setScriptPluginEnabled(
  id: string,
  enabled: boolean,
  signal?: AbortSignal,
): Promise<void> {
  await apiCall<unknown>('/api/plugins/scripts/change', {
    method: 'POST',
    body: { id, action: 'enable', enabled },
    signal,
  })
}

/** 单提供商启停（脚本包：`POST /api/plugins/scripts/change` `action: 'provider'`）。 */
export async function setScriptProviderEnabled(
  id: string,
  providerId: string,
  enabled: boolean,
  signal?: AbortSignal,
): Promise<void> {
  await apiCall<unknown>('/api/plugins/scripts/change', {
    method: 'POST',
    body: { id, action: 'provider', provider: providerId, enabled },
    signal,
  })
}

/** 重新加载脚本插件（`POST /api/plugins/scripts/change` `action: 'reload'`）。 */
export async function reloadScriptPlugin(
  id: string,
  signal?: AbortSignal,
): Promise<ScriptOperation | null> {
  const payload = await apiCall<unknown>('/api/plugins/scripts/change', {
    method: 'POST',
    body: { id, action: 'reload' },
    signal,
  })
  return readScriptOperation(isObject(payload) ? payload.operation : null)
}

/**
 * 重新加载 wasm 提供商插件包（`POST /api/plugins/reload` `{ id }`）。
 *
 * 响应带 `hostError`（宿主机加载失败原因，成功时为 null）：旧实现直接丢弃响应，
 * 加载失败也弹「已重新加载」。这里把 `hostError` 规整回传，由调用方按失败提示。
 */
export type ProviderReloadResult = { hostError: string }

export async function reloadProviderPlugin(
  id: string,
  signal?: AbortSignal,
): Promise<ProviderReloadResult> {
  const payload = await apiCall<unknown>('/api/plugins/reload', {
    method: 'POST',
    body: { id },
    signal,
  })
  return { hostError: isObject(payload) ? text(payload.hostError) : '' }
}

/** 卸载脚本插件（`action: remove`；账号数据由服务端保留）。 */
export async function uninstallScriptPlugin(id: string, signal?: AbortSignal): Promise<void> {
  await apiCall<unknown>('/api/plugins/scripts/change', {
    method: 'POST',
    body: { id, action: 'remove' },
    signal,
  })
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('请求已取消', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('请求已取消', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** 轮询间隔：安装要下载几十 MB 的包，1.2 秒一次足够，也不会把网关压出流量。 */
const OPERATION_POLL_MS = 1200
/** 单次操作的最长等待。超时不再当成成功 —— 见 `waitForProviderOperation` 的返回值。 */
const OPERATION_TIMEOUT_MS = 180_000
/**
 * 单次轮询失败后的退避（1s / 2s / 4s，最多三轮）。
 *
 * 手机上切个网络、网关重启一下都很常见：一次读不到进度不代表装失败，更不代表
 * 装成功。退避重试把这几秒的不确定性挡在「结论」之外。
 */
const OPERATION_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const

/** 一次安装 / 更新的真实结局。只有 `done` 允许弹「已安装 / 已更新」。 */
export type ProviderOperationState = 'done' | 'failed' | 'timeout' | 'unknown'

export type ProviderOperationWait = {
  state: ProviderOperationState
  /** 最后一次看到的快照；整段时间一条任务都没看到时为 `null`。 */
  operation: ProviderOperation | null
}

/** 脚本插件后台任务的结局（与 `ProviderOperationWait` 同一套状态）。 */
export type ScriptOperationWait = {
  state: ProviderOperationState
  /** 最后一次看到的快照；`null` 表示响应里没带 operation（旧网关）。 */
  operation: ScriptOperation | null
}

/** 轮询读进度，单次失败按 1s / 2s / 4s 退避重试 ≤3 次。 */
async function fetchProviderOperationsRetrying(signal?: AbortSignal): Promise<ProviderOperation[]> {
  let attempt = 0
  for (;;) {
    try {
      return await fetchProviderOperations(signal)
    } catch (error) {
      if (isAbort(error)) throw error
      if (attempt >= OPERATION_RETRY_DELAYS_MS.length) throw error
      await delay(OPERATION_RETRY_DELAYS_MS[attempt], signal)
      attempt += 1
    }
  }
}

/**
 * 等一次安装 / 更新任务结束，并给出**结局**而不是「最后一次快照」。
 *
 * 服务端 `POST /api/plugins/install-from-release` 立刻返回 `{ operation }`，真正
 * 下载 / 校验 / 激活在后台跑（桌面端靠 SSE 推，手机端用轮询，少一条长连接）。
 *
 * ── 为什么返回值要带 state ────────────────────────────────────
 * 上一版超时时把 `last`（很可能还 `active: true`）返回给调用方、整段时间没看到
 * 这个 id 的任务时返回 `null`，而调用方两者都当成功 —— 「装到一半」和「根本
 * 没开始」都会弹「已安装 / 已更新」。这里把不确定性显式说出来：
 *   · `done`    任务结束且没有 error —— 只有这一种可以弹成功；
 *   · `failed`  任务结束但带 error（原因在 `operation.error`）；
 *   · `timeout` 等满 `OPERATION_TIMEOUT_MS` 仍在跑（`operation.active`）；
 *   · `unknown` 整段时间都没看到这个 id 的任务（可能瞬间完成，也可能被别处的
 *               操作接管），或者进度本身读不到。
 * 后三种一律让界面说「后台仍在安装，稍后刷新列表」并重拉一次目录。
 */
export async function waitForProviderOperation(
  id: string,
  signal?: AbortSignal,
): Promise<ProviderOperationWait> {
  const startedAt = Date.now()
  let last: ProviderOperation | null = null
  while (Date.now() - startedAt < OPERATION_TIMEOUT_MS) {
    if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError')
    let operations: ProviderOperation[]
    try {
      operations = await fetchProviderOperationsRetrying(signal)
    } catch (error) {
      if (isAbort(error)) throw error
      // 退避重试用尽仍读不到进度：不知道后台现在怎么样，按「未知」返回，
      // 由调用方提示「稍后刷新」—— 既不当成功，也不谎报失败。
      return { state: 'unknown', operation: last }
    }
    const current = operations.find(item => item.id === id) ?? null
    if (current) {
      last = current
      if (!current.active) {
        return { state: current.done && !current.error ? 'done' : 'failed', operation: current }
      }
    }
    await delay(OPERATION_POLL_MS, signal)
  }
  if (!last) return { state: 'unknown', operation: null }
  return { state: 'timeout', operation: last }
}

/** 列表里的 id 是否存在（卸载后重新拉目录时，界面用来判断选中的插件是否已消失）。 */
export function findProviderPlugin(list: ProviderPlugin[], id: string): ProviderPlugin | null {
  return list.find(item => item.id === id) ?? null
}

/**
 * 这个 id 现在能不能装。
 *
 * ── 为什么不能只看 `version`（现象 2）──────────────────────────
 * 官方目录 `catalog.json` 的条目 `version` 全是 null（版本在各自的 GitHub
 * Releases 里），旧判据 `Boolean(item.version)` 于是把 OfficeAce 这类条目一律画成
 * 「这个插件在目录里没有版本，暂时无法安装」——一条死路。服务端现在给这类条目打
 * `installMode: 'latest_release'`（安装时按仓库最新 Release 解析版本），所以判据
 * 变成「有版本，或者有可解析的 Release」。
 */
export function isInstallable(item: ProviderPlugin): boolean {
  // Magpie 脚本条目：目录给 `installable`（false → `error`/`unavailableReason`），
  // 不走 wasm 的版本 / Release 逻辑；已装条目按原来源可随时重装。
  if (item.source === 'magpie') return !item.error && !item.unavailableReason
  // 有具体版本的条目，目录报错就是真错（协议 / ABI / 附件格式不兼容），保持不可装。
  if (item.version) return !item.error
  // 没有版本、但有仓库可解析：目录这一条报错多半就是「这次没解析出发布版」，
  // 安装时才会真的去问一次仓库，所以这里不拦。
  return item.installMode === 'latest_release' && Boolean(item.repository)
}

/** 「安装」按钮的文案：有具体版本就装那一版，没有就装仓库最新版。 */
export function isLatestReleaseInstall(item: ProviderPlugin): boolean {
  return !item.version && item.installMode === 'latest_release'
}
