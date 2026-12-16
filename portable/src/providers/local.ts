import {
  normalizeSpeed,
  SEEK_STEP_SECONDS,
  SPEED_STEP,
} from '../../../shared/playback'
import {
  remoteSettingsSchema,
  type RemoteCommand,
  type RemoteSettings,
} from '../../../shared/remote'
import { PlaybackCountdown } from '../../../src/features/player/countdown'
import { PlaybackCompletion } from '../../../src/features/player/completion'
import {
  TimedFade,
  type TimedFadeState,
} from '../../../src/features/player/timedFade'
import {
  mediaBlob,
  PREVIEW_SAMPLE_KEY_PREFIX,
  type SavedTrack,
} from '../storage/library'
import { PlaybackSignalProbe, SIGNAL_INTERVAL_MS } from '../diagnostics/signal'
import {
  OutputClockMonitor,
  verifyOutputClock,
  withOutputDeadline,
} from './output-clock'
import { preparePlaybackLeadIn, type PlaybackLeadIn } from './playback-lead-in'

export interface LocalPlaybackItem {
  track: SavedTrack
  entryId: string | null
}
export interface LocalPlaybackContext {
  id: string
  items: LocalPlaybackItem[]
  filtered?: true
}
interface Selection extends LocalPlaybackItem {
  context: LocalPlaybackContext
  reserved?: {
    kind: 'next' | 'final'
    resume: Selection
  }
}
type PreparedLeadIn = PlaybackLeadIn & { hash: string }
interface PreparedSource {
  blob: Blob
  leadIn: PreparedLeadIn | null
}
interface NextSource {
  hash: string
  controller: AbortController
  source: Promise<PreparedSource | null>
}
interface PendingSeek {
  seconds: number
  duration: number
  resume: boolean
  done: Promise<boolean>
  cancel: () => void
}
interface OutputRecovery {
  position: number
  duration: number
  controller: AbortController | null
  fadeCompleted: boolean
}
export const DEFAULT_LOCAL_SETTINGS: RemoteSettings & {
  preservePitch: boolean
} = {
  mode: 'single',
  preservePitch: true,
  selectOnly: false,
  startDelay: 0,
  trackGap: 0,
  startDelayEnabled: false,
  trackGapEnabled: false,
  fadeOutEnabled: false,
  fadeOutAfter: 120,
}

// Identifiers are scoped by the journal's session. No secure-context APIs are
// required just to observe playback (e.g. an isolated WebKit test document).
let diagnosticSequence = 0

export class LocalPlayback {
  private media = new Audio()
  get audio() {
    return this.media
  }
  settings = { ...DEFAULT_LOCAL_SETTINGS }
  volume = 1
  muted = false
  waiting: number | null = null
  fadeState: TimedFadeState | null = null
  reservation: { track: SavedTrack; kind: 'next' | 'final' } | null = null
  error: string | null = null
  private selection: Selection | null = null
  private pendingLoad: {
    selection: Selection
    nextSource: NextSource | null
    controller: AbortController
  } | null = null
  private url: string | null = null
  private leadIn: PreparedLeadIn | null = null
  private protectTrackStart = true
  private nextSource: NextSource | null = null
  private readonly leadInPreparation: {
    selection: Promise<PlaybackLeadIn | null> | null
    next: Promise<PlaybackLeadIn | null> | null
  } = { selection: null, next: null }
  private fadeLeadTimer: ReturnType<typeof setTimeout> | undefined
  private revision = 0
  private startingRevision: number | null = null
  private restart = true
  private readonly completion = new PlaybackCompletion()
  private listeners = new Set<() => void>()
  private output: AudioContext | null = null
  private gain: GainNode | null = null
  private source: MediaElementAudioSourceNode | null = null
  private audioId = `audio-${++diagnosticSequence}`
  private outputId: string | null = null
  private readonly outputClock = new OutputClockMonitor()
  private recovery: OutputRecovery | null = null
  private automaticRecoveryUsed = false
  private recoveryEnabled = true
  private signalProbe: PlaybackSignalProbe | null = null
  private signalTimer: ReturnType<typeof setTimeout> | null = null
  private observedAudioSession: (EventTarget & { state?: string }) | null = null
  private disposed = false
  private pendingSeek: PendingSeek | null = null
  // WebKit's media-element Web Audio bridge can keep playing old buffered
  // samples after currentTime changes. Reload the local Blob before seeking.
  private readonly reloadOnSeek =
    /AppleWebKit/.test(navigator.userAgent) &&
    !/Chrome\/|Chromium\/|Edg\/|OPR\/|Android/.test(navigator.userAgent)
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
      if (this.recovery) this.recovery.fadeCompleted = true
      else this.finishPlayback()
    },
    undefined,
    () => {
      this.diagnostic('fade-silenced')
      this.audio.pause()
    },
  )
  private sourceRevision = 0
  private lastSample = -Infinity
  private lastVolumeSample = -Infinity
  private readonly diagnosticEvents = [
    'loadstart',
    'loadedmetadata',
    'canplay',
    'play',
    'playing',
    'pause',
    'ended',
    'waiting',
    'stalled',
    'suspend',
    'seeking',
    'seeked',
    'emptied',
    'abort',
    'error',
    'ratechange',
    'volumechange',
    'timeupdate',
  ]
  constructor(
    private readonly readMedia = mediaBlob,
    private readonly diagnosticSink?: (
      event: string,
      state: unknown,
      detail?: unknown,
    ) => unknown,
  ) {
    this.bindAudio(this.audio, true)
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', this.signalVisibility)
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', this.signalVisibility)
      window.addEventListener('pagehide', this.signalPageHidden)
    }
    try {
      const session = (
        navigator as Navigator & {
          audioSession?: EventTarget & { state?: string }
        }
      ).audioSession
      if (session?.addEventListener) {
        this.observedAudioSession = session
        session.addEventListener('statechange', this.audioSessionChanged)
      }
    } catch {
      /* Optional diagnostic observer. */
    }
  }
  private bindAudio(audio: HTMLAudioElement, bind: boolean) {
    if (bind) {
      audio.preload = 'auto'
      audio.preservesPitch = this.settings.preservePitch
    }
    const events: [string, EventListener][] = [
      ['timeupdate', this.notify],
      ['durationchange', this.notify],
      ['play', this.notify],
      ['ratechange', this.notify],
      ['volumechange', this.notify],
      ['playing', this.audible],
      ['seeked', this.audible],
      ['waiting', this.buffering],
      ['seeking', this.buffering],
      ['pause', this.paused],
      ['ended', this.ended],
      ['error', this.failed],
    ]
    if (this.diagnosticSink)
      for (const event of this.diagnosticEvents)
        events.push([event, this.mediaDiagnostic])
    for (const [event, handler] of events) {
      if (bind) audio.addEventListener(event, handler)
      else audio.removeEventListener(event, handler)
    }
  }
  // Snapshots use cached signal measurements; never resume, reload or reconnect.
  // A moving media clock or measured signal does not prove physical audibility.
  diagnosticSnapshot() {
    try {
      return this.captureDiagnosticSnapshot()
    } catch (error) {
      return {
        revision: this.revision,
        snapshotError: error instanceof Error ? error.name : 'unknown',
      }
    }
  }
  private captureDiagnosticSnapshot() {
    const audio = this.audio
    const ranges = (value: TimeRanges) =>
      Array.from({ length: Math.min(value?.length ?? 0, 4) }, (_, i) => [
        value.start(i),
        value.end(i),
      ])
    let timestamp: AudioTimestamp | null = null
    try {
      timestamp = this.output?.getOutputTimestamp?.() ?? null
    } catch {
      /* Optional. */
    }
    const session = (
      navigator as Navigator & {
        audioSession?: { type?: string; state?: string }
      }
    ).audioSession
    return {
      revision: this.revision,
      sourceRevision: this.sourceRevision,
      audioId: this.audioId,
      outputRecovery: this.recoveryStatus(),
      track: this.track
        ? {
            hash: this.track.hash,
            bytes: this.track.bytes,
            mime: this.track.mime,
          }
        : null,
      context: this.selection
        ? {
            queued: !!this.selection.entryId,
            count: this.selection.context.items.length,
            reserved: this.selection.reserved?.kind ?? null,
          }
        : null,
      audio: {
        paused: audio.paused,
        ended: audio.ended,
        seeking: audio.seeking,
        readyState: audio.readyState,
        networkState: audio.networkState,
        currentTime: audio.currentTime,
        duration: audio.duration,
        leadInSeconds: this.leadIn?.seconds ?? 0,
        leadInEnabled: this.leadInEnabled,
        hasSource: !!audio.src,
        currentSourceMatches: audio.currentSrc === audio.src,
        buffered: ranges(audio.buffered),
        seekable: ranges(audio.seekable),
        volume: audio.volume,
        muted: audio.muted,
        playbackRate: audio.playbackRate,
        defaultPlaybackRate: audio.defaultPlaybackRate,
        preservesPitch: audio.preservesPitch,
        error: audio.error ? { code: audio.error.code } : null,
      },
      output: this.output
        ? {
            id: this.outputId,
            state: this.output.state,
            currentTime: this.output.currentTime,
            sampleRate: this.output.sampleRate,
            baseLatency: this.output.baseLatency,
            outputLatency: this.output.outputLatency,
            timestamp,
            gain: this.gain?.gain.value ?? null,
            graph: {
              source: `${this.outputId}:source`,
              gain: `${this.outputId}:gain`,
              destination: `${this.outputId}:destination`,
              // Application-issued connections, not WebKit/OS introspection.
              connectedByApp: !!this.source && !!this.gain && !this.disposed,
            },
          }
        : null,
      signal:
        this.signalProbe?.snapshot(performance.now(), this.sourceRevision) ??
        null,
      volume: this.volume,
      muted: this.muted,
      fadeGain: this.fade.gain,
      fadeSettling: this.fade.settling,
      settings: { ...this.settings },
      waiting: this.waiting,
      restart: this.restart,
      pendingSeek: this.pendingSeek
        ? { seconds: this.pendingSeek.seconds, resume: this.pendingSeek.resume }
        : null,
      audioSession: session
        ? { type: session.type, state: session.state }
        : null,
      visibility:
        typeof document === 'undefined' ? null : document.visibilityState,
      online: navigator.onLine,
    }
  }
  private diagnostic(event: string, detail?: unknown) {
    if (!this.diagnosticSink) return
    try {
      this.diagnosticSink(event, this.diagnosticSnapshot(), detail)
    } catch {
      /* Never interrupt playback. */
    }
  }
  private mediaDiagnostic = (event: Event) => {
    const now = performance.now()
    if (event.type === 'timeupdate') {
      if (now - this.lastSample < 15000 || this.audio.paused) return
      this.lastSample = now
    }
    if (event.type === 'volumechange') {
      if (now - this.lastVolumeSample < 1000) return
      this.lastVolumeSample = now
    }
    this.diagnostic(`media:${event.type}`)
  }
  private get audioInterrupted() {
    const session = this.observedAudioSession?.state
    return (
      session === 'interrupted' ||
      (String(this.output?.state) === 'interrupted' && session !== 'active')
    )
  }
  private canMonitorOutput() {
    return (
      !this.disposed &&
      !this.loadingTrack &&
      !this.recovery &&
      !!this.track &&
      !!this.output &&
      !this.audioInterrupted &&
      !this.audio.paused &&
      !this.audio.ended &&
      !this.audio.seeking &&
      this.audio.readyState >= 2 &&
      !this.pendingSeek &&
      this.waiting === null &&
      !this.fade.settling &&
      (typeof document === 'undefined' ||
        document.visibilityState === 'visible')
    )
  }
  private stopSignalSampling() {
    if (this.signalTimer) clearTimeout(this.signalTimer)
    this.signalTimer = null
    this.signalProbe?.reset()
    this.outputClock.reset()
  }
  private syncSignalSampling = () => {
    if (!this.canMonitorOutput()) {
      this.stopSignalSampling()
      return
    }
    if (this.signalTimer) return
    this.signalTimer = setTimeout(() => {
      this.signalTimer = null
      this.sampleSignal('interval')
      if (
        this.recoveryEnabled &&
        !this.muted &&
        this.volume > 0 &&
        this.canMonitorOutput()
      ) {
        const stall = this.outputClock.observe({
          at: performance.now(),
          mediaTime: this.audio.currentTime,
          contextTime: this.output!.currentTime,
          outputUnavailable: this.output!.state !== 'running',
        })
        if (stall) {
          this.diagnostic('output-stall-detected', {
            ...stall,
            outputState: this.output!.state,
          })
          void this.recover('automatic')
          return
        }
      } else this.outputClock.reset()
      this.syncSignalSampling()
    }, SIGNAL_INTERVAL_MS)
  }
  private sampleSignal(reason: 'interval' | 'user-report') {
    if (
      !this.canMonitorOutput() ||
      this.output?.state !== 'running' ||
      !this.signalProbe?.available
    )
      return
    const reading = this.signalProbe!.sample({
      at: performance.now(),
      sourceRevision: this.sourceRevision,
      mediaTime: this.audio.currentTime,
      contextTime: this.output!.currentTime,
      volume: this.volume,
      muted: this.muted,
      fadeGain: this.fade.gain,
      gain: this.gain!.gain.value,
    })
    this.diagnostic(reading ? 'output-signal' : 'output-signal-unavailable', {
      reason,
    })
  }
  incidentSnapshot() {
    // A report after pausing retains the last playing observation.
    this.sampleSignal('user-report')
    return this.diagnosticSnapshot()
  }
  private signalVisibility = () => {
    if (document.visibilityState === 'hidden') this.signalPageHidden()
    else {
      this.syncSignalSampling()
      this.prepareNextSource()
    }
  }
  private signalPageHidden = () => {
    this.stopSignalSampling()
    this.pauseRecovery('page-hidden')
    this.cancelNextSource()
  }
  private audioSessionChanged = () => {
    this.diagnostic('audio-session-state')
    this.stopSignalSampling()
    if (this.audioInterrupted) {
      this.pauseRecovery('audio-interrupted')
      this.buffering()
    } else this.audible()
  }
  get track() {
    return (this.pendingLoad?.selection ?? this.selection)?.track ?? null
  }
  get queueEntryId() {
    return (this.pendingLoad?.selection ?? this.selection)?.entryId ?? null
  }
  get filteredAlbumTrackKeys() {
    const current = this.pendingLoad?.selection ?? this.selection
    const context = (current?.reserved?.resume ?? current)?.context
    if (context?.filtered) return context.items.map(({ track }) => track.key)
  }
  get loadingTrack() {
    return this.pendingLoad !== null
  }
  get speed() {
    return Math.round(this.audio.defaultPlaybackRate * 100)
  }
  private get mediaPosition() {
    const position = this.audio.currentTime
    return Number.isFinite(position)
      ? Math.max(0, position - (this.leadIn?.seconds ?? 0))
      : 0
  }
  private sourceTime(seconds: number) {
    return seconds > 0 ? seconds + (this.leadIn?.seconds ?? 0) : 0
  }
  get position() {
    if (this.loadingTrack) return 0
    return (
      this.recovery?.position ?? this.pendingSeek?.seconds ?? this.mediaPosition
    )
  }
  get duration() {
    if (this.loadingTrack) return 0
    return (
      this.recovery?.duration ??
      this.pendingSeek?.duration ??
      (Number.isFinite(this.audio.duration)
        ? Math.max(0, this.audio.duration - (this.leadIn?.seconds ?? 0))
        : 0)
    )
  }
  get playing() {
    if (this.loadingTrack) return false
    if (this.recovery) return !!this.recovery.controller
    if (this.startingRevision === this.revision) return true
    return this.pendingSeek?.resume ?? !this.audio.paused
  }
  private resetMediaPosition(
    seconds: number,
    resume = false,
    duration = this.duration,
  ) {
    this.pendingSeek?.cancel()
    const sourceTime = this.sourceTime(seconds)
    if (!this.reloadOnSeek || !this.output || !this.audio.src) {
      if (this.audio.src) this.audio.currentTime = sourceTime
      return Promise.resolve(true)
    }
    let settle!: (value: boolean) => void
    const done = new Promise<boolean>((resolve) => {
      settle = resolve
    })
    const listeners = new AbortController()
    const task: PendingSeek = {
      seconds,
      duration,
      resume,
      done,
      cancel: () => finish(false, 'cancelled'),
    }
    let finished = false
    const finish = (
      success: boolean,
      reason:
        | 'completed'
        | 'cancelled'
        | 'timeout'
        | 'media-error'
        | 'position-error' = 'completed',
    ) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      listeners.abort()
      if (this.pendingSeek === task) this.pendingSeek = null
      this.diagnostic('seek-settled', { success, seconds, reason })
      settle(success)
      this.notify()
    }
    const timeout = setTimeout(() => {
      this.error =
        '再生位置の変更が完了しませんでした。もう一度操作してください。'
      finish(false, 'timeout')
    }, 12000)
    const seeked = () => {
      if (
        !this.audio.seeking &&
        Math.abs(this.audio.currentTime - sourceTime) < 0.1
      )
        finish(true)
    }
    const ready = () => {
      if (finished || this.audio.readyState < 1) return
      try {
        this.audio.playbackRate = this.audio.defaultPlaybackRate
        // Reloading already resets the media clock. Seeking to zero again can
        // enqueue another decoder operation before play on WebKit.
        if (sourceTime !== 0 || this.audio.currentTime !== 0)
          this.audio.currentTime = sourceTime
        if (!this.audio.seeking) seeked()
      } catch {
        this.error =
          '再生位置を変更できませんでした。もう一度操作してください。'
        finish(false, 'position-error')
      }
    }
    this.pendingSeek = task
    this.audio.addEventListener('loadedmetadata', ready, {
      signal: listeners.signal,
    })
    this.audio.addEventListener('seeked', seeked, { signal: listeners.signal })
    this.audio.addEventListener('error', () => finish(false, 'media-error'), {
      signal: listeners.signal,
    })
    try {
      this.audio.pause()
      this.audio.load()
      ready()
    } catch {
      this.error = '再生位置を変更できませんでした。もう一度操作してください。'
      finish(false, 'position-error')
    }
    return done
  }
  get canNext() {
    return !this.loadingTrack && !!(this.reservation || this.adjacent(1))
  }
  get nextPlayback() {
    if (this.loadingTrack) return null
    const next = this.nextSelection()
    return next
      ? { track: next.track, final: next.reserved?.kind === 'final' }
      : null
  }
  get canPrevious() {
    return !this.loadingTrack && !!this.adjacent(-1)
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
    clearTimeout(this.fadeLeadTimer)
    if (
      !this.recovery &&
      !this.audioInterrupted &&
      !this.audio.paused &&
      !this.audio.seeking &&
      this.audio.readyState >= 2 &&
      (!this.output || this.output.state === 'running')
    ) {
      const remaining = (this.leadIn?.seconds ?? 0) - this.audio.currentTime
      if (remaining > 0)
        this.fadeLeadTimer = setTimeout(
          this.audible,
          Math.max(10, (remaining * 1000) / this.audio.playbackRate),
        )
      else {
        this.fade.resume()
        this.prepareNextSource()
      }
    }
    this.syncSignalSampling()
    this.notify()
  }
  private buffering = () => {
    clearTimeout(this.fadeLeadTimer)
    this.fade.pause()
    this.stopSignalSampling()
  }
  private paused = () => {
    this.buffering()
    this.notify()
  }
  private failed = () => {
    if (this.recovery || this.loadingTrack || !this.track || !this.audio.error)
      return
    this.stop(false)
    this.error =
      '音源を再生できません。保存し直すか、別の音源を選択してください。'
    this.notify()
  }
  // Create/resume during the original button gesture, before reading IndexedDB.
  // Web Audio also supplies volume/fade on iOS, where audio.volume is ignored.
  prepareOutput() {
    this.diagnostic('output-prepare')
    // Web Audio defaults to ambient audio. Declare music playback where the
    // platform supports it, including when continuing with the screen locked.
    try {
      const session = (
        navigator as Navigator & { audioSession?: { type: string } }
      ).audioSession
      if (session && session.type !== 'playback') session.type = 'playback'
    } catch {
      this.diagnostic('audio-session-unavailable')
      // This optional API must not prevent playback on other browsers.
    }
    if (!this.output && typeof AudioContext !== 'undefined') {
      this.output = new AudioContext()
      this.outputId = `context-${++diagnosticSequence}`
      this.gain = this.output.createGain()
      this.source = this.output.createMediaElementSource(this.audio)
      this.source.connect(this.gain)
      this.gain.connect(this.output.destination)
      this.output.addEventListener('statechange', this.outputStateChanged)
      this.applyVolume()
      this.diagnostic('output-created')
      this.diagnostic('output-graph-connected', {
        audioId: this.audioId,
        outputId: this.outputId,
        edges: ['source -> gain', 'gain -> destination'],
      })
      if (this.diagnosticSink) {
        this.signalProbe = new PlaybackSignalProbe(
          this.output,
          this.source,
          this.gain,
        )
        this.diagnostic('output-probes-created', {
          connected: this.signalProbe.available,
          edges: ['source -> input-probe', 'gain -> output-probe'],
          routesToDestination: false,
        })
      }
    }
    const resume =
      this.output &&
      this.output.state !== 'running' &&
      this.output.state !== 'closed'
        ? this.output.resume()
        : Promise.resolve()
    // Observe the original promise without inserting extra waits or recovery.
    if (this.diagnosticSink)
      void resume.then(
        () => this.diagnostic('output-prepared'),
        (error: unknown) =>
          this.diagnostic('output-prepare-failed', {
            name: error instanceof Error ? error.name : 'unknown',
          }),
      )
    return resume
  }
  private outputStateChanged = () => {
    this.diagnostic('output-state')
    if (String(this.output?.state) === 'interrupted')
      this.pauseRecovery('audio-interrupted')
    if (this.output?.state === 'running') this.audible()
    else {
      this.buffering()
      this.syncSignalSampling()
    }
  }
  recoveryStatus = () =>
    this.recovery ? (this.recovery.controller ? 'repairing' : 'manual') : null

  recoverOutput = () => {
    if (this.recoveryStatus() === 'manual' || (!this.recovery && this.playing))
      void this.recover('manual')
  }

  setRecoveryEnabled(enabled: boolean) {
    this.recoveryEnabled = enabled
    if (!enabled) {
      this.pauseRecovery('playback-target-changed')
      this.outputClock.reset()
    }
    this.syncSignalSampling()
  }

  private pauseRecovery(reason: string) {
    if (!this.recovery?.controller) return
    this.recovery.controller.abort()
    this.recovery.controller = null
    this.audio.pause()
    this.diagnostic('output-recovery-cancelled', { reason })
    this.notify()
  }

  private async recover(trigger: 'automatic' | 'manual' | 'resume') {
    if (
      !this.recoveryEnabled ||
      this.observedAudioSession?.state === 'interrupted' ||
      this.loadingTrack ||
      !this.track ||
      !this.url ||
      this.pendingSeek ||
      this.waiting !== null ||
      this.fade.settling ||
      this.recovery?.controller ||
      this.disposed
    )
      return
    const recovery = this.recovery ?? {
      position: this.position,
      duration: this.duration,
      controller: null,
      fadeCompleted: false,
    }
    this.recovery = recovery
    ++this.revision
    this.completion.cancel()
    this.stopSignalSampling()
    this.fade.pause()
    this.applyVolume()
    this.audio.pause()
    if (trigger === 'automatic' && this.automaticRecoveryUsed) {
      this.diagnostic('output-recovery-failed', {
        trigger,
        reason: 'automatic-limit',
      })
      this.notify()
      return
    }

    if (trigger === 'automatic') this.automaticRecoveryUsed = true
    const controller = new AbortController()
    const { signal } = controller
    recovery.controller = controller
    this.diagnostic('output-recovery-start', {
      trigger,
      position: recovery.position,
    })
    this.notify()
    let method: 'resume' | 'rebuild' =
      trigger === 'manual' ? 'rebuild' : 'resume'
    try {
      if (trigger === 'resume') {
        await this.playDuringRecovery(signal, recovery.position)
      } else if (trigger === 'automatic') {
        try {
          await this.restartOutput(signal)
        } catch (error) {
          signal.throwIfAborted()
          this.diagnostic('output-recovery-attempt-failed', {
            method,
            reason: recoveryError(error),
          })
          method = 'rebuild'
        }
      }
      if (method === 'rebuild') {
        signal.throwIfAborted()
        this.replaceAudio(recovery.position)
        await this.playDuringRecovery(signal)
      }
      signal.throwIfAborted()
      if (
        this.audio.seeking ||
        this.audio.error ||
        this.audio.readyState < 2 ||
        (this.audio.paused && !this.audio.ended) ||
        this.mediaPosition < recovery.position - 0.15
      )
        throw new DOMException(
          'Could not restore playback position',
          'PositionError',
        )

      this.recovery = null
      this.error = null
      this.completion.arm()
      this.applyVolume()
      this.diagnostic('output-recovery-succeeded', {
        trigger,
        method,
        position: this.mediaPosition,
      })
      if (this.audio.ended || recovery.fadeCompleted) this.finishPlayback()
      else this.audible()
    } catch (error) {
      if (signal.aborted) return
      controller.abort()
      recovery.controller = null
      this.audio.pause()
      this.diagnostic('output-recovery-failed', {
        trigger,
        method,
        reason: recoveryError(error),
      })
      this.notify()
    }
  }

  private async restartOutput(signal: AbortSignal) {
    const output = this.output!
    if (output.state === 'running')
      await withOutputDeadline(output.suspend(), 1400, signal)
    signal.throwIfAborted()
    await withOutputDeadline(output.resume(), 1400, signal)
    signal.throwIfAborted()
    await withOutputDeadline(this.audio.play(), 3000, signal)
    await verifyOutputClock(output, signal)
  }

  private async playDuringRecovery(signal: AbortSignal, position?: number) {
    // Both calls start in the same tap so WebKit retains user activation.
    await withOutputDeadline(
      Promise.all([this.prepareOutput(), this.audio.play()]),
      4500,
      signal,
    )
    signal.throwIfAborted()
    if (position !== undefined && this.mediaPosition > position + 0.25)
      throw new DOMException('Output started after the media', 'PositionError')
    if (!this.output)
      throw new DOMException('AudioContext unavailable', 'NotSupportedError')
    await verifyOutputClock(this.output, signal)
  }

  private replaceAudio(position: number) {
    const previous = this.audio
    const speed = previous.defaultPlaybackRate
    const audio = new Audio()
    audio.hidden = previous.hidden
    this.bindAudio(previous, false)
    previous.pause()
    previous.removeAttribute('src')
    previous.load()
    this.releaseOutput('replace-audio')
    previous.replaceWith?.(audio)
    this.media = audio
    this.audioId = `audio-${++diagnosticSequence}`
    ++this.sourceRevision
    this.bindAudio(audio, true)
    audio.defaultPlaybackRate = speed
    audio.playbackRate = speed
    this.applyVolume()
    if (this.url) {
      audio.src = this.url
      audio.load()
      // Before metadata, setting currentTime sets the default start position.
      audio.currentTime = this.sourceTime(position)
    }
  }

  private releaseOutput(reason: 'dispose' | 'replace-audio') {
    const output = this.output
    if (!output) return
    output.removeEventListener('statechange', this.outputStateChanged)
    this.signalProbe?.dispose()
    this.signalProbe = null
    this.source?.disconnect?.()
    this.gain?.disconnect?.()
    this.source = null
    this.gain = null
    this.diagnostic('output-graph-disconnected', { reason })
    this.output = null
    this.outputId = null
    void output.close().catch(() => {})
  }
  private applyVolume() {
    const value = this.recovery
      ? 0
      : Math.max(0, Math.min(1, this.volume * this.fade.gain))
    if (this.gain) {
      this.audio.volume = 1
      // Apply mute on the output path even if the media element's mute is ignored.
      this.gain.gain.value = this.muted ? 0 : value
    } else this.audio.volume = value
    this.audio.muted = this.muted || (!!this.recovery && !this.gain)
  }
  private adjacent(direction: -1 | 1, automatic = false): Selection | null {
    const current = this.selection
    if (!current || (automatic && this.settings.mode === 'single')) return null
    if (current.reserved?.kind === 'final' && direction === 1) return null
    if (automatic && this.settings.mode === 'repeat-track') return current
    const anchor = current.reserved?.resume ?? current
    const { items } = anchor.context
    const index = items.findIndex((item) =>
      anchor.entryId
        ? item.entryId === anchor.entryId
        : item.track.key === anchor.track.key,
    )
    if (index < 0) return null
    if (current.reserved && direction === -1) return anchor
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
    this.diagnostic('select-request', { hash: track.hash, autoplay })
    this.reservation = null
    await this.load(
      { track, context, entryId },
      autoplay,
      this.settings.startDelayEnabled ? this.settings.startDelay : 0,
    )
  }
  async restoreSelection(
    track: SavedTrack,
    context?: LocalPlaybackContext,
    entryId: string | null = null,
  ) {
    // A selection or stop requested during startup takes priority.
    if (this.revision !== 0) return
    await this.select(track, context, entryId, false)
  }
  get leadInEnabled() {
    return this.protectTrackStart
  }
  setLeadInEnabled(enabled: boolean) {
    if (this.protectTrackStart === enabled) return
    this.protectTrackStart = enabled
    if (!enabled) this.cancelNextSource()
    this.notify()
  }
  private async prepareSource(
    blob: Blob,
    track: SavedTrack,
    owner: AbortSignal,
    purpose: 'selection' | 'next',
  ) {
    if (
      !this.leadInEnabled ||
      !this.reloadOnSeek ||
      typeof AudioContext === 'undefined' ||
      owner.aborted
    )
      return null
    if (this.leadIn?.hash === track.hash) return this.leadIn
    const controller = new AbortController()
    const abort = () => controller.abort()
    owner.addEventListener('abort', abort, { once: true })
    const prepare = async () => {
      // A superseded native decode can still be finishing. Give the new track
      // the remaining deadline to prepare its own lead-in.
      while (this.leadInPreparation[purpose]) {
        await this.leadInPreparation[purpose]
        controller.signal.throwIfAborted()
      }
      const operation = preparePlaybackLeadIn(
        blob,
        controller.signal,
        track.metadata?.track.duration ?? track.duration,
      )
      this.leadInPreparation[purpose] = operation
      try {
        return await operation
      } finally {
        this.leadInPreparation[purpose] = null
        if (purpose === 'next' && this.nextSource?.controller.signal !== owner)
          this.prepareNextSource()
      }
    }
    try {
      const result = await withOutputDeadline(
        prepare(),
        2500,
        controller.signal,
      )
      return result ? { ...result, hash: track.hash } : null
    } catch {
      controller.abort()
      return null
    } finally {
      owner.removeEventListener('abort', abort)
    }
  }
  private cancelNextSource() {
    this.nextSource?.controller.abort()
    this.nextSource = null
  }
  private prepareNextSource() {
    if (
      !this.leadInEnabled ||
      !this.reloadOnSeek ||
      typeof AudioContext === 'undefined'
    )
      return
    const track =
      this.settings.mode === 'continuous'
        ? this.nextSelection()?.track
        : undefined
    if (this.nextSource?.hash !== track?.hash) this.cancelNextSource()
    if (
      !track ||
      track.hash === this.selection?.track.hash ||
      this.nextSource ||
      this.leadInPreparation.next ||
      this.disposed ||
      this.loadingTrack ||
      this.recovery ||
      this.audio.paused ||
      this.audio.ended ||
      this.audio.seeking ||
      this.audio.readyState < 2 ||
      (typeof document !== 'undefined' && document.visibilityState === 'hidden')
    )
      return
    const { hash } = track
    const controller = new AbortController()
    const source = Promise.resolve()
      .then(() => (controller.signal.aborted ? null : this.readMedia(hash)))
      .then(async (blob) => {
        if (!blob || controller.signal.aborted) return null
        const leadIn = await this.prepareSource(
          blob,
          track,
          controller.signal,
          'next',
        )
        if (controller.signal.aborted) return null
        this.diagnostic('next-source-ready', { hash, padded: !!leadIn })
        return { blob, leadIn }
      })
      .catch(() => null)
    this.nextSource = { hash, controller, source }
  }
  private async load(selection: Selection, autoplay: boolean, delay: number) {
    // Stop invalidates pending blob reads, countdowns and old play promises.
    const nextSource =
      this.nextSource?.hash === selection.track.hash ? this.nextSource : null
    if (nextSource) this.nextSource = null
    this.stop(false)
    const revision = this.revision
    const controller = new AbortController()
    this.pendingLoad = { selection, nextSource, controller }
    this.error = null
    this.diagnostic('load-request', {
      hash: selection.track.hash,
      autoplay,
      delay,
      revision,
    })
    this.notify()
    const prepareMedia = async () => {
      const prepared = await nextSource?.source
      if (controller.signal.aborted) return null
      const readStarted = performance.now()
      const blob =
        prepared?.blob ?? (await this.readMedia(selection.track.hash))
      const mediaReadMs = prepared
        ? null
        : Math.round(performance.now() - readStarted)
      const preparationStarted = performance.now()
      const leadIn = prepared
        ? prepared.leadIn
        : await this.prepareSource(
            blob,
            selection.track,
            controller.signal,
            'selection',
          )
      return {
        blob,
        leadIn,
        prefetched: !!prepared,
        mediaReadMs,
        leadInMs: prepared
          ? null
          : Math.round(performance.now() - preparationStarted),
      }
    }
    let loaded: Awaited<ReturnType<typeof prepareMedia>>
    try {
      const output = autoplay ? this.prepareOutput() : Promise.resolve()
      const [media] = await Promise.all([prepareMedia(), output])
      loaded = media
    } catch (error) {
      if (revision !== this.revision) return
      controller.abort()
      nextSource?.controller.abort()
      this.pendingLoad = null
      this.diagnostic('load-failed', {
        revision,
        name: error instanceof Error ? error.name : 'unknown',
      })
      this.error =
        error instanceof Error ? error.message : '音源を読み込めません。'
      this.notify()
      throw error
    }
    if (!loaded || revision !== this.revision) {
      this.diagnostic('load-stale', { revision })
      return
    }
    const { blob, leadIn, prefetched, mediaReadMs, leadInMs } = loaded
    if (this.url) URL.revokeObjectURL(this.url)
    this.leadIn = leadIn
    this.url = URL.createObjectURL(leadIn?.blob ?? blob)
    this.selection = selection
    this.pendingLoad = null
    this.audio.src = this.url
    ++this.sourceRevision
    this.audio.playbackRate = this.audio.defaultPlaybackRate
    this.audio.preservesPitch = this.settings.preservePitch
    this.audio.load()
    this.diagnostic('load-ready', {
      revision,
      blobBytes: blob.size,
      blobType: blob.type,
      origin: selection.track.key.startsWith(PREVIEW_SAMPLE_KEY_PREFIX)
        ? 'sample'
        : selection.track.metadata
          ? 'pc'
          : 'device',
      mediaReadMs,
      leadInMs,
      leadInApplied: !!leadIn,
      prefetched,
    })
    this.notify()
    if ('mediaSession' in navigator)
      navigator.mediaSession.metadata = new MediaMetadata({
        title: selection.track.title,
        album: selection.track.album,
      })
    if (autoplay) await this.begin(delay)
  }
  private async begin(delay: number) {
    if (!this.selection || this.loadingTrack) return
    if (this.fade.settling) this.stop()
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
        const seek = this.pendingSeek
        const needsOutput = this.output?.state !== 'running'
        if (seek || needsOutput) {
          this.startingRevision = revision
          if (seek) seek.resume = true
          const output = needsOutput ? this.prepareOutput() : undefined
          this.notify()
          await output
          if (revision !== this.revision) return
          if (seek && !(await seek.done)) return
          if (revision !== this.revision) return
        }
        this.completion.arm()
        this.diagnostic('play-request', { revision })
        const started = this.audio.play()
        this.notify()
        await started
        this.diagnostic('play-resolved', {
          revision,
          stale: revision !== this.revision,
        })
        if (revision === this.revision) this.restart = false
      } catch (error) {
        this.diagnostic('play-rejected', {
          revision,
          stale: revision !== this.revision,
          name: error instanceof Error ? error.name : 'unknown',
        })
        if (revision !== this.revision) return
        this.stop()
        this.error =
          error instanceof Error
            ? error.message
            : '再生ボタンを押して再生してください。'
        this.notify()
        throw error
      } finally {
        if (this.startingRevision === revision) {
          this.startingRevision = null
          if (revision === this.revision) this.notify()
        }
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
    this.finishPlayback()
  }
  private nextSelection(): Selection | null {
    const current = this.selection
    if (!current) return null
    const reserved = this.reservation
    return reserved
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
  }
  private finishPlayback() {
    this.diagnostic('completion-request')
    if (this.recovery || this.fade.settling) return
    if (!this.completion.finish()) return
    if (!this.selection) return
    const next = this.nextSelection()
    this.reservation = null
    if (next)
      void this.load(
        next,
        true,
        this.settings.trackGapEnabled ? this.settings.trackGap : 0,
      ).catch(() => {})
    else this.stop()
  }
  stop(resetSource = true) {
    this.diagnostic('stop-request', { resetSource })
    const duration = this.duration
    this.completion.cancel()
    this.stopSignalSampling()
    clearTimeout(this.fadeLeadTimer)
    this.pendingLoad?.controller.abort()
    this.pendingLoad?.nextSource?.controller.abort()
    this.pendingLoad = null
    this.cancelNextSource()
    ++this.revision
    this.countdown.cancel()
    this.pendingSeek?.cancel()
    this.audio.pause()
    this.fade.cancel()
    this.restart = true
    if (this.recovery) {
      this.pauseRecovery('stop-or-selection')
      this.recovery = null
      if (!this.disposed) this.replaceAudio(0)
    } else if (resetSource) void this.resetMediaPosition(0, false, duration)
    else if (this.audio.src) this.audio.currentTime = 0
    this.notify()
  }
  clear() {
    this.stop(false)
    this.reservation = null
    this.releaseSelection()
    this.notify()
  }
  private releaseSelection() {
    this.selection = null
    this.audio.removeAttribute('src')
    this.audio.load()
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = null
    this.leadIn = null
  }
  discardDeletedSelection(keys: readonly string[]) {
    const current = this.track
    if (current && keys.includes(current.key)) this.clear()
    else if (this.selection && keys.includes(this.selection.track.key))
      this.releaseSelection()
  }
  updateContext(context: LocalPlaybackContext) {
    const pending = this.pendingLoad?.selection
    let updated = false
    for (const current of [pending, this.selection]) {
      const anchor = current?.reserved?.resume ?? current
      if (anchor?.context.id !== context.id) continue
      updated = true
      if (
        !current?.reserved &&
        anchor.entryId &&
        !context.items.some((item) => item.entryId === anchor.entryId)
      ) {
        if (current === pending || !pending) {
          this.clear()
          return
        }
        this.releaseSelection()
      } else anchor.context = context
    }
    if (!updated) return
    this.prepareNextSource()
    this.notify()
  }
  reconcile(tracks: readonly SavedTrack[]) {
    const previousTitle = this.track?.title
    const previousAlbum = this.track?.album
    const available = new Map(tracks.map((track) => [track.key, track]))
    this.discardDeletedSelection(
      [this.track, this.selection?.track].flatMap((track) =>
        track && !available.has(track.key) ? [track.key] : [],
      ),
    )
    if (this.reservation && !available.has(this.reservation.track.key)) {
      this.reservation = null
      this.error = '予約した曲が端末から削除されたため、予約を解除しました。'
    }
    if (this.reservation)
      this.reservation = {
        ...this.reservation,
        track: available.get(this.reservation.track.key)!,
      }
    const refresh = (selection: Selection) => {
      selection.track = available.get(selection.track.key) ?? selection.track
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
    if (this.pendingLoad) refresh(this.pendingLoad.selection)
    if (
      !this.loadingTrack &&
      this.track &&
      (this.track.title !== previousTitle ||
        this.track.album !== previousAlbum) &&
      'mediaSession' in navigator &&
      typeof MediaMetadata !== 'undefined'
    ) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: this.track.title,
          album: this.track.album,
        })
      } catch {
        /* Optional lock-screen metadata must not affect playback. */
      }
    }
    this.prepareNextSource()
    this.notify()
  }
  async command(command: RemoteCommand) {
    this.diagnostic('command', { type: command.type })
    if (command.type === 'settings' || command.type === 'mode') {
      const settings = remoteSettingsSchema.parse(
        command.type === 'settings'
          ? command.value
          : { ...this.settings, mode: command.value },
      )
      const preservePitch =
        settings.preservePitch ?? this.settings.preservePitch
      this.settings = { ...settings, preservePitch }
      this.audio.preservesPitch = preservePitch
      if (!this.settings.fadeOutEnabled) {
        if (this.recovery) this.recovery.fadeCompleted = false
        this.fade.cancel()
      }
    } else if (command.type === 'speed' || command.type === 'adjustSpeed') {
      const speed = normalizeSpeed(
        command.type === 'speed'
          ? command.value
          : this.speed + command.direction * SPEED_STEP,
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
      if (this.loadingTrack && command.type !== 'stop') return
      if (command.type === 'toggle') {
        if (this.recovery) {
          if (this.recovery.controller) this.pauseRecovery('pause')
          else await this.recover('manual')
        } else if (this.countdown.pending) {
          ++this.revision
          this.countdown.cancel()
        } else if (!this.playing) {
          if (
            !this.restart &&
            !this.pendingSeek &&
            !this.fade.settling &&
            this.output &&
            this.output.state !== 'running'
          )
            await this.recover(
              this.output.state === 'closed' ? 'manual' : 'resume',
            )
          else
            await this.begin(
              (this.restart || this.fade.settling) &&
                this.settings.startDelayEnabled
                ? this.settings.startDelay
                : 0,
            )
        } else {
          ++this.revision
          if (this.pendingSeek) this.pendingSeek.resume = false
          this.audio.pause()
        }
      } else if (command.type === 'startNow') {
        if (this.countdown.pending) {
          await this.begin(0)
        }
      } else if (command.type === 'stop') this.stop()
      else if (command.type === 'seek' || command.type === 'seekBy') {
        if (this.countdown.pending) return
        const seconds =
          command.type === 'seek'
            ? command.seconds
            : this.position + command.direction * SEEK_STEP_SECONDS
        const target = Math.max(0, Math.min(this.duration, seconds))
        if (this.recovery) {
          this.pauseRecovery('seek')
          this.recovery.position = target
        } else if (this.reloadOnSeek && this.output) {
          const resume = this.playing
          const revision = ++this.revision
          const output = resume ? this.prepareOutput() : Promise.resolve()
          const [ready] = await Promise.all([
            this.resetMediaPosition(target, resume),
            output,
          ])
          if (ready && resume && revision === this.revision) await this.begin(0)
        } else this.audio.currentTime = this.sourceTime(target)
      } else if (command.type === 'step') {
        const autoplay =
          this.playing || this.countdown.pending || this.fade.settling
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
    if (
      command.type === 'settings' ||
      command.type === 'mode' ||
      command.type === 'cancelReservation'
    )
      this.prepareNextSource()
    this.notify()
  }
  reserve(track: SavedTrack, kind: 'next' | 'final') {
    if (!this.track) throw new Error('曲を選択してから予約してください。')
    const keys = this.filteredAlbumTrackKeys
    if (keys && !keys.includes(track.key))
      throw new Error('絞り込んだ再生範囲の曲を予約してください。')
    this.reservation = { track, kind }
    this.prepareNextSource()
    this.notify()
  }
  dispose() {
    if (this.disposed) return
    this.diagnostic('dispose')
    this.disposed = true
    this.clear()
    this.stopSignalSampling()
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', this.signalVisibility)
    if (typeof window !== 'undefined') {
      window.removeEventListener('pageshow', this.signalVisibility)
      window.removeEventListener('pagehide', this.signalPageHidden)
    }
    this.observedAudioSession?.removeEventListener(
      'statechange',
      this.audioSessionChanged,
    )
    this.bindAudio(this.audio, false)
    this.releaseOutput('dispose')
    this.listeners.clear()
  }
}

function recoveryError(error: unknown) {
  return error instanceof Error ? error.name : 'unknown'
}
