// 模型管理页「批量操作」与「未挂载映射清理」纯逻辑（G-11 S-98 / S-101）。
//
// 与桌面端口径对齐：
//   · 批量操作作用于选中的「提供商 × 模型」行；启用 / 禁用 / 思考等级落到该行的
//     全部绑定（默认绑定 + 别名映射）；协议只对自定义提供商模型生效；删除只对
//     手动登记（内置家 source=manual、自定义家的全部模型）生效，其余跳过并计数。
//   · 未挂载（dangling）映射来自 `/api/models/manage` 的 `mappings`，其中
//     `dangling === true` 的条目没有宿主模型行；按 provider + alias 排序，
//     由界面逐条 / 全部删除。
//
// 这一层不碰 React、不调 API，便于 node --test 直接覆盖。

import { STANDARD_REASONING_OPTIONS, isCustomProviderId, normalizeCustomProtocol } from './models-catalog'

export type ModelBatchAction = 'enable' | 'disable' | 'reasoning' | 'protocol' | 'delete'

/** 动作顺序与桌面 `models-batch-dialog.tsx` 的 ACTIONS 一致 */
export const MODEL_BATCH_ACTIONS: readonly ModelBatchAction[] = [
  'enable',
  'disable',
  'reasoning',
  'protocol',
  'delete',
]

export type BatchModelLike = {
  id?: string
  name?: string
  provider?: string
  providerLabel?: string
  source?: string
  enabled?: boolean
  reasoning?: string | null
  reasoningLevels?: string[] | null
  aliases?: string[]
}

export type BatchMappingLike = {
  alias?: string
  target?: string
  provider?: string
  enabled?: boolean
  reasoning?: string | null
  ownedBy?: string | null
  isDefault?: boolean
  dangling?: boolean
  carried?: boolean
}

export type BatchBinding = {
  alias: string
  target: string
  provider: string
  enabled: boolean
  reasoning: string
  isDefault: boolean
}

export type BatchValidation =
  | { ok: true }
  | { ok: false; code: string; errorKey: string; params?: Record<string, string | number> }

export type ModelBatchOutcome = {
  ok: number
  failed: number
  skipped: number
  firstError: string
}

export type DanglingMapping = BatchMappingLike & { alias: string; target: string }

export function normBatchId(value: unknown): string {
  return String(value ?? '').trim().toLowerCase()
}

export function batchModelId(model: BatchModelLike | null | undefined): string {
  return String(model?.id || model?.name || '').trim()
}

export function batchModelProvider(model: BatchModelLike | null | undefined): string {
  return String(model?.provider || '').trim()
}

export function modelRowKey(model: BatchModelLike | null | undefined): string {
  return `${batchModelProvider(model)}\u0001${batchModelId(model)}`
}

export function modelRefKey(provider: string | null | undefined, id: string | null | undefined): string {
  return `${String(provider || '').trim()}\u0001${String(id || '').trim()}`
}

/* ─── 多选 ─────────────────────────────────────────────────── */

export function toggleModelSelection(
  selected: ReadonlySet<string>,
  key: string,
  picked?: boolean,
): Set<string> {
  const next = new Set(selected)
  const shouldPick = picked ?? !next.has(key)
  if (shouldPick) next.add(key)
  else next.delete(key)
  return next
}

/** 全选 / 取消全选当前筛选结果（跨分页：传入完整 filteredModels，不是当前页切片） */
export function selectAllModels<T extends BatchModelLike>(
  filtered: readonly T[] | null | undefined,
  selected: ReadonlySet<string>,
  picked = true,
): Set<string> {
  const next = new Set(selected)
  for (const model of Array.isArray(filtered) ? filtered : []) {
    const key = modelRowKey(model)
    if (!batchModelId(model)) continue
    if (picked) next.add(key)
    else next.delete(key)
  }
  return next
}

export function allModelsSelected<T extends BatchModelLike>(
  filtered: readonly T[] | null | undefined,
  selected: ReadonlySet<string>,
): boolean {
  const list = (Array.isArray(filtered) ? filtered : []).filter(model => Boolean(batchModelId(model)))
  return list.length > 0 && list.every(model => selected.has(modelRowKey(model)))
}

export function someModelsSelected<T extends BatchModelLike>(
  filtered: readonly T[] | null | undefined,
  selected: ReadonlySet<string>,
): boolean {
  const list = Array.isArray(filtered) ? filtered : []
  return list.some(model => Boolean(batchModelId(model)) && selected.has(modelRowKey(model)))
}

export function selectedModelsOf<T extends BatchModelLike>(
  models: readonly T[] | null | undefined,
  selected: ReadonlySet<string>,
): T[] {
  return (Array.isArray(models) ? models : []).filter(
    model => Boolean(batchModelId(model)) && selected.has(modelRowKey(model)),
  )
}

/** 选区里已不在当前列表中的键（切换筛选后提示用） */
export function hiddenSelectedCount<T extends BatchModelLike>(
  models: readonly T[] | null | undefined,
  selected: ReadonlySet<string>,
): number {
  const present = new Set(
    (Array.isArray(models) ? models : []).filter(model => Boolean(batchModelId(model))).map(modelRowKey),
  )
  let count = 0
  for (const key of selected) if (!present.has(key)) count += 1
  return count
}

/* ─── 可操作性判定 ─────────────────────────────────────────── */

export function isCustomModel(model: BatchModelLike | null | undefined): boolean {
  return isCustomProviderId(model?.provider)
}

/** 可删除边界：手动登记（内置家 source=manual）或自定义提供商的全部模型 */
export function isRemovableModel(model: BatchModelLike | null | undefined): boolean {
  return isCustomModel(model) || model?.source === 'manual'
}

/** 动作列表：选中集合里没有自定义提供商模型时隐藏「设置请求协议」（同桌面） */
export function availableModelBatchActions(models: readonly BatchModelLike[] | null | undefined): ModelBatchAction[] {
  const list = Array.isArray(models) ? models : []
  const hasCustom = list.some(isCustomModel)
  return MODEL_BATCH_ACTIONS.filter(action => action !== 'protocol' || hasCustom)
}

export type BatchSkipReason = 'not_removable' | 'not_custom'

export function batchSkipReason(
  model: BatchModelLike | null | undefined,
  action: ModelBatchAction,
): BatchSkipReason | null {
  if (action === 'delete' && !isRemovableModel(model)) return 'not_removable'
  if (action === 'protocol' && !isCustomModel(model)) return 'not_custom'
  return null
}

export function planModelBatch<T extends BatchModelLike>(
  models: readonly T[] | null | undefined,
  action: ModelBatchAction,
): { runnable: T[]; skipped: Array<{ model: T; reason: BatchSkipReason }> } {
  const runnable: T[] = []
  const skipped: Array<{ model: T; reason: BatchSkipReason }> = []
  for (const model of Array.isArray(models) ? models : []) {
    const reason = batchSkipReason(model, action)
    if (reason) skipped.push({ model, reason })
    else runnable.push(model)
  }
  return { runnable, skipped }
}

/* ─── 绑定归属（对齐桌面 bindingsOf） ──────────────────────── */

function sameId(left: unknown, right: unknown): boolean {
  return normBatchId(left) === normBatchId(right)
}

function exactId(left: unknown, right: unknown): boolean {
  return String(left ?? '').trim() === String(right ?? '').trim()
}

/**
 * 某模型行的全部绑定：合成的默认绑定（alias == target == 模型 id）+ 指向它的别名映射。
 * 旧版映射可能缺 provider（全局条目），对任何承载它的家都命中。
 */
export function modelBindingsOf(
  model: BatchModelLike | null | undefined,
  mappings: readonly BatchMappingLike[] | null | undefined,
): BatchBinding[] {
  const id = batchModelId(model)
  const provider = batchModelProvider(model)
  if (!id) return []
  const unique = new Map<string, BatchMappingLike>()
  for (const mapping of Array.isArray(mappings) ? mappings : []) {
    const alias = String(mapping?.alias ?? '').trim()
    const target = String(mapping?.target ?? '').trim()
    if (!alias || !target) continue
    if (!sameId(target, id)) continue
    if (mapping.provider && provider && !sameId(mapping.provider, provider)) continue
    if (!unique.has(alias) || mapping.provider) unique.set(alias, { ...mapping, alias, target })
  }
  const defaults = unique.get(id)
  unique.delete(id)
  const rows: BatchBinding[] = [
    {
      alias: id,
      target: id,
      provider,
      enabled: model?.enabled !== false && defaults?.enabled !== false,
      reasoning: typeof defaults?.reasoning === 'string' ? defaults.reasoning : '',
      isDefault: true,
    },
  ]
  for (const mapping of unique.values()) {
    rows.push({
      alias: String(mapping.alias),
      target: String(mapping.target),
      provider: String(mapping.provider || provider),
      enabled: mapping.enabled !== false,
      reasoning: typeof mapping.reasoning === 'string' ? mapping.reasoning : '',
      isDefault: false,
    })
  }
  return rows
}

/** 自定义提供商记录里的映射并入统一列表（供绑定归属与冲突检查使用） */
export function collectBatchMappings(
  manageMappings: readonly BatchMappingLike[] | null | undefined,
  customProviders: ReadonlyArray<{ id?: string; mappings?: readonly BatchMappingLike[] | null }> | null | undefined,
): BatchMappingLike[] {
  const out: BatchMappingLike[] = [...(Array.isArray(manageMappings) ? manageMappings : [])]
  for (const provider of Array.isArray(customProviders) ? customProviders : []) {
    const providerId = String(provider?.id || '').trim()
    if (!providerId) continue
    for (const mapping of Array.isArray(provider?.mappings) ? provider!.mappings! : []) {
      const alias = String(mapping?.alias ?? '').trim()
      const target = String(mapping?.target ?? '').trim()
      if (!alias || !target) continue
      out.push({ ...mapping, alias, target, provider: providerId })
    }
  }
  return out
}

/* ─── 思考等级候选与校验 ───────────────────────────────────── */

function normalizeLevels(raw: unknown): string[] {
  const values = Array.isArray(raw) ? raw : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of values) {
    const level = String(item ?? '').trim()
    if (!level) continue
    const key = level.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(level)
  }
  return out
}

/**
 * 所选模型共同可用的思考档位：声明了 reasoningLevels 的模型取交集（忽略大小写，
 * 保留首个声明列表的写法）；全部未声明时回落到全局档位，再回落到内置标准档位。
 */
export function commonReasoningChoices(
  models: readonly BatchModelLike[] | null | undefined,
  globalLevels?: readonly string[] | null,
): string[] {
  const declared = (Array.isArray(models) ? models : [])
    .map(model => normalizeLevels(model?.reasoningLevels))
    .filter(list => list.length > 0)
  if (!declared.length) {
    const global = normalizeLevels(globalLevels)
    return global.length ? global : [...STANDARD_REASONING_OPTIONS]
  }
  const [first, ...rest] = declared
  return first.filter(level =>
    rest.every(list => list.some(item => item.toLowerCase() === level.toLowerCase())),
  )
}

/* ─── 批量校验 ─────────────────────────────────────────────── */

export function validateModelBatch(
  models: readonly BatchModelLike[] | null | undefined,
  action: ModelBatchAction,
  options?: {
    reasoning?: string | null
    protocol?: string | null
    mappings?: readonly BatchMappingLike[] | null
  },
): BatchValidation {
  const list = Array.isArray(models) ? models : []
  if (!list.length) {
    return { ok: false, code: 'empty', errorKey: '没有选中的模型' }
  }
  if (action === 'enable') {
    const seen = new Map<string, string>()
    for (const model of list) {
      const modelId = batchModelId(model)
      const provider = batchModelProvider(model)
      for (const binding of modelBindingsOf(model, options?.mappings)) {
        const key = `${normBatchId(provider)}\u0001${binding.alias.toLowerCase()}`
        const previous = seen.get(key)
        if (previous !== undefined && normBatchId(previous) !== normBatchId(modelId)) {
          return {
            ok: false,
            code: 'binding_conflict',
            errorKey: '所选模型含同一提供商的同名绑定「{id}」，请分别启用，避免相互关闭',
            params: { id: binding.alias },
          }
        }
        seen.set(key, modelId)
      }
    }
  }
  if (action === 'reasoning') {
    const level = String(options?.reasoning ?? '').trim()
    if (level) {
      const incompatible = list.some(model => {
        const declared = normalizeLevels(model?.reasoningLevels)
        return declared.length > 0 && !declared.some(item => item.toLowerCase() === level.toLowerCase())
      })
      if (incompatible) {
        return {
          ok: false,
          code: 'reasoning_incompatible',
          errorKey: '所选模型没有共同可用档位，请分别设置或清除绑定。',
        }
      }
    }
  }
  if (action === 'protocol') {
    const customCount = list.filter(isCustomModel).length
    if (customCount === 0) {
      return {
        ok: false,
        code: 'protocol_no_custom',
        errorKey: '选中的模型都不是自定义提供商模型，无法按模型设置请求协议',
      }
    }
    const protocol = String(options?.protocol ?? '').trim()
    if (protocol && !normalizeCustomProtocol(protocol)) {
      return { ok: false, code: 'protocol_invalid', errorKey: '不支持的请求协议' }
    }
  }
  if (action === 'delete') {
    if (!list.some(isRemovableModel)) {
      return {
        ok: false,
        code: 'delete_none_removable',
        errorKey: '选中的模型都不是手动登记，无法删除（开关映射才是它们的手段）',
      }
    }
  }
  return { ok: true }
}

/** 执行结果：逐条串行，单条失败不中断，统计成功 / 失败 / 跳过与首个失败原因。 */
export async function runModelBatch<T extends BatchModelLike>(
  models: readonly T[] | null | undefined,
  action: ModelBatchAction,
  apply: (model: T, action: ModelBatchAction) => Promise<unknown>,
): Promise<ModelBatchOutcome> {
  let ok = 0
  let failed = 0
  let skipped = 0
  let firstError = ''
  for (const model of Array.isArray(models) ? models : []) {
    if (batchSkipReason(model, action)) {
      skipped += 1
      continue
    }
    try {
      await apply(model, action)
      ok += 1
    } catch (error) {
      failed += 1
      if (!firstError) firstError = error instanceof Error ? error.message : String(error)
    }
  }
  return { ok, failed, skipped, firstError }
}

/* ─── 未挂载映射（dangling）清理 ───────────────────────────── */

export function danglingMappings(
  mappings: readonly BatchMappingLike[] | null | undefined,
): DanglingMapping[] {
  const out: DanglingMapping[] = []
  for (const mapping of Array.isArray(mappings) ? mappings : []) {
    if (mapping?.dangling !== true) continue
    const alias = String(mapping?.alias ?? '').trim()
    const target = String(mapping?.target ?? '').trim()
    if (!alias || !target) continue
    out.push({ ...mapping, alias, target })
  }
  return out.sort(
    (left, right) =>
      String(left.provider || '').localeCompare(String(right.provider || '')) ||
      left.alias.localeCompare(right.alias) ||
      left.target.localeCompare(right.target),
  )
}

export function danglingMappingKey(mapping: BatchMappingLike): string {
  return `${String(mapping?.provider || '').trim()}\u0001${String(mapping?.alias || '').trim()}\u0001${String(mapping?.target || '').trim()}`
}

export function isDanglingDefault(mapping: BatchMappingLike): boolean {
  return (
    mapping?.isDefault === true ||
    String(mapping?.alias ?? '').trim() === String(mapping?.target ?? '').trim()
  )
}

/** 目标已下线（上游清单不再提供） / 未接入（承载它的家当前没有模型行） */
export function danglingState(mapping: BatchMappingLike): 'offline' | 'unattached' {
  return mapping?.carried === false ? 'offline' : 'unattached'
}

export async function removeDanglingMappings<T extends BatchMappingLike>(
  items: readonly T[] | null | undefined,
  remove: (item: T) => Promise<unknown>,
): Promise<{ removed: number; failed: number; firstError: string }> {
  let removed = 0
  let failed = 0
  let firstError = ''
  for (const item of Array.isArray(items) ? items : []) {
    try {
      await remove(item)
      removed += 1
    } catch (error) {
      failed += 1
      if (!firstError) firstError = error instanceof Error ? error.message : String(error)
    }
  }
  return { removed, failed, firstError }
}
