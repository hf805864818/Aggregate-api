import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

// 纯 localStorage stub，供 onboarding 的标志位测试使用。
const store = new Map()
globalThis.localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
  clear: () => store.clear(),
}

const onboarding = await import('../src/core/onboarding.ts')

test('档案首装门禁完成标记：切到空 profiles 的服务器后不再被整页首装入场拦截', () => {
  store.clear()
  assert.equal(onboarding.isProfileGateCompleted(), false)
  onboarding.markProfileGateCompleted(true)
  assert.equal(onboarding.isProfileGateCompleted(), true)
  onboarding.markProfileGateCompleted(false)
  assert.equal(onboarding.isProfileGateCompleted(), false)
})
