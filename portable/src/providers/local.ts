import { normalizeSpeed, SEEK_STEP_SECONDS } from '../../../shared/playback'
import type { RemoteCommand } from '../../../shared/remote'
import { mediaBlob, type SavedTrack } from '../storage/library'

export class LocalPlayback {
  readonly audio = new Audio()
  track: SavedTrack | null = null
  private url: string | null = null
  private revision = 0
  private listeners = new Set<() => void>()
  constructor() {
    this.audio.preload = 'metadata'
    this.audio.preservesPitch = true
    for (const event of [
      'timeupdate',
      'durationchange',
      'play',
      'pause',
      'ended',
      'error',
      'ratechange',
    ])
      this.audio.addEventListener(event, this.notify)
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private notify = () => {
    for (const listener of this.listeners) listener()
  }
  async select(track: SavedTrack) {
    const revision = ++this.revision
    this.stop()
    const blob = await mediaBlob(track.hash)
    if (revision !== this.revision) return
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = URL.createObjectURL(blob)
    this.track = track
    const speed = this.audio.defaultPlaybackRate
    this.audio.src = this.url
    this.audio.playbackRate = speed
    this.audio.load()
    this.notify()
    if ('mediaSession' in navigator)
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        album: track.album,
      })
  }
  stop() {
    this.audio.pause()
    if (Number.isFinite(this.audio.duration)) this.audio.currentTime = 0
    this.notify()
  }
  async command(command: RemoteCommand) {
    if (!this.track) throw new Error('保存済みの曲を選択してください。')
    if (command.type === 'toggle') {
      if (this.audio.paused) await this.audio.play()
      else this.audio.pause()
    } else if (command.type === 'stop') this.stop()
    else if (command.type === 'seekBy')
      this.audio.currentTime = Math.max(
        0,
        Math.min(
          this.audio.duration || 0,
          this.audio.currentTime + command.direction * SEEK_STEP_SECONDS,
        ),
      )
    else if (command.type === 'speed') {
      this.audio.defaultPlaybackRate = normalizeSpeed(command.value) / 100
      this.audio.playbackRate = normalizeSpeed(command.value) / 100
      this.notify()
    }
  }
  dispose() {
    this.revision++
    this.stop()
    this.audio.removeAttribute('src')
    this.audio.load()
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = null
  }
}
