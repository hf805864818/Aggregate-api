/**
 * 手机端助手图片的浏览器侧辅助：File → data URL、按需降采样、下载生成图。
 * 纯计算（尺寸 / 阈值判定）在 assistant-chat.ts；这里只包 DOM API。
 */
import { MAX_IMAGE_BYTES, imageScaleDimensions, shouldReencodeImage } from './assistant-chat'

export function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('读取图片失败'))
    image.src = src
  })
}

/** 与桌面端 assistant-images.ts 同口径：GIF 不重编码，其余长边 ≤1600 / data URL ≤1.2M 字符。 */
export async function prepareImage(file: File): Promise<string> {
  if (Number(file.size) > MAX_IMAGE_BYTES) {
    throw new Error(`图片超过 ${MAX_IMAGE_BYTES / 1024 / 1024} MB 上限`)
  }
  const raw = await readAsDataUrl(file)
  if (file.type === 'image/gif') return raw
  const image = await loadImage(raw)
  const naturalWidth = image.naturalWidth || image.width
  const naturalHeight = image.naturalHeight || image.height
  if (!shouldReencodeImage(file.type, naturalWidth, naturalHeight, raw.length)) return raw
  const size = imageScaleDimensions(naturalWidth, naturalHeight)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const context = canvas.getContext('2d')
  if (!context) return raw
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const encoded = canvas.toDataURL('image/webp', 0.86)
  return encoded.length < raw.length ? encoded : raw
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
