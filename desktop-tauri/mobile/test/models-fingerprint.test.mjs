// G-12 手机端模型指纹纯逻辑单测。
//
// 跑法：npm --prefix desktop-tauri/mobile run test:unit
// 或：node --test desktop-tauri/mobile/test/models-fingerprint.test.mjs
//
// 被测模块 `src/core/models-fingerprint.ts` 不 import React / 网络 / i18n，
// Node ≥ 22.6 的类型擦除可直接加载。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  FINGERPRINT_ANALYZE_PATH,
  FINGERPRINT_CHALLENGES_PATH,
  FINGERPRINT_DEFAULT_ROUNDS,
  FINGERPRINT_DEFAULT_TIMEOUT_SECS,
  FINGERPRINT_REFRESH_PATH,
  FINGERPRINT_REF_UNSET,
  FINGERPRINT_STATUS_PATH,
  buildAnalyzePayload,
  buildChallengesPayload,
  buildCopyJsonPayload,
  buildProbeTestRequest,
  candidatePercent,
  candidateRank,
  clampProbeRounds,
  clearAllFingerprints,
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
  isFingerprintVerdict,
  isNonChatModel,
  isReferenceCandidate,
  makeFingerprintKey,
  newProbeTestId,
  normalizeModelId,
  parseProbeResult,
  pickSummary,
  resetFingerprintStoreForTests,
  selectCandidates,
  setLastFingerprint,
  shouldStopAfterProbe,
  subscribeFingerprintStore,
  summarizeFingerprint,
} from '../src/core/models-fingerprint.ts'

function makeChallenge(overrides = {}) {
  return {
    id: 'ch-1',
    expected_count: 4,
    lang: 'zh',
    prompt: '请输出 4 个随机整数',
    ...overrides,
  }
}

function makeCandidate(overrides = {}) {
  return {
    model: 'model-a',
    display_name: 'Model A',
    family: 'fam-a',
    family_name: 'Family A',
    score: 1.5,
    probability: null,
    relative_share: 0.4,
    ...overrides,
  }
}

function makeAnalysis(overrides = {}) {
  const results = overrides.results || [
    makeCandidate({ model: 'model-a', display_name: 'Model A' }),
    makeCandidate({ model: 'model-b', display_name: 'Model B', relative_share: 0.3 }),
    makeCandidate({ model: 'model-c', display_name: 'Model C', relative_share: 0.2 }),
    makeCandidate({ model: 'model-ref', display_name: 'Ref Model', relative_share: 0.1 }),
  ]
  return {
    decision: 'scored',
    verdict: 'match',
    prediction: 'model-a',
    prediction_name: 'Model A',
    family_prediction: 'fam-a',
    family_prediction_name: 'Family A',
    reference_model: null,
    ranking_score: 1.5,
    probability: null,
    probability_status: 'ranking_only',
    can_supplement: true,
    used_outputs: 2,
    total_outputs: 2,
    diagnostics: [
      {
        index: 0,
        parsed_numbers: 4,
        minimum_numbers: 3,
        accepted: true,
        raw_out_of_range_count: 0,
        round_top_model: 'model-a',
        round_top_name: 'Model A',
      },
      {
        index: 1,
        parsed_numbers: 4,
        minimum_numbers: 3,
        accepted: true,
        raw_out_of_range_count: 0,
        round_top_model: 'model-b',
        round_top_name: 'Model B',
      },
    ],
    results,
    evidence: { label: 'evidence-label', reason: 'evidence-reason', method: 'cosine' },
    summary: 'summary-text',
    bank_built_at: '2026-11-30T00:00:00Z',
    bank_model_count: 12,
    ...overrides,
  }
}

test('fingerprint_verdict_meta_and_labels', async t => {
  await t.test('七种 verdict 的文案与色调对齐桌面', () => {
    assert.deepEqual(fingerprintVerdictMeta('match'), { labelKey: '指纹一致', tone: 'success' })
    assert.deepEqual(fingerprintVerdictMeta('mismatch'), { labelKey: '疑似替换', tone: 'danger' })
    assert.deepEqual(fingerprintVerdictMeta('drift'), { labelKey: '存在漂移', tone: 'warning' })
    assert.deepEqual(fingerprintVerdictMeta('blind'), { labelKey: '盲测完成', tone: 'primary' })
    assert.deepEqual(fingerprintVerdictMeta('not_model'), { labelKey: '疑似非模型', tone: 'warning' })
    assert.deepEqual(fingerprintVerdictMeta('unscorable'), { labelKey: '暂不可评分', tone: 'neutral' })
    assert.deepEqual(fingerprintVerdictMeta('error'), { labelKey: '检测失败', tone: 'danger' })
  })

  await t.test('未知 verdict 回落 error 元数据', () => {
    assert.deepEqual(fingerprintVerdictMeta('weird'), { labelKey: '检测失败', tone: 'danger' })
    assert.equal(isFingerprintVerdict('match'), true)
    assert.equal(isFingerprintVerdict('weird'), false)
    assert.equal(isFingerprintVerdict(null), false)
  })
})

test('formatting_and_round_clamp', async t => {
  await t.test('formatMs：非法值打横线，毫秒与秒两种精度', () => {
    assert.equal(formatMs(null), '—')
    assert.equal(formatMs(undefined), '—')
    assert.equal(formatMs(0), '—')
    assert.equal(formatMs(-5), '—')
    assert.equal(formatMs(Number.NaN), '—')
    assert.equal(formatMs(12), '12 ms')
    assert.equal(formatMs(999), '999 ms')
    assert.equal(formatMs(1000), '1.00 s')
    assert.equal(formatMs(4321), '4.32 s')
    assert.equal(formatMs(10000), '10.0 s')
    assert.equal(formatMs(12345), '12.3 s')
  })

  await t.test('formatBuiltDate 取前 10 位日期', () => {
    assert.equal(formatBuiltDate('2026-11-30T12:34:56Z'), '2026-11-30')
    assert.equal(formatBuiltDate('2026-11-30'), '2026-11-30')
    assert.equal(formatBuiltDate(' 2026-11 '), '2026-11')
    assert.equal(formatBuiltDate(''), '')
    assert.equal(formatBuiltDate(null), '')
  })

  await t.test('clampProbeRounds：默认 2 轮，范围 1..3', () => {
    assert.equal(FINGERPRINT_DEFAULT_ROUNDS, 2)
    assert.equal(clampProbeRounds('1'), 1)
    assert.equal(clampProbeRounds('2'), 2)
    assert.equal(clampProbeRounds('3'), 3)
    assert.equal(clampProbeRounds('4'), 3)
    assert.equal(clampProbeRounds('9'), 3)
    assert.equal(clampProbeRounds('0'), 2)
    assert.equal(clampProbeRounds('-2'), 1)
    assert.equal(clampProbeRounds('abc'), 2)
    assert.equal(clampProbeRounds(2.9), 2)
  })

  await t.test('百分比与分值文本', () => {
    assert.equal(formatPercent(0.876), '87.6%')
    assert.equal(formatPercent(0), '0.0%')
    assert.equal(formatCandidateScore(1.5), '+1.50')
    assert.equal(formatCandidateScore(-0.25), '-0.25')
    assert.equal(formatCandidateScore(0), '+0.00')
    assert.equal(formatCandidateScore(Number.NaN), '+0.00')
  })
})

test('model_helpers_and_non_chat', async t => {
  await t.test('isNonChatModel：图片 / 嵌入 / 重排 / 决策模型均为非对话', () => {
    assert.equal(isNonChatModel(null), false)
    assert.equal(isNonChatModel({ kind: 'chat', id: 'gpt-4o', provider: 'openai' }), false)
    assert.equal(isNonChatModel({ kind: 'image' }), true)
    assert.equal(isNonChatModel({ supports_image_generation: true }), true)
    assert.equal(isNonChatModel({ supports_image_editing: true }), true)
    assert.equal(isNonChatModel({ effectiveProtocol: 'images' }), true)
    assert.equal(isNonChatModel({ kind: 'embedding' }), true)
    assert.equal(isNonChatModel({ supports_embeddings: true }), true)
    assert.equal(isNonChatModel({ effectiveProtocol: 'embeddings' }), true)
    assert.equal(isNonChatModel({ kind: 'rerank' }), true)
    assert.equal(isNonChatModel({ supports_rerank: true }), true)
    assert.equal(isNonChatModel({ effectiveProtocol: 'rerank' }), true)
    assert.equal(isNonChatModel({ kind: 'decision' }), true)
    assert.equal(isNonChatModel({ supports_decisions: true }), true)
    assert.equal(isNonChatModel({ effectiveProtocol: 'decisions' }), true)
    assert.equal(isNonChatModel({ effectiveProtocol: 'systemone' }), true)
  })

  await t.test('模型 id / provider 取值回落 name 与空串', () => {
    assert.equal(fingerprintModelId({ id: 'a', name: 'b' }), 'a')
    assert.equal(fingerprintModelId({ name: 'b' }), 'b')
    assert.equal(fingerprintModelId(null), '')
    assert.equal(fingerprintModelProvider({ provider: ' openai ' }), 'openai')
    assert.equal(fingerprintModelProvider(null), '')
  })

  await t.test('normalizeModelId 与桌面归一一致（大小写 / 下划线 / 空白）', () => {
    assert.equal(normalizeModelId(' GPT_4o '), 'gpt-4o')
    assert.equal(normalizeModelId('claude   sonnet'), 'claude-sonnet')
    assert.equal(normalizeModelId('gemini_2.5_pro'), 'gemini-2.5-pro')
    assert.equal(normalizeModelId(null), '')
  })
})

test('candidate_selection_and_metrics', async t => {
  await t.test('无校准概率时用相对占比并夹到 0..100', () => {
    assert.equal(candidatePercent(makeCandidate({ relative_share: 0.42 })), 42)
    assert.equal(candidatePercent(makeCandidate({ relative_share: -1 })), 0)
    assert.equal(candidatePercent(makeCandidate({ relative_share: 2 })), 100)
    assert.equal(candidatePercent(makeCandidate({ probability: null, relative_share: Number.NaN })), 0)
  })

  await t.test('有校准概率时优先用概率', () => {
    const c = makeCandidate({ probability: 0.732, relative_share: 0.1 })
    assert.ok(Math.abs(candidatePercent(c) - 73.2) < 1e-9)
    assert.equal(hasCalibratedProbability(makeAnalysis({ probability: 0.5 })), true)
    assert.equal(hasCalibratedProbability(makeAnalysis({ probability: null })), false)
    assert.equal(hasCalibratedProbability(null), false)
  })

  await t.test('selectCandidates 取 Top3；对照模型不在 Top3 时补在末尾', () => {
    const base = makeAnalysis({ reference_model: null })
    assert.deepEqual(selectCandidates(base).map(c => c.model), ['model-a', 'model-b', 'model-c'])

    const withRef = makeAnalysis({ reference_model: 'Model_Ref' })
    assert.deepEqual(selectCandidates(withRef).map(c => c.model), ['model-a', 'model-b', 'model-c', 'model-ref'])

    const refInTop3 = makeAnalysis({ reference_model: 'model-b' })
    assert.deepEqual(selectCandidates(refInTop3).map(c => c.model), ['model-a', 'model-b', 'model-c'])

    const refMissing = makeAnalysis({ reference_model: 'not-in-list' })
    assert.deepEqual(selectCandidates(refMissing).map(c => c.model), ['model-a', 'model-b', 'model-c'])
  })

  await t.test('candidateRank 与 isReferenceCandidate', () => {
    const analysis = makeAnalysis({ reference_model: 'model-ref' })
    assert.equal(candidateRank(analysis, analysis.results[0]), 1)
    assert.equal(candidateRank(analysis, analysis.results[3]), 4)
    assert.equal(isReferenceCandidate(analysis, analysis.results[3]), true)
    assert.equal(isReferenceCandidate(analysis, analysis.results[0]), false)
    assert.equal(isReferenceCandidate(makeAnalysis({ reference_model: null }), analysis.results[3]), false)
  })
})

test('failure_hints', async t => {
  await t.test('按 HTTP 状态码返回桌面同口径提示键', () => {
    assert.equal(failureHintKey(429), '该账号对这个模型正在限流冷却，等一会儿自己会好；也可以先测别的账号。')
    assert.equal(failureHintKey(401), '上游拒绝了这条登录态：重新登录一次，或把这条账号删掉。')
    assert.equal(failureHintKey(403), '上游拒绝了这条登录态：重新登录一次，或把这条账号删掉。')
    assert.equal(failureHintKey(404), '上游不认识这个模型名：先点「获取模型」刷新清单，或核对默认绑定指向的上游模型。')
    assert.equal(failureHintKey(504), '上游没在预算内给完回答。可以只勾一个账号或减少探测轮数再试。')
    assert.equal(failureHintKey(500), '多半是上游自己的问题，过一会儿再试。')
    assert.equal(failureHintKey(503), '多半是上游自己的问题，过一会儿再试。')
    assert.equal(failureHintKey(0), '未能完成指纹采样，请检查模型、协议或管理员凭证后重试。')
    assert.equal(failureHintKey(null), '未能完成指纹采样，请检查模型、协议或管理员凭证后重试。')
  })
})

test('request_payload_builders', async t => {
  await t.test('buildChallengesPayload：初始只带 count；补测带 used_lengths', () => {
    assert.deepEqual(buildChallengesPayload(2), { count: 2 })
    assert.deepEqual(buildChallengesPayload(9), { count: 3 })
    assert.deepEqual(buildChallengesPayload(0), { count: 2 })
    assert.deepEqual(buildChallengesPayload(1, [4, 5]), { count: 1, used_lengths: [4, 5] })
    assert.deepEqual(buildChallengesPayload(1, []), { count: 1 })
  })

  await t.test('buildAnalyzePayload：轮次映射为 outputs，盲测 reference_model 为 null', () => {
    const challenge = makeChallenge({ expected_count: 5 })
    const rounds = [
      { round: 1, challenge, text: '1 2 3 4 5', durationMs: 100, tokens: 10 },
      { round: 2, challenge, text: '6 7 8 9 10', durationMs: 120, tokens: 12 },
    ]
    assert.deepEqual(buildAnalyzePayload(rounds, FINGERPRINT_REF_UNSET), {
      outputs: [
        { text: '1 2 3 4 5', expected_count: 5 },
        { text: '6 7 8 9 10', expected_count: 5 },
      ],
      reference_model: null,
    })
    assert.deepEqual(buildAnalyzePayload(rounds, ' gpt-4o ').reference_model, 'gpt-4o')
    assert.equal(buildAnalyzePayload(rounds, '').reference_model, null)
    assert.equal(buildAnalyzePayload(rounds, null).reference_model, null)
  })

  await t.test('buildProbeTestRequest：系统提示词为空、不带账号时省略 account_id', () => {
    const challenge = makeChallenge()
    const req = buildProbeTestRequest({
      provider: 'openai',
      model: 'gpt-4o',
      challenge,
      protocol: 'chat_completions',
      testId: 'tid-1',
    })
    assert.deepEqual(req, {
      provider: 'openai',
      model: 'gpt-4o',
      prompt: challenge.prompt,
      system_prompt: '',
      reasoning: '',
      stream: false,
      protocol: 'chat_completions',
      timeout_secs: FINGERPRINT_DEFAULT_TIMEOUT_SECS,
      test_id: 'tid-1',
    })
    assert.equal('account_id' in req, false)
  })

  await t.test('buildProbeTestRequest：指定账号 / 思考等级 / 超时 / 流式', () => {
    const req = buildProbeTestRequest({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      challenge: makeChallenge({ prompt: '输出 3 个整数' }),
      accountId: ' acc-9 ',
      protocol: 'anthropic',
      reasoning: 'high',
      stream: true,
      timeoutSecs: 90,
      testId: 'tid-2',
    })
    assert.equal(req.account_id, 'acc-9')
    assert.equal(req.reasoning, 'high')
    assert.equal(req.stream, true)
    assert.equal(req.timeout_secs, 90)
    assert.equal(req.protocol, 'anthropic')
    assert.equal(req.prompt, '输出 3 个整数')
  })

  await t.test('newProbeTestId 生成非空唯一 id', () => {
    const a = newProbeTestId()
    const b = newProbeTestId()
    assert.equal(typeof a, 'string')
    assert.ok(a.length >= 8)
    assert.notEqual(a, b)
  })
})

test('probe_result_parsing', async t => {
  const challenge = makeChallenge()

  await t.test('成功响应：解析 reply / 时长 / TTFB / tokens / 账号标签', () => {
    const parsed = parseProbeResult(
      1,
      challenge,
      {
        status: 200,
        reply: '3 7 11 19',
        duration_ms: 820,
        ttfb_ms: 210,
        prompt_tokens: 12,
        completion_tokens: 8,
        total_tokens: 0,
        account_name: '主账号',
        account_id: 'acc-1',
      },
      { startedAt: 1000, finishedAt: 5000 },
    )
    assert.equal(parsed.ok, true)
    assert.equal(parsed.status, 200)
    assert.equal(parsed.error, undefined)
    assert.deepEqual(parsed.record, {
      round: 1,
      challenge,
      text: '3 7 11 19',
      durationMs: 820,
      ttfbMs: 210,
      tokens: 20,
      status: 200,
      error: undefined,
    })
    assert.equal(extractAccountLabel(parsed.record && { account_name: '主账号', account_id: 'acc-1' }), '主账号')
  })

  await t.test('缺 duration_ms 用 elapsed 回落；total_tokens 优先', () => {
    const parsed = parseProbeResult(
      2,
      challenge,
      { status: 200, reply: 'ok', total_tokens: 33, prompt_tokens: 99 },
      { startedAt: 1000, finishedAt: 1450 },
    )
    assert.equal(parsed.ok, true)
    assert.equal(parsed.record.durationMs, 450)
    assert.equal(parsed.record.tokens, 33)
    assert.equal(parsed.record.ttfbMs, null)
  })

  await t.test('HTTP 错误 / 业务 error / 非 2xx 判失败', () => {
    const err = parseProbeResult(
      1,
      challenge,
      { status: 429, error: 'rate limited', reply: '' },
      { startedAt: 0, finishedAt: 10 },
    )
    assert.equal(err.ok, false)
    assert.equal(err.status, 429)
    assert.equal(err.error, 'rate limited')
    assert.equal(err.record.error, 'rate limited')

    const noStatus = parseProbeResult(
      1,
      challenge,
      { error: '', reply: 'x' },
      { startedAt: 0, finishedAt: 10 },
    )
    assert.equal(noStatus.ok, false)
    assert.equal(noStatus.status, 0)
    assert.equal(noStatus.error, 'HTTP 0')

    const httpCode = parseProbeResult(
      1,
      challenge,
      { status: 502, reply: '' },
      { startedAt: 0, finishedAt: 10 },
    )
    assert.equal(httpCode.ok, false)
    assert.equal(httpCode.error, 'HTTP 502')
  })

  await t.test('空结果返回失败记录且不抛错', () => {
    const parsed = parseProbeResult(1, challenge, null, { startedAt: 100, finishedAt: 260 })
    assert.equal(parsed.ok, false)
    assert.equal(parsed.status, 0)
    assert.equal(parsed.record.text, '')
    assert.equal(parsed.record.durationMs, 160)
    assert.equal(parsed.record.tokens, 0)
    assert.ok(parsed.error)
  })

  await t.test('extractAccountLabel 优先级与空值', () => {
    assert.equal(extractAccountLabel({ account_name: 'A', account_id: 'id' }), 'A')
    assert.equal(extractAccountLabel({ accountName: 'B', accountId: 'id' }), 'B')
    assert.equal(extractAccountLabel({ account_id: 'id' }), 'id')
    assert.equal(extractAccountLabel(null), '')
  })

  await t.test('首轮 429/401/403/404 立即收手；500 与后续轮不触发', () => {
    for (const status of [429, 401, 403, 404]) {
      assert.equal(shouldStopAfterProbe(0, false, status), true)
    }
    assert.equal(shouldStopAfterProbe(0, false, 500), false)
    assert.equal(shouldStopAfterProbe(0, false, 504), false)
    assert.equal(shouldStopAfterProbe(1, false, 429), false)
    assert.equal(shouldStopAfterProbe(0, true, 429), false)
  })
})

test('summary_and_copy_json', async t => {
  await t.test('pickSummary 优先级：mismatch > drift > not_model > match > blind', () => {
    const a = makeAnalysis({ verdict: 'blind' })
    const b = makeAnalysis({ verdict: 'match' })
    const c = makeAnalysis({ verdict: 'drift' })
    const d = makeAnalysis({ verdict: 'mismatch' })
    assert.equal(pickSummary([]), null)
    assert.equal(pickSummary([null, makeAnalysis({ verdict: 'error' })]), null)
    assert.equal(pickSummary([a]).verdict, 'blind')
    assert.equal(pickSummary([a, b]).verdict, 'match')
    assert.equal(pickSummary([a, b, c]).verdict, 'drift')
    assert.equal(pickSummary([a, b, c, d]).verdict, 'mismatch')
  })

  await t.test('summarizeFingerprint 给徽章用字段，缺名回落 prediction', () => {
    const analysis = makeAnalysis({
      verdict: 'mismatch',
      prediction: 'model-a',
      prediction_name: '',
      probability: 0.91,
      summary: 'thinks it is A',
    })
    assert.deepEqual(summarizeFingerprint(analysis), {
      verdict: 'mismatch',
      topModel: 'model-a',
      probability: 0.91,
      summary: 'thinks it is A',
    })
    const noSummary = makeAnalysis({ summary: '', evidence: { label: 'x', reason: 'fallback-reason', method: 'm' } })
    assert.equal(summarizeFingerprint(noSummary).summary, 'fallback-reason')
  })

  await t.test('buildCopyJsonPayload 字段与桌面复制 JSON 对齐', () => {
    const analysis = makeAnalysis({ reference_model: 'model-ref', probability: 0.5 })
    const challenge = makeChallenge({ expected_count: 3, lang: 'en' })
    const rounds = [
      {
        round: 1,
        challenge,
        text: '1 2 3',
        durationMs: 500,
        ttfbMs: 120,
        tokens: 15,
        status: 200,
      },
      {
        round: 2,
        challenge,
        text: '',
        durationMs: 90,
        ttfbMs: null,
        tokens: 0,
        status: 429,
        error: 'rate limited',
      },
    ]
    const payload = buildCopyJsonPayload({
      provider: 'openai',
      model: 'gpt-4o',
      protocol: 'chat_completions',
      account: '主账号',
      analysis,
      rounds,
    })
    assert.equal(payload.provider, 'openai')
    assert.equal(payload.model, 'gpt-4o')
    assert.equal(payload.protocol, 'chat_completions')
    assert.equal(payload.account, '主账号')
    assert.equal(payload.reference_model, 'model-ref')
    assert.equal(payload.decision, 'scored')
    assert.equal(payload.verdict, 'match')
    assert.equal(payload.prediction, 'model-a')
    assert.equal(payload.prediction_name, 'Model A')
    assert.equal(payload.probability, 0.5)
    assert.equal(payload.used_outputs, 2)
    assert.equal(payload.total_outputs, 2)
    assert.equal(payload.candidates.length, 4)
    assert.equal(payload.diagnostics.length, 2)
    assert.deepEqual(payload.rounds, [
      {
        round: 1,
        lang: 'en',
        expected_count: 3,
        duration_ms: 500,
        ttfb_ms: 120,
        tokens: 15,
        error: null,
      },
      {
        round: 2,
        lang: 'en',
        expected_count: 3,
        duration_ms: 90,
        ttfb_ms: null,
        tokens: 0,
        error: 'rate limited',
      },
    ])
  })
})

test('fingerprint_badge_store', async t => {
  resetFingerprintStoreForTests()

  await t.test('按 provider + model 隔离存取，at 取本地 HH:MM', () => {
    assert.equal(makeFingerprintKey('p1', 'm1'), 'p1\u0001m1')
    const now = new Date(2026, 11, 16, 9, 5, 30)
    const badge = { verdict: 'match', topModel: 'Model A', probability: 0.8, summary: 'ok' }
    const saved = setLastFingerprint('p1', 'm1', badge, now)
    assert.equal(saved.at, '09:05')
    assert.equal(saved.atMs, now.getTime())
    assert.deepEqual(getLastFingerprint('p1', 'm1'), saved)
    assert.equal(getLastFingerprint('p2', 'm1'), undefined)
    assert.equal(getLastFingerprint('p1', 'm2'), undefined)
  })

  await t.test('订阅在写入 / 清理时触发，revision 递增', () => {
    resetFingerprintStoreForTests()
    const seen = []
    const unsubscribe = subscribeFingerprintStore(() => seen.push(fingerprintStoreRevision()))
    const rev0 = fingerprintStoreRevision()
    setLastFingerprint('p', 'm', { verdict: 'blind', topModel: 'X', probability: null, summary: 's' })
    const rev1 = fingerprintStoreRevision()
    assert.equal(rev1, rev0 + 1)
    assert.deepEqual(seen, [rev1])

    assert.equal(clearLastFingerprint('p', 'm'), true)
    assert.equal(getLastFingerprint('p', 'm'), undefined)
    assert.equal(clearLastFingerprint('p', 'm'), false)
    const rev2 = fingerprintStoreRevision()
    assert.equal(rev2, rev1 + 1)
    assert.equal(seen.length, 2)

    unsubscribe()
    setLastFingerprint('p', 'm2', { verdict: 'match', topModel: 'Y', probability: 0.1, summary: 's' })
    assert.equal(seen.length, 2)
  })

  await t.test('clearAllFingerprints 返回清理条数并通知', () => {
    resetFingerprintStoreForTests()
    let count = 0
    subscribeFingerprintStore(() => { count += 1 })
    setLastFingerprint('p1', 'm1', { verdict: 'match', topModel: '', probability: null, summary: '' })
    setLastFingerprint('p1', 'm2', { verdict: 'drift', topModel: '', probability: null, summary: '' })
    assert.equal(clearAllFingerprints(), 2)
    assert.equal(clearAllFingerprints(), 0)
    assert.equal(count, 3)
    assert.equal(getLastFingerprint('p1', 'm1'), undefined)
  })
})

test('server_endpoint_constants_match_api_module', async t => {
  await t.test('端点路径与服务端路由一致', () => {
    assert.equal(FINGERPRINT_STATUS_PATH, '/api/models/fingerprint/status')
    assert.equal(FINGERPRINT_REFRESH_PATH, '/api/models/fingerprint/refresh')
    assert.equal(FINGERPRINT_CHALLENGES_PATH, '/api/models/fingerprint/challenges')
    assert.equal(FINGERPRINT_ANALYZE_PATH, '/api/models/fingerprint/analyze')
  })
})
