import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  readConnectionPreferences,
  saveConnectionPreferences,
  clearConnectionURL,
} from '../portable/src/storage/connection-preferences'
import { portableLaunchUrl } from '../shared/portable'

function memory() {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
  }
}
test('connection drafts persist valid URLs immediately, preserve the last URL during edits and accept QR wrappers', () => {
  const storage = memory()
  const url = `https://192.168.11.3:52443/#pair=${'a'.repeat(64)}`
  saveConnectionPreferences(url, '教室の端末', storage)
  assert.equal(readConnectionPreferences(storage)?.url, url)
  saveConnectionPreferences('', '', storage)
  assert.equal(readConnectionPreferences(storage)?.url, url)
  assert.equal(readConnectionPreferences(storage)?.name, '教室の端末')
  for (const invalid of [
    'https://example.com/',
    'javascript:alert(1)',
    'http://192.168.',
    'https://user:pass@192.168.11.3/',
  ]) {
    saveConnectionPreferences(invalid, '新しい端末名', storage)
    assert.equal(readConnectionPreferences(storage)?.url, url)
  }
  const wrapper = portableLaunchUrl(url)
  saveConnectionPreferences(wrapper, '新しい端末名', storage)
  assert.equal(readConnectionPreferences(storage)?.url, wrapper)
})
test('successful registration can retain its reconnect URL and clearing a draft preserves unrelated preferences', () => {
  const storage = memory()
  storage.setItem('unrelated', 'keep')
  saveConnectionPreferences('http://127.0.0.1:52443', '端末', storage)
  assert.equal(
    readConnectionPreferences(storage)?.url,
    'http://127.0.0.1:52443',
  )
  clearConnectionURL('端末', storage)
  assert.deepEqual(readConnectionPreferences(storage), {
    version: 1,
    url: '',
    name: '端末',
  })
  assert.equal(storage.getItem('unrelated'), 'keep')
})
test('registration and reconnect URLs are retained independently, including legacy invitation drafts', () => {
  const storage = memory()
  const url = `https://192.168.11.3:52443/#pair=${'a'.repeat(64)}`
  saveConnectionPreferences(url, '端末', storage)
  saveConnectionPreferences('https://192.168.11.3:52443', '端末', storage)
  assert.deepEqual(readConnectionPreferences(storage), {
    version: 1,
    url: 'https://192.168.11.3:52443',
    name: '端末',
    registrationUrl: url,
  })
  saveConnectionPreferences('', '別名', storage)
  assert.equal(readConnectionPreferences(storage)?.registrationUrl, url)
  const next = portableLaunchUrl(url.replace('a'.repeat(64), 'b'.repeat(64)))
  saveConnectionPreferences(next, '別名', storage)
  saveConnectionPreferences('https://192.168.11.3:52443', '別名', storage)
  assert.equal(readConnectionPreferences(storage)?.registrationUrl, next)
  storage.setItem(
    'dance-portable-connection-v1',
    JSON.stringify({ version: 1, url, name: '旧設定' }),
  )
  assert.equal(readConnectionPreferences(storage)?.registrationUrl, url)
  clearConnectionURL('端末', storage)
  assert.equal(readConnectionPreferences(storage)?.registrationUrl, undefined)
})
test('invitations from another PC or malformed saved invitations are not reused', () => {
  const storage = memory()
  const url = `http://192.168.11.3:52443/#pair=${'a'.repeat(64)}`
  saveConnectionPreferences(url, '端末', storage)
  saveConnectionPreferences('http://192.168.11.4:52443', '端末', storage)
  assert.equal(readConnectionPreferences(storage)?.registrationUrl, undefined)
  storage.setItem(
    'dance-portable-connection-v1',
    JSON.stringify({
      version: 1,
      url: 'http://192.168.11.4:52443',
      name: '端末',
      registrationUrl: url,
    }),
  )
  assert.equal(readConnectionPreferences(storage)?.registrationUrl, undefined)
  storage.setItem(
    'dance-portable-connection-v1',
    JSON.stringify({
      version: 1,
      url: 'http://192.168.11.3:52443',
      name: '端末',
      registrationUrl: 'javascript:alert(1)',
    }),
  )
  assert.equal(readConnectionPreferences(storage)?.registrationUrl, undefined)
})
test('malformed or unavailable draft storage does not prevent startup and failed writes are reported to the caller', () => {
  for (const content of [
    'invalid',
    '{"version":2}',
    '{"version":1,"url":"https://evil.test/","name":"test"}',
  ])
    assert.equal(
      readConnectionPreferences({ getItem: () => content, setItem() {} }),
      null,
    )
  const unavailable = {
    getItem(): string | null {
      throw new Error('blocked')
    },
    setItem(): void {
      throw new Error('blocked')
    },
  }
  assert.equal(readConnectionPreferences(unavailable), null)
  assert.throws(
    () =>
      saveConnectionPreferences('http://127.0.0.1:52443', '端末', unavailable),
    /blocked/,
  )
})
