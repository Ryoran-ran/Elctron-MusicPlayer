import type { LibraryViewEntity } from '../../../src/features/library/view-state'
import type {
  RemoteCommand,
  RemoteLibrary,
  RemoteSettings,
} from '../../../shared/remote'
import {
  matchesAlbumTrack,
  type AlbumTrackFilter,
} from '../../../shared/album-track-filter'
import type {
  AlbumSaveStatus,
  LocalEngine,
  MusicClient,
  MusicSnapshot,
} from '../../../src/remote/client'
import { LocalClient } from './local-client'
import { RemoteProvider } from './remote'
import { SavedLibrarySync } from './saved-library'
import {
  getSetting,
  PREVIEW_SAMPLE_KEY_PREFIX,
  purgeDeviceAlbum,
  purgeDeviceTracks,
  savedAlbumKey,
  setSetting,
} from '../storage/library'
import type { LocalPlaybackContext } from './local'
import type { StoredPlaybackSelection } from '../storage/playback-selection'
import type {
  CollectionManager,
  CollectionSnapshot,
  CollectionSource,
  CollectionKind,
} from '../../../src/remote/collections'
import {
  deviceCollectionsSchema,
  deviceGroupSchema,
  devicePlaylistSchema,
  emptyDeviceCollections,
  type DeviceCollections,
} from '../storage/collections'

type Target = MusicClient['target']
type LibraryAlbum = RemoteLibrary['albums'][number]

const albumTitleSort = new Intl.Collator('ja', { numeric: true })

// Browsing and PC connectivity do not depend on the playback destination.
// View IDs are stable across mode switches and separate tracks from different PCs.
export class PortableClient implements MusicClient {
  target: Target = 'local'
  private settingsChange?: AbortController
  private ids = new Map<string, number>()
  private viewKeys = new Map<number, string>()
  private nextId = 1
  private remoteIds = new Map<number, number>()
  private localIds = new Map<number, number>()
  private remoteViewIds = new Map<number, number>()
  private localViewIds = new Map<number, number>()
  private availableRemoteIds = new Set<number>()
  private albumSaveStatuses = new Map<number, AlbumSaveStatus>()
  private albumAliases = new Map<string, string>()
  private deletedTracks = new Map<number, LibraryAlbum['tracks']>()
  private savedCovers = new Map<string, Blob>()
  private sourceLibrary: RemoteLibrary | null = null
  private savedLibrary: RemoteLibrary | null = null
  private sourceHost: string | undefined
  private sourceConnected = false
  private sourceTarget: Target | null = null
  private collectionSource: CollectionSource = 'pc'
  private deviceCollections = emptyDeviceCollections()
  private collectionError: string | null = null
  private collectionWriting = false
  private collectionsReady = false
  private collectionView: CollectionSnapshot = {
    ready: false,
    source: 'pc',
    error: null,
    playlists: [],
    groups: [],
    albums: [],
  }
  readonly collections: CollectionManager = {
    snapshot: () => this.collectionView,
    activeEntryId: () => this.local.playback.queueEntryId,
    setSource: (source) => this.setCollectionSource(source),
    savePlaylist: (id, details) => this.saveDevicePlaylist(id, details),
    saveGroup: (id, details) => this.saveDeviceGroup(id, details),
    remove: (kind, id) => this.removeDeviceCollection(kind, id),
  }
  private library: RemoteLibrary = {
    albums: [],
    groups: [],
    playlists: [],
    queue: [],
  }
  private state: MusicSnapshot
  private listeners = new Set<() => void>()
  private unsubscribers: (() => void)[]
  private savedSync: SavedLibrarySync
  constructor(
    readonly remote: RemoteProvider,
    readonly local: LocalClient,
  ) {
    this.state = this.makeSnapshot()
    this.savedSync = new SavedLibrarySync(remote, local)
    this.unsubscribers = [
      remote.subscribe(this.publish),
      local.subscribe(this.publish),
    ]
  }
  get coverVersion() {
    return this.remote.coverVersion
  }
  libraryViewKey(type: LibraryViewEntity, id: number) {
    if (type === 'album' || this.collectionSource === 'device')
      return this.viewKeys.get(id)
    const host = this.remote.pair?.hostId
    return host ? `${host}:${id}` : undefined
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
      this.viewKeys.set(value, key)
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
    this.deletedTracks.clear()
    this.savedCovers.clear()
    this.albumAliases.clear()
    const albums = new Map<string, RemoteLibrary['albums'][number]>()
    const albumIds = new Map<number, number>()
    const remoteTotals = new Map<number, number>()
    const savedTotals = new Map<number, { total: number; savedAt: string }>()
    const albumSources = new Map<number, AlbumSaveStatus['source']>()
    const albumViewId = (key: string) => {
      const origins = this.local.originalAlbumKeys(key)
      const viewKey = `album:${origins[0] ?? key}`
      for (const alias of [key, ...origins])
        this.albumAliases.set(`album:${alias}`, viewKey)
      return this.id(viewKey)
    }
    if (host && source)
      for (const album of source.albums) {
        const id = albumViewId(`${host}:${album.id}`)
        albumIds.set(album.id, id)
        remoteTotals.set(id, album.tracks.length)
        albumSources.set(id, 'pc')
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
    for (const album of saved?.albums ?? []) {
      const key = this.local.albumKey(album.id)
      if (!key) continue
      let destination = albums.get(key)
      if (!destination) {
        if (
          this.local.originalAlbumKeys(key).length &&
          album.tracks.every(
            (track) => this.local.savedTrack(track.id)?.deletedAt,
          )
        )
          continue
        destination = { ...album, id: albumViewId(key), tracks: [] }
        albums.set(key, destination)
      }
      // Display a newly saved copy even if the PC URL already failed to load.
      if (
        album.coverUrl &&
        (!connected ||
          !destination.coverUrl ||
          destination.coverUrl === this.local.albumCoverSource(key))
      )
        destination.coverUrl = album.coverUrl
      for (const track of album.tracks) {
        const record = this.local.savedTrack(track.id)
        if (!record) continue
        const metadata = record.metadata
        const id = this.id(
          metadata
            ? `track:${metadata.hostId}:${metadata.track.id}`
            : `track:${record.key}`,
        )
        this.localViewIds.set(track.id, id)
        if (record.deletedAt) {
          const deleted = this.deletedTracks.get(destination.id) ?? []
          deleted.push({ ...track, id })
          this.deletedTracks.set(destination.id, deleted)
          continue
        }
        const previousId = this.localIds.get(id)
        const previous = previousId ? this.local.savedTrack(previousId) : null
        if (!previous || previous.savedAt <= record.savedAt)
          this.localIds.set(id, track.id)
        if (metadata) {
          for (const { albumId } of record.previousPCRefs ?? []) {
            const alias = `album:${metadata.hostId}:${albumId}`
            this.albumAliases.set(alias, this.viewKeys.get(destination.id)!)
          }
          if (metadata.hostId === host && record.coverSource && record.cover)
            this.savedCovers.set(record.coverSource, record.cover)
          albumSources.set(
            destination.id,
            record.key.startsWith(PREVIEW_SAMPLE_KEY_PREFIX) ? 'sample' : 'pc',
          )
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
        if (!destination.tracks.some((item) => item.id === id))
          destination.tracks.push({ ...track, id })
      }
    }
    const sortedAlbums = [...albums]
      .sort(
        ([keyA, albumA], [keyB, albumB]) =>
          albumTitleSort.compare(albumA.title, albumB.title) ||
          keyA.localeCompare(keyB, 'ja'),
      )
      .map(([, album]) => album)
    this.albumSaveStatuses = new Map(
      [...albums].map(([key, album]) => {
        const source = albumSources.get(album.id) ?? 'device'
        const total =
          remoteTotals.get(album.id) ??
          savedTotals.get(album.id)?.total ??
          (source === 'device' ? album.tracks.length : null)
        return [
          album.id,
          {
            source,
            managedByPC: this.local.albumManagedByPC(key),
            saved: album.tracks.filter((track) => this.localIds.has(track.id))
              .length,
            total: total === null ? null : Math.max(total, album.tracks.length),
          },
        ]
      }),
    )
    this.projectCollections(sortedAlbums)
    this.library = {
      albums: sortedAlbums,
      groups:
        this.collectionSource === 'device'
          ? this.collectionView.groups.map((group) => ({
              id: group.id,
              name: group.name,
              albumIds: group.albums.flatMap((member) => {
                const candidate = this.collectionView.albums.find(
                  (album) => album.key === member.key,
                )
                return candidate ? [candidate.album.id] : []
              }),
            }))
          : (source?.groups ?? []).map((group) => ({
              ...group,
              albumIds: group.albumIds
                .map((id) => albumIds.get(id)!)
                .filter(Boolean),
            })),
      playlists:
        this.collectionSource === 'device'
          ? this.collectionView.playlists.map((playlist) => ({
              id: playlist.id,
              name: playlist.name,
              entries: playlist.entries.map((entry) => ({
                id: entry.id,
                trackId: entry.trackId,
              })),
            }))
          : (source?.playlists ?? []).map((playlist) => ({
              ...playlist,
              entries: playlist.entries
                .map((entry) => ({
                  ...entry,
                  trackId: this.remoteViewIds.get(entry.trackId)!,
                }))
                .filter((entry) => !!entry.trackId),
            })),
      queue: [],
      supportsTempoFilter: source?.supportsTempoFilter,
    }
  }
  private makeSnapshot(): MusicSnapshot {
    this.rebuildLibrary()
    const source = (
      this.target === 'remote' ? this.remote : this.local
    ).snapshot()
    const ids =
      this.target === 'remote' ? this.remoteViewIds : this.localViewIds
    const nextPlayback = source.player?.nextPlayback
    const nextId = nextPlayback && ids.get(nextPlayback.trackId)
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
          nextPlayback:
            nextPlayback && nextId
              ? { ...nextPlayback, trackId: nextId }
              : nextPlayback === null
                ? null
                : undefined,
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
    this.savedSync.request()
    this.state = this.makeSnapshot()
    for (const listener of this.listeners) listener()
  }
  setTarget(target: Target) {
    if (this.target !== target) this.settingsChange?.abort()
    this.target = target
    this.local.playback.setRecoveryEnabled(target === 'local')
    this.publish()
  }
  canPlay(id: number) {
    if (this.target === 'local') return this.localIds.has(id)
    return this.availableRemoteIds.has(id)
  }
  async restoreLocalSelection({
    trackKey,
    entryId,
    albumTrackKeys,
  }: StoredPlaybackSelection) {
    const id = this.local.savedTrackId(trackKey)
    if (id === undefined) return
    const track = this.local.savedTrack(id)
    const viewId = this.localViewIds.get(id)
    if (!track || track.deletedAt || viewId === undefined) return
    if (entryId) {
      const playlist = this.collectionView.playlists.find((playlist) =>
        playlist.entries.some(
          (entry) => entry.id === entryId && entry.trackId === viewId,
        ),
      )
      if (playlist) {
        await this.local.playback.restoreSelection(
          track,
          this.context(`playlist:device:${playlist.id}`, playlist.entries),
          entryId,
        )
        return
      }
    }
    const context = this.albumContext(
      viewId,
      albumTrackKeys ? { trackKeys: albumTrackKeys } : undefined,
    )
    await this.local.playback.restoreSelection(track, context)
  }
  get savedTrackIds() {
    return new Set(this.localIds.keys())
  }
  albumSaveStatus(id: number) {
    return this.albumSaveStatuses.get(id)
  }
  deviceAlbum(id: number) {
    const key = this.viewKeys.get(id)?.slice('album:'.length)
    if (key !== 'files' && !key?.startsWith('device:')) return
    if (this.local.albumManagedByPC(key)) return
    const album = this.library.albums.find((item) => item.id === id)
    if (!album) return
    return { key, album, deleted: this.deletedTracks.get(id) ?? [] }
  }
  albumForExport(id: number) {
    const album = this.library.albums.find((item) => item.id === id)
    if (!album) return
    // Use one saved copy per visible track, in album order. A transferred
    // track and a later download may both point to the same PC track.
    const saved = album.tracks.flatMap((track) => {
      const localId = this.localIds.get(track.id)
      const record =
        localId === undefined ? undefined : this.local.savedTrack(localId)
      return record && !record.deletedAt ? [{ track, record }] : []
    })
    if (!saved.length) return
    return {
      key: savedAlbumKey(saved[0].record),
      album: { ...album, tracks: saved.map(({ track }) => track) },
      records: saved.map(({ record }) => record),
    }
  }
  deviceTrack(id: number) {
    // Visible rows already have a direct lookup. Deleted tracks are excluded
    // from that lookup but still need to be found in the editor.
    const localId = this.localIds.get(id)
    const track =
      localId === undefined
        ? this.savedTracks(id)[0]
        : this.local.savedTrack(localId)
    return track && !track.metadata ? track : undefined
  }
  async purgeDeletedDeviceTracks(albumKey: string, ids: readonly number[]) {
    const keys = ids.map((id) => {
      const track = this.deviceTrack(id)
      if (!track?.deletedAt) throw new Error('削除した曲が見つかりません。')
      return track.key
    })
    await this.purgeDeviceRecords(() => purgeDeviceTracks(keys, albumKey))
  }
  async removeDeviceAlbum(key: string) {
    await this.purgeDeviceRecords(() => purgeDeviceAlbum(key))
  }
  private async purgeDeviceRecords(
    remove: () => ReturnType<typeof purgeDeviceAlbum>,
  ) {
    if (this.collectionWriting)
      throw new Error('リストの保存が終わるまでお待ちください。')
    this.collectionWriting = true
    try {
      const { keys, collections } = await remove()
      this.local.playback.discardDeletedSelection(keys)
      if (collections) this.applyDeviceCollections(collections)
    } finally {
      this.collectionWriting = false
    }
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
  hasPCTrack(id: number) {
    return this.remoteIds.has(id)
  }
  remoteTrackId(id: number) {
    const actual = this.remoteIds.get(id)
    if (actual === undefined)
      throw new Error('この曲は接続中のPCにありません。')
    return actual
  }
  loadCover = async (source: string, signal: AbortSignal) => {
    signal.throwIfAborted()
    if (source.startsWith('blob:'))
      return (await fetch(source, { signal })).blob()
    // The URL includes the PC's jacket revision.
    const saved = this.savedCovers.get(source)
    if (saved) return saved
    return this.remote.loadCover(source, signal)
  }
  async saveLocalPlaybackSettings(
    settings: RemoteSettings,
    leadInEnabled: boolean,
    engine: LocalEngine,
    signal: AbortSignal,
  ) {
    if (this.target !== 'local')
      throw new Error('「端末で再生」に切り替えて設定してください。')
    if (this.settingsChange) throw new Error('設定を保存中です。')
    signal.throwIfAborted()
    const change = new AbortController()
    const abort = () => change.abort()
    this.settingsChange = change
    signal.addEventListener('abort', abort, { once: true })
    try {
      await this.local.saveLocalPlaybackSettings(
        settings,
        leadInEnabled,
        engine,
        change.signal,
      )
    } finally {
      signal.removeEventListener('abort', abort)
      this.settingsChange = undefined
    }
  }
  async command(command: RemoteCommand, expectedControlId?: string | null) {
    if (this.target === 'remote') {
      if (
        this.collectionSource === 'device' &&
        (command.type === 'playPlaylist' || command.type === 'selectPlaylist')
      )
        throw new Error(
          'この端末のプレイリストは「端末で再生」に切り替えて再生してください。',
        )
      const mapped =
        'trackId' in command
          ? { ...command, trackId: this.remoteTrackId(command.trackId) }
          : command
      return this.remote.command(mapped, expectedControlId)
    }
    let selected = command
    if (command.type === 'playPlaylist' || command.type === 'selectPlaylist') {
      const playlist = this.library.playlists.find(
        (playlist) => playlist.id === command.playlistId,
      )
      if (!playlist) throw new Error('プレイリストが見つかりません。')
      const playlistSource = this.collectionSource
      const entries = playlist.entries
      const entry = entries.find((entry) => entry.id === command.entryId)
      const id = entry ? this.localIds.get(entry.trackId) : undefined
      if (!entry || !id)
        throw new Error('この曲を端末に保存してから再生してください。')
      const autoplay =
        command.type === 'playPlaylist' ||
        !this.local.playback.settings.selectOnly
      // Lists play in their displayed order, skipping tracks not saved locally.
      // Apply the mode synchronously and load the track in the tap gesture.
      // Persistence can finish while the source is being prepared.
      const mode =
        this.local.playback.settings.mode === 'continuous'
          ? undefined
          : this.local.command({ type: 'mode', value: 'continuous' })
      await Promise.all([
        mode,
        this.local.select(
          id,
          this.context(`playlist:${playlistSource}:${playlist.id}`, entries),
          entry.id,
          autoplay,
        ),
      ])
      return
    }
    if (selected.type === 'selectTrack' || selected.type === 'playTrack') {
      const id = this.localIds.get(selected.trackId)
      if (!id) throw new Error('この曲を端末に保存してから再生してください。')
      return this.local.select(
        id,
        this.albumContext(selected.trackId, selected.albumFilter),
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
  private albumContext(
    trackId: number,
    filter?: AlbumTrackFilter | { trackKeys: readonly string[] },
  ) {
    const album = this.library.albums.find((album) =>
      album.tracks.some((track) => track.id === trackId),
    )
    if (!album) return
    const tracks =
      filter && 'query' in filter
        ? album.tracks.filter((track) =>
            matchesAlbumTrack(track, album.title, filter),
          )
        : album.tracks
    if (!tracks.some((track) => track.id === trackId))
      throw new Error(
        '曲の情報が変わりました。絞り込み結果から曲を選び直してください。',
      )
    const context = this.context(
      `${filter ? 'filtered' : 'portable'}-album:${album.id}`,
      tracks.map((track) => ({ id: String(track.id), trackId: track.id })),
      false,
    )
    if (filter) context.filtered = true
    if (filter && 'trackKeys' in filter) {
      const itemsByKey = new Map(
        context.items.map((item) => [item.track.key, item]),
      )
      context.items = filter.trackKeys.flatMap((key) => {
        const item = itemsByKey.get(key)
        return item ? [item] : []
      })
    }
    return context
  }
  refreshAlbumPlayback() {
    const track = this.local.playback.track
    const localId = track && this.local.savedTrackId(track.key)
    if (!localId) return
    const viewId = this.localViewIds.get(localId)
    const context = viewId && this.albumContext(viewId)
    if (context) this.local.playback.updateContext(context)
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
    const stored = await getSetting<unknown>('deviceCollections')
    if (stored !== undefined) {
      const parsed = deviceCollectionsSchema.safeParse(stored)
      if (parsed.success) this.deviceCollections = parsed.data
      else
        this.collectionError =
          '端末のリストデータを読み込めませんでした。保存データを保護するため編集できません。音源の再生は利用できます。'
    }
    const source = await getSetting<unknown>('collectionSource')
    if (source === 'pc' || source === 'device') this.collectionSource = source
    this.collectionsReady = true
    this.sourceTarget = null
    this.publish()
  }
  private projectCollections(albums: RemoteLibrary['albums']) {
    const candidates = albums.flatMap((album) => {
      const tracks = album.tracks.flatMap((track) =>
        this.localIds.has(track.id)
          ? [
              {
                key: this.viewKeys.get(track.id)!,
                trackId: track.id,
                title: track.title,
                album: album.title,
                available: true,
              },
            ]
          : [],
      )
      return tracks.length
        ? [{ key: this.viewKeys.get(album.id)!, album, tracks }]
        : []
    })
    const available = new Map(
      candidates
        .flatMap((album) => album.tracks)
        .map((track) => [track.key, track]),
    )
    const availableById = new Map(
      [...available.values()].map((track) => [track.trackId, track]),
    )
    for (const [localId, id] of this.localViewIds) {
      const record = this.local.savedTrack(localId)
      const track = availableById.get(id)
      if (record?.transferredFrom && track)
        available.set(`track:${record.key}`, track)
      if (record?.metadata && track)
        for (const { trackId } of record.previousPCRefs ?? [])
          available.set(`track:${record.metadata.hostId}:${trackId}`, track)
    }
    this.collectionView = {
      ready: this.collectionsReady,
      source: this.collectionSource,
      error: this.collectionError,
      albums: candidates,
      playlists: this.deviceCollections.playlists.map((playlist) => ({
        id: this.id(`device-playlist:${playlist.id}`),
        name: playlist.name,
        entries: playlist.entries.map((entry) => {
          const current = available.get(entry.key)
          const trackId = current?.trackId ?? this.id(entry.key)
          return {
            ...entry,
            ...(current ?? {}),
            trackId,
            available: this.localIds.has(trackId),
          }
        }),
      })),
      groups: this.deviceCollections.groups.map((group) => ({
        id: this.id(`device-group:${group.id}`),
        name: group.name,
        albums: [
          ...new Map(
            group.albums.map((member) => {
              const key = this.albumAliases.get(member.key) ?? member.key
              const title =
                candidates.find((album) => album.key === key)?.album.title ??
                member.title
              return [key, { key, title }]
            }),
          ).values(),
        ],
      })),
    }
  }
  private async setCollectionSource(source: CollectionSource) {
    if (!this.collectionsReady)
      throw new Error('端末のリストを読み込んでいます。')
    if (this.collectionWriting)
      throw new Error('リストの保存が終わるまでお待ちください。')
    if (source !== 'pc' && source !== 'device')
      throw new Error('リストの保存先が正しくありません。')
    this.collectionWriting = true
    try {
      await setSetting('collectionSource', source)
      this.collectionSource = source
      this.sourceTarget = null
      this.publish()
    } finally {
      this.collectionWriting = false
    }
  }
  private async writeCollections(next: DeviceCollections) {
    if (!this.collectionsReady)
      throw new Error('端末のリストを読み込んでいます。')
    if (this.collectionError) throw new Error(this.collectionError)
    if (this.collectionWriting)
      throw new Error('リストの保存が終わるまでお待ちください。')
    const parsed = deviceCollectionsSchema.safeParse(next)
    if (!parsed.success)
      throw new Error(
        parsed.error.issues[0]?.message ?? 'リストの内容を確認してください。',
      )
    this.collectionWriting = true
    try {
      await setSetting('deviceCollections', parsed.data)
      this.applyDeviceCollections(parsed.data)
    } finally {
      this.collectionWriting = false
    }
  }
  private applyDeviceCollections(collections: DeviceCollections) {
    this.deviceCollections = collections
    this.sourceTarget = null
    this.publish()
    for (const playlist of this.collectionView.playlists)
      this.local.playback.updateContext(
        this.context(`playlist:device:${playlist.id}`, playlist.entries),
      )
  }
  private async saveDevicePlaylist(
    id: number | null,
    details: { name: string; entries: { id: string; key: string }[] },
  ) {
    const old = this.deviceCollections.playlists.find(
      (playlist) => this.ids.get(`device-playlist:${playlist.id}`) === id,
    )
    if (id !== null && !old) throw new Error('プレイリストが見つかりません。')
    const available = new Map(
      this.collectionView.albums
        .flatMap((album) => album.tracks)
        .map((track) => [track.key, track]),
    )
    const parsed = devicePlaylistSchema.safeParse({
      id: old?.id ?? crypto.randomUUID(),
      name: details.name,
      entries: details.entries.map((entry) => {
        const record =
          available.get(entry.key) ??
          old?.entries.find(
            (item) => item.id === entry.id && item.key === entry.key,
          )
        if (!record) throw new Error('追加する曲を端末に保存してください。')
        return {
          id: entry.id,
          key: entry.key,
          title: record.title,
          album: record.album,
        }
      }),
    })
    if (!parsed.success)
      throw new Error(
        parsed.error.issues[0]?.message ??
          'プレイリストの内容を確認してください。',
      )
    const playlist = parsed.data
    await this.writeCollections({
      ...this.deviceCollections,
      playlists: old
        ? this.deviceCollections.playlists.map((item) =>
            item.id === old.id ? playlist : item,
          )
        : [...this.deviceCollections.playlists, playlist],
    })
    return this.id(`device-playlist:${playlist.id}`)
  }
  private async saveDeviceGroup(
    id: number | null,
    details: { name: string; albumKeys: string[] },
  ) {
    const old = this.deviceCollections.groups.find(
      (group) => this.ids.get(`device-group:${group.id}`) === id,
    )
    if (id !== null && !old) throw new Error('グループが見つかりません。')
    const available = new Map(
      this.collectionView.albums.map((album) => [album.key, album.album]),
    )
    const parsed = deviceGroupSchema.safeParse({
      id: old?.id ?? crypto.randomUUID(),
      name: details.name,
      albums: details.albumKeys.map((key) => {
        const record =
          available.get(key) ?? old?.albums.find((album) => album.key === key)
        if (!record)
          throw new Error('追加するアルバムの曲を端末に保存してください。')
        return { key, title: record.title }
      }),
    })
    if (!parsed.success)
      throw new Error(
        parsed.error.issues[0]?.message ?? 'グループの内容を確認してください。',
      )
    const group = parsed.data
    await this.writeCollections({
      ...this.deviceCollections,
      groups: old
        ? this.deviceCollections.groups.map((item) =>
            item.id === old.id ? group : item,
          )
        : [...this.deviceCollections.groups, group],
    })
    return this.id(`device-group:${group.id}`)
  }
  private async removeDeviceCollection(kind: CollectionKind, id: number) {
    const prefix = kind === 'playlists' ? 'device-playlist' : 'device-group'
    const record = this.deviceCollections[kind].find(
      (item) => this.ids.get(`${prefix}:${item.id}`) === id,
    )
    if (!record) throw new Error('リストが見つかりません。')
    await this.writeCollections({
      ...this.deviceCollections,
      [kind]: this.deviceCollections[kind].filter(
        (item) => item.id !== record.id,
      ),
    })
    if (kind === 'playlists')
      this.local.playback.updateContext({
        id: `playlist:device:${id}`,
        items: [],
      })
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
    this.settingsChange?.abort()
    this.savedSync.dispose()
    for (const unsubscribe of this.unsubscribers) unsubscribe()
    this.listeners.clear()
  }
}
