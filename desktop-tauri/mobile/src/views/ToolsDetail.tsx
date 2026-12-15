import { useEffect, useState } from 'react'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { openExternalUrl } from '../core/servers'
import {
  CAPABILITY_DESCRIPTIONS,
  PROTOCOL_DESC,
  PROTOCOL_LABELS,
  SERVICE_DESC,
  SERVICE_NAME,
  TIMEOUT_MAX_SECONDS,
  TIMEOUT_MIN_SECONDS,
  countInstalledTargets,
  customMcpTransportLabel,
  formatBytes,
  formatTime,
  isStandaloneSkill,
  serviceDisplayDesc,
  serviceDisplayName,
  type InstallInfo,
  type InstallTarget,
  type ToolService,
} from '../core/tools-data'
import {
  fetchInstallInfo,
  fetchInstallTargets,
  patchToolServer,
  updateCustomSkill,
} from '../core/tools-api'
import { CommonSwitch, EmptyBlock, SegmentedControl, TonalChip } from '../ui/components'
import { ImageGenerationPanel, VisionPanel, WebSearchPanel } from './ToolsPanels'
import { CodeBlock, CodeChip, CopyButton, ErrorBox, Field, NoticeBox, ToolCard } from './ToolsUi'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type DetailCallbacks = {
  onBack: () => void
  onChanged: () => void
  onEditMcp: (service: ToolService) => void
  onReuploadSkill: (service: ToolService) => void
  onDelete: (service: ToolService) => void
  onInstall: (service: ToolService, mode: 'skill' | 'mcp') => void
  onUninstall: (service: ToolService, mode: 'skill' | 'mcp') => void
}

export function ToolDetail({ service, ...callbacks }: DetailCallbacks & { service: ToolService }) {
  if (service.custom) return <CustomToolDetail service={service} {...callbacks} />
  return <BuiltinToolDetail service={service} {...callbacks} />
}

function InstallButtons({
  service,
  installedCount,
  enabled,
  busy,
  onInstall,
  onUninstall,
}: {
  service: ToolService
  installedCount: number
  enabled: boolean
  busy: boolean
  onInstall: (service: ToolService, mode: 'skill' | 'mcp') => void
  onUninstall: (service: ToolService, mode: 'skill' | 'mcp') => void
}) {
  const mode: 'skill' | 'mcp' = service.protocol === 'mcp' ? 'mcp' : 'skill'
  const disabledInstall = !enabled || Boolean(service.package_missing) || busy
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      <button
        type='button'
        className='fc-btn is-primary is-sm is-pill'
        disabled={disabledInstall}
        onClick={() => onInstall(service, mode)}
      >
        {installedCount > 0 ? t('更新') : t('安装')}
      </button>
      <button
        type='button'
        className='fc-btn is-tonal is-sm is-pill'
        disabled={!installedCount || busy}
        onClick={() => onUninstall(service, mode)}
      >
        {t('卸载')}
      </button>
      {installedCount > 0 ? (
        <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
          {t('已接入 {count} 个目标', { count: installedCount })}
        </span>
      ) : null}
    </div>
  )
}

function McpConnectCard({ info }: { info: InstallInfo }) {
  const snippet = JSON.stringify(
    {
      mcpServers: {
        [info.mcp.server_name]: {
          type: 'http',
          url: info.mcp.url,
          headers: { Authorization: 'Bearer <Agent2API API Key>' },
        },
      },
    },
    null,
    2,
  )
  return (
    <ToolCard title={t('MCP 接入信息')}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{t('服务地址')}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <CodeChip>{info.mcp.url}</CodeChip>
          </div>
          <CopyButton text={info.mcp.url} />
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
          {t('在支持远程 MCP 的客户端中填写该地址，并使用网关 Key 作为 Bearer 令牌。')}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>{t('暴露的工具')}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {info.mcp.tools.map(name => (
            <TonalChip key={name}>{name}</TonalChip>
          ))}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{t('客户端配置示例')}</div>
          <span style={{ marginLeft: 'auto' }}>
            <CopyButton text={snippet} />
          </span>
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
          {t('把下面这段合并到客户端配置的 mcpServers 里，并把 Key 换成你自己的。')}
        </div>
        <CodeBlock text={snippet} maxHeight={260} />
      </div>
    </ToolCard>
  )
}

function PluginBuilderDetailCard({ info }: { info: InstallInfo | null }) {
  const skill = info?.skill
  const files = skill?.files || []
  const docsUrl = skill?.docs_url || 'https://agent2api.dev/plugin-docs'
  const skillMd = skill?.skill_md || ''
  return (
    <ToolCard
      title={t('Skill 包内容')}
      actions={
        <>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            onClick={() => void openExternalUrl(docsUrl)}
          >
            {t('在线开发文档')}
          </button>
          {skillMd ? <CopyButton text={skillMd} label={t('复制 SKILL.md')} /> : null}
        </>
      }
    >
      <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
        {t('安装到客户端后，直接向你的 AI 编程工具描述要适配的提供商、定时任务或本地客户端即可按规范生成插件。')}
      </div>
      {files.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{t('包含文件')}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {files.map(file => (
              <CodeChip key={file}>{file}</CodeChip>
            ))}
          </div>
        </div>
      ) : null}
      {skillMd ? <CodeBlock text={skillMd} maxHeight={380} /> : null}
    </ToolCard>
  )
}

function CapabilityList({ service, info }: { service: ToolService; info: InstallInfo | null }) {
  const capabilities = (CAPABILITY_DESCRIPTIONS[service.id] || []).filter(
    capability =>
      service.id !== 'image-generation' || capability.title !== t('编辑图片') || Boolean(info?.mcp.tools.includes('edit_images')),
  )
  return (
    <ToolCard
      title={t('服务能力')}
      actions={<span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('共 {count} 项能力', { count: service.capability_count })}</span>}
    >
      {capabilities.length ? (
        capabilities.map(capability => (
          <div key={capability.title} style={{ borderRadius: 12, background: 'var(--fc-inset)', padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{capability.title}</div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>{capability.desc}</div>
            {capability.params.map(param => (
              <div key={param.name} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 6, fontSize: 11.5 }}>
                <CodeChip>{param.name}</CodeChip>
                <span style={{ color: 'var(--fc-text-tertiary)' }}>{param.type}</span>
                <span style={{ color: param.required ? 'var(--fc-danger)' : 'var(--fc-text-tertiary)' }}>
                  {param.required ? t('必填') : t('可选')}
                </span>
                <span style={{ width: '100%', color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>{param.desc}</span>
              </div>
            ))}
          </div>
        ))
      ) : (
        <div style={{ fontSize: 12.5, color: 'var(--fc-text-tertiary)' }}>{t('暂无能力说明')}</div>
      )}
    </ToolCard>
  )
}

function BuiltinToolDetail({ service, onBack, onChanged, onInstall, onUninstall }: DetailCallbacks & { service: ToolService }) {
  const [info, setInfo] = useState<InstallInfo | null>(null)
  const [targets, setTargets] = useState<InstallTarget[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [enabled, setEnabled] = useState(service.enabled)
  const [toggling, setToggling] = useState(false)
  const [timeoutDraft, setTimeoutDraft] = useState<number>(service.timeout_seconds)
  const [savedTimeout, setSavedTimeout] = useState<number>(service.timeout_seconds)
  const [savingTimeout, setSavingTimeout] = useState(false)
  const [tab, setTab] = useState<'config' | 'capabilities'>('config')
  const standaloneSkill = isStandaloneSkill(service)
  const mode: 'skill' | 'mcp' = service.protocol === 'mcp' ? 'mcp' : 'skill'

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    const protocol = service.protocol === 'skill' ? 'skill' : 'mcp'
    Promise.all([
      fetchInstallInfo(service.id),
      fetchInstallTargets(service.id, protocol, { packageName: service.package_name, transport: service.transport }).catch(() => ({
        targets: [] as InstallTarget[],
      })),
    ])
      .then(([result, targetResult]) => {
        if (!alive) return
        setInfo(result)
        setTargets(targetResult.targets || [])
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
  }, [service.id, service.protocol, service.package_name, service.transport, service.capability_count, service.timeout_seconds])

  useEffect(() => {
    setTimeoutDraft(service.timeout_seconds)
    setSavedTimeout(service.timeout_seconds)
  }, [service.timeout_seconds])

  useEffect(() => {
    setEnabled(service.enabled)
  }, [service.enabled])

  const toggle = async (next: boolean) => {
    setToggling(true)
    setError('')
    try {
      await patchToolServer(service.id, { protocol: service.protocol, enabled: next })
      setEnabled(next)
      store.toast(t('服务状态已更新'), 'success')
      onChanged()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setToggling(false)
    }
  }

  const saveTimeout = async () => {
    if (!timeoutDraft) return
    if (!Number.isInteger(timeoutDraft) || timeoutDraft < TIMEOUT_MIN_SECONDS || timeoutDraft > TIMEOUT_MAX_SECONDS) {
      setError(t('超时必须是 5~600 秒之间的整数'))
      return
    }
    setSavingTimeout(true)
    setError('')
    try {
      await patchToolServer(service.id, { protocol: service.protocol, timeout_seconds: timeoutDraft })
      setSavedTimeout(timeoutDraft)
      store.toast(t('工具执行超时已保存'), 'success')
      onChanged()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setSavingTimeout(false)
    }
  }

  return (
    <>
      <ToolCard
        title={SERVICE_NAME[service.id] || service.id}
        actions={
          <>
            <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', alignSelf: 'center' }}>
              {t('启用 / 停用此服务')}
            </span>
            <CommonSwitch checked={enabled} disabled={toggling} onChange={next => void toggle(next)} />
          </>
        }
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <TonalChip tone='primary'>{PROTOCOL_LABELS[service.protocol]}</TonalChip>
          <TonalChip tone={enabled ? 'success' : 'neutral'}>{enabled ? t('已启用') : t('已停用')}</TonalChip>
          <TonalChip>
            {t('能力数量')}: {service.capability_count}
          </TonalChip>
          {service.version ? <TonalChip>v{service.version}</TonalChip> : null}
          {service.updated_at ? (
            <span style={{ fontSize: 11, color: 'var(--fc-text-tertiary)' }}>
              {t('更新时间')}: {formatTime(service.updated_at)}
            </span>
          ) : null}
        </div>
        <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>{SERVICE_DESC[service.id] || ''}</div>
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>{PROTOCOL_DESC[service.protocol]}</div>

        <InstallButtons
          service={service}
          installedCount={countInstalledTargets(targets)}
          enabled={enabled}
          busy={toggling}
          onInstall={onInstall}
          onUninstall={onUninstall}
        />

        {!standaloneSkill ? (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ width: 150 }}>
                <Field label={t('工具执行超时')}>
                  <input
                    className='fc-input'
                    type='number'
                    min={TIMEOUT_MIN_SECONDS}
                    max={TIMEOUT_MAX_SECONDS}
                    value={String(timeoutDraft)}
                    onChange={event => setTimeoutDraft(Number(event.currentTarget.value) || 0)}
                  />
                </Field>
              </div>
              <span style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', paddingBottom: 12 }}>{t('秒')}</span>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                style={{ marginBottom: 10 }}
                disabled={loading || savingTimeout || !timeoutDraft || timeoutDraft === savedTimeout}
                onClick={() => void saveTimeout()}
              >
                {savingTimeout ? t('保存中…') : t('保存')}
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.5 }}>
              {service.id === 'image-generation'
                ? t('这是后台生成任务的时间上限。单次 MCP 调用最多等待 20 秒，未完成时返回任务编号；查询不会重新生图。')
                : t('服务端强制单次工具执行的超时上限（同一服务的 Skill / MCP 共用）。安装 MCP 时会按此值写入客户端配置；修改后需在客户端重新「更新」配置并重进会话才会生效。')}
            </div>
          </>
        ) : null}

        {!enabled ? <NoticeBox tone='warning' message={t('该协议已停用，已接入的客户端会收到服务停用错误。')} /> : null}
        <ErrorBox message={error} />
      </ToolCard>

      {loading ? (
        <ToolCard>
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在加载工具服务配置…')}</div>
        </ToolCard>
      ) : service.protocol === 'mcp' && info ? (
        <McpConnectCard info={info} />
      ) : service.protocol === 'skill' && !standaloneSkill ? (
        <NoticeBox tone='info' message={t('该协议通过 Agent2API 面板安装到本机客户端目录。')} />
      ) : null}

      <div>
        <SegmentedControl
          value={tab}
          onChange={value => {
            if (value === 'config' || value === 'capabilities') setTab(value)
          }}
          options={[
            { id: 'config', label: standaloneSkill ? t('Skill 说明') : t('服务配置') },
            { id: 'capabilities', label: t('服务能力') },
          ]}
        />
      </div>

      {tab === 'config' ? (
        standaloneSkill ? (
          <PluginBuilderDetailCard info={info} />
        ) : service.id === 'image-generation' ? (
          <ImageGenerationPanel />
        ) : service.id === 'vision' ? (
          <VisionPanel />
        ) : (
          <WebSearchPanel />
        )
      ) : (
        <CapabilityList service={service} info={info} />
      )}
    </>
  )
}

function CustomToolDetail({
  service,
  onBack,
  onChanged,
  onEditMcp,
  onReuploadSkill,
  onDelete,
  onInstall,
  onUninstall,
}: DetailCallbacks & { service: ToolService }) {
  const [info, setInfo] = useState<InstallInfo | null>(null)
  const [targets, setTargets] = useState<InstallTarget[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [enabled, setEnabled] = useState(service.enabled)
  const [toggling, setToggling] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const [editingSkill, setEditingSkill] = useState(false)
  const [skillNameDraft, setSkillNameDraft] = useState('')
  const [skillVersionDraft, setSkillVersionDraft] = useState('')
  const [skillDescDraft, setSkillDescDraft] = useState('')
  const [skillMdDraft, setSkillMdDraft] = useState('')
  const [savingSkill, setSavingSkill] = useState(false)
  const isMcp = service.protocol === 'mcp'

  useEffect(() => {
    setEnabled(service.enabled)
  }, [service.enabled])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    Promise.all([
      fetchInstallInfo(service.id),
      fetchInstallTargets(service.id, isMcp ? 'mcp' : 'skill', {
        packageName: service.package_name,
        transport: service.transport,
      }).catch(() => ({ targets: [] as InstallTarget[] })),
    ])
      .then(([result, targetResult]) => {
        if (!alive) return
        setInfo(result)
        setTargets(targetResult.targets || [])
        if (result.skill) {
          setSkillNameDraft(result.skill.display_name || serviceDisplayName(service))
          setSkillVersionDraft(result.skill.version || service.version || '1.0.0')
          setSkillDescDraft(result.skill.description || serviceDisplayDesc(service))
          setSkillMdDraft(result.skill.skill_md || '')
        }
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
  }, [service.id, service.updated_at, isMcp, service.transport, service.package_name, reloadTick])

  const toggle = async (next: boolean) => {
    setToggling(true)
    setError('')
    try {
      await patchToolServer(service.id, { protocol: service.protocol, enabled: next })
      setEnabled(next)
      store.toast(t('服务状态已更新'), 'success')
      onChanged()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setToggling(false)
    }
  }

  const saveSkillEdit = async () => {
    if (!skillMdDraft.trim()) {
      setError(t('SKILL.md 内容不能为空'))
      return
    }
    setSavingSkill(true)
    setError('')
    try {
      await updateCustomSkill(service.id, {
        name: skillNameDraft.trim() || serviceDisplayName(service),
        version: skillVersionDraft.trim() || '1.0.0',
        description: skillDescDraft.trim(),
        skill_md: skillMdDraft,
      })
      store.toast(t('自定义 Skill 已保存'), 'success')
      setEditingSkill(false)
      setReloadTick(n => n + 1)
      onChanged()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setSavingSkill(false)
    }
  }

  const mcp = info?.custom_mcp
  const skill = info?.skill
  const snippet = mcp?.snippet_config ? JSON.stringify(mcp.snippet_config, null, 2) : ''
  const title = serviceDisplayName(service)

  return (
    <>
      <ToolCard
        title={title}
        actions={
          <>
            {isMcp ? (
              <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => onEditMcp(service)}>
                {t('编辑配置')}
              </button>
            ) : (
              <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => onReuploadSkill(service)}>
                {t('重新上传包')}
              </button>
            )}
            <button type='button' className='fc-btn is-danger is-sm is-pill' onClick={() => onDelete(service)}>
              {t('删除')}
            </button>
            <CommonSwitch checked={enabled} disabled={toggling} onChange={next => void toggle(next)} />
          </>
        }
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <TonalChip tone={isMcp ? 'primary' : 'success'}>{isMcp ? 'MCP' : 'Skill'}</TonalChip>
          <TonalChip>{t('自定义')}</TonalChip>
          {isMcp && service.transport ? <TonalChip>{customMcpTransportLabel(service.transport)}</TonalChip> : null}
          {!isMcp && service.version ? <TonalChip>v{service.version}</TonalChip> : null}
          <TonalChip tone={enabled ? 'success' : 'neutral'}>{enabled ? t('已启用') : t('已停用')}</TonalChip>
        </div>
        {serviceDisplayDesc(service) ? (
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>{serviceDisplayDesc(service)}</div>
        ) : null}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12, color: 'var(--fc-text-secondary)' }}>
          <span>
            {isMcp ? t('配置标识') : t('目录标识')}：<CodeChip>{service.package_name}</CodeChip>
          </span>
          {isMcp ? (
            <span>
              {t('执行超时')}：{service.timeout_seconds > 0 ? `${service.timeout_seconds} ${t('秒')}` : t('跟随客户端默认')}
            </span>
          ) : skill ? (
            <span>
              {t('包大小')}：{formatBytes(skill.total_bytes)}
            </span>
          ) : null}
        </div>
        <InstallButtons
          service={service}
          installedCount={countInstalledTargets(targets)}
          enabled={enabled}
          busy={toggling}
          onInstall={onInstall}
          onUninstall={onUninstall}
        />
        {!enabled ? <NoticeBox tone='warning' message={t('该项已停用，重新启用后才可安装或更新到客户端。')} /> : null}
        {!isMcp && skill?.package_missing ? (
          <ErrorBox message={t('本地 Skill 包文件缺失，请重新上传包后再安装。')} />
        ) : null}
        <ErrorBox message={error} />
      </ToolCard>

      {loading ? (
        <ToolCard>
          <div style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>{t('正在加载详情…')}</div>
        </ToolCard>
      ) : isMcp && mcp ? (
        <>
          <ToolCard title={t('连接配置')}>
            {mcp.transport === 'stdio' ? (
              <>
                <div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('启动命令')}</div>
                  <CodeChip>{mcp.command}</CodeChip>
                </div>
                {mcp.args.length ? (
                  <div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('命令参数')}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 4 }}>
                      {mcp.args.map((arg, index) => (
                        <CodeChip key={`${index}:${arg}`}>{arg}</CodeChip>
                      ))}
                    </div>
                  </div>
                ) : null}
                {mcp.cwd ? (
                  <div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('工作目录')}</div>
                    <CodeChip>{mcp.cwd}</CodeChip>
                  </div>
                ) : null}
                {mcp.env.length ? (
                  <div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('环境变量（已加密保存）')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                      {mcp.env.map(item => (
                        <div key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                          <CodeChip>{item.key}</CodeChip>
                          <span style={{ color: 'var(--fc-text-tertiary)' }}>{item.masked_value}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('服务地址')}</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <CodeChip>{mcp.url}</CodeChip>
                    </div>
                    <CopyButton text={mcp.url} />
                  </div>
                </div>
                {mcp.headers.length ? (
                  <div>
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>{t('请求头（已加密保存）')}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                      {mcp.headers.map(item => (
                        <div key={item.key} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                          <CodeChip>{item.key}</CodeChip>
                          <span style={{ color: 'var(--fc-text-tertiary)' }}>{item.masked_value}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </ToolCard>
          {snippet ? (
            <ToolCard title={t('客户端配置示例')} actions={<CopyButton text={snippet} />}>
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
                {t('敏感请求头与环境变量已脱敏；在列表页点击「安装 / 更新」一键接入客户端时会自动写入完整配置。')}
              </div>
              <CodeBlock text={snippet} maxHeight={280} />
            </ToolCard>
          ) : null}
        </>
      ) : !isMcp && skill ? (
        <ToolCard
          title={t('Skill 包内容')}
          actions={
            <>
              {!editingSkill && skill.skill_md ? <CopyButton text={skill.skill_md} label={t('复制 SKILL.md')} /> : null}
              {!editingSkill ? (
                <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => setEditingSkill(true)}>
                  {t('编辑内容')}
                </button>
              ) : null}
            </>
          }
        >
          {skill.files?.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{t('包含文件')}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {skill.files.map(file => (
                  <CodeChip key={file}>{file}</CodeChip>
                ))}
              </div>
            </div>
          ) : null}

          {editingSkill ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Field label={t('显示名称')}>
                <input className='fc-input' value={skillNameDraft} onChange={event => setSkillNameDraft(event.currentTarget.value)} />
              </Field>
              <Field label={t('版本号')}>
                <input className='fc-input' value={skillVersionDraft} onChange={event => setSkillVersionDraft(event.currentTarget.value)} />
              </Field>
              <Field label={t('简介')}>
                <input className='fc-input' value={skillDescDraft} onChange={event => setSkillDescDraft(event.currentTarget.value)} />
              </Field>
              <Field label='SKILL.md'>
                <textarea
                  className='fc-textarea'
                  rows={14}
                  value={skillMdDraft}
                  style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12 }}
                  onChange={event => setSkillMdDraft(event.currentTarget.value)}
                />
              </Field>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type='button' className='fc-btn is-tonal is-sm is-pill' disabled={savingSkill} onClick={() => setEditingSkill(false)}>
                  {t('取消')}
                </button>
                <button type='button' className='fc-btn is-primary is-sm is-pill' disabled={savingSkill} onClick={() => void saveSkillEdit()}>
                  {savingSkill ? t('保存中…') : t('保存修改')}
                </button>
              </div>
            </div>
          ) : skill.skill_md ? (
            <CodeBlock text={skill.skill_md} maxHeight={420} />
          ) : (
            <EmptyBlock icon='cube' title={t('SKILL.md 内容为空')} />
          )}
        </ToolCard>
      ) : null}
    </>
  )
}
