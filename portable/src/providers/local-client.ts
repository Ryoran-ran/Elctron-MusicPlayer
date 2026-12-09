import type { MusicClient, MusicSnapshot } from '../../../src/remote/client'
import type {
  RemoteCommand,
  RemoteLibrary,
  RemotePlayback,
  RemoteSession,
} from '../../../shared/remote'
import { DEFAULT_COVER_ADJUSTMENT } from '../../../shared/cover'
import { listTracks, setSetting, type SavedTrack } from '../storage/library'
import { remoteSettingsSchema } from '../../../shared/remote'
import { normalizeSpeed } from '../../../shared/playback'
import { getSetting } from '../storage/library'
import { LocalPlayback, type LocalPlaybackContext } from './local'

const session: RemoteSession = {
  device: { id: 'local', name: 'この端末' },
  controller: { id: 'local-control', deviceId: 'local', name: 'この端末' },
  controlId: 'local-control',
  enabled: true,
}
export class LocalClient implements MusicClient {
  readonly target = 'local' as const
  private library: RemoteLibrary = {
    albums: [],
    groups: [],
    playlists: [],
    queue: [],
  }
  private tracks = new Map<number, SavedTrack>()
  private ids = new Map<string, number>()
  private nextId = 1
  private covers: string[] = []
  private listeners = new Set<() => void>()
  private state: MusicSnapshot
  private unsubscribe: () => void
  private initialized = false
  constructor(readonly playback: LocalPlayback) {
    this.state = this.makeSnapshot()
    this.unsubscribe = playback.subscribe(() => this.publish())
  }
  snapshot = () => this.state
  savedTrack(id: number) {
    return this.tracks.get(id)
  }
  savedTrackId(key: string) {
    return this.ids.get(key)
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private makeSnapshot(): MusicSnapshot {
    const { audio, track, nextPlayback, reservation } = this.playback
    const id = this.trackId(track)
    const nextId = this.trackId(nextPlayback?.track)
    const player: RemotePlayback = {
      ready: this.initialized,
      trackId: id,
      queueEntryId: this.playback.queueEntryId,
      playing: this.playback.playing,
      position: this.playback.position,
      duration: this.playback.duration,
      speed: this.playback.speed,
      volume: this.playback.volume,
      muted: this.playback.muted,
      mode: this.playback.settings.mode,
      canPrevious: this.playback.canPrevious,
      canNext: this.playback.canNext,
      selectOnly: this.playback.settings.selectOnly,
      settings: this.playback.settings,
      waiting: this.playback.waiting,
      fading: this.playback.fadeState?.phase === 'fading',
      fadeRemaining: this.playback.fadeState?.remaining ?? null,
      reservation: reservation
        ? {
            trackId: this.trackId(reservation.track) ?? 0,
            kind: reservation.kind,
          }
        : null,
      nextPlayback: nextPlayback
        ? nextId === null
          ? undefined
          : { trackId: nextId, final: nextPlayback.final }
        : null,
    }
    return {
      phase: 'connected',
      connected: true,
      library: this.library,
      player,
      session,
      error:
        this.playback.error ??
        (audio.error
          ? '音源を再生できません。保存し直すか、別の音源を選択してください。'
          : null),
    }
  }
  private trackId(track: SavedTrack | null | undefined): number | null {
    const id = track && this.ids.get(track.key)
    return id && this.tracks.has(id) ? id : null
  }
  private publish() {
    this.state = this.makeSnapshot()
    for (const listener of this.listeners) listener()
  }
  async reconnect() {
    if (!this.initialized) {
      const preferences = await getSetting<{
        settings?: unknown
        speed?: number
        volume?: number
        muted?: boolean
      }>('localPlayback')
      const settings = remoteSettingsSchema.safeParse(preferences?.settings)
      if (settings.success)
        await this.playback.command({ type: 'settings', value: settings.data })
      const speed = preferences?.speed ?? (await getSetting<number>('speed'))
      if (typeof speed === 'number' && Number.isFinite(speed))
        await this.playback.command({
          type: 'speed',
          value: normalizeSpeed(speed),
        })
      if (
        typeof preferences?.volume === 'number' &&
        Number.isFinite(preferences.volume)
      )
        await this.playback.command({
          type: 'volume',
          value: preferences.volume,
        })
      if (typeof preferences?.muted === 'boolean')
        await this.playback.command({ type: 'muted', value: preferences.muted })
      this.initialized = true
    }
    const saved = await listTracks()
    const albums = new Map<string, RemoteLibrary['albums'][number]>()
    const covers: string[] = []
    const tracks = new Map<number, SavedTrack>()
    for (const track of saved) {
      let id = this.ids.get(track.key)
      if (!id) {
        id = this.nextId++
        this.ids.set(track.key, id)
      }
      tracks.set(id, track)
      const key = track.metadata
        ? `${track.metadata.hostId}:${track.metadata.album.id}`
        : 'files'
      let album = albums.get(key)
      if (!album) {
        const coverUrl = track.cover ? URL.createObjectURL(track.cover) : null
        if (coverUrl) covers.push(coverUrl)
        album = {
          id: albums.size + 1,
          title: track.album,
          artist: track.metadata?.album.artist ?? '',
          memo: track.metadata?.album.memo,
          tags: track.metadata?.album.tags ?? [],
          coverAdjustment:
            track.metadata?.album.coverAdjustment ?? DEFAULT_COVER_ADJUSTMENT,
          coverUrl,
          tracks: [],
        }
        albums.set(key, album)
      }
      album.tracks.push({
        id,
        title: track.title,
        artist: track.metadata?.track.artist ?? '',
        memo: track.metadata?.track.memo,
        trackNumber: track.metadata?.track.trackNumber,
        duration: track.metadata?.track.duration ?? null,
        missing: false,
        tags: track.metadata?.track.tags ?? [],
      })
    }
    for (const album of albums.values())
      album.tracks.sort(
        (a, b) =>
          (tracks.get(a.id)?.metadata?.track.trackNumber ?? 0) -
            (tracks.get(b.id)?.metadata?.track.trackNumber ?? 0) ||
          a.title.localeCompare(b.title, 'ja', { numeric: true }),
      )
    for (const url of this.covers) URL.revokeObjectURL(url)
    this.covers = covers
    this.tracks = tracks
    this.library = {
      albums: [...albums.values()],
      groups: [],
      playlists: [],
      queue: [],
    }
    this.playback.reconcile(saved)
    for (const album of this.library.albums)
      this.playback.updateContext({
        id: `album:${album.id}`,
        items: album.tracks.flatMap((item) => {
          const track = tracks.get(item.id)
          return track ? [{ track, entryId: null }] : []
        }),
      })
    this.publish()
  }
  async select(
    trackId: number,
    context?: LocalPlaybackContext,
    entryId: string | null = null,
    autoplay = false,
  ) {
    const track = this.tracks.get(trackId)
    if (!track) throw new Error('この曲を端末に保存してから再生してください。')
    const album = this.library.albums.find((album) =>
      album.tracks.some((item) => item.id === trackId),
    )!
    const selectionContext = context ?? {
      id: `album:${album.id}`,
      items: album.tracks.flatMap((item) => {
        const track = this.tracks.get(item.id)
        return track ? [{ track, entryId: null }] : []
      }),
    }
    await this.playback.select(track, selectionContext, entryId, autoplay)
    this.publish()
  }
  private async savePreferences() {
    await setSetting('localPlayback', {
      settings: this.playback.settings,
      speed: this.playback.speed,
      volume: this.playback.volume,
      muted: this.playback.muted,
    })
    await setSetting('speed', this.playback.speed)
  }
  async command(command: RemoteCommand) {
    if (command.type === 'selectTrack' || command.type === 'playTrack') {
      await this.select(
        command.trackId,
        undefined,
        null,
        command.type === 'playTrack' || !this.playback.settings.selectOnly,
      )
    } else if (command.type === 'reserve') {
      const track = this.tracks.get(command.trackId)
      if (!track)
        throw new Error('この曲を端末に保存してから予約してください。')
      this.playback.reserve(track, command.kind)
    } else {
      await this.playback.command(command)
      if (
        [
          'settings',
          'mode',
          'speed',
          'adjustSpeed',
          'volume',
          'muted',
        ].includes(command.type)
      )
        await this.savePreferences()
    }
    this.publish()
  }
  async claim() {
    return session
  }
  async release() {
    return session
  }
  dispose() {
    this.unsubscribe()
    for (const url of this.covers) URL.revokeObjectURL(url)
    this.covers = []
    this.listeners.clear()
  }
}
