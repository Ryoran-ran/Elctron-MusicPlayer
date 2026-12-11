import type { RemoteLibrary } from '../../../shared/remote'
import type { SavedTrack } from './library'

// Update descriptive fields only. Keep the exact saved media identity, cover,
// timestamps and fields an older PC does not supply. Missing PC tracks remain.
export function savedMetadata(
  saved: SavedTrack,
  album: RemoteLibrary['albums'][number],
): SavedTrack {
  const metadata = saved.metadata
  if (!metadata || metadata.album.id !== album.id) return saved
  const track = album.tracks.find((track) => track.id === metadata.track.id)
  const next = {
    title: track?.title ?? saved.title,
    album: album.title,
    albumTrackCount: album.tracks.length,
    metadata: {
      ...metadata,
      album: {
        ...metadata.album,
        title: album.title,
        artist: album.artist,
        tags: [...album.tags],
        ...(album.memo === undefined ? {} : { memo: album.memo }),
      },
      track: track
        ? {
            ...metadata.track,
            title: track.title,
            artist: track.artist,
            tags: [...track.tags],
            duration: track.duration,
            ...(track.bpm === undefined ? {} : { bpm: track.bpm }),
            ...(track.memo === undefined ? {} : { memo: track.memo }),
            ...(track.trackNumber === undefined
              ? {}
              : { trackNumber: track.trackNumber }),
          }
        : metadata.track,
    },
  }
  const previous = {
    title: saved.title,
    album: saved.album,
    albumTrackCount: saved.albumTrackCount,
    metadata,
  }
  return JSON.stringify(previous) === JSON.stringify(next)
    ? saved
    : { ...saved, ...next }
}
