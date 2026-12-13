import sharp from 'sharp'

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

export async function prepareCover(
  bytes: Uint8Array,
  maxDimension?: number,
): Promise<Buffer> {
  if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('画像は20MB以下にしてください。')
  }
  try {
    const image = sharp(bytes, {
      limitInputPixels: maxDimension ? 16_000_000 : 144_000_000,
      animated: false,
    })
    const metadata = await image.metadata()
    if (!['jpeg', 'png', 'webp'].includes(metadata.format ?? '')) {
      throw new Error('JPEG・PNG・WebP画像を選択してください。')
    }
    if (
      !metadata.width ||
      !metadata.height ||
      metadata.width > 12000 ||
      metadata.height > 12000
    ) {
      throw new Error('画像の幅・高さは12,000px以下にしてください。')
    }
    image.rotate()
    if (maxDimension)
      image.resize(maxDimension, maxDimension, {
        fit: 'inside',
        withoutEnlargement: true,
      })
    return await image.png().toBuffer()
  } catch (error) {
    if (
      error instanceof Error &&
      /選択してください|以下にしてください/.test(error.message)
    )
      throw error
    throw new Error(
      'この画像を読み込めません。有効なJPEG・PNG・WebP画像を選択してください。',
    )
  }
}
