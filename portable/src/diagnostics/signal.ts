// Two read-only side branches. Never place analysers in the audible path or
// connect them to the destination (which would double the playback volume).
export const SIGNAL_INTERVAL_MS = 2000
const LOW_LEVEL = 0.00001 // -100 dBFS; observations, never an error detector.
export interface SignalPoint {
  at: number
  sourceRevision: number
  mediaTime: number
  contextTime: number
  volume: number
  muted: boolean
  fadeGain: number
  gain: number
}
interface Level {
  rms: number
  peak: number
}
export interface SignalReading extends SignalPoint {
  input: Level
  output: Level
  observation: 'both-low' | 'post-gain-low' | 'signal-present' | 'input-low'
  expectedAttenuation: boolean
  lowInputObservedSeconds: number
  lowOutputObservedSeconds: number
  delta: {
    elapsed: number
    media: number
    context: number
    continuous: boolean
  } | null
}

function level(samples: Float32Array<ArrayBuffer>): Level {
  let sum = 0
  let peak = 0
  for (const value of samples) {
    if (!Number.isFinite(value)) throw new Error('invalid-signal-sample')
    sum += value * value
    peak = Math.max(peak, Math.abs(value))
  }
  return { rms: Math.sqrt(sum / samples.length), peak }
}
const low = (value: Level) => value.rms < LOW_LEVEL && value.peak < LOW_LEVEL

export class PlaybackSignalProbe {
  private input: AnalyserNode | null = null
  private output: AnalyserNode | null = null
  private inputSamples = new Float32Array(2048)
  private outputSamples = new Float32Array(2048)
  private previous: SignalReading | null = null
  private lastPlaying: SignalReading | null = null
  private failure: string | null = null
  private closed = false

  constructor(
    context: AudioContext,
    private readonly source: MediaElementAudioSourceNode,
    private readonly gain: GainNode,
  ) {
    try {
      this.input = context.createAnalyser()
      this.output = context.createAnalyser()
      for (const analyser of [this.input, this.output]) {
        analyser.fftSize = 2048
        analyser.smoothingTimeConstant = 0
      }
      source.connect(this.input)
      gain.connect(this.output)
    } catch (error) {
      this.failure = error instanceof Error ? error.name : 'unknown'
      this.disconnect()
    }
  }
  get available() {
    return !this.closed && !this.failure && !!this.input && !!this.output
  }
  // Pauses, seeks, interruptions and hidden pages break the observation window.
  // Keep the last playing sample so a report made AFTER pausing remains useful.
  reset() {
    this.previous = null
  }
  sample(point: SignalPoint): SignalReading | null {
    if (!this.available) return null
    try {
      this.input!.getFloatTimeDomainData(this.inputSamples)
      this.output!.getFloatTimeDomainData(this.outputSamples)
      const input = level(this.inputSamples)
      const output = level(this.outputSamples)
      const old = this.previous
      const delta = old
        ? {
            elapsed: (point.at - old.at) / 1000,
            media: point.mediaTime - old.mediaTime,
            context: point.contextTime - old.contextTime,
            continuous:
              point.sourceRevision === old.sourceRevision &&
              point.at > old.at &&
              point.at - old.at <= SIGNAL_INTERVAL_MS * 2.5 &&
              point.mediaTime >= old.mediaTime &&
              point.contextTime >= old.contextTime,
          }
        : null
      const expectedAttenuation =
        point.muted ||
        point.volume === 0 ||
        point.fadeGain === 0 ||
        point.gain === 0
      const extend =
        !!delta?.continuous &&
        delta.media > 0 &&
        delta.context > 0 &&
        !expectedAttenuation &&
        !old?.expectedAttenuation
      const reading: SignalReading = {
        ...point,
        input,
        output,
        expectedAttenuation,
        observation: low(input)
          ? low(output)
            ? 'both-low'
            : 'input-low'
          : low(output)
            ? 'post-gain-low'
            : 'signal-present',
        lowInputObservedSeconds:
          low(input) && extend && old && low(old.input)
            ? old.lowInputObservedSeconds + delta!.elapsed
            : 0,
        lowOutputObservedSeconds:
          low(output) && extend && old && low(old.output)
            ? old.lowOutputObservedSeconds + delta!.elapsed
            : 0,
        delta,
      }
      this.previous = reading
      this.lastPlaying = reading
      return reading
    } catch (error) {
      // Stop sampling on unsupported/broken APIs; never retry by reconnecting.
      this.failure = error instanceof Error ? error.name : 'unknown'
      this.disconnect()
      return null
    }
  }
  snapshot(now: number, sourceRevision: number) {
    return {
      available: this.available,
      error: this.failure,
      fftSize: 2048,
      intervalMs: SIGNAL_INTERVAL_MS,
      lowLevel: LOW_LEVEL,
      lastPlaying: this.lastPlaying,
      ageMs: this.lastPlaying ? Math.max(0, now - this.lastPlaying.at) : null,
      sameSource: this.lastPlaying?.sourceRevision === sourceRevision,
    }
  }
  private disconnect() {
    for (const [node, analyser] of [
      [this.source, this.input],
      [this.gain, this.output],
    ] as const) {
      if (!analyser) continue
      try {
        node.disconnect(analyser)
        analyser.disconnect()
      } catch {
        // Only disconnect the diagnostic branch, never the audible edge.
      }
    }
  }
  dispose() {
    this.closed = true
    this.reset()
    this.disconnect()
  }
}
