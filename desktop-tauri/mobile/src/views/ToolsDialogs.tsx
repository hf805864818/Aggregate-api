import { useEffect, useRef, useState } from 'react'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  countInstalledTargets,
  emptyMcpForm,
  installedTargetKeys,
  installNoApiKeyNeeded,
  isStandaloneSkill,
  mcpFormFromDetail,
  nextKvRowId,
  parseMcpJsonSnippet,
  skillReplacePackage,
  skillUploadPayload,
  summarizeOutcomes,
  targetStatusLabel,
  validateCustomMcpForm,
  validateSkillFile,
  type ApiKeyOption,
  type CustomMcpFormState,
  type CustomMcpTransport,
  type CustomSkillInspectResult,
  type InstallOutcome,
  type InstallTarget,
  type ParsedMcpCandidate,
  type SkillPackageFile,
  type ToolService,
} from '../core/tools-data'
import {
  createCustomMcp,
  createCustomSkill,
  deleteCustomMcp,
  deleteCustomSkill,
  fetchCustomMcp,
  fetchInstallTargets,
  fetchToolApiKeys,
  inspectCustomSkill,
  installMcpOnServer,
  installSkillOnServer,
  uninstallMcpOnServer,
  uninstallSkillOnServer,
  updateCustomMcp,
  updateCustomSkill,
} from '../core/tools-api'
import { BottomSheet, EmptyBlock, SegmentedControl, TonalChip } from '../ui/components'
import { PickerSheet, PickerTrigger, type PickerOption } from '../ui/pickers'
import { CheckRow, CodeChip, ErrorBox, Field, FieldBlock, KvEditor, NoticeBox } from './ToolsUi'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/* ─── 自定义 MCP 弹层 ─────────────────────────────────────── */

const JSON_PLACEHOLDER = `{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp"]
    }
  }
}`

export function CustomMcpDialog({
  editingId,
  onClose,
  onSaved,
}: {
  editingId?: string
  onClose: () => void
  onSaved: (service?: ToolService) => void
}) {
  const editing = Boolean(editingId)
  const [mode, setMode] = useState<'form' | 'json'>('form')
  const [loading, setLoading] = useState(editing)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [form, setForm] = useState<CustomMcpFormState>(() => emptyMcpForm())
  const [rawJson, setRawJson] = useState('')
  const [parsedList, setParsedList] = useState<ParsedMcpCandidate[]>([])
  const [selectedImport, setSelectedImport] = useState<string[]>([])

  const patchForm = (patch: Partial<CustomMcpFormState>) => setForm(current => ({ ...current, ...patch }))

  useEffect(() => {
    if (!editingId) return
    let alive = true
    setLoading(true)
    setError('')
    fetchCustomMcp(editingId)
      .then(result => {
        if (alive) setForm(mcpFormFromDetail(result.mcp))
      })
      .catch(failure => {
        if (alive) setError(messageOf(failure))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [editingId])

  const applyCandidateToForm = (candidate: ParsedMcpCandidate) => {
    const { payload } = candidate
    setForm(current => ({
      ...current,
      serverName: candidate.server_name,
      displayName: payload.name || candidate.server_name,
      description: payload.description || '',
      transport: payload.transport,
      url: payload.url || '',
      headers: (payload.headers || []).map(item => ({
        id: nextKvRowId(),
        key: item.key,
        value: item.value || '',
      })),
      command: payload.command || '',
      argsText: (payload.args || []).join('\n'),
      envRows: (payload.env || []).map(item => ({
        id: nextKvRowId(),
        key: item.key,
        value: item.value || '',
      })),
      cwd: payload.cwd || '',
      timeoutText: String(payload.timeout_seconds ?? 60),
    }))
    setMode('form')
    setNotice(t('已解析配置并填入表单，请核对后保存。'))
    setError('')
  }

  const handleParseJson = () => {
    setError('')
    setNotice('')
    const { items, error: parseErr } = parseMcpJsonSnippet(rawJson)
    if (parseErr) {
      setError(parseErr)
      setParsedList([])
      return
    }
    if (items.length === 1) {
      applyCandidateToForm(items[0])
      return
    }
    setParsedList(items)
    setSelectedImport(items.map(item => item.server_name).filter(Boolean))
  }

  const submitBatchImport = async () => {
    const targets = parsedList.filter(item => selectedImport.includes(item.server_name))
    if (!targets.length) {
      setError(t('请至少选择一个要导入的 MCP'))
      return
    }
    setBusy(true)
    setError('')
    let ok = 0
    const failures: string[] = []
    for (const item of targets) {
      try {
        await createCustomMcp(item.payload)
        ok += 1
      } catch (failure) {
        failures.push(`${item.server_name}：${messageOf(failure)}`)
      }
    }
    setBusy(false)
    if (ok > 0) {
      store.toast(t('已添加 {count} 个自定义 MCP', { count: ok }), 'success')
      onSaved()
    }
    if (failures.length) {
      setError(failures.join('\n'))
    } else {
      onClose()
    }
  }

  const submitForm = async () => {
    setError('')
    setNotice('')
    const checked = validateCustomMcpForm(form, { editing })
    if (!checked.ok) {
      setError(checked.error)
      return
    }
    setBusy(true)
    try {
      const result = editingId ? await updateCustomMcp(editingId, checked.payload) : await createCustomMcp(checked.payload)
      store.toast(editing ? t('自定义 MCP 已更新') : t('自定义 MCP 已添加'), 'success')
      onSaved(result.service)
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  const transports: Array<{ value: CustomMcpTransport; label: string }> = [
    { value: 'stdio', label: t('本地命令') },
    { value: 'http', label: t('远程 HTTP') },
    { value: 'sse', label: t('远程 SSE') },
  ]

  const footer =
    mode === 'json' && !editing ? (
      parsedList.length > 1 ? (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 2 }}
            disabled={busy || !selectedImport.length}
            onClick={() => void submitBatchImport()}
          >
            {t('批量导入（{count}）', { count: selectedImport.length })}
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 2 }}
            disabled={busy || !rawJson.trim()}
            onClick={handleParseJson}
          >
            {t('解析并下一步')}
          </button>
        </div>
      )
    ) : (
      <div style={{ display: 'flex', gap: 8 }}>
        <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
          {t('取消')}
        </button>
        <button
          type='button'
          className='fc-btn is-primary'
          style={{ flex: 2 }}
          disabled={busy || loading}
          onClick={() => void submitForm()}
        >
          {busy ? t('保存中…') : editing ? t('保存修改') : t('添加')}
        </button>
      </div>
    )

  return (
    <BottomSheet open title={editing ? t('编辑自定义 MCP') : t('添加自定义 MCP')} onClose={onClose} footer={footer}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {!editing ? (
          <SegmentedControl
            value={mode}
            onChange={value => {
              if (value === 'form' || value === 'json') {
                setMode(value)
                setError('')
              }
            }}
            options={[
              { id: 'form', label: t('表单填写') },
              { id: 'json', label: t('粘贴 JSON 导入') },
            ]}
          />
        ) : null}

        {loading ? (
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在加载配置…')}</div>
        ) : mode === 'json' ? (
          <>
            <Field
              label={t('MCP 配置 JSON')}
              hint={t('支持直接粘贴 Claude、Cursor、OpenCode、VS Code 等常见 MCP JSON 配置，单条将自动填入表单，多条支持批量导入。')}
            >
              <textarea
                className='fc-textarea'
                rows={9}
                value={rawJson}
                placeholder={JSON_PLACEHOLDER}
                style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12 }}
                onChange={event => setRawJson(event.currentTarget.value)}
              />
            </Field>
            <div>
              <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={busy || !rawJson.trim()} onClick={handleParseJson}>
                {t('解析配置')}
              </button>
            </div>
            {parsedList.length > 1 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderRadius: 12, background: 'var(--fc-inset)', padding: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {t('识别到 {count} 个 MCP，请勾选要导入的项目', { count: parsedList.length })}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {parsedList.map(item => (
                    <div key={item.server_name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <CheckRow
                          checked={selectedImport.includes(item.server_name)}
                          title={item.server_name}
                          subtitle={<TonalChip>{transports.find(item2 => item2.value === item.payload.transport)?.label}</TonalChip>}
                          note={
                            item.payload.transport === 'stdio'
                              ? [item.payload.command, ...(item.payload.args || [])].join(' ')
                              : item.payload.url
                          }
                          onToggle={() =>
                            setSelectedImport(current =>
                              current.includes(item.server_name)
                                ? current.filter(name => name !== item.server_name)
                                : [...current, item.server_name],
                            )
                          }
                        />
                      </div>
                      <button
                        type='button'
                        className='fc-btn is-tonal is-sm is-pill'
                        onClick={() => applyCandidateToForm(item)}
                      >
                        {t('填入表单')}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <NoticeBox message={notice} />
            <Field
              label={t('服务标识')}
              hint={editing ? t('已写入客户端的标识不可修改') : t('写入客户端配置的键名，仅支持字母、数字、- 和 _')}
            >
              <input
                className='fc-input'
                value={form.serverName}
                disabled={editing}
                placeholder='context7'
                onChange={event => patchForm({ serverName: event.currentTarget.value })}
              />
            </Field>
            <Field label={t('显示名称')}>
              <input
                className='fc-input'
                value={form.displayName}
                placeholder={t('可选，默认同服务标识')}
                onChange={event => patchForm({ displayName: event.currentTarget.value })}
              />
            </Field>
            <Field label={t('简介')}>
              <input
                className='fc-input'
                value={form.description}
                placeholder={t('可选，用于说明该 MCP 的用途')}
                onChange={event => patchForm({ description: event.currentTarget.value })}
              />
            </Field>
            <FieldBlock label={t('连接类型')}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {transports.map(item => (
                  <button
                    key={item.value}
                    type='button'
                    className={`fc-btn is-sm is-pill ${form.transport === item.value ? 'is-primary' : 'is-tonal'}`}
                    onClick={() => patchForm({ transport: item.value })}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </FieldBlock>

            {form.transport === 'stdio' ? (
              <>
                <Field label={t('启动命令')}>
                  <input
                    className='fc-input'
                    value={form.command}
                    placeholder='npx'
                    onChange={event => patchForm({ command: event.currentTarget.value })}
                  />
                </Field>
                <Field label={t('命令参数')} hint={t('可选，每行填写一个参数，如 -y')}>
                  <textarea
                    className='fc-textarea'
                    rows={3}
                    value={form.argsText}
                    style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12 }}
                    onChange={event => patchForm({ argsText: event.currentTarget.value })}
                  />
                </Field>
                <Field label={t('工作目录')}>
                  <input
                    className='fc-input'
                    value={form.cwd}
                    placeholder={t('可选，命令执行时的工作目录')}
                    onChange={event => patchForm({ cwd: event.currentTarget.value })}
                  />
                </Field>
                <KvEditor
                  label={t('环境变量')}
                  keyPlaceholder='API_KEY'
                  valuePlaceholder={t('环境变量值')}
                  rows={form.envRows}
                  onChange={rows => patchForm({ envRows: rows })}
                />
              </>
            ) : (
              <>
                <Field label={t('服务地址')}>
                  <input
                    className='fc-input'
                    value={form.url}
                    placeholder='https://mcp.example.com/mcp'
                    onChange={event => patchForm({ url: event.currentTarget.value })}
                  />
                </Field>
                <KvEditor
                  label={t('请求头')}
                  keyPlaceholder='Authorization'
                  valuePlaceholder='Bearer ...'
                  rows={form.headers}
                  onChange={rows => patchForm({ headers: rows })}
                />
              </>
            )}

            <Field label={t('执行超时（秒）')} hint={t('填 0 表示跟随客户端默认')}>
              <input
                className='fc-input'
                type='number'
                min={0}
                max={600}
                value={form.timeoutText}
                onChange={event => patchForm({ timeoutText: event.currentTarget.value })}
              />
            </Field>
          </>
        )}

        <ErrorBox message={error} />
      </div>
    </BottomSheet>
  )
}

/* ─── 自定义 Skill 上传 / 重新上传 ─────────────────────────── */

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const raw = String(reader.result || '')
      const comma = raw.indexOf(',')
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw)
    }
    reader.onerror = () => reject(reader.error || new Error(t('读取文件失败')))
    reader.readAsDataURL(file)
  })
}

export type ReplacingSkillTarget = {
  id: string
  slug: string
  name: string
  description: string
  version: string
}

export function CustomSkillDialog({
  replacing,
  onClose,
  onUploaded,
}: {
  replacing?: ReplacingSkillTarget | null
  onClose: () => void
  onUploaded: (service?: ToolService) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [staged, setStaged] = useState<SkillPackageFile | null>(null)
  const [inspected, setInspected] = useState<CustomSkillInspectResult | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [slug, setSlug] = useState(replacing?.slug || '')
  const [name, setName] = useState(replacing?.name || '')
  const [version, setVersion] = useState(replacing?.version || '1.0.0')
  const [description, setDescription] = useState(replacing?.description || '')

  const handleFile = async (file: File) => {
    setError('')
    const checked = validateSkillFile(file.name, file.size)
    if (checked.error || !checked.format) {
      setError(checked.error || t('仅支持上传 .zip 压缩包或 .md（SKILL.md）文件'))
      return
    }
    setInspecting(true)
    try {
      const payload: SkillPackageFile =
        checked.format === 'zip'
          ? { format: 'zip', filename: file.name, size: file.size, content_base64: await readFileBase64(file) }
          : { format: 'markdown', filename: file.name, size: file.size, content_text: await file.text() }
      const result = await inspectCustomSkill({
        filename: payload.filename,
        format: payload.format,
        content_base64: payload.content_base64,
        content_text: payload.content_text,
      })
      setStaged(payload)
      setInspected(result)
      if (!replacing) {
        setSlug(result.suggested_slug || '')
        setName(result.name || result.suggested_slug || '')
        setVersion(result.version || '1.0.0')
        setDescription(result.description || '')
      } else {
        if (result.version) setVersion(result.version)
        if (!name.trim() && result.name) setName(result.name)
        if (!description.trim() && result.description) setDescription(result.description)
      }
    } catch (failure) {
      setStaged(null)
      setInspected(null)
      setError(messageOf(failure))
    } finally {
      setInspecting(false)
    }
  }

  const submit = async () => {
    if (!staged) {
      setError(t('请先选择 ZIP 压缩包或 SKILL.md 文件'))
      return
    }
    const cleanSlug = slug.trim()
    if (!replacing && !cleanSlug) {
      setError(t('请填写目录标识'))
      return
    }
    setBusy(true)
    setError('')
    try {
      if (replacing) {
        const result = await updateCustomSkill(replacing.id, {
          name: name.trim() || replacing.name,
          description: description.trim(),
          version: version.trim() || replacing.version,
          replace_package: skillReplacePackage(staged),
        })
        store.toast(t('Skill 包已更新'), 'success')
        onUploaded(result.service)
      } else {
        const result = await createCustomSkill(
          skillUploadPayload({ slug: cleanSlug, name, description, version, staged }),
        )
        store.toast(t('自定义 Skill 已上传'), 'success')
        onUploaded(result.service)
      }
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={replacing ? t('重新上传 Skill 包') : t('上传自定义 Skill')}
      onClose={() => {
        if (!busy && !inspecting) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy || inspecting} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 2 }}
            disabled={busy || inspecting || !staged}
            onClick={() => void submit()}
          >
            {busy ? t('保存中…') : replacing ? t('更新包') : t('确认上传')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <input
          ref={inputRef}
          type='file'
          accept='.zip,.md,text/markdown,application/zip'
          style={{ display: 'none' }}
          onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void handleFile(file)
          }}
        />
        <button
          type='button'
          disabled={inspecting || busy}
          onClick={() => inputRef.current?.click()}
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 6,
            padding: '18px 14px',
            borderRadius: 14,
            border: '1.5px dashed var(--fc-border)',
            background: 'var(--fc-inset)',
            color: 'var(--fc-text)',
          }}
        >
          {inspecting ? (
            <span style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在解析 Skill 文件…')}</span>
          ) : (
            <>
              <span style={{ fontSize: 13.5, fontWeight: 600, wordBreak: 'break-all' }}>
                {staged ? staged.filename : t('点击选择 ZIP 压缩包 / SKILL.md')}
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {staged
                  ? t('{kind} · {size} · 点击可重新选择', {
                      kind: staged.format === 'zip' ? t('ZIP 压缩包') : 'SKILL.md',
                      size:
                        staged.size >= 1024 * 1024
                          ? `${(staged.size / (1024 * 1024)).toFixed(1)} MB`
                          : staged.size >= 1024
                            ? `${Math.max(1, Math.round(staged.size / 1024))} KB`
                            : `${staged.size} B`,
                    })
                  : t('ZIP 包内需包含 SKILL.md（≤ 10 MB）；单文件 .md ≤ 1 MB')}
              </span>
            </>
          )}
        </button>

        {inspected ? (
          <>
            <div style={{ borderRadius: 12, background: 'var(--fc-inset)', padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
                <TonalChip tone='primary'>{inspected.format === 'zip' ? 'ZIP' : 'Markdown'}</TonalChip>
                <span style={{ color: 'var(--fc-text-secondary)' }}>
                  {t('共 {count} 个文件，{size}', {
                    count: inspected.files.length,
                    size:
                      inspected.total_bytes >= 1024 * 1024
                        ? `${(inspected.total_bytes / (1024 * 1024)).toFixed(1)} MB`
                        : `${Math.max(1, Math.round(inspected.total_bytes / 1024))} KB`,
                  })}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {inspected.files.slice(0, 30).map(file => (
                  <CodeChip key={file}>{file}</CodeChip>
                ))}
                {inspected.files.length > 30 ? (
                  <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>+{inspected.files.length - 30}</span>
                ) : null}
              </div>
            </div>
            {!inspected.has_frontmatter ? (
              <NoticeBox
                tone='warning'
                message={
                  inspected.format === 'markdown'
                    ? t('该 Markdown 未包含标准头部元信息，上传时将按下方名称与简介自动补齐，以便各客户端识别。')
                    : t('压缩包里的 SKILL.md 缺少标准头部元信息（name / description），部分客户端可能无法识别。')
                }
              />
            ) : null}
            <Field label={t('目录标识')} hint={replacing ? t('目录标识不可修改') : t('安装到客户端 skills 目录的文件夹名')}>
              <input
                className='fc-input'
                value={slug}
                disabled={Boolean(replacing)}
                placeholder='my-skill'
                onChange={event => setSlug(event.currentTarget.value)}
              />
            </Field>
            <Field label={t('版本号')}>
              <input className='fc-input' value={version} placeholder='1.0.0' onChange={event => setVersion(event.currentTarget.value)} />
            </Field>
            <Field label={t('显示名称')}>
              <input
                className='fc-input'
                value={name}
                placeholder={t('展示在列表中的名称')}
                onChange={event => setName(event.currentTarget.value)}
              />
            </Field>
            <Field label={t('简介')}>
              <input
                className='fc-input'
                value={description}
                placeholder={t('简要说明此 Skill 的用途')}
                onChange={event => setDescription(event.currentTarget.value)}
              />
            </Field>
          </>
        ) : null}

        <ErrorBox message={error} />
      </div>
    </BottomSheet>
  )
}

/* ─── 删除自定义项 ─────────────────────────────────────────── */

export function DeleteToolDialog({
  service,
  onClose,
  onDeleted,
}: {
  service: ToolService
  onClose: () => void
  onDeleted: () => void
}) {
  const [installedCount, setInstalledCount] = useState(0)
  const [alsoUninstall, setAlsoUninstall] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const label = service.name?.trim() || service.package_name || service.id
  const isSkill = service.protocol === 'skill'

  useEffect(() => {
    let alive = true
    fetchInstallTargets(service.id, isSkill ? 'skill' : 'mcp', {
      packageName: service.package_name,
      transport: service.transport,
    })
      .then(result => {
        if (!alive) return
        const count = countInstalledTargets(result.targets || [])
        setInstalledCount(count)
        if (count > 0) setAlsoUninstall(true)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [service.id, service.package_name, service.transport, isSkill])

  const confirmDelete = async () => {
    setBusy(true)
    setError('')
    try {
      const result = isSkill
        ? await deleteCustomSkill(service.id, alsoUninstall)
        : await deleteCustomMcp(service.id, alsoUninstall)
      const failed = (result.uninstall_results || []).filter(item => !item.ok)
      if (failed.length) store.toast(t('已删除，但部分客户端移除失败'), 'info')
      else store.toast(isSkill ? t('自定义 Skill 已删除') : t('自定义 MCP 已删除'), 'success')
      onDeleted()
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={isSkill ? t('删除自定义 Skill') : t('删除自定义 MCP')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button type='button' className='fc-btn is-danger' style={{ flex: 1 }} disabled={busy} onClick={() => void confirmDelete()}>
            {busy ? t('删除中…') : t('确认删除')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.6 }}>
          {t('确定要删除「{name}」吗？删除后将从 Agent2API 列表中移除且无法撤销。', { name: label })}
        </p>
        {installedCount > 0 ? (
          <div style={{ borderRadius: 12, background: 'var(--fc-inset)', padding: '4px 8px' }}>
            <CheckRow
              checked={alsoUninstall}
              title={t('同时从远程服务器已接入的 {count} 个客户端中移除此配置', { count: installedCount })}
              onToggle={() => setAlsoUninstall(current => !current)}
            />
          </div>
        ) : null}
        <ErrorBox message={error} />
      </div>
    </BottomSheet>
  )
}

/* ─── 安装 / 卸载（仅服务器侧 /api/tools/*） ──────────────── */

export function InstallToolDialog({
  service,
  mode,
  onClose,
  onDone,
}: {
  service: ToolService
  mode: 'skill' | 'mcp'
  onClose: () => void
  onDone: () => void
}) {
  const [targets, setTargets] = useState<InstallTarget[]>([])
  const [keys, setKeys] = useState<ApiKeyOption[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [keyId, setKeyId] = useState('')
  const [variant, setVariant] = useState<'node' | 'python'>(service.recommended_variant === 'python' ? 'python' : 'node')
  const [mcpMode, setMcpMode] = useState<'bridge' | 'http'>(
    service.id === 'vision' || service.id === 'image-generation' ? 'bridge' : 'http',
  )
  const [outputDirectory, setOutputDirectory] = useState('')
  const [referenceDirectories, setReferenceDirectories] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState<InstallOutcome[] | null>(null)
  const [keyPicker, setKeyPicker] = useState(false)

  const standaloneSkill = mode === 'skill' && isStandaloneSkill(service)
  const customMcp = mode === 'mcp' && service.custom === true
  const customSkill = mode === 'skill' && service.custom === true
  const noApiKeyNeeded = installNoApiKeyNeeded(service, mode)
  const imageService = service.id === 'image-generation'
  const label = service.name?.trim() || service.package_name || service.id

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    Promise.all([
      fetchInstallTargets(service.id, mode, { packageName: service.package_name, transport: service.transport }),
      noApiKeyNeeded ? Promise.resolve({ keys: [] as ApiKeyOption[] }) : fetchToolApiKeys(),
    ])
      .then(([targetResult, keyResult]) => {
        if (!alive) return
        const list = targetResult.targets || []
        setTargets(list)
        setKeys(keyResult.keys || [])
        setSelected(list.filter(target => target.detected && target.supported !== false).map(target => target.key))
        setKeyId((keyResult.keys || [])[0]?.id || '')
      })
      .catch(failure => {
        if (alive) setError(messageOf(failure))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [service.id, service.package_name, service.transport, mode, noApiKeyNeeded])

  const toggleTarget = (key: string) =>
    setSelected(current => (current.includes(key) ? current.filter(item => item !== key) : [...current, key]))
  const availableTargets = targets.filter(target => target.supported !== false)
  const allSelected = availableTargets.length > 0 && availableTargets.every(target => selected.includes(target.key))
  const toggleAll = () => setSelected(allSelected ? [] : availableTargets.map(target => target.key))

  const submit = async () => {
    if (!selected.length) {
      setError(t('请至少选择一个目标'))
      return
    }
    if (customSkill && service.package_missing) {
      setError(t('本地 Skill 包文件缺失，请先在详情页重新上传'))
      return
    }
    if (!noApiKeyNeeded && !keyId) {
      setError(t('请先选择 API Key'))
      return
    }
    if (imageService && mcpMode === 'bridge' && !outputDirectory.trim()) {
      setError(t('请选择图片输出目录'))
      return
    }
    setBusy(true)
    setError('')
    setResults(null)
    try {
      const response =
        mode === 'skill'
          ? standaloneSkill || service.requires_api_key === false
            ? await installSkillOnServer({ service_id: service.id, clients: selected })
            : await installSkillOnServer({ service_id: service.id, variant, api_key_id: keyId, clients: selected })
          : customMcp
            ? await installMcpOnServer({ service_id: service.id, clients: selected })
            : await installMcpOnServer({
                service_id: service.id,
                mode: mcpMode,
                api_key_id: keyId,
                clients: selected,
                ...(imageService && mcpMode === 'bridge'
                  ? {
                      output_directory: outputDirectory.trim(),
                      reference_directories: referenceDirectories
                        .split('\n')
                        .map(value => value.trim())
                        .filter(Boolean),
                    }
                  : {}),
              })
      const { ok, failed } = summarizeOutcomes(response.results || [])
      setResults(response.results || [])
      if (ok > 0) {
        store.toast(
          mode === 'skill'
            ? t('已安装到 {count} 个客户端', { count: ok })
            : t('已写入 {count} 个客户端配置', { count: ok }),
          'success',
        )
        onDone()
        if (!failed.length) onClose()
      }
      if (failed.length) setError(failed.map(item => `${item.label}：${item.error || t('写入失败')}`).join('\n'))
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  const selectedKey = keys.find(key => key.id === keyId)
  const keyLabel = selectedKey ? `${selectedKey.name}（${selectedKey.masked}）` : keys.length ? t('请选择 API Key') : t('没有可用的网关 Key')
  const keyOptions: PickerOption[] = keys.map(key => ({ value: key.id, label: `${key.name}（${key.masked}）` }))

  return (
    <BottomSheet
      open
      title={mode === 'skill' ? t('安装 {name}', { name: label }) : t('{name} 接入客户端', { name: label })}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 2 }}
            disabled={busy || loading || !selected.length || (!noApiKeyNeeded && !keyId) || (customSkill && service.package_missing === true)}
            onClick={() => void submit()}
          >
            {busy ? t('保存中…') : mode === 'skill' ? t('安装') : t('写入配置')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <NoticeBox tone='info' message={t('操作目标：网关服务器本机上的客户端（写入的是服务器侧配置，不是手机本机）')} />
        <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
          {customSkill
            ? t('选择要安装此自定义 Skill 的本机 AI 客户端，文件将写入各客户端的 skills 目录。')
            : standaloneSkill
              ? t('选择要安装此 Skill 的本机 AI 客户端。该 Skill 仅包含本地开发规范与模板文件，无需网关 Key。')
              : customMcp
                ? t('选择要写入自定义 MCP 配置的客户端，将按各客户端格式自动转换并只修改这一项。')
                : mode === 'skill'
                  ? t('选择安装目标、运行时与调用用的 API Key。Skill 包与密钥只写入所选客户端的本机目录。')
                  : t('选择要写入 MCP 配置的客户端。配置只动本服务那一项，客户端原有的其它 MCP 服务保持不变。')}
        </div>
        {customMcp ? (
          <div style={{ borderRadius: 12, background: 'var(--fc-inset)', padding: 10, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
            <span>
              {t('配置标识')}：<CodeChip>{service.package_name}</CodeChip>
            </span>
            {service.endpoint ? <div style={{ marginTop: 6, wordBreak: 'break-all' }}>{service.endpoint}</div> : null}
          </div>
        ) : null}
        {customSkill && service.package_missing ? (
          <ErrorBox message={t('本地 Skill 包文件缺失，请先在详情页重新上传后再安装。')} />
        ) : null}

        {loading ? (
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在加载安装目标…')}</div>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t('安装目标')}</span>
              <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                {t('已选择 {count} / {total} 个', { count: selected.length, total: targets.length })}
              </span>
              <button type='button' className='fc-btn is-tonal is-sm is-pill' style={{ marginLeft: 'auto' }} onClick={toggleAll}>
                {allSelected ? t('取消全选') : t('全选')}
              </button>
            </div>
            {targets.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, borderRadius: 12, background: 'var(--fc-inset)', padding: 8 }}>
                {targets.map(target => (
                  <CheckRow
                    key={target.key}
                    checked={selected.includes(target.key)}
                    disabled={target.supported === false}
                    title={target.label}
                    subtitle={<TonalChip tone={target.installed ? 'success' : 'neutral'}>{targetStatusLabel(target)}</TonalChip>}
                    note={target.path}
                    onToggle={() => toggleTarget(target.key)}
                  />
                ))}
              </div>
            ) : (
              <EmptyBlock icon='terminal' title={t('当前没有可用的安装目标')} />
            )}

            {mode === 'skill' && !standaloneSkill ? (
              <FieldBlock label={t('运行时')} hint={t('Node.js 无需额外依赖，推荐使用；Python 需要本机有 python。')}>
                <SegmentedControl
                  value={variant}
                  onChange={value => {
                    if (value === 'node' || value === 'python') setVariant(value)
                  }}
                  options={[
                    { id: 'node', label: 'Node.js' },
                    { id: 'python', label: 'Python' },
                  ]}
                />
              </FieldBlock>
            ) : null}

            {mode === 'mcp' && (service.id === 'vision' || imageService) ? (
              <FieldBlock
                label={t('接入方式')}
                hint={
                  imageService
                    ? t('本地桥接需要 Node.js 18 或更新版本，自动读取授权目录的参考图并保存生成结果；HTTP 接入只返回下载地址。')
                    : mcpMode === 'bridge'
                      ? t('本地桥接会在本机运行一个 node 脚本，支持直接传本地图片路径，推荐在桌面端使用。')
                      : t('远程 HTTP 只接受图片 URL 或 data URI，不需要本机安装 node。')
                }
              >
                <SegmentedControl
                  value={mcpMode}
                  onChange={value => {
                    if (value === 'bridge' || value === 'http') setMcpMode(value)
                  }}
                  options={[
                    { id: 'bridge', label: t('本地桥接') },
                    { id: 'http', label: t('远程 HTTP') },
                  ]}
                />
              </FieldBlock>
            ) : null}

            {imageService && mcpMode === 'bridge' ? (
              <>
                <Field label={t('图片输出目录')} hint={t('选择已有目录，图片只会写入此目录及其子目录')}>
                  <input
                    className='fc-input'
                    value={outputDirectory}
                    placeholder={t('选择已有目录，图片只会写入此目录及其子目录')}
                    onChange={event => setOutputDirectory(event.currentTarget.value)}
                  />
                </Field>
                <Field label={t('参考图允许读取的目录')} hint={t('可选，每行一个已有绝对目录。输出目录默认允许读取；其他位置的文件不会读取或上传。')}>
                  <textarea
                    className='fc-textarea'
                    rows={3}
                    value={referenceDirectories}
                    onChange={event => setReferenceDirectories(event.currentTarget.value)}
                  />
                </Field>
                <NoticeBox tone='info' message={t('只保存新文件，不覆盖已有不同内容。目录权限写入客户端配置，更新配置时需要重新确认。')} />
              </>
            ) : null}

            {!noApiKeyNeeded ? (
              <FieldBlock label={t('调用用的 API Key')} hint={t('Key 明文只会写入所选客户端的本机配置文件。')}>
                <PickerTrigger valueLabel={keyLabel} disabled={!keys.length} onClick={() => setKeyPicker(true)} ariaLabel={t('调用用的 API Key')} />
              </FieldBlock>
            ) : null}

            {standaloneSkill ? null : imageService ? (
              <NoticeBox tone='info' message={t('客户端调用超时设为 120 秒；后台生成超时由服务配置控制，未完成时通过任务编号查询。')} />
            ) : service.timeout_seconds ? (
              <NoticeBox tone='info' message={t('将按服务的工具执行超时（{seconds} 秒）同步写入客户端配置。', { seconds: service.timeout_seconds })} />
            ) : null}
            {results ? (
              <NoticeBox message={t('已完成 {count} 个目标', { count: results.filter(item => item.ok).length })} />
            ) : null}
          </>
        )}
        <ErrorBox message={error} />
      </div>
      <PickerSheet
        open={keyPicker}
        title={t('调用用的 API Key')}
        options={keyOptions}
        value={keyId}
        onSelect={setKeyId}
        onClose={() => setKeyPicker(false)}
      />
    </BottomSheet>
  )
}

export function UninstallToolDialog({
  service,
  mode,
  onClose,
  onDone,
}: {
  service: ToolService
  mode: 'skill' | 'mcp'
  onClose: () => void
  onDone: () => void
}) {
  const [targets, setTargets] = useState<InstallTarget[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const label = service.name?.trim() || service.package_name || service.id

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    fetchInstallTargets(service.id, mode, { packageName: service.package_name, transport: service.transport })
      .then(result => {
        if (!alive) return
        const installed = (result.targets || []).filter(target => target.installed)
        setTargets(installed)
        setSelected(installedTargetKeys(installed))
      })
      .catch(failure => {
        if (alive) setError(messageOf(failure))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [service.id, service.package_name, service.transport, mode])

  const toggleTarget = (key: string) =>
    setSelected(current => (current.includes(key) ? current.filter(item => item !== key) : [...current, key]))

  const submit = async () => {
    if (!selected.length) {
      setError(t('请至少选择一个目标'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const response =
        mode === 'skill'
          ? await uninstallSkillOnServer({ service_id: service.id, package_name: service.package_name, clients: selected })
          : await uninstallMcpOnServer({ service_id: service.id, package_name: service.package_name, clients: selected })
      const { ok, failed } = summarizeOutcomes(response.results || [])
      if (ok > 0) {
        store.toast(t('已处理 {count} 个目标', { count: ok }), 'success')
        onDone()
        if (!failed.length) onClose()
      }
      if (failed.length) setError(failed.map(item => `${item.label}：${item.error || t('卸载失败')}`).join('\n'))
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={t('移除 {name} 配置', { name: label })}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button type='button' className='fc-btn is-danger' style={{ flex: 1 }} disabled={busy || !selected.length} onClick={() => void submit()}>
            {busy ? t('保存中…') : t('卸载')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <NoticeBox tone='info' message={t('操作目标：远程服务器本机')} />
        <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
          {t('选择要从中移除的客户端，未勾选的客户端保持不变。')}
        </div>
        {loading ? (
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在加载安装目标…')}</div>
        ) : targets.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, borderRadius: 12, background: 'var(--fc-inset)', padding: 8 }}>
            {targets.map(target => (
              <CheckRow
                key={target.key}
                checked={selected.includes(target.key)}
                title={target.label}
                subtitle={<TonalChip tone='success'>{targetStatusLabel(target)}</TonalChip>}
                note={target.path}
                onToggle={() => toggleTarget(target.key)}
              />
            ))}
          </div>
        ) : (
          <EmptyBlock icon='terminal' title={t('当前没有已安装/已配置的目标')} />
        )}
        <ErrorBox message={error} />
      </div>
    </BottomSheet>
  )
}
