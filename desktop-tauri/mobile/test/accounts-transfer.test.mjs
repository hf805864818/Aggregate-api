// 手机端「账号导出 / 导入」纯逻辑单测（G-17）。
//
// 跑法：
//   node --test desktop-tauri/mobile/test/accounts-transfer.test.mjs
// 被测模块不 import React / 网络（i18n 为纯函数），注册 ts-resolve-hook 后可加载 .ts。
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  ALL_ACCOUNTS_EXPORT_FILE,
  TransferError,
  ccSwitchCreatePayload,
  ccSwitchModelsPayload,
  ccSwitchProtocolLabel,
  defaultCcSwitchSelection,
  exportCounts,
  exportDocumentText,
  importErrorsOf,
  importSummaryCounts,
  importableCcSwitchProviders,
  mergeImportFileErrors,
  normalizeExportFiles,
  parseImportDocument,
  prepareImportFiles,
  previewImport,
  stripBom,
} = await import('../src/core/accounts-transfer.ts')

test('parse_import_document_shapes', async t => {
  await t.test('标准导出文件（顶层 accounts + customProviders）', () => {
    const parsed = parseImportDocument({
      version: 2,
      exportedAt: 123,
      accounts: [{ id: 'a1', provider: 'workbuddy', uid: 'u1' }],
      customProviders: [{ id: 'custom-x', name: 'X' }],
    })
    assert.equal(parsed.accounts.length, 1)
    assert.deepEqual(parsed.customProviders, [{ id: 'custom-x', name: 'X' }])
  })

  await t.test('旧网页信封 { success, data: { accounts } } 下钻一层', () => {
    const parsed = parseImportDocument({
      success: true,
      data: { accounts: [{ id: 'a1', provider: 'catpaw', uid: 'u1' }] },
    })
    assert.equal(parsed.accounts.length, 1)
    assert.equal(parsed.customProviders, undefined)
  })

  await t.test('单账号导出文件（有 id 且无 accounts）识别为单条', () => {
    const parsed = parseImportDocument({
      format: 'agent2api-account',
      id: 'acc-1',
      provider: 'workbuddy',
      uid: 'u1',
      accessToken: 't',
    })
    assert.equal(parsed.accounts.length, 1)
    assert.equal(parsed.accounts[0].id, 'acc-1')
  })

  await t.test('裸账号数组原样接受', () => {
    const parsed = parseImportDocument([{ id: 'a1' }, { id: 'a2' }])
    assert.equal(parsed.accounts.length, 2)
  })

  await t.test('缺 accounts / 非法文档 / 非数组 customProviders 分别报错误码', () => {
    assert.throws(
      () => parseImportDocument({ accounts: null }),
      err => err instanceof TransferError && err.code === 'missing-accounts',
    )
    assert.throws(
      () => parseImportDocument({ name: 'x' }),
      err => err instanceof TransferError && err.code === 'invalid-document',
    )
    assert.throws(
      () => parseImportDocument({ accounts: [], customProviders: {} }),
      err => err instanceof TransferError && err.code === 'custom-providers-not-array',
    )
  })

  await t.test('stripBom 去掉 UTF-8 BOM', () => {
    assert.equal(stripBom('\uFEFF{"accounts":[]}'), '{"accounts":[]}')
    assert.equal(stripBom('{"accounts":[]}'), '{"accounts":[]}')
  })
})

test('prepare_import_files_merge_and_errors', async t => {
  await t.test('多文件合并：账号顺序保留，customProviders 按 id 后写覆盖且顺序按首见', () => {
    const prepared = prepareImportFiles([
      {
        name: 'a.json',
        text: JSON.stringify({
          accounts: [{ id: 'a1', provider: 'workbuddy', uid: 'u1' }],
          customProviders: [
            { id: 'custom-one', name: 'One' },
            { id: 'custom-two', name: 'Two-old' },
          ],
        }),
      },
      {
        name: 'b.json',
        text: JSON.stringify({
          accounts: [{ id: 'a2', provider: 'workbuddy', uid: 'u2' }],
          customProviders: [
            { id: 'custom-two', name: 'Two-new' },
            { name: 'extra-no-id' },
          ],
        }),
      },
    ])
    assert.equal(prepared.accountCount, 2)
    assert.equal(prepared.customProviderCount, 3)
    assert.deepEqual(
      prepared.payload.accounts.map(item => item.id),
      ['a1', 'a2'],
    )
    assert.equal(prepared.payload.mode, 'merge')
    assert.deepEqual(
      prepared.payload.customProviders.map(item => item.id ?? item.name),
      ['custom-one', 'custom-two', 'extra-no-id'],
    )
    assert.equal(prepared.payload.customProviders[1].name, 'Two-new')
  })

  await t.test('多文件里坏文件进 fileErrors，不阻断有效文件', () => {
    const prepared = prepareImportFiles([
      { name: 'bad.json', text: '{oops' },
      { name: 'good.json', text: JSON.stringify({ accounts: [{ id: 'a1', provider: 'workbuddy', uid: 'u1' }] }) },
    ])
    assert.equal(prepared.accountCount, 1)
    assert.equal(prepared.fileErrors.length, 1)
    assert.equal(prepared.fileErrors[0].id, 'bad.json')
    assert.equal(prepared.files[0].error !== undefined, true)
    assert.equal(prepared.files[1].accountCount, 1)
  })

  await t.test('多文件全部失败：返回 payload=null 与失败列表（不抛）', () => {
    const prepared = prepareImportFiles([
      { name: 'bad1.json', text: '{oops' },
      { name: 'bad2.json', text: '123' },
    ])
    assert.equal(prepared.payload, null)
    assert.equal(prepared.fileErrors.length, 2)
    assert.equal(prepared.accountCount, 0)
  })

  await t.test('单文件解析失败直接抛错；显式 multi 时按多文件收进 fileErrors', () => {
    assert.throws(
      () => prepareImportFiles([{ name: 'bad.json', text: '{oops' }]),
      err => err instanceof TransferError && err.code === 'not-json',
    )
    const relaxed = prepareImportFiles([{ name: 'bad.json', text: '{oops' }], { multi: true })
    assert.equal(relaxed.payload, null)
    assert.equal(relaxed.fileErrors.length, 1)
  })

  await t.test('空 accounts 且无坏文件 → no-accounts；无 customProviders 时 payload 不带该键', () => {
    assert.throws(
      () => prepareImportFiles([{ name: 'empty.json', text: '{"accounts":[]}' }]),
      err => err instanceof TransferError && err.code === 'no-accounts',
    )
    const prepared = prepareImportFiles([
      { name: 'ok.json', text: JSON.stringify([{ id: 'a1', provider: 'workbuddy', uid: 'u1' }]) },
    ])
    assert.equal('customProviders' in prepared.payload, false)
  })
})

test('export_helpers', async t => {
  await t.test('exportCounts 统计账号与自定义提供商定义', () => {
    assert.deepEqual(exportCounts({ accounts: [{}, {}], customProviders: [{}] }), {
      accounts: 2,
      customProviders: 1,
    })
    assert.deepEqual(exportCounts(null), { accounts: 0, customProviders: 0 })
  })

  await t.test('exportDocumentText 两空格缩进且不含信封', () => {
    const text = exportDocumentText({ accounts: [{ id: 'a1' }] })
    assert.equal(text, '{\n  "accounts": [\n    {\n      "id": "a1"\n    }\n  ]\n}')
    assert.equal(ALL_ACCOUNTS_EXPORT_FILE, 'agent2api-accounts.json')
  })

  await t.test('normalizeExportFiles 过滤非法项并保留 failed', () => {
    const result = normalizeExportFiles({
      total: 3,
      files: [
        { id: 'a1', name: 'A1', fileName: 'a1.json', content: { id: 'a1' } },
        null,
        { id: 'bad' },
      ],
      failed: [{ id: 'a2', name: 'A2', error: '账号不存在' }],
    })
    assert.equal(result.total, 3)
    assert.equal(result.files.length, 1)
    assert.equal(result.failed.length, 1)
  })
})

test('preview_import_conflicts_match_server_semantics', async t => {
  const existing = [
    { id: 'wb-existing', provider: 'workbuddy', uid: 'u1', name: '已有' },
    { id: 'custom-1', provider: 'custom-one', apiKey: 'sk-same', name: '自定义' },
    { id: 'raccoon-desktop', provider: 'raccoon', uid: 'u9', desktop: true, name: '桌面' },
  ]

  await t.test('同提供商同 uid → 预计更新；跨提供商同 uid → 预计新增', () => {
    const preview = previewImport(
      [
        { id: 'wb-other-id', provider: 'workbuddy', uid: 'u1', name: '同身份' },
        { id: 'other-1', provider: 'catpaw', uid: 'u1', name: '另家' },
      ],
      existing,
    )
    assert.equal(preview.items[0].action, 'update')
    assert.equal(preview.items[1].action, 'add')
    assert.equal(preview.updateCount, 1)
    assert.equal(preview.addCount, 1)
  })

  await t.test('同 id 同提供商但身份冲突 → 预计新增（不覆盖）', () => {
    const preview = previewImport(
      [{ id: 'wb-existing', provider: 'workbuddy', uid: 'u2', name: '冒名' }],
      existing,
    )
    assert.equal(preview.items[0].action, 'add')
  })

  await t.test('自定义提供商按 apiKey 身份匹配 → 预计更新', () => {
    const preview = previewImport(
      [{ id: 'custom-2', provider: 'custom-one', apiKey: 'sk-same', name: '新 id' }],
      existing,
    )
    assert.equal(preview.items[0].action, 'update')
  })

  await t.test('桌面端实时登录态 / 保留桌面 id → 预计跳过', () => {
    const preview = previewImport(
      [
        { id: 'some-id', provider: 'raccoon', desktop: true, uid: 'u9' },
        { id: 'raccoon-desktop', provider: 'raccoon', uid: 'u9' },
        { id: 'ok', provider: 'workbuddy', uid: 'u5' },
      ],
      existing,
    )
    assert.deepEqual(
      preview.items.map(item => item.action),
      ['skip', 'skip', 'add'],
    )
    assert.equal(preview.items[0].reasonCode, 'desktop-session')
    assert.equal(preview.items[1].reasonCode, 'reserved-desktop-id')
    assert.equal(preview.skipCount, 2)
  })
})

test('import_result_helpers', async t => {
  await t.test('mergeImportFileErrors 把坏文件失败数并入 failed 且排在 errors 前', () => {
    const merged = mergeImportFileErrors(
      {
        total: 1,
        added: 1,
        updated: 0,
        skipped: 0,
        failed: 0,
        errors: [],
      },
      [{ id: 'bad.json', message: '文件不是有效 JSON' }],
    )
    assert.equal(merged.failed, 1)
    assert.equal(merged.errors.length, 1)
    assert.equal(merged.errors[0].id, 'bad.json')
  })

  await t.test('importErrorsOf 区分失败 / 跳过 / 自定义提供商警告', () => {
    const split = importErrorsOf({
      errors: [
        { id: 'a1', message: '坏数据' },
        { id: 'a2', message: '桌面端实时登录态', skipped: true },
        { id: 'custom-x', message: '定义警告', customProvider: true },
      ],
    })
    assert.equal(split.failures.length, 1)
    assert.equal(split.skipped.length, 1)
    assert.equal(split.customProviderWarnings.length, 1)
  })

  await t.test('importSummaryCounts 汇总账号与自定义提供商计数', () => {
    assert.deepEqual(
      importSummaryCounts({
        total: 3,
        added: 1,
        updated: 1,
        skipped: 1,
        failed: 0,
        customProviders: { added: 1, updated: 2 },
      }),
      {
        total: 3,
        added: 1,
        updated: 1,
        skipped: 1,
        failed: 0,
        customAdded: 1,
        customUpdated: 2,
      },
    )
  })
})

test('cc_switch_helpers_match_desktop', async t => {
  const scan = {
    available: true,
    providers: [
      { id: 'p1', name: 'Claude X', protocol: 'anthropic', importable: true, models: ['claude-x', 'claude-y'], modelMappings: [{ alias: 'claude-x[1M]', target: 'claude-x' }, { alias: 'same', target: 'SAME' }] },
      { id: 2, name: 'No Key', importable: false, reason: '缺少 API Key' },
    ],
  }

  await t.test('默认只勾选可导入条目', () => {
    assert.deepEqual([...defaultCcSwitchSelection(scan)], ['p1'])
    assert.equal(importableCcSwitchProviders(scan).length, 1)
  })

  await t.test('创建请求体与桌面 runImport 同形', () => {
    assert.deepEqual(
      ccSwitchCreatePayload({ id: 'p1', name: 'Claude X', protocol: 'anthropic', baseUrl: 'https://a', apiKey: 'k' }),
      { name: 'Claude X', protocol: 'anthropic', baseUrl: 'https://a', apiKey: 'k' },
    )
    assert.equal(ccSwitchCreatePayload({ id: 'p2', name: 'X' }).protocol, 'chat_completions')
  })

  await t.test('初始模型清单：去掉 alias==target 的映射；无模型不发请求', () => {
    const payload = ccSwitchModelsPayload('custom-1', scan.providers[0])
    assert.deepEqual(payload, {
      providerId: 'custom-1',
      models: [
        { id: 'claude-x', enabled: true, reasoning: '' },
        { id: 'claude-y', enabled: true, reasoning: '' },
      ],
      mappings: [{ alias: 'claude-x[1M]', target: 'claude-x', enabled: true, reasoning: '' }],
    })
    assert.equal(ccSwitchModelsPayload('custom-1', { id: 'p3', models: [] }), null)
    assert.equal(ccSwitchModelsPayload('', scan.providers[0]), null)
  })

  await t.test('协议展示名', () => {
    assert.equal(ccSwitchProtocolLabel('anthropic'), 'Anthropic')
    assert.equal(ccSwitchProtocolLabel('unknown-x'), 'unknown-x')
  })
})
