import { useCallback, useEffect, useState } from 'react'
import { t } from '../core/i18n'
import { copyText } from '../core/format'
import { formatBunRuntimeBadge } from '../core/plugins-bun-model'
import {
  describeScriptOperation,
  describeScriptRuntime,
  fetchPluginDiagnostics,
  formatPluginDiagnosticsText,
  type PluginDiagnostics,
} from '../core/plugins-diagnostics'
import { store } from '../core/store'
import { BottomSheet, ListGroup, ListItem } from '../ui/components'
import { GlyphIcon } from '../ui/icons'

/**
 * 设置页「插件」分组 → 诊断信息弹层。
 *
 * 数据来自真实接口 `GET /api/plugins?scope=installed`：`pluginsDir` / `target` /
 * `protocol` / `scripts.runtime` / `scripts.operation`（见 `api/plugins_list.rs`）。
 * 文案与桌面 `plugins-page-tools.tsx::PluginDiagnostics` 对齐，支持一键复制。
 */
export function PluginDiagnosticsSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [diagnostics, setDiagnostics] = useState<PluginDiagnostics | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    setError('')
    try {
      const next = await fetchPluginDiagnostics(signal)
      if (signal?.aborted) return
      setDiagnostics(next)
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === 'AbortError') return
      if (!signal?.aborted) {
        setError(failure instanceof Error && failure.message.trim() ? failure.message.trim() : t('读取诊断信息失败'))
      }
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [open, load])

  const copy = async () => {
    if (!diagnostics) return
    const ok = await copyText(formatPluginDiagnosticsText(diagnostics))
    store.toast(ok ? t('已复制诊断信息') : t('复制失败'), ok ? 'success' : 'danger')
  }

  const runtime = diagnostics?.scriptRuntime ?? null
  const runtimeLines = describeScriptRuntime(runtime)
  const operationText = describeScriptOperation(diagnostics?.scriptOperation ?? null)

  return (
    <BottomSheet
      open={open}
      title={t('诊断信息')}
      onClose={onClose}
      footer={
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            type='button'
            className='fc-btn is-tonal is-sm is-pill'
            style={{ flex: 1 }}
            disabled={loading}
            onClick={() => void load()}
          >
            {loading ? t('读取中…') : t('刷新')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary is-sm is-pill'
            style={{ flex: 1 }}
            disabled={!diagnostics || loading}
            onClick={() => void copy()}
          >
            {t('复制诊断信息')}
          </button>
        </div>
      }
    >
      {error ? (
        <div className='fc-plugin-error'>
          <GlyphIcon name='alert' size={14} />
          <div>{error}</div>
        </div>
      ) : null}
      {loading && !diagnostics ? (
        <div className='fc-plugin-note'>{t('正在读取诊断信息…')}</div>
      ) : null}
      {diagnostics ? (
        <>
          <ListGroup>
            <ListItem icon='globe' title={t('插件目录')} subtitle={diagnostics.pluginsDir || '—'} />
            <ListItem icon='cube' title={t('当前平台')} subtitle={diagnostics.target || '—'} />
            <ListItem
              icon='shield'
              title={t('协议版本')}
              subtitle={diagnostics.protocol > 0 ? String(diagnostics.protocol) : '—'}
            />
            <ListItem
              icon='terminal'
              title={t('脚本运行时')}
              subtitle={formatBunRuntimeBadge(runtime, t)}
            />
            <ListItem icon='history' title={t('脚本操作状态')} subtitle={operationText} />
            <ListItem
              icon='cube'
              title={t('已装插件')}
              subtitle={t('{packs} 个插件包 · {scripts} 个脚本插件', {
                packs: diagnostics.installedPacks,
                scripts: diagnostics.installedScripts,
              })}
            />
          </ListGroup>
          {runtimeLines.length > 0 ? (
            <div className='fc-plugin-perm-block'>
              <div className='fc-plugin-block-head'>
                <span className='fc-plugin-block-title'>{t('脚本运行时详情')}</span>
              </div>
              <div className='fc-plugin-note fc-mono' style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                {runtimeLines.join('\n')}
              </div>
            </div>
          ) : null}
          {diagnostics.scriptError ? (
            <div className='fc-plugin-error'>
              <GlyphIcon name='alert' size={14} />
              <div className='fc-plugin-error-detail'>{diagnostics.scriptError}</div>
            </div>
          ) : null}
          {diagnostics.hostError ? (
            <div className='fc-plugin-error'>
              <GlyphIcon name='alert' size={14} />
              <div className='fc-plugin-error-detail'>{diagnostics.hostError}</div>
            </div>
          ) : null}
        </>
      ) : null}
    </BottomSheet>
  )
}
