import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)
const { activeServer, apiBase } = await import('../src/core/servers.ts')

test('网页面板始终使用页面来源，不读取原生接入档案', t => {
  const previous = globalThis.location
  t.after(() => {
    if (previous === undefined) delete globalThis.location
    else globalThis.location = previous
  })
  for (const origin of ['http://127.0.0.1:3065', 'https://panel.example:8443']) {
    globalThis.location = new URL(`${origin}/m/?gateway=https://other.example`)
    assert.equal(activeServer().id, 'origin')
    assert.equal(apiBase(), origin)
  }
})

test('网页面板保留鉴权，空档案和接入向导只拦截原生包', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /if \(!packaged && !hasStoredCredential\(\)\)\s*\{[\s\S]*?if \(!cookieChecked \|\| cookieSession === 'checking'\) return[\s\S]*?if \(cookieSession === 'unavailable'\) return[\s\S]*?if \(cookieSession !== 'authenticated'\) return \(\s*<>[\s\S]*?<AuthGateView mode='login'/)
  assert.match(app, /if \(packaged && \(pickerOpen \|\|/)
  assert.match(app, /if \(packaged && server && \(profileWizardOpen \|\|/)
  assert.match(app, /packaged && <ProfileHintBanner \/>/)
  const settings = readFileSync(new URL('../src/views/SettingsView.tsx', import.meta.url), 'utf8')
  for (const section of ['ProfileSettingsSection', 'LocalGatewaySection', 'KeepAliveSection']) {
    assert.ok(settings.includes(`packaged && <${section} />`))
  }
})

test('浏览器 Cookie 会话：只由服务端会话响应决定门禁，普通浏览器不用 body 长效令牌', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../src/core/client.ts', import.meta.url), 'utf8')
  const auth = readFileSync(new URL('../src/core/auth.ts', import.meta.url), 'utf8')
  assert.match(app, /hasCookieSession/)
  assert.match(app, /if \(!cookieChecked \|\| cookieSession === 'checking'\) return/)
  assert.match(app, /if \(cookieSession === 'unavailable'\) return/)
  assert.match(app, /if \(cookieSession !== 'authenticated'\) return/)
  assert.match(client, /export async function hasCookieSession/)
  assert.match(auth, /const cookieMode = !isPackaged\(\)/)
  assert.match(auth, /x-panel-auth-mode': 'body'/)
})
