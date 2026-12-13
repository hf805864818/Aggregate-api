import type { ProviderSummary } from './api'

/**
 * 「添加账号 → 选择提供商」下拉的数据层（纯函数，无 React / 无请求）。
 *
 * ── 为什么单独一个模块 ─────────────────────────────────────
 * 这个下拉有两个数据来源，且「哪些家能选」是一条**纯判据**（有 id、宿主 ready、
 * 同一家只出现一次），值得单测钉住 —— 它是「装了插件却选不到」那类故障的
 * 唯一现场。放在视图里就只能靠人眼看，见 `test/add-account-providers.test.mjs`。
 *
 * 判据本身照抄桌面端（`ui-islands/src/islands/add-account-bridge.ts` 的
 * `accountProviderAvailable`：`entry.loginAvailable !== false`）：服务端把
 * 「这家此刻能不能登录」放在 `loginAvailable` 上，插件家宿主没 ready 时是 false。
 * 手机端不自己另发明一套。
 */

/** 下拉里的一行。 */
export type SelectableProvider = {
  id: string
  /** 服务端给的展示名；空串表示没给，界面用 `providerDisplayName(id)` 兜底。 */
  label: string
  /** `plugin` = 由插件提供执行体（含内置通道 id 的插件实现）。 */
  source: 'builtin' | 'plugin'
  /** 插件家宿主 ready 才为 true；内置家恒为 true。 */
  loginAvailable: boolean
}

function idOf(item?: ProviderSummary | null): string {
  return String(item?.id || '').trim()
}

/**
 * 按 id 合并两份摘要，**后到的那份为准**。
 *
 * ── 为什么要合并而不是二选一 ────────────────────────────────
 * `session.accounts.providers` 是首屏读的那一份：它可能早于插件加载完成，
 * 里面根本没有刚装的家（或者那家的 `loginAvailable` 还是 false）。打开抽屉时
 * 现拉的那一份才是「此刻装着的家」。反过来，现拉失败时又要能退回首屏那一份，
 * 否则网络抖一下下拉就空了。所以两份按 id 取并集：新数据覆盖旧数据，旧数据
 * 补新数据缺的条目。
 *
 * 展示名单独保留旧值：同一家的名字不会在两次读之间变，而现拉那一份偶尔只给
 * id 不给 label（旧网关 / 精简响应），那时拿空串盖掉已有名字就白丢一行文案。
 */
export function mergeProviderSummaries(
  base?: ReadonlyArray<ProviderSummary> | null,
  live?: ReadonlyArray<ProviderSummary> | null,
): ProviderSummary[] {
  const merged: ProviderSummary[] = []
  const index = new Map<string, number>()

  const absorb = (list: ReadonlyArray<ProviderSummary> | null | undefined, override: boolean) => {
    for (const item of list || []) {
      const id = idOf(item)
      if (!id) continue
      const at = index.get(id)
      if (at === undefined) {
        index.set(id, merged.length)
        merged.push({ ...item, id })
        continue
      }
      if (!override) continue
      const previous = merged[at] as ProviderSummary
      merged[at] = { ...item, id, label: item?.label || previous.label }
    }
  }

  absorb(base, false)
  absorb(live, true)
  return merged
}

/**
 * 摘要 → 下拉选项：只留能选的家。
 *
 * 三条判据：id 非空（服务端兜底项可能缺字段）、`loginAvailable !== false`
 * （插件家没 ready 时服务端给 false，选了也登不进去）、同一 id 只留第一条
 * （两份摘要合并后仍可能撞车，重复项会让 PickerSheet 里出现两行一样的）。
 */
export function selectableProviders(
  list?: ReadonlyArray<ProviderSummary> | null,
): SelectableProvider[] {
  const options: SelectableProvider[] = []
  const seen = new Set<string>()
  for (const item of list || []) {
    const id = idOf(item)
    if (!id || seen.has(id)) continue
    if (item?.loginAvailable === false) continue
    seen.add(id)
    options.push({
      id,
      label: String(item?.label || '').trim(),
      source: item?.source === 'plugin' ? 'plugin' : 'builtin',
      loginAvailable: true,
    })
  }
  return options
}

/**
 * 当前选中值在列表里的落点。
 *
 * 列表是异步到的：抽屉刚打开时它还是空的（或只有首屏那几家），选中的
 * `defaultProvider` 可能压根不在里面。此时若原样保留，下面那次
 * `fetchLoginMethods` 会打一个不存在的家、登录方式列表空着 —— 看起来就是
 * 「这个提供商什么都没有」。所以：当前值仍在列表里就保留（尊重用户 / 调用方
 * 的选择），否则回落到第一项；列表为空时保持原值不动（还没读完，不该乱改）。
 */
export function resolveSelectedProvider(
  options: ReadonlyArray<SelectableProvider>,
  current?: string | null,
): string {
  const key = String(current || '').trim()
  if (key && options.some(option => option.id === key)) return key
  return options[0]?.id || key
}
