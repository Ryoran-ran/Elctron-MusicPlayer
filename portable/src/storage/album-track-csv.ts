import {
  albumCsvFilename,
  planAlbumTrackCsv,
  writeAlbumTrackCsv,
  type AlbumCsvChange,
  type AlbumCsvTrack,
} from '../../../shared/album-track-csv'
import {
  editTracks,
  listTracks,
  savedAlbumKey,
  type SavedTrack,
} from './library'

const csvKeyPrefix = '曲-'

function csvTrack(track: SavedTrack): AlbumCsvTrack {
  const { edits } = track
  const source = edits ?? track.metadata?.track
  return {
    key: csvKeyPrefix + track.key,
    details: {
      title: source?.title ?? track.title,
      artist: source?.artist ?? '',
      trackNumber: source?.trackNumber ?? track.trackNumber ?? 0,
      bpm: source?.bpm ?? null,
      memo: source?.memo ?? '',
      tags: source?.tags ?? [],
    },
  }
}

export function downloadAlbumTrackCsv(title: string, tracks: SavedTrack[]) {
  const blob = new Blob([writeAlbumTrackCsv(tracks.map(csvTrack))], {
    type: 'text/csv;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = albumCsvFilename(title)
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export async function previewDeviceAlbumTrackCsv(
  albumKey: string,
  csv: string,
) {
  const tracks = (await listTracks()).filter(
    (track) =>
      !track.metadata && !track.deletedAt && savedAlbumKey(track) === albumKey,
  )
  return { changes: planAlbumTrackCsv(csv, tracks.map(csvTrack)) }
}

export async function applyDeviceAlbumTrackCsv(
  albumKey: string,
  changes: readonly AlbumCsvChange[],
) {
  const byKey = new Map(
    changes.map((change) => [change.key.slice(csvKeyPrefix.length), change]),
  )
  await editTracks([...byKey.keys()], (track) => {
    const change = byKey.get(track.key)
    if (
      !change ||
      track.deletedAt ||
      savedAlbumKey(track) !== albumKey ||
      JSON.stringify(csvTrack(track).details) !== JSON.stringify(change.before)
    )
      throw new Error(
        '確認後に曲の情報が変わりました。CSVを読み直してください。',
      )
    return { ...track, edits: change.after }
  })
}
