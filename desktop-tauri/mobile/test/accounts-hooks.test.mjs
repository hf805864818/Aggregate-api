import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = name => readFileSync(resolve(root, name), 'utf8')

test('A2A-ACCOUNTS-HOOKS-FIX AccountsView 不在 list.map 内调用 useUsageClock', () => {
  const app = read('src/views/AccountsView.tsx')
  assert.match(app, /A2A-ACCOUNTS-HOOKS-FIX/)
  const calls = app.match(/useUsageClock\s*\(/g) || []
  assert.equal(
    calls.length,
    1,
    'AccountsView 只能有顶层一次 useUsageClock；在 list.map 内调用会让折叠/展开时 hook 数量变化，触发 React #300/#310',
  )
  assert.match(app, /const quotaNow = useUsageClock\(/)
  const mapStart = app.indexOf('list.map(acc => {')
  assert.ok(mapStart > 0, '应能定位到账户列表的 list.map 渲染')
  assert.doesNotMatch(app.slice(mapStart), /useUsageClock\s*\(/, 'list.map 渲染体内不得调用 useUsageClock')
})

test('A2A-ACCOUNTS-HOOKS-FIX SegmentedControl 的 scrollerRef/useEffect 不在 if (scrollable) 内', () => {
  const ui = read('src/ui/components.tsx')
  assert.doesNotMatch(ui, /if \(scrollable\) \{\s*\n\s*const scrollerRef = useRef/)
  assert.match(
    ui,
    /const scrollerRef = useRef<HTMLDivElement \| null>\(null\)\s*\n\s*useEffect\(\(\) => \{\s*\n\s*if \(!scrollable\) return/,
  )
})
