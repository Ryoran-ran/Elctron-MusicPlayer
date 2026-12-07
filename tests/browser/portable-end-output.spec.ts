import { test, expect, webkit } from '@playwright/test'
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
      error: string | null
    }
  }
}

test('WebKit outputs decoded audio after repeated natural ends and selection of a different Blob with fade disabled', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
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
    await page.evaluate(() => {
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
          samples = rate * 1.2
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
            Math.sin((2 * Math.PI * frequency * i) / rate) * 16000,
            true,
          )
        blobs.set(name, new Blob([bytes], { type: 'audio/wav' }))
      }
      const player = new window.EndOutputModule.LocalPlayback(
        async (hash) => blobs.get(hash)!,
        (event) => {
          window.endOutput.records.push(event)
        },
      )
      window.endOutput = {
        player,
        ends: 0,
        records: [],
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
    })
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
