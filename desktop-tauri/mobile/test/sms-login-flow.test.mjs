// SPDX-License-Identifier: AGPL-3.0-only
/**
 * 手机端「手机号 + 验证码」登录成功判据与收尾动作单测。
 *
 * 用户反馈（3.6.11-oem.1 真机）：填完验证码账号已经添加成功，但没有任何 toast、
 * 添加账号抽屉也没有自动关闭。根因是成功判定只看 `wait.done && wait.saved`，
 * 一旦服务端已经保存但这次刷新没返回 saved（或 interaction 仍留在步骤上），
 * 成功事件永远不到。这里锁住修好后的判据与收尾顺序。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  judgeSmsLogin,
  runSmsSuccessActions,
  smsCountdownRemaining,
  smsSendButtonLabel,
  smsSuccessActions,
} from '../src/core/sms-login-flow.ts'

const t = (key, params) => {
  const vars = params || {}
  return key.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? `{${name}}`))
}

test('sms_login_flow', async t2 => {
  await t2.test('wait.done && wait.saved 判成功（既有路径保持）', () => {
    const verdict = judgeSmsLogin({
      wait: { done: true, saved: true },
      interaction: null,
      submitted: true,
      ack: null,
    })
    assert.deepEqual(verdict, { kind: 'success', reason: 'wait-saved' })
  })

  await t2.test('验证码已提交 accepted → 成功，不再等 interaction 变 null（用户报的 bug）', () => {
    const verdict = judgeSmsLogin({
      wait: { done: true, saved: null },
      interaction: { id: 'i-1', type: 'sms' },
      submitted: true,
      ack: { accepted: true },
    })
    assert.equal(verdict.kind, 'success')
    assert.equal(verdict.reason, 'ack-accepted')
  })

  await t2.test('ack 带 accountId 也判成功', () => {
    const verdict = judgeSmsLogin({
      wait: { done: false },
      interaction: null,
      submitted: true,
      ack: { accountId: 'acc-123' },
    })
    assert.deepEqual(verdict, { kind: 'success', reason: 'ack-accepted' })
  })

  await t2.test('未提交验证码时 ack 不算数（不误判）', () => {
    const verdict = judgeSmsLogin({
      wait: { done: false },
      interaction: null,
      submitted: false,
      ack: { accepted: true },
    })
    assert.equal(verdict.kind, 'pending')
  })

  await t2.test('未 accepted、步骤仍在 → pending，继续轮询', () => {
    const verdict = judgeSmsLogin({
      wait: null,
      interaction: { id: 'i-1', type: 'sms' },
      submitted: true,
      ack: { accepted: false },
    })
    assert.equal(verdict.kind, 'pending')
  })

  await t2.test('accepted 但 wait 报错 → 错误优先露出（不把保存失败说成成功）', () => {
    const verdict = judgeSmsLogin({
      wait: { done: true, saved: false, error: '账号已存在' },
      interaction: null,
      submitted: true,
      ack: { accepted: true },
    })
    assert.deepEqual(verdict, { kind: 'error', message: '账号已存在' })
  })

  await t2.test('wait 报错 → 真实错误透出', () => {
    const verdict = judgeSmsLogin({
      wait: { done: true, saved: false, error: '验证码错误' },
      interaction: null,
      submitted: true,
      ack: null,
    })
    assert.deepEqual(verdict, { kind: 'error', message: '验证码错误' })
  })

  await t2.test('成功收尾顺序：toast → refresh(true) → close', () => {
    const actions = smsSuccessActions(t)
    assert.deepEqual(actions, [
      { type: 'toast', text: '账号添加成功', tone: 'success' },
      { type: 'refresh', force: true },
      { type: 'close' },
    ])
    const seen = []
    runSmsSuccessActions(actions, {
      toast: (text, tone) => seen.push(`toast:${tone}:${text}`),
      refresh: force => seen.push(`refresh:${force}`),
      close: () => seen.push('close'),
    })
    assert.deepEqual(seen, [
      'toast:success:账号添加成功',
      'refresh:true',
      'close',
    ])
  })

  await t2.test('验证码按钮状态恢复：倒计时归零后回到「获取验证码」', () => {
    const now = 1_000_000
    // 39 秒倒计时进行中
    assert.equal(smsCountdownRemaining(now + 39_000, now), 39)
    assert.equal(
      smsSendButtonLabel({ busy: '', countdown: 39, t }),
      '39 秒后重发',
    )
    // 倒计时结束（含过期 deadline 为负）→ 恢复可点文案
    assert.equal(smsCountdownRemaining(now - 5_000, now), 0)
    assert.equal(smsSendButtonLabel({ busy: '', countdown: 0, t }), '获取验证码')
    // 发送中优先显示「发送中…」
    assert.equal(smsSendButtonLabel({ busy: 'send', countdown: 0, t }), '发送中…')
    // 非有限 deadline 不卡死
    assert.equal(smsCountdownRemaining(Number.NaN, now), 0)
  })
})
