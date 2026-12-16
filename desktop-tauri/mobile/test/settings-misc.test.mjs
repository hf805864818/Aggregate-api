// 手机端设置杂项纯逻辑单测（G-21 / S-10 / S-11 / S-13 / S-14 / N-14 / N-15）。
//
// 跑法：npm --prefix desktop-tauri/mobile run test:unit
// 或：node --test desktop-tauri/mobile/test/settings-misc.test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  ACCOUNT_GROUP_TOTAL_FILTERED_KEY,
  ACCOUNT_NAMES_HIDDEN_KEY,
  DEFAULT_BRANDING_NAME,
  FEEDBACK_URLS,
  MAX_BRANDING_LOGO_BYTES,
  OFFICIAL_WEBSITE_URL,
  QQ_GROUP_NUMBERS,
  SOURCE_REPO_URL,
  brandingLogoFileError,
  brandingNameError,
  buildBrandingPatch,
  buildLogsDeleteQuery,
  buildLogsQuery,
  buildTurnstilePatch,
  countJsonlEntries,
  displayAccountName,
  estimateDataUrlBytes,
  isValidCaptchaHostname,
  logsExportFilename,
  logsFilterActive,
  maskAccountName,
  normalizeCaptchaSettings,
  normalizeLogStats,
  normalizePanelAccount,
  normalizeProviderDocs,
  parseBrandingResponse,
  parseCaptchaHostnames,
  providerCapabilityColumnKeys,
  providerCapabilitySymbol,
  providerCapabilityTone,
  providerPackTitle,
  providerRowNotes,
  readAccountListPrefs,
  selectGroupTotalAccounts,
  setAccountListPref,
  summarizeGroupBalance,
  turnstileConfigured,
  validateTurnstileInput,
} = await import('../src/core/settings-misc.ts')

test('captcha: normalize defaults and hostname helpers', () => {
  const empty = normalizeCaptchaSettings(null)
  assert.equal(empty.captchaProvider, 'altcha')
  assert.equal(empty.captchaDesktop, false)
  assert.equal(empty.captchaWeb, false)
  assert.equal(empty.localPanel, false)
  assert.deepEqual(empty.turnstileHostnames, [])
  assert.equal(empty.error, null)

  const raw = normalizeCaptchaSettings({
    captchaDesktop: true,
    captchaWeb: 1,
    localPanel: true,
    captchaProvider: 'turnstile',
    turnstileSiteKey: 'site-key',
    turnstileSecretSet: true,
    turnstileHostnames: [' Panel.Example.com ', '', 3, 'example.com'],
    error: '  bad config  ',
  })
  assert.equal(raw.captchaDesktop, true)
  assert.equal(raw.captchaWeb, false)
  assert.equal(raw.localPanel, true)
  assert.equal(raw.captchaProvider, 'turnstile')
  assert.deepEqual(raw.turnstileHostnames, ['Panel.Example.com', 'example.com'])
  assert.equal(raw.error, 'bad config')

  assert.deepEqual(parseCaptchaHostnames('panel.example.com\nPanel.Example.com, api.example.com，x.test'), [
    'panel.example.com',
    'api.example.com',
    'x.test',
  ])
  assert.equal(parseCaptchaHostnames(Array.from({ length: 40 }, (_, i) => `h${i}.test`).join('\n')).length, 32)
  assert.equal(isValidCaptchaHostname('panel.example.com'), true)
  assert.equal(isValidCaptchaHostname('localhost'), true)
  assert.equal(isValidCaptchaHostname('https://panel.example.com'), false)
  assert.equal(isValidCaptchaHostname('panel.example.com:3065'), false)
  assert.equal(isValidCaptchaHostname('-bad.example.com'), false)
  assert.equal(isValidCaptchaHostname('*.example.com'), false)
  assert.equal(isValidCaptchaHostname(''), false)
})

test('captcha: turnstile validation and patch', () => {
  const base = { siteKey: 'site', secretKey: '', secretSet: false, hostnames: ['panel.example.com'] }
  assert.equal(validateTurnstileInput({ ...base, siteKey: '  ' }), 'site_key_required')
  assert.equal(validateTurnstileInput({ ...base, hostnames: [] }), 'hostnames_required')
  assert.equal(validateTurnstileInput({ ...base, hostnames: ['https://x'] }), 'hostname_invalid')
  assert.equal(validateTurnstileInput(base), 'secret_required')
  assert.equal(validateTurnstileInput({ ...base, secretSet: true }), null)
  assert.equal(validateTurnstileInput({ ...base, secretKey: 'secret' }), null)

  assert.deepEqual(
    buildTurnstilePatch({ siteKey: ' site ', secretKey: '', secretSet: true, hostnames: ['a.test'] }),
    { captchaProvider: 'turnstile', turnstileSiteKey: 'site', turnstileHostnames: ['a.test'] },
  )
  assert.deepEqual(
    buildTurnstilePatch({ siteKey: 'site', secretKey: 'sec', secretSet: true, hostnames: ['a.test'] }),
    {
      captchaProvider: 'turnstile',
      turnstileSiteKey: 'site',
      turnstileHostnames: ['a.test'],
      turnstileSecretKey: 'sec',
    },
  )
  assert.equal(
    turnstileConfigured({ turnstileSiteKey: 'site', turnstileSecretSet: true, turnstileHostnames: ['a.test'] }),
    true,
  )
  assert.equal(
    turnstileConfigured({ turnstileSiteKey: '', turnstileSecretSet: true, turnstileHostnames: ['a.test'] }),
    false,
  )
  assert.equal(
    turnstileConfigured({ turnstileSiteKey: 'site', turnstileSecretSet: false, turnstileHostnames: ['a.test'] }),
    false,
  )
})

test('branding: name/logo validation and patch/response parsing', () => {
  assert.equal(brandingNameError('My Gateway'), null)
  assert.equal(brandingNameError('a'.repeat(64)), null)
  assert.equal(brandingNameError('a'.repeat(65)), 'too_long')
  assert.equal(brandingNameError('名'.repeat(64)), null)
  assert.equal(brandingNameError('名'.repeat(65)), 'too_long')
  assert.equal(brandingNameError('line\nbreak'), 'control_chars')

  assert.equal(brandingLogoFileError({ type: 'image/png', size: 100 }), null)
  assert.equal(brandingLogoFileError({ type: 'image/webp', size: MAX_BRANDING_LOGO_BYTES }), null)
  assert.equal(brandingLogoFileError({ type: 'image/gif', size: 100 }), 'type')
  assert.equal(brandingLogoFileError({ type: 'image/png', size: 0 }), 'empty')
  assert.equal(
    brandingLogoFileError({ type: 'image/png', size: MAX_BRANDING_LOGO_BYTES + 1 }),
    'too_large',
  )

  assert.deepEqual(buildBrandingPatch('  My GW  ', undefined), { displayName: 'My GW' })
  assert.deepEqual(buildBrandingPatch('', null), { displayName: '', logo: null })
  assert.deepEqual(buildBrandingPatch('Agent2API', 'data:image/png;base64,AAAA'), {
    displayName: 'Agent2API',
    logo: 'data:image/png;base64,AAAA',
  })

  const hash = 'a'.repeat(64)
  const parsed = parseBrandingResponse({
    displayName: ' Brand ',
    logoUrl: `/api/panel/branding/logo?v=${hash}`,
  })
  assert.equal(parsed.displayName, 'Brand')
  assert.equal(parsed.logoUrl, `/api/panel/branding/logo?v=${hash}`)
  assert.deepEqual(parseBrandingResponse({ displayName: '', logoUrl: 'https://evil/x.png' }), {
    displayName: DEFAULT_BRANDING_NAME,
    logoUrl: null,
  })
  assert.equal(parseBrandingResponse({ displayName: 'x', logoUrl: `/api/panel/branding/logo?v=${'z'.repeat(64)}` }).logoUrl, null)
  assert.equal(estimateDataUrlBytes('data:image/png;base64,AAAA'), 3)
  assert.equal(estimateDataUrlBytes('data:image/png;base64,AA=='), 1)
  assert.equal(estimateDataUrlBytes('broken'), 0)
})

test('panel account normalization', () => {
  assert.deepEqual(normalizePanelAccount(null), { registered: false, username: '', loginEnabled: false })
  assert.deepEqual(normalizePanelAccount({ registered: true, username: ' admin ', loginEnabled: true }), {
    registered: true,
    username: 'admin',
    loginEnabled: true,
  })
})

test('account list prefs: storage round-trip, masking, group total scope', () => {
  const map = new Map()
  const storage = {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, value),
  }
  assert.deepEqual(readAccountListPrefs(storage), { namesHidden: false, groupTotalFiltered: false })
  setAccountListPref('namesHidden', true, storage)
  assert.equal(map.get(ACCOUNT_NAMES_HIDDEN_KEY), '1')
  assert.deepEqual(readAccountListPrefs(storage), { namesHidden: true, groupTotalFiltered: false })
  setAccountListPref('groupTotalFiltered', true, storage)
  assert.equal(map.get(ACCOUNT_GROUP_TOTAL_FILTERED_KEY), '1')
  assert.deepEqual(readAccountListPrefs(storage), { namesHidden: true, groupTotalFiltered: true })
  setAccountListPref('namesHidden', false, storage)
  assert.equal(map.get(ACCOUNT_NAMES_HIDDEN_KEY), '0')
  assert.deepEqual(readAccountListPrefs(storage), { namesHidden: false, groupTotalFiltered: true })
  assert.deepEqual(readAccountListPrefs(null), { namesHidden: false, groupTotalFiltered: false })

  assert.equal(maskAccountName('a'), '****')
  assert.equal(maskAccountName('alice'), '*****')
  assert.equal(maskAccountName('averyveryverylongname'), '************')
  assert.equal(maskAccountName(''), '')
  assert.equal(displayAccountName('Alice', true), '*****')
  assert.equal(displayAccountName('Alice', false), 'Alice')

  const visible = [{ id: 'a' }]
  const all = [{ id: 'a' }, { id: 'b' }]
  assert.deepEqual(selectGroupTotalAccounts(visible, all, true), visible)
  assert.deepEqual(selectGroupTotalAccounts(visible, all, false), all)
})

test('group balance summary: additive, mixed units, unlimited, pending/failed', () => {
  const members = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }]
  const usageMap = {
    a: { usage: { totalLeft: 100, unit: '积分' } },
    b: { usage: { totalLeft: '50.5', unit: '积分' } },
    c: { error: 'boom' },
    d: { usage: { unlimited: true } },
  }
  const summary = summarizeGroupBalance(members, usageMap)
  assert.equal(summary.total, 5)
  assert.equal(summary.counted, 2)
  assert.equal(summary.sum, 150.5)
  assert.equal(summary.unit, '积分')
  assert.equal(summary.failed, 1)
  assert.equal(summary.unlimited, 1)
  assert.equal(summary.pending, 1)
  assert.equal(summary.uncountable, 0)

  const mixed = summarizeGroupBalance(
    [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    {
      a: { usage: { totalLeft: 10, unit: '积分' } },
      b: { usage: { remaining: 5, unit: '元' } },
      c: { usage: { windows: [{ remaining: 50, remainingPercent: 0.5, unit: '%' }] } },
    },
  )
  assert.equal(mixed.counted, 1)
  assert.equal(mixed.sum, 10)
  assert.equal(mixed.uncountable, 2)
  const none = summarizeGroupBalance([{ id: 'x' }], {})
  assert.equal(none.sum, null)
  assert.equal(none.pending, 1)
})

test('logs: filter query, delete guardrail, export filename and stats', () => {
  assert.equal(buildLogsQuery({ level: 'all', keyword: '  ', limit: 60 }), 'limit=60')
  assert.equal(buildLogsQuery({ level: 'error', keyword: ' timeout ', limit: 60 }), 'limit=60&level=error&keyword=timeout')
  assert.equal(buildLogsQuery({ level: 'warn' }), 'level=warn')
  assert.equal(logsFilterActive('all', '  '), false)
  assert.equal(logsFilterActive('warn', ''), true)
  assert.equal(logsFilterActive('all', 'abc'), true)

  assert.equal(buildLogsDeleteQuery({ level: 'all', keyword: '' }), 'all=1')
  assert.equal(buildLogsDeleteQuery({ level: 'warn', keyword: '' }), 'level=warn')
  assert.equal(buildLogsDeleteQuery({ level: 'all', keyword: 'x' }), 'keyword=x')
  assert.equal(buildLogsDeleteQuery({ level: 'error', keyword: 'boom' }), 'level=error&keyword=boom')

  assert.equal(countJsonlEntries(''), 0)
  assert.equal(countJsonlEntries('{"a":1}\n\n{"b":2}\r\n'), 2)
  assert.equal(
    logsExportFilename(new Date(Date.UTC(2026, 11, 16, 7, 3, 9, 42))),
    'agent2api-logs-2026-12-16T07-03-09-042Z.jsonl',
  )
  assert.deepEqual(
    normalizeLogStats({ total: 21, byLevel: { info: 12, warn: 5, error: 3, debug: 1 } }),
    { total: 21, info: 12, warn: 5, error: 3, debug: 1 },
  )
  assert.deepEqual(normalizeLogStats(null), { total: 0, info: 0, warn: 0, error: 0, debug: 0 })
  assert.deepEqual(normalizeLogStats({ total: '9', byLevel: { error: '2' } }), {
    total: 9,
    info: 0,
    warn: 0,
    error: 2,
    debug: 0,
  })
})

test('provider docs normalization and presentation helpers', () => {
  const pack = {
    id: 'builtin-subscriptions',
    name: 'Builtin',
    version: '1.2.3',
    description: { 'zh-CN': '中文', en: 'English' },
    providers: [
      {
        id: 'p1',
        label: 'Provider One',
        enabled: true,
        loaded: false,
        capabilities: {
          chat: { status: 'supported', note: { en: 'works' } },
          refresh: { status: 'implemented_unverified', note: null },
          model_refresh: { status: 'unsupported' },
          usage: { status: 'not_applicable' },
          checkin: { status: 'undeclared' },
          claims: { status: 'supported', note: { en: 'works' } },
        },
        notes: [{ en: 'row note' }, { en: 'works' }],
      },
    ],
  }
  const view = normalizeProviderDocs({ providerDocs: [pack], revision: 'rev1' })
  assert.equal(view.revision, 'rev1')
  assert.equal(view.packs.length, 1)
  assert.equal(normalizeProviderDocs({ unchanged: true, revision: 'r' }).unchanged, true)

  assert.equal(providerPackTitle(view.packs[0]), '本体订阅')
  assert.equal(providerPackTitle({ ...view.packs[0], id: 'other', name: 'Other Pack' }), 'Other Pack')
  assert.deepEqual(providerCapabilityColumnKeys(), ['chat', 'refresh', 'model_refresh', 'usage', 'checkin', 'claims'])
  assert.equal(providerCapabilitySymbol('supported'), '✓')
  assert.equal(providerCapabilitySymbol('implemented_unverified'), '待实测')
  assert.equal(providerCapabilitySymbol('unsupported'), '✗')
  assert.equal(providerCapabilitySymbol('not_applicable'), '—')
  assert.equal(providerCapabilitySymbol('undeclared'), '?')
  assert.equal(providerCapabilityTone('supported'), 'success')
  assert.equal(providerCapabilityTone('implemented_unverified'), 'warning')
  assert.equal(providerCapabilityTone('unsupported'), 'danger')
  assert.equal(providerCapabilityTone('undeclared'), 'neutral')

  const labels = {
    chat: 'LLM 请求',
    refresh: 'Token 自动续期',
    model_refresh: '在线模型列表',
    usage: '余额查询',
    checkin: '签到',
    claims: '领取类',
  }
  assert.deepEqual(providerRowNotes(view.packs[0].providers[0], 'en', labels), [
    'row note',
    'works',
    'LLM 请求：works',
    '领取类：works',
  ])
})

test('about links constants', () => {
  assert.equal(OFFICIAL_WEBSITE_URL, 'https://agent2api.dev')
  assert.equal(SOURCE_REPO_URL, 'https://github.com/aimod-cc/Agent2API')
  assert.equal(QQ_GROUP_NUMBERS.length, 3)
  assert.ok(FEEDBACK_URLS.bug.includes('template=bug_report.yml'))
  assert.ok(FEEDBACK_URLS.feature.includes('template=feature_request.yml'))
  assert.ok(FEEDBACK_URLS.provider.includes('template=provider_request.yml'))
})
