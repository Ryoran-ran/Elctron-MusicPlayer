import type { Album, Track } from './types'

export const MAX_TAGS = 20
export const MAX_TAG_LENGTH = 30
export const TAG_SEPARATOR = /[,，、\n]/u

const DANCE_STYLE_GROUPS = [
  {
    label: 'スタンダード',
    styles: [
      ['ワルツ', 'Waltz', 'スローワルツ'],
      ['タンゴ', 'Tango'],
      [
        'スローフォックス',
        'スローフォックストロット',
        'Foxtrot',
        'Slow Foxtrot',
      ],
      ['クイックステップ', 'Quickstep', 'Quick Step'],
      [
        'ヴェニーズワルツ',
        'Viennese Waltz',
        'ウィンナワルツ',
        'ウィンナーワルツ',
      ],
    ],
  },
  {
    label: 'ラテン',
    styles: [
      ['チャチャチャ', 'Cha Cha Cha', 'Cha-cha-cha', 'Cha Cha'],
      ['サンバ', 'Samba'],
      ['ルンバ', 'Rumba'],
      ['パソドブレ', 'Paso Doble', 'パソ・ドブレ'],
      ['ジャイブ', 'Jive'],
    ],
  },
  {
    label: 'パーティダンス',
    styles: [
      ['ブルース', 'Blues'],
      ['ジルバ', 'Jitterbug'],
      ['マンボ', 'Mambo'],
      ['スクエアルンバ', 'Square Rumba', 'スクエア・ルンバ', 'スクエア ルンバ'],
    ],
  },
] as const
type DanceStyleDefinition =
  (typeof DANCE_STYLE_GROUPS)[number]['styles'][number]
export type DanceStyle = DanceStyleDefinition[0]
const danceStyles = DANCE_STYLE_GROUPS.flatMap<DanceStyleDefinition>(
  (group) => group.styles,
)
export const danceStyleGroups = DANCE_STYLE_GROUPS.map(({ label, styles }) => ({
  label,
  styles: styles.map(([name]) => name),
}))
export const danceStyleLabels = danceStyles.map(([name]) => name)
const danceStylesByTag = new Map(
  danceStyles.flatMap(([name, ...aliases]) =>
    [name, ...aliases].map((tag) => [tagKey(tag), name] as const),
  ),
)

export function normalizeTag(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
}

export function tagKey(value: string): string {
  return normalizeTag(value).toLowerCase()
}

export function danceStyle(tag: string): DanceStyle | undefined {
  return danceStylesByTag.get(tagKey(tag))
}

const numberedDanceCodes = new Map<string, DanceStyle>([
  ['w', 'ワルツ'],
  ['t', 'タンゴ'],
  ['f', 'スローフォックス'],
  ['q', 'クイックステップ'],
  ['vw', 'ヴェニーズワルツ'],
  ['c', 'チャチャチャ'],
  ['s', 'サンバ'],
  ['r', 'ルンバ'],
  ['p', 'パソドブレ'],
  ['j', 'ジャイブ'],
])

function titleWords(text: string): string[] {
  return tagKey(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
}

const danceStylePhrases = [...danceStylesByTag]
  .concat([
    ['salsa', 'マンボ'],
    ['サルサ', 'マンボ'],
  ])
  .flatMap(([phrase, style]) => {
    const words = titleWords(phrase)
    const separated = { words, style }
    return words.length > 1
      ? [separated, { words: [words.join('')], style }]
      : [separated]
  })
  .sort((a, b) => b.words.length - a.words.length)

export function suggestDanceStyleFromTitle(
  title: string,
): DanceStyle | undefined {
  const tokens = titleWords(title)
  const numbered = /^\d+$/u.test(tokens[0] ?? '')
  const words = numbered ? tokens.slice(1) : tokens
  const code = numbered ? numberedDanceCodes.get(words[0]) : undefined
  const prefix = danceStylePhrases.find((phrase) =>
    phrase.words.every((word, index) => word === words[index]),
  )?.style
  const suffix = danceStylePhrases.find((phrase) =>
    phrase.words.every(
      (word, index) =>
        word === words[words.length - phrase.words.length + index],
    ),
  )?.style
  const matches = new Set(
    [code, prefix, suffix].filter((style) => style !== undefined),
  )
  if (matches.size === 1) return matches.values().next().value
}

export function albumDanceStyles(
  tracks: readonly { tags: readonly string[] }[],
) {
  const styles = new Set(tracks.flatMap((track) => track.tags.map(danceStyle)))
  return danceStyleLabels.filter((style) => styles.has(style))
}

export interface TrackDanceStyleChange {
  id: number
  before: DanceStyle[]
  style?: DanceStyle
  bpm?: number
  expectedBpm?: number
  expectedTitle?: string
}

export const trackDanceStyles = (tags: readonly string[]) =>
  albumDanceStyles([{ tags }])

export function trackDanceMetadataPatch(
  track: { title: string; tags: readonly string[]; bpm?: number | null },
  { style, bpm, before, expectedBpm, expectedTitle }: TrackDanceStyleChange,
): { tags?: string[]; bpm?: number } {
  if (expectedTitle !== undefined && track.title !== expectedTitle)
    throw new Error(
      '候補を確認した曲の曲名が変わりました。画面を開き直してください。',
    )
  const current = trackDanceStyles(track.tags)
  if (
    current.length !== before.length ||
    current.some((value, index) => value !== before[index])
  )
    throw new Error(
      `「${track.title}」の種目が変わりました。画面を開き直して確認してください。`,
    )
  const patch: { tags?: string[]; bpm?: number } = {}
  if (style && (current.length !== 1 || current[0] !== style)) {
    const tags = [...track.tags.filter((tag) => !danceStyle(tag)), style]
    if (tags.length > MAX_TAGS)
      throw new Error(
        `「${track.title}」のタグは${MAX_TAGS}個まで登録できます。`,
      )
    patch.tags = tags
  }
  if (bpm !== undefined && track.bpm !== bpm) {
    if ((track.bpm ?? undefined) !== expectedBpm)
      throw new Error(
        `「${track.title}」のBPMが変わりました。画面を開き直してください。`,
      )
    patch.bpm = bpm
  }
  return patch
}

export type AlbumTrackFilter = { query: string } & (
  { style: DanceStyle } | { styles: DanceStyle[] }
)

export function matchesAlbumTrack(
  track: { title: string; tags: readonly string[] },
  albumTitle: string,
  query: string,
  styles: DanceStyle | readonly DanceStyle[] = [],
) {
  const selected = typeof styles === 'string' ? [styles] : styles
  return (
    (!selected.length ||
      track.tags.some((tag) => {
        const style = danceStyle(tag)
        return style !== undefined && selected.includes(style)
      })) &&
    (track.title.normalize('NFKC').toLowerCase().includes(query) ||
      albumTitle.normalize('NFKC').toLowerCase().includes(query))
  )
}

export function splitTags(value: string): string[] {
  return value.split(TAG_SEPARATOR).map(normalizeTag).filter(Boolean)
}

export function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  return tags.filter((tag) => {
    const key = tagKey(tag)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function trackTagHeading(tags: readonly string[], tagPriority: boolean) {
  if (!tagPriority) return ''
  const styles = new Set(tags.map(danceStyle).filter(Boolean))
  return danceStyleLabels.filter((name) => styles.has(name)).join(' ・ ')
}

export function otherTrackTags(tags: readonly string[]) {
  return uniqueTags(tags).filter((tag) => !danceStyle(tag))
}

export function trackMatchesTags(
  album: Album,
  track: Track,
  filters: readonly string[],
): boolean {
  const keys = new Set([...album.tags, ...track.tags].map(tagKey))
  return filters.every((tag) => keys.has(tagKey(tag)))
}

export function albumMatchesTags(
  album: Album,
  filters: readonly string[],
): boolean {
  const keys = new Set(album.tags.map(tagKey))
  return (
    filters.every((tag) => keys.has(tagKey(tag))) ||
    album.tracks.some((track) => trackMatchesTags(album, track, filters))
  )
}
