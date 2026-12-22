import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
register('./ts-resolve-hook.mjs', import.meta.url)
const { dependencyHint, installFeedback, scriptInstallNotice } = await import('../src/core/plugin-install-feedback.ts')
const tr = (key, params = {}) => key.replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '')

test('install notice follows gateway script engine, never source verified badge', () => {
  assert.equal(scriptInstallNotice('bun'), '')
  assert.match(scriptInstallNotice('qjs'), /QuickJS/)
  assert.match(scriptInstallNotice('qjs'), /已验证不代表/)
  assert.match(scriptInstallNotice('unavailable'), /没有可用/)
  assert.match(scriptInstallNotice(undefined), /未报告/)
})

test('dependency error classes remain distinct', () => {
  assert.match(dependencyHint('插件依赖安装失败：Operation not permitted (os error 1)'), /系统拒绝/)
  assert.match(dependencyHint('插件依赖安装失败：EBADPLATFORM unsupported platform'), /平台不兼容/)
  assert.match(dependencyHint('插件依赖安装失败：ETIMEDOUT'), /超时或连接失败/)
  assert.match(dependencyHint('插件依赖安装失败：ETARGET'), /没有匹配的版本/)
  assert.equal(dependencyHint('Operation not permitted'), '', '普通文件权限错误不冒充 npm 故障')
  assert.equal(dependencyHint('invalid plugin package'), '')
})

test('dependency failure is actionable without hiding server cause or duplicating message', () => {
  const raw = { kind: 'action-failed', message: '安装「豆包工作」失败：插件依赖安装失败；Operation not permitted (os error 1)', detail: '插件依赖安装失败；Operation not permitted (os error 1)' }
  const failed = installFeedback(raw, 'install', '豆包工作', tr)
  assert.match(failed.message, /网关系统拒绝安装依赖/)
  assert.equal(failed.detail, raw.detail)
  assert.equal(failed.message.includes(failed.detail), false)
  const update = installFeedback(raw, 'update', '豆包工作', tr)
  assert.match(update.message, /^更新「豆包工作」失败/)
  const duplicate = { kind: 'action-failed', message: 'unable to activate: export missing', detail: 'unable to activate: export missing' }
  assert.equal(installFeedback(duplicate, 'install', 'x', tr).detail, '')
  const auth = { kind: 'action-failed', message: 'need login', detail: 'need login', needsLogin: true }
  assert.equal(installFeedback(auth, 'install', 'x', tr), auth)
  const remove = { ...duplicate }
  assert.equal(installFeedback(remove, 'uninstall', 'x', tr), remove)
})

test('embedded engine refusal keeps actionable backend message and never calls it a network failure', () => {
  const detail = '当前网关使用内置脚本引擎，无法现场安装 npm 依赖。插件需要以下未随包提供的依赖：ws。请安装已打包依赖的兼容版本，不能跳过依赖校验。'
  const raw = { kind: 'action-failed', message: `安装「插件」失败：${detail}`, detail }
  const out = installFeedback(raw, 'install', '插件', tr)
  assert.match(out.message, /内置脚本引擎/)
  assert.match(out.message, /不能跳过依赖校验/)
  assert.doesNotMatch(out.message, /检查网关到依赖源的连接|npm 网络/)
  assert.equal(out.detail, '')
})
