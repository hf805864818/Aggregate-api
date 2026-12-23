#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * 版本号一次性同步脚本（OEM 渠道）—— 一条命令改完全部落点，并逐个打印 before → after。
 *
 * 用法：
 *   node scripts/bump-version.mjs --version 3.6.4-oem.2
 *   node scripts/bump-version.mjs --version 3.7.0 --dry-run     # 只打印，不写文件
 *   node scripts/bump-version.mjs --help
 *
 * ── 覆盖落点（9 个文件 / 12 处）────────────────────────────────
 *   1. package.json（根，顶层 version）
 *   2. desktop-tauri/package.json
 *   3. desktop-tauri/src-tauri/tauri.conf.json（顶层 version）
 *   4. desktop-tauri/src-tauri/Cargo.toml（只改 [package] 段，依赖版本不动）
 *   5. desktop-tauri/src-tauri/server/Cargo.toml（同上）
 *   6. desktop-tauri/mobile/package.json
 *   7. desktop-tauri/mobile/package-lock.json（顶层 version 与 packages[""].version 两处）
 *   8. desktop-tauri/src-tauri/Cargo.lock（只改本地 crate 的 version，依赖版本不动）
 *   9. desktop-tauri/mobile/ios/App/App/Info.plist（CFBundleShortVersionString 与 CFBundleVersion 两个字面量）
 *
 * ── 刻意不碰的落点（都由上面的源头派生，手改反而会打架）───────
 *   · mobile/android/variables.gradle —— Android 的 versionName 直接读
 *     mobile/package.json（含 -oem.N 后缀），versionCode 由 semver 前三段折算成整数
 *     （3.6.4 → 30604，与后缀无关，只增不减）。
 *   · mobile/android/app/build.gradle —— 只引用 ext.apkVersionName / ext.apkVersionCode。
 *   · ui/m/**、ui/sw.js —— 构建产物；改完版本号后跑
 *     `npm --prefix desktop-tauri/mobile run build` 重编（CI 的 frontend-artifacts 逐字节核对）。
 *   · Cargo.toml 的其余段、Cargo.lock 里的第三方依赖 —— 与本仓库版本无关。
 *
 * ── 行为约定 ──────────────────────────────────────────────────
 *   · 无第三方依赖，只用 node: 内置模块。
 *   · 先在内存里算完所有文件的新内容，全部成功才落盘：任一落点失败 → 一个文件都不写，
 *     打印失败原因并以退出码 1 结束（避免半套版本号躺在工作区里）。
 *   · 每个落点都做「改完再校验」：JSON 用 JSON.parse 复核，Cargo 只认 [package] 段，
 *     lock 只认本地 crate，plist 必须两项都命中。
 *   · 不打 tag、不 commit、不 push、不跑 cargo / npm —— 只改工作区文件。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { IOS_PBXPROJ_REL } from './lib/release-utils.mjs'

const ROOT = process.cwd()

/** 版本号合法性：与 .github/workflows/build.yml 对 tag 的校验同款（允许 -oem.N / -beta.N / +build 后缀）。 */
const VERSION_RE = /^[0-9][0-9A-Za-z.+-]*$/

const TARGETS = [
  { rel: 'package.json', kind: 'json', label: 'version' },
  { rel: 'desktop-tauri/package.json', kind: 'json', label: 'version' },
  { rel: 'desktop-tauri/src-tauri/tauri.conf.json', kind: 'json', label: 'version' },
  { rel: 'desktop-tauri/src-tauri/Cargo.toml', kind: 'cargo', label: '[package] version' },
  { rel: 'desktop-tauri/src-tauri/server/Cargo.toml', kind: 'cargo', label: '[package] version' },
  { rel: 'desktop-tauri/mobile/package.json', kind: 'json', label: 'version' },
  { rel: 'desktop-tauri/mobile/package-lock.json', kind: 'npm-lock', label: 'version + packages[""].version' },
  { rel: 'desktop-tauri/src-tauri/Cargo.lock', kind: 'cargo-lock', label: '本地 crate 的 version' },
  { rel: 'desktop-tauri/mobile/ios/App/App/Info.plist', kind: 'plist', label: 'CFBundleShortVersionString + CFBundleVersion' },
]

const LOCAL_CARGO_TOMLS = ['desktop-tauri/src-tauri/Cargo.toml', 'desktop-tauri/src-tauri/server/Cargo.toml']

function usage() {
  return [
    '用法：node scripts/bump-version.mjs --version <目标版本> [--dry-run]',
    '',
    '  目标版本    形如 3.6.4-oem.2（允许 -oem.N / -beta.N / +build 后缀）',
    '  --dry-run   只打印将发生的改动，不写任何文件',
    '  --help      打印本段说明',
  ].join('\n')
}

function parseArgs(argv) {
  const opts = { version: '', dryRun: false, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      opts.help = true
    } else if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--version' || arg === '-v') {
      i += 1
      opts.version = argv[i] ?? ''
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length)
    } else {
      throw new Error(`无法识别的参数：${arg}（用 --help 看用法）`)
    }
  }
  return opts
}

function abs(rel) {
  return path.join(ROOT, rel.split('/').join(path.sep))
}

function readText(rel) {
  if (!existsSync(abs(rel))) throw new Error(`文件不存在：${rel}`)
  return readFileSync(abs(rel), 'utf8')
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** semver 前三段：3.6.4-oem.1 → 3.6.4（后缀不影响 Android versionCode）。 */
function semverCore(version) {
  return version.split('+')[0].split('-')[0]
}

/** Android versionCode：major*10000 + minor*100 + patch（与 android/variables.gradle 的折算逐字一致）。 */
function androidVersionCode(version) {
  const parts = semverCore(version).split('.')
  const major = Number(parts[0])
  const minor = Number(parts[1] ?? 0)
  const patch = Number(parts[2] ?? 0)
  return major * 10000 + minor * 100 + patch
}

/** iOS CFBundleVersion：取 -oem.<n> 的序号（oem.1 → 1、oem.2 → 2），无该后缀时用 1。 */
function iosBuildNumber(version) {
  const matched = /-oem\.([0-9]+)$/.exec(version)
  return matched ? Number(matched[1]) : 1
}

/** Cargo.toml：只认 [package] 段里的 version。 */
function updateCargoPackageVersion(rel, version) {
  const lines = readText(rel).split('\n')
  let section = null
  let before = null
  for (let i = 0; i < lines.length; i += 1) {
    const header = /^\[([^\]]+)\]\s*$/.exec(lines[i])
    if (header) {
      section = header[1]
      continue
    }
    if (section !== 'package') continue
    const hit = /^version\s*=\s*"([^"]+)"\s*$/.exec(lines[i])
    if (!hit) continue
    if (before !== null) throw new Error(`${rel}: [package] 段出现多处 version，拒绝猜改`)
    before = hit[1]
    lines[i] = `version = "${version}"`
  }
  if (before === null) throw new Error(`${rel}: [package] 段里没找到 version`)
  return { text: lines.join('\n'), before, after: version }
}

/** 普通 JSON：只改顶层 version 那一处，并用 JSON.parse 复核。 */
function updateJsonTopVersion(rel, version) {
  const raw = readText(rel)
  const parsed = JSON.parse(raw)
  const before = parsed.version
  if (typeof before !== 'string') throw new Error(`${rel}: 顶层 version 不是字符串`)
  const pattern = new RegExp(`"version":\\s*"${escapeRegExp(before)}"`, 'g')
  const hits = (raw.match(pattern) ?? []).length
  if (hits !== 1) throw new Error(`${rel}: 期望 1 处 "version": "${before}"，实际 ${hits} 处`)
  const text = raw.replace(pattern, `"version": "${version}"`)
  if (JSON.parse(text).version !== version) throw new Error(`${rel}: 写入后 JSON.parse 复核失败`)
  return { text, before, after: version }
}

/** npm lock：顶层 version 与 packages[""].version 必须同时改（两处旧值应一致）。 */
function updateNpmLockVersion(rel, version) {
  const raw = readText(rel)
  const parsed = JSON.parse(raw)
  const before = parsed.version
  const rootBefore = parsed.packages?.['']?.version
  if (typeof before !== 'string' || typeof rootBefore !== 'string') {
    throw new Error(`${rel}: 缺少顶层 version 或 packages[""].version`)
  }
  if (before !== rootBefore) {
    throw new Error(`${rel}: 顶层 version(${before}) 与 packages[""].version(${rootBefore}) 已经不一致，先手动理顺`)
  }
  const pattern = new RegExp(`"version":\\s*"${escapeRegExp(before)}"`, 'g')
  const hits = (raw.match(pattern) ?? []).length
  if (hits !== 2) throw new Error(`${rel}: 期望 2 处 "version": "${before}"，实际 ${hits} 处`)
  const text = raw.replace(pattern, `"version": "${version}"`)
  const after = JSON.parse(text)
  if (after.version !== version || after.packages?.['']?.version !== version) {
    throw new Error(`${rel}: 写入后 JSON.parse 复核失败`)
  }
  return { text, before: `${before}（两处）`, after: `${version}（两处）` }
}

/** 从两个本地 Cargo.toml 读 crate 名，用来在 Cargo.lock 里只认本地包。 */
function localCrateNames() {
  const names = new Set()
  for (const rel of LOCAL_CARGO_TOMLS) {
    if (!existsSync(abs(rel))) continue
    let section = null
    for (const line of readText(rel).split('\n')) {
      const header = /^\[([^\]]+)\]\s*$/.exec(line)
      if (header) {
        section = header[1]
        continue
      }
      if (section !== 'package') continue
      const hit = /^name\s*=\s*"([^"]+)"\s*$/.exec(line)
      if (hit) names.add(hit[1])
    }
  }
  if (names.size === 0) throw new Error('没能从本地 Cargo.toml 读到 [package] name')
  return names
}

/** Cargo.lock：只改本地 crate 的 version 行，第三方依赖原样保留。 */
function updateCargoLockVersion(rel, version) {
  const local = localCrateNames()
  const lines = readText(rel).split('\n')
  let current = null
  let before = null
  let hits = 0
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith('[[package]]')) {
      current = null
      continue
    }
    const nameHit = /^name = "([^"]+)"$/.exec(lines[i])
    if (nameHit) {
      current = nameHit[1]
      continue
    }
    if (!local.has(current)) continue
    const versionHit = /^version = "([^"]+)"$/.exec(lines[i])
    if (!versionHit) continue
    before = versionHit[1]
    lines[i] = `version = "${version}"`
    hits += 1
  }
  if (hits !== local.size) {
    throw new Error(`${rel}: 期望命中 ${local.size} 个本地 crate，实际 ${hits} 个`)
  }
  return { text: lines.join('\n'), before: `${before}（本地 crate）`, after: `${version}（本地 crate）` }
}

/** Info.plist：按 <key> → <string>旧</string> 做简单文本替换（不引第三方 plist 库）。 */
function updatePlistVersion(rel, version) {
  const raw = readText(rel)
  const shortRe = /(<key>CFBundleShortVersionString<\/key>\s*<string>)([^<]*)(<\/string>)/
  const buildRe = /(<key>CFBundleVersion<\/key>\s*<string>)([^<]*)(<\/string>)/
  const shortHit = shortRe.exec(raw)
  const buildHit = buildRe.exec(raw)
  if (!shortHit) throw new Error(`${rel}: 找不到 CFBundleShortVersionString`)
  if (!buildHit) throw new Error(`${rel}: 找不到 CFBundleVersion`)
  const oldBuild = Number.isFinite(Number(buildHit[2])) ? Number(buildHit[2]) : 0
  const oemSeq = (() => { const m = /-oem\.([0-9]+)$/.exec(version); return m ? Number(m[1]) : 1 })()
  const buildNumber = shortHit[2].trim() === version.trim() && oldBuild > 0 ? oldBuild : Math.max(oemSeq, oldBuild + 1)
  let text = raw
    .replace(shortRe, (_m, head, _old, tail) => `${head}${version}${tail}`)
    .replace(buildRe, (_m, head, _old, tail) => `${head}${buildNumber}${tail}`)
  if (!text.includes(`<string>${version}</string>`) || !text.includes(`<string>${buildNumber}</string>`)) throw new Error(`${rel}: 写入后复核失败`)
  return { text, before: `${shortHit[2]} / ${buildHit[2]}`, after: `${version} / ${buildNumber}`, buildNumber }
}
function applyTarget(target, version) {
  switch (target.kind) {
    case 'json': return updateJsonTopVersion(target.rel, version)
    case 'cargo': return updateCargoPackageVersion(target.rel, version)
    case 'npm-lock': return updateNpmLockVersion(target.rel, version)
    case 'cargo-lock': return updateCargoLockVersion(target.rel, version)
    case 'plist': return updatePlistVersion(target.rel, version)
    default: throw new Error(`未知目标类型：${target.kind}`)
  }
}

function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`✗ ${err.message}`)
    console.error(usage())
    return 1
  }
  if (opts.help) {
    console.log(usage())
    return 0
  }
  if (!opts.version) {
    console.error('✗ 缺少 --version <目标版本>')
    console.error(usage())
    return 1
  }
  if (!VERSION_RE.test(opts.version)) {
    console.error(`✗ 版本号不合法：${opts.version}（形如 3.6.4-oem.2）`)
    return 1
  }

  const planned = []
  let failed = false
  for (const target of TARGETS) {
    try {
      planned.push({ target, result: applyTarget(target, opts.version) })
    } catch (err) {
      failed = true
      console.error(`✗ ${target.rel}: ${err.message}`)
    }
  }

  if (failed) {
    console.error('\n✗ 有落点处理失败，本次不写任何文件（工作区保持原样）')
    return 1
  }

  const rows = planned.map(({ target, result }) => [
    target.rel,
    target.label,
    `${result.before} → ${result.after}`,
  ])
  const w1 = Math.max(...rows.map(r => r[0].length)) + 2
  const w2 = Math.max(...rows.map(r => r[1].length)) + 2

  console.log(`目标版本：${opts.version}\n`)
  for (const [rel, label, change] of rows) {
    console.log(`  ${rel.padEnd(w1)}${label.padEnd(w2)}${change}`)
  }

  if (opts.dryRun) {
    console.log('\n[dry-run] 未写入任何文件')
  } else {
    for (const { target, result } of planned) {
      writeFileSync(abs(target.rel), result.text, 'utf8')
    }
    const iosP = planned.find(p => p.target.kind === 'plist')
    const buildNo = iosP?.result?.buildNumber ?? iosP?.result?.after.split(' / ')[1]
    if (buildNo) {
      let pbx = readText(IOS_PBXPROJ_REL)
      pbx = pbx.replace(/CURRENT_PROJECT_VERSION = [0-9]+;/g, `CURRENT_PROJECT_VERSION = ${buildNo};`).replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${opts.version};`)
      writeFileSync(abs(IOS_PBXPROJ_REL), pbx, 'utf8')
    }
    console.log(`\n✓ 已写入 ${planned.length} 个文件 + ${IOS_PBXPROJ_REL}`)
  }

  console.log('\n派生值（不写进文件，但决定产物）：')
  console.log(`  Android versionName = ${opts.version}（读 mobile/package.json）`)
  console.log(`  Android versionCode = ${androidVersionCode(opts.version)}（major*10000 + minor*100 + patch）`)
  console.log(`  iOS CFBundleVersion  = ${iosBuildNumber(opts.version)}（-oem.<n> 的序号）`)
  console.log('\n本脚本刻意不做的事：')
  console.log('  npm --prefix desktop-tauri/mobile run build   # 重编 ui/m/** 与 ui/sw.js（CI 逐字节核对）')
  console.log('  cargo check                                   # 有 cargo 时复核 Cargo.lock 与 Cargo.toml 一致')
  console.log('  tag / commit / push                           # 交给发版流程')
  return 0
}

process.exit(main())
