// Bun 运行环境（S-88）纯逻辑单测。
//
// 被测模块 `src/core/plugins-bun-model.ts` 零 import。

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  bunRuntimeDirty,
  bunRuntimeSaveEnabled,
  bunSourceLabel,
  formatBunRuntimeBadge,
  isBunRuntimeUnsupported,
  isEmbeddedScriptEngine,
  isScriptRuntimeUnavailable,
  normalizeBunRuntime,
  sameScriptOperation,
  validateBunCustomPath,
  waitBunRuntimeSwitch,
} from '../src/core/plugins-bun-model.ts'
import { isEmbeddedScriptRuntime, readScriptRuntime } from '../src/core/script-catalog-meta.ts'

const t = (key, params = {}) => {
  let out = key
  for (const [name, value] of Object.entries(params)) out = out.split(`{${name}}`).join(String(value))
  return out
}

test('bun_runtime_normalization_and_badge', async t2 => {
  await t2.test('完整快照归一；缺字段 / 脏类型给安全默认', () => {
    const runtime = normalizeBunRuntime({
      version: '1.4.2',
      detectedVersion: '1.2.3',
      minVersion: '1.2.0',
      managedVersion: '1.4.2',
      mode: 'custom',
      customPath: '/opt/bun/bin/bun',
      effectiveSource: 'custom',
      installed: true,
      error: '  ',
      activeRunning: true,
      activePath: '/opt/bun/bin/bun',
    })
    assert.equal(runtime.mode, 'custom')
    assert.equal(runtime.effectiveSource, 'custom')
    assert.equal(runtime.customPath, '/opt/bun/bin/bun')
    assert.equal(runtime.installed, true)
    assert.equal(runtime.error, null)
    assert.equal(runtime.activeRunning, true)

    const empty = normalizeBunRuntime(null)
    assert.equal(empty.mode, undefined)
    assert.equal(empty.effectiveSource, undefined)
    assert.equal(empty.installed, false)
    assert.equal(empty.customPath, '')
    assert.equal(empty.error, null)

    const bad = normalizeBunRuntime({ mode: 'weird', effectiveSource: 'nope', error: 42, installed: 'yes' })
    assert.equal(bad.mode, undefined)
    assert.equal(bad.effectiveSource, undefined)
    assert.equal(bad.error, null)
    assert.equal(bad.installed, false)
  })

  await t2.test('徽标：托管 / 环境变量 / 系统 / 自定义 / 无效路径', () => {
    assert.equal(
      formatBunRuntimeBadge({ version: '1.4.2', installed: true, effectiveSource: 'managed' }, t),
      'Bun 1.4.2 · 已下载',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '1.4.2', installed: false, effectiveSource: 'managed' }, t),
      'Bun 1.4.2 · 按需下载',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '', installed: true, effectiveSource: 'env', detectedVersion: '1.2.9' }, t),
      'Bun 1.2.9 · 环境变量',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '', installed: true, effectiveSource: 'system', detectedVersion: '1.2.0' }, t),
      'Bun 1.2.0 · 系统已安装',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '', installed: false, effectiveSource: 'system' }, t),
      'Bun · 系统未检测到',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '', installed: true, effectiveSource: 'custom', detectedVersion: '1.3.0' }, t),
      'Bun 1.3.0 · 自定义路径',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '', installed: false, effectiveSource: 'custom' }, t),
      'Bun · 路径无效',
    )
    assert.equal(formatBunRuntimeBadge(null, t), 'Bun')
    assert.equal(bunSourceLabel('env', t), '环境变量')
    assert.equal(bunSourceLabel('system', t), '系统已安装')
    assert.equal(bunSourceLabel('custom', t), '手动指定路径')
    assert.equal(bunSourceLabel('managed', t), '软件托管')
    assert.equal(bunSourceLabel(undefined, t), '软件托管')
  })

  await t2.test('脏检查 / 保存按钮 / 自定义路径校验 / 404 判定', () => {
    const runtime = normalizeBunRuntime({
      mode: 'managed',
      customPath: '',
      installed: true,
      effectiveSource: 'managed',
    })
    assert.equal(bunRuntimeDirty(runtime, 'managed', ''), false)
    assert.equal(bunRuntimeDirty(runtime, 'custom', ''), true)
    assert.equal(bunRuntimeDirty(runtime, 'custom', '/usr/bin/bun'), true)
    assert.equal(bunRuntimeSaveEnabled(runtime, 'managed', ''), false)
    assert.equal(bunRuntimeSaveEnabled(runtime, 'custom', ''), true)
    const broken = normalizeBunRuntime({ mode: 'managed', installed: true, error: '检测失败' })
    assert.equal(bunRuntimeSaveEnabled(broken, 'managed', ''), true)
    const notInstalled = normalizeBunRuntime({ mode: 'managed', installed: false })
    assert.equal(bunRuntimeSaveEnabled(notInstalled, 'managed', ''), true)

    assert.deepEqual(validateBunCustomPath('custom', '  '), { ok: false, reason: 'empty' })
    assert.deepEqual(validateBunCustomPath('custom', '/opt/bun'), { ok: true })
    assert.deepEqual(validateBunCustomPath('managed', ''), { ok: true })

    assert.equal(isBunRuntimeUnsupported({ status: 404 }), true)
    assert.equal(isBunRuntimeUnsupported(new Error('HTTP 404 Not Found')), true)
    assert.equal(isBunRuntimeUnsupported(new Error('not found')), true)
    assert.equal(isBunRuntimeUnsupported(new Error('403 权限不足')), false)
    assert.equal(isBunRuntimeUnsupported(null), false)
  })
})

test('bun_operation_matching_and_wait', async t2 => {
  await t2.test('sameScriptOperation：operationId 优先，其次 startedAt，最后动作 + 目标', () => {
    const base = { operationId: 'op1', startedAt: 100, action: 'reload-runtime', target: { id: null, source: 'runtime' } }
    assert.equal(sameScriptOperation(base, { ...base, operationId: 'op2' }), false)
    assert.equal(sameScriptOperation(base, { ...base }), true)
    assert.equal(
      sameScriptOperation(
        { startedAt: 100, action: 'reload-runtime' },
        { startedAt: 101, action: 'reload-runtime' },
      ),
      false,
    )
    assert.equal(
      sameScriptOperation(
        { action: 'reload-runtime', target: { source: 'runtime', id: null } },
        { action: 'reload-runtime', target: { source: 'runtime', id: null } },
      ),
      true,
    )
    assert.equal(
      sameScriptOperation(
        { action: 'reload-runtime', target: { source: 'runtime', id: null } },
        { action: 'install', target: { source: 'runtime', id: null } },
      ),
      false,
    )
  })

  await t2.test('waitBunRuntimeSwitch：done / failed / unknown / timeout', async () => {
    const initial = { operationId: 'op1', active: true, stage: 'loading' }
    const done = await waitBunRuntimeSwitch(
      initial,
      async () => ({ operationId: 'op1', active: false, stage: 'done' }),
      { intervalMs: 1 },
    )
    assert.equal(done.state, 'done')

    const failed = await waitBunRuntimeSwitch(
      initial,
      async () => ({ operationId: 'op1', active: false, stage: 'failed', error: '版本过低' }),
      { intervalMs: 1 },
    )
    assert.equal(failed.state, 'failed')
    assert.equal(failed.operation.error, '版本过低')

    const unknown = await waitBunRuntimeSwitch(initial, async () => null, { intervalMs: 1 })
    assert.equal(unknown.state, 'unknown')

    const mismatch = await waitBunRuntimeSwitch(
      initial,
      async () => ({ operationId: 'other', active: false }),
      { intervalMs: 1 },
    )
    assert.equal(mismatch.state, 'unknown')

    const timeout = await waitBunRuntimeSwitch(initial, async () => initial, {
      intervalMs: 1,
      timeoutMs: 0,
    })
    assert.equal(timeout.state, 'timeout')
  })
})

test('embedded_script_engine_ios_quickjs', async t2 => {
  await t2.test('engine 归一：qjs / unavailable / 未知值 → undefined；旧服务端无字段保持 Bun 口径', () => {
    const qjs = normalizeBunRuntime({ version: '1.4.2', installed: true, engine: 'qjs', engineLabel: '内置脚本引擎 · QuickJS' })
    assert.equal(qjs.engine, 'qjs')
    assert.equal(qjs.engineLabel, '内置脚本引擎 · QuickJS')
    assert.equal(isEmbeddedScriptEngine(qjs), true)
    assert.equal(isScriptRuntimeUnavailable(qjs), false)

    const unavailable = normalizeBunRuntime({ installed: false, engine: 'unavailable' })
    assert.equal(unavailable.engine, 'unavailable')
    assert.equal(isEmbeddedScriptEngine(unavailable), false)
    assert.equal(isScriptRuntimeUnavailable(unavailable), true)

    const old = normalizeBunRuntime({ version: '1.4.2', installed: true })
    assert.equal(old.engine, undefined)
    assert.equal(old.engineLabel, undefined)
    assert.equal(isEmbeddedScriptEngine(old), false)
    assert.equal(isScriptRuntimeUnavailable(old), false)

    assert.equal(normalizeBunRuntime({ engine: 'node' }).engine, undefined)
    assert.equal(normalizeBunRuntime(null).engine, undefined)
  })

  await t2.test('徽标：内置 QuickJS / 不可用，Bun 三态不受影响', () => {
    assert.equal(
      formatBunRuntimeBadge({ version: '1.4.2', installed: true, engine: 'qjs' }, t),
      '内置脚本引擎 · QuickJS',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '1.4.2', installed: true, engine: 'qjs', engineLabel: '自定义标签' }, t),
      '自定义标签',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '', installed: false, engine: 'unavailable' }, t),
      '脚本插件运行环境不可用',
    )
    assert.equal(
      formatBunRuntimeBadge({ version: '1.4.2', installed: false, effectiveSource: 'managed' }, t),
      'Bun 1.4.2 · 按需下载',
    )
  })

  await t2.test('readScriptRuntime：从 scope=installed 快照取 scripts.runtime', () => {
    const snapshot = {
      scripts: {
        runtime: { version: '1.4.2', installed: true, engine: 'qjs', engineLabel: '内置脚本引擎 · QuickJS', effectiveSource: 'embedded', bundledBun: false, error: null },
        packages: [],
      },
    }
    const runtime = readScriptRuntime(snapshot)
    assert.equal(runtime.engine, 'qjs')
    assert.equal(runtime.engineLabel, '内置脚本引擎 · QuickJS')
    assert.equal(runtime.installed, true)
    assert.equal(runtime.effectiveSource, 'embedded')
    assert.equal(runtime.bundledBun, false)
    assert.equal(runtime.error, '')
    assert.equal(isEmbeddedScriptRuntime(runtime), true)

    const legacy = readScriptRuntime({ scripts: { runtime: { version: '1.4.2', installed: false, error: 'Bun 暂无适用于当前系统与处理器的运行时' } } })
    assert.equal(legacy.engine, undefined)
    assert.equal(legacy.error, 'Bun 暂无适用于当前系统与处理器的运行时')
    assert.equal(isEmbeddedScriptRuntime(legacy), false)
    assert.equal(readScriptRuntime({ scripts: {} }), null)
    assert.equal(readScriptRuntime(null), null)
    assert.equal(isEmbeddedScriptRuntime(null), false)
  })
})
