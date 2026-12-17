import type {
  LocalEngine,
  MusicClient,
  MusicSnapshot,
} from '../../../src/remote/client'
import type {
  RemoteCommand,
  RemoteLibrary,
  RemotePlayback,
  RemoteSession,
  RemoteSettings,
} from '../../../shared/remote'
import { DEFAULT_COVER_ADJUSTMENT } from '../../../shared/cover'
import {
  DEFAULT_DEVICE_INBOX,
  DEVICE_INBOX_SETTING,
  getSetting,
  listTracks,
  savedAlbumKey,
  saveImportedDuration,
  setSetting,
  type SavedTrack,
} from '../storage/library'
import { listAlbumEdits, type AlbumEdit } from '../storage/album-edits'
import { remoteSettingsSchema } from '../../../shared/remote'
import { normalizeSpeed } from '../../../shared/playback'
import { LocalPlayback, type LocalPlaybackContext } from './local'

const session: RemoteSession = {
  device: { id: 'local', name: 'この端末' },
  controller: { id: 'local-control', deviceId: 'local', name: 'この端末' },
  controlId: 'local-control',
  enabled: true,
}

interface CoverSource {
  url: string
  editRevision?: string | null
  remoteSource?: string
}

function linkedAlbumKey(edit?: AlbumEdit) {
  return edit?.managedByPC && edit.pcAlbumId
    ? `${edit.managedByPC}:${edit.pcAlbumId}`
    : undefined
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
  private albumKeys = new Map<number, string>()
  private albumEdits = new Map<string, AlbumEdit>()
  private albumOrigins = new Map<string, string[]>()
  inboxAlbumKey = DEFAULT_DEVICE_INBOX
  private ids = new Map<string, number>()
  private nextId = 1
  private covers = new Map<string, CoverSource>()
  private listeners = new Set<() => void>()
  private state: MusicSnapshot
  private unsubscribe: () => void
  private initialized = false
  private reload = 0
  private disposed = false
  private durationAttempts = new Set<string>()
  constructor(readonly playback: LocalPlayback) {
    this.state = this.makeSnapshot()
    this.unsubscribe = playback.subscribe(() => {
      this.publish()
      this.rememberImportedDuration()
    })
  }
  snapshot = () => this.state
  savedTrack(id: number) {
    return this.tracks.get(id)
  }
  savedTrackId(key: string) {
    return this.ids.get(key)
  }
  albumKey(id: number) {
    return this.albumKeys.get(id)
  }
  albumManagedByPC(key: string) {
    return !!this.albumEdits.get(key)?.managedByPC || this.albumOrigins.has(key)
  }
  albumEdit(key: string) {
    return this.albumEdits.get(key)
  }
  originalAlbumKeys(key: string) {
    return this.albumOrigins.get(key) ?? []
  }
  albumCoverSource(key: string) {
    return this.covers.get(key)?.remoteSource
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
      loadingTrack: this.playback.loadingTrack,
      leadInEnabled: this.playback.leadInEnabled,
      engine: this.initialized ? this.playback.engine : undefined,
      canSwitchEngine: this.initialized && this.playback.canSwitchEngine,
      session,
      error:
        this.playback.error ??
        (!this.playback.loadingTrack && audio.error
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
  private rememberImportedDuration() {
    const track = this.playback.track
    if (
      !track ||
      track.metadata ||
      track.duration ||
      !this.trackId(track) ||
      this.durationAttempts.has(track.key) ||
      this.playback.audio.readyState < 1
    )
      return
    const duration = this.playback.duration
    if (!Number.isFinite(duration) || duration <= 0) return
    this.durationAttempts.add(track.key)
    void saveImportedDuration(track.key, track.hash, duration)
      .then((changed) => {
        if (changed && !this.disposed) return this.reconnect()
      })
      .catch(() => {
        // Missing display metadata should never interrupt playback.
      })
  }
  async reconnect() {
    if (!this.initialized) {
      const preferences = await getSetting<{
        engine?: unknown
        settings?: unknown
        speed?: number
        volume?: number
        muted?: boolean
        leadInEnabled?: boolean
      }>('localPlayback')
      if (this.disposed) return
      this.playback.initializeEngine(
        preferences?.engine,
        preferences?.volume,
        preferences?.muted,
      )
      if (typeof preferences?.leadInEnabled === 'boolean')
        this.playback.setLeadInEnabled(preferences.leadInEnabled)
      const settings = remoteSettingsSchema.safeParse(preferences?.settings)
      if (settings.success)
        await this.playback.command({ type: 'settings', value: settings.data })
      const speed = preferences?.speed ?? (await getSetting<number>('speed'))
      if (typeof speed === 'number' && Number.isFinite(speed)) {
        try {
          await this.playback.command({
            type: 'speed',
            value: normalizeSpeed(speed),
          })
        } catch {
          // A saved rate may be unsupported after an OS or browser change.
          this.playback.error = 'この端末では保存した再生速度を使用できません。'
        }
      }
      this.initialized = true
    }
    const reload = ++this.reload
    const [saved, edits, inbox] = await Promise.all([
      listTracks(),
      listAlbumEdits(),
      getSetting<string>(DEVICE_INBOX_SETTING),
    ])
    if (reload !== this.reload) return
    const albums = new Map<string, RemoteLibrary['albums'][number]>()
    const covers = new Map<string, CoverSource>()
    const tracks = new Map<number, SavedTrack>()
    const pcRecords = new Map(
      saved
        .filter((track) => track.metadata)
        .map((track) => [savedAlbumKey(track), track]),
    )
    const coverUrl = (key: string, edit?: AlbumEdit, track?: SavedTrack) => {
      const cover = edit?.cover ?? track?.cover
      if (!cover) return null
      // IndexedDB returns a new Blob on every read. Reuse the URL for the
      // same image using its device revision or versioned PC URL.
      const editRevision = edit?.cover
        ? (edit.coverRevision ?? null)
        : undefined
      const remoteSource = edit?.cover
        ? undefined
        : (track?.coverSource ?? undefined)
      const previous = this.covers.get(key)
      const sameCover =
        previous &&
        (editRevision !== undefined || remoteSource !== undefined) &&
        previous.editRevision === editRevision &&
        previous.remoteSource === remoteSource
      const url = sameCover ? previous.url : URL.createObjectURL(cover)
      covers.set(key, { url, editRevision, remoteSource })
      return url
    }
    for (const track of saved) {
      let id = this.ids.get(track.key)
      if (!id) {
        id = this.nextId++
        this.ids.set(track.key, id)
      }
      const original = savedAlbumKey(track)
      const key =
        (track.deletedAt && linkedAlbumKey(edits.get(original))) || original
      const edit = edits.get(key)
      let album = albums.get(key)
      if (!album) {
        const first = pcRecords.get(key) ?? track
        album = {
          id: albums.size + 1,
          title: first.album,
          artist: first.metadata?.album.artist ?? '',
          memo: first.metadata?.album.memo,
          tags: first.metadata?.album.tags ?? [],
          ...edit?.details,
          coverAdjustment:
            edit?.adjustment ??
            first.metadata?.album.coverAdjustment ??
            DEFAULT_COVER_ADJUSTMENT,
          coverUrl: coverUrl(key, edit, first),
          tracks: [],
        }
        albums.set(key, album)
      }
      tracks.set(id, {
        ...track,
        title: track.edits?.title ?? track.title,
        album: album.title,
      })
      album.tracks.push({
        id,
        title: track.title,
        artist: track.metadata?.track.artist ?? '',
        memo: track.metadata?.track.memo,
        trackNumber: track.metadata?.track.trackNumber ?? track.trackNumber,
        duration: track.metadata?.track.duration ?? track.duration ?? null,
        bpm: track.metadata?.track.bpm,
        missing: false,
        tags: track.metadata?.track.tags ?? [],
        ...track.edits,
      })
    }
    for (const album of albums.values())
      album.tracks.sort(
        (a, b) =>
          (a.trackNumber ?? 0) - (b.trackNumber ?? 0) ||
          a.title.localeCompare(b.title, 'ja', { numeric: true }),
      )
    for (const [key, edit] of edits) {
      if (albums.has(key) || !edit.title || edit.managedByPC) continue
      albums.set(key, {
        id: albums.size + 1,
        title: edit.title,
        artist: '',
        tags: [],
        ...edit.details,
        coverAdjustment: edit.adjustment ?? DEFAULT_COVER_ADJUSTMENT,
        coverUrl: coverUrl(key, edit),
        tracks: [],
      })
    }
    for (const [key, { url }] of this.covers) {
      if (covers.get(key)?.url !== url) URL.revokeObjectURL(url)
    }
    this.covers = covers
    this.tracks = tracks
    this.inboxAlbumKey = inbox ?? DEFAULT_DEVICE_INBOX
    this.albumEdits = edits
    this.albumOrigins = new Map()
    for (const [original, edit] of edits) {
      const key = linkedAlbumKey(edit)
      if (!key) continue
      const origins = this.albumOrigins.get(key) ?? []
      origins.push(original)
      this.albumOrigins.set(key, origins)
    }
    this.albumKeys = new Map([...albums].map(([key, album]) => [album.id, key]))
    this.library = {
      albums: [...albums.values()],
      groups: [],
      playlists: [],
      queue: [],
    }
    this.playback.reconcile(
      [...tracks.values()].filter((track) => !track.deletedAt),
    )
    for (const album of this.library.albums)
      this.playback.updateContext({
        id: `album:${album.id}`,
        items: album.tracks.flatMap((item) => {
          const track = tracks.get(item.id)
          return track && !track.deletedAt ? [{ track, entryId: null }] : []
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
    if (!track || track.deletedAt)
      throw new Error('この曲を端末に保存してから再生してください。')
    const album = this.library.albums.find((album) =>
      album.tracks.some((item) => item.id === trackId),
    )!
    const selectionContext = context ?? {
      id: `album:${album.id}`,
      items: album.tracks.flatMap((item) => {
        const track = this.tracks.get(item.id)
        return track && !track.deletedAt ? [{ track, entryId: null }] : []
      }),
    }
    await this.playback.select(track, selectionContext, entryId, autoplay)
    this.publish()
  }
  private savePreferences(
    settings = this.playback.settings,
    leadInEnabled = this.playback.leadInEnabled,
    engine = this.playback.engine,
    muted = this.playback.muted,
  ) {
    return setSetting('localPlayback', {
      settings,
      speed: this.playback.speed,
      volume: this.playback.volume,
      muted,
      engine,
      leadInEnabled,
    })
  }
  async saveLocalPlaybackSettings(
    settings: RemoteSettings,
    leadInEnabled: boolean,
    engine: LocalEngine,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()
    if (!this.initialized || this.disposed)
      throw new Error('端末の設定を読み込んでいます。')
    const next = {
      ...settings,
      preservePitch:
        settings.preservePitch ?? this.playback.settings.preservePitch,
    }
    if (engine !== this.playback.engine) {
      await this.playback.switchEngine(
        engine,
        next,
        leadInEnabled,
        (muted) => this.savePreferences(next, leadInEnabled, engine, muted),
        () => this.savePreferences(),
        signal,
      )
      return
    }
    await this.savePreferences(next, leadInEnabled)
    this.playback.setLeadInEnabled(leadInEnabled)
    await this.playback.command({ type: 'settings', value: next })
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
      if (!track || track.deletedAt)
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
      ) {
        await this.savePreferences()
        await setSetting('speed', this.playback.speed)
      }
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
    this.disposed = true
    this.reload++
    this.unsubscribe()
    for (const { url } of this.covers.values()) URL.revokeObjectURL(url)
    this.covers.clear()
    this.listeners.clear()
  }
}
