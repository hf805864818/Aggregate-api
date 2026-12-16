/**
 * 手机端文件读写 / 分享辅助（G-17）。
 *
 * 本工程没有安装 @capacitor/filesystem / @capacitor/share：
 *   - 选文件沿用 `plugins-file-install.ts` 同一口径（`<input type="file">`，iOS WKWebView
 *     与 Android WebView 原生支持），不引入新的原生依赖；
 *   - 导出结果优先走系统分享（navigator.share，支持文件时带 File，否则分享文本），
 *     失败或不可用时回退 Blob `<a download>`；界面同时始终展示 JSON 内容并提供复制，
 *     保证没有原生文件插件时也能拿到完整文件内容。
 */

export type SaveShareOutcome =
  | { via: 'share' }
  | { via: 'download' }
  | { via: 'canceled' }
  | { via: 'unsupported' }

function isAbortError(error: unknown): boolean {
  return (
    (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

export const MAX_IMPORT_FILES = 20
export const MAX_IMPORT_FILE_BYTES = 8 * 1024 * 1024
export const MAX_IMPORT_ACCOUNTS = 5000

export type ImportSelectionLimitError =
  | { code: 'too_many_files'; max: number }
  | { code: 'file_too_large'; name: string; maxBytes: number }

/** 读文件前用 File.size / 文件数拦截，避免大文件或多文件把 WebView 读爆。 */
export function importSelectionLimitError(
  files: ReadonlyArray<{ name?: string; size: number }>,
): ImportSelectionLimitError | null {
  if (files.length > MAX_IMPORT_FILES) {
    return { code: 'too_many_files', max: MAX_IMPORT_FILES }
  }
  for (const file of files) {
    if (Number(file.size) > MAX_IMPORT_FILE_BYTES) {
      return {
        code: 'file_too_large',
        name: String(file.name || ''),
        maxBytes: MAX_IMPORT_FILE_BYTES,
      }
    }
  }
  return null
}

export function importAccountLimitExceeded(count: number): boolean {
  return Number.isFinite(count) && count > MAX_IMPORT_ACCOUNTS
}

/** 选中的文件读成文本：优先 File.text()，老 WebView 回退 FileReader。 */
export async function readPickedFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text()
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsText(file)
  })
}

function triggerDownload(fileName: string, text: string, mime: string): boolean {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return false
  }
  try {
    const blob = new Blob([text], { type: mime })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.rel = 'noopener'
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    return true
  } catch {
    return false
  }
}

/**
 * 保存 / 分享一段文本文件。
 * 先试系统分享（可分享文件时带文件），取消则返回 canceled，不自动再下载；
 * 分享不可用或失败时回退浏览器下载。
 */
export async function shareOrDownloadTextFile(
  fileName: string,
  text: string,
  mime = 'application/json',
): Promise<SaveShareOutcome> {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const file = typeof File !== 'undefined' ? new File([text], fileName, { type: mime }) : null
    const candidates: ShareData[] = []
    if (file) candidates.push({ files: [file], title: fileName })
    candidates.push({ title: fileName, text })
    for (const data of candidates) {
      if (
        data.files &&
        typeof navigator.canShare === 'function' &&
        !navigator.canShare(data)
      ) {
        continue
      }
      try {
        await navigator.share(data)
        return { via: 'share' }
      } catch (error) {
        if (isAbortError(error)) return { via: 'canceled' }
        // 当前候选不被支持（例如该 WebView 只接受文本分享）：继续尝试下一种。
      }
    }
  }
  if (triggerDownload(fileName, text, mime)) return { via: 'download' }
  return { via: 'unsupported' }
}
