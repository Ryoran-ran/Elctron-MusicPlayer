import type { LibrarySnapshot } from './types'
import {
  resolveEntries,
  type QueueEntry,
  type ResolvedQueueEntry,
} from './queue'

export interface Playlist {
  id: number
  name: string
  entries: QueueEntry[]
}
export interface PlaylistDetails {
  name: string
  entries: QueueEntry[]
}
export type PlaylistQueueMode = 'append' | 'replace'

export function normalizePlaylistName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ')
}

export function resolvePlaylist(
  library: LibrarySnapshot,
  playlist: Playlist,
): ResolvedQueueEntry[] {
  return resolveEntries(library, playlist.entries, true)
}
