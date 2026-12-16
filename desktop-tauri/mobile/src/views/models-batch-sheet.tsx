// 手机端模型批量操作面板（G-11 S-98）。
//
// 对齐桌面 `models-batch-dialog.tsx` 的动作与边界：
//   · 启用 / 禁用 / 设置思考等级：落到选中模型行的全部绑定（默认绑定 + 别名映射）；
//   · 设置请求协议：只对自定义提供商模型生效，其余跳过；
//   · 删除：只删除手动登记（内置家 source=manual、自定义家全部模型），
//     非手动登记行跳过；删除前二次确认。
// 执行逐条串行，任一失败继续后续条目，结果给出 成功 / 跳过 / 失败 与首个失败原因。

import { useMemo, useState } from 'react'
import {
  fetchCustomProviders,
  fetchManageModels,
  saveCustomProviderModels,
  saveModelMapping,
  setModelEnabled,
  type CustomProviderRecord,
  type ManageModel,
  type ManageView,
} from '../core/api'
import {
  availableModelBatchActions,
  batchModelId,
  collectBatchMappings,
  commonReasoningChoices,
  isCustomModel,
  isRemovableModel,
  modelBindingsOf,
  planModelBatch,
  runModelBatch,
  validateModelBatch,
  type BatchMappingLike,
  type ModelBatchAction,
  type ModelBatchOutcome,
} from '../core/models-batch'
import {
  customProviderDraft,
  customProviderSavePayload,
  isCustomProviderId,
  patchCustomModel,
  removeCustomModels,
  setCustomBinding,
} from '../core/models-catalog'
import { CUSTOM_PROTOCOL_OPTIONS } from '../core/preset-providers'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { BottomSheet, CommonCard, TonalChip } from '../ui/components'
import { PickerSheet, type PickerOption } from '../ui/pickers'
import { removeCustomModel } from '../core/models-api'

const CUSTOM_LEVEL = '__custom__'

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function actionLabel(action: ModelBatchAction): string {
  switch (action) {
    case 'enable':
      return t('启用')
    case 'disable':
      return t('禁用')
    case 'reasoning':
      return t('设置思考等级')
    case 'protocol':
      return t('设置请求协议')
    case 'delete':
      return t('删除')
  }
}

function applyManageView(current: ManageView, next: ManageView | null | undefined): ManageView {
  return next && typeof next === 'object' && 'models' in next ? next : current
}

export function ModelsBatchSheet({
  models: selected,
  mappings,
  globalReasoningLevels,
  onClose,
  onRefresh,
  onDone,
}: {
  models: ManageModel[]
  mappings: BatchMappingLike[]
  globalReasoningLevels?: string[] | null
  onClose: () => void
  onRefresh: () => void
  onDone: () => void
}) {
  const [phase, setPhase] = useState<'edit' | 'confirm' | 'result'>('edit')
  const actions = useMemo(() => availableModelBatchActions(selected), [selected])
  const [action, setAction] = useState<ModelBatchAction>('enable')
  const candidates = useMemo(
    () => commonReasoningChoices(selected, globalReasoningLevels),
    [selected, globalReasoningLevels],
  )
  const [reasoningChoice, setReasoningChoice] = useState<string>(() => {
    const first = candidates.find(level => !['off', 'none'].includes(level.toLowerCase()))
    return first || ''
  })
  const [customReasoning, setCustomReasoning] = useState('')
  const [protocol, setProtocol] = useState('')
  const [reasoningPickerOpen, setReasoningPickerOpen] = useState(false)
  const [protocolPickerOpen, setProtocolPickerOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [outcome, setOutcome] = useState<ModelBatchOutcome | null>(null)

  const level = reasoningChoice === CUSTOM_LEVEL ? customReasoning.trim() : reasoningChoice
  const customCount = selected.filter(isCustomModel).length
  const removableCount = selected.filter(isRemovableModel).length
  const plan = useMemo(() => planModelBatch(selected, action), [selected, action])

  const reasoningOptions: PickerOption[] = [
    { value: '', label: t('清除（不覆盖）') },
    ...candidates
      .filter(levelName => levelName !== CUSTOM_LEVEL)
      .map(levelName => ({ value: levelName, label: levelName })),
    { value: CUSTOM_LEVEL, label: t('自定义等级…') },
  ]
  const protocolOptions: PickerOption[] = [
    { value: '', label: t('跟随提供商默认 / 自动匹配') },
    ...CUSTOM_PROTOCOL_OPTIONS.map(item => ({ value: item.value, label: item.label })),
  ]
  const reasoningValueLabel =
    reasoningChoice === CUSTOM_LEVEL
      ? (customReasoning.trim() || t('自定义等级…'))
      : (reasoningChoice || t('清除（不覆盖）'))
  const protocolValueLabel =
    protocolOptions.find(item => item.value === protocol)?.label || t('跟随提供商默认 / 自动匹配')

  const goConfirm = () => {
    if (busy) return
    if (action === 'reasoning' && reasoningChoice === CUSTOM_LEVEL && !customReasoning.trim()) {
      setError(t('请填写自定义思考等级，或改选候选档 / 「清除」'))
      return
    }
    const validation = validateModelBatch(selected, action, {
      reasoning: level,
      protocol,
      mappings,
    })
    if (!validation.ok) {
      setError(t(validation.errorKey, validation.params))
      store.toast(t(validation.errorKey, validation.params), 'danger')
      return
    }
    setError('')
    setPhase('confirm')
  }

  const saveCustomRecord = async (
    provider: string,
    records: CustomProviderRecord[],
    draft: ReturnType<typeof customProviderDraft>,
  ): Promise<CustomProviderRecord[]> => {
    const res = await saveCustomProviderModels(customProviderSavePayload(provider, draft))
    if (res?.provider) {
      return records.map(item => (item.id === provider ? res.provider! : item))
    }
    const fresh = await fetchCustomProviders().catch(() => ({ providers: [] as CustomProviderRecord[] }))
    return Array.isArray(fresh?.providers) ? fresh.providers : records
  }

  const execute = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const [manageRes, customRes] = await Promise.all([
        fetchManageModels(),
        fetchCustomProviders().catch(() => ({ providers: [] as CustomProviderRecord[] })),
      ])
      let manageView: ManageView = manageRes
      let customRecords: CustomProviderRecord[] = Array.isArray(customRes?.providers) ? [...customRes.providers] : []
      const allMappings = collectBatchMappings(manageView.mappings || [], customRecords)
      const nextOutcome = await runModelBatch(selected, action, async model => {
        const provider = model.provider || ''
        const id = batchModelId(model)
        if (!id) throw new Error(t('缺少模型 id'))
        const customProvider = isCustomProviderId(provider)

        if (action === 'delete') {
          if (customProvider) {
            const record = customRecords.find(item => item.id === provider)
            if (!record) throw new Error(t('该自定义提供商已不存在（可能已被删除），请刷新后重试'))
            const { draft, removed } = removeCustomModels(customProviderDraft(record), [id])
            if (removed <= 0) throw new Error(t('该提供商的清单里没有模型「{name}」', { name: id }))
            customRecords = await saveCustomRecord(provider, customRecords, draft)
          } else {
            manageView = applyManageView(manageView, await removeCustomModel({ provider, id }))
          }
          return
        }

        if (action === 'protocol') {
          const record = customRecords.find(item => item.id === provider)
          if (!record) throw new Error(t('该自定义提供商已不存在（可能已被删除），请刷新后重试'))
          const draft = patchCustomModel(customProviderDraft(record), id, {
            protocol: protocol ? protocol : null,
          })
          customRecords = await saveCustomRecord(provider, customRecords, draft)
          return
        }

        const bindings = modelBindingsOf(model, allMappings)
        if (customProvider) {
          const record = customRecords.find(item => item.id === provider)
          if (!record) throw new Error(t('该自定义提供商已不存在（可能已被删除），请刷新后重试'))
          let draft = customProviderDraft(record)
          for (const binding of bindings) {
            if (action === 'enable' || action === 'disable') {
              const enabled = action === 'enable'
              if (binding.isDefault) draft = patchCustomModel(draft, id, { enabled })
              else draft = setCustomBinding(draft, binding.alias, binding.target, { enabled })
            } else {
              if (binding.isDefault) draft = patchCustomModel(draft, id, { reasoning: level })
              else draft = setCustomBinding(draft, binding.alias, binding.target, { reasoning: level })
            }
          }
          customRecords = await saveCustomRecord(provider, customRecords, draft)
          return
        }

        for (const binding of bindings) {
          if (action === 'enable' || action === 'disable') {
            const enabled = action === 'enable'
            if (binding.isDefault) {
              manageView = applyManageView(
                manageView,
                await setModelEnabled({ id, provider, enabled }),
              )
            } else {
              manageView = applyManageView(
                manageView,
                await saveModelMapping({
                  alias: binding.alias,
                  target: binding.target,
                  provider,
                  enabled,
                }),
              )
            }
          } else if (action === 'reasoning') {
            manageView = applyManageView(
              manageView,
              await saveModelMapping({
                alias: binding.isDefault ? id : binding.alias,
                target: binding.isDefault ? id : binding.target,
                provider,
                reasoning: level || null,
              }),
            )
          }
        }
      })
      setOutcome(nextOutcome)
      setPhase('result')
      onRefresh()
      const label = actionLabel(action)
      if (nextOutcome.failed === 0) {
        store.toast(
          nextOutcome.skipped
            ? t('✅ 批量{action}完成：共 {n} 个模型（跳过不可删除的 {skipped} 个）', {
                action: label,
                n: nextOutcome.ok,
                skipped: nextOutcome.skipped,
              })
            : t('✅ 批量{action}完成：共 {n} 个模型', { action: label, n: nextOutcome.ok }),
          'success',
        )
      } else {
        store.toast(
          t('批量{action}完成：成功 {ok} 个，失败 {failed} 个', {
            action: label,
            ok: nextOutcome.ok,
            failed: nextOutcome.failed,
          }),
          'danger',
        )
      }
    } catch (err) {
      setError(errText(err))
      setPhase('confirm')
    } finally {
      setBusy(false)
    }
  }

  const requestClose = () => {
    if (busy) return
    if (phase === 'result' && outcome && outcome.failed === 0) {
      onDone()
      return
    }
    onClose()
  }

  const footer =
    phase === 'edit' ? (
      <button
        type='button'
        className='fc-btn is-primary'
        style={{ width: '100%' }}
        disabled={busy || selected.length === 0}
        onClick={goConfirm}
      >
        {t('下一步')}
      </button>
    ) : phase === 'confirm' ? (
      <>
        <button
          type='button'
          className='fc-btn'
          style={{ flex: 1 }}
          disabled={busy}
          onClick={() => {
            setPhase('edit')
            setError('')
          }}
        >
          {t('返回修改')}
        </button>
        <button
          type='button'
          className={`fc-btn ${action === 'delete' ? 'is-danger' : 'is-primary'}`}
          style={{ flex: 1.4 }}
          disabled={busy}
          onClick={() => void execute()}
        >
          {busy ? t('执行中…') : action === 'delete' ? t('确认删除') : t('确认执行')}
        </button>
      </>
    ) : (
      <button
        type='button'
        className='fc-btn is-primary'
        style={{ width: '100%' }}
        onClick={() => {
          if (outcome && outcome.failed === 0) onDone()
          else requestClose()
        }}
      >
        {t('完成')}
      </button>
    )

  const title =
    phase === 'edit'
      ? t('批量操作 · 已选 {n} 个模型', { n: selected.length })
      : phase === 'confirm'
        ? t('确认批量操作')
        : t('结果汇总')

  return (
    <BottomSheet open title={title} onClose={requestClose} footer={footer}>
      {error ? (
        <div
          className='fc-inner-block'
          role='alert'
          style={{ color: 'var(--fc-danger)', fontSize: 12.5, fontWeight: 600, lineHeight: 1.5 }}
        >
          {error}
        </div>
      ) : null}

      {phase === 'edit' ? (
        <>
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 700, fontSize: 13.5 }}>
                {t('将作用于以下模型')}
              </span>
              <TonalChip tone='primary'>{selected.length}</TonalChip>
            </div>
            <div
              className='fc-mono'
              style={{
                fontSize: 12,
                lineHeight: 1.55,
                color: 'var(--fc-text-secondary)',
                maxHeight: 96,
                overflowY: 'auto',
                wordBreak: 'break-all',
              }}
            >
              {selected.map(model => batchModelId(model)).join(t('、'))}
            </div>
          </CommonCard>

          <CommonCard>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('批量动作')}</div>
            <div className='fc-batch-chips' role='radiogroup' aria-label={t('批量动作')}>
              {actions.map(item => {
                const active = action === item
                return (
                  <button
                    key={item}
                    type='button'
                    role='radio'
                    aria-checked={active}
                    disabled={busy}
                    className={`fc-filter-pill fc-batch-chip ${active ? 'is-active' : ''} ${item === 'delete' ? 'is-danger' : ''}`}
                    onClick={() => {
                      setAction(item)
                      setError('')
                    }}
                  >
                    <span>{actionLabel(item)}</span>
                  </button>
                )
              })}
            </div>
            {action === 'delete' ? (
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                {removableCount === 0
                  ? t('选中的模型都不是手动登记，无法删除（开关映射才是它们的手段）')
                  : removableCount < selected.length
                    ? t('另有 {n} 个非手动登记的模型将被跳过。', { n: selected.length - removableCount })
                    : t('删除仅对手动登记模型生效，执行前会再次确认。')}
              </div>
            ) : null}
          </CommonCard>

          {action === 'reasoning' ? (
            <CommonCard>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('思考等级')}</div>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                style={{ justifyContent: 'space-between', width: '100%' }}
                disabled={busy}
                onClick={() => setReasoningPickerOpen(true)}
              >
                <span>{reasoningValueLabel}</span>
                <span>▾</span>
              </button>
              {reasoningChoice === CUSTOM_LEVEL ? (
                <input
                  type='text'
                  className='fc-input fc-mono'
                  value={customReasoning}
                  onChange={e => setCustomReasoning(e.target.value)}
                  placeholder={t('自定义等级')}
                />
              ) : null}
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                {t('将设置所选模型行全部绑定（默认绑定与别名映射）的思考等级；选「清除」表示不覆盖。')}
              </div>
            </CommonCard>
          ) : null}

          {action === 'protocol' ? (
            <CommonCard>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('请求协议')}</div>
              <button
                type='button'
                className='fc-btn is-sm is-pill'
                style={{ justifyContent: 'space-between', width: '100%' }}
                disabled={busy}
                onClick={() => setProtocolPickerOpen(true)}
              >
                <span>{protocolValueLabel}</span>
                <span>▾</span>
              </button>
              <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
                {selected.length > customCount
                  ? t('将修改 {n} 个自定义提供商模型的请求协议，其余 {rest} 个内置模型将被跳过。', {
                      n: customCount,
                      rest: selected.length - customCount,
                    })
                  : t('单独指定协议后，转发该模型时会优先使用此协议拼接请求地址并转换报文。')}
              </div>
            </CommonCard>
          ) : null}
        </>
      ) : null}

      {phase === 'confirm' ? (
        <CommonCard>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, fontSize: 13.5 }}>
              {actionLabel(action)} · {selected.length}
            </span>
            {plan.skipped.length ? (
              <TonalChip tone='warning'>{t('跳过 {n}', { n: plan.skipped.length })}</TonalChip>
            ) : null}
          </div>
          {action === 'delete' ? (
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', lineHeight: 1.55, fontWeight: 600 }}>
              {t('确定删除选中的 {count} 个模型登记？删除后 /v1/models 不再广告它、请求也会被拒。', {
                count: removableCount,
              })}
            </div>
          ) : null}
          {action === 'reasoning' ? (
            <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
              {t('思考等级')}：{level || t('清除（不覆盖）')}
            </div>
          ) : null}
          {action === 'protocol' ? (
            <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
              {t('请求协议')}：{protocolValueLabel}
            </div>
          ) : null}
          <div
            className='fc-mono'
            style={{
              fontSize: 12,
              lineHeight: 1.55,
              color: 'var(--fc-text-secondary)',
              maxHeight: 120,
              overflowY: 'auto',
              wordBreak: 'break-all',
            }}
          >
            {plan.runnable.map(model => batchModelId(model)).join(t('、'))}
          </div>
          {plan.skipped.length ? (
            <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
              {action === 'delete'
                ? t('另有 {n} 个非手动登记的模型将被跳过。', { n: plan.skipped.length })
                : t('将修改 {n} 个自定义提供商模型的请求协议，其余 {rest} 个内置模型将被跳过。', {
                    n: customCount,
                    rest: selected.length - customCount,
                  })}
            </div>
          ) : null}
        </CommonCard>
      ) : null}

      {phase === 'result' && outcome ? (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700 }}>{t('结果汇总')}</div>
          <div className='fc-batch-summary-grid' style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            <div className='fc-batch-stat'>
              <div className='fc-batch-stat-value' style={{ color: 'var(--fc-success)' }}>
                {outcome.ok}
              </div>
              <div className='fc-batch-stat-label'>{t('成功')}</div>
            </div>
            <div className='fc-batch-stat'>
              <div className='fc-batch-stat-value' style={{ color: 'var(--fc-warning)' }}>
                {outcome.skipped}
              </div>
              <div className='fc-batch-stat-label'>{t('跳过')}</div>
            </div>
            <div className='fc-batch-stat'>
              <div className='fc-batch-stat-value' style={{ color: 'var(--fc-danger)' }}>
                {outcome.failed}
              </div>
              <div className='fc-batch-stat-label'>{t('失败')}</div>
            </div>
          </div>
          <div style={{ fontSize: 12.5, lineHeight: 1.55, wordBreak: 'break-word' }}>
            {t('成功 {ok} 个，失败 {failed} 个', { ok: outcome.ok, failed: outcome.failed })}
            {outcome.skipped ? t('，跳过 {n} 个', { n: outcome.skipped }) : ''}
            {outcome.firstError
              ? t('；首个失败：{error}', { error: outcome.firstError })
              : ''}
          </div>
        </CommonCard>
      ) : null}

      <PickerSheet
        open={reasoningPickerOpen}
        title={t('选择思考等级')}
        options={reasoningOptions}
        value={reasoningChoice}
        onSelect={value => {
          setReasoningChoice(value)
          setReasoningPickerOpen(false)
        }}
        onClose={() => setReasoningPickerOpen(false)}
      />
      <PickerSheet
        open={protocolPickerOpen}
        title={t('选择请求协议')}
        options={protocolOptions}
        value={protocol}
        onSelect={value => {
          setProtocol(value)
          setProtocolPickerOpen(false)
        }}
        onClose={() => setProtocolPickerOpen(false)}
      />
    </BottomSheet>
  )
}
