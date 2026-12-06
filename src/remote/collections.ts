import type { RemoteLibrary } from '../../shared/remote'

export type CollectionSource = 'pc' | 'device'
export type CollectionKind = 'playlists' | 'groups'
export interface CollectionEntry {
  id: string
  key: string
  title: string
  album: string
  trackId: number
  available: boolean
}
export interface CollectionPlaylist {
  id: number
  name: string
  entries: CollectionEntry[]
}
export interface CollectionGroup {
  id: number
  name: string
  albums: { key: string; title: string }[]
}
export interface CollectionAlbums {
  key: string
  album: RemoteLibrary['albums'][number]
  tracks: Omit<CollectionEntry, 'id'>[]
}
export interface CollectionSnapshot {
  ready: boolean
  source: CollectionSource
  error: string | null
  playlists: CollectionPlaylist[]
  groups: CollectionGroup[]
  albums: CollectionAlbums[]
}
export interface CollectionManager {
  snapshot(): CollectionSnapshot
  activeEntryId(): string | null
  setSource(source: CollectionSource): Promise<void>
  savePlaylist(
    id: number | null,
    details: { name: string; entries: { id: string; key: string }[] },
  ): Promise<number>
  saveGroup(
    id: number | null,
    details: { name: string; albumKeys: string[] },
  ): Promise<number>
  remove(kind: CollectionKind, id: number): Promise<void>
}
