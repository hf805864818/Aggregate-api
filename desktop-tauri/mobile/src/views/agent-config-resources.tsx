import { useCallback, useEffect, useState } from 'react'
import { t } from '../core/i18n'
import {
  buildMcpPayload,
  buildPromptResourcePayload,
  buildSkillPayload,
  mcpTemplate,
  resourceDiffText,
  resourceKindLabel,
  skillTemplate,
  type AgentClient,
  type McpResource,
  type PromptResource,
  type ResourceKind,
  type ResourcePreview,
  type SkillsResource,
} from '../core/agent-config'
import {
  applyAgentResource,
  fetchAgentResource,
  fetchAgentSkill,
  previewAgentResource,
} from '../core/agent-api'
import { AgentWritePreview } from './agent-config-sheets'
import { store } from '../core/store'
import { BottomSheet, CommonCard, EmptyBlock, TonalChip } from '../ui/components'

type PendingChange = {
  payload: Record<string, unknown>
  preview: ResourcePreview
  title: string
  deleting: boolean
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function AgentResourcesView({ client, kind }: { client: AgentClient; kind: ResourceKind }) {
  const capabilities = client.resources
  const supported = capabilities?.[kind] === true
  const [data, setData] = useState<PromptResource | SkillsResource | McpResource | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [revision, setRevision] = useState('absent')
  const [selected, setSelected] = useState('')
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [pending, setPending] = useState<PendingChange | null>(null)
  const [dialogError, setDialogError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!supported) return
    setLoading(true)
    setError('')
    try {
      const result = await fetchAgentResource<PromptResource | SkillsResource | McpResource>(client.id, kind)
      setData(result)
      setSelected('')
      setName('')
      if (kind === 'prompt') {
        const prompt = result as PromptResource
        setDraft(prompt.content || '')
        setRevision(prompt.revision || 'absent')
      } else if (kind === 'mcp') {
        const mcp = result as McpResource
        setDraft('')
        setRevision(mcp.revision || 'absent')
      } else {
        setDraft('')
        setRevision('absent')
      }
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setLoading(false)
    }
  }, [client.id, kind, supported])

  useEffect(() => {
    setData(null)
    setEditorOpen(false)
    setPending(null)
    setDialogError('')
    void load()
  }, [load])

  const prompt = kind === 'prompt' && data && 'content' in data ? (data as PromptResource) : null
  const skills = kind === 'skills' && data && 'items' in data ? (data as SkillsResource) : null
  const mcp = kind === 'mcp' && data && 'servers' in data ? (data as McpResource) : null
  const skill = skills?.items.find(item => item.id === selected)

  const closeEditor = () => {
    setEditorOpen(false)
    setPending(null)
    setDialogError('')
  }

  const prepare = async (payload: Record<string, unknown>, title: string, deleting = false) => {
    if (busy || !data) return
    setBusy(true)
    setError('')
    setDialogError('')
    try {
      const preview = await previewAgentResource(client.id, payload)
      if (!preview.hasChanges) {
        store.toast(t('内容已经一致，无需写入'), 'info')
        return
      }
      setPending({ payload, preview, title, deleting })
    } catch (failure) {
      const message = errorText(failure)
      if (editorOpen) setDialogError(message)
      else setError(message)
    } finally {
      setBusy(false)
    }
  }

  const openCreate = () => {
    if (busy) return
    setSelected('')
    setCreating(true)
    setDialogError('')
    setPending(null)
    setEditorOpen(true)
    if (kind === 'skills') {
      setName('')
      setRevision('absent')
      setDraft(skillTemplate())
    } else if (kind === 'mcp') {
      setName('')
      setRevision(mcp?.revision || 'absent')
      setDraft(JSON.stringify(mcpTemplate(client.id), null, 2))
    }
  }

  const openSkill = async (id: string) => {
    if (busy) return
    const item = skills?.items.find(entry => entry.id === id)
    setSelected(id)
    setCreating(false)
    setDialogError('')
    setPending(null)
    setBusy(true)
    try {
      const detail = await fetchAgentSkill(client.id, id)
      setName(item?.name || id)
      setDraft(detail.content || '')
      setRevision(detail.revision || 'absent')
      setEditorOpen(true)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const openMcp = (serverName: string) => {
    if (busy) return
    const server = mcp?.servers.find(item => item.name === serverName)
    if (!server) return
    setSelected(serverName)
    setCreating(false)
    setName(server.name)
    setRevision(mcp?.revision || 'absent')
    setDraft(JSON.stringify(server.config || mcpTemplate(client.id), null, 2))
    setDialogError('')
    setPending(null)
    setEditorOpen(true)
  }

  const saveEditor = () => {
    if (busy) return
    setDialogError('')
    try {
      if (kind === 'skills') {
        const payload = buildSkillPayload({ creating, name, id: selected, revision, content: draft })
        void prepare(payload, creating ? name.trim() : (skill?.name || name.trim() || selected))
        return
      }
      if (kind === 'mcp') {
        const payload = buildMcpPayload({ creating, name, revision, draft })
        void prepare(payload, name.trim())
        return
      }
    } catch (failure) {
      setDialogError(errorText(failure))
    }
  }

  const applyPending = async () => {
    if (busy || !pending) return
    setBusy(true)
    setDialogError('')
    try {
      await applyAgentResource(client.id, { ...pending.payload, token: pending.preview.token })
      store.toast(t('客户端资源已保存并校验'), 'success')
      closeEditor()
      await load()
    } catch (failure) {
      setDialogError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const deleteSkill = (id: string, itemName: string) => {
    const item = skills?.items.find(entry => entry.id === id)
    if (!item || busy) return
    void prepare(buildSkillPayload({
      creating: false,
      id,
      revision: item.revision,
      content: '',
      deleting: true,
    }), itemName || item.name, true)
  }

  const deleteMcp = (serverName: string) => {
    if (!mcp || busy) return
    void prepare({ kind: 'mcp', name: serverName, revision: mcp.revision, delete: true }, serverName, true)
  }

  const confirmDelete = (title: string, message: string, action: () => void) => {
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') return
    try {
      if (!window.confirm(`${title}\n\n${message}`)) return
    } catch {
      return
    }
    action()
  }

  if (!supported) {
    return (
      <div className='fc-common-card' style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
        {capabilities?.note || t('尚未支持这个客户端的资源管理')}
      </div>
    )
  }

  const editorTitle = kind === 'skills'
    ? (creating ? t('新建 Skill') : t('编辑 Skill'))
    : (creating ? t('新增 MCP') : t('编辑 MCP'))
  const targetName = pending?.title || name

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5, flex: 1 }}>
          {capabilities?.note}
        </p>
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          {kind === 'skills' || kind === 'mcp' ? (
            <button type='button' className='fc-btn is-primary' disabled={busy} onClick={openCreate}>
              {kind === 'skills' ? t('新建 Skill') : t('新增 MCP')}
            </button>
          ) : null}
          <button type='button' className='fc-btn' disabled={busy || loading} onClick={() => void load()}>
            {t('刷新')}
          </button>
        </div>
      </div>

      {error ? (
        <div className='fc-alert-danger' style={{ padding: '8px 10px', borderRadius: 10, fontSize: 12.5, color: 'var(--fc-danger)', background: 'var(--fc-danger-bg, rgba(207,34,46,.12))' }}>
          {error}
        </div>
      ) : null}

      {loading && !data ? <EmptyBlock icon='refresh' title={t('加载中…')} /> : null}

      {prompt ? (
        <CommonCard>
          <code className='fc-mono' style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--fc-text-secondary)' }}>
            {prompt.path}
          </code>
          {!prompt.exists ? (
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('文件尚不存在，保存时会新建。')}</div>
          ) : null}
          <textarea
            className='fc-textarea fc-mono'
            rows={14}
            style={{ minHeight: 260 }}
            value={draft}
            disabled={busy}
            onChange={event => setDraft(event.target.value)}
          />
          <button
            type='button'
            className='fc-btn is-primary'
            disabled={busy || draft === (prompt.content || '')}
            onClick={() => void prepare(buildPromptResourcePayload(draft, revision), t('提示词'))}
          >
            {t('预览并保存')}
          </button>
        </CommonCard>
      ) : null}

      {skills ? (
        <>
          <code className='fc-mono' style={{ fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: 'var(--fc-text-secondary)' }}>
            {(skills.roots || []).join('\n')}
          </code>
          {!skills.items.length ? (
            <EmptyBlock icon='cube' title={t('这个客户端还没有 Skill')} />
          ) : (
            skills.items.map(item => (
              <CommonCard key={item.id}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 14, fontWeight: 700, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.name}
                  </span>
                  {item.linked ? <TonalChip>{t('只读')}</TonalChip> : null}
                </div>
                {item.description ? (
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>{item.description}</p>
                ) : null}
                <code className='fc-mono' style={{ fontSize: 11, wordBreak: 'break-all', color: 'var(--fc-text-tertiary)' }}>{item.path}</code>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type='button' className='fc-btn' disabled={busy} onClick={() => void openSkill(item.id)}>
                    {item.linked ? t('查看') : t('编辑')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn'
                    disabled={busy || item.linked}
                    onClick={() => confirmDelete(
                      t('确认删除客户端资源'),
                      t('删除只移除 SKILL.md，辅助文件保留在原目录；不会执行其中的脚本。'),
                      () => deleteSkill(item.id, item.name),
                    )}
                  >
                    {t('删除')}
                  </button>
                </div>
              </CommonCard>
            ))
          )}
        </>
      ) : null}

      {mcp ? (
        <>
          <code className='fc-mono' style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--fc-text-secondary)' }}>{mcp.path}</code>
          {client.id === 'dsh' ? (
            <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
              {t('动态表达式、独立作用域或全局覆盖的 MCP 为只读，请在 DSH 中编辑。')}
            </p>
          ) : null}
          {!mcp.servers.length ? (
            <EmptyBlock icon='cube' title={t('这个客户端还没有 MCP')} />
          ) : (
            mcp.servers.map(item => (
              <CommonCard key={item.name}>
                <div style={{ fontSize: 14, fontWeight: 700, wordBreak: 'break-all' }}>{item.name}</div>
                {item.endpoint ? (
                  <code className='fc-mono' style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--fc-text-secondary)' }}>{item.endpoint}</code>
                ) : null}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type='button' className='fc-btn' disabled={busy || item.editable === false} onClick={() => openMcp(item.name)}>
                    {t('编辑')}
                  </button>
                  <button
                    type='button'
                    className='fc-btn'
                    disabled={busy || item.deletable === false}
                    onClick={() => confirmDelete(t('确认删除客户端资源'), item.name, () => deleteMcp(item.name))}
                  >
                    {t('删除')}
                  </button>
                </div>
              </CommonCard>
            ))
          )}
        </>
      ) : null}

      <BottomSheet
        open={editorOpen || Boolean(pending)}
        title={pending ? (pending.deleting ? t('确认删除客户端资源') : t('确认写入客户端资源')) : editorTitle}
        onClose={() => {
          if (!busy) closeEditor()
        }}
        footer={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {pending && editorOpen ? (
              <button
                type='button'
                className='fc-btn'
                disabled={busy}
                onClick={() => {
                  setPending(null)
                  setDialogError('')
                }}
              >
                {t('返回编辑')}
              </button>
            ) : null}
            <span style={{ flex: 1 }} />
            <button type='button' className='fc-btn' disabled={busy} onClick={closeEditor}>
              {t('取消')}
            </button>
            {pending ? (
              <button
                type='button'
                className={`fc-btn is-primary ${pending.deleting ? 'is-danger' : ''}`}
                disabled={busy}
                onClick={() => void applyPending()}
              >
                {t('确认')}
              </button>
            ) : (
              <button
                type='button'
                className='fc-btn is-primary'
                disabled={busy || Boolean(skill?.linked) || (creating && !name.trim()) || kind === 'skills' && creating && !name.trim()}
                onClick={saveEditor}
              >
                {t('预览并保存')}
              </button>
            )}
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {pending ? (
            <>
              <div style={{ fontSize: 14, fontWeight: 700, wordBreak: 'break-all' }}>{targetName}</div>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                {t('所有操作作用在网关所在机器。')}
              </p>
              {pending.deleting && kind === 'skills' ? (
                <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>
                  {t('删除只移除 SKILL.md，辅助文件保留在原目录；不会执行其中的脚本。')}
                </p>
              ) : null}
              <AgentWritePreview warnings={pending.preview.warnings} files={pending.preview.files} secretNote={false} />
              {pending.preview.files.length > 0 ? (
                <details>
                  <summary style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>{t('查看文件改动')}</summary>
                  {pending.preview.files.map(file => (
                    <pre key={file.path} className='fc-mono' style={{ fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', margin: '6px 0 0' }}>
                      {resourceDiffText(file)}
                    </pre>
                  ))}
                </details>
              ) : null}
            </>
          ) : kind === 'skills' ? (
            <>
              <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{editorTitle} · {resourceKindLabel(kind)}</div>
              {creating ? (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                  <span style={{ color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{t('Skill 目录名')}</span>
                  <input
                    className='fc-input fc-mono'
                    placeholder='my-skill'
                    value={name}
                    disabled={busy}
                    onChange={event => setName(event.target.value)}
                  />
                </label>
              ) : (
                <code className='fc-mono' style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--fc-text-secondary)' }}>{skill?.path || selected}</code>
              )}
              {skill?.description ? (
                <p style={{ margin: 0, fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>{skill.description}</p>
              ) : null}
              <textarea
                className='fc-textarea fc-mono'
                rows={16}
                style={{ minHeight: 300 }}
                value={draft}
                disabled={busy || Boolean(skill?.linked)}
                readOnly={Boolean(skill?.linked)}
                onChange={event => setDraft(event.target.value)}
              />
              <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                {t('删除只移除 SKILL.md，辅助文件保留在原目录；不会执行其中的脚本。')}
              </p>
            </>
          ) : (
            <>
              <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{editorTitle} · MCP</div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                <span style={{ color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{t('MCP 服务名称')}</span>
                <input
                  className='fc-input fc-mono'
                  value={name}
                  disabled={!creating || busy}
                  onChange={event => setName(event.target.value)}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                <span style={{ color: 'var(--fc-text-secondary)', fontWeight: 600 }}>{t('客户端原生 MCP 配置（JSON）')}</span>
                <textarea
                  className='fc-textarea fc-mono'
                  rows={14}
                  style={{ minHeight: 260 }}
                  value={draft}
                  disabled={busy}
                  onChange={event => setDraft(event.target.value)}
                />
              </label>
              <p style={{ margin: 0, fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
                {t('仅修改所选 MCP 条目，保留其它配置和注释；保存不会启动服务。')}
              </p>
            </>
          )}
          {dialogError ? (
            <div style={{ padding: '8px 10px', borderRadius: 10, fontSize: 12.5, color: 'var(--fc-danger)', background: 'var(--fc-danger-bg, rgba(207,34,46,.12))', wordBreak: 'break-word' }}>
              {dialogError}
            </div>
          ) : null}
        </div>
      </BottomSheet>
    </div>
  )
}
