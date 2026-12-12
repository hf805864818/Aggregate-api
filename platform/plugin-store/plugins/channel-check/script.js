/* @agent2api-task-plugin
{
  "id": "channel-check",
  "name": "渠道配置体检",
  "version": "1.0.0",
  "category": "scheduled_task",
  "target": "task-script",
  "entry": "script.js",
  "description": "把渠道清单贴进来，逐条体检：必填项缺没缺、Key 是不是空的/占位符/没贴全、地址格式对不对、有没有重复。输出问题清单与待办，不联网、不探测远端。",
  "icon": "",
  "defaultCron": "0 8 * * *",
  "defaultTimezone": "Asia/Shanghai",
  "defaultTimeout": 20,
  "permissions": {
    "domains": [],
    "notify": true
  },
  "fields": [
    {
      "key": "channels",
      "label": "渠道清单",
      "type": "textarea",
      "placeholder": "每行一个渠道：名称|类型|接口地址|Key\n例：主站|openai|https://api.example.com/v1|sk-1234567890abcdef",
      "description": "类型可写 openai / anthropic / gemini / custom，留空按下面的「默认类型」算；以 # 开头的行当注释跳过。",
      "required": true,
      "group": "basic"
    },
    {
      "key": "defaultType",
      "label": "默认类型",
      "type": "select",
      "description": "某一行没写类型时用它。",
      "defaultValue": "openai",
      "options": [
        { "value": "openai", "label": "openai 兼容" },
        { "value": "anthropic", "label": "anthropic" },
        { "value": "gemini", "label": "gemini" },
        { "value": "custom", "label": "自定义" }
      ],
      "group": "basic"
    },
    {
      "key": "keyMinLength",
      "label": "Key 最短长度",
      "type": "number",
      "placeholder": "16",
      "description": "短于这个长度的 Key 会被标成「像没贴全」。",
      "min": 8,
      "max": 128,
      "defaultValue": 16,
      "group": "advanced"
    },
    {
      "key": "allowHttp",
      "label": "允许 http:// 地址",
      "type": "switch",
      "description": "只在本机 / 内网网关时才该打开；公网明文 http 会把 Key 暴露在链路上。",
      "defaultValue": false,
      "group": "advanced"
    },
    {
      "key": "note",
      "label": "备注",
      "type": "text",
      "placeholder": "这批渠道从哪来（只做记录）",
      "group": "advanced"
    }
  ],
  "actions": [
    { "id": "check", "label": "立即体检", "variant": "default", "placement": "footer" },
    { "id": "save", "label": "保存清单", "variant": "outline", "placement": "footer" },
    { "id": "restore", "label": "载入已保存清单", "variant": "outline", "placement": "footer" },
    { "id": "clear", "label": "清空保存", "variant": "destructive", "placement": "footer", "confirm": "确定删掉这个任务里保存的渠道清单吗？表单里的文本不会立刻消失。" }
  ],
  "statusFields": [
    { "key": "total", "label": "渠道数" },
    { "key": "ok", "label": "可上线" },
    { "key": "problems", "label": "阻断问题" },
    { "key": "lastCheck", "label": "最近体检" }
  ]
}
*/

// 渠道配置体检（channel-check）
//
// ── 这个插件到底测什么 ─────────────────────────────────────
// 它**不联网**：沙箱里 permissions.domains = []，任何 ctx.http 都会被宿主拒绝。
// 所以它做的是「配置体检」而不是「连通性探测」—— 把「装上去调不通」最常见的那几类
// 原因在本地查出来：必填项缺失、Key 为空 / 占位符 / 没贴全、地址格式不对、明文 http、
// 名称 / 地址 / Key 重复。这些都不需要发一个包出去就能判，而且手机上离线也查得动。
//
// 输出是一份「问题清单 + 待办」：哪一行、什么问题、怎么改。
//
// 四个按钮：体检 / 保存清单 / 载入已保存清单 / 清空保存。
// 定时入口读保存的清单做同样的体检，有阻断问题就发通知（已声明 notify）。

const CATALOG_KEY = 'catalog';
const LAST_KEY = 'lastCheck';
const TYPES = ['openai', 'anthropic', 'gemini', 'custom'];
const MAX_ROWS = 200;
const MAX_MESSAGE = 900;
// 明显是占位符而不是真 Key 的形状：整串都是 x / * / 0，或者含 your / placeholder / <...
const PLACEHOLDER_RE = /^(?:x+|\*+|0+|-+)$|your|placeholder|example|<|>|\.\.\./i;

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

function stamp() {
  const now = new Date();
  return now.getUTCFullYear() + '-' + pad2(now.getUTCMonth() + 1) + '-' + pad2(now.getUTCDate()) +
    ' ' + pad2(now.getUTCHours()) + ':' + pad2(now.getUTCMinutes());
}

function clip(value, limit) {
  const body = String(value === null || value === undefined ? '' : value);
  if (body.length <= limit) return body;
  return body.slice(0, limit - 1) + '…';
}

function options(ctx) {
  const type = text(ctx.form.defaultType);
  return {
    defaultType: TYPES.indexOf(type) >= 0 ? type : 'openai',
    keyMinLength: Math.min(128, Math.max(8, Math.round(num(ctx.form.keyMinLength, 16)))),
    allowHttp: bool(ctx.form.allowHttp, false),
  };
}

/** 把清单原文切成行：统一换行、跳过空行与 # 注释。 */
function splitRows(raw) {
  const parts = String(raw).replace(/\r\n?/g, '\n').split('\n');
  const rows = [];
  for (let index = 0; index < parts.length; index += 1) {
    const line = parts[index].trim();
    if (line === '' || line.charAt(0) === '#') continue;
    rows.push({ line: index + 1, text: line });
  }
  return rows;
}

/** "名称|类型|接口地址|Key"，全角竖线也认。 */
function splitCells(line) {
  return line.replace(/｜/g, '|').split('|').map(function (cell) {
    return cell.trim();
  });
}

function checkUrl(raw, allowHttp) {
  if (raw === '') return '缺少接口地址';
  const value = raw.trim();
  if (/\s/.test(value)) return '接口地址里有空格，多半是复制时带上了换行';
  const match = /^(https?):\/\/([^\/?#]+)([^\s]*)$/i.exec(value);
  if (!match) return '接口地址要以 https:// 开头（当前是：' + clip(value, 40) + '）';
  const scheme = match[1].toLowerCase();
  if (scheme === 'http' && !allowHttp) {
    return '接口地址是明文 http：手机流量下 Key 会暴露在链路上；确认是内网网关再打开「允许 http」';
  }
  const host = match[2];
  if (host.indexOf('.') < 0 && host.indexOf(':') < 0 && host !== 'localhost') {
    return '接口地址的主机名不像域名（' + clip(host, 40) + '）';
  }
  if (match[3] === '/') return '接口地址末尾多了一个 /，多数网关会 404';
  return '';
}

function checkKey(raw, minLength) {
  const value = raw;
  if (value === '') return { level: 'block', text: 'Key 为空，这样的渠道装上去调用就是 401' };
  if (/\s/.test(value)) return { level: 'block', text: 'Key 里含空格 / 换行，贴的时候没贴干净' };
  if (PLACEHOLDER_RE.test(value)) {
    return { level: 'block', text: 'Key 还是占位符（' + clip(value, 16) + '…），没有换成真 Key' };
  }
  if (value.length < minLength) {
    return {
      level: 'warn',
      text: 'Key 只有 ' + value.length + ' 位，短于设定的 ' + minLength + ' 位，像是没贴全',
    };
  }
  return null;
}

/** 一次完整体检：返回计数、可上线名单、阻断问题与提醒。 */
function inspect(raw, opts, ctx) {
  const rows = splitRows(raw);
  const blocks = [];
  const warns = [];
  const healthy = [];
  const seenName = Object.create(null);
  const seenUrl = Object.create(null);
  const seenKey = Object.create(null);

  if (rows.length === 0) {
    return { total: 0, ok: 0, blocks: blocks, warns: warns, healthy: healthy };
  }
  if (rows.length > MAX_ROWS) {
    warns.push('清单有 ' + rows.length + ' 行，只体检前 ' + MAX_ROWS + ' 行（拆分一部分再体检更准）');
  }

  const limited = rows.slice(0, MAX_ROWS);
  for (const row of limited) {
    const cells = splitCells(row.text);
    const where = '第 ' + row.line + ' 行';
    if (cells.length < 3) {
      blocks.push(where + '：字段不足，至少要写成 名称|类型|接口地址（当前 ' + cells.length + ' 段）');
      continue;
    }
    const name = cells[0];
    const rawType = cells[1];
    const baseUrl = cells[2];
    const key = cells.length > 3 ? cells[3] : '';
    let broken = false;

    if (name === '') {
      blocks.push(where + '：缺少渠道名称');
      broken = true;
    } else if (seenName[name]) {
      blocks.push(where + '：渠道名称「' + name + '」与第 ' + seenName[name] + ' 行重复');
      broken = true;
    } else {
      seenName[name] = row.line;
    }

    let type = 'custom';
    if (rawType === '') {
      type = opts.defaultType;
    } else if (TYPES.indexOf(rawType.toLowerCase()) >= 0) {
      type = rawType.toLowerCase();
    } else {
      warns.push(where + '：类型「' + clip(rawType, 20) + '」不认识，按 custom 处理（可用 openai / anthropic / gemini / custom）');
    }

    const urlProblem = checkUrl(baseUrl, opts.allowHttp);
    if (urlProblem !== '') {
      blocks.push(where + '：' + urlProblem);
      broken = true;
    } else if (seenUrl[baseUrl]) {
      warns.push(where + '：接口地址与第 ' + seenUrl[baseUrl] + ' 行相同（「' + name + '」和「' + seenUrl[baseUrl + '#name'] + '」指向同一个地址）');
    } else {
      seenUrl[baseUrl] = row.line;
      seenUrl[baseUrl + '#name'] = name;
    }

    const keyProblem = checkKey(key, opts.keyMinLength);
    if (keyProblem) {
      if (keyProblem.level === 'block') {
        blocks.push(where + '：' + keyProblem.text);
        broken = true;
      } else {
        warns.push(where + '：' + keyProblem.text);
      }
    } else {
      const fingerprint = String(ctx.crypto.sha256(key)).slice(0, 8);
      if (seenKey[fingerprint]) {
        blocks.push(where + '：Key 与第 ' + seenKey[fingerprint] + ' 行是同一条（指纹 ' + fingerprint + '），两条渠道会互相顶掉');
        broken = true;
      } else {
        seenKey[fingerprint] = row.line;
      }
    }

    if (!broken) healthy.push(name + '（' + type + '）');
  }

  return {
    total: limited.length,
    ok: healthy.length,
    blocks: blocks,
    warns: warns,
    healthy: healthy,
  };
}

function reportOf(result, checkedAt) {
  if (result.total === 0) {
    return '清单里没有任何渠道。每行一个「名称|类型|接口地址|Key」，以 # 开头的行当注释跳过。';
  }
  const head = '体检完成：' + result.total + ' 个渠道，' + result.ok + ' 个可上线，' +
    result.blocks.length + ' 个阻断问题，' + result.warns.length + ' 条提醒';
  const lines = [head];
  if (result.ok > 0) lines.push('可上线：' + clip(result.healthy.join('、'), 160));
  if (result.blocks.length > 0) {
    lines.push('阻断（改完才能用）：');
    for (const item of result.blocks.slice(0, 6)) lines.push('· ' + item);
    if (result.blocks.length > 6) lines.push('· …还有 ' + (result.blocks.length - 6) + ' 条阻断问题');
  }
  if (result.warns.length > 0) {
    lines.push('提醒（能跑但值得看一眼）：');
    for (const item of result.warns.slice(0, 4)) lines.push('· ' + item);
    if (result.warns.length > 4) lines.push('· …还有 ' + (result.warns.length - 4) + ' 条提醒');
  }
  lines.push('体检时间 ' + checkedAt + '（不联网，只查配置本身）');
  return lines.join('\n');
}

function statusOf(result, checkedAt) {
  return {
    total: String(result.total),
    ok: String(result.ok),
    problems: String(result.blocks.length),
    lastCheck: checkedAt === '' ? '—' : checkedAt,
  };
}

function levelOf(result) {
  if (result.total === 0) return 'info';
  if (result.blocks.length > 0) return 'error';
  if (result.warns.length > 0) return 'warning';
  return 'success';
}

async function runCheck(ctx, raw, checkedAt) {
  const result = inspect(raw, options(ctx), ctx);
  const report = reportOf(result, checkedAt);
  await ctx.storage.set(LAST_KEY, JSON.stringify({
    at: checkedAt,
    total: result.total,
    ok: result.ok,
    blocks: result.blocks.length,
    warns: result.warns.length,
  }));
  ctx.log('体检：' + result.total + ' 个渠道，阻断 ' + result.blocks.length + '，提醒 ' + result.warns.length);
  if (result.blocks.length > 0) ctx.log('阻断问题：\n' + result.blocks.join('\n'));
  return {
    level: levelOf(result),
    message: clip(report, MAX_MESSAGE),
    status: statusOf(result, checkedAt),
  };
}

/* ─── 公开出口 ─────────────────────────────────────────────── */

export async function onAction(action, ctx) {
  if (action === 'check') {
    const raw = text(ctx.form.channels);
    if (raw === '') {
      throw new Error('请先在「渠道清单」里贴入至少一行：名称|类型|接口地址|Key');
    }
    return await runCheck(ctx, raw, stamp());
  }
  if (action === 'save') {
    const raw = text(ctx.form.channels);
    if (raw === '') {
      throw new Error('清单是空的，没有可保存的内容。先贴入至少一行再点「保存清单」。');
    }
    await ctx.storage.set(CATALOG_KEY, raw);
    const result = inspect(raw, options(ctx), ctx);
    ctx.log('已保存清单：' + result.total + ' 个渠道');
    return {
      level: result.blocks.length > 0 ? 'warning' : 'success',
      message: '已保存 ' + result.total + ' 个渠道的清单（不联网，存在本任务专属存储里）。' +
        (result.blocks.length > 0 ? '其中 ' + result.blocks.length + ' 条还有阻断问题，定时体检会继续提醒。' : ''),
      status: statusOf(result, stamp()),
    };
  }
  if (action === 'restore') {
    const saved = text(await ctx.storage.get(CATALOG_KEY));
    if (saved === '') {
      return { level: 'info', message: '这个任务还没有保存过清单。贴好内容后点「保存清单」。' };
    }
    const result = inspect(saved, options(ctx), ctx);
    return {
      level: 'info',
      message: '已把保存的清单载入表单（' + result.total + ' 个渠道），可以直接点「立即体检」。',
      status: statusOf(result, stamp()),
      patchForm: { channels: saved },
    };
  }
  if (action === 'clear') {
    await ctx.storage.delete(CATALOG_KEY);
    await ctx.storage.delete(LAST_KEY);
    ctx.log('已清空保存的渠道清单');
    return {
      level: 'success',
      message: '已清空保存的清单（表单里的文本还在，需要的话可以重新保存）。',
      status: { total: '0', ok: '0', problems: '0', lastCheck: '—' },
    };
  }
  throw new Error('未知的按钮动作：' + text(action));
}

export async function onSchedule(ctx) {
  const saved = text(await ctx.storage.get(CATALOG_KEY));
  const raw = saved !== '' ? saved : text(ctx.form.channels);
  if (raw === '') {
    return {
      level: 'info',
      message: '还没有可体检的渠道清单。在任务页贴入清单后点「保存清单」，之后每天会自动体检。',
      status: { total: '0', ok: '0', problems: '0', lastCheck: '—' },
    };
  }
  const checkedAt = stamp();
  const outcome = await runCheck(ctx, raw, checkedAt);
  const result = inspect(raw, options(ctx), ctx);
  if (result.blocks.length > 0) {
    try {
      const notifyResult = await ctx.notify.send(
        '渠道体检：' + result.blocks.length + ' 条阻断问题',
        result.blocks.slice(0, 5).join('\n'),
        { total: result.total, blocks: result.blocks.length },
      );
      if (notifyResult && notifyResult.sent === false && notifyResult.reason === 'no_channel_enabled') {
        ctx.log('系统通知没有可用渠道（设置 → 通知 里没启用 Webhook / Telegram / Bark），本次只写运行记录');
      }
    } catch (error) {
      ctx.log('系统通知未发送：' + error.message);
    }
  }
  return outcome;
}
