import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  analyzeFingerprint,
  fetchManageModels,
  fetchFingerprintStatus,
  generateFingerprintChallenges,
  refreshFingerprintBank,
  testModelOnline,
  type ManageModel,
  type ModelTestResponse,
} from '../core/api'
import { copyText, providerDisplayName } from '../core/format'
import { pickDefaultTestKeyId, readRememberedTestKeyId, rememberTestKeyId } from '../core/model-test-key'
import { fetchModelAccessKeys, type ModelAccessKeyChoice } from '../core/models-api'
import { modelAccessKeyCanTest } from '../core/models-test-logic'
import { serverIdentity } from '../core/servers'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  FINGERPRINT_DEFAULT_ROUNDS,
  FINGERPRINT_MAX_ROUNDS,
  FINGERPRINT_REF_UNSET,
  buildAnalyzePayload,
  buildChallengesPayload,
  buildCopyJsonPayload,
  buildProbeTestRequest,
  candidatePercent,
  candidateRank,
  clampProbeRounds,
  clearLastFingerprint,
  extractAccountLabel,
  failureHintKey,
  fingerprintModelId,
  fingerprintModelProvider,
  fingerprintStoreRevision,
  fingerprintVerdictMeta,
  formatBuiltDate,
  formatCandidateScore,
  formatMs,
  formatPercent,
  getLastFingerprint,
  hasCalibratedProbability,
  isNonChatModel,
  isReferenceCandidate,
  newProbeTestId,
  parseProbeResult,
  selectCandidates,
  setLastFingerprint,
  shouldStopAfterProbe,
  subscribeFingerprintStore,
  summarizeFingerprint,
  type FingerprintAnalysis,
  type FingerprintBankStatus,
  type FingerprintChallenge,
  type FingerprintRoundRecord,
  type FingerprintSlot,
  type FingerprintTone,
} from '../core/models-fingerprint'
import {
  BottomSheet,
  CommonCard,
  ConnectedButtonGroup,
  SectionHeader,
  TonalChip,
} from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'

const PROTOCOL_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'chat_completions', label: 'OpenAI Chat' },
  { id: 'responses', label: 'Responses' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'gemini', label: 'Gemini' },
]

const ROUND_OPTIONS: ReadonlyArray<{ value: string; labelKey: string }> = [
  { value: '2', labelKey: '标准（2 轮 · 推荐，约 1.8k–3k Token）' },
  { value: '3', labelKey: '精准（3 轮 · 计算闭集置信度，约 3k–4.5k Token）' },
  { value: '1', labelKey: '快速（1 轮 · 仅初筛排序，约 900 Token）' },
]

function modelKey(model: ManageModel): string {
  return `${fingerprintModelProvider(model)}\u0001${fingerprintModelId(model)}`
}

function toneColor(tone: FingerprintTone | 'muted'): string {
  switch (tone) {
    case 'success':
      return 'var(--fc-success)'
    case 'danger':
      return 'var(--fc-danger)'
    case 'warning':
      return 'var(--fc-warning)'
    case 'primary':
      return 'var(--fc-primary)'
    default:
      return 'var(--fc-text-tertiary)'
  }
}

function MeterBar({ percent, tone }: { percent: number; tone: FingerprintTone | 'muted' }) {
  const width = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0))
  return (
    <div
      style={{
        height: 6,
        borderRadius: 999,
        background: 'var(--fc-inset)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          width: `${width}%`,
          height: '100%',
          borderRadius: 999,
          background: toneColor(tone),
          transition: 'width 160ms ease',
        }}
      />
    </div>
  )
}

function PhaseCard({ slot, now, onAbort }: { slot: FingerprintSlot; now: number; onAbort: () => void }) {
  const maxRounds = Math.max(1, slot.totalRounds || FINGERPRINT_DEFAULT_ROUNDS)
  const pct = Math.min(95, Math.round(((slot.completedRounds + 0.3) / (maxRounds + 0.5)) * 100))
  const elapsed = Math.max(0, (now - slot.startedAt) / 1000)
  return (
    <CommonCard>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span
          style={{
            width: 16,
            height: 16,
            borderRadius: 999,
            border: '2px solid var(--fc-primary)',
            borderTopColor: 'transparent',
            display: 'inline-block',
          }}
          aria-hidden='true'
        />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className='fc-mono' style={{ fontSize: 13.5, fontWeight: 700, lineHeight: 1.45, wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {slot.model}
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5, wordBreak: 'break-word' }}>
            {providerDisplayName(slot.provider)}
            {slot.accountLabel ? ` · ${slot.accountLabel}` : ''}
          </div>
        </div>
        <span className='fc-mono' style={{ fontSize: 12, color: 'var(--fc-text-secondary)', flexShrink: 0 }}>
          {t('已等待 {seconds}s', { seconds: elapsed.toFixed(1) })}
        </span>
      </div>
      <MeterBar percent={pct} tone='primary' />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
        <span style={{ minWidth: 0, color: 'var(--fc-text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {slot.supplementing ? t('补测第 {n} 轮…', { n: slot.rounds.length + 1 }) : slot.phaseText}
        </span>
        <span className='fc-mono' style={{ color: 'var(--fc-text-secondary)', flexShrink: 0 }}>
          {t('{done}/{total} 轮', { done: slot.completedRounds, total: slot.totalRounds })}
        </span>
      </div>
      <button type='button' className='fc-btn is-sm' onClick={onAbort}>
        <GlyphIcon name='stop' size={14} />
        <span>{t('中止测试')}</span>
      </button>
    </CommonCard>
  )
}

function ErrorCard({
  slot,
  onRetry,
}: {
  slot: FingerprintSlot
  onRetry: () => void
}) {
  const totalDurationMs = slot.rounds.reduce((sum, item) => sum + (item.durationMs || 0), 0)
  const status = Number(slot.errorStatus) || 0
  const hint = failureHintKey(status)
  return (
    <CommonCard>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <TonalChip tone='danger'>{status || t('失败')}</TonalChip>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className='fc-mono' style={{ fontSize: 13, fontWeight: 700, lineHeight: 1.45, wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {slot.model}
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5, wordBreak: 'break-word' }}>
            {providerDisplayName(slot.provider)}
          </div>
        </div>
        <span className='fc-mono' style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', flexShrink: 0 }}>
          {t('用时 {time}', { time: formatMs(totalDurationMs) })}
        </span>
      </div>
      <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 13, lineHeight: 1.65 }}>
          <b style={{ color: 'var(--fc-danger)' }}>{t('检测未完成')}：</b>
          {slot.error || t('上游没有返回有效回复')}
        </div>
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
          {t(hint)}
        </p>
      </div>
      <button type='button' className='fc-btn is-primary' onClick={onRetry}>
        <GlyphIcon name='repeat' size={15} />
        <span>{t('再测一次')}</span>
      </button>
    </CommonCard>
  )
}

function ResultCard({
  slot,
  expanded,
  onToggle,
  onSupplement,
  onCopyJson,
  onClearRecord,
}: {
  slot: FingerprintSlot
  expanded: boolean
  onToggle: () => void
  onSupplement: () => void
  onCopyJson: () => void
  onClearRecord: () => void
}) {
  const analysis = slot.analysis as FingerprintAnalysis
  const meta = fingerprintVerdictMeta(analysis.verdict)
  const calibrated = hasCalibratedProbability(analysis)
  const totalDurationMs = slot.rounds.reduce((sum, item) => sum + (item.durationMs || 0), 0)
  const totalTokens = slot.rounds.reduce((sum, item) => sum + (item.tokens || 0), 0)
  const candidates = selectCandidates(analysis)
  const topTone: FingerprintTone = analysis.verdict === 'match'
    ? 'success'
    : analysis.verdict === 'mismatch'
      ? 'danger'
      : analysis.verdict === 'drift'
        ? 'warning'
        : 'primary'
  const highlight =
    analysis.verdict === 'match'
      ? { background: 'var(--fc-success-soft)', borderColor: 'var(--fc-success)' }
      : analysis.verdict === 'mismatch'
        ? { background: 'var(--fc-danger-soft)', borderColor: 'var(--fc-danger)' }
        : analysis.verdict === 'drift'
          ? { background: 'var(--fc-warning-soft)', borderColor: 'var(--fc-warning)' }
          : { background: 'var(--fc-primary-soft)', borderColor: 'var(--fc-primary)' }

  return (
    <CommonCard>
      {/* A2A-MOBILE-FP-LAYOUT-FIX：结果卡头部改为两行——第一行：结论 chip + 模型名（可换行不截断）；
          第二行：提供商/账号 与 轮次/耗时/token 标签自动换行，窄屏也不挤掉信息。 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <TonalChip tone={meta.tone}>{t(meta.labelKey)}</TonalChip>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div
              className='fc-mono'
              style={{ fontSize: 13, fontWeight: 700, lineHeight: 1.45, wordBreak: 'break-word', overflowWrap: 'anywhere' }}
            >
              {slot.model}
            </div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5, wordBreak: 'break-word' }}>
              {providerDisplayName(slot.provider)}
              {slot.accountLabel ? ` · ${t('测试账号')}：${slot.accountLabel}` : ` · ${t('自动选号')}`}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px', fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
          <span className='fc-mono'>
            {t('{rounds} 轮 · {time}', { rounds: slot.rounds.length, time: formatMs(totalDurationMs) })}
            {totalTokens > 0 ? ` · ${totalTokens.toLocaleString()} tok` : ''}
          </span>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {analysis.prediction ? (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 8px' }}>
                <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('最接近指纹')}</span>
                <span
                  className='fc-mono'
                  style={{ fontSize: 14, fontWeight: 700, lineHeight: 1.45, wordBreak: 'break-word', overflowWrap: 'anywhere' }}
                >
                  {analysis.prediction_name || analysis.prediction}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                {analysis.family_prediction_name ? (
                  <TonalChip>{analysis.family_prediction_name}</TonalChip>
                ) : null}
                {calibrated ? (
                  <span className='fc-mono' style={{ fontSize: 13, fontWeight: 700 }}>
                    {formatPercent(analysis.probability as number)}
                  </span>
                ) : (
                  <TonalChip>{t('仅排序 · 补测 3 轮算置信度')}</TonalChip>
                )}
              </div>
            </>
          ) : (
            <span style={{ fontSize: 13, fontWeight: 700 }}>{analysis.evidence?.label}</span>
          )}
        </div>
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
          {analysis.summary || analysis.evidence?.reason}
        </p>
        {analysis.can_supplement && slot.rounds.length < FINGERPRINT_MAX_ROUNDS ? (
          <button
            type='button'
            className='fc-btn is-tonal is-sm'
            style={{ alignSelf: 'flex-start' }}
            disabled={Boolean(slot.supplementing)}
            onClick={onSupplement}
          >
            <GlyphIcon name='plus' size={14} />
            <span>{slot.supplementing ? t('补测第 {n} 轮…', { n: slot.rounds.length + 1 }) : t('补测 1 轮')}</span>
          </button>
        ) : null}
      </div>

      {candidates.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {candidates.map((cand, idx) => {
            const isTop = idx === 0
            const isRef = isReferenceCandidate(analysis, cand)
            const pct = candidatePercent(cand)
            const hasProb = cand.probability !== null && Number.isFinite(cand.probability)
            const scoreText = hasProb
              ? formatPercent(cand.probability as number)
              : t('分值 {score}', { score: formatCandidateScore(cand.score) })
            return (
              <div
                key={cand.model}
                className='fc-inner-block'
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '9px 11px',
                  border: '1px solid var(--fc-divider)',
                  ...(isTop ? highlight : null),
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 12 }}>
                  <span className='fc-mono' style={{ width: 22, flexShrink: 0, color: 'var(--fc-text-secondary)', lineHeight: 1.45 }}>
                    #{candidateRank(analysis, cand)}
                  </span>
                  <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span
                      className='fc-mono'
                      style={{ fontWeight: 600, lineHeight: 1.45, wordBreak: 'break-word', overflowWrap: 'anywhere' }}
                    >
                      {cand.display_name || cand.model}
                    </span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 8px' }}>
                      {cand.family_name ? (
                        <span style={{ fontSize: 11, color: 'var(--fc-text-secondary)' }}>{cand.family_name}</span>
                      ) : null}
                      {isRef ? <TonalChip>{t('对照模型')}</TonalChip> : null}
                      <span className='fc-mono' style={{ fontSize: 11.5, fontWeight: 700 }}>{scoreText}</span>
                    </div>
                  </div>
                </div>
                <MeterBar percent={pct} tone={isTop ? topTone : 'muted'} />
              </div>
            )
          })}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <button
          type='button'
          className='fc-btn is-ghost is-sm'
          style={{ flex: '1 1 200px', minWidth: 0, justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal', height: 'auto', minHeight: 32, paddingTop: 6, paddingBottom: 6 }}
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <span style={{ lineHeight: 1.45, wordBreak: 'break-word' }}>
            {t('探针明细（有效 {used}/{total} 轮 · 对照：{ref}）', {
              used: analysis.used_outputs,
              total: analysis.total_outputs,
              ref: analysis.reference_model || t('未指定'),
            })}
          </span>
          <span aria-hidden='true' style={{ marginLeft: 'auto', fontSize: 10, flexShrink: 0 }}>
            {expanded ? '▲' : '▼'}
          </span>
        </button>
        <button type='button' className='fc-btn is-ghost is-sm' style={{ flexShrink: 0 }} onClick={onCopyJson}>
          <GlyphIcon name='copy' size={13} />
          <span>{t('复制 JSON')}</span>
        </button>
      </div>

      {expanded ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {slot.rounds.map((r: FingerprintRoundRecord, idx: number) => {
            const diag = analysis.diagnostics?.[idx]
            return (
              <div
                key={r.challenge.id || idx}
                className='fc-inner-block'
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 11.5,
                  padding: '8px 10px',
                }}
              >
                <TonalChip>{t('探针 {n}', { n: r.round })} · {r.challenge.lang}</TonalChip>
                {r.error ? (
                  <span style={{ color: 'var(--fc-danger)' }}>{r.error}</span>
                ) : (
                  <>
                    <span
                      className='fc-mono'
                      style={{ color: diag?.accepted ? 'var(--fc-text-secondary)' : 'var(--fc-warning)' }}
                    >
                      {t('提取 {got}/{req} 整数', {
                        got: diag?.parsed_numbers ?? 0,
                        req: r.challenge.expected_count,
                      })}
                    </span>
                    {diag?.round_top_name ? (
                      <>
                        <span style={{ color: 'var(--fc-text-secondary)' }}>·</span>
                        <span className='fc-mono'>
                          {t('单轮 Top1：{model}', { model: diag.round_top_name })}
                        </span>
                      </>
                    ) : null}
                  </>
                )}
                <span className='fc-mono' style={{ marginLeft: 'auto', color: 'var(--fc-text-secondary)' }}>
                  {formatMs(r.durationMs)}
                  {r.ttfbMs ? ` / ${t('首字 {ttfb}', { ttfb: formatMs(r.ttfbMs) })}` : ''}
                </span>
              </div>
            )
          })}
        </div>
      ) : null}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
          {t('行为指纹基于本地参考库统计学相似度，结果仅供参考；同系列邻近版本、不同思考档位或库外新模型可能出现接近得分。')}
        </span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type='button' className='fc-btn is-ghost is-sm' onClick={onClearRecord}>
          <GlyphIcon name='trash' size={13} />
          <span>{t('清除记录')}</span>
        </button>
      </div>
    </CommonCard>
  )
}

export function FingerprintBadge({
  provider,
  modelId,
  onClick,
}: {
  provider: string
  modelId: string
  onClick?: () => void
}) {
  useSyncExternalStore(subscribeFingerprintStore, fingerprintStoreRevision)

  const badge = getLastFingerprint(provider, modelId)
  if (!badge) return null
  const meta = fingerprintVerdictMeta(badge.verdict)
  const label = badge.verdict === 'mismatch' && badge.topModel
    ? `${t(meta.labelKey)} → ${badge.topModel}`
    : badge.verdict === 'blind' && badge.topModel
      ? `${t('指纹')} ${badge.topModel}`
      : t(meta.labelKey)
  const title = t('上次指纹检测（{at}）：{summary}', { at: badge.at, summary: badge.summary })
  return (
    <button
      type='button'
      className={`fc-chip ${meta.tone !== 'neutral' ? `tone-${meta.tone}` : ''}`}
      title={title}
      style={{ border: 'none', cursor: onClick ? 'pointer' : 'default' }}
      onClick={event => {
        event.stopPropagation()
        onClick?.()
      }}
    >
      {label}
    </button>
  )
}

export function ModelFingerprintSheet({
  initialModel,
  models: modelsProp,
  onClose,
}: {
  initialModel?: ManageModel
  models?: ManageModel[]
  onClose: () => void
}) {
  const [catalog, setCatalog] = useState<ManageModel[]>(() => modelsProp || [])
  const [selectedKey, setSelectedKey] = useState<string>(() => (initialModel ? modelKey(initialModel) : ''))
  const [refModel, setRefModel] = useState<string>(FINGERPRINT_REF_UNSET)
  const [roundsKey, setRoundsKey] = useState<string>(String(FINGERPRINT_DEFAULT_ROUNDS))
  const [protocol, setProtocol] = useState<string>('chat_completions')
  const [bankStatus, setBankStatus] = useState<FingerprintBankStatus | null>(null)
  const [bankError, setBankError] = useState('')
  const [sampleProbe, setSampleProbe] = useState('')
  const [probePreviewOpen, setProbePreviewOpen] = useState(false)
  const [bankBusy, setBankBusy] = useState(false)
  const bankAutoFetchedRef = useRef(false)
  const [slot, setSlot] = useState<FingerprintSlot | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [expanded, setExpanded] = useState(false)
  const [picker, setPicker] = useState<'model' | 'ref' | 'rounds' | null>(null)
  // A2A-MODEL-TEST-KEY-FIX：指纹探针走 `POST /api/models/test`，服务端只认网关 API Key
  // （面板会话不算）。这里与「在线测试」同一套：读 /api/model-access/keys，默认选
  // 上次记住的 / 第一把可用管理员 Key，不选就提示，绝不把面板 token 当 Key。
  const [accessKeys, setAccessKeys] = useState<ModelAccessKeyChoice[]>([])
  const [testKeyId, setTestKeyId] = useState('')
  const [keyPickerOpen, setKeyPickerOpen] = useState(false)
  const runTokenRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  useSyncExternalStore(subscribeFingerprintStore, fingerprintStoreRevision)

  // A2A-MODEL-TEST-KEY-FIX：指纹探针走 /api/models/test，服务端只认网关 API Key
  // （面板会话不算）。读 /api/model-access/keys，默认选上次记住的 / 第一把可用管理员 Key。
  const keyScope = serverIdentity()
  const testableKeys = useMemo(
    () => accessKeys.filter(modelAccessKeyCanTest).filter(key => Boolean(key.key)),
    [accessKeys],
  )
  const testKey = testableKeys.find(key => (key.id || key.name || '') === testKeyId)

  useEffect(() => {
    let alive = true
    void fetchModelAccessKeys()
      .then(res => {
        if (alive) setAccessKeys(Array.isArray(res?.keys) ? res.keys : [])
      })
      .catch(() => { /* 读不到 Key 列表时按无 Key 处理：测试前会提示 */ })
    return () => { alive = false }
  }, [])

  useEffect(() => {
    if (testKeyId) return
    if (testableKeys.length === 0) return
    const chosen = pickDefaultTestKeyId(testableKeys, readRememberedTestKeyId(keyScope))
    if (chosen) setTestKeyId(chosen)
  }, [testableKeys, testKeyId, keyScope])

  useEffect(() => {
    let alive = true
    const loadCatalog = async () => {
      if (catalog.length > 0) return
      try {
        const view = await fetchManageModels()
        if (!alive) return
        setCatalog(Array.isArray(view?.models) ? view.models : [])
      } catch {
        /* 模型列表读失败时保留初始模型 */
      }
    }
    void loadCatalog()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const allModels = useMemo(() => {
    const list = Array.isArray(catalog) ? catalog : []
    if (initialModel && !list.some(m => modelKey(m) === modelKey(initialModel))) {
      return [initialModel, ...list]
    }
    return list
  }, [catalog, initialModel])

  const chatModels = useMemo(
    () => allModels.filter(m => !isNonChatModel(m) && fingerprintModelId(m) && fingerprintModelProvider(m)),
    [allModels],
  )

  const selectedModel = useMemo(
    () => allModels.find(m => modelKey(m) === selectedKey),
    [allModels, selectedKey],
  )

  useEffect(() => {
    if (selectedKey) return
    const first = chatModels[0]
    if (first) setSelectedKey(modelKey(first))
  }, [chatModels, selectedKey])

  useEffect(() => {
    if (!selectedKey) return
    runTokenRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setSlot(null)
    setExpanded(false)
  }, [selectedKey])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const res = await fetchFingerprintStatus()
        if (!alive || !res) return
        if (res.status) {
          setBankStatus(res.status)
          setBankError('')
        }
        if (res.sample_probe) setSampleProbe(res.sample_probe)
        if (res.status && !res.status.ready && !bankAutoFetchedRef.current) {
          bankAutoFetchedRef.current = true
          setBankBusy(true)
          try {
            const refreshed = await refreshFingerprintBank()
            if (!alive || !refreshed) return
            if (refreshed.status) setBankStatus(refreshed.status)
            if (refreshed.sample_probe) setSampleProbe(refreshed.sample_probe)
          } catch (error) {
            if (alive) setBankError(error instanceof Error ? error.message : t('拉取指纹参考库失败'))
          } finally {
            if (alive) setBankBusy(false)
          }
        }
      } catch (error) {
        if (alive) setBankError(error instanceof Error ? error.message : t('拉取指纹参考库失败'))
      }
    })()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => () => {
    runTokenRef.current += 1
    abortRef.current?.abort()
  }, [])

  const running = slot?.state === 'running' || Boolean(slot?.supplementing)

  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 400)
    return () => window.clearInterval(timer)
  }, [running])

  const handleRefreshBank = async () => {
    if (bankBusy) return
    setBankBusy(true)
    try {
      const res = await refreshFingerprintBank()
      if (res?.status) {
        setBankStatus(res.status)
        setBankError('')
      } else if (res?.message) {
        setBankError(res.message)
      }
      if (res?.sample_probe) setSampleProbe(res.sample_probe)
      if (res?.status?.ready) {
        store.toast(res.message || t('本地指纹库已就绪'), 'success')
      } else {
        store.toast(res?.message || t('拉取指纹参考库失败'), 'danger')
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : t('拉取指纹参考库失败')
      setBankError(message)
      store.toast(message, 'danger')
    } finally {
      setBankBusy(false)
    }
  }

  const handleAbort = () => {
    runTokenRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setSlot(prev => {
      if (!prev) return prev
      if (prev.analysis) {
        return { ...prev, state: 'done', supplementing: false, activeTestId: '', error: undefined, errorStatus: undefined }
      }
      return { ...prev, state: 'done', supplementing: false, activeTestId: '', error: t('已中止指纹检测'), errorStatus: 0 }
    })
    store.toast(t('已中止指纹检测'))
  }

  const handleRun = async () => {
    if (!selectedModel) {
      store.toast(t('请先选择要检测的模型'), 'danger')
      return
    }
    const provider = fingerprintModelProvider(selectedModel)
    const modelId = fingerprintModelId(selectedModel)
    if (!provider || !modelId) {
      store.toast(t('请先选择要检测的模型'), 'danger')
      return
    }
    if (isNonChatModel(selectedModel)) {
      store.toast(t('该模型不是对话模型，不支持指纹检测。'), 'danger')
      return
    }
    if (running) return
    if (!testKey?.key) {
      store.toast(
        testableKeys.length === 0
          ? t('没有可用的管理员 API Key：请先在「网关 Key」页创建一把 role=admin 的 Key 后再检测')
          : t('请先选择一把管理员 API Key 再检测（右上角「API Key」）'),
        'danger',
      )
      return
    }
    if (bankStatus && !bankStatus.ready) {
      store.toast(t('指纹库尚未就绪，请先下载或检查更新。'), 'danger')
      return
    }
    const totalRounds = clampProbeRounds(roundsKey)
    const referenceModel = refModel === FINGERPRINT_REF_UNSET ? null : refModel
    const runId = runTokenRef.current + 1
    runTokenRef.current = runId
    const startedAt = Date.now()
    const controller = new AbortController()
    abortRef.current = controller
    setExpanded(false)
    setSlot({
      provider,
      model: modelId,
      protocol,
      accountLabel: '',
      startedAt,
      totalRounds,
      completedRounds: 0,
      phaseText: t('正在准备指纹探针…'),
      activeTestId: '',
      state: 'running',
      rounds: [],
    })
    const updateSlot = (patch: Partial<FingerprintSlot>) => {
      if (runTokenRef.current !== runId) return
      setSlot(prev => (prev ? { ...prev, ...patch } : prev))
    }
    try {
      const gen = await generateFingerprintChallenges(buildChallengesPayload(totalRounds))
      if (runTokenRef.current !== runId) return
      const challenges: FingerprintChallenge[] = Array.isArray(gen?.challenges) ? gen.challenges : []
      if (!challenges.length) throw new Error(t('未能生成指纹探针'))

      const records: FingerprintRoundRecord[] = []
      let firstErr: string | undefined
      let firstErrStatus: number | undefined
      let accountLabel = ''

      for (let i = 0; i < challenges.length; i += 1) {
        if (runTokenRef.current !== runId) return
        const challenge = challenges[i]
        const testId = newProbeTestId()
        updateSlot({
          activeTestId: testId,
          phaseText: t('正在发送探针 {cur}/{total}（{lang} · {n} 整数）…', {
            cur: i + 1,
            total: challenges.length,
            lang: challenge.lang,
            n: challenge.expected_count,
          }),
        })
        const probeStarted = Date.now()
        let response: ModelTestResponse | null = null
        let thrown: string | undefined
        try {
          const request = buildProbeTestRequest({
            provider,
            model: modelId,
            challenge,
            protocol,
            testId,
          })
          response = await testModelOnline(
            request as unknown as Parameters<typeof testModelOnline>[0],
            controller.signal,
            testKey?.key ? { apiKey: testKey.key } : undefined,
          )
        } catch (error) {
          if (controller.signal.aborted) return
          thrown = error instanceof Error ? error.message : String(error)
        }
        if (runTokenRef.current !== runId) return
        const parsed = thrown !== undefined
          ? parseProbeResult(i + 1, challenge, { status: 0, error: thrown }, { startedAt: probeStarted, finishedAt: Date.now() })
          : parseProbeResult(i + 1, challenge, response, { startedAt: probeStarted, finishedAt: Date.now() })
        records.push(parsed.record)
        accountLabel = accountLabel || extractAccountLabel(response)
        if (!parsed.ok && !firstErr) {
          firstErr = parsed.error
          firstErrStatus = parsed.status
        }
        updateSlot({
          completedRounds: i + 1,
          rounds: [...records],
          activeTestId: '',
          accountLabel,
        })
        if (shouldStopAfterProbe(i, parsed.ok, parsed.status)) {
          updateSlot({
            state: 'done',
            error: parsed.error,
            errorStatus: parsed.status,
            rounds: [...records],
            activeTestId: '',
          })
          return
        }
      }

      const succeeded = records.filter(r => !r.error && r.text.trim().length > 0)
      if (!succeeded.length) {
        updateSlot({
          state: 'done',
          error: firstErr || t('所有探针轮次均未返回有效正文'),
          errorStatus: firstErrStatus,
          rounds: [...records],
          activeTestId: '',
        })
        return
      }

      updateSlot({ phaseText: t('探针全部返回，正在本地比对指纹库…'), activeTestId: '' })
      const analyzed = await analyzeFingerprint(buildAnalyzePayload(records, referenceModel))
      if (runTokenRef.current !== runId) return
      if (analyzed?.status) setBankStatus(analyzed.status)
      if (!analyzed?.analysis) throw new Error(t('指纹评分返回为空'))
      const analysis = analyzed.analysis
      updateSlot({ state: 'done', activeTestId: '', rounds: [...records], analysis, accountLabel })
      setLastFingerprint(provider, modelId, summarizeFingerprint(analysis))
      store.toast(t('指纹检测完成'), 'success')
    } catch (error) {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      const status = error && typeof error === 'object' && 'status' in error
        ? Number((error as { status?: unknown }).status) || undefined
        : undefined
      updateSlot({ state: 'done', error: message, errorStatus: status, activeTestId: '' })
    } finally {
      if (abortRef.current === controller) abortRef.current = null
    }
  }

  const handleSupplement = async () => {
    const current = slot
    if (!current || current.state !== 'done' || !current.analysis || current.supplementing) return
    if (!current.analysis.can_supplement || current.rounds.length >= FINGERPRINT_MAX_ROUNDS) return
    const { provider, model: modelId, protocol: currentProtocol } = current
    const referenceModel = refModel === FINGERPRINT_REF_UNSET ? null : refModel
    const runId = runTokenRef.current + 1
    runTokenRef.current = runId
    const controller = new AbortController()
    abortRef.current = controller
    const updateSlot = (patch: Partial<FingerprintSlot>) => {
      if (runTokenRef.current !== runId) return
      setSlot(prev => (prev ? { ...prev, ...patch } : prev))
    }
    const testId = newProbeTestId()
    updateSlot({ supplementing: true, activeTestId: testId, phaseText: t('正在生成补充探针…') })
    try {
      const usedLengths = current.rounds.map(r => r.challenge.expected_count)
      const gen = await generateFingerprintChallenges(buildChallengesPayload(1, usedLengths))
      if (runTokenRef.current !== runId) return
      const challenge = gen?.challenges?.[0]
      if (!challenge) throw new Error(t('未能生成补充探针'))
      const roundNo = current.rounds.length + 1
      updateSlot({
        phaseText: t('正在发送探针 {cur}/{total}（{lang} · {n} 整数）…', {
          cur: roundNo,
          total: roundNo,
          lang: challenge.lang,
          n: challenge.expected_count,
        }),
        activeTestId: testId,
      })
      const started = Date.now()
      let parsed
      try {
        const request = buildProbeTestRequest({
          provider,
          model: modelId,
          challenge,
          protocol: currentProtocol,
          testId,
        })
        const response = await testModelOnline(
          request as unknown as Parameters<typeof testModelOnline>[0],
          controller.signal,
          testKey?.key ? { apiKey: testKey.key } : undefined,
        )
        parsed = parseProbeResult(roundNo, challenge, response, { startedAt: started, finishedAt: Date.now() })
      } catch (error) {
        if (controller.signal.aborted || runTokenRef.current !== runId) return
        parsed = parseProbeResult(
          roundNo,
          challenge,
          { status: 0, error: error instanceof Error ? error.message : String(error) },
          { startedAt: started, finishedAt: Date.now() },
        )
      }
      if (runTokenRef.current !== runId) return
      const merged = [...current.rounds, parsed.record]
      updateSlot({
        completedRounds: merged.length,
        totalRounds: merged.length,
        phaseText: t('探针全部返回，正在本地比对指纹库…'),
        activeTestId: '',
      })
      if (!parsed.ok && !parsed.record.text.trim()) {
        throw new Error(parsed.error || t('所有探针轮次均未返回有效正文'))
      }
      const analyzed = await analyzeFingerprint(buildAnalyzePayload(merged, referenceModel))
      if (runTokenRef.current !== runId) return
      if (analyzed?.status) setBankStatus(analyzed.status)
      if (!analyzed?.analysis) throw new Error(t('补测评分返回为空'))
      updateSlot({
        supplementing: false,
        activeTestId: '',
        rounds: merged,
        analysis: analyzed.analysis,
      })
      setLastFingerprint(provider, modelId, summarizeFingerprint(analyzed.analysis))
      store.toast(t('已完成第 {n} 轮补测，指纹结论已更新', { n: roundNo }), 'success')
    } catch (error) {
      if (controller.signal.aborted) return
      updateSlot({ supplementing: false, activeTestId: '' })
      store.toast(error instanceof Error ? error.message : t('补测评分返回为空'), 'danger')
    } finally {
      if (abortRef.current === controller) abortRef.current = null
    }
  }

  const handleCopyJson = async () => {
    if (!slot?.analysis) return
    const payload = buildCopyJsonPayload({
      provider: slot.provider,
      model: slot.model,
      protocol: slot.protocol,
      account: slot.accountLabel || '',
      analysis: slot.analysis,
      rounds: slot.rounds,
    })
    const ok = await copyText(JSON.stringify(payload, null, 2))
    store.toast(ok ? t('已复制指纹诊断 JSON') : t('复制失败'), ok ? 'success' : 'danger')
  }

  const handleClearRecord = () => {
    if (!selectedModel) return
    const provider = fingerprintModelProvider(selectedModel)
    const modelId = fingerprintModelId(selectedModel)
    const removed = clearLastFingerprint(provider, modelId)
    if (removed) store.toast(t('已清除指纹记录'), 'success')
    if (slot && slot.state === 'done' && !slot.supplementing) setSlot(null)
  }

  const bankModels = bankStatus?.models || []
  const refModelLabel = refModel === FINGERPRINT_REF_UNSET
    ? t('暂不指定（盲测）')
    : (bankModels.find(m => m.id === refModel)?.display_name || refModel)
  const roundOption = ROUND_OPTIONS.find(option => option.value === roundsKey) || ROUND_OPTIONS[0]
  const roundLabel = t(roundOption.labelKey)
  const builtDate = formatBuiltDate(bankStatus?.built_at)
  const selectedProvider = selectedModel ? fingerprintModelProvider(selectedModel) : ''
  const selectedId = selectedModel ? fingerprintModelId(selectedModel) : ''
  const selectedNonChat = Boolean(selectedModel && isNonChatModel(selectedModel))
  const modelLabel = selectedModel
    ? `${selectedId} · ${providerDisplayName(selectedProvider, selectedModel.providerLabel)}`
    : ''
  const recordForSelected = selectedModel
    ? getLastFingerprint(selectedProvider, selectedId)
    : undefined

  const modelOptions: PickerOption[] = chatModels.map(model => ({
    value: modelKey(model),
    label: fingerprintModelId(model),
    subtitle: providerDisplayName(fingerprintModelProvider(model), model.providerLabel),
  }))
  const refOptions: PickerOption[] = [
    { value: FINGERPRINT_REF_UNSET, label: t('暂不指定（盲测）') },
    ...bankModels.map(model => ({
      value: model.id,
      label: model.display_name || model.id,
      subtitle: model.family_name || model.family || undefined,
    })),
  ]
  const roundOptions: PickerOption[] = ROUND_OPTIONS.map(option => ({
    value: option.value,
    label: t(option.labelKey),
  }))

  const busy = running || bankBusy

  return (
    <BottomSheet
      open
      title={t('模型指纹')}
      onClose={onClose}
      footer={
        <button type='button' className='fc-btn' style={{ width: '100%' }} onClick={onClose}>
          {t('关闭')}
        </button>
      }
    >
      <CommonCard>
        <SectionHeader
          title={t('检测对象')}
          trailing={selectedNonChat ? <TonalChip tone='warning'>{t('非对话模型')}</TonalChip> : null}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{t('模型')}</span>
          <PickerTrigger
            valueLabel={modelLabel}
            placeholder={t('选择要检测的模型')}
            onClick={() => setPicker('model')}
            ariaLabel={t('选择要检测的模型')}
          />
        </div>
        {selectedNonChat ? (
          <div className='fc-inner-block' style={{ color: 'var(--fc-warning)', fontSize: 12.5 }}>
            {t('该模型不是对话模型，不支持指纹检测。')}
          </div>
        ) : null}
        {recordForSelected ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
            <span style={{ color: 'var(--fc-text-secondary)' }}>
              {t('上次指纹检测（{at}）：{summary}', { at: recordForSelected.at, summary: recordForSelected.summary })}
            </span>
            <button type='button' className='fc-btn is-ghost is-sm' onClick={handleClearRecord}>
              {t('清除记录')}
            </button>
          </div>
        ) : null}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{t('调用协议')}</span>
          <ConnectedButtonGroup
            inCard
            options={PROTOCOL_OPTIONS}
            value={protocol}
            onChange={setProtocol}
          />
        </div>

        {/* A2A-MODEL-TEST-KEY-FIX：指纹探针走 /api/models/test，必须用网关 API Key（面板会话不算） */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{t('API Key')}</span>
          <PickerTrigger
            valueLabel={testKey ? (testKey.name || testKey.id || '') : t('请选择管理员 API Key')}
            placeholder={t('请选择管理员 API Key')}
            disabled={running}
            onClick={() => setKeyPickerOpen(true)}
            ariaLabel={t('选择指纹检测使用的 API Key')}
          />
          <span style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-tertiary)' }}>
            {testableKeys.length > 0
              ? t('检测请求按所选 Key 计费并记入日志（带「测试」标记，不计入报表）。')
              : t('没有可用的管理员 API Key：请先在「网关 Key」页创建一把 role=admin 的 Key。')}
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{t('对照模型')}</span>
          <PickerTrigger
            valueLabel={refModelLabel}
            placeholder={t('暂不指定（盲测）')}
            onClick={() => setPicker('ref')}
            ariaLabel={t('对照模型')}
          />
          <span style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-secondary)' }}>
            {t('默认不指定（盲测），仅用于核对最匹配结果是否与标称一致，不影响候选排名。')}
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>{t('探测轮数')}</span>
          <PickerTrigger
            valueLabel={roundLabel}
            placeholder={t('探测轮数')}
            onClick={() => setPicker('rounds')}
            ariaLabel={t('探测轮数')}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className='fc-inner-block' style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '10px 12px' }}>
            <span style={{ minWidth: 0, flex: 1, fontSize: 12, lineHeight: 1.55, color: 'var(--fc-text-secondary)' }}>
              {bankBusy ? (
                t('正在准备本地指纹库（lmfpd）…')
              ) : bankStatus?.ready ? (
                <>
                  {t('本地指纹库：')}
                  <b style={{ color: 'var(--fc-text)' }}>lmfpd</b>
                  {t('（{n} 个基准模型{date}）', {
                    n: bankStatus.model_count,
                    date: builtDate ? ` · ${builtDate}` : '',
                  })}
                </>
              ) : (
                t('本地指纹库尚未下载（首次检测时自动获取，也可立即下载）')
              )}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {sampleProbe ? (
                <button
                  type='button'
                  className='fc-btn is-ghost is-sm'
                  onClick={() => setProbePreviewOpen(open => !open)}
                >
                  {probePreviewOpen ? t('收起探针示例') : t('查看探针示例')}
                </button>
              ) : null}
              <button
                type='button'
                className='fc-btn is-ghost is-sm'
                disabled={bankBusy}
                onClick={() => void handleRefreshBank()}
              >
                {bankBusy ? t('同步中…') : bankStatus?.ready ? t('检查更新') : t('下载指纹库')}
              </button>
            </div>
          </div>
          {bankStatus?.error && !bankStatus.ready ? (
            <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-danger)' }}>{bankStatus.error}</p>
          ) : null}
          {bankError ? (
            <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-danger)', wordBreak: 'break-word' }}>{bankError}</p>
          ) : null}
          {probePreviewOpen && sampleProbe ? (
            <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}>
                <b>{t('随机整数探针示例（每轮从 5 种语言随机抽取）')}</b>
                <span className='fc-mono' style={{ color: 'var(--fc-text-secondary)' }}>
                  {t('无 System Prompt · 禁用工具')}
                </span>
              </div>
              <p className='fc-mono' style={{ margin: 0, fontSize: 11.5, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {sampleProbe}
              </p>
            </div>
          ) : null}
        </div>

        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
          {t('发随机整数探针，本地比对行为指纹库判断实际模型')}
        </p>
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: 'var(--fc-text-secondary)' }}>
          {t('真实链路 · 每账号发 {n} 轮独立探针，本地算分不外传 · 日志带「测试」标记，不计报表', { n: roundsKey })}
        </p>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={!selectedModel || selectedNonChat || running}
            onClick={() => void handleRun()}
          >
            <GlyphIcon name='shield' size={16} />
            <span>{running ? t('检测中…') : t('开始指纹检测')}</span>
          </button>
          {running ? (
            <button type='button' className='fc-btn' onClick={handleAbort}>
              {t('中止测试')}
            </button>
          ) : null}
        </div>
      </CommonCard>

      <CommonCard>
        <SectionHeader title={t('桌面端专属（N/A）')} />
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.65, color: 'var(--fc-text-secondary)' }}>
          {t('桌面端专属能力在手机端不适用（N/A）：管理员 API Key 选择、测试节点（代理池）、多账号并行测试与在途终止。')}
        </p>
        <p style={{ margin: 0, fontSize: 12, lineHeight: 1.65, color: 'var(--fc-text-secondary)' }}>
          {t('手机端使用当前管理员会话或管理员 Key 调用测试接口，探针走与连通性测试相同的真实链路。')}
        </p>
      </CommonCard>

      {slot?.state === 'running' || slot?.supplementing ? (
        <PhaseCard slot={slot} now={now} onAbort={handleAbort} />
      ) : slot?.state === 'done' && slot.error && !slot.analysis ? (
        <ErrorCard slot={slot} onRetry={() => void handleRun()} />
      ) : slot?.state === 'done' && slot.analysis ? (
        <ResultCard
          slot={slot}
          expanded={expanded}
          onToggle={() => setExpanded(open => !open)}
          onSupplement={() => void handleSupplement()}
          onCopyJson={() => void handleCopyJson()}
          onClearRecord={handleClearRecord}
        />
      ) : null}

      <PickerSheet<string>
        open={picker === 'model'}
        title={t('选择模型')}
        options={modelOptions}
        value={selectedKey}
        searchable
        searchPlaceholder={t('搜索模型 ID、别名或提供商…')}
        emptyTitle={t('没有找到匹配的模型')}
        onSelect={value => setSelectedKey(value)}
        onClose={() => setPicker(null)}
      />
      <PickerSheet<string>
        open={picker === 'ref'}
        title={t('对照模型')}
        options={refOptions}
        value={refModel}
        searchable
        searchPlaceholder={t('搜索模型')}
        emptyTitle={t('没有找到匹配的模型')}
        onSelect={value => setRefModel(value)}
        onClose={() => setPicker(null)}
      />
      <PickerSheet<string>
        open={keyPickerOpen}
        title={t('选择指纹检测使用的 API Key')}
        options={[
          ...testableKeys.map(key => {
            const id = key.id || key.name || ''
            return {
              value: id,
              label: key.name || id,
              subtitle: `${key.masked || ''}${key.source === 'env' ? ` · ${t('环境变量 Key')}` : key.role === 'admin' ? ` · ${t('管理员')}` : ''}`,
            }
          }),
        ]}
        value={testKeyId}
        onSelect={value => {
          setTestKeyId(value)
          rememberTestKeyId(keyScope, value)
          setKeyPickerOpen(false)
        }}
        onClose={() => setKeyPickerOpen(false)}
      />
      <PickerSheet<string>
        open={picker === 'rounds'}
        title={t('探测轮数')}
        options={roundOptions}
        value={roundsKey}
        onSelect={value => setRoundsKey(value)}
        onClose={() => setPicker(null)}
      />
    </BottomSheet>
  )
}
