/* @agent2api-task-plugin
{
  "id": "text-tools",
  "name": "文本工具箱",
  "version": "1.0.0",
  "description": "贴一段文本，一键去重行 / 排序 / 统计字数行数 / 提取网址 / 提取邮箱，结果直接回显并可回看最近 10 次历史。纯本地计算：不联网、不需要任何上游账号。",
  "icon": "",
  "defaultCron": "0 8 * * *",
  "defaultTimezone": "Asia/Shanghai",
  "defaultTimeout": 20,
  "permissions": {
    "domains": [],
    "notify": false
  },
  "fields": [
    {
      "key": "text",
      "label": "文本",
      "type": "textarea",
      "placeholder": "把要处理的文本贴在这里，一行一条",
      "description": "五个处理按钮都读这一栏；处理结果回显在提示里，同时写进「运行记录」。",
      "required": true,
      "group": "basic"
    },
    {
      "key": "sortMode",
      "label": "排序方式",
      "type": "select",
      "description": "只影响「排序」按钮。",
      "defaultValue": "asc",
      "options": [
        { "value": "asc", "label": "字典升序（A→Z）" },
        { "value": "desc", "label": "字典降序（Z→A）" },
        { "value": "numeric", "label": "按数字大小" },
        { "value": "length", "label": "按行长度" }
      ],
      "group": "basic"
    },
    {
      "key": "ignoreCase",
      "label": "去重时忽略大小写",
      "type": "switch",
      "description": "打开后 Apple 与 apple 算同一条；关闭则严格区分。",
      "defaultValue": true,
      "group": "basic"
    },
    {
      "key": "maxLines",
      "label": "最多输出行数",
      "type": "number",
      "placeholder": "200",
      "description": "结果超过这个行数就截断，避免一次回显太长。",
      "min": 1,
      "max": 5000,
      "unit": "行",
      "defaultValue": 200,
      "group": "advanced"
    },
    {
      "key": "note",
      "label": "备注",
      "type": "text",
      "placeholder": "这批文本是从哪来的（只做记录）",
      "group": "advanced"
    }
  ],
  "actions": [
    { "id": "dedupe", "label": "去重行", "variant": "default", "placement": "footer" },
    { "id": "sort", "label": "排序", "variant": "outline", "placement": "footer" },
    { "id": "stats", "label": "统计字数行数", "variant": "outline", "placement": "footer" },
    { "id": "urls", "label": "提取网址", "variant": "outline", "placement": "footer" },
    { "id": "emails", "label": "提取邮箱", "variant": "outline", "placement": "footer" },
    { "id": "last", "label": "回看上次结果", "variant": "outline", "placement": "footer" },
    { "id": "history", "label": "查看历史", "variant": "outline", "placement": "footer" },
    { "id": "clear_history", "label": "清空历史", "variant": "destructive", "placement": "footer", "confirm": "确定清空这个任务的历史记录吗？文本本身不受影响。" }
  ],
  "statusFields": [
    { "key": "lines", "label": "行数" },
    { "key": "chars", "label": "字符数" },
    { "key": "lastAction", "label": "上次操作" },
    { "key": "history", "label": "历史条数" }
  ]
}
*/

// 文本工具箱（text-tools）
//
// 五个「真干活」的按钮，全部是纯字符串处理：
//   dedupe  去重行（保留首次出现的顺序，可选忽略大小写）
//   sort    排序（字典升序 / 降序 / 按数字 / 按行长度）
//   stats   统计（行数、字符数、去重后行数、最长/最短行、网址与邮箱数量）
//   urls    提取网址（去重，自动剪掉句末标点）
//   emails  提取邮箱（去重）
// 另外三个辅助按钮：回看上次结果 / 查看历史 / 清空历史。
//
// 沙箱约定（见 desktop-tauri/src-tauri/server/src/server/core/task_plugins/sandbox.rs 的
// JS_BOOTSTRAP）：ctx.form / ctx.task / ctx.storage / ctx.notify / ctx.crypto / ctx.log。
// 返回值只认 message / level / output / status / patchForm / qrText / imageDataUrl；
// message 会被宿主截到 1000 字符，所以完整结果同时用 ctx.log 写进「运行记录」。
// 本插件 permissions.domains = []，任何 ctx.http 都会被宿主按白名单拒绝 —— 刻意的：
// 文本处理不该联网，跑不出结果只可能是没贴文本。

const LAST_KEY = 'last';
const HISTORY_KEY = 'history';
const MAX_HISTORY = 10;
const MAX_RESULT_CHARS = 4000;
const MAX_MESSAGE = 900;

const SORT_LABELS = {
  asc: '字典升序',
  desc: '字典降序',
  numeric: '按数字大小',
  length: '按行长度',
};

const URL_RE = /https?:\/\/[^\s"'<>()[\]{}，。；、！？]+/g;
const EMAIL_RE = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g;
const TRAILING = '.,;:!?)]}>，。；：！？、';

function text(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

function num(value, fallback) {
  const parsed = Number(value);
  if (!isFinite(parsed)) return fallback;
  return parsed;
}

function bool(value, fallback) {
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

function pad2(value) {
  return value < 10 ? '0' + value : String(value);
}

/** 本地时间戳（YYYY-MM-DD HH:MM:SS），只用来给历史记录排序。 */
function stamp(now) {
  const date = now || new Date();
  return (
    date.getUTCFullYear() + '-' + pad2(date.getUTCMonth() + 1) + '-' + pad2(date.getUTCDate()) +
    ' ' + pad2(date.getUTCHours()) + ':' + pad2(date.getUTCMinutes()) + ':' + pad2(date.getUTCSeconds())
  );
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

/** 按行切分：统一换行符、去掉行尾空白、丢掉空行。 */
function toLines(raw) {
  const parts = String(raw).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (const part of parts) {
    const line = part.replace(/\s+$/, '');
    if (line.trim() !== '') out.push(line);
  }
  return out;
}

function maxLinesOf(ctx) {
  const value = Math.round(num(ctx.form.maxLines, 200));
  if (value < 1) return 1;
  if (value > 5000) return 5000;
  return value;
}

function readText(ctx) {
  const raw = text(ctx.form.text);
  if (raw === '') {
    throw new Error('请先在「文本」里贴入内容，再点按钮；这一栏是五个处理按钮的共同输入。');
  }
  return raw;
}

function dedupeLines(lines, ignoreCase) {
  const seen = Object.create(null);
  const out = [];
  let removed = 0;
  for (const line of lines) {
    const key = ignoreCase ? line.toLowerCase() : line;
    if (seen[key]) {
      removed += 1;
      continue;
    }
    seen[key] = true;
    out.push(line);
  }
  return { out: out, removed: removed };
}

function sortLines(lines, mode) {
  const copy = lines.slice();
  copy.sort(function (a, b) {
    if (mode === 'desc') return a < b ? 1 : a > b ? -1 : 0;
    if (mode === 'numeric') {
      const na = Number(a);
      const nb = Number(b);
      const va = isFinite(na) ? na : Number.MAX_VALUE;
      const vb = isFinite(nb) ? nb : Number.MAX_VALUE;
      if (va !== vb) return va < vb ? -1 : 1;
      return a < b ? -1 : a > b ? 1 : 0;
    }
    if (mode === 'length') {
      if (a.length !== b.length) return a.length - b.length;
      return a < b ? -1 : a > b ? 1 : 0;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return copy;
}

function matchAll(regex, raw) {
  const out = [];
  const re = new RegExp(regex.source, 'g');
  let hit = re.exec(raw);
  while (hit !== null) {
    out.push(hit[0]);
    hit = re.exec(raw);
  }
  return out;
}

function trimTail(value) {
  let out = value;
  while (out.length > 0 && TRAILING.indexOf(out.charAt(out.length - 1)) >= 0) {
    out = out.slice(0, out.length - 1);
  }
  return out;
}

function uniqueList(items) {
  const seen = Object.create(null);
  const out = [];
  for (const item of items) {
    const value = trimTail(item);
    if (value === '' || seen[value]) continue;
    seen[value] = true;
    out.push(value);
  }
  return out;
}

function listBlock(items, limit) {
  if (items.length === 0) return '（没有匹配到）';
  const shown = [];
  const count = Math.min(items.length, limit);
  for (let index = 0; index < count; index += 1) {
    shown.push(items[index]);
  }
  let body = shown.join('\n');
  if (items.length > count) {
    body += '\n…（还有 ' + (items.length - count) + ' 条，只显示前 ' + count + ' 条）';
  }
  return body;
}

/* ─── 历史记录 ─────────────────────────────────────────────── */

async function loadHistory(ctx) {
  const raw = await ctx.storage.get(HISTORY_KEY);
  if (raw === null || raw === undefined || raw === '') return [];
  let parsed = raw;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch (error) {
      ctx.log('历史记录不是合法 JSON，已按空处理：' + error.message);
      return [];
    }
  }
  return Array.isArray(parsed) ? parsed : [];
}

async function saveHistory(ctx, list) {
  const ordered = list.slice(0, MAX_HISTORY);
  await ctx.storage.set(HISTORY_KEY, JSON.stringify(ordered));
  return ordered;
}

async function record(ctx, action, label, summary, result) {
  const at = stamp();
  const payload = {
    action: action,
    label: label,
    at: at,
    summary: summary,
    result: clip(result, MAX_RESULT_CHARS),
  };
  await ctx.storage.set(LAST_KEY, JSON.stringify(payload));
  const history = await loadHistory(ctx);
  history.unshift({
    action: action,
    label: label,
    at: at,
    summary: summary,
    preview: clip(result.replace(/\n/g, ' / '), 80),
  });
  const saved = await saveHistory(ctx, history);
  ctx.log('[' + at + '] ' + label + '：' + summary);
  if (result !== '') ctx.log('结果：\n' + clip(result, MAX_RESULT_CHARS));
  return saved.length;
}

function statusOf(ctx, lines, chars, lastAction, historyCount) {
  return {
    lines: String(lines),
    chars: String(chars),
    lastAction: lastAction === '' ? '—' : lastAction,
    history: String(historyCount),
  };
}

/* ─── 五个处理动作 ─────────────────────────────────────────── */

async function doDedupe(ctx) {
  const raw = readText(ctx);
  const lines = toLines(raw);
  if (lines.length === 0) throw new Error('文本里没有任何非空行，先去重也没有可去的内容。');
  const ignoreCase = bool(ctx.form.ignoreCase, true);
  const result = dedupeLines(lines, ignoreCase);
  const limit = maxLinesOf(ctx);
  const shown = result.out.slice(0, limit);
  const summary = '去重完成：输入 ' + lines.length + ' 行 → 输出 ' + result.out.length + ' 行（删掉 ' +
    result.removed + ' 行重复' + (ignoreCase ? '，忽略大小写' : '') + '）';
  const body = summary + '\n' + listBlock(shown, limit) +
    (result.out.length > shown.length ? '\n…（结果共 ' + result.out.length + ' 行，只显示前 ' + shown.length + ' 行）' : '');
  const historyCount = await record(ctx, 'dedupe', '去重', summary, shown.join('\n'));
  return {
    level: 'success',
    message: clip(body, MAX_MESSAGE),
    status: statusOf(ctx, result.out.length, raw.length, '去重', historyCount),
  };
}

async function doSort(ctx) {
  const raw = readText(ctx);
  const lines = toLines(raw);
  if (lines.length === 0) throw new Error('文本里没有任何非空行，没有可排序的内容。');
  const mode = text(ctx.form.sortMode) || 'asc';
  const label = SORT_LABELS[mode] || SORT_LABELS.asc;
  const sorted = sortLines(lines, SORT_LABELS[mode] ? mode : 'asc');
  const limit = maxLinesOf(ctx);
  const shown = sorted.slice(0, limit);
  const summary = '已按「' + label + '」排序 ' + sorted.length + ' 行';
  const body = summary + '\n' + listBlock(shown, limit) +
    (sorted.length > shown.length ? '\n…（结果共 ' + sorted.length + ' 行，只显示前 ' + shown.length + ' 行）' : '');
  const historyCount = await record(ctx, 'sort', '排序', summary, shown.join('\n'));
  return {
    level: 'success',
    message: clip(body, MAX_MESSAGE),
    status: statusOf(ctx, sorted.length, raw.length, '排序', historyCount),
  };
}

async function doStats(ctx) {
  const raw = readText(ctx);
  const lines = toLines(raw);
  const unique = dedupeLines(lines, bool(ctx.form.ignoreCase, true)).out;
  let longest = 0;
  let shortest = lines.length > 0 ? lines[0].length : 0;
  for (const line of lines) {
    if (line.length > longest) longest = line.length;
    if (line.length < shortest) shortest = line.length;
  }
  const urls = uniqueList(matchAll(URL_RE, raw));
  const emails = uniqueList(matchAll(EMAIL_RE, raw));
  const summary = '统计：' + lines.length + ' 行（去重后 ' + unique.length + ' 行），共 ' + raw.length + ' 字符';
  const detail = [
    summary,
    '最长行 ' + longest + ' 字符，最短行 ' + (lines.length > 0 ? shortest : 0) + ' 字符',
    '网址 ' + urls.length + ' 条，邮箱 ' + emails.length + ' 个',
    '每行平均 ' + (lines.length > 0 ? fmtNum(raw.length / lines.length) : '0') + ' 字符',
  ].join('\n');
  const historyCount = await record(ctx, 'stats', '统计', summary, detail);
  return {
    level: 'success',
    message: clip(detail, MAX_MESSAGE),
    status: statusOf(ctx, lines.length, raw.length, '统计', historyCount),
  };
}

async function doUrls(ctx) {
  const raw = readText(ctx);
  const urls = uniqueList(matchAll(URL_RE, raw));
  if (urls.length === 0) {
    const count = (await loadHistory(ctx)).length;
    const message = '这段文本里没有网址（只认 http:// 与 https:// 开头的完整地址）。';
    await record(ctx, 'urls', '提取网址', '0 条', '');
    return {
      level: 'warning',
      message: message,
      status: statusOf(ctx, toLines(raw).length, raw.length, '提取网址', count + 1),
    };
  }
  const limit = maxLinesOf(ctx);
  const summary = '提取到 ' + urls.length + ' 条网址（已去重）';
  const body = summary + '\n' + listBlock(urls, limit);
  const historyCount = await record(ctx, 'urls', '提取网址', summary, urls.join('\n'));
  return {
    level: 'success',
    message: clip(body, MAX_MESSAGE),
    status: statusOf(ctx, urls.length, raw.length, '提取网址', historyCount),
  };
}

async function doEmails(ctx) {
  const raw = readText(ctx);
  const emails = uniqueList(matchAll(EMAIL_RE, raw));
  if (emails.length === 0) {
    const count = (await loadHistory(ctx)).length;
    await record(ctx, 'emails', '提取邮箱', '0 个', '');
    return {
      level: 'warning',
      message: '这段文本里没有邮箱地址（按 xxx@yyy.zz 的形状找）。',
      status: statusOf(ctx, toLines(raw).length, raw.length, '提取邮箱', count + 1),
    };
  }
  const limit = maxLinesOf(ctx);
  const summary = '提取到 ' + emails.length + ' 个邮箱（已去重）';
  const body = summary + '\n' + listBlock(emails, limit);
  const historyCount = await record(ctx, 'emails', '提取邮箱', summary, emails.join('\n'));
  return {
    level: 'success',
    message: clip(body, MAX_MESSAGE),
    status: statusOf(ctx, emails.length, raw.length, '提取邮箱', historyCount),
  };
}

/* ─── 辅助动作 ─────────────────────────────────────────────── */

async function doLast(ctx) {
  const raw = await ctx.storage.get(LAST_KEY);
  if (raw === null || raw === undefined || raw === '') {
    return {
      level: 'info',
      message: '还没有处理过任何文本。贴入内容后点「去重行 / 排序 / 统计」等按钮，结果会自动留一份在这里。',
      status: statusOf(ctx, 0, 0, '—', 0),
    };
  }
  let payload = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch (error) {
      throw new Error('上次结果的存档损坏了，可以清空历史后重新处理一次：' + error.message);
    }
  }
  const history = await loadHistory(ctx);
  const body = '上次操作：' + (payload.label || payload.action || '未知') + '（' + (payload.at || '') + '）\n' +
    (payload.summary || '') + '\n\n' + (payload.result || '（没有结果正文）');
  return {
    level: 'info',
    message: clip(body, MAX_MESSAGE),
    status: statusOf(ctx, toLines(text(ctx.form.text)).length, text(ctx.form.text).length, payload.label || '—', history.length),
  };
}

async function doHistory(ctx) {
  const history = await loadHistory(ctx);
  if (history.length === 0) {
    return {
      level: 'info',
      message: '历史是空的。每次点处理按钮都会自动记一条，最多留 ' + MAX_HISTORY + ' 条。',
      status: statusOf(ctx, 0, 0, '—', 0),
    };
  }
  const rows = [];
  for (const item of history) {
    rows.push('· ' + (item.at || '') + ' ' + (item.label || item.action || '') + '：' + (item.summary || ''));
  }
  return {
    level: 'info',
    message: clip('历史 ' + history.length + ' 条（最新在上）：\n' + rows.join('\n'), MAX_MESSAGE),
    status: statusOf(ctx, toLines(text(ctx.form.text)).length, text(ctx.form.text).length, '查看历史', history.length),
  };
}

async function doClearHistory(ctx) {
  await ctx.storage.delete(HISTORY_KEY);
  await ctx.storage.delete(LAST_KEY);
  ctx.log('已清空历史记录');
  return {
    level: 'success',
    message: '已清空历史记录（文本栏里的内容不受影响）。',
    status: statusOf(ctx, toLines(text(ctx.form.text)).length, text(ctx.form.text).length, '清空历史', 0),
  };
}

/* ─── 公开出口 ─────────────────────────────────────────────── */

export async function onAction(action, ctx) {
  if (action === 'dedupe') return await doDedupe(ctx);
  if (action === 'sort') return await doSort(ctx);
  if (action === 'stats') return await doStats(ctx);
  if (action === 'urls') return await doUrls(ctx);
  if (action === 'emails') return await doEmails(ctx);
  if (action === 'last') return await doLast(ctx);
  if (action === 'history') return await doHistory(ctx);
  if (action === 'clear_history') return await doClearHistory(ctx);
  throw new Error('未知的按钮动作：' + text(action));
}

/**
 * 定时入口：没有按钮的交互上下文，所以按「统计」跑一次，把当前文本的行数 / 字符数 /
 * 去重后行数写回任务卡片 —— 用户只要把文本存进任务表单，列表页就能看到这三个数，
 * 不用点任何按钮。文本为空时给一句人话，不报错（定时任务不该因为没填内容而变成故障）。
 */
export async function onSchedule(ctx) {
  const raw = text(ctx.form.text);
  if (raw === '') {
    return {
      level: 'info',
      message: '这个任务还没有贴文本。在任务页的「文本」里贴入内容后，定时跑一次就能看到行数 / 字符数统计。',
      status: statusOf(ctx, 0, 0, '—', (await loadHistory(ctx)).length),
    };
  }
  const lines = toLines(raw);
  const unique = dedupeLines(lines, bool(ctx.form.ignoreCase, true)).out;
  const urls = uniqueList(matchAll(URL_RE, raw));
  const emails = uniqueList(matchAll(EMAIL_RE, raw));
  const summary = '定时统计：' + lines.length + ' 行（去重后 ' + unique.length + ' 行），共 ' + raw.length +
    ' 字符，网址 ' + urls.length + ' 条，邮箱 ' + emails.length + ' 个';
  const historyCount = await record(ctx, 'schedule', '定时统计', summary, summary);
  ctx.log('定时统计完成：' + summary);
  return {
    level: 'success',
    message: clip(summary, MAX_MESSAGE),
    status: statusOf(ctx, lines.length, raw.length, '定时统计', historyCount),
  };
}
