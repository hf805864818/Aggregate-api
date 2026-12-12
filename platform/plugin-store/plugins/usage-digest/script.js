/* @agent2api-task-plugin
{
  "id": "usage-digest",
  "name": "用量日报",
  "version": "1.0.0",
  "description": "手动登记额度与已用量，按周期算出剩余、日均与「还能撑几天」，定时输出一段可读日报并在临超支时提醒。纯本地计算：不联网、不读账号，也不需要宿主提供用量接口。",
  "icon": "",
  "defaultCron": "0 9 * * *",
  "defaultTimezone": "Asia/Shanghai",
  "defaultTimeout": 20,
  "permissions": {
    "domains": [],
    "notify": true
  },
  "fields": [
    {
      "key": "planName",
      "label": "套餐 / 账号",
      "type": "text",
      "placeholder": "例如：主账号 · 月度额度",
      "required": true,
      "group": "basic"
    },
    {
      "key": "quota",
      "label": "额度总量",
      "type": "number",
      "placeholder": "1000000",
      "description": "一个周期内可用的总量，单位由下面的「单位」决定。",
      "required": true,
      "min": 1,
      "group": "basic"
    },
    {
      "key": "unit",
      "label": "单位",
      "type": "text",
      "placeholder": "次",
      "description": "默认「次」；也可以写 元 / 万 tokens / 张。",
      "defaultValue": "次",
      "group": "basic"
    },
    {
      "key": "used",
      "label": "当前已用",
      "type": "number",
      "placeholder": "250000",
      "description": "点「保存当前用量」时以这一栏为准；之后可以用「记一笔」累加。",
      "min": 0,
      "group": "basic"
    },
    {
      "key": "periodDays",
      "label": "周期天数",
      "type": "number",
      "placeholder": "30",
      "description": "从周期起始日算起，一个周期共几天。",
      "min": 1,
      "max": 366,
      "unit": "天",
      "defaultValue": 30,
      "group": "basic"
    },
    {
      "key": "startOn",
      "label": "周期起始日",
      "type": "text",
      "placeholder": "YYYY-MM-DD，例如 2026-12-01",
      "required": true,
      "group": "basic"
    },
    {
      "key": "delta",
      "label": "本次增量",
      "type": "number",
      "placeholder": "5000",
      "description": "只给「记一笔」用：会加到已用量上，并记一条流水。负数表示冲正。",
      "group": "advanced"
    },
    {
      "key": "warnPercent",
      "label": "预警阈值",
      "type": "number",
      "placeholder": "80",
      "description": "已用占比达到这个百分比就升为「预警」，定时任务会发通知。",
      "min": 1,
      "max": 100,
      "unit": "%",
      "defaultValue": 80,
      "group": "advanced"
    },
    {
      "key": "note",
      "label": "备注",
      "type": "text",
      "placeholder": "负责人 / 续费入口 / 关联服务",
      "group": "advanced"
    },
    {
      "key": "asOf",
      "label": "结算基准日",
      "type": "text",
      "placeholder": "YYYY-MM-DD，留空=今天",
      "description": "留空按今天算；填了按这一天算，用于补算历史或核对某天的结果。",
      "group": "advanced"
    }
  ],
  "actions": [
    { "id": "record", "label": "保存当前用量", "variant": "default", "placement": "footer" },
    { "id": "add", "label": "记一笔", "variant": "outline", "placement": "footer" },
    { "id": "reset", "label": "开启新周期", "variant": "destructive", "placement": "footer", "confirm": "确定把已用量清零、并把今天记为新周期起点吗？流水会一起清掉。" }
  ],
  "statusFields": [
    { "key": "quota", "label": "额度" },
    { "key": "used", "label": "已用" },
    { "key": "left", "label": "剩余" },
    { "key": "daily", "label": "日均" },
    { "key": "days", "label": "还能撑" }
  ]
}
*/

// 用量日报（usage-digest）
//
// ── 为什么是「手动登记」而不是读宿主统计 ──────────────────────
// 沙箱里的 ctx 只有 form / task / storage / notify / crypto / log / http(白名单)，
// 没有任何「读本机用量」的接口。与其写一个读不到数却假装能读的插件，这里做成
// 纯本地账本：用户填一次额度与已用量，插件负责算剩余、日均、还能撑几天，并把
// 每天的结果写回任务卡片 —— 数字来自用户录入，算法完全透明。
//
// 三个按钮：
//   record  以「当前已用」为准覆盖（也用于首次建档）
//   add     在已用量上累加「本次增量」，并记一条流水
//   reset   开启新周期（起始日=今天，已用量清零，流水清空）
// 定时入口 onSchedule 输出日报；已用占比达到阈值就发系统通知。
//
// permissions.domains = []：任何 ctx.http 都会被宿主按白名单拒绝。这个插件不需要网络。

const CYCLE_KEY = 'cycle';
const LEDGER_KEY = 'ledger';
const DAY_MS = 86400000;
const MAX_LEDGER = 20;
const ISO_DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const MAX_MESSAGE = 900;

function text(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

function num(value, fallback) {
  const parsed = Number(value);
  if (!isFinite(parsed)) return fallback;
  return parsed;
}

function pad2(value) {
  return value < 10 ? '0' + value : String(value);
}

/** 严格解析 YYYY-MM-DD；非法日期（如 2026-02-30）返回 null。 */
function parseDay(raw) {
  const value = text(raw);
  if (!ISO_DAY.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const ms = Date.UTC(year, month - 1, day);
  const probe = new Date(ms);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { text: value, ms: ms };
}

function daysBetween(fromMs, toMs) {
  return Math.round((toMs - fromMs) / DAY_MS);
}

/** 「今天」：结算基准日 > 触发时间（ctx.task.triggerTime，RFC3339）> 本机时钟。 */
function todayFrom(ctx) {
  const override = parseDay(ctx.form.asOf);
  if (override) return override;
  const trigger = text(ctx.task ? ctx.task.triggerTime : '');
  const fromTrigger = parseDay(trigger.slice(0, 10));
  if (fromTrigger) return fromTrigger;
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const day = now.getUTCDate();
  return {
    text: year + '-' + pad2(month) + '-' + pad2(day),
    ms: Date.UTC(year, month - 1, day),
  };
}

/** 千分位 + 最多一位小数。 */
function fmtNum(value) {
  const parsed = Number(value);
  if (!isFinite(parsed)) return '—';
  const negative = parsed < 0;
  const abs = Math.abs(parsed);
  const out = Math.abs(abs - Math.round(abs)) < 0.0000001 ? String(Math.round(abs)) : abs.toFixed(1);
  const parts = out.split('.');
  let whole = parts[0];
  let grouped = '';
  while (whole.length > 3) {
    grouped = ',' + whole.slice(whole.length - 3) + grouped;
    whole = whole.slice(0, whole.length - 3);
  }
  grouped = whole + grouped;
  return (negative ? '-' : '') + grouped + (parts.length > 1 ? '.' + parts[1] : '');
}

function clip(value, limit) {
  const body = String(value === null || value === undefined ? '' : value);
  if (body.length <= limit) return body;
  return body.slice(0, limit - 1) + '…';
}

function clampInt(raw, fallback, min, max) {
  const parsed = Math.round(num(raw, fallback));
  if (!isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

/* ─── 账本读写 ─────────────────────────────────────────────── */

function sanitizeCycle(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const start = parseDay(raw.startOn);
  const quota = num(raw.quota, 0);
  if (!start || quota <= 0) return null;
  return {
    planName: text(raw.planName) || '未命名套餐',
    quota: quota,
    unit: text(raw.unit) || '次',
    used: Math.max(0, num(raw.used, 0)),
    periodDays: clampInt(raw.periodDays, 30, 1, 366),
    startOn: start.text,
    warnPercent: clampInt(raw.warnPercent, 80, 1, 100),
    note: text(raw.note),
    updatedAt: text(raw.updatedAt),
  };
}

async function loadCycle(ctx) {
  const raw = await ctx.storage.get(CYCLE_KEY);
  if (raw === null || raw === undefined || raw === '') return null;
  let parsed = raw;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch (error) {
      ctx.log('用量档案不是合法 JSON，已按「还没建档」处理：' + error.message);
      return null;
    }
  }
  return sanitizeCycle(parsed);
}

async function saveCycle(ctx, cycle) {
  await ctx.storage.set(CYCLE_KEY, JSON.stringify(cycle));
  return cycle;
}

async function loadLedger(ctx) {
  const raw = await ctx.storage.get(LEDGER_KEY);
  if (raw === null || raw === undefined || raw === '') return [];
  let parsed = raw;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch (error) {
      return [];
    }
  }
  return Array.isArray(parsed) ? parsed : [];
}

async function pushLedger(ctx, rows) {
  const capped = rows.slice(0, MAX_LEDGER);
  await ctx.storage.set(LEDGER_KEY, JSON.stringify(capped));
  return capped;
}

/** 从表单里读一份完整档案；缺关键项时给一句人话，而不是一句校验码。 */
function cycleFromForm(ctx, today) {
  const planName = text(ctx.form.planName);
  if (planName === '') {
    throw new Error('请先填「套餐 / 账号」，这一行会出现在日报标题里。');
  }
  const quota = num(ctx.form.quota, 0);
  if (!(quota > 0)) {
    throw new Error('「额度总量」要填一个大于 0 的数字，当前填的是：' + (text(ctx.form.quota) || '（空）'));
  }
  const start = parseDay(ctx.form.startOn);
  if (!start) {
    throw new Error('「周期起始日」要写成 YYYY-MM-DD（例如 2026-12-01），当前填的是：' +
      (text(ctx.form.startOn) || '（空）'));
  }
  const used = Math.max(0, num(ctx.form.used, 0));
  return {
    planName: planName,
    quota: quota,
    unit: text(ctx.form.unit) || '次',
    used: used,
    periodDays: clampInt(ctx.form.periodDays, 30, 1, 366),
    startOn: start.text,
    warnPercent: clampInt(ctx.form.warnPercent, 80, 1, 100),
    note: text(ctx.form.note),
    updatedAt: today.text,
  };
}

/* ─── 日报计算 ─────────────────────────────────────────────── */

function digestOf(cycle, today) {
  const start = parseDay(cycle.startOn);
  const quota = Number(cycle.quota);
  const used = Number(cycle.used);
  const period = Math.round(Number(cycle.periodDays));
  const elapsed = Math.max(1, daysBetween(start.ms, today.ms) + 1);
  const cycleLeft = period - elapsed;
  const left = quota - used;
  const percent = quota > 0 ? (used / quota) * 100 : 0;
  const daily = elapsed > 0 ? used / elapsed : 0;
  // 用「剩余 × 已过天数 ÷ 已用量」算还能撑几天：等价于 left / daily，
  // 但少一次除法，整数用例（250000→750000）不会因为浮点误差少算一天。
  const canLast = used > 0 && left > 0 ? Math.floor((left * elapsed) / used) : 0;

  const unit = cycle.unit;
  const lines = [];
  lines.push('用量日报 · ' + today.text + ' · ' + cycle.planName + ' · 周期 ' + period + ' 天');
  lines.push(
    '周期 ' + cycle.startOn + ' 起，已过 ' + elapsed + ' 天，' +
    (cycleLeft > 0 ? '剩 ' + cycleLeft + ' 天' : cycleLeft === 0 ? '今天到期' : '已超出周期 ' + Math.abs(cycleLeft) + ' 天'),
  );
  lines.push(
    '额度 ' + fmtNum(quota) + ' ' + unit + ' · 已用 ' + fmtNum(used) + ' ' + unit +
    '（' + percent.toFixed(1) + '%）· 剩余 ' + fmtNum(left) + ' ' + unit,
  );
  if (left <= 0) {
    lines.push('额度已用尽，超出 ' + fmtNum(Math.abs(left)) + ' ' + unit + '，下个周期记得提额或省着用。');
  } else if (used <= 0) {
    lines.push('还没记录任何用量，按当前速度算不出耗尽时间。');
  } else if (canLast >= cycleLeft) {
    lines.push('日均 ' + fmtNum(daily) + ' ' + unit + ' · 按当前速度还能撑 ' + canLast + ' 天，够用到周期结束。');
  } else {
    lines.push(
      '日均 ' + fmtNum(daily) + ' ' + unit + ' · 按当前速度还能撑 ' + canLast + ' 天，周期还剩 ' +
      cycleLeft + ' 天，会提前用完。',
    );
  }
  if (cycle.note !== '') lines.push('备注：' + cycle.note);

  const level = left <= 0 ? 'error' : percent >= cycle.warnPercent ? 'warning' : 'success';
  return {
    text: lines.join('\n'),
    level: level,
    quota: quota,
    used: used,
    percent: percent,
    left: left,
    daily: daily,
    canLast: canLast,
    cycleLeft: cycleLeft,
  };
}

function statusFor(cycle, digest) {
  const quota = cycle ? cycle.quota : 0;
  const used = cycle ? cycle.used : 0;
  return {
    quota: fmtNum(quota),
    used: fmtNum(used),
    left: digest ? fmtNum(digest.left) : fmtNum(quota - used),
    daily: digest && digest.used > 0 ? fmtNum(digest.daily) : '—',
    days: digest ? (digest.canLast > 0 ? String(digest.canLast) : digest.left <= 0 ? '0' : '—') : '—',
  };
}

/* ─── 按钮动作 ─────────────────────────────────────────────── */

async function recordAction(ctx) {
  const today = todayFrom(ctx);
  const cycle = cycleFromForm(ctx, today);
  await saveCycle(ctx, cycle);
  const digest = digestOf(cycle, today);
  ctx.log('保存用量：' + cycle.planName + ' 已用 ' + fmtNum(cycle.used) + ' / ' + fmtNum(cycle.quota) + ' ' + cycle.unit);
  return {
    level: digest.level,
    message: clip(digest.text, MAX_MESSAGE),
    status: statusFor(cycle, digest),
  };
}

async function addAction(ctx) {
  const today = todayFrom(ctx);
  const delta = num(ctx.form.delta, 0);
  if (delta === 0) {
    throw new Error('「本次增量」不能是 0；要覆盖总量请用「保存当前用量」。');
  }
  let cycle = await loadCycle(ctx);
  if (!cycle) {
    // 还没建档：用表单里填的那份先建起来，增量加在「当前已用」上。
    cycle = cycleFromForm(ctx, today);
  }
  cycle.used = Math.max(0, cycle.used + delta);
  cycle.updatedAt = today.text;
  await saveCycle(ctx, cycle);

  const ledger = await loadLedger(ctx);
  ledger.unshift({
    day: today.text,
    delta: delta,
    used: cycle.used,
    note: text(ctx.form.note),
  });
  await pushLedger(ctx, ledger);

  const digest = digestOf(cycle, today);
  const head = '已记一笔：' + (delta > 0 ? '+' : '') + fmtNum(delta) + ' ' + cycle.unit +
    '（当前已用 ' + fmtNum(cycle.used) + '，剩余 ' + fmtNum(cycle.quota - cycle.used) + ' ' + cycle.unit + '）';
  ctx.log(head);
  return {
    level: digest.level,
    message: clip(head + '\n' + digest.text, MAX_MESSAGE),
    status: statusFor(cycle, digest),
  };
}

async function resetAction(ctx) {
  const today = todayFrom(ctx);
  const previous = await loadCycle(ctx);
  const base = previous || cycleFromForm(ctx, today);
  const cycle = {
    planName: base.planName,
    quota: base.quota,
    unit: base.unit,
    used: 0,
    periodDays: base.periodDays,
    startOn: today.text,
    warnPercent: base.warnPercent,
    note: base.note,
    updatedAt: today.text,
  };
  await saveCycle(ctx, cycle);
  await pushLedger(ctx, []);
  const head = '已开启新周期：' + cycle.planName + ' 从 ' + today.text + ' 起共 ' + cycle.periodDays +
    ' 天，已用量清零（额度 ' + fmtNum(cycle.quota) + ' ' + cycle.unit + '）。';
  ctx.log(head);
  return {
    level: 'success',
    message: head,
    status: statusFor(cycle, null),
  };
}

/* ─── 公开出口 ─────────────────────────────────────────────── */

export async function onAction(action, ctx) {
  if (action === 'record') return await recordAction(ctx);
  if (action === 'add') return await addAction(ctx);
  if (action === 'reset') return await resetAction(ctx);
  throw new Error('未知的按钮动作：' + text(action));
}

export async function onSchedule(ctx) {
  const today = todayFrom(ctx);
  const cycle = await loadCycle(ctx);
  if (!cycle) {
    ctx.log('日报 ' + today.text + '：还没有建立用量档案');
    return {
      level: 'info',
      message: '还没有用量档案。在任务页填「套餐 / 账号」「额度总量」「周期起始日」和「当前已用」，' +
        '点「保存当前用量」就能开始出日报。',
      status: { quota: '—', used: '—', left: '—', daily: '—', days: '—' },
    };
  }

  const digest = digestOf(cycle, today);

  let notified = false;
  let reason = '';
  if (digest.level === 'warning' || digest.level === 'error') {
    const title = digest.level === 'error'
      ? '用量提醒：额度已用尽'
      : '用量提醒：已用 ' + digest.percent.toFixed(1) + '%';
    try {
      const result = await ctx.notify.send(title, digest.text, {
        planName: cycle.planName,
        percent: Math.round(digest.percent * 10) / 10,
        left: digest.left,
      });
      notified = !!(result && result.sent);
      if (!notified && result) reason = text(result.reason);
    } catch (error) {
      // 用户在任务页关掉通知权限时宿主会拒绝：日报照常跑，只把原因记进日志。
      reason = 'send_failed';
      ctx.log('系统通知未发送：' + error.message);
    }
  }

  ctx.log('日报 ' + today.text + '：' + cycle.planName + ' 已用 ' + fmtNum(cycle.used) + ' / ' +
    fmtNum(cycle.quota) + ' ' + cycle.unit + '，已通知=' + notified);

  const tail = (digest.level === 'warning' || digest.level === 'error')
    ? '\n（' + notifyHint(notified, reason) + '）'
    : '';
  return {
    level: digest.level,
    message: clip(digest.text + tail, MAX_MESSAGE),
    status: statusFor(cycle, digest),
  };
}

/** 把通知结果翻译成用户能懂的一句话——「没发出去」必须说出来，不能静默。 */
function notifyHint(notified, reason) {
  if (notified) return '已通过系统通知渠道推送这条日报';
  if (reason === 'no_channel_enabled') return '没有推送：设置 → 通知里没有启用任何渠道（Webhook / Telegram / Bark）';
  if (reason === 'disabled_by_user') return '没有推送：这个插件的通知权限被关掉了（任务页 → 通知权限）';
  if (reason === '') return '没有推送：宿主没有返回原因，检查一下通知渠道';
  return '没有推送：' + reason;
}
