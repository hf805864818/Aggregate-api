// 手机端模型测试增强（N-11）纯逻辑单测。
// 跑法：node --test desktop-tauri/mobile/test/models-test-logic.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const logic = await import('../src/core/models-test-logic.ts')

function fakeStorage() {
  const map = new Map()
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: key => { map.delete(key) },
    dump: () => Object.fromEntries(map.entries()),
  }
}

test('models_test_logic', async t => {
  await t.test('usableTestAccounts 过滤提供商、启停与凭证', () => {
    const accounts = [
      { id: 'a1', provider: 'p1', name: 'one', enabled: true },
      { id: 'a2', provider: 'p1', nickname: 'two', enabled: false },
      { id: 'a3', provider: 'p1', email: 'three@example.com', available: false },
      { id: 'a4', provider: 'p1', email: 'four@example.com', hasCredentials: false },
      { id: 'a5', provider: 'p1', name: 'custom', nameCustom: true, email: 'ignored@example.com' },
      { id: 'b1', provider: 'p2', name: 'other' },
      { id: 'a6', provider: 'p1', email: 'six@example.com' },
    ]
    assert.deepEqual(logic.usableTestAccounts(accounts, 'p1').map(a => `${a.id}:${a.label}`), [
      'a1:one',
      'a5:custom',
      'a6:six@example.com',
    ])
  })

  await t.test('clampRounds / clampConcurrency', () => {
    assert.equal(logic.clampRounds(0), 1)
    assert.equal(logic.clampRounds(9), 5)
    assert.equal(logic.clampRounds('abc'), 1)
    assert.equal(logic.clampConcurrency(0), 1)
    assert.equal(logic.clampConcurrency(9), 4)
    assert.equal(logic.clampConcurrency(undefined), 2)
  })

  await t.test('planTestJobs：自动单个 / 全部账号 × 轮次 / 指定账号 / 空选择', () => {
    const accounts = [{ id: 'a1', label: 'A1', order: 0 }, { id: 'a2', label: 'A2', order: 1 }]
    assert.deepEqual(logic.planTestJobs({ accounts, selection: 'auto', rounds: 1 }).map(j => [j.accountId, j.round, j.accountLabel]), [['', 1, '']])
    assert.deepEqual(logic.planTestJobs({ accounts, selection: 'auto', rounds: 3 }).map(j => j.round), [1, 2, 3])
    assert.deepEqual(
      logic.planTestJobs({ accounts, selection: 'all', rounds: 2 }).map(j => `${j.accountId}#${j.round}`),
      ['a1#1', 'a1#2', 'a2#1', 'a2#2'],
    )
    assert.deepEqual(
      logic.planTestJobs({ accounts, selection: ['a2'], rounds: 1 }).map(j => `${j.accountId}#${j.round}`),
      ['a2#1'],
    )
    assert.deepEqual(logic.planTestJobs({ accounts, selection: ['missing'], rounds: 2 }), [])
    assert.deepEqual(logic.planTestJobs({ accounts, selection: 'all', rounds: 1 }).length, 2)
    const ids = logic.planTestJobs({ accounts, selection: 'all', rounds: 2 }).map(j => j.id)
    assert.equal(new Set(ids).size, ids.length)
  })

  await t.test('runWithConcurrency 并发上限、顺序、进度与异常收集', async () => {
    const items = [1, 2, 3, 4, 5]
    let active = 0
    let peak = 0
    const progress = []
    const results = await logic.runWithConcurrency(items, 2, async (item, index) => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active--
      if (item === 3) throw new Error(`bad-${item}`)
      return `${index}:${item}`
    }, (done, total, item) => {
      progress.push(`${done}/${total}:${item}`)
    })
    assert.equal(peak, 2)
    assert.equal(results.length, 5)
    assert.equal(results[0].ok, true)
    assert.equal(results[0].value, '0:1')
    assert.equal(results[2].ok, false)
    assert.match(String(results[2].error.message), /bad-3/)
    assert.equal(results[4].value, '4:5')
    assert.equal(progress.length, 5)
    assert.equal(progress[4].split(':')[0], '5/5')
  })

  await t.test('classifyTestFailure 分类：429/401/403/404/5xx/超时/网络/4xx', () => {
    assert.equal(logic.classifyTestFailure({ status: 200 }), null)
    assert.equal(logic.classifyTestFailure({ status: 429 }), 'rate_limit')
    assert.equal(logic.classifyTestFailure({ status: 401 }), 'auth')
    assert.equal(logic.classifyTestFailure({ status: 403 }), 'auth')
    assert.equal(logic.classifyTestFailure({ status: 404 }), 'not_found')
    assert.equal(logic.classifyTestFailure({ status: 504 }), 'timeout')
    assert.equal(logic.classifyTestFailure({ status: 0, error: '请求超时' }), 'timeout')
    assert.equal(logic.classifyTestFailure({ status: 502 }), 'server')
    assert.equal(logic.classifyTestFailure({ status: 400, error: 'bad' }), 'client')
    assert.equal(logic.classifyTestFailure({ status: 0, error: '无法连接网关' }), 'network')
    assert.equal(logic.classifyTestFailure({ status: 0, error: 'weird' }), 'unknown')
    assert.equal(logic.classifyTestFailure(null), null)
  })

  await t.test('isModelTestOk / normalizeTestResponse 兼容 snake_case 与 camelCase', () => {
    assert.equal(logic.isModelTestOk({ status: 200, reply: 'hi' }), true)
    assert.equal(logic.isModelTestOk({ status: 429, error: 'limit' }), false)
    assert.equal(logic.isModelTestOk({ ok: true, content: 'hi' }), true)
    assert.equal(logic.isModelTestOk({ success: false, error: 'x' }), false)
    const normalized = logic.normalizeTestResponse({
      status: 200,
      reply: 'hello',
      reasoning: 'think',
      duration_ms: 123,
      ttfb_ms: 45,
      account_id: 'acc-1',
      account_name: 'Acc',
      prompt_tokens: 10,
      completion_tokens: 20,
      total_tokens: 30,
      upstream_model: 'gpt-x',
      upstream_reasoning: 'high',
      attempts: 2,
      apiKeyName: 'admin-key',
      protocol: 'chat_completions',
      images: [{ id: 'img1', url: '/api/models/test/images/img1' }],
    })
    assert.equal(normalized.ok, true)
    assert.equal(normalized.durationMs, 123)
    assert.equal(normalized.ttfbMs, 45)
    assert.equal(normalized.accountId, 'acc-1')
    assert.equal(normalized.accountName, 'Acc')
    assert.deepEqual(normalized.usage, { promptTokens: 10, completionTokens: 20, totalTokens: 30 })
    assert.equal(normalized.upstreamModel, 'gpt-x')
    assert.equal(normalized.upstreamReasoning, 'high')
    assert.equal(normalized.attempts, 2)
    assert.equal(normalized.apiKeyName, 'admin-key')
    assert.equal(normalized.images.length, 1)
  })

  await t.test('summarizeSlots / historyEntryFromSlot', () => {
    const slots = [
      { id: 's1', accountId: 'a1', accountLabel: 'A1', round: 1, state: 'running', startedAt: 1 },
      { id: 's2', accountId: 'a2', accountLabel: 'A2', round: 2, state: 'done', startedAt: 1, finishedAt: 2, result: { status: 200, reply: 'ok', duration_ms: 50 } },
      { id: 's3', accountId: 'a3', accountLabel: 'A3', round: 3, state: 'done', startedAt: 1, finishedAt: 2, transportError: '无法连接网关' },
    ]
    assert.deepEqual(logic.summarizeSlots(slots), { total: 3, done: 2, ok: 1, failed: 1, running: 1 })
    const entry = logic.historyEntryFromSlot({ slot: slots[1], modelId: 'm1', provider: 'p1', protocol: 'chat_completions', prompt: 'hi', now: 999 })
    assert.equal(entry.ok, true)
    assert.equal(entry.durationMs, 50)
    assert.equal(entry.accountLabel, 'A2')
    assert.equal(entry.round, 2)
    assert.equal(entry.reply, 'ok')
    assert.equal(entry.at, 999)
    const failed = logic.historyEntryFromSlot({ slot: slots[2], modelId: 'm1', provider: 'p1', now: 1000 })
    assert.equal(failed.ok, false)
    assert.equal(failed.error, '无法连接网关')
  })

  await t.test('测试历史持久化：追加去重、截断、清空、图片汇总', () => {
    const storage = fakeStorage()
    const key = logic.historyModelKey('p1', 'm1')
    assert.deepEqual(logic.loadTestHistory(key, storage), [])
    const make = (id, images) => ({ id, at: Number(id.replace(/\D/g, '')) || 1, modelId: 'm1', provider: 'p1', ok: true, images })
    const first = logic.appendTestHistory(key, [make('e2', [{ id: 'i1' }, { id: 'i2' }]), make('e1')], storage, 3)
    assert.deepEqual(first.map(e => e.id), ['e2', 'e1'])
    const second = logic.appendTestHistory(key, [make('e3', [{ id: 'i2' }, { id: 'i3' }]), make('e2')], storage, 3)
    assert.deepEqual(second.map(e => e.id), ['e3', 'e2', 'e1'])
    const images = logic.collectHistoryImages(second)
    // 新追加的 e2（无图片）覆盖旧 e2，旧 e1 无图片；历史里只剩 e3 的两张图
    assert.deepEqual(images.map(i => i.id), ['i2', 'i3'])
    assert.equal(logic.loadTestHistory('p1::m2', storage).length, 0)
    logic.clearTestHistory(key, storage)
    assert.deepEqual(logic.loadTestHistory(key, storage), [])
  })

  await t.test('modelAccessKeyCanTest：管理员 / 环境变量 Key 可用，user / 停用 / 过期不可用', () => {
    assert.equal(logic.modelAccessKeyCanTest({ role: 'admin', enabled: true }), true)
    assert.equal(logic.modelAccessKeyCanTest({ source: 'env', enabled: true }), true)
    assert.equal(logic.modelAccessKeyCanTest({ role: 'user', enabled: true }), false)
    assert.equal(logic.modelAccessKeyCanTest({ role: 'admin', enabled: false }), false)
    assert.equal(logic.modelAccessKeyCanTest({ role: 'admin', expired: true }), false)
    assert.equal(logic.modelAccessKeyCanTest(null), false)
  })
})
