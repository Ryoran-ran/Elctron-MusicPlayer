import type { Album, LibrarySnapshot, Track } from './types'
import type { PlaybackMode } from './playback'
import { albumPlaybackTracks, nextTrackAfterEnd } from './playback'
import { nextQueueEntry, resolveQueue, type ResolvedQueueEntry } from './queue'

export type ReservationKind = 'next' | 'final'

export interface PlaybackAnchor {
  albumId: number
  trackId: number
  queueEntryId: string | null
  albumTrackIds?: ReadonlySet<number>
}

export interface PlaybackTarget {
  album: Album
  track: Track
  token: string
  queueEntryId: string | null
  albumTrackIds?: ReadonlySet<number>
}

export interface PlaybackReservation extends PlaybackTarget {
  kind: ReservationKind
  unavailable: boolean
}

export function refreshReservation(
  reservation: PlaybackReservation,
  library: LibrarySnapshot | null,
): PlaybackReservation | null {
  if (!library || reservation.token !== library.token) return null
  const album = library.albums.find((item) => item.id === reservation.album.id)
  const track = album?.tracks.find((item) => item.id === reservation.track.id)
  return album && track
    ? { ...reservation, album, track, unavailable: track.missing }
    : { ...reservation, unavailable: true }
}

export function resolveAnchor(
  library: LibrarySnapshot | null,
  anchor: PlaybackAnchor,
  entries?: readonly ResolvedQueueEntry[],
): PlaybackTarget | null {
  if (!library) return null
  if (anchor.queueEntryId) {
    const entry = (entries ?? resolveQueue(library)).find(
      (item) => item.id === anchor.queueEntryId,
    )
    return entry && !entry.track.missing
      ? { ...entry, queueEntryId: entry.id }
      : null
  }
  const album = library.albums.find((item) => item.id === anchor.albumId)
  const track = album?.tracks.find((item) => item.id === anchor.trackId)
  return album && track && !track.missing
    ? {
        album,
        track,
        token: library.token,
        queueEntryId: null,
        albumTrackIds: anchor.albumTrackIds,
      }
    : null
}

export function nextAfterReservation(
  library: LibrarySnapshot | null,
  anchor: PlaybackAnchor,
  mode: PlaybackMode,
  entries?: readonly ResolvedQueueEntry[],
): PlaybackTarget | null {
  if (!library || mode === 'single') return null
  if (anchor.queueEntryId) {
    const entry = nextQueueEntry(
      entries ?? resolveQueue(library),
      anchor.queueEntryId,
      mode,
    )
    return entry ? { ...entry, queueEntryId: entry.id } : null
  }
  const album = library.albums.find((item) => item.id === anchor.albumId)
  const track =
    album &&
    nextTrackAfterEnd(
      albumPlaybackTracks(album.tracks, anchor.albumTrackIds),
      anchor.trackId,
      mode,
    )
  return album && track
    ? {
        album,
        track,
        token: library.token,
        queueEntryId: null,
        albumTrackIds: anchor.albumTrackIds,
      }
    : null
}
