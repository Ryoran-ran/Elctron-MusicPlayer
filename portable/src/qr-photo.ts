import jsQR from 'jsqr'
import { normalizePortableRegistration } from '../../shared/portable'

const MAX_PHOTO_BYTES = 20 * 1024 * 1024
const MAX_PHOTO_PIXELS = 64 * 1024 * 1024

export async function readQRPhoto(
  file: File,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  if (!file.size || file.size > MAX_PHOTO_BYTES)
    throw new Error('20MiB以下の画像を選択してください。')
  const url = URL.createObjectURL(file)
  const image = new Image()
  const cancel = () => image.removeAttribute('src')
  signal.addEventListener('abort', cancel, { once: true })
  const canvas = document.createElement('canvas')
  try {
    image.src = url
    try {
      await image.decode()
    } catch {
      signal.throwIfAborted()
      throw new Error(
        '画像を開けませんでした。PNGやJPEGで保存した画像を選択してください。',
      )
    }
    signal.throwIfAborted()
    if (
      !image.naturalWidth ||
      !image.naturalHeight ||
      image.naturalWidth * image.naturalHeight > MAX_PHOTO_PIXELS
    )
      throw new Error(
        '画像が大きすぎます。QRコードの周囲を切り抜いてから選択してください。',
      )
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context)
      throw new Error(
        '画像を読み取れません。このブラウザーではURL入力をご利用ください。',
      )
    // Try bounded resolutions: photos and screenshots may contain very different
    // QR sizes. Yield between attempts so closing or cancelling stays effective.
    for (const maximum of [2048, 1280, 768]) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      signal.throwIfAborted()
      const scale = Math.min(
        1,
        maximum / Math.max(image.naturalWidth, image.naturalHeight),
      )
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
      const result = jsQR(pixels.data, pixels.width, pixels.height)
      signal.throwIfAborted()
      if (result?.data) return normalizePortableRegistration(result.data)
      if (scale === 1) break
    }
    throw new Error(
      'QRコードが見つかりませんでした。コードが大きく鮮明に写った写真やスクリーンショットを選択してください。',
    )
  } finally {
    signal.removeEventListener('abort', cancel)
    image.removeAttribute('src')
    canvas.width = canvas.height = 0
    URL.revokeObjectURL(url)
  }
}
