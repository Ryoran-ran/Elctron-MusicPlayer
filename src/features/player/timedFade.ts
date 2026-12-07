import {
  FADE_OUT_SECONDS,
  FADE_OUT_SETTLE_SECONDS,
} from '../../../shared/playback'

export interface TimedFadeState {
  phase: 'waiting' | 'fading'
  remaining: number
}
interface FadeClock {
  now(): number
  schedule(callback: () => void, delayMs?: number): () => void
}

// Accumulate only time for which the media is actually playing. Pauses and
// buffering freeze both the wait and the fade without changing the user's volume.
export class TimedFade {
  private run: {
    after: number
    elapsed: number
    since: number | null
    cancelTick?: () => void
    shown: string
    revision: number
    settleUntil: number | null
  } | null = null
  gain = 1
  constructor(
    private readonly applyGain: (gain: number) => void,
    private readonly notify: (state: TimedFadeState | null) => void,
    private readonly complete: () => void,
    private readonly clock: FadeClock = {
      now: () => performance.now(),
      schedule: (callback, delayMs = 40) => {
        const timer = setTimeout(callback, delayMs)
        return () => clearTimeout(timer)
      },
    },
    private readonly silence: () => void = () => {},
  ) {}

  get settling(): boolean {
    return this.run?.settleUntil != null
  }

  cancel(): void {
    const run = this.run
    this.run = null
    run?.cancelTick?.()
    this.gain = 1
    this.applyGain(1)
    this.notify(null)
  }

  arm(after: number): void {
    this.cancel()
    this.run = {
      after: after * 1000,
      elapsed: 0,
      since: null,
      shown: '',
      revision: 0,
      settleUntil: null,
    }
    this.publish(this.run)
  }

  resume(): void {
    const run = this.run
    if (!run || run.since !== null || this.settling) return
    run.since = this.clock.now()
    this.tick(run, ++run.revision)
  }

  // The return value preserves the terminal condition even if completion calls
  // cancel synchronously. Playback completion is handled by the player.
  pause(): boolean {
    const run = this.run
    if (!run) return false
    if (this.settling) return true
    if (run.since !== null) {
      run.elapsed += Math.max(0, this.clock.now() - run.since)
      run.since = null
    }
    run.cancelTick?.()
    ++run.revision
    const fading = run.elapsed >= run.after
    this.publish(run)
    return fading
  }

  private tick(run: NonNullable<TimedFade['run']>, revision: number): void {
    if (this.run !== run || run.since === null || revision !== run.revision)
      return
    const now = this.clock.now()
    run.elapsed += Math.max(0, now - run.since)
    run.since = now
    this.publish(run)
    if (this.run === run && run.since !== null)
      run.cancelTick = this.clock.schedule(() => this.tick(run, revision))
  }

  private publish(run: NonNullable<TimedFade['run']>): void {
    if (this.run !== run) return
    const progress = Math.max(0, run.elapsed - run.after)
    this.gain = Math.max(0, 1 - progress / (FADE_OUT_SECONDS * 1000))
    this.applyGain(this.gain)
    if (progress >= FADE_OUT_SECONDS * 1000) {
      run.cancelTick?.()
      run.since = null
      run.settleUntil = this.clock.now() + FADE_OUT_SETTLE_SECONDS * 1000
      // Pause at zero gain and keep it there throughout the silent interval.
      this.silence()
      this.settle(run)
      return
    }
    const phase = run.elapsed >= run.after ? 'fading' : 'waiting'
    const remaining = Math.ceil(
      (phase === 'waiting'
        ? run.after - run.elapsed
        : FADE_OUT_SECONDS * 1000 - progress) / 1000,
    )
    const shown = `${phase}:${remaining}`
    if (shown !== run.shown) {
      run.shown = shown
      this.notify({ phase, remaining })
    }
  }

  private settle(run: NonNullable<TimedFade['run']>): void {
    if (this.run !== run || run.settleUntil === null) return
    const remaining = run.settleUntil - this.clock.now()
    if (remaining > 0) {
      run.cancelTick = this.clock.schedule(() => this.settle(run), remaining)
      return
    }
    this.run = null
    this.notify(null)
    this.complete()
  }
}
