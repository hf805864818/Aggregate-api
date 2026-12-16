import { useMemo, useRef, useState } from 'react'
import {
  deleteTaskPlugin,
  exportTaskPlugin,
  installTaskPluginFromStore,
  patchTaskPlugin,
} from '../core/api-task-plugins'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  describeFileInstallResult,
  installPluginFromFile,
  type PluginFileStage,
} from '../core/plugins-file-install'
import {
  filterTaskPlugins,
  filterTaskStoreItems,
  taskStoreItemState,
} from '../core/task-script-draft'
import type {
  TaskJob,
  TaskPlugin,
  TaskPluginStoreItem,
  TaskPluginUpdate,
} from '../../../ui-shared/task-plugins-types'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  EmptyBlock,
  SearchField,
  SectionHeader,
  SegmentedControl,
  TonalChip,
} from '../ui/components'
import { TaskScriptEditorSheet } from './task-script-editor'

const STORE_PREVIEW_LIMIT = 8

function sourceLabel(source: TaskPlugin['source']): string {
  if (source === 'official') return t('官方')
  if (source === 'third-party') return t('第三方')
  return t('本地自建')
}

function stageLabel(stage: PluginFileStage): string {
  switch (stage) {
    case 'read': return t('正在读取文件…')
    case 'encode': return t('正在编码…')
    case 'upload': return t('正在上传…')
    case 'verify': return t('正在校验插件…')
    case 'activate': return t('正在激活插件…')
  }
}

function saveTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/javascript;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 3000)
}

export function TaskPluginPanel({
  plugins,
  storeItems,
  updates,
  jobs,
  onReload,
}: {
  plugins: TaskPlugin[]
  storeItems: TaskPluginStoreItem[]
  updates: TaskPluginUpdate[]
  jobs: TaskJob[]
  onReload: () => Promise<void>
}) {
  const [keyword, setKeyword] = useState('')
  const [busyId, setBusyId] = useState('')
  const [editor, setEditor] = useState<{ plugin: TaskPlugin | null } | null>(null)
  const [installOpen, setInstallOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<TaskPlugin | null>(null)

  const jobCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const job of jobs) map.set(job.pluginId, (map.get(job.pluginId) || 0) + 1)
    return map
  }, [jobs])
  const updateMap = useMemo(() => new Map(updates.map(item => [item.id, item])), [updates])
  const filteredPlugins = useMemo(() => filterTaskPlugins(plugins, keyword), [plugins, keyword])

  const patchPlugin = async (plugin: TaskPlugin, patch: { enabled?: boolean; notifyAllowed?: boolean; captchaAllowed?: boolean }) => {
    setBusyId(plugin.id)
    try {
      await patchTaskPlugin(plugin.id, patch)
      await onReload()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('更新权限失败'), 'danger')
    } finally {
      setBusyId('')
    }
  }

  const exportPlugin = async (plugin: TaskPlugin) => {
    setBusyId(`export:${plugin.id}`)
    try {
      const res = await exportTaskPlugin(plugin.id)
      saveTextFile(res.filename || `${plugin.id}.task-plugin.js`, res.content || '')
      store.toast(t('已导出 {name}', { name: res.filename || plugin.id }), 'success')
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('导出失败'), 'danger')
    } finally {
      setBusyId('')
    }
  }

  const removePlugin = async (plugin: TaskPlugin) => {
    setBusyId(plugin.id)
    try {
      await deleteTaskPlugin(plugin.id)
      store.toast(t('已卸载插件，关联任务配置已保留'), 'success')
      await onReload()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('卸载失败'), 'danger')
    } finally {
      setBusyId('')
    }
  }

  const updateFromStore = async (plugin: TaskPlugin, latest: string) => {
    setBusyId(plugin.id)
    try {
      await installTaskPluginFromStore(plugin.id)
      store.toast(t('已更新到 v{version}', { version: latest }), 'success')
      await onReload()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('更新失败'), 'danger')
    } finally {
      setBusyId('')
    }
  }

  const installableCount = storeItems.filter(item => !item.installed).length

  return (
    <>
      <CommonCard>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-primary is-sm'
              style={{ flex: 1 }}
              onClick={() => setInstallOpen(true)}
            >
              {t('统一安装插件')}
            </button>
            <button
              type='button'
              className='fc-btn is-tonal is-sm'
              style={{ flex: 1 }}
              onClick={() => setEditor({ plugin: null })}
            >
              {t('编写脚本任务')}
            </button>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)' }}>
            {t('统一安装入口包含任务插件官方商店与本地文件（.js 脚本 / .zip 插件包）；编写脚本任务可用简化表单在手机上直接创建本地脚本插件。')}
          </div>
          {updates.length > 0 ? (
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)' }}>
              {t('{n} 个插件可更新', { n: updates.length })}
            </div>
          ) : null}
        </div>
      </CommonCard>

      {plugins.length > 0 ? (
        <SearchField value={keyword} onChange={setKeyword} placeholder={t('搜索插件名称或标识…')} />
      ) : null}

      <SectionHeader
        title={t('已安装任务插件 ({n})', { n: plugins.length })}
        trailing={
          installableCount > 0 ? (
            <button
              type='button'
              className='fc-btn is-sm is-tonal'
              onClick={() => setInstallOpen(true)}
            >
              {t('商店有 {n} 个可安装', { n: installableCount })}
            </button>
          ) : undefined
        }
      />

      {plugins.length === 0 ? (
        <EmptyBlock
          icon='cube'
          title={t('还没有安装任务插件')}
          description={t('可以从官方商店一键安装，或导入本地脚本 / ZIP 插件包，也可以直接编写脚本任务。')}
          action={
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button type='button' className='fc-btn is-primary is-sm' onClick={() => setInstallOpen(true)}>
                {t('统一安装插件')}
              </button>
              <button type='button' className='fc-btn is-sm' onClick={() => setEditor({ plugin: null })}>
                {t('编写脚本任务')}
              </button>
            </div>
          }
        />
      ) : filteredPlugins.length === 0 ? (
        <EmptyBlock icon='search' title={t('没有匹配的任务插件')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {filteredPlugins.map(plugin => {
            const busy = busyId === plugin.id
            const update = updateMap.get(plugin.id)
            const taskCount = jobCounts.get(plugin.id) || 0
            return (
              <CommonCard key={plugin.id}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 14.5, fontWeight: 700 }}>{plugin.name}</span>
                      <TonalChip tone={plugin.source === 'official' ? 'primary' : 'neutral'}>
                        {sourceLabel(plugin.source)}
                      </TonalChip>
                      {plugin.signed ? <TonalChip tone='success'>{t('已签名')}</TonalChip> : null}
                      {update ? <TonalChip tone='warning'>{t('可更新 v{version}', { version: update.latest })}</TonalChip> : null}
                    </div>
                    <div className='fc-mono' style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 2 }}>
                      {plugin.id} · v{plugin.version}
                    </div>
                  </div>
                  <CommonSwitch
                    checked={plugin.enabled}
                    disabled={busy}
                    onChange={enabled => void patchPlugin(plugin, { enabled })}
                  />
                </div>
                {plugin.description ? (
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', marginTop: 6, whiteSpace: 'pre-wrap' }}>
                    {plugin.description}
                  </div>
                ) : null}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  <TonalChip>{t('{n} 个任务', { n: taskCount })}</TonalChip>
                  <TonalChip>{t('输入项')} {plugin.fields.length}</TonalChip>
                  <TonalChip>{t('按钮')} {plugin.actions.length}</TonalChip>
                  <TonalChip>{t('域名')} {plugin.domains.length}</TonalChip>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                  {plugin.declaresNotify ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 12.5 }}>{t('允许发送系统通知')}</span>
                      <CommonSwitch
                        checked={plugin.notifyAllowed}
                        disabled={busy}
                        onChange={notifyAllowed => void patchPlugin(plugin, { notifyAllowed })}
                      />
                    </div>
                  ) : null}
                  {plugin.declaresCaptcha ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 12.5 }}>{t('允许人机验证交互')}</span>
                      <CommonSwitch
                        checked={plugin.captchaAllowed !== false}
                        disabled={busy}
                        onChange={captchaAllowed => void patchPlugin(plugin, { captchaAllowed })}
                      />
                    </div>
                  ) : null}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                  {update ? (
                    <button
                      type='button'
                      className='fc-btn is-primary is-sm'
                      disabled={busy}
                      onClick={() => void updateFromStore(plugin, update.latest)}
                    >
                      {t('更新')}
                    </button>
                  ) : null}
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={busy}
                    onClick={() => setEditor({ plugin })}
                  >
                    {t('编辑')}
                  </button>
                  {plugin.source !== 'official' || !plugin.signed ? (
                    <button
                      type='button'
                      className='fc-btn is-sm'
                      disabled={busy}
                      onClick={() => void exportPlugin(plugin)}
                    >
                      {t('导出')}
                    </button>
                  ) : null}
                  <button
                    type='button'
                    className='fc-btn is-sm is-danger'
                    disabled={busy}
                    onClick={() => setDeleteTarget(plugin)}
                  >
                    {t('卸载')}
                  </button>
                </div>
              </CommonCard>
            )
          })}
        </div>
      )}

      {editor ? (
        <TaskScriptEditorSheet
          initial={editor.plugin}
          onClose={() => setEditor(null)}
          onSaved={async () => {
            setEditor(null)
            await onReload()
          }}
        />
      ) : null}

      {installOpen ? (
        <TaskUnifiedInstallSheet
          storeItems={storeItems}
          onClose={() => setInstallOpen(false)}
          onInstalled={async () => { await onReload() }}
        />
      ) : null}

      {deleteTarget ? (
        <BottomSheet
          open
          title={t('卸载任务插件')}
          onClose={() => setDeleteTarget(null)}
          footer={
            <div style={{ display: 'flex', gap: 10, width: '100%' }}>
              <button type='button' className='fc-btn' style={{ flex: 1 }} onClick={() => setDeleteTarget(null)}>
                {t('取消')}
              </button>
              <button
                type='button'
                className='fc-btn is-danger'
                style={{ flex: 1 }}
                onClick={() => {
                  const target = deleteTarget
                  setDeleteTarget(null)
                  void removePlugin(target)
                }}
              >
                {t('确认卸载')}
              </button>
            </div>
          }
        >
          <div style={{ fontSize: 13.5, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
            {t('确定卸载「{name}」吗？已创建的 {n} 个任务配置会保留，但插件卸载后任务将无法运行，直到重新安装。', {
              name: deleteTarget.name,
              n: jobCounts.get(deleteTarget.id) || 0,
            })}
          </div>
        </BottomSheet>
      ) : null}
    </>
  )
}

function TaskUnifiedInstallSheet({
  storeItems,
  onClose,
  onInstalled,
}: {
  storeItems: TaskPluginStoreItem[]
  onClose: () => void
  onInstalled: () => Promise<void>
}) {
  const [tab, setTab] = useState<'store' | 'file'>('store')
  const [keyword, setKeyword] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [stage, setStage] = useState<PluginFileStage | null>(null)
  const [fileMessage, setFileMessage] = useState('')
  const [fileError, setFileError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const filteredStore = useMemo(() => filterTaskStoreItems(storeItems, keyword), [storeItems, keyword])
  const visibleStore = expanded ? filteredStore : filteredStore.slice(0, STORE_PREVIEW_LIMIT)

  const installItem = async (item: TaskPluginStoreItem) => {
    if (busyId) return
    setBusyId(item.id)
    try {
      await installTaskPluginFromStore(item.id)
      store.toast(
        taskStoreItemState(item) === 'updatable'
          ? t('已更新 {name}', { name: item.name })
          : t('已安装 {name}', { name: item.name }),
        'success',
      )
      await onInstalled()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : t('安装失败'), 'danger')
    } finally {
      setBusyId('')
    }
  }

  const onFileChosen = async (file: File | undefined) => {
    if (!file || stage) return
    setFileError('')
    setFileMessage('')
    try {
      const result = await installPluginFromFile(file, { onStage: setStage })
      const message = describeFileInstallResult(result)
      setFileMessage(message)
      store.toast(message, 'success')
      await onInstalled()
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      setFileError(text)
      store.toast(text, 'danger')
    } finally {
      setStage(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  return (
    <BottomSheet
      open
      title={t('统一安装插件')}
      onClose={() => { if (!busyId && !stage) onClose() }}
      fixedHeader={
        <SegmentedControl<'store' | 'file'>
          value={tab}
          onChange={setTab}
          options={[
            { id: 'store', label: t('官方商店') },
            { id: 'file', label: t('本地文件') },
          ]}
        />
      }
      footer={
        <button type='button' className='fc-btn' style={{ width: '100%' }} disabled={Boolean(stage)} onClick={onClose}>
          {t('关闭')}
        </button>
      }
    >
      {tab === 'store' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
            {t('任务插件官方商店：一键安装或更新已签名插件。')}
          </div>
          <SearchField value={keyword} onChange={setKeyword} placeholder={t('搜索商店插件…')} />
          {filteredStore.length === 0 ? (
            <EmptyBlock icon='cube' title={t('暂无可用商店插件')} />
          ) : (
            <>
              {visibleStore.map(item => {
                const state = taskStoreItemState(item)
                const busy = busyId === item.id
                return (
                  <CommonCard key={item.id}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 14, fontWeight: 700 }}>{item.name}</span>
                          {item.version ? <TonalChip>v{item.version}</TonalChip> : null}
                          {item.sourceKind === 'official' ? <TonalChip tone='primary'>{t('官方')}</TonalChip> : null}
                          {item.prerelease ? <TonalChip tone='warning'>{t('预发布')}</TonalChip> : null}
                        </div>
                        <div className='fc-mono' style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 2 }}>
                          {item.id}
                        </div>
                      </div>
                      {state === 'installed' ? (
                        <TonalChip tone='success'>{t('已安装')}</TonalChip>
                      ) : (
                        <button
                          type='button'
                          className={`fc-btn is-sm ${state === 'updatable' ? 'is-tonal' : 'is-primary'}`}
                          disabled={Boolean(busyId)}
                          onClick={() => void installItem(item)}
                        >
                          {busy ? t('安装中…') : state === 'updatable' ? t('更新') : t('一键安装')}
                        </button>
                      )}
                    </div>
                    {item.description ? (
                      <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', marginTop: 6 }}>
                        {item.description}
                      </div>
                    ) : null}
                    {item.domains && item.domains.length > 0 ? (
                      <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 6 }}>
                        {t('联网白名单：{domains}', { domains: item.domains.join(', ') })}
                      </div>
                    ) : null}
                  </CommonCard>
                )
              })}
              {filteredStore.length > STORE_PREVIEW_LIMIT ? (
                <button type='button' className='fc-btn is-sm' onClick={() => setExpanded(prev => !prev)}>
                  {expanded ? t('收起') : t('展开全部（{n}）', { n: filteredStore.length })}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <CommonCard>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>{t('从本地文件安装')}</div>
            <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', lineHeight: 1.6 }}>
              {t('支持 .js 单文件任务脚本（需带 @agent2api-task-plugin 头部）与 .zip 插件包。ZIP 由服务端自动识别为任务插件、提供商插件或用量采集插件。')}
            </div>
            <input
              ref={fileInputRef}
              type='file'
              accept='.zip,.js'
              style={{ display: 'none' }}
              onChange={event => void onFileChosen(event.target.files?.[0])}
            />
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button
                type='button'
                className='fc-btn is-primary is-sm'
                disabled={Boolean(stage)}
                onClick={() => fileInputRef.current?.click()}
              >
                {stage ? stageLabel(stage) : t('选择文件')}
              </button>
            </div>
            {fileError ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', marginTop: 8 }}>{fileError}</div>
            ) : null}
            {fileMessage ? (
              <div style={{ fontSize: 12.5, color: 'var(--fc-success)', marginTop: 8 }}>{fileMessage}</div>
            ) : null}
          </CommonCard>
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('需要从 GitHub / 自定义插件源在线安装时，请前往插件商店或桌面端。')}
          </div>
        </div>
      )}
    </BottomSheet>
  )
}
