import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HistoryStore } from '../electron/main/services/history'
import {
  PC_ACTOR,
  historyFilterSchema,
  type HistoryInput,
} from '../shared/history'
const all = { query: '', category: 'all' as const }
function input(
  title = 'Waltz',
  kind: HistoryInput['kind'] = 'play',
): HistoryInput {
  return {
    kind,
    actor: PC_ACTOR,
    track: { id: 1, albumId: 1, title, albumTitle: '練習用アルバム' },
    position: 5,
    speed: 105,
    detail: 'テスト',
  }
}
async function fixture(limit?: number) {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-history-'))
  const file = path.join(root, 'history.sqlite')
  const store = new HistoryStore(file, limit)
  await store.initialize()
  return { root, file, store }
}
test('history recording switches persist, retain past entries and exclude all new events while off', async () => {
  const { root, file, store } = await fixture()
  let restored: HistoryStore | null = null
  try {
    assert.equal(store.record(input()), true)
    const before = store.list(all)
    assert.equal(before.enabled, true)
    store.setEnabled(false)
    assert.equal(store.record(input('Not recorded')), false)
    assert.deepEqual(store.list(all).entries, before.entries)
    store.close()
    restored = new HistoryStore(file)
    await restored.initialize()
    assert.equal(restored.list(all).enabled, false)
    assert.deepEqual(restored.list(all).entries, before.entries)
    restored.setEnabled(true)
    restored.record(input('New recording'))
    assert.equal(restored.list(all).total, before.total + 1)
    assert.equal(
      restored.list({ ...all, query: 'Waltz' }).entries[0].track?.albumTitle,
      '練習用アルバム',
    )
  } finally {
    restored?.close()
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
test('history filters, literal searches, stable paging and retention distinguish events and snapshot metadata', async () => {
  const { root, store } = await fixture(150)
  try {
    const value = input('100%_Waltz')
    store.record(value)
    value.track!.title = 'Changed later'
    assert.equal(
      store.list({ ...all, query: '%_' }).entries[0].track?.title,
      '100%_Waltz',
    )
    for (let index = 0; index < 105; index++)
      store.record(input(`Song ${index}`))
    store.record({
      ...input('broken', 'error'),
      actor: { kind: 'remote', name: '先生のスマホ' },
    })
    const first = store.list(all)
    assert.equal(first.entries.length, 100)
    assert.equal(first.hasMore, true)
    const next = store.list({ ...all, beforeId: first.entries.at(-1)!.id })
    assert.equal(next.entries.length, first.total - 100)
    assert.equal(
      new Set([...first.entries, ...next.entries].map((entry) => entry.id))
        .size,
      first.total,
    )
    assert.equal(store.list({ ...all, category: 'error' }).total, 1)
    assert.equal(store.list({ ...all, query: '先生のスマホ' }).total, 1)
    assert.equal(store.list({ ...all, from: '2999-01-01' }).total, 0)
    assert.equal(store.list({ ...all, to: '1900-01-01' }).total, 0)
    for (let index = 0; index < 100; index++)
      store.record(input(`Extra ${index}`))
    assert.equal(store.list(all).total, 150)
    assert.equal(store.list({ ...all, query: '%_' }).total, 0)
    assert.equal(
      historyFilterSchema.safeParse({ ...all, from: '2026-02-30' }).success,
      false,
    )
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
test('CSV exports a snapshot in bounded batches, escapes spreadsheet cells and leaves recording available', async () => {
  const { root, store } = await fixture()
  try {
    store.record(input('=HYPERLINK("x")\n音楽'))
    for (let index = 0; index < 505; index++)
      store.record(input(`日本語 ${index}`))
    const file = path.join(root, 'export.csv')
    await writeFile(file, 'previous')
    const expected = store.list(all).total
    const exporting = store.exportCSV(file, all)
    store.record(input('After export started'))
    await store.flush()
    assert.equal(await exporting, expected)
    const bytes = await readFile(file)
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf')
    const text = bytes.toString('utf8')
    assert.match(text, /日時/)
    assert.ok(text.includes("'=HYPERLINK("))
    assert.ok(text.includes('""x""'))
    assert.match(text, /日本語 504/)
    assert.ok(!text.includes('After export started'))
    assert.equal(
      await store.exportCSV(path.join(root, 'filtered.csv'), {
        ...all,
        query: 'After export',
      }),
      1,
    )
    assert.equal(store.list(all).total, expected + 1)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
test('corrupt history is preserved and recording failures do not throw into playback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-history-corrupt-'))
  const file = path.join(root, 'history.sqlite')
  await writeFile(file, 'corrupt history, preserve this')
  const store = new HistoryStore(file)
  try {
    await store.initialize()
    assert.match(store.list(all).error!, /使用履歴を開けません/)
    assert.equal(store.record(input()), false)
    assert.throws(() => store.setEnabled(false))
    assert.equal(await readFile(file, 'utf8'), 'corrupt history, preserve this')
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
