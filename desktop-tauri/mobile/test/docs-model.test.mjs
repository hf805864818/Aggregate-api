// G-05 文档只读页纯逻辑单测（Markdown 解析 / 检索 / 接口地址）。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  API_ENDPOINT_DEFS,
  PUBLIC_DOCS_SITE_ORIGIN,
  buildArticleMarkdown,
  findAdjacentDocEntry,
  flattenDocEntries,
  formatDocsSyncTime,
  parseBlocks,
  resolveApiEndpointUrl,
  resolveDocsImages,
  resolveGatewayOrigin,
  searchDocEntries,
  sectionDocEntries,
} from '../src/core/docs-model.ts'

const BUNDLE = {
  schemaVersion: 1,
  locale: 'zh-CN',
  revision: 'r1',
  updatedAt: '2026-12-01T00:00:00Z',
  sections: [
    {
      id: 'guide', title: '指南', description: '',
      groups: [
        { id: 'g1', title: '开始', pages: [
          { id: 'p1', title: '接口地址', description: '地址面板', path: '/v1', slot: 'addresses', markdown: '' },
          { id: 'p2', title: '鉴权', description: 'Key 说明', markdown: '使用 Authorization 头，参见 {{GATEWAY_ORIGIN}}/v1' },
        ] },
        { id: 'g2', title: '进阶', pages: [
          { id: 'p3', title: '路由组', description: 'route', markdown: 'routing groups' },
        ] },
      ],
    },
    {
      id: 'api', title: 'API', description: '',
      groups: [{ id: 'g3', title: 'Chat', pages: [
        { id: 'p4', title: 'Chat Completions', description: '', markdown: 'POST /v1/chat/completions' },
      ] }],
    },
  ],
}

test('docs_markdown_build', async t => {
  await t.test('网关根地址替换与图片地址改写', () => {
    assert.equal(resolveGatewayOrigin('a {{GATEWAY_ORIGIN}}/v1', 'http://h:3065///'), 'a http://h:3065/v1')
    assert.equal(resolveDocsImages('![x](/docs-images/a-light.webp)'), `![x](${PUBLIC_DOCS_SITE_ORIGIN}/docs-images/a-light.webp)`)
  })

  await t.test('buildArticleMarkdown 拼标题 / 描述 / 路径 / 正文', () => {
    const md = buildArticleMarkdown({
      id: 'p', title: '标题', description: '简介', path: '/v1', markdown: '正文 {{GATEWAY_ORIGIN}}',
    }, 'http://h:3065/')
    assert.equal(md, '# 标题\n\n> 简介\n\n`/v1`\n\n正文 http://h:3065\n')
  })

  await t.test('parseBlocks 识别标题 / 代码块 / 引用 / 列表 / 表格 / 图片 / 分隔线 / 段落', () => {
    const md = [
      '# H1', '', 'para line1', 'line2', '',
      '```bash', 'curl http://x', '```', '',
      '> note 1', '> note 2', '',
      '- a', '- b', '', '1. one', '2. two', '',
      '| A | B |', '| --- | --- |', '| 1 | 2 |', '',
      '![alt](/docs-images/a.png "t")', '', '---',
    ].join('\n')
    const blocks = parseBlocks(md)
    const kinds = blocks.map(b => b.kind)
    assert.deepEqual(kinds, ['heading', 'paragraph', 'code', 'quote', 'list', 'list', 'table', 'image', 'hr'])
    assert.equal(blocks[0].text, 'H1')
    assert.equal(blocks[1].text, 'para line1 line2')
    assert.deepEqual(blocks[2], { kind: 'code', lang: 'bash', code: 'curl http://x' })
    assert.deepEqual(blocks[3].lines, ['note 1', 'note 2'])
    assert.equal(blocks[4].ordered, false)
    assert.equal(blocks[5].ordered, true)
    assert.deepEqual(blocks[6].headers, ['A', 'B'])
    assert.deepEqual(blocks[6].rows, [['1', '2']])
    assert.equal(blocks[7].src, '/docs-images/a.png')
    assert.equal(blocks[7].title, 't')
  })

  await t.test('未闭合代码块吞到文末不崩', () => {
    const blocks = parseBlocks('```js\nconsole.log(1)')
    assert.deepEqual(blocks, [{ kind: 'code', lang: 'js', code: 'console.log(1)' }])
  })
})

test('docs_browse_and_search', async t => {
  const entries = flattenDocEntries(BUNDLE)
  await t.test('扁平分页条目保持章节 / 分组顺序', () => {
    assert.deepEqual(entries.map(e => e.page.id), ['p1', 'p2', 'p3', 'p4'])
    assert.deepEqual(sectionDocEntries(entries, 'guide').map(e => e.page.id), ['p1', 'p2', 'p3'])
  })

  await t.test('多关键词 AND 检索覆盖标题 / 描述 / 正文', () => {
    assert.deepEqual(searchDocEntries(entries, '鉴权 key').map(e => e.page.id), ['p2'])
    assert.deepEqual(searchDocEntries(entries, 'ROUTING').map(e => e.page.id), ['p3'])
    assert.deepEqual(searchDocEntries(entries, '不存在的词'), [])
    assert.deepEqual(searchDocEntries(entries, '   '), [])
  })

  await t.test('同章节上一章 / 下一章', () => {
    assert.deepEqual(
      Object.fromEntries(Object.entries(findAdjacentDocEntry(entries, 'guide', 'p2')).map(([k, v]) => [k, v.page.id])),
      { previous: 'p1', next: 'p3' },
    )
    assert.equal(findAdjacentDocEntry(entries, 'guide', 'p1').previous, undefined)
    assert.equal(findAdjacentDocEntry(entries, 'guide', 'p3').next, undefined)
    assert.deepEqual(findAdjacentDocEntry(entries, 'missing', 'p1'), {})
  })

  await t.test('空文档包安全返回空列表', () => {
    assert.deepEqual(flattenDocEntries(null), [])
    assert.deepEqual(flattenDocEntries({ sections: [] }), [])
  })
})

test('docs_endpoints_and_time', async t => {
  await t.test('接口端点表含基础地址与健康检查且 id 不重复', () => {
    const ids = API_ENDPOINT_DEFS.map(e => e.id)
    assert.equal(new Set(ids).size, ids.length)
    assert.ok(ids.includes('api-base'))
    assert.ok(ids.includes('api-health'))
    assert.equal(resolveApiEndpointUrl('http://h:3065/', '/v1/chat/completions'), 'http://h:3065/v1/chat/completions')
  })

  await t.test('formatDocsSyncTime 月-日 时:分', () => {
    const ms = new Date(2026, 11, 5, 7, 8, 0).getTime()
    assert.equal(formatDocsSyncTime(ms), '12-05 07:08')
    assert.equal(formatDocsSyncTime(0), '')
  })
})
