// G-13 路由请求回放 / 执行追踪的纯逻辑单测。
// 跑法：node --test desktop-tauri/mobile/test/routing-exec.test.mjs
// 被测模块 src/core/routing-exec.ts 不依赖 React / 网络 / i18n。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  attemptLabel,
  attemptState,
  candidateReason,
  errorText,
  execAccounts,
  execCarrier,
  execLastAttempt,
  execScopeLabel,
  execTiming,
  formatTraceDuration,
  isTraceCancelled,
  isTraceRunning,
  isTraceSuccess,
  prioritySummaryText,
  requestClientLabel,
  requestModel,
  requestRewrite,
  requestStateLabel,
  stickyLabel,
  strategyLabel,
  traceAttempts,
  traceCandidates,
  tracePhase,
} from '../src/core/routing-exec.ts'

const entry = (id, overrides = {}) => ({
  id,
  name: id.toUpperCase(),
  provider: 'workbuddy',
  state: 'usable',
  reason: '',
  ...overrides,
})

test('format_duration_and_phase_labels', async t => {
  await t.test('formatTraceDuration matches desktop thresholds', () => {
    assert.equal(formatTraceDuration(null), '—')
    assert.equal(formatTraceDuration(undefined), '—')
    assert.equal(formatTraceDuration(0), '0 ms')
    assert.equal(formatTraceDuration(499.6), '500 ms')
    assert.equal(formatTraceDuration(1500), '1.5 s')
    assert.equal(formatTraceDuration(65_000), '1:05')
  })

  await t.test('tracePhase / stickyLabel / strategyLabel / prioritySummaryText', () => {
    assert.equal(tracePhase('waiting'), '等待响应')
    assert.equal(tracePhase('streaming'), '响应中')
    assert.equal(tracePhase('retrying'), '重试中')
    assert.equal(tracePhase(undefined), '进行中')
    assert.equal(stickyLabel('session'), '会话内')
    assert.equal(stickyLabel('off'), '已停用')
    assert.equal(stickyLabel('turn'), '每轮')
    assert.equal(stickyLabel('auto'), '自动')
    assert.equal(strategyLabel('rotate'), '负载均衡')
    assert.equal(strategyLabel('provider'), '家内轮询')
    assert.equal(strategyLabel('order'), '顺序优先')
    assert.equal(prioritySummaryText('consumption', 'session'), '消耗顺序 > 会话粘滞')
    assert.equal(prioritySummaryText('sticky', 'session'), '会话粘滞 > 消耗顺序')
    assert.equal(prioritySummaryText('consumption', 'off'), '仅按消耗顺序')
  })

  await t.test('errorText strips HTML and trims', () => {
    assert.equal(errorText('<html><body>boom</body></html>'), 'boom')
    assert.equal(errorText('  a\n b  '), 'a b')
    assert.equal(errorText('abcdef', 3), 'abc…')
  })
})

test('trace_candidates_and_attempts', async t => {
  await t.test('traceCandidates keeps ordered first, converts tried blocked, dedupes by candidateId', () => {
    const row = {
      route: {
        ordered: [entry('a', { reason: 'first' }), entry('b', { candidateId: 'cand-b', reason: 'second' })],
        blocked: [
          entry('b', { candidateId: 'cand-b', state: 'usable', reason: 'dup' }),
          entry('c', { state: 'cooldown', reason: '冷却中' }),
          entry('d', { state: 'tried', reason: '试过' }),
        ],
      },
    }
    const candidates = traceCandidates(row)
    assert.equal(candidates.length, 4)
    assert.deepEqual(candidates.map(item => [item.id, item.kind]), [
      ['a', 'available'],
      ['b', 'available'],
      ['c', 'skipped'],
      ['d', 'available'],
    ])
  })

  await t.test('traceAttempts uses attemptDetails, otherwise infers one attempt from row identity', () => {
    const explicit = { attemptDetails: [{ account: 'A' }, { account: 'B' }] }
    assert.deepEqual(traceAttempts(explicit).map(item => [item.index, item.account]), [[0, 'A'], [1, 'B']])
    assert.deepEqual(traceAttempts({ model: 'm' }), [])
    const inferred = traceAttempts({
      provider: 'p', accountId: 'a1', accountName: 'A', upstreamModel: 'm', attempts: 3,
    })
    assert.equal(inferred.length, 1)
    assert.equal(inferred[0].index, 2)
    assert.equal(inferred[0].inferred, true)
    assert.equal(inferred[0].account, 'A')
    assert.equal(inferred[0].accountId, 'a1')
  })

  await t.test('attemptState covers running, failed, success, parallel outcomes', () => {
    const running = {
      ts: 1000, status: 0, error: null,
      attemptDetails: [{ index: 0, startedAt: 1000, status: null }],
    }
    assert.equal(attemptState(running, traceAttempts(running)[0]), 'running')

    const failed = {
      ts: 1000, status: 500, error: 'boom',
      attemptDetails: [{ status: 500, error: 'boom', finishedAt: 1500 }],
    }
    assert.equal(attemptState(failed, traceAttempts(failed)[0]), 'failed')
    assert.equal(attemptLabel(failed, traceAttempts(failed)[0]), '尝试失败')

    const switched = {
      ts: 1000, status: 200, attempts: 2,
      attemptDetails: [
        { status: 200, responseAt: 1200 },
        { status: 500, error: 'fail' },
      ],
    }
    const attempts = traceAttempts(switched)
    assert.equal(attemptState(switched, attempts[0]), 'success')
    assert.equal(attemptLabel(switched, attempts[0]), '上游已响应')
    assert.equal(attemptState(switched, attempts[1]), 'failed')

    const parallel = {
      ts: 1000, status: 200, error: null, attempts: 2,
      attemptDetails: [
        { index: 0, parallelOutcome: 'cancelled', status: 500 },
        { index: 1, parallelOutcome: 'winner', status: 200 },
      ],
    }
    const pAttempts = traceAttempts(parallel)
    assert.equal(attemptState(parallel, pAttempts[0]), 'pending')
    assert.equal(attemptLabel(parallel, pAttempts[0]), '已取消 · 不计失败')
    assert.equal(attemptState(parallel, pAttempts[1]), 'success')
    assert.equal(attemptLabel(parallel, pAttempts[1]), '并发胜出')
    assert.equal(execLastAttempt(parallel, pAttempts)?.index, 1)
  })

  await t.test('candidateReason distinguishes skipped, running, success and failed snapshots', () => {
    const skipped = { kind: 'skipped', ...entry('x', { reason: '' }) }
    assert.equal(candidateReason({ status: 200 }, skipped), '当时被候选过滤规则跳过')
    const available = { kind: 'available', ...entry('x', { reason: 'r' }) }
    assert.equal(candidateReason({ status: 0, phase: 'waiting' }, available), '当时可用，当前请求尚未轮到这个账号')
    assert.equal(candidateReason({ status: 200 }, available), '其他账号已完成请求，没有继续调用这个候选')
    assert.equal(candidateReason({ status: 500 }, available), '候选快照中有此账号，但保存的尝试明细未显示它被调用')
  })
})

test('exec_carrier_and_accounts', async t => {
  const switchedRow = {
    ts: 1000,
    id: 'req-1',
    model: 'gpt-5',
    status: 200,
    provider: 'workbuddy',
    accountId: 'acc-b',
    accountName: 'B',
    durationMs: 1000,
    attempts: 2,
    attemptDetails: [
      {
        provider: 'workbuddy', accountId: 'acc-a', account: 'A',
        startedAt: 1000, responseAt: 1100, finishedAt: 1300,
        status: 500, error: '<html>500 bad</html>', reason: '上游报错',
      },
      {
        provider: 'workbuddy', accountId: 'acc-b', account: 'B',
        startedAt: 1300, responseAt: 1500, finishedAt: 2000,
        status: 200, reason: '正常响应',
      },
    ],
    route: {
      strategy: 'order', sticky: 'session', stickyHit: false, picked: 'acc-b',
      ordered: [
        entry('acc-a', { name: 'A', reason: '队首' }),
        entry('acc-b', { name: 'B', reason: '次选' }),
        entry('acc-c', { name: 'C', reason: '备用' }),
      ],
      blocked: [{ ...entry('acc-d', { name: 'D', state: 'cooldown', reason: '冷却中' }) }],
    },
  }

  await t.test('successful switch carrier prefixes prior failure and picks last account', () => {
    const carrier = execCarrier(switchedRow)
    assert.equal(carrier.label, '最终承载')
    assert.equal(carrier.name, 'workbuddy · B')
    assert.equal(carrier.reason, 'A 尝试失败后切换到此账号：正常响应')
    assert.equal(carrier.carrying, true)
    assert.equal(carrier.last?.index, 1)
  })

  await t.test('execAccounts shows tried / idle / skipped with reasons and current', () => {
    const accounts = execAccounts(switchedRow)
    assert.equal(accounts.length, 4)
    const byKey = Object.fromEntries(accounts.map(item => [item.name, item]))
    assert.equal(byKey.A.kind, 'tried')
    assert.equal(byKey.A.label, '尝试失败')
    assert.equal(byKey.A.tone, 'fail')
    assert.equal(byKey.A.reason, '500 bad')
    assert.equal(byKey.A.current, false)

    assert.equal(byKey.B.kind, 'tried')
    assert.equal(byKey.B.current, true)
    assert.equal(byKey.B.label, '最终承载')
    assert.equal(byKey.B.tone, 'accent')
    assert.equal(byKey.B.reason, '正常响应')

    assert.equal(byKey.C.kind, 'idle')
    assert.equal(byKey.C.label, '未调用')
    assert.equal(byKey.C.reason, '备用，其他账号已完成请求，没有继续调用这个候选')

    assert.equal(byKey.D.kind, 'skipped')
    assert.equal(byKey.D.label, '已跳过')
    assert.equal(byKey.D.reason, '冷却中')
  })

  await t.test('sticky hit exposes sticky reason and inferred attempt', () => {
    const stickyRow = {
      ts: 1000, id: 'req-2', model: 'm', status: 200, error: null,
      provider: 'p', accountId: 'a1', accountName: 'A', attempts: 1,
      route: {
        sticky: 'session', stickyHit: true, picked: 'a1',
        ordered: [entry('a1', { name: 'A', provider: 'p', reason: '' })],
      },
    }
    const carrier = execCarrier(stickyRow)
    assert.equal(carrier.name, 'p · A')
    assert.equal(carrier.reason, '命中会话粘滞')
    assert.equal(carrier.carrying, true)
    const accounts = execAccounts(stickyRow)
    assert.equal(accounts.length, 1)
    assert.equal(accounts[0].current, true)
    assert.equal(accounts[0].label, '最终承载')
  })

  await t.test('cancelled and failed requests surface terminal states', () => {
    const cancelled = {
      ts: 1000, status: 499, error: '客户端在响应完成前断开连接',
      provider: 'p', accountId: 'a1', accountName: 'A',
    }
    assert.equal(isTraceCancelled(cancelled), true)
    assert.equal(requestStateLabel(cancelled), '已取消')
    const carrier = execCarrier(cancelled)
    assert.equal(carrier.label, '本次结果')
    assert.equal(carrier.name, '请求已取消')
    assert.equal(carrier.reason, '客户端在响应完成前断开连接')
    assert.equal(carrier.carrying, false)

    const failed = { ts: 1000, status: 502, error: '<b>bad gateway</b>', provider: 'p', accountId: 'a1' }
    assert.equal(requestStateLabel(failed), '失败')
    const failedCarrier = execCarrier(failed)
    assert.equal(failedCarrier.name, '请求未成功完成')
    assert.equal(failedCarrier.reason, 'bad gateway')
  })

  await t.test('parallel winner / cancelled labels', () => {
    const row = {
      ts: 1000, status: 200, error: null, attempts: 1, accountId: 'a1', accountName: 'A',
      attemptDetails: [
        { candidateId: 'c1', accountId: 'a1', account: 'A', parallelBatch: 'batch-1', parallelOutcome: 'winner', status: 200 },
        { candidateId: 'c2', accountId: 'a2', account: 'B', parallelBatch: 'batch-1', parallelOutcome: 'cancelled', status: 200, notice: '' },
      ],
      route: {
        parallel: { enabled: true, concurrency: 2, winnerAccount: 'A' },
        ordered: [
          entry('a1', { candidateId: 'c1', name: 'A' }),
          entry('a2', { candidateId: 'c2', name: 'B' }),
        ],
      },
    }
    const accounts = execAccounts(row)
    assert.equal(accounts[0].label, 'batch-1 · 并发胜出')
    assert.equal(accounts[0].current, true)
    assert.equal(accounts[1].label, '并发取消')
    assert.equal(accounts[1].reason, '其他候选已率先返回有效内容，主动取消，不计入失败')
  })

  await t.test('accounts without candidate snapshot still appear from attempts', () => {
    const row = {
      ts: 1000, status: 200, provider: 'p', accountId: 'a1', accountName: 'A', attempts: 2,
      attemptDetails: [
        { accountId: 'a0', account: 'Old', status: 500, error: 'nope' },
        { accountId: 'a1', account: 'A', status: 200 },
      ],
      route: { ordered: [], blocked: [], picked: 'a1' },
    }
    const accounts = execAccounts(row)
    assert.deepEqual(accounts.map(item => [item.name, item.label]), [
      ['Old', '尝试失败'],
      ['A', '最终承载'],
    ])
  })
})

test('exec_timeline_and_rewrite_and_scope', async t => {
  await t.test('execTiming splits wait / frame / stream and failed segments', () => {
    const row = {
      ts: 1000, status: 200, error: null,
      durationMs: 3000, firstResponseMs: 500, attempts: 2,
      attemptDetails: [
        {
          account: 'A', startedAt: 1000, responseAt: 1200, finishedAt: 1500,
          status: 500, error: 'fail',
        },
        {
          account: 'B', startedAt: 1500, responseAt: 2000, finishedAt: 4000,
          status: 200,
        },
      ],
    }
    const timing = execTiming(row, 9999)
    assert.equal(timing.total, 3000)
    assert.equal(timing.firstFrame, 500)
    assert.equal(timing.response, 1000)
    assert.equal(timing.scale, 3000)
    assert.equal(timing.timings.length, 2)

    const [first, second] = timing.timings
    assert.deepEqual(first.segments.map(item => [item.start, item.end, item.tone, item.label]), [
      [0, 200, 'fail', '等待响应 200 ms'],
      [200, 500, 'fail', '响应到达后 300 ms'],
    ])
    assert.equal(first.label, '500 · 失败')
    assert.equal(first.tone, 'fail')
    assert.equal(first.duration, 500)
    assert.equal(first.response, 200)

    assert.deepEqual(second.segments.map(item => [item.start, item.end, item.tone, item.label]), [
      [500, 3000, 'stream', '输出 2.5 s'],
    ])
    assert.equal(second.label, '成功')
    assert.equal(second.tone, 'muted')
    assert.equal(second.duration, 2500)
    assert.equal(second.response, 1000)
  })

  await t.test('execTiming running request uses now and first frame split', () => {
    const row = {
      ts: 1000, status: 0, error: null, firstResponseMs: 800, attempts: 1,
      attemptDetails: [{ account: 'A', startedAt: 1000, responseAt: 1200, status: null }],
    }
    const timing = execTiming(row, 4000)
    assert.equal(timing.total, 3000)
    assert.equal(isTraceRunning(row), true)
    assert.equal(timing.timings[0].label, '进行中')
    assert.deepEqual(timing.timings[0].segments.map(item => [item.start, item.end, item.tone]), [
      [0, 200, 'wait'],
      [200, 800, 'frame'],
      [800, 3000, 'stream'],
    ])
  })

  await t.test('requestRewrite reads compact / title / vision snapshots', () => {
    assert.equal(requestRewrite({ route: {} }), null)
    const compact = requestRewrite({ model: 'm', route: { compactRoute: { source: 'a', target: 'b', client: 'codex' } } })
    assert.deepEqual(
      { kind: compact.kind, label: compact.label, from: compact.from, to: compact.to, detail: compact.detail },
      { kind: 'compact', label: '压缩上下文', from: 'a', to: 'b', detail: 'Codex 的上下文压缩请求' },
    )
    const title = requestRewrite({ model: 'm', route: { titleRoute: { source: 'a', target: 'b' } } })
    assert.equal(title.label, '标题生成')
    assert.equal(title.detail, '客户端未记录 的标题请求')
    const assist = requestRewrite({
      model: 'm',
      route: { visionCompatibility: { mode: 'assist_call', calls: [{}, {}] } },
    })
    assert.equal(assist.from, 'm')
    assert.equal(assist.to, '辅助识图 · 2 次读图')
    const takeover = requestRewrite({
      model: 'm',
      route: { visionCompatibility: { mode: 'takeover', target: { model: 'vision-1' } } },
    })
    assert.equal(takeover.to, 'vision-1')
    assert.equal(takeover.detail, '整次请求交给视觉模型')
  })

  await t.test('execScopeLabel handles group / model scope / inherited / missing', () => {
    assert.equal(execScopeLabel({ route: { configSnapshot: { groupId: 'g1', groupName: '组A', scope: 'g1' } } }), '自定义路由组 · 组A')
    assert.equal(execScopeLabel({ route: { scope: 'gpt-5' } }), '模型独立配置 · gpt-5')
    assert.equal(execScopeLabel({ route: { scope: '' } }), '继承全局配置')
    assert.equal(execScopeLabel({ route: {} }), '未记录')
    assert.equal(execScopeLabel({}), '未记录')
  })

  await t.test('request identity helpers', () => {
    assert.equal(requestModel({ model: 'm', clientModel: 'c' }), 'c')
    assert.equal(requestModel({}), '模型未记录')
    assert.equal(isTraceSuccess({ status: 201, error: null }), true)
    assert.equal(isTraceSuccess({ status: 200, error: 'x' }), false)
    assert.equal(requestClientLabel({ clientLabel: 'Claude Code' }), 'Claude Code')
    assert.equal(requestClientLabel({}), '未记录客户端')
  })
})
