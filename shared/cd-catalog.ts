import { danceStyle, type DanceStyle } from './tags'

const shop = 'https://musicmarket.jp'
export const MAX_CD_CATALOG_BYTES = 512 * 1024

export function cdCatalogUrl(reference: string): string {
  const input = reference.trim().normalize('NFKC')
  const code = input.toUpperCase()
  if (/^(?:D?\d{3,6}|BED-\d+)$/u.test(code))
    return `${shop}/www_imp_CD/${code.startsWith('D') ? code : `D${code}`}.htm`
  if (/^(?:JD-\d+|PEP\d+|NP-\d+)$/u.test(code))
    return `${shop}/www_jpn_CD/${code}.htm`
  try {
    const url = new URL(input)
    if (
      [shop, 'https://www.musicmarket.jp'].includes(url.origin) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/www_(?:imp|jpn)_CD\/[A-Za-z0-9_-]+\.htm$/u.test(url.pathname)
    )
      return `${shop}${url.pathname}`
  } catch {
    // Invalid values use the same guidance as unsupported addresses.
  }
  throw new Error(
    'フオノのCD曲目ページのURL、または対応する品番を入力してください。',
  )
}

export function cdCatalogCoverUrl(
  reference: string,
  source: string,
): string | undefined {
  const page = cdCatalogUrl(reference)
  try {
    const image = new URL(source, page)
    if (
      ![shop, 'https://www.musicmarket.jp'].includes(image.origin) ||
      image.username ||
      image.password ||
      image.search ||
      image.hash
    )
      return
    const filename =
      /^\/Jacket(?:-[a-z0-9]+)?\/([a-z0-9_-]+)\.(?:jpe?g|png|webp)$/iu.exec(
        image.pathname,
      )?.[1]
    const pageCode = /\/([a-z0-9_-]+)\.htm$/iu.exec(page)?.[1]?.toLowerCase()
    if (!filename || !pageCode) return
    const codes = page.includes('/www_imp_CD/')
      ? [pageCode, pageCode.replace(/^d/u, '')]
      : [pageCode]
    if (codes.includes(filename.toLowerCase()))
      return `${shop}${image.pathname}`
  } catch {
    // Malformed image URLs are ignored when scanning the source page.
  }
}

export function suggestedCdReference(albumTitle: string): string {
  const normalized = albumTitle.normalize('NFKC')
  const code = /\b(?:BED-\d+|JD-\d+|PEP\d+|NP-\d+)\b/iu.exec(normalized)?.[0]
  if (code) return code.toUpperCase()
  if (
    /beautiful\s+dance\s+vol\.?\s*3\b.*fantasy\s+standard|ビューティフル[・\s]*ダンス.*ファンタジー[・\s]*スタンダード/iu.test(
      normalized,
    )
  )
    return 'BED-3'
  return ''
}

export function decodeCdCatalog(bytes: Uint8Array, contentType = ''): string {
  if (!bytes.length || bytes.length > MAX_CD_CATALOG_BYTES)
    throw new Error('曲目表は512KB以内のHTMLファイルを選んでください。')
  const header = new TextDecoder().decode(bytes.subarray(0, 2048))
  const charset = /charset\s*=\s*["']?([\w-]+)/iu
    .exec(`${contentType} ${header}`)?.[1]
    ?.toLowerCase()
  return new TextDecoder(
    charset &&
      ['shift_jis', 'shift-jis', 'sjis', 'windows-31j', 'cp932'].includes(
        charset,
      )
      ? 'shift_jis'
      : 'utf-8',
  ).decode(bytes)
}

export type CdTempoUnit = 'bpm' | 'mpm'

export interface CdCatalogTrack {
  number: number
  title: string
  style: DanceStyle | undefined
  duration: number | undefined
  tempo: { value: number; unit: CdTempoUnit | undefined } | undefined
}

const isNumber = /^\d{1,3}$/u
const durationPattern = /^(\d{1,3}):([0-5]\d)$/u

function catalogStyle(value: string): DanceStyle | undefined {
  const normalized = value.replace(/[・\s]/gu, '')
  if (normalized === 'サルサ') return 'マンボ'
  if (normalized === 'ベニーズワルツ') return 'ヴェニーズワルツ'
  return danceStyle(value) ?? danceStyle(normalized)
}

function tempoUnit(value: string): CdTempoUnit | undefined {
  const bpm = /(?<![a-z])BPM(?![a-z])|拍(?:数)?\s*[/／]\s*分|毎分の拍数/iu.test(
    value,
  )
  const mpm =
    /(?<![a-z])(?:MPM|T\s*\/?\s*M)(?![a-z])|小節(?:数)?\s*[/／]\s*分|毎分の小節数/iu.test(
      value,
    )
  if (bpm !== mpm) return bpm ? 'bpm' : 'mpm'
}

export function readCdCatalogRows(
  rows: readonly (readonly string[])[],
): CdCatalogTrack[] {
  const tracks = new Map<number, CdCatalogTrack>()
  let headerTempoUnit: CdTempoUnit | undefined
  for (const raw of rows) {
    const cells = raw.map((text) => text.normalize('NFKC').trim())
    const first = /^([*C])?$/iu.test(cells[0] ?? '') ? 1 : 0
    const numberText = cells[first] ?? ''
    if (!isNumber.test(numberText)) {
      if (cells.some((value) => /曲名|^title$/iu.test(value))) {
        const units = new Set(
          cells.map(tempoUnit).filter((unit) => unit !== undefined),
        )
        headerTempoUnit =
          units.size === 1 ? units.values().next().value : undefined
      }
      continue
    }
    const number = Number(numberText)
    const title = cells[first + 1]
    const tail = cells.slice(first + 2)
    const durationIndex = tail.findIndex((value) => durationPattern.test(value))
    const metadata = durationIndex < 0 ? tail : tail.slice(0, durationIndex)
    const styleIndex = metadata.findIndex((value) => !!catalogStyle(value))
    if (!number || !title || (durationIndex < 0 && styleIndex < 0)) continue
    const style =
      styleIndex < 0 ? undefined : catalogStyle(metadata[styleIndex])
    const tempoText =
      styleIndex >= 0 ? metadata[styleIndex + 1] : metadata.at(-1)
    const value =
      /^(?:(?:[BM]PM|T\s*\/?\s*M)\s*)?(\d{1,3}(?:\.\d+)?)(?:\s*(?:[BM]PM|T\s*\/?\s*M|(?:拍|小節)\s*\/\s*分))?$/iu.exec(
        tempoText ?? '',
      )
    const duration = durationPattern.exec(tail[durationIndex] ?? '')
    if (tracks.has(number))
      throw new Error(
        '同じ曲順が複数あります。CD1枚分の曲目表を選んでください。',
      )
    tracks.set(number, {
      number,
      title,
      style,
      duration: duration
        ? Number(duration[1]) * 60 + Number(duration[2])
        : undefined,
      tempo:
        value && Number(value[1]) > 0
          ? {
              value: Number(value[1]),
              unit: tempoUnit(tempoText ?? '') ?? headerTempoUnit,
            }
          : undefined,
    })
  }
  return [...tracks.values()]
}

function titleKey(title: string, catalogTitle = false): string {
  let normalized = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\d+[\s._-]+/u, '')
    .replace(/\(\s*from\b[^)]*\)\s*$/u, '')
  if (catalogTitle)
    normalized = normalized.replace(
      /\([^)]*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}][^)]*\)\s*$/u,
      '',
    )
  return normalized
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '')
}

export function matchCdTrack(
  track: { title: string; trackNumber?: number; duration?: number | null },
  catalog: readonly CdCatalogTrack[],
): CdCatalogTrack | undefined {
  const key = titleKey(track.title)
  if (!key) return
  const compatible = catalog.filter(
    (entry) =>
      titleKey(entry.title, true) === key &&
      (!track.duration ||
        entry.duration === undefined ||
        Math.abs(track.duration - entry.duration) <= 4),
  )
  if (track.trackNumber)
    return compatible.find((entry) => entry.number === track.trackNumber)
  if (
    compatible.length === 1 &&
    track.duration &&
    compatible[0].duration !== undefined
  )
    return compatible[0]
}

const beatsPerMeasure: Partial<Record<DanceStyle, number>> = {
  ワルツ: 3,
  // Match the quarter-note pulse used by the app's tango sample.
  タンゴ: 4,
  ヴェニーズワルツ: 3,
  スローフォックス: 4,
  クイックステップ: 4,
  チャチャチャ: 4,
  ルンバ: 4,
  ジャイブ: 4,
}

export function cdTempoBpm(
  track: CdCatalogTrack,
  fallback?: CdTempoUnit,
): number | undefined {
  if (!track.tempo) return
  const { value, unit = fallback } = track.tempo
  if (unit === 'bpm') return value
  const beats = track.style && beatsPerMeasure[track.style]
  if (unit === 'mpm' && beats) return Math.round(value * beats * 1000) / 1000
}
