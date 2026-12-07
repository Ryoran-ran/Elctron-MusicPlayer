import { test, expect, webkit } from '@playwright/test'
import { build } from 'esbuild'
import type { DiagnosticJournal } from '../../portable/src/diagnostics/journal'
import type { diagnosticPersistence } from '../../portable/src/storage/diagnostics'

declare global {
  interface Window {
    DiagnosticsModule: {
      DiagnosticJournal: typeof DiagnosticJournal
      diagnosticPersistence: typeof diagnosticPersistence
    }
  }
}

test('diagnostic IndexedDB limits entries and bytes, keeps committed markers across reload and isolates concurrent writers', async () => {
  const browser = await webkit.launch()
  try {
    const page = await browser.newPage()
    await page.route('https://diagnostics.test/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<title>diagnostics test</title>',
      }),
    )
    await page.goto('https://diagnostics.test/')
    const bundle = await build({
      stdin: {
        contents:
          'export { DiagnosticJournal } from "./portable/src/diagnostics/journal"; export { diagnosticPersistence } from "./portable/src/storage/diagnostics"',
        resolveDir: process.cwd(),
      },
      bundle: true,
      platform: 'browser',
      format: 'iife',
      globalName: 'DiagnosticsModule',
      write: false,
    })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const before = await page.evaluate(async () => {
      const { DiagnosticJournal, diagnosticPersistence } =
        window.DiagnosticsModule
      const a = diagnosticPersistence(),
        b = diagnosticPersistence()
      const journal = new DiagnosticJournal(a, 'test')
      const marker = await journal.report({
        audio: { paused: false, currentTime: 12 },
        output: { state: 'suspended' },
      })
      const record = (index: number, large = false) => ({
        id: `test:${index}`,
        session: 'test',
        at: new Date().toISOString(),
        elapsed: index,
        event: 'test',
        detail: null,
        state: large
          ? Object.fromEntries(
              Array.from({ length: 16 }, (_, key) => [
                String(key),
                'x'.repeat(512),
              ]),
            )
          : { index },
      })
      await Promise.all([
        a.append(Array.from({ length: 1100 }, (_, i) => record(i))),
        b.append(Array.from({ length: 1100 }, (_, i) => record(i + 1100))),
      ])
      const countLimited = await a.read()
      await a.append(
        Array.from({ length: 600 }, (_, i) => record(i + 3000, true)),
      )
      const byteLimited = await a.read()
      const id = await journal.report({
        audio: { currentTime: 20 },
        output: { state: 'running' },
      })
      journal.dispose()
      return {
        count: countLimited.length,
        unique: new Set(countLimited.map((item) => item.id)).size,
        byteLimited: new TextEncoder().encode(JSON.stringify(byteLimited))
          .byteLength,
        retained: byteLimited.length,
        marker,
        id,
      }
    })
    expect(before.count).toBe(2000)
    expect(before.unique).toBe(2000)
    expect(before.retained).toBeLessThan(600)
    // JSON array punctuation adds a few bytes beyond the stored payload budget.
    expect(before.byteLimited).toBeLessThan(4 * 1024 * 1024 + 2001)
    await page.reload()
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const after = await page.evaluate(async () => {
      const { DiagnosticJournal, diagnosticPersistence } =
        window.DiagnosticsModule
      const journal = new DiagnosticJournal(
        diagnosticPersistence(),
        'after-reload',
      )
      const data = await journal.export()
      journal.dispose()
      return data
    })
    expect(after.records.some((item) => item.id === before.id)).toBe(true)
    // The oldest marker has expired according to the bounded retention policy.
    expect(after.records.some((item) => item.id === before.marker)).toBe(false)
    expect(after.storageError).toBeNull()
  } finally {
    await browser.close()
  }
})
