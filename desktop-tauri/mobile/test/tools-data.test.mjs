// 手机端「MCP & Skills」纯逻辑单测（G-03 / S-25..S-36 服务器侧）。
//
// 跑法：npm --prefix desktop-tauri/mobile run test:unit
// 或：node --test desktop-tauri/mobile/test/tools-data.test.mjs
//
// 被测模块 `src/core/tools-data.ts` 只依赖 `core/i18n.ts`（window 不存在时回退中文键），
// 不拉 React / 网络 / client；解析、校验、表单转换与安装判定都在这里覆盖。

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  CAPABILITY_DESCRIPTIONS,
  PROTOCOL_LABELS,
  countInstalledTargets,
  emptyImageTarget,
  emptyMcpForm,
  filterServices,
  formatBytes,
  imageConfigSaveBlocked,
  imageJobDownloadName,
  imageJobImages,
  installNoApiKeyNeeded,
  installedTargetKeys,
  isStandaloneSkill,
  mcpFormFromDetail,
  parseMcpJsonSnippet,
  providerKeyDrafts,
  providerKeysPayload,
  providerReady,
  sanitizeServerName,
  serviceDisplayDesc,
  serviceDisplayName,
  skillReplacePackage,
  skillUploadPayload,
  splitArgsLines,
  summarizeOutcomes,
  testFailureText,
  toKvInputs,
  toggleListValue,
  validateCustomMcpForm,
  validateMaxResults,
  validateMcpUrl,
  validateProviderSelection,
  validateServerName,
  validateSkillFile,
  visibleServices,
} = await import('../src/core/tools-data.ts')

test('parseMcpJsonSnippet：Claude/Cursor mcpServers stdio 配置', () => {
  const { items, error } = parseMcpJsonSnippet(
    JSON.stringify({
      mcpServers: {
        context7: {
          command: 'npx',
          args: ['-y', '@upstash/context7-mcp'],
          cwd: '/srv/app',
          env: { API_KEY: 'secret', PORT: 3000, FLAG: true, BAD: { x: 1 } },
          timeoutMs: 25000,
        },
      },
    }),
  )
  assert.equal(error, undefined)
  assert.equal(items.length, 1)
  const item = items[0]
  assert.equal(item.server_name, 'context7')
  assert.equal(item.payload.transport, 'stdio')
  assert.equal(item.payload.command, 'npx')
  assert.deepEqual(item.payload.args, ['-y', '@upstash/context7-mcp'])
  assert.equal(item.payload.cwd, '/srv/app')
  assert.deepEqual(item.payload.env, [
    { key: 'API_KEY', value: 'secret' },
    { key: 'PORT', value: '3000' },
    { key: 'FLAG', value: 'true' },
  ])
  assert.equal(item.payload.timeout_seconds, 25)
  assert.equal(item.payload.enabled, true)
  assert.equal(item.payload.url, '')
  assert.deepEqual(item.payload.headers, [])
})

test('parseMcpJsonSnippet：远程 HTTP / SSE 与多别名外壳', () => {
  const http = parseMcpJsonSnippet(
    JSON.stringify({
      mcpServers: {
        remote: {
          type: 'streamable-http',
          url: 'https://mcp.example.com/mcp',
          headers: { Authorization: 'Bearer abc', 'X-Num': 1 },
        },
        sse: { type: 'sse', httpUrl: 'https://sse.example.com/sse' },
        serverUrlOne: { serverUrl: 'https://x.example.com/mcp' },
      },
    }),
  )
  assert.equal(http.items.length, 3)
  const remote = http.items.find(item => item.server_name === 'remote')
  assert.equal(remote.payload.transport, 'http')
  assert.equal(remote.payload.url, 'https://mcp.example.com/mcp')
  assert.deepEqual(remote.payload.headers, [
    { key: 'Authorization', value: 'Bearer abc' },
    { key: 'X-Num', value: '1' },
  ])
  assert.equal(remote.payload.command, '')
  assert.equal(http.items.find(item => item.server_name === 'sse').payload.transport, 'sse')
  assert.equal(http.items.find(item => item.server_name === 'serverUrlOne').payload.transport, 'http')

  for (const key of ['mcp', 'servers', 'mcp_servers']) {
    const wrapped = parseMcpJsonSnippet(JSON.stringify({ [key]: { one: { command: 'node', args: ['server.js'] } } }))
    assert.equal(wrapped.items.length, 1, key)
    assert.equal(wrapped.items[0].server_name, 'one')
  }
})

test('parseMcpJsonSnippet：单条裸配置 / 命令行数组 / 直接键名映射 / 无外层大括号', () => {
  const single = parseMcpJsonSnippet(
    JSON.stringify({ serverName: 'demo-mcp', command: ['uvx', 'demo-mcp@latest'], environment: { TOKEN: 't' }, disabled: true }),
  )
  assert.equal(single.items.length, 1)
  assert.equal(single.items[0].server_name, 'demo-mcp')
  assert.equal(single.items[0].payload.command, 'uvx')
  assert.deepEqual(single.items[0].payload.args, ['demo-mcp@latest'])
  assert.equal(single.items[0].payload.enabled, false)
  assert.deepEqual(single.items[0].payload.env, [{ key: 'TOKEN', value: 't' }])

  const bare = parseMcpJsonSnippet('{"url":"https://m.example.com/mcp","tool_timeout_sec":900}')
  assert.equal(bare.items.length, 1)
  assert.equal(bare.items[0].payload.transport, 'http')
  assert.equal(bare.items[0].payload.timeout_seconds, 60, '越界超时回落 60')

  const direct = parseMcpJsonSnippet('"context7": { "command": "npx", "args": ["-y", "ctx"] }')
  assert.equal(direct.items.length, 1)
  assert.equal(direct.items[0].server_name, 'context7')
})

test('parseMcpJsonSnippet：名称清洗、重名去重与错误分支', () => {
  const dirty = parseMcpJsonSnippet(
    JSON.stringify({
      mcpServers: {
        'my server!@#': { command: 'npx' },
        'My_Server_2': { command: 'npx' },
      },
    }),
  )
  assert.equal(dirty.items[0].server_name, 'my-server')
  assert.equal(dirty.items[1].server_name, 'My_Server_2')

  const dup = parseMcpJsonSnippet(
    JSON.stringify({
      mcpServers: {
        same: { command: 'npx' },
        SAME: { command: 'npx' },
      },
    }),
  )
  assert.equal(dup.items.length, 2)
  assert.equal(dup.items[1].server_name, 'SAME-3')

  assert.equal(parseMcpJsonSnippet('').error, '请先粘贴 JSON 配置')
  assert.equal(parseMcpJsonSnippet('{bad').error, 'JSON 格式无法解析，请检查引号、逗号和括号是否完整')
  assert.equal(parseMcpJsonSnippet('[1,2]').error, '请粘贴 JSON 对象格式的配置')
  assert.equal(parseMcpJsonSnippet('{"mcpServers":{"x":{"foo":"bar"}}}').error, '未在配置里找到有效的 MCP 服务（需要 command 或 url）')
  assert.equal(parseMcpJsonSnippet('{"foo":{"bar":1}}').error, '未识别到有效的 MCP 配置，请确认包含 command 或 url 字段')
  assert.equal(sanitizeServerName('  a b/c  '), 'a-b-c')
})

test('validateCustomMcpForm：表单校验、掩码保持与载荷形状', () => {
  assert.equal(validateServerName(''), '服务标识长度需为 1～64 个字符')
  assert.equal(validateServerName('bad name'), '服务标识只能包含英文字母、数字、连字符（-）和下划线（_）')
  assert.match(validateServerName('web-search'), /与内置服务冲突/)
  assert.equal(validateServerName('My_MCP-1'), '')
  assert.equal(validateMcpUrl('ftp://x'), '远程 MCP 必须填写有效的 HTTP(S) 地址')
  assert.equal(validateMcpUrl('https://user:pass@x.com/mcp'), 'MCP 地址不能包含用户名或密码')
  assert.equal(validateMcpUrl('https://m.example.com/mcp'), '')

  const base = emptyMcpForm()
  assert.equal(validateCustomMcpForm({ ...base, serverName: 'demo', command: '' }, { editing: false }).error, '请填写启动命令')
  assert.equal(validateCustomMcpForm({ ...base, serverName: 'bad name', command: 'npx' }, { editing: false }).ok, false)

  const editing = validateCustomMcpForm(
    {
      ...base,
      serverName: 'ignored on edit',
      displayName: '',
      description: ' desc ',
      transport: 'stdio',
      command: ' npx ',
      argsText: ' -y\r\n@upstash/context7-mcp\n\n',
      cwd: ' /srv ',
      envRows: [
        { id: 1, key: 'TOKEN', value: '', maskedValue: 'abc***' },
        { id: 2, key: 'NEW', value: 'v2' },
        { id: 3, key: '  ', value: 'skip' },
      ],
      timeoutText: '0',
    },
    { editing: true },
  )
  assert.equal(editing.ok, true)
  assert.equal('server_name' in editing.payload, false, '编辑时不提交 server_name')
  assert.equal(editing.payload.name, 'ignored on edit')
  assert.equal(editing.payload.command, 'npx')
  assert.deepEqual(editing.payload.args, ['-y', '@upstash/context7-mcp'])
  assert.equal(editing.payload.cwd, '/srv')
  assert.equal(editing.payload.timeout_seconds, 0)
  assert.deepEqual(editing.payload.env, [
    { key: 'TOKEN', keep: true },
    { key: 'NEW', value: 'v2' },
  ])

  const remote = validateCustomMcpForm(
    {
      ...base,
      serverName: 'remote-one',
      displayName: 'Remote',
      transport: 'sse',
      url: 'https://mcp.example.com/sse',
      headers: [{ id: 1, key: 'Authorization', value: 'Bearer x' }],
      timeoutText: '60',
    },
    { editing: false },
  )
  assert.equal(remote.ok, true)
  assert.equal(remote.payload.transport, 'sse')
  assert.equal(remote.payload.url, 'https://mcp.example.com/sse')
  assert.equal(remote.payload.name, 'Remote')
  assert.deepEqual(remote.payload.headers, [{ key: 'Authorization', value: 'Bearer x' }])

  assert.equal(validateCustomMcpForm({ ...base, serverName: 'x', command: 'npx', timeoutText: '601' }, { editing: false }).ok, false)
  assert.equal(validateCustomMcpForm({ ...base, serverName: 'x', transport: 'http', url: 'not-a-url' }, { editing: false }).ok, false)
  assert.equal(splitArgsLines(' a \n b ').length, 2)
})

test('mcpFormFromDetail 与 toKvInputs 往返', () => {
  const form = mcpFormFromDetail({
    id: 'custom-mcp:demo',
    server_name: 'demo',
    name: 'Demo',
    description: 'd',
    transport: 'http',
    url: 'https://m.example.com/mcp',
    headers: [{ key: 'Authorization', masked_value: 'Bearer ***' }],
    command: '',
    args: [],
    env: [],
    cwd: '',
    timeout_seconds: 90,
    enabled: true,
    created_at: 1,
    updated_at: 2,
  })
  assert.equal(form.timeoutText, '90')
  assert.equal(form.headers.length, 1)
  assert.equal(form.headers[0].maskedValue, 'Bearer ***')
  assert.deepEqual(toKvInputs(form.headers), [{ key: 'Authorization', keep: true }])
})

test('Skill 文件校验与载荷', () => {
  assert.equal(validateSkillFile('a.txt', 10).error, '仅支持上传 .zip 压缩包或 .md（SKILL.md）文件')
  assert.equal(validateSkillFile('a.zip', 11 * 1024 * 1024).error, 'Skill 压缩包不能超过 10 MB')
  assert.equal(validateSkillFile('SKILL.MD', 2 * 1024 * 1024).error, 'SKILL.md 文件不能超过 1 MB')
  assert.equal(validateSkillFile('pack.zip', 1024).format, 'zip')
  assert.equal(validateSkillFile('SKILL.md', 1024).format, 'markdown')

  const staged = { format: 'zip', filename: 'pack.zip', size: 3, content_base64: 'UEs=' }
  const payload = skillUploadPayload({ slug: ' my-skill ', name: '', description: ' hi ', version: '', staged })
  assert.deepEqual(payload, {
    slug: 'my-skill',
    name: 'my-skill',
    description: 'hi',
    version: '1.0.0',
    format: 'zip',
    filename: 'pack.zip',
    content_base64: 'UEs=',
    content_text: undefined,
  })
  assert.deepEqual(skillReplacePackage({ format: 'markdown', filename: 'SKILL.md', size: 2, content_text: '# x' }), {
    format: 'markdown',
    filename: 'SKILL.md',
    content_base64: undefined,
    content_text: '# x',
  })
})

test('上游提供商：密钥草稿、就绪判定、选择校验与测试结果文案', () => {
  const provider = {
    provider: 'tavily',
    display_name: 'Tavily',
    configured: true,
    enabled: true,
    key_hint: null,
    updated_at: 1,
    usable: true,
    fetch_usable: false,
    keys: [
      {
        id: 'k1',
        priority: 1,
        key_hint: 'tvly-***',
        updated_at: 1,
        search: { status: 'ready', scope: null, reset_at: null, message: null },
        fetch: { status: 'ready', scope: null, reset_at: null, message: null },
      },
    ],
  }
  const drafts = providerKeyDrafts(provider)
  assert.equal(drafts.length, 1)
  drafts[0].apiKey = ' new-key '
  assert.deepEqual(providerKeysPayload(drafts), [{ id: 'k1', api_key: 'new-key' }])
  assert.equal(providerReady(provider), true)
  assert.equal(providerReady(provider, 'fetch'), false)
  assert.equal(providerReady({ ...provider, enabled: false }), false)

  assert.equal(validateProviderSelection({ search_providers: [], fetch_provider: 'tavily' }, '200').error, '批量网页搜索至少选择一个提供商')
  assert.equal(validateProviderSelection({ search_providers: ['tavily'], fetch_provider: 'tavily' }, '19').error, '单次汇总总条数上限需在 20～1000 之间')
  assert.equal(validateProviderSelection({ search_providers: ['tavily'], fetch_provider: 'tavily' }, 'abc').ok, false)
  const okSelection = validateProviderSelection({ search_providers: ['tavily'], fetch_provider: 'tavily' }, '1000')
  assert.equal(okSelection.ok, true)
  assert.equal(okSelection.value.max_global_sources, 1000)
  assert.equal(okSelection.value.long_query_policy, 'truncate')

  assert.equal(validateMaxResults('', 50).value, null)
  assert.equal(validateMaxResults('50', 50).value, 50)
  assert.equal(validateMaxResults('0', 50).error, '单次最多返回条数需在 1～50 之间')
  assert.equal(validateMaxResults('51', 50).ok, false)

  assert.equal(testFailureText({ success: false, code: 'quota_exhausted', reset_at: null }), '额度已用完 · 上游未提供恢复时间')
  assert.equal(testFailureText({ success: false, code: 'rate_limited', error: 'x' }), '触发上游限流')
  assert.equal(testFailureText({ success: false, error: 'raw error' }), 'raw error')
  assert.equal(testFailureText({ success: false }), '连接测试失败')
  assert.deepEqual(toggleListValue(['a'], 'b'), ['a', 'b'])
  assert.deepEqual(toggleListValue(['a', 'b'], 'a'), ['b'])
})

test('服务列表过滤与展示辅助', () => {
  const rows = [
    { id: 'web-search', protocol: 'skill', key: 'web-search:skill', enabled: true, capability_count: 2, endpoint: '/skill/web-search', package_name: 'web-search', version: '1.0.0', timeout_seconds: 30 },
    { id: 'web-search', protocol: 'mcp', key: 'web-search:mcp', enabled: false, capability_count: 2, endpoint: '/mcp/web-search', package_name: 'web-search', version: '1.0.0', timeout_seconds: 30 },
    { id: 'web-search', protocol: 'api', key: 'web-search:api', enabled: true, capability_count: 2, endpoint: '/api/web-search', package_name: 'web-search', version: '1.0.0', timeout_seconds: 30 },
    { id: 'custom-mcp:x', protocol: 'mcp', key: 'custom-mcp:x:mcp', custom: true, name: 'X', enabled: true, capability_count: 0, endpoint: 'https://x/mcp', package_name: 'x', version: '', timeout_seconds: 60, transport: 'http' },
  ]
  const visible = visibleServices(rows)
  assert.equal(visible.length, 3)
  assert.equal(filterServices(visible, 'all').length, 3)
  assert.equal(filterServices(visible, 'skill').length, 1)
  assert.equal(filterServices(visible, 'mcp').length, 2)
  assert.equal(serviceDisplayName(rows[0]), '网络搜索')
  assert.equal(serviceDisplayName(rows[3]), 'X')
  assert.equal(serviceDisplayDesc(rows[3]), '')
  assert.equal(PROTOCOL_LABELS.api, 'API')
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1536), '2 KB')
  assert.equal(formatBytes(1024 * 1024 * 1.5), '1.5 MB')
  assert.ok(Array.isArray(CAPABILITY_DESCRIPTIONS['web-search']))
  assert.equal(countInstalledTargets([{ installed: true }, { installed: false }, { installed: true }]), 2)
  assert.deepEqual(installedTargetKeys([{ key: 'a', installed: true }, { key: 'b', installed: false }]), ['a'])
})

test('安装 / 卸载与图片生成纯逻辑', () => {
  const pluginBuilder = { id: 'plugin-builder', protocol: 'skill', key: 'plugin-builder:skill', enabled: true, capability_count: 0, endpoint: '', package_name: 'plugin-builder', version: '1', timeout_seconds: 30, standalone: true }
  const webSearch = { ...pluginBuilder, id: 'web-search', key: 'web-search:skill', standalone: false, requires_api_key: true, recommended_variant: 'python' }
  assert.equal(isStandaloneSkill(pluginBuilder), true)
  assert.equal(isStandaloneSkill(webSearch), false)
  assert.equal(installNoApiKeyNeeded(pluginBuilder, 'skill'), true)
  assert.equal(installNoApiKeyNeeded(webSearch, 'skill'), false)
  assert.equal(installNoApiKeyNeeded({ ...webSearch, custom: true }, 'mcp'), true)
  assert.equal(installNoApiKeyNeeded(webSearch, 'mcp'), false)

  const summary = summarizeOutcomes([
    { clientId: 'a', label: 'A', ok: true, path: '/a', error: null },
    { clientId: 'b', label: 'B', ok: false, path: '/b', error: 'denied' },
  ])
  assert.equal(summary.ok, 1)
  assert.equal(summary.failed.length, 1)
  assert.equal(summary.failed[0].error, 'denied')

  assert.deepEqual(emptyImageTarget(), { provider: '', model: '', account_id: '' })
  const base = { generation: { provider: 'p', model: 'm', account_id: '' }, editing: null, max_images: 1, max_concurrency: 2, retention_hours: 24, storage_mb: 512 }
  assert.equal(imageConfigSaveBlocked(null), true)
  assert.equal(imageConfigSaveBlocked({ ...base, generation: emptyImageTarget() }), true)
  assert.equal(imageConfigSaveBlocked(base), false)
  assert.equal(imageConfigSaveBlocked({ ...base, editing: emptyImageTarget() }), true)
  assert.equal(imageConfigSaveBlocked({ ...base, editing: { provider: 'p', model: 'e', account_id: '' } }), false)

  assert.equal(imageJobImages({}).length, 0)
  assert.equal(imageJobImages({ images: [{ id: 'a' }, null] }).length, 1)
  assert.equal(imageJobDownloadName({ id: 'abc', url: 'http://x/a.jpg' }), 'image-abc.jpg')
  assert.equal(imageJobDownloadName({ id: 'abc' }), 'image-abc.png')
})
