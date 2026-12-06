import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  LocalPlayback,
  type LocalPlaybackContext,
} from '../portable/src/providers/local'
import type { SavedTrack } from '../portable/src/storage/library'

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

test('local playback invalidates older media loads and does not start a cancelled selection', async (t) => {
  let resolveA!: (blob: Blob) => void
  const pending = new Promise<Blob>((resolve) => {
    resolveA = resolve
  })
  const { player, audio } = setup(t, async (hash?: string) =>
    hash === 'A' ? pending : new Blob(['B']),
  )
  const older = player.select(tracks[0], context, null, true)
  await player.select(tracks[1], context)
  resolveA(new Blob(['A']))
  await older
  assert.equal(player.track?.key, 'B')
  assert.equal(audio.plays, 0)
  let resolveC!: (blob: Blob) => void
  const pendingC = new Promise<Blob>((resolve) => {
    resolveC = resolve
  })
  const cancelled = new LocalPlayback(async () => pendingC)
  const selection = cancelled.select(tracks[2], context, null, true)
  cancelled.stop()
  resolveC(new Blob(['C']))
  await selection
  assert.equal(cancelled.track, null)
  assert.equal((cancelled.audio as unknown as TestAudio).plays, 0)
  cancelled.dispose()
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
  await player.command({ type: 'muted', value: true })
  assert.equal(audio.muted, true)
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
