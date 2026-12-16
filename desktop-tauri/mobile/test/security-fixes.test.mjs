import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const { isInsecureHttpBase } = await import('../src/core/servers.ts')
const { sanitizeLogExportFilename } = await import('../src/core/settings-misc.ts')
const {
  MAX_IMPORT_ACCOUNTS,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_FILES,
  importAccountLimitExceeded,
  importSelectionLimitError,
} = await import('../src/core/accounts-transfer-file.ts')
const { confirmNative } = await import('../src/core/agent-confirm.ts')

test('isInsecureHttpBase flags non-loopback http only', () => {
  assert.equal(isInsecureHttpBase('http://192.168.1.10:3065'), true)
  assert.equal(isInsecureHttpBase('192.168.1.10:3065'), true)
  assert.equal(isInsecureHttpBase('http://gw.example.com'), true)
  assert.equal(isInsecureHttpBase('https://gw.example.com'), false)
  assert.equal(isInsecureHttpBase('http://localhost:3065'), false)
  assert.equal(isInsecureHttpBase('http://127.0.0.1:3065'), false)
  assert.equal(isInsecureHttpBase('http://127.1.2.3:3065'), false)
  assert.equal(isInsecureHttpBase('http://[::1]:3065'), false)
  assert.equal(isInsecureHttpBase(''), false)
  assert.equal(isInsecureHttpBase('not a url'), false)
})

test('sanitizeLogExportFilename strips paths and control chars', () => {
  assert.equal(sanitizeLogExportFilename('logs.jsonl', 'fallback.jsonl'), 'logs.jsonl')
  assert.equal(sanitizeLogExportFilename('../../etc/passwd', 'fallback.jsonl'), 'passwd')
  assert.equal(sanitizeLogExportFilename('a\u0000b\nc.jsonl', 'fallback.jsonl'), 'a_b_c.jsonl')
  assert.equal(sanitizeLogExportFilename('', 'fallback.jsonl'), 'fallback.jsonl')
  assert.equal(sanitizeLogExportFilename('...', 'fallback.jsonl'), 'fallback.jsonl')
  const long = 'x'.repeat(220)
  assert.equal(sanitizeLogExportFilename(long).length, 180)
})

test('account import selection limits are enforced before reading', () => {
  assert.equal(importSelectionLimitError([{ name: 'a.json', size: 100 }]), null)
  assert.deepEqual(
    importSelectionLimitError(
      Array.from({ length: MAX_IMPORT_FILES + 1 }, (_, i) => ({ name: `${i}.json`, size: 1 })),
    ),
    { code: 'too_many_files', max: MAX_IMPORT_FILES },
  )
  assert.deepEqual(
    importSelectionLimitError([{ name: 'big.json', size: MAX_IMPORT_FILE_BYTES + 1 }]),
    { code: 'file_too_large', name: 'big.json', maxBytes: MAX_IMPORT_FILE_BYTES },
  )
  assert.equal(importSelectionLimitError([{ name: 'edge.json', size: MAX_IMPORT_FILE_BYTES }]), null)
  assert.equal(importAccountLimitExceeded(MAX_IMPORT_ACCOUNTS), false)
  assert.equal(importAccountLimitExceeded(MAX_IMPORT_ACCOUNTS + 1), true)
})

test('confirmNative fails closed without window.confirm', () => {
  assert.equal(confirmNative('delete?'), false)
})
