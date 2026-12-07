import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PlaybackSignalProbe,
  type SignalPoint,
} from '../portable/src/diagnostics/signal'

class Node {
  edges = new Set<Node>()
  connect(node: Node) {
    this.edges.add(node)
  }
  disconnect(node?: Node) {
    if (node) this.edges.delete(node)
    else this.edges.clear()
  }
}
class Analyser extends Node {
  fftSize = 0
  smoothingTimeConstant = 1
  value = 0
  reads = 0
  broken = false
  getFloatTimeDomainData(data: Float32Array) {
    this.reads++
    if (this.broken) throw new Error('read failed')
    data.fill(this.value)
  }
}
function setup(failSecond = false) {
  const source = new Node()
  const gain = new Node()
  const destination = new Node()
  source.connect(gain)
  gain.connect(destination)
  const input = new Analyser()
  const output = new Analyser()
  let creates = 0
  const context = {
    createAnalyser() {
      creates++
      if (failSecond && creates === 2) throw new Error('not supported')
      return creates === 1 ? input : output
    },
  }
  const probe = new PlaybackSignalProbe(
    context as unknown as AudioContext,
    source as unknown as MediaElementAudioSourceNode,
    gain as unknown as GainNode,
  )
  const point = (
    at: number,
    extra: Partial<SignalPoint> = {},
  ): SignalPoint => ({
    at,
    sourceRevision: 1,
    mediaTime: at / 1000,
    contextTime: at / 1000,
    volume: 1,
    muted: false,
    fadeGain: 1,
    gain: 1,
    ...extra,
  })
  return { source, gain, destination, input, output, probe, point }
}

test('signal probes measure pre/post gain without rerouting, duplicating or disconnecting audible edges', () => {
  const { source, gain, destination, input, output, probe, point } = setup()
  input.value = 0.25
  output.value = -0.125
  const reading = probe.sample(point(2000))!
  assert.deepEqual(reading.input, { rms: 0.25, peak: 0.25 })
  assert.deepEqual(reading.output, { rms: 0.125, peak: 0.125 })
  assert.equal(reading.observation, 'signal-present')
  assert.deepEqual([...source.edges], [gain, input])
  assert.deepEqual([...gain.edges], [destination, output])
  assert.equal(input.edges.size + output.edges.size, 0)
  probe.dispose()
  assert.deepEqual([...source.edges], [gain])
  assert.deepEqual([...gain.edges], [destination])
  assert.equal(probe.sample(point(4000)), null)
})

test('low-signal observations distinguish both-low and post-gain-low without declaring a song silence a playback failure', () => {
  const { input, output, probe, point } = setup()
  assert.equal(probe.sample(point(2000))!.observation, 'both-low')
  assert.equal(probe.sample(point(4000))!.lowInputObservedSeconds, 2)
  assert.equal(probe.sample(point(6000))!.lowOutputObservedSeconds, 4)
  input.value = 0.25
  const reading = probe.sample(point(8000))!
  assert.equal(reading.observation, 'post-gain-low')
  assert.equal(reading.lowInputObservedSeconds, 0)
  output.value = 0.2
  assert.equal(probe.sample(point(10000))!.observation, 'signal-present')
  assert.equal(probe.snapshot(11000, 1).ageMs, 1000)
  // A cached snapshot performs no signal read.
  assert.equal(input.reads, 5)
  probe.dispose()
})

test('pauses, seeks, hidden-page gaps, track changes, stalled clocks and intentional silence do not accumulate a continuous low-signal window', () => {
  const { probe, point } = setup()
  probe.sample(point(2000))
  probe.sample(point(4000))
  probe.reset()
  assert.equal(probe.snapshot(5000, 1).lastPlaying!.lowInputObservedSeconds, 2)
  assert.equal(probe.sample(point(6000))!.lowInputObservedSeconds, 0)
  assert.equal(probe.sample(point(14000))!.lowInputObservedSeconds, 0)
  assert.equal(
    probe.sample(point(16000, { sourceRevision: 2 }))!.lowInputObservedSeconds,
    0,
  )
  assert.equal(probe.snapshot(17000, 3).sameSource, false)
  assert.equal(
    probe.sample(point(18000, { sourceRevision: 2, contextTime: 16 }))!
      .lowInputObservedSeconds,
    0,
  )
  for (const change of [
    { muted: true },
    { gain: 0 },
    { fadeGain: 0 },
    { volume: 0 },
  ]) {
    probe.reset()
    probe.sample(point(20000, change))
    const reading = probe.sample(point(22000, change))!
    assert.equal(reading.expectedAttenuation, true)
    assert.equal(reading.lowOutputObservedSeconds, 0)
  }
  probe.dispose()
})

test('unsupported or failed signal reads stop diagnostics without touching the audible path or reconnecting', () => {
  for (const failure of ['create', 'read']) {
    const { source, gain, destination, input, output, probe, point } = setup(
      failure === 'create',
    )
    input.broken = true
    assert.equal(probe.sample(point(2000)), null)
    assert.equal(probe.available, false)
    assert.equal(probe.sample(point(4000)), null)
    assert.deepEqual([...source.edges], [gain])
    assert.deepEqual([...gain.edges], [destination])
    assert.equal(output.reads, 0)
    probe.dispose()
  }
})
