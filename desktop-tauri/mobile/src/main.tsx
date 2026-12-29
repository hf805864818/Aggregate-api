import { Component, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './ui/flclash.css'
import './ui/flclash-controls.css'
import './ui/requests.css'

/**
 * A2A-MOBILE-RUNTIME-FIX：Android 系统 WebView（minSdk 24 可能是 Chrome 58–90）
 * 缺少的运行时 API 兜底。这些 API 在 iOS WKWebView 上都有，但旧 Android
 * WebView 上直接 ReferenceError，首屏或某个页面渲染到一半就白屏 / 冻住。
 * 必须在任何业务模块执行前安装（本文件顶部的 import 已被提升，所以这段放在
 * 模块最前仍早于 React 渲染，但晚于静态 import —— 因此只兜底渲染期调用）。
 */
function installRuntimeCompat(): void {
  const g = globalThis as unknown as Record<string, unknown>
  const root = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : g
  // structuredClone（Chrome 98+）：多数调用方只传 JSON 形状的普通对象/数组
  if (typeof root.structuredClone !== 'function') {
    root.structuredClone = function clone<T>(value: T): T {
      if (value === null || typeof value !== 'object') return value
      try {
        return JSON.parse(JSON.stringify(value)) as T
      } catch {
        return value
      }
    }
  }
  // crypto.randomUUID（Chrome 92+）
  const cryptoObj = root.crypto as { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } | undefined
  if (cryptoObj && typeof cryptoObj.randomUUID !== 'function') {
    cryptoObj.randomUUID = function randomUUID(): string {
      const bytes = new Uint8Array(16)
      if (typeof cryptoObj.getRandomValues === 'function') cryptoObj.getRandomValues(bytes)
      else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    }
  }
  // Array.prototype.toSorted / toReversed（Chrome 110+）
  const proto = Array.prototype as unknown as Record<string, unknown>
  if (typeof proto.toSorted !== 'function') {
    proto.toSorted = function toSorted<T>(this: T[], compareFn?: (a: T, b: T) => number): T[] {
      return [...this].sort(compareFn)
    }
  }
  if (typeof proto.toReversed !== 'function') {
    proto.toReversed = function toReversed<T>(this: T[]): T[] {
      return [...this].reverse()
    }
  }
  if (typeof proto.findLast !== 'function') {
    proto.findLast = function findLast<T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown): T | undefined {
      for (let i = this.length - 1; i >= 0; i -= 1) if (predicate(this[i], i, this)) return this[i]
      return undefined
    }
  }
  const stringProto = String.prototype as unknown as Record<string, unknown>
  if (typeof stringProto.replaceAll !== 'function') {
    stringProto.replaceAll = function replaceAll(this: string, search: unknown, replacement: unknown): string {
      if (search instanceof RegExp) return this.replace(search, String(replacement))
      return this.split(String(search)).join(String(replacement))
    }
  }
  // Promise.withResolvers（Chrome 119+）
  const PromiseCtor = Promise as unknown as Record<string, unknown>
  if (typeof PromiseCtor.withResolvers !== 'function') {
    PromiseCtor.withResolvers = function withResolvers<T>() {
      let resolve!: (value: T | PromiseLike<T>) => void
      let reject!: (reason?: unknown) => void
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
      return { promise, resolve, reject }
    }
  }
  // crypto.subtle 缺失时（http origin）不抛 ReferenceError，保持 undefined 语义
}
installRuntimeCompat()

/** A2A-MOBILE-RUNTIME-FIX：任何 React 子树异常都落到可读的兜底屏，而不是白屏。 */
class RuntimeErrorBoundary extends Component<{ children: ReactNode }, { message: string; stack: string }> {
  state = { message: '', stack: '' }
  static getDerivedStateFromError(error: unknown) {
    return {
      message: error instanceof Error ? error.message : String(error ?? '未知错误'),
      stack: error instanceof Error ? (error.stack || '').slice(0, 1200) : '',
    }
  }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    // eslint-disable-next-line no-console
    console.error('[A2A] 未捕获的界面异常', error, info?.componentStack || '')
  }
  render() {
    if (!this.state.message) return this.props.children
    return (
      <div style={{ padding: 24, fontFamily: 'system-ui, sans-serif', color: '#e5e7eb', background: '#0f1013', minHeight: '100vh', boxSizing: 'border-box' }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>界面渲染出错</h2>
        <p style={{ margin: '0 0 12px', fontSize: 13, lineHeight: 1.5, color: '#9ca3af', wordBreak: 'break-word' }}>
          {this.state.message}
        </p>
        {this.state.stack ? (
          <pre style={{ fontSize: 11, lineHeight: 1.4, color: '#6b7280', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 220, overflow: 'auto' }}>
            {this.state.stack}
          </pre>
        ) : null}
        <button
          type="button"
          onClick={() => { this.setState({ message: '', stack: '' }); try { window.location.reload() } catch { /* ignore */ } }}
          style={{ marginTop: 14, padding: '8px 16px', borderRadius: 999, border: 'none', background: '#3b82f6', color: '#fff', fontSize: 13 }}
        >
          重新加载
        </button>
      </div>
    )
  }
}

// 全局未捕获错误也打一份到 console，便于 Android chrome://inspect 排查
if (typeof window !== 'undefined') {
  window.addEventListener('error', event => {
    // eslint-disable-next-line no-console
    console.error('[A2A] window.error', event.message, event.filename, event.lineno, event.error)
  })
  window.addEventListener('unhandledrejection', event => {
    // eslint-disable-next-line no-console
    console.error('[A2A] unhandledrejection', event.reason)
  })
}
import './ui/quota.css'

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(
    <RuntimeErrorBoundary>
      <App />
    </RuntimeErrorBoundary>,
  )
}
