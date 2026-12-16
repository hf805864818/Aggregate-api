/**
 * 手机端助手工具调用的纯逻辑（不依赖 React / DOM / 网络，node --test 直接覆盖）。
 *
 * 职责边界：
 *   · 从勾选表组装 OpenAI tools 定义（只发已启用且在手机可执行的工具）；
 *   · 宽松解析模型给出的工具参数；
 *   · 判定一次工具调用该「直接执行 / 先确认 / 拒绝」，口径与桌面端
 *     assistant-chat-loop.ts 一致（read 自动执行；write / run 在 confirm
 *     模式下先确认、full 模式下直接执行；实时余额刷新按改动类处理）。
 */

export type ToolKind = 'read' | 'write' | 'run'

export type PermissionMode = 'confirm' | 'full'

export type ToolPlan = {
  lead: string
  table?: { head: string[]; rows: string[][] }
  note?: string
}

export type OpenAiToolDefinition = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export type ToolDefinitionSource = {
  id: string
  desc: string
  params: Record<string, unknown>
}

export type ToolCallFailureCode = 'unknown' | 'denied' | 'not_executable'

export type ToolCallDecision =
  | { action: 'fail'; code: ToolCallFailureCode }
  | { action: 'run'; auto: boolean }
  | { action: 'confirm' }

export type ToolCallPolicyInput = {
  tool: { id: string; kind: ToolKind } | null | undefined
  enabled: Record<string, boolean> | null | undefined
  executable?: readonly string[] | ReadonlySet<string> | null
  mode?: PermissionMode | string | null
  args?: Record<string, unknown> | null
}

export function normalizePermissionMode(mode: unknown): PermissionMode {
  return mode === 'full' ? 'full' : 'confirm'
}

/** 勾选表按严格 true 判授权（与桌面端 `=== true` 一致；缺键/未加载不放行）。 */
export function isToolEnabled(
  enabled: Record<string, boolean> | null | undefined,
  id: string,
): boolean {
  return enabled?.[id] === true
}

export function isToolExecutable(
  executable: readonly string[] | ReadonlySet<string> | null | undefined,
  id: string,
): boolean {
  if (!executable) return true
  if (executable instanceof Set) return executable.has(id)
  return (executable as readonly string[]).includes(id)
}

/**
 * 按勾选表组装 OpenAI tools 数组。顺序保持传入的工具顺序（= 设置页清单顺序），
 * 未勾选 / 不在可执行清单里的工具直接跳过、不下发。
 */
export function buildToolDefinitions<T extends ToolDefinitionSource>(
  tools: readonly T[],
  enabled: Record<string, boolean> | null | undefined,
  executable?: readonly string[] | ReadonlySet<string> | null,
): OpenAiToolDefinition[] {
  const result: OpenAiToolDefinition[] = []
  for (const tool of tools) {
    if (!isToolEnabled(enabled, tool.id)) continue
    if (!isToolExecutable(executable, tool.id)) continue
    result.push({
      type: 'function',
      function: {
        name: tool.id,
        description: tool.desc,
        parameters: tool.params,
      },
    })
  }
  return result
}

/** 工具参数的宽松解析（模型偶尔给出不合法 JSON：给个空对象让它自己从报错里学）。 */
export function parseToolArguments(raw: string): Record<string, unknown> {
  const text = String(raw || '').trim()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

/** 只读工具里唯一需要确认的特例：实时余额刷新会请求上游，并可能触发自动禁用规则。 */
export function isReadOnlyToolAutoAllowed(id: string, kind: ToolKind, args: Record<string, unknown>): boolean {
  if (kind !== 'read') return false
  if (id === 'list_account_balance' && args.refresh === true) return false
  return true
}

export function classifyToolCall(input: ToolCallPolicyInput): ToolCallDecision {
  const { tool, enabled, executable, mode, args } = input
  if (!tool) return { action: 'fail', code: 'unknown' }
  if (!isToolEnabled(enabled, tool.id)) return { action: 'fail', code: 'denied' }
  if (!isToolExecutable(executable, tool.id)) return { action: 'fail', code: 'not_executable' }
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  if (isReadOnlyToolAutoAllowed(tool.id, tool.kind, safeArgs)) {
    return { action: 'run', auto: false }
  }
  if (normalizePermissionMode(mode) === 'full') return { action: 'run', auto: true }
  return { action: 'confirm' }
}
