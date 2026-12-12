/* @agent2api-task-plugin
{
  "id": "reminder-ping",
  "name": "定时提醒",
  "version": "1.0.0",
  "category": "scheduled_task",
  "target": "task-script",
  "entry": "script.js",
  "description": "填一件事和时间，到点通过系统通知推送。时间写「2026-12-20 09:00」是一次性，写「09:00」是每天。没有可用通知渠道时会把原因直接显示出来，不静默。",
  "icon": "",
  "defaultCron": "0,5,10,15,20,25,30,35,40,45,50,55 * * * *",
  "defaultTimezone": "Asia/Shanghai",
  "defaultTimeout": 20,
  "permissions": {
    "domains": [],
    "notify": true
  },
  "fields": [
    {
      "key": "title",
      "label": "提醒事项",
      "type": "text",
      "placeholder": "例如：续费域名 / 吃药 / 交周报",
      "required": true,
      "group": "basic"
    },
    {
      "key": "dueAt",
      "label": "提醒时间",
      "type": "text",
      "placeholder": "2026-12-20 09:00（一次性）或 09:00（每天）",
      "description": "带日期=只提醒一次；只写时:分=每天这个点提醒。",
      "required": true,
      "group": "basic"
    },
    {
      "key": "advanceMinutes",
      "label": "提前量",
      "type": "number",
      "placeholder": "0",
      "description": "提前几分钟推。0 表示准点。",
      "min": 0,
      "max": 1440,
      "unit": "分钟",
      "defaultValue": 0,
      "group": "basic"
    },
    {
      "key": "note",
      "label": "备注",
      "type": "textarea",
      "placeholder": "要一起推出去的话（可留空）",
      "group": "advanced"
    },
    {
      "key": "utcOffset",
      "label": "本地时区偏移",
      "type": "number",
      "placeholder": "480",
      "description": "相对 UTC 的分钟数：北京时间 480，UTC 0。定时触发的时刻由宿主按任务时区换算，这里只影响「几点算到点」。",
      "min": -720,
      "max": 840,
      "defaultValue": 480,
      "group": "advanced"
    },
    {
      "key": "asOf",
      "label": "基准时间",
      "type": "text",
      "placeholder": "YYYY-MM-DD HH:MM，留空=现在",
      "description": "留空按当前时间算；填了按这一时刻算，用来核对「到点会不会推」。",
      "group": "advanced"
    }
  ],
  "actions": [
    { "id": "arm", "label": "保存提醒", "variant": "default", "placement": "footer" },
    { "id": "test", "label": "发一条测试通知", "variant": "outline", "placement": "footer" },
    { "id": "clear", "label": "删除提醒", "variant": "destructive", "placement": "footer", "confirm": "确定删掉这个提醒吗？删除后到点不会再推。" }
  ],
  "statusFields": [
    { "key": "item", "label": "事项" },
    { "key": "due", "label": "下次提醒" },
    { "key": "state", "label": "状态" },
    { "key": "last", "label": "上次触发" }
  ]
}
*/

// 定时提醒（reminder-ping）
//
// 到点靠 ctx.notify 推送。宿主在三种情况下会「不发」：
//   1. 用户在任务页关掉了本插件的通知权限 → 返回 { sent: false, reason: "disabled_by_user" }
//   2. 全局通知没开 / 没有任何渠道（Webhook / Telegram / Bark）→ reason: "no_channel_enabled"
//   3. 插件没声明 permissions.notify → 直接抛错
// 这三种都**必须显示给用户**：静默失败会让「到点没响」变成一件查不出来的事。
//
// 时间语义：
//   dueAt 写成 "2026-12-20 09:00" → 一次性；写成 "09:00" → 每天这个点。
//   宿主给的 ctx.task.triggerTime 是 RFC3339（UTC），按「本地时区偏移」换算成本地时刻，
//   再和用户填的墙上时间比较 —— 用户填的是本地时间，这里不猜。
//
// permissions.domains = []：不联网，任何 ctx.http 都会被宿主拒绝。

const REMINDER_KEY = 'reminder';
const DAY_MS = 86400000;
const MINUTE_MS = 60000;
const ISO_DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const CLOCK = /^([0-9]{1,2}):([0-9]{2})$/;
const MOMENT = /^([0-9]{4}-[0-9]{2}-[0-9]{2})[ T]([0-9]{1,2}):([0-9]{2})$/;
const MAX_MESSAGE = 900;
const DAILY_WINDOW_MS = 10 * MINUTE_MS;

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

function clip(value, limit) {
  const body = String(value === null || value === undefined ? '' : value);
  if (body.length <= limit) return body;
  return body.slice(0, limit - 1) + '…';
}

function parseDay(raw) {
  const value = text(raw);
  if (!ISO_DAY.test(value)) return null;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const ms = Date.UTC(year, month - 1, day);
  const probe = new Date(ms);
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return { text: value, ms: ms };
}

/** "9:05" / "09:05" → { h, m }；非法返回 null。 */
function parseClock(raw) {
  const match = CLOCK.exec(text(raw));
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { h: hour, m: minute, text: pad2(hour) + ':' + pad2(minute) };
}

/** "YYYY-MM-DD HH:MM" → 本地墙上时间（用 UTC 毫秒承载，避免再算一遍时区）。 */
function parseMoment(raw) {
  const match = MOMENT.exec(text(raw));
  if (!match) return null;
  const day = parseDay(match[1]);
  if (!day) return null;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  if (hour > 23 || minute > 59) return null;
  return {
    ms: day.ms + hour * 3600000 + minute * MINUTE_MS,
    text: day.text + ' ' + pad2(hour) + ':' + pad2(minute),
  };
}

function fmtLocal(ms) {
  const date = new Date(ms);
  return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate()) +
    ' ' + pad2(date.getUTCHours()) + ':' + pad2(date.getUTCMinutes());
}

function dayTextOf(ms) {
  const date = new Date(ms);
  return date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate());
}

function offsetOf(ctx) {
  const value = Math.round(num(ctx.form.utcOffset, 480));
  if (value < -720) return -720;
  if (value > 840) return 840;
  return value;
}

/** 当前「本地墙上时间」：基准时间 > 触发时间（RFC3339，UTC）> 本机时钟。 */
function localNow(ctx) {
  const override = parseMoment(ctx.form.asOf);
  if (override) return override;
  const overrideDay = parseDay(ctx.form.asOf);
  if (overrideDay) return { ms: overrideDay.ms, text: overrideDay.text + ' 00:00' };
  const offset = offsetOf(ctx) * MINUTE_MS;
  const trigger = text(ctx.task ? ctx.task.triggerTime : '');
  if (trigger !== '') {
    const cleaned = trigger.replace(/\.\d+/, '');
    const parsed = new Date(cleaned);
    const epoch = parsed.getTime();
    if (isFinite(epoch)) {
      const local = epoch + offset;
      return { ms: local, text: fmtLocal(local) };
    }
  }
  const local = Date.now() + offset;
  return { ms: local, text: fmtLocal(local) };
}

function sanitizeReminder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = text(raw.title);
  const dueRaw = text(raw.dueAt);
  if (title === '' || dueRaw === '') return null;
  const clock = parseClock(dueRaw);
  const moment = clock ? null : parseMoment(dueRaw);
  if (!clock && !moment) return null;
  return {
    title: title,
    dueAt: clock ? clock.text : moment.text,
    daily: !!clock,
    advanceMinutes: Math.min(1440, Math.max(0, Math.round(num(raw.advanceMinutes, 0)))),
    note: text(raw.note),
    utcOffset: Math.min(840, Math.max(-720, Math.round(num(raw.utcOffset, 480)))),
    firedKey: text(raw.firedKey),
    firedAt: text(raw.firedAt),
  };
}

async function loadReminder(ctx) {
  const raw = await ctx.storage.get(REMINDER_KEY);
  if (raw === null || raw === undefined || raw === '') return null;
  let parsed = raw;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch (error) {
      ctx.log('提醒存档不是合法 JSON，已按「没有提醒」处理：' + error.message);
      return null;
    }
  }
  return sanitizeReminder(parsed);
}

async function saveReminder(ctx, reminder) {
  await ctx.storage.set(REMINDER_KEY, JSON.stringify(reminder));
  return reminder;
}

/** 算「这次该提醒的时刻」。每天型返回今天 / 明天的那一次。 */
function targetOf(reminder, nowMs) {
  if (!reminder.daily) {
    const moment = parseMoment(reminder.dueAt);
    return { ms: moment.ms, text: moment.text, key: 'once:' + moment.text };
  }
  const clock = parseClock(reminder.dueAt);
  const today = dayTextOf(nowMs);
  const day = parseDay(today);
  let ms = day.ms + clock.h * 3600000 + clock.m * MINUTE_MS;
  if (nowMs > ms + DAILY_WINDOW_MS) ms += DAY_MS;
  return {
    ms: ms,
    text: fmtLocal(ms),
    key: 'daily:' + dayTextOf(ms),
  };
}

function statusOf(reminder, target, state) {
  return {
    item: reminder ? reminder.title : '—',
    due: target ? target.text : '—',
    state: state,
    last: reminder && reminder.firedAt !== '' ? reminder.firedAt : '—',
  };
}

/** 把宿主返回的通知结果翻成人话；「没发出去」必须带原因。 */
function explain(result, error) {
  if (error) {
    if (String(error.message || '').indexOf('未声明系统通知权限') >= 0) {
      return '没有推送：这个插件没有声明通知权限（安装包问题，请重新安装）';
    }
    return '没有推送：' + text(error.message || error);
  }
  if (!result) return '没有推送：宿主没有返回结果';
  if (result.sent) {
    const channels = Array.isArray(result.channels) && result.channels.length > 0
      ? '（' + result.channels.join('、') + '）'
      : result.preview ? '（试跑模式，没有真的外发）' : '';
    return '已推送' + channels;
  }
  const reason = text(result.reason);
  if (reason === 'no_channel_enabled') {
    return '没有推送：系统通知没有任何可用渠道（设置 → 通知 里启用 Webhook / Telegram / Bark 之一）';
  }
  if (reason === 'disabled_by_user') {
    return '没有推送：这个插件的通知权限被关掉了（任务页 → 通知权限）';
  }
  return reason === '' ? '没有推送：宿主没有给出原因' : '没有推送：' + reason;
}

async function send(ctx, title, body, data) {
  try {
    const result = await ctx.notify.send(title, body, data || null);
    return { result: result, error: null };
  } catch (error) {
    return { result: null, error: error };
  }
}

/* ─── 公开出口 ─────────────────────────────────────────────── */

export async function onAction(action, ctx) {
  if (action === 'arm') {
    const title = text(ctx.form.title);
    if (title === '') throw new Error('请先填「提醒事项」，这一行会出现在通知标题里。');
    const dueRaw = text(ctx.form.dueAt);
    if (dueRaw === '') throw new Error('请填「提醒时间」：带日期写 2026-12-20 09:00，每天写 09:00。');
    const clock = parseClock(dueRaw);
    const moment = clock ? null : parseMoment(dueRaw);
    if (!clock && !moment) {
      throw new Error('「提醒时间」看不懂：要么写 2026-12-20 09:00（一次性），要么写 09:00（每天）。当前是：' + dueRaw);
    }
    const reminder = {
      title: title,
      dueAt: clock ? clock.text : moment.text,
      daily: !!clock,
      advanceMinutes: Math.min(1440, Math.max(0, Math.round(num(ctx.form.advanceMinutes, 0)))),
      note: text(ctx.form.note),
      utcOffset: offsetOf(ctx),
      firedKey: '',
      firedAt: '',
    };
    await saveReminder(ctx, reminder);
    const target = targetOf(reminder, localNow(ctx).ms);
    ctx.log('已保存提醒：' + reminder.title + ' @ ' + target.text + (reminder.daily ? '（每天）' : '（一次性）'));
    return {
      level: 'success',
      message: '已设置提醒：' + reminder.title + '\n下次提醒 ' + target.text +
        (reminder.daily ? '（每天这个点）' : '（只提醒一次）') +
        (reminder.advanceMinutes > 0 ? '，提前 ' + reminder.advanceMinutes + ' 分钟' : ''),
      status: statusOf(reminder, target, '已设置'),
    };
  }

  if (action === 'test') {
    const title = text(ctx.form.title) || '提醒插件测试';
    const sent = await send(ctx, '测试通知 · ' + title, '这是一条测试通知：看到它就说明通知链路通了。', { test: true });
    const verdict = explain(sent.result, sent.error);
    const ok = !!(sent.result && sent.result.sent);
    ctx.log('测试通知：' + verdict);
    return {
      level: ok ? 'success' : 'warning',
      message: verdict,
      status: statusOf(await loadReminder(ctx), null, ok ? '通知可用' : '通知不可用'),
    };
  }

  if (action === 'clear') {
    await ctx.storage.delete(REMINDER_KEY);
    ctx.log('已删除提醒');
    return {
      level: 'success',
      message: '已删除这个提醒，到点不会再推送。',
      status: { item: '—', due: '—', state: '无提醒', last: '—' },
    };
  }

  throw new Error('未知的按钮动作：' + text(action));
}

export async function onSchedule(ctx) {
  const reminder = await loadReminder(ctx);
  if (!reminder) {
    return {
      level: 'info',
      message: '还没有设置提醒。在任务页填「提醒事项」与「提醒时间」，点「保存提醒」即可；' +
        '时间写 09:00 是每天，写 2026-12-20 09:00 是一次性。',
      status: { item: '—', due: '—', state: '无提醒', last: '—' },
    };
  }

  const now = localNow(ctx);
  const target = targetOf(reminder, now.ms);
  const advanceMs = reminder.advanceMinutes * MINUTE_MS;
  const fireAt = target.ms - advanceMs;

  const fired = reminder.firedKey === target.key;
  const due = now.ms >= fireAt && (reminder.daily ? now.ms <= target.ms + DAILY_WINDOW_MS : true);

  if (!due) {
    const state = now.ms < fireAt ? '等待到点' : '已推送过';
    ctx.log('提醒「' + reminder.title + '」还没到点：下次 ' + target.text + '（现在 ' + now.text + '）');
    return {
      level: 'info',
      message: '还没到点：' + reminder.title + '\n下次提醒 ' + target.text +
        (reminder.advanceMinutes > 0 ? '（提前 ' + reminder.advanceMinutes + ' 分钟，即 ' + fmtLocal(fireAt) + '）' : '') +
        '\n现在 ' + now.text,
      status: statusOf(reminder, target, state),
    };
  }

  if (fired) {
    ctx.log('提醒「' + reminder.title + '」这一次已经推送过：' + reminder.firedAt);
    return {
      level: 'info',
      message: '这次已经推送过了：' + reminder.title + '（' + reminder.firedAt + '）',
      status: statusOf(reminder, target, '已推送'),
    };
  }

  const body = reminder.note !== '' ? reminder.note : '到点了：' + reminder.title;
  const sent = await send(ctx, '⏰ ' + reminder.title, body, {
    dueAt: reminder.dueAt,
    target: target.text,
  });
  const verdict = explain(sent.result, sent.error);
  const ok = !!(sent.result && sent.result.sent);

  reminder.firedKey = target.key;
  reminder.firedAt = fmtLocal(now.ms);
  await saveReminder(ctx, reminder);
  ctx.log('提醒「' + reminder.title + '」到点：' + verdict);

  if (ok) {
    return {
      level: 'success',
      message: '到点了：' + reminder.title + '\n' + verdict,
      status: statusOf(reminder, target, '已推送'),
    };
  }
  // 没发出去也要把「为什么」摆到界面上：这是本插件最重要的一条行为。
  return {
    level: 'warning',
    message: '到点了：' + reminder.title + '\n' + verdict +
      '\n（提醒时间已经记下；把通知渠道配好后，可以点「发一条测试通知」验证一次）',
    status: statusOf(reminder, target, '推送失败'),
  };
}
