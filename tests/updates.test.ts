import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UpdateService } from '../electron/main/services/updates'
import { isNewerVersion, RELEASES_URL, stableVersion } from '../shared/updates'

const release = {
  assets: [
    {
      name: `Dance-Music-Library-0.2.0-mac-${process.arch}.dmg`,
      state: 'uploaded',
    },
  ],
  tag_name: 'v0.2.0',
  draft: false,
  prerelease: false,
  body: '再生機能を改善しました。',
  published_at: '2026-12-04T00:00:00Z',
  html_url: 'https://untrusted.invalid/',
}
const request = (value: unknown, status = 200) =>
  (async () => Response.json(value, { status })) as typeof fetch

test('stable version comparison handles numeric components and rejects preview/malformed versions', () => {
  assert.equal(isNewerVersion('v0.10.0', '0.9.9'), true)
  assert.equal(isNewerVersion('1.0.0', '0.99.99'), true)
  assert.equal(isNewerVersion('0.1.1', '0.1.0'), true)
  assert.equal(isNewerVersion('0.1.0', '0.1.0'), false)
  assert.equal(isNewerVersion('0.1.0', '0.2.0'), false)
  for (const value of [
    '1.0.0-beta.1',
    '01.0.0',
    'v1',
    '../evil',
    '99999999999999999999.0.0',
  ]) {
    assert.equal(stableVersion(value), null)
    assert.equal(isNewerVersion(value, '0.1.0'), false)
  }
})

test('checks only fixed GitHub endpoint and opens only a constructed release page', async () => {
  const service = new UpdateService('0.1.0', (async (url, options) => {
    assert.equal(
      url,
      'https://api.github.com/repos/Ryoran-ran/Elctron-MusicPlayer/releases/latest',
    )
    assert.equal(options?.redirect, 'error')
    assert.ok(options?.signal)
    return Response.json(release)
  }) as typeof fetch)
  assert.equal(service.url, RELEASES_URL)
  const result = await service.check()
  assert.equal(result.status, 'available')
  assert.equal(result.latestVersion, '0.2.0')
  assert.equal(result.notes, release.body)
  assert.equal(service.url, `${RELEASES_URL}/tag/v0.2.0`)
  assert.equal(
    (await new UpdateService('0.2.0', request(release)).check()).status,
    'current',
  )
  assert.equal(
    (await new UpdateService('1.0.0', request(release)).check()).status,
    'current',
  )
})

test('no releases and rate limiting have useful results; failures can be retried', async () => {
  const service = new UpdateService('0.1.0', request({}, 404))
  assert.equal((await service.check()).status, 'unpublished')
  assert.equal(service.url, RELEASES_URL)
  for (const status of [403, 429, 500])
    await assert.rejects(
      new UpdateService('0.1.0', request({}, status)).check(),
    )
  let calls = 0
  const retry = new UpdateService('0.1.0', (async () => {
    if (++calls === 1) throw new TypeError('offline')
    return Response.json(release)
  }) as typeof fetch)
  await assert.rejects(retry.check(), /インターネット/)
  assert.equal((await retry.check()).status, 'available')
})

test('drafts, previews, oversized responses and invalid metadata never become updates', async () => {
  for (const value of [
    null,
    { ...release, draft: true },
    { ...release, prerelease: true },
    { ...release, tag_name: 'v0.3.0-beta.1' },
    { ...release, tag_name: '../../evil' },
  ]) {
    const service = new UpdateService('0.1.0', request(value))
    await assert.rejects(service.check())
    assert.equal(service.url, RELEASES_URL)
  }
  await assert.rejects(
    new UpdateService(
      '0.1.0',
      request({ ...release, body: 'a'.repeat(1024 * 1024) }),
    ).check(),
    /大きすぎ/,
  )
})

test('concurrent update checks share the request', async () => {
  let calls = 0
  const service = new UpdateService('0.1.0', (async () => {
    calls++
    await new Promise((resolve) => setTimeout(resolve, 10))
    return Response.json(release)
  }) as typeof fetch)
  const [first, second] = await Promise.all([service.check(), service.check()])
  assert.equal(calls, 1)
  assert.deepEqual(first, second)
})

test('new releases must contain an uploaded installer for this Mac architecture', async () => {
  for (const assets of [
    [],
    [{ name: 'other.dmg', state: 'uploaded' }],
    [
      {
        name: `Dance-Music-Library-0.2.0-mac-${process.arch}.dmg`,
        state: 'new',
      },
    ],
  ])
    await assert.rejects(
      new UpdateService('0.1.0', request({ ...release, assets })).check(),
      /配布ファイル/,
    )
})
