import {
  cdCatalogCoverUrl,
  cdCatalogUrl,
  decodeCdCatalog,
  MAX_CD_CATALOG_BYTES,
} from '../../../shared/cd-catalog'
import { prepareCover } from './images'

export function cdCatalogRequest(params: URLSearchParams) {
  const reference = params.get('ref')
  const cover = params.get('cover')
  if (
    !reference ||
    reference.length > 512 ||
    cover === '' ||
    (cover?.length ?? 0) > 512
  )
    return null
  return { reference, cover }
}

async function readResource(
  url: string,
  sizeLimit: number,
  contentType: RegExp,
) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  const type = response.headers.get('content-type') ?? ''
  if (!response.ok || !response.body || !contentType.test(type)) {
    await response.body?.cancel()
    throw new Error('Unavailable resource')
  }
  const parts: Uint8Array[] = []
  let total = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > sizeLimit) {
        await reader.cancel()
        throw new Error('Resource too large')
      }
      parts.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return { bytes: Buffer.concat(parts, total), type }
}

export async function fetchCdCatalog(reference: string): Promise<string> {
  const url = cdCatalogUrl(reference)
  try {
    const { bytes, type } = await readResource(
      url,
      MAX_CD_CATALOG_BYTES,
      /^text\/html\b/iu,
    )
    return decodeCdCatalog(bytes, type)
  } catch {
    throw new Error(
      'CDの曲目表を取得できませんでした。品番やURLを確認するか、保存したHTMLを選んでください。',
    )
  }
}

export async function fetchCdCatalogCover(
  reference: string,
  source: string,
): Promise<string> {
  const url = cdCatalogCoverUrl(reference, source)
  if (!url)
    throw new Error('CDの曲目表に対応するジャケット画像が見つかりません。')
  try {
    const { bytes } = await readResource(
      url,
      4 * 1024 * 1024,
      /^image\/(?:jpe?g|png|webp)\b/iu,
    )
    const png = await prepareCover(bytes, 768)
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    throw new Error('CDのジャケット画像を取得できませんでした。')
  }
}
