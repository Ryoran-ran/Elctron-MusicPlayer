import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ToastStore, TOAST_EXIT_DURATION } from '../src/components/toast-store'

test('toast priorities expire independently at three, five and eight seconds', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const store = new ToastStore()
  store.push('success', 'saved')
  context.mock.timers.tick(1000)
  store.push('warning', 'warning')
  store.push('error', 'failed')
  context.mock.timers.tick(1999)
  assert.equal(
    store.snapshot().every((item) => !item.closing),
    true,
  )
  context.mock.timers.tick(1)
  assert.equal(store.snapshot()[0].closing, true)
  context.mock.timers.tick(TOAST_EXIT_DURATION)
  assert.deepEqual(
    store.snapshot().map((item) => item.kind),
    ['warning', 'error'],
  )
  context.mock.timers.tick(3000 - TOAST_EXIT_DURATION)
  assert.equal(store.snapshot()[0].closing, true)
  context.mock.timers.tick(TOAST_EXIT_DURATION)
  assert.deepEqual(
    store.snapshot().map((item) => item.kind),
    ['error'],
  )
  context.mock.timers.tick(3000)
  assert.equal(store.snapshot()[0].closing, true)
  context.mock.timers.tick(TOAST_EXIT_DURATION)
  assert.equal(store.snapshot().length, 0)
  store.dispose()
})

test('toast bursts keep at most three, suppress duplicates and do not restart older deadlines', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const store = new ToastStore()
  store.push('info', 'first')
  context.mock.timers.tick(1000)
  store.push('success', 'second')
  store.push('success', 'second')
  store.push('error', 'second')
  store.push('warning', 'third')
  store.push('error', 'fourth')
  assert.deepEqual(
    store.snapshot().map((item) => item.message),
    ['second', 'third', 'fourth'],
  )
  context.mock.timers.tick(2000)
  assert.equal(store.snapshot()[0].closing, false)
  context.mock.timers.tick(1000)
  assert.equal(store.snapshot()[0].closing, true)
  context.mock.timers.tick(TOAST_EXIT_DURATION)
  assert.deepEqual(
    store.snapshot().map((item) => item.message),
    ['third', 'fourth'],
  )
  store.dispose()
})

test('manual toast dismissal and disposal cancel pending expiry and fade timers', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const store = new ToastStore()
  let updates = 0
  store.subscribe(() => updates++)
  store.push('error', 'failed')
  store.dismiss(store.snapshot()[0].id)
  context.mock.timers.tick(TOAST_EXIT_DURATION)
  assert.equal(store.snapshot().length, 0)
  store.push('success', 'saved')
  store.dismiss(store.snapshot()[0].id)
  store.dispose()
  const before = updates
  store.push('error', 'late asynchronous failure after unmount')
  context.mock.timers.tick(20000)
  assert.equal(updates, before)
  assert.equal(store.snapshot().length, 0)
})
