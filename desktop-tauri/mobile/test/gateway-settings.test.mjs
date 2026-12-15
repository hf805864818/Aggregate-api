import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const logic = await import('../src/core/gateway-settings.ts')

const tr = (key, params = {}) =>
  key.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`))

test('parseBoundedInteger 只接受范围内的十进制非负整数', () => {
  assert.deepEqual(logic.parseBoundedInteger('0', 0, 10), { ok: true, value: 0 })
  assert.deepEqual(logic.parseBoundedInteger(' 10 ', 0, 10), { ok: true, value: 10 })
  assert.deepEqual(logic.parseBoundedInteger('3600', 1, 3600), { ok: true, value: 3600 })
  assert.deepEqual(logic.parseBoundedInteger('', 0, 10), { ok: false, reason: 'empty', text: '' })
  assert.deepEqual(logic.parseBoundedInteger('   ', 0, 10), { ok: false, reason: 'empty', text: '' })
  for (const bad of ['-1', '2.5', '1e2', '0x10', 'abc', '1,000']) {
    assert.equal(logic.parseBoundedInteger(bad, 0, 100).reason, 'not_integer', bad)
  }
  assert.deepEqual(logic.parseBoundedInteger('11', 0, 10), { ok: false, reason: 'range', text: '11' })
  assert.equal(logic.parseBoundedInteger('999999999999999999999', 0, 3600).reason, 'range')
})

test('字段表范围与默认值对齐 Rust config/types.rs 与桌面 settings-model', () => {
  assert.deepEqual(logic.QUEUE_FIELDS.map(f => [f.key, f.min, f.max, f.defaultValue]), [
    ['queueMaxWaits', 0, 10, 2],
    ['queueWaitSeconds', 0, 120, 0],
  ])
  assert.deepEqual(logic.TIMEOUT_FIELDS.map(f => [f.key, f.min, f.max, f.defaultValue]), [
    ['connectTimeoutSeconds', 1, 3600, 30],
    ['headersTimeoutSeconds', 1, 3600, 300],
    ['streamIdleTimeoutSeconds', 1, 3600, 300],
    ['bodyTimeoutSeconds', 1, 3600, 300],
  ])
  assert.deepEqual(logic.RETRY_FIELDS.map(f => [f.key, f.min, f.max, f.defaultValue]), [
    ['retryCount', 0, 10, 3],
    ['retryCrossProviderCount', 0, 100, 32],
    ['retryIntervalSeconds', 0, 300, 5],
  ])
  assert.deepEqual(logic.IMAGE_COMPRESS_FIELDS.map(f => [f.key, f.min, f.max, f.defaultValue]), [
    ['imageCompressMaxEdge', 256, 8192, 2048],
    ['imageCompressQuality', 40, 95, 80],
    ['imageCompressThresholdKb', 0, 10240, 512],
  ])
})

test('normalizeQueueSettings 缺项/非法回落默认，合法项保留', () => {
  assert.deepEqual(logic.normalizeQueueSettings({ queueMaxWaits: 5, queueWaitSeconds: 30 }), {
    queueMaxWaits: 5,
    queueWaitSeconds: 30,
  })
  assert.deepEqual(logic.normalizeQueueSettings({ queueMaxWaits: 5 }), {
    queueMaxWaits: 5,
    queueWaitSeconds: 0,
  })
  assert.deepEqual(logic.normalizeQueueSettings({ queueMaxWaits: 99, queueWaitSeconds: -1 }), {
    queueMaxWaits: 2,
    queueWaitSeconds: 0,
  })
  assert.deepEqual(logic.normalizeQueueSettings({ queueMaxWaits: '5', queueWaitSeconds: 2.5 }), {
    queueMaxWaits: 2,
    queueWaitSeconds: 0,
  })
  assert.deepEqual(logic.normalizeQueueSettings(null), { queueMaxWaits: 2, queueWaitSeconds: 0 })
})

test('normalizeTimeoutSettings 保证四项齐全且默认 30/300/300/300', () => {
  assert.deepEqual(logic.normalizeTimeoutSettings({}), {
    connectTimeoutSeconds: 30,
    headersTimeoutSeconds: 300,
    streamIdleTimeoutSeconds: 300,
    bodyTimeoutSeconds: 300,
  })
  assert.deepEqual(
    logic.normalizeTimeoutSettings({
      connectTimeoutSeconds: 45,
      headersTimeoutSeconds: 120,
      streamIdleTimeoutSeconds: 600,
      bodyTimeoutSeconds: 90,
    }),
    {
      connectTimeoutSeconds: 45,
      headersTimeoutSeconds: 120,
      streamIdleTimeoutSeconds: 600,
      bodyTimeoutSeconds: 90,
    },
  )
  // 旧接口只回两项时，缺的 headers/body 用服务端默认 300，而不是被前端丢掉
  assert.deepEqual(
    logic.normalizeTimeoutSettings({ connectTimeoutSeconds: 20, streamIdleTimeoutSeconds: 180 }),
    {
      connectTimeoutSeconds: 20,
      headersTimeoutSeconds: 300,
      streamIdleTimeoutSeconds: 180,
      bodyTimeoutSeconds: 300,
    },
  )
  assert.deepEqual(
    logic.normalizeTimeoutSettings({ connectTimeoutSeconds: 0, headersTimeoutSeconds: 3601, bodyTimeoutSeconds: '300' }),
    {
      connectTimeoutSeconds: 30,
      headersTimeoutSeconds: 300,
      streamIdleTimeoutSeconds: 300,
      bodyTimeoutSeconds: 300,
    },
  )
})

test('normalizeRetrySettings 默认 3/32/5（旧硬编码 2/1 会静默改值）', () => {
  assert.deepEqual(logic.normalizeRetrySettings({}), {
    retryCount: 3,
    retryCrossProviderCount: 32,
    retryIntervalSeconds: 5,
  })
  assert.deepEqual(
    logic.normalizeRetrySettings({ retryCount: 0, retryCrossProviderCount: 100, retryIntervalSeconds: 300 }),
    { retryCount: 0, retryCrossProviderCount: 100, retryIntervalSeconds: 300 },
  )
  assert.deepEqual(
    logic.normalizeRetrySettings({ retryCount: 11, retryCrossProviderCount: 101, retryIntervalSeconds: 301 }),
    { retryCount: 3, retryCrossProviderCount: 32, retryIntervalSeconds: 5 },
  )
})

test('validateBoundedDrafts 通过返回数值，失败返回字段与原因', () => {
  const drafts = {
    connectTimeoutSeconds: '30',
    headersTimeoutSeconds: '300',
    streamIdleTimeoutSeconds: '300',
    bodyTimeoutSeconds: '300',
  }
  const ok = logic.validateBoundedDrafts(drafts, logic.TIMEOUT_FIELDS)
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.values, {
    connectTimeoutSeconds: 30,
    headersTimeoutSeconds: 300,
    streamIdleTimeoutSeconds: 300,
    bodyTimeoutSeconds: 300,
  })

  const empty = logic.validateBoundedDrafts({ ...drafts, headersTimeoutSeconds: '' }, logic.TIMEOUT_FIELDS)
  assert.equal(empty.ok, false)
  assert.equal(empty.field.key, 'headersTimeoutSeconds')
  assert.equal(empty.reason, 'empty')

  const range = logic.validateBoundedDrafts({ ...drafts, bodyTimeoutSeconds: '0' }, logic.TIMEOUT_FIELDS)
  assert.equal(range.ok, false)
  assert.equal(range.field.key, 'bodyTimeoutSeconds')
  assert.equal(range.reason, 'range')
  assert.equal(range.text, '0')

  const queue = logic.validateBoundedDrafts(
    { queueMaxWaits: '10', queueWaitSeconds: '120' },
    logic.QUEUE_FIELDS,
  )
  assert.equal(queue.ok, true)
  assert.deepEqual(queue.values, { queueMaxWaits: 10, queueWaitSeconds: 120 })
  const queueBad = logic.validateBoundedDrafts(
    { queueMaxWaits: '10', queueWaitSeconds: 'abc' },
    logic.QUEUE_FIELDS,
  )
  assert.equal(queueBad.ok, false)
  assert.equal(queueBad.field.key, 'queueWaitSeconds')
  assert.equal(queueBad.reason, 'not_integer')
})

test('initialDrafts / draftsFromValues 完整覆盖字段表', () => {
  const all = [...logic.RETRY_FIELDS, ...logic.TIMEOUT_FIELDS, ...logic.QUEUE_FIELDS]
  const initial = logic.initialDrafts(all)
  assert.equal(initial.connectTimeoutSeconds, '30')
  assert.equal(initial.headersTimeoutSeconds, '300')
  assert.equal(initial.retryCrossProviderCount, '32')
  assert.equal(initial.queueMaxWaits, '2')
  const drafts = logic.draftsFromValues(
    {
      ...logic.normalizeRetrySettings({}),
      ...logic.normalizeTimeoutSettings({}),
      ...logic.normalizeQueueSettings({}),
    },
    all,
  )
  assert.deepEqual(Object.keys(drafts).sort(), all.map(f => f.key).sort())
  assert.equal(drafts.bodyTimeoutSeconds, '300')
  assert.equal(drafts.queueWaitSeconds, '0')
})

test('normalizeKeepaliveState 归一开关、秒数与上下限', () => {
  assert.deepEqual(
    logic.normalizeKeepaliveState({
      enabled: false,
      seconds: 20,
      saved: true,
      defaultSeconds: 15,
      minSeconds: 1,
      maxSeconds: 300,
    }),
    {
      enabled: false,
      seconds: 20,
      saved: true,
      defaultSeconds: 15,
      minSeconds: 1,
      maxSeconds: 300,
    },
  )
  assert.deepEqual(logic.normalizeKeepaliveState({}), {
    enabled: true,
    seconds: 15,
    defaultSeconds: 15,
    minSeconds: 1,
    maxSeconds: 300,
  })
  assert.deepEqual(logic.normalizeKeepaliveState({ enabled: true, seconds: 999 }), {
    enabled: true,
    seconds: 15,
    defaultSeconds: 15,
    minSeconds: 1,
    maxSeconds: 300,
  })
  assert.equal(logic.normalizeKeepaliveState({ enabled: true, seconds: 0 }).seconds, 15)
  assert.equal(logic.normalizeKeepaliveState({ seconds: 10, defaultSeconds: 5, minSeconds: 2, maxSeconds: 60 }).defaultSeconds, 5)
  assert.equal(logic.normalizeKeepaliveState({ seconds: 10, minSeconds: 80, maxSeconds: 10 }).seconds, 15)
  assert.equal(logic.normalizeKeepaliveState(null), null)
  assert.equal(logic.normalizeKeepaliveState('nope'), null)
  assert.equal('saved' in logic.normalizeKeepaliveState({ enabled: true, seconds: 15 }), false)
})

test('normalizeImageCompressSettings 归一开关与三项参数', () => {
  assert.deepEqual(
    logic.normalizeImageCompressSettings({
      imageCompressEnabled: true,
      imageCompressMaxEdge: 1568,
      imageCompressQuality: 70,
      imageCompressThresholdKb: 256,
    }),
    {
      imageCompressEnabled: true,
      imageCompressMaxEdge: 1568,
      imageCompressQuality: 70,
      imageCompressThresholdKb: 256,
    },
  )
  assert.deepEqual(
    logic.normalizeImageCompressSettings({ imageCompressEnabled: false }),
    {
      imageCompressEnabled: false,
      imageCompressMaxEdge: 2048,
      imageCompressQuality: 80,
      imageCompressThresholdKb: 512,
    },
  )
  assert.deepEqual(logic.normalizeImageCompressSettings({ imageCompressEnabled: 'true', imageCompressQuality: 70 }), {
    imageCompressEnabled: false,
    imageCompressMaxEdge: 2048,
    imageCompressQuality: 70,
    imageCompressThresholdKb: 512,
  })
  assert.equal(logic.normalizeImageCompressSettings({ imageCompressEnabled: 'true', imageCompressQuality: 200 }), null)
  assert.equal(logic.normalizeImageCompressSettings({}), null)
  assert.equal(logic.normalizeImageCompressSettings(null), null)
  assert.equal(logic.normalizeImageCompressSettings([]), null)
})

test('normalizeModelsMetadata 与刷新结果归一', () => {
  assert.deepEqual(
    logic.normalizeModelsMetadata({ modelsDevEnabled: true, source: 'cache', updatedAt: 1700000000000, count: 42 }),
    { modelsDevEnabled: true, source: 'cache', updatedAt: 1700000000000, count: 42 },
  )
  assert.deepEqual(logic.normalizeModelsMetadata({ modelsDevEnabled: false }), {
    modelsDevEnabled: false,
    source: '',
    updatedAt: 0,
    count: 0,
  })
  // 缺 modelsDevEnabled 时与桌面端一致按「开」处理
  assert.deepEqual(logic.normalizeModelsMetadata({ source: 'builtin', count: -5, updatedAt: -1 }), {
    modelsDevEnabled: true,
    source: 'builtin',
    updatedAt: 0,
    count: 0,
  })
  assert.equal(logic.normalizeModelsMetadata(null), null)

  const refreshed = logic.normalizeModelsMetadataRefresh({
    result: { status: 'refreshed', count: 12, refreshedAt: 123 },
    status: { modelsDevEnabled: true, source: 'network', updatedAt: 123, count: 12 },
  })
  assert.deepEqual(refreshed, {
    status: 'refreshed',
    message: '',
    count: 12,
    state: { modelsDevEnabled: true, source: 'network', updatedAt: 123, count: 12 },
  })
  const failed = logic.normalizeModelsMetadataRefresh({ result: { status: 'failed', message: 'HTTP 502' } })
  assert.deepEqual(failed, { status: 'failed', message: 'HTTP 502', count: 0, state: null })
  assert.deepEqual(logic.normalizeModelsMetadataRefresh(null), {
    status: '',
    message: '',
    count: 0,
    state: null,
  })
  assert.equal(logic.modelsDevSourceKind('builtin'), 'builtin')
  assert.equal(logic.modelsDevSourceKind('cache'), 'cache')
  assert.equal(logic.modelsDevSourceKind('network'), 'network')
  assert.equal(logic.modelsDevSourceKind('other'), 'other')
  assert.equal(logic.modelsDevSourceKind(''), 'other')
})

test('normalizeWebToolEmulation 校验形状并过滤坏条目', () => {
  assert.deepEqual(
    logic.normalizeWebToolEmulation({
      enabled: true,
      providers: [
        { id: 'p1', label: 'Provider 1', models: [{ id: 'm1' }, { id: 'm2' }] },
        { id: 'p2', label: 'Provider 2' },
        { id: 3, label: 'bad' },
        null,
      ],
    }),
    {
      enabled: true,
      providers: [
        { id: 'p1', label: 'Provider 1', models: [{ id: 'm1' }, { id: 'm2' }] },
        { id: 'p2', label: 'Provider 2', models: [] },
      ],
    },
  )
  assert.deepEqual(logic.normalizeWebToolEmulation({ enabled: false, providers: [] }), {
    enabled: false,
    providers: [],
  })
  assert.equal(logic.normalizeWebToolEmulation({ enabled: 'true', providers: [] }), null)
  assert.equal(logic.normalizeWebToolEmulation({ enabled: true }), null)
  assert.equal(logic.normalizeWebToolEmulation(null), null)
})

test('formatNumericError 输出与桌面端一致的提示模板', () => {
  const field = { min: 1, max: 3600 }
  assert.equal(
    logic.formatNumericError(tr, '等待响应超时', field, 'empty', ''),
    '等待响应超时不能为空（可填 1–3600）',
  )
  assert.equal(
    logic.formatNumericError(tr, '等待响应超时', field, 'not_integer', '1e2'),
    '等待响应超时必须是整数',
  )
  assert.equal(
    logic.formatNumericError(tr, '等待响应超时', field, 'range', '9999'),
    '等待响应超时必须在 1–3600 之间（当前填的是 9999）',
  )
})
