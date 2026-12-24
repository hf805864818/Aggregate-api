import type { Translate } from '../../../ui-shared/assistant-read-types'
import {
  conditionText,
  fieldLabel,
  isModelField,
  modeLabel,
  operatorLabel,
  operators,
  uid,
  type GatewayBlocks,
  type PromptCondition,
  type PromptConfig,
  type PromptConfigView,
  type PromptContent,
  type PromptContentView,
  type PromptField,
  type PromptMode,
  type PromptPreview,
  type PromptProviderOption,
  type PromptRule,
  type PromptRuleView,
  type PromptSample,
  type PromptView,
} from '../../../ui-shared/settings-prompt-types'

/**
 * 手机端「系统提示词」纯逻辑（不依赖 React / DOM / client）。
 *
 * 口径直接对齐桌面 `ui-shared/settings-prompt-*.tsx` 与服务端
 * `server/src/server/core/prompt/rules.rs`：
 *   · 捕获徽标 = 兜底非透传，或任一启用且条件值非空、动作非透传的规则；
 *   · 草稿校验先挡明显非法项（空条件值、供应商/客户端操作符、数量上限、1 MiB 正文），
 *     复杂正则等仍交给服务端返回可读 400；
 *   · 正文保存保留桌面 `PromptBodyDialog` 的「未改动内置正文仍保存空串」语义，
 *     避免一次打开就把内置默认固化成 inline 覆盖；
 *   · 网关自带提示词三段与官方原文逐段比较，相同段提交空串（服务端语义 = 清掉覆盖），
 *     「恢复官方原文」走 `null`。
 */

export const PROMPT_FIELDS: readonly PromptField[] = ['provider', 'client', 'model', 'upstream_model']
export const PROMPT_MODES: readonly PromptMode[] = ['custom', 'append', 'passthrough']

/** 规则卡片折叠时的条件摘要：长列表只保留前几项与总数，完整值仍在展开区显示。 */
export function conditionSummaryText(
  condition: PromptCondition,
  view: PromptView,
  t: Translate,
  maxVisibleValues = 4,
): string {
  const values = condition.values || []
  if (values.length === 0 || isModelField(condition.field) || values.length <= maxVisibleValues) {
    return conditionText(condition, view, t)
  }
  const options = condition.field === 'provider' ? view.providers : view.clients
  const labels = values.map(value => options.find(option => option.id === value)?.label || value)
  const shown = labels.slice(0, maxVisibleValues).join('、')
  return `${fieldLabel(condition.field, t)} ${operatorLabel(condition.op, t)} ${shown}… · ${t('共 {n} 个', { n: values.length })}`
}

/** 条件摘要外是否还有未展开的条件；用于「+N」提示而不是塞进长文本。 */
export function hiddenConditionCount(conditions: readonly PromptCondition[], maxVisibleConditions = 2): number {
  return Math.max(0, conditions.length - maxVisibleConditions)
}
export const GATEWAY_FIELDS = ['identity', 'stable', 'dynamic'] as const

export type PromptLimits = Pick<PromptView, 'maxRules' | 'maxConditions' | 'maxValues' | 'maxTextBytes'>

export type PromptValidationCode =
  | 'ruleIdInvalid'
  | 'ruleNameTooLong'
  | 'ruleNameControl'
  | 'ruleLimitReached'
  | 'ruleNoConditions'
  | 'ruleTooManyConditions'
  | 'conditionIdInvalid'
  | 'conditionDuplicateId'
  | 'conditionOperatorInvalid'
  | 'conditionValueRequired'
  | 'conditionValueWhitespace'
  | 'conditionValueTooLong'
  | 'conditionValueControl'
  | 'conditionValueInvalid'
  | 'conditionValueDuplicate'
  | 'conditionTooManyValues'
  | 'conditionModelTooManyValues'
  | 'promptTextTooLarge'
  | 'promptFileTooLong'
  | 'promptFileControl'

export type PromptValidationError = {
  code: PromptValidationCode
  params?: Record<string, string | number>
}

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/
const ID_RE = /^[A-Za-z0-9\-_:.]+$/
const MAX_NAME_CHARS = 80
const MAX_PATTERN_CHARS = 256
const MAX_FILE_BYTES = 4096

function charCount(value: string): number {
  return [...value].length
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length
}

function validId(value: string): boolean {
  return value.length > 0 && value.length <= 128 && ID_RE.test(value)
}

function isModel(field: PromptField): boolean {
  return field === 'model' || field === 'upstream_model'
}

/** 该规则是否会让网关接管/改写客户端系统提示词。 */
export function ruleCaptures(rule: Pick<PromptRule, 'enabled' | 'conditions' | 'mode'>): boolean {
  return (
    rule.enabled
    && rule.conditions.some(condition => condition.values.length > 0)
    && rule.mode !== 'passthrough'
  )
}

/** 捕获徽标（已接管 / 透传），与桌面 PromptSettingsPanel 同口径。 */
export function captureActive(config: PromptConfigView | PromptConfig): boolean {
  return config.fallback.mode !== 'passthrough' || config.rules.some(ruleCaptures)
}

export function validatePromptContent(
  content: Pick<PromptContent, 'mode' | 'file' | 'text'>,
  maxTextBytes: number,
): PromptValidationError | null {
  if (utf8Bytes(content.text) > maxTextBytes) {
    return { code: 'promptTextTooLarge', params: { maxBytes: maxTextBytes } }
  }
  if (utf8Bytes(content.file) > MAX_FILE_BYTES) return { code: 'promptFileTooLong' }
  if (CONTROL_RE.test(content.file)) return { code: 'promptFileControl' }
  return null
}

/**
 * 单条规则草稿校验。服务端 `validate_rules` 已允许空条件列表但规则永不命中，
 * 手机端按审计要求直接要求至少 1 个条件且值非空，先把常见错误挡在提交之前。
 */
export function validatePromptRule(
  rule: PromptRule | PromptRuleView,
  limits: Pick<PromptLimits, 'maxConditions' | 'maxValues' | 'maxTextBytes'>,
): PromptValidationError | null {
  if (!validId(rule.id)) return { code: 'ruleIdInvalid' }
  if (CONTROL_RE.test(rule.name)) return { code: 'ruleNameControl' }
  if (charCount(rule.name) > MAX_NAME_CHARS) {
    return { code: 'ruleNameTooLong', params: { max: MAX_NAME_CHARS } }
  }
  if (rule.conditions.length === 0) return { code: 'ruleNoConditions' }
  if (rule.conditions.length > limits.maxConditions) {
    return { code: 'ruleTooManyConditions', params: { max: limits.maxConditions } }
  }
  const conditionIds = new Set<string>()
  for (const condition of rule.conditions) {
    if (!validId(condition.id)) return { code: 'conditionIdInvalid' }
    if (conditionIds.has(condition.id)) return { code: 'conditionDuplicateId' }
    conditionIds.add(condition.id)
    if (!operators(condition.field).includes(condition.op)) return { code: 'conditionOperatorInvalid' }
    if (condition.values.length === 0) return { code: 'conditionValueRequired' }
    if (isModel(condition.field)) {
      if (condition.values.length > 1) return { code: 'conditionModelTooManyValues' }
    } else if (condition.values.length > limits.maxValues) {
      return { code: 'conditionTooManyValues', params: { max: limits.maxValues } }
    }
    const seen = new Set<string>()
    for (const value of condition.values) {
      if (value.length === 0 || value.trim().length === 0) return { code: 'conditionValueRequired' }
      if (value.trim() !== value) return { code: 'conditionValueWhitespace' }
      if (charCount(value) > MAX_PATTERN_CHARS) {
        return { code: 'conditionValueTooLong', params: { max: MAX_PATTERN_CHARS } }
      }
      if (CONTROL_RE.test(value)) return { code: 'conditionValueControl' }
      if (seen.has(value)) return { code: 'conditionValueDuplicate' }
      seen.add(value)
      if (!isModel(condition.field) && !validId(value)) return { code: 'conditionValueInvalid' }
    }
  }
  return validatePromptContent(rule, limits.maxTextBytes)
}

export function validatePromptConfig(config: PromptConfig, limits: PromptLimits): PromptValidationError | null {
  if (config.rules.length > limits.maxRules) {
    return { code: 'ruleLimitReached', params: { max: limits.maxRules } }
  }
  const ids = new Set<string>()
  for (const rule of config.rules) {
    if (ids.has(rule.id)) return { code: 'ruleIdInvalid' }
    ids.add(rule.id)
    const invalid = validatePromptRule(rule, limits)
    if (invalid) return invalid
  }
  return validatePromptContent(config.fallback, limits.maxTextBytes)
}

export function promptValidationMessage(error: PromptValidationError, t: Translate): string {
  switch (error.code) {
    case 'ruleIdInvalid': return t('规则标识无效或重复')
    case 'ruleNameTooLong': return t('规则名称最长 {max} 个字符', { max: error.params?.max ?? MAX_NAME_CHARS })
    case 'ruleNameControl': return t('规则名称不能包含换行等控制字符')
    case 'ruleLimitReached': return t('最多允许 {max} 条提示词规则', { max: error.params?.max ?? 0 })
    case 'ruleNoConditions': return t('规则至少需要 1 个条件')
    case 'ruleTooManyConditions': return t('每条规则最多允许 {max} 个条件', { max: error.params?.max ?? 0 })
    case 'conditionIdInvalid': return t('条件标识无效或重复')
    case 'conditionDuplicateId': return t('条件标识无效或重复')
    case 'conditionOperatorInvalid': return t('提供商和客户端条件只能使用「是 / 不是」')
    case 'conditionValueRequired': return t('请填写条件值')
    case 'conditionValueWhitespace': return t('条件值首尾不能有空白')
    case 'conditionValueTooLong': return t('条件值最长 {max} 个字符', { max: error.params?.max ?? MAX_PATTERN_CHARS })
    case 'conditionValueControl': return t('条件值不能包含控制字符')
    case 'conditionValueInvalid': return t('提供商或客户端标识无效')
    case 'conditionValueDuplicate': return t('条件值不能重复')
    case 'conditionTooManyValues': return t('条件值数量超过上限（最多 {max} 个）', { max: error.params?.max ?? 0 })
    case 'conditionModelTooManyValues': return t('模型条件只能填写 1 个值')
    case 'promptTextTooLarge': return t('提示词正文不能超过 {max} 字节', { max: error.params?.maxBytes ?? 0 })
    case 'promptFileTooLong': return t('提示词文件路径无效或过长')
    case 'promptFileControl': return t('提示词文件路径不能包含控制字符')
  }
}

/* ─── 正文编辑（PromptBodyDialog 等价语义） ────────────────── */

export type PromptBodyDraft = { source: 'text' | 'file'; text: string; file: string }

export function defaultBodySource(content: Pick<PromptContentView, 'text' | 'file'>): 'text' | 'file' {
  return content.text.trim() || !content.file.trim() ? 'text' : 'file'
}

export function initialBodyDraft(content: PromptContentView): PromptBodyDraft {
  return {
    source: defaultBodySource(content),
    text: content.text || (content.mode !== 'passthrough' ? content.effectiveText : ''),
    file: content.file,
  }
}

export function emptyBodyDraft(): PromptBodyDraft {
  return { source: 'text', text: '', file: '' }
}

/**
 * 与桌面 `PromptBodyDialog.save` 同一套规则：
 *   · 选中文件来源时清空内联正文；
 *   · 未修改的内置正文保持空串（继续跟随内置默认），不固化成 inline 覆盖；
 *   · 未切换来源时保留原文件路径（内联覆盖与文件共存）；
 *   · 切到正文来源则清掉旧文件路径。
 */
export function bodySavePayload(original: PromptContentView, draft: PromptBodyDraft): PromptContent {
  const originalSource = defaultBodySource(original)
  const initialText = original.text || (original.mode !== 'passthrough' ? original.effectiveText : '')
  const changedSource = draft.source !== originalSource
  const nextText =
    draft.source === 'file'
      ? ''
      : draft.text === initialText && !original.text && !changedSource
        ? ''
        : draft.text
  const nextFile = draft.source === 'file' || !changedSource ? draft.file : ''
  return { mode: original.mode, file: nextFile, text: nextText }
}

/* ─── 规则列表操作 ─────────────────────────────────────────── */

export function appendRule(rules: readonly PromptRuleView[], rule: PromptRuleView): PromptRuleView[] {
  return [...rules, rule]
}

export function replaceRule(rules: readonly PromptRuleView[], next: PromptRuleView): PromptRuleView[] {
  return rules.map(rule => (rule.id === next.id ? next : rule))
}

export function removeRule(rules: readonly PromptRuleView[], id: string): PromptRuleView[] {
  return rules.filter(rule => rule.id !== id)
}

export function moveRule(rules: readonly PromptRuleView[], index: number, delta: -1 | 1): PromptRuleView[] {
  const next = [...rules]
  const target = index + delta
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

export function newCondition(): PromptCondition {
  return { id: uid('condition'), field: 'provider', op: 'is', values: [] }
}

export function changeConditionField(condition: PromptCondition, field: PromptField): PromptCondition {
  return {
    ...condition,
    field,
    values: [],
    op: operators(field).includes(condition.op) ? condition.op : 'is',
  }
}

/* ─── 网关自带提示词 ───────────────────────────────────────── */

export function gatewayOverrideCount(view: Pick<PromptView, 'gatewayText'>, id: string): number {
  const overrides = view.gatewayText[id]
  if (!overrides) return 0
  return GATEWAY_FIELDS.filter(field => Boolean(overrides[field]?.trim())).length
}

/** 有网关自带提示词说明、官方原文模板，或已存在正文覆盖的提供商才显示。 */
export function gatewayOptions(view: PromptView): PromptProviderOption[] {
  return view.providers.filter(
    option => Boolean(option.gatewayNote) || Boolean(option.gatewayBlocks) || gatewayOverrideCount(view, option.id) > 0,
  )
}

export function gatewayEnabled(view: Pick<PromptView, 'gateway'>, id: string): boolean {
  return view.gateway[id] ?? true
}

export function gatewayInitialDraft(
  blocks: GatewayBlocks,
  overrides: Partial<GatewayBlocks> | undefined,
): GatewayBlocks {
  return {
    identity: overrides?.identity || blocks.identity,
    stable: overrides?.stable || blocks.stable,
    dynamic: overrides?.dynamic || blocks.dynamic,
  }
}

/** 与桌面 PromptGatewayDialog 相同：与官方原文一致的段提交空串，由服务端清掉该段覆盖。 */
export function gatewaySavePayload(blocks: GatewayBlocks, draft: GatewayBlocks): Partial<GatewayBlocks> {
  const payload: Partial<GatewayBlocks> = {}
  for (const field of GATEWAY_FIELDS) {
    payload[field] = draft[field] === blocks[field] ? '' : draft[field]
  }
  return payload
}

/* ─── 命中测试 ─────────────────────────────────────────────── */

export function defaultSample(view: PromptView): PromptSample {
  return {
    provider: view.providers[0]?.id || '',
    client: view.clients[0]?.id || 'other',
    model: view.models[0] || '',
    upstreamModel: '',
  }
}

export function modelCandidates(view: PromptView, field: PromptField): string[] {
  return field === 'upstream_model' ? (view.upstreamModels ?? []) : view.models
}

export function previewSummary(result: PromptPreview, t: Translate): string {
  if (result.ruleId) {
    return t('命中规则：{name}（第 {index} 条）· {mode}', {
      name: result.name || t('未命名规则'),
      index: (result.index ?? 0) + 1,
      mode: modeLabel(result.mode, t),
    })
  }
  return t('未命中任何规则 · 采用兜底（{mode}）', { mode: modeLabel(result.mode, t) })
}

/** 仅当服务端自动推导出的上游模型与请求模型不同才显示。 */
export function resolvedUpstream(result: PromptPreview | null, sample: PromptSample): string {
  const upstream = result?.upstreamModel?.trim() || ''
  return upstream && upstream !== sample.model.trim() ? upstream : ''
}
