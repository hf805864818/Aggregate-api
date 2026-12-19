// 手机端「模型测试 / 指纹检测」API Key 默认选择与记忆（A2A-MODEL-TEST-KEY-FIX）单测。
// 跑法：node --test test/model-test-key.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  pickDefaultTestKeyId,
  readRememberedTestKeyId,
  rememberTestKeyId,
} from '../src/core/model-test-key.ts'

test('model_test_key_default_selection', async t => {
  const keys = [
    { id: 'k-user', name: '普通用户 Key', role: 'user', source: 'key' },
    { id: 'k-admin', name: '管理员 Key', role: 'admin', source: 'key' },
    { id: 'env', name: '环境变量 Key', role: 'admin', source: 'env' },
  ]

  await t.test('记住的 id 仍在列表里 → 优先它', () => {
    assert.equal(pickDefaultTestKeyId(keys, 'k-user'), 'k-user')
  })

  await t.test('记住的 id 不存在 → 回退第一把 role=admin 的普通 Key', () => {
    assert.equal(pickDefaultTestKeyId(keys, 'gone'), 'k-admin')
  })

  await t.test('没有 admin 键 → 回退第一把', () => {
    assert.equal(pickDefaultTestKeyId([{ id: 'env', source: 'env' }, { id: 'k-user', role: 'user' }], ''), 'env')
  })

  await t.test('空列表 → 空串（调用方据此提示没有可用管理员 Key）', () => {
    assert.equal(pickDefaultTestKeyId([], 'k-admin'), '')
  })

  await t.test('本地记忆：记住 → 读回 → 清空', () => {
    // 无 localStorage 环境（node 测试）下读写都不抛错、返回空串
    rememberTestKeyId('scope-a', 'k-admin')
    assert.equal(readRememberedTestKeyId('scope-a'), '')
    rememberTestKeyId('scope-a', '')
  })
})
