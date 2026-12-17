import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DiagnosticJournal,
  DIAGNOSTIC_LIMITS,
  type DiagnosticRecord,
  type DiagnosticPersistence,
} from '../portable/src/diagnostics/journal'

function memoryPersistence(): DiagnosticPersistence & {
  records: DiagnosticRecord[]
} {
  const records: DiagnosticRecord[] = []
  return {
    records,
    async append(batch) {
      records.push(...batch)
      return { entries: records.length, bytes: JSON.stringify(records).length }
    },
    async read() {
      return [...records]
    },
  }
}

test('diagnostics persist incident markers across sessions, distinguish versions and export the same record once', async (t) => {
  const storage = memoryPersistence()
  const first = new DiagnosticJournal(storage, '1.0')
  t.after(() => first.dispose())
  const state = {
    audio: { paused: false, currentTime: 13 },
    output: { state: 'suspended', gain: 1 },
  }
  first.record('session-start', {})
  const id = await first.report(state)
  assert.equal(
    storage.records.find((item) => item.id === id)?.event,
    'user-report',
  )
  first.dispose()
  const next = new DiagnosticJournal(storage, '1.1')
  t.after(() => next.dispose())
  next.record('session-start', {}, { version: '1.1' })
  const exported = await next.export()
  assert.equal(exported.records.filter((item) => item.id === id).length, 1)
  assert.notEqual(exported.currentSession, first.session)
  assert.deepEqual(
    exported.records.find((item) => item.id === id)?.state,
    state,
  )
  assert.equal(exported.version, '1.1')
  assert.equal(exported.diagnosticsRevision, 3)
  const direct = {
    engine: 'direct',
    audio: state.audio,
    output: null,
    signal: null,
  }
  const audible = await next.report(direct, 'sound-present')
  assert.deepEqual(
    (await next.export()).records.find((item) => item.id === audible)?.state,
    direct,
  )
  assert.deepEqual(
    storage.records.find((item) => item.id === audible)?.detail,
    { symptom: 'sound-present' },
  )
})

test('diagnostics batch writes without blocking playback events and bound pending memory during a slow write', async (t) => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  const storage = memoryPersistence()
  const append = storage.append.bind(storage)
  let calls = 0
  storage.append = async (batch) => {
    calls++
    await gate
    return append(batch)
  }
  const journal = new DiagnosticJournal(storage, 'test')
  t.after(() => journal.dispose())
  journal.record('play-request', {})
  const writing = journal.flush()
  for (let i = 0; i < 500; i++) journal.record('media:play', { i })
  assert.equal(calls, 1)
  assert.ok(journal.snapshot().dropped > 0)
  const marker = journal.report({ audio: { currentTime: 20 } })
  finish()
  await Promise.all([writing, marker])
  assert.ok(storage.records.length <= DIAGNOSTIC_LIMITS.pending + 1)
  assert.equal(storage.records.at(-1)?.event, 'user-report')
})

test('diagnostic storage failure is visible, retains bounded exportable memory and recovers without restarting playback', async (t) => {
  const storage = memoryPersistence()
  let failing = true
  const append = storage.append.bind(storage)
  storage.append = async (batch) => {
    if (failing) throw new Error('quota')
    return append(batch)
  }
  const read = storage.read.bind(storage)
  storage.read = async () => {
    if (failing) throw new Error('blocked')
    return read()
  }
  const journal = new DiagnosticJournal(storage, 'test')
  t.after(() => journal.dispose())
  await assert.rejects(
    journal.report({ output: { state: 'running' } }),
    /保存できません/,
  )
  const exported = await journal.export()
  assert.ok(exported.storageError)
  assert.equal(exported.records.at(-1)?.event, 'user-report')
  for (let i = 0; i < 500; i++) journal.record('media:play', { i })
  assert.ok(
    (await journal.export()).records.length <=
      DIAGNOSTIC_LIMITS.memory + DIAGNOSTIC_LIMITS.pending,
  )
  failing = false
  await journal.report({ output: { state: 'running' } })
  assert.equal(journal.snapshot().error, null)
})

test('diagnostics omit URLs and credentials, snapshot values immediately and reject oversized or unreadable snapshots', async (t) => {
  const storage = memoryPersistence()
  const journal = new DiagnosticJournal(storage, 'test')
  t.after(() => journal.dispose())
  const state = {
    currentTime: 10,
    token: 'secret',
    currentSrc: 'blob:secret',
    connectionURL: 'http://192.168.1.2/#pair=secret',
    value: 'https://test.invalid/?token=secret',
  }
  journal.record('media:playing', state)
  state.currentTime = 20
  assert.equal(
    journal.record(
      'oversized',
      Object.fromEntries(
        Array.from({ length: 64 }, (_, i) => [String(i), 'x'.repeat(512)]),
      ),
    ),
    null,
  )
  assert.equal(
    journal.record('unreadable', {
      get bad() {
        throw new Error('denied')
      },
    }),
    null,
  )
  const exported = await journal.export()
  const text = JSON.stringify(exported)
  assert.ok(!text.includes('secret'))
  assert.deepEqual(exported.records[0].state, {
    currentTime: 10,
    value: '[URL omitted]',
  })
  assert.equal(journal.snapshot().dropped, 1)
})

test('diagnostics flush on disposal and cancel scheduled work; late events do not reopen the journal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const storage = memoryPersistence()
  const journal = new DiagnosticJournal(storage, 'test')
  journal.record('session-start', {})
  assert.equal(storage.records.length, 0)
  t.mock.timers.tick(1000)
  await journal.flush()
  assert.equal(storage.records.length, 1)
  journal.record('session-end', {})
  journal.dispose()
  await journal.flush()
  assert.equal(journal.record('late', {}), null)
  t.mock.timers.tick(60000)
  assert.equal(storage.records.length, 2)
})
