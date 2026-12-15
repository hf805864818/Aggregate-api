/**
 * 网关 Key 模型范围（N-12）的纯逻辑 —— 与桌面 `keys/keys-modal.tsx` 的
 * `modelOptions` / `pickedFromOptions` 同一口径，不依赖 React / 网络 / i18n，
 * 可直接被 node --test 加载。
 */

export type ListMode = 'allow' | 'deny'

export type ModelScopeOption = {
  /** 对外模型名（保留原始大小写） */
  value: string
  /** 是否已不在当前可用模型清单中（历史选中项） */
  removed: boolean
}

export function normalizeListMode(value: unknown): ListMode {
  return value === 'deny' ? 'deny' : 'allow'
}

/**
 * 计算「模型范围」候选清单：
 *   1. 提供商白名单生效（选了提供商且为 allow）时，只列这些提供商的模型；
 *   2. 提供商黑名单生效时，排除这些提供商的模型；
 *   3. 历史已选模型即使不在当前可用清单里也保留，并标记 removed；
 *   4. 按模型名小写排序，去重（大小写不敏感）。
 */
export function buildModelCandidates(
  table: Record<string, string[]> | null | undefined,
  selectedProviders: readonly string[],
  providerListMode: ListMode,
  selectedModels: readonly string[],
): ModelScopeOption[] {
  const source = table || {}
  const available = new Map<string, string>()
  const put = (value: unknown) => {
    const text = String(value ?? '').trim()
    if (!text) return
    const key = text.toLowerCase()
    if (!available.has(key)) available.set(key, text)
  }
  const providerSet = new Set(selectedProviders.map(id => String(id).toLowerCase()))
  if (providerSet.size > 0 && providerListMode === 'allow') {
    selectedProviders.forEach(id => {
      const list = source[id] ?? source[String(id).toLowerCase()]
      if (Array.isArray(list)) list.forEach(put)
    })
  } else {
    Object.entries(source).forEach(([id, list]) => {
      if (providerListMode === 'deny' && providerSet.has(id.toLowerCase())) return
      if (Array.isArray(list)) list.forEach(put)
    })
  }

  const out: ModelScopeOption[] = []
  const seen = new Set<string>()
  for (const [key, value] of available.entries()) {
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ value, removed: false })
  }
  const selectedSet = new Set<string>()
  for (const raw of selectedModels) {
    const text = String(raw ?? '').trim()
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) {
      selectedSet.add(available.get(key) || text)
      continue
    }
    if (selectedSet.has(text)) continue
    const canonical = available.get(key) || text
    selectedSet.add(canonical)
    out.push({ value: text, removed: true })
    seen.add(key)
  }
  out.sort((a, b) => (a.value.toLowerCase() < b.value.toLowerCase() ? -1 : a.value.toLowerCase() > b.value.toLowerCase() ? 1 : 0))
  return out
}

/** 把历史选中值按候选清单规范成大小写一致、顺序稳定的值数组（removed 项也保留）。 */
export function canonicalModelSelection(
  values: readonly string[],
  options: readonly ModelScopeOption[],
): string[] {
  const canonical = new Map(options.map(option => [option.value.toLowerCase(), option.value]))
  const chosen = new Set<string>()
  values.forEach(value => {
    const hit = canonical.get(String(value).trim().toLowerCase())
    if (hit) chosen.add(hit)
  })
  return options.filter(option => chosen.has(option.value)).map(option => option.value)
}

/** 按关键词过滤候选（模型名大小写不敏感）。 */
export function filterModelCandidates(
  options: readonly ModelScopeOption[],
  query: string,
): ModelScopeOption[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...options]
  return options.filter(option => option.value.toLowerCase().includes(q))
}

/** 已选数量与可选总数摘要（弹层状态行用）。 */
export function modelScopeCounts(options: readonly ModelScopeOption[], selected: readonly string[]) {
  const chosen = new Set(selected.map(value => value.toLowerCase()))
  let selectedCount = 0
  let removedCount = 0
  for (const option of options) {
    if (chosen.has(option.value.toLowerCase())) {
      selectedCount += 1
      if (option.removed) removedCount += 1
    }
  }
  return { available: options.length, selected: selectedCount, removed: removedCount }
}
