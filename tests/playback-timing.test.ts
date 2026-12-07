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
import {
  TimedFade,
  type TimedFadeState,
} from '../src/features/player/timedFade'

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

test('timed fade counts only active playback, freezes the wait and gain on pause, then fades over three seconds and completes once', () => {
  const time = clock()
  const gains: number[] = []
  const states: (TimedFadeState | null)[] = []
  let finished = 0
  const fade = new TimedFade(
    (gain) => gains.push(gain),
    (state) => states.push(state),
    () => {
      finished++
    },
    time,
  )
  fade.arm(2)
  time.advance(5000)
  assert.deepEqual(states.at(-1), { phase: 'waiting', remaining: 2 })
  fade.resume()
  time.advance(500)
  assert.equal(fade.pause(), false)
  time.advance(10000)
  assert.equal(finished, 0)
  assert.equal(fade.gain, 1)
  fade.resume()
  time.advance(1500)
  assert.deepEqual(states.at(-1), { phase: 'fading', remaining: 3 })
  time.advance(1500)
  assert.equal(fade.gain, 0.5)
  assert.equal(fade.pause(), true)
  time.advance(9000)
  assert.equal(fade.gain, 0.5)
  assert.equal(finished, 0)
  fade.resume()
  time.advance(1499)
  assert.equal(finished, 0)
  time.advance(1)
  assert.equal(finished, 0)
  assert.equal(fade.gain, 0)
  assert.equal(fade.settling, true)
  time.advance(499)
  assert.equal(finished, 0)
  time.advance(1)
  assert.equal(finished, 1)
  assert.equal(states.at(-1), null)
  time.advance(5000)
  assert.equal(finished, 1)
  fade.cancel()
  assert.equal(gains.at(-1), 1)
})

test('timed fade cancels stale ticks across pause/resume, track changes and cancellation without attenuating or stopping a newer track', () => {
  const time = clock()
  let finished = 0
  const fade = new TimedFade(
    () => {},
    () => {},
    () => {
      finished++
    },
    time,
  )
  fade.arm(1)
  fade.resume()
  const pausedTick = [...time.pending][0]
  time.advance(500)
  fade.pause()
  fade.resume()
  pausedTick()
  assert.equal(time.pending.size, 1)
  const replacedTick = [...time.pending][0]
  fade.arm(10)
  fade.resume()
  replacedTick()
  time.advance(4000)
  assert.equal(fade.gain, 1)
  assert.equal(finished, 0)
  const cancelledTick = [...time.pending][0]
  fade.cancel()
  cancelledTick()
  time.advance(20000)
  assert.equal(time.pending.size, 0)
  assert.equal(fade.gain, 1)
  assert.equal(finished, 0)
})

test('fade pauses at zero gain, waits 500 ms and restores gain only after the handoff', () => {
  const time = clock()
  let finished = 0
  let silenced = 0
  const fade = new TimedFade(
    () => {},
    () => {},
    () => {
      finished++
      fade.cancel()
    },
    time,
    () => {
      silenced++
      fade.pause()
      fade.resume()
    },
  )
  fade.arm(1)
  fade.resume()
  time.advance(4200)
  assert.equal(fade.pause(), true)
  assert.equal(silenced, 1)
  assert.equal(finished, 0)
  assert.equal(fade.gain, 0)
  time.advance(500)
  assert.equal(finished, 1)
  assert.equal(fade.gain, 1)
  fade.resume()
  assert.equal(finished, 1)
})

test('cancelling or replacing the silent handoff discards even an already queued completion', () => {
  const time = clock()
  let completed = 0
  const fade = new TimedFade(
    () => {},
    () => {},
    () => {
      completed++
    },
    time,
  )
  fade.arm(1)
  fade.resume()
  time.advance(4000)
  const stale = [...time.pending][0]
  fade.cancel()
  time.advance(500)
  stale()
  assert.equal(completed, 0)
  fade.arm(1)
  fade.resume()
  time.advance(4000)
  const replaced = [...time.pending][0]
  fade.arm(10)
  fade.resume()
  time.advance(500)
  replaced()
  assert.equal(completed, 0)
  assert.equal(fade.gain, 1)
})

test('fade settings validate, retain other old preferences, persist independently and keep the seconds when disabled', async () => {
  for (const fadeOutAfter of [0, -1, 7201, 1.5, NaN, Infinity, '90'])
    assert.equal(
      playbackPreferencesSchema.safeParse({
        volume: 0.5,
        speed: 100,
        playbackMode: 'single',
        fadeOutAfter,
      }).success,
      false,
    )
  for (const fadeOutAfter of [1, 90, 7200])
    assert.equal(
      playbackPreferencesSchema.safeParse({
        volume: 0.5,
        speed: 100,
        playbackMode: 'single',
        fadeOutAfter,
      }).success,
      true,
    )
  for (const fadeOutEnabled of [0, 1, 'true', null])
    assert.equal(
      playbackPreferencesSchema.safeParse({
        volume: 0.5,
        speed: 100,
        playbackMode: 'single',
        fadeOutEnabled,
      }).success,
      false,
    )
  const { fadeOutEnabled, fadeOutAfter, ...old } = defaultPreferences
  assert.equal(fadeOutEnabled, false)
  assert.equal(fadeOutAfter, 120)
  assert.deepEqual(preferencesSchema.parse(old), defaultPreferences)
  const root = await mkdtemp(path.join(tmpdir(), 'dance-fade-prefs-'))
  try {
    const store = new PreferenceStore(root)
    await store.load()
    await store.updatePlayback({
      volume: 0.6,
      speed: 110,
      playbackMode: 'continuous',
      fadeOutEnabled: true,
      fadeOutAfter: 93,
    })
    await store.updatePlayback({
      volume: 0.4,
      speed: 100,
      playbackMode: 'single',
    })
    const reopened = new PreferenceStore(root)
    await reopened.load()
    assert.equal(reopened.values.fadeOutEnabled, true)
    assert.equal(reopened.values.fadeOutAfter, 93)
    await reopened.updatePlayback({
      volume: 0.4,
      speed: 100,
      playbackMode: 'single',
      fadeOutEnabled: false,
    })
    await reopened.load()
    assert.equal(reopened.values.fadeOutEnabled, false)
    assert.equal(reopened.values.fadeOutAfter, 93)
    assert.equal(reopened.values.volume, 0.4)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
