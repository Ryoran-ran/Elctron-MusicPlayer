import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RemoteServer } from '../electron/main/services/remote'
import {
  remoteCommandSchema,
  type RemoteRequest,
  type RemotePlayback,
} from '../shared/remote'
import type { LibrarySnapshot } from '../shared/types'
import { DEFAULT_COVER_ADJUSTMENT } from '../shared/cover'

const player: RemotePlayback = {
  ready: true,
  trackId: 1,
  playing: true,
  position: 7,
  duration: 60,
  speed: 100,
  volume: 0,
  muted: false,
  mode: 'continuous',
  canPrevious: false,
  canNext: true,
  selectOnly: false,
  waiting: null,
  fading: false,
  reservation: null,
}
const library: LibrarySnapshot = {
  root: '/private/source',
  token: 'PRIVATE_MEDIA_TOKEN',
  queue: [],
  playlists: [],
  groups: [],
  warnings: [],
  albums: [
    {
      id: 1,
      title: 'Waltz',
      artist: 'Artist',
      folderPath: 'PRIVATE_FOLDER',
      coverPath: null,
      coverAdjustment: DEFAULT_COVER_ADJUSTMENT,
      memo: 'PRIVATE_MEMO',
      deletedTracks: [],
      tags: ['デモ'],
      tracks: [
        {
          id: 1,
          albumId: 1,
          title: 'Track',
          artist: '',
          trackNumber: 1,
          filePath: 'PRIVATE_AUDIO_PATH',
          duration: 60,
          missing: false,
          memo: '',
          deletedAt: null,
          tags: [],
        },
      ],
    },
  ],
}
async function setup(
  command?: (request: RemoteRequest, server: RemoteServer) => void,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-remote-server-'))
  await writeFile(
    path.join(root, 'remote.html'),
    '<!doctype html><html>Remote control</html>',
  )
  await mkdir(path.join(root, 'assets'))
  await writeFile(path.join(root, 'assets', 'remote-test.js'), '/* remote */')
  const server = new RemoteServer({
    staticRoot: root,
    library: () => library,
    addresses: () => [{ label: 'Test Wi-Fi', address: '127.0.0.1' }],
    command: (request) =>
      command ? command(request, server) : server.complete({ id: request.id }),
  })
  server.publish(player)
  return {
    root,
    server,
    cleanup: async () => {
      await server.close()
      await rm(root, { recursive: true, force: true })
    },
  }
}
async function start(server: RemoteServer) {
  const status = await server.start()
  const link = new URL(status.connections[0].url)
  return {
    status,
    base: link.origin,
    token: new URLSearchParams(link.hash.slice(1)).get('pair')!,
  }
}
function post(base: string, route: string, data: unknown, cookie?: string) {
  return fetch(base + route, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(data),
  })
}
async function pair(base: string, token: string) {
  const response = await post(base, '/api/connect', { token })
  assert.equal(response.status, 200)
  await response.json()
  const cookie = response.headers.get('set-cookie')!.split(';')[0]
  assert.match(cookie, /^dance_remote=[a-f0-9]{64}$/)
  return cookie
}
function waitStatus(server: RemoteServer, connected: boolean) {
  if (server.status().connected === connected) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      off()
      reject(new Error('status timeout'))
    }, 2000)
    const off = server.subscribe((status) => {
      if (status.connected === connected) {
        clearTimeout(timer)
        off()
        resolve()
      }
    })
  })
}

test('QR pairing is one-use, remote commands retain PC state, revocation invalidates old cookies and QR codes', async () => {
  const requests: RemoteRequest[] = []
  const { server, cleanup } = await setup((request, server) => {
    requests.push(request)
    server.complete({ id: request.id })
  })
  try {
    const { base, token, status } = await start(server)
    assert.match(status.connections[0].qrCode, /^data:image\/png;base64,/)
    assert.equal(status.controlled, false)
    assert.equal((await fetch(base + '/api/library')).status, 401)
    const cookie = await pair(base, token)
    assert.equal(server.status().controlled, true)
    assert.deepEqual(server.status().connections, [])
    assert.equal((await post(base, '/api/connect', { token })).status, 401)
    let result = await post(
      base,
      '/api/command',
      { type: 'speed', value: 105 },
      cookie,
    )
    assert.equal(result.status, 200)
    await result.json()
    assert.deepEqual(requests[0].command, { type: 'speed', value: 105 })
    server.disconnect()
    assert.equal(server.status().controlled, false)
    assert.equal(
      (await post(base, '/api/command', { type: 'stop' }, cookie)).status,
      401,
    )
    const next = await start(server)
    assert.notEqual(next.token, token)
    assert.equal((await post(base, '/api/connect', { token })).status, 401)
    assert.equal(
      (await fetch(base + '/api/state', { headers: { Cookie: cookie } }))
        .status,
      401,
    )
    const nextCookie = await pair(base, next.token)
    assert.notEqual(nextCookie, cookie)
    result = await fetch(base + '/api/state', {
      headers: { Cookie: nextCookie },
    })
    assert.deepEqual(await result.json(), player)
    assert.equal(requests.length, 1) // Disconnect never sends pause/stop commands.
  } finally {
    await cleanup()
  }
})

test('live state reconnects without surrendering control, PC revocation closes the stream, and library responses omit private paths', async () => {
  const { server, cleanup } = await setup()
  const abort = new AbortController()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    const data = await (
      await fetch(base + '/api/library', { headers: { Cookie: cookie } })
    ).text()
    assert.match(data, /Waltz/)
    assert.doesNotMatch(
      data,
      /PRIVATE_|private\/source|folderPath|filePath|memo|token/,
    )
    const response = await fetch(base + '/api/events', {
      headers: { Cookie: cookie },
      signal: abort.signal,
    })
    reader = response.body!.getReader()
    assert.match(
      new TextDecoder().decode((await reader.read()).value),
      /event: state/,
    )
    assert.equal(server.status().connected, true)
    server.publish({ ...player, position: 15 })
    assert.match(
      new TextDecoder().decode((await reader.read()).value),
      /"position":15/,
    )
    abort.abort()
    await waitStatus(server, false)
    assert.equal(server.status().controlled, true)
    const resumed = await fetch(base + '/api/events', {
      headers: { Cookie: cookie },
    })
    const resumedReader = resumed.body!.getReader()
    assert.match(
      new TextDecoder().decode((await resumedReader.read()).value),
      /"position":15/,
    )
    server.disconnect()
    assert.match(
      new TextDecoder().decode((await resumedReader.read()).value),
      /event: revoked/,
    )
    await resumedReader.cancel()
    assert.equal(server.status().controlled, false)
  } finally {
    abort.abort()
    await reader?.cancel().catch(() => {})
    await cleanup()
  }
})

test('remote endpoints reject invalid commands, cross-origin requests, path access and unavailable hosts without forwarding actions', async () => {
  const requests: RemoteRequest[] = []
  const { server, cleanup } = await setup((request) => requests.push(request))
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    for (const data of [
      { type: 'speed', value: 101 },
      { type: 'speed', value: 999 },
      { type: 'deleteTrack', trackId: 1 },
      { type: 'stop', path: '/tmp' },
      { type: 'reserve', trackId: -1, kind: 'next' },
    ])
      assert.equal((await post(base, '/api/command', data, cookie)).status, 400)
    assert.equal(
      (
        await fetch(base + '/api/command', {
          method: 'POST',
          headers: {
            Cookie: cookie,
            Origin: 'http://other.example',
            'Content-Type': 'application/json',
          },
          body: '{"type":"stop"}',
        })
      ).status,
      403,
    )
    for (const file of [
      '/library.sqlite',
      '/index.html',
      '/assets/../../package.json',
      '/assets/%2e%2e%2fpackage.json',
      '/src/App.tsx',
    ])
      assert.equal((await fetch(base + file)).status, 404)
    assert.equal((await fetch(base + '/')).status, 200)
    assert.equal((await fetch(base + '/assets/remote-test.js')).status, 200)
    server.publish({ ...player, ready: false })
    assert.equal(
      (await post(base, '/api/command', { type: 'toggle' }, cookie)).status,
      409,
    )
    assert.equal(requests.length, 0)
    assert.equal(
      remoteCommandSchema.safeParse({ type: 'playTrack', trackId: 1 }).success,
      true,
    )
  } finally {
    await cleanup()
  }
})

test('disconnect cancels in-flight acknowledgements and aborted QR startup cannot regain control', async () => {
  let received!: (request: RemoteRequest) => void
  const arrived = new Promise<RemoteRequest>((resolve) => {
    received = resolve
  })
  const { server, cleanup } = await setup((request) => received(request))
  try {
    const pendingStart = server.start()
    server.disconnect()
    await assert.rejects(pendingStart, /中止/)
    assert.equal(server.status().enabled, false)
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    const pending = post(base, '/api/command', { type: 'toggle' }, cookie)
    const request = await arrived
    server.disconnect()
    assert.equal((await pending).status, 401)
    server.complete({ id: request.id })
    assert.equal(server.status().controlled, false)
  } finally {
    await cleanup()
  }
})
