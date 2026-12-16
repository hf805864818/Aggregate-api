import { useEffect, useMemo, useState } from 'react'
import {
  saveAssistantConfig,
  type AssistantConfig,
} from '../core/api'
import {
  MOBILE_ASSISTANT_TOOLS,
  REASONING_LEVELS,
  reasoningLevelLabel,
} from '../core/assistant-chat'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonSwitch,
  EmptyBlock,
  ListGroup,
  ListItem,
  TonalChip,
} from '../ui/components'

const fieldStyle = {
  width: '100%',
  boxSizing: 'border-box' as const,
  border: '1px solid var(--fc-border)',
  borderRadius: 12,
  background: 'var(--fc-inset)',
  color: 'var(--fc-text)',
  fontSize: 13,
  lineHeight: 1.5,
  padding: '9px 11px',
  outline: 'none',
  resize: 'vertical' as const,
  fontFamily: 'inherit',
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>{title}</span>
        {sub ? <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>{sub}</span> : null}
      </div>
      {children}
    </section>
  )
}

export function AssistantSettingsSheet({
  open,
  onClose,
  config,
  currentModel,
  currentKeyLabel,
  onPickModel,
  onPickKey,
  onSaved,
}: {
  open: boolean
  onClose: () => void
  config: AssistantConfig | null
  currentModel: string
  currentKeyLabel: string
  onPickModel: () => void
  onPickKey: () => void
  onSaved: (config: AssistantConfig) => void
}) {
  const [saving, setSaving] = useState(false)
  const [editingPrompt, setEditingPrompt] = useState(false)
  const [systemPrompt, setSystemPrompt] = useState('')
  const [titleModel, setTitleModel] = useState('')
  const [titlePrompt, setTitlePrompt] = useState('')

  useEffect(() => {
    if (!open) return
    setEditingPrompt(false)
  }, [open])

  useEffect(() => {
    if (!open) return
    setSystemPrompt(config?.systemPrompt || '')
    setTitleModel(config?.titleModel || '')
    setTitlePrompt(config?.titlePrompt || '')
  }, [open, config?.systemPrompt, config?.titleModel, config?.titlePrompt])

  const persist = async (patch: Partial<AssistantConfig>, note?: string): Promise<boolean> => {
    if (!config) return false
    setSaving(true)
    try {
      const saved = await saveAssistantConfig(patch)
      onSaved(saved)
      if (note) store.toast(note, 'success')
      return true
    } catch (err) {
      store.toast(
        t('保存失败：{message}', { message: err instanceof Error ? err.message : String(err) }),
        'danger',
      )
      return false
    } finally {
      setSaving(false)
    }
  }

  const enabledTools = useMemo(() => {
    const map: Record<string, boolean> = {}
    for (const tool of MOBILE_ASSISTANT_TOOLS) map[tool.id] = config?.tools?.[tool.id] === true
    return map
  }, [config?.tools])

  const enabledCount = MOBILE_ASSISTANT_TOOLS.filter(tool => enabledTools[tool.id]).length
  const readTools = MOBILE_ASSISTANT_TOOLS.filter(tool => tool.kind === 'read')
  const writeTools = MOBILE_ASSISTANT_TOOLS.filter(tool => tool.kind === 'write')
  const mode = config?.mode === 'full' ? 'full' : 'confirm'

  const setMode = (next: 'confirm' | 'full') => {
    if (!config) return
    void persist(
      { mode: next },
      next === 'full' ? t('已切换到完全访问') : t('已切换到变更前确认'),
    )
  }

  const setReasoning = (level: string | null) => {
    if (!config) return
    void persist({ reasoning: level }, t('思考等级已切换'))
  }

  const toggleTool = (id: string, label: string, on: boolean) => {
    if (!config) return
    void persist(
      { tools: { ...config.tools, [id]: on } },
      on ? t('已勾选「{label}」', { label }) : t('已取消「{label}」', { label }),
    )
  }

  const setAllTools = (on: boolean) => {
    if (!config) return
    const tools: Record<string, boolean> = {}
    for (const tool of MOBILE_ASSISTANT_TOOLS) tools[tool.id] = on
    void persist({ tools }, on ? t('已全部勾选') : t('已全部取消勾选'))
  }

  const saveSystemPrompt = async () => {
    const ok = await persist({ systemPrompt: systemPrompt.trim() ? systemPrompt : '' }, t('系统提示词已保存'))
    if (ok) setEditingPrompt(false)
  }

  const restoreDefaultPrompt = async () => {
    setSystemPrompt('')
    const ok = await persist({ systemPrompt: '' }, t('系统提示词已保存'))
    if (ok) setEditingPrompt(false)
  }

  const saveTitle = () => {
    void persist(
      { titleModel: titleModel.trim() || null, titlePrompt },
      t('标题总结设置已保存'),
    )
  }

  const toolRows = (tools: typeof MOBILE_ASSISTANT_TOOLS) => tools.map(tool => {
    const label = t(tool.label)
    return (
      <div
        key={tool.id}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '9px 2px',
          borderBottom: '1px solid var(--fc-border)',
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12.5, fontWeight: 600 }}>
            <span>{label}</span>
            {tool.tag === 'cost' ? <TonalChip tone='warning'>{t('消耗额度')}</TonalChip> : null}
            {tool.tag === 'danger' ? <TonalChip tone='danger'>{t('高危')}</TonalChip> : null}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.45, marginTop: 2 }}>
            {t(tool.desc)}
          </div>
        </div>
        <CommonSwitch
          checked={enabledTools[tool.id] === true}
          disabled={saving}
          onChange={next => toggleTool(tool.id, label, next)}
        />
      </div>
    )
  })

  return (
    <BottomSheet
      open={open}
      title={t('助手设置')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ flex: 1, fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
            {t('会话里的选择优先于这里的默认值')}
          </span>
          <button type='button' className='fc-btn is-tonal is-pill' onClick={onClose}>
            {t('完成')}
          </button>
        </div>
      }
    >
      {!config ? (
        <EmptyBlock icon='settings' title={t('助手设置')} description={t('加载助手设置失败：{message}', { message: '—' })} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18, paddingBottom: 8 }}>
          <Section title={t('默认行为')} sub={t('新建对话时使用')}>
            <ListGroup>
              <ListItem
                icon='cube'
                title={t('模型')}
                subtitle={currentModel || t('选择模型')}
                chevron
                onClick={onPickModel}
              />
              <ListItem
                icon='key'
                title={t('调用 Key')}
                subtitle={currentKeyLabel || '—'}
                chevron
                onClick={onPickKey}
              />
            </ListGroup>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('思考等级')}
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  type='button'
                  className={`fc-btn is-sm is-pill ${!config.reasoning ? 'is-tonal' : ''}`}
                  disabled={saving}
                  onClick={() => setReasoning(null)}
                >
                  {t('跟随模型')}
                </button>
                {REASONING_LEVELS.map(level => (
                  <button
                    key={level}
                    type='button'
                    className={`fc-btn is-sm is-pill ${config.reasoning === level ? 'is-tonal' : ''}`}
                    disabled={saving}
                    onClick={() => setReasoning(level)}
                  >
                    {reasoningLevelLabel(level)}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--fc-text-secondary)' }}>
                {t('权限模式')}
              </span>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {(['confirm', 'full'] as const).map(value => {
                  const active = mode === value
                  return (
                    <button
                      key={value}
                      type='button'
                      disabled={saving}
                      onClick={() => setMode(value)}
                      style={{
                        textAlign: 'left',
                        border: active ? '1.5px solid var(--fc-primary)' : '1px solid var(--fc-border)',
                        borderRadius: 14,
                        background: active ? 'var(--fc-primary-soft, var(--fc-card))' : 'var(--fc-card)',
                        padding: '10px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                        cursor: 'pointer',
                        color: 'var(--fc-text)',
                      }}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 700 }}>
                        {value === 'full' ? t('完全访问') : t('变更前确认')}
                      </span>
                      <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                        {value === 'full' ? t('改动直接执行') : t('改动先列清单')}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          </Section>

          <Section title={t('系统提示词')}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: 1, fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                {config.systemPromptEnabled === false
                  ? t('当前：已关闭（助手收不到任何系统提示词，工具定义照发）')
                  : config.systemPrompt?.trim()
                    ? t('当前：已开启 · 自定义内容 {n} 字', { n: config.systemPrompt.trim().length })
                    : t('当前：已开启 · 使用内置默认提示词')}
              </div>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={saving}
                onClick={() => setEditingPrompt(prev => !prev)}
              >
                {t('编辑')}
              </button>
              <CommonSwitch
                checked={config.systemPromptEnabled !== false}
                disabled={saving}
                onChange={next => {
                  void persist(
                    { systemPromptEnabled: next },
                    next ? t('系统提示词已开启') : t('系统提示词已关闭'),
                  )
                }}
              />
            </div>
            {editingPrompt ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: 10,
                  borderRadius: 14,
                  background: 'var(--fc-card)',
                  border: '1px solid var(--fc-border)',
                }}
              >
                <textarea
                  rows={8}
                  value={systemPrompt}
                  spellCheck={false}
                  onChange={e => setSystemPrompt(e.target.value)}
                  placeholder={t('清空 = 回到内置默认（与「恢复默认」等价）。')}
                  style={fieldStyle}
                />
                <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                  {t('这段文本作为 system 消息排在对话最前面。工具的定义与当前配置概览由网关自动附加，不用写在这里。')}
                </div>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    disabled={saving}
                    onClick={() => void restoreDefaultPrompt()}
                  >
                    {t('恢复默认')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-sm is-pill'
                    disabled={saving}
                    onClick={() => setEditingPrompt(false)}
                  >
                    {t('取消')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn is-tonal is-sm is-pill'
                    disabled={saving}
                    onClick={() => void saveSystemPrompt()}
                  >
                    {t('保存')}
                  </button>
                </div>
              </div>
            ) : null}
          </Section>

          <Section title={t('标题设置')}>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                padding: 10,
                borderRadius: 14,
                background: 'var(--fc-card)',
                border: '1px solid var(--fc-border)',
              }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                <span>{t('标题总结模型')}</span>
                <input
                  type='text'
                  value={titleModel}
                  onChange={e => setTitleModel(e.target.value)}
                  placeholder={t('跟随模型（不指定）')}
                  style={fieldStyle}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                <span>{t('标题总结提示词')}</span>
                <textarea
                  rows={4}
                  value={titlePrompt}
                  onChange={e => setTitlePrompt(e.target.value)}
                  placeholder={config.defaultTitlePrompt || ''}
                  style={fieldStyle}
                />
              </label>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                {t('首轮回答完成后自动总结；这会调用所选模型并消耗额度。')}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type='button'
                  className='fc-btn is-tonal is-sm is-pill'
                  disabled={saving}
                  onClick={saveTitle}
                >
                  {t('保存')}
                </button>
              </div>
            </div>
          </Section>

          <Section title={t('工具')}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)' }}>
                {t('{n} / {total}', { n: enabledCount, total: MOBILE_ASSISTANT_TOOLS.length })}
              </span>
              <span style={{ flex: 1 }} />
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={saving}
                onClick={() => setAllTools(true)}
              >
                {t('全选')}
              </button>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                disabled={saving}
                onClick={() => setAllTools(false)}
              >
                {t('全不选')}
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('只改映射配置与启停状态，不动上游模型 ID；映射立即生效（新对话即可用）。')}
            </div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--fc-text-secondary)', marginTop: 2 }}>
              {t('只读 · 不会改动配置')}
            </div>
            {toolRows(readTools)}
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--fc-text-secondary)', marginTop: 4 }}>
              {t('改动类 · 默认需要确认')}
            </div>
            {toolRows(writeTools)}
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('只跳过确认，不扩大工具权限；每次执行仍会记录在对话里。')}
            </div>
          </Section>
        </div>
      )}
    </BottomSheet>
  )
}
