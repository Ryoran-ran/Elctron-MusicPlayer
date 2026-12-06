import { normalizeSpeed, SEEK_STEP_SECONDS } from '../../../shared/playback'
import {
  remoteSettingsSchema,
  type RemoteCommand,
  type RemoteSettings,
} from '../../../shared/remote'
import { PlaybackCountdown } from '../../../src/features/player/countdown'
import {
  TimedFade,
  type TimedFadeState,
} from '../../../src/features/player/timedFade'
import { mediaBlob, type SavedTrack } from '../storage/library'

export interface LocalPlaybackItem {
  track: SavedTrack
  entryId: string | null
}
export interface LocalPlaybackContext {
  id: string
  items: LocalPlaybackItem[]
}
interface Selection extends LocalPlaybackItem {
  context: LocalPlaybackContext
  reserved?: {
    kind: 'next' | 'final'
    resume: Selection
  }
}
export const DEFAULT_LOCAL_SETTINGS: RemoteSettings = {
  mode: 'single',
  selectOnly: false,
  startDelay: 0,
  trackGap: 0,
  startDelayEnabled: false,
  trackGapEnabled: false,
  fadeOutEnabled: false,
  fadeOutAfter: 120,
}

export class LocalPlayback {
  readonly audio = new Audio()
  settings = { ...DEFAULT_LOCAL_SETTINGS }
  volume = 1
  muted = false
  waiting: number | null = null
  fadeState: TimedFadeState | null = null
  reservation: { track: SavedTrack; kind: 'next' | 'final' } | null = null
  error: string | null = null
  private selection: Selection | null = null
  private url: string | null = null
  private revision = 0
  private restart = true
  private listeners = new Set<() => void>()
  private output: AudioContext | null = null
  private gain: GainNode | null = null
  private readonly countdown = new PlaybackCountdown((state) => {
    this.waiting = state?.remaining ?? null
    this.notify()
  })
  private readonly fade = new TimedFade(
    () => this.applyVolume(),
    (state) => {
      this.fadeState = state
      this.notify()
    },
    () => {
      this.stop()
      this.reservation = null
      this.notify()
    },
  )
  constructor(private readonly readMedia = mediaBlob) {
    this.audio.preload = 'metadata'
    this.audio.preservesPitch = true
    for (const event of [
      'timeupdate',
      'durationchange',
      'play',
      'ratechange',
      'volumechange',
    ])
      this.audio.addEventListener(event, this.notify)
    this.audio.addEventListener('playing', this.audible)
    this.audio.addEventListener('seeked', this.audible)
    this.audio.addEventListener('waiting', this.buffering)
    this.audio.addEventListener('seeking', this.buffering)
    this.audio.addEventListener('pause', this.paused)
    this.audio.addEventListener('ended', this.ended)
    this.audio.addEventListener('error', this.failed)
  }
  get track() {
    return this.selection?.track ?? null
  }
  get queueEntryId() {
    return this.selection?.entryId ?? null
  }
  get speed() {
    return Math.round(this.audio.defaultPlaybackRate * 100)
  }
  get canNext() {
    return !!(this.reservation || this.adjacent(1))
  }
  get canPrevious() {
    return !!this.adjacent(-1)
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
  private audible = () => {
    if (
      !this.audio.paused &&
      this.audio.readyState >= 2 &&
      (!this.output || this.output.state === 'running')
    )
      this.fade.resume()
    this.notify()
  }
  private buffering = () => {
    this.fade.pause()
  }
  private paused = () => {
    this.fade.pause()
    this.notify()
  }
  private failed = () => {
    if (!this.track || !this.audio.error) return
    this.stop()
    this.error =
      '音源を再生できません。保存し直すか、別の音源を選択してください。'
    this.notify()
  }
  // Create/resume during the original button gesture, before reading IndexedDB.
  // Web Audio also supplies volume/fade on iOS, where audio.volume is ignored.
  prepareOutput() {
    // Web Audio defaults to ambient audio. Declare music playback where the
    // platform supports it, including when continuing with the screen locked.
    try {
      const session = (
        navigator as Navigator & { audioSession?: { type: string } }
      ).audioSession
      if (session && session.type !== 'playback') session.type = 'playback'
    } catch {
      // This optional API must not prevent playback on other browsers.
    }
    if (!this.output && typeof AudioContext !== 'undefined') {
      this.output = new AudioContext()
      this.gain = this.output.createGain()
      this.output.createMediaElementSource(this.audio).connect(this.gain)
      this.gain.connect(this.output.destination)
      this.output.addEventListener('statechange', () => {
        if (this.output?.state === 'running') this.audible()
        else this.buffering()
      })
      this.applyVolume()
    }
    return this.output &&
      this.output.state !== 'running' &&
      this.output.state !== 'closed'
      ? this.output.resume()
      : Promise.resolve()
  }
  private applyVolume() {
    const value = Math.max(0, Math.min(1, this.volume * this.fade.gain))
    if (this.gain) {
      this.audio.volume = 1
      this.gain.gain.value = value
    } else this.audio.volume = value
    this.audio.muted = this.muted
  }
  private adjacent(direction: -1 | 1, automatic = false): Selection | null {
    const current = this.selection
    if (!current || (automatic && this.settings.mode === 'single')) return null
    if (current.reserved?.kind === 'final' && direction === 1) return null
    if (automatic && this.settings.mode === 'repeat-track') return current
    const anchor = current.reserved?.resume ?? current
    if (current.reserved && direction === -1) return anchor
    const { items } = anchor.context
    const index = items.findIndex((item) =>
      anchor.entryId
        ? item.entryId === anchor.entryId
        : item.track.key === anchor.track.key,
    )
    if (index < 0) return null
    let next = index + direction
    if (automatic && this.settings.mode === 'repeat-album')
      next = (next + items.length) % items.length
    const item = items[next]
    return item ? { ...item, context: anchor.context } : null
  }
  async select(
    track: SavedTrack,
    context: LocalPlaybackContext = {
      id: 'single',
      items: [{ track, entryId: null }],
    },
    entryId: string | null = null,
    autoplay = false,
  ) {
    this.reservation = null
    await this.load(
      { track, context, entryId },
      autoplay,
      this.settings.startDelayEnabled ? this.settings.startDelay : 0,
    )
  }
  private async load(selection: Selection, autoplay: boolean, delay: number) {
    // Stop invalidates pending blob reads, countdowns and old play promises.
    this.stop()
    const revision = this.revision
    this.error = null
    const [blob] = await Promise.all([
      this.readMedia(selection.track.hash),
      autoplay ? this.prepareOutput() : Promise.resolve(),
    ])
    if (revision !== this.revision) return
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = URL.createObjectURL(blob)
    this.selection = selection
    this.audio.src = this.url
    this.audio.playbackRate = this.audio.defaultPlaybackRate
    this.audio.preservesPitch = true
    this.audio.load()
    this.notify()
    if ('mediaSession' in navigator)
      navigator.mediaSession.metadata = new MediaMetadata({
        title: selection.track.title,
        album: selection.track.album,
      })
    if (autoplay) await this.begin(delay)
  }
  private async begin(delay: number) {
    if (!this.track) return
    const revision = ++this.revision
    this.countdown.cancel()
    if (this.audio.ended) {
      this.audio.currentTime = 0
      this.restart = true
    }
    const play = async () => {
      if (revision !== this.revision) return
      if (this.restart) {
        this.fade.cancel()
        if (this.settings.fadeOutEnabled)
          this.fade.arm(this.settings.fadeOutAfter)
      }
      try {
        await this.prepareOutput()
        if (revision !== this.revision) return
        await this.audio.play()
        if (revision === this.revision) this.restart = false
      } catch (error) {
        if (revision !== this.revision) return
        this.stop()
        this.error =
          error instanceof Error
            ? error.message
            : '再生ボタンを押して再生してください。'
        this.notify()
        throw error
      }
    }
    if (delay > 0)
      this.countdown.start(delay, () => {
        void play().catch(() => {})
      })
    else await play()
  }
  private ended = () => {
    if (!this.audio.ended) return
    if (this.fade.pause()) {
      this.stop()
      this.reservation = null
      this.notify()
      return
    }
    const current = this.selection
    if (!current) return
    const reserved = this.reservation
    this.reservation = null
    const next: Selection | null = reserved
      ? {
          track: reserved.track,
          entryId: null,
          context: {
            id: 'reserved',
            items: [{ track: reserved.track, entryId: null }],
          },
          reserved: {
            kind: reserved.kind,
            resume: current.reserved?.resume ?? current,
          },
        }
      : this.adjacent(1, true)
    this.stop()
    if (next)
      void this.load(
        next,
        true,
        this.settings.trackGapEnabled ? this.settings.trackGap : 0,
      ).catch((error) => {
        this.error =
          error instanceof Error ? error.message : '次の曲を再生できません。'
        this.notify()
      })
  }
  stop() {
    ++this.revision
    this.countdown.cancel()
    this.audio.pause()
    this.fade.cancel()
    this.restart = true
    if (this.audio.src) this.audio.currentTime = 0
    this.notify()
  }
  clear() {
    this.stop()
    this.selection = null
    this.reservation = null
    this.audio.removeAttribute('src')
    this.audio.load()
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = null
    this.notify()
  }
  updateContext(context: LocalPlaybackContext) {
    const current = this.selection
    const anchor = current?.reserved?.resume ?? current
    if (anchor?.context.id !== context.id) return
    if (
      anchor.entryId &&
      !context.items.some((item) => item.entryId === anchor.entryId)
    ) {
      this.clear()
      return
    }
    anchor.context = context
    this.notify()
  }
  reconcile(tracks: readonly SavedTrack[]) {
    const available = new Map(tracks.map((track) => [track.key, track]))
    if (this.track && !available.has(this.track.key)) this.clear()
    if (this.reservation && !available.has(this.reservation.track.key)) {
      this.reservation = null
      this.error = '予約した曲が端末から削除されたため、予約を解除しました。'
    }
    const refresh = (selection: Selection) => {
      selection.context = {
        ...selection.context,
        items: selection.context.items.flatMap((item) => {
          const track = available.get(item.track.key)
          return track ? [{ ...item, track }] : []
        }),
      }
      if (selection.reserved) refresh(selection.reserved.resume)
    }
    if (this.selection) refresh(this.selection)
    this.notify()
  }
  async command(command: RemoteCommand) {
    if (command.type === 'settings' || command.type === 'mode') {
      this.settings = remoteSettingsSchema.parse(
        command.type === 'settings'
          ? command.value
          : { ...this.settings, mode: command.value },
      )
      if (!this.settings.fadeOutEnabled) this.fade.cancel()
    } else if (command.type === 'speed' || command.type === 'adjustSpeed') {
      const speed = normalizeSpeed(
        command.type === 'speed'
          ? command.value
          : this.speed + command.direction * 5,
      )
      this.audio.defaultPlaybackRate = speed / 100
      this.audio.playbackRate = speed / 100
    } else if (command.type === 'volume' || command.type === 'muted') {
      if (command.type === 'volume') {
        this.volume = Math.max(0, Math.min(1, command.value))
        this.muted = false
      } else this.muted = command.value
      this.applyVolume()
    } else if (command.type === 'cancelReservation') this.reservation = null
    else {
      if (!this.track) throw new Error('保存済みの曲を選択してください。')
      if (command.type === 'toggle') {
        if (this.countdown.pending) {
          ++this.revision
          this.countdown.cancel()
        } else if (this.audio.paused) {
          await this.prepareOutput()
          await this.begin(
            this.restart && this.settings.startDelayEnabled
              ? this.settings.startDelay
              : 0,
          )
        } else {
          ++this.revision
          this.audio.pause()
        }
      } else if (command.type === 'startNow') {
        if (this.countdown.pending) {
          await this.prepareOutput()
          await this.begin(0)
        }
      } else if (command.type === 'stop') this.stop()
      else if (command.type === 'seek' || command.type === 'seekBy') {
        if (this.countdown.pending) return
        const seconds =
          command.type === 'seek'
            ? command.seconds
            : this.audio.currentTime + command.direction * SEEK_STEP_SECONDS
        this.audio.currentTime = Math.max(
          0,
          Math.min(this.audio.duration || 0, seconds),
        )
      } else if (command.type === 'step') {
        const autoplay = !this.audio.paused || this.countdown.pending
        const pending = command.direction === 1 ? this.reservation : null
        const next: Selection | null = pending
          ? {
              track: pending.track,
              entryId: null,
              context: {
                id: 'reserved',
                items: [{ track: pending.track, entryId: null }],
              },
              reserved: {
                kind: pending.kind,
                resume: this.selection!.reserved?.resume ?? this.selection!,
              },
            }
          : this.adjacent(command.direction)
        if (next) {
          this.reservation = null
          await this.load(
            next,
            autoplay,
            this.settings.startDelayEnabled ? this.settings.startDelay : 0,
          )
        }
      } else throw new Error('この操作は端末で再生では利用できません。')
    }
    this.notify()
  }
  reserve(track: SavedTrack, kind: 'next' | 'final') {
    if (!this.track) throw new Error('曲を選択してから予約してください。')
    this.reservation = { track, kind }
    this.notify()
  }
  dispose() {
    this.clear()
    for (const event of [
      'timeupdate',
      'durationchange',
      'play',
      'ratechange',
      'volumechange',
    ])
      this.audio.removeEventListener(event, this.notify)
    this.audio.removeEventListener('playing', this.audible)
    this.audio.removeEventListener('seeked', this.audible)
    this.audio.removeEventListener('waiting', this.buffering)
    this.audio.removeEventListener('seeking', this.buffering)
    this.audio.removeEventListener('pause', this.paused)
    this.audio.removeEventListener('ended', this.ended)
    this.audio.removeEventListener('error', this.failed)
    void this.output?.close().catch(() => {})
    this.listeners.clear()
  }
}
