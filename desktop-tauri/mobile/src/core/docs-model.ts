/**
 * 文档只读页（G-05）纯逻辑：文档包类型、Markdown 解析、章节检索、接口地址表。
 * 不依赖 React / 网络，可直接跑 node --test。
 * 解析与地址替换口径移植自桌面 `ui-shared/docs-markdown.tsx` 与
 * `ui-shared/docs-api-endpoints.ts`（手机端自包含一份，避免拉入 ui-kit 依赖）。
 */

export type DocsSlot = 'addresses' | 'providers'

export type DocsPageItem = {
  id: string
  title: string
  description: string
  path?: string
  slot?: DocsSlot
  markdown: string
}

export type DocsGroup = {
  id: string
  title: string
  pages: DocsPageItem[]
}

export type DocsSection = {
  id: string
  title: string
  description: string
  groups: DocsGroup[]
}

export type DocsBundle = {
  schemaVersion: number
  locale: string
  revision: string
  updatedAt: string
  sections: DocsSection[]
}

export type DocsSyncMeta = {
  requestedLocale: string
  resolvedLocale: string
  fallback: boolean
  source: 'builtin' | 'remote'
  revision: string
  updatedAt: string
  syncedAt: number
  checkedAt: number
  refreshing: boolean
  lastError: string
}

export type DocsApiResponse = {
  unchanged?: boolean
  revision?: string
  bundle?: DocsBundle
  meta?: DocsSyncMeta
  updated?: boolean
  message?: string
  error?: string
}

export type DocsFlatEntry = {
  sectionId: string
  sectionTitle: string
  groupId: string
  groupTitle: string
  page: DocsPageItem
  searchHaystack: string
}

export const DEFAULT_ORIGIN = 'http://127.0.0.1:3065'
export const PUBLIC_DOCS_SITE_ORIGIN = 'https://agent2api.dev'

export function resolveGatewayOrigin(text: string, origin: string): string {
  const clean = (origin || DEFAULT_ORIGIN).replace(/\/+$/, '')
  return text.replace(/\{\{GATEWAY_ORIGIN\}\}/g, clean)
}

export function resolveDocsImages(text: string): string {
  return text.replace(
    /(!\[[^\]]*\]\()(\/docs-images\/[^)\s]+)/g,
    `$1${PUBLIC_DOCS_SITE_ORIGIN}$2`,
  )
}

export function buildArticleMarkdown(page: DocsPageItem, origin: string): string {
  const parts: string[] = [`# ${page.title}`]
  if (page.description) parts.push('', `> ${page.description}`)
  if (page.path) parts.push('', `\`${page.path}\``)
  const resolved = resolveDocsImages(resolveGatewayOrigin(page.markdown || '', origin))
  if (resolved.trim()) parts.push('', resolved.trim())
  return `${parts.join('\n').trim()}\n`
}

export type DocsBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'image'; alt: string; src: string; title?: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'hr' }

const IMAGE_LINE_RE = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/

function isTableDivider(line: string): boolean {
  return /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/.test(line)
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|'
      i += 1
    } else if (trimmed[i] === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += trimmed[i]
    }
  }
  cells.push(current.trim())
  return cells
}

export function parseBlocks(markdown: string): DocsBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const blocks: DocsBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }
    const fence = /^\s*(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)\s*$/.exec(line)
    if (fence) {
      const marker = fence[1][0]
      const minLen = fence[1].length
      const lang = fence[2] || ''
      const codeLines: string[] = []
      i += 1
      const closer = new RegExp(`^\\s*${marker}{${minLen},}\\s*$`)
      while (i < lines.length) {
        if (closer.test(lines[i])) {
          i += 1
          break
        }
        codeLines.push(lines[i])
        i += 1
      }
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') })
      continue
    }
    if (/^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      blocks.push({ kind: 'hr' })
      i += 1
      continue
    }
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].trim() })
      i += 1
      continue
    }
    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const headers = splitTableRow(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      blocks.push({ kind: 'table', headers, rows })
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      blocks.push({ kind: 'quote', lines: quoteLines })
      continue
    }
    const listMatch = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (listMatch) {
      const ordered = /^\d/.test(listMatch[1])
      const items: string[] = []
      while (i < lines.length) {
        const m = ordered ? /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]) : /^\s*[-*+]\s+(.*)$/.exec(lines[i])
        if (m) {
          items.push(m[1])
          i += 1
        } else if (/^\s{2,}\S/.test(lines[i]) && items.length > 0) {
          items[items.length - 1] += `\n${lines[i].trim()}`
          i += 1
        } else {
          break
        }
      }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }
    const imageLine = IMAGE_LINE_RE.exec(line)
    if (imageLine) {
      blocks.push({
        kind: 'image',
        alt: imageLine[1].trim(),
        src: imageLine[2].trim(),
        title: imageLine[3]?.trim() || undefined,
      })
      i += 1
      continue
    }
    const paraLines: string[] = [line.trim()]
    i += 1
    while (
      i < lines.length
      && lines[i].trim()
      && !IMAGE_LINE_RE.test(lines[i])
      && !/^\s*(?:`{3,}|~{3,}|#{1,6}\s|>\s?|[-*+]\s|\d+[.)]\s)/.test(lines[i])
      && !(lines[i].includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim())
      i += 1
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join(' ') })
  }
  return blocks
}

export function safeLink(raw: string): string | null {
  const trimmed = raw.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (trimmed === '/plugins') return `${PUBLIC_DOCS_SITE_ORIGIN}/plugins`
  return null
}

export function flattenDocEntries(bundle: DocsBundle | null | undefined): DocsFlatEntry[] {
  const list: DocsFlatEntry[] = []
  for (const section of bundle?.sections || []) {
    for (const group of section.groups || []) {
      for (const page of group.pages || []) {
        list.push({
          sectionId: section.id,
          sectionTitle: section.title,
          groupId: group.id,
          groupTitle: group.title,
          page,
          searchHaystack: [
            section.title,
            group.title,
            page.title,
            page.description,
            page.path || '',
            page.markdown,
          ].join('\n').toLowerCase(),
        })
      }
    }
  }
  return list
}

export function searchDocEntries(entries: readonly DocsFlatEntry[], query: string): DocsFlatEntry[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  return entries.filter(entry => terms.every(term => entry.searchHaystack.includes(term)))
}

export function sectionDocEntries(entries: readonly DocsFlatEntry[], sectionId: string): DocsFlatEntry[] {
  return entries.filter(entry => entry.sectionId === sectionId)
}

export function findAdjacentDocEntry(
  entries: readonly DocsFlatEntry[],
  sectionId: string,
  pageId: string,
): { previous?: DocsFlatEntry; next?: DocsFlatEntry } {
  const list = sectionDocEntries(entries, sectionId)
  const index = list.findIndex(entry => entry.page.id === pageId)
  if (index < 0) return {}
  return {
    previous: index > 0 ? list[index - 1] : undefined,
    next: index < list.length - 1 ? list[index + 1] : undefined,
  }
}

export function formatDocsSyncTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export type ApiEndpointDefinition = {
  id: string
  method: string
  path: string
  name: string
  note: string
  group: string
}

export const API_ENDPOINT_DEFS: readonly ApiEndpointDefinition[] = [
  { id: 'api-base', method: '', path: '/v1', name: 'Base URL', note: 'OpenAI 兼容客户端使用此地址；Anthropic / Gemini 官方 SDK 与 Gemini CLI 使用下方说明中的网关根地址。', group: '' },
  { id: 'api-chat', method: 'POST', path: '/v1/chat/completions', name: 'OpenAI Chat Completions', note: '多数 OpenAI 兼容客户端的默认协议', group: '对话协议与上下文预算' },
  { id: 'api-responses', method: 'POST', path: '/v1/responses', name: 'OpenAI Responses', note: 'Codex / 新版 OpenAI SDK；无状态转发，历史由客户端携带。', group: '对话协议与上下文预算' },
  { id: 'api-messages', method: 'POST', path: '/v1/messages', name: 'Anthropic Messages', note: 'Claude Code / Anthropic SDK；模型与账号池和 OpenAI 入口共用。', group: '对话协议与上下文预算' },
  { id: 'api-count-tokens', method: 'POST', path: '/v1/messages/count_tokens', name: 'Token 数量估算', note: '本地上下文预算估算，返回 estimated=true；不是上游精确分词。', group: '对话协议与上下文预算' },
  { id: 'api-gemini-generate', method: 'POST', path: '/v1beta/models/{model}:generateContent', name: 'Gemini GenerateContent', note: 'Google Gemini SDK / Gemini CLI 原生非流式对话入口；模型与账号池和其他入口共用。', group: '对话协议与上下文预算' },
  { id: 'api-gemini-stream', method: 'POST', path: '/v1beta/models/{model}:streamGenerateContent?alt=sse', name: 'Gemini StreamGenerateContent', note: 'Gemini 原生流式对话入口；带 ?alt=sse 返回 SSE，省略时返回 JSON 数组流。', group: '对话协议与上下文预算' },
  { id: 'api-gemini-count-tokens', method: 'POST', path: '/v1beta/models/{model}:countTokens', name: 'Gemini Token 数量估算', note: 'Gemini 协议本地上下文 Token 估算，不消耗额度。', group: '对话协议与上下文预算' },
  { id: 'api-image-generations', method: 'POST', path: '/v1/images/generations', name: '图片生成', note: '文本生成图片；JSON 请求，非流式返回 base64 或下载链接。', group: '图片生成与编辑' },
  { id: 'api-image-edits', method: 'POST', path: '/v1/images/edits', name: '图片编辑', note: '参考图编辑；支持 multipart 文件上传或 JSON 图片引用。', group: '图片生成与编辑' },
  { id: 'api-image-files', method: 'GET', path: '/v1/images/files/{id}', name: '临时图片下载', note: '仅用于响应返回的网关临时链接；{id} 必须替换为实际下载令牌。', group: '图片生成与编辑' },
  { id: 'api-embeddings', method: 'POST', path: '/v1/embeddings', name: 'OpenAI Embeddings', note: '文本与多模态向量嵌入；兼容混合能力自定义提供商与 OpenAI 标准响应结构。', group: '向量嵌入、重排与决策' },
  { id: 'api-rerank', method: 'POST', path: '/v1/rerank', name: '文档重排（Rerank）', note: '对候选文本或图文文档按相关性重新打分排序；兼容硅基流动 / Cohere / Jina 重排结构。', group: '向量嵌入、重排与决策' },
  { id: 'api-decisions', method: 'POST', path: '/v1/decisions', name: 'OpenAI Decisions', note: '结构化决策评估接口（是非 / 分类 / 打分）；上游为 System One 时自动完成双向协议互转。', group: '向量嵌入、重排与决策' },
  { id: 'api-systemone', method: 'POST', path: '/v1/systemone', name: 'System One', note: 'TypeSafe System One 决策评估接口（noul / choice / score）；上游为 OpenAI Decisions 时自动互转。', group: '向量嵌入、重排与决策' },
  { id: 'api-models', method: 'GET', path: '/v1/models', name: '模型列表', note: '不强制鉴权；携带有效 Key 可查看该 Key 获准使用的模型。', group: '模型清单与健康检查' },
  { id: 'api-gemini-models', method: 'GET', path: '/v1beta/models', name: 'Gemini 模型列表', note: 'Gemini 原生格式模型清单（支持 GET /v1beta/models/{model} 查询单个模型）。', group: '模型清单与健康检查' },
  { id: 'api-health', method: 'GET', path: '/health', name: '健康检查', note: '不强制鉴权；仅用于确认网关可访问，不保证模型或额度可用。', group: '模型清单与健康检查' },
]

export function resolveApiEndpointUrl(origin: string, path: string): string {
  const clean = (origin || DEFAULT_ORIGIN).replace(/\/+$/, '')
  return `${clean}${path}`
}
