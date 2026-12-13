import { cdCatalogRequestPath } from '../../../shared/cd-catalog'

export async function fetchPreviewCdCatalog(reference: string, cover?: string) {
  const fallback = cover
    ? 'CDのジャケット画像を取得できませんでした。'
    : 'CDの曲目表を取得できませんでした。品番やURLを確認するか、保存したHTMLを選んでください。'
  const result = await fetch(cdCatalogRequestPath(reference, cover), {
    signal: AbortSignal.timeout(12000),
  })
    .then(async (response) => ({
      ok: response.ok,
      body: (await response.json()) as {
        html?: string
        image?: string
        message?: string
      },
    }))
    .catch(() => null)
  const value = cover ? result?.body.image : result?.body.html
  if (!result?.ok || typeof value !== 'string')
    throw new Error(result?.body.message || fallback)
  return value
}
