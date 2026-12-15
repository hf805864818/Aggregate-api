// G-12 手机端「模型指纹」纯逻辑（不 import React / 网络 / i18n，便于 node --test 直接加载）。
//
// 口径对齐桌面端：
//   - `desktop-tauri/ui-islands/src/islands/model-fingerprint-store.ts`（类型 / 判定文案 / 徽章记录）
//   - `desktop-tauri/ui-islands/src/islands/model-fingerprint-result.tsx`（结果展示 / 复制 JSON）
//   - `desktop-tauri/ui-islands/src/islands/model-test-dialog.tsx`（探针循环 / 补测 / 失败提示）
// 服务端端点（`desktop-tauri/src-tauri/server/src/server/api/model_fingerprint.rs`）：
//   GET  /api/models/fingerprint/status
//   POST /api/models/fingerprint/refresh
//   POST /api/models/fingerprint/challenges  {count, used_lengths?}
//   POST /api/models/fingerprint/analyze     {outputs:[{text, expected_count}], reference_model?}
// 探针本身仍走 `POST /api/models/test`（真实转发链路，测试请求带 is_test 标记）。

export type FingerprintVerdict =
  | 'match'
  | 'mismatch'
  | 'drift'
  | 'blind'
  | 'not_model'
  | 'unscorable'
  | 'error'

export type FingerprintTone = 'success' | 'danger' | 'warning' | 'primary' | 'neutral'

export type FingerprintBankModel = {
  id: string
  display_name: string
  family: string
  family_name: string
}

export type FingerprintBankStatus = {
  ready: boolean
  built_at?: string | null
  model_count: number
  models: FingerprintBankModel[]
  sha256?: string | null
  source?: string | null
  checked_at_ms?: number | null
  error?: string | null
}

export type FingerprintStatusResponse = {
  status: FingerprintBankStatus
  sample_probe?: string
}

export type FingerprintRefreshResponse = {
  updated: boolean
  message: string
  status: FingerprintBankStatus
  sample_probe?: string
}

export type FingerprintChallenge = {
  id: string
  expected_count: number
  lang: string
  prompt: string
}

export type FingerprintProbeDiagnostic = {
  index: number
  parsed_numbers: number
  minimum_numbers: number
  accepted: boolean
  raw_out_of_range_count: number
  round_top_model?: string | null
  round_top_name?: string | null
}

export type FingerprintCandidate = {
  model: string
  display_name: string
  family: string
  family_name: string
  score: number
  probability: number | null
  relative_share: number
}

export type FingerprintEvidence = {
  label: string
  reason: string
  method: string
}

export type FingerprintAnalysis = {
  decision: string
  verdict: FingerprintVerdict
  prediction: string
  prediction_name: string
  family_prediction: string
  family_prediction_name: string
  reference_model?: string | null
  ranking_score?: number | null
  probability: number | null
  probability_status: string
  can_supplement: boolean
  used_outputs: number
  total_outputs: number
  diagnostics: FingerprintProbeDiagnostic[]
  results: FingerprintCandidate[]
  evidence: FingerprintEvidence
  summary: string
  bank_built_at: string
  bank_model_count: number
}

export type FingerprintAnalyzeResponse = {
  analysis?: FingerprintAnalysis
  status?: FingerprintBankStatus
}

export type FingerprintProbeOutput = {
  text: string
  expected_count: number
}

export type FingerprintRoundRecord = {
  round: number
  challenge: FingerprintChallenge
  text: string
  durationMs: number
  ttfbMs?: number | null
  tokens: number
  status?: number
  error?: string
}

export type FingerprintSlot = {
  provider: string
  model: string
  protocol: string
  accountLabel?: string
  startedAt: number
  totalRounds: number
  completedRounds: number
  phaseText: string
  activeTestId: string
  state: 'running' | 'done'
  supplementing?: boolean
  rounds: FingerprintRoundRecord[]
  analysis?: FingerprintAnalysis
  error?: string
  errorStatus?: number
}

export type LastFingerprintBadge = {
  verdict: FingerprintVerdict
  topModel: string
  probability: number | null
  summary: string
  at: string
  atMs: number
}

/** 桌面端发送的探针请求体形状（`POST /api/models/test`，snake_case 与服务端逐字对齐）。 */
export type FingerprintTestRequest = {
  provider: string
  model: string
  account_id?: string
  prompt: string
  system_prompt: string
  reasoning: string
  stream: boolean
  protocol: string
  timeout_secs: number
  test_id: string
}

/** `testModelOnline` 返回值里指纹探针需要的子集（与 ModelTestResponse 结构兼容）。 */
export type FingerprintProbeResponse = {
  ok?: boolean
  success?: boolean
  status?: number
  reply?: string
  content?: string
  error?: string
  duration_ms?: number
  durationMs?: number
  ttfb_ms?: number | null
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number }
  account_id?: string | null
  account_name?: string | null
  accountId?: string | null
  accountName?: string | null
}

export const FINGERPRINT_REF_UNSET = '__unset__'
export const FINGERPRINT_DEFAULT_ROUNDS = 2
export const FINGERPRINT_MAX_ROUNDS = 3
export const FINGERPRINT_DEFAULT_TIMEOUT_SECS = 180
export const FINGERPRINT_STATUS_PATH = '/api/models/fingerprint/status'
export const FINGERPRINT_REFRESH_PATH = '/api/models/fingerprint/refresh'
export const FINGERPRINT_CHALLENGES_PATH = '/api/models/fingerprint/challenges'
export const FINGERPRINT_ANALYZE_PATH = '/api/models/fingerprint/analyze'

const VERDICT_META: Record<FingerprintVerdict, { labelKey: string; tone: FingerprintTone }> = {
  match: { labelKey: '指纹一致', tone: 'success' },
  mismatch: { labelKey: '疑似替换', tone: 'danger' },
  drift: { labelKey: '存在漂移', tone: 'warning' },
  blind: { labelKey: '盲测完成', tone: 'primary' },
  not_model: { labelKey: '疑似非模型', tone: 'warning' },
  unscorable: { labelKey: '暂不可评分', tone: 'neutral' },
  error: { labelKey: '检测失败', tone: 'danger' },
}

const VERDICTS = new Set<string>(Object.keys(VERDICT_META))

export function isFingerprintVerdict(value: unknown): value is FingerprintVerdict {
  return typeof value === 'string' && VERDICTS.has(value)
}

export function fingerprintVerdictMeta(verdict: FingerprintVerdict | string): {
  labelKey: string
  tone: FingerprintTone
} {
  return isFingerprintVerdict(verdict) ? VERDICT_META[verdict] : VERDICT_META.error
}

export function formatMs(value: unknown): string {
  const time = Number(value)
  if (!Number.isFinite(time) || time <= 0) return '—'
  return time < 1000
    ? `${Math.round(time)} ms`
    : `${(time / 1000).toFixed(time < 10000 ? 2 : 1)} s`
}

export function formatBuiltDate(raw?: string | null): string {
  const text = String(raw || '').trim()
  if (!text) return ''
  return text.length >= 10 ? text.slice(0, 10) : text
}

export function clampProbeRounds(raw: unknown): number {
  const num = Number(raw)
  if (!Number.isFinite(num) || num === 0) return FINGERPRINT_DEFAULT_ROUNDS
  return Math.min(FINGERPRINT_MAX_ROUNDS, Math.max(1, Math.floor(num)))
}

export type FingerprintModelLike = {
  id?: string
  name?: string
  provider?: string
  kind?: string | null
  effectiveProtocol?: string | null
  supports_image_generation?: boolean
  supports_image_editing?: boolean
  supports_embeddings?: boolean
  supports_rerank?: boolean
  supports_decisions?: boolean
}

/** 与桌面 `isNonChat` 同口径：图片 / 嵌入 / 重排 / 决策模型不参与指纹检测。 */
export function isNonChatModel(model?: FingerprintModelLike | null): boolean {
  if (!model) return false
  return model.kind === 'image'
    || model.supports_image_generation === true
    || model.supports_image_editing === true
    || model.effectiveProtocol === 'images'
    || model.kind === 'embedding'
    || model.supports_embeddings === true
    || model.effectiveProtocol === 'embeddings'
    || model.kind === 'rerank'
    || model.supports_rerank === true
    || model.effectiveProtocol === 'rerank'
    || model.kind === 'decision'
    || model.supports_decisions === true
    || model.effectiveProtocol === 'decisions'
    || model.effectiveProtocol === 'systemone'
}

export function fingerprintModelId(model?: FingerprintModelLike | null): string {
  if (!model) return ''
  return String(model.id || model.name || '').trim()
}

export function fingerprintModelProvider(model?: FingerprintModelLike | null): string {
  return model ? String(model.provider || '').trim() : ''
}

export function normalizeModelId(raw: unknown): string {
  return String(raw || '').trim().toLowerCase().replace(/[_\s]+/g, '-')
}

export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

export function formatCandidateScore(score: number): string {
  const num = Number(score)
  if (!Number.isFinite(num)) return '+0.00'
  return `${num >= 0 ? '+' : ''}${num.toFixed(2)}`
}

export function hasCalibratedProbability(analysis: FingerprintAnalysis | null | undefined): boolean {
  return Boolean(analysis && analysis.probability !== null && Number.isFinite(analysis.probability))
}

/** 候选条目的进度条占比（0..100）：有校准概率用概率，否则用相对占比。 */
export function candidatePercent(candidate: FingerprintCandidate): number {
  if (candidate.probability !== null && Number.isFinite(candidate.probability)) {
    return Math.max(0, Math.min(100, candidate.probability * 100))
  }
  const share = Number(candidate.relative_share)
  if (!Number.isFinite(share)) return 0
  return Math.max(0, Math.min(100, share * 100))
}

/**
 * 展示用候选列表：Top 3；若指定了对照模型且不在 Top 3 中，把它补在后面便于对照。
 * 与桌面 `model-fingerprint-result.tsx` 的 topCandidates 口径一致。
 */
export function selectCandidates(analysis: FingerprintAnalysis): FingerprintCandidate[] {
  const top = (analysis.results || []).slice(0, 3)
  const ref = analysis.reference_model
  if (!ref) return top
  const refNorm = normalizeModelId(ref)
  if (!refNorm) return top
  const shown = top.some(c => normalizeModelId(c.model) === refNorm)
  if (shown) return top
  const extra = (analysis.results || []).find(c => normalizeModelId(c.model) === refNorm)
  if (extra) top.push(extra)
  return top
}

export function candidateRank(analysis: FingerprintAnalysis, candidate: FingerprintCandidate): number {
  return (analysis.results || []).findIndex(item => item.model === candidate.model) + 1
}

export function isReferenceCandidate(analysis: FingerprintAnalysis, candidate: FingerprintCandidate): boolean {
  const ref = analysis.reference_model
  if (!ref) return false
  return normalizeModelId(candidate.model) === normalizeModelId(ref)
}

/** 失败原因提示（中文键 = i18n 键，与桌面 STATUS_HINT 同口径；末条为手机端文案）。 */
export function failureHintKey(status: unknown): string {
  const code = Number(status) || 0
  if (code === 429) return '该账号对这个模型正在限流冷却，等一会儿自己会好；也可以先测别的账号。'
  if (code === 401 || code === 403) return '上游拒绝了这条登录态：重新登录一次，或把这条账号删掉。'
  if (code === 404) return '上游不认识这个模型名：先点「获取模型」刷新清单，或核对默认绑定指向的上游模型。'
  if (code === 504) return '上游没在预算内给完回答。可以只勾一个账号或减少探测轮数再试。'
  if (code >= 500) return '多半是上游自己的问题，过一会儿再试。'
  return '未能完成指纹采样，请检查模型、协议或管理员凭证后重试。'
}

export function newProbeTestId(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  const uuid = cryptoObj?.randomUUID?.()
  if (uuid) return uuid
  const hex = (count: number): string =>
    Array.from({ length: count }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`
}

export function buildProbeTestRequest(input: {
  provider: string
  model: string
  challenge: FingerprintChallenge
  accountId?: string
  protocol: string
  reasoning?: string
  stream?: boolean
  timeoutSecs?: number
  testId: string
}): FingerprintTestRequest {
  const request: FingerprintTestRequest = {
    provider: input.provider,
    model: input.model,
    prompt: input.challenge.prompt,
    system_prompt: '',
    reasoning: input.reasoning ?? '',
    stream: input.stream ?? false,
    protocol: input.protocol,
    timeout_secs: input.timeoutSecs ?? FINGERPRINT_DEFAULT_TIMEOUT_SECS,
    test_id: input.testId,
  }
  const accountId = String(input.accountId || '').trim()
  if (accountId) request.account_id = accountId
  return request
}

export function buildChallengesPayload(
  count: number,
  usedLengths: ReadonlyArray<number> = [],
): { count: number; used_lengths?: number[] } {
  const payload: { count: number; used_lengths?: number[] } = { count: clampProbeRounds(count) }
  if (usedLengths.length > 0) {
    payload.used_lengths = usedLengths.map(n => Number(n) || 0).filter(n => n > 0)
  }
  return payload
}

export function buildAnalyzePayload(
  rounds: ReadonlyArray<FingerprintRoundRecord>,
  referenceModel?: string | null,
): { outputs: FingerprintProbeOutput[]; reference_model: string | null } {
  const ref = String(referenceModel || '').trim()
  return {
    outputs: rounds.map(r => ({ text: r.text, expected_count: r.challenge.expected_count })),
    reference_model: ref && ref !== FINGERPRINT_REF_UNSET ? ref : null,
  }
}

export function extractAccountLabel(result?: FingerprintProbeResponse | null): string {
  if (!result) return ''
  return String(result.account_name || result.accountName || result.account_id || result.accountId || '').trim()
}

export function parseProbeResult(
  round: number,
  challenge: FingerprintChallenge,
  result: FingerprintProbeResponse | null | undefined,
  timing: { startedAt: number; finishedAt: number },
): { ok: boolean; status: number; error?: string; record: FingerprintRoundRecord } {
  const elapsed = Math.max(0, timing.finishedAt - timing.startedAt)
  if (!result) {
    const msg = '网关没有返回这次测试结果'
    return {
      ok: false,
      status: 0,
      error: msg,
      record: {
        round,
        challenge,
        text: '',
        durationMs: elapsed,
        ttfbMs: null,
        tokens: 0,
        status: 0,
        error: msg,
      },
    }
  }
  const status = Number(result.status) || 0
  const ok = !result.error && status >= 200 && status < 300
  const tokens = Number(result.total_tokens)
    || (Number(result.prompt_tokens) || 0) + (Number(result.completion_tokens) || 0)
  const durationMs = Number(result.duration_ms) || Number(result.durationMs) || elapsed
  const ttfbMs = result.ttfb_ms ?? null
  const errorText = ok ? undefined : (result.error || `HTTP ${status}`)
  return {
    ok,
    status,
    error: errorText,
    record: {
      round,
      challenge,
      text: String(result.reply ?? ''),
      durationMs,
      ttfbMs,
      tokens,
      status,
      error: errorText,
    },
  }
}

/** 桌面口径：首轮即因 429 / 401 / 403 / 404 失败时不再继续消耗剩余探针额度。 */
export function shouldStopAfterProbe(roundIndex: number, ok: boolean, status: number): boolean {
  if (roundIndex !== 0 || ok) return false
  return status === 429 || status === 401 || status === 403 || status === 404
}

export function pickSummary(analyses: ReadonlyArray<FingerprintAnalysis | null | undefined>): FingerprintAnalysis | null {
  const list = analyses.filter(
    (item): item is FingerprintAnalysis => Boolean(item && item.verdict !== 'error'),
  )
  if (!list.length) return null
  return list.find(a => a.verdict === 'mismatch')
    || list.find(a => a.verdict === 'drift')
    || list.find(a => a.verdict === 'not_model')
    || list.find(a => a.verdict === 'match')
    || list.find(a => a.verdict === 'blind')
    || list[0]
}

export function summarizeFingerprint(analysis: FingerprintAnalysis): Omit<LastFingerprintBadge, 'at' | 'atMs'> {
  return {
    verdict: analysis.verdict,
    topModel: analysis.prediction_name || analysis.prediction || '',
    probability: analysis.probability,
    summary: analysis.summary || analysis.evidence?.reason || '',
  }
}

export function buildCopyJsonPayload(input: {
  provider: string
  model: string
  protocol: string
  account?: string
  analysis: FingerprintAnalysis
  rounds: ReadonlyArray<FingerprintRoundRecord>
}): Record<string, unknown> {
  const { analysis } = input
  return {
    provider: input.provider,
    model: input.model,
    protocol: input.protocol,
    account: input.account || '',
    reference_model: analysis.reference_model || null,
    decision: analysis.decision,
    verdict: analysis.verdict,
    prediction: analysis.prediction,
    prediction_name: analysis.prediction_name,
    probability: analysis.probability,
    used_outputs: analysis.used_outputs,
    total_outputs: analysis.total_outputs,
    candidates: analysis.results,
    diagnostics: analysis.diagnostics,
    rounds: input.rounds.map(r => ({
      round: r.round,
      lang: r.challenge.lang,
      expected_count: r.challenge.expected_count,
      duration_ms: r.durationMs,
      ttfb_ms: r.ttfbMs ?? null,
      tokens: r.tokens,
      error: r.error || null,
    })),
  }
}

/* ─── 上次检测记录（内存 store；ModelsView 徽章 + 详情页清理） ───────── */

const badgeStore = new Map<string, LastFingerprintBadge>()
const badgeListeners = new Set<() => void>()
let badgeRevision = 0

export function makeFingerprintKey(provider: string, modelId: string): string {
  return `${provider}\u0001${modelId}`
}

export function subscribeFingerprintStore(listener: () => void): () => void {
  badgeListeners.add(listener)
  return () => {
    badgeListeners.delete(listener)
  }
}

export function fingerprintStoreRevision(): number {
  return badgeRevision
}

function notifyFingerprintStore(): void {
  badgeRevision += 1
  for (const listener of badgeListeners) listener()
}

export function setLastFingerprint(
  provider: string,
  modelId: string,
  badge: Omit<LastFingerprintBadge, 'at' | 'atMs'>,
  now: Date = new Date(),
): LastFingerprintBadge {
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  const entry: LastFingerprintBadge = {
    ...badge,
    at: `${hh}:${mm}`,
    atMs: now.getTime(),
  }
  badgeStore.set(makeFingerprintKey(provider, modelId), entry)
  notifyFingerprintStore()
  return entry
}

export function getLastFingerprint(provider: string, modelId: string): LastFingerprintBadge | undefined {
  return badgeStore.get(makeFingerprintKey(provider, modelId))
}

export function clearLastFingerprint(provider: string, modelId: string): boolean {
  const removed = badgeStore.delete(makeFingerprintKey(provider, modelId))
  if (removed) notifyFingerprintStore()
  return removed
}

export function clearAllFingerprints(): number {
  const count = badgeStore.size
  if (count > 0) {
    badgeStore.clear()
    notifyFingerprintStore()
  }
  return count
}

export function resetFingerprintStoreForTests(): void {
  badgeStore.clear()
  badgeListeners.clear()
  badgeRevision = 0
}
