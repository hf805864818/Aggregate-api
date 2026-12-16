// A2A-KEYBOARD-SCROLL-FIX
//
// 键盘弹起后「把聚焦输入框移到键盘上方可见区」的纯逻辑部分。
//
// 为什么需要它：
//   · `Keyboard.resize: 'body'`（capacitor.config.ts）只缩 body / 交 WKWebView 的
//     原生滚动处理，**position: fixed 的容器不跟着滚** —— bottom-sheet 的
//     `.fc-sheet-backdrop`（fixed inset:0）与整屏 fixed 覆盖层（插件商店 / MCP &
//     Skills / Agent 配置，都是 `position: fixed; inset: 0` 的 `.fc-app-shell`）
//     弹键盘后底部仍压在键盘下面，输入框被遮住。
//   · 抽屉虽有 `--fc-keyboard-height` 抬升，但抽屉内部的滚动容器
//     （`.fc-sheet-body`）不会自己滚到聚焦输入框。
//   · 键盘高度原来用 `innerHeight - vv.height - vv.offsetTop` 计算：iOS 键盘弹起
//     后 WebKit 会平移 visualViewport（offsetTop > 0）去露出输入框，减去
//     offsetTop 会把键盘高度算小，抬升量不够。
//
// 本文件只放不依赖 DOM / 浏览器全局的纯函数，便于 node --test 直接测；
// DOM 侧的遍历与写回留在 src/core/store.ts 的键盘状态机里。

/** 聚焦输入框滚入可见区时，与键盘上沿/容器边缘留出的间距（px）。 */
export const FOCUS_SCROLL_PADDING = 16

/** 键盘高度取值的输入来源。`visualHeight` 为 visualViewport.height（无则传 undefined）。 */
export interface KeyboardMetrics {
  /** 布局视口高度：window.innerHeight。 */
  layoutHeight: number
  /** visualViewport.height；iOS / 支持 visualViewport 的 WebView 会给。 */
  visualHeight?: number
  /** document.documentElement.clientHeight（兜底用）。 */
  docClientHeight?: number
  /** document.body.clientHeight（resize:'body' 压缩后的高度，兜底用）。 */
  bodyClientHeight?: number
}

/** 输入框是否属于「会唤起软键盘的文本输入」。鸭子类型，便于单测不带 DOM。 */
export interface EditableLike {
  tagName?: string
  type?: string
  isContentEditable?: boolean
  readOnly?: boolean
  disabled?: boolean
}

/** 可滚动宿主的最小形状（与 HTMLElement 兼容，便于单测传假对象）。 */
export interface ScrollHostLike {
  parentElement?: ScrollHostLike | null
  scrollHeight: number
  clientHeight: number
  scrollTop: number
}

/** 计算滚到聚焦元素所需 scrollTop 增量的输入（全部为视口坐标或容器自身量）。 */
export interface ScrollDeltaInput {
  elTop: number
  elBottom: number
  containerTop: number
  containerBottom: number
  /** 可见区上沿（visualViewport.offsetTop；无 visualViewport 时为 0）。 */
  viewportTop: number
  /** 可见区下沿 = 键盘上沿（visualViewport.offsetTop + visualViewport.height）。 */
  viewportBottom: number
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  padding?: number
}

const NON_TEXT_INPUT_TYPES = [
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'range',
  'file',
  'color',
  'hidden',
  'image',
]

const finiteOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

/**
 * 键盘实际盖住的高度（布局视口坐标，px）。
 *
 * 优先 `layoutHeight - visualHeight`（visualViewport 随键盘收缩，iOS 上最可靠）；
 * **不再减 visualViewport.offsetTop** —— 它表示 WebKit 为了露出输入框把可见区
 * 上移了多少，和键盘高度无关，减掉会把结果算小。
 * visualViewport 不可用（或高度没变）时回落到 body 压缩量：
 * `docClientHeight - bodyClientHeight`（Android `resize:'body'` 的形态）。
 */
export function computeKeyboardHeight(metrics: KeyboardMetrics): number {
  const layout = finiteOr(metrics.layoutHeight, 0)
  const visual = finiteOr(metrics.visualHeight, NaN)
  let kb = 0
  if (Number.isFinite(visual) && visual > 0 && layout > 0) {
    kb = layout - visual
  }
  if (!(kb > 0)) {
    const doc = finiteOr(metrics.docClientHeight, 0)
    const body = finiteOr(metrics.bodyClientHeight, 0)
    if (doc > 0 && body > 0) kb = doc - body
  }
  if (!Number.isFinite(kb) || kb < 0) kb = 0
  if (layout > 0 && kb > layout) kb = layout
  return Math.round(kb)
}

/** 是否是会唤起软键盘的文本输入（input 文本类 / textarea / contenteditable）。 */
export function isEditableTarget(el: EditableLike | null | undefined): boolean {
  if (!el || typeof el !== 'object') return false
  if (el.isContentEditable) return true
  if (el.disabled) return false
  const tag = (el.tagName || '').toUpperCase()
  if (tag === 'TEXTAREA') return !el.readOnly
  if (tag === 'INPUT') {
    const type = (el.type || 'text').toLowerCase()
    if (NON_TEXT_INPUT_TYPES.includes(type)) return false
    return !el.readOnly
  }
  return false
}

/**
 * 从 `start`（通常是聚焦元素的 parentElement）向上走，找第一个可滚动且确实
 * 溢出的祖先。`isScrollable` 由调用方按 DOM 样式判定（overflowY 与溢出量）。
 */
export function findScrollableAncestor<T extends { parentElement?: T | null }>(
  start: T | null | undefined,
  isScrollable: (node: T) => boolean,
): T | null {
  let node = start ?? null
  while (node) {
    if (isScrollable(node)) return node
    node = node.parentElement ?? null
  }
  return null
}

/** 可见区取值的输入（layout 视口坐标，px）。 */
export interface VisibleBandInput {
  layoutHeight: number
  visualHeight?: number
  visualOffsetTop?: number
  /** 由 computeKeyboardHeight 得到的键盘高度（用于 visualViewport 未收缩时，即 iOS resize:'body'）。 */
  keyboardHeight: number
}

/** layout 视口坐标下的可见区（键盘上沿之上）。 */
export interface VisibleBand {
  top: number
  bottom: number
}

/**
 * 计算「键盘上沿之上」的可见纵坐标区间（layout 视口坐标，getBoundingClientRect 同坐标系）。
 *
 * · visualViewport 真的收缩了（visualHeight 比 layoutHeight 小）：可见区就是
 *   `[visualOffsetTop, visualOffsetTop + visualHeight]`。iOS 键盘弹起后 WebKit
 *   可能把可见区上移（offsetTop > 0），必须带上它。
 * · visualViewport 没缩（iOS `resize:'body'`：Capacitor 只把 body 改成
 *   `screenHeight - keyboardHeight`，webView 视口不变）：可见区是
 *   `[0, layoutHeight - keyboardHeight]`。
 */
export function computeVisibleBand(input: VisibleBandInput): VisibleBand {
  const layout = Math.max(0, finiteOr(input.layoutHeight, 0))
  const visual = finiteOr(input.visualHeight, NaN)
  const kb = Math.max(0, finiteOr(input.keyboardHeight, 0))
  const vvShrunk = Number.isFinite(visual) && visual > 0 && layout > 0 && visual < layout - 1
  if (vvShrunk) {
    const top = Math.min(layout, Math.max(0, finiteOr(input.visualOffsetTop, 0)))
    const bottom = Math.min(layout, top + visual)
    return { top, bottom: Math.max(top, bottom) }
  }
  const bottom = Math.max(0, layout - kb)
  return { top: 0, bottom }
}

/**
 * 让 `[elTop, elBottom]` 落入 `[视口上沿, 键盘上沿] ∩ [容器上沿, 容器下沿]`
 * 所需的 scrollTop 增量（已按滚动范围夹紧，整数 px）。已经完整可见时返回 0。
 */
export function computeScrollIntoViewDelta(input: ScrollDeltaInput): number {
  const padding = Math.max(0, finiteOr(input.padding, FOCUS_SCROLL_PADDING))
  const rawTop = Math.max(input.containerTop, input.viewportTop)
  const rawBottom = Math.min(input.containerBottom, input.viewportBottom)
  const visibleTop = rawTop + padding
  const visibleBottom = rawBottom - padding
  let delta = 0
  if (visibleBottom <= visibleTop) {
    // 可见区被键盘压得比两端 padding 还窄：至少把元素顶到可见区上沿。
    delta = input.elTop - rawTop
  } else if (input.elBottom > visibleBottom) {
    delta = input.elBottom - visibleBottom
  } else if (input.elTop < visibleTop) {
    delta = input.elTop - visibleTop
  }
  if (delta === 0) return 0
  const maxScroll = Math.max(0, input.scrollHeight - input.clientHeight)
  const next = Math.min(maxScroll, Math.max(0, input.scrollTop + delta))
  return Math.round(next - input.scrollTop)
}
