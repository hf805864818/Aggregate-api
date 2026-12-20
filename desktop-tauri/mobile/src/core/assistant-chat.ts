/**
 * 手机端 AI 助手对话的纯逻辑层（不依赖 React / DOM / 网络）。
 *
 * 这里集中放「协议转换 / 历史解析 / 工具回放 / SSE 分帧累积 / 附件校验」，
 * 与桌面端 ui-shared/assistant-* 的线上口径保持一致，供 ChatView、设置抽屉、
 * 图片生成抽屉与 node --test 单测共用。
 */

import type { ToolPlan } from './assistant-tool-policy'

export type { ToolPlan } from './assistant-tool-policy'

export type ToolCallRecord = {
  id: string
  name: string
  arguments: string
}

export type ToolOutcomeState = 'done' | 'failed' | 'cancelled'

export type ToolOutcome = {
  state: ToolOutcomeState
  summary?: string
  error?: string
  auto?: boolean
}

export type AssistantTextFile = {
  name: string
  size: number
  text: string
  /** 二进制附件（zip/pdf/图片以外的任意二进制）以 base64 保存于 text */
  binary?: boolean
  mime?: string
}

export type AssistantImageAsset = {
  id: string
  url: string
  mime: string
  width: number
  height: number
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  reasoning?: string
  model?: string
  toolCalls?: ToolCallRecord[]
  toolCallId?: string
  /** 用户消息里是 data URL 数组；工具结果里是图片附件对象数组 */
  images?: Array<string | AssistantImageAsset>
  files?: AssistantTextFile[]
  outcome?: ToolOutcome
  createdAt?: number
}

export type AssistantStreamEvent =
  | { type: 'delta'; content?: string; reasoning?: string }
  | { type: 'toolCalls'; calls: ToolCallRecord[] }
  | { type: 'done'; finishReason: string }

/* ─── 附件限制（与桌面端一致） ────────────────────────────── */

export const MAX_IMAGES = 6
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_TEXT_FILES = 3
// OEM：解除文本/凭证文件 0.5MB 的体积限制（任意大小文件均可作为对话附件）
export const MAX_TEXT_FILE_BYTES = Number.MAX_SAFE_INTEGER
export const MAX_IMAGE_EDGE = 1600
export const MAX_IMAGE_CHARS = 1_200_000
export const MAX_FILE_PREVIEW_CHARS = 1200

export type IncomingAttachment = {
  name: string
  size: number
  type: string
}

export type SkippedAttachmentReason =
  | 'unsupported'
  | 'image_too_large'
  | 'image_limit'
  | 'file_too_large'
  | 'file_limit'

export type SkippedAttachment = {
  kind: 'image' | 'text' | 'unsupported'
  name: string
  reason: SkippedAttachmentReason
}

export type AttachmentPlan = {
  images: IncomingAttachment[]
  textFiles: IncomingAttachment[]
  skipped: SkippedAttachment[]
}

function isImageAttachment(file: IncomingAttachment): boolean {
  return file.type.toLowerCase().startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(file.name)
}

/** JSON / .info 都按文本读；Windows 上 .json 的 MIME 经常是空的，所以看扩展名 */
export function isTextCredentialFile(file: { name?: string; type?: string }): boolean {
  const name = typeof file.name === 'string' ? file.name : ''
  const type = typeof file.type === 'string' ? file.type : ''
  return /\.(json|info)$/i.test(name) || type.toLowerCase() === 'application/json'
}

export function classifyIncomingFile(file: IncomingAttachment): 'image' | 'text' | 'unsupported' {
  if (isImageAttachment(file)) return 'image'
  // OEM：解除「只支持 JSON / .info」限制 —— 任意扩展名的文件都作为附件接收。
  // 文本类按 UTF-8 读取；二进制（zip/pdf/…）由 ChatView 转 base64 存进 text。
  return 'text'
}

/**
 * 对一批刚选中的文件做分类与限额规划：图片与文本附件独立计数，
 * 超出数量或体积的条目放进 skipped，由界面逐条提示（不静默吞掉）。
 */
export function planAttachmentBatch(
  files: IncomingAttachment[],
  currentImages: number,
  currentTextFiles: number,
): AttachmentPlan {
  const plan: AttachmentPlan = { images: [], textFiles: [], skipped: [] }
  let imageRoom = Math.max(0, MAX_IMAGES - Math.max(0, currentImages))
  let fileRoom = Math.max(0, MAX_TEXT_FILES - Math.max(0, currentTextFiles))
  for (const file of files) {
    const kind = classifyIncomingFile(file)
    if (kind === 'unsupported') {
      plan.skipped.push({ kind, name: file.name, reason: 'unsupported' })
      continue
    }
    if (kind === 'image') {
      if (file.size > MAX_IMAGE_BYTES) {
        plan.skipped.push({ kind, name: file.name, reason: 'image_too_large' })
      } else if (imageRoom <= 0) {
        plan.skipped.push({ kind, name: file.name, reason: 'image_limit' })
      } else {
        plan.images.push(file)
        imageRoom -= 1
      }
      continue
    }
    // OEM：取消文本/凭证附件 0.5MB 体积上限，只保留数量限制。
    if (fileRoom <= 0) {
      plan.skipped.push({ kind, name: file.name, reason: 'file_limit' })
    } else {
      plan.textFiles.push(file)
      fileRoom -= 1
    }
  }
  return plan
}

export function normalizeTextFileContent(raw: string): {
  ok: true
  text: string
} | {
  ok: false
  reason: 'empty' | 'binary'
} {
  const text = String(raw ?? '').replace(/^\uFEFF/, '')
  if (!text.trim()) return { ok: false, reason: 'empty' }
  if (text.includes('\u0000')) return { ok: false, reason: 'binary' }
  return { ok: true, text }
}

export function imageScaleDimensions(width: number, height: number, maxEdge = MAX_IMAGE_EDGE): {
  width: number
  height: number
  scale: number
} {
  const w = Number.isFinite(width) && width > 0 ? width : 0
  const h = Number.isFinite(height) && height > 0 ? height : 0
  const longest = Math.max(w, h)
  const scale = longest > 0 ? Math.min(1, maxEdge / longest) : 1
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scale,
  }
}

/** GIF 不重编码；其余格式长边超限或 data URL 字符数超限时才重编码。 */
export function shouldReencodeImage(
  type: string,
  width: number,
  height: number,
  dataUrlLength: number,
  maxEdge = MAX_IMAGE_EDGE,
  maxChars = MAX_IMAGE_CHARS,
): boolean {
  if (type === 'image/gif') return false
  const { scale } = imageScaleDimensions(width, height, maxEdge)
  return scale < 1 || dataUrlLength > maxChars
}

/* ─── 附件 / 文本格式化（与 ui-shared/assistant-files 同口径） ── */

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function isAssistantTextFile(value: unknown): value is AssistantTextFile {
  if (!value || typeof value !== 'object') return false
  const file = value as Record<string, unknown>
  return typeof file.name === 'string'
    && typeof file.text === 'string'
    && (typeof file.size === 'number' || file.size === undefined)
}

export function assistantFiles(value: unknown): AssistantTextFile[] {
  if (!Array.isArray(value)) return []
  return value.filter(isAssistantTextFile).map(file => ({
    name: file.name,
    size: Number.isFinite(file.size) ? Number(file.size) : file.text.length,
    text: file.text,
    ...(file.binary ? { binary: true } : {}),
    ...(file.mime ? { mime: file.mime } : {}),
  }))
}

/** 最近一条带文本附件的用户消息里的文件（与桌面端 ui-shared/assistant-files 同口径）。 */
export function assistantFileContext(messages: Array<{ role?: unknown; files?: unknown }>): AssistantTextFile[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    const files = assistantFiles(message.files)
    if (files.length) return files
  }
  return []
}

/**
 * 最近一组图片引用：用户上传的 data URL，或图片工具返回的 assistant-image:ID。
 * 口径与桌面端 ui-shared/assistant-image-tools 的 imageContext 一致。
 */
export function assistantImageContext(messages: Array<{ role?: unknown; images?: unknown }>): string[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role === 'user' && Array.isArray(message.images)) {
      const urls = message.images.filter((image): image is string => typeof image === 'string' && Boolean(image))
      if (urls.length) return urls
    }
    if (Array.isArray(message?.images)) {
      const assets = imageAssets(message.images)
      if (assets.length) return assets.map(image => `assistant-image:${image.id}`)
    }
  }
  return []
}

export function formatFileSize(bytes: number): string {
  const value = Math.max(0, Math.round(Number(bytes) || 0))
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) {
    const kb = value / 1024
    return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')} KB`
  }
  const mb = value / 1024 / 1024
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1).replace(/\.0$/, '')} MB`
}

export function jsonTopLevelKeys(text: string): string[] {
  try {
    const parsed = JSON.parse(text)
    if (Array.isArray(parsed)) return [`数组（${parsed.length} 项）`]
    if (parsed && typeof parsed === 'object') {
      return Object.keys(parsed as Record<string, unknown>).slice(0, 20)
    }
    return []
  } catch {
    return []
  }
}

function fileBlock(file: AssistantTextFile, index: number): string {
  const ordinal = index + 1
  const truncated = file.text.length > MAX_FILE_PREVIEW_CHARS
  const preview = truncated
    ? `${file.text.slice(0, MAX_FILE_PREVIEW_CHARS)}\n…（预览已截断，剩余 ${file.text.length - MAX_FILE_PREVIEW_CHARS} 字符）`
    : file.text
  const hint = truncated
    ? `完整内容请用 read_attachment 工具读取附件 ${ordinal}；导入时可直接用 attachment:${ordinal} 引用。`
    : `完整内容已在上方；导入时可引用 attachment:${ordinal}，也可以用 read_attachment 重新读取。`
  if (file.binary) {
    return [
      `【附件 ${ordinal}：${file.name}（${formatFileSize(file.size)}，二进制 ${file.mime || 'application/octet-stream'}，base64 ${file.text.length} 字符）】`,
      '这是二进制文件（不是 JSON），已用 base64 编码保存，请按需用 read_attachment 分页读取。',
      '',
      '--- 内容开始 ---',
      preview,
      '--- 内容结束 ---',
      hint,
    ].join('\n')
  }
  const keys = jsonTopLevelKeys(file.text)
  const shape = keys.length ? `顶层字段：${keys.join(', ')}` : '不是合法 JSON（可先用 read_attachment 读取，再修正结构）'
  return [
    `【附件 ${ordinal}：${file.name}（${formatFileSize(file.size)}，${file.text.length} 字符）】`,
    shape,
    '',
    '--- 内容开始 ---',
    preview,
    '--- 内容结束 ---',
    hint,
  ].join('\n')
}

/** 一条用户消息 + 附件 → 发给上游的文本正文。 */
export function userContentWithFiles(content: string, files: AssistantTextFile[]): string {
  const body = content
  if (!files.length) return body
  const blocks = files.map((file, index) => fileBlock(file, index)).join('\n\n')
  return `${body.trim() ? `${body}\n\n` : ''}【用户上传的文件】\n\n${blocks}`
}

export function assistantTitle(messages: ChatMessage[]): string {
  const first = messages.find(message => message.role === 'user')
  const content = first?.content.trim().replace(/\s+/g, ' ') || ''
  const text = content || first?.files?.[0]?.name || ''
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

/* ─── 图片附件解析 ────────────────────────────────────────── */

export function imageAssets(raw: unknown): AssistantImageAsset[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(value => {
    const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const id = asText(item.id).trim()
    const mime = asText(item.mime).trim()
    if (!/^[a-f0-9]{64}$/.test(id) || !['image/png', 'image/jpeg', 'image/webp'].includes(mime)) return []
    return [{
      id,
      url: `/api/assistant/images/files/${id}`,
      mime,
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
    }]
  })
}

/* ─── 历史解析 / 线上协议转换 ─────────────────────────────── */

function parseToolCalls(raw: unknown): ToolCallRecord[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(value => {
    if (!value || typeof value !== 'object') return []
    const call = value as Record<string, unknown>
    const fn = call.function && typeof call.function === 'object'
      ? call.function as Record<string, unknown>
      : call
    const name = asText(fn.name)
    if (!name) return []
    return [{
      id: asText(call.id),
      name,
      arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
    }]
  })
}

/** 宽松解析服务端存下来的消息（可能是旧版协议、手改过的历史或 wire 形态）。 */
export function parseAssistantMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((value, index): ChatMessage[] => {
    if (!value || typeof value !== 'object') return []
    const row = value as Record<string, unknown>
    const id = asText(row.id) || `message-${index}`
    const rawCreatedAt = Number(row.createdAt)
    const createdAt = Number.isFinite(rawCreatedAt) && rawCreatedAt > 0 ? rawCreatedAt : undefined
    if (row.role === 'user') {
      const parts = Array.isArray(row.content) ? row.content as Record<string, unknown>[] : []
      const images = parts.length
        ? parts.flatMap(part => {
            if (part?.type !== 'image_url') return []
            const url = typeof part.image_url === 'string'
              ? part.image_url
              : (part.image_url as { url?: unknown } | undefined)?.url
            return typeof url === 'string' && url ? [url] : []
          })
        : Array.isArray(row.images)
          ? row.images.filter((url): url is string => typeof url === 'string' && Boolean(url))
          : []
      const content = parts.length
        ? parts.filter(part => part?.type === 'text').map(part => asText(part.text)).join('\n')
        : asText(row.content)
      const files = assistantFiles(row.files)
      return [{
        id,
        role: 'user',
        content,
        ...(images.length ? { images } : {}),
        ...(files.length ? { files } : {}),
        ...(createdAt ? { createdAt } : {}),
      }]
    }
    if (row.role === 'assistant') {
      const calls = Array.isArray(row.toolCalls)
        ? row.toolCalls
        : Array.isArray(row.tool_calls)
          ? row.tool_calls
          : []
      const toolCalls = parseToolCalls(calls)
      const reasoning = asText(row.reasoning)
      const model = asText(row.model)
      return [{
        id,
        role: 'assistant',
        content: asText(row.content),
        ...(reasoning ? { reasoning } : {}),
        ...(model ? { model } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(createdAt ? { createdAt } : {}),
      }]
    }
    if (row.role !== 'tool') return []
    const images = imageAssets(row.images)
    const outcomeRaw = row.outcome && typeof row.outcome === 'object'
      ? row.outcome as Record<string, unknown>
      : {}
    const state = outcomeRaw.state
    const validState = state === 'done' || state === 'failed' || state === 'cancelled'
    return [{
      id,
      role: 'tool',
      toolCallId: asText(row.toolCallId) || asText(row.tool_call_id),
      content: asText(row.content),
      ...(images.length ? { images } : {}),
      ...(validState ? {
        outcome: {
          state,
          summary: asText(outcomeRaw.summary) || undefined,
          error: asText(outcomeRaw.error) || undefined,
          auto: outcomeRaw.auto === true,
        },
      } : {}),
    }]
  })
}

/** 页面层消息 → 发给 `/api/assistant/chat` 的 OpenAI wire 形态。 */
export function toWireMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map(message => {
    if (message.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: message.toolCallId || '',
        content: message.content || '',
      }
    }
    if (message.role === 'assistant') {
      const wire: Record<string, unknown> = { role: 'assistant', content: message.content || '' }
      if (message.toolCalls?.length) {
        wire.tool_calls = message.toolCalls.map(call => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        }))
      }
      return wire
    }
    const text = userContentWithFiles(message.content, message.files || [])
    const images = (message.images || []).filter((image): image is string => typeof image === 'string' && Boolean(image))
    if (!images.length) return { role: 'user', content: text }
    const parts: Array<Record<string, unknown>> = []
    if (text.trim()) parts.push({ type: 'text', text })
    for (const url of images) parts.push({ type: 'image_url', image_url: { url } })
    return { role: 'user', content: parts }
  })
}

/* ─── 会话回放（replay） ──────────────────────────────────── */

export type ReplayToolItem = {
  kind: 'tool'
  id: string
  call: ToolCallRecord
  state: 'done' | 'failed' | 'cancelled' | 'running' | 'confirm'
  plan?: ToolPlan
  summary?: string
  detail: string
  error?: string
  auto?: boolean
  images: AssistantImageAsset[]
}

/** 当前回合里正在执行 / 待确认的工具卡片状态（不进 wire 消息，完成后落成 role:"tool"）。 */
export type LiveToolState = {
  state: ReplayToolItem['state']
  plan?: ToolPlan
  summary?: string
  detail?: string
  error?: string
  auto?: boolean
  images?: AssistantImageAsset[]
}

export type ReplayItem =
  | { kind: 'user'; id: string; text: string; images: string[]; files: AssistantTextFile[]; createdAt?: number }
  | { kind: 'bot'; id: string; model: string; text: string; reasoning?: string; streaming?: boolean; createdAt?: number }
  | ReplayToolItem
  | { kind: 'images'; id: string; images: AssistantImageAsset[] }

export function inferToolState(result: ChatMessage | undefined): 'done' | 'failed' | 'cancelled' {
  if (!result) return 'cancelled'
  if (result.outcome?.state) return result.outcome.state
  const content = result.content || ''
  if (content.includes('用户取消') || content.includes('用户已停止')) return 'cancelled'
  if (content.startsWith('工具执行失败') || content.startsWith('未知工具')) return 'failed'
  try {
    const parsed = JSON.parse(content)
    if (parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>).error) return 'failed'
  } catch {
    // 旧版本只读工具也会返回纯文本。
  }
  return 'done'
}

/**
 * 把协议形态消息流转换为界面条目：用户 / 助手 / 工具调用卡片。
 * 工具调用只按历史保存结果展示，不会重新执行；未保存结果的标为已取消。
 */
export function replayMessages(
  messages: ChatMessage[],
  model: string | null,
  streamingId?: string,
  liveTools?: Record<string, LiveToolState> | Map<string, LiveToolState>,
): ReplayItem[] {
  const results = new Map<string, ChatMessage>()
  for (const message of messages) {
    if (message.role === 'tool' && message.toolCallId) results.set(message.toolCallId, message)
  }
  const referenced = new Set<string>()
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls || []) if (call.id) referenced.add(call.id)
    }
  }
  const items: ReplayItem[] = []
  messages.forEach((message, messageIndex) => {
    if (message.role === 'user') {
      const images = (message.images || []).filter((image): image is string => typeof image === 'string')
      items.push({
        kind: 'user',
        id: message.id || `user-${messageIndex}`,
        text: message.content || '',
        images,
        files: message.files || [],
        ...(message.createdAt ? { createdAt: message.createdAt } : {}),
      })
      return
    }
    if (message.role === 'tool') {
      if (message.toolCallId && referenced.has(message.toolCallId)) return
      const images = imageAssets(message.images)
      if (images.length) {
        items.push({ kind: 'images', id: message.id || `images-${messageIndex}`, images })
      }
      return
    }
    const streaming = Boolean(streamingId && message.id === streamingId)
    const hasBody = Boolean(message.content || message.reasoning || streaming)
    if (hasBody) {
      items.push({
        kind: 'bot',
        id: message.id || `bot-${messageIndex}`,
        model: message.model || model || '',
        text: message.content || '',
        ...(message.reasoning ? { reasoning: message.reasoning } : {}),
        ...(streaming ? { streaming: true } : {}),
        ...(message.createdAt ? { createdAt: message.createdAt } : {}),
      })
    }
    for (const call of message.toolCalls || []) {
      const live = liveTools instanceof Map ? liveTools.get(call.id) : liveTools?.[call.id]
      if (live) {
        items.push({
          kind: 'tool',
          id: call.id || `tool-${messageIndex}-${items.length}`,
          call,
          state: live.state,
          ...(live.plan ? { plan: live.plan } : {}),
          summary: live.summary,
          detail: live.detail || '',
          error: live.error,
          auto: live.auto,
          images: live.images || [],
        })
        continue
      }
      const result = results.get(call.id)
      const state = inferToolState(result)
      items.push({
        kind: 'tool',
        id: call.id || `tool-${messageIndex}-${items.length}`,
        call,
        state,
        summary: result?.outcome?.summary,
        detail: result?.content || '',
        error: result?.outcome?.error,
        auto: result?.outcome?.auto,
        images: result ? imageAssets(result.images) : [],
      })
    }
  })
  return items
}

/* ─── SSE 分帧 / 流式累积 ─────────────────────────────────── */

/** 按 SSE 空行分帧；支持网络分片与多行 data。 */
export class SseFrameBuffer {
  private buffer = ''

  private static extract(frame: string): string {
    return frame
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n')
      .trim()
  }

  push(text: string): string[] {
    this.buffer += text
    const frames: string[] = []
    let boundary = /\r?\n\r?\n/.exec(this.buffer)
    while (boundary) {
      const frame = this.buffer.slice(0, boundary.index)
      this.buffer = this.buffer.slice(boundary.index + boundary[0].length)
      const data = SseFrameBuffer.extract(frame)
      if (data) frames.push(data)
      boundary = /\r?\n\r?\n/.exec(this.buffer)
    }
    return frames
  }

  flush(): string[] {
    const rest = this.buffer
    this.buffer = ''
    const data = SseFrameBuffer.extract(rest)
    return data ? [data] : []
  }
}

function streamError(chunk: Record<string, unknown>): Error | null {
  const raw = chunk.error
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'string') return new Error(raw)
  const error = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return new Error(typeof error.message === 'string' ? error.message : JSON.stringify(raw))
}

function completionCalls(raw: unknown): ToolCallRecord[] {
  if (!Array.isArray(raw)) return []
  return raw.map(value => {
    const item = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const fn = item.function && typeof item.function === 'object'
      ? item.function as Record<string, unknown>
      : {}
    return {
      id: typeof item.id === 'string' ? item.id : '',
      name: typeof fn.name === 'string' ? fn.name : '',
      arguments: typeof fn.arguments === 'string' ? fn.arguments : '',
    }
  })
}

/**
 * 累积一轮上游响应：正文 / 思考增量即时产出，tool_calls 分片按 index 合并，
 * 结束时校验完整性并产出 toolCalls / done 事件（口径同桌面 assistant-stream）。
 */
export class AssistantStreamAccumulator {
  private calls = new Map<number, ToolCallRecord>()
  private finishReason = ''
  private doneSeen = false
  private completed = false
  content = ''
  reasoning = ''

  /** 标记收到 `data: [DONE]` */
  markDone(): void {
    this.doneSeen = true
  }

  ingestChunk(chunk: unknown, incompleteMessage: string): AssistantStreamEvent[] {
    if (!chunk || typeof chunk !== 'object') throw new Error(incompleteMessage)
    const record = chunk as Record<string, unknown>
    const error = streamError(record)
    if (error) throw error
    const events: AssistantStreamEvent[] = []
    const choice = Array.isArray(record.choices)
      ? record.choices[0] as Record<string, unknown> | undefined
      : undefined
    const delta = choice?.delta && typeof choice.delta === 'object'
      ? choice.delta as Record<string, unknown>
      : undefined
    if (delta) {
      const content = typeof delta.content === 'string' ? delta.content : ''
      const reasoning = typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : ''
      if (content) this.content += content
      if (reasoning) this.reasoning += reasoning
      if (content || reasoning) {
        events.push({
          type: 'delta',
          ...(content ? { content } : {}),
          ...(reasoning ? { reasoning } : {}),
        })
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const raw of delta.tool_calls as Record<string, unknown>[]) {
          const index = Number(raw?.index ?? 0)
          if (!Number.isSafeInteger(index) || index < 0) throw new Error(incompleteMessage)
          const slot = this.calls.get(index) || { id: '', name: '', arguments: '' }
          if (typeof raw?.id === 'string' && raw.id) slot.id = raw.id
          const fn = raw?.function as Record<string, unknown> | undefined
          if (typeof fn?.name === 'string' && fn.name) slot.name = fn.name
          if (typeof fn?.arguments === 'string') slot.arguments += fn.arguments
          this.calls.set(index, slot)
        }
      }
    }
    if (typeof choice?.finish_reason === 'string') this.finishReason = choice.finish_reason
    return events
  }

  /** 非流式 JSON 响应（content-type: application/json）一次性喂入并完成。 */
  ingestCompletion(chunk: unknown, incompleteMessage: string): AssistantStreamEvent[] {
    if (!chunk || typeof chunk !== 'object') throw new Error(incompleteMessage)
    const record = chunk as Record<string, unknown>
    const error = streamError(record)
    if (error) throw error
    const choice = Array.isArray(record.choices)
      ? record.choices[0] as Record<string, unknown> | undefined
      : undefined
    if (!choice) throw new Error(incompleteMessage)
    const message = choice.message && typeof choice.message === 'object'
      ? choice.message as Record<string, unknown>
      : undefined
    const events: AssistantStreamEvent[] = []
    if (typeof message?.content === 'string' && message.content) {
      this.content += message.content
      events.push({ type: 'delta', content: message.content })
    }
    const calls = completionCalls(message?.tool_calls)
    if (calls.length) {
      this.calls.clear()
      calls.forEach((call, index) => this.calls.set(index, call))
    }
    this.finishReason = String(choice.finish_reason ?? '')
    return [...events, ...this.complete(incompleteMessage)]
  }

  /** 流结束时调用：校验 finish_reason / tool_calls 完整性并给出尾事件。 */
  complete(incompleteMessage: string): AssistantStreamEvent[] {
    if (this.completed) return []
    if (!this.doneSeen && !this.finishReason) throw new Error(incompleteMessage)
    const completed = [...this.calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => call)
    if (!this.finishReason
      || completed.some(call => !call.id || !call.name)
      || (completed.length && this.finishReason !== 'tool_calls' && this.finishReason !== 'stop')) {
      throw new Error(incompleteMessage)
    }
    for (const call of completed) {
      let args: unknown
      try {
        args = JSON.parse(call.arguments || '{}')
      } catch {
        throw new Error(incompleteMessage)
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(incompleteMessage)
    }
    const events: AssistantStreamEvent[] = []
    if (completed.length) events.push({ type: 'toolCalls', calls: completed })
    events.push({ type: 'done', finishReason: this.finishReason })
    this.completed = true
    return events
  }
}

/* ─── 历史搜索 ────────────────────────────────────────────── */

export function filterSessions<T extends { id?: string; title?: string; model?: string | null }>(
  sessions: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return sessions.slice()
  return sessions.filter(item =>
    (item.title || '').toLowerCase().includes(q)
    || (item.model || '').toLowerCase().includes(q)
    || (item.id || '').toLowerCase().includes(q))
}

/* ─── 设置抽屉：思考等级与工具元数据 ──────────────────────── */

export const REASONING_LEVELS = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export function reasoningLevelLabel(level: string | null | undefined): string {
  if (!level) return ''
  return level === 'xhigh' ? 'xHigh' : level.charAt(0).toUpperCase() + level.slice(1)
}

export type MobileToolMeta = {
  id: string
  label: string
  desc: string
  kind: 'read' | 'write'
  tag?: 'danger' | 'cost'
}

/** 与桌面端 assistant-tools.ts 的 ASSISTANT_TOOLS 对齐的 19 个工具 ID。 */
export const MOBILE_ASSISTANT_TOOLS: MobileToolMeta[] = [
  { id: 'list_accounts', label: '获取账号列表', desc: '读取账号、启用状态、优先级与隐藏原因，支持筛选和分页。', kind: 'read' },
  { id: 'get_account_detail', label: '获取账号详情', desc: '读取凭证状态、限流、并发、代理和限制器的本地快照。', kind: 'read' },
  { id: 'get_routing_queue', label: '查询路由队列', desc: '查看模型候选账号、跳过原因和当前路由策略。', kind: 'read' },
  { id: 'get_usage_report', label: '查询用量报表', desc: '查询生产请求的 Token 用量、成功率、排行和趋势。', kind: 'read' },
  { id: 'list_request_logs', label: '查询请求日志', desc: '查询请求状态、耗时、账号、积分消耗、错误与重试，不读取对话正文。', kind: 'read' },
  { id: 'list_runtime_logs', label: '查询运行日志', desc: '查询凭证、插件和定时任务等运行事件的脱敏摘要。', kind: 'read' },
  { id: 'read_attachment', label: '读取附件', desc: '读取聊天里上传的 JSON / .info 文件，支持分页。', kind: 'read' },
  { id: 'list_models', label: '获取模型列表', desc: '按提供商名称查询模型、能力、来源与映射，支持自定义提供商。', kind: 'read' },
  { id: 'list_account_balance', label: '查询账号余额', desc: '读各账号的额度 / 剩余用量。', kind: 'read' },
  { id: 'set_model_enabled', label: '启用 / 禁用模型', desc: '开关模型的对外可用性，不改其它属性。', kind: 'write' },
  { id: 'set_model_mapping', label: '设置模型映射 ID', desc: '新增 / 删除 / 启停映射名，支持批量加前缀、关闭默认映射与同名合并到多家。', kind: 'write' },
  { id: 'set_model_capability', label: '修改模型能力', desc: '改上下文窗口 / 最大输出 Token / 工具调用等能力位。', kind: 'write' },
  { id: 'test_model', label: '发起模型测试', desc: '对指定模型发一次真实请求，回报连通性与耗时。', kind: 'write', tag: 'cost' },
  { id: 'generate_images', label: '生成图片', desc: '按文本生成图片，结果直接显示在对话中。', kind: 'write', tag: 'cost' },
  { id: 'edit_images', label: '编辑图片', desc: '修改上传或已生成的图片，支持多张参考图。', kind: 'write', tag: 'cost' },
  { id: 'set_provider_order', label: '调整提供商顺位', desc: '改某一家的整组顺位（先试哪一家）。', kind: 'write' },
  { id: 'set_account_order', label: '调整账号优先级', desc: '改账号在全局队列里的名次，决定主备与切换顺序。', kind: 'write' },
  { id: 'set_account_enabled', label: '启用 / 禁用账号', desc: '禁用会把账号移出转发队列，线路可能因此断供。', kind: 'write', tag: 'danger' },
  { id: 'import_account_file', label: '导入账号文件', desc: '把凭证文件交给对应提供商解析并落库；同身份账号会更新凭证。', kind: 'write', tag: 'danger' },
]

export function mobileToolById(id: string): MobileToolMeta | undefined {
  return MOBILE_ASSISTANT_TOOLS.find(tool => tool.id === id)
}
