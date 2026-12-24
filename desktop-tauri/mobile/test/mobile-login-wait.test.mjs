// A2A-MOBILE-LOGIN-WAIT-FIX 回归：移动端登录等待/取消/过期状态机。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
register('./ts-resolve-hook.mjs', import.meta.url)

const { classifyDynamicLoginWait, terminalWaitErrorMessage } = await import('../src/core/mobile-login-model.ts')
const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('wait: 普通 OAuth 成功没有 saved 字段，有 session.accountUid 也算已保存', () => {
  assert.deepEqual(classifyDynamicLoginWait({ done: true, session: { accountUid: 'acc-1' } }), { kind: 'saved' })
  // 托管登录成功：saved=true 即使没有 session 也按已保存处理
  assert.deepEqual(classifyDynamicLoginWait({ done: true, saved: true, phase: 'saved' }), { kind: 'saved' })
})

test('wait: saved=false 或 null 是终态错误，不能用成功掩盖', () => {
  const noSave = classifyDynamicLoginWait({ done: true, saved: false, error: '账号已存在' })
  assert.equal(noSave.kind, 'error')
  assert.equal(noSave.message, '账号已存在')
  const unknown = classifyDynamicLoginWait({ done: true, saved: null, error: '账号保存未确认' })
  assert.equal(unknown.kind, 'error')
  assert.equal(unknown.message, '账号保存未确认')
  assert.equal(classifyDynamicLoginWait({ done: true, saved: false }).kind, 'error')
})

test('wait: pending / 缺 done 继续轮询，不误报成功或失败', () => {
  assert.deepEqual(classifyDynamicLoginWait({ pending: true, instructions: '请继续' }), { kind: 'pending' })
  assert.deepEqual(classifyDynamicLoginWait({ saved: true }), { kind: 'pending' })
  assert.deepEqual(classifyDynamicLoginWait(null), { kind: 'pending' })
  assert.deepEqual(classifyDynamicLoginWait({ done: true, session: { accountUid: '  ' } }), { kind: 'error', message: '账号尚未保存，请重新登录' })
})

test('wait error: 4xx 终态停止轮询；网络/5xx/AbortError 留给下一轮重试', () => {
  assert.equal(terminalWaitErrorMessage({ name: 'ApiError', status: 404, message: '登录任务不存在或已过期' }), '登录任务不存在或已过期')
  assert.equal(terminalWaitErrorMessage({ name: 'ApiError', status: 400, message: '登录已取消' }), '登录已取消')
  assert.equal(terminalWaitErrorMessage({ name: 'ApiError', status: 404, message: '' }), '登录任务已失效，请重新登录')
  assert.equal(terminalWaitErrorMessage({ name: 'ApiError', status: 0, message: '网络失败' }), null)
  assert.equal(terminalWaitErrorMessage({ name: 'ApiError', status: 408, message: '超时' }), null)
  assert.equal(terminalWaitErrorMessage({ name: 'ApiError', status: 429, message: '稍后' }), null)
  assert.equal(terminalWaitErrorMessage({ name: 'ApiError', status: 503, message: '暂时不可用' }), null)
  assert.equal(terminalWaitErrorMessage({ name: 'AbortError', status: 404, message: '取消请求' }), null)
})

test('TSX wiring: 取消/卸载同时关闭原生窗口，wait 终态走统一判定', () => {
  const sheet = read('../src/views/CheckinAndAddSheets.tsx')
  assert.match(sheet, /classifyDynamicLoginWait\(res\)/)
  assert.match(sheet, /terminalWaitErrorMessage\(err\)/)
  assert.match(sheet, /cancelInAppAuth\(\)/)
  assert.match(sheet, /cancelDynamicLogin\(token,/)
  // 取消应在 flow token 为空时也关闭原生登录窗口
  assert.match(sheet, /void cancelInAppAuth\(\)\s+if \(!token\) return/)
  const panel = read('../src/views/MobileInteractionPanel.tsx')
  assert.match(panel, /cancelInAppAuth, isInAppAuthAvailable, openInAppAuth/)
  assert.match(panel, /void cancelInAppAuth\(\)/)
  const managed = read('../src/views/MobileManagedLogin.tsx')
  assert.match(managed, /void cancelInAppAuth\(\)/)
  const sms = read('../src/views/MobileSmsLogin.tsx')
  assert.match(sms, /startAttempt\.current !== attempt/)
  assert.match(sms, /if \(state\) void cancelDynamicLogin\(state, requestBase\)/)
})
