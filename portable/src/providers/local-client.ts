import type { MusicClient, MusicSnapshot } from '../../../src/remote/client'
import type {
  RemoteCommand,
  RemoteLibrary,
  RemotePlayback,
  RemoteSession,
} from '../../../shared/remote'
import { DEFAULT_COVER_ADJUSTMENT } from '../../../shared/cover'
import { listTracks, setSetting, type SavedTrack } from '../storage/library'
import { LocalPlayback } from './local'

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
  constructor(readonly playback: LocalPlayback) {
    this.state = this.makeSnapshot()
    this.unsubscribe = playback.subscribe(() => this.publish())
  }
  snapshot = () => this.state
  savedTrack(id: number) {
    return this.tracks.get(id)
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private makeSnapshot(): MusicSnapshot {
    const { audio, track } = this.playback
    const id = track
      ? ([...this.tracks].find(([, saved]) => saved.key === track.key)?.[0] ??
        null)
      : null
    const player: RemotePlayback = {
      ready: true,
      trackId: id,
      queueEntryId: null,
      playing: !audio.paused,
      position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0,
      speed: Math.round(audio.playbackRate * 100),
      volume: audio.volume,
      muted: audio.muted,
      mode: 'single',
      canPrevious: false,
      canNext: false,
      selectOnly: true,
      settings: {
        mode: 'single',
        selectOnly: true,
        startDelay: 0,
        trackGap: 0,
        startDelayEnabled: false,
        trackGapEnabled: false,
        fadeOutEnabled: false,
        fadeOutAfter: 120,
      },
      waiting: null,
      fading: false,
      fadeRemaining: null,
      reservation: null,
    }
    return {
      phase: 'connected',
      connected: true,
      library: this.library,
      player,
      session,
      error: audio.error
        ? '音源を再生できません。保存し直すか、別の音源を選択してください。'
        : null,
    }
  }
  private publish() {
    this.state = this.makeSnapshot()
    for (const listener of this.listeners) listener()
  }
  async reconnect() {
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
        duration: track.metadata?.track.duration ?? null,
        missing: false,
        tags: track.metadata?.track.tags ?? [],
      })
    }
    for (const url of this.covers) URL.revokeObjectURL(url)
    this.covers = covers
    this.tracks = tracks
    this.library = {
      albums: [...albums.values()],
      groups: [],
      playlists: [],
      queue: [],
    }
    this.publish()
  }
  async command(command: RemoteCommand) {
    if (command.type === 'selectTrack' || command.type === 'playTrack') {
      const track = this.tracks.get(command.trackId)
      if (!track) throw new Error('保存曲が見つかりません。')
      await this.playback.select(track)
      if (command.type === 'playTrack')
        await this.playback.command({ type: 'toggle' })
    } else if (command.type === 'seek') {
      this.playback.audio.currentTime = Math.max(
        0,
        Math.min(this.playback.audio.duration || 0, command.seconds),
      )
    } else if (command.type === 'adjustSpeed') {
      const value = Math.max(
        50,
        Math.min(
          150,
          Math.round(this.playback.audio.defaultPlaybackRate * 100) +
            command.direction * 5,
        ),
      )
      await this.playback.command({ type: 'speed', value })
      await setSetting('speed', value)
    } else if (
      command.type === 'toggle' ||
      command.type === 'stop' ||
      command.type === 'speed' ||
      command.type === 'seekBy'
    ) {
      await this.playback.command(command)
      if (command.type === 'speed') await setSetting('speed', command.value)
    } else throw new Error('この操作は端末で再生では利用できません。')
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
