/**
 * 路由请求回放 / 执行追踪的纯逻辑（对齐桌面 routing-trace-model.ts 与 routing-exec-model.ts）。
 *
 * 不 import React / 网络 / i18n：UI 传入 `t`，Node 单测可直接加载本文件。
 * 所有字段都按服务端 `/api/routing/replays`、`/api/routing/trace*` 返回的 JSON 原样建模。
 */

export type Translate = (key: string, params?: Record<string, string | number>) => string

const fallbackTranslate: Translate = (key, params) => {
  if (!params) return key
  let text = key
  for (const [name, value] of Object.entries(params)) {
    text = text.split(`{${name}}`).join(String(value))
  }
  return text
}

export type ProviderNamer = (id?: string, label?: string) => string

export type TraceRouteEntry = {
  candidateId?: string
  memberId?: string | null
  model?: string | null
  id: string
  name: string
  provider: string
  providerLabel?: string
  state: string
  reason: string
  resetAt?: number | null
  priority?: number
}

export type TraceAttempt = {
  candidateId?: string
  memberId?: string
  provider?: string
  providerLabel?: string
  account?: string
  accountId?: string
  accountName?: string
  model?: string
  reasoning?: string
  reason?: string
  stickyHit?: boolean
  startedAt?: number | null
  responseAt?: number | null
  finishedAt?: number | null
  status?: number | null
  error?: string | null
  notice?: string | null
  bodyBytes?: number | null
  parallelBatch?: string
  parallelOutcome?: 'winner' | 'cancelled' | 'failed'
  errorPolicy?: unknown
  retries?: Array<{ reason?: string; status?: number | null; delayMs?: number }>
}

export type RouteConfigSnapshot = {
  groupId?: string
  groupName?: string
  members?: Array<{
    id: string
    provider: string
    model: string
    included: boolean
    accountCount: number
    accountOrderMode?: string
  }>
  capturedAt: number
  scope: string
  strategy: string
  sticky: string
  priority?: string
  providerScope?: string
  accountCount?: number
  providerCount?: number
}

export type ParallelDecision = {
  enabled?: boolean
  targetKey?: string
  concurrency?: number
  refillAttempts?: number
  spreadMode?: string
  triggerMode?: string
  attemptsStarted?: number
  failedCount?: number
  cancelledCount?: number
  winnerBatch?: string
  winnerAccount?: string
  winnerProvider?: string
}

export type TraceRouteDecision = {
  strategy?: string
  sticky?: string
  priority?: string
  stickyHit?: boolean
  picked?: string
  pickedCandidate?: string
  scope?: string
  stickyId?: string
  sessionId?: string
  sessionSource?: string
  configSnapshot?: RouteConfigSnapshot
  orderedTotal?: number
  blockedTotal?: number
  queuedTotal?: number
  blockedByReason?: Record<string, number>
  ordered?: TraceRouteEntry[]
  blocked?: TraceRouteEntry[]
  localQueueWaitMs?: number
  localQueueReason?: string
  parallel?: ParallelDecision
  compactRoute?: { source?: string; target?: string; client?: string }
  titleRoute?: { source?: string; target?: string; client?: string }
  visionCompatibility?: { mode?: string; calls?: unknown[]; target?: { model?: string } }
}

export type TraceRow = {
  traceKey?: string
  rowId?: number
  id?: string
  ts?: number
  model?: string
  clientModel?: string
  upstreamModel?: string
  provider?: string
  providerLabel?: string
  accountId?: string
  accountName?: string
  client?: string
  clientLabel?: string
  status?: number
  error?: string | null
  durationMs?: number
  attempts?: number
  attemptDetails?: TraceAttempt[]
  phase?: string
  phaseStartedAt?: number | null
  phaseElapsedMs?: number | null
  firstResponseMs?: number | null
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  clientReasoning?: string
  upstreamReasoning?: string
  apiKeyName?: string
  isTest?: boolean
  route?: TraceRouteDecision | null
}

export type TraceNode = 'overview' | 'request' | `attempt:${number}` | `candidate:${number}`
export type TraceAttemptView = TraceAttempt & { index: number; inferred?: boolean }
export type TraceCandidate = TraceRouteEntry & { kind: 'available' | 'skipped' }
export type TraceState = 'running' | 'success' | 'failed' | 'unknown' | 'pending'

export function formatTraceDuration(ms?: number | null): string {
  if (ms === undefined || ms === null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`
}

export const requestKey = (row: TraceRow) => row.traceKey || `${row.id || ''}:${row.ts ?? 0}`
export const sameRequest = (left: TraceRow, right: TraceRow) => left.traceKey && right.traceKey
  ? left.traceKey === right.traceKey
  : left.id === right.id && left.ts === right.ts

export const requestModel = (row: TraceRow, tr: Translate = fallbackTranslate) => row.clientModel || row.model || tr('模型未记录')
export const isTraceRunning = (row: TraceRow) => (row.status ?? 0) === 0 && row.error == null
export const isTraceSuccess = (row: TraceRow) => (row.status ?? 0) >= 200 && (row.status ?? 0) < 300 && row.error == null
export const isTraceCancelled = (row: TraceRow) => row.status === 499 || (row.status === 408
  && (row.error === '客户端在响应完成前断开连接' || row.error === '请求已被手动终止'))

export function tracePhase(phase?: string, tr: Translate = fallbackTranslate): string {
  return phase === 'waiting' ? tr('等待响应')
    : phase === 'streaming' ? tr('响应中')
      : phase === 'retrying' ? tr('重试中')
        : phase === 'queued' ? tr('排队中')
          : phase === 'connecting' ? tr('连接中')
            : tr('进行中')
}

export function requestStateLabel(row: TraceRow, tr: Translate = fallbackTranslate): string {
  return isTraceRunning(row) ? tracePhase(row.phase, tr)
    : isTraceCancelled(row) ? tr('已取消')
      : isTraceSuccess(row) ? tr('成功')
        : tr('失败')
}

export function traceProvider(
  id?: string,
  label?: string,
  tr: Translate = fallbackTranslate,
  providerName?: ProviderNamer,
): string {
  if (providerName) return providerName(id, label)
  return label || (id || tr('提供商未记录'))
}

export function traceAttempts(row: TraceRow): TraceAttemptView[] {
  const entries = Array.isArray(row.attemptDetails) ? row.attemptDetails : []
  if (entries.length) return entries.map((entry, index) => ({ ...entry, index }))
  if (!row.provider && !row.accountId && !row.upstreamModel) return []
  return [{
    index: Math.max(0, (row.attempts || 1) - 1),
    provider: row.provider,
    accountId: row.accountId,
    account: row.accountName,
    model: row.upstreamModel,
    inferred: true,
  }]
}

export function traceCandidates(row: TraceRow): TraceCandidate[] {
  const blocked = Array.isArray(row.route?.blocked) ? row.route!.blocked! : []
  const ordered = Array.isArray(row.route?.ordered) ? row.route!.ordered! : []
  const seen = new Set<string>()
  // 候选队列要完整呈现当时的顺位；已尝试的账号仍留在这里（尝试明细单独记录）。
  return [
    ...ordered.map(entry => ({ ...entry, kind: 'available' as const })),
    ...blocked.map(entry => ({ ...entry, kind: entry.state === 'tried' ? 'available' as const : 'skipped' as const })),
  ].filter(entry => {
    const key = entry.candidateId || `${entry.memberId || ''}:${entry.id}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function attemptState(row: TraceRow, attempt: TraceAttemptView): TraceState {
  if (attempt.parallelOutcome === 'cancelled') return 'pending'
  if (attempt.parallelOutcome === 'winner') return 'success'
  if (attempt.parallelOutcome === 'failed') return 'failed'
  const entries = traceAttempts(row)
  const maxIndex = entries.length ? Math.max(...entries.map(item => item.index)) : attempt.index
  const last = attempt.index === maxIndex && (attempt.index + 1 >= (row.attempts || 1) || attempt.inferred === true)
  if (attempt.error || (attempt.status != null && (attempt.status < 200 || attempt.status >= 300))) return 'failed'
  if (last && isTraceRunning(row)) return 'running'
  if (last && !isTraceSuccess(row)) return attempt.finishedAt != null || attempt.responseAt != null ? 'failed' : 'unknown'
  if (attempt.status != null || attempt.responseAt != null || (last && isTraceSuccess(row))) return 'success'
  return 'unknown'
}

export function attemptLabel(row: TraceRow, attempt: TraceAttemptView, tr: Translate = fallbackTranslate): string {
  if (attempt.parallelOutcome === 'cancelled') return tr('已取消 · 不计失败')
  if (attempt.parallelOutcome === 'winner') return tr('并发胜出')
  const state = attemptState(row, attempt)
  if (state === 'running') return tracePhase(row.phase, tr)
  if (state === 'failed') return tr('尝试失败')
  if (state === 'success') return attempt.index + 1 >= (row.attempts || 1) ? tr('最终承载') : tr('上游已响应')
  return tr('结果未记录')
}

export function attemptDuration(row: TraceRow, attempt: TraceAttemptView, tr: Translate = fallbackTranslate): string {
  if (attempt.startedAt != null && attempt.finishedAt != null) {
    return formatTraceDuration(Math.max(0, attempt.finishedAt - attempt.startedAt))
  }
  if (attemptState(row, attempt) === 'running') return tr('进行中')
  return tr('耗时未记录')
}

export function relativeTime(row: TraceRow, time?: number | null, tr: Translate = fallbackTranslate): string {
  return time != null ? formatTraceDuration(Math.max(0, time - (row.ts || 0))) : tr('未记录')
}

/** 上游错误常带整段 HTML，摘要只留可读文字。 */
export function errorText(value?: string | null, limit = 0): string {
  const plain = (value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return limit > 0 && plain.length > limit ? `${plain.slice(0, limit)}…` : plain
}

export function requestSummary(row: TraceRow, tr: Translate = fallbackTranslate): string {
  const switches = Math.max(0, (row.attempts || 1) - 1)
  if (isTraceRunning(row)) return tr('请求仍在处理中，当前阶段：{phase}', { phase: tracePhase(row.phase, tr) })
  if (!isTraceSuccess(row)) return errorText(row.error, 180) || tr('请求未成功完成')
  if (row.route?.parallel?.enabled) {
    const info = row.route.parallel
    return tr('并发发出 {started} 路，{account} 率先响应胜出（取消 {cancelled} 路，失败 {failed} 路）', {
      started: info.attemptsStarted ?? row.attempts ?? 1,
      account: info.winnerAccount || row.accountName || (row.providerLabel || row.provider || tr('提供商未记录')),
      cancelled: info.cancelledCount ?? 0,
      failed: info.failedCount ?? 0,
    })
  }
  if (switches) {
    return tr('经过 {n} 次切换后成功，最终承载：{account}', {
      n: switches,
      account: row.accountName || (row.providerLabel || row.provider || tr('提供商未记录')),
    })
  }
  if (row.route?.stickyHit) return tr('命中会话粘性，沿用原账号完成请求')
  return tr('请求成功完成，未发生账号切换')
}

export function candidateReason(row: TraceRow, candidate: TraceCandidate, tr: Translate = fallbackTranslate): string {
  if (candidate.kind === 'skipped') return candidate.reason || tr('当时被候选过滤规则跳过')
  if (isTraceRunning(row)) return tr('当时可用，当前请求尚未轮到这个账号')
  if (isTraceSuccess(row)) return tr('其他账号已完成请求，没有继续调用这个候选')
  return tr('候选快照中有此账号，但保存的尝试明细未显示它被调用')
}

export function formatTraceTokens(value?: number | null, tr: Translate = fallbackTranslate): string {
  return value == null ? tr('未记录') : value.toLocaleString()
}

export const traceBadgeTone = (state: TraceState) => state === 'success' ? 'success'
  : state === 'failed' ? 'danger'
    : state === 'running' ? 'primary'
      : state === 'pending' ? 'warning' : 'neutral'

/* ─── 执行追踪模型（对齐 routing-exec-model.ts）──────────────── */

export const execCandidateKey = (candidate: TraceRouteEntry) => candidate.candidateId || `${candidate.memberId || ''}:${candidate.id}`
export const execAttemptName = (attempt: TraceAttempt, tr: Translate = fallbackTranslate) =>
  attempt.account || attempt.accountName || attempt.accountId || tr('账号未记录')

export function execAttemptMatches(candidate: TraceRouteEntry, attempt: TraceAttempt): boolean {
  if (candidate.candidateId && attempt.candidateId) return candidate.candidateId === attempt.candidateId
  if (candidate.memberId && attempt.memberId && candidate.memberId !== attempt.memberId) return false
  if (candidate.provider && attempt.provider && candidate.provider !== attempt.provider) return false
  if (candidate.model && attempt.model && candidate.model !== attempt.model) return false
  return attempt.accountId ? candidate.id === attempt.accountId
    : Boolean(candidate.name && candidate.name === (attempt.account || attempt.accountName))
}

export function execLastAttempt(row: TraceRow, attempts: TraceAttemptView[] = traceAttempts(row)): TraceAttemptView | undefined {
  const winner = attempts.find(attempt => attempt.parallelOutcome === 'winner')
  if (winner) return winner
  const last = attempts[attempts.length - 1]
  return last && (last.inferred || last.index + 1 >= (row.attempts || 1)) ? last : undefined
}

export type ExecCarrier = {
  label: string
  name: string
  reason: string
  carrying: boolean
  candidate?: TraceCandidate
  last?: TraceAttemptView
}

export function execCarrier(
  row: TraceRow,
  tr: Translate = fallbackTranslate,
  providerName?: ProviderNamer,
): ExecCarrier {
  const attempts = traceAttempts(row)
  const candidates = traceCandidates(row)
  const last = execLastAttempt(row, attempts)
  const pickedId = row.accountId || row.route?.picked
  const candidate = candidates.find(item => row.route?.pickedCandidate
    ? execCandidateKey(item) === row.route.pickedCandidate
    : last ? execAttemptMatches(item, last) : Boolean(pickedId && item.id === pickedId))
  const running = isTraceRunning(row)
  const cancelled = isTraceCancelled(row)
  const success = isTraceSuccess(row)
  const name = row.accountName || last?.account || last?.accountName || candidate?.name || pickedId || last?.accountId
  const provider = traceProvider(
    row.provider || last?.provider || candidate?.provider,
    row.providerLabel || last?.providerLabel || candidate?.providerLabel,
    tr,
    providerName,
  )
  const carrying = Boolean(name && (success || (running && (last ? attemptState(row, last) !== 'failed' : row.phase !== 'retrying'))))
  let reason = errorText(last?.reason || candidate?.reason)
    || (last?.stickyHit || row.route?.stickyHit ? tr('命中会话粘滞') : tr('选路原因未记录'))
  const previous = last && attempts.find(attempt => attempt.index === last.index - 1)
  if (previous && attemptState(row, previous) === 'failed') {
    reason = `${tr('{account} 尝试失败后切换到此账号', { account: execAttemptName(previous, tr) })}：${reason}`
  }
  if (cancelled) {
    return {
      label: tr('本次结果'),
      name: tr('请求已取消'),
      reason: errorText(row.error) || tr('客户端已取消请求'),
      carrying: false,
      candidate,
      last,
    }
  }
  if (!running && !success) {
    return {
      label: tr('本次结果'),
      name: tr('请求未成功完成'),
      reason: errorText(row.error || last?.error || last?.notice) || tr('失败原因未记录'),
      carrying: false,
      candidate,
      last,
    }
  }
  if (!carrying && success) {
    return {
      label: tr('最终承载'),
      name: tr('账号未记录'),
      reason: tr('请求成功完成，未记录承载账号'),
      carrying: false,
      candidate,
      last,
    }
  }
  if (!carrying) {
    return {
      label: tr('当前状态'),
      name: tracePhase(row.phase, tr),
      reason: last && attemptState(row, last) === 'failed'
        ? errorText(last.error || last.notice) || tr('本轮尝试失败，正在退避等待或切换到下一个账号')
        : tr('尚未记录承载账号'),
      carrying: false,
      candidate,
      last,
    }
  }
  return {
    label: running ? tr('当前承载') : tr('最终承载'),
    name: `${provider} · ${name}`,
    reason,
    carrying,
    candidate,
    last,
  }
}

export type ExecAccount = {
  key: string
  name: string
  provider: string
  model?: string | null
  current: boolean
  kind: 'tried' | 'skipped' | 'idle'
  label: string
  tone: 'accent' | 'fail' | 'muted'
  reason: string
  parallelOutcome?: string
}

export function execAccounts(
  row: TraceRow,
  tr: Translate = fallbackTranslate,
  providerName?: ProviderNamer,
): ExecAccount[] {
  const attempts = traceAttempts(row)
  const candidates = traceCandidates(row)
  const carrier = execCarrier(row, tr, providerName)
  const fromAttempt = (attempt: TraceAttemptView, candidate?: TraceCandidate): ExecAccount => {
    const current = carrier.carrying && (carrier.last ? carrier.last.index === attempt.index
      : Boolean(candidate && carrier.candidate && execCandidateKey(carrier.candidate) === execCandidateKey(candidate)))
    const parallelCancelled = attempt.parallelOutcome === 'cancelled'
    const cancelled = parallelCancelled || (isTraceCancelled(row) && carrier.last?.index === attempt.index)
    const state = attemptState(row, attempt)
    const winnerLabel = attempt.parallelOutcome === 'winner'
      ? (attempt.parallelBatch ? `${attempt.parallelBatch} · ${tr('并发胜出')}` : tr('并发胜出'))
      : null
    return {
      key: candidate ? execCandidateKey(candidate) : `attempt:${attempt.index}`,
      name: candidate?.name || execAttemptName(attempt, tr),
      provider: traceProvider(candidate?.provider || attempt.provider, candidate?.providerLabel || attempt.providerLabel, tr, providerName),
      model: candidate?.model || attempt.model,
      current,
      kind: 'tried',
      label: parallelCancelled ? tr('并发取消')
        : cancelled ? tr('已取消')
          : winnerLabel || (current ? (isTraceRunning(row) ? tr('当前承载') : tr('最终承载'))
            : state === 'failed' ? tr('尝试失败')
              : state === 'success' ? tr('上游已响应')
                : state === 'running' ? tracePhase(row.phase, tr)
                  : tr('结果未记录')),
      tone: cancelled ? 'muted' : (current || attempt.parallelOutcome === 'winner') ? 'accent' : state === 'failed' ? 'fail' : 'muted',
      reason: parallelCancelled
        ? errorText(attempt.notice) || tr('其他候选已率先返回有效内容，主动取消，不计入失败')
        : errorText(cancelled ? row.error : state === 'failed' ? attempt.error || attempt.notice : attempt.reason || candidate?.reason || attempt.notice)
          || (attempt.status != null ? `HTTP ${attempt.status}` : tr('没有保存调用明细')),
      parallelOutcome: attempt.parallelOutcome,
    }
  }
  const entries = candidates.map((candidate): ExecAccount => {
    const attempt = [...attempts].reverse().find(item => execAttemptMatches(candidate, item))
    if (attempt) return fromAttempt(attempt, candidate)
    const current = carrier.carrying && Boolean(carrier.candidate && execCandidateKey(carrier.candidate) === execCandidateKey(candidate))
    return {
      key: execCandidateKey(candidate),
      name: candidate.name || candidate.id || tr('账号未记录'),
      provider: traceProvider(candidate.provider, candidate.providerLabel, tr, providerName),
      model: candidate.model,
      current,
      kind: current || candidate.state === 'tried' ? 'tried' : candidate.kind === 'skipped' ? 'skipped' : 'idle',
      label: current ? (isTraceRunning(row) ? tr('当前承载') : tr('最终承载'))
        : candidate.state === 'tried' ? tr('已尝试')
          : candidate.kind === 'skipped' ? tr('已跳过')
            : tr('未调用'),
      tone: current ? 'accent' : 'muted',
      reason: current ? carrier.reason
        : candidate.state === 'tried' ? errorText(candidate.reason) || tr('没有保存调用明细')
          : candidate.kind === 'skipped' ? errorText(candidateReason(row, candidate, tr))
            : [errorText(candidate.reason), candidateReason(row, candidate, tr)].filter(Boolean).join('，'),
    }
  })
  const hasCurrent = entries.some(entry => entry.current)
  const currentMatches = (attempt: TraceAttempt) => (row.accountId || row.route?.picked)
    ? attempt.accountId === (row.accountId || row.route?.picked)
    : Boolean(row.accountName && (attempt.account || attempt.accountName) === row.accountName)
  const current = !hasCurrent && (carrier.carrying || (!carrier.last && (row.accountId || row.accountName)))
    && !attempts.some(currentMatches) ? traceAttempts({ ...row, attemptDetails: [] }) : []
  if (current.length) {
    const attempt = current[0]
    entries.push({
      ...fromAttempt(attempt),
      key: 'current-account',
      current: carrier.carrying,
      label: carrier.carrying ? (isTraceRunning(row) ? tr('当前承载') : tr('最终承载')) : tr('结果未记录'),
      reason: carrier.carrying ? carrier.reason : tr('没有保存调用明细'),
    })
  }
  const missing = attempts.filter(attempt => !candidates.some(candidate => execAttemptMatches(candidate, attempt)))
  return [...entries, ...missing.map(attempt => fromAttempt(attempt))]
}

const reading = (value?: number | null) => value != null && Number.isFinite(value) && value >= 0 ? value : null
const relative = (row: TraceRow, value?: number | null) => {
  const base = row.ts ?? 0
  return value != null && Number.isFinite(value) && value >= base ? value - base : null
}

export type ExecSegment = { start: number; end: number; tone: 'wait' | 'frame' | 'stream' | 'fail'; label: string }
export type ExecTiming = {
  attempt: TraceAttemptView
  duration: number | null
  response: number | null
  segments: ExecSegment[]
  label: string
  tone: 'accent' | 'fail' | 'muted'
}

export function execTiming(
  row: TraceRow,
  now: number,
  tr: Translate = fallbackTranslate,
): { total: number | null; firstFrame: number | null; response: number | null; scale: number; timings: ExecTiming[] } {
  const attempts = traceAttempts(row)
  const last = execLastAttempt(row, attempts)
  const running = isTraceRunning(row)
  const total = running ? Math.max(0, now - (row.ts ?? 0)) : reading(row.durationMs)
  const firstFrame = reading(row.firstResponseMs)
  const response = last ? relative(row, last.responseAt) : null
  const timings: ExecTiming[] = attempts.map((attempt, index) => {
    const started = relative(row, attempt.startedAt)
    const responded = relative(row, attempt.responseAt)
    const state = attemptState(row, attempt)
    const parallelCancelled = attempt.parallelOutcome === 'cancelled'
    const cancelled = parallelCancelled || (isTraceCancelled(row) && attempt.index === last?.index)
    const finished = relative(row, attempt.finishedAt) ?? (state === 'running' && attempt.index === last?.index ? total : null)
    const nextStart = relative(row, attempts[index + 1]?.startedAt)
    const end = finished ?? responded
    const frame = firstFrame != null && started != null && firstFrame >= started
      && (finished == null || firstFrame <= finished) && (nextStart == null || firstFrame < nextStart) ? firstFrame : null
    const segments: ExecSegment[] = []
    const add = (start: number, stop: number, tone: ExecSegment['tone'], label: string) => {
      if (stop > start) segments.push({ start, end: stop, tone, label: `${label} ${formatTraceDuration(stop - start)}` })
    }
    if (started != null && end != null && end >= started) {
      const boundary = Math.min(end, frame ?? end, responded != null && responded >= started ? responded : end)
      add(started, boundary, state === 'failed' && frame == null && !cancelled ? 'fail' : 'wait', tr('等待响应'))
      if (frame != null && frame <= end) {
        add(boundary, frame, 'frame', tr('等待首帧'))
        add(frame, end, state === 'failed' && !cancelled ? 'fail' : 'stream', tr('输出'))
      } else {
        add(boundary, end, state === 'failed' && !cancelled ? 'fail' : 'frame', tr('响应到达后'))
      }
    }
    return {
      attempt,
      duration: started != null && finished != null && finished >= started ? finished - started : null,
      response: responded,
      segments,
      label: parallelCancelled ? tr('已取消 · 不计失败')
        : cancelled ? tr('已取消')
          : attempt.parallelOutcome === 'winner' ? tr('并发胜出')
            : state === 'running' ? tracePhase(row.phase, tr)
              : state === 'failed' ? [attempt.status != null ? String(attempt.status) : '', tr('失败')].filter(Boolean).join(' · ')
                : state === 'success' ? tr('成功')
                  : tr('结果未记录'),
      tone: cancelled ? 'muted' : attempt.parallelOutcome === 'winner' ? 'accent'
        : state === 'failed' ? 'fail' : state === 'running' ? 'accent' : 'muted',
    }
  })
  const scale = Math.max(total ?? 0, ...timings.flatMap(timing => timing.segments.map(segment => segment.end)), 1)
  return { total, firstFrame, response, scale, timings }
}

export function execScopeLabel(row: TraceRow, tr: Translate = fallbackTranslate): string {
  const snapshot = row.route?.configSnapshot
  if (snapshot?.groupId) return `${tr('自定义路由组')} · ${snapshot.groupName || snapshot.scope}`
  const scope = snapshot?.scope ?? row.route?.scope
  return scope == null ? tr('未记录') : scope ? `${tr('模型独立配置')} · ${scope}` : tr('继承全局配置')
}

export function stickyLabel(sticky?: string, tr: Translate = fallbackTranslate): string {
  return sticky === 'session' ? tr('会话内')
    : sticky === 'off' ? tr('已停用')
      : sticky === 'turn' ? tr('每轮')
        : tr('自动')
}

export function strategyLabel(strategy?: string, tr: Translate = fallbackTranslate): string {
  return strategy === 'rotate' || strategy === 'usage' ? tr('负载均衡')
    : strategy === 'provider' ? tr('家内轮询')
      : tr('顺序优先')
}

export function prioritySummaryText(priority?: string, sticky?: string, tr: Translate = fallbackTranslate): string {
  if (sticky === 'off' || sticky === 'turn') return tr('仅按消耗顺序')
  return priority === 'consumption' ? tr('消耗顺序 > 会话粘滞') : tr('会话粘滞 > 消耗顺序')
}

export function providerScopeLabel(scope?: string, tr: Translate = fallbackTranslate): string {
  return scope === 'all' ? tr('全部提供商')
    : scope === 'selected' ? tr('指定提供商')
      : tr('未记录')
}

export type RequestRewrite = {
  kind: 'compact' | 'title' | 'vision'
  label: string
  from: string
  to: string
  detail: string
}

const CLIENT_LABEL: Record<string, string> = {
  zcode: 'ZCode',
  'claude-code': 'Claude Code',
  codex: 'Codex',
}

/** 从 route 快照里读出这次请求发生过的模型改写。 */
export function requestRewrite(row: TraceRow, tr: Translate = fallbackTranslate): RequestRewrite | null {
  const route = row.route
  if (!route) return null
  const clientText = (client?: string) => client ? CLIENT_LABEL[client] || client : tr('客户端未记录')
  const compact = route.compactRoute
  if (compact?.source && compact.target) {
    return {
      kind: 'compact',
      label: tr('压缩上下文'),
      from: compact.source,
      to: compact.target,
      detail: tr('{client} 的上下文压缩请求', { client: clientText(compact.client) }),
    }
  }
  const title = route.titleRoute
  if (title?.source && title.target) {
    return {
      kind: 'title',
      label: tr('标题生成'),
      from: title.source,
      to: title.target,
      detail: tr('{client} 的标题请求', { client: clientText(title.client) }),
    }
  }
  const vision = route.visionCompatibility
  if (vision?.mode) {
    const calls = Array.isArray(vision.calls) ? vision.calls.length : 0
    const assist = vision.mode === 'assist_call' || vision.mode === 'assist'
    return {
      kind: 'vision',
      label: tr('图片兼容'),
      from: requestModel(row, tr),
      to: assist ? tr('辅助识图 · {n} 次读图', { n: calls }) : (vision.target?.model || tr('视觉模型接管')),
      detail: assist ? tr('读图结果交回原模型继续回答') : tr('整次请求交给视觉模型'),
    }
  }
  return null
}

export function requestClientLabel(row: TraceRow, tr: Translate = fallbackTranslate): string {
  if (row.client === 'other' && row.clientLabel) return `${row.clientLabel} · ${tr('未知客户端')}`
  return row.clientLabel || row.client || (row.isTest ? tr('模型测试') : tr('未记录客户端'))
}
