/* @agent2api-task-plugin
{
  "id": "key-expiry-watch",
  "name": "凭据到期巡检",
  "version": "1.0.0",
  "description": "登记 API Key / 令牌的到期日，按计划巡检并在临近到期时提醒。纯本地计算：不联网、不需要任何上游账号。",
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
      "key": "itemName",
      "label": "凭据名称",
      "type": "text",
      "placeholder": "例如：OpenAI 主账号",
      "required": true,
      "group": "basic"
    },
    {
      "key": "expiresOn",
      "label": "到期日",
      "type": "text",
      "placeholder": "YYYY-MM-DD，例如 2026-12-31",
      "description": "登记时必填；巡检时只读不写。",
      "required": true,
      "group": "basic"
    },
    {
      "key": "warnDays",
      "label": "提前提醒天数",
      "type": "number",
      "placeholder": "7",
      "description": "剩余天数小于等于这个值时提醒；默认 7 天。",
      "min": 0,
      "max": 365,
      "unit": "天",
      "defaultValue": 7,
      "group": "basic"
    },
    {
      "key": "secretValue",
      "label": "密钥值",
      "type": "password",
      "placeholder": "可选，只取末 4 位做展示",
      "description": "不会落库：插件只保存末 4 位用于对账，明文不写入任务存储。",
      "secret": true,
      "group": "advanced"
    },
    {
      "key": "note",
      "label": "备注",
      "type": "text",
      "placeholder": "负责人 / 续期入口 / 关联服务",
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
    { "id": "remember", "label": "登记 / 更新", "variant": "default", "placement": "footer" },
    { "id": "forget", "label": "删除登记", "variant": "outline", "placement": "footer" }
  ],
  "statusFields": [
    { "key": "count", "label": "登记条数" },
    { "key": "nearest", "label": "最近到期" },
    { "key": "left", "label": "剩余天数" }
  ]
}
*/

// 凭据到期巡检（key-expiry-watch）
//
// 真正干活的三个出口：
//   onAction('remember') 把一条凭据登记进任务存储（同名覆盖）
//   onAction('forget')   按名称删掉一条
//   onSchedule           汇总全部登记、算出剩余天数、临期就发系统通知并给出可读表格
//
// 沙箱约定（见 core/task_plugins/sandbox.rs 的 JS_BOOTSTRAP）：
//   ctx.form / ctx.task / ctx.storage / ctx.notify / ctx.crypto / ctx.log
//   返回对象只认 message / level / output / status / patchForm / qrText / imageDataUrl。
// 本插件声明 permissions.domains = []，所以 ctx.http 一律会因为「未声明白名单」而失败 ——
// 这是刻意的：巡检完全离线，跑不出结果时应该报日期写错，而不是悄悄联网。

const ENTRIES_KEY = 'entries';
const LAST_CHECK_KEY = 'lastCheck';
const DAY_MS = 86400000;
const MAX_ENTRIES = 100;
const ISO_DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const MAX_MESSAGE = 900;

function text(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

/** 严格解析 YYYY-MM-DD，返回 { text, ms }；非法日期（如 2026-02-30）返回 null。 */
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

function pad2(value) {
  return value < 10 ? '0' + value : String(value);
}

function daysBetween(fromMs, toMs) {
  return Math.round((toMs - fromMs) / DAY_MS);
}

/** 剩余天数的口语写法。 */
function daysLabel(days) {
  if (days === 0) return '今天到期';
  if (days < 0) return '已过期 ' + Math.abs(days) + ' 天';
  return '剩 ' + days + ' 天';
}

/** 状态：已过期 / 即将到期 / 正常。 */
function stateOf(days, warnDays) {
  if (days < 0) return '已过期';
  if (days <= warnDays) return '即将到期';
  return '正常';
}

function clampWarnDays(raw) {
  const parsed = Number(raw);
  if (!isFinite(parsed)) return 7;
  const rounded = Math.round(parsed);
  if (rounded < 0) return 0;
  if (rounded > 365) return 365;
  return rounded;
}

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = text(raw.name);
  const expires = parseDay(raw.expiresOn);
  if (!name || !expires) return null;
  return {
    name: name,
    expiresOn: expires.text,
    warnDays: clampWarnDays(raw.warnDays),
    note: text(raw.note),
    last4: text(raw.last4),
    fingerprint: text(raw.fingerprint),
  };
}

async function loadEntries(ctx) {
  const raw = await ctx.storage.get(ENTRIES_KEY);
  if (raw === null || raw === undefined || raw === '') return [];
  let parsed = raw;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch (error) {
      ctx.log('存储里的登记表不是合法 JSON，已按空表处理：' + error.message);
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  for (const item of parsed) {
    const entry = sanitizeEntry(item);
    if (entry) out.push(entry);
  }
  return out;
}

async function saveEntries(ctx, entries) {
  const ordered = entries.slice().sort(function (a, b) {
    return a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : 0;
  });
  await ctx.storage.set(ENTRIES_KEY, JSON.stringify(ordered));
  return ordered;
}

/** 每条登记一个稳定指纹：名称 + 到期日 → sha256 前 8 位。改名/改期即换指纹。 */
function fingerprintOf(ctx, name, expiresOn) {
  const digest = ctx.crypto.sha256(name + '|' + expiresOn);
  return String(digest).slice(0, 8);
}

function rowsOf(entries, today) {
  const rows = [];
  for (const entry of entries) {
    const expires = parseDay(entry.expiresOn);
    if (!expires) continue;
    const days = daysBetween(today.ms, expires.ms);
    rows.push({
      name: entry.name,
      expiresOn: entry.expiresOn,
      warnDays: entry.warnDays,
      note: entry.note,
      last4: entry.last4,
      fingerprint: entry.fingerprint,
      days: days,
      state: stateOf(days, entry.warnDays),
    });
  }
  rows.sort(function (a, b) {
    return a.days === b.days ? (a.name < b.name ? -1 : 1) : a.days - b.days;
  });
  return rows;
}

function rowLine(row) {
  const parts = [row.name, '到期 ' + row.expiresOn, daysLabel(row.days), row.state];
  if (row.last4) parts.push('末四位 ' + row.last4);
  if (row.note) parts.push(row.note);
  return '· ' + parts.join(' · ');
}

function statusOf(rows, total) {
  const nearest = rows.length > 0 ? rows[0] : null;
  return {
    count: String(total),
    nearest: nearest ? nearest.name + ' ' + nearest.expiresOn : '暂无登记',
    left: nearest ? String(nearest.days) : '—',
  };
}

function clip(body) {
  if (body.length <= MAX_MESSAGE) return body;
  return body.slice(0, MAX_MESSAGE - 1) + '…';
}

/* ─── onAction：登记 / 删除 ─────────────────────────────────── */

async function rememberAction(ctx) {
  const name = text(ctx.form.itemName);
  if (!name) {
    throw new Error('请先填写「凭据名称」，再点「登记 / 更新」');
  }
  const expires = parseDay(ctx.form.expiresOn);
  if (!expires) {
    throw new Error('「到期日」要写成 YYYY-MM-DD（例如 2026-12-31），当前填的是：' + (text(ctx.form.expiresOn) || '（空）'));
  }
  const secret = text(ctx.form.secretValue);
  const entry = {
    name: name,
    expiresOn: expires.text,
    warnDays: clampWarnDays(ctx.form.warnDays),
    note: text(ctx.form.note),
    last4: secret.length >= 4 ? secret.slice(-4) : secret.length > 0 ? secret : '',
    fingerprint: fingerprintOf(ctx, name, expires.text),
  };

  const entries = await loadEntries(ctx);
  const next = [];
  let replaced = false;
  for (const item of entries) {
    if (item.name === name) {
      next.push(entry);
      replaced = true;
    } else {
      next.push(item);
    }
  }
  if (!replaced) {
    if (next.length >= MAX_ENTRIES) {
      throw new Error('单个任务最多登记 ' + MAX_ENTRIES + ' 条凭据，请先删掉不再跟踪的条目');
    }
    next.push(entry);
  }
  const saved = await saveEntries(ctx, next);
  const rows = rowsOf(saved, todayFrom(ctx));
  const self = rows.filter(function (row) { return row.name === name; })[0] || null;
  ctx.log('登记：' + name + ' → ' + expires.text + (replaced ? '（覆盖）' : '（新增）'));

  return {
    level: self && self.days < 0 ? 'warning' : 'success',
    message: (replaced ? '已更新「' : '已登记「') + name + '」，到期 ' + expires.text +
      (self ? '（' + daysLabel(self.days) + '）' : ''),
    status: statusOf(rows, saved.length),
    // 清掉输入框，方便接着登记下一条；备注与基准日故意留着（连续录入时多半要复用）。
    patchForm: { itemName: '', expiresOn: '', secretValue: '' },
  };
}

async function forgetAction(ctx) {
  const name = text(ctx.form.itemName);
  if (!name) {
    throw new Error('请先在「凭据名称」里写上要删除的名称');
  }
  const entries = await loadEntries(ctx);
  const next = entries.filter(function (item) { return item.name !== name; });
  if (next.length === entries.length) {
    const rows = rowsOf(entries, todayFrom(ctx));
    return {
      level: 'warning',
      message: '没有找到叫「' + name + '」的登记，什么都没删。',
      status: statusOf(rows, entries.length),
    };
  }
  const saved = await saveEntries(ctx, next);
  const rows = rowsOf(saved, todayFrom(ctx));
  ctx.log('删除登记：' + name);
  return {
    level: 'success',
    message: '已删除「' + name + '」，还剩 ' + saved.length + ' 条登记。',
    status: statusOf(rows, saved.length),
    patchForm: { itemName: '' },
  };
}

/* ─── 公开出口 ──────────────────────────────────────────────── */

export async function onAction(action, ctx) {
  if (action === 'remember') return await rememberAction(ctx);
  if (action === 'forget') return await forgetAction(ctx);
  throw new Error('未知的按钮动作：' + text(action));
}

export async function onSchedule(ctx) {
  const today = todayFrom(ctx);
  const entries = await loadEntries(ctx);

  if (entries.length === 0) {
    ctx.log('巡检 ' + today.text + '：没有登记任何凭据');
    return {
      level: 'info',
      message: '还没有登记任何凭据。在任务页填「凭据名称」「到期日」，点「登记 / 更新」即可开始巡检。',
      status: { count: '0', nearest: '暂无登记', left: '—' },
    };
  }

  const rows = rowsOf(entries, today);
  const due = rows.filter(function (row) { return row.days <= row.warnDays; });
  const expired = due.filter(function (row) { return row.days < 0; });

  const head = '凭据到期巡检 · 基准日 ' + today.text + ' · 共 ' + rows.length + ' 条 · 需关注 ' + due.length + ' 条';
  const body = [head].concat(rows.map(rowLine)).join('\n');

  let notified = false;
  if (due.length > 0) {
    const title = expired.length > 0
      ? '凭据到期提醒：' + expired.length + ' 条已过期'
      : '凭据到期提醒：' + due.length + ' 条临期';
    const notifyBody = due.slice(0, 8).map(rowLine).join('\n');
    try {
      const result = await ctx.notify.send(title, notifyBody, {
        total: rows.length,
        due: due.length,
        expired: expired.length,
        fingerprint: due.length > 0 ? due[0].fingerprint : '',
      });
      notified = !!(result && result.sent);
    } catch (error) {
      // 用户在任务页关掉「允许发送系统通知」时宿主会拒绝：不该让整次巡检失败。
      ctx.log('系统通知未发送：' + error.message);
    }
  }

  await ctx.storage.set(
    LAST_CHECK_KEY,
    JSON.stringify({ day: today.text, total: rows.length, due: due.length, notified: notified }),
  );
  ctx.log('巡检 ' + today.text + '：' + rows.length + ' 条，需关注 ' + due.length + ' 条，已通知=' + notified);

  const level = expired.length > 0 ? 'error' : due.length > 0 ? 'warning' : 'success';
  const summary = due.length > 0
    ? '有 ' + due.length + ' 条需要处理（' + (expired.length > 0 ? expired.length + ' 条已过期' : '未过期但已进入提醒窗口') + '）'
    : '全部 ' + rows.length + ' 条都还在提醒窗口之外';

  return {
    level: level,
    message: clip(summary + '\n' + body),
    status: statusOf(rows, rows.length),
  };
}
