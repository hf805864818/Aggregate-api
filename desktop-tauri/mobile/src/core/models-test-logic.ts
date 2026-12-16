/**
 * 手机端模型测试增强 —— 纯逻辑（N-11）。
 *
 * 覆盖：账号筛选、测试计划（自动/全部/指定账号 × 轮次）、并发执行器、
 * 失败分类（429 / 401 / 403 / 404 / 5xx / 超时 / 网络）、结果归一化、
 * 历史记录与图片历史的本地持久化（可注入 storage 做单测）。
 */
import type { ModelTestImage, ModelTestResponse } from './api'

export type TestJob = {
  id: string
  accountId: string
  accountLabel: string
  round: number
}

export type TestAccountLike = {
  id?: string
  provider?: string
  name?: string
  nickname?: string
  email?: string
  nameCustom?: boolean
  enabled?: boolean
  available?: boolean
  hasCredentials?: boolean
}

export type TestAccountOption = { id: string; label: string; order: number }

export function usableTestAccounts(accounts: readonly TestAccountLike[] | null | undefined, provider: string): TestAccountOption[] {
  const list = Array.isArray(accounts) ? accounts : []
  const out: TestAccountOption[] = []
  list.forEach((account, index) => {
    if (String(account?.provider ?? '') !== provider) return
    if (account?.enabled === false || account?.available === false || account?.hasCredentials === false) return
    const id = String(account?.id ?? '').trim()
    if (!id) return
    const label = (account.nameCustom === true && account.name)
      ? String(account.name)
      : String(account.nickname || account.name || account.email || id).trim()
    out.push({ id, label: label || id, order: index })
  })
  return out
}

export function clampRounds(value: unknown): number {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return 1
  return Math.min(5, Math.max(1, n))
}

export function clampConcurrency(value: unknown): number {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return 2
  return Math.min(4, Math.max(1, n))
}

export function planTestJobs(options: {
  accounts: readonly TestAccountOption[]
  selection: 'auto' | 'all' | readonly string[]
  rounds?: number
}): TestJob[] {
  const rounds = clampRounds(options?.rounds ?? 1)
  const accounts = Array.isArray(options?.accounts) ? options.accounts : []
  let targets: Array<{ id: string; label: string }> = []
  if (options.selection === 'all') {
    targets = accounts.map(account => ({ id: account.id, label: account.label }))
  } else if (Array.isArray(options.selection)) {
    const wanted = new Set(options.selection.map(String))
    targets = accounts.filter(account => wanted.has(account.id)).map(account => ({ id: account.id, label: account.label }))
    if (!targets.length) return []
  }
  if (!targets.length) {
    // 自动模式或该家没有可用账号：走网关默认路由，不点名 account_id
    targets = [{ id: '', label: '' }]
  }
  const jobs: TestJob[] = []
  for (const target of targets) {
    for (let round = 1; round <= rounds; round++) {
      jobs.push({
        id: `${target.id || 'auto'}#${round}#${jobs.length}`,
        accountId: target.id,
        accountLabel: target.label,
        round,
      })
    }
  }
  return jobs
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  onProgress?: (done: number, total: number, item: T, index: number, result: R | undefined, error: unknown) => void,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: unknown }>> {
  const total = items.length
  const results = new Array<{ ok: true; value: R } | { ok: false; error: unknown }>(total)
  const width = Math.min(total || 1, Math.max(1, Math.floor(Number(limit) || 1)))
  let cursor = 0
  let done = 0
  const runOne = async () => {
    while (true) {
      const index = cursor++
      if (index >= total) return
      try {
        const value = await worker(items[index], index)
        results[index] = { ok: true, value }
        done++
        onProgress?.(done, total, items[index], index, value, null)
      } catch (error) {
        results[index] = { ok: false, error }
        done++
        onProgress?.(done, total, items[index], index, undefined, error)
      }
    }
  }
  await Promise.all(Array.from({ length: width }, () => runOne()))
  return results
}

export type FailureCategory =
  | 'rate_limit'
  | 'auth'
  | 'not_found'
  | 'timeout'
  | 'server'
  | 'client'
  | 'network'
  | 'unknown'

export function classifyTestFailure(result: { status?: number; error?: string | null } | null | undefined): FailureCategory | null {
  if (!result) return null
  const status = Number(result.status) || 0
  const message = String(result.error || '').toLowerCase()
  if (status >= 200 && status < 300 && !result.error) return null
  if (status === 429) return 'rate_limit'
  if (status === 401 || status === 403) return 'auth'
  if (status === 404) return 'not_found'
  if (status === 504 || message.includes('timeout') || message.includes('timed out') || message.includes('超时')) return 'timeout'
  if (status >= 500) return 'server'
  if (status >= 400) return 'client'
  if (message.includes('无法连接') || message.includes('network') || message.includes('failed to fetch') || message.includes('load failed')) return 'network'
  return status > 0 ? 'unknown' : (result.error ? 'unknown' : null)
}

export function isModelTestOk(result: ModelTestResponse | null | undefined): boolean {
  if (!result) return false
  if (result.error) return false
  const status = Number(result.status)
  if (Number.isFinite(status) && status > 0) return status >= 200 && status < 300
  const images = Array.isArray(result.images) ? result.images.length : 0
  return Boolean(result.ok || result.success || result.reply || result.content || images > 0)
}

export function normalizeTestResponse(result: ModelTestResponse | null | undefined): {
  ok: boolean
  status: number
  durationMs: number | undefined
  ttfbMs: number | undefined
  accountId: string
  accountName: string
  reply: string
  reasoning: string
  images: ModelTestImage[]
  error: string
  usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
  upstreamModel: string
  upstreamReasoning: string
  attempts: number
  apiKeyName: string
  protocol: string
} {
  const r = result || {}
  const raw = r as Record<string, unknown>
  const usageRaw = (r.usage || {}) as Record<string, unknown>
  const promptTokens = numOrUndef(usageRaw.promptTokens ?? usageRaw.prompt_tokens ?? raw.prompt_tokens)
  const completionTokens = numOrUndef(usageRaw.completionTokens ?? usageRaw.completion_tokens ?? raw.completion_tokens)
  const totalTokens = numOrUndef(usageRaw.totalTokens ?? usageRaw.total_tokens ?? raw.total_tokens)
  const images = Array.isArray(r.images) ? r.images : []
  const durationMs = numOrUndef(r.durationMs ?? r.duration_ms)
  const ttfbMs = numOrUndef(r.firstByteMs ?? r.firstResponseMs ?? raw.ttfb_ms)
  return {
    ok: isModelTestOk(r),
    status: Number(r.status) || 0,
    durationMs: durationMs,
    ttfbMs: ttfbMs,
    accountId: String(r.accountId ?? r.account_id ?? ''),
    accountName: String(r.accountName ?? r.account_name ?? ''),
    reply: String(r.reply ?? r.content ?? ''),
    reasoning: String(r.reasoning ?? ''),
    images,
    error: String(r.error ?? ''),
    usage: {
      ...(promptTokens !== undefined ? { promptTokens } : {}),
      ...(completionTokens !== undefined ? { completionTokens } : {}),
      ...(totalTokens !== undefined ? { totalTokens } : {}),
    },
    upstreamModel: String(raw.upstream_model ?? ''),
    upstreamReasoning: String(raw.upstream_reasoning ?? ''),
    attempts: Number(raw.attempts) || 1,
    apiKeyName: String(r.apiKeyName ?? raw.apiKeyName ?? ''),
    protocol: String(r.protocol ?? ''),
  }
}

function numOrUndef(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

export type TestSlotState = {
  id: string
  accountId: string
  accountLabel: string
  round: number
  state: 'running' | 'done'
  startedAt: number
  finishedAt?: number
  result?: ModelTestResponse
  transportError?: string
}

export function summarizeSlots(slots: readonly TestSlotState[]): { total: number; done: number; ok: number; failed: number; running: number } {
  let ok = 0
  let failed = 0
  let running = 0
  for (const slot of slots) {
    if (slot.state === 'running') {
      running++
      continue
    }
    if (slot.transportError || !isModelTestOk(slot.result)) failed++
    else ok++
  }
  return { total: slots.length, done: slots.length - running, ok, failed, running }
}

export type TestHistoryEntry = {
  id: string
  at: number
  modelId: string
  provider: string
  protocol?: string
  prompt?: string
  accountId?: string
  accountLabel?: string
  round?: number
  ok: boolean
  status?: number
  durationMs?: number
  ttfbMs?: number
  error?: string
  reply?: string
  reasoning?: string
  images?: ModelTestImage[]
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
  upstreamModel?: string
  upstreamReasoning?: string
  attempts?: number
  apiKeyName?: string
}

export function historyModelKey(provider: string, modelId: string): string {
  return `${provider || ''}::${modelId || ''}`
}

export function historyEntryFromSlot(options: {
  slot: TestSlotState
  modelId: string
  provider: string
  protocol?: string
  prompt?: string
  now?: number
}): TestHistoryEntry {
  const { slot } = options
  const normalized = normalizeTestResponse(slot.result)
  const ok = !slot.transportError && isModelTestOk(slot.result)
  const id = `${slot.id}@${options.now ?? slot.finishedAt ?? Date.now()}`
  return {
    id,
    at: options.now ?? slot.finishedAt ?? Date.now(),
    modelId: options.modelId,
    provider: options.provider,
    protocol: options.protocol || normalized.protocol,
    prompt: options.prompt || '',
    accountId: slot.accountId || normalized.accountId,
    accountLabel: slot.accountLabel || normalized.accountName,
    round: slot.round,
    ok,
    status: normalized.status || undefined,
    durationMs: normalized.durationMs,
    ttfbMs: normalized.ttfbMs,
    error: slot.transportError || normalized.error || undefined,
    reply: normalized.reply || undefined,
    reasoning: normalized.reasoning || undefined,
    images: normalized.images.length ? normalized.images : undefined,
    usage: Object.keys(normalized.usage).length ? normalized.usage : undefined,
    upstreamModel: normalized.upstreamModel || undefined,
    upstreamReasoning: normalized.upstreamReasoning || undefined,
    attempts: normalized.attempts,
    apiKeyName: normalized.apiKeyName || undefined,
  }
}

export const TEST_HISTORY_LIMIT = 30
export const TEST_HISTORY_STORAGE_KEY = 'agent2api.mobile.modelTestHistory.v1'

export type HistoryStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStorage(): HistoryStorage | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage
  } catch {
    /* ignore */
  }
  return null
}

function readHistoryMap(storage: HistoryStorage | null): Record<string, TestHistoryEntry[]> {
  if (!storage) return {}
  try {
    const raw = storage.getItem(TEST_HISTORY_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, TestHistoryEntry[]> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(value)) out[key] = value.filter(item => item && typeof item === 'object') as TestHistoryEntry[]
    }
    return out
  } catch {
    return {}
  }
}

export function loadTestHistory(modelKey: string, storage: HistoryStorage | null = defaultStorage()): TestHistoryEntry[] {
  const list = readHistoryMap(storage)[modelKey]
  return Array.isArray(list) ? list : []
}

export function appendTestHistory(
  modelKey: string,
  entries: readonly TestHistoryEntry[],
  storage: HistoryStorage | null = defaultStorage(),
  limit = TEST_HISTORY_LIMIT,
): TestHistoryEntry[] {
  const map = readHistoryMap(storage)
  const existing = Array.isArray(map[modelKey]) ? map[modelKey] : []
  const seen = new Set(entries.map(entry => entry.id))
  const merged = [...entries, ...existing.filter(entry => !seen.has(entry.id))].slice(0, limit)
  map[modelKey] = merged
  if (storage) {
    try {
      storage.setItem(TEST_HISTORY_STORAGE_KEY, JSON.stringify(map))
    } catch {
      /* ignore quota / privacy mode */
    }
  }
  return merged
}

export function clearTestHistory(modelKey: string, storage: HistoryStorage | null = defaultStorage()): void {
  const map = readHistoryMap(storage)
  if (!(modelKey in map)) return
  delete map[modelKey]
  if (storage) {
    try {
      storage.setItem(TEST_HISTORY_STORAGE_KEY, JSON.stringify(map))
    } catch {
      /* ignore */
    }
  }
}

export function collectHistoryImages(history: readonly TestHistoryEntry[]): ModelTestImage[] {
  const seen = new Set<string>()
  const out: ModelTestImage[] = []
  for (const entry of history) {
    for (const image of entry.images || []) {
      const id = String(image?.id || '')
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push(image)
    }
  }
  return out
}

export function modelAccessKeyCanTest(key: {
  role?: string
  source?: string
  enabled?: boolean
  expired?: boolean
} | null | undefined): boolean {
  if (!key) return false
  if (key.enabled === false || key.expired === true) return false
  if (key.source === 'env') return true
  return key.role === 'admin'
}
