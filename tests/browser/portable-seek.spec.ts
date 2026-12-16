import { test, expect, webkit } from '@playwright/test'
import { build } from 'esbuild'
import type { LocalPlayback } from '../../portable/src/providers/local'

declare global {
  interface Window {
    LocalSeekTest: { LocalPlayback: typeof LocalPlayback }
    seekTest: {
      player: LocalPlayback
      analyser: AnalyserNode
      context: AudioContext
      ready: boolean
      error: string | null
    }
  }
}

// Check the samples emitted by Web Audio, not just audio.currentTime: WebKit
// can report a new position while still delivering audio from the old one.
test('WebKit emits the requested audio after one seek or stop, preserving pause, speed and volume', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    const bundle = await build({
      entryPoints: ['portable/src/providers/local.ts'],
      bundle: true,
      platform: 'browser',
      format: 'iife',
      globalName: 'LocalSeekTest',
      write: false,
    })
    await page.setContent(
      '<button id="start">start</button><button id="play">play</button><button id="pause">pause</button><button id="stop">stop</button><button id="seek">seek</button>',
    )
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.evaluate(() => {
      const original = AudioContext.prototype.createMediaElementSource
      AudioContext.prototype.createMediaElementSource = function (audio) {
        const source = original.call(this, audio)
        const analyser = this.createAnalyser()
        analyser.fftSize = 2048
        analyser.smoothingTimeConstant = 0
        const silent = this.createGain()
        silent.gain.value = 0
        source.connect(analyser)
        analyser.connect(silent)
        silent.connect(this.destination)
        window.seekTest.analyser = analyser
        window.seekTest.context = this
        return source
      }
      const rate = 48000,
        samples = rate * 30
      const bytes = new ArrayBuffer(44 + samples * 2),
        view = new DataView(bytes)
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
      for (let i = 0; i < samples; i++) {
        const frequency = i < rate * 5 ? 330 : i < rate * 15 ? 990 : 1980
        view.setInt16(
          44 + i * 2,
          Math.sin((2 * Math.PI * frequency * i) / rate) * 16000,
          true,
        )
      }
      const blob = new Blob([bytes], { type: 'audio/wav' })
      const player = new window.LocalSeekTest.LocalPlayback(async () => blob)
      // Both the application's output and the independent analysis branch are
      // silent. The analyser still receives the source's real decoded samples.
      window.seekTest = {
        player,
        ready: false,
        error: null,
      } as Window['seekTest']
      const run = (id: string, action: () => Promise<unknown> | void) => {
        document.getElementById(id)!.onclick = () => {
          window.seekTest.ready = false
          void Promise.resolve()
            .then(action)
            .then(() => {
              window.seekTest.ready = true
            })
            .catch((error) => {
              window.seekTest.error = String(error)
            })
        }
      }
      run('start', async () => {
        await player.command({ type: 'volume', value: 0 })
        await player.select(
          {
            key: 'tone',
            hash: 'tone',
            title: 'tone',
            album: 'test',
            bytes: blob.size,
            mime: 'audio/wav',
            savedAt: '',
          },
          undefined,
          null,
          true,
        )
      })
      run('seek', () => player.command({ type: 'seek', seconds: 8 }))
      run('pause', () => player.command({ type: 'toggle' }))
      run('play', () => player.command({ type: 'toggle' }))
      run('stop', () => player.command({ type: 'stop' }))
    })
    const click = async (id: string) => {
      await page.locator(`#${id}`).click()
      await expect
        .poll(() => page.evaluate(() => window.seekTest.error))
        .toBeNull()
      await page.waitForFunction(
        () => window.seekTest.ready || window.seekTest.error !== null,
      )
      expect(await page.evaluate(() => window.seekTest.error)).toBeNull()
    }
    const audible = async (frequency: number) => {
      const values = await page.evaluate(async () => {
        const { analyser, context } = window.seekTest
        const frequencies: number[] = []
        for (let i = 0; i < 16; i++) {
          await new Promise((resolve) => setTimeout(resolve, 50))
          const data = new Float32Array(analyser.frequencyBinCount)
          analyser.getFloatFrequencyData(data)
          let peak = 1
          for (let bin = 2; bin < data.length; bin++)
            if (data[bin] > data[peak]) peak = bin
          if (data[peak] > -50)
            frequencies.push((peak * context.sampleRate) / analyser.fftSize)
        }
        return frequencies
      })
      expect(values.length).toBeGreaterThan(2)
      expect(
        values.every((value) => Math.abs(value - frequency) < 40),
        JSON.stringify(values),
      ).toBe(true)
    }
    await click('start')
    await audible(330)
    await click('seek')
    await audible(990)
    await click('pause')
    await click('seek')
    expect(await page.evaluate(() => window.seekTest.player.audio.paused)).toBe(
      true,
    )
    await click('play')
    await audible(990)
    await click('stop')
    expect(await page.evaluate(() => window.seekTest.player.position)).toBe(0)
    await click('play')
    await audible(330)
    await page.evaluate(() =>
      window.seekTest.player.command({ type: 'speed', value: 105 }),
    )
    await click('seek')
    expect(await page.evaluate(() => window.seekTest.player.speed)).toBe(105)
    expect(await page.evaluate(() => window.seekTest.player.volume)).toBe(0)
    expect(
      await page.evaluate(() => window.seekTest.player.audio.preservesPitch),
    ).toBe(true)
    await audible(990)
    await click('stop')
    await click('play')
    await audible(330)
    await page.evaluate(async () => {
      const { player } = window.seekTest
      await player.command({ type: 'speed', value: 150 })
      await player.command({
        type: 'settings',
        value: { ...player.settings, preservePitch: false },
      })
    })
    await click('seek')
    expect(
      await page.evaluate(() => window.seekTest.player.audio.preservesPitch),
    ).toBe(false)
    await audible(1485)
    await page.evaluate(() => {
      const { player } = window.seekTest
      return player.command({
        type: 'settings',
        value: { ...player.settings, preservePitch: true },
      })
    })
    await click('seek')
    await audible(990)
    await page.evaluate(() => window.seekTest.player.dispose())
  } finally {
    await browser.close()
  }
})
