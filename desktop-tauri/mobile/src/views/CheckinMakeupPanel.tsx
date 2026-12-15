import { useEffect, useMemo, useState } from 'react'
import {
  saveAutoCheckin,
  saveCheckinSchedule,
  type CheckinCenter,
  type ScheduleEntry,
} from '../core/api-checkin'
import {
  activityRetryEnabled,
  buildMakeupSavePayload,
  buildMakeupTogglePayload,
  defaultMakeupDraft,
  previewMakeupGroups,
  savedMakeupGroups,
  summarizeMakeup,
  validateMakeupDraft,
  type MakeupDraft,
  type MakeupEditorKind,
  type MakeupProviderRow,
  type MakeupTargetOption,
} from '../core/checkin-makeup'
import { t } from '../core/i18n'
import { store } from '../core/store'
import {
  BottomSheet,
  CommonCard,
  CommonSwitch,
  SectionHeader,
  TonalChip,
} from '../ui/components'

function targetLabel(row: Pick<MakeupProviderRow, 'kind' | 'label'>): string {
  const base = t(row.label)
  return row.kind === 'campaign' ? t('{name}（限时活动）', { name: base }) : base
}

function scheduleName(entry: ScheduleEntry): string {
  return entry.displayLabel || entry.label || entry.time || entry.id
}

export function CheckinMakeupPanel({
  center,
  onReload,
  onOpenSchedules,
}: {
  center: CheckinCenter
  onReload: () => Promise<void>
  onOpenSchedules: () => void
}) {
  const [busyKey, setBusyKey] = useState('')
  const [editing, setEditing] = useState<{ id: string; kind: MakeupEditorKind } | null>(null)
  const auto = center.auto
  const entries = auto.schedules || []
  const defaultRetryTime = auto.defaultRetryTime || '00:10'

  const options = useMemo<MakeupTargetOption[]>(() => {
    const map = new Map<string, MakeupTargetOption>()
    for (const option of auto.providerOptions || []) {
      map.set(option.id, {
        id: option.id,
        provider: option.provider,
        kind: option.kind,
        label: option.label,
        builtinTime: option.builtinTime,
      })
    }
    for (const entry of entries) {
      for (const id of entry.providers || []) {
        if (map.has(id)) continue
        const row = entry.providerRows?.find(item => item.id === id)
        map.set(id, {
          id,
          provider: row?.provider,
          kind: row?.kind,
          label: row?.label || id,
          builtinTime: row?.builtin,
        })
      }
    }
    return [...map.values()]
  }, [auto.providerOptions, entries])

  const runAction = async (key: string, fn: () => Promise<unknown>, okToast?: string) => {
    if (busyKey) return
    setBusyKey(key)
    try {
      await fn()
      if (okToast) store.toast(okToast, 'success')
      await onReload()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setBusyKey('')
    }
  }

  const editingEntry = editing ? entries.find(item => item.id === editing.id) : undefined

  return (
    <>
      <CommonCard>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{t('定时自动签到')}</div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginTop: 2 }}>
              {auto.running ? t('正在执行定时签到…') : t('按下方设定的时间窗口自动执行')}
            </div>
          </div>
          <CommonSwitch
            checked={auto.enabled}
            disabled={Boolean(busyKey)}
            onChange={next => void runAction('auto-master', () => saveAutoCheckin(next))}
          />
        </div>
      </CommonCard>

      <SectionHeader
        title={t('定时补签')}
        trailing={
          <button type='button' className='fc-btn is-sm' onClick={onOpenSchedules}>
            {t('管理定时签到')}
          </button>
        }
      />
      <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', padding: '0 4px' }}>
        {t('补签单独设置，只检查今天还没有签到的账号。')}
      </div>
      <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', padding: '0 4px' }}>
        {t('定时签到和定时补签分开管理。补签沿用对应签到计划的平台范围，不重复领取已完成的账号。')}
      </div>

      {entries.length === 0 ? (
        <CommonCard>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
            <div style={{ fontSize: 13.5, color: 'var(--fc-text-secondary)' }}>
              {t('先创建签到计划，再为它设置定时补签。')}
            </div>
            <button type='button' className='fc-btn is-sm is-tonal' onClick={onOpenSchedules}>
              {t('管理定时签到')}
            </button>
          </div>
        </CommonCard>
      ) : null}

      {entries.map(entry => {
        const summary = summarizeMakeup(entry, auto.enabled)
        const groups = summary.makeupEnabled ? savedMakeupGroups(entry, options) : []
        const name = scheduleName(entry)
        return (
          <CommonCard key={`makeup:${entry.id}`}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 15, fontWeight: 700 }}>{name}</span>
                  <TonalChip tone={summary.makeupEnabled ? 'success' : 'neutral'}>
                    {summary.makeupEnabled ? t('补签已开启') : t('补签已关闭')}
                  </TonalChip>
                  {summary.makeupPaused && summary.makeupEnabled ? (
                    <TonalChip tone='warning'>{t('随签到计划暂停')}</TonalChip>
                  ) : null}
                </div>
                <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginTop: 2 }}>
                  {t('对应签到计划 · 沿用 {n} 个平台范围，只补未签到账号', { n: entry.providers.length })}
                </div>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                <CommonSwitch
                  checked={summary.makeupEnabled}
                  disabled={Boolean(busyKey)}
                  onChange={next =>
                    void runAction(`makeup-toggle:${entry.id}`, () =>
                      saveCheckinSchedule(buildMakeupTogglePayload(entry, next, defaultRetryTime)),
                    )
                  }
                />
                <button
                  type='button'
                  className='fc-btn is-sm'
                  disabled={Boolean(busyKey)}
                  onClick={() => setEditing({ id: entry.id, kind: 'makeup' })}
                >
                  {t('设置补签')}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 10 }}>
              <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                {t('主签到区间结束后等待 {n} 分钟', { n: summary.gapMinutes })}
              </span>
              {summary.makeupEnabled ? (
                <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>
                  {t('补签不早于 {time}', { time: summary.retryTime })}
                </span>
              ) : null}
              <TonalChip>{t('已签到自动跳过')}</TonalChip>
            </div>

            {summary.makeupEnabled ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                {groups.map(group => (
                  <div key={group.key} className='fc-inner-block' style={{ padding: '8px 10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className='fc-mono' style={{ fontSize: 12.5, fontWeight: 700 }}>{group.rangeText}</span>
                      <TonalChip tone={summary.makeupPaused ? 'neutral' : 'primary'}>
                        {summary.makeupPaused ? t('已暂停') : t('补签检查')}
                      </TonalChip>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginTop: 4 }}>
                      {group.rows.map(row => targetLabel(row)).join('、')}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', marginTop: 4 }}>
                      {t('实际补签')}：<span className='fc-mono'>{group.makeupTime || '—'}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginTop: 10 }}>
                {t('补签已关闭，不影响主签到；开启后会自动生成各平台的补签安排。')}
              </div>
            )}

            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 10 }}>
              {t('实际时间由网关计算，晚窗口的平台会顺延补签；只处理当天未签到账号。')}
            </div>
          </CommonCard>
        )
      })}

      {entries.length > 0 ? (
        <>
          <SectionHeader title={t('活动窗口重试')} />
          <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', padding: '0 4px' }}>
            {t('与定时补签不同，仅处理窗口未开或活动暂未下发。')}
          </div>
          {entries.map(entry => {
            const summary = summarizeMakeup(entry, auto.enabled)
            const enabled = activityRetryEnabled(entry)
            const active = summary.activityActive
            return (
              <CommonCard key={`retry:${entry.id}`}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 15, fontWeight: 700 }}>{scheduleName(entry)}</span>
                      <TonalChip tone={!enabled ? 'neutral' : active ? 'primary' : 'warning'}>
                        {!enabled ? t('重试关闭') : active ? t('重试开启') : t('重试已暂停')}
                      </TonalChip>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginTop: 2 }}>
                      {enabled
                        ? t('间隔 {gap} 分钟 · 每账号每天最多重试 {limit} 次', {
                            gap: entry.retryGapMinutes,
                            limit: entry.retryLimit,
                          })
                        : t('不自动重试等待中的活动')}
                    </div>
                  </div>
                  <button
                    type='button'
                    className='fc-btn is-sm'
                    disabled={Boolean(busyKey)}
                    onClick={() => setEditing({ id: entry.id, kind: 'retry' })}
                  >
                    {t('调整重试')}
                  </button>
                </div>
                {!enabled ? (
                  <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)', marginTop: 10 }}>
                    {t('活动窗口重试已关闭，等待窗口或活动下发的账号不会自动再试。')}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                    {summary.waitingCount > 0 ? (
                      <div className='fc-inner-block' style={{ padding: '8px 10px' }}>
                        <TonalChip tone='warning'>
                          {t('{n} 个账号等待窗口或活动', { n: summary.waitingCount })}
                        </TonalChip>
                        <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', marginTop: 4 }}>
                          {t('只重试这些账号，不会重签整个计划。具体原因见签到记录。')}
                        </div>
                      </div>
                    ) : null}
                    {summary.exhaustedCount > 0 ? (
                      <div className='fc-inner-block' style={{ padding: '8px 10px' }}>
                        <TonalChip>
                          {t('{n} 个账号今天的重试次数已用完', { n: summary.exhaustedCount })}
                        </TonalChip>
                        <div style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', marginTop: 4 }}>
                          {t('今天不再自动重试，明天自动重置。要现在再试一次，用签到计划里的「立即执行」。')}
                        </div>
                      </div>
                    ) : null}
                    {summary.waitingCount === 0 && summary.exhaustedCount === 0 ? (
                      <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
                        {t('当前没有等待窗口或活动下发的账号。')}
                      </div>
                    ) : null}
                  </div>
                )}
              </CommonCard>
            )
          })}
        </>
      ) : null}

      {editingEntry && editing ? (
        <MakeupEditorSheet
          key={`${editingEntry.id}:${editing.kind}`}
          entry={editingEntry}
          kind={editing.kind}
          options={options}
          defaultRetryTime={defaultRetryTime}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null)
            await onReload()
          }}
        />
      ) : null}
    </>
  )
}

function MakeupEditorSheet({
  entry,
  kind,
  options,
  defaultRetryTime,
  onClose,
  onSaved,
}: {
  entry: ScheduleEntry
  kind: MakeupEditorKind
  options: ReadonlyArray<MakeupTargetOption>
  defaultRetryTime: string
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const isMakeup = kind === 'makeup'
  const [draft, setDraft] = useState<MakeupDraft>(() => defaultMakeupDraft(entry, kind, defaultRetryTime))
  const [saving, setSaving] = useState(false)
  const checked = validateMakeupDraft(kind, draft)
  const groups = useMemo(
    () => (isMakeup ? previewMakeupGroups(entry, options, draft) : []),
    [draft, entry, isMakeup, options],
  )

  useEffect(() => {
    setDraft(defaultMakeupDraft(entry, kind, defaultRetryTime))
  }, [defaultRetryTime, entry, kind])

  const patch = (next: Partial<MakeupDraft>) => setDraft(prev => ({ ...prev, ...next }))

  const save = async () => {
    if (saving || !checked.valid) return
    setSaving(true)
    try {
      await saveCheckinSchedule(buildMakeupSavePayload(entry, kind, draft))
      store.toast(t('补签设置已保存'), 'success')
      await onSaved()
    } catch (err) {
      store.toast(err instanceof Error ? err.message : String(err), 'danger')
    } finally {
      setSaving(false)
    }
  }

  return (
    <BottomSheet
      open
      title={isMakeup ? t('设置定时补签') : t('设置活动窗口重试')}
      onClose={() => { if (!saving) onClose() }}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={saving} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={saving || !checked.valid}
            onClick={() => void save()}
          >
            {saving ? t('保存中…') : t('保存设置')}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 12.5, color: 'var(--fc-text-muted)' }}>
          {t('对应签到计划：{name}', { name: scheduleName(entry) })}
        </div>

        <div
          className='fc-inner-block'
          style={{ padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>
              {isMakeup ? t('开启定时补签') : t('开启活动窗口重试')}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-muted)', marginTop: 2 }}>
              {isMakeup
                ? t('每天补查一轮，只处理今天未签到的账号。')
                : t('仅处理窗口未开或活动暂未下发的账号，不对所有错误反复执行。')}
            </div>
          </div>
          <CommonSwitch
            checked={draft.enabled}
            disabled={saving}
            onChange={next => {
              const gapNumber = Number(draft.gap)
              patch(!isMakeup && next && !(gapNumber > 0) ? { enabled: next, gap: '10' } : { enabled: next })
            }}
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginBottom: 4 }}>
              {isMakeup ? t('区间结束后等待（分钟）') : t('重试间隔（分钟）')}
            </div>
            <input
              className='fc-input fc-mono'
              type='number'
              min={isMakeup ? 0 : 1}
              max={120}
              step={1}
              disabled={!draft.enabled || saving}
              value={draft.gap}
              onChange={e => patch({ gap: e.target.value })}
            />
          </div>
          {isMakeup ? (
            <div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginBottom: 4 }}>{t('补签不早于')}</div>
              <input
                className='fc-input fc-mono'
                type='time'
                disabled={!draft.enabled || saving}
                value={draft.time}
                onChange={e => patch({ time: e.target.value })}
              />
            </div>
          ) : (
            <div>
              <div style={{ fontSize: 12, color: 'var(--fc-text-muted)', marginBottom: 4 }}>
                {t('每账号每天最多重试（次）')}
              </div>
              <input
                className='fc-input fc-mono'
                type='number'
                min={1}
                max={20}
                step={1}
                disabled={!draft.enabled || saving}
                value={draft.limit}
                onChange={e => patch({ limit: e.target.value })}
              />
            </div>
          )}
        </div>

        {draft.enabled && !checked.valid ? (
          <div style={{ fontSize: 12.5, color: 'var(--fc-danger)' }}>
            {t('请检查时间、间隔和次数是否在允许范围内。')}
          </div>
        ) : null}

        {isMakeup ? (
          <>
            <div style={{ fontSize: 12, color: 'var(--fc-text-muted)' }}>
              {t('补签取「主签到区间结束加等待间隔」与「补签不早于」中较晚的时刻，不会提前补签尚未轮到的账号。')}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1.4fr 1fr 1fr',
                  gap: 6,
                  fontSize: 11.5,
                  color: 'var(--fc-text-muted)',
                  padding: '0 2px',
                }}
              >
                <span>{t('平台批次')}</span>
                <span>{t('签到区间')}</span>
                <span>{t('实际补签')}</span>
              </div>
              {groups.map(group => (
                <div
                  key={group.key}
                  className='fc-inner-block'
                  style={{
                    padding: '8px 10px',
                    display: 'grid',
                    gridTemplateColumns: '1.4fr 1fr 1fr',
                    gap: 6,
                    fontSize: 12,
                    alignItems: 'center',
                  }}
                >
                  <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                    {group.rows.map(row => targetLabel(row)).join('、')}
                  </span>
                  <span className='fc-mono'>{group.rangeText}</span>
                  <span className='fc-mono'>{group.makeupTime || t('已关闭')}</span>
                </div>
              ))}
            </div>
          </>
        ) : null}

        <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
          {t('当前网关中，补签等待间隔与活动重试间隔共用；修改间隔会同步影响两者，开关与重试次数仍分别设置。')}
        </div>
        {isMakeup ? (
          <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
            {t('间隔填 0 会关闭活动窗口重试；定时补签仍至少等待 1 分钟，不会一起关闭。')}
          </div>
        ) : (
          <>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('次数按账号每天单独计算：重试到上限的账号今天不再重试，明天自动重置。')}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
              {t('关闭活动窗口重试不会关闭定时补签。插件提供下次重试时刻时，以插件返回的时间为准。')}
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  )
}
