// 插件专属管理面板（pack admin / extras，S-89）纯逻辑单测。
//
// 被测模块 `src/core/plugins-pack-admin-model.ts` 零 import。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildClineOverrides,
  CAPTCHA_POOL_FIELDS,
  clineRowsFrom,
  isCheckinTask,
  isEnvironmentActionTask,
  latestTaskRunSummary,
  normalizeCaptchaPool,
  normalizeClineHeaders,
  normalizePluginTasks,
  packTaskRows,
  parseTaskTimes,
  pluginTaskRunning,
  sameStringMap,
  showsClineHeaders,
  showsZcodeCaptchaPool,
  taskActionLabel,
  taskKey,
  validateCaptchaPoolField,
} from '../src/core/plugins-pack-admin-model.ts'

const t = (key, params = {}) => {
  let out = key
  for (const [name, value] of Object.entries(params)) out = out.split(`{${name}}`).join(String(value))
  return out
}

test('cline_headers_rows_and_overrides', async t2 => {
  const state = normalizeClineHeaders({
    defaults: { 'User-Agent': 'Cline/3.0.62', 'X-Title': 'Cline' },
    overrides: { 'User-Agent': 'Mozilla/5.0', 'X-Custom': '1' },
    effective: { 'User-Agent': 'Mozilla/5.0', 'X-Title': 'Cline', 'X-Custom': '1' },
  })
  await t2.test('当归一：缺字段给空表，非字符串值丢弃', () => {
    assert.deepEqual(normalizeClineHeaders(null), { overrides: {}, defaults: {}, effective: {} })
    assert.deepEqual(normalizeClineHeaders({ overrides: { A: 'x', B: 2 }, defaults: 'bad' }).overrides, { A: 'x' })
  })

  await t2.test('行构建：默认行在前，自定义行在后，覆盖值替换默认值', () => {
    const rows = clineRowsFrom(state)
    assert.deepEqual(
      rows.map(row => [row.key, row.value, row.isDefault]),
      [
        ['User-Agent', 'Mozilla/5.0', true],
        ['X-Title', 'Cline', true],
        ['X-Custom', '1', false],
      ],
    )
  })

  await t2.test('提交整表：默认值改回默认即移除覆盖；空自定义行忽略', () => {
    const rows = [
      { key: 'User-Agent', value: 'Cline/3.0.62', isDefault: true }, // 改回默认 → 不提交
      { key: 'X-Title', value: 'Custom', isDefault: true }, // 改掉 → 提交
      { key: 'X-Custom', value: '1', isDefault: false }, // 保留
      { key: '   ', value: 'ignored', isDefault: false }, // 空键忽略
      { key: 'X-Empty', value: '', isDefault: false }, // 空值不提交（桌面同口径）
    ]
    assert.deepEqual(buildClineOverrides(rows, state.defaults), {
      'X-Title': 'Custom',
      'X-Custom': '1',
    })
    assert.equal(sameStringMap({ a: '1', b: '2' }, { b: '2', a: '1' }), true)
    assert.equal(sameStringMap({ a: '1' }, { a: '1', b: '2' }), false)
    assert.equal(sameStringMap({ a: '1' }, { a: '2' }), false)
  })
})

test('captcha_pool_fields_and_validation', async t2 => {
  await t2.test('字段表与桌面一致：目标 1–10 / 轮询 1000–30000ms / 单轮 1–5', () => {
    assert.deepEqual(
      CAPTCHA_POOL_FIELDS.map(field => [field.key, field.min, field.max]),
      [
        ['zcodeCaptchaPoolTarget', 1, 10],
        ['zcodeCaptchaPoolPollMs', 1000, 30000],
        ['zcodeCaptchaPoolMaxPerRound', 1, 5],
      ],
    )
    assert.deepEqual(
      normalizeCaptchaPool({ zcodeCaptchaPoolTarget: 3, zcodeCaptchaPoolPollMs: 'x', extra: 1 }),
      { zcodeCaptchaPoolTarget: 3 },
    )
  })

  await t2.test('字段校验：边界通过，空 / 非整数 / 越界各自报原因与范围', () => {
    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolTarget', '3'), { ok: true, value: 3 })
    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolTarget', 10), { ok: true, value: 10 })
    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolPollMs', '1000'), { ok: true, value: 1000 })
    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolPollMs', '30000'), { ok: true, value: 30000 })
    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolMaxPerRound', '5'), { ok: true, value: 5 })

    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolTarget', ''), {
      ok: false,
      error: { key: 'zcodeCaptchaPoolTarget', reason: 'empty', min: 1, max: 10 },
    })
    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolTarget', '2.5'), {
      ok: false,
      error: { key: 'zcodeCaptchaPoolTarget', reason: 'not-integer', min: 1, max: 10 },
    })
    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolPollMs', '999'), {
      ok: false,
      error: { key: 'zcodeCaptchaPoolPollMs', reason: 'range', min: 1000, max: 30000 },
    })
    assert.deepEqual(validateCaptchaPoolField('zcodeCaptchaPoolMaxPerRound', '6'), {
      ok: false,
      error: { key: 'zcodeCaptchaPoolMaxPerRound', reason: 'range', min: 1, max: 5 },
    })
  })
})

test('plugin_tasks_normalize_filter_and_summary', async t2 => {
  const raw = {
    tasks: [
      {
        provider: 'zcode',
        providerLabel: 'ZCode',
        category: 'maintenance',
        task: {
          id: 'refresh_token',
          label: '刷新令牌',
          enabled: true,
          times: ['04:00', '16:00'],
          interval_ms: null,
          utc_offset_minutes: 480,
        },
        runs: [
          { account: 'a1', name: '账号 1', running: false, lastRunAt: 1000, error: null, result: '已刷新' },
          { account: 'a2', name: '账号 2', running: false, lastRunAt: 2000, error: '超时', result: null },
        ],
        operation: null,
      },
      {
        provider: 'zcode',
        category: 'checkin',
        task: { id: 'sign', label: '签到', enabled: true, times: [] },
      },
      {
        provider: 'antigravity',
        category: 'maintenance',
        task: { id: 'check_cli', label: '检测 CLI', enabled: false, times: [], interval_ms: 60000 },
        runs: [],
      },
      {
        provider: 'antigravity',
        category: 'maintenance',
        task: { id: 'install_cli', label: '下载 CLI', enabled: false, times: [] },
        runs: [],
        operation: { active: true },
      },
      { provider: 'broken' },
    ],
  }

  await t2.test('归一：跳过缺 provider/task 的条目；签到任务被识别', () => {
    const rows = normalizePluginTasks(raw)
    assert.equal(rows.length, 4)
    assert.equal(rows[0].task.times.length, 2)
    assert.equal(rows[0].task.utcOffsetMinutes, 480)
    assert.equal(rows[0].runs.length, 2)
    assert.equal(rows[1].category, 'checkin')
    assert.equal(isCheckinTask(rows[1]), true)
    assert.equal(isCheckinTask(rows[0]), false)
    assert.equal(normalizePluginTasks(null).length, 0)
  })

  await t2.test('按插件提供商过滤、排除签到；运行状态与环境动作判定', () => {
    const rows = normalizePluginTasks(raw)
    const packRows = packTaskRows(rows, ['zcode'])
    assert.deepEqual(packRows.map(taskKey), ['zcode:refresh_token'])
    assert.deepEqual(packTaskRows(rows, ['zcode', 'antigravity']).map(taskKey), [
      'zcode:refresh_token',
      'antigravity:check_cli',
      'antigravity:install_cli',
    ])
    assert.deepEqual(packTaskRows(rows, []), [])

    assert.equal(pluginTaskRunning(rows[0]), false)
    assert.equal(pluginTaskRunning(rows[3]), true)
    assert.equal(isEnvironmentActionTask(rows[2]), true)
    assert.equal(isEnvironmentActionTask(rows[3]), true)
    assert.equal(isEnvironmentActionTask(rows[0]), false)
    assert.equal(taskActionLabel(rows[2], false, t), '检测状态')
    assert.equal(taskActionLabel(rows[3], true, t), '执行中…')
    assert.equal(taskActionLabel(rows[3], false, t), '下载 / 更新')
    assert.equal(taskActionLabel(rows[0], false, t), '立即执行')
  })

  await t2.test('最近执行结果：取 lastRunAt 最大的那条，错误标红；无记录给「尚未执行」', () => {
    const rows = normalizePluginTasks(raw)
    const summary = latestTaskRunSummary(rows[0], false, t)
    assert.equal(summary.isError, true)
    assert.equal(summary.text, '超时')
    assert.deepEqual(latestTaskRunSummary(rows[2], false, t), { text: '尚未执行', isError: false })
    assert.deepEqual(latestTaskRunSummary(rows[3], true, t), { text: '执行中…', isError: false })
    const unavailable = { ...rows[0], unavailable: '插件未加载', operation: null, runs: [] }
    assert.deepEqual(latestTaskRunSummary(unavailable, false, t), { text: '插件未加载', isError: true })
    const opError = { ...rows[2], operation: { active: false, at: 1, error: '失败原因' } }
    assert.deepEqual(latestTaskRunSummary(opError, false, t), { text: '失败原因', isError: true })
  })

  await t2.test('执行时刻解析：英文/中文逗号与空白分隔，去空项', () => {
    assert.deepEqual(parseTaskTimes('04:00, 16:00'), ['04:00', '16:00'])
    assert.deepEqual(parseTaskTimes('04:00，16:00  22:30'), ['04:00', '16:00', '22:30'])
    assert.deepEqual(parseTaskTimes(' , '), [])
  })

  await t2.test('专属面板归属：ZCode 验证码池 / Cline 伪装头', () => {
    assert.equal(showsZcodeCaptchaPool(['zcode']), true)
    assert.equal(showsZcodeCaptchaPool(['zcode-intl', 'other']), true)
    assert.equal(showsZcodeCaptchaPool(['zcode', 'zcode-intl']), true)
    assert.equal(showsZcodeCaptchaPool(['deepseek']), false)
    assert.equal(showsClineHeaders(['cline-free']), true)
    assert.equal(showsClineHeaders(['cline']), true)
    assert.equal(showsClineHeaders(['codex']), false)
  })
})
