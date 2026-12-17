import { test, expect, webkit, type Page } from '@playwright/test'
import { build } from 'esbuild'
import type { LocalPlayback } from '../../portable/src/providers/local'

declare global {
  interface Window {
    EndOutputModule: { LocalPlayback: typeof LocalPlayback }
    endOutput: {
      player: LocalPlayback
      analyser?: AnalyserNode
      context?: AudioContext
      ends: number
      records: string[]
      prefetchedLoads: boolean[]
      error: string | null
      onsetSeconds?: number
      releaseLeadInRead?: () => void
      releaseOutput?: () => void
      leadInReadStarted?: boolean
    }
  }
}

async function preparePage(
  page: Page,
  seconds = 1.2,
  changeToneAt?: number,
  measureOnset = false,
) {
  const bundle = await build({
    entryPoints: ['portable/src/providers/local.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'EndOutputModule',
    write: false,
  })
  await page.setContent('<button id="A">A</button><button id="B">B</button>')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.evaluate(
    ({ seconds, changeToneAt, measureOnset }) => {
      // Measure the application's post-gain samples while routing the whole
      // test graph through a silent sink, so generated tones are not audible.
      const NativeOutput = AudioContext
      class TestOutput extends NativeOutput {
        private monitor: AnalyserNode
        constructor() {
          super()
          const mute = super.createGain()
          mute.gain.value = 0
          mute.connect(this.destination)
          Object.defineProperty(this, 'destination', { value: mute })
          this.monitor = this.createAnalyser()
          this.monitor.fftSize = 2048
          this.monitor.smoothingTimeConstant = 0
          this.monitor.connect(mute)
          if (measureOnset) {
            const capture = this.createScriptProcessor(256, 1, 1)
            this.monitor.connect(capture)
            capture.connect(mute)
            window.endOutput.onsetSeconds = 0
            capture.onaudioprocess = (event) => {
              const data = event.inputBuffer.getChannelData(0)
              const [first, later] = [330, 660].map((frequency) => {
                let sine = 0
                let cosine = 0
                for (let i = 0; i < data.length; i++) {
                  const phase = (2 * Math.PI * frequency * i) / this.sampleRate
                  sine += data[i] * Math.sin(phase)
                  cosine += data[i] * Math.cos(phase)
                }
                return sine ** 2 + cosine ** 2
              })
              if (first > 1 && first > later)
                window.endOutput.onsetSeconds! += data.length / this.sampleRate
            }
          }
          window.endOutput.analyser = this.monitor
          window.endOutput.context = this
        }
        createGain() {
          const gain = super.createGain()
          gain.connect(this.monitor)
          return gain
        }
      }
      window.AudioContext = TestOutput
      const blobs = new Map<string, Blob>()
      for (const [name, frequency] of [
        ['A', 330],
        ['B', 990],
      ] as const) {
        const rate = 48000,
          samples = rate * seconds
        const bytes = new ArrayBuffer(44 + samples * 2)
        const view = new DataView(bytes)
        const text = (offset: number, value: string) =>
          [...value].forEach((letter, i) =>
            view.setUint8(offset + i, letter.charCodeAt(0)),
          )
        text(0, 'RIFF')
        view.setUint32(4, bytes.byteLength - 8, true)
        text(8, 'WAVEfmt ')
        view.setUint32(16, 16, true)
        view.setUint16(20, 1, true)
        view.setUint16(22, 1, true)
        view.setUint32(24, rate, true)
        view.setUint32(28, rate * 2, true)
        view.setUint16(32, 2, true)
        view.setUint16(34, 16, true)
        text(36, 'data')
        view.setUint32(40, samples * 2, true)
        for (let i = 0; i < samples; i++)
          view.setInt16(
            44 + i * 2,
            Math.sin(
              (2 *
                Math.PI *
                (changeToneAt && i / rate >= changeToneAt ? 660 : frequency) *
                i) /
                rate,
            ) * 16000,
            true,
          )
        blobs.set(name, new Blob([bytes], { type: 'audio/wav' }))
      }
      const player = new window.EndOutputModule.LocalPlayback(
        async (hash) => blobs.get(hash)!,
        (event, _state, detail) => {
          window.endOutput.records.push(event)
          if (event === 'load-ready')
            window.endOutput.prefetchedLoads.push(
              (detail as { prefetched: boolean }).prefetched,
            )
        },
      )
      window.endOutput = {
        player,
        ends: 0,
        records: [],
        prefetchedLoads: [],
        error: null,
      }
      player.audio.addEventListener('ended', () => window.endOutput.ends++)
      for (const name of ['A', 'B']) {
        document.getElementById(name)!.onclick = () => {
          void player
            .select(
              {
                key: name,
                hash: name,
                title: name,
                album: 'test',
                bytes: blobs.get(name)!.size,
                mime: 'audio/wav',
                savedAt: '',
              },
              undefined,
              null,
              true,
            )
            .catch((error) => {
              window.endOutput.error = String(error)
            })
        }
      }
    },
    { seconds, changeToneAt, measureOnset },
  )
}

test('WebKit preserves the opening tone and omits the lead-in from the track timeline', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 2, 0.16, true)
    await page.locator('#A').click()
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.duration))
      .toBeCloseTo(2, 2)
    await expect
      .poll(() => page.evaluate(() => window.endOutput.onsetSeconds))
      .toBeGreaterThan(0.13)
    const position = await page.evaluate(async () => {
      const { player } = window.endOutput
      await player.command({ type: 'toggle' })
      await player.command({ type: 'seek', seconds: 1 })
      const seconds = {
        logical: player.position,
        raw: player.audio.currentTime,
        duration: player.audio.duration,
      }
      player.dispose()
      return seconds
    })
    expect(position.logical).toBeCloseTo(1, 2)
    expect(position.raw).toBeCloseTo(1.1, 2)
    expect(position.duration).toBeCloseTo(2.1, 2)
  } finally {
    await browser.close()
  }
})

test('WebKit can skip and restore lead-in preparation on the next track load', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 10)
    const playback = () =>
      page.evaluate(() => window.endOutput.player.diagnosticSnapshot())
    await page.locator('#A').click()
    await expect.poll(playback).toMatchObject({
      audio: { paused: false, leadInSeconds: 0.1, leadInEnabled: true },
    })

    await page.evaluate(() => window.endOutput.player.setLeadInEnabled(false))
    expect(await playback()).toMatchObject({
      audio: { paused: false, leadInSeconds: 0.1, leadInEnabled: false },
    })
    await page.locator('#A').click()
    await expect.poll(playback).toMatchObject({
      audio: { paused: false, leadInSeconds: 0, leadInEnabled: false },
    })

    await page.evaluate(() => window.endOutput.player.setLeadInEnabled(true))
    await page.locator('#A').click()
    await expect.poll(playback).toMatchObject({
      audio: { paused: false, leadInSeconds: 0.1, leadInEnabled: true },
    })
  } finally {
    await browser.close()
  }
})

test('WebKit prepares the local track while audio output is still starting', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 2)
    await page.evaluate(() => {
      const { player } = window.endOutput
      const prepare = player.prepareOutput.bind(player)
      player.prepareOutput = () =>
        Promise.all([
          prepare(),
          new Promise<void>((resolve) => {
            window.endOutput.releaseOutput = resolve
          }),
        ]).then(() => {})
      const read = Blob.prototype.arrayBuffer
      Blob.prototype.arrayBuffer = function () {
        Blob.prototype.arrayBuffer = read
        window.endOutput.leadInReadStarted = true
        return read.call(this)
      }
    })
    await page.locator('#A').click()
    await expect
      .poll(() => page.evaluate(() => window.endOutput.leadInReadStarted))
      .toBe(true)
    expect(
      await page.evaluate(() => window.endOutput.player.audio.paused),
    ).toBe(true)
    await page.evaluate(() => window.endOutput.releaseOutput!())
    await expect
      .poll(() =>
        page.evaluate(() => window.endOutput.player.diagnosticSnapshot()),
      )
      .toMatchObject({ audio: { paused: false, leadInSeconds: 0.1 } })
  } finally {
    await browser.close()
  }
})

test('a rapid WebKit selection prepares the latest track without dropping its lead-in', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 2)
    await page.evaluate(() => {
      const read = Blob.prototype.arrayBuffer
      Blob.prototype.arrayBuffer = function () {
        Blob.prototype.arrayBuffer = read
        return new Promise((resolve) => {
          window.endOutput.releaseLeadInRead = () => resolve(read.call(this))
        })
      }
    })
    await page.locator('#A').click()
    await page.waitForFunction(() => !!window.endOutput.releaseLeadInRead)
    await page.locator('#B').click()
    expect(
      await page.evaluate(() => {
        const { player } = window.endOutput
        return [player.track?.key, player.loadingTrack, player.playing]
      }),
    ).toEqual(['B', true, false])
    await page.evaluate(() => window.endOutput.releaseLeadInRead!())
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.audio.paused))
      .toBe(false)
    const playback = await page.evaluate(() => ({
      state: window.endOutput.player.diagnosticSnapshot(),
      plays: window.endOutput.records.filter(
        (event) => event === 'play-request',
      ),
    }))
    expect(playback.state).toMatchObject({
      track: { hash: 'B' },
      audio: { leadInSeconds: 0.1 },
    })
    expect(playback.plays).toHaveLength(1)
  } finally {
    await browser.close()
  }
})

test('local mute silences the Web Audio output even when the media element ignores mute', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 20)
    await page.evaluate(() => {
      // Model a media element whose mute property has no effect on the audio
      // delivered to MediaElementAudioSourceNode.
      Object.defineProperty(window.endOutput.player.audio, 'muted', {
        get: () => false,
        set: () => {},
      })
    })
    await page.locator('#A').click()
    await page.evaluate(() =>
      window.endOutput.player.command({ type: 'volume', value: 0.4 }),
    )
    const reading = () =>
      page.evaluate(() => {
        const state = window.endOutput.player.incidentSnapshot()
        return 'signal' in state ? state.signal?.lastPlaying : null
      })
    const level = async () => (await reading())?.output.rms ?? -1
    await expect.poll(level).toBeGreaterThan(0.05)
    const before = (await reading())!
    await page.evaluate(() =>
      window.endOutput.player.command({ type: 'muted', value: true }),
    )
    await expect.poll(level).toBe(0)
    await expect
      .poll(async () => (await reading())?.mediaTime)
      .toBeGreaterThan(before.mediaTime)
    const muted = (await reading())!
    expect(muted.input.rms).toBeGreaterThan(0.05)
    expect(muted.volume).toBe(0.4)
    expect(muted.muted).toBe(true)
    await page.evaluate(() =>
      window.endOutput.player.command({ type: 'muted', value: false }),
    )
    // The analyser initially still contains samples from the muted window.
    await expect
      .poll(async () => {
        const sample = await reading()
        return sample && sample.output.rms > 0.05
          ? sample.output.rms / sample.input.rms
          : 0
      })
      .toBeCloseTo(0.4, 1)
    const restored = (await reading())!
    expect(restored.mediaTime).toBeGreaterThanOrEqual(muted.mediaTime)
    expect(restored.sourceRevision).toBe(before.sourceRevision)
    await page.evaluate(() => window.endOutput.player.dispose())
  } finally {
    await browser.close()
  }
})

test('WebKit keeps output and position through unrelated deletion while clearing a deleted current track', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 20)
    await page.locator('#A').click()
    const state = () =>
      page.evaluate(() => {
        const { player, analyser, context } = window.endOutput
        const samples = new Float32Array(analyser!.fftSize)
        analyser!.getFloatTimeDomainData(samples)
        return {
          track: player.track?.key,
          position: player.position,
          outputTime: context!.currentTime,
          src: player.audio.src,
          playing: player.playing,
          rate: player.audio.playbackRate,
          rms: Math.sqrt(
            samples.reduce((sum, value) => sum + value ** 2, 0) /
              samples.length,
          ),
        }
      })
    const outputLevel = async () => (await state()).rms
    await expect.poll(outputLevel).toBeGreaterThan(0.05)
    await page.evaluate(async () => {
      const { player } = window.endOutput
      await player.command({ type: 'volume', value: 0.5 })
      await player.command({ type: 'speed', value: 110 })
    })
    const before = await state()
    await page.evaluate(() => {
      const { player } = window.endOutput
      player.discardDeletedSelection(['B'])
      player.reconcile([player.track!])
    })
    await expect
      .poll(async () => (await state()).position)
      .toBeGreaterThan(before.position + 0.15)
    const after = await state()
    expect(after.outputTime).toBeGreaterThan(before.outputTime)
    expect(after.rms).toBeGreaterThan(0.05)
    expect(after.src).toBe(before.src)
    expect(after.rate).toBe(1.1)
    await page.evaluate(async () => {
      const { player } = window.endOutput
      await player.command({ type: 'toggle' })
      player.discardDeletedSelection(['B'])
      player.reconcile([player.track!])
    })
    const paused = await state()
    expect(paused.playing).toBe(false)
    expect(paused.position).toBeGreaterThanOrEqual(after.position)
    await page.evaluate(() =>
      window.endOutput.player.command({ type: 'toggle' }),
    )
    await expect.poll(outputLevel).toBeGreaterThan(0.05)
    expect((await state()).position).toBeGreaterThanOrEqual(paused.position)
    await page.evaluate(() =>
      window.endOutput.player.discardDeletedSelection(['A']),
    )
    await expect.poll(outputLevel).toBe(0)
    expect(await state()).toMatchObject({
      playing: false,
      position: 0,
      src: '',
    })
    await page.locator('#B').click()
    await expect.poll(outputLevel).toBeGreaterThan(0.05)
    expect((await state()).track).toBe('B')
    await page.evaluate(() => window.endOutput.player.dispose())
  } finally {
    await browser.close()
  }
})

test('WebKit resumes a paused track and its suspended output from one tap at the retained position twice', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 20)
    await page.evaluate(() => {
      const button = document.createElement('button')
      button.textContent = 'Resume'
      button.onclick = () =>
        void window.endOutput.player.command({ type: 'toggle' })
      document.body.append(button)
    })
    await page.locator('#A').click()
    const read = () =>
      page.evaluate(() => {
        const { player, context, analyser } = window.endOutput
        const bins = new Float32Array(analyser!.frequencyBinCount)
        analyser!.getFloatFrequencyData(bins)
        return {
          position: player.position,
          outputTime: context!.currentTime,
          level:
            bins[Math.round((330 * analyser!.fftSize) / context!.sampleRate)],
          playing: player.playing,
          status: player.recoveryStatus(),
        }
      })
    await expect.poll(async () => (await read()).level).toBeGreaterThan(-50)
    for (let iteration = 0; iteration < 2; iteration++) {
      const before = await page.evaluate(async () => {
        const { player, context } = window.endOutput
        player.audio.pause()
        await context!.suspend()
        document.dispatchEvent(new Event('visibilitychange'))
        return { position: player.position, outputTime: context!.currentTime }
      })
      expect(await read()).toMatchObject({
        ...before,
        playing: false,
        status: null,
      })
      await page.getByRole('button', { name: 'Resume' }).click()
      await expect
        .poll(async () => {
          const after = await read()
          return after.playing &&
            after.status === null &&
            after.position > before.position &&
            after.outputTime > before.outputTime
            ? after.level
            : -Infinity
        })
        .toBeGreaterThan(-50)
    }
    expect(
      await page.evaluate(() => {
        const { records } = window.endOutput
        return records.filter((event) => event === 'output-graph-connected')
          .length
      }),
    ).toBe(1)
    await page.evaluate(() => window.endOutput.player.dispose())
  } finally {
    await browser.close()
  }
})

test('WebKit recreates a frozen output and emits the actual audio at the recovered position', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 20, 4)
    await page.locator('#A').click()
    await expect
      .poll(() =>
        page.evaluate(() => window.endOutput.player.audio.currentTime),
      )
      .toBeGreaterThan(0.2)
    const original = await page.evaluateHandle(
      () => window.endOutput.player.audio,
    )
    await page.evaluate(() => {
      Object.defineProperty(window.endOutput.context!, 'currentTime', {
        value: 1011.48,
      })
    })
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            window.endOutput.records.includes('output-recovery-succeeded'),
          ),
        { timeout: 12000 },
      )
      .toBe(true)
    expect(
      await original.evaluate(
        (audio) => audio.paused && !audio.hasAttribute('src'),
      ),
    ).toBe(true)
    const state = await page.evaluate(() => {
      const { player, analyser, context, records } = window.endOutput
      const bins = new Float32Array(analyser!.frequencyBinCount)
      analyser!.getFloatFrequencyData(bins)
      let peak = 1
      for (let index = 2; index < bins.length; index++)
        if (bins[index] > bins[peak]) peak = index
      return {
        track: player.track?.key,
        position: player.position,
        frequency: (peak * context!.sampleRate) / analyser!.fftSize,
        level: bins[peak],
        connections: records.filter(
          (event) => event === 'output-graph-connected',
        ).length,
      }
    })
    expect(state.track).toBe('A')
    expect(state.position).toBeGreaterThan(4)
    expect(state.position).toBeLessThan(12)
    expect(Math.abs(state.frequency - 660)).toBeLessThan(40)
    expect(state.level).toBeGreaterThan(-50)
    expect(state.connections).toBe(2)
    await page.evaluate(() => window.endOutput.player.dispose())
  } finally {
    await browser.close()
  }
})

test('WebKit outputs decoded audio after repeated natural ends and selection of a different Blob with fade disabled', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page)
    for (let index = 0; index < 12; index++) {
      const name = index % 2 ? 'B' : 'A'
      await page.locator(`#${name}`).click()
      await expect
        .poll(() => page.evaluate(() => window.endOutput.player.track?.key))
        .toBe(name)
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const { analyser, context } = window.endOutput
              if (!analyser || !context) return 10000
              const bins = new Float32Array(analyser.frequencyBinCount)
              analyser.getFloatFrequencyData(bins)
              let peak = 1
              for (let bin = 2; bin < bins.length; bin++)
                if (bins[bin] > bins[peak]) peak = bin
              const expected =
                window.endOutput.player.track?.key === 'A' ? 330 : 990
              return bins[peak] > -50
                ? Math.abs(
                    (peak * context.sampleRate) / analyser.fftSize - expected,
                  )
                : 10000
            }),
          { timeout: 1000, intervals: [50] },
        )
        .toBeLessThan(40)
      expect(await page.evaluate(() => window.endOutput.error)).toBeNull()
      const measured = await page.evaluate(() => {
        const snapshot = window.endOutput.player.incidentSnapshot()
        return 'signal' in snapshot ? snapshot.signal?.lastPlaying : null
      })
      expect(measured?.observation).toBe('signal-present')
      expect(measured!.input.rms).toBeGreaterThan(0.05)
      expect(measured!.output.rms).toBeGreaterThan(0.05)
      expect(
        await page.evaluate(
          () => window.endOutput.player.settings.fadeOutEnabled,
        ),
      ).toBe(false)
      await expect
        .poll(() => page.evaluate(() => window.endOutput.ends))
        .toBe(index + 1)
      expect(await page.evaluate(() => window.endOutput.player.playing)).toBe(
        false,
      )
    }
    expect(
      await page.evaluate(() =>
        window.endOutput.records.includes('play-resolved'),
      ),
    ).toBe(true)
    await page.evaluate(() => window.endOutput.player.dispose())
  } finally {
    await browser.close()
  }
})

for (const mode of [
  'single',
  'continuous',
  'repeat-track',
  'repeat-album',
] as const) {
  test(`WebKit signal diagnostics preserve timed fade completion, gain restoration and delayed ${mode} playback`, async () => {
    const browser = await webkit.launch()
    try {
      const page = await browser.newPage()
      await preparePage(page, 12)
      await page.evaluate(async (mode) => {
        const player = window.endOutput.player
        player.settings = {
          ...player.settings,
          mode,
          selectOnly: true,
          startDelayEnabled: true,
          startDelay: 1,
          trackGapEnabled: true,
          trackGap: 1,
          fadeOutEnabled: true,
          fadeOutAfter: 1,
        }
        await player.command({ type: 'volume', value: 0.4 })
        await player.command({ type: 'speed', value: 105 })
      }, mode)
      await page.locator(mode === 'repeat-album' ? '#B' : '#A').click()
      await expect
        .poll(() => page.evaluate(() => window.endOutput.player.waiting))
        .toBe(1)
      await expect
        .poll(() => page.evaluate(() => window.endOutput.player.audio.paused))
        .toBe(false)
      await page.evaluate(() => {
        const player = window.endOutput.player
        player.updateContext({
          id: 'single',
          items: ['A', 'B'].map((key) => ({
            entryId: null,
            track: {
              key,
              hash: key,
              title: key,
              album: 'test',
              bytes: 0,
              mime: 'audio/wav',
              savedAt: '',
            },
          })),
        })
      })
      const identity = await page.evaluate(() => {
        const state = window.endOutput.player.diagnosticSnapshot()
        return 'output' in state ? [state.audioId, state.output?.id] : []
      })
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const state = window.endOutput.player.diagnosticSnapshot()
              return (
                'fadeSettling' in state &&
                state.fadeSettling &&
                state.output?.gain === 0 &&
                state.audio.paused
              )
            }),
          { timeout: 7000, intervals: [20] },
        )
        .toBe(true)
      if (mode === 'single') {
        await expect
          .poll(() =>
            page.evaluate(() => {
              const state = window.endOutput.player.diagnosticSnapshot()
              return (
                'fadeSettling' in state &&
                !state.fadeSettling &&
                Math.abs((state.output?.gain ?? 0) - 0.4) < 0.00001 &&
                state.audio.paused
              )
            }),
          )
          .toBe(true)
      } else {
        await expect
          .poll(() => page.evaluate(() => window.endOutput.player.waiting))
          .toBe(1)
        await expect
          .poll(() => page.evaluate(() => window.endOutput.player.audio.paused))
          .toBe(false)
        expect(
          await page.evaluate(() => window.endOutput.player.track?.key),
        ).toBe(mode === 'continuous' ? 'B' : 'A')
        expect(
          await page.evaluate(() => window.endOutput.prefetchedLoads),
        ).toEqual([false, mode === 'continuous'])
        // play() unpauses the element before its first decoded samples reach
        // the analyser. Wait for a real signal, not just paused=false.
        await expect
          .poll(
            async () =>
              page.evaluate(() => {
                const state = window.endOutput.player.incidentSnapshot()
                return 'signal' in state
                  ? state.signal?.lastPlaying?.observation
                  : null
              }),
            { timeout: 900, intervals: [30] },
          )
          .toBe('signal-present')
        const measured = await page.evaluate(() =>
          window.endOutput.player.incidentSnapshot(),
        )
        expect(measured).toMatchObject({
          output: { id: identity[1] },
          audioId: identity[0],
          audio: {
            paused: false,
            leadInSeconds: 0.1,
            preservesPitch: true,
            defaultPlaybackRate: 1.05,
          },
          signal: {
            available: true,
            sameSource: true,
            lastPlaying: { observation: 'signal-present' },
          },
        })
        if ('signal' in measured) {
          expect(measured.output!.gain).toBeCloseTo(0.4, 5)
          const reading = measured.signal!.lastPlaying!
          expect(reading.output.rms / reading.input.rms).toBeCloseTo(0.4, 1)
        }
      }
      expect(
        await page.evaluate(() =>
          window.endOutput.records.includes('output-signal'),
        ),
      ).toBe(true)
      expect(
        await page.evaluate(
          () =>
            window.endOutput.records.filter(
              (event) => event === 'output-graph-connected',
            ).length,
        ),
      ).toBe(1)
      await page.evaluate(async () => {
        await window.endOutput.player.command({ type: 'stop' })
        window.endOutput.player.dispose()
      })
    } finally {
      await browser.close()
    }
  })
}

test('WebKit direct playback works with blocked Web Audio and keeps a single media element', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 3)
    await page.evaluate(() => {
      const { player, records } = window.endOutput
      const blocked = class {
        constructor() {
          records.push('unexpected-context')
          throw new Error('Web Audio disabled')
        }
      }
      Object.assign(window, {
        AudioContext: blocked,
        OfflineAudioContext: blocked,
      })
      player.initializeEngine('direct', 0.4, true)
      document.body.append(player.audio)
    })
    await page.locator('#A').click()
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.position))
      .toBeGreaterThan(0.1)
    await page.evaluate(async () => {
      const { player } = window.endOutput
      await player.command({ type: 'seek', seconds: 1.5 })
      player.incidentSnapshot()
      player.recoverOutput()
    })
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.position))
      .toBeGreaterThan(1.55)
    await page.locator('#B').click()
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.track?.key))
      .toBe('B')
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.position))
      .toBeGreaterThan(0.1)
    const result = await page.evaluate(() => {
      const { player, records, error } = window.endOutput
      player.stop()
      return {
        paused: player.audio.paused,
        position: player.position,
        muted: player.audio.muted,
        attempted: records.includes('unexpected-context'),
        error,
      }
    })
    expect(result).toEqual({
      paused: true,
      position: 0,
      muted: true,
      attempted: false,
      error: null,
    })
    await expect(page.locator('audio')).toHaveCount(1)
  } finally {
    await browser.close()
  }
})

test('WebKit replaces the bridged element and padded source on a paused engine switch', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 4)
    await page.evaluate(() => {
      const { player } = window.endOutput
      player.initializeEngine('webAudio', 0.25, true)
      player.setLeadInEnabled(true)
      document.body.append(player.audio)
    })
    await page.locator('#A').click()
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.position))
      .toBeGreaterThan(0.1)
    const result = await page.evaluate(async () => {
      const { player } = window.endOutput
      const previous = player.audio
      await player.command({ type: 'toggle' })
      await player.switchEngine(
        'direct',
        player.settings,
        true,
        async () => {},
        async () => {},
        new AbortController().signal,
      )
      const snapshot = player.diagnosticSnapshot()
      return {
        replaced:
          !previous.isConnected &&
          !previous.getAttribute('src') &&
          player.audio.isConnected,
        padding: 'audio' in snapshot ? snapshot.audio.leadInSeconds : null,
        paused: player.audio.paused,
        position: player.position,
        muted: player.audio.muted,
      }
    })
    expect(result).toEqual({
      replaced: true,
      padding: 0,
      paused: true,
      position: 0,
      muted: true,
    })
    // AudioContext.close() releases the disconnected graph asynchronously.
    await expect
      .poll(() => page.evaluate(() => window.endOutput.context?.state))
      .toBe('closed')
    await expect(page.locator('audio')).toHaveCount(1)
    await page.evaluate(() =>
      window.endOutput.player.command({ type: 'toggle' }),
    )
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.position))
      .toBeGreaterThan(0.1)
  } finally {
    await browser.close()
  }
})

test('WebKit renews stopped output after a simulated 30-minute absence and waits for a tap', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await preparePage(page, 6)
    await page.locator('#A').click()
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.position))
      .toBeGreaterThan(0.1)
    await page.evaluate(() => window.endOutput.player.stop())
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.canSwitchEngine))
      .toBe(true)
    const old = await page.evaluateHandle(() => window.endOutput.context!)
    await page.evaluate(() => {
      const { player } = window.endOutput
      const now = Date.now
      const visibility = (value: string) => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value,
        })
        document.dispatchEvent(new Event('visibilitychange'))
      }
      visibility('hidden')
      Date.now = () => now() + 30 * 60 * 1000
      visibility('visible')
      Date.now = now
      Reflect.deleteProperty(document, 'visibilityState')
      document.getElementById('A')!.onclick = () =>
        void player.command({ type: 'toggle' })
    })
    await expect.poll(() => old.evaluate((ctx) => ctx.state)).toBe('closed')
    expect(
      await page.evaluate(() => {
        const { player, records } = window.endOutput
        return {
          key: player.track?.key,
          position: player.position,
          paused: player.audio.paused,
          outputs: records.filter((e) => e === 'output-created').length,
          resets: records.filter((e) => e === 'idle-output-refreshed').length,
        }
      }),
    ).toEqual({ key: 'A', position: 0, paused: true, outputs: 1, resets: 1 })
    await page.locator('#A').click()
    await expect
      .poll(() => page.evaluate(() => window.endOutput.player.position))
      .toBeGreaterThan(0.1)
    expect(
      await page.evaluate(
        () =>
          window.endOutput.records.filter((e) => e === 'output-created').length,
      ),
    ).toBe(2)
  } finally {
    await browser.close()
  }
})
