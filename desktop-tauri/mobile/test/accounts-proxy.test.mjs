// 手机端出站代理表单纯逻辑单测（N-07）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  ROTATE_TEST_LIMIT,
  accountProxySource,
  clashOptionLabel,
  draftWithSystemProxy,
  initialProxyDraft,
  isOpencodeZenProvider,
  poolItemLabel,
  proxyDraftOf,
  proxyTestFailureText,
  proxyTestSucceeded,
  readProxyDraft,
  readSystemProxyResponse,
  rotateCandidateIds,
  supportsProxyRotate,
  testRequestForDraft,
} = await import('../src/core/accounts-proxy.ts')

test('accounts_proxy_draft_round_trip_all_modes', () => {
  const initial = initialProxyDraft()
  assert.equal(initial.mode, 'system')
  assert.deepEqual(readProxyDraft(initial), { ok: true, value: null })

  assert.deepEqual(readProxyDraft({ ...initial, mode: 'direct' }), { ok: true, value: { source: 'direct' } })
  assert.deepEqual(
    readProxyDraft({ ...initial, mode: 'pool', proxyId: ' p1 ' }),
    { ok: true, value: { source: 'pool', proxyId: 'p1' } },
  )
  assert.deepEqual(
    readProxyDraft({ ...initial, mode: 'clash', listenerUid: '🇹🇼 台湾13' }),
    { ok: true, value: { source: 'clash', listenerUid: '🇹🇼 台湾13' } },
  )
  assert.deepEqual(
    readProxyDraft({ ...initial, mode: 'rotate', rotateAll: true }),
    { ok: true, value: { source: 'rotate', all: true } },
  )
  assert.deepEqual(
    readProxyDraft({ ...initial, mode: 'rotate', rotateAll: false, rotateIds: ['p1', 'p1', 'p2', ' '] }),
    { ok: true, value: { source: 'rotate', all: false, proxyIds: ['p1', 'p2'] } },
  )
  assert.deepEqual(
    readProxyDraft({
      ...initial,
      mode: 'custom',
      protocol: 'socks5',
      host: ' 127.0.0.1 ',
      port: '1080',
      username: 'u',
      password: 'p',
      nonDirect: true,
    }),
    {
      ok: true,
      value: {
        source: 'custom',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: 1080,
        username: 'u',
        password: 'p',
        nonDirect: true,
      },
    },
  )
})

test('accounts_proxy_read_errors', () => {
  const base = initialProxyDraft()
  assert.deepEqual(readProxyDraft({ ...base, mode: 'pool' }), { ok: false, error: 'proxy_pool_required' })
  assert.deepEqual(readProxyDraft({ ...base, mode: 'clash' }), { ok: false, error: 'proxy_clash_required' })
  assert.deepEqual(readProxyDraft({ ...base, mode: 'rotate', rotateAll: false, rotateIds: [] }), {
    ok: false,
    error: 'proxy_rotate_required',
  })
  assert.deepEqual(readProxyDraft({ ...base, mode: 'custom', host: ' ', port: '8080' }), {
    ok: false,
    error: 'proxy_host_required',
  })
  assert.deepEqual(readProxyDraft({ ...base, mode: 'custom', host: 'h', port: '70000' }), {
    ok: false,
    error: 'proxy_port_invalid',
  })
  assert.deepEqual(readProxyDraft({ ...base, mode: 'custom', host: 'h', port: '1.5' }), {
    ok: false,
    error: 'proxy_port_invalid',
  })
})

test('accounts_proxy_draft_of_account_maps_sources', () => {
  assert.equal(accountProxySource({ proxy: null }), 'system')
  assert.equal(proxyDraftOf({ proxy: null }).mode, 'system')
  assert.equal(proxyDraftOf({ proxy: { source: 'direct' } }).mode, 'direct')
  assert.equal(proxyDraftOf({ proxy: { source: 'pool', id: 'p1', config: { source: 'pool', proxyId: 'p1' } } }).proxyId, 'p1')
  const rotate = proxyDraftOf({
    proxy: { source: 'rotate', config: { source: 'rotate', all: false, proxyIds: ['a', 'b'] } },
  })
  assert.equal(rotate.mode, 'rotate')
  assert.equal(rotate.rotateAll, false)
  assert.deepEqual(rotate.rotateIds, ['a', 'b'])
  const rotateDefault = proxyDraftOf({ proxy: { source: 'rotate', config: { source: 'rotate' } } })
  assert.equal(rotateDefault.rotateAll, true)
  const clash = proxyDraftOf({ proxy: { source: 'clash', config: { source: 'clash', listenerUid: 'uid-1' } } })
  assert.equal(clash.mode, 'clash')
  assert.equal(clash.listenerUid, 'uid-1')
  const custom = proxyDraftOf({
    proxy: {
      source: 'custom',
      label: '手动',
      config: {
        source: 'custom',
        protocol: 'socks5',
        host: '10.0.0.1',
        port: 1080,
        username: 'u',
        password: 'p',
        nonDirect: true,
      },
    },
  })
  assert.equal(custom.mode, 'custom')
  assert.equal(custom.protocol, 'socks5')
  assert.equal(custom.host, '10.0.0.1')
  assert.equal(custom.port, '1080')
  assert.equal(custom.nonDirect, true)
})

test('accounts_proxy_system_proxy_import', () => {
  assert.deepEqual(readSystemProxyResponse({ proxy: null }), { ok: false, error: 'system_proxy_missing' })
  assert.deepEqual(readSystemProxyResponse({}), { ok: false, error: 'system_proxy_missing' })
  assert.deepEqual(readSystemProxyResponse({ proxy: { source: 'direct' } }), { ok: false, error: 'system_proxy_invalid' })
  assert.deepEqual(
    readSystemProxyResponse({ proxy: { source: 'custom', protocol: 'http', host: ' ', port: 8080, username: '', password: '' } }),
    { ok: false, error: 'system_proxy_invalid' },
  )
  const parsed = readSystemProxyResponse({
    proxy: { source: 'custom', protocol: 'http', host: '127.0.0.1', port: 7890, username: 'u', password: 'p' },
  })
  assert.deepEqual(parsed, {
    ok: true,
    proxy: { protocol: 'http', host: '127.0.0.1', port: 7890, username: 'u', password: 'p' },
  })
  const draft = draftWithSystemProxy(
    { ...initialProxyDraft(), mode: 'custom', host: 'old', nonDirect: true },
    parsed.proxy,
  )
  assert.equal(draft.mode, 'custom')
  assert.equal(draft.host, '127.0.0.1')
  assert.equal(draft.port, '7890')
  assert.equal(draft.username, 'u')
  assert.equal(draft.password, 'p')
  assert.equal(draft.nonDirect, false)
})

test('accounts_proxy_rotate_candidates_and_test_requests', () => {
  const pool = [
    { id: 'p1', name: 'A', enabled: true },
    { id: 'p2', name: 'B', enabled: false },
    { id: 'p3', name: 'C', enabled: true, resolveError: 'bad' },
    { id: 'p4', name: 'D', enabled: true },
  ]
  assert.deepEqual(rotateCandidateIds({ ...initialProxyDraft(), mode: 'rotate', rotateAll: true }, pool), ['p1', 'p4'])
  assert.deepEqual(
    rotateCandidateIds({ ...initialProxyDraft(), mode: 'rotate', rotateAll: false, rotateIds: ['p4', 'p4', 'p2'] }, pool),
    ['p4', 'p2'],
  )
  assert.equal(ROTATE_TEST_LIMIT, 8)
  assert.deepEqual(testRequestForDraft({ ...initialProxyDraft(), mode: 'system' }), { kind: 'payload', proxy: null })
  assert.deepEqual(testRequestForDraft({ ...initialProxyDraft(), mode: 'pool', proxyId: 'p1' }), {
    kind: 'pool',
    id: 'p1',
  })
  assert.deepEqual(testRequestForDraft({ ...initialProxyDraft(), mode: 'rotate', rotateAll: false, rotateIds: ['p1', 'p4'] }), {
    kind: 'rotate',
    ids: ['p1', 'p4'],
  })
  assert.deepEqual(testRequestForDraft({ ...initialProxyDraft(), mode: 'pool' }), {
    kind: 'error',
    error: 'proxy_pool_required',
  })
})

test('accounts_proxy_rotate_scope_and_test_result', () => {
  assert.equal(isOpencodeZenProvider({ clientEmulation: 'opencode', baseUrl: 'https://opencode.ai/zen/v1' }), true)
  assert.equal(isOpencodeZenProvider({ clientEmulation: 'opencode', baseUrl: 'https://opencode.ai/zen/go/v1' }), false)
  assert.equal(isOpencodeZenProvider({ clientEmulation: 'x', baseUrl: 'https://opencode.ai/zen/v1' }), false)
  assert.equal(isOpencodeZenProvider(null), false)
  assert.equal(supportsProxyRotate({ clientEmulation: 'opencode', baseUrl: 'https://opencode.ai/zen/v1' }, undefined, 'system'), true)
  assert.equal(supportsProxyRotate(null, undefined, 'rotate'), true)
  assert.equal(supportsProxyRotate({ clientEmulation: 'x' }, undefined, 'system'), false)

  assert.equal(proxyTestSucceeded({ success: true, status: 204 }), true)
  assert.equal(proxyTestSucceeded({ success: true }), true)
  assert.equal(proxyTestSucceeded({ success: true, status: 500 }), false)
  assert.equal(proxyTestSucceeded({ success: false }), false)
  assert.equal(proxyTestSucceeded(null), false)
  assert.equal(proxyTestFailureText({ error: 'timeout' }), 'timeout')
  assert.equal(proxyTestFailureText({ status: 502 }), 'HTTP 502')
  assert.equal(proxyTestFailureText({}), '')

  assert.equal(poolItemLabel({ id: 'p1', name: '节点 A', protocol: 'http', host: 'h', port: 1 }), '节点 A')
  assert.equal(poolItemLabel({ id: 'p1', name: '', protocol: 'socks5', host: 'h', port: 1080 }), 'socks5://h:1080')
  assert.match(clashOptionLabel({ uid: 'u', name: '台湾', port: 7891, profileActive: false, enabled: false }), /其他订阅.*已禁用/)
})
