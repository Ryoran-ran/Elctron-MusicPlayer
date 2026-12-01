import { FADE_OUT_SECONDS } from '../../../shared/playback'

export interface TimedFadeState {
  phase: 'waiting' | 'fading'
  remaining: number
}
interface FadeClock {
  now(): number
  schedule(callback: () => void): () => void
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
  } | null = null
  gain = 1
  constructor(
    private readonly applyGain: (gain: number) => void,
    private readonly notify: (state: TimedFadeState | null) => void,
    private readonly complete: () => void,
    private readonly clock: FadeClock = {
      now: () => performance.now(),
      schedule: (callback) => {
        const timer = setTimeout(callback, 40)
        return () => clearTimeout(timer)
      },
    },
  ) {}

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
    }
    this.publish(this.run)
  }

  resume(): void {
    const run = this.run
    if (!run || run.since !== null) return
    run.since = this.clock.now()
    this.tick(run, ++run.revision)
  }

  // The return value preserves the terminal condition even if completion calls
  // cancel synchronously. A natural ended event must not advance during a fade.
  pause(): boolean {
    const run = this.run
    if (!run) return false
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
      this.run = null
      run.cancelTick?.()
      this.notify(null)
      this.complete()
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
}
