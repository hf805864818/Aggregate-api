import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  classifyStoreEnvironment,
  classifyPluginRuntime,
  RUNTIME_COMPATIBILITY_NOTE,
} from '../src/core/store-environment.ts'

test('environment: packaged iOS/Android local gateway only', () => {
  const ios = classifyStoreEnvironment({ packaged: true, nativePlatform: 'ios', gatewayBase: 'http://127.0.0.1:3065' })
  assert.equal(ios.kind, 'ios-local'); assert.equal(ios.placement, 'local'); assert.equal(ios.runtimeTarget, 'ios')
  assert.match(ios.label, /iOS/)
  const android = classifyStoreEnvironment({ packaged: true, nativePlatform: 'android', gatewayBase: 'http://127.0.0.1:3065' })
  assert.equal(android.kind, 'android-local'); assert.equal(android.runtimeTarget, 'android')
  assert.equal(classifyStoreEnvironment({ packaged: true, nativePlatform: 'ios', activeProfileKind: 'local', gatewayBase: '' }).kind, 'ios-local')
  assert.notEqual(classifyStoreEnvironment({ packaged: false, nativePlatform: 'ios', gatewayBase: 'http://127.0.0.1:3065' }).kind, 'ios-local')
  assert.equal(classifyStoreEnvironment({ packaged: true, nativePlatform: 'ios', gatewayBase: 'http://127.0.0.1:3066' }).placement, 'unknown')
  assert.equal(classifyStoreEnvironment({ packaged: true, nativePlatform: 'android', gatewayBase: 'http://192.168.1.5:3065' }).placement, 'unknown')
})

test('environment: remote Windows/macOS/Linux classified from gateway OS, not phone UA', () => {
  for (const [os, kind, display] of [['windows','windows-remote','Windows'],['macos','macos-remote','macOS'],['linux','linux-remote','Linux']]) {
    const env = classifyStoreEnvironment({ packaged: true, nativePlatform: 'ios', gatewayBase: 'http://192.168.1.5:3065', gatewayOs: os })
    assert.equal(env.kind, kind); assert.equal(env.placement, 'remote'); assert.equal(env.runtimeTarget, os)
    assert.match(env.label, new RegExp(display)); assert.match(env.hint, /远程网关/)
  }
  const unknown = classifyStoreEnvironment({ packaged: true, nativePlatform: 'android', gatewayBase: 'http://192.168.1.5:3065', gatewayOs: null })
  assert.equal(unknown.kind, 'unknown'); assert.equal(unknown.placement, 'unknown'); assert.equal(unknown.runtimeTarget, 'unknown')
  assert.match(unknown.hint, /尚不能确认/)
  assert.equal(classifyStoreEnvironment({ gatewayOs: 'Win32' }).runtimeTarget, 'windows')
  assert.equal(classifyStoreEnvironment({ gatewayOs: 'darwin' }).runtimeTarget, 'macos')
})

test('runtime classification: source validation is separate; QJS constrains, unavailable/blocked explicit', () => {
  const unknown = classifyStoreEnvironment({})
  const normal = classifyPluginRuntime({ source: 'official', installedVersion: '1', verified: true }, { environment: unknown, engine: 'bun' })
  assert.equal(normal.tone, 'confirm'); assert.match(normal.label, /待验证/)
  assert.match(normal.detail, /不代表/)
  const script = classifyPluginRuntime({ source: 'magpie', installMode: 'script' }, { environment: unknown, engine: 'qjs' })
  assert.equal(script.tone, 'constrained'); assert.match(script.detail, /npm/); assert.match(script.detail, /原生扩展/)
  assert.equal(classifyPluginRuntime({ source: 'magpie' }, { engine: 'unavailable' }).tone, 'blocked')
  assert.equal(classifyPluginRuntime({ source: 'magpie' }, { engine: 'bun' }).tone, 'confirm')
  assert.equal(classifyPluginRuntime({ source: 'magpie' }, {}).tone, 'confirm')
  const reason = classifyPluginRuntime({ source: 'official', error: true, reason: '没有当前平台资产' }, { engine: 'bun' })
  assert.equal(reason.tone, 'blocked'); assert.equal(reason.detail, '没有当前平台资产')
  assert.equal(classifyPluginRuntime({ source: 'official', supportState: 'legacy_unsupported' }, {}).tone, 'blocked')
  assert.match(RUNTIME_COMPATIBILITY_NOTE, /来源已验证.*运行兼容.*不同判据/)
})

test('store wiring: environment classified from system info and shown before install, unknown not blocked', () => {
  const store = readFileSync(new URL('../src/views/PluginStoreView.tsx', import.meta.url), 'utf8')
  const section = readFileSync(new URL('../src/views/ProviderPluginsSection.tsx', import.meta.url), 'utf8')
  assert.match(store, /fetchGatewaySystemInfo\(controller\.signal\)/)
  assert.match(store, /info\.runtime\?\.os/)
  assert.match(store, /gatewayOs/)
  assert.match(store, /classifyStoreEnvironment\(/)
  assert.match(store, /environment=\{storeEnvironment\}/)
  assert.match(section, /classifyPluginRuntime\(item, \{ environment, engine: scriptRuntime\?\.engine \}\)/)
  assert.match(section, /实际运行位置/)
  assert.match(section, /RUNTIME_COMPATIBILITY_NOTE/)
  assert.doesNotMatch(section, /environment\.kind === 'unknown'[^\n]*disabled/)
})
test('round6: auxiliary/task and collector cards classify from environment without overclaiming', async () => {
  const { classifyAuxiliaryRuntime, classifyCollectorRuntime } = await import('../src/core/store-environment.ts')
  const local = classifyStoreEnvironment({ packaged: true, nativePlatform: 'ios', gatewayBase: 'http://127.0.0.1:3065' })
  const remote = classifyStoreEnvironment({ gatewayBase: 'http://192.168.1.5:3065', gatewayOs: 'windows' })
  assert.equal(classifyAuxiliaryRuntime({ source: 'official' }, local).tone, 'confirm')
  assert.match(classifyAuxiliaryRuntime({ source: 'official' }, local).label, /本机网关/)
  assert.match(classifyAuxiliaryRuntime({ source: 'official' }, remote).label, /Windows 远程网关/)
  assert.match(classifyAuxiliaryRuntime({ source: 'official' }, remote).detail, /不代表适配/)
  assert.equal(classifyAuxiliaryRuntime({ source: 'official', supportState: 'legacy_unsupported' }, remote).tone, 'blocked')
  assert.equal(classifyAuxiliaryRuntime({ source: 'official', error: true, reason: '平台资产缺失' }, local).tone, 'blocked')
  assert.equal(classifyCollectorRuntime({ signed: true }, local).tone, 'confirm')
  assert.match(classifyCollectorRuntime({ signed: true }, local).label, /网关本机采集/)
  assert.match(classifyCollectorRuntime({ signed: true }, remote).detail, /远程网关所在机器/)
  const err = classifyCollectorRuntime({ signed: true, lastError: 'ENOENT 目录不存在' }, remote)
  assert.equal(err.tone, 'blocked'); assert.equal(err.detail, 'ENOENT 目录不存在')
  assert.equal(classifyCollectorRuntime({}, undefined).tone, 'confirm')
  const store = readFileSync(new URL('../src/views/PluginStoreView.tsx', import.meta.url), 'utf8')
  const collectors = readFileSync(new URL('../src/views/PluginCollectorsSection.tsx', import.meta.url), 'utf8')
  assert.match(store, /classifyAuxiliaryRuntime\(item, storeEnvironment\)/)
  assert.match(store, /environment=\{storeEnvironment\}/)
  assert.match(collectors, /classifyCollectorRuntime\(pack, environment\)/)
  assert.match(collectors, /classifyCollectorRuntime\(\{ installed: false \}, environment\)/)
  assert.match(collectors, /actual|实际运行位置/)
  assert.match(collectors, /实际运行位置/)
})
