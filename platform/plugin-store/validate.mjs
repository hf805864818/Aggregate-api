#!/usr/bin/env node
// 插件商店目录源校验器（本地形态与远端形态都认）。
//
// 它检查的是**网关真正会检查的东西**（判据来自
// desktop-tauri/src-tauri/server/src/server/core/plugin_host/）：
//
//   store.rs   目录条目：id / version / archive / sha256 必填，id 只允许小写字母
//              数字连字符，sha256 必须 64 位小写十六进制
//   store.rs   archive_ref：archive 有两种合法形态 —— ① 商店目录内的相对路径
//              （不含 ..、必须落在商店目录内）；② 绝对 https:// 地址（禁止本机 /
//              私网 / 保留地址、禁止账号密码与锚点、≤1024 字符）
//   store.rs   read_archive：归档 sha256 必须等于登记值，归档 ≤ 24 MiB
//   install.rs validate_manifest：protocol 等于网关协议版本、providers 非空、
//              entry 必须是相对路径且不越界
//   wasm/manifest.rs：wasm 包必须只有一个 provider 与一个 wasm32-unknown-unknown
//              入口、入口以 .wasm 结尾、abi 等于 1、requires 必须是已知能力名、
//              origins 必须是规范化 https 来源、不能携带 ui/
//   store.rs   ensure_catalog_covers_pack：目录 permissions 必须是包内 requires
//              的超集（只允许目录多报）
//
// ── 两种包形态：校验器按包体形状分流 ──────────────────────────
// 商店目录里同时住着两种包，**判据不同**，所以先判类型再校验（与网关同一条判据，
// 不靠「看起来像」）：
//
//   wasm 包         pack.json + wasm.json + plugin.wasm，装上游提供商。上面那套
//                   能力对账只对它成立，这条路径保持原样。
//   task-script 包  pack.json + script.js（单文件，头部声明块），装定时任务脚本，
//                   宿主用内嵌 QuickJS 跑。判据来自 core/task_plugins/：
//
//   store_remote.rs::looks_like_task_plugin_zip
//     条目的唯一判据：有唯一的 pack.json 且 target == "task-script" 或
//     category == "scheduled_task"；没有 pack.json 时，script.js / plugin.js 的
//     头部必须带 @agent2api-task-plugin 标记。体积 ≤ 2 MiB、条目 ≤ 128、路径不能
//     含 .. 也不能以 / 开头 —— 任一条不满足就退回 wasm 校验（安装必失败）。
//   store_remote.rs::import_zip_bytes_with_meta
//     按**文件名**找 script.js 或 plugin.js（子目录里也找得到），可选的 pack.json
//     与 icon.png/webp/svg；其余成员忽略。
//   types.rs::parse_single_file + validate_and_normalize_plugin
//     头部声明块（id / name / version / defaultCron / defaultTimezone /
//     defaultTimeout / permissions.domains / permissions.notify / permissions.captcha
//     / fields / actions / statusFields）逐项规范化并校验；pack.json 的 id / version
//     必须与头部一致。
//
// task-script 包**不做** wasm 那套对账：没有 wasm.json，没有 protocol / providers /
// entry["wasm32-unknown-unknown"]，目录条目的 permissions 也不要求是能力名
// （那一栏是给人读的权限说明）。
//
// ── 远端形态的摘要怎么核 ──────────────────────────────────────
// 远端条目引用的是别人机器上的字节，本脚本不去下载；但只要被校验目录下有
// `packs/<同名文件>`（仓库里的远端 `index.json` 就是这种布局），就会拿它真算
// 一遍 sha256 并跑包结构检查。找不到同名文件时只做地址检查并给出提示 ——
// 真正的下载、跳转重校验与摘要比对仍由网关在安装时做。
//
// 用法：
//   node platform/plugin-store/validate.mjs              # 校验 example/（本地形态）
//   node platform/plugin-store/validate.mjs .            # 校验 platform/plugin-store（远端形态）
//   node platform/plugin-store/validate.mjs <目录>        # 校验别的目录
//   node platform/plugin-store/validate.mjs desktop-tauri/src-tauri/server/assets/plugin-store
//                                                       # 校验内置目录（archive 是 packs/ 相对路径）
//
// 退出码：0 = 全部通过（可能有警告），1 = 有错误。

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const target = process.argv.slice(2).find((arg) => !arg.startsWith('-')) ?? join(here, 'example');

const MAX_PACK_BYTES = 24 * 1024 * 1024; // packages::MAX_PACK_BYTES
const MAX_PACK_JSON = 64 * 1024; // archive.rs metadata_limit
const MAX_WASM_JSON = 32 * 1024;
const MAX_WASM_ENTRY = 16 * 1024 * 1024;
const PROTOCOL_VERSION = 1; // proto::PROTOCOL_VERSION
const WASM_ABI = 1; // wasm/manifest.rs::ABI
const WASM_TARGET = 'wasm32-unknown-unknown';
const MAX_ORIGINS = 32;

// 定时任务脚本包（task_plugins::store_remote / types）
const MAX_TASK_PACK_BYTES = 2 * 1024 * 1024; // store_remote.rs::MAX_ZIP_BYTES
const MAX_TASK_ZIP_ENTRIES = 128; // store_remote.rs::MAX_ZIP_ENTRIES
const MAX_TASK_PACK_JSON = 128 * 1024; // 检测与导入都按 128 KiB 截断读取
const MAX_TASK_SCRIPT = 256 * 1024; // types.rs::MAX_SCRIPT_BYTES
const MAX_TASK_DOMAINS = 32; // types.rs::MAX_DOMAINS
const MAX_TASK_FIELDS = 64;
const MAX_TASK_ACTIONS = 16;
const MAX_TASK_STATUS_FIELDS = 16;
const MAX_TASK_SNIFF = 16 * 1024; // 头部标记嗅探窗口
const TASK_SCRIPT_TARGET = 'task-script'; // types.rs::TASK_SCRIPT_TARGET
const TASK_HEADER_MARKER = '@agent2api-task-plugin'; // types.rs::HEADER_MARKER
const DEFAULT_TASK_TIMEZONE = 'Asia/Shanghai'; // cron_schedule.rs::DEFAULT_TIMEZONE

// providers::availability —— 未签名包声明这些 id 会被标成「不可用」
const BUILTIN_CHANNEL_IDS = [
  'workbuddy', 'workbuddy-intl', 'raccoon', 'catpaw', 'autoclaw', 'autoclaw-intl',
  'qoder', 'qoder-intl', 'cline-free', 'cline-pass', 'accio', 'accio-cn',
  'zcode', 'zcode-intl', 'codearts', 'trae', 'loomy', 'kuku', 'monkeycode',
  'monkeycode-intl', 'commandcode', 'antigravity', 'officeace', 'orcaterm',
  'chatglm', 'modelscope', 'modelscope-intl', 'atomcode', 'lobsterai',
];
const BUILTIN_SUBSCRIPTION_IDS = [
  'claude-subscription', 'codex-subscription', 'chatgpt-subscription',
  'copilot-subscription', 'gemini-subscription',
];

const errors = [];
const warnings = [];
const fail = (message) => errors.push(message);
const warn = (message) => warnings.push(message);
const short = (digest) => `${digest.slice(0, 8)}…${digest.slice(-4)}`;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// ── 严格 JSON 解析 ────────────────────────────────────────────
// 网关用 serde 的自定义解析器（`declaration::parse_object`），重复键直接判无效；
// `JSON.parse` 会静默保留最后一个，正好掩盖这个错误，所以这里自己解析。

class JsonError extends Error {}

function parseStrict(text, label) {
  let at = 0;

  const error = (message) => {
    throw new JsonError(`${label}: ${message}（offset ${at}）`);
  };

  const skipWhitespace = () => {
    while (at < text.length) {
      const ch = text[at];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') at += 1;
      else break;
    }
  };

  const parseString = () => {
    if (text[at] !== '"') error('期望字符串');
    at += 1;
    let out = '';
    while (at < text.length) {
      const ch = text[at];
      if (ch === '"') {
        at += 1;
        return out;
      }
      if (ch === '\\') {
        const esc = text[at + 1];
        const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (esc in simple) {
          out += simple[esc];
          at += 2;
          continue;
        }
        if (esc === 'u') {
          const hex = text.slice(at + 2, at + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) error('非法的 \\u 转义');
          out += String.fromCharCode(Number.parseInt(hex, 16));
          at += 6;
          continue;
        }
        error('非法的转义字符');
      }
      if (ch < ' ') error('字符串里出现未转义的控制字符');
      out += ch;
      at += 1;
    }
    return error('字符串没有闭合');
  };

  const parseNumber = () => {
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(at));
    if (!match) error('非法的数字');
    at += match[0].length;
    return Number.parseFloat(match[0]);
  };

  const parseValue = () => {
    skipWhitespace();
    const ch = text[at];
    if (ch === '{') {
      at += 1;
      const object = Object.create(null);
      skipWhitespace();
      if (text[at] === '}') {
        at += 1;
        return object;
      }
      for (;;) {
        skipWhitespace();
        const key = parseString();
        if (key in object) error(`重复的键 ${JSON.stringify(key)}`);
        skipWhitespace();
        if (text[at] !== ':') error('期望 :');
        at += 1;
        object[key] = parseValue();
        skipWhitespace();
        if (text[at] === ',') {
          at += 1;
          continue;
        }
        if (text[at] === '}') {
          at += 1;
          return object;
        }
        error('期望 , 或 }');
      }
    }
    if (ch === '[') {
      at += 1;
      const array = [];
      skipWhitespace();
      if (text[at] === ']') {
        at += 1;
        return array;
      }
      for (;;) {
        array.push(parseValue());
        skipWhitespace();
        if (text[at] === ',') {
          at += 1;
          continue;
        }
        if (text[at] === ']') {
          at += 1;
          return array;
        }
        error('期望 , 或 ]');
      }
    }
    if (ch === '"') return parseString();
    if (text.startsWith('true', at)) {
      at += 4;
      return true;
    }
    if (text.startsWith('false', at)) {
      at += 5;
      return false;
    }
    if (text.startsWith('null', at)) {
      at += 4;
      return null;
    }
    return parseNumber();
  };

  const value = parseValue();
  skipWhitespace();
  if (at !== text.length) error('JSON 结束后还有多余内容');
  return value;
}

function readJson(path, label) {
  try {
    return parseStrict(readFileSync(path, 'utf8'), label);
  } catch (problem) {
    fail(problem instanceof JsonError ? problem.message : `${label}: 读不到或不是合法 JSON（${problem.message}）`);
    return null;
  }
}

// ── ZIP 读取（只读中央目录，不写盘）────────────────────────────

function readZip(bytes, label) {
  const invalid = (message) => {
    throw new Error(`${label}: ${message}`);
  };
  if (bytes.length < 22) invalid('文件太短，不是 zip');
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at -= 1) {
    if (bytes.readUInt32LE(at) === 0x06054b50 && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) {
      end = at;
      break;
    }
  }
  if (end < 0) invalid('找不到 EOCD，不是合法 zip');
  const count = bytes.readUInt16LE(end + 10);
  const centralSize = bytes.readUInt32LE(end + 12);
  const centralAt = bytes.readUInt32LE(end + 16);
  if (count === 0) invalid('zip 里没有文件');
  const entries = [];
  let at = centralAt;
  for (let index = 0; index < count; index += 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) invalid('中央目录项签名不对');
    const method = bytes.readUInt16LE(at + 10);
    const crc = bytes.readUInt32LE(at + 16);
    const compressed = bytes.readUInt32LE(at + 20);
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const localAt = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    entries.push({ name, method, crc, compressed, size, localAt });
    at += 46 + nameLength + extraLength + commentLength;
  }
  const centralEnd = centralAt + centralSize;
  if (at !== centralEnd) invalid('中央目录长度与条目数不一致');

  const readEntry = (entry) => {
    if (bytes.readUInt32LE(entry.localAt) !== 0x04034b50) invalid(`本地头签名不对（${entry.name}）`);
    const nameLength = bytes.readUInt16LE(entry.localAt + 26);
    const extraLength = bytes.readUInt16LE(entry.localAt + 28);
    const start = entry.localAt + 30 + nameLength + extraLength;
    const raw = bytes.subarray(start, start + entry.compressed);
    if (entry.method === 0) return Buffer.from(raw);
    if (entry.method === 8) return inflateRawSync(raw);
    return invalid(`不支持的压缩方式 ${entry.method}（${entry.name}）`);
  };

  return { entries, readEntry };
}

// ── 单条目的检查 ──────────────────────────────────────────────

const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PACK_ID = /^[a-z0-9-]+$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const CAPABILITY_SHAPE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*\.v\d+$/;

/**
 * 归档地址 → 「本地文件」或「远端 URL」两种形态。
 *
 * ── 为什么两种都要认 ────────────────────────────────────────
 * 网关的 `archive` 有两个合法形态（`store.rs::archive_ref`）：商店目录内的相对
 * 路径，或绝对 `https://` 地址。远端目录（`platform/plugin-store/index.json`）
 * 用的是后者，所以校验器必须两种都能读，否则它对远端形态就只能说「不支持」。
 *
 * 远端这一支在这里做的是**静态镜像检查**：协议必须是 https、主机不能是本机 /
 * 私网 / 保留地址。真正的下载、跳转重校验、体积限制与摘要比对由网关在安装时
 * 做（`third_party/net.rs` + `read_archive`），这里只是尽量把明显写错的挡在发布前。
 *
 * 返回值：`{ localPath }` 或 `{ remoteUrl }`；不可用时返回 `null`（已记 fail）。
 */
function resolveArchive(root, archive, label) {
  if (archive.trim() === '') {
    fail(`${label}: archive 为空`);
    return null;
  }
  const trimmed = archive.trim();
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(trimmed)) {
    return checkRemoteArchive(trimmed, label);
  }
  if (trimmed.startsWith('//')) {
    fail(`${label}: archive 不能用协议相对写法（${archive}），请写完整的 https:// 地址`);
    return null;
  }
  if (isAbsolute(archive) || /^[A-Za-z]:/.test(archive)) {
    fail(`${label}: archive 必须是相对商店目录的路径或绝对 https:// 地址（当前 ${archive}）`);
    return null;
  }
  if (archive.split(/[\\/]/).includes('..')) {
    fail(`${label}: archive 不能包含 ..（${archive}）`);
    return null;
  }
  const absolute = join(root, archive);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;
  const resolved = relative(root, absolute);
  if (resolved.startsWith('..') || isAbsolute(resolved)) {
    fail(`${label}: archive 落在目录之外（${archive}）`);
    return null;
  }
  if (archive.includes('\\')) {
    warn(`${label}: archive 里出现反斜杠（${archive}），在 POSIX 上会被当成文件名的一部分`);
  }
  return { localPath: absolute };
}

/** 本机 / 私网 / 保留主机名与 IP 的静态黑名单（镜像 `net.rs::is_forbidden_ip`）。 */
function isForbiddenRemoteHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === '' || host === 'localhost' || host.endsWith('.localhost')) return true;
  for (const suffix of ['.local', '.internal', '.lan', '.home.arpa']) {
    if (host.endsWith(suffix)) return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a >= 240) return true;
    if (a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // 链路本地（含云元数据 169.254.169.254）
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }
  if (host === '::1' || host === '::') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true; // ULA fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true; // link-local fe80::/10
  return false;
}

function checkRemoteArchive(url, label) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    fail(`${label}: archive 不是合法 URL（${url}）`);
    return null;
  }
  if (parsed.protocol !== 'https:') {
    fail(`${label}: 远端 archive 只允许 https（当前 ${parsed.protocol}//…）`);
    return null;
  }
  if (parsed.username || parsed.password) {
    fail(`${label}: 远端 archive 不能带账号密码（${url}）`);
    return null;
  }
  if (parsed.hash) {
    fail(`${label}: 远端 archive 不能带锚点（${url}）`);
    return null;
  }
  if (url.length > 1024) {
    fail(`${label}: 远端 archive 超过 1024 字符`);
    return null;
  }
  if (isForbiddenRemoteHost(parsed.hostname)) {
    fail(`${label}: 远端 archive 指向本机 / 私网 / 保留地址（${parsed.hostname}）`);
    return null;
  }
  return { remoteUrl: url, remoteName: decodeURIComponent(parsed.pathname.split('/').pop() || '') };
}

/**
 * 远端归档的本地对照物：同目录 `packs/<文件名>`。
 *
 * 仓库里的远端 `index.json` 与它引用的 zip 放在一起，所以发布前能在本地把
 * sha256 真算一遍 —— 只看 URL 格式是对的、摘要却是旧的，正是最容易犯的错。
 * 本地没有同名文件时（比如指向别人的 CDN）跳过摘要比对并给出警告，不判失败：
 * 网关下载后仍会强制比对，这里只是发布前的便利检查。
 */
function remoteLocalTwin(root, remoteName) {
  if (!remoteName || remoteName.includes('/') || remoteName.includes('\\')) return null;
  const candidate = join(root, 'packs', remoteName);
  return existsSync(candidate) && statSync(candidate).isFile() ? candidate : null;
}

// ── 定时任务脚本包（target: task-script）──────────────────────
//
// 与网关同序：先按包体形状判类型（looks_like_task_plugin_zip），再解单文件头部
// （parse_single_file），最后跑规范化校验（validate_and_normalize_plugin）。

const TASK_SLUG = /^[a-z][a-z0-9-]{0,63}$/;
const TASK_IDENT = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const TASK_RESERVED_KEYS = ['__proto__', 'prototype', 'constructor', 'signal'];
const TASK_FIELD_TYPES = ['text', 'password', 'textarea', 'number', 'switch', 'select', 'segmented', 'multiselect'];
const TASK_OPTION_TYPES = ['select', 'segmented', 'multiselect'];
const TASK_VARIANTS = ['default', 'outline', 'destructive'];

const shortName = (name) => name.replace(/\\/g, '/').split('/').pop() ?? name;
const charLength = (text) => [...text].length;

/** 目录条目自带的任务包提示（官方目录的形状是 category / platforms[].target）。 */
function entryLooksLikeTask(entry) {
  if (entry?.category === 'scheduled_task' || entry?.target === TASK_SCRIPT_TARGET) return true;
  return Array.isArray(entry?.platforms)
    && entry.platforms.some((item) => item?.target === TASK_SCRIPT_TARGET);
}

/**
 * 包形态判定 —— 逐条镜像 `looks_like_task_plugin_zip`。
 *
 * 这条判据决定网关走哪条安装链路，所以不能放宽成「有 script.js 就算」：
 * 体积超 2 MiB、条目超 128、路径不安全、pack.json / 脚本不止一个，都会让它
 * 返回 false（网关于是按 wasm 包处理并拒装）。返回 'unknown' 只表示这里读不了
 * 这个 zip（后续 wasm 分支会报出真正的错误）。
 */
function detectPackKind(bytes, label) {
  if (bytes.length === 0 || bytes.length > MAX_TASK_PACK_BYTES) return 'wasm';
  let zip;
  try {
    zip = readZip(bytes, label);
  } catch {
    return 'unknown';
  }
  if (zip.entries.length === 0 || zip.entries.length > MAX_TASK_ZIP_ENTRIES) return 'wasm';
  let packRaw = null;
  let packCount = 0;
  let scriptHead = null;
  let scriptCount = 0;
  for (const item of zip.entries) {
    const name = item.name.replace(/\\/g, '/');
    if (name.endsWith('/')) continue; // 目录条目
    if (name.includes('..') || name.startsWith('/')) return 'wasm';
    const short = shortName(name);
    try {
      if (short === 'pack.json') {
        packCount += 1;
        if (packCount > 1) return 'wasm';
        packRaw = zip.readEntry(item).subarray(0, MAX_TASK_PACK_JSON).toString('utf8');
      } else if (short === 'script.js' || short === 'plugin.js') {
        scriptCount += 1;
        if (scriptCount > 1) return 'wasm';
        scriptHead = zip.readEntry(item).subarray(0, MAX_TASK_SNIFF).toString('utf8');
      }
    } catch {
      return 'unknown';
    }
  }
  if (packRaw !== null) {
    try {
      const manifest = JSON.parse(packRaw);
      const isTask = manifest?.target === TASK_SCRIPT_TARGET
        || manifest?.category === 'scheduled_task';
      return isTask ? 'task-script' : 'wasm';
    } catch {
      return 'wasm';
    }
  }
  return scriptHead !== null && scriptHead.includes(TASK_HEADER_MARKER) ? 'task-script' : 'wasm';
}

/** 被体积 / 条目上限挡回 wasm 分支时，把真实意图捞出来给一条能改对的错误。 */
function peekTaskManifest(bytes, label) {
  let zip;
  try {
    zip = readZip(bytes, label);
  } catch {
    return null;
  }
  const hit = zip.entries.find((item) => !item.name.endsWith('/') && shortName(item.name) === 'pack.json');
  if (!hit) return null;
  try {
    const manifest = JSON.parse(zip.readEntry(hit).subarray(0, MAX_TASK_PACK_JSON).toString('utf8'));
    const isTask = manifest?.target === TASK_SCRIPT_TARGET
      || manifest?.category === 'scheduled_task';
    return isTask ? manifest : null;
  } catch {
    return null;
  }
}

/** 域名白名单项规范化 —— 镜像 `types.rs::normalize_domain`。 */
function normalizeDomain(raw) {
  let text = String(raw).trim().toLowerCase();
  if (text === '') return { error: '域名不能为空' };
  if (text === '*') return { domain: '*' };
  text = text.replace(/^https?:\/\//, '');
  text = text.split('/')[0].split(':')[0];
  const wildcard = text.startsWith('*.');
  const host = wildcard ? text.slice(2) : text;
  const valid = host !== ''
    && host.includes('.')
    && host.length <= 253
    && host !== 'localhost'
    && !host.endsWith('.local')
    && /^[a-z0-9.-]+$/.test(host);
  return valid ? { domain: text } : { error: `无效域名白名单项：${raw}` };
}

/** 5 段 Cron 形状检查（`cron_schedule.rs::validate_cron` 的静态镜像；完整语义由 croner 在安装时判）。 */
function checkCron(raw) {
  const normalized = raw.trim().split(/\s+/).filter(Boolean).join(' ');
  const parts = normalized === '' ? [] : normalized.split(' ');
  if (parts.length !== 5) {
    return { error: `定时计划必须是 5 段 Cron（分 时 日 月 周），当前 ${parts.length} 段：${JSON.stringify(raw)}` };
  }
  for (const part of parts) {
    if (!/^[0-9A-Za-z*,\/?#LW-]+$/.test(part)) return { error: `Cron 段「${part}」含非法字符` };
  }
  return { cron: normalized };
}

/** IANA 时区检查（`cron_schedule.rs::validate_timezone`；用 ICU 的时区库核对名字）。 */
function checkTimezone(raw) {
  const name = raw.trim() === '' ? DEFAULT_TASK_TIMEZONE : raw.trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return { timezone: name };
  } catch {
    return { error: `无效时区：${name}` };
  }
}

/** 单文件头部解析 —— 镜像 `types.rs::parse_single_file` 的取块方式。 */
function parseTaskHeader(text, label) {
  const start = text.indexOf('/*');
  if (start < 0) {
    fail(`${label}: 脚本里找不到头部声明块（必须以 /* ${TASK_HEADER_MARKER} 开头）`);
    return null;
  }
  const after = text.slice(start + 2);
  const end = after.indexOf('*/');
  if (end < 0) {
    fail(`${label}: 头部声明块没有闭合（缺 */）`);
    return null;
  }
  const block = after.slice(0, end).trim();
  if (!block.startsWith(TASK_HEADER_MARKER)) {
    fail(`${label}: 头部声明块必须以 ${TASK_HEADER_MARKER} 开头（当前开头是「${block.slice(0, 24)}…」）`);
    return null;
  }
  let meta;
  try {
    meta = JSON.parse(block.slice(TASK_HEADER_MARKER.length).trim());
  } catch (problem) {
    fail(`${label}: 头部声明 JSON 格式有误（${problem.message}）`);
    return null;
  }
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
    fail(`${label}: 头部声明必须是 JSON 对象`);
    return null;
  }
  return { meta, body: after.slice(end + 2).replace(/^\s+/, '') };
}

/**
 * 校验一个 task-script 包。
 *
 * 刻意**不做**这些 wasm 检查：protocol / providers / entry["wasm32-unknown-unknown"]
 * / wasm.json / 目录 permissions ⊇ requires。定时任务包的能力声明在脚本头部，
 * 由「定时任务」页逐项展示与开关（见 README §12.4）。
 */
function checkTaskPack(entry, zipBytes, label, zip) {
  const files = zip.entries.filter((item) => !item.name.endsWith('/'));

  for (const item of zip.entries) {
    const name = item.name.replace(/\\/g, '/');
    if (name.startsWith('/') || name.includes('..')) {
      fail(`${label}: zip 条目路径不安全（${item.name}）—— 网关遇到 .. 或以 / 开头会直接拒装`);
    }
  }
  const names = files.map((item) => item.name);
  if (new Set(names).size !== names.length) fail(`${label}: zip 里有重名条目`);

  const packFiles = files.filter((item) => shortName(item.name) === 'pack.json');
  if (packFiles.length > 1) {
    fail(`${label}: 包里有 ${packFiles.length} 个 pack.json —— 网关的包形态判定会放弃，随后按 wasm 包拒装`);
    return null;
  }
  const scriptFiles = files.filter((item) => /^(?:script|plugin)\.js$/.test(shortName(item.name)));
  if (scriptFiles.length > 1) {
    fail(`${label}: 包里有 ${scriptFiles.length} 个 script.js / plugin.js —— 网关无法判定入口`);
    return null;
  }

  // pack.json 用宽松解析：网关这一支走 serde_json（重复键取最后一个），不用
  // declaration::parse_object 那套严格解析器，这里跟着放宽，免得拦下网关能装的包。
  let manifest = null;
  if (packFiles.length === 1) {
    if (packFiles[0].size > MAX_TASK_PACK_JSON) {
      fail(`${label}: pack.json 超过 128 KiB —— 网关按 128 KiB 截断读取，后面会解析失败`);
    }
    let raw;
    try {
      raw = zip.readEntry(packFiles[0]).subarray(0, MAX_TASK_PACK_JSON).toString('utf8');
    } catch (problem) {
      fail(`${label}: pack.json 解不开（${problem.message}）`);
      return null;
    }
    try {
      manifest = JSON.parse(raw);
    } catch (problem) {
      fail(`${label}: pack.json 不是合法 JSON（${problem.message}）`);
      return null;
    }
    if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
      fail(`${label}: pack.json 必须是 JSON 对象`);
      return null;
    }
  }

  const declaredEntry = typeof manifest?.entry === 'string' ? manifest.entry.trim() : '';
  let scriptFile = scriptFiles[0] ?? null;
  if (!scriptFile && declaredEntry !== '') {
    scriptFile = files.find((item) => item.name === declaredEntry) ?? null;
  }
  if (!scriptFile) {
    fail(`${label}: 包里没有 script.js / plugin.js —— 网关按文件名找入口，缺了直接拒装`);
    return null;
  }
  if (declaredEntry !== '' && declaredEntry !== scriptFile.name) {
    warn(`${label}: pack.json 的 entry（${declaredEntry}）不是网关实际读取的脚本（${scriptFile.name}）—— 网关只认 script.js / plugin.js`);
  }
  if (scriptFile.name !== shortName(scriptFile.name)) {
    warn(`${label}: 入口在子目录里（${scriptFile.name}）—— 网关按文件名仍找得到，但 verify-task-plugin.py 期望它在 zip 根目录`);
  }

  let scriptBytes;
  try {
    scriptBytes = zip.readEntry(scriptFile);
  } catch (problem) {
    fail(`${label}: ${scriptFile.name} 解不开（${problem.message}）`);
    return null;
  }
  if (scriptBytes.length > MAX_TASK_SCRIPT + 64 * 1024) {
    fail(`${label}: ${scriptFile.name} 超过 ${MAX_TASK_SCRIPT / 1024} KiB + 头部余量（${scriptBytes.length} 字节），导入读取会被截断`);
    return null;
  }
  let scriptText;
  try {
    scriptText = new TextDecoder('utf-8', { fatal: true }).decode(scriptBytes);
  } catch {
    fail(`${label}: ${scriptFile.name} 不是合法 UTF-8（网关 read_to_string 会失败）`);
    return null;
  }

  const header = parseTaskHeader(scriptText, label);
  if (!header) return null;
  const { meta, body } = header;

  // ── types.rs::validate_and_normalize_plugin ────────────────
  const rawId = typeof meta.id === 'string' ? meta.id : '';
  const id = rawId.trim().toLowerCase();
  if (!TASK_SLUG.test(id)) {
    fail(`${label}: 脚本头部 id「${rawId}」不合法（小写字母开头，仅含小写字母、数字与短横线，1–64 字符）`);
  } else if (id !== rawId) {
    warn(`${label}: 脚本头部 id 会被规范化成「${id}」（网关安装时自动转小写）`);
  }
  if (typeof meta.name !== 'string' || meta.name.trim() === '') fail(`${label}: 脚本头部缺 name`);
  else if (charLength(meta.name.trim()) > 100) warn(`${label}: name 超过 100 字符，会被截断`);
  if (typeof meta.version === 'string' && charLength(meta.version.trim()) > 40) {
    fail(`${label}: 脚本头部 version 超过 40 字符`);
  }
  const version = typeof meta.version === 'string' && meta.version.trim() !== ''
    ? meta.version.trim()
    : '0.1.0';
  if (typeof meta.description === 'string' && charLength(meta.description) > 2000) {
    warn(`${label}: description 超过 2000 字符，会被截断`);
  }
  if (Buffer.byteLength(body, 'utf8') > MAX_TASK_SCRIPT) {
    fail(`${label}: 头部声明之外的脚本体超过 ${MAX_TASK_SCRIPT / 1024} KiB 上限`);
  }

  const cron = checkCron(typeof meta.defaultCron === 'string' ? meta.defaultCron : '0 9 * * *');
  if (cron.error) fail(`${label}: ${cron.error}`);
  else if (cron.cron !== meta.defaultCron) warn(`${label}: defaultCron 的白空格会被规范化成「${cron.cron}」`);
  const timezone = checkTimezone(typeof meta.defaultTimezone === 'string' ? meta.defaultTimezone : DEFAULT_TASK_TIMEZONE);
  if (timezone.error) fail(`${label}: ${timezone.error}`);
  if (meta.defaultTimeout !== undefined) {
    const timeout = meta.defaultTimeout;
    if (typeof timeout !== 'number' || !Number.isInteger(timeout)) {
      warn(`${label}: defaultTimeout 不是整数（${JSON.stringify(timeout)}），网关会当作 30`);
    } else if (timeout < 1 || timeout > 300) {
      fail(`${label}: defaultTimeout 必须在 1–300 秒之间（当前 ${timeout}）`);
    }
  }

  const permissionsRaw = meta.permissions;
  const permissions = permissionsRaw && typeof permissionsRaw === 'object' && !Array.isArray(permissionsRaw)
    ? permissionsRaw
    : {};
  if (permissionsRaw !== undefined && permissions !== permissionsRaw) {
    warn(`${label}: permissions 不是对象，网关会忽略整个权限块`);
  }

  if (permissions.domains !== undefined && !Array.isArray(permissions.domains)) {
    fail(`${label}: permissions.domains 必须是数组`);
  }
  const domainSource = Array.isArray(permissions.domains)
    ? permissions.domains
    : (Array.isArray(meta.domains) ? meta.domains : []);
  if (domainSource.length > MAX_TASK_DOMAINS) {
    fail(`${label}: permissions.domains 超过 ${MAX_TASK_DOMAINS} 项（当前 ${domainSource.length}）`);
  }
  const domains = [];
  for (const raw of domainSource) {
    if (typeof raw !== 'string') {
      fail(`${label}: permissions.domains 里有非字符串项（${JSON.stringify(raw)}）—— 网关会静默丢弃，作者多半写错了`);
      continue;
    }
    const normalized = normalizeDomain(raw);
    if (normalized.error) fail(`${label}: ${normalized.error}`);
    else if (!domains.includes(normalized.domain)) domains.push(normalized.domain);
  }

  const notifyKey = permissions.notify !== undefined ? 'permissions.notify' : (meta.declaresNotify !== undefined ? 'declaresNotify' : '');
  const notifyValue = permissions.notify !== undefined ? permissions.notify : meta.declaresNotify;
  if (notifyKey !== '' && typeof notifyValue !== 'boolean') {
    fail(`${label}: ${notifyKey} 必须是布尔（当前 ${JSON.stringify(notifyValue)}）—— 网关按 false 处理`);
  }
  const captchaValue = permissions.captcha !== undefined ? permissions.captcha : meta.declaresCaptcha;
  if (captchaValue !== undefined && typeof captchaValue !== 'boolean') {
    warn(`${label}: permissions.captcha 不是布尔，网关按 false 处理`);
  }

  const fields = Array.isArray(meta.fields) ? meta.fields : [];
  if (meta.fields !== undefined && !Array.isArray(meta.fields)) fail(`${label}: fields 必须是数组`);
  if (fields.length > MAX_TASK_FIELDS) fail(`${label}: fields 超过 ${MAX_TASK_FIELDS} 项`);
  const fieldKeys = new Set();
  const pendingWhen = [];
  fields.forEach((field, index) => {
    const at = `${label}/fields[${index}]`;
    if (field === null || typeof field !== 'object' || Array.isArray(field)) {
      fail(`${at}: 不是对象`);
      return;
    }
    const key = typeof field.key === 'string' ? field.key.trim() : '';
    if (!TASK_IDENT.test(key) || TASK_RESERVED_KEYS.includes(key)) {
      fail(`${at}: key「${key}」不合法（首字符字母或 _，仅含字母数字与 _ -，长度 1–64，且不能用 ${TASK_RESERVED_KEYS.join(' / ')}）`);
    } else if (fieldKeys.has(key)) {
      fail(`${at}: key「${key}」重复`);
    } else {
      fieldKeys.add(key);
    }
    if (!TASK_FIELD_TYPES.includes(field.type)) {
      fail(`${at}: type「${field.type}」不在 ${TASK_FIELD_TYPES.join(' / ')} 里`);
    }
    if (TASK_OPTION_TYPES.includes(field.type)) {
      const options = Array.isArray(field.options) ? field.options : [];
      if (options.length === 0) fail(`${at}: ${field.type} 至少需要一个选项`);
      const seen = new Set();
      for (const option of options) {
        const value = typeof option?.value === 'string' ? option.value.trim() : '';
        if (value === '') fail(`${at}: 选项 value 不能为空`);
        else if (seen.has(value)) fail(`${at}: 选项 value「${value}」重复`);
        else seen.add(value);
      }
    }
    if (field.when !== undefined && field.when !== null) {
      pendingWhen.push({ at, key: typeof field.when?.key === 'string' ? field.when.key : '' });
    }
  });
  for (const item of pendingWhen) {
    if (!fieldKeys.has(item.key)) fail(`${item.at}: 联动条件引用了不存在的字段「${item.key}」`);
  }

  const actions = Array.isArray(meta.actions) ? meta.actions : [];
  if (meta.actions !== undefined && !Array.isArray(meta.actions)) fail(`${label}: actions 必须是数组`);
  if (actions.length > MAX_TASK_ACTIONS) fail(`${label}: actions 超过 ${MAX_TASK_ACTIONS} 项`);
  const actionIds = new Set();
  actions.forEach((action, index) => {
    const at = `${label}/actions[${index}]`;
    if (action === null || typeof action !== 'object' || Array.isArray(action)) {
      fail(`${at}: 不是对象`);
      return;
    }
    const actionId = typeof action.id === 'string' ? action.id.trim() : '';
    if (!TASK_IDENT.test(actionId) || TASK_RESERVED_KEYS.includes(actionId)) {
      fail(`${at}: id「${actionId}」不合法`);
    } else if (actionIds.has(actionId)) {
      fail(`${at}: id「${actionId}」重复`);
    } else {
      actionIds.add(actionId);
    }
    if (action.variant !== undefined && !TASK_VARIANTS.includes(action.variant)) {
      warn(`${at}: variant「${action.variant}」不认识，网关会改成 outline`);
    }
    if (action.placement !== undefined && action.placement !== 'inline' && action.placement !== 'footer') {
      warn(`${at}: placement「${action.placement}」不认识，网关会改成 footer`);
    }
  });

  const statusFields = Array.isArray(meta.statusFields) ? meta.statusFields : [];
  if (meta.statusFields !== undefined && !Array.isArray(meta.statusFields)) {
    fail(`${label}: statusFields 必须是数组`);
  }
  if (statusFields.length > MAX_TASK_STATUS_FIELDS) {
    fail(`${label}: statusFields 超过 ${MAX_TASK_STATUS_FIELDS} 项`);
  }
  const statusKeys = new Set();
  statusFields.forEach((field, index) => {
    const at = `${label}/statusFields[${index}]`;
    const key = typeof field?.key === 'string' ? field.key.trim() : '';
    if (!TASK_IDENT.test(key)) fail(`${at}: key「${key}」不合法`);
    else if (statusKeys.has(key)) fail(`${at}: key「${key}」重复`);
    else statusKeys.add(key);
  });

  // ── pack.json ↔ 脚本头部 ↔ 目录条目 ────────────────────────
  if (manifest) {
    const manifestId = typeof manifest.id === 'string' ? manifest.id.trim() : '';
    if (manifestId !== '' && manifestId.toLowerCase() !== id) {
      fail(`${label}: pack.json 的 id（${manifestId}）与脚本头部（${id}）不一致 —— 解包阶段会直接拒装`);
    }
    const manifestVersion = typeof manifest.version === 'string' ? manifest.version.trim() : '';
    if (manifestVersion !== '' && manifestVersion !== version) {
      fail(`${label}: pack.json 的 version（${manifestVersion}）与脚本头部（${version}）不一致 —— 解包阶段会直接拒装`);
    }
    if (manifest.homepage !== undefined) {
      const homepage = typeof manifest.homepage === 'string' ? manifest.homepage.trim() : '';
      if (!homepage.startsWith('https://')) warn(`${label}: pack.json 的 homepage 不是 https:// 开头，网关会丢弃`);
    }
    if (manifest.signature !== undefined && manifest.signature !== null) {
      warn(`${label}: pack.json 自带 signature —— 安装时会强制验签，本脚本不验签（见 README）`);
    }
    if (manifest.permissions !== undefined) {
      const listed = Array.isArray(manifest.permissions) ? manifest.permissions : null;
      if (!listed || listed.some((item) => typeof item !== 'string')) {
        fail(`${label}: pack.json 的 permissions 必须是字符串数组（这一栏是给人读的权限说明，不是能力名）`);
      } else if (listed.length > 0) {
        console.log(`  · pack.json permissions（人读）：${listed.join('、')}`);
      }
    }
  }
  if (id !== entry.id) {
    fail(`${label}: 脚本头部 id（${id}）与目录条目（${entry.id}）不一致`);
  }
  if (version !== entry.version) {
    fail(`${label}: 脚本头部 version（${version}）与目录条目（${entry.version}）不一致`);
  }

  return {
    entry: scriptFile.name,
    domains: domains.length,
    notify: notifyValue === true,
    fields: fields.length,
    actions: actions.length,
    statusFields: statusFields.length,
  };
}

function checkWasmPack(entry, root, zipBytes, label) {
  const zip = readZip(zipBytes, label);
  const names = zip.entries.map((item) => item.name);
  if (new Set(names).size !== names.length) fail(`${label}: zip 里有重名条目`);
  for (const name of names) {
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) {
      fail(`${label}: zip 条目路径越界（${name}）`);
    }
    if (name.toLowerCase() === 'pack.json' && name !== 'pack.json') fail(`${label}: ${name} 与 pack.json 大小写冲突`);
    if (name.toLowerCase() === 'wasm.json' && name !== 'wasm.json') fail(`${label}: ${name} 与 wasm.json 大小写冲突`);
  }

  const find = (name) => zip.entries.find((item) => item.name === name);
  const read = (name) => zip.readEntry(find(name));

  const packEntry = find('pack.json');
  if (!packEntry) {
    fail(`${label}: 缺 pack.json`);
    return;
  }
  if (packEntry.size > MAX_PACK_JSON) fail(`${label}: pack.json 超过 64 KiB`);
  const pack = parseStrict(read('pack.json').toString('utf8'), `${label}/pack.json`);

  if (pack.id !== entry.id) fail(`${label}: pack.json 的 id（${pack.id}）与目录条目（${entry.id}）不一致`);
  if (pack.version !== entry.version) fail(`${label}: pack.json 的 version（${pack.version}）与目录条目（${entry.version}）不一致`);
  if (pack.protocol !== PROTOCOL_VERSION) fail(`${label}: pack.json 的 protocol 必须是 ${PROTOCOL_VERSION}（当前 ${pack.protocol}）`);
  if (typeof pack.name !== 'string' || pack.name.trim() === '') warn(`${label}: pack.json 缺 name`);
  if (!Array.isArray(pack.providers) || pack.providers.length !== 1) {
    fail(`${label}: wasm 包必须只声明一个 provider（当前 ${Array.isArray(pack.providers) ? pack.providers.length : '缺'}）`);
  }
  for (const provider of Array.isArray(pack.providers) ? pack.providers : []) {
    const id = provider?.id;
    if (typeof id !== 'string' || id.trim() === '') {
      fail(`${label}: provider 缺 id`);
      continue;
    }
    if (BUILTIN_SUBSCRIPTION_IDS.includes(id) || BUILTIN_CHANNEL_IDS.includes(id) || id.startsWith('custom-')) {
      warn(`${label}: provider「${id}」是内置通道/订阅身份，未签名包声明它会被标成不可用`);
    }
  }
  if (pack.ui !== undefined && (!Array.isArray(pack.ui) || pack.ui.length > 0)) {
    fail(`${label}: wasm 包不能携带 ui 页面`);
  }
  if (names.some((name) => name === 'ui' || name.startsWith('ui/'))) fail(`${label}: wasm 包里不能有 ui/ 目录`);
  if (pack.signature !== undefined && pack.signature !== null) {
    warn(`${label}: pack.json 自带 signature —— 安装时会强制验签，本脚本不验签（见 README）`);
  }

  const entryPath = pack.entry?.[WASM_TARGET];
  if (typeof entryPath !== 'string' || entryPath === '') {
    fail(`${label}: pack.json 缺 entry["${WASM_TARGET}"]`);
    return;
  }
  if (!entryPath.endsWith('.wasm')) fail(`${label}: wasm 入口必须以 .wasm 结尾（${entryPath}）`);
  if (isAbsolute(entryPath) || entryPath.split('/').includes('..')) fail(`${label}: 入口路径越界（${entryPath}）`);
  const module = find(entryPath);
  if (!module) {
    fail(`${label}: 包里没有入口 ${entryPath}`);
    return;
  }
  if (module.size > MAX_WASM_ENTRY) fail(`${label}: ${entryPath} 超过 16 MiB`);

  const moduleBytes = read(entryPath);
  if (moduleBytes.length < 8 || moduleBytes.readUInt32BE(0) !== 0x0061736d) {
    warn(`${label}: ${entryPath} 不是合法的 wasm 模块头（prepare 不检查，激活阶段会失败）`);
  } else if (moduleBytes.readUInt32LE(4) !== 1) {
    warn(`${label}: ${entryPath} 的 wasm 版本不是 1`);
  }

  const wasmEntry = find('wasm.json');
  if (!wasmEntry) {
    warn(`${label}: 缺 wasm.json —— wasm 包必须带权限清单（安装会失败）`);
    return;
  }
  if (wasmEntry.size > MAX_WASM_JSON) fail(`${label}: wasm.json 超过 32 KiB`);
  const permissions = parseStrict(read('wasm.json').toString('utf8'), `${label}/wasm.json`);
  if (permissions.abi !== WASM_ABI) fail(`${label}: wasm.json 的 abi 必须是 ${WASM_ABI}（当前 ${permissions.abi}）`);
  if (!Array.isArray(permissions.requires)) fail(`${label}: wasm.json 的 requires 必须是数组`);
  const requires = Array.isArray(permissions.requires) ? permissions.requires : [];
  for (const capability of requires) {
    if (typeof capability !== 'string' || !CAPABILITY_SHAPE.test(capability)) {
      fail(`${label}: requires 里的「${capability}」不像能力名（形如 http.v1 / clock.v1）`);
    }
  }
  const declared = new Set(entry.permissions);
  const missing = requires.filter((capability) => !declared.has(capability));
  if (missing.length > 0) {
    fail(`${label}: 目录 permissions 少于包内 requires，安装会被拒；缺 ${missing.join('、')}`);
  }
  if (!Array.isArray(permissions.origins)) fail(`${label}: wasm.json 的 origins 必须是数组`);
  const origins = Array.isArray(permissions.origins) ? permissions.origins : [];
  if (origins.length > MAX_ORIGINS) fail(`${label}: origins 超过 ${MAX_ORIGINS} 条`);
  for (const origin of origins) {
    let url;
    try {
      url = new URL(origin);
    } catch {
      fail(`${label}: origins 里的「${origin}」不是合法 URL`);
      continue;
    }
    const normalized = /^https:\/\/[^/?#]+$/.test(origin) && url.origin === origin;
    if (!normalized) fail(`${label}: origins 必须是规范化的 https 来源（如 https://api.example.com，当前 ${origin}）`);
  }

  return { files: names, requires };
}

// ── 主流程 ────────────────────────────────────────────────────

function main() {
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    console.error(`校验失败：目录不存在 ${target}`);
    process.exit(1);
  }
  const root = target;
  const indexFile = join(root, 'index.json');
  if (!existsSync(indexFile)) {
    console.error(`校验失败：缺 index.json（${indexFile}）`);
    process.exit(1);
  }

  const index = readJson(indexFile, 'index.json');
  if (!index) {
    report();
    return;
  }
  if (!Array.isArray(index.plugins)) {
    fail('index.json: 缺 plugins 数组（网关会按空目录处理）');
    report();
    return;
  }
  const extras = Object.keys(index).filter((key) => key !== 'plugins');
  if (extras.length > 0) warn(`index.json: 顶层多余字段会被忽略（${extras.join('、')}）`);

  console.log(`目录源：${root}`);
  console.log(`条目：${index.plugins.length}`);

  const seen = new Set();
  index.plugins.forEach((raw, position) => {
    const label = `index.json plugins[${position}]`;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      fail(`${label}: 不是对象`);
      return;
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (id === '') {
      fail(`${label}: 缺 id（网关会静默跳过这一条）`);
      return;
    }
    const name = `${id}`;
    console.log(`\n[${position + 1}/${index.plugins.length}] ${name}`);

    if (id.length > 128 || !PACK_ID.test(id)) {
      fail(`${name}: id 只能是小写字母、数字和连字符，且不超过 128 字符`);
    }
    if (seen.has(id)) fail(`${name}: id 重复（网关只保留第一条）`);
    seen.add(id);

    const version = typeof raw.version === 'string' ? raw.version.trim() : '';
    if (version === '') fail(`${name}: 缺 version`);
    else if (!SEMVER.test(version)) fail(`${name}: version 不是语义化版本（${version}）`);

    for (const field of ['name', 'summary', 'readme']) {
      if (raw[field] !== undefined && typeof raw[field] !== 'string') fail(`${name}: ${field} 必须是字符串`);
    }
    if (raw.signature !== undefined && raw.signature !== null && raw.signature !== '') {
      if (typeof raw.signature !== 'string') fail(`${name}: signature 必须是字符串`);
      else warn(`${name}: 目录声明了 signature —— 安装时会强制验签，本脚本不验签`);
    }

    const permissions = raw.permissions ?? [];
    if (!Array.isArray(permissions) || permissions.some((item) => typeof item !== 'string')) {
      fail(`${name}: permissions 必须是字符串数组`);
    }
    const declared = (Array.isArray(permissions) ? permissions : []).filter((item) => typeof item === 'string');
    // 能力名对账只对 wasm 包成立：task-script 包的 permissions 是给人读的权限说明
    // （如「发送系统通知」），真实能力声明在脚本头部。所以这一步推迟到包形态判定之后；
    // 归档读不到（判不出形态）时降级成提醒 —— 那时没有依据判它是 wasm 包。
    const checkCapabilityNames = (strict) => {
      for (const capability of declared) {
        if (CAPABILITY_SHAPE.test(capability)) continue;
        if (strict) fail(`${name}: permissions 里的「${capability}」不像能力名`);
        else warn(`${name}: permissions 里的「${capability}」不像能力名（归档读不到，包形态未判定，先按提醒）`);
      }
    };
    const taskHint = entryLooksLikeTask(raw);

    const sha = typeof raw.sha256 === 'string' ? raw.sha256.trim() : '';
    if (sha === '') fail(`${name}: 缺 sha256`);
    else if (!SHA256_HEX.test(sha)) {
      if (/^[0-9a-fA-F]{64}$/.test(sha)) warn(`${name}: sha256 是大写 —— 网关会转小写后比对，建议直接写小写`);
      else fail(`${name}: sha256 必须是 64 位十六进制（当前 ${sha}）`);
    }

    // 归档这一步失败不短路：sha256 格式与包结构仍要各自报出，否则一次只暴露
    // 一个问题，改完再跑又冒出下一个。
    const archive = typeof raw.archive === 'string' ? raw.archive : '';
    const resolvedArchive = resolveArchive(root, archive, name);
    if (!resolvedArchive) {
      console.log('  · 归档不可用，跳过包结构检查');
      if (taskHint) warn(`${name}: 目录条目像定时任务包（category / target），但归档不可用，未做能力名对账`);
      else checkCapabilityNames(false);
      return;
    }
    let archivePath = resolvedArchive.localPath;
    if (!archivePath) {
      // 远端形态：同目录 packs/ 里有同名文件就本地核对摘要与包结构（发布前最有价值
      // 的那一步）；没有就只做地址检查，并明确说「摘要留给网关下载后验」。
      archivePath = remoteLocalTwin(root, resolvedArchive.remoteName);
      if (!archivePath) {
        console.log(`  ✓ archive ${archive}（远端地址；本地无同名包，摘要交由网关下载后校验）`);
        if (taskHint) warn(`${name}: 目录条目像定时任务包（category / target），但本地无同名包，未做能力名对账`);
        else checkCapabilityNames(false);
        return;
      }
    }
    if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
      fail(`${name}: 找不到归档 ${archive}`);
      console.log('  · 归档不存在，跳过包结构检查');
      if (!taskHint) checkCapabilityNames(false);
      return;
    }
    const bytes = readFileSync(archivePath);
    if (bytes.length > MAX_PACK_BYTES) fail(`${name}: 归档超过 24 MiB（${bytes.length} 字节）`);
    const actual = sha256(bytes);
    if (SHA256_HEX.test(sha) && actual !== sha.toLowerCase()) {
      fail(`${name}: sha256 与归档不一致（登记 ${short(sha.toLowerCase())}，实际 ${short(actual)}）`);
    }
    console.log(`  ✓ archive ${archive}（${bytes.length} 字节，sha256 ${short(actual)}）`);

    // 按包体形状分流：判据与网关同一套（looks_like_task_plugin_zip），不是靠目录
    // 字段猜。wasm 包后面那条路径保持原样。
    const kind = detectPackKind(bytes, name);
    try {
      if (kind === 'task-script') {
        if (declared.length > 0) {
          console.log(`  · 目录 permissions（人读，不做能力对账）：${declared.join('、')}`);
        }
        const info = checkTaskPack({ id, version }, bytes, name, readZip(bytes, name));
        if (info) {
          console.log(`  ✓ 包结构 task-script：pack.json + ${info.entry}（域名 ${info.domains} 项 / notify ${info.notify} / 输入项 ${info.fields} / 按钮 ${info.actions} / 状态指标 ${info.statusFields}）`);
          console.log(`  ✓ 脚本头部 / pack.json / 目录条目三方一致，不做 wasm 权限对账`);
        }
      } else {
        const mislabeled = peekTaskManifest(bytes, name);
        if (mislabeled) {
          // 声明是定时任务包，却被体积 / 条目上限挡在判定之外 —— 网关会退回 wasm
          // 校验并拒装，所以这里给一条能直接改对的错误，不报一串 wasm 字段缺失。
          fail(`${name}: 包声明 target/category 为定时任务包，但体积或条目数超出 2 MiB / ${MAX_TASK_ZIP_ENTRIES} 上限 —— 网关会按 wasm 包处理并拒绝安装`);
        } else {
          checkCapabilityNames(true);
          const info = checkWasmPack({ id, version, permissions: declared }, root, bytes, name);
          if (info) console.log(`  ✓ 包结构 ${info.files.join(' + ')}`);
          console.log(`  ✓ pack.json / wasm.json 字段与权限对账`);
        }
      }
    } catch (problem) {
      fail(problem.message);
    }
  });

  report();
}

function report() {
  for (const message of warnings) console.log(`  ⚠ ${message}`);
  if (errors.length === 0) {
    console.log(`\nOK：全部通过（警告 ${warnings.length} 条）`);
    process.exit(0);
  }
  console.log(`\n失败：${errors.length} 个问题`);
  for (const message of errors) console.log(`  ✗ ${message}`);
  process.exit(1);
}

main();