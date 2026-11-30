import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import {
  PlaybackCountdown,
  type CountdownState,
} from '../src/features/player/countdown'
import { normalizePlaybackDelay } from '../shared/playback'
import {
  playbackPreferencesSchema,
  preferencesSchema,
  defaultPreferences,
} from '../shared/validation'
import { PreferenceStore } from '../electron/main/services/preferences'

function clock() {
  let now = 0
  const pending = new Set<() => void>()
  return {
    now: () => now,
    schedule: (callback: () => void) => {
      pending.add(callback)
      return () => {
        pending.delete(callback)
      }
    },
    advance: (milliseconds: number) => {
      now += milliseconds
      const callbacks = [...pending]
      pending.clear()
      callbacks.forEach((callback) => callback())
    },
    pending,
  }
}

test('countdown uses elapsed time, rounds remaining seconds up and starts exactly once after the deadline', () => {
  const time = clock()
  const states: (CountdownState | null)[] = []
  let starts = 0
  const timer = new PlaybackCountdown((state) => states.push(state), time)
  timer.start(3, () => {
    starts++
  })
  assert.deepEqual(states, [{ seconds: 3, remaining: 3 }])
  time.advance(999)
  assert.equal(starts, 0)
  assert.equal(states.length, 1)
  time.advance(1101)
  assert.deepEqual(states.at(-1), { seconds: 3, remaining: 1 })
  time.advance(899)
  assert.equal(starts, 0)
  time.advance(1)
  assert.equal(starts, 1)
  assert.equal(states.at(-1), null)
  assert.equal(timer.pending, false)
  time.advance(5000)
  assert.equal(starts, 1)
})

test('cancel, replacement, immediate playback and cleanup prevent stale callbacks from starting an older track', () => {
  const time = clock()
  const starts: string[] = []
  const timer = new PlaybackCountdown(() => {}, time)
  timer.start(2, () => starts.push('old'))
  const oldCallback = [...time.pending][0]
  timer.start(1, () => starts.push('new'))
  time.advance(1000)
  oldCallback()
  assert.deepEqual(starts, ['new'])
  timer.start(1, () => starts.push('cancelled'))
  const cancelled = [...time.pending][0]
  timer.cancel()
  time.advance(1000)
  cancelled()
  assert.deepEqual(starts, ['new'])
  timer.start(1, () => starts.push('replaced'))
  timer.start(0, () => starts.push('immediate'))
  time.advance(1000)
  assert.deepEqual(starts, ['new', 'immediate'])
  assert.equal(time.pending.size, 0)
})

test('timing preferences validate independently, persist, preserve settings on older updates and default to zero for old profiles', async () => {
  for (const field of ['startDelay', 'trackGap']) {
    for (const value of [-1, 121, 1.5, NaN, Infinity, '10'])
      assert.equal(
        playbackPreferencesSchema.safeParse({
          volume: 0.3,
          speed: 110,
          playbackMode: 'continuous',
          [field]: value,
        }).success,
        false,
      )
    for (const value of [0, 1, 120])
      assert.equal(
        playbackPreferencesSchema.safeParse({
          volume: 0.3,
          speed: 110,
          playbackMode: 'continuous',
          [field]: value,
        }).success,
        true,
      )
  }
  assert.equal(normalizePlaybackDelay(-5), 0)
  assert.equal(normalizePlaybackDelay(999), 120)
  assert.equal(normalizePlaybackDelay(3.2), 3)
  assert.equal(normalizePlaybackDelay(NaN), 0)
  const directory = await mkdtemp(path.join(tmpdir(), 'dance-timing-prefs-'))
  try {
    const store = new PreferenceStore(directory)
    await store.load()
    await store.updatePlayback({
      volume: 0.3,
      speed: 110,
      playbackMode: 'continuous',
      startDelay: 10,
      trackGap: 5,
      startDelayEnabled: true,
      trackGapEnabled: false,
    })
    await store.updatePlayback({
      volume: 0.6,
      speed: 125,
      playbackMode: 'repeat-track',
    })
    const reopened = new PreferenceStore(directory)
    await reopened.load()
    assert.equal(reopened.values.startDelay, 10)
    assert.equal(reopened.values.trackGap, 5)
    assert.equal(reopened.values.startDelayEnabled, true)
    assert.equal(reopened.values.trackGapEnabled, false)
    await reopened.updatePlayback({
      volume: 0.6,
      speed: 125,
      playbackMode: 'repeat-track',
      startDelayEnabled: false,
    })
    await reopened.load()
    assert.equal(reopened.values.startDelay, 10)
    assert.equal(reopened.values.trackGap, 5)
    assert.equal(reopened.values.startDelayEnabled, false)
    const { startDelay, trackGap, ...old } = reopened.values
    assert.equal(startDelay, 10)
    assert.equal(trackGap, 5)
    await writeFile(
      path.join(directory, 'preferences.json'),
      JSON.stringify(old),
    )
    await reopened.load()
    assert.deepEqual(reopened.values, { ...old, startDelay: 0, trackGap: 0 })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('timer switches migrate old nonzero delays as enabled, respect explicit off and reject non-boolean values', () => {
  const { startDelayEnabled, trackGapEnabled, ...old } = defaultPreferences
  assert.equal(startDelayEnabled, false)
  assert.equal(trackGapEnabled, false)
  const legacy = preferencesSchema.parse({
    ...old,
    startDelay: 10,
    trackGap: 5,
  })
  assert.equal(legacy.startDelayEnabled, true)
  assert.equal(legacy.trackGapEnabled, true)
  const disabled = preferencesSchema.parse({
    ...legacy,
    startDelayEnabled: false,
    trackGapEnabled: false,
  })
  assert.equal(disabled.startDelayEnabled, false)
  assert.equal(disabled.trackGapEnabled, false)
  assert.equal(disabled.startDelay, 10)
  assert.equal(disabled.trackGap, 5)
  const zero = preferencesSchema.parse(old)
  assert.equal(zero.startDelayEnabled, false)
  assert.equal(zero.trackGapEnabled, false)
  for (const key of ['startDelayEnabled', 'trackGapEnabled'])
    for (const value of [0, 1, 'true', 'false', null])
      assert.equal(
        playbackPreferencesSchema.safeParse({
          volume: 0.5,
          speed: 100,
          playbackMode: 'single',
          [key]: value,
        }).success,
        false,
      )
})

test('select-only preference defaults to immediate title playback and persists independently of timer settings and older updates', async () => {
  for (const value of [0, 1, 'true', 'false', null])
    assert.equal(
      playbackPreferencesSchema.safeParse({
        volume: 0.5,
        speed: 100,
        playbackMode: 'single',
        selectOnly: value,
      }).success,
      false,
    )
  const { selectOnly, ...old } = defaultPreferences
  assert.equal(selectOnly, false)
  assert.equal(preferencesSchema.parse(old).selectOnly, false)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-select-only-'))
  try {
    const store = new PreferenceStore(root)
    await store.load()
    await store.updatePlayback({
      volume: 0.4,
      speed: 110,
      playbackMode: 'continuous',
      startDelay: 3,
      trackGap: 2,
      startDelayEnabled: true,
      trackGapEnabled: false,
      selectOnly: true,
    })
    await store.updatePlayback({
      volume: 0.3,
      speed: 100,
      playbackMode: 'continuous',
    })
    const reopened = new PreferenceStore(root)
    await reopened.load()
    assert.equal(reopened.values.selectOnly, true)
    assert.equal(reopened.values.startDelay, 3)
    assert.equal(reopened.values.trackGap, 2)
    assert.equal(reopened.values.startDelayEnabled, true)
    assert.equal(reopened.values.trackGapEnabled, false)
    await reopened.updatePlayback({
      volume: 0.3,
      speed: 100,
      playbackMode: 'single',
      selectOnly: false,
    })
    await reopened.load()
    assert.equal(reopened.values.selectOnly, false)
    assert.equal(reopened.values.startDelay, 3)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
