import type { RemoteCommand, RemoteLibrary } from '../../../shared/remote'
import type { MusicClient, MusicSnapshot } from '../../../src/remote/client'
import { LocalClient } from './local-client'
import { RemoteProvider } from './remote'

type Target = MusicClient['target']

// Browsing and PC connectivity do not depend on the playback destination.
// View IDs are stable across mode switches and separate tracks from different PCs.
export class PortableClient implements MusicClient {
  target: Target = 'local'
  private ids = new Map<string, number>()
  private nextId = 1
  private remoteIds = new Map<number, number>()
  private localIds = new Map<number, number>()
  private remoteViewIds = new Map<number, number>()
  private localViewIds = new Map<number, number>()
  private availableRemoteIds = new Set<number>()
  private sourceLibrary: RemoteLibrary | null = null
  private savedLibrary: RemoteLibrary | null = null
  private sourceHost: string | undefined
  private sourceConnected = false
  private library: RemoteLibrary = {
    albums: [],
    groups: [],
    playlists: [],
    queue: [],
  }
  private state: MusicSnapshot
  private listeners = new Set<() => void>()
  private unsubscribers: (() => void)[]
  constructor(
    readonly remote: RemoteProvider,
    readonly local: LocalClient,
  ) {
    this.state = this.makeSnapshot()
    this.unsubscribers = [
      remote.subscribe(this.publish),
      local.subscribe(this.publish),
    ]
  }
  get coverVersion() {
    return this.remote.coverVersion
  }
  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private id(key: string) {
    let value = this.ids.get(key)
    if (!value) {
      value = this.nextId++
      this.ids.set(key, value)
    }
    return value
  }
  private rebuildLibrary() {
    const source = this.remote.snapshot().library
    const saved = this.local.snapshot().library
    const host = this.remote.pair?.hostId
    const connected = this.remote.snapshot().connected
    if (
      source === this.sourceLibrary &&
      saved === this.savedLibrary &&
      host === this.sourceHost &&
      connected === this.sourceConnected
    )
      return
    this.sourceLibrary = source
    this.savedLibrary = saved
    this.sourceHost = host
    this.sourceConnected = connected
    this.remoteIds.clear()
    this.localIds.clear()
    this.remoteViewIds.clear()
    this.localViewIds.clear()
    this.availableRemoteIds.clear()
    const albums = new Map<string, RemoteLibrary['albums'][number]>()
    const albumIds = new Map<number, number>()
    if (host && source)
      for (const album of source.albums) {
        const id = this.id(`album:${host}:${album.id}`)
        albumIds.set(album.id, id)
        albums.set(`${host}:${album.id}`, {
          ...album,
          id,
          tracks: album.tracks.map((track) => {
            const id = this.id(`track:${host}:${track.id}`)
            this.remoteIds.set(id, track.id)
            this.remoteViewIds.set(track.id, id)
            if (!track.missing) this.availableRemoteIds.add(id)
            return { ...track, id }
          }),
        })
      }
    for (const album of saved?.albums ?? [])
      for (const track of album.tracks) {
        const record = this.local.savedTrack(track.id)
        if (!record) continue
        const metadata = record.metadata
        const key = metadata
          ? `${metadata.hostId}:${metadata.album.id}`
          : 'files'
        const id = this.id(
          metadata
            ? `track:${metadata.hostId}:${metadata.track.id}`
            : `track:${record.key}`,
        )
        this.localViewIds.set(track.id, id)
        const previousId = this.localIds.get(id)
        const previous = previousId ? this.local.savedTrack(previousId) : null
        if (!previous || previous.savedAt <= record.savedAt)
          this.localIds.set(id, track.id)
        let destination = albums.get(key)
        if (!destination) {
          destination = { ...album, id: this.id(`album:${key}`), tracks: [] }
          albums.set(key, destination)
        }
        // Keep a saved jacket available when the PC is disconnected.
        if (
          record.cover &&
          (!this.remote.snapshot().connected || !destination.coverUrl)
        )
          destination.coverUrl = album.coverUrl
        if (!destination.tracks.some((item) => item.id === id))
          destination.tracks.push({ ...track, id })
      }
    this.library = {
      albums: [...albums.values()],
      groups: (source?.groups ?? []).map((group) => ({
        ...group,
        albumIds: group.albumIds.map((id) => albumIds.get(id)!).filter(Boolean),
      })),
      playlists: (source?.playlists ?? []).map((playlist) => ({
        ...playlist,
        entries: playlist.entries
          .map((entry) => ({
            ...entry,
            trackId: this.remoteViewIds.get(entry.trackId)!,
          }))
          .filter((entry) => !!entry.trackId),
      })),
      queue: (source?.queue ?? [])
        .map((entry) => ({
          ...entry,
          trackId: this.remoteViewIds.get(entry.trackId)!,
        }))
        .filter((entry) => !!entry.trackId),
    }
  }
  private makeSnapshot(): MusicSnapshot {
    this.rebuildLibrary()
    const source = (
      this.target === 'remote' ? this.remote : this.local
    ).snapshot()
    const ids =
      this.target === 'remote' ? this.remoteViewIds : this.localViewIds
    const player = source.player
      ? {
          ...source.player,
          trackId:
            source.player.trackId === null
              ? null
              : (ids.get(source.player.trackId) ?? null),
          reservation: source.player.reservation
            ? {
                ...source.player.reservation,
                trackId: this.remoteViewIds.get(
                  source.player.reservation.trackId,
                )!,
              }
            : null,
        }
      : null
    // Even without a PC connection, saved albums remain browsable in PC mode.
    return {
      ...source,
      phase:
        this.target === 'remote' &&
        !source.connected &&
        this.library.albums.length
          ? 'offline'
          : source.phase,
      library: this.library,
      player,
    }
  }
  private publish = () => {
    this.state = this.makeSnapshot()
    for (const listener of this.listeners) listener()
  }
  setTarget(target: Target) {
    this.target = target
    this.publish()
  }
  canPlay(id: number) {
    if (this.target === 'local') return this.localIds.has(id)
    return this.availableRemoteIds.has(id)
  }
  get savedTrackIds() {
    return new Set(this.localIds.keys())
  }
  get downloadableTrackIds() {
    return this.availableRemoteIds
  }
  remoteTrackId(id: number) {
    const actual = this.remoteIds.get(id)
    if (actual === undefined)
      throw new Error('この曲は接続中のPCにありません。')
    return actual
  }
  loadCover = async (source: string, signal: AbortSignal) => {
    if (source.startsWith('blob:'))
      return (await fetch(source, { signal })).blob()
    return this.remote.loadCover(source, signal)
  }
  async command(command: RemoteCommand, expectedControlId?: string | null) {
    if (this.target === 'remote') {
      const mapped =
        'trackId' in command
          ? { ...command, trackId: this.remoteTrackId(command.trackId) }
          : command
      return this.remote.command(mapped, expectedControlId)
    }
    let selected = command
    if (command.type === 'playPlaylist' || command.type === 'selectPlaylist') {
      const entry = this.library.playlists
        .find((playlist) => playlist.id === command.playlistId)
        ?.entries.find((entry) => entry.id === command.entryId)
      if (!entry) throw new Error('曲が見つかりません。')
      selected = {
        type: command.type === 'playPlaylist' ? 'playTrack' : 'selectTrack',
        trackId: entry.trackId,
      }
    } else if (command.type === 'playQueue' || command.type === 'selectQueue') {
      const entry = this.library.queue.find(
        (entry) => entry.id === command.entryId,
      )
      if (!entry) throw new Error('曲が見つかりません。')
      selected = {
        type: command.type === 'playQueue' ? 'playTrack' : 'selectTrack',
        trackId: entry.trackId,
      }
    }
    if (selected.type === 'selectTrack' || selected.type === 'playTrack') {
      const id = this.localIds.get(selected.trackId)
      if (!id) throw new Error('この曲を端末に保存してから再生してください。')
      selected = { ...selected, trackId: id }
    }
    return this.local.command(selected)
  }
  claim(takeOverFrom?: string) {
    return this.target === 'remote'
      ? this.remote.claim(takeOverFrom)
      : this.local.claim()
  }
  release(expectedControlId?: string | null) {
    return this.target === 'remote'
      ? this.remote.release(expectedControlId)
      : this.local.release()
  }
  reconnect() {
    return this.target === 'remote'
      ? this.remote.reconnect()
      : this.local.reconnect()
  }
  dispose() {
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.listeners.clear()
  }
}
