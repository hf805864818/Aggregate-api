// G-16 / S-127 / S-128：Codex 订阅账号专属的「切号」与「重置卡」抽屉。
//
// 仅当账号 provider === 'codex-subscription' 时由账号详情渲染入口。
// 切号写的是网关所在机器的 ~/.codex（或指定目录），重启客户端只对网关所在机器有效；
// 重置卡消耗不可撤销，必须二次确认，幂等请求号由后端持久化。

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  consumeCodexResetCredit,
  fetchCodexResetCredits,
  fetchCodexSwitchStatus,
  switchCodexAccount,
  type Account,
} from '../core/api'
import {
  buildCodexSwitchPayload,
  codexSwitchUnavailableReason,
  formatResetCreditRemaining,
  normalizeResetCreditsReport,
  resetCreditStatusView,
  selectRecommendedCredit,
  shortCreditId,
  type CodexClientStatus,
  type ResetCreditItem,
  type ResetCreditsReport,
} from '../core/account-insights'
import { formatDateTime } from '../core/format'
import { t } from '../core/i18n'
import { store } from '../core/store'
import { BottomSheet, CommonCard, CommonSwitch, EmptyBlock, TonalChip } from '../ui/components'
import { PickerSheet } from '../ui/pickers'

const MODE_OPTIONS = [
  { id: 'switch_only' as const, label: '仅切换凭证（不中断运行中的 Codex CLI）' },
  { id: 'switch_and_restart' as const, label: '切换凭证并重启客户端（适合 Codex Desktop App）' },
]

const TIER_OPTIONS = [
  { value: '__keep__', label: '保持客户端原设置不变' },
  { value: 'default', label: '标准 (Standard)' },
  { value: 'priority', label: '快速 (Fast)' },
  { value: 'ultrafast', label: '超高速 (Ultrafast)' },
]

function tierLabel(value: string): string {
  return TIER_OPTIONS.find(item => item.value === (value || '__keep__'))?.label || t('保持客户端原设置不变')
}

export function CodexSwitchSheet({
  open,
  account,
  accountName,
  onClose,
}: {
  open: boolean
  account: Account
  accountName: string
  onClose: () => void
}) {
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [status, setStatus] = useState<CodexClientStatus | null>(null)
  const [error, setError] = useState('')
  const [codexHome, setCodexHome] = useState('')
  const [mode, setMode] = useState<'switch_only' | 'switch_and_restart'>('switch_only')
  const [serviceTier, setServiceTier] = useState('')
  const [ensureFileStore, setEnsureFileStore] = useState(true)
  const [switchToOfficialAuth, setSwitchToOfficialAuth] = useState(false)
  const [tierPickerOpen, setTierPickerOpen] = useState(false)

  const unavailable = codexSwitchUnavailableReason(account)

  const inspect = useCallback(async (dir?: string) => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchCodexSwitchStatus(dir)
      setStatus(data)
      if (dir === undefined) {
        setCodexHome(data.codexHome || '')
        if (data.gatewayTakeoverActive) setSwitchToOfficialAuth(false)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('检测 Codex 配置状态失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setStatus(null)
    setError('')
    setMode('switch_only')
    setServiceTier('')
    setEnsureFileStore(true)
    setSwitchToOfficialAuth(false)
    setTierPickerOpen(false)
    void inspect()
  }, [open, account.id, inspect])

  const handleSubmit = async () => {
    if (submitting) return
    setSubmitting(true)
    try {
      const payload = buildCodexSwitchPayload({
        mode,
        codexHome,
        serviceTier,
        ensureFileStore,
        switchToOfficialAuth,
      })
      const res = await switchCodexAccount(account.id, payload)
      if (res.status) setStatus(res.status)
      const warnings = Array.isArray(res.warnings) && res.warnings.length
        ? `（${res.warnings.join('；')}）`
        : ''
      store.toast(
        t('已切换 Codex 客户端登录态到「{name}」{warn}', { name: accountName, warn: warnings }),
        'success',
      )
      onClose()
    } catch (cause) {
      store.toast(
        t('切换 Codex 账号失败：{message}', {
          message: cause instanceof Error ? cause.message : String(cause),
        }),
        'danger',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <BottomSheet
      open={open}
      title={t('切换 Codex 账号 · {name}', { name: accountName })}
      onClose={() => {
        if (!submitting) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={submitting} onClick={onClose}>
            {t('取消')}
          </button>
          <button
            type='button'
            className='fc-btn is-primary'
            style={{ flex: 1 }}
            disabled={loading || submitting || Boolean(unavailable)}
            onClick={() => void handleSubmit()}
          >
            {submitting ? t('切换中…') : t('确认切号')}
          </button>
        </div>
      }
    >
      {unavailable ? (
        <CommonCard>
          <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', lineHeight: 1.5 }}>{unavailable}</div>
        </CommonCard>
      ) : null}

      <CommonCard>
        <div style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--fc-text-secondary)' }}>
          {t('将此账号的官方 OAuth 凭证写入 Codex 客户端（切号前先校验刷新令牌，写入失败自动回滚）。')}
        </div>
        <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-warning)' }}>
          {t('注意：写入的是网关所在机器的 Codex 配置目录；「重启客户端」只对网关所在机器生效。')}
        </div>
        {loading && !status ? (
          <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('正在检测本机 Codex 配置状态…')}</div>
        ) : error ? (
          <div style={{ fontSize: 12, color: 'var(--fc-danger)', lineHeight: 1.5 }}>{error}</div>
        ) : status ? (
          <div className='fc-inner-block' style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
              <span style={{ color: 'var(--fc-text-secondary)' }}>{t('当前客户端登录')}</span>
              <span style={{ fontWeight: 600 }}>
                {status.activeEmail || status.activeAccountId || t('未检测到登录态')}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
              <span style={{ color: 'var(--fc-text-secondary)' }}>{t('凭据存储模式')}</span>
              <TonalChip tone={status.keyringMayOverride ? 'warning' : 'neutral'}>
                {status.credentialsStore || 'auto'}
              </TonalChip>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', wordBreak: 'break-word' }}>
              {t('配置目录：{dir}', { dir: status.codexHome })}
            </div>
            {status.gatewayTakeoverActive ? (
              <div style={{ fontSize: 11.5, color: 'var(--fc-warning)', lineHeight: 1.45 }}>
                {t('检测到当前 config.toml 处于网关接管状态（指向 {provider}）。若要直接使用官方登录态，请打开下方「同时切回官方登录模式」。', {
                  provider: status.activeModelProvider || 'gateway',
                })}
              </div>
            ) : null}
            {status.keyringMayOverride ? (
              <div style={{ fontSize: 11.5, color: 'var(--fc-text-secondary)', lineHeight: 1.45 }}>
                {t('当前配置允许从系统凭据库读取旧账号，建议保留「切换为文件存储」以确保新写入的 auth.json 立即生效。')}
              </div>
            ) : null}
          </div>
        ) : null}
      </CommonCard>

      <CommonCard>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
            {t('目标 Codex 配置目录')}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className='fc-input fc-mono'
              value={codexHome}
              placeholder='~/.codex'
              onChange={event => setCodexHome(event.target.value)}
            />
            <button
              type='button'
              className='fc-btn is-sm is-tonal'
              style={{ flex: 'none' }}
              disabled={loading || submitting}
              onClick={() => void inspect(codexHome)}
            >
              {t('检测')}
            </button>
          </div>
          <span style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.45 }}>
            {t('留空默认使用网关所在机器的 ~/.codex 目录，也可指定其他目录。')}
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
            {t('切换模式')}
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {MODE_OPTIONS.map(option => (
              <button
                key={option.id}
                type='button'
                className={`fc-btn is-sm ${mode === option.id ? 'is-primary' : ''}`}
                style={{ justifyContent: 'flex-start', textAlign: 'left', height: 'auto', padding: '8px 10px', whiteSpace: 'normal' }}
                onClick={() => setMode(option.id)}
              >
                {t(option.label)}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={{ fontSize: 12, color: 'var(--fc-text-secondary)', fontWeight: 600 }}>
            {t('同步推理速度偏好')}
          </span>
          <button
            type='button'
            className='fc-input'
            style={{ textAlign: 'left' }}
            onClick={() => setTierPickerOpen(true)}
          >
            {t(tierLabel(serviceTier))}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span style={{ fontSize: 12, lineHeight: 1.45 }}>
            {t('写入 cli_auth_credentials_store = "file"，避免系统凭据库里的旧号覆盖本次切号')}
          </span>
          <CommonSwitch checked={ensureFileStore} onChange={setEnsureFileStore} />
        </div>
        {status?.gatewayTakeoverActive ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 12, lineHeight: 1.45 }}>
              {t('同时切回官方登录模式（取消网关接管指向，直接用官方客户端订阅额度）')}
            </span>
            <CommonSwitch checked={switchToOfficialAuth} onChange={setSwitchToOfficialAuth} />
          </div>
        ) : null}
      </CommonCard>

      <PickerSheet
        open={tierPickerOpen}
        title={t('同步推理速度偏好')}
        options={TIER_OPTIONS.map(item => ({ value: item.value, label: t(item.label) }))}
        value={serviceTier || '__keep__'}
        onSelect={value => setServiceTier(value === '__keep__' ? '' : value)}
        onClose={() => setTierPickerOpen(false)}
      />
    </BottomSheet>
  )
}

export function CodexResetCreditsSheet({
  open,
  account,
  accountName,
  now,
  onClose,
  onConsumed,
}: {
  open: boolean
  account: Account
  accountName: string
  now: number
  onClose: () => void
  onConsumed?: () => void
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<ResetCreditsReport | null>(null)
  const [confirmTarget, setConfirmTarget] = useState<ResetCreditItem | null>(null)
  const [consuming, setConsuming] = useState(false)

  const loadCredits = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const raw = await fetchCodexResetCredits(account.id)
      setReport(normalizeResetCreditsReport(raw))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('读取重置卡明细失败'))
    } finally {
      setLoading(false)
    }
  }, [account.id])

  useEffect(() => {
    if (!open) return
    setReport(null)
    setError('')
    setConfirmTarget(null)
    setConsuming(false)
    void loadCredits()
  }, [open, loadCredits])

  const recommended = useMemo(() => selectRecommendedCredit(report), [report])
  const soonestInfo = report ? formatResetCreditRemaining(report.soonestExpiresAt, now) : null

  const handleConfirmConsume = async () => {
    if (!confirmTarget || consuming) return
    setConsuming(true)
    try {
      const res = await consumeCodexResetCredit(account.id, confirmTarget.id)
      if (res.ok) {
        store.toast(res.message || t('重置卡已生效，已刷新额度并解除网关冷却'), 'success')
        void store.refresh(true)
        onConsumed?.()
        setConfirmTarget(null)
        void loadCredits()
      } else {
        store.toast(res.message || t('重置卡未消耗'), 'info')
        setConfirmTarget(null)
        void loadCredits()
      }
    } catch (cause) {
      store.toast(
        t('使用重置卡失败：{message}', {
          message: cause instanceof Error ? cause.message : String(cause),
        }),
        'danger',
      )
    } finally {
      setConsuming(false)
    }
  }

  return (
    <BottomSheet
      open={open}
      title={t('Codex 重置卡 · {name}', { name: accountName })}
      onClose={() => {
        if (!consuming) onClose()
      }}
      footer={
        <div style={{ display: 'flex', gap: 10, width: '100%' }}>
          <button type='button' className='fc-btn' style={{ flex: 1 }} disabled={consuming} onClick={onClose}>
            {t('关闭')}
          </button>
          {recommended && !confirmTarget ? (
            <button
              type='button'
              className='fc-btn is-primary'
              style={{ flex: 1 }}
              disabled={loading || consuming}
              onClick={() => setConfirmTarget(recommended)}
            >
              {t('使用最快到期重置卡')}
            </button>
          ) : null}
        </div>
      }
    >
      <CommonCard>
        <div style={{ fontSize: 12, lineHeight: 1.5, color: 'var(--fc-text-secondary)' }}>
          {t('重置卡仅支持手动点击使用，兑换成功后会自动刷新额度并解除网关限额冷却。')}
        </div>
        {loading && !report ? (
          <div style={{ fontSize: 12, color: 'var(--fc-text-tertiary)' }}>{t('正在读取重置卡明细…')}</div>
        ) : error ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, color: 'var(--fc-danger)', lineHeight: 1.5 }}>{error}</div>
            <button type='button' className='fc-btn is-sm' onClick={() => void loadCredits()}>
              {t('重试')}
            </button>
          </div>
        ) : report ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>
                  {t('当前可用：{n} 张', { n: report.availableCount })}
                </span>
                {soonestInfo && !soonestInfo.expired ? (
                  <TonalChip tone={soonestInfo.urgent ? 'warning' : 'neutral'}>
                    {t('最快到期：{text}', { text: soonestInfo.text })}
                  </TonalChip>
                ) : null}
              </div>
              <button
                type='button'
                className='fc-btn is-sm is-tonal'
                disabled={loading || consuming}
                onClick={() => void loadCredits()}
              >
                {loading ? t('刷新中…') : t('刷新')}
              </button>
            </div>
            {report.pendingRedeem ? (
              <div
                className='fc-inner-block'
                style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--fc-warning)' }}
              >
                {t('检测到上次兑换（{id}）尚未收到明确回执，再次提交将自动复用同一幂等请求号，防止重复扣卡。', {
                  id: shortCreditId(report.pendingRedeem.creditId),
                })}
              </div>
            ) : null}
          </>
        ) : null}
      </CommonCard>

      {confirmTarget ? (
        <CommonCard>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--fc-warning)' }}>
            {t('确认消耗这张重置卡？')}
          </div>
          <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.55 }}>
            <div>
              {t('卡片编号：')}
              <span className='fc-mono'>{confirmTarget.id}</span>
            </div>
            <div>
              {t('到期时间：')}
              <span>
                {confirmTarget.expiresAtMs ? formatDateTime(confirmTarget.expiresAtMs) : t('无固定到期时间')}
              </span>
            </div>
            <div style={{ color: 'var(--fc-warning)', marginTop: 4 }}>
              {t('消耗不可撤销；兑换成功后会立即刷新额度并解除网关限额冷却。')}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type='button'
              className='fc-btn is-sm'
              style={{ flex: 1 }}
              disabled={consuming}
              onClick={() => setConfirmTarget(null)}
            >
              {t('取消')}
            </button>
            <button
              type='button'
              className='fc-btn is-sm is-primary'
              style={{ flex: 1 }}
              disabled={consuming}
              onClick={() => void handleConfirmConsume()}
            >
              {consuming ? t('使用中…') : t('确认使用')}
            </button>
          </div>
        </CommonCard>
      ) : null}

      {report && report.credits.length === 0 ? (
        <EmptyBlock icon='gift' title={t('当前账号暂无重置卡记录')} />
      ) : null}

      {report && report.credits.length > 0
        ? report.credits.map(item => {
            const status = resetCreditStatusView(item)
            const remaining = formatResetCreditRemaining(item.expiresAtMs, now)
            const isRecommended = item.id === recommended?.id && item.redeemable
            return (
              <CommonCard key={item.id}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <TonalChip tone={status.tone}>{status.label}</TonalChip>
                      {isRecommended ? <TonalChip tone='primary'>{t('推荐优先')}</TonalChip> : null}
                      <span className='fc-mono' style={{ fontSize: 11.5, wordBreak: 'break-all' }} title={item.id}>
                        {shortCreditId(item.id)}
                      </span>
                    </div>
                    {item.title || item.description ? (
                      <div style={{ fontSize: 12, color: 'var(--fc-text-secondary)', lineHeight: 1.45 }}>
                        {item.title || item.description}
                      </div>
                    ) : null}
                    <div style={{ fontSize: 11.5, color: 'var(--fc-text-tertiary)', lineHeight: 1.55 }}>
                      {item.grantedAtMs ? <span>{t('发放：{time}', { time: formatDateTime(item.grantedAtMs) })}</span> : null}
                      {item.grantedAtMs ? ' · ' : ''}
                      {item.expiresAtMs ? (
                        <span style={{ color: remaining?.urgent && item.redeemable ? 'var(--fc-warning)' : undefined }}>
                          {t('到期：{time}', { time: formatDateTime(item.expiresAtMs) })}
                          {remaining && item.redeemable ? `（${remaining.text}）` : ''}
                        </span>
                      ) : (
                        <span>{t('到期：无固定期限')}</span>
                      )}
                      {item.redeemedAtMs ? (
                        <>
                          {' · '}
                          <span>{t('使用于：{time}', { time: formatDateTime(item.redeemedAtMs) })}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  {item.redeemable ? (
                    <button
                      type='button'
                      className={`fc-btn is-sm ${isRecommended ? 'is-primary' : 'is-tonal'}`}
                      style={{ flex: 'none' }}
                      disabled={consuming}
                      onClick={() => setConfirmTarget(item)}
                    >
                      {t('使用')}
                    </button>
                  ) : null}
                </div>
              </CommonCard>
            )
          })
        : null}
    </BottomSheet>
  )
}
