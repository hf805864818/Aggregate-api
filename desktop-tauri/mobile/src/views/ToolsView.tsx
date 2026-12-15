import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../core/i18n'
import { pushBackHandler, store } from '../core/store'
import {
  PROTOCOL_LABELS,
  customMcpTransportLabel,
  filterServices,
  serviceDisplayDesc,
  serviceDisplayName,
  serviceEntryText,
  visibleServices,
  type ToolService,
  type ToolTab,
} from '../core/tools-data'
import { fetchToolServices, patchToolServer } from '../core/tools-api'
import { CommonScaffold, CommonSwitch, EmptyBlock, SegmentedControl, TonalChip, TonalIconButton } from '../ui/components'
import { ToolDetail } from './ToolsDetail'
import {
  CustomMcpDialog,
  CustomSkillDialog,
  DeleteToolDialog,
  InstallToolDialog,
  UninstallToolDialog,
  type ReplacingSkillTarget,
} from './ToolsDialogs'
import { ErrorBox } from './ToolsUi'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 手机端「MCP & Skills」整屏覆盖层（设置页入口）。
 *
 * 对应桌面 `ui-islands/src/islands/tools-*`，只实现服务器侧 `/api/tools/*` 能力：
 *   · 服务列表（Skill / MCP / 自定义）、启停、执行超时、详情与能力说明；
 *   · 网络搜索上游提供商、视觉分析、图片生成（含任务列表/删除/下载）；
 *   · 自定义 MCP 表单 + 粘贴 JSON 导入 / 自定义 Skill 上传、编辑、重传、删除；
 *   · 服务器侧客户端安装 / 卸载（install-targets / install-skill|mcp / uninstall-*）。
 * 桌面本机专属的 `/api/client-tools/*`（安装到当前电脑）没有手机对应物，不做。
 *
 * 版式沿用插件商店：`position: fixed` 整屏覆盖 + `CommonScaffold`，列表 → 详情两级，
 * Android 返回键先回列表再关整页。
 */
export function ToolsView({ onClose }: { onClose: () => void }) {
  const [services, setServices] = useState<ToolService[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toggling, setToggling] = useState('')
  const [tab, setTab] = useState<ToolTab>('all')
  const [detailKey, setDetailKey] = useState<string | null>(null)
  const [detailTick, setDetailTick] = useState(0)
  const [mcpDialog, setMcpDialog] = useState<{ editingId?: string } | null>(null)
  const [skillDialog, setSkillDialog] = useState<{ replacing?: ReplacingSkillTarget } | null>(null)
  const [deleting, setDeleting] = useState<ToolService | null>(null)
  const [install, setInstall] = useState<{ service: ToolService; mode: 'skill' | 'mcp' } | null>(null)
  const [uninstall, setUninstall] = useState<{ service: ToolService; mode: 'skill' | 'mcp' } | null>(null)
  const requestSeq = useRef(0)

  const load = useCallback(async (silent = false) => {
    const id = ++requestSeq.current
    if (!silent) setLoading(true)
    setError('')
    try {
      const rows = visibleServices(await fetchToolServices())
      if (id !== requestSeq.current) return
      setServices(rows)
    } catch (failure) {
      if (id !== requestSeq.current) return
      setError(messageOf(failure))
    } finally {
      if (id === requestSeq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const detailService = detailKey ? services.find(service => service.key === detailKey) || null : null

  const goBack = () => {
    // 返回键按层级退出：弹层 → 详情 → 关闭整页。
    if (mcpDialog) {
      setMcpDialog(null)
      return
    }
    if (skillDialog) {
      setSkillDialog(null)
      return
    }
    if (deleting) {
      setDeleting(null)
      return
    }
    if (install) {
      setInstall(null)
      return
    }
    if (uninstall) {
      setUninstall(null)
      return
    }
    if (detailKey) {
      setDetailKey(null)
      void load(true)
      return
    }
    onClose()
  }
  const goBackRef = useRef(goBack)
  useEffect(() => {
    goBackRef.current = goBack
  })
  useEffect(() => pushBackHandler(() => goBackRef.current()), [])

  const toggleService = async (service: ToolService, next: boolean) => {
    setToggling(service.key)
    setError('')
    try {
      await patchToolServer(service.id, { protocol: service.protocol, enabled: next })
      store.toast(t('服务状态已更新'), 'success')
      await load(true)
    } catch (failure) {
      setError(messageOf(failure))
      await load(true)
    } finally {
      setToggling('')
    }
  }

  const tabOptions: Array<{ id: ToolTab; label: string }> = [
    { id: 'all', label: t('全部') },
    { id: 'skill', label: 'Skill' },
    { id: 'mcp', label: 'MCP' },
  ]
  const visible = filterServices(services, tab)
  const refresh = () => void load(detailKey ? true : false)

  const scaffold = (
    <div className='fc-plugin-store-overlay'>
      <CommonScaffold
        title={detailService ? serviceDisplayName(detailService) : 'MCP & Skills'}
        onBack={goBack}
        actions={<TonalIconButton icon='refresh' label={loading ? t('读取中') : t('刷新')} disabled={loading || Boolean(toggling)} onClick={refresh} />}
      >
        {detailService ? (
          <>
            {error ? <ErrorBox message={error} /> : null}
            <ToolDetail
              key={`${detailService.key}:${detailTick}`}
              service={detailService}
              onBack={goBack}
              onChanged={() => void load(true)}
              onEditMcp={service => setMcpDialog({ editingId: service.id })}
              onReuploadSkill={service =>
                setSkillDialog({
                  replacing: {
                    id: service.id,
                    slug: service.package_name,
                    name: serviceDisplayName(service),
                    description: serviceDisplayDesc(service),
                    version: service.version || '1.0.0',
                  },
                })
              }
              onDelete={service => setDeleting(service)}
              onInstall={(service, mode) => setInstall({ service, mode })}
              onUninstall={(service, mode) => setUninstall({ service, mode })}
            />
          </>
        ) : (
          <>
            <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)', lineHeight: 1.55, padding: '0 2px' }}>
              {t('将搜索、视觉等能力通过 MCP 或 Skills 接入客户端。')}
            </div>
            <SegmentedControl value={tab} onChange={setTab} options={tabOptions} />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => setSkillDialog({})}>
                {t('上传 Skill')}
              </button>
              <button type='button' className='fc-btn is-primary is-sm is-pill' onClick={() => setMcpDialog({})}>
                {t('添加自定义 MCP')}
              </button>
            </div>
            {error ? <ErrorBox message={error} /> : null}
            {loading && !services.length ? (
              <div className='fc-common-card' style={{ fontSize: 13, color: 'var(--fc-text-secondary)' }}>
                {t('正在加载工具服务…')}
              </div>
            ) : visible.length ? (
              visible.map(service => {
                const enabled = service.enabled
                const entryText = serviceEntryText(service)
                const displayName = serviceDisplayName(service)
                const displayDesc = serviceDisplayDesc(service)
                return (
                  <section key={service.key} className='fc-common-card' style={{ gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                          <span style={{ fontSize: 15, fontWeight: 700 }}>{displayName}</span>
                          {service.custom ? <TonalChip>{t('自定义')}</TonalChip> : null}
                        </div>
                        {displayDesc ? (
                          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.5 }}>{displayDesc}</div>
                        ) : null}
                      </div>
                      <CommonSwitch
                        checked={enabled}
                        disabled={toggling === service.key}
                        onChange={next => void toggleService(service, next)}
                      />
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                      <TonalChip tone={service.protocol === 'skill' ? 'success' : 'primary'}>
                        {PROTOCOL_LABELS[service.protocol]}
                      </TonalChip>
                      {service.custom && service.protocol === 'mcp' && service.transport ? (
                        <TonalChip>{customMcpTransportLabel(service.transport)}</TonalChip>
                      ) : null}
                      <TonalChip tone={enabled ? 'success' : 'neutral'}>{enabled ? t('已启用') : t('已停用')}</TonalChip>
                      {service.custom ? (
                        service.protocol === 'skill' ? (
                          service.package_missing ? (
                            <span style={{ fontSize: 11.5, color: 'var(--fc-danger)' }}>{t('本地包文件缺失，请重新上传')}</span>
                          ) : (
                            <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                              {t('共 {count} 个文件', { count: service.file_count ?? service.files?.length ?? 1 })}
                            </span>
                          )
                        ) : null
                      ) : (
                        <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                          {t('能力数量')}: {service.capability_count}
                        </span>
                      )}
                      {service.version ? <TonalChip>v{service.version}</TonalChip> : null}
                    </div>

                    {entryText ? (
                      <code
                        style={{
                          display: 'block',
                          fontSize: 11.5,
                          color: 'var(--fc-text-tertiary)',
                          background: 'var(--fc-inset)',
                          borderRadius: 8,
                          padding: '6px 8px',
                          wordBreak: 'break-all',
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                        }}
                      >
                        {entryText}
                      </code>
                    ) : null}

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={() => setDetailKey(service.key)}>
                        {t('详情')}
                      </button>
                      {service.custom ? (
                        <button type='button' className='fc-btn is-danger is-sm is-pill' onClick={() => setDeleting(service)}>
                          {t('删除')}
                        </button>
                      ) : null}
                    </div>
                  </section>
                )
              })
            ) : (
              <EmptyBlock icon='cube' title={t('没有匹配的工具服务')} />
            )}
          </>
        )}
      </CommonScaffold>

      {mcpDialog ? (
        <CustomMcpDialog
          editingId={mcpDialog.editingId}
          onClose={() => setMcpDialog(null)}
          onSaved={() => {
            setDetailTick(n => n + 1)
            void load(true)
          }}
        />
      ) : null}
      {skillDialog ? (
        <CustomSkillDialog
          replacing={skillDialog.replacing || null}
          onClose={() => setSkillDialog(null)}
          onUploaded={() => {
            setDetailTick(n => n + 1)
            void load(true)
          }}
        />
      ) : null}
      {deleting ? (
        <DeleteToolDialog
          service={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            if (detailKey === deleting.key) setDetailKey(null)
            void load(true)
          }}
        />
      ) : null}
      {install ? (
        <InstallToolDialog
          service={install.service}
          mode={install.mode}
          onClose={() => setInstall(null)}
          onDone={() => {
            setDetailTick(n => n + 1)
            void load(true)
          }}
        />
      ) : null}
      {uninstall ? (
        <UninstallToolDialog
          service={uninstall.service}
          mode={uninstall.mode}
          onClose={() => setUninstall(null)}
          onDone={() => {
            setDetailTick(n => n + 1)
            void load(true)
          }}
        />
      ) : null}
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(scaffold, document.body) : scaffold
}
