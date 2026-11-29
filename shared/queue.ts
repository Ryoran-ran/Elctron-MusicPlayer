import type { Album, LibrarySnapshot, Track } from './types'
import type { PlaybackMode } from './playback'

export const MAX_QUEUE_LENGTH = 1000

export interface QueueEntry {
  id: string
  trackId: number
}

export interface ResolvedQueueEntry extends QueueEntry {
  album: Album
  track: Track
  token: string
}

export function resolveQueue(
  library: LibrarySnapshot | null,
): ResolvedQueueEntry[] {
  if (!library) return []
  return resolveEntries(library, library.queue)
}

export function resolveEntries(
  library: LibrarySnapshot,
  entries: readonly QueueEntry[],
  includeDeleted = false,
): ResolvedQueueEntry[] {
  const tracks = new Map<number, { album: Album; track: Track }>()
  for (const album of library.albums)
    for (const track of includeDeleted
      ? [...album.tracks, ...album.deletedTracks]
      : album.tracks)
      tracks.set(track.id, { album, track })
  return entries.flatMap((entry) => {
    const resolved = tracks.get(entry.trackId)
    return resolved ? [{ ...entry, ...resolved, token: library.token }] : []
  })
}

export function adjacentQueueEntry<
  T extends { id: string; track: { missing: boolean } },
>(queue: readonly T[], id: string, direction: -1 | 1): T | null {
  const index = queue.findIndex((entry) => entry.id === id)
  if (index < 0) return null
  for (
    let next = index + direction;
    next >= 0 && next < queue.length;
    next += direction
  )
    if (!queue[next].track.missing) return queue[next]
  return null
}

export function nextQueueEntry<
  T extends { id: string; track: { missing: boolean } },
>(queue: readonly T[], id: string, mode: PlaybackMode): T | null {
  const current = queue.find((entry) => entry.id === id)
  if (!current || mode === 'single') return null
  if (mode === 'repeat-track') return current.track.missing ? null : current
  return (
    adjacentQueueEntry(queue, id, 1) ??
    (mode === 'repeat-album'
      ? (queue.find((entry) => !entry.track.missing) ?? null)
      : null)
  )
}

export function moveQueueEntry(
  queue: readonly QueueEntry[],
  id: string,
  direction: -1 | 1,
): QueueEntry[] {
  const index = queue.findIndex((entry) => entry.id === id)
  const next = index + direction
  if (index < 0 || next < 0 || next >= queue.length) return [...queue]
  const result = [...queue]
  ;[result[index], result[next]] = [result[next], result[index]]
  return result
}

export function reorderQueueEntry(
  queue: readonly QueueEntry[],
  id: string,
  targetId: string,
  edge: 'before' | 'after',
): QueueEntry[] {
  const entry = queue.find((item) => item.id === id)
  if (!entry || id === targetId || !queue.some((item) => item.id === targetId))
    return [...queue]
  const result = queue.filter((item) => item.id !== id)
  const target = result.findIndex((item) => item.id === targetId)
  result.splice(target + (edge === 'after' ? 1 : 0), 0, entry)
  return result
}
