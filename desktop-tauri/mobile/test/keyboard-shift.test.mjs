// A2A-KEYBOARD-SCROLL-FIX 纯逻辑单测：键盘高度计算 / 聚焦输入框滚动目标选择。
//
// 跑法：node --test desktop-tauri/mobile/test/keyboard-shift.test.mjs
// 或：npm --prefix desktop-tauri/mobile run test:unit

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register('./ts-resolve-hook.mjs', import.meta.url)

const {
  FOCUS_SCROLL_PADDING,
  computeKeyboardHeight,
  computeScrollIntoViewDelta,
  computeVisibleBand,
  findScrollableAncestor,
  isEditableTarget,
} = await import('../src/core/keyboard-shift.ts')

test('computeVisibleBand：iOS resize:body（visualViewport 不缩）→ 可见下沿 = layout - 键盘高度', () => {
  assert.deepEqual(
    computeVisibleBand({ layoutHeight: 844, visualHeight: 844, visualOffsetTop: 0, keyboardHeight: 336 }),
    { top: 0, bottom: 508 },
  )
  // 键盘未弹起（kb=0）→ 全屏可见
  assert.deepEqual(
    computeVisibleBand({ layoutHeight: 844, visualHeight: 844, keyboardHeight: 0 }),
    { top: 0, bottom: 844 },
  )
})

test('computeVisibleBand：visualViewport 真正收缩（含 WebKit 平移 offsetTop）用 vv 区间', () => {
  assert.deepEqual(
    computeVisibleBand({ layoutHeight: 844, visualHeight: 508, visualOffsetTop: 0, keyboardHeight: 336 }),
    { top: 0, bottom: 508 },
  )
  // WebKit 把可见区上移 80（offsetTop>0）→ 可见区间 [80, 588]
  assert.deepEqual(
    computeVisibleBand({ layoutHeight: 844, visualHeight: 508, visualOffsetTop: 80, keyboardHeight: 336 }),
    { top: 80, bottom: 588 },
  )
  // 没有 visualViewport（undefined）→ 回落 layout - kb
  assert.deepEqual(
    computeVisibleBand({ layoutHeight: 800, keyboardHeight: 300 }),
    { top: 0, bottom: 500 },
  )
})

test('computeVisibleBand：异常值夹紧', () => {
  assert.deepEqual(
    computeVisibleBand({ layoutHeight: 844, visualHeight: 508, visualOffsetTop: 600, keyboardHeight: 336 }),
    { top: 600, bottom: 844 },
  )
  assert.deepEqual(
    computeVisibleBand({ layoutHeight: 844, keyboardHeight: 1000 }),
    { top: 0, bottom: 0 },
  )
})

test('computeKeyboardHeight：visualViewport 收缩量优先，且不再减去 offsetTop', () => {
  // iOS 竖屏 844，键盘 336 → visualViewport.height = 508
  assert.equal(computeKeyboardHeight({ layoutHeight: 844, visualHeight: 508 }), 336)
  // WebKit 为露出输入框平移了可见区（offsetTop 不影响结果，这里根本没这个入参）
  assert.equal(
    computeKeyboardHeight({ layoutHeight: 844, visualHeight: 508, docClientHeight: 844, bodyClientHeight: 844 }),
    336,
  )
  // 键盘收起：visualViewport 与布局视口同高 → 0，不回落 body 压缩量
  assert.equal(
    computeKeyboardHeight({ layoutHeight: 844, visualHeight: 844, docClientHeight: 844, bodyClientHeight: 844 }),
    0,
  )
})

test('computeKeyboardHeight：visualViewport 不可用时回落 body 压缩量（Android resize:body）', () => {
  assert.equal(
    computeKeyboardHeight({ layoutHeight: 800, docClientHeight: 800, bodyClientHeight: 500 }),
    300,
  )
  // visualHeight 为 undefined / 0：走回落
  assert.equal(
    computeKeyboardHeight({ layoutHeight: 800, visualHeight: 0, docClientHeight: 800, bodyClientHeight: 520 }),
    280,
  )
})

test('computeKeyboardHeight：异常输入夹紧到 [0, layoutHeight] 且取整', () => {
  assert.equal(computeKeyboardHeight({ layoutHeight: 844, visualHeight: 0.4 }), 844)
  assert.equal(computeKeyboardHeight({ layoutHeight: 0, visualHeight: 0 }), 0)
  assert.equal(computeKeyboardHeight({ layoutHeight: 844, visualHeight: 1200 }), 0)
  assert.equal(
    computeKeyboardHeight({ layoutHeight: 844, docClientHeight: 844, bodyClientHeight: 0 }),
    0,
  )
  assert.equal(
    computeKeyboardHeight({ layoutHeight: 844, docClientHeight: 844, bodyClientHeight: 100 }),
    744,
  )
  assert.equal(computeKeyboardHeight({ layoutHeight: 844, visualHeight: 507.6 }), 336)
})

test('isEditableTarget：文本类输入判定', () => {
  assert.equal(isEditableTarget({ tagName: 'INPUT', type: 'text' }), true)
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true)
  assert.equal(isEditableTarget({ tagName: 'INPUT', type: 'search' }), true)
  assert.equal(isEditableTarget({ tagName: 'INPUT', type: 'email' }), true)
  assert.equal(isEditableTarget({ tagName: 'INPUT', type: 'number' }), true)
  assert.equal(isEditableTarget({ tagName: 'TEXTAREA' }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true)
  // 非文本输入 / 只读 / 禁用 / 其它元素
  for (const type of ['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'file', 'color', 'hidden', 'image']) {
    assert.equal(isEditableTarget({ tagName: 'INPUT', type }), false, type)
  }
  assert.equal(isEditableTarget({ tagName: 'INPUT', type: 'text', readOnly: true }), false)
  assert.equal(isEditableTarget({ tagName: 'INPUT', type: 'text', disabled: true }), false)
  assert.equal(isEditableTarget({ tagName: 'TEXTAREA', readOnly: true }), false)
  assert.equal(isEditableTarget({ tagName: 'SELECT' }), false)
  assert.equal(isEditableTarget({ tagName: 'BUTTON' }), false)
  assert.equal(isEditableTarget(null), false)
  assert.equal(isEditableTarget(undefined), false)
})

test('findScrollableAncestor：从父节点向上找到第一个可滚动祖先', () => {
  const outer = { parentElement: null }
  const host = { id: 'host', parentElement: outer }
  const inner = { parentElement: host }
  const input = { parentElement: inner }
  const found = findScrollableAncestor(input.parentElement, node => node === host)
  assert.equal(found, host)
  // 自身可滚动也命中（从 parentElement 起步，不含 input 自身）
  assert.equal(findScrollableAncestor(input, node => node === host), host)
  // 多个可滚动祖先取最近的
  assert.equal(
    findScrollableAncestor(input, node => node === host || node === inner),
    inner,
  )
  // 没有可滚动祖先 → null
  assert.equal(findScrollableAncestor(input, () => false), null)
  assert.equal(findScrollableAncestor(null, () => true), null)
  // 走到根也只看已遍历链
  assert.equal(findScrollableAncestor(outer, () => false), null)
})

test('computeScrollIntoViewDelta：元素在键盘下方 → 向上滚动恰好露出', () => {
  // 布局视口 844，键盘上沿 508（visualViewport 高 508，offsetTop 0）
  // 滚容器 top 0 bottom 844，元素在 480..520 → 超出可见下沿 padding 16
  const delta = computeScrollIntoViewDelta({
    elTop: 480,
    elBottom: 520,
    containerTop: 0,
    containerBottom: 844,
    viewportTop: 0,
    viewportBottom: 508,
    scrollTop: 0,
    scrollHeight: 1400,
    clientHeight: 844,
    padding: 16,
  })
  // 可见下沿 = 508-16 = 492；需要 elBottom 520 ≤ 492 → 向上滚 28
  assert.equal(delta, 28)
})

test('computeScrollIntoViewDelta：元素已可见 → 0', () => {
  assert.equal(
    computeScrollIntoViewDelta({
      elTop: 200,
      elBottom: 240,
      containerTop: 0,
      containerBottom: 844,
      viewportTop: 0,
      viewportBottom: 508,
      scrollTop: 0,
      scrollHeight: 1400,
      clientHeight: 844,
    }),
    0,
  )
})

test('computeScrollIntoViewDelta：元素在可见区上方 → 向下滚回', () => {
  // scrollTop 300，容器 top 0：元素 top 100（视口上沿 0 + padding 16）
  const delta = computeScrollIntoViewDelta({
    elTop: 100,
    elBottom: 140,
    containerTop: 0,
    containerBottom: 844,
    viewportTop: 0,
    viewportBottom: 508,
    scrollTop: 300,
    scrollHeight: 1400,
    clientHeight: 844,
    padding: 16,
  })
  // 可见上沿 = 16；elTop 100 已在 16 之上吗？100 > 16 且 bottom 140 < 492 → 已可见
  assert.equal(delta, 0)
  // 元素 top -40（在视口上沿之上）→ 向下滚 56
  assert.equal(
    computeScrollIntoViewDelta({
      elTop: -40,
      elBottom: 0,
      containerTop: 0,
      containerBottom: 844,
      viewportTop: 0,
      viewportBottom: 508,
      scrollTop: 300,
      scrollHeight: 1400,
      clientHeight: 844,
      padding: 16,
    }),
    -56,
  )
})

test('computeScrollIntoViewDelta：visualViewport 平移（offsetTop>0）用布局坐标', () => {
  // 可见区 [100, 608]；容器 [0,844]；元素 560..600 → 可见下沿 608-16=592 → 超 8
  const delta = computeScrollIntoViewDelta({
    elTop: 560,
    elBottom: 600,
    containerTop: 0,
    containerBottom: 844,
    viewportTop: 100,
    viewportBottom: 608,
    scrollTop: 0,
    scrollHeight: 1400,
    clientHeight: 844,
    padding: 16,
  })
  assert.equal(delta, 8)
})

test('computeScrollIntoViewDelta：抽屉面板已抬到键盘上方（容器下沿在键盘上）按容器下沿夹', () => {
  // 容器 [200, 500]（面板 body 底 500，键盘上沿 508）；元素 480..520 → 下沿 500-16=484 → 滚 36
  const delta = computeScrollIntoViewDelta({
    elTop: 480,
    elBottom: 520,
    containerTop: 200,
    containerBottom: 500,
    viewportTop: 0,
    viewportBottom: 508,
    scrollTop: 100,
    scrollHeight: 1200,
    clientHeight: 300,
    padding: 16,
  })
  assert.equal(delta, 36)
})

test('computeScrollIntoViewDelta：夹紧在可滚动范围内', () => {
  // 需要滚 400，但只剩 100 可滚 → 100
  assert.equal(
    computeScrollIntoViewDelta({
      elTop: 900,
      elBottom: 940,
      containerTop: 0,
      containerBottom: 844,
      viewportTop: 0,
      viewportBottom: 508,
      scrollTop: 0,
      scrollHeight: 944,
      clientHeight: 844,
      padding: 16,
    }),
    100,
  )
  // 需要负向滚（-400），但 scrollTop 只有 20 → -20
  assert.equal(
    computeScrollIntoViewDelta({
      elTop: -400,
      elBottom: -360,
      containerTop: 0,
      containerBottom: 844,
      viewportTop: 0,
      viewportBottom: 508,
      scrollTop: 20,
      scrollHeight: 1400,
      clientHeight: 844,
      padding: 16,
    }),
    -20,
  )
})

test('computeScrollIntoViewDelta：内容不可滚动（scrollHeight==clientHeight）时返回 0', () => {
  assert.equal(
    computeScrollIntoViewDelta({
      elTop: 900,
      elBottom: 940,
      containerTop: 0,
      containerBottom: 844,
      viewportTop: 0,
      viewportBottom: 508,
      scrollTop: 0,
      scrollHeight: 844,
      clientHeight: 844,
      padding: 16,
    }),
    0,
  )
})

test('computeScrollIntoViewDelta：默认 padding 使用 FOCUS_SCROLL_PADDING', () => {
  assert.equal(FOCUS_SCROLL_PADDING, 16)
  const withDefault = computeScrollIntoViewDelta({
    elTop: 480,
    elBottom: 520,
    containerTop: 0,
    containerBottom: 844,
    viewportTop: 0,
    viewportBottom: 508,
    scrollTop: 0,
    scrollHeight: 1400,
    clientHeight: 844,
  })
  assert.equal(withDefault, 28)
})
