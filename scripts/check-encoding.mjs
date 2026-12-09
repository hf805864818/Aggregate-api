#!/usr/bin/env node
/*
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * 编码巡检：报告（或就地修复）BOM 与 CRLF。
 *
 *   node scripts/check-encoding.mjs            # 只报告；发现问题时退出码 1
 *   node scripts/check-encoding.mjs --fix      # 去 BOM、CRLF->LF，就地写回
 *   node scripts/check-encoding.mjs docs       # 只扫指定路径
 *
 * 无第三方依赖。判定按字节，不靠扩展名猜：
 *   - 以 EF BB BF 开头 = UTF-8 BOM
 *   - 含 0D 0A = CRLF；单独的 0D = 裸 CR
 * 前 8192 字节里出现 00 的文件按二进制跳过。
 *
 * 出问题不要去“修脚本输出”，先跑 --fix，再 git diff 复核只动了空白。
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));

const DEFAULT_ROOTS = [
  "docs",
  "platform",
  "scripts",
  ".github/workflows",
  "desktop-tauri/mobile/src",
];

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "target",
  "dist",
  "build",
  ".venv",
  "__pycache__",
  ".next",
]);

const SKIP_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".jar", ".ipa", ".zip",
  ".so", ".dylib", ".a", ".ttf", ".woff", ".woff2", ".otf", ".mp3", ".mp4",
  ".pdf", ".bin",
]);

const MAX_BYTES = 4 * 1024 * 1024;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

const argv = process.argv.slice(2);
const FIX = argv.includes("--fix");
const roots = argv.filter((a) => !a.startsWith("--"));

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), out);
    } else if (e.isFile()) {
      if (!SKIP_EXT.has(extname(e.name).toLowerCase())) out.push(join(dir, e.name));
    }
  }
}

function scan(file) {
  let st;
  try {
    st = statSync(file);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size > MAX_BYTES) return null;
  const buf = readFileSync(file);
  if (buf.subarray(0, 8192).includes(0)) return null; // 二进制
  const hasBom = buf.subarray(0, 3).equals(BOM);
  let crlf = 0;
  let cr = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0a && i > 0 && buf[i - 1] === 0x0d) crlf++;
    else if (buf[i] === 0x0d && (i + 1 >= buf.length || buf[i + 1] !== 0x0a)) cr++;
  }
  return { hasBom, crlf, cr };
}

function normalize(file) {
  const buf = readFileSync(file);
  const body = buf.subarray(0, 3).equals(BOM) ? buf.subarray(3) : buf;
  const out = Buffer.allocUnsafe(body.length);
  let n = 0;
  for (let i = 0; i < body.length; i++) {
    const b = body[i];
    if (b === 0x0d) {
      out[n++] = 0x0a;
      if (body[i + 1] === 0x0a) i++;
      continue;
    }
    out[n++] = b;
  }
  writeFileSync(file, out.subarray(0, n));
}

const targets = [];
const scanRoots = roots.length ? roots : DEFAULT_ROOTS;
for (const r of scanRoots) {
  const abs = resolve(REPO, r);
  let st;
  try {
    st = statSync(abs);
  } catch {
    console.warn(`! 跳过不存在的路径: ${r}`);
    continue;
  }
  if (st.isDirectory()) walk(abs, targets);
  else targets.push(abs);
}

const findings = [];
for (const f of targets) {
  const r = scan(f);
  if (!r) continue;
  if (!r.hasBom && r.crlf === 0 && r.cr === 0) continue;
  findings.push(Object.assign({ file: f }, r));
}

if (findings.length === 0) {
  console.log(`编码检查通过：扫描 ${targets.length} 个文本文件，0 个 BOM / 0 个 CRLF / 0 个裸 CR`);
  process.exit(0);
}

for (const f of findings) {
  const rel = relative(REPO, f.file).split("\\").join("/");
  const flag = f.hasBom ? "BOM" : "   ";
  console.log(`${flag}  CRLF=${String(f.crlf).padStart(5)}  CR=${f.cr}  ${rel}`);
}

if (FIX) {
  for (const f of findings) normalize(f.file);
  console.log(`\n已修复 ${findings.length} 个文件（去 BOM、CRLF->LF）。重跑一次确认，再 git diff 复核。`);
  process.exit(0);
}

console.log(`\n发现 ${findings.length} 个文件有编码问题。加 --fix 就地修复。`);
process.exit(1);
