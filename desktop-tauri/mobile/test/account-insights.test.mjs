// 账号详情用量窗口 / 积分明细 / Codex 切号与重置卡 / ZCode 入口（G-16）纯逻辑单测。
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  buildCodexSwitchPayload,
  buildConsumeResetCreditPayload,
  checkinPlanEntryOf,
  codexResetCreditsBadgeOf,
  codexSwitchUnavailableReason,
  compactDurationText,
  creditRowsOf,
  earliestExpiryOf,
  effectiveWindowResetAt,
  exactResetLabel,
  foldTitleText,
  formatResetCountdown,
  formatResetCreditRemaining,
  grantTimelineOf,
  groupCreditRowsByDate,
  groupWindowsOf,
  isExhaustedRow,
  isFullRow,
  normalizeResetCreditsReport,
  pickTopResetSummary,
  resetCreditStatusView,
  selectRecommendedCredit,
  shortCreditId,
  splitUsageRows,
  supportsZcodePlanDetails,
  usageModelQuotas,
  usageWindowsOf,
} = await import('../src/core/account-insights.ts')

const NOW = new Date(2026, 11, 16, 12, 0, 0).getTime()
const MIN = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000

test('用量窗口读取：解析、排序、低额度告警、仅百分比文本', () => {
  const rows = usageWindowsOf({
    windows: [
      { key: 'w', label: '每周', window: 'weekly', group: 'Claude', remainingPercent: 40, resetsAt: NOW + 2 * HOUR },
      { key: 'd', label: '每日', window: 'daily', group: 'Claude', remainingPercent: 15, resetsAt: NOW + 30 * MIN },
      { key: 'a', label: '临时积分', window: '临时积分', group: 'Claude', aside: true, remainingPercent: 100 },
      { window: '', label: '', group: '' },
    ],
  })
  assert.equal(rows.length, 3)
  // 同组内按窗口顺序：daily 在 weekly 前，aside 排在后面
  assert.deepEqual(rows.map(row => row.windowCode), ['daily', 'weekly', '临时积分'])
  assert.equal(rows[0].tone, 'warn')
  assert.equal(rows[0].percentText, '15%')
  assert.equal(rows[1].tone, 'ok')
  assert.equal(rows[2].aside, true)
  assert.equal(usageWindowsOf(null).length, 0)

  const groups = groupWindowsOf(rows)
  assert.equal(groups.length, 1)
  assert.equal(groups[0].name, 'Claude')

  const models = usageModelQuotas({
    modelQuotas: [{ id: 'claude-opus', name: 'Opus', group: 'Claude', window: 'weekly', remainingPercent: 10, resetsAt: NOW + HOUR }],
  })
  assert.equal(models.length, 1)
  assert.equal(models[0].window, '每周')
  assert.equal(models[0].tone, 'warn')
  assert.equal(models[0].percentText, '10%')
})

test('重置倒计时与预计恢复时刻', () => {
  assert.equal(compactDurationText(45 * MIN), '45分')
  assert.equal(compactDurationText(2 * HOUR), '2小时')
  assert.equal(compactDurationText(2 * HOUR + 30 * MIN), '2时30分')
  assert.equal(compactDurationText(DAY + 5 * HOUR), '1天5时')
  assert.equal(compactDurationText(3 * DAY), '3天')
  assert.equal(formatResetCountdown(NOW - 1, NOW).overdue, true)
  assert.equal(formatResetCountdown(NOW - 1, NOW).inline, '应已恢复')
  assert.equal(formatResetCountdown(NOW + 30_000, NOW).imminent, true)
  assert.equal(formatResetCountdown(NOW + 30_000, NOW).verbose, '不到 1 分钟后恢复')
  const countdown = formatResetCountdown(NOW + 3 * HOUR, NOW)
  assert.equal(countdown.inline, '3小时')
  assert.equal(countdown.short, '3小时后')
  assert.equal(countdown.verbose, '3小时后恢复')
  assert.match(exactResetLabel(NOW + 3 * HOUR, NOW), /^12-16 15:00$/)
})

test('最快恢复摘要：长窗口耗尽时不被短窗口先重置误导', () => {
  const rows = usageWindowsOf({
    windows: [
      { key: 'w', window: 'weekly', group: 'G', remainingPercent: 0, resetsAt: NOW + 5 * DAY },
      { key: 'd', window: 'daily', group: 'G', remainingPercent: 10, resetsAt: NOW + 2 * HOUR },
    ],
  })
  const weekly = rows.find(row => row.windowCode === 'weekly')
  const daily = rows.find(row => row.windowCode === 'daily')
  assert.equal(isExhaustedRow(weekly), true)
  assert.equal(isExhaustedRow(daily), false)
  const top = pickTopResetSummary(rows, [], NOW)
  assert.ok(top)
  assert.equal(top.resetsAt, NOW + 5 * DAY)
  assert.equal(top.multiple, false)

  const healthy = usageWindowsOf({
    windows: [
      { key: 'a', window: '5h', group: 'G', remainingPercent: 10, resetsAt: NOW + HOUR },
      { key: 'b', window: 'daily', group: 'G', remainingPercent: 15, resetsAt: NOW + 3 * HOUR },
    ],
  })
  const soonest = pickTopResetSummary(healthy, [], NOW)
  assert.ok(soonest)
  assert.equal(soonest.resetsAt, NOW + HOUR)
  assert.equal(soonest.multiple, true)

  const full = usageWindowsOf({
    windows: [
      { key: 'a', window: '5h', group: 'G', remainingPercent: 100, resetsAt: NOW + HOUR },
      { key: 'b', window: 'weekly', group: 'G', remainingPercent: 100, resetsAt: NOW + DAY },
    ],
  })
  assert.equal(isFullRow(full[0]), true)
  assert.equal(pickTopResetSummary(full, [], NOW), null)
  assert.equal(effectiveWindowResetAt(full[0]), null)

  const modelLimited = usageWindowsOf({
    windows: [
      { key: 'a', window: '5h', group: 'G', remainingPercent: 30, constrainedByModel: true, modelResetsAt: NOW + 2 * HOUR },
    ],
  })
  assert.equal(effectiveWindowResetAt(modelLimited[0]), NOW + 2 * HOUR)
  assert.equal(pickTopResetSummary(modelLimited, [], NOW), null)
})

test('窗口折叠：同名附加读数折叠、主读数封顶 4 条、分组不封顶', () => {
  const base = { group: '', window: 'weekly', label: '每周', remainingPercent: 80 }
  const rows = []
  for (let i = 0; i < 5; i++) rows.push({ ...base, key: `w${i}`, window: 'weekly' })
  rows.push({ ...base, key: 's1', window: '临时积分', label: '临时积分', aside: true, expiresAt: NOW + DAY, expiresAmount: 10 })
  rows.push({ ...base, key: 's2', window: '临时积分', label: '临时积分', aside: true, expiresAt: NOW + 3 * DAY, expiresAmount: 20 })
  rows.push({ ...base, key: 's3', window: '永久积分', label: '永久积分', aside: true })
  const parsed = usageWindowsOf({ windows: rows })
  const split = splitUsageRows(parsed)
  assert.equal(split.primary.length, 5)
  assert.equal(split.hiddenPrimary.length, 1)
  assert.equal(split.folds.length, 1)
  assert.equal(split.folds[0].name, '临时积分')
  assert.equal(split.folds[0].rows.length, 2)
  assert.equal(split.inlineSupplement.length, 1)
  assert.equal(split.inlineSupplement[0].window, '永久积分')
  assert.equal(split.hiddenIds.size, 3)
  assert.equal(foldTitleText(split.folds[0]), '临时积分 · 2 笔')

  const early = earliestExpiryOf(split.folds[0], split, NOW)
  assert.ok(early)
  assert.equal(early.at, NOW + DAY)
  assert.equal(early.amount, 10)
  assert.equal(early.soon, true)

  const grouped = usageWindowsOf({
    windows: [
      { key: 'g1', group: 'Claude', window: 'weekly', remainingPercent: 80 },
      { key: 'g2', group: 'Claude', window: '5h', remainingPercent: 80 },
    ],
  })
  const groupedSplit = splitUsageRows(grouped)
  assert.equal(groupedSplit.grouped, true)
  assert.equal(groupedSplit.hiddenPrimary.length, 0)
})

test('到期时间轴：同到期日合并并判定是否按时间排序', () => {
  const rows = [
    { id: 'a', view: '303 智点 · 12-08 到期' },
    { id: 'b', view: '200 智点 · 12-08 到期' },
    { id: 'c', view: '100 智点 · 12-20 到期' },
  ].map((row, index) => ({
    id: row.id, group: '', label: '', window: '', windowCode: '', view: row.view,
    percent: null, remaining: null, percentText: '', tone: 'ok', unlimited: false,
    resetsAt: null, expiresAt: null, expiresAmount: null, aside: true, constrainedByModel: false,
    modelResetsAt: null, index,
  }))
  const timeline = grantTimelineOf(rows)
  assert.ok(timeline)
  assert.equal(timeline.groups.length, 2)
  assert.deepEqual(timeline.groups[0].values, ['303', '200'])
  assert.equal(timeline.groups[0].unit, '智点')
  assert.equal(timeline.ordered, true)
  assert.equal(grantTimelineOf([{ ...rows[0], view: '自定义文本' }]), null)
})

test('积分明细：积分包 / 流水 / 快照 / 已用完 / 按日期归档', () => {
  const entry = {
    unit: '积分',
    credits: [
      {
        name: '【套餐】月度积分包', unit: '积分', total: 100, remain: 80, grantAt: NOW - 2 * HOUR,
        expireAt: NOW + 5 * DAY, grantReason: '活动赠送',
      },
      { name: '【扣减】调用消耗', record: true, amount: -5, unit: '积分', at: NOW - HOUR, remark: '请求扣费' },
      { name: '过期清零', record: true, amount: -2, unit: '积分', at: NOW - 2 * DAY, expireAt: NOW - 2 * DAY },
      {
        name: '旧积分包', unit: '积分', total: 50, remain: 0, expireAt: NOW - DAY,
      },
      { name: '今日已用', snapshot: true, daily: true, used: 3, unit: '次' },
    ],
  }
  const rows = creditRowsOf(entry, NOW)
  assert.equal(rows.length, 5)
  const pack = rows[0]
  assert.equal(pack.kind, 'pack')
  assert.equal(pack.category, '套餐')
  assert.equal(pack.displayTitle, '月度积分包')
  assert.equal(pack.view, '剩 80 / 100 积分')
  assert.equal(Math.round(pack.percent), 80)
  assert.equal(pack.tone, 'ok')
  assert.equal(pack.spent, false)
  assert.ok(pack.expiry)
  assert.equal(pack.expiry.expireAt, NOW + 5 * DAY)
  assert.equal(pack.shortExpire, '12-21 到期')

  const record = rows[1]
  assert.equal(record.kind, 'record')
  assert.equal(record.amount, -5)
  assert.equal(record.view, '-5 积分')
  assert.equal(record.tone, 'muted')
  assert.equal(record.dateGroupKey !== 'undated', true)

  const expiredRecord = rows[2]
  assert.equal(expiredRecord.expired, true)
  assert.equal(expiredRecord.dateGroupKey, '2026-12-14')

  const spent = rows[3]
  assert.equal(spent.spent, true)
  assert.equal(spent.expired, true)

  const snapshot = rows[4]
  assert.equal(snapshot.kind, 'snapshot')
  assert.equal(snapshot.snapshot, true)
  assert.equal(snapshot.window, '每日重置')

  const grouped = groupCreditRowsByDate(rows.filter(row => !row.spent))
  assert.equal(grouped[grouped.length - 1].key, 'undated')
  assert.ok(grouped[0].key > grouped[grouped.length - 2].key)
  assert.equal(grouped[0].summaryText, '2 份')
  assert.equal(creditRowsOf(null).length, 0)
})

test('Codex 切号：可用性判断与请求体构造', () => {
  assert.equal(codexSwitchUnavailableReason({ provider: 'workbuddy' }), '仅 Codex 订阅账号支持切号')
  assert.equal(codexSwitchUnavailableReason({ provider: 'codex-subscription', needsRelogin: true, hasCredentials: true }), '该账号需要重新登录，无法切号')
  assert.equal(codexSwitchUnavailableReason({ provider: 'codex-subscription', hasCredentials: false }), '该账号凭证不完整，无法切号')
  assert.equal(codexSwitchUnavailableReason({ provider: 'codex-subscription', hasCredentials: true, available: true }), '')
  assert.deepEqual(buildCodexSwitchPayload({}), {
    mode: 'switch_only',
    ensureFileStore: true,
    switchToOfficialAuth: false,
  })
  assert.deepEqual(
    buildCodexSwitchPayload({
      mode: 'switch_and_restart',
      codexHome: '  ~/.codex-test  ',
      serviceTier: 'priority',
      ensureFileStore: false,
      switchToOfficialAuth: true,
    }),
    {
      mode: 'switch_and_restart',
      codexHome: '~/.codex-test',
      serviceTier: 'priority',
      ensureFileStore: false,
      switchToOfficialAuth: true,
    },
  )
  const unknownTier = buildCodexSwitchPayload({ serviceTier: 'warp' })
  assert.equal('serviceTier' in unknownTier, false)
})

test('Codex 重置卡：报告归一化、推荐选择、到期文案与状态', () => {
  const report = normalizeResetCreditsReport({
    accountId: 'a1',
    availableCount: 2,
    soonestExpiresAt: NOW + 30 * MIN,
    recommendedCreditId: 'c1',
    credits: [
      { id: 'c2', status: 'available', redeemable: true, expiresAtMs: NOW + 3 * DAY },
      { id: 'c1', status: 'available', redeemable: true, expiresAtMs: NOW + 30 * MIN, title: '重置卡' },
      { id: 'c3', status: 'redeemed', redeemable: false, redeemedAtMs: NOW - HOUR },
      { id: 'c4', status: 'expired', expired: true, redeemable: false },
      { id: '', status: 'available', redeemable: true },
      null,
    ],
    pendingRedeem: { redeemRequestId: 'r1', creditId: 'c1', createdAt: 123, expiresAtMs: NOW + 30 * MIN },
    fetchedAt: 999,
  })
  assert.equal(report.credits.length, 4)
  assert.equal(report.totalCount, 4)
  assert.equal(report.pendingRedeem.redeemRequestId, 'r1')
  assert.equal(report.fetchedAt, 999)
  const rec = selectRecommendedCredit(report)
  assert.equal(rec.id, 'c1')
  assert.equal(selectRecommendedCredit({ ...report, recommendedCreditId: 'missing' }).id, 'c2')
  assert.equal(selectRecommendedCredit({ ...report, credits: report.credits.filter(c => !c.redeemable) }), null)

  const soon = formatResetCreditRemaining(NOW + 30 * MIN, NOW)
  assert.equal(soon.text, '30 分钟后过期')
  assert.equal(soon.urgent, true)
  assert.equal(formatResetCreditRemaining(NOW + 5 * HOUR, NOW).text, '5 小时后过期')
  const days = formatResetCreditRemaining(NOW + 2 * DAY, NOW)
  assert.equal(days.text, '2 天后过期')
  assert.equal(days.urgent, true)
  assert.equal(formatResetCreditRemaining(NOW + 10 * DAY, NOW).urgent, false)
  assert.equal(formatResetCreditRemaining(NOW - 1, NOW).expired, true)
  assert.equal(formatResetCreditRemaining(null, NOW), null)

  assert.equal(resetCreditStatusView(report.credits[1]).key, 'available')
  assert.equal(resetCreditStatusView(report.credits[2]).key, 'used')
  assert.equal(resetCreditStatusView(report.credits[3]).key, 'expired')
  assert.equal(resetCreditStatusView({ id: 'x', status: 'pending', expired: false, redeemable: false }).key, 'other')
  assert.equal(shortCreditId('short-id'), 'short-id')
  assert.equal(shortCreditId('123456789012345678901234567890'), '123456789012…567890')
  assert.deepEqual(buildConsumeResetCreditPayload('c1'), { creditId: 'c1', confirm: true })
  assert.deepEqual(codexResetCreditsBadgeOf({ resetCreditsAvailable: 2, resetCreditsSoonestExpiresAt: NOW }), {
    count: 2,
    soonestExpiresAt: NOW,
  })
  assert.deepEqual(codexResetCreditsBadgeOf(null), { count: 0, soonestExpiresAt: null })
})

test('ZCode 套餐明细入口判断与 PlanEntry 构造', () => {
  assert.equal(supportsZcodePlanDetails({ provider: 'zcode' }), true)
  assert.equal(supportsZcodePlanDetails({ provider: 'ZCode-Intl' }), true)
  assert.equal(supportsZcodePlanDetails({ provider: 'other', canClaim: true }), true)
  assert.equal(supportsZcodePlanDetails({ provider: 'workbuddy', canClaim: false }), false)
  assert.equal(supportsZcodePlanDetails(null), false)
  const entry = checkinPlanEntryOf(
    { id: 'acc1', provider: 'zcode', claimPlans: { p1: 1700000000, bad: 'x' } },
    'ZCode 账号',
  )
  assert.deepEqual(entry, {
    id: 'acc1',
    name: 'ZCode 账号',
    provider: 'zcode',
    claimAt: null,
    claimPlans: { p1: 1700000000 },
  })
  assert.equal(checkinPlanEntryOf({ id: 'acc2', provider: 'zcode' }, 'n').claimPlans, null)
})
