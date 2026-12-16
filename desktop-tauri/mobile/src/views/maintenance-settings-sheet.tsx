import { useRef, useState } from 'react'
import {
  saveMaintenanceTaskSetting,
  type MaintenanceTask,
  type MaintenanceTaskId,
} from '../core/maintenance-api'
import {
  buildMaintenanceTaskPatch,
  maintenanceDraftFromTask,
  maintenanceTaskChanged,
  validateMaintenanceDrafts,
  type MaintenanceDraft,
} from '../core/maintenance-model'
import { t } from '../core/i18n'
import { BottomSheet, CommonCard, CommonSwitch } from '../ui/components'
import { maintenanceDescription, maintenanceLabel } from './maintenance-labels'

export function MaintenanceSettingsSheet({
  tasks,
  onClose,
  onSaved,
  onOpenWarmup,
}: {
  tasks: MaintenanceTask[]
  onClose: () => void
  onSaved: () => void
  onOpenWarmup: () => void
}) {
  const [drafts, setDrafts] = useState<Record<string, MaintenanceDraft>>(() =>
    Object.fromEntries(tasks.map(task => [task.id, maintenanceDraftFromTask(task)])),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const unsaved = useRef(new Set<MaintenanceTaskId>())

  const patch = (id: MaintenanceTaskId, next: Partial<MaintenanceDraft>) => {
    setDrafts(prev => ({ ...prev, [id]: { ...prev[id], ...next } }))
    setError('')
  }

  const save = async () => {
    if (busy) return
    const invalid = validateMaintenanceDrafts(tasks, drafts)
    if (invalid) {
      setError(t('{name}间隔必须是 {min}–{max} 分钟的整数', {
        name: maintenanceLabel(invalid.taskId),
        min: invalid.min,
        max: invalid.max,
      }))
      return
    }
    setBusy(true)
    setError('')
    try {
      for (const task of tasks) {
        const draft = drafts[task.id]
        if (!draft) continue
        if (!unsaved.current.has(task.id) && !maintenanceTaskChanged(task, draft)) continue
        unsaved.current.add(task.id)
        const result = await saveMaintenanceTaskSetting(task.id, buildMaintenanceTaskPatch(task, draft))
        if ((result as MaintenanceTask & { saved?: boolean }).saved === false) {
          throw new Error(t('维护设置未能保存到数据库，请检查磁盘空间和权限'))
        }
        unsaved.current.delete(task.id)
      }
      onSaved()
      onClose()
    } catch (failure) {
      setError(t('部分设置可能已保存，请核对后重试：{reason}', {
        reason: failure instanceof Error ? failure.message : String(failure),
      }))
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  const softwareDraft = drafts.updateCheck

  return (
    <BottomSheet
      open
      title={t('维护设置')}
      onClose={() => { if (!busy) onClose() }}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={busy} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={busy}
            onClick={() => void save()}
          >
            {busy ? t('保存中…') : t('保存设置')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
          {t('自动维护与手动执行共用同一份结果记录')}
        </div>
        {error ? (
          <CommonCard>
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>{error}</div>
          </CommonCard>
        ) : null}
        {tasks.map(task => {
          const draft = drafts[task.id]
          if (!draft) return null
          const follow = task.id === 'pluginCatalogCheck' && draft.checkMode === 'follow'
          return (
            <CommonCard key={task.id}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{maintenanceLabel(task.id)}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 2 }}>
                    {maintenanceDescription(task.id)}
                  </div>
                </div>
                {follow ? null : (
                  <CommonSwitch
                    checked={draft.enabled}
                    disabled={busy}
                    onChange={enabled => patch(task.id, { enabled })}
                  />
                )}
              </div>

              {task.id === 'pluginCatalogCheck' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12.5 }}>{t('跟随「软件检查更新」计划')}</span>
                    <CommonSwitch
                      checked={follow}
                      disabled={busy}
                      onChange={checked =>
                        patch(task.id, {
                          checkMode: checked ? 'follow' : 'custom',
                          ...(checked
                            ? {}
                            : {
                                enabled: softwareDraft?.enabled ?? task.enabled,
                                interval: softwareDraft?.interval ?? draft.interval,
                              }),
                        })
                      }
                    />
                  </div>
                  {follow ? (
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)' }}>
                      {softwareDraft?.enabled
                        ? t('当前跟随软件计划：已开启，每 {n} 分钟', { n: softwareDraft.interval || task.interval })
                        : t('当前跟随软件计划：已关闭')}
                    </div>
                  ) : null}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12.5 }}>{t('自动更新已启用且已签名的插件')}</span>
                    <CommonSwitch
                      checked={draft.autoUpdate === true}
                      disabled={busy}
                      onChange={autoUpdate => patch(task.id, { autoUpdate })}
                    />
                  </div>
                </div>
              ) : null}

              {task.id === 'accountWarmup' ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 10 }}>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', minWidth: 0, flex: 1 }}>
                    {task.scheduleSummary || (draft.enabled ? t('自动预热已开启') : t('自动预热已关闭'))}
                    {task.warmupConfig?.prompt ? ` · ${t('提示词「{prompt}」', { prompt: task.warmupConfig.prompt })}` : ''}
                  </div>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={busy}
                    onClick={() => { onClose(); onOpenWarmup() }}
                  >
                    {t('配置预热规则')}
                  </button>
                </div>
              ) : follow ? null : (
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginBottom: 4 }}>
                    {t('执行间隔（分钟）')}
                  </div>
                  <input
                    className='fc-input fc-mono'
                    type='number'
                    inputMode='numeric'
                    min={task.min}
                    max={task.max}
                    step={1}
                    disabled={busy || !draft.enabled}
                    value={draft.interval}
                    onChange={event => patch(task.id, { interval: event.target.value })}
                  />
                  <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 4 }}>
                    {t('可填 {min}–{max}', { min: task.min, max: task.max })}
                  </div>
                </div>
              )}
            </CommonCard>
          )
        })}
        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
          {t('关闭自动维护不影响手动执行，也不影响对话请求所需的按需续期。')}
        </div>
      </div>
    </BottomSheet>
  )
}
