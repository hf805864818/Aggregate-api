import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  conditionText,
  fieldLabel,
  isModelField,
  modeHint,
  modeLabel,
  operatorLabel,
  operators,
  sourceLabel,
  type GatewayBlocks,
  type PromptCondition,
  type PromptContent,
  type PromptContentView,
  type PromptField,
  type PromptMode,
  type PromptOperator,
  type PromptRuleView,
  type PromptView,
} from '../../../ui-shared/settings-prompt-types'
import {
  bodySavePayload,
  changeConditionField,
  defaultBodySource,
  emptyBodyDraft,
  gatewayInitialDraft,
  gatewaySavePayload,
  GATEWAY_FIELDS,
  initialBodyDraft,
  modelCandidates,
  newCondition,
  promptValidationMessage,
  validatePromptContent,
  validatePromptRule,
  PROMPT_FIELDS,
  PROMPT_MODES,
  type PromptBodyDraft,
} from '../core/prompt-rules'
import { t } from '../core/i18n'
import { pushBackHandler } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, SegmentedControl } from '../ui/components'
import { GlyphIcon } from '../ui/icons'
import { PickerSheet, PickerTrigger } from '../ui/pickers'

/** 保存结果：409 时保留草稿并给「读取最新设置」的再试出口。 */
export type PromptSaveResult = { ok: boolean; error?: string; conflict?: boolean }

function useBackHandler(handler: () => void, active = true): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (!active) return
    return pushBackHandler(() => {
      ref.current()
    })
  }, [active])
}

function FieldLabel({ children }: { children: string }) {
  return <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{children}</span>
}

function ErrorLine({
  error,
  conflict,
  busy,
  onReload,
}: {
  error: string
  conflict: boolean
  busy: boolean
  onReload?: () => unknown
}) {
  if (!error) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{error}</div>
      {conflict && onReload ? (
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          disabled={busy}
          onClick={() => void onReload()}
        >
          {t('读取最新设置')}
        </button>
      ) : null}
    </div>
  )
}

const VALUE_CHIP: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  maxWidth: '100%',
  fontFamily: 'var(--fc-mono, monospace)',
  fontSize: 11.5,
  color: 'var(--fc-text)',
  background: 'var(--fc-inset, rgba(127,127,127,.12))',
  borderRadius: 999,
  padding: '5px 8px',
  minHeight: 24,
  lineHeight: 1.4,
  whiteSpace: 'normal',
  wordBreak: 'break-word',
  overflowWrap: 'anywhere',
}

function ModelValueField({
  condition,
  view,
  disabled,
  onChange,
}: {
  condition: PromptCondition
  view: PromptView
  disabled: boolean
  onChange(values: string[]): void
}) {
  const upstream = condition.field === 'upstream_model'
  const candidates = modelCandidates(view, condition.field)
  const [draft, setDraft] = useState(condition.values[0] || '')
  const [picker, setPicker] = useState(false)
  useEffect(() => {
    setDraft(condition.values[0] || '')
    // 只跟条件身份 / 字段 / 操作符切换同步；输入过程中由本地 draft 保持光标稳定。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [condition.id, condition.field, condition.op])
  useBackHandler(() => setPicker(false), picker)
  const placeholder =
    condition.op === 'glob'
      ? (upstream ? 'deepseek-*' : 'claude-*')
      : condition.op === 'regex'
        ? (upstream ? '^deepseek-' : '^gpt-5')
        : (upstream ? t('映射后的上游模型名') : t('客户端请求的模型名'))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input
          type='text'
          className='fc-input'
          style={{ flex: 1, minWidth: 0, fontFamily: 'var(--fc-mono, monospace)', fontSize: 12.5 }}
          value={draft}
          spellCheck={false}
          disabled={disabled}
          aria-label={upstream ? t('上游模型匹配内容') : t('请求模型匹配内容')}
          placeholder={placeholder}
          onChange={event => {
            const value = event.currentTarget.value
            setDraft(value)
            onChange(value.trim() ? [value.trim()] : [])
          }}
        />
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          disabled={disabled || candidates.length === 0}
          onClick={() => setPicker(true)}
        >
          {t('选择候选')}
        </button>
      </div>
      <PickerSheet
        open={picker}
        title={t('选择候选')}
        options={candidates.map(model => ({ value: model, label: model }))}
        value={draft}
        searchable
        onSelect={value => {
          setDraft(value)
          onChange([value])
          setPicker(false)
        }}
        onClose={() => setPicker(false)}
      />
    </div>
  )
}

function ChoiceValueField({
  condition,
  view,
  disabled,
  onChange,
}: {
  condition: PromptCondition
  view: PromptView
  disabled: boolean
  onChange(values: string[]): void
}) {
  const [picker, setPicker] = useState(false)
  useBackHandler(() => setPicker(false), picker)
  const candidates = condition.field === 'provider' ? view.providers : view.clients
  const labelOf = (id: string) => candidates.find(option => option.id === id)?.label || id
  const available = candidates.filter(option => !condition.values.includes(option.id))
  const atLimit = condition.values.length >= view.maxValues
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className='prompt-value-list'>
        {condition.values.length === 0 ? (
          <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('选择…')}</span>
        ) : (
          condition.values.map(value => (
            <span key={value} style={VALUE_CHIP}>
              <span>{labelOf(value)}</span>
              <button
                type='button'
                aria-label={t('移除')}
                disabled={disabled}
                style={{
                  border: 0,
                  background: 'none',
                  color: 'var(--fc-text-secondary)',
                  padding: 0,
                  fontSize: 14,
                  lineHeight: 1,
                  cursor: 'pointer',
                }}
                onClick={() => onChange(condition.values.filter(item => item !== value))}
              >
                ×
              </button>
            </span>
          ))
        )}
      </div>
      <div>
        <button
          type='button'
          className='fc-btn is-tonal is-sm is-pill'
          disabled={disabled || atLimit || available.length === 0}
          onClick={() => setPicker(true)}
        >
          {t('添加值')}
        </button>
      </div>
      <PickerSheet
        open={picker}
        title={fieldLabel(condition.field, t)}
        options={available.map(option => ({ value: option.id, label: option.label }))}
        value=''
        searchable
        onSelect={value => {
          if (!condition.values.includes(value)) onChange([...condition.values, value])
          setPicker(false)
        }}
        onClose={() => setPicker(false)}
      />
    </div>
  )
}

function ConditionEditor({
  condition,
  view,
  disabled,
  onChange,
  onRemove,
}: {
  condition: PromptCondition
  view: PromptView
  disabled: boolean
  onChange(next: PromptCondition): void
  onRemove(): void
}) {
  const [picker, setPicker] = useState<'field' | 'op' | null>(null)
  useBackHandler(() => setPicker(null), picker !== null)
  const opOptions = operators(condition.field)
  return (
    <CommonCard>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <FieldLabel>{t('条件字段')}</FieldLabel>
            <PickerTrigger
              valueLabel={fieldLabel(condition.field, t)}
              disabled={disabled}
              ariaLabel={t('条件字段')}
              onClick={() => setPicker('field')}
            />
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <FieldLabel>{t('匹配方式')}</FieldLabel>
            <PickerTrigger
              valueLabel={operatorLabel(condition.op, t)}
              disabled={disabled}
              ariaLabel={t('匹配方式')}
              onClick={() => setPicker('op')}
            />
          </div>
          <button
            type='button'
            className='fc-tonal-icon-btn'
            style={{ width: 34, minWidth: 34, padding: 0, color: 'var(--fc-danger)' }}
            disabled={disabled}
            aria-label={t('删除条件')}
            onClick={onRemove}
          >
            <GlyphIcon name='trash' size={15} />
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <FieldLabel>{fieldLabel(condition.field, t)}</FieldLabel>
          {isModelField(condition.field) ? (
            <ModelValueField
              condition={condition}
              view={view}
              disabled={disabled}
              onChange={values => onChange({ ...condition, values })}
            />
          ) : (
            <ChoiceValueField
              condition={condition}
              view={view}
              disabled={disabled}
              onChange={values => onChange({ ...condition, values })}
            />
          )}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
          {conditionText(condition, view, t)}
        </div>
      </div>
      <PickerSheet
        open={picker === 'field'}
        title={t('条件字段')}
        value={condition.field}
        options={PROMPT_FIELDS.map(field => ({ value: field, label: fieldLabel(field, t) }))}
        onSelect={value => {
          const field = value as PromptField
          setPicker(null)
          if (field !== condition.field) onChange(changeConditionField(condition, field))
        }}
        onClose={() => setPicker(null)}
      />
      <PickerSheet
        open={picker === 'op'}
        title={t('匹配方式')}
        value={condition.op}
        options={opOptions.map(op => ({ value: op, label: operatorLabel(op, t) }))}
        onSelect={value => {
          const op = value as PromptOperator
          setPicker(null)
          if (op !== condition.op) onChange({ ...condition, op })
        }}
        onClose={() => setPicker(null)}
      />
    </CommonCard>
  )
}

/* ─── 规则新建 / 编辑 ──────────────────────────────────────── */

function cloneRule(rule: PromptRuleView): PromptRuleView {
  return { ...rule, conditions: rule.conditions.map(condition => ({ ...condition, values: [...condition.values] })) }
}

export function PromptRuleEditorSheet({
  view,
  initialRule,
  isNew,
  busy,
  onClose,
  onSave,
  onReload,
}: {
  view: PromptView
  initialRule: PromptRuleView
  isNew: boolean
  busy: boolean
  onClose(): void
  onSave(rule: PromptRuleView): Promise<PromptSaveResult>
  onReload(): Promise<boolean>
}) {
  const originalRef = useRef(initialRule)
  const [rule, setRule] = useState(() => cloneRule(initialRule))
  const [body, setBody] = useState<PromptBodyDraft>(() => initialBodyDraft(initialRule))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const running = busy || saving
  const runningRef = useRef(running)
  runningRef.current = running
  useBackHandler(() => {
    if (!runningRef.current) onClose()
  })
  const patch = (next: Partial<PromptRuleView>) => {
    setRule(current => ({ ...current, ...next }))
    setError('')
    setConflict(false)
  }
  const patchCondition = (next: PromptCondition) => {
    patch({ conditions: rule.conditions.map(condition => (condition.id === next.id ? next : condition)) })
  }
  const addCondition = () => {
    if (rule.conditions.length >= view.maxConditions) return
    patch({ conditions: [...rule.conditions, newCondition()] })
  }
  const removeCondition = (id: string) => {
    patch({ conditions: rule.conditions.filter(condition => condition.id !== id) })
  }
  const setSource = (source: 'text' | 'file') => {
    setBody(current => ({ ...current, source }))
    setError('')
    setConflict(false)
  }

  async function save() {
    if (running) return
    setSaving(true)
    setError('')
    setConflict(false)
    try {
      const content = bodySavePayload(originalRef.current, body)
      const next: PromptRuleView = {
        ...rule,
        name: rule.name.trim(),
        file: content.file,
        text: content.text,
      }
      const invalid = validatePromptRule(next, view)
      if (invalid) {
        setError(promptValidationMessage(invalid, t))
        return
      }
      const result = await onSave(next)
      if (result.ok) onClose()
      else {
        setError(result.error || t('保存失败，正文仍保留在这里。'))
        setConflict(Boolean(result.conflict))
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  async function reload() {
    if (running) return
    setSaving(true)
    try {
      if (await onReload()) {
        setError('')
        setConflict(false)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <BottomSheet
      open
      title={isNew ? t('新规则') : t('编辑规则')}
      onClose={() => { if (!running) onClose() }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={running} onClick={onClose}>
            {t('取消')}
          </button>
          <button type='button' className='fc-btn is-primary' style={{ flex: 2 }} disabled={running} onClick={() => void save()}>
            {saving ? t('保存中…') : t('保存规则')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 8 }}>
        <CommonCard>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <FieldLabel>{t('规则名称')}</FieldLabel>
            <input
              type='text'
              className='fc-input'
              value={rule.name}
              maxLength={80}
              disabled={running}
              aria-label={t('规则名称')}
              placeholder={t('规则名称')}
              onChange={event => patch({ name: event.currentTarget.value })}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CommonSwitch
              checked={rule.enabled}
              disabled={running}
              onChange={enabled => patch({ enabled })}
            />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{t('启用规则')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
                {rule.enabled ? t('已启用') : t('已停用')}
              </div>
            </div>
          </div>
        </CommonCard>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{t('条件')}</div>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
                {t('同一条件内可多选：「是」匹配任一，「不是」排除所选项。')}
              </div>
            </div>
          </div>
          <SegmentedControl
            options={[
              { id: 'all', label: t('全部满足') },
              { id: 'any', label: t('任一满足') },
            ]}
            value={rule.logic}
            onChange={logic => patch({ logic })}
          />
          {rule.conditions.map(condition => (
            <ConditionEditor
              key={condition.id}
              condition={condition}
              view={view}
              disabled={running}
              onChange={patchCondition}
              onRemove={() => removeCondition(condition.id)}
            />
          ))}
          {!rule.conditions.length ? (
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('没有条件，这条规则不会生效。')}</div>
          ) : null}
          <button
            type='button'
            className='fc-btn is-tonal is-pill'
            disabled={running || rule.conditions.length >= view.maxConditions}
            onClick={addCondition}
          >
            {t('＋ 添加条件')}
          </button>
          {rule.conditions.some(condition => isModelField(condition.field) && condition.op === 'glob') ? (
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('* 匹配任意字符，? 匹配一个字符')}
            </div>
          ) : null}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 13.5, fontWeight: 600 }}>{t('动作')}</div>
          <SegmentedControl
            options={PROMPT_MODES.map(mode => ({ id: mode, label: modeLabel(mode, t) }))}
            value={rule.mode}
            onChange={mode => patch({ mode })}
          />
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
            {modeHint(rule.mode, t)}
          </div>
        </div>

        {rule.mode !== 'passthrough' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13.5, fontWeight: 600, flex: 1 }}>{t('提示词')}</span>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {sourceLabel(initialRule, t)}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 150 }}>
                <SegmentedControl
                  options={[
                    { id: 'text', label: t('正文') },
                    { id: 'file', label: t('文件') },
                  ]}
                  value={body.source}
                  onChange={setSource}
                />
              </div>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={running}
                onClick={() => {
                  setBody(emptyBodyDraft())
                  setError('')
                  setConflict(false)
                }}
              >
                {t('恢复内置默认')}
              </button>
            </div>
            {body.source === 'text' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <FieldLabel>{t('提示词正文')}</FieldLabel>
                <textarea
                  className='fc-textarea'
                  rows={10}
                  spellCheck={false}
                  disabled={running}
                  value={body.text}
                  aria-label={t('提示词正文')}
                  placeholder={t('留空使用内置默认提示词')}
                  style={{ fontFamily: 'var(--fc-mono, monospace)', fontSize: 12.5, minHeight: 180 }}
                  onChange={event => {
                    const text = event.currentTarget.value
                    setBody(current => ({ ...current, text }))
                    setError('')
                    setConflict(false)
                  }}
                />
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {body.text.trim()
                    ? t('{lines} 行 · {chars} 字符', { lines: body.text.split('\n').length, chars: body.text.length })
                    : body.file.trim() && defaultBodySource(initialRule) === 'text'
                      ? t('保存空正文将使用提示词文件')
                      : t('保存空正文将使用内置默认提示词')}
                </span>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <FieldLabel>{t('提示词文件')}</FieldLabel>
                <input
                  type='text'
                  className='fc-input'
                  value={body.file}
                  spellCheck={false}
                  disabled={running}
                  aria-label={t('提示词文件')}
                  placeholder={t('网关所在机器上的 UTF-8 文本路径')}
                  onChange={event => {
                    const file = event.currentTarget.value
                    setBody(current => ({ ...current, file }))
                    setError('')
                    setConflict(false)
                  }}
                />
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('留空使用内置默认提示词')}
                </span>
              </div>
            )}
            {initialRule.fileError ? (
              <div style={{ fontSize: 12, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{initialRule.fileError}</div>
            ) : null}
          </div>
        ) : null}

        <ErrorLine error={error} conflict={conflict} busy={running} onReload={reload} />
      </div>
    </BottomSheet>
  )
}

/* ─── 正文编辑（规则 / 兜底） ─────────────────────────────── */

export function PromptBodySheet({
  title,
  content,
  maxTextBytes,
  onClose,
  onSave,
  onReload,
}: {
  title: string
  content: PromptContentView
  maxTextBytes: number
  onClose(): void
  onSave(content: PromptContent): Promise<PromptSaveResult>
  onReload(): Promise<boolean>
}) {
  const originalRef = useRef(content)
  const initialSource = defaultBodySource(content)
  const [draft, setDraft] = useState<PromptBodyDraft>(() => initialBodyDraft(content))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const runningRef = useRef(saving)
  runningRef.current = saving
  useBackHandler(() => {
    if (!runningRef.current) onClose()
  })

  async function save() {
    if (saving) return
    setSaving(true)
    setError('')
    setConflict(false)
    try {
      const next = bodySavePayload(originalRef.current, draft)
      const invalid = validatePromptContent(next, maxTextBytes)
      if (invalid) {
        setError(promptValidationMessage(invalid, t))
        return
      }
      const result = await onSave(next)
      if (result.ok) onClose()
      else {
        setError(result.error || t('保存失败，正文仍保留在这里。'))
        setConflict(Boolean(result.conflict))
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  async function reload() {
    if (saving) return
    setSaving(true)
    try {
      if (await onReload()) {
        setError('')
        setConflict(false)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <BottomSheet
      open
      title={title}
      onClose={() => { if (!saving) onClose() }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type='button'
            className='fc-btn'
            style={{ flex: 1.2 }}
            disabled={saving}
            onClick={() => {
              setDraft(emptyBodyDraft())
              setError('')
              setConflict(false)
            }}
          >
            {t('恢复内置默认')}
          </button>
          <button type='button' className='fc-btn' style={{ flex: 0.8 }} disabled={saving} onClick={onClose}>
            {t('取消')}
          </button>
          <button type='button' className='fc-btn is-primary' style={{ flex: 0.8 }} disabled={saving} onClick={() => void save()}>
            {saving ? t('保存中…') : t('保存')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 8 }}>
        <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--fc-text-secondary)' }}>
          {modeHint(content.mode, t)}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 150 }}>
            <SegmentedControl
              options={[
                { id: 'text', label: t('正文') },
                { id: 'file', label: t('文件') },
              ]}
              value={draft.source}
              onChange={source => {
                setDraft(current => ({ ...current, source }))
                setError('')
                setConflict(false)
              }}
            />
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{sourceLabel(content, t)}</span>
        </div>
        {draft.source === 'text' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <FieldLabel>{t('提示词正文')}</FieldLabel>
            <textarea
              className='fc-textarea'
              rows={16}
              spellCheck={false}
              disabled={saving}
              value={draft.text}
              aria-label={t('提示词正文')}
              placeholder={t('留空使用内置默认提示词')}
              style={{ fontFamily: 'var(--fc-mono, monospace)', fontSize: 12.5, minHeight: '45vh' }}
              onChange={event => {
                const text = event.currentTarget.value
                setDraft(current => ({ ...current, text }))
                setError('')
                setConflict(false)
              }}
            />
            <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {draft.text.trim()
                ? t('{lines} 行 · {chars} 字符', { lines: draft.text.split('\n').length, chars: draft.text.length })
                : draft.file.trim() && initialSource === 'text'
                  ? t('保存空正文将使用提示词文件')
                  : t('保存空正文将使用内置默认提示词')}
            </span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <FieldLabel>{t('提示词文件')}</FieldLabel>
            <input
              type='text'
              className='fc-input'
              value={draft.file}
              spellCheck={false}
              disabled={saving}
              aria-label={t('提示词文件')}
              placeholder={t('网关所在机器上的 UTF-8 文本路径')}
              onChange={event => {
                const file = event.currentTarget.value
                setDraft(current => ({ ...current, file }))
                setError('')
                setConflict(false)
              }}
            />
            <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('留空使用内置默认提示词')}
            </span>
          </div>
        )}
        {content.fileError ? (
          <div style={{ fontSize: 12, color: 'var(--fc-danger)', whiteSpace: 'pre-wrap' }}>{content.fileError}</div>
        ) : null}
        <ErrorLine error={error} conflict={conflict} busy={saving} onReload={reload} />
      </div>
    </BottomSheet>
  )
}

/* ─── 网关自带提示词三段编辑 ─────────────────────────────── */

export function PromptGatewaySheet({
  providerLabel,
  blocks,
  overrides,
  onClose,
  onSave,
  onReload,
}: {
  providerLabel: string
  blocks: GatewayBlocks
  overrides: Partial<GatewayBlocks> | undefined
  onClose(): void
  onSave(value: Partial<GatewayBlocks> | null): Promise<PromptSaveResult>
  onReload(): Promise<boolean>
}) {
  const blockLabels = [t('身份'), t('稳定段'), t('动态段')]
  const [draft, setDraft] = useState<GatewayBlocks>(() => gatewayInitialDraft(blocks, overrides))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const runningRef = useRef(saving)
  runningRef.current = saving
  useBackHandler(() => {
    if (!runningRef.current) onClose()
  })

  async function save(value: Partial<GatewayBlocks> | null) {
    if (saving) return
    setSaving(true)
    setError('')
    setConflict(false)
    try {
      const result = await onSave(value)
      if (result.ok) onClose()
      else {
        setError(result.error || t('保存失败，正文仍保留在这里。'))
        setConflict(Boolean(result.conflict))
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  async function reload() {
    if (saving) return
    setSaving(true)
    try {
      if (await onReload()) {
        setError('')
        setConflict(false)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <BottomSheet
      open
      title={t('网关自带提示词 · {provider}', { provider: providerLabel })}
      onClose={() => { if (!saving) onClose() }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type='button'
            className='fc-btn is-danger'
            style={{ flex: 1.2 }}
            disabled={saving}
            onClick={() => void save(null)}
          >
            {t('恢复官方原文')}
          </button>
          <button type='button' className='fc-btn' style={{ flex: 0.8 }} disabled={saving} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 0.8 }}
            disabled={saving}
            onClick={() => void save(gatewaySavePayload(blocks, draft))}
          >
            {saving ? t('保存中…') : t('保存')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 8 }}>
        <div style={{ fontSize: 12, lineHeight: 1.7, color: 'var(--fc-text-secondary)' }}>
          {t('上游要求分段发送；留空的段恢复官方原文。')}
        </div>
        {GATEWAY_FIELDS.map((field, index) => (
          <div key={field} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <FieldLabel>{blockLabels[index]}</FieldLabel>
            <textarea
              className='fc-textarea'
              rows={field === 'identity' ? 2 : 8}
              spellCheck={false}
              disabled={saving}
              value={draft[field]}
              aria-label={blockLabels[index]}
              style={{ fontFamily: 'var(--fc-mono, monospace)', fontSize: 12.5 }}
              onChange={event => {
                const value = event.currentTarget.value
                setDraft(current => ({ ...current, [field]: value }))
                setError('')
                setConflict(false)
              }}
            />
            <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
              {t('官方原文 {chars} 字符', { chars: [...blocks[field]].length })}
            </span>
          </div>
        ))}
        <ErrorLine error={error} conflict={conflict} busy={saving} onReload={reload} />
      </div>
    </BottomSheet>
  )
}
