import type { RemoteCommand, RemoteLibrary } from '../../../shared/remote'
import type {
  AlbumSaveStatus,
  MusicClient,
  MusicSnapshot,
} from '../../../src/remote/client'
import { LocalClient } from './local-client'
import { RemoteProvider } from './remote'
import { getSetting, setSetting } from '../storage/library'
import { moveQueueEntry, reorderQueueEntry } from '../../../shared/queue'
import type { LocalPlaybackContext } from './local'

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
  private albumSaveStatuses = new Map<number, AlbumSaveStatus>()
  private sourceLibrary: RemoteLibrary | null = null
  private savedLibrary: RemoteLibrary | null = null
  private sourceHost: string | undefined
  private sourceConnected = false
  private sourceTarget: Target | null = null
  private targetRevision = 0
  private localQueue: { id: string; key: string }[] | null = null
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
      connected === this.sourceConnected &&
      this.target === this.sourceTarget
    )
      return
    this.sourceLibrary = source
    this.savedLibrary = saved
    this.sourceHost = host
    this.sourceConnected = connected
    this.sourceTarget = this.target
    this.remoteIds.clear()
    this.localIds.clear()
    this.remoteViewIds.clear()
    this.localViewIds.clear()
    this.availableRemoteIds.clear()
    const albums = new Map<string, RemoteLibrary['albums'][number]>()
    const albumIds = new Map<number, number>()
    const remoteTotals = new Map<number, number>()
    const savedTotals = new Map<number, { total: number; savedAt: string }>()
    const pcAlbums = new Set<number>()
    if (host && source)
      for (const album of source.albums) {
        const id = this.id(`album:${host}:${album.id}`)
        albumIds.set(album.id, id)
        remoteTotals.set(id, album.tracks.length)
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
        if (metadata) {
          pcAlbums.add(destination.id)
          const total = record.albumTrackCount
          const previous = savedTotals.get(destination.id)
          if (
            typeof total === 'number' &&
            Number.isSafeInteger(total) &&
            total > 0 &&
            (!previous || previous.savedAt <= record.savedAt)
          )
            savedTotals.set(destination.id, { total, savedAt: record.savedAt })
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
    this.albumSaveStatuses = new Map(
      [...albums.values()].map((album) => {
        const total =
          remoteTotals.get(album.id) ??
          savedTotals.get(album.id)?.total ??
          (pcAlbums.has(album.id) ? null : album.tracks.length)
        return [
          album.id,
          {
            saved: album.tracks.filter((track) => this.localIds.has(track.id))
              .length,
            total: total === null ? null : Math.max(total, album.tracks.length),
          },
        ]
      }),
    )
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
      queue:
        this.target === 'local' && this.localQueue !== null
          ? this.localQueue.flatMap((entry) => {
              const id = this.ids.get(entry.key)
              const available =
                id &&
                [...albums.values()].some((album) =>
                  album.tracks.some((track) => track.id === id),
                )
              return available ? [{ id: entry.id, trackId: id }] : []
            })
          : (source?.queue ?? [])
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
                trackId: ids.get(source.player.reservation.trackId)!,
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
    ++this.targetRevision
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
  albumSaveStatus(id: number) {
    return this.albumSaveStatuses.get(id)
  }
  savedTracks(id: number) {
    return [...this.localViewIds].flatMap(([localId, viewId]) => {
      const track = viewId === id ? this.local.savedTrack(localId) : undefined
      return track ? [track] : []
    })
  }
  savedAlbumTracks(id: number) {
    const album = this.library.albums.find((album) => album.id === id)
    const ids = new Set(album?.tracks.map((track) => track.id))
    return [...this.localViewIds].flatMap(([localId, viewId]) => {
      const track = ids.has(viewId) ? this.local.savedTrack(localId) : undefined
      return track ? [track] : []
    })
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
    if (
      command.type === 'moveQueue' ||
      command.type === 'reorderQueue' ||
      command.type === 'removeQueue' ||
      command.type === 'clearQueue'
    ) {
      const queue = this.library.queue
      let next = queue
      if (command.type === 'moveQueue')
        next = moveQueueEntry(queue, command.entryId, command.direction)
      else if (command.type === 'reorderQueue')
        next = reorderQueueEntry(
          queue,
          command.entryId,
          command.targetId,
          command.edge,
        )
      else if (command.type === 'removeQueue') {
        if (this.local.playback.queueEntryId === command.entryId) {
          if (!command.stopCurrent)
            throw new Error('再生中の曲を外すには停止の確認が必要です。')
          this.local.playback.stop()
        }
        next = queue.filter((entry) => entry.id !== command.entryId)
      } else {
        this.local.playback.stop()
        next = []
      }
      const savedQueue = next.flatMap((entry) => {
        const key = [...this.ids].find(([, id]) => id === entry.trackId)?.[0]
        return key ? [{ id: entry.id, key }] : []
      })
      await setSetting('localQueue', savedQueue)
      this.localQueue = savedQueue
      this.sourceTarget = null
      this.publish()
      this.local.playback.updateContext(
        this.context('queue', this.library.queue),
      )
      return
    }
    let selected = command
    if (
      command.type === 'playPlaylist' ||
      command.type === 'selectPlaylist' ||
      command.type === 'playQueue' ||
      command.type === 'selectQueue'
    ) {
      const playlist =
        'playlistId' in command
          ? this.library.playlists.find(
              (playlist) => playlist.id === command.playlistId,
            )
          : null
      const entries = playlist ? playlist.entries : this.library.queue
      const entry = entries.find((entry) => entry.id === command.entryId)
      const id = entry ? this.localIds.get(entry.trackId) : undefined
      if (!entry || !id)
        throw new Error('この曲を端末に保存してから再生してください。')
      const autoplay =
        command.type === 'playPlaylist' ||
        command.type === 'playQueue' ||
        !this.local.playback.settings.selectOnly
      const revision = this.targetRevision
      // Unlock output before the settings write yields out of the tap gesture.
      if (autoplay) await this.local.playback.prepareOutput()
      if (revision !== this.targetRevision) return
      // Lists play in their displayed order, skipping tracks not saved locally.
      await this.local.command({ type: 'mode', value: 'continuous' })
      if (revision !== this.targetRevision) return
      return this.local.select(
        id,
        this.context(playlist ? `playlist:${playlist.id}` : 'queue', entries),
        entry.id,
        autoplay,
      )
    }
    if (selected.type === 'selectTrack' || selected.type === 'playTrack') {
      const id = this.localIds.get(selected.trackId)
      if (!id) throw new Error('この曲を端末に保存してから再生してください。')
      const trackId = selected.trackId
      const album = this.library.albums.find((album) =>
        album.tracks.some((track) => track.id === trackId),
      )!
      const context = this.context(
        `album:${album.id}`,
        album.tracks.map((track) => ({
          id: String(track.id),
          trackId: track.id,
        })),
        false,
      )
      return this.local.select(
        id,
        context,
        null,
        selected.type === 'playTrack' ||
          !this.local.playback.settings.selectOnly,
      )
    }
    if (selected.type === 'reserve') {
      const id = this.localIds.get(selected.trackId)
      if (!id) throw new Error('この曲を端末に保存してから予約してください。')
      selected = { ...selected, trackId: id }
    }
    return this.local.command(selected)
  }
  private context(
    id: string,
    entries: { id: string; trackId: number }[],
    useEntryId = true,
  ): LocalPlaybackContext {
    return {
      id,
      items: entries.flatMap((entry) => {
        const actual = this.localIds.get(entry.trackId)
        const track = actual ? this.local.savedTrack(actual) : undefined
        return track ? [{ track, entryId: useEntryId ? entry.id : null }] : []
      }),
    }
  }
  async initialize() {
    const queue = await getSetting<unknown>('localQueue')
    if (
      Array.isArray(queue) &&
      queue.length <= 1000 &&
      queue.every(
        (entry) =>
          entry &&
          typeof entry.id === 'string' &&
          typeof entry.key === 'string',
      )
    )
      this.localQueue = queue
    this.sourceTarget = null
    this.publish()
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
