#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * i18n 缺译门禁 —— 统计「基线有键、目标语言没有（键缺失或值为空串）」的条目。
 *
 *   node scripts/i18n-check.mjs                    # 只报告，恒 exit 0
 *   node scripts/i18n-check.mjs --strict           # 有任何缺译 → exit 1
 *   node scripts/i18n-check.mjs --max-missing 50   # 缺译总数 > 50 → exit 1（渐进收紧用）
 *
 * 退出码：0 通过 / 1 门禁失败 / 2 环境或参数错误。纯 Node 内置模块，无第三方依赖。
 *
 * ── 基线怎么定（探测逻辑）──────────────────────────────────────
 * 上游把「简体中文」当文案源语言，**键本身就是简体原文**，所以 `i18n-src` 下通常
 * 没有独立的 zh-Hans 目录。探测顺序：
 *
 *   1. `i18n-src/zh-Hans`  存在 → 用它当基线；
 *   2. `i18n-src/zh-CN`    存在 → 用它当基线（同一语言的历史命名）；
 *   3. 两者都不存在        → 回退 `en`，并在报告首行注明「回退」。
 *
 * 当前仓库命中第 3 条：`i18n-src` 下只有 en / ja / ko / pt-BR / zh-Hant 五个目录，
 * 简体中文以「键」的形式分散在五个 locale 的 JSON 里，没有独立目录。
 * 需要临时换基线时用 `--baseline <locale>`（仍要求该目录存在）。
 *
 * ── 什么算「缺译」────────────────────────────────────────────
 * 对非基线 locale 的每个 domain：基线有键、而该 locale「键不存在」或「值是空串 /
 * 纯空白 / 非字符串」，记 1 条缺译。依据是 build.mjs 的编译规则——空值键**跳过不
 * 输出**，运行时 t() 回落简体原文，所以空串等价于「这条没翻译」。
 *
 * 两条与上游语义对齐的例外（不这么做，报出来的数字大部分是假阴性）：
 *
 *   · 复数变体键（`…#zero|one|two|few|many|other`）不计缺译。build.mjs 明确
 *     「复数变体只用人工译文；缺省时回退基础键」，即这类键缺席是设计允许的。
 *   · zh-Hant 是**生成式语言**：build.mjs 用 opencc(cn→twp) + zh-hant-glossary.json
 *     把简体键直接生成繁体，`i18n-src/zh-Hant` 里的非空值只是「人工覆盖」。因此
 *     zh-Hant 的空值/缺键**不是缺译**，本脚本将其单列为「生成覆盖」而不计入缺译；
 *     人工覆盖率另附在摘要里，供翻译排期参考。
 *
 * 基线自身若落在 en（回退态），en 里的空值同样意味着「英文没翻」，但它是基线、
 * 不参与比对，所以单独统计成「基线空值」一并提示——它恰好是多数其它 locale 缺译
 * 的同一个根源，修一次能同时消掉几份缺译。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..')
const DEFAULT_SRC = path.join(REPO_ROOT, 'desktop-tauri', 'i18n', 'i18n-src')

/** 简体中文源的候选目录名，按优先级探测 */
const BASELINE_CANDIDATES = ['zh-Hans', 'zh-CN']
/** 候选目录都不存在时的回退基线 */
const FALLBACK_BASELINE = 'en'
/** 生成式语言：空值由 build.mjs 用 opencc 生成，不算缺译 */
const GENERATED_LOCALES = new Set(['zh-Hant'])
/** 复数变体后缀：build.mjs 里同样跳过生成，缺省即回退基础键，不计缺译 */
const PLURAL_VARIANT = /#(?:zero|one|two|few|many|other)$/u

/* ─── 显示宽度（CJK 记 2 列，保证表格对齐）─────────────────── */

const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/u

function visWidth(text) {
  let width = 0
  for (const ch of text) width += WIDE.test(ch) ? 2 : 1
  return width
}

const padEnd = (text, cols) => text + ' '.repeat(Math.max(0, cols - visWidth(text)))
const padStart = (text, cols) => ' '.repeat(Math.max(0, cols - visWidth(text))) + text

/** 按显示宽度截断，超出补省略号 */
function clip(text, cols) {
  let out = ''
  let width = 0
  for (const ch of text) {
    const next = WIDE.test(ch) ? 2 : 1
    if (width + next > cols - 1) return `${out}…`
    out += ch
    width += next
  }
  return out
}

/* ─── 参数与小工具 ─────────────────────────────────────────── */

const USAGE = `i18n 缺译门禁

用法：node scripts/i18n-check.mjs [选项]

  --strict              有任何缺译即失败（等同于 --max-missing 0）
  --max-missing <N>     缺译总数超过 N 才失败；默认不设阈值（只报告，exit 0）
  --baseline <locale>   指定基线 locale（默认探测 zh-Hans → zh-CN → en）
  --src <dir>           指定 i18n-src 目录（默认 <repo>/desktop-tauri/i18n/i18n-src）
  --include-generated   把生成式语言（zh-Hant）的空值也算作缺译（审计用，见下方说明）
  -h, --help            显示本帮助

退出码：0 通过 / 1 门禁失败 / 2 环境或参数错误`

function parseArgs(argv) {
  const opts = { strict: false, maxMissing: null, baseline: null, src: null, includeGenerated: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const eq = arg.indexOf('=')
    const name = eq === -1 ? arg : arg.slice(0, eq)
    const inlineValue = eq === -1 ? null : arg.slice(eq + 1)
    const takeValue = () => {
      if (inlineValue !== null) return inlineValue
      const next = argv[++i]
      if (next === undefined) usageError(`${name} 缺少取值`)
      return next
    }
    switch (name) {
      case '--strict':
        opts.strict = true
        break
      case '--max-missing': {
        const raw = takeValue()
        const value = Number(raw)
        if (!Number.isInteger(value) || value < 0) usageError(`--max-missing 需要非负整数，收到 ${JSON.stringify(raw)}`)
        opts.maxMissing = value
        break
      }
      case '--baseline':
        opts.baseline = takeValue()
        break
      case '--src':
        opts.src = takeValue()
        break
      case '--include-generated':
        opts.includeGenerated = true
        break
      case '-h':
      case '--help':
        opts.help = true
        break
      default:
        usageError(`未知参数 ${JSON.stringify(arg)}`)
    }
  }
  return opts
}

function usageError(message) {
  process.stderr.write(`i18n-check: ${message}\n\n${USAGE}\n`)
  process.exit(2)
}

function fatal(message) {
  process.stderr.write(`i18n-check: ${message}\n`)
  process.exit(2)
}

const isBlank = value => typeof value !== 'string' || value.trim() === ''

/** 一次运行内源文件不会变，缓存避免每个语言重复解析基线 */
const JSON_CACHE = new Map()

function readJson(file) {
  if (JSON_CACHE.has(file)) return JSON_CACHE.get(file)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    fatal(`读取失败 ${file}：${error.message}`)
  }
  let table
  try {
    table = JSON.parse(raw)
  } catch (error) {
    fatal(`${file} 不是合法 JSON：${error.message}`)
  }
  if (table === null || typeof table !== 'object' || Array.isArray(table)) {
    fatal(`${file} 顶层不是对象（i18n 源是「键 → 译文」的扁平字典）`)
  }
  JSON_CACHE.set(file, table)
  return table
}

const listDirs = dir => fs.readdirSync(dir, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort()

const listJson = dir => fs.readdirSync(dir)
  .filter(name => name.endsWith('.json'))
  .sort()

const rel = target => path.relative(REPO_ROOT, target).split(path.sep).join('/')

/* ─── 基线探测 ─────────────────────────────────────────────── */

function resolveBaseline(srcDir, forced) {
  if (forced) {
    if (!fs.existsSync(path.join(srcDir, forced))) fatal(`--baseline ${forced} 指定的目录不存在：${rel(path.join(srcDir, forced))}`)
    return { locale: forced, traced: `--baseline 指定 ${forced}` }
  }
  for (const candidate of BASELINE_CANDIDATES) {
    if (fs.existsSync(path.join(srcDir, candidate))) {
      return { locale: candidate, traced: `探测命中 ${candidate}` }
    }
  }
  const fallbackDir = path.join(srcDir, FALLBACK_BASELINE)
  if (!fs.existsSync(fallbackDir)) {
    fatal(`基线探测失败：${BASELINE_CANDIDATES.join(' / ')} 与 ${FALLBACK_BASELINE} 都不存在于 ${rel(srcDir)}`)
  }
  return {
    locale: FALLBACK_BASELINE,
    traced: `探测 ${BASELINE_CANDIDATES.join(' / ')} 均不存在 → 回退 ${FALLBACK_BASELINE}（简体原文以「键」形式内嵌，无独立目录）`,
  }
}

/* ─── 统计 ─────────────────────────────────────────────────── */

function scan(srcDir, baseline, locales, domains, includeGenerated) {
  const rows = []
  const summary = []
  const missingFiles = []
  let grandMissing = 0

  // 基线自身：空值数 + 复数变体数，仅作提示，不参与门禁
  let baselineKeys = 0
  let baselineBlank = 0
  let pluralKeys = 0
  const baselineBlankDomains = new Map()
  for (const domain of domains) {
    const table = readJson(path.join(srcDir, baseline, domain))
    let blanks = 0
    for (const [key, value] of Object.entries(table)) {
      baselineKeys++
      if (PLURAL_VARIANT.test(key)) { pluralKeys++; continue }
      if (isBlank(value)) { blanks++; baselineBlank++ }
    }
    if (blanks > 0) baselineBlankDomains.set(domain, blanks)
  }

  for (const locale of locales) {
    if (locale === baseline) continue
    const generated = GENERATED_LOCALES.has(locale) && !includeGenerated
    const totals = { locale, missing: 0, generatedCovered: 0, manual: 0, extra: 0 }

    for (const domain of domains) {
      const baseTable = readJson(path.join(srcDir, baseline, domain))
      const targetPath = path.join(srcDir, locale, domain)
      const fileExists = fs.existsSync(targetPath)
      if (!fileExists) missingFiles.push(`${locale}/${domain}`)
      const targetTable = fileExists ? readJson(targetPath) : null

      let missing = 0
      let covered = 0
      let manual = 0
      const samples = []
      for (const key of Object.keys(baseTable)) {
        if (PLURAL_VARIANT.test(key)) continue
        const hasKey = targetTable !== null && Object.hasOwn(targetTable, key)
        const blank = !hasKey || isBlank(targetTable[key])
        if (!blank) {
          manual++
          continue
        }
        if (generated) { covered++; continue }
        // 基线源值本身为空的键没有可翻译文案，不是目标语言漏译；仍保留在
        // baselineBlank 诊断统计中，非空基线键的缺译门禁保持零容忍。
        if (isBlank(baseTable[key])) continue
        missing++
        if (samples.length < 3) samples.push(key)
      }

      if (generated) {
        totals.generatedCovered += covered
        totals.manual += manual
        continue
      }

      if (missing > 0) {
        rows.push({ locale, domain, missing, samples, fileExists })
        totals.missing += missing
      }
    }

    totals.extra = countExtras(srcDir, baseline, locale, domains)
    grandMissing += totals.missing
    summary.push(totals)
  }

  return { rows, summary, missingFiles, grandMissing, baselineKeys, baselineBlank, pluralKeys, baselineBlankDomains }
}

/** locale 有、基线没有的键数——通常是基线漏收（en 落后），不算缺译但值得提示 */
function countExtras(srcDir, baseline, locale, domains) {
  let extras = 0
  for (const domain of domains) {
    const baseTable = readJson(path.join(srcDir, baseline, domain))
    const targetPath = path.join(srcDir, locale, domain)
    if (!fs.existsSync(targetPath)) continue
    const targetTable = readJson(targetPath)
    for (const key of Object.keys(targetTable)) {
      if (!Object.hasOwn(baseTable, key)) extras++
    }
  }
  return extras
}

/* ─── 报告 ─────────────────────────────────────────────────── */

function report(opts, baselineInfo, locales, domains, result) {
  const out = []
  const push = line => out.push(line)
  const generated = locales.filter(locale => GENERATED_LOCALES.has(locale))

  push('i18n 缺译报告')
  push(`  基线: ${baselineInfo.locale}（${baselineInfo.traced}）`)
  push(`  源目录: ${rel(opts.src ?? DEFAULT_SRC)}`)
  push(`  语言: ${locales.map(locale => (locale === baselineInfo.locale ? `${locale}(基线)` : GENERATED_LOCALES.has(locale) ? `${locale}(生成式)` : locale)).join(', ')}`)
  push(`  域: ${domains.length} 个 · 基线键 ${result.baselineKeys} 条 · 跳过复数变体键 ${result.pluralKeys} 条`)
  push('')

  const sortedRows = [...result.rows].sort((a, b) =>
    a.locale.localeCompare(b.locale) || b.missing - a.missing || a.domain.localeCompare(b.domain))

  if (sortedRows.length === 0) {
    push('✅ 未发现缺译。')
  } else {
    const header = ['locale', 'domain', '缺译', '示例键']
    const widths = [10, 24, 4]
    push(`  ${padEnd(header[0], widths[0])}${padEnd(header[1], widths[1])}${padStart(header[2], widths[2])}  ${header[3]}`)
    push('  ' + '─'.repeat(96))
    for (const row of sortedRows) {
      const domainLabel = row.fileExists ? row.domain : `${row.domain} ⚠无文件`
      const samples = row.samples.map(key => clip(JSON.stringify(key), 22)).join(' | ')
      push(`  ${padEnd(row.locale, widths[0])}${padEnd(clip(domainLabel, widths[1] - 1), widths[1])}${padStart(String(row.missing), widths[2])}  ${samples}`)
    }
    push('')
  }

  push(`  ${padEnd('locale', 10)}${padStart('缺译', 6)}${padStart('生成覆盖', 12)}${padStart('人工覆盖', 12)}${padStart('基线外多余键', 14)}`)
  push('  ' + '─'.repeat(96))
  for (const totals of result.summary) {
    const manualCell = GENERATED_LOCALES.has(totals.locale) ? String(totals.manual) : '—'
    push(`  ${padEnd(totals.locale, 10)}${padStart(String(totals.missing), 6)}${padStart(String(totals.generatedCovered), 12)}${padStart(manualCell, 12)}${padStart(String(totals.extra), 14)}`)
  }
  push(`  ${padEnd('合计', 10)}${padStart(String(result.grandMissing), 6)}`)
  push('')

  if (generated.length > 0) {
    push(`  注：${generated.join(' / ')} 是生成式语言，空值由 build.mjs 用 opencc 生成，不计缺译；`)
    push('      「生成覆盖」= 靠生成补上的条数，「人工覆盖」= i18n-src 里已有人工译文的条数。')
  }
  if (result.baselineBlank > 0) {
    const detail = [...result.baselineBlankDomains.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([domain, count]) => `${domain} ${count}`)
      .join(' · ')
    push(`  注：基线 ${baselineInfo.locale} 自身还有 ${result.baselineBlank} 条空值（${detail}），`)
    push('      这类键没有可翻译的源文案，不计入目标语言缺译（仍在上方诊断统计中）。')
  }
  if (result.missingFiles.length > 0) {
    push(`  ⚠ 以下域文件在目标语言里整份缺失，已按「全部键缺译」计：${result.missingFiles.join(', ')}`)
  }
  const extras = result.summary.reduce((sum, totals) => sum + totals.extra, 0)
  if (extras > 0) {
    push(`  提示：另有 ${extras} 个键只在非基线语言里出现（基线没收），不计缺译，但会让各语言键集漂移。`)
  }
  push('')

  // 门禁结论：--strict 等价于阈值 0，两者都给时取更严的
  const threshold = opts.strict ? 0 : opts.maxMissing

  if (threshold === null) {
    push(`门禁: 未设阈值，仅报告（缺译总数 ${result.grandMissing}，exit 0）`)
  } else if (result.grandMissing > threshold) {
    push(`门禁: 缺译总数 ${result.grandMissing} > 阈值 ${threshold} → exit 1`)
  } else {
    push(`门禁: 缺译总数 ${result.grandMissing} ≤ 阈值 ${threshold} → exit 0`)
  }

  process.stdout.write(out.join('\n') + '\n')
  return threshold
}

/* ─── 主流程 ───────────────────────────────────────────────── */

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const srcDir = opts.src ? path.resolve(REPO_ROOT, opts.src) : DEFAULT_SRC
  if (!fs.existsSync(srcDir)) fatal(`i18n 源目录不存在：${rel(srcDir)}（用 --src 指定其他目录）`)

  const baselineInfo = resolveBaseline(srcDir, opts.baseline)
  const locales = listDirs(srcDir)
  if (locales.length === 0) fatal(`${rel(srcDir)} 下没有任何语言目录`)
  if (!locales.includes(baselineInfo.locale)) fatal(`基线 ${baselineInfo.locale} 不在语言目录列表里`)

  const domainDir = path.join(srcDir, baselineInfo.locale)
  const domains = listJson(domainDir).filter(name => name !== 'manifest.json')
  if (domains.length === 0) fatal(`基线 ${baselineInfo.locale} 下没有任何 domain JSON`)

  const result = scan(srcDir, baselineInfo.locale, locales, domains, opts.includeGenerated)
  const threshold = report(opts, baselineInfo, locales, domains, result)
  if (threshold !== null && result.grandMissing > threshold) process.exitCode = 1
}

main()
