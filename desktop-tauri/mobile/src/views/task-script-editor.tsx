import { useMemo, useState } from 'react'
import {
  createTaskPlugin,
  previewTaskCron,
  previewTaskPlugin,
  updateTaskPlugin,
} from '../core/api-task-plugins'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  SCRIPT_FIELD_TYPES,
  createEmptyScriptDraft,
  draftFromPlugin,
  draftToPlugin,
  newLocalPluginId,
  scriptDraftSummary,
  serializeScriptDraft,
  templateScriptDraft,
  validateScriptDraft,
  type ScriptDraftError,
  type TaskScriptDraft,
} from '../core/task-script-draft'
import {
  defaultValuesForPlugin,
  TASK_TIMEZONES,
  type SandboxOutcome,
  type TaskFieldDef,
  type TaskFieldType,
  type TaskPlugin,
} from '../../../ui-shared/task-plugins-types'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { PickerSheet, PickerTrigger } from '../ui/pickers'

type EditorTab = 'basic' | 'form' | 'script'
type PickerKind = 'timezone' | 'fieldType' | null

function fieldTypeLabel(type: TaskFieldType): string {
  switch (type) {
    case 'text': return t('单行文本')
    case 'password': return t('密码 / 密钥（加密）')
    case 'textarea': return t('多行文本')
    case 'number': return t('数字')
    case 'switch': return t('开关')
    case 'select': return t('下拉单选')
    case 'segmented': return t('分段切换')
    case 'multiselect': return t('多选下拉')
  }
}

function describeError(error: ScriptDraftError): string {
  switch (error.field) {
    case 'id': return t('插件标识必须以小写字母开头，仅含小写字母、数字和短横线（1–64 字符）')
    case 'name': return t('插件名称不能为空且不超过 100 个字符')
    case 'version': return t('版本号不能为空且不超过 40 个字符')
    case 'cron': return t('定时计划必须是 5 段 Cron 表达式（分 时 日 月 周）')
    case 'timezone': return t('时区格式无效')
    case 'timeout': return t('默认超时时间必须在 1–300 秒之间')
    case 'script': return t('脚本代码不能为空且不超过 256 KB')
    case 'counts': return t('输入项、按钮、状态项或域名数量超过上限')
    case 'domains': return t('无效域名白名单项：{value}', { value: error.value })
    case 'fields': {
      const index = error.index + 1
      if (error.reason === 'key') return t('第 {index} 个输入项标识无效', { index })
      if (error.reason === 'duplicate') return t('第 {index} 个输入项标识重复', { index })
      if (error.reason === 'label') return t('第 {index} 个输入项名称不能为空', { index })
      return t('第 {index} 个选择控件缺少有效选项', { index })
    }
    case 'actions': {
      const index = error.index + 1
      if (error.reason === 'id') return t('第 {index} 个按钮标识无效', { index })
      if (error.reason === 'duplicate') return t('第 {index} 个按钮标识重复', { index })
      return t('第 {index} 个按钮名称不能为空', { index })
    }
    case 'statusFields': {
      const index = error.index + 1
      if (error.reason === 'key') return t('第 {index} 个状态项标识无效', { index })
      if (error.reason === 'duplicate') return t('第 {index} 个状态项标识重复', { index })
      return t('第 {index} 个状态项名称不能为空', { index })
    }
  }
}

function optionsToText(options: TaskFieldDef['options']): string {
  return (options || []).map(option => `${option.value}=${option.label}`).join(', ')
}

function textToOptions(text: string): NonNullable<TaskFieldDef['options']> {
  return text
    .split(/[,\n]+/)
    .map(item => item.trim())
    .filter(Boolean)
    .map(item => {
      const eq = item.indexOf('=')
      if (eq < 0) return { value: item, label: item }
      const value = item.slice(0, eq).trim()
      const label = item.slice(eq + 1).trim()
      return { value, label: label || value }
    })
    .filter(option => option.value.length > 0)
}

export function TaskScriptEditorSheet({
  initial,
  onClose,
  onSaved,
}: {
  initial: TaskPlugin | null
  onClose: () => void
  onSaved: (plugin: TaskPlugin) => void | Promise<void>
}) {
  const [draft, setDraft] = useState<TaskScriptDraft>(() => {
    if (initial) return draftFromPlugin(initial)
    const seed = templateScriptDraft('login', newLocalPluginId('my-task'))
    seed.name = t('账密登录与定时签到')
    seed.description = t('先通过表单输入账号密码点击登录保存凭证，随后按计划每日自动执行签到并在失败时发通知。')
    return seed
  })
  const [tab, setTab] = useState<EditorTab>('basic')
  const [pickerKind, setPickerKind] = useState<PickerKind>(null)
  const [fieldTypeIndex, setFieldTypeIndex] = useState(-1)
  const [saving, setSaving] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [outcome, setOutcome] = useState<SandboxOutcome | null>(null)
  const [cronState, setCronState] = useState<{ ok: boolean; text: string } | null>(null)
  const [cronLoading, setCronLoading] = useState(false)

  const validation = useMemo(() => validateScriptDraft(draft), [draft])
  const summary = useMemo(() => scriptDraftSummary(draft), [draft])
  const errorSummary = useMemo(() => {
    const unique: string[] = []
    for (const error of validation.errors) {
      const text = describeError(error)
      if (!unique.includes(text)) unique.push(text)
    }
    return unique
  }, [validation.errors])

  const patch = (next: Partial<TaskScriptDraft>) => setDraft(prev => ({ ...prev, ...next }))

  const applyTemplate = (template: 'login' | 'watch') => {
    const next = templateScriptDraft(template, initial ? initial.id : newLocalPluginId('my-task'))
    if (template === 'login') {
      next.name = t('账密登录与定时签到')
      next.description = t('先通过表单输入账号密码点击登录保存凭证，随后按计划每日自动执行签到并在失败时发通知。')
    } else {
      next.name = t('网页变动监控通知')
      next.description = t('定时拉取目标页面内容，匹配关键词或内容变化后自动推送系统通知。')
    }
    setDraft(next)
    setOutcome(null)
    setCronState(null)
  }

  const resetBlank = () => {
    setDraft(createEmptyScriptDraft({
      id: initial ? initial.id : newLocalPluginId('my-task'),
      name: t('自定义定时任务'),
      description: t('自定义脚本任务'),
    }))
    setOutcome(null)
    setCronState(null)
  }

  const updateField = (index: number, patchField: Partial<TaskFieldDef>) => {
    setDraft(prev => ({
      ...prev,
      fields: prev.fields.map((field, idx) => {
        if (idx !== index) return field
        const merged = { ...field, ...patchField }
        if (merged.type === 'password') merged.secret = true
        if (
          (merged.type === 'select' || merged.type === 'segmented' || merged.type === 'multiselect')
          && (!merged.options || merged.options.length === 0)
        ) {
          merged.options = [
            { value: 'option1', label: 'Option 1' },
            { value: 'option2', label: 'Option 2' },
          ]
        }
        return merged
      }),
    }))
  }

  const checkCron = async () => {
    if (cronLoading) return
    setCronLoading(true)
    try {
      const res = await previewTaskCron(draft.defaultCron, draft.defaultTimezone)
      if (res.valid) {
        const next = res.nextRunAt ? new Date(res.nextRunAt).toLocaleString(undefined, { hour12: false }) : ''
        setCronState({ ok: true, text: next ? t('下次执行：{time}', { time: next }) : t('表达式有效') })
      } else {
        setCronState({ ok: false, text: res.error || t('定时表达式格式有误') })
      }
    } catch (err) {
      setCronState({ ok: false, text: err instanceof Error ? err.message : t('预览失败') })
    } finally {
      setCronLoading(false)
    }
  }

  const runPreview = async () => {
    if (previewing) return
    setPreviewing(true)
    setOutcome(null)
    try {
      const plugin = draftToPlugin(draft)
      const res = await previewTaskPlugin({
        plugin,
        actionId: null,
        values: defaultValuesForPlugin(plugin),
        storage: {},
      })
      setOutcome(res.outcome)
    } catch (err) {
      setOutcome({
        success: false,
        durationMs: 0,
        output: '',
        error: err instanceof Error ? err.message : t('执行失败'),
      })
    } finally {
      setPreviewing(false)
    }
  }

  const save = async () => {
    if (saving || !validation.valid) return
    setSaving(true)
    try {
      const plugin = draftToPlugin(draft)
      const res = initial
        ? await updateTaskPlugin(initial.id, plugin)
        : await createTaskPlugin(plugin)
      store.toast(initial ? t('脚本任务已更新') : t('脚本任务已创建'), 'success')
      await onSaved(res.plugin)
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('保存失败'), 'danger')
    } finally {
      setSaving(false)
    }
  }

  return (
    <BottomSheet
      open
      title={initial ? t('编辑脚本任务') : t('编写脚本任务')}
      onClose={() => { if (!saving && !previewing) onClose() }}
      fixedHeader={
        <SegmentedControl<EditorTab>
          value={tab}
          onChange={setTab}
          options={[
            { id: 'basic', label: t('基本信息') },
            { id: 'form', label: t('表单与动作') },
            { id: 'script', label: t('脚本代码') },
          ]}
        />
      }
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={saving} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 2 }}
            disabled={saving || !validation.valid}
            onClick={() => void save()}
          >
            {saving ? t('保存中…') : initial ? t('保存修改') : t('保存并安装')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {errorSummary.length > 0 ? (
          <CommonCard>
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', lineHeight: 1.6 }}>
              {errorSummary.slice(0, 4).map(text => <div key={text}>{text}</div>)}
            </div>
          </CommonCard>
        ) : null}

        {tab === 'basic' ? (
          <>
            {!initial ? (
              <CommonCard>
                <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>{t('套用模板')}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <button type='button' className='fc-btn is-sm is-tonal' onClick={() => applyTemplate('login')}>
                    {t('套用：账密登录签到模板')}
                  </button>
                  <button type='button' className='fc-btn is-sm is-tonal' onClick={() => applyTemplate('watch')}>
                    {t('套用：网页监控通知模板')}
                  </button>
                  <button type='button' className='fc-btn is-sm' onClick={resetBlank}>
                    {t('空白脚本')}
                  </button>
                </div>
              </CommonCard>
            ) : null}
            <CommonCard>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginBottom: 4 }}>{t('插件标识')}</div>
                  <input
                    className='fc-input fc-mono'
                    value={draft.id}
                    disabled={Boolean(initial)}
                    placeholder='my-task-01'
                    onChange={e => patch({ id: e.target.value })}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginBottom: 4 }}>{t('插件名称')}</div>
                  <input
                    className='fc-input'
                    value={draft.name}
                    onChange={e => patch({ name: e.target.value })}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginBottom: 4 }}>{t('版本')}</div>
                    <input
                      className='fc-input fc-mono'
                      value={draft.version}
                      onChange={e => patch({ version: e.target.value })}
                    />
                  </div>
                  <div>
                    <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginBottom: 4 }}>{t('默认超时（秒）')}</div>
                    <input
                      className='fc-input fc-mono'
                      type='number'
                      min={1}
                      max={300}
                      value={String(draft.defaultTimeout)}
                      onChange={e => patch({ defaultTimeout: Number(e.target.value) || 0 })}
                    />
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginBottom: 4 }}>{t('描述')}</div>
                  <textarea
                    className='fc-input'
                    rows={2}
                    value={draft.description}
                    onChange={e => patch({ description: e.target.value })}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginBottom: 4 }}>{t('默认定时规则（5 段 Cron）')}</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className='fc-input fc-mono'
                      style={{ flex: 1, minWidth: 0 }}
                      value={draft.defaultCron}
                      placeholder='0 9 * * *'
                      onChange={e => { patch({ defaultCron: e.target.value }); setCronState(null) }}
                    />
                    <button type='button' className='fc-btn is-sm' disabled={cronLoading} onClick={() => void checkCron()}>
                      {cronLoading ? t('检查中…') : t('校验')}
                    </button>
                  </div>
                  {cronState ? (
                    <div style={{ fontSize: 11.5, color: cronState.ok ? 'var(--fc-success)' : 'var(--fc-danger)', marginTop: 4 }}>
                      {cronState.text}
                    </div>
                  ) : null}
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginBottom: 4 }}>{t('默认时区')}</div>
                  <PickerTrigger
                    valueLabel={draft.defaultTimezone}
                    onClick={() => setPickerKind('timezone')}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginBottom: 4 }}>
                    {t('域名白名单（每行或逗号分隔）')}
                  </div>
                  <textarea
                    className='fc-input fc-mono'
                    rows={3}
                    value={draft.domainsText}
                    placeholder='api.example.com'
                    onChange={e => patch({ domainsText: e.target.value })}
                  />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontSize: 12.5 }}>{t('允许发送系统通知')}</span>
                  <CommonSwitch checked={draft.declaresNotify} onChange={declaresNotify => patch({ declaresNotify })} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontSize: 12.5 }}>{t('允许人机验证交互')}</span>
                  <CommonSwitch checked={draft.declaresCaptcha} onChange={declaresCaptcha => patch({ declaresCaptcha })} />
                </div>
              </div>
            </CommonCard>
          </>
        ) : null}

        {tab === 'form' ? (
          <>
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{t('表单输入项')} ({draft.fields.length})</span>
                <button
                  type='button'
                  className='fc-btn is-sm is-tonal'
                  onClick={() => patch({
                    fields: [
                      ...draft.fields,
                      {
                        key: `field_${draft.fields.length + 1}`,
                        label: `${t('输入项')} ${draft.fields.length + 1}`,
                        type: 'text',
                        group: 'basic',
                      },
                    ],
                  })}
                >
                  {t('添加输入项')}
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {draft.fields.map((field, index) => (
                  <div key={index} className='fc-inner-block' style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      <input
                        className='fc-input fc-mono'
                        value={field.key}
                        placeholder={t('标识')}
                        onChange={e => updateField(index, { key: e.target.value })}
                      />
                      <input
                        className='fc-input'
                        value={field.label}
                        placeholder={t('名称')}
                        onChange={e => updateField(index, { label: e.target.value })}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <PickerTrigger
                          valueLabel={fieldTypeLabel(field.type)}
                          onClick={() => { setFieldTypeIndex(index); setPickerKind('fieldType') }}
                        />
                      </div>
                      <button
                        type='button'
                        className='fc-btn is-sm is-danger'
                        onClick={() => patch({ fields: draft.fields.filter((_, idx) => idx !== index) })}
                      >
                        {t('删除')}
                      </button>
                    </div>
                    {field.type === 'select' || field.type === 'segmented' || field.type === 'multiselect' ? (
                      <input
                        className='fc-input fc-mono'
                        value={optionsToText(field.options)}
                        placeholder={t('value1=选项 1, value2=选项 2')}
                        onChange={e => updateField(index, { options: textToOptions(e.target.value) })}
                      />
                    ) : null}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                        <CommonSwitch
                          checked={Boolean(field.required)}
                          onChange={required => updateField(index, { required })}
                        />
                        {t('必填')}
                      </label>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                        <CommonSwitch
                          checked={Boolean(field.secret) || field.type === 'password'}
                          disabled={field.type === 'password'}
                          onChange={secret => updateField(index, { secret })}
                        />
                        {t('密钥（加密保存）')}
                      </label>
                    </div>
                  </div>
                ))}
                {draft.fields.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>{t('暂无输入项')}</div>
                ) : null}
              </div>
            </CommonCard>

            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{t('交互按钮')} ({draft.actions.length})</span>
                <button
                  type='button'
                  className='fc-btn is-sm is-tonal'
                  onClick={() => patch({
                    actions: [
                      ...draft.actions,
                      {
                        id: `action_${draft.actions.length + 1}`,
                        label: `${t('按钮')} ${draft.actions.length + 1}`,
                        variant: 'outline',
                        placement: 'footer',
                      },
                    ],
                  })}
                >
                  {t('添加按钮')}
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {draft.actions.map((action, index) => (
                  <div key={index} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      className='fc-input fc-mono'
                      style={{ width: 120 }}
                      value={action.id}
                      placeholder={t('标识')}
                      onChange={e => patch({
                        actions: draft.actions.map((item, idx) => idx === index ? { ...item, id: e.target.value } : item),
                      })}
                    />
                    <input
                      className='fc-input'
                      style={{ flex: 1, minWidth: 0 }}
                      value={action.label}
                      placeholder={t('名称')}
                      onChange={e => patch({
                        actions: draft.actions.map((item, idx) => idx === index ? { ...item, label: e.target.value } : item),
                      })}
                    />
                    <button
                      type='button'
                      className='fc-btn is-sm is-danger'
                      onClick={() => patch({ actions: draft.actions.filter((_, idx) => idx !== index) })}
                    >
                      {t('删除')}
                    </button>
                  </div>
                ))}
              </div>
            </CommonCard>

            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{t('状态字段')} ({draft.statusFields.length})</span>
                <button
                  type='button'
                  className='fc-btn is-sm is-tonal'
                  onClick={() => patch({
                    statusFields: [
                      ...draft.statusFields,
                      { key: `status_${draft.statusFields.length + 1}`, label: `${t('状态')} ${draft.statusFields.length + 1}` },
                    ],
                  })}
                >
                  {t('添加状态字段')}
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {draft.statusFields.map((item, index) => (
                  <div key={index} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      className='fc-input fc-mono'
                      style={{ width: 120 }}
                      value={item.key}
                      placeholder={t('标识')}
                      onChange={e => patch({
                        statusFields: draft.statusFields.map((row, idx) => idx === index ? { ...row, key: e.target.value } : row),
                      })}
                    />
                    <input
                      className='fc-input'
                      style={{ flex: 1, minWidth: 0 }}
                      value={item.label}
                      placeholder={t('名称')}
                      onChange={e => patch({
                        statusFields: draft.statusFields.map((row, idx) => idx === index ? { ...row, label: e.target.value } : row),
                      })}
                    />
                    <button
                      type='button'
                      className='fc-btn is-sm is-danger'
                      onClick={() => patch({ statusFields: draft.statusFields.filter((_, idx) => idx !== index) })}
                    >
                      {t('删除')}
                    </button>
                  </div>
                ))}
              </div>
            </CommonCard>
          </>
        ) : null}

        {tab === 'script' ? (
          <>
            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                <TonalChip>{t('输入项')} {summary.fields}</TonalChip>
                <TonalChip>{t('按钮')} {summary.actions}</TonalChip>
                <TonalChip>{t('状态')} {summary.statusFields}</TonalChip>
                <TonalChip>{t('域名')} {summary.domains}</TonalChip>
                <TonalChip>{summary.scriptBytes} B</TonalChip>
              </div>
              <textarea
                className='fc-input fc-mono'
                rows={14}
                spellCheck={false}
                value={draft.scriptBody}
                onChange={e => patch({ scriptBody: e.target.value })}
                style={{ fontSize: 12, lineHeight: 1.5 }}
              />
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 6 }}>
                {t('脚本提供 onSchedule(ctx) 作为定时入口，onAction(action, ctx) 处理按钮点击；保存时自动生成单文件头部。')}
              </div>
            </CommonCard>

            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{t('导出文本预览')}</span>
                <button
                  type='button'
                  className='fc-btn is-sm'
                  onClick={() => {
                    const text = serializeScriptDraft(draft)
                    if (navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(text).then(
                        () => store.toast(t('已复制脚本文件内容'), 'success'),
                        () => store.toast(t('复制失败'), 'danger'),
                      )
                    } else {
                      store.toast(t('当前环境不支持剪贴板'), 'info')
                    }
                  }}
                >
                  {t('复制脚本文件')}
                </button>
              </div>
              <pre
                className='fc-mono'
                style={{
                  margin: 0,
                  fontSize: 11,
                  lineHeight: 1.5,
                  maxHeight: 160,
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                }}
              >
                {serializeScriptDraft(draft)}
              </pre>
            </CommonCard>

            <CommonCard>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{t('沙箱试跑')}</span>
                <button
                  type='button'
                  className='fc-btn is-sm is-primary'
                  disabled={previewing || !validation.valid}
                  onClick={() => void runPreview()}
                >
                  {previewing ? t('执行中…') : t('试跑一次')}
                </button>
              </div>
              {outcome ? (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <TonalChip tone={outcome.success ? 'success' : 'danger'}>
                      {outcome.success ? t('操作完成') : t('执行失败')}
                    </TonalChip>
                    <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{outcome.durationMs}ms</span>
                  </div>
                  {outcome.message || outcome.error || outcome.output ? (
                    <pre
                      className='fc-mono'
                      style={{ margin: 0, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                    >
                      {[outcome.error, outcome.message, outcome.output].filter(Boolean).join('\n')}
                    </pre>
                  ) : null}
                </div>
              ) : null}
            </CommonCard>
          </>
        ) : null}
      </div>

      <PickerSheet
        open={pickerKind === 'timezone'}
        title={t('默认时区')}
        value={draft.defaultTimezone}
        options={TASK_TIMEZONES.map(zone => ({ value: zone, label: zone }))}
        onSelect={value => { patch({ defaultTimezone: value }); setPickerKind(null) }}
        onClose={() => setPickerKind(null)}
      />
      <PickerSheet
        open={pickerKind === 'fieldType' && fieldTypeIndex >= 0}
        title={t('输入项类型')}
        value={fieldTypeIndex >= 0 ? draft.fields[fieldTypeIndex]?.type || 'text' : 'text'}
        options={SCRIPT_FIELD_TYPES.map(type => ({ value: type, label: fieldTypeLabel(type) }))}
        onSelect={value => {
          if (fieldTypeIndex >= 0) updateField(fieldTypeIndex, { type: value as TaskFieldType })
          setPickerKind(null)
          setFieldTypeIndex(-1)
        }}
        onClose={() => { setPickerKind(null); setFieldTypeIndex(-1) }}
      />
    </BottomSheet>
  )
}
