#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * OEM 发布链路（最小闭环）：改版本 → 提交 → 打 tag → 打印后续命令。
 *
 * 用法：
 *   node scripts/release.mjs --version 3.6.4-oem.2            # 改版本 + 提交 + 打 tag，不推
 *   node scripts/release.mjs --version 3.6.4-oem.2 --dry-run  # 只演一遍，不写文件、不提交、不打 tag
 *   node scripts/release.mjs --version 3.6.4-oem.2 --push     # 连分支与 tag 一起推到 origin
 *   node scripts/release.mjs --check                          # 只校验：版本一致 + tag 不存在
 *   node scripts/release.mjs --help
 *
 * 退出码：0 通过 ｜ 1 校验失败或执行失败 ｜ 2 用法错误
 *
 * ── 它做哪四件事 ──────────────────────────────────────────────
 *   1. 算并校验目标版本：必须是合法 semver、必须高于当前 package.json、默认必须带 -oem.<n> 后缀。
 *   2. 前置体检：工作区必须干净（脏的改动不能被卷进发版提交），tag 不得已存在（本地与远端都查）。
 *   3. 调 scripts/bump-version.mjs 改完 9 个文件 / 12 处，再显式重建前端产物
 *      （desktop-tauri/ui/m/、desktop-tauri/ui/sw.js），失败即中止。
 *   4. 提交这 9 个文件与重建产物（chore(release): oem-v<版本>）→ 复核 → 打附注 tag
 *      `oem-v<版本>`（与 docs/VERSIONING-NOTES.md §4 的命名逐字一致）。
 *
 * ── 为什么先提交再打 tag ──────────────────────────────────────
 *   tag 指向的是提交，不是工作区。若在未提交的状态下打 tag，tag 里 package.json 仍是旧版本，
 *   而 .github/workflows/release.yml 的第一道闸门就是「tag 与 package.json 版本一致」——
 *   那样必然在 CI 里 first step 就红。所以提交必须排在 tag 之前。
 *
 * ── 它刻意不做的事 ────────────────────────────────────────────
 *   · 不跑 cargo check。
 *   · 默认不 push（--push 才推）；不做任何 force 操作，tag 已存在就失败退出。
 *
 * 无第三方依赖：只用 node: 内置模块 + 仓库内的 scripts/lib/release-utils.mjs。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { compareSemver, parseSemver } from './lib/release-utils.mjs'

const TAG_PREFIX = 'oem-v'
const BUMP_SCRIPT = 'scripts/bump-version.mjs'
const OEM_SUFFIX_RE = /-oem\.\d+$/
const MOBILE_BUILD_DIR = 'desktop-tauri/mobile'
const MOBILE_ARTIFACT_DIR = 'desktop-tauri/ui/m'
const MOBILE_SERVICE_WORKER = 'desktop-tauri/ui/sw.js'

/** 与 scripts/bump-version.mjs 的 TARGETS 保持一一对应；两侧同时改才算完整。 */
const VERSION_TARGETS = [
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
    '用法：node scripts/release.mjs --version <目标版本> [选项]',
    '      node scripts/release.mjs --check',
    '',
    '  --version <v>      目标版本，形如 3.6.4-oem.2（必须高于当前版本）',
    '  --check            只校验版本一致性与 tag 是否已存在；不改文件、不提交、不打 tag',
    '  --dry-run          调 bump-version.mjs --dry-run 预演，不写文件、不提交、不打 tag',
    '  --push             提交与打 tag 后，把分支和 tag 一起推到 origin',
    '  --no-commit        只改版本号，不提交、不打 tag（自己接管后续步骤）',
    '  --no-tag           提交但不打 tag',
    '  --remote <name>    推送远端，默认 origin',
    '  --root <dir>       仓库根目录，默认当前工作目录',
    '  --allow-dirty      允许工作区已有改动（仍会校验变脏文件是否都在发版允许集合内）',
    '  --allow-non-oem    允许不带 -oem.<n> 后缀的版本号（如 3.7.0）',
    '  --help, -h         打印本段说明',
  ].join('\n')
}

function parseArgs(argv) {
  const opts = {
    version: '',
    check: false,
    dryRun: false,
    push: false,
    noCommit: false,
    noTag: false,
    remote: 'origin',
    root: '',
    allowDirty: false,
    allowNonOem: false,
    help: false,
  }
  const takesValue = new Set(['--version', '-v', '--remote', '--root'])
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      opts.help = true
    } else if (arg === '--check') {
      opts.check = true
    } else if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--push') {
      opts.push = true
    } else if (arg === '--no-commit') {
      opts.noCommit = true
    } else if (arg === '--no-tag') {
      opts.noTag = true
    } else if (arg === '--allow-dirty') {
      opts.allowDirty = true
    } else if (arg === '--allow-non-oem') {
      opts.allowNonOem = true
    } else if (takesValue.has(arg)) {
      i += 1
      const value = argv[i]
      if (value === undefined) throw new Error(`${arg} 缺少取值`)
      if (arg === '--remote') opts.remote = value
      else if (arg === '--root') opts.root = value
      else opts.version = value
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length)
    } else if (arg.startsWith('--remote=')) {
      opts.remote = arg.slice('--remote='.length)
    } else if (arg.startsWith('--root=')) {
      opts.root = arg.slice('--root='.length)
    } else {
      throw new Error(`无法识别的参数：${arg}（用 --help 看用法）`)
    }
  }
  return opts
}

// ── 读版本号（与 bump-version.mjs 同一套解析规则，只读不写）────────────────

function absPath(root, rel) {
  return path.join(root, rel.split('/').join(path.sep))
}

function readText(root, rel) {
  const file = absPath(root, rel)
  if (!existsSync(file)) throw new Error(`文件不存在：${rel}`)
  return readFileSync(file, 'utf8')
}

function jsonTopVersion(root, rel) {
  const parsed = JSON.parse(readText(root, rel))
  if (typeof parsed.version !== 'string') throw new Error(`${rel}: 顶层 version 不是字符串`)
  return parsed.version
}

function npmLockVersion(root, rel) {
  const lock = JSON.parse(readText(root, rel))
  const top = lock.version
  const rootVersion = lock.packages?.['']?.version
  if (typeof top !== 'string' || typeof rootVersion !== 'string') {
    throw new Error(`${rel}: 缺少顶层 version 或 packages[""].version`)
  }
  if (top !== rootVersion) {
    throw new Error(`${rel}: 顶层 version(${top}) 与 packages[""].version(${rootVersion}) 不一致`)
  }
  return top
}

function cargoPackageVersion(root, rel) {
  let section = null
  let found = null
  for (const line of readText(root, rel).split('\n')) {
    const header = /^\[([^\]]+)\]\s*$/.exec(line)
    if (header) {
      section = header[1]
      continue
    }
    if (section !== 'package') continue
    const hit = /^version\s*=\s*"([^"]+)"\s*$/.exec(line)
    if (!hit) continue
    if (found !== null) throw new Error(`${rel}: [package] 段出现多处 version，拒绝猜读`)
    found = hit[1]
  }
  if (found === null) throw new Error(`${rel}: [package] 段里没找到 version`)
  return found
}

function localCrateNames(root) {
  const names = new Set()
  for (const rel of LOCAL_CARGO_TOMLS) {
    if (!existsSync(absPath(root, rel))) continue
    let section = null
    for (const line of readText(root, rel).split('\n')) {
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

function cargoLockLocalVersions(root, rel, crateNames) {
  const found = new Map()
  let current = null
  for (const line of readText(root, rel).split('\n')) {
    if (line.startsWith('[[package]]')) {
      current = null
      continue
    }
    const nameHit = /^name = "([^"]+)"$/.exec(line)
    if (nameHit) {
      current = nameHit[1]
      continue
    }
    if (!crateNames.has(current)) continue
    const versionHit = /^version = "([^"]+)"$/.exec(line)
    if (versionHit) found.set(current, versionHit[1])
  }
  if (found.size !== crateNames.size) {
    throw new Error(`${rel}: 期望命中 ${crateNames.size} 个本地 crate，实际 ${found.size} 个`)
  }
  return found
}

function plistVersions(root, rel) {
  const raw = readText(root, rel)
  const short = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/.exec(raw)
  const build = /<key>CFBundleVersion<\/key>\s*<string>([^<]*)<\/string>/.exec(raw)
  if (!short) throw new Error(`${rel}: 找不到 CFBundleShortVersionString`)
  if (!build) throw new Error(`${rel}: 找不到 CFBundleVersion`)
  return { short: short[1], build: build[1] }
}

/** iOS CFBundleVersion：-oem.<n> 的序号（与 bump-version.mjs 逐字一致）。 */
function iosBuildNumber(version) {
  const matched = /-oem\.([0-9]+)$/.exec(version)
  return matched ? String(Number(matched[1])) : '1'
}

/**
 * 把 9 个落点的版本号读出来，返回逐行结果与已发现的问题。
 * 读不出来不抛，记进 problems，让调用方一次性报全。
 */
function collectVersions(root) {
  const rows = []
  const problems = []
  let crateNames = null
  try {
    crateNames = localCrateNames(root)
  } catch (err) {
    problems.push(err.message)
  }

  for (const target of VERSION_TARGETS) {
    try {
      let observed
      let note = ''
      if (target.kind === 'json') {
        observed = jsonTopVersion(root, target.rel)
      } else if (target.kind === 'cargo') {
        observed = cargoPackageVersion(root, target.rel)
      } else if (target.kind === 'npm-lock') {
        observed = npmLockVersion(root, target.rel)
      } else if (target.kind === 'cargo-lock') {
        if (!crateNames) throw new Error('缺少本地 crate 名，无法核对 Cargo.lock')
        const versions = cargoLockLocalVersions(root, target.rel, crateNames)
        const distinct = [...new Set(versions.values())]
        if (distinct.length !== 1) {
          throw new Error(`本地 crate 版本彼此不一致：${[...versions].map(([k, v]) => `${k}=${v}`).join(', ')}`)
        }
        observed = distinct[0]
      } else if (target.kind === 'plist') {
        const plist = plistVersions(root, target.rel)
        observed = plist.short
        const seq = iosBuildNumber(plist.short)
        const numericBuild = /^[0-9]+$/.test(plist.build) ? Number(plist.build) : NaN
        if (!Number.isFinite(numericBuild) || numericBuild < seq) {
          problems.push(`${target.rel}: CFBundleVersion=${plist.build} 低于 -oem.N 下限 ${seq}`)
        }
        try {
          const pbxRaw = readText(root, 'desktop-tauri/mobile/ios/App/App.xcodeproj/project.pbxproj')
          const cur = [...pbxRaw.matchAll(/CURRENT_PROJECT_VERSION = ([0-9]+);/g)].map(m => m[1])
          const mar = [...pbxRaw.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map(m => m[1])
          if (!cur.length || cur.some(v => v !== plist.build) || cur.length < 2) problems.push(`${target.rel}: project.pbxproj CURRENT_PROJECT_VERSION 与 plist CFBundleVersion=${plist.build} 不一致`)
          if (!mar.length || mar.some(v => v !== plist.short) || mar.length < 2) problems.push(`${target.rel}: project.pbxproj MARKETING_VERSION 与 plist CFBundleShortVersionString=${plist.short} 不一致`)
        } catch (err) { problems.push(`project.pbxproj: ${err.message}`) }
        note = `build ${plist.build}`
      } else {
        throw new Error(`未知目标类型：${target.kind}`)
      }
      rows.push({ rel: target.rel, observed, note })
    } catch (err) {
      problems.push(`${target.rel}: ${err.message}`)
    }
  }
  return { rows, problems }
}

// ── git ──────────────────────────────────────────────────────

function makeGit(root) {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8' })
  const available = probe.status === 0 && !probe.error
  return {
    available,
    probeDetail: available ? (probe.stdout || '').trim() : ((probe.error && probe.error.message) || (probe.stderr || '').trim()),
    run(args, options = {}) {
      const res = spawnSync('git', args, { cwd: root, encoding: 'utf8', ...options })
      if (res.error) throw new Error(`git ${args.join(' ')} 执行失败：${res.error.message}`)
      if (res.status !== 0) {
        const detail = (res.stderr || res.stdout || '').trim()
        throw new Error(`git ${args.join(' ')} 失败（退出码 ${res.status}）${detail ? `：${detail}` : ''}`)
      }
      return (res.stdout || '').trim()
    },
    /** 允许失败：返回 { ok, out, err }。 */
    try(args) {
      const res = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
      return {
        ok: res.status === 0 && !res.error,
        out: (res.stdout || '').trim(),
        err: ((res.error && res.error.message) || res.stderr || '').trim(),
      }
    },
  }
}

/** 发版允许变脏的路径：9 个版本落点 + 前端重建产物。 */
function isAllowedReleasePath(rel) {
  return VERSION_TARGETS.some(target => target.rel === rel)
    || rel === MOBILE_ARTIFACT_DIR
    || rel.startsWith(`${MOBILE_ARTIFACT_DIR}/`)
    || rel === MOBILE_SERVICE_WORKER
}

/**
 * bump 之后显式重建手机端入库产物。
 * 必须在提交前跑：pre-commit 也会重建并 git add，但带 pathspec 的 commit 会把它排除。
 */
function rebuildFrontendArtifacts(root) {
  const npmBin = process.env.RELEASE_NPM_BIN || (process.platform === 'win32' ? 'npm.cmd' : 'npm')
  console.log(`\n▸ 重建前端产物：npm --prefix ${MOBILE_BUILD_DIR} run build`)
  const build = spawnSync(npmBin, ['--prefix', MOBILE_BUILD_DIR, 'run', 'build'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env },
    // Windows 上 npm 是 npm.cmd，必须经 shell 才能启动。
    shell: process.platform === 'win32',
  })
  if (build.error) {
    throw new Error(`调用 npm 重建前端产物失败：${build.error.message}；请确认 npm 可用，或设 RELEASE_NPM_BIN`)
  }
  if (build.status !== 0) {
    throw new Error(`前端产物重建失败（npm 退出码 ${build.status}），本次发版中止（工作区未被提交）`)
  }
}

/** 工作区状态：返回被改动/未跟踪的文件列表（不含 ignored）。 */
function dirtyFiles(git) {
  const out = git.run(['status', '--porcelain', '--untracked-files=all'])
  if (!out) return []
  return out.split('\n').map(line => {
    // porcelain v1：前两列是状态，第 3 列起是路径；重命名形如 "R  旧 -> 新"
    const rest = line.slice(3)
    const arrow = rest.indexOf(' -> ')
    return (arrow === -1 ? rest : rest.slice(arrow + 4)).replace(/^"|"$/g, '')
  }).filter(Boolean)
}

/** 列出所有 oem-v* tag，按 semver 降序。 */
function oemTags(git) {
  const out = git.try(['tag', '--list', `${TAG_PREFIX}*`])
  if (!out.ok) return []
  return out.out
    .split('\n')
    .map(name => name.trim())
    .filter(Boolean)
    .sort((a, b) => compareSemver(b.slice(TAG_PREFIX.length), a.slice(TAG_PREFIX.length)))
}

// ── 输出小工具 ────────────────────────────────────────────────

function printRows(rows, width) {
  for (const row of rows) {
    const tail = row.note ? `  (${row.note})` : ''
    console.log(`  ${row.rel.padEnd(width)}${row.observed}${tail}`)
  }
}

function padWidth(rows, min = 0) {
  return Math.max(min, ...rows.map(r => r.rel.length)) + 2
}

// ── 模式一：--check ──────────────────────────────────────────

function runCheck(root, opts) {
  const git = makeGit(root)
  const { rows, problems } = collectVersions(root)

  console.log('版本一致性（9 个落点 / 12 处）')
  if (rows.length > 0) printRows(rows, padWidth(rows))

  const versions = [...new Set(rows.map(r => r.observed))]
  const current = rows.find(r => r.rel === 'package.json')?.observed ?? ''
  let ok = problems.length === 0 && versions.length === 1 && Boolean(current)

  if (versions.length > 1) {
    console.log(`\n✗ 版本号不一致：${versions.map(v => `"${v}"`).join(' / ')}`)
  }
  for (const problem of problems) console.log(`✗ ${problem}`)

  if (!current) {
    console.log('\n结论：FAIL（读不到 package.json 的版本号）')
    return 1
  }

  const parsed = parseSemver(current)
  const tag = `${TAG_PREFIX}${current}`
  console.log(`\n当前版本：${current}`)
  if (!parsed) {
    console.log('✗ semver 不合法')
    ok = false
  } else if (!OEM_SUFFIX_RE.test(current) && !opts.allowNonOem) {
    console.log('✗ 缺少 -oem.<n> 后缀（OEM 渠道约定；确要用别的版本号加 --allow-non-oem）')
    ok = false
  } else {
    console.log('✓ semver 合法')
  }
  console.log(`预期 tag：${tag}`)

  if (!git.available) {
    console.log(`\ntag 检查：NOT RUN（git 不可用：${git.probeDetail || '未找到 git'}）`)
    console.log('\n结论：FAIL（版本一致性已核，tag 是否存在无法判定）')
    return 1
  }

  const local = git.try(['rev-parse', '-q', '--verify', `refs/tags/${tag}`])
  console.log(`本地 tag：${local.ok ? '已存在' : '不存在'}`)
  if (local.ok) ok = false

  const remote = git.try(['ls-remote', '--tags', opts.remote, `refs/tags/${tag}`])
  if (!remote.ok) {
    console.log(`远端 tag：NOT RUN（git ls-remote ${opts.remote} 失败：${remote.err || '未知原因'}）`)
    ok = false
  } else {
    const exists = remote.out.includes(`refs/tags/${tag}`)
    console.log(`远端 tag：${exists ? '已存在' : '不存在'}`)
    if (exists) ok = false
  }

  const tags = oemTags(git)
  if (tags.length > 0) {
    const latest = tags[0]
    const latestVersion = latest.slice(TAG_PREFIX.length)
    const order = compareSemver(current, latestVersion)
    console.log(`最新 oem tag：${latest}${order === 0 ? '（与当前版本相同）' : order > 0 ? '（当前更高）' : '（当前更低 ✗）'}`)
    if (order < 0) ok = false
  } else {
    console.log('最新 oem tag：无')
  }

  console.log(`\n结论：${ok ? 'OK（版本一致，tag 未占用）' : 'FAIL（见上面带 ✗ 的项）'}`)
  return ok ? 0 : 1
}

// ── 模式二：发版 ─────────────────────────────────────────────

function runRelease(root, opts) {
  const git = makeGit(root)

  // 1. 版本号本身
  const current = jsonTopVersion(root, 'package.json')
  const target = String(opts.version || '').trim()
  if (!target) throw new Error('缺少 --version <目标版本>')
  const parsed = parseSemver(target)
  if (!parsed) throw new Error(`版本号不合法：${target}（形如 3.6.4-oem.2）`)
  if (!OEM_SUFFIX_RE.test(target) && !opts.allowNonOem) {
    throw new Error(`版本号缺少 -oem.<n> 后缀：${target}（OEM 渠道约定；确要用别的版本号加 --allow-non-oem）`)
  }
  if (!parseSemver(current)) throw new Error(`当前 package.json 版本号不合法：${current}`)
  const order = compareSemver(target, current)
  if (order <= 0) {
    throw new Error(`目标版本 ${target} 必须高于当前版本 ${current}`)
  }

  const tag = `${TAG_PREFIX}${target}`
  console.log(`当前版本：${current}`)
  console.log(`目标版本：${target}`)
  console.log(`目标 tag：${tag}`)

  // 2. git 体检
  if (!git.available) {
    throw new Error(`git 不可用（${git.probeDetail || '未找到 git'}）；发版必须能提交与打 tag。只有 --check 可以在无 git 时跑。`)
  }
  const topLevel = git.run(['rev-parse', '--show-toplevel'])
  if (path.resolve(topLevel) !== path.resolve(root)) {
    throw new Error(`--root（${path.resolve(root)}）与 git 仓库根（${topLevel}）不一致，请在仓库根运行`)
  }
  const branch = git.try(['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch.ok && branch.out === 'HEAD') {
    throw new Error('当前是 detached HEAD，先切回分支再发版')
  }
  console.log(`分支：${branch.out || '（未知）'}`)

  // 只允许从 main 的历史发版；feature 分支只要包含 origin/main 就仍然可以发。
  // 等价于：git merge-base --is-ancestor HEAD origin/main
  // 用 origin/main 而不是本地 main，避免本地 main 过期后误放行。
  const ancestry = git.try(['merge-base', '--is-ancestor', 'HEAD', 'origin/main'])
  if (!ancestry.ok) {
    const detail = ancestry.err ? `：${ancestry.err}` : ''
    throw new Error(`当前 HEAD 不是 origin/main 的祖先，拒绝发版${detail}（先 git fetch origin main，再 rebase/merge 到最新 main）`)
  }
  console.log('基线：HEAD 是 origin/main 的祖先')

  const dirty = dirtyFiles(git)
  if (dirty.length > 0 && !opts.allowDirty) {
    throw new Error(`工作区不干净，先处理这 ${dirty.length} 个文件再发版：\n${dirty.map(f => `    ${f}`).join('\n')}`)
  }

  const localTag = git.try(['rev-parse', '-q', '--verify', `refs/tags/${tag}`])
  if (localTag.ok) throw new Error(`本地 tag 已存在：${tag}（换一个更高的 -oem.N）`)
  const remoteTag = git.try(['ls-remote', '--tags', opts.remote, `refs/tags/${tag}`])
  if (remoteTag.ok && remoteTag.out.includes(`refs/tags/${tag}`)) {
    throw new Error(`远端 ${opts.remote} 上 tag 已存在：${tag}（换一个更高的 -oem.N）`)
  }
  if (!remoteTag.ok) {
    console.log(`⚠ git ls-remote ${opts.remote} 失败（${remoteTag.err || '未知原因'}），跳过远端 tag 查重`)
  }

  // 3. 调 bump-version.mjs
  const bumpArgs = [BUMP_SCRIPT, '--version', target]
  if (opts.dryRun) bumpArgs.push('--dry-run')
  console.log(`\n▸ 执行：node ${bumpArgs.join(' ')}`)
  const nodeBin = process.env.RELEASE_NODE_BIN || process.execPath
  const bump = spawnSync(nodeBin, bumpArgs, {
    cwd: root,
    stdio: 'inherit',
    // 用 Electron 自带的 node 跑时，必须把这个标记透传给子进程，否则会拉起 GUI
    env: { ...process.env },
  })
  if (bump.error) throw new Error(`调用 bump-version.mjs 失败：${bump.error.message}`)
  if (bump.status !== 0) throw new Error(`bump-version.mjs 退出码 ${bump.status}，本次发版中止（工作区未被提交）`)

  if (opts.dryRun) {
    console.log('\n[dry-run] 未提交、未打 tag。去掉 --dry-run 再跑一次即真发版。')
    return 0
  }

  // 4. bump 之后显式重建前端产物；失败即中止，绝不带着旧 mobile.js 打 tag。
  rebuildFrontendArtifacts(root)

  // 5. 提交前断言：变脏文件必须全部落在允许集合（9 个版本落点 + ui/m + sw.js）。
  //    pre-commit 重建后 git add 的产物也在这个集合里；commit 不再带 pathspec，
  //    否则这些产物会被排除在提交外，tag 树里的 mobile.js 仍是旧版本。
  const afterBump = dirtyFiles(git)
  const unexpected = afterBump.filter(f => !isAllowedReleasePath(f))
  const versionFiles = afterBump.filter(f => VERSION_TARGETS.some(t => t.rel === f))
  const artifactFiles = afterBump.filter(f => !VERSION_TARGETS.some(t => t.rel === f))
  if (unexpected.length > 0) {
    throw new Error(
      `bump/前端重建改到了允许集合之外的文件（${unexpected.length} 个），已中止，请人工核对：\n` +
      unexpected.map(f => `    ${f}`).join('\n'),
    )
  }
  if (afterBump.length === 0) {
    console.log('\n⚠ bump-version.mjs 与前端重建都没有产生任何改动（版本号已是目标值？）——跳过提交与打 tag')
    return 0
  }
  console.log(`\n▸ 版本落点已改：${versionFiles.length} 个文件；前端产物变更：${artifactFiles.length} 个文件`)

  if (opts.noCommit) {
    console.log('\n--no-commit：未提交、未打 tag。接下来你来做：')
    console.log(`  git add -A -- ${[...versionFiles, MOBILE_ARTIFACT_DIR, MOBILE_SERVICE_WORKER].join(' ')}`)
    console.log(`  git commit -m "chore(release): ${tag}"`)
    console.log(`  git tag -a ${tag} -m "OEM 发布 ${target}"`)
    return 0
  }

  // 6. 提交（不带 pathspec：pre-commit 可能刚把 ui/m、ui/sw.js 加进暂存区）
  console.log(`\n▸ 提交：chore(release): ${tag}`)
  // 显式把版本落点与两个产物路径都加入暂存区；commit 本身不再带 pathspec。
  git.run(['add', '-A', '--', ...versionFiles, MOBILE_ARTIFACT_DIR, MOBILE_SERVICE_WORKER])
  git.run(['commit', '-m', `chore(release): ${tag}`])

  const leftover = dirtyFiles(git).filter(f => isAllowedReleasePath(f))
  if (leftover.length > 0) {
    throw new Error(`提交后这些发版文件仍是脏的：${leftover.join(', ')}（可能被 .gitignore 或 assume-unchanged 挡了）`)
  }
  console.log(`▸ 提交后工作区：${dirtyFiles(git).length === 0 ? '干净' : '仍有其它改动（不属于本次发版）'}`)

  // 7. tag
  if (opts.noTag) {
    console.log(`\n--no-tag：已提交，未打 tag。需要时手动：git tag -a ${tag} -m "OEM 发布 ${target}"`)
    return printFollowUps(tag, target, branch.out || 'HEAD', opts, false)
  }
  console.log(`\n▸ 打 tag：${tag}`)
  git.run(['tag', '-a', tag, '-m', `OEM 发布 ${target}`])
  const verify = git.try(['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`])
  const head = git.try(['rev-parse', 'HEAD'])
  if (!verify.ok || !head.ok || verify.out !== head.out) {
    throw new Error(`tag ${tag} 打完后核对失败（tag=${verify.out || '?'} HEAD=${head.out || '?'}）`)
  }

  // 8. 推送（仅 --push）
  if (!opts.push) {
    return printFollowUps(tag, target, branch.out || 'HEAD', opts, true)
  }
  // 不传 --no-verify：pre-push 钩子（.githooks/）该跑就跑，发版不走后门。
  console.log(`\n▸ 推送分支与 tag 到 ${opts.remote}`)
  git.run(['push', opts.remote, `HEAD:refs/heads/${branch.out}`])
  git.run(['push', opts.remote, `refs/tags/${tag}`])
  console.log(`✓ 已推送：${branch.out} 与 ${tag}`)
  console.log('\ntag 推送会触发 .github/workflows/release.yml；进度：gh run list --workflow=release.yml --limit 3')
  return 0
}

function printFollowUps(tag, version, branch, opts, tagged) {
  console.log('\n── 后续命令（本脚本不自动推送）──────────────────────')
  console.log(`  git push ${opts.remote} ${branch}`)
  if (tagged) console.log(`  git push ${opts.remote} ${tag}`)
  console.log('')
  console.log('  推送 tag 会触发：')
  console.log('    .github/workflows/release.yml   校验 tag ↔ 版本 → 等 APK/IPA → sha256 → 建 Release')
  console.log('    .github/workflows/ios-ipa.yml   未签名 IPA（macOS runner 不稳，失败就重投）')
  console.log('    .github/workflows/ios-build.yml iOS cargo check')
  console.log('')
  console.log('  不想靠 push 触发时，手动派发（重投也走这条）：')
  console.log(`    gh workflow run release.yml --ref ${tag} -f version=${version} -f draft=true`)
  console.log('  验收：docs/release/RELEASE.md §4；回滚：同文档 §6')
  return 0
}

// ── 入口 ─────────────────────────────────────────────────────

function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`✗ ${err.message}`)
    console.error(usage())
    return 2
  }
  if (opts.help) {
    console.log(usage())
    return 0
  }

  const root = path.resolve(opts.root || process.cwd())
  if (!existsSync(absPath(root, 'package.json'))) {
    console.error(`✗ ${root} 下没有 package.json，看起来不是仓库根（用 --root 指定）`)
    return 1
  }
  if (!opts.check && !opts.version) {
    console.error('✗ 缺少 --version <目标版本>（或改用 --check）')
    console.error(usage())
    return 2
  }

  try {
    return opts.check ? runCheck(root, opts) : runRelease(root, opts)
  } catch (err) {
    console.error(`\n✗ ${err.message}`)
    return 1
  }
}

process.exit(main())
