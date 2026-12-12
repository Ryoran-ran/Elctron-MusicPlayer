import { danceStyle, splitTags } from './tags'
import type { TrackDetails } from './types'
import { trackDetailsSchema } from './validation'

export const MAX_ALBUM_CSV_BYTES = 8 * 1024 * 1024
export const ALBUM_CSV_EXPORT = '曲情報をCSVで書き出す'
export const ALBUM_CSV_IMPORT = 'CSVから一括更新'

const headers = [
  '曲ID',
  '曲名',
  'アーティスト',
  '曲順',
  'BPM',
  'ダンス種目',
  'その他のタグ',
  'メモ',
]
const escapedText = /^\s*[=+@-]|^[\t\r\n']/u

export type AlbumCsvTrack = { key: string; details: TrackDetails }
export type AlbumCsvChange = {
  key: string
  before: TrackDetails
  after: TrackDetails
  fields: { label: string; before: string; after: string }[]
}
export type AlbumCsvPreview = { changes: AlbumCsvChange[]; revision: string }

function cells(details: TrackDetails): string[] {
  const tags = details.tags ?? []
  return [
    details.title,
    details.artist,
    String(details.trackNumber),
    details.bpm?.toString() ?? '',
    [...new Set(tags.flatMap((tag) => danceStyle(tag) ?? []))].join(', '),
    tags.filter((tag) => !danceStyle(tag)).join(', '),
    details.memo,
  ]
}

function quote(value: string) {
  const safe = escapedText.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}

export function albumCsvFilename(title: string) {
  return `${
    title
      .replace(/[\\/:*?"<>|\p{Cc}]/gu, '_')
      .trim()
      .slice(0, 80) || 'アルバム'
  }-曲情報.csv`
}

export function writeAlbumTrackCsv(tracks: readonly AlbumCsvTrack[]) {
  const rows = [
    headers,
    ...tracks.map(({ key, details }) => [key, ...cells(details)]),
  ]
  return (
    '\uFEFF' + rows.map((row) => row.map(quote).join(',')).join('\r\n') + '\r\n'
  )
}

function* readAlbumTrackCsv(csv: string) {
  if (new TextEncoder().encode(csv).length > MAX_ALBUM_CSV_BYTES)
    throw new Error('8MB以下のCSVを選択してください。')
  const text = csv.replace(/^\uFEFF/u, '')
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\n|\r|$)/uy
  let line = 1
  let row: string[] = []
  while (true) {
    const match = field.exec(text)
    if (!match) throw new Error(`${line}行目のCSVの形式を確認してください。`)
    const [, quoted, plain, separator] = match
    const value = quoted === undefined ? plain : quoted.replaceAll('""', '"')
    row.push(
      value.startsWith("'") && escapedText.test(value.slice(1))
        ? value.slice(1)
        : value,
    )
    if (separator === ',') {
      if (row.length >= headers.length)
        throw new Error(`${line}行目の列の数を確認してください。`)
      continue
    }
    yield { line, row }
    row = []
    if (field.lastIndex === text.length) return
    line++
  }
}

export function planAlbumTrackCsv(
  csv: string,
  tracks: readonly AlbumCsvTrack[],
): AlbumCsvChange[] {
  const rows = readAlbumTrackCsv(csv)
  const header = rows.next().value?.row ?? []
  if (
    header.length !== headers.length ||
    headers.some(
      (label) => header.filter((item) => item === label).length !== 1,
    )
  )
    throw new Error('アルバムから書き出したCSVの列見出しを使ってください。')
  const index = headers.map((label) => header.indexOf(label))
  const byKey = new Map(tracks.map((track) => [track.key, track.details]))
  const seen = new Set<string>()
  const changes: AlbumCsvChange[] = []
  for (const { line, row } of rows) {
    if (row.length === 1 && !row[0].trim()) continue
    try {
      if (row.length !== headers.length)
        throw new Error('列の数が一致しません。')
      const [key, title, artist, number, bpm, styles, tags, memo] = index.map(
        (column) => row[column],
      )
      const before = byKey.get(key)
      if (!before) throw new Error('このアルバムの曲IDが見つかりません。')
      if (seen.has(key)) throw new Error('同じ曲IDが複数あります。')
      seen.add(key)
      const previous = cells(before)
      if (previous.every((value, column) => value === row[index[column + 1]]))
        continue

      const trackNumber = number.normalize('NFKC').trim()
      if (!/^\d+$/u.test(trackNumber))
        throw new Error('曲順は整数で入力してください。')
      const tempo = bpm.normalize('NFKC').trim()
      if (
        tempo &&
        (!/^\d*\.?\d+(?:e[+-]?\d+)?$/iu.test(tempo) ||
          !Number.isFinite(Number(tempo)))
      )
        throw new Error('BPMは0より大きい数値で入力してください。')
      const danceTags =
        styles === previous[4]
          ? (before.tags ?? []).filter(danceStyle)
          : splitTags(styles).map((tag) => {
              const style = danceStyle(tag)
              if (!style)
                throw new Error(
                  `「${tag}」は登録できるダンス種目にありません。`,
                )
              return style
            })
      const otherTags = splitTags(tags)
      if (otherTags.some(danceStyle))
        throw new Error('ダンス種目は「ダンス種目」列に入力してください。')
      const parsed = trackDetailsSchema.safeParse({
        title,
        artist,
        trackNumber: Number(trackNumber),
        bpm: tempo ? Number(tempo) : null,
        tags:
          styles === previous[4] && tags === previous[5]
            ? before.tags
            : [...new Set([...danceTags, ...otherTags])],
        memo,
      })
      if (!parsed.success) throw new Error(parsed.error.issues[0].message)
      const after = parsed.data
      const fields = cells(after).flatMap((value, column) =>
        value === previous[column]
          ? []
          : [
              {
                label: headers[column + 1],
                before: previous[column],
                after: value,
              },
            ],
      )
      if (fields.length) changes.push({ key, before, after, fields })
    } catch (error) {
      throw new Error(
        `${line}行目 ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return changes
}
