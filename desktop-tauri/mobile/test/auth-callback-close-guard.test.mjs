import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ios = readFileSync(resolve(root, 'ios/App/App/BrowserLogin/MobileBrowserLoginPlugin.swift'), 'utf8')
const android = readFileSync(resolve(root, 'android/app/src/main/java/com/agent2api/mobile/MobileBrowserLoginPlugin.java'), 'utf8')
const { formatLoginError } = await import('../src/core/login-browser-hint.ts')

test('A2A-MOBILE-AUTH-CLOSE-GUARD-FIX protects callback-only login from ambiguous close', () => {
  assert.match(ios, /A2A-MOBILE-AUTH-CLOSE-GUARD-FIX/)
  assert.match(ios, /登录后自动返回；未返回可取消/)
  assert.match(ios, /取消登录？/)
  assert.match(android, /登录后自动返回；未返回可取消/)
  assert.match(android, /取消登录？/)
  assert.match(android, /setPositiveButton\("取消登录"/)
})


test('A2A-MOBILE-AUTH-CLI-PLATFORM-FIX explains Antigravity iOS no-build error', () => {
  const out = formatLoginError('Antigravity CLI has no build for ios undefined', (key, params = {}) => key.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? '')))
  assert.match(out, /Antigravity CLI has no build for ios undefined/)
  assert.match(out, /当前 iOS 本机网关没有可用构建/)
  assert.match(out, /远程|桌面\/服务器网关/)
})
