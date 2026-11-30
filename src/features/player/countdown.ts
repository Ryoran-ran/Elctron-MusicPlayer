export interface CountdownState {
  remaining: number
  seconds: number
}

interface CountdownClock {
  now(): number
  schedule(callback: () => void): () => void
}

// A deadline avoids accumulating drift when the renderer is busy. Each run has
// its own identity so an already queued callback cannot start an older track.
export class PlaybackCountdown {
  private run: { cancelTick?: () => void } | null = null
  constructor(
    private readonly notify: (state: CountdownState | null) => void,
    private readonly clock: CountdownClock = {
      now: () => performance.now(),
      schedule: (callback) => {
        const timer = setTimeout(callback, 100)
        return () => clearTimeout(timer)
      },
    },
  ) {}

  get pending(): boolean {
    return this.run !== null
  }

  cancel(): void {
    const run = this.run
    this.run = null
    run?.cancelTick?.()
    if (run) this.notify(null)
  }

  start(seconds: number, complete: () => void): void {
    this.cancel()
    if (seconds <= 0) {
      complete()
      return
    }
    const run = {}
    this.run = run
    const deadline = this.clock.now() + seconds * 1000
    let shown = 0
    const tick = () => {
      if (this.run !== run) return
      const remaining = Math.max(
        0,
        Math.ceil((deadline - this.clock.now()) / 1000),
      )
      if (!remaining) {
        this.cancel()
        complete()
      } else {
        if (remaining !== shown) {
          shown = remaining
          this.notify({ remaining, seconds })
        }
        this.run.cancelTick = this.clock.schedule(tick)
      }
    }
    tick()
  }
}
