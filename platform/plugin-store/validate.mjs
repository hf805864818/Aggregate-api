#!/usr/bin/env node
// 插件商店本地目录源校验器。
//
// 它检查的是**网关真正会检查的东西**（判据来自
// desktop-tauri/src-tauri/server/src/server/core/plugin_host/）：
//
//   store.rs   目录条目：id / version / archive / sha256 必填，id 只允许小写字母
//              数字连字符，sha256 必须 64 位小写十六进制，archive 必须落在商店
//              目录内且不含 ..
//   store.rs   read_archive：归档 sha256 必须等于登记值，归档 ≤ 24 MiB
//   install.rs validate_manifest：protocol 等于网关协议版本、providers 非空、
//              entry 必须是相对路径且不越界
//   wasm/manifest.rs：wasm 包必须只有一个 provider 与一个 wasm32-unknown-unknown
//              入口、入口以 .wasm 结尾、abi 等于 1、requires 必须是已知能力名、
//              origins 必须是规范化 https 来源、不能携带 ui/
//   store.rs   ensure_catalog_covers_pack：目录 permissions 必须是包内 requires
//              的超集（只允许目录多报）
//
// 用法：
//   node platform/plugin-store/validate.mjs              # 校验 example/
//   node platform/plugin-store/validate.mjs <目录>        # 校验别的目录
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
const short = (digest) => `${digest.slice(0, 12)}…`;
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

function resolveArchive(root, archive, label) {
  if (archive.trim() === '') {
    fail(`${label}: archive 为空`);
    return null;
  }
  if (isAbsolute(archive) || /^[A-Za-z]:/.test(archive)) {
    fail(`${label}: archive 必须是相对商店目录的路径（当前 ${archive}）`);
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
  return absolute;
}

function checkPack(entry, root, zipBytes, label) {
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
    for (const capability of declared) {
      if (!CAPABILITY_SHAPE.test(capability)) fail(`${name}: permissions 里的「${capability}」不像能力名`);
    }

    const sha = typeof raw.sha256 === 'string' ? raw.sha256.trim() : '';
    if (sha === '') fail(`${name}: 缺 sha256`);
    else if (!SHA256_HEX.test(sha)) {
      if (/^[0-9a-fA-F]{64}$/.test(sha)) warn(`${name}: sha256 是大写 —— 网关会转小写后比对，建议直接写小写`);
      else fail(`${name}: sha256 必须是 64 位十六进制（当前 ${sha}）`);
    }

    // 归档这一步失败不短路：sha256 格式与包结构仍要各自报出，否则一次只暴露
    // 一个问题，改完再跑又冒出下一个。
    const archive = typeof raw.archive === 'string' ? raw.archive : '';
    const archivePath = resolveArchive(root, archive, name);
    if (!archivePath) {
      console.log('  · 归档不可用，跳过包结构检查');
      return;
    }
    if (!existsSync(archivePath) || !statSync(archivePath).isFile()) {
      fail(`${name}: 找不到归档 ${archive}`);
      console.log('  · 归档不存在，跳过包结构检查');
      return;
    }
    const bytes = readFileSync(archivePath);
    if (bytes.length > MAX_PACK_BYTES) fail(`${name}: 归档超过 24 MiB（${bytes.length} 字节）`);
    const actual = sha256(bytes);
    if (SHA256_HEX.test(sha) && actual !== sha.toLowerCase()) {
      fail(`${name}: sha256 与归档不一致（登记 ${short(sha.toLowerCase())}，实际 ${short(actual)}）`);
    }
    console.log(`  ✓ archive ${archive}（${bytes.length} 字节，sha256 ${short(actual)}）`);

    try {
      const info = checkPack({ id, version, permissions: declared }, root, bytes, name);
      if (info) console.log(`  ✓ 包结构 ${info.files.join(' + ')}`);
      console.log(`  ✓ pack.json / wasm.json 字段与权限对账`);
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