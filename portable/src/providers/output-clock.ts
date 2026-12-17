export interface ClockReading {
  at: number
  mediaTime: number
  contextTime: number
  outputUnavailable?: boolean
}

export class OutputClockMonitor {
  private previous: ClockReading | null = null
  private stalledSince: ClockReading | null = null
  private healthyMs = 0

  get stable() {
    return this.healthyMs >= 30_000
  }

  reset() {
    this.previous = this.stalledSince = null
    this.healthyMs = 0
  }

  observe(reading: ClockReading) {
    const previous = this.previous
    this.previous = reading
    // Only uninterrupted progress of BOTH clocks earns another recovery.
    // Silence, wall time spent in the background and a successful play() alone
    // are not evidence of a healthy output clock.
    const elapsed = previous ? reading.at - previous.at : 0
    if (
      previous &&
      elapsed > 0 &&
      elapsed <= 5000 &&
      !previous.outputUnavailable &&
      !reading.outputUnavailable &&
      reading.mediaTime - previous.mediaTime > 0.05 &&
      reading.contextTime - previous.contextTime > 0.03
    )
      this.healthyMs += elapsed
    else this.healthyMs = 0
    if (
      !previous ||
      reading.at - previous.at > 5000 ||
      reading.at <= previous.at ||
      (!reading.outputUnavailable &&
        !(reading.mediaTime - previous.mediaTime > 0.05)) ||
      !Number.isFinite(reading.contextTime)
    ) {
      this.stalledSince = null
      return null
    }
    const start = this.stalledSince ?? previous
    if (!(Math.abs(reading.contextTime - start.contextTime) < 0.001)) {
      this.stalledSince = null
      return null
    }
    this.stalledSince = start
    const elapsedMs = reading.at - start.at
    if (start === previous || elapsedMs < 4000) return null
    return {
      elapsedMs,
      mediaDelta: reading.mediaTime - start.mediaTime,
      contextDelta: reading.contextTime - start.contextTime,
    }
  }
}

// WebKit may leave resume(), suspend() or play() pending. A late resolution
// cannot move the recovery forward once its deadline or abort has fired.
export function withOutputDeadline<T>(
  operation: Promise<T>,
  ms: number,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    const abort = () => {
      finish()
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      finish()
      reject(new DOMException('Audio output timed out', 'TimeoutError'))
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
    operation.then(
      (value) => {
        finish()
        resolve(value)
      },
      (error: unknown) => {
        finish()
        reject(error)
      },
    )
    if (signal.aborted) abort()
  })
}

export async function verifyOutputClock(
  output: AudioContext,
  signal: AbortSignal,
) {
  const start = output.currentTime
  for (let attempt = 0; attempt < 12; attempt++) {
    await withOutputDeadline(
      new Promise<void>((resolve) => setTimeout(resolve, 100)),
      500,
      signal,
    )
    signal.throwIfAborted()
    if (output.state === 'running' && output.currentTime - start > 0.03) return
  }
  throw new DOMException('AudioContext clock is stalled', 'TimeoutError')
}
