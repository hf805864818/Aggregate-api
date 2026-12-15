// 手机端「脚本任务编写」纯逻辑单测（G-08 / S-71 / S-73）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  buildTaskPluginImportBody,
  buildTaskStoreInstallBody,
  createEmptyScriptDraft,
  draftFromPlugin,
  draftToPlugin,
  filterTaskPlugins,
  filterTaskStoreItems,
  newLocalPluginId,
  normalizeDomain,
  parseDomainsText,
  parseScriptDraftText,
  scriptDraftSummary,
  serializeScriptDraft,
  taskStoreItemState,
  templateScriptDraft,
  validateScriptDraft,
} = await import('../src/core/task-script-draft.ts')

test('template_drafts_validate_and_serialize_roundtrip', () => {
  for (const template of ['login', 'watch']) {
    const draft = templateScriptDraft(template, `demo-${template}`)
    const checked = validateScriptDraft(draft)
    assert.equal(checked.valid, true, JSON.stringify(checked.errors))
    assert.ok(checked.domains.includes('httpbin.org'))
    const text = serializeScriptDraft(draft)
    assert.ok(text.startsWith('/* @agent2api-task-plugin'))
    assert.ok(text.includes('"id": "demo-' + template + '"'))
    const parsed = parseScriptDraftText(text, createEmptyScriptDraft({ id: 'fallback', name: 'fallback' }))
    assert.equal(parsed.error, undefined)
    assert.equal(parsed.draft.id, `demo-${template}`)
    assert.equal(parsed.draft.fields.length, draft.fields.length)
    assert.equal(parsed.draft.actions.length, draft.actions.length)
    assert.equal(parsed.draft.scriptBody.trim(), draft.scriptBody.trim())
    const summary = scriptDraftSummary(parsed.draft)
    assert.equal(summary.fields, draft.fields.length)
    assert.equal(summary.domains, 1)
    assert.ok(summary.scriptBytes > 0)
  }
})

test('parse_reports_missing_header', () => {
  const fallback = createEmptyScriptDraft({ id: 'fallback', name: 'Fallback' })
  const parsed = parseScriptDraftText('export async function onSchedule() {}', fallback)
  assert.ok(parsed.error)
  assert.equal(parsed.draft.id, 'fallback')
})

test('draft_validation_rejects_bad_fields', () => {
  const base = createEmptyScriptDraft({ id: 'my-task', name: 'My Task' })
  assert.equal(validateScriptDraft(base).valid, true)

  assert.equal(validateScriptDraft({ ...base, id: 'Bad_ID' }).valid, false)
  assert.equal(validateScriptDraft({ ...base, name: '  ' }).valid, false)
  assert.equal(validateScriptDraft({ ...base, defaultCron: '0 9 * *' }).valid, false)
  assert.equal(validateScriptDraft({ ...base, defaultCron: 'not a cron' }).valid, false)
  assert.equal(validateScriptDraft({ ...base, defaultTimeout: 0 }).valid, false)
  assert.equal(validateScriptDraft({ ...base, defaultTimeout: 301 }).valid, false)
  assert.equal(validateScriptDraft({ ...base, defaultTimezone: 'bad timezone' }).valid, false)
  assert.equal(validateScriptDraft({ ...base, scriptBody: '  ' }).valid, false)
  assert.equal(validateScriptDraft({ ...base, scriptBody: 'x'.repeat(256 * 1024 + 1) }).valid, false)
  assert.equal(
    validateScriptDraft({ ...base, domainsText: 'https://example.com/path\nlocalhost' }).valid,
    false,
  )
  const dup = validateScriptDraft({
    ...base,
    fields: [
      { key: 'token', label: 'Token', type: 'password' },
      { key: 'token', label: 'Again', type: 'text' },
    ],
  })
  assert.equal(dup.valid, false)
  assert.ok(dup.errors.some(error => error.field === 'fields' && error.reason === 'duplicate'))
  const selectMissing = validateScriptDraft({
    ...base,
    fields: [{ key: 'mode', label: 'Mode', type: 'select', options: [] }],
  })
  assert.ok(selectMissing.errors.some(error => error.field === 'fields' && error.reason === 'options'))
  const reserved = validateScriptDraft({
    ...base,
    fields: [{ key: '__proto__', label: 'Bad', type: 'text' }],
  })
  assert.ok(reserved.errors.some(error => error.field === 'fields' && error.reason === 'key'))
  const badAction = validateScriptDraft({
    ...base,
    actions: [
      { id: 'run', label: '', variant: 'default', placement: 'footer' },
      { id: 'run', label: 'Run', variant: 'outline', placement: 'footer' },
    ],
  })
  assert.ok(badAction.errors.some(error => error.field === 'actions' && error.reason === 'label'))
  assert.ok(badAction.errors.some(error => error.field === 'actions' && error.reason === 'duplicate'))
})

test('domain_normalization_matches_server_rules', () => {
  assert.deepEqual(normalizeDomain('HTTPS://API.Example.com:443/v1'), { ok: true, domain: 'api.example.com' })
  assert.deepEqual(normalizeDomain('*.example.com'), { ok: true, domain: '*.example.com' })
  assert.deepEqual(normalizeDomain('*'), { ok: true, domain: '*' })
  assert.equal(normalizeDomain('localhost').ok, false)
  assert.equal(normalizeDomain('printer.local').ok, false)
  assert.equal(normalizeDomain('http://example.com/a').ok, true)
  const parsed = parseDomainsText('example.com, https://example.com/path\nexample.org')
  assert.deepEqual(parsed.domains, ['example.com', 'example.org'])
  assert.deepEqual(parsed.invalid, [])
})

test('draft_to_plugin_payload_shape_and_import_bodies', () => {
  const draft = templateScriptDraft('login', 'my-login-task')
  const plugin = draftToPlugin(draft)
  assert.equal(plugin.id, 'my-login-task')
  assert.equal(plugin.source, 'local')
  assert.equal(plugin.signed, false)
  assert.equal(plugin.enabled, true)
  assert.equal(plugin.notifyAllowed, true)
  assert.equal(plugin.captchaAllowed, true)
  assert.equal(plugin.defaultTimeout, 30)
  assert.deepEqual(plugin.domains, ['httpbin.org'])
  const roundtrip = draftFromPlugin(plugin)
  assert.equal(roundtrip.name, draft.name)
  assert.equal(roundtrip.fields.length, draft.fields.length)
  assert.deepEqual(buildTaskStoreInstallBody(' official-task '), { id: 'official-task' })
  assert.deepEqual(buildTaskPluginImportBody('raw'), { rawScript: 'raw' })
  assert.equal(newLocalPluginId('my-task', 123456), 'my-task-2n9c')
  assert.ok(/^my-task-[a-z0-9]+$/.test(newLocalPluginId()))
})

test('store_item_states_and_filters', () => {
  const store = [
    { id: 'a', name: 'Alpha Task', description: 'check-in helper', installed: false, updatable: false },
    { id: 'b', name: 'Beta Task', description: 'watch page', installed: true, updatable: false },
    { id: 'c', name: 'Gamma Task', description: 'alpha watcher', installed: true, updatable: true },
  ]
  assert.equal(taskStoreItemState(store[0]), 'installable')
  assert.equal(taskStoreItemState(store[1]), 'installed')
  assert.equal(taskStoreItemState(store[2]), 'updatable')
  assert.deepEqual(filterTaskStoreItems(store, 'alpha').map(item => item.id), ['a', 'c'])
  assert.deepEqual(filterTaskStoreItems(store, '').map(item => item.id), ['a', 'b', 'c'])
  const plugins = [
    { id: 'p1', name: 'Plugin One', description: 'first' },
    { id: 'p2', name: 'Plugin Two', description: 'second' },
  ]
  assert.deepEqual(filterTaskPlugins(plugins, 'two').map(item => item.id), ['p2'])
  assert.equal(filterTaskPlugins(plugins, 'none').length, 0)
})
