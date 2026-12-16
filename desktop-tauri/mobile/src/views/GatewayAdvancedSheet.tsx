import { useCallback, useEffect, useState } from 'react'
import {
  fetchImageCompress,
  fetchModelsMetadata,
  fetchStreamKeepalive,
  fetchWebToolEmulation,
  refreshModelsMetadata,
  saveImageCompress,
  saveModelsMetadata,
  saveStreamKeepalive,
  saveWebToolEmulation,
} from '../core/api'
import { formatDateTime, formatNumber } from '../core/format'
import {
  IMAGE_COMPRESS_FIELDS,
  draftsFromValues,
  formatNumericError,
  modelsDevSourceKind,
  normalizeImageCompressSettings,
  normalizeKeepaliveState,
  normalizeModelsMetadata,
  normalizeModelsMetadataRefresh,
  normalizeWebToolEmulation,
  parseBoundedInteger,
  validateBoundedDrafts,
  type ImageCompressSettings,
  type ModelsMetadataState,
  type StreamKeepaliveState,
  type WebToolEmulationSettings,
} from '../core/gateway-settings'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, SectionHeader, TonalChip } from '../ui/components'

/**
 * 设置 → 网关 →「网关转发增强」：桌面 GatewayPane 里手机端此前缺入口的
 * 四项网关侧开关/参数（S-03 ~ S-06）。
 *
 *   - 心跳保活：GET/PUT /api/stream-keepalive（开关 + 1–300 秒）
 *   - 图片压缩：GET/PUT /api/image-compress（开关 + 长边 / 质量 / 阈值）
 *   - models.dev：GET/PUT /api/models/metadata + POST .../refresh
 *   - 网页工具调用：GET/PUT /api/web-tool-emulation（开关 + 已声明提供商）
 *
 * 与桌面端同一取舍：开关在读到后端真实值之前不可拨动；保存用响应刷新界面；
 * 写盘失败（saved:false）提示「本次运行生效、重启恢复」而不是当成功吞掉。
 */

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return typeof error === 'string' ? error : ''
}

function imageDraftsOf(state: ImageCompressSettings): Record<string, string> {
  return {
    imageCompressMaxEdge: String(state.imageCompressMaxEdge),
    imageCompressQuality: String(state.imageCompressQuality),
    imageCompressThresholdKb: String(state.imageCompressThresholdKb),
  }
}

function sameImageNumbers(a: ImageCompressSettings, b: ImageCompressSettings): boolean {
  return (
    a.imageCompressMaxEdge === b.imageCompressMaxEdge &&
    a.imageCompressQuality === b.imageCompressQuality &&
    a.imageCompressThresholdKb === b.imageCompressThresholdKb
  )
}

function imageFieldLabel(key: string): string {
  if (key === 'imageCompressMaxEdge') return t('长边像素上限')
  if (key === 'imageCompressQuality') return t('重编码质量')
  return t('触发阈值')
}

function imageFieldUnit(key: string): string {
  if (key === 'imageCompressMaxEdge') return t('像素')
  if (key === 'imageCompressThresholdKb') return 'KB'
  return ''
}

function imageFieldHint(key: string): string {
  if (key === 'imageCompressMaxEdge') {
    return t(
      '图片最长边超过这个值就等比缩小（只缩不放）。默认 2048，可填 256–8192 —— 多数视觉模型在这个量级已经够用，调小更省流量、但细节会丢。',
    )
  }
  if (key === 'imageCompressQuality') {
    return t('缩放后重新存成 JPEG 时用的质量。默认 80，可填 40–95；数值越小体积越小、画质越差。')
  }
  return t(
    '解码后小于这个体积的图片保持原样。默认 512KB，可填 0–10240；填 0 表示所有内嵌图片都过一遍。',
  )
}

function modelsStateText(state: ModelsMetadataState): string {
  if (state.updatedAt <= 0 && !state.source && state.count === 0) return t('还没有装载任何数据。')
  const kind = modelsDevSourceKind(state.source)
  const origin =
    kind === 'builtin'
      ? t('内置快照')
      : kind === 'cache'
        ? t('本地缓存')
        : kind === 'network'
          ? t('在线拉取')
          : state.source || t('未知来源')
  const mode = state.modelsDevEnabled ? t('自动更新已开启') : t('仅用本地数据')
  const stamp = state.updatedAt > 0 ? formatDateTime(state.updatedAt) : ''
  return stamp
    ? t('当前数据：{origin} · {time} · {mode}', { origin, time: stamp, mode })
    : t('当前数据：{origin} · {mode}', { origin, mode })
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        fontSize: 12.5,
        color: 'var(--fc-danger)',
      }}
    >
      <span style={{ wordBreak: 'break-word' }}>{message || t('读取失败')}</span>
      <button type='button' className='fc-btn is-tonal is-sm is-pill' onClick={onRetry}>
        {t('重试')}
      </button>
    </div>
  )
}

function LoadingLine({ error, onRetry }: { error: string; onRetry: () => void }) {
  return error ? (
    <CommonCard>
      <LoadError message={t('读取失败：{message}', { message: error })} onRetry={onRetry} />
    </CommonCard>
  ) : (
    <div style={{ fontSize: 12.5, color: 'var(--fc-text-tertiary)' }}>{t('加载中…')}</div>
  )
}

export function GatewayAdvancedSheet({ onClose }: { onClose: () => void }) {
  const [refreshing, setRefreshing] = useState(false)

  const [keepalive, setKeepalive] = useState<StreamKeepaliveState | null>(null)
  const [keepaliveError, setKeepaliveError] = useState('')
  const [keepaliveDraft, setKeepaliveDraft] = useState('15')
  const [keepaliveBusy, setKeepaliveBusy] = useState(false)

  const [imageCompress, setImageCompress] = useState<ImageCompressSettings | null>(null)
  const [imageError, setImageError] = useState('')
  const [imageDrafts, setImageDrafts] = useState<Record<string, string>>({
    imageCompressMaxEdge: '2048',
    imageCompressQuality: '80',
    imageCompressThresholdKb: '512',
  })
  const [imageBusy, setImageBusy] = useState(false)

  const [models, setModels] = useState<ModelsMetadataState | null>(null)
  const [modelsError, setModelsError] = useState('')
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsRefreshing, setModelsRefreshing] = useState(false)

  const [webTools, setWebTools] = useState<WebToolEmulationSettings | null>(null)
  const [webToolsError, setWebToolsError] = useState('')
  const [webToolsBusy, setWebToolsBusy] = useState(false)

  const loadAll = useCallback(async () => {
    setRefreshing(true)
    const [ka, ic, md, wt] = await Promise.allSettled([
      fetchStreamKeepalive(),
      fetchImageCompress(),
      fetchModelsMetadata(),
      fetchWebToolEmulation(),
    ])

    if (ka.status === 'fulfilled') {
      const next = normalizeKeepaliveState(ka.value)
      if (next) {
        setKeepalive(next)
        setKeepaliveDraft(String(next.seconds))
        setKeepaliveError('')
      } else {
        setKeepaliveError(t('未知原因'))
      }
    } else {
      setKeepaliveError(errorText(ka.reason) || t('未知原因'))
    }

    if (ic.status === 'fulfilled') {
      const next = normalizeImageCompressSettings(ic.value)
      if (next) {
        setImageCompress(next)
        setImageDrafts(imageDraftsOf(next))
        setImageError('')
      } else {
        setImageError(t('未知原因'))
      }
    } else {
      setImageError(errorText(ic.reason) || t('未知原因'))
    }

    if (md.status === 'fulfilled') {
      const next = normalizeModelsMetadata(md.value)
      if (next) {
        setModels(next)
        setModelsError('')
      } else {
        setModelsError(t('未能读取 models.dev 元数据状态，请稍后重试'))
      }
    } else {
      setModelsError(errorText(md.reason) || t('未知原因'))
    }

    if (wt.status === 'fulfilled') {
      const next = normalizeWebToolEmulation(wt.value)
      if (next) {
        setWebTools(next)
        setWebToolsError('')
      } else {
        setWebToolsError(t('未能读取网页工具调用设置'))
      }
    } else {
      setWebToolsError(errorText(wt.reason) || t('未知原因'))
    }

    setRefreshing(false)
  }, [])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  /* ── S-03 心跳保活 ── */

  const saveKeepaliveEnabled = async (next: boolean) => {
    if (!keepalive || keepaliveBusy) return
    const prev = keepalive
    setKeepalive({ ...prev, enabled: next })
    setKeepaliveBusy(true)
    try {
      const saved = normalizeKeepaliveState(await saveStreamKeepalive({ enabled: next }))
      if (!saved) throw new Error(t('保存失败，请重试'))
      setKeepalive(saved)
      if (saved.seconds !== prev.seconds) setKeepaliveDraft(String(saved.seconds))
      if (saved.saved === false) {
        store.toast(t('设置已生效，但写入磁盘失败，重启后会恢复原值'), 'info')
      } else {
        store.toast(t('已更新心跳保活'), 'success')
      }
    } catch (err) {
      setKeepalive(prev)
      store.toast(errorText(err) || t('保存失败，请重试'), 'danger')
    } finally {
      setKeepaliveBusy(false)
    }
  }

  const keepaliveParsed = keepalive
    ? parseBoundedInteger(keepaliveDraft, keepalive.minSeconds, keepalive.maxSeconds)
    : null
  const keepaliveChanged = Boolean(
    keepalive && keepaliveParsed?.ok && keepaliveParsed.value !== keepalive.seconds,
  )

  const saveKeepaliveSeconds = async () => {
    if (!keepalive || keepaliveBusy) return
    const parsed = parseBoundedInteger(keepaliveDraft, keepalive.minSeconds, keepalive.maxSeconds)
    if (!parsed.ok) {
      store.toast(
        formatNumericError(
          t,
          t('心跳间隔'),
          { min: keepalive.minSeconds, max: keepalive.maxSeconds },
          parsed.reason,
          parsed.text,
        ),
        'danger',
      )
      return
    }
    const prev = keepalive
    setKeepaliveBusy(true)
    try {
      const saved = normalizeKeepaliveState(await saveStreamKeepalive({ seconds: parsed.value }))
      if (!saved) throw new Error(t('保存失败，请重试'))
      setKeepalive(saved)
      setKeepaliveDraft(String(saved.seconds))
      if (saved.saved === false) {
        store.toast(t('设置已生效，但写入磁盘失败，重启后会恢复原值'), 'info')
      } else {
        store.toast(t('心跳间隔已保存'), 'success')
      }
    } catch (err) {
      setKeepalive(prev)
      store.toast(errorText(err) || t('保存失败，请重试'), 'danger')
    } finally {
      setKeepaliveBusy(false)
    }
  }

  /* ── S-04 图片压缩 ── */

  const saveImageCompressEnabled = async (next: boolean) => {
    if (!imageCompress || imageBusy) return
    const prev = imageCompress
    setImageCompress({ ...prev, imageCompressEnabled: next })
    setImageBusy(true)
    try {
      const saved = normalizeImageCompressSettings(
        await saveImageCompress({ imageCompressEnabled: next }),
      )
      if (!saved) throw new Error(t('保存失败，请重试'))
      setImageCompress(saved)
      if (!sameImageNumbers(prev, saved)) setImageDrafts(imageDraftsOf(saved))
      store.toast(t('已更新图片压缩'), 'success')
    } catch (err) {
      setImageCompress(prev)
      store.toast(errorText(err) || t('保存失败，请重试'), 'danger')
    } finally {
      setImageBusy(false)
    }
  }

  const saveImageCompressNumbers = async () => {
    if (!imageCompress || imageBusy) return
    const checked = validateBoundedDrafts(imageDrafts, IMAGE_COMPRESS_FIELDS)
    if (!checked.ok) {
      store.toast(
        formatNumericError(t, imageFieldLabel(checked.field.key), checked.field, checked.reason, checked.text),
        'danger',
      )
      return
    }
    setImageBusy(true)
    try {
      const saved = normalizeImageCompressSettings(await saveImageCompress(checked.values))
      if (!saved) throw new Error(t('保存失败，请重试'))
      setImageCompress(saved)
      setImageDrafts(imageDraftsOf(saved))
      store.toast(t('压缩参数已保存'), 'success')
    } catch (err) {
      store.toast(errorText(err) || t('保存失败，请重试'), 'danger')
    } finally {
      setImageBusy(false)
    }
  }

  /* ── S-05 models.dev ── */

  const saveModelsEnabled = async (next: boolean) => {
    if (!models || modelsBusy) return
    const prev = models
    setModels({ ...prev, modelsDevEnabled: next })
    setModelsBusy(true)
    try {
      const saved = normalizeModelsMetadata(await saveModelsMetadata(next))
      if (!saved) throw new Error(t('保存失败，请重试'))
      setModels(saved)
      store.toast(t('已更新 models.dev 设置'), 'success')
    } catch (err) {
      setModels(prev)
      store.toast(errorText(err) || t('保存失败，请重试'), 'danger')
    } finally {
      setModelsBusy(false)
    }
  }

  const refreshModels = async () => {
    if (modelsRefreshing) return
    setModelsRefreshing(true)
    try {
      const result = normalizeModelsMetadataRefresh(await refreshModelsMetadata())
      if (result.state) setModels(result.state)
      if (result.status === 'refreshed') {
        store.toast(
          t('models.dev 元数据已更新（{count} 条）', { count: formatNumber(result.count) }),
          'success',
        )
      } else if (result.status === 'failed') {
        store.toast(
          t('刷新失败：{message}', { message: result.message || t('未知原因') }),
          'danger',
        )
      } else {
        store.toast(result.message || t('本次无需刷新'), 'info')
      }
    } catch (err) {
      store.toast(
        t('刷新失败：{message}', { message: errorText(err) || t('未知原因') }),
        'danger',
      )
    } finally {
      setModelsRefreshing(false)
    }
  }

  /* ── S-06 网页工具调用 ── */

  const saveWebToolsEnabled = async (next: boolean) => {
    if (!webTools || webToolsBusy) return
    const prev = webTools
    setWebTools({ ...prev, enabled: next })
    setWebToolsBusy(true)
    try {
      const saved = normalizeWebToolEmulation(await saveWebToolEmulation(next))
      if (!saved) throw new Error(t('保存失败，请重试'))
      setWebTools(saved)
      store.toast(t('已更新网页工具调用'), 'success')
    } catch (err) {
      setWebTools(prev)
      store.toast(errorText(err) || t('保存失败，请重试'), 'danger')
    } finally {
      setWebToolsBusy(false)
    }
  }

  return (
    <BottomSheet
      open
      title={t('网关转发增强')}
      onClose={onClose}
      actions={
        <button
          type='button'
          className='fc-btn is-sm is-pill'
          disabled={refreshing}
          onClick={() => void loadAll()}
        >
          {refreshing ? t('刷新中…') : t('刷新')}
        </button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 8 }}>
        {/* ── S-03 心跳保活 ── */}
        <SectionHeader
          title={t('心跳保活')}
          trailing={
            keepalive ? (
              <TonalChip tone={keepalive.enabled ? 'success' : 'neutral'}>
                {keepalive.enabled ? t('已开启') : t('已关闭')}
              </TonalChip>
            ) : null
          }
        />
        {!keepalive ? (
          <LoadingLine error={keepaliveError} onRetry={() => void loadAll()} />
        ) : (
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <CommonSwitch
                checked={keepalive.enabled}
                disabled={keepaliveBusy || refreshing}
                onChange={next => void saveKeepaliveEnabled(next)}
              />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>
                  {t('启用流式心跳保活')}
                </div>
                <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-text-tertiary)', marginTop: 2 }}>
                  {t(
                    '静默超过该时长时：SSE 发送 `: keepalive` 注释行，WebSocket 发送 Ping 帧，不进入业务事件。范围 {min}~{max} 秒。',
                    { min: keepalive.minSeconds, max: keepalive.maxSeconds },
                  )}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
              <input
                type='number'
                className='fc-input'
                style={{ flex: 1 }}
                min={keepalive.minSeconds}
                max={keepalive.maxSeconds}
                aria-label={t('心跳间隔')}
                value={keepaliveDraft}
                disabled={keepaliveBusy || refreshing}
                onChange={e => setKeepaliveDraft(e.target.value)}
              />
              <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)' }}>{t('秒')}</span>
              <button
                type='button'
                className='fc-btn is-primary is-sm is-pill'
                disabled={keepaliveBusy || refreshing || !keepaliveChanged}
                onClick={() => void saveKeepaliveSeconds()}
              >
                {t('保存')}
              </button>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', marginTop: 6 }}>
              {t('心跳间隔')}：{keepalive.minSeconds}–{keepalive.maxSeconds} {t('秒')} ·{' '}
              {t('默认')} {keepalive.defaultSeconds} {t('秒')}
            </div>
          </CommonCard>
        )}

        {/* ── S-04 图片压缩 ── */}
        <SectionHeader
          title={t('图片压缩')}
          trailing={
            imageCompress ? (
              <TonalChip tone={imageCompress.imageCompressEnabled ? 'success' : 'neutral'}>
                {imageCompress.imageCompressEnabled ? t('已开启') : t('已关闭')}
              </TonalChip>
            ) : null
          }
        />
        {!imageCompress ? (
          <LoadingLine error={imageError} onRetry={() => void loadAll()} />
        ) : (
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <CommonSwitch
                checked={imageCompress.imageCompressEnabled}
                // 读到后端值之前不许切（与 developerRoleCompat 同一取舍）
                disabled={imageBusy || refreshing}
                onChange={next => void saveImageCompressEnabled(next)}
              />
              <div style={{ minWidth: 0, flex: 1, fontSize: 13, fontWeight: 600, lineHeight: 1.45 }}>
                {t('转发前压缩对话里内嵌的大图（只改发给上游的副本，生图与图片编辑不受影响）')}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
              {IMAGE_COMPRESS_FIELDS.map(field => (
                <div key={field.key}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 12.5, color: 'var(--fc-text-secondary)', flex: 1 }}>
                      {imageFieldLabel(field.key)}
                    </span>
                    <input
                      type='number'
                      className='fc-input'
                      style={{ width: 120 }}
                      min={field.min}
                      max={field.max}
                      value={imageDrafts[field.key] ?? String(field.defaultValue)}
                      disabled={imageBusy || refreshing}
                      onChange={e =>
                        setImageDrafts(cur => ({ ...cur, [field.key]: e.target.value }))
                      }
                    />
                    <span
                      style={{
                        fontSize: 12,
                        color: 'var(--fc-text-secondary)',
                        minWidth: 24,
                      }}
                    >
                      {imageFieldUnit(field.key)}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, lineHeight: 1.45, color: 'var(--fc-text-tertiary)', marginTop: 3 }}>
                    {imageFieldHint(field.key)}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
              <button
                type='button'
                className='fc-btn is-primary is-sm is-pill'
                disabled={imageBusy || refreshing}
                onClick={() => void saveImageCompressNumbers()}
              >
                {t('保存')}
              </button>
            </div>
          </CommonCard>
        )}

        {/* ── S-05 models.dev 模型元数据 ── */}
        <SectionHeader
          title={t('models.dev 模型元数据')}
          trailing={
            models ? (
              <TonalChip tone='neutral'>
                {t('{count} 条', { count: formatNumber(models.count) })}
              </TonalChip>
            ) : null
          }
        />
        {!models ? (
          <LoadingLine error={modelsError} onRetry={() => void loadAll()} />
        ) : (
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <CommonSwitch
                checked={models.modelsDevEnabled}
                disabled={modelsBusy || modelsRefreshing || refreshing}
                onChange={next => void saveModelsEnabled(next)}
              />
              <div style={{ minWidth: 0, flex: 1, fontSize: 13, fontWeight: 600, lineHeight: 1.45 }}>
                {t('用 models.dev 补齐上游没声明的模型能力与思考档位（联网刷新，内嵌快照始终生效）')}
              </div>
            </div>
            <div style={{ fontSize: 12.5, lineHeight: 1.5, color: 'var(--fc-text-secondary)', marginTop: 8 }}>
              {modelsRefreshing ? t('正在从 models.dev 更新…') : modelsStateText(models)}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
              <button
                type='button'
                className='fc-btn is-tonal is-sm is-pill'
                disabled={modelsBusy || modelsRefreshing || refreshing}
                onClick={() => void refreshModels()}
              >
                {modelsRefreshing ? t('刷新中…') : t('立即刷新')}
              </button>
            </div>
          </CommonCard>
        )}

        {/* ── S-06 网页工具调用 ── */}
        <SectionHeader
          title={t('网页工具调用')}
          trailing={
            webTools ? (
              <TonalChip tone={webTools.enabled ? 'success' : 'neutral'}>
                {webTools.enabled ? t('已开启') : t('已关闭')}
              </TonalChip>
            ) : null
          }
        />
        {!webTools ? (
          <LoadingLine error={webToolsError} onRetry={() => void loadAll()} />
        ) : (
          <CommonCard>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <CommonSwitch
                checked={webTools.enabled}
                disabled={webToolsBusy || refreshing}
                onChange={next => void saveWebToolsEnabled(next)}
              />
              <div style={{ minWidth: 0, flex: 1, fontSize: 13, fontWeight: 600, lineHeight: 1.45 }}>
                {t('为明确声明支持的网页模型启用工具模拟')}
              </div>
            </div>
            <div style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-tertiary)', marginTop: 8 }}>
              {t(
                '默认开启，仅作用于插件明确声明的模型。网关通过提示词与响应校验转换工具调用，实际操作仍由客户端执行；原生工具调用和没有工具的普通聊天不受影响。',
              )}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
              {webTools.providers.map(provider => (
                <TonalChip key={provider.id} tone='neutral'>
                  {provider.models.length > 0
                    ? `${provider.label} · ${provider.models.length}`
                    : provider.label}
                </TonalChip>
              ))}
              {webTools.providers.length === 0 ? (
                <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)' }}>
                  {t('当前没有声明此能力的插件模型，请更新网页插件并刷新模型目录。')}
                </span>
              ) : null}
            </div>
            <div style={{ fontSize: 11.5, lineHeight: 1.55, color: 'var(--fc-text-tertiary)', marginTop: 8 }}>
              {t(
                '工具模式下，正文与工具参数在整轮正常结束并校验后下发，思考内容仍可流式返回。工具说明或历史超过网页预算时明确报错，不会静默裁剪；格式错误、缺失参数和强制调用失败不会自动重发。',
              )}
            </div>
          </CommonCard>
        )}
      </div>
    </BottomSheet>
  )
}
