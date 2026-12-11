#!/usr/bin/env node
// 重新生成 example/ 下的示例包与 index.json。
//
// 为什么需要这个脚本：`index.json` 里登记的 `sha256` 必须等于 zip 的实际摘要，
// 手改任何一个字节（哪怕只是重新压缩）都会让安装被拒。把「造包」与「写摘要」
// 放在同一处，才不会有第二次手工同步。
//
// 产物是确定性的：固定 DOS 时间戳、全部 STORED（不压缩）、条目顺序固定，
// 同样的输入永远得到同样的字节与同样的 sha256。
//
//   node platform/plugin-store/build-example-packs.mjs           # 重建
//   node platform/plugin-store/build-example-packs.mjs --check   # 只校验，不写盘
//
// 包内最小文件集（依据 desktop-tauri/.../plugin_host 的解析实现）：
//   pack.json    —— PackManifest：id/name/version/protocol/providers/entry
//   wasm.json    —— wasm 权限清单：abi/requires/origins
//   plugin.wasm  —— 入口模块，路径必须与 pack.json 的
//                   entry["wasm32-unknown-unknown"] 一致，且以 .wasm 结尾

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const exampleDir = join(here, 'example');
const packsDir = join(exampleDir, 'packs');
const indexFile = join(exampleDir, 'index.json');

// 一个「最小但合法」的 wasm 模块：magic + version，没有任何 section。
// `packages::prepare` 不编译模块，只校验体积与 wasm.json；模块能否实例化是
// 激活阶段的事（见 README「已知限制」）。
const EMPTY_WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

// ── 示例条目定义（唯一事实来源）────────────────────────────────
const ENTRIES = [
  {
    id: 'example-hello',
    name: '示例 · Hello',
    version: '0.1.0',
    summary: '最小可解析示例：包内只有 pack.json + wasm.json + plugin.wasm。',
    readme: [
      '# 示例 · Hello',
      '',
      '这是插件商店的**最小示例包**，用来演示目录解析与安装前校验，不提供任何真实功能。',
      '',
      '- 包内文件：`pack.json`、`wasm.json`、`plugin.wasm`',
      '- 能力声明：无（`requires: []`，`origins: []`）',
      '- 签名：无（未签名包，安装后界面标黄）',
      '',
      '想做一个真插件，把 `plugin.wasm` 换成 SDK 产出的模块即可，其余字段照抄。',
    ].join('\n'),
    // 目录条目声明的权限：必须覆盖包内 wasm.json 的 requires，否则安装被拒
    permissions: [],
    provider: { id: 'example-hello', label: '示例 Hello', order: 0, default_enabled: true },
    requires: [],
  },
  {
    id: 'example-echo',
    name: '示例 · Echo',
    version: '0.2.1',
    summary: '第二个示例：声明一项宿主能力（clock.v1），演示权限对账。',
    readme: [
      '# 示例 · Echo',
      '',
      '比 `example-hello` 多一步：`wasm.json` 里声明了 `clock.v1`，',
      '因此目录条目的 `permissions` 必须包含它 —— 商店只允许「目录多报」，',
      '不允许「包内有能力但目录没写」。',
      '',
      '- 包内文件：`pack.json`、`wasm.json`、`plugin.wasm`',
      '- 能力声明：`clock.v1`（`origins: []`，不联网）',
      '- 签名：无',
    ].join('\n'),
    permissions: ['clock.v1'],
    provider: { id: 'example-echo', label: '示例 Echo', order: 10, default_enabled: true },
    requires: ['clock.v1'],
  },
];

// ── 极简 STORED zip 写入器 ────────────────────────────────────
// 只用得到「写三个小文件」，所以不引依赖：本地头 + 数据 + 中央目录 + EOCD。
// STORED（method 0）意味着不需要压缩库，输出也完全可复现。

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// 固定时间戳，避免每次构建产生不同字节。DOS 日期从 1980-01-01 起算，0x0021 = 1980-01-01。
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // 本地文件头签名
    local.writeUInt16LE(20, 4); // 解压所需版本 2.0
    local.writeUInt16LE(0, 6); // 通用标志位：无
    local.writeUInt16LE(0, 8); // 压缩方式：STORED
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); // 压缩后大小
    local.writeUInt32LE(data.length, 22); // 原始大小
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra 长度
    locals.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // 中央目录签名
    central.writeUInt16LE(20, 4); // 创建者版本
    central.writeUInt16LE(20, 6); // 解压所需版本
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // 起始磁盘
    central.writeUInt16LE(0, 36); // 内部属性
    central.writeUInt32LE(0, 38); // 外部属性
    central.writeUInt32LE(offset, 42); // 本地头偏移
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + data.length;
  }

  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // EOCD 签名
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBytes, end]);
}

// ── 造包 ──────────────────────────────────────────────────────
function packFiles(entry) {
  const manifest = {
    id: entry.id,
    name: entry.name,
    version: entry.version,
    // 必须等于网关的 PROTOCOL_VERSION（当前 1），否则 validate_manifest 直接拒
    protocol: 1,
    providers: [entry.provider],
    // wasm 入口固定挂在 wasm32-unknown-unknown 这一档；is_wasm() 只认这个键
    entry: { 'wasm32-unknown-unknown': 'plugin.wasm' },
  };
  const permissions = {
    // abi 必须等于宿主支持的 ABI（当前 1）
    abi: 1,
    requires: entry.requires,
    // 空的 origins = 插件不联网；非空时每项都必须是规范化的 https 来源
    origins: [],
  };
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  return [
    ['pack.json', Buffer.from(json(manifest), 'utf8')],
    ['wasm.json', Buffer.from(json(permissions), 'utf8')],
    ['plugin.wasm', EMPTY_WASM],
  ];
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function buildIndexPreamble() {
  return {
    // 目录条目字段见 README；这里的字段顺序与文档一致，diff 才看得懂
    plugins: ENTRIES.map((entry) => ({
      id: entry.id,
      name: entry.name,
      version: entry.version,
      summary: entry.summary,
      readme: entry.readme,
      archive: `packs/${entry.id}-${entry.version}.zip`,
      sha256: '', // 下面填
      permissions: entry.permissions,
    })),
  };
}

const checkOnly = process.argv.includes('--check');
const results = [];

mkdirSync(packsDir, { recursive: true });

for (const entry of ENTRIES) {
  const bytes = buildZip(packFiles(entry));
  const file = join(packsDir, `${entry.id}-${entry.version}.zip`);
  const next = sha256(bytes);
  const previous = existsSync(file) ? sha256(readFileSync(file)) : null;
  if (checkOnly) {
    results.push({
      file,
      ok: previous === next,
      detail: previous === null ? '缺失' : previous === next ? '一致' : '内容漂移（需要重建）',
    });
  } else {
    writeFileSync(file, bytes);
    results.push({ file, ok: true, detail: `${bytes.length} 字节 sha256=${next.slice(0, 12)}…` });
  }
}

const index = buildIndexPreamble();
for (const item of index.plugins) {
  const bytes = readFileSync(join(exampleDir, item.archive));
  item.sha256 = sha256(bytes);
}
const indexText = `${JSON.stringify(index, null, 2)}\n`;
const indexChanged = !existsSync(indexFile) || readFileSync(indexFile, 'utf8') !== indexText;
if (!checkOnly) writeFileSync(indexFile, indexText);

const label = (path) => relative(process.cwd(), path).split('\\').join('/');
for (const result of results) {
  console.log(`${checkOnly ? (result.ok ? 'OK  ' : 'DRIFT') : 'write'} ${label(result.file)}  ${result.detail}`);
}
console.log(
  checkOnly
    ? `index.json ${indexChanged ? '需要重建' : '一致'}`
    : `write ${label(indexFile)}  ${index.plugins.length} 条`,
);
if (checkOnly && (indexChanged || results.some((result) => !result.ok))) process.exitCode = 1;