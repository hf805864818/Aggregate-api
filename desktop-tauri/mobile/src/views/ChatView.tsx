import { useEffect, useMemo, useRef, useState } from 'react'
import {
  deleteAllAssistantSessions,
  deleteAssistantSession,
  editAssistantImages,
  fetchAssistantConfig,
  fetchCustomProviders,
  fetchKeys,
  fetchManageModels,
  forkAssistantSession,
  generateAssistantImages,
  getAssistantSession,
  listAssistantSessions,
  saveAssistantConfig,
  saveAssistantSession,
  streamAssistantChat,
  summarizeAssistantSession,
  type AssistantConfig,
  type AssistantImageAsset,
  type AssistantImageRequest,
  type AssistantSessionSummary,
  type AssistantTextFile,
  type ChatMessage,
  type CustomProviderSummary,
  type GatewayKey,
  type ManageModel,
  type SessionPayload,
  type ToolCallRecord,
  type ToolOutcome,
} from '../core/api'
import {
  buildChatModelChoices,
  filterChatModelChoices,
  groupChatModelChoices,
  isChatModelSelected,
  sessionModelsOf,
} from '../core/chat-model-picker'
import {
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_TEXT_FILES,
  MAX_TEXT_FILE_BYTES,
  assistantFileContext,
  assistantImageContext,
  assistantTitle,
  filterSessions,
  formatFileSize,
  mobileToolById,
  normalizeTextFileContent,
  planAttachmentBatch,
  replayMessages,
  type LiveToolState,
  type SkippedAttachment,
  type ToolPlan,
} from '../core/assistant-chat'
import { classifyToolCall, parseToolArguments } from '../core/assistant-tool-policy'
import {
  MOBILE_EXECUTABLE_TOOL_IDS,
  errorText,
  mobileToolById as runtimeToolById,
  mobileToolDefinitions,
  toolPlanFor,
  type MobileToolContext,
} from '../core/assistant-tools'
import { prepareImage } from '../core/assistant-media'
import { copyText, formatRelativeTime, providerDisplayName, syncProviderLabels } from '../core/format'
import { t } from '../core/i18n'
import { getCachedModels, loadCachedKeys, loadCachedModels } from '../core/page-cache'
import { serverIdentity } from '../core/servers'
import { store, useStore } from '../core/store'
import {
  BottomSheet,
  CommonScaffold,
  EmptyBlock,
  ListGroup,
  ListItem,
  RecordCard,
  SearchField,
  SectionHeader,
  TonalChip,
  TonalIconButton,
} from '../ui/components'
import { GlyphIcon, ProviderAvatar } from '../ui/icons'
import { AssistantImageGrid, AssistantToolCard } from './AssistantChatParts'
import { AssistantImageSheet, type AssistantImageInput } from './AssistantImageSheet'
import { AssistantSettingsSheet } from './AssistantSettingsSheet'

const QUICK_PROMPTS = [
  '你好，请用一句话介绍你自己并确认当前连通状态',
  '帮我写一段简洁的 TypeScript 防抖工具代码',
  '总结一下如何在不同大模型之间设计高可用故障转移',
]

const MAX_TOOL_ROUNDS = 12

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error || new Error('read failed'))
    reader.readAsDataURL(file)
  })
}

function skippedToast(item: SkippedAttachment): void {
  switch (item.reason) {
    case 'unsupported':
      store.toast(t('只支持图片和 JSON 凭证文件（.json / .info）；「{name}」已跳过。', { name: item.name }), 'danger')
      break
    case 'image_too_large':
      store.toast(t('「{name}」超过 {n} MB，换一张小一点的。', { name: item.name, n: MAX_IMAGE_BYTES / 1024 / 1024 }), 'danger')
      break
    case 'image_limit':
      store.toast(t('一次最多 {n} 张图片，多出的没有添加。', { n: MAX_IMAGES }), 'danger')
      break
    case 'file_too_large':
      store.toast(t('「{name}」超过 {n} MB，请换一个小一点的 JSON 文件，或去添加账号页导入。', { name: item.name, n: MAX_TEXT_FILE_BYTES / 1024 / 1024 }), 'danger')
      break
    case 'file_limit':
      store.toast(t('一次最多 {n} 个文件，多出的没有添加。', { n: MAX_TEXT_FILES }), 'danger')
      break
  }
}

export function ChatView({ active = true }: { active?: boolean }) {
  const { server, session, revision, refreshSeq, navTabs, keysData } = useStore()

  const [models, setModels] = useState<ManageModel[]>(
    () => (getCachedModels()?.manage?.models || []).filter(m => m.enabled !== false),
  )
  // 自定义提供商（`custom-` 前缀）：它们的模型不在 `/api/models/manage` 里，
  // 要另从 `/api/custom-providers` 取（与「模型管理」页 ModelsView 同一口径），
  // 否则「选择对话模型」抽屉会漏掉整批自定义提供商的模型。
  const [customProviders, setCustomProviders] = useState<CustomProviderSummary[]>([])
  const [keys, setKeys] = useState<GatewayKey[]>(
    () => (keysData?.keys || []).filter(k => k.enabled !== false),
  )
  const [config, setConfig] = useState<AssistantConfig | null>(null)
  const [selectedModel, setSelectedModel] = useState<string>('')
  const [selectedKeyId, setSelectedKeyId] = useState<string>('')

  const [sessionId, setSessionId] = useState<string>(() => `chat_${Date.now().toString(36)}`)
  const [sessionTitle, setSessionTitle] = useState<string>(() => t('新对话'))
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [liveTools, setLiveTools] = useState<Record<string, LiveToolState>>({})
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null)

  const [pendingImages, setPendingImages] = useState<string[]>([])
  const [pendingFiles, setPendingFiles] = useState<AssistantTextFile[]>([])
  const [attaching, setAttaching] = useState(false)

  const [pickerSheet, setPickerSheet] = useState<'history' | 'model' | 'key' | 'settings' | 'image' | null>(null)
  const [historyList, setHistoryList] = useState<AssistantSessionSummary[]>([])
  const [historySearch, setHistorySearch] = useState('')
  const [historyBusy, setHistoryBusy] = useState(false)
  const [clearConfirm, setClearConfirm] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  // `/api/session` 的对外模型目录（`catalog::session_models`，与桌面「选择模型」下拉
  // 同一份）：数组 = 拿到了；null = 本次会话态没带该字段，回退 manage 两路。
  const [sessionModels, setSessionModels] = useState<SessionPayload['models'] | null>(null)
  const sessionModelsRef = useRef<SessionPayload['models'] | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const pendingConfirmRef = useRef<{ callId: string; resolve: (run: boolean) => void } | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const loadedRefreshSeqRef = useRef(-1)

  useEffect(() => {
    if (keysData?.keys) {
      setKeys(keysData.keys.filter(k => k.enabled !== false))
    }
  }, [keysData])

  useEffect(() => {
    if (!active || !server?.base) return
    if (loadedRefreshSeqRef.current === refreshSeq) return
    loadedRefreshSeqRef.current = refreshSeq
    const controller = new AbortController()
    const id = serverIdentity()

    Promise.all([
      loadCachedModels().catch(() => null),
      loadCachedKeys().catch(() => null),
      fetchAssistantConfig(controller.signal).catch(() => null),
      fetchCustomProviders(controller.signal).catch(() => null),
    ]).then(([mBundle, kView, aCfg, cView]) => {
      if (serverIdentity() !== id) return
      const mList = (mBundle?.manage?.models || []).filter(m => m.enabled !== false)
      const kList = (kView?.keys || []).filter(k => k.enabled !== false)
      // 自定义提供商（`custom-` 前缀）不在 `/api/models/manage` 里 —— 与「模型管理」页
      // ModelsView 同样另取 `/api/custom-providers` 并补齐动态展示名，否则抽屉会漏掉
      // 整批自定义提供商的模型（比如用户另外接的一家中转）。
      const cList = (Array.isArray(cView?.providers) ? cView.providers : [])
        .filter(cp => Boolean(cp?.id))
      syncProviderLabels(cList.map(cp => ({ provider: cp.id, providerLabel: cp.name || cp.id })))
      setModels(mList)
      setCustomProviders(cList)
      setKeys(kList)
      const cfg = aCfg && typeof aCfg === 'object' ? aCfg : null
      setConfig(cfg)

      // 默认模型：优先配置 / 会话已选中的；否则取全部提供商（内置 + 自定义）里
      // 第一条可对话模型 —— 只取内置清单会在第一家有模型但已禁用时落到空串。
      const chatChoices = buildChatModelChoices(mList, cList, sessionModelsRef.current)
      const defaultModel =
        cfg?.model ||
        session?.defaultModel ||
        session?.lastRequestModel ||
        chatChoices[0]?.id ||
        ''
      if (defaultModel) setSelectedModel(prev => prev || defaultModel)

      const defaultKeyId = cfg?.apiKeyId || kList[0]?.id || ''
      if (defaultKeyId) setSelectedKeyId(prev => prev || defaultKeyId)
    })

    return () => controller.abort()
  }, [active, refreshSeq, server?.base, session?.defaultModel, session?.lastRequestModel])

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight
    }
  }, [messages, streaming])

  const activeKeyObj = keys.find(k => k.id === selectedKeyId) || keys[0]

  const streamingId = streamingMessageId || undefined
  const replayItems = useMemo(
    () => replayMessages(messages, selectedModel || null, streamingId, liveTools),
    [messages, selectedModel, streamingId, liveTools],
  )

  // 首选数据源：会话首屏态 `/api/session` 的 `models`（与桌面下拉同口径）。store 的
  // `refresh()` 每次换到新会话态（rev 变）都会带来这份目录；这里只同步、不另发请求。
  const liveSessionModels = sessionModelsOf(session)
  const liveSessionModelsKey = liveSessionModels ? JSON.stringify(liveSessionModels) : ''
  useEffect(() => {
    const next = sessionModelsOf(session)
    if (!next) return
    const same = JSON.stringify(sessionModelsRef.current) === JSON.stringify(next)
    sessionModelsRef.current = next
    if (!same) setSessionModels(next)
  }, [liveSessionModelsKey, revision])

  // 对话模型候选（与桌面「选择模型」下拉同口径）：
  //   1. 首选 `/api/session` 的 `models`（`catalog::session_models`，对外目录：默认启用的
  //      模型 + 开启的映射别名 + 自定义提供商 + 路由分组）；
  //   2. 会话态里没有该字段（旧后端 / 首屏未带）才回退到 `/api/models/manage` 行（含
  //      `aliases`）+ `/api/custom-providers` 两路合并。
  // 两路都按桌面 `modelOptionsFrom` 的口径排除非对话模型（生图 / 向量 / 重排 / 决策）。
  const modelChoices = useMemo(
    () => buildChatModelChoices(models, customProviders, sessionModels),
    [models, customProviders, sessionModels],
  )
  const filteredModels = useMemo(
    () => filterChatModelChoices(modelChoices, modelSearch, providerDisplayName),
    [modelChoices, modelSearch],
  )
  // 抽屉按提供商分组：组序 = 首次出现顺序（对外目录顺序），组内保持目录原序，不截断
  // （旧的 slice(0, 80) 会把后面的提供商整批吃掉）。每个分组（含第一组）都带自己的
  // SectionHeader 标题，不因它是第一组而省略。
  const modelGroups = useMemo(
    () => groupChatModelChoices(filteredModels, providerDisplayName),
    [filteredModels],
  )

  const filteredHistory = useMemo(
    () => filterSessions(historyList, historySearch),
    [historyList, historySearch],
  )

  const stopActiveTurn = () => {
    abortRef.current?.abort()
    if (pendingConfirmRef.current) {
      const pending = pendingConfirmRef.current
      pendingConfirmRef.current = null
      pending.resolve(false)
    }
    setStreaming(false)
    setStreamingMessageId(null)
    setLiveTools({})
  }

  const startNewChat = () => {
    stopActiveTurn()
    setSessionId(`chat_${Date.now().toString(36)}`)
    setSessionTitle(t('新对话'))
    setMessages([])
    setPendingImages([])
    setPendingFiles([])
    setClearConfirm(false)
  }

  const applyConfig = async (patch: Partial<AssistantConfig>): Promise<AssistantConfig | null> => {
    try {
      const saved = await saveAssistantConfig(patch)
      setConfig(saved)
      if (patch.model !== undefined) setSelectedModel(saved.model || patch.model || '')
      if (patch.apiKeyId !== undefined) setSelectedKeyId(saved.apiKeyId || patch.apiKeyId || '')
      return saved
    } catch (err) {
      store.toast(
        t('保存失败：{message}', { message: err instanceof Error ? err.message : String(err) }),
        'danger',
      )
      return null
    }
  }

  const loadHistoryList = async () => {
    setHistoryBusy(true)
    try {
      const list = await listAssistantSessions()
      setHistoryList(list)
    } catch (err) {
      setHistoryList([])
      store.toast(t('读取历史会话失败：{message}', { message: err instanceof Error ? err.message : String(err) }), 'danger')
    } finally {
      setHistoryBusy(false)
    }
  }

  const openHistory = async () => {
    setPickerSheet('history')
    setHistorySearch('')
    setClearConfirm(false)
    await loadHistoryList()
  }

  const loadHistorySession = async (id: string) => {
    stopActiveTurn()
    try {
      const detail = await getAssistantSession(id)
      setSessionId(detail.id)
      setSessionTitle(detail.title || t('新对话'))
      setMessages(detail.messages || [])
      if (detail.model) setSelectedModel(detail.model)
      setPickerSheet(null)
      setPendingImages([])
      setPendingFiles([])
    } catch (err) {
      store.toast(t('打开会话失败：{message}', { message: err instanceof Error ? err.message : String(err) }), 'danger')
    }
  }

  const deleteHistoryItem = async (id: string) => {
    try {
      await deleteAssistantSession(id)
      setHistoryList(prev => prev.filter(item => item.id !== id))
      if (id === sessionId) startNewChat()
    } catch (err) {
      store.toast(t('删除会话失败：{message}', { message: err instanceof Error ? err.message : String(err) }), 'danger')
    }
  }

  const clearHistory = async () => {
    try {
      const removed = await deleteAllAssistantSessions()
      setHistoryList([])
      setClearConfirm(false)
      startNewChat()
      store.toast(t('已删除 {n} 条历史会话', { n: removed }), 'success')
    } catch (err) {
      store.toast(t('清空历史失败：{message}', { message: err instanceof Error ? err.message : String(err) }), 'danger')
    }
  }

  const handlePickFiles = async (incoming: FileList | File[]) => {
    const list = Array.from(incoming)
    if (!list.length) return
    const plan = planAttachmentBatch(
      list.map(file => ({ name: file.name, size: file.size, type: file.type })),
      pendingImages.length,
      pendingFiles.length,
    )
    for (const skipped of plan.skipped) skippedToast(skipped)
    if (!plan.images.length && !plan.textFiles.length) {
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    const fileByName = new Map<string, File>()
    for (const file of list) if (!fileByName.has(file.name)) fileByName.set(file.name, file)
    setAttaching(true)
    try {
      for (const item of plan.images) {
        const file = fileByName.get(item.name)
        if (!file) continue
        try {
          const dataUrl = await prepareImage(file)
          setPendingImages(prev => (prev.length >= MAX_IMAGES ? prev : [...prev, dataUrl]))
        } catch (err) {
          store.toast(t('读取图片失败：{message}', { message: err instanceof Error ? err.message : String(err) }), 'danger')
        }
      }
      for (const item of plan.textFiles) {
        const file = fileByName.get(item.name)
        if (!file) continue
        try {
          const bytes = new Uint8Array(await file.arrayBuffer())
          let binary = false
          let text = ''
          if (bytes.includes(0)) {
            binary = true
          } else {
            try {
              text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
            } catch {
              binary = true
            }
          }
          if (!binary) {
            const normalized = normalizeTextFileContent(text)
            if (!normalized.ok) {
              if (normalized.reason === 'empty') {
                store.toast(t('「{name}」是空文件。', { name: file.name }), 'danger')
                continue
              }
              binary = true
            } else {
              text = normalized.text
            }
          }
          if (binary) text = await readFileAsBase64(file)
          const record: AssistantTextFile = {
            name: file.name,
            size: file.size,
            text,
            ...(binary ? { binary: true, mime: file.type || 'application/octet-stream' } : {}),
          }
          setPendingFiles(prev => (prev.length >= MAX_TEXT_FILES ? prev : [...prev, record]))
        } catch (err) {
          store.toast(t('读取文件失败：{message}', { message: err instanceof Error ? err.message : String(err) }), 'danger')
        }
      }
    } finally {
      setAttaching(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const resolveToolConfirm = (callId: string, run: boolean) => {
    const pending = pendingConfirmRef.current
    if (!pending || pending.callId !== callId) return
    pendingConfirmRef.current = null
    pending.resolve(run)
  }

  const stopStreaming = () => {
    abortRef.current?.abort()
    const pending = pendingConfirmRef.current
    if (pending) {
      pendingConfirmRef.current = null
      pending.resolve(false)
    }
  }

  const handleSend = async (promptText?: string) => {
    const text = (promptText ?? input).trim()
    const images = [...pendingImages]
    const files = [...pendingFiles]
    if ((!text && !images.length && !files.length) || streaming) return

    const now = Date.now()
    const userMsg: ChatMessage = {
      id: `u_${now}`,
      role: 'user',
      content: text,
      ...(images.length ? { images } : {}),
      ...(files.length ? { files } : {}),
      createdAt: now,
    }

    const nextHistory = [...messages, userMsg]
    const isFirst = messages.length === 0
    const nextTitle = isFirst
      ? (assistantTitle([userMsg]) || t('新对话')).slice(0, 40)
      : sessionTitle
    if (!promptText) setInput('')
    setPendingImages([])
    setPendingFiles([])
    if (isFirst) setSessionTitle(nextTitle)

    // A2A-CHAT-KEEPALIVE-SAVE-FIX：用户消息先展示并落库，再开始流式请求；
    // 切页/崩溃/主动停止时不至于连刚发送的问题都找不到。
    setMessages(nextHistory)
    void saveAssistantSession(
      sessionId,
      nextHistory,
      selectedModel || null,
      nextTitle,
      config?.reasoning ?? null,
    ).catch(() => {})

    const controller = new AbortController()
    abortRef.current = controller
    setStreaming(true)
    setStreamingMessageId(null)
    setLiveTools({})

    const configSnapshot = config
    const tools = mobileToolDefinitions(configSnapshot?.tools)
    const apiKey = activeKeyObj?.key || ''
    let wire: ChatMessage[] = nextHistory
    let persistWarned = false

    const persist = async (list: ChatMessage[]) => {
      try {
        await saveAssistantSession(
          sessionId,
          list,
          selectedModel || null,
          nextTitle,
          configSnapshot?.reasoning ?? null,
        )
      } catch (err) {
        if (persistWarned) return
        persistWarned = true
        store.toast(
          t('这条会话没能存进历史：{message}', { message: err instanceof Error ? err.message : String(err) }),
          'danger',
        )
      }
    }

    // 节流保存流式中的部分回答；不能等整轮结束才第一次持久化。
    let partialSavedAt = 0
    let partialSaving: Promise<void> | null = null
    const savePartial = (text: string, reasoning?: string) => {
      if (!text && !reasoning) return
      const now = Date.now()
      if (partialSaving || now - partialSavedAt < 1500) return
      partialSavedAt = now
      const partial: ChatMessage[] = [...wire, {
        id: '__streaming__', role: 'assistant', content: text,
        ...(reasoning ? { reasoning } : {}),
        model: selectedModel || undefined,
        createdAt: now,
      }]
      partialSaving = persist(partial).finally(() => { partialSaving = null })
    }

    const updateLive = (callId: string, state: LiveToolState | null) => {
      setLiveTools(prev => {
        if (!state) {
          if (!(callId in prev)) return prev
          const next = { ...prev }
          delete next[callId]
          return next
        }
        return { ...prev, [callId]: state }
      })
    }

    try {
      setMessages(wire)
      let round = 0
      while (!controller.signal.aborted) {
        if (round >= MAX_TOOL_ROUNDS) {
          const notice: ChatMessage = {
            id: `notice_${Date.now().toString(36)}`,
            role: 'assistant',
            content: t('这一轮来回已达 {n} 次上限，我先停下等你指示（可以换个说法，或拆成几步让我做）。', { n: MAX_TOOL_ROUNDS }),
            model: selectedModel || undefined,
            createdAt: Date.now(),
          }
          wire = [...wire, notice]
          setMessages(wire)
          await persist(wire)
          break
        }
        round += 1
        const assistantId = `a_${Date.now().toString(36)}_${round}`
        const assistantPlaceholder: ChatMessage = {
          id: assistantId,
          role: 'assistant',
          content: '',
          reasoning: '',
          model: selectedModel || undefined,
          createdAt: Date.now(),
        }
        setStreamingMessageId(assistantId)
        setMessages([...wire, assistantPlaceholder])

        let accContent = ''
        let accReasoning = ''
        let calls: ToolCallRecord[] = []
        try {
          await streamAssistantChat({
            apiKey,
            messages: wire,
            model: selectedModel || null,
            reasoning: configSnapshot?.reasoning || null,
            tools,
            signal: controller.signal,
            onEvent: event => {
              if (event.type === 'delta') {
                if (event.content) accContent += event.content
                if (event.reasoning) accReasoning += event.reasoning
                savePartial(accContent, accReasoning)
                setMessages(prev =>
                  prev.map(m =>
                    m.id === assistantId
                      ? { ...m, content: accContent, reasoning: accReasoning }
                      : m,
                  ),
                )
              } else if (event.type === 'toolCalls') {
                calls = event.calls
              }
            },
          })
        } catch (err) {
          if (controller.signal.aborted) break
          const errMsg = err instanceof Error ? err.message : t('请求失败')
          setStreamingMessageId(null)
          const failedText = accContent ? `${accContent}\n\n[${errMsg}]` : `${t('请求失败')}：${errMsg}`
          const failedMessage: ChatMessage = {
            id: assistantId,
            role: 'assistant',
            content: failedText,
            ...(accReasoning ? { reasoning: accReasoning } : {}),
            model: selectedModel || undefined,
            createdAt: Date.now(),
          }
          wire = [...wire, failedMessage]
          setMessages(wire)
          break
        } finally {
          // A2A-CHAT-KEEPALIVE-SAVE-FIX：等待最后一次节流保存，避免延迟响应覆盖最终回答。
          if (partialSaving) await partialSaving
        }
        setStreamingMessageId(null)

        const assistantMsg: ChatMessage = {
          id: assistantId,
          role: 'assistant',
          content: accContent || (calls.length ? '' : t('已完成响应')),
          reasoning: accReasoning || undefined,
          model: selectedModel || undefined,
          ...(calls.length ? { toolCalls: calls } : {}),
          createdAt: Date.now(),
        }
        wire = [...wire, assistantMsg]
        if (calls.length) {
          setLiveTools(prev => {
            const next = { ...prev }
            for (const call of calls) next[call.id] = { state: 'running' }
            return next
          })
        }
        setMessages(wire)
        await persist(wire)
        if (!calls.length) break

        type CollectedTool = {
          call: ToolCallRecord
          content: string
          outcome?: ToolOutcome
          images?: AssistantImageAsset[]
        }
        const collected: CollectedTool[] = []
        let stopped = false

        for (const call of calls) {
          if (controller.signal.aborted || stopped) {
            updateLive(call.id, { state: 'cancelled' })
            collected.push({
              call,
              content: '用户已停止，未执行这次操作。',
              outcome: { state: 'cancelled' },
            })
            continue
          }

          const tool = runtimeToolById(call.name)
          const args = parseToolArguments(call.arguments)
          const decision = classifyToolCall({
            tool: tool ? { id: tool.id, kind: tool.kind } : null,
            enabled: configSnapshot?.tools,
            executable: MOBILE_EXECUTABLE_TOOL_IDS,
            mode: configSnapshot?.mode,
            args,
          })

          if (decision.action === 'fail') {
            const meta = mobileToolById(call.name)
            const label = meta ? t(meta.label) : (tool?.label || call.name)
            let error: string
            let content: string
            if (decision.code === 'unknown') {
              error = t('未知工具「{name}」：它在设置里可能刚被取消勾选，或这一版助手还不认识它。', { name: call.name })
              content = `未知工具 ${call.name}，未执行。`
            } else if (decision.code === 'not_executable') {
              error = t('该工具在当前版本不可用，未执行。')
              content = error
            } else {
              error = t('工具「{name}」未获授权，未执行。', { name: label })
              content = error
            }
            updateLive(call.id, { state: 'failed', detail: '', error })
            collected.push({ call, content, outcome: { state: 'failed', error } })
            continue
          }

          if (!tool) {
            const error = t('未知工具「{name}」：它在设置里可能刚被取消勾选，或这一版助手还不认识它。', { name: call.name })
            updateLive(call.id, { state: 'failed', detail: '', error })
            collected.push({ call, content: `未知工具 ${call.name}，未执行。`, outcome: { state: 'failed', error } })
            continue
          }

          if (decision.action === 'confirm') {
            const plan = toolPlanFor(tool, args)
            updateLive(call.id, { state: 'confirm', plan })
            const run = await new Promise<boolean>(resolve => {
              pendingConfirmRef.current = { callId: call.id, resolve }
            })
            if (controller.signal.aborted) {
              updateLive(call.id, { state: 'cancelled' })
              collected.push({
                call,
                content: '用户已停止，未执行这次操作。',
                outcome: { state: 'cancelled' },
              })
              stopped = true
              continue
            }
            if (!run) {
              updateLive(call.id, { state: 'cancelled' })
              collected.push({
                call,
                content: '用户取消了这次操作，没有做任何改动。',
                outcome: { state: 'cancelled' },
              })
              continue
            }
          }

          const auto = decision.action === 'run' ? decision.auto : false
          updateLive(call.id, { state: 'running', ...(auto ? { auto: true } : {}) })
          try {
            const contextMessages = [
              ...wire,
              ...collected
                .filter(item => item.images?.length)
                .map(item => ({ role: 'tool', images: item.images })),
            ]
            const context: MobileToolContext = {
              session: sessionId,
              images: assistantImageContext(contextMessages),
              files: assistantFileContext(wire),
              confirmed: true,
              apiKey: apiKey || undefined,
              apiKeyName: activeKeyObj?.name,
              signal: controller.signal,
            }
            const result = await tool.run(args, context)
            updateLive(call.id, {
              state: 'done',
              summary: result.summary,
              detail: result.text,
              ...(result.images?.length ? { images: result.images } : {}),
              ...(auto ? { auto: true } : {}),
            })
            collected.push({
              call,
              content: result.text,
              ...(result.images?.length ? { images: result.images } : {}),
              outcome: { state: 'done', summary: result.summary, ...(auto ? { auto: true } : {}) },
            })
          } catch (err) {
            if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
              updateLive(call.id, { state: 'cancelled' })
              collected.push({
                call,
                content: '用户已停止，未继续执行这次操作。',
                outcome: { state: 'cancelled' },
              })
              stopped = true
              continue
            }
            const message = errorText(err)
            updateLive(call.id, { state: 'failed', error: message, ...(auto ? { auto: true } : {}) })
            collected.push({
              call,
              content: t('工具执行失败：{message}', { message }),
              outcome: { state: 'failed', error: message },
            })
          }
        }

        const stamp = Date.now()
        const toolMessages: ChatMessage[] = collected.map((item, index) => ({
          id: `t_${stamp.toString(36)}_${round}_${index}`,
          role: 'tool',
          toolCallId: item.call.id,
          content: item.content,
          ...(item.images?.length ? { images: item.images } : {}),
          ...(item.outcome ? { outcome: item.outcome } : {}),
          createdAt: stamp,
        }))
        wire = [...wire, ...toolMessages]
        setMessages(wire)
        setLiveTools({})
        await persist(wire)
        if (stopped || controller.signal.aborted) break
      }

      if (!controller.signal.aborted) {
        await persist(wire)
        if (apiKey && wire.some(message => message.role === 'assistant' && message.content)) {
          void summarizeAssistantSession(sessionId, apiKey)
            .then(summary => {
              if (!summary?.title) return
              setSessionTitle(summary.title)
              setHistoryList(prev =>
                prev.map(item => (item.id === sessionId ? { ...item, ...summary } : item)),
              )
            })
            .catch(err => {
              if (err instanceof DOMException && err.name === 'AbortError') return
              store.toast(
                t('标题总结失败：{message}', { message: err instanceof Error ? err.message : String(err) }),
                'danger',
              )
            })
        }
      }
    } finally {
      if (pendingConfirmRef.current) pendingConfirmRef.current = null
      setStreaming(false)
      setStreamingMessageId(null)
      setLiveTools({})
      abortRef.current = null
    }
  }

  const handleFork = async (messageId: string) => {
    if (streaming) return
    stopActiveTurn()
    try {
      await saveAssistantSession(
        sessionId,
        messages,
        selectedModel || null,
        sessionTitle || t('新对话'),
        config?.reasoning ?? null,
      )
      const detail = await forkAssistantSession(sessionId, messageId)
      setSessionId(detail.id)
      setSessionTitle(detail.title || t('新对话'))
      setMessages(detail.messages || [])
      if (detail.model) setSelectedModel(detail.model)
      setPickerSheet(null)
      store.toast(t('已从这条消息分叉为新对话'), 'success')
    } catch (err) {
      store.toast(
        t('分叉会话失败：{message}', { message: err instanceof Error ? err.message : String(err) }),
        'danger',
      )
    }
  }

  const handleImageGenerate = async (input: AssistantImageInput): Promise<boolean> => {
    const apiKey = activeKeyObj?.key || ''
    if (!apiKey) {
      store.toast(t('请先选择一把 API Key'), 'danger')
      return false
    }
    const toolId = input.mode === 'edit' ? 'edit_images' : 'generate_images'
    const toolMeta = mobileToolById(toolId)
    if (config?.tools?.[toolId] === false) {
      store.toast(
        t('工具「{name}」未获授权，未执行。', { name: toolMeta ? t(toolMeta.label) : toolId }),
        'danger',
      )
      return false
    }
    const isFirst = messages.length === 0
    const title = isFirst ? (input.prompt.slice(0, 22) || t('新对话')) : sessionTitle
    if (isFirst) setSessionTitle(title)

    const now = Date.now()
    const callId = `img_${now.toString(36)}`
    const args: Record<string, unknown> = {
      prompt: input.prompt,
      model: input.model,
      n: input.n,
    }
    if (input.size) args.size = input.size
    if (input.quality) args.quality = input.quality
    if (input.mode === 'edit') args.images = input.images.map((_, index) => `attachment:${index + 1}`)

    const request: AssistantImageRequest = {
      prompt: input.prompt,
      model: input.model,
      n: input.n,
      ...(input.size ? { size: input.size } : {}),
      ...(input.quality ? { quality: input.quality } : {}),
      ...(input.mode === 'edit'
        ? { images: input.images.map(image_url => ({ image_url })) }
        : {}),
    }
    const callMsg: ChatMessage = {
      id: `a_${now + 1}`,
      role: 'assistant',
      content: '',
      toolCalls: [{ id: callId, name: toolId, arguments: JSON.stringify(args) }],
      model: selectedModel || undefined,
      createdAt: now,
    }
    const pendingMessages = [...messages, callMsg]
    setMessages(pendingMessages)

    try {
      await saveAssistantSession(
        sessionId,
        pendingMessages,
        selectedModel || null,
        title,
        config?.reasoning ?? null,
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const failed: ChatMessage = {
        id: `t_${Date.now()}`,
        role: 'tool',
        toolCallId: callId,
        content: t('工具执行失败：{message}', { message }),
        outcome: { state: 'failed', error: message },
        createdAt: Date.now(),
      }
      setMessages([...pendingMessages, failed])
      store.toast(t('工具执行失败：{message}', { message }), 'danger')
      return false
    }

    try {
      const options = { session: sessionId, request, apiKey, confirmed: true }
      const assets = input.mode === 'edit'
        ? await editAssistantImages(options)
        : await generateAssistantImages(options)
      const summary = t('已生成 {n} 张图片', { n: assets.length })
      const resultMsg: ChatMessage = {
        id: `t_${Date.now() + 1}`,
        role: 'tool',
        toolCallId: callId,
        content: JSON.stringify({
          data: assets.map(image => ({ ...image, ref: `assistant-image:${image.id}` })),
          displayed: true,
        }),
        images: assets,
        outcome: { state: 'done', summary },
        createdAt: Date.now(),
      }
      const finalMessages = [...pendingMessages, resultMsg]
      setMessages(finalMessages)
      try {
        await saveAssistantSession(
          sessionId,
          finalMessages,
          selectedModel || null,
          title,
          config?.reasoning ?? null,
        )
      } catch (err) {
        store.toast(
          t('这条会话没能存进历史：{message}', { message: err instanceof Error ? err.message : String(err) }),
          'danger',
        )
      }
      store.toast(summary, 'success')
      return true
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const failed: ChatMessage = {
        id: `t_${Date.now() + 2}`,
        role: 'tool',
        toolCallId: callId,
        content: t('工具执行失败：{message}', { message }),
        outcome: { state: 'failed', error: message },
        createdAt: Date.now(),
      }
      const finalMessages = [...pendingMessages, failed]
      setMessages(finalMessages)
      void saveAssistantSession(
        sessionId,
        finalMessages,
        selectedModel || null,
        title,
        config?.reasoning ?? null,
      ).catch(() => {})
      store.toast(t('工具执行失败：{message}', { message }), 'danger')
      return false
    }
  }

  return (
    <CommonScaffold
      title={sessionTitle}
      onBack={navTabs.includes('chat') ? undefined : () => store.returnFromSubPage()}
      noScrollPadding
      actions={
        <>
          <TonalIconButton icon='sliders' onClick={() => setPickerSheet('settings')} title={t('助手设置')} />
          <TonalIconButton icon='history' onClick={() => void openHistory()} title={t('历史会话')} />
          <TonalIconButton icon='plus' label={t('新对话')} primary onClick={startNewChat} />
        </>
      }
    >
      {/* 顶部紧凑胶囊：模型选择 + API Key 选择 + 图片生成 */}
      <div
        style={{
          flex: 'none',
          padding: '0 16px 10px',
          display: 'grid',
          gridTemplateColumns: '1.2fr 0.9fr auto',
          gap: 8,
        }}
      >
        <button
          type='button'
          className='fc-btn is-pill'
          style={{
            height: 36,
            padding: '0 12px',
            background: 'var(--fc-card)',
            justifyContent: 'space-between',
            fontSize: 12.5,
          }}
          onClick={() => setPickerSheet('model')}
        >
          <span
            className='fc-mono'
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {selectedModel || t('选择模型')}
          </span>
          <GlyphIcon name='chevron-down' size={14} />
        </button>

        <button
          type='button'
          className='fc-btn is-pill'
          style={{
            height: 36,
            padding: '0 12px',
            background: 'var(--fc-card)',
            justifyContent: 'space-between',
            fontSize: 12.5,
          }}
          onClick={() => setPickerSheet('key')}
        >
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {activeKeyObj?.name || (keys.length === 0 ? t('免密/默认 Key') : t('选择 Key'))}
          </span>
          <GlyphIcon name='chevron-down' size={14} />
        </button>

        <button
          type='button'
          className='fc-btn is-tonal is-pill'
          style={{ height: 36, width: 36, padding: 0, justifyContent: 'center' }}
          title={t('生成图片')}
          aria-label={t('生成图片')}
          onClick={() => setPickerSheet('image')}
        >
          <GlyphIcon name='image' size={16} />
        </button>
      </div>

      {/* 消息滚动流 */}
      <div
        ref={listRef}
        className='fc-chat-list'
        style={{
          flex: 1,
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          padding: '6px 16px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {replayItems.length === 0 ? (
          <div
            style={{
              margin: 'auto 0',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 14,
              padding: '20px 8px',
            }}
          >
            <span className='fc-icon-badge' style={{ width: 52, height: 52 }}>
              <GlyphIcon name='spark' size={24} />
            </span>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{t('直接与网关模型对话')}</div>
              <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', marginTop: 4 }}>
                {t('走真实网关转发链路，可随时测试模型响应与质量')}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
              {QUICK_PROMPTS.map((q, idx) => (
                <button
                  key={idx}
                  type='button'
                  className='fc-record-card is-clickable'
                  style={{
                    border: 'none',
                    textAlign: 'left',
                    padding: '12px 16px',
                    fontSize: 13,
                    fontWeight: 600,
                    color: 'var(--fc-text)',
                  }}
                  onClick={() => void handleSend(q)}
                >
                  {t(q)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          replayItems.map(item => {
            if (item.kind === 'user') {
              return (
                <div
                  key={`user-${item.id}`}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: 4,
                  }}
                >
                  <div
                    style={{
                      maxWidth: '86%',
                      padding: '12px 15px',
                      borderRadius: 20,
                      borderBottomRightRadius: 6,
                      background: 'var(--fc-primary)',
                      color: 'var(--fc-on-primary)',
                      boxShadow: 'var(--fc-shadow-card)',
                      fontSize: 14,
                      lineHeight: 1.55,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    {item.images.length ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {item.images.map((url, index) => (
                          <img
                            key={`${index}-${url.slice(0, 24)}`}
                            src={url}
                            alt={t('图片 {n}', { n: index + 1 })}
                            loading='lazy'
                            decoding='async'
                            style={{
                              maxWidth: 120,
                              maxHeight: 120,
                              borderRadius: 10,
                              objectFit: 'cover',
                              display: 'block',
                              background: 'rgba(255,255,255,0.15)',
                            }}
                          />
                        ))}
                      </div>
                    ) : null}
                    {item.files.length ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {item.files.map((file, index) => (
                          <span
                            key={`${file.name}-${index}`}
                            className='fc-chip'
                            style={{ maxWidth: '100%', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <GlyphIcon name='file' size={12} />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {file.name}
                            </span>
                            <span style={{ opacity: 0.8 }}>{formatFileSize(file.size)}</span>
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {item.text ? (
                      <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{item.text}</div>
                    ) : null}
                  </div>
                </div>
              )
            }
            if (item.kind === 'tool') {
              return (
                <div key={`tool-${item.id}`} style={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <AssistantToolCard
                    item={item}
                    onConfirm={run => resolveToolConfirm(item.call.id, run)}
                    confirmDisabled={false}
                  />
                </div>
              )
            }
            if (item.kind === 'images') {
              return (
                <div key={`images-${item.id}`} style={{ maxWidth: '92%' }}>
                  <AssistantImageGrid images={item.images} />
                </div>
              )
            }
            return (
              <div
                key={`bot-${item.id}`}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 4,
                }}
              >
                <div
                  style={{
                    maxWidth: '86%',
                    padding: '12px 15px',
                    borderRadius: 20,
                    borderBottomLeftRadius: 6,
                    background: 'var(--fc-card)',
                    color: 'var(--fc-text)',
                    boxShadow: 'var(--fc-shadow-card)',
                    fontSize: 14,
                    lineHeight: 1.55,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {item.reasoning ? (
                    <details
                      style={{
                        marginBottom: 8,
                        padding: '8px 10px',
                        borderRadius: 12,
                        background: 'var(--fc-block)',
                        color: 'var(--fc-text-secondary)',
                        fontSize: 12,
                      }}
                    >
                      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                        {t('思考过程')}
                      </summary>
                      <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{item.reasoning}</div>
                    </details>
                  ) : null}
                  {item.text || (item.streaming ? t('思考中…') : '')}
                </div>

                {!item.streaming && (item.text || item.reasoning) ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {item.text ? (
                      <button
                        type='button'
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--fc-text-tertiary)',
                          fontSize: 11.5,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 6px',
                          cursor: 'pointer',
                        }}
                        onClick={async () => {
                          await copyText(item.text)
                          store.toast(t('已复制回复内容'), 'success')
                        }}
                      >
                        <GlyphIcon name='copy' size={12} />
                        <span>{t('复制')}</span>
                      </button>
                    ) : null}
                    <button
                      type='button'
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--fc-text-tertiary)',
                        fontSize: 11.5,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '2px 6px',
                        cursor: 'pointer',
                      }}
                      onClick={() => void handleFork(item.id)}
                    >
                      <GlyphIcon name='route' size={12} />
                      <span>{t('分叉')}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })
        )}
      </div>

      {/* 底部输入栏 */}
      <div
        className='fc-chat-composer-wrap'
        style={{
          flex: 'none',
          padding: navTabs.includes('chat')
            ? '6px 16px calc(var(--fc-safe-bottom) + 84px)'
            : '6px 16px max(var(--fc-safe-bottom), 14px)',
          background: 'var(--fc-page)',
        }}
      >
        <input
          ref={fileInputRef}
          type='file'
          accept='*/*'
          multiple
          style={{ display: 'none' }}
          onChange={e => void handlePickFiles(e.currentTarget.files || [])}
        />

        {pendingImages.length || pendingFiles.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
            {pendingImages.length ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {pendingImages.map((src, index) => (
                  <div
                    key={`${index}-${src.slice(0, 24)}`}
                    style={{
                      position: 'relative',
                      width: 54,
                      height: 54,
                      borderRadius: 10,
                      overflow: 'hidden',
                      border: '1px solid var(--fc-border)',
                    }}
                  >
                    <img
                      src={src}
                      alt={t('图片 {n}', { n: index + 1 })}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                    <button
                      type='button'
                      aria-label={t('移除图片 {n}', { n: index + 1 })}
                      onClick={() => setPendingImages(prev => prev.filter((_, idx) => idx !== index))}
                      style={{
                        position: 'absolute',
                        top: 2,
                        right: 2,
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        border: 'none',
                        background: 'rgba(0,0,0,0.65)',
                        color: '#fff',
                        fontSize: 12,
                        lineHeight: '18px',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            {pendingFiles.length ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {pendingFiles.map((file, index) => (
                  <span
                    key={`${file.name}-${index}`}
                    className='fc-chip'
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%' }}
                  >
                    <GlyphIcon name='file' size={12} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {file.name}
                    </span>
                    <span style={{ opacity: 0.8 }}>{formatFileSize(file.size)}</span>
                    <button
                      type='button'
                      aria-label={t('移除文件')}
                      onClick={() => setPendingFiles(prev => prev.filter((_, idx) => idx !== index))}
                      style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0, fontSize: 14 }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div
          style={{
            height: 48,
            borderRadius: 9999,
            background: 'var(--fc-card)',
            boxShadow: 'var(--fc-shadow-card)',
            padding: '4px 6px 4px 8px',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <button
            type='button'
            disabled={streaming || attaching}
            aria-label={t('添加图片或文件')}
            title={t('添加图片或文件')}
            onClick={() => fileInputRef.current?.click()}
            style={{
              width: 34,
              height: 34,
              borderRadius: 9999,
              border: 'none',
              background: 'transparent',
              color: 'var(--fc-text-secondary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: streaming || attaching ? 'not-allowed' : 'pointer',
              flexShrink: 0,
              opacity: streaming || attaching ? 0.45 : 1,
            }}
          >
            <GlyphIcon name='paperclip' size={16} />
          </button>
          <input
            type='text'
            value={input}
            onChange={e => setInput(e.target.value)}
            onPaste={e => {
              const files = e.clipboardData?.files
              if (files && files.length) {
                e.preventDefault()
                void handlePickFiles(files)
              }
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void handleSend()
              }
            }}
            placeholder={t('发送消息…')}
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              fontSize: 14,
              color: 'var(--fc-text)',
            }}
          />
          {streaming ? (
            <button
              type='button'
              onPointerDown={e => e.preventDefault()}
              onClick={stopStreaming}
              style={{
                width: 38,
                height: 38,
                borderRadius: 9999,
                border: 'none',
                background: 'var(--fc-danger)',
                color: '#ffffff',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
              }}
              aria-label={t('停止')}
            >
              <GlyphIcon name='stop' size={16} />
            </button>
          ) : (
            <button
              type='button'
              disabled={(!input.trim() && !pendingImages.length && !pendingFiles.length) || attaching}
              onPointerDown={e => e.preventDefault()}
              onClick={() => void handleSend()}
              style={{
                width: 38,
                height: 38,
                borderRadius: 9999,
                border: 'none',
                background:
                  input.trim() || pendingImages.length || pendingFiles.length
                    ? 'var(--fc-primary)'
                    : 'var(--fc-inset)',
                color:
                  input.trim() || pendingImages.length || pendingFiles.length
                    ? 'var(--fc-on-primary)'
                    : 'var(--fc-text-tertiary)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor:
                  (!input.trim() && !pendingImages.length && !pendingFiles.length) || attaching
                    ? 'not-allowed'
                    : 'pointer',
                flexShrink: 0,
                transition: 'background 160ms ease',
              }}
              aria-label={t('发送')}
            >
              <GlyphIcon name='send' size={16} />
            </button>
          )}
        </div>
      </div>

      {/* 历史会话抽屉 */}
      <BottomSheet
        open={pickerSheet === 'history'}
        title={t('历史对话')}
        onClose={() => setPickerSheet(null)}
        fixedHeader={
          <SearchField
            inSheet
            value={historySearch}
            onChange={setHistorySearch}
            placeholder={t('筛选历史标题…')}
          />
        }
      >
        {historyList.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 12 }}>
            {clearConfirm ? (
              <div
                className='fc-common-card'
                style={{ gap: 8, padding: 12, borderRadius: 14, background: 'var(--fc-card)' }}
              >
                <div style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                  {t('将永久删除当前列表里的 {n} 条历史会话及关联图片记录。', { n: historyList.length })}
                </div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    onClick={() => setClearConfirm(false)}
                  >
                    {t('取消')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-danger is-sm is-pill'
                    onClick={() => void clearHistory()}
                  >
                    {t('确认清空')}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type='button'
                  className='fc-btn is-danger is-sm is-pill'
                  onClick={() => setClearConfirm(true)}
                >
                  <GlyphIcon name='trash' size={13} />
                  <span>{t('清空全部')}</span>
                </button>
              </div>
            )}
          </div>
        ) : null}
        {historyBusy && historyList.length === 0 ? (
          <EmptyBlock icon='history' title={t('加载中…')} />
        ) : filteredHistory.length === 0 ? (
          <EmptyBlock
            icon='history'
            title={historyList.length ? t('没有匹配的历史对话') : t('暂无保存的历史对话')}
          />
        ) : (
          filteredHistory.map(item => (
            <RecordCard key={item.id} onClick={() => void loadHistorySession(item.id)}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 14.5,
                      fontWeight: 700,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.title || t('未命名对话')}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
                    {item.model || t('默认模型')} · {formatRelativeTime(item.updatedAt)}
                  </div>
                </div>
                <button
                  type='button'
                  className='fc-btn is-danger is-sm is-pill'
                  aria-label={t('删除')}
                  onClick={async e => {
                    e.stopPropagation()
                    await deleteHistoryItem(item.id)
                  }}
                >
                  <GlyphIcon name='trash' size={14} />
                </button>
              </div>
            </RecordCard>
          ))
        )}
      </BottomSheet>

      {/* 模型选择抽屉 */}
      <BottomSheet
        open={pickerSheet === 'model'}
        title={t('选择对话模型')}
        onClose={() => setPickerSheet(null)}
        fixedHeader={
          <SearchField
            inSheet
            value={modelSearch}
            onChange={setModelSearch}
            placeholder={t('搜索模型 ID 或提供商…')}
          />
        }
      >
        {filteredModels.length === 0 ? (
          <EmptyBlock icon='cube' title={t('没有找到可用模型')} />
        ) : (
          modelGroups.map(group => (
            <div key={`group-${group.key}`} className='fc-chat-model-group'>
              <SectionHeader title={`${group.label} · ${t('{n} 个模型', { n: group.items.length })}`} />
              <ListGroup>
                {group.items.map((m, idx) => {
                  const id = m.id || `m-${idx}`
                  const active = isChatModelSelected(m, selectedModel)
                  return (
                    <ListItem
                      key={`${m.provider}-${id}`}
                      leading={<ProviderAvatar provider={m.provider} label={m.providerLabel || group.label} size={34} />}
                      title={id}
                      subtitle={m.name || undefined}
                      trailing={(active || m.routingGroup) ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {m.routingGroup ? <TonalChip>{t('路由分组')}</TonalChip> : null}
                          {active ? <TonalChip tone='primary'>{t('当前')}</TonalChip> : null}
                        </span>
                      ) : null}
                      onClick={() => {
                        setSelectedModel(id)
                        void applyConfig({ model: id })
                        setPickerSheet(null)
                      }}
                    />
                  )
                })}
              </ListGroup>
            </div>
          ))
        )}
      </BottomSheet>

      {/* API Key 选择抽屉 */}
      <BottomSheet
        open={pickerSheet === 'key'}
        title={t('选择调用 Key')}
        onClose={() => setPickerSheet(null)}
      >
        {keys.length === 0 ? (
          <EmptyBlock
            icon='key'
            title={t('当前网关未配置 API Key')}
            description={t('若网关开启了调用鉴权，请先在「转发 → Key」中创建一把 API Key')}
          />
        ) : (
          <ListGroup>
            {keys.map(k => {
              const active = k.id === activeKeyObj?.id
              return (
                <ListItem
                  key={k.id}
                  icon='key'
                  title={k.name || t('未命名 Key')}
                  subtitle={k.masked || k.key || ''}
                  trailing={active ? <TonalChip tone='primary'>{t('当前')}</TonalChip> : null}
                  onClick={() => {
                    if (k.id) {
                      setSelectedKeyId(k.id)
                      void applyConfig({ apiKeyId: k.id })
                    }
                    setPickerSheet(null)
                  }}
                />
              )
            })}
          </ListGroup>
        )}
      </BottomSheet>

      <AssistantSettingsSheet
        open={pickerSheet === 'settings'}
        onClose={() => setPickerSheet(null)}
        config={config}
        currentModel={selectedModel}
        currentKeyLabel={activeKeyObj?.name || (keys.length === 0 ? t('免密/默认 Key') : t('选择 Key'))}
        onPickModel={() => setPickerSheet('model')}
        onPickKey={() => setPickerSheet('key')}
        onSaved={saved => {
          setConfig(saved)
          if (saved.model !== undefined) setSelectedModel(saved.model || '')
          if (saved.apiKeyId) setSelectedKeyId(saved.apiKeyId)
        }}
      />

      <AssistantImageSheet
        open={pickerSheet === 'image'}
        onClose={() => setPickerSheet(null)}
        models={models}
        apiKeyReady={Boolean(activeKeyObj?.key)}
        onSubmit={handleImageGenerate}
      />
    </CommonScaffold>
  )
}
