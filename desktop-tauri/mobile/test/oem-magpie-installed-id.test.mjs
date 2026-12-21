import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const storage = new Map()
globalThis.localStorage = { getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) }
const win = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { origin: 'http://127.0.0.1:3065', protocol: 'http:', host: '127.0.0.1:3065' } }
globalThis.window = win
globalThis.location = win.location
globalThis.document = { hidden: false, addEventListener() {}, documentElement: { style: { setProperty() {} }, dataset: {} }, querySelectorAll: () => [], querySelector: () => null, body: { appendChild() {} } }

register('./ts-resolve-hook.mjs', import.meta.url)
const { mergeProviderPlugins } = await import('../src/core/provider-plugins.ts')

test('OEM: 已匹配已装包的 magpie 推荐条目使用 package id（启停/卸载/更新按 package.id）', () => {
  const store = {
    scripts: {
      recommendations: [
        { label: '蚂蚁数科 MaaS', name: 'opencode-antmaas-auth', source: 'magpie:opencode-antmaas-auth', version: '0.1.1', providers: [{ id: 'antmaas' }], providerVerified: true, magpieOfficial: false, magpieRecommended: true },
      ],
    },
  }
  const installed = {
    scripts: {
      packages: [
        { id: 'magpie-npm-opencode-antmaas-auth', name: 'opencode-antmaas-auth', version: '0.1.1', enabled: true, providers: [{ id: 'antmaas' }], source: { kind: 'magpie' } },
      ],
    },
  }
  const list = mergeProviderPlugins(store, installed)
  const maas = list.find(item => item.name === '蚂蚁数科 MaaS')
  assert.ok(maas, '应包含推荐条目')
  assert.equal(maas.installed, true)
  assert.equal(maas.id, 'magpie-npm-opencode-antmaas-auth', '已装脚本条目 id 应为 package.id 以便 scripts/change')
  assert.equal(maas.installedVersion, '0.1.1')
})
