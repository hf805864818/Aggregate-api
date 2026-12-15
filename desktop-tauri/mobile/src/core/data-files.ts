import { Capacitor, registerPlugin } from '@capacitor/core'
import { isPackaged } from './servers'

/**
 * 手机端备份文件的保存 / 分享。
 *
 * 备份文件（`.a2ab`）是二进制，且当前原生工程**没有**引入
 * `@capacitor/filesystem` / `@capacitor/share` 两个 npm 包（见 ApkUpdaterPlugin 的
 * 说明：原生侧只在确有必要时自写插件；插件安装走 `<input type="file">` 同样的
 * Web 原语）。所以这里按能力逐级降级：
 *
 *   1. 若运行时已注册 Capacitor 的 `Filesystem` + `Share` 原生插件
 *      （后续补装并 `cap sync` 后自动生效，本文件零改动）：
 *      写入应用缓存目录 → 调系统分享面板（可“存储到文件”/发送到其它 App）。
 *   2. 原生 WebView 的 Web Share Level 2：`navigator.share({ files })`
 *      —— iOS WKWebView 15+ / 支持该 API 的 Android WebView 会弹出系统分享面板；
 *      必须在用户点击「保存 / 分享」的手势里调用（本函数由按钮 onClick 直接触发）。
 *   3. 浏览器 / PWA：`Blob` + `<a download>` 直接落盘（与 ModelTestImageView 同款）。
 *
 * 恢复选文件不走这里：组件内隐藏 `<input type="file" accept=".a2ab,.sql">`
 * 由用户点击触发（iOS WKWebView 与 Android WebView 都原生支持，与插件的
 * `plugins-file-install.ts` 同一路线）。
 */

type SharePlugin = {
  share(options: { title?: string; text?: string; url?: string; files?: string[] }): Promise<void>
}

type FilesystemPlugin = {
  writeFile(options: {
    path: string
    data: string
    directory: string
  }): Promise<{ uri?: string }>
}

const Share = registerPlugin<SharePlugin>('Share')
const Filesystem = registerPlugin<FilesystemPlugin>('Filesystem')

export type SaveBackupOutcome = 'shared' | 'saved' | 'downloaded' | 'cancelled'

function isAbortError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'name' in error &&
      (error as { name?: unknown }).name === 'AbortError',
  )
}

/** Blob → base64（分块，避免 String.fromCharCode 参数过多爆栈） */
async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunk = 0x8000
  const parts: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    const slice = bytes.subarray(offset, Math.min(offset + chunk, bytes.length))
    parts.push(String.fromCharCode.apply(null, Array.from(slice)))
  }
  return btoa(parts.join(''))
}

function triggerAnchorDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
}

/**
 * 把备份 Blob 交给系统保存 / 分享。必须在用户手势（点击）里调用，
 * 否则 Web Share 会抛 `NotAllowedError`（此时会落回 `<a download>`）。
 */
export async function saveOrShareBackup(
  blob: Blob,
  filename: string,
): Promise<SaveBackupOutcome> {
  const native = isPackaged()

  if (native && Capacitor.isPluginAvailable('Filesystem') && Capacitor.isPluginAvailable('Share')) {
    try {
      const data = await blobToBase64(blob)
      const written = await Filesystem.writeFile({
        path: filename,
        data,
        directory: 'CACHE',
      })
      if (written?.uri) {
        await Share.share({ title: filename, url: written.uri })
        return 'shared'
      }
    } catch (error) {
      if (isAbortError(error)) return 'cancelled'
      // 原生插件不可用 / 写缓存失败 → 继续往下走 Web 路径
    }
  }

  if (native && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file =
        typeof File === 'function'
          ? new File([blob], filename, { type: 'application/octet-stream' })
          : null
      const shareData: ShareData = file
        ? { files: [file], title: filename }
        : { title: filename, text: filename }
      if (file) {
        const canShare =
          typeof navigator.canShare === 'function' ? navigator.canShare(shareData) : true
        if (!canShare) throw new Error('files-share-unsupported')
      }
      await navigator.share(shareData)
      return 'shared'
    } catch (error) {
      if (isAbortError(error)) return 'cancelled'
      // 不支持文件分享 / 无用户手势 / 系统拒绝 → 落回下载
    }
  }

  triggerAnchorDownload(blob, filename)
  return native ? 'saved' : 'downloaded'
}
