import type { Album, Track } from './types'

export const MAX_TAGS = 20
export const MAX_TAG_LENGTH = 30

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

export function albumDanceStyles(
  tracks: readonly { tags: readonly string[] }[],
) {
  const styles = new Set(tracks.flatMap((track) => track.tags.map(danceStyle)))
  return danceStyleLabels.filter((style) => styles.has(style))
}

export interface TrackDanceStyleChange {
  id: number
  before: DanceStyle[]
}

export const trackDanceStyles = (tags: readonly string[]) =>
  albumDanceStyles([{ tags }])

export function replaceTrackDanceStyle(
  track: { title: string; tags: readonly string[] },
  style: DanceStyle,
  before: readonly DanceStyle[],
): string[] | null {
  const current = trackDanceStyles(track.tags)
  if (
    current.length !== before.length ||
    current.some((value, index) => value !== before[index])
  )
    throw new Error(
      `「${track.title}」の種目が変わりました。画面を開き直して確認してください。`,
    )
  if (current.length === 1 && current[0] === style) return null
  const tags = [...track.tags.filter((tag) => !danceStyle(tag)), style]
  if (tags.length > MAX_TAGS)
    throw new Error(`「${track.title}」のタグは${MAX_TAGS}個まで登録できます。`)
  return tags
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
  return value
    .split(/[,，、\n]/u)
    .map(normalizeTag)
    .filter(Boolean)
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
