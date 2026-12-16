import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  LocalPlayback,
  type LocalPlaybackContext,
} from '../portable/src/providers/local'
import { preparePlaybackLeadIn } from '../portable/src/providers/playback-lead-in'
import type { SavedTrack } from '../portable/src/storage/library'
import type { PlaybackMode } from '../shared/playback'

class TestAudio extends EventTarget {
  preload = ''
  preservesPitch = true
  paused = true
  ended = false
  readyState = 4
  duration = 30
  currentTime = 0
  defaultPlaybackRate = 1
  playbackRate = 1
  volume = 1
  muted = false
  src = ''
  plays = 0
  error = null
  async play() {
    this.plays++
    this.paused = false
    this.ended = false
    this.dispatchEvent(new Event('play'))
    this.dispatchEvent(new Event('playing'))
  }
  pause() {
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }
  load() {
    this.ended = false
    this.currentTime = 0
  }
  removeAttribute() {
    this.src = ''
  }
  finish() {
    this.currentTime = this.duration
    this.ended = true
    this.paused = true
    this.dispatchEvent(new Event('ended'))
  }
}
const saved = (key: string): SavedTrack => ({
  key,
  hash: key,
  album: 'Lesson',
  title: key,
  mime: 'audio/wav',
  bytes: 100,
  savedAt: '',
})
const tracks = [saved('A'), saved('B'), saved('C')]
const context: LocalPlaybackContext = {
  id: 'album',
  items: tracks.map((track) => ({ track, entryId: null })),
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
function setup(t: TestContext, read = async () => new Blob(['audio'])) {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'Audio')
  Object.defineProperty(globalThis, 'Audio', {
    configurable: true,
    value: TestAudio,
  })
  const player = new LocalPlayback(read)
  t.after(() => {
    player.dispose()
    if (old) Object.defineProperty(globalThis, 'Audio', old)
    else Reflect.deleteProperty(globalThis, 'Audio')
  })
  return { player, audio: player.audio as unknown as TestAudio }
}

function playbackClock(t: TestContext) {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return async (milliseconds: number) => {
    now += milliseconds
    t.mock.timers.tick(milliseconds)
    await flush()
  }
}

function recoverySetup(
  t: TestContext,
  options: {
    restartWorks?: boolean
    blockRebuild?: boolean
    holdSuspend?: boolean
    audioSession?: boolean
  } = {},
) {
  const advance = playbackClock(t)
  const globals = ['Audio', 'AudioContext', 'document'].map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  const contexts: Output[] = []
  const document = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
  })
  const session = Object.assign(new EventTarget(), {
    type: 'auto',
    state: 'active',
  })
  const sessionDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'audioSession',
  )
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: document,
  })
  if (options.audioSession)
    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      value: session,
    })
  const events: { event: string; detail: unknown }[] = []
  let finishSuspend = () => {}
  class Output extends EventTarget {
    private readonly index = contexts.push(this)
    state = 'suspended'
    frozen = this.index === 1
    resumes = 0
    gain = { value: 1 }
    destination = {}
    get currentTime() {
      return this.frozen ? 1011.48 : performance.now() / 1000
    }
    createGain() {
      return { gain: this.gain, connect() {}, disconnect() {} }
    }
    createMediaElementSource() {
      return { connect() {}, disconnect() {} }
    }
    async suspend() {
      this.state = 'suspended'
      if (options.holdSuspend)
        await new Promise<void>((resolve) => {
          finishSuspend = resolve
        })
    }
    async resume() {
      this.resumes++
      if (this.index === 2 && options.blockRebuild)
        throw new DOMException('Tap required', 'NotAllowedError')
      if (this.resumes === 2 && options.restartWorks) this.frozen = false
      this.state = 'running'
    }
    async close() {
      this.state = 'closed'
    }
  }
  Object.defineProperty(globalThis, 'Audio', {
    configurable: true,
    value: TestAudio,
  })
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    value: Output,
  })
  const player = new LocalPlayback(
    async () => new Blob(['audio']),
    (event, _state, detail) => {
      events.push({ event, detail })
    },
  )
  t.after(() => {
    player.dispose()
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
    if (sessionDescriptor)
      Object.defineProperty(navigator, 'audioSession', sessionDescriptor)
    else Reflect.deleteProperty(navigator, 'audioSession')
  })
  async function detectStall() {
    for (let index = 0; index < 3; index++) {
      player.audio.currentTime += 2
      await advance(2000)
    }
  }
  return {
    player,
    contexts,
    events,
    advance,
    detectStall,
    finishSuspend: () => finishSuspend(),
    visible(visible: boolean) {
      document.visibilityState = visible ? 'visible' : 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
    },
    sessionState(state: string) {
      session.state = state
      session.dispatchEvent(new Event('statechange'))
    },
  }
}

test('a running context with a stalled clock is restarted only while the media clock advances', async (t) => {
  const { player, contexts, events, advance, detectStall } = recoverySetup(t, {
    restartWorks: true,
  })
  await player.select(tracks[0], context, null, true)
  const audio = player.audio
  for (let sample = 0; sample < 4; sample++) await advance(2000)
  assert.equal(contexts[0].resumes, 1)
  await player.command({ type: 'toggle' })
  await player.command({ type: 'toggle' })
  await detectStall()
  assert.equal(player.recoveryStatus(), 'repairing')
  assert.equal(contexts[0].gain.value, 0)
  await advance(100)
  assert.equal(player.audio, audio)
  assert.equal(player.recoveryStatus(), null)
  assert.equal(player.position, 6)
  assert.equal(contexts[0].gain.value, 1)
  assert.deepEqual(
    events.find((record) => record.event === 'output-recovery-succeeded')
      ?.detail,
    {
      trigger: 'automatic',
      method: 'resume',
      position: 6,
    },
  )
  contexts[0].frozen = true
  await detectStall()
  assert.equal(player.recoveryStatus(), 'manual')
  assert.equal(player.playing, false)
  assert.equal(contexts[0].resumes, 2)
})

test('a blocked automatic rebuild offers manual recovery, preserving position, speed, volume, queue and fade progress', async (t) => {
  const { player, contexts, events, advance, detectStall } = recoverySetup(t, {
    blockRebuild: true,
  })
  player.settings = {
    ...player.settings,
    mode: 'continuous',
    fadeOutEnabled: true,
    fadeOutAfter: 45,
  }
  const queue = {
    id: 'queue',
    items: tracks.map((track) => ({ track, entryId: track.key })),
  }
  await player.command({ type: 'volume', value: 0.3 })
  await player.command({ type: 'speed', value: 110 })
  await player.select(tracks[0], queue, 'A', true)
  player.reserve(tracks[2], 'next')
  const originalAudio = player.audio
  await detectStall()
  const remaining = player.fadeState?.remaining
  for (let index = 0; index < 12; index++) await advance(100)
  assert.equal(player.recoveryStatus(), 'manual')
  assert.equal(player.position, 6)
  assert.equal(contexts.length, 2)
  assert.equal(originalAudio.paused, true)
  assert.equal(originalAudio.src, '')
  assert.equal(contexts[0].state, 'closed')
  assert.equal(player.audio.paused, true)
  await advance(8000)
  assert.equal(player.fadeState?.remaining, remaining)
  assert.equal(contexts.length, 2)
  player.recoverOutput()
  player.recoverOutput()
  assert.equal(contexts.length, 3)
  await flush()
  await advance(100)
  assert.equal(player.recoveryStatus(), null)
  assert.equal(player.queueEntryId, 'A')
  assert.equal(player.track?.key, 'A')
  assert.equal(player.reservation?.track.key, 'C')
  assert.equal(player.settings.mode, 'continuous')
  assert.equal(player.position, 6)
  assert.equal(player.speed, 110)
  assert.equal(player.audio.preservesPitch, true)
  assert.equal(player.fadeState?.remaining, remaining)
  assert.equal(contexts[2].gain.value, 0.3)
  assert.equal(player.audio.paused, false)
  assert.ok(
    events.some(
      ({ event, detail }) =>
        event === 'output-recovery-failed' &&
        (detail as { reason: string }).reason === 'NotAllowedError',
    ),
  )
  assert.ok(events.some(({ event }) => event === 'output-recovery-succeeded'))
})

for (const returnFirst of [true, false]) {
  test(`interrupted output waits for both visibility and session recovery (visibility first=${returnFirst})`, async (t) => {
    const {
      player,
      contexts,
      events,
      visible,
      sessionState,
      advance,
      detectStall,
    } = recoverySetup(t, { audioSession: true, restartWorks: true })
    await player.select(tracks[0], context, null, true)
    const audio = player.audio as unknown as TestAudio
    sessionState('interrupted')
    visible(false)
    contexts[0].state = 'suspended'
    contexts[0].dispatchEvent(new Event('statechange'))
    await detectStall()
    if (returnFirst) visible(true)
    else sessionState('active')
    await detectStall()
    assert.equal(contexts[0].resumes, 1)
    assert.equal(audio.plays, 1)
    assert.equal(player.recoveryStatus(), null)
    if (returnFirst) sessionState('active')
    else visible(true)
    await detectStall()
    assert.equal(player.recoveryStatus(), 'repairing')
    await advance(100)
    assert.equal(player.recoveryStatus(), null)
    assert.equal(contexts[0].resumes, 2)
    assert.equal(player.position, 18)
    assert.equal(audio.plays, 2)
    assert.equal(
      events.filter(({ event }) => event === 'output-recovery-start').length,
      1,
    )
  })
}

test('an OS-paused song needs one tap to resume twice without restarting or changing the queue', async (t) => {
  const { player, contexts, events, visible, advance } = recoverySetup(t, {
    restartWorks: true,
  })
  await player.select(tracks[0], context, null, true)
  player.reserve(tracks[2], 'next')
  const audio = player.audio as unknown as TestAudio
  for (const position of [4, 12]) {
    audio.currentTime = position
    visible(false)
    contexts[0].state = 'interrupted'
    contexts[0].dispatchEvent(new Event('statechange'))
    audio.pause()
    visible(true)
    contexts[0].state = 'suspended'
    contexts[0].dispatchEvent(new Event('statechange'))
    await advance(6000)
    assert.equal(player.playing, false)
    const plays = audio.plays
    const resume = player.command({ type: 'toggle' })
    assert.equal(audio.plays, plays + 1)
    await flush()
    await advance(100)
    await resume
    assert.equal(player.position, position)
    assert.equal(player.playing, true)
    assert.equal(player.reservation?.track.key, 'C')
    assert.equal(player.recoveryStatus(), null)
  }
  assert.equal(contexts.length, 1)
  assert.equal(
    events.filter(({ event }) => event === 'output-recovery-succeeded').length,
    2,
  )
})

test('switching playback target cancels an in-flight output recovery', async (t) => {
  const { player, contexts, advance, detectStall, finishSuspend } =
    recoverySetup(t, { holdSuspend: true })
  await player.select(tracks[0], context, null, true)
  const audio = player.audio as unknown as TestAudio
  await detectStall()
  assert.equal(player.recoveryStatus(), 'repairing')
  player.setRecoveryEnabled(false)
  finishSuspend()
  await advance(10000)
  assert.equal(player.recoveryStatus(), 'manual')
  assert.equal(player.position, 6)
  assert.equal(audio.paused, true)
  assert.equal(audio.plays, 1)
  assert.equal(contexts[0].resumes, 1)
})

test('stopping during a pending context operation prevents old audio from resuming after a new selection', async (t) => {
  const { player, contexts, events, advance, detectStall, finishSuspend } =
    recoverySetup(t, { holdSuspend: true })
  await player.select(tracks[0], context, null, true)
  const original = player.audio as unknown as TestAudio
  await detectStall()
  assert.equal(player.recoveryStatus(), 'repairing')
  player.stop()
  await player.select(tracks[1], context, null, true)
  finishSuspend()
  await advance(10000)
  assert.equal(player.track?.key, 'B')
  assert.equal(player.recoveryStatus(), null)
  assert.equal(contexts[0].resumes, 1)
  assert.equal(original.plays, 1)
  assert.equal(original.paused, true)
  assert.equal((player.audio as unknown as TestAudio).plays, 1)
  assert.ok(events.some(({ event }) => event === 'output-recovery-cancelled'))
})

test('a context operation that never settles times out, allowing a rebuild and one normal advance', async (t) => {
  const { player, contexts, events, advance, detectStall, finishSuspend } =
    recoverySetup(t, { holdSuspend: true })
  player.settings = { ...player.settings, mode: 'continuous' }
  await player.select(tracks[0], context, null, true)
  await detectStall()
  await advance(1400)
  await advance(100)
  assert.equal(player.recoveryStatus(), null)
  assert.equal(player.track?.key, 'A')
  assert.equal(player.position, 6)
  assert.equal(contexts.length, 2)
  assert.equal(contexts[0].state, 'closed')
  finishSuspend()
  await flush()
  assert.equal(contexts[0].resumes, 1)
  const audio = player.audio as unknown as TestAudio
  audio.finish()
  audio.dispatchEvent(new Event('ended'))
  await flush()
  assert.equal(player.track?.key, 'B')
  assert.equal(audio.plays, 2)
  assert.equal(
    events.filter(({ event }) => event === 'output-recovery-succeeded').length,
    1,
  )
})

test('diagnostic snapshots observe output state without resuming, reloading, changing volume or starting playback, and a broken logger cannot interrupt playback', async (t) => {
  setup(t)
  const records: { event: string; state: unknown }[] = []
  const player = new LocalPlayback(
    async () => new Blob(['audio']),
    (event, state) => {
      records.push({ event, state })
      throw new Error('logger failure')
    },
  )
  t.after(() => player.dispose())
  const audio = player.audio as unknown as TestAudio
  await player.select(tracks[0], context, null, true)
  const before = {
    plays: audio.plays,
    position: audio.currentTime,
    volume: audio.volume,
    paused: audio.paused,
  }
  player.diagnosticSnapshot()
  assert.deepEqual(
    {
      plays: audio.plays,
      position: audio.currentTime,
      volume: audio.volume,
      paused: audio.paused,
    },
    before,
  )
  audio.finish()
  await player.select(tracks[1], context, null, true)
  assert.equal(audio.plays, 2)
  assert.equal(audio.paused, false)
  assert.ok(records.some((item) => item.event === 'play-resolved'))
  assert.ok(records.some((item) => item.event === 'completion-request'))
  const snapshots = records.length
  audio.dispatchEvent(new Event('timeupdate'))
  audio.dispatchEvent(new Event('timeupdate'))
  assert.ok(records.length <= snapshots + 1)
})

test('signal diagnostics retain pre-pause evidence, keep one output graph and observe interruption/visibility without starting or seeking audio', async (t) => {
  const advance = playbackClock(t)
  const savedGlobals = ['Audio', 'AudioContext', 'document', 'window'].map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  const sessionDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'audioSession',
  )
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const win = new EventTarget()
  const session = Object.assign(new EventTarget(), {
    type: 'auto',
    state: 'active',
  })
  let creates = 0,
    sources = 0,
    resumes = 0,
    reads = 0
  class Output extends EventTarget {
    state = 'running'
    currentTime = 0
    sampleRate = 48000
    destination = {}
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} }
    }
    createMediaElementSource() {
      sources++
      return { connect() {}, disconnect() {} }
    }
    createAnalyser() {
      creates++
      return {
        fftSize: 0,
        smoothingTimeConstant: 1,
        disconnect() {},
        getFloatTimeDomainData(data: Float32Array) {
          reads++
          data.fill(0.25)
        },
      }
    }
    async resume() {
      resumes++
      this.state = 'running'
    }
    async close() {
      this.state = 'closed'
    }
  }
  for (const [name, value] of Object.entries({
    Audio: TestAudio,
    AudioContext: Output,
    document: doc,
    window: win,
  }))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  Object.defineProperty(navigator, 'audioSession', {
    configurable: true,
    value: session,
  })
  const records: {
    event: string
    state: ReturnType<LocalPlayback['diagnosticSnapshot']>
  }[] = []
  const player = new LocalPlayback(
    async () => new Blob(['audio']),
    (event, state) => {
      records.push({
        event,
        state: state as ReturnType<LocalPlayback['diagnosticSnapshot']>,
      })
    },
  )
  t.after(() => {
    player.dispose()
    for (const [name, descriptor] of savedGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
    if (sessionDescriptor)
      Object.defineProperty(navigator, 'audioSession', sessionDescriptor)
    else Reflect.deleteProperty(navigator, 'audioSession')
  })
  const audio = player.audio as unknown as TestAudio
  await player.select(tracks[0], context, null, true)
  // Access the actual context indirectly through its construction for testing.
  const output = Reflect.get(player, 'output') as Output
  audio.currentTime = output.currentTime = 2
  await advance(2000)
  const state = player.diagnosticSnapshot()
  assert.ok('signal' in state)
  assert.equal(state.signal?.lastPlaying?.observation, 'signal-present')
  assert.equal(state.signal?.lastPlaying?.input.rms, 0.25)
  assert.ok(state.audioId && state.output?.id)
  assert.equal(reads, 2)
  player.diagnosticSnapshot()
  assert.equal(reads, 2)
  await player.command({ type: 'toggle' })
  await advance(4000)
  const report = player.incidentSnapshot()
  assert.ok('signal' in report)
  assert.equal(report.audio.paused, true)
  assert.equal(report.signal?.lastPlaying?.mediaTime, 2)
  assert.equal(report.signal?.ageMs, 4000)
  assert.equal(reads, 2)
  await player.command({ type: 'toggle' })
  const plays = audio.plays
  output.state = 'interrupted'
  output.dispatchEvent(new Event('statechange'))
  session.state = 'interrupted'
  session.dispatchEvent(new Event('statechange'))
  await advance(4000)
  assert.equal(reads, 2)
  assert.equal(resumes, 0)
  assert.equal(audio.plays, plays)
  output.state = 'running'
  session.state = 'active'
  session.dispatchEvent(new Event('statechange'))
  output.dispatchEvent(new Event('statechange'))
  doc.visibilityState = 'hidden'
  doc.dispatchEvent(new Event('visibilitychange'))
  await advance(4000)
  assert.equal(reads, 2)
  assert.equal(audio.paused, false)
  doc.visibilityState = 'visible'
  doc.dispatchEvent(new Event('visibilitychange'))
  audio.currentTime = output.currentTime = 16
  await advance(2000)
  assert.equal(reads, 4)
  assert.equal(audio.plays, plays)
  assert.equal(audio.currentTime, 16)
  await player.select(tracks[1], context, null, true)
  assert.equal(creates, 2)
  assert.equal(sources, 1)
  assert.ok(records.some((record) => record.event === 'audio-session-state'))
  assert.equal(
    records.filter((record) => record.event === 'output-graph-connected')
      .length,
    1,
  )
  player.dispose()
  await advance(20000)
  assert.equal(reads, 4)
})

const modes: PlaybackMode[] = [
  'single',
  'continuous',
  'repeat-track',
  'repeat-album',
]

test('metadata refresh replaces current and reserved labels without changing audio, position or playback settings', async (t) => {
  const { player, audio } = setup(t)
  await player.select(tracks[0], context, null, true)
  player.reserve(tracks[2], 'next')
  audio.currentTime = 12
  const source = audio.src
  const updated = tracks.map((track) => ({
    ...track,
    title: `Updated ${track.title}`,
    album: 'Updated album',
  }))
  player.reconcile(updated)
  assert.equal(player.track?.title, 'Updated A')
  assert.equal(player.reservation?.track.title, 'Updated C')
  assert.equal(audio.src, source)
  assert.equal(audio.currentTime, 12)
  assert.equal(audio.plays, 1)
  assert.equal(audio.paused, false)
})
for (const mode of modes) {
  for (const queue of [false, true]) {
    for (const [startDelayed, gapDelayed] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ]) {
      for (const selectOnly of [false, true]) {
        test(`local fade completion: ${mode}, ${queue ? 'queue' : 'album'}, startDelay=${startDelayed}, gap=${gapDelayed}, selectOnly=${selectOnly}`, async (t) => {
          const advance = playbackClock(t)
          const { player, audio } = setup(t)
          player.settings = {
            ...player.settings,
            mode,
            selectOnly,
            fadeOutEnabled: true,
            fadeOutAfter: 2,
            startDelayEnabled: startDelayed,
            startDelay: 2,
            trackGapEnabled: gapDelayed,
            trackGap: 1,
          }
          const source = queue
            ? {
                id: 'queue',
                items: tracks.map((track) => ({ track, entryId: track.key })),
              }
            : context
          await player.command({ type: 'volume', value: 0.4 })
          await player.command({ type: 'speed', value: 105 })
          // Start at B so a duplicate completion would incorrectly skip to C.
          await player.select(
            tracks[1],
            source,
            queue ? 'B' : null,
            !selectOnly,
          )
          if (selectOnly) {
            await advance(10000)
            assert.equal(audio.plays, 0)
            await player.command({ type: 'toggle' })
          }
          if (startDelayed) {
            assert.equal(audio.paused, true)
            assert.equal(player.fadeState, null)
            await advance(2000)
          }
          assert.equal(audio.plays, 1)
          await advance(2000)
          await advance(1500)
          assert.equal(audio.volume, 0.2)
          await advance(1500)
          assert.equal(audio.volume, 0)
          assert.equal(audio.paused, true)
          assert.equal(player.track?.key, 'B')
          audio.dispatchEvent(new Event('ended'))
          await advance(499)
          assert.equal(audio.volume, 0)
          assert.equal(audio.plays, 1)
          await advance(1)
          const continues = mode !== 'single'
          const expected = mode === 'repeat-track' || !continues ? 'B' : 'C'
          assert.equal(player.track?.key, expected)
          assert.equal(audio.volume, 0.4)
          assert.equal(player.volume, 0.4)
          assert.equal(audio.playbackRate, 1.05)
          assert.equal(audio.preservesPitch, true)
          // Late native ended events after fade completion must not skip a track.
          audio.dispatchEvent(new Event('ended'))
          audio.dispatchEvent(new Event('ended'))
          await flush()
          assert.equal(player.track?.key, expected)
          if (gapDelayed && continues) {
            assert.equal(player.waiting, 1)
            assert.equal(audio.plays, 1)
            await advance(999)
            assert.equal(audio.paused, true)
            // Countdown callbacks sample the deadline at 100 ms intervals.
            await advance(101)
          }
          assert.equal(audio.paused, !continues)
          assert.equal(audio.plays, continues ? 2 : 1)
          assert.equal(player.queueEntryId, queue ? expected : null)
          assert.equal(
            player.fadeState?.remaining ?? null,
            continues ? 2 : null,
          )
        })
      }
    }
  }
  test(`local fade at the last track follows ${mode}`, async (t) => {
    const advance = playbackClock(t)
    const { player, audio } = setup(t)
    player.settings = {
      ...player.settings,
      mode,
      fadeOutEnabled: true,
      fadeOutAfter: 1,
    }
    await player.select(tracks[2], context, null, true)
    await advance(4000)
    await advance(500)
    assert.equal(player.track?.key, mode === 'repeat-album' ? 'A' : 'C')
    assert.equal(audio.paused, !mode.startsWith('repeat-'))
    assert.equal(audio.volume, 1)
  })
  for (const duringFade of [false, true]) {
    test(`local natural end ${duringFade ? 'during' : 'before'} fade follows ${mode} exactly once`, async (t) => {
      const advance = playbackClock(t)
      const { player, audio } = setup(t)
      player.settings = {
        ...player.settings,
        mode,
        fadeOutEnabled: true,
        fadeOutAfter: 2,
      }
      await player.select(tracks[2], context, null, true)
      if (duringFade) await advance(3000)
      audio.finish()
      // A real ended flag remains set until the next source is loaded.
      audio.dispatchEvent(new Event('ended'))
      await flush()
      const expected = mode === 'repeat-album' ? 'A' : 'C'
      assert.equal(player.track?.key, expected)
      assert.equal(audio.plays, mode.startsWith('repeat-') ? 2 : 1)
      assert.equal(audio.paused, !mode.startsWith('repeat-'))
      assert.equal(audio.volume, 1)
    })
  }
}

for (const kind of ['next', 'final'] as const) {
  test(`local fade respects ${kind} reservation and restores volume on each transition`, async (t) => {
    const advance = playbackClock(t)
    const { player, audio } = setup(t)
    player.settings = {
      ...player.settings,
      mode: 'continuous',
      fadeOutEnabled: true,
      fadeOutAfter: 1,
    }
    await player.command({ type: 'volume', value: 0.6 })
    await player.select(tracks[0], context, null, true)
    player.reserve(tracks[2], kind)
    await advance(4000)
    await advance(500)
    assert.equal(player.track?.key, 'C')
    assert.equal(audio.paused, false)
    assert.equal(audio.volume, 0.6)
    await advance(4000)
    await advance(500)
    assert.equal(player.track?.key, kind === 'next' ? 'B' : 'C')
    assert.equal(audio.paused, kind === 'final')
    assert.equal(audio.volume, 0.6)
  })
}

test('local fade pause excludes waiting time; manual stop at completion cannot advance, including synchronous pause completion', async (t) => {
  const advance = playbackClock(t)
  const { player, audio } = setup(t)
  player.settings = {
    ...player.settings,
    mode: 'continuous',
    fadeOutEnabled: true,
    fadeOutAfter: 1,
  }
  await player.select(tracks[0], context, null, true)
  await advance(2000)
  await player.command({ type: 'toggle' })
  const volume = audio.volume
  await advance(10000)
  assert.equal(audio.volume, volume)
  assert.equal(player.track?.key, 'A')
  await player.command({ type: 'toggle' })
  await advance(1000)
  // Move the real-time clock to the deadline without executing its timer.
  t.mock.method(performance, 'now', () => 20000)
  player.stop()
  audio.finish()
  await advance(10000)
  assert.equal(player.track?.key, 'A')
  assert.equal(audio.plays, 2)
  assert.equal(audio.paused, true)
  assert.equal(audio.volume, 1)
})

test('local pause and ended arriving at the fade deadline advance only once', async (t) => {
  const advance = playbackClock(t)
  const { player, audio } = setup(t)
  player.settings = {
    ...player.settings,
    mode: 'continuous',
    fadeOutEnabled: true,
    fadeOutAfter: 1,
  }
  await player.select(tracks[0], context, null, true)
  // pause() publishes the final gain synchronously before ended is dispatched.
  let now = 4000
  t.mock.method(performance, 'now', () => now)
  audio.pause()
  audio.dispatchEvent(new Event('ended'))
  await flush()
  assert.equal(player.track?.key, 'A')
  assert.equal(audio.volume, 0)
  now += 500
  await advance(500)
  assert.equal(player.track?.key, 'B')
  assert.equal(audio.plays, 2)
  assert.equal(audio.volume, 1)
  await advance(1)
  assert.equal(player.track?.key, 'B')
})

for (const operation of [
  'stop',
  'select',
  'toggle',
  'step',
  'disable',
] as const) {
  test(`local ${operation} during the 500 ms silent interval cancels the old automatic transition`, async (t) => {
    const advance = playbackClock(t)
    const { player, audio } = setup(t)
    player.settings = {
      ...player.settings,
      mode: 'continuous',
      fadeOutEnabled: true,
      fadeOutAfter: 1,
    }
    await player.select(tracks[0], context, null, true)
    await advance(4000)
    assert.equal(audio.paused, true)
    assert.equal(audio.volume, 0)
    if (operation === 'stop') player.stop()
    else if (operation === 'select')
      await player.select(tracks[2], context, null, true)
    else if (operation === 'disable')
      await player.command({
        type: 'settings',
        value: { ...player.settings, fadeOutEnabled: false },
      })
    else if (operation === 'step')
      await player.command({ type: 'step', direction: 1 })
    else await player.command({ type: 'toggle' })
    await advance(1000)
    assert.equal(
      player.track?.key,
      operation === 'select' ? 'C' : operation === 'step' ? 'B' : 'A',
    )
    assert.equal(
      audio.plays,
      operation === 'stop' || operation === 'disable' ? 1 : 2,
    )
    assert.equal(audio.volume, 1)
  })
}

test('manual replay during the silent interval restarts the selected track with its configured start timer', async (t) => {
  const advance = playbackClock(t)
  const { player, audio } = setup(t)
  player.settings = {
    ...player.settings,
    mode: 'continuous',
    fadeOutEnabled: true,
    fadeOutAfter: 1,
    startDelayEnabled: true,
    startDelay: 2,
  }
  await player.select(tracks[0], context, null, true)
  await advance(2000)
  await advance(4000)
  await player.command({ type: 'toggle' })
  assert.equal(player.track?.key, 'A')
  assert.equal(player.waiting, 2)
  await advance(500)
  assert.equal(audio.plays, 1)
  await advance(1500)
  assert.equal(audio.plays, 2)
  assert.equal(player.track?.key, 'A')
  assert.equal(audio.volume, 1)
})

test('local fade uses the latest mode; stopping the gap cancels automatic playback', async (t) => {
  const advance = playbackClock(t)
  const { player, audio } = setup(t)
  player.settings = {
    ...player.settings,
    mode: 'continuous',
    fadeOutEnabled: true,
    fadeOutAfter: 1,
    trackGapEnabled: true,
    trackGap: 2,
  }
  await player.select(tracks[0], context, null, true)
  await advance(2500)
  await player.command({ type: 'mode', value: 'single' })
  await advance(1500)
  await advance(500)
  assert.equal(player.track?.key, 'A')
  assert.equal(audio.paused, true)
  await player.command({ type: 'toggle' })
  await advance(2500)
  await player.command({ type: 'mode', value: 'continuous' })
  await advance(1500)
  await advance(500)
  assert.equal(player.track?.key, 'B')
  assert.equal(player.waiting, 2)
  player.stop()
  audio.finish()
  await advance(5000)
  assert.equal(player.track?.key, 'B')
  assert.equal(audio.paused, true)
  assert.equal(audio.plays, 2)
})

class DeferredSeekAudio extends TestAudio {
  seeking = false
  private actualTime = 0
  private requestedTime = 0
  constructor() {
    super()
    Object.defineProperty(this, 'currentTime', {
      get: () => this.actualTime,
      set: (value: number) => {
        this.requestedTime = value
        this.seeking = true
      },
    })
  }
  load() {
    this.readyState = 0
    this.duration = NaN
    this.actualTime = 0
    this.seeking = false
    this.ended = false
  }
  metadataReady() {
    this.readyState = 4
    this.duration = 30
    this.dispatchEvent(new Event('loadedmetadata'))
  }
  finishSeek() {
    this.actualTime = this.requestedTime
    this.seeking = false
    this.dispatchEvent(new Event('seeked'))
  }
}
async function setupWebKitSeek(t: TestContext) {
  const audioDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Audio')
  const outputDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'AudioContext',
  )
  const agent = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 AppleWebKit/605.1.15 Version/27.3 Safari/605.1.15',
  })
  Object.defineProperty(globalThis, 'Audio', {
    configurable: true,
    value: DeferredSeekAudio,
  })
  class Output extends EventTarget {
    state = 'running'
    destination = {}
    createGain() {
      return { gain: { value: 1 }, connect() {} }
    }
    createMediaElementSource() {
      return { connect() {} }
    }
    async resume() {}
    async close() {}
  }
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    value: Output,
  })
  const player = new LocalPlayback(async () => new Blob(['audio']))
  const audio = player.audio as unknown as DeferredSeekAudio
  t.after(() => {
    player.dispose()
    if (audioDescriptor)
      Object.defineProperty(globalThis, 'Audio', audioDescriptor)
    else Reflect.deleteProperty(globalThis, 'Audio')
    if (outputDescriptor)
      Object.defineProperty(globalThis, 'AudioContext', outputDescriptor)
    else Reflect.deleteProperty(globalThis, 'AudioContext')
    if (agent) Object.defineProperty(navigator, 'userAgent', agent)
    else Reflect.deleteProperty(navigator, 'userAgent')
  })
  await player.select(tracks[0], context)
  audio.metadataReady()
  await player.command({ type: 'toggle' })
  return { player, audio }
}

test('WebKit seeks and stop/replay wait for real media readiness while retaining the requested position and duration', async (t) => {
  const { player, audio } = await setupWebKitSeek(t)
  await player.command({ type: 'speed', value: 105 })
  await player.command({ type: 'volume', value: 0.4 })
  const seek = player.command({ type: 'seek', seconds: 12 })
  assert.equal(player.position, 12)
  assert.equal(player.duration, 30)
  assert.equal(player.playing, true)
  assert.equal(audio.paused, true)
  assert.equal(audio.plays, 1)
  audio.metadataReady()
  assert.equal(audio.plays, 1)
  audio.finishSeek()
  await seek
  assert.equal(audio.currentTime, 12)
  assert.equal(audio.plays, 2)
  assert.equal(audio.paused, false)
  player.stop()
  const replay = player.command({ type: 'toggle' })
  await flush()
  assert.equal(player.position, 0)
  assert.equal(player.duration, 30)
  assert.equal(audio.plays, 2)
  audio.metadataReady()
  await replay
  assert.equal(audio.currentTime, 0)
  assert.equal(audio.plays, 3)
  assert.equal(player.speed, 105)
  assert.equal(player.volume, 0.4)
})

test('WebKit stop and pause cancel resume after a pending seek without reviving old audio', async (t) => {
  const { player, audio } = await setupWebKitSeek(t)
  const seek = player.command({ type: 'seek', seconds: 12 })
  player.stop()
  audio.metadataReady()
  await seek
  assert.equal(audio.currentTime, 0)
  assert.equal(audio.paused, true)
  assert.equal(audio.plays, 1)
  const play = player.command({ type: 'toggle' })
  await play
  const secondSeek = player.command({ type: 'seek', seconds: 15 })
  await player.command({ type: 'toggle' })
  audio.metadataReady()
  audio.finishSeek()
  await secondSeek
  assert.equal(audio.currentTime, 15)
  assert.equal(player.playing, false)
  assert.equal(audio.paused, true)
  assert.equal(audio.plays, 2)
})

test('WebKit rapid seeks retain only the latest target and a stopped pending play never restarts', async (t) => {
  const { player, audio } = await setupWebKitSeek(t)
  const first = player.command({ type: 'seek', seconds: 8 })
  const second = player.command({ type: 'seek', seconds: 16 })
  audio.metadataReady()
  audio.finishSeek()
  await Promise.all([first, second])
  assert.equal(audio.currentTime, 16)
  assert.equal(audio.plays, 2)
  player.stop()
  const pendingPlay = player.command({ type: 'toggle' })
  await flush()
  player.stop()
  audio.metadataReady()
  await pendingPlay
  assert.equal(audio.currentTime, 0)
  assert.equal(audio.paused, true)
  assert.equal(audio.plays, 2)
})

test('lead-in preparation can reuse a saved duration without reading media metadata again', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(
    globalThis,
    'OfflineAudioContext',
  )
  Object.defineProperty(globalThis, 'OfflineAudioContext', {
    configurable: true,
    value: class {
      async decodeAudioData() {
        return {
          numberOfChannels: 1,
          duration: 1,
          sampleRate: 8000,
          length: 8000,
          getChannelData: () => new Float32Array(8000).fill(0.5),
        }
      }
    },
  })
  t.after(() => {
    if (previous)
      Object.defineProperty(globalThis, 'OfflineAudioContext', previous)
    else Reflect.deleteProperty(globalThis, 'OfflineAudioContext')
  })
  const blob = new Blob(['audio'], { type: 'audio/mpeg' })
  const result = await preparePlaybackLeadIn(
    blob,
    new AbortController().signal,
    1,
  )
  assert.ok(result)
  assert.equal(result.seconds, 0.1)
  assert.equal(result.blob.size, 44 + 8800 * 2)
})

test('restoring a local selection waits at the start and leaves a newer choice in place', async (t) => {
  const { player } = setup(t)
  const playlist = {
    id: 'playlist',
    items: tracks.map((track) => ({ track, entryId: `entry-${track.key}` })),
  }
  await player.restoreSelection(tracks[0], playlist, 'entry-A')
  assert.equal(player.track?.key, 'A')
  assert.equal(player.queueEntryId, 'entry-A')
  assert.equal(player.position, 0)
  assert.equal(player.playing, false)
  await player.select(tracks[1], context)
  await player.restoreSelection(tracks[0], context)
  assert.equal(player.track?.key, 'B')
  assert.equal(player.playing, false)
})

test('local playback invalidates older media loads and does not start a cancelled selection', async (t) => {
  let resolveA!: (blob: Blob) => void
  const pending = new Promise<Blob>((resolve) => {
    resolveA = resolve
  })
  const { player, audio } = setup(t, async (hash?: string) =>
    hash === 'A' ? pending : new Blob(['B']),
  )
  const older = player.select(tracks[0], context, null, true)
  assert.equal(player.track?.key, 'A')
  assert.equal(player.loadingTrack, true)
  assert.equal(player.playing, false)
  assert.equal(player.position, 0)
  const newer = player.select(tracks[1], context, null, true)
  assert.equal(player.track?.key, 'B')
  assert.equal(player.loadingTrack, true)
  await newer
  resolveA(new Blob(['A']))
  await older
  assert.equal(player.track?.key, 'B')
  assert.equal(player.loadingTrack, false)
  assert.equal(audio.plays, 1)
  let resolveC!: (blob: Blob) => void
  const pendingC = new Promise<Blob>((resolve) => {
    resolveC = resolve
  })
  const cancelled = new LocalPlayback(async () => pendingC)
  const selection = cancelled.select(tracks[2], context, null, true)
  assert.equal(cancelled.track?.key, 'C')
  await cancelled.command({ type: 'stop' })
  resolveC(new Blob(['C']))
  await selection
  assert.equal(cancelled.track, null)
  assert.equal(cancelled.loadingTrack, false)
  assert.equal((cancelled.audio as unknown as TestAudio).plays, 0)
  cancelled.dispose()
})

test('committed deletion of the previous source preserves a newer pending selection', async (t) => {
  let resolveB!: (blob: Blob) => void
  const pending = new Promise<Blob>((resolve) => {
    resolveB = resolve
  })
  const { player, audio } = setup(t, async (hash?: string) =>
    hash === 'B' ? pending : new Blob(['A']),
  )
  await player.select(tracks[0], undefined, null, true)
  const newer = player.select(tracks[1], undefined, null, true)
  assert.equal(player.track?.key, 'B')
  player.discardDeletedSelection(['A'])
  assert.equal(audio.src, '')
  assert.equal(player.loadingTrack, true)
  resolveB(new Blob(['B']))
  await newer
  assert.equal(player.track?.key, 'B')
  assert.equal(player.playing, true)
  assert.equal(audio.plays, 2)
})

test('local next reservations resume the original album, and final reservations stop even when looping', async (t) => {
  const { player, audio } = setup(t)
  await player.command({ type: 'mode', value: 'continuous' })
  await player.select(tracks[0], context, null, true)
  player.reserve(tracks[2], 'next')
  audio.finish()
  await flush()
  assert.equal(player.track?.key, 'C')
  assert.equal(audio.paused, false)
  audio.finish()
  await flush()
  assert.equal(player.track?.key, 'B')
  await player.command({ type: 'mode', value: 'repeat-track' })
  player.reserve(tracks[0], 'final')
  audio.finish()
  await flush()
  assert.equal(player.track?.key, 'A')
  audio.finish()
  await flush()
  assert.equal(audio.paused, true)
  assert.equal(player.track?.key, 'A')
  assert.equal(player.canNext, false)
})

test('local speed reaches 250% in 5% steps, stays bounded and resets', async (t) => {
  const { player, audio } = setup(t)
  await player.command({ type: 'speed', value: 245 })
  for (let i = 0; i < 2; i++) {
    await player.command({ type: 'adjustSpeed', direction: 1 })
    assert.equal(player.speed, 250)
  }
  await player.select(tracks[0], context, null, true)
  assert.equal(audio.playbackRate, 2.5)
  await player.command({ type: 'adjustSpeed', direction: -1 })
  assert.equal(player.speed, 245)
  await player.command({ type: 'speed', value: 100 })
  assert.equal(audio.playbackRate, 1)
})

test('local settings work before selection, preserve pitch and speed across tracks, and update queue traversal', async (t) => {
  const { player, audio } = setup(t)
  await player.command({ type: 'adjustSpeed', direction: 1 })
  assert.equal(player.speed, 105)
  await player.command({ type: 'volume', value: 0.4 })
  assert.equal(player.volume, 0.4)
  await player.command({ type: 'muted', value: true })
  assert.equal(audio.muted, true)
  await player.command({ type: 'mode', value: 'continuous' })
  const queue = {
    id: 'queue',
    items: tracks.map((track) => ({ track, entryId: track.key })),
  }
  await player.select(tracks[0], queue, 'A', true)
  player.updateContext({
    ...queue,
    items: [queue.items[0], queue.items[2], queue.items[1]],
  })
  audio.finish()
  await flush()
  assert.equal(player.track?.key, 'C')
  assert.equal(player.queueEntryId, 'C')
  assert.equal(audio.playbackRate, 1.05)
  assert.equal(audio.preservesPitch, true)
  player.updateContext({ ...queue, items: [queue.items[1]] })
  assert.equal(player.track, null)
  assert.equal(audio.paused, true)
})

test('local music declares a playback audio session only when starting output', async (t) => {
  const old = Object.getOwnPropertyDescriptor(navigator, 'audioSession')
  const session = { type: 'auto' }
  Object.defineProperty(navigator, 'audioSession', {
    configurable: true,
    value: session,
  })
  t.after(() => {
    if (old) Object.defineProperty(navigator, 'audioSession', old)
    else Reflect.deleteProperty(navigator, 'audioSession')
  })
  const { player, audio } = setup(t)
  await player.select(tracks[0], context)
  assert.equal(session.type, 'auto')
  assert.equal(audio.plays, 0)
  await player.command({ type: 'toggle' })
  assert.equal(session.type, 'playback')
  assert.equal(audio.paused, false)
  player.stop()
  assert.equal(audio.paused, true)
})

test('an unavailable audio session type does not block music or restart paused playback', async (t) => {
  const old = Object.getOwnPropertyDescriptor(navigator, 'audioSession')
  let attempts = 0
  Object.defineProperty(navigator, 'audioSession', {
    configurable: true,
    value: {
      get type() {
        return 'auto'
      },
      set type(_type: string) {
        attempts++
        throw new Error('Audio session type is unavailable')
      },
    },
  })
  t.after(() => {
    if (old) Object.defineProperty(navigator, 'audioSession', old)
    else Reflect.deleteProperty(navigator, 'audioSession')
  })
  const { player, audio } = setup(t)
  await player.select(tracks[0], context, null, true)
  assert.ok(attempts > 0)
  assert.equal(audio.paused, false)
  assert.equal(audio.plays, 1)
  await player.command({ type: 'toggle' })
  assert.equal(audio.paused, true)
  assert.equal(audio.plays, 1)
})

test('local volume uses an audio gain stage even when the media element ignores volume changes', async (t) => {
  const advance = playbackClock(t)
  const old = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
  const gain = { gain: { value: 1 }, connect() {} }
  let sources = 0
  let closes = 0
  class Output extends EventTarget {
    state = 'running'
    destination = {}
    createGain() {
      return gain
    }
    createMediaElementSource() {
      sources++
      return { connect() {} }
    }
    async resume() {}
    async close() {
      closes++
    }
  }
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    value: Output,
  })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'AudioContext', old)
    else Reflect.deleteProperty(globalThis, 'AudioContext')
  })
  const { player, audio } = setup(t)
  Object.defineProperty(audio, 'volume', { get: () => 1, set: () => {} })
  await player.prepareOutput()
  await player.command({ type: 'volume', value: 0.4 })
  assert.equal(audio.volume, 1)
  assert.equal(gain.gain.value, 0.4)
  await player.select(tracks[0], context, null, true)
  player.stop()
  assert.equal(gain.gain.value, 0.4)
  await player.select(tracks[1], context, null, true)
  assert.equal(sources, 1)
  player.settings = {
    ...player.settings,
    mode: 'continuous',
    fadeOutEnabled: true,
    fadeOutAfter: 1,
  }
  await player.select(tracks[0], context, null, true)
  await advance(2500)
  assert.equal(gain.gain.value, 0.2)
  await player.command({ type: 'muted', value: true })
  assert.equal(audio.muted, true)
  assert.equal(gain.gain.value, 0)
  await advance(1500)
  assert.equal(gain.gain.value, 0)
  await advance(500)
  assert.equal(player.track?.key, 'B')
  assert.equal(audio.paused, false)
  assert.equal(gain.gain.value, 0)
  assert.equal(player.volume, 0.4)
  await player.command({ type: 'muted', value: false })
  assert.equal(audio.muted, false)
  assert.equal(gain.gain.value, 0.4)
  player.dispose()
  assert.equal(closes, 1)
})

test('local album looping wraps to the first track after an explicit play replaces a final reservation', async (t) => {
  const { player, audio } = setup(t)
  await player.select(tracks[0], context, null, true)
  player.reserve(tracks[2], 'final')
  audio.finish()
  await flush()
  audio.finish()
  await flush()
  assert.equal(audio.paused, true)
  await player.command({ type: 'mode', value: 'repeat-album' })
  await player.select(tracks[2], context, null, true)
  audio.finish()
  await flush()
  assert.equal(player.track?.key, 'A')
  assert.equal(audio.paused, false)
})

test('stopping while the audio output is being unlocked cancels that delayed start', async (t) => {
  const { player, audio } = setup(t)
  let unlock!: () => void
  const pending = new Promise<void>((resolve) => {
    unlock = resolve
  })
  player.prepareOutput = () => pending
  const start = player.select(tracks[0], context, null, true)
  player.stop()
  unlock()
  await start
  assert.equal(audio.plays, 0)
  assert.equal(audio.paused, true)
  assert.equal(player.track, null)
})

test('a play button tap can be paused while audio output is still being unlocked', async (t) => {
  const { player, audio } = setup(t)
  await player.select(tracks[0], context)
  let unlock!: () => void
  player.prepareOutput = () =>
    new Promise<void>((resolve) => {
      unlock = resolve
    })

  const start = player.command({ type: 'toggle' })
  assert.equal(player.playing, true)
  assert.equal(audio.plays, 0)
  await player.command({ type: 'toggle' })
  assert.equal(player.playing, false)

  unlock()
  await start
  assert.equal(audio.plays, 0)
  assert.equal(audio.paused, true)
})
