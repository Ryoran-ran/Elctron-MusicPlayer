import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RemoteServer } from '../electron/main/services/remote'
import {
  remoteCommandSchema,
  remotePlaybackSchema,
  type RemoteRequest,
  type RemotePlayback,
} from '../shared/remote'
import type { LibrarySnapshot } from '../shared/types'
import sharp from 'sharp'
import { DEFAULT_COVER_ADJUSTMENT } from '../shared/cover'

const player: RemotePlayback = {
  ready: true,
  trackId: 1,
  queueEntryId: null,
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
  settings: {
    mode: 'continuous',
    selectOnly: false,
    startDelay: 0,
    trackGap: 0,
    startDelayEnabled: false,
    trackGapEnabled: false,
    fadeOutEnabled: false,
    fadeOutAfter: 120,
  },
  waiting: null,
  fading: false,
  reservation: null,
}

test('remote fade countdown validates the PC remainder and accepts older snapshots', () => {
  assert.equal(remotePlaybackSchema.parse(player).fadeRemaining, undefined)
  for (const fadeRemaining of [null, 0, 3, 120, 7200])
    assert.equal(
      remotePlaybackSchema.parse({ ...player, fadeRemaining }).fadeRemaining,
      fadeRemaining,
    )
  for (const fadeRemaining of [-1, 0.5, 7201, Infinity, '12', {}])
    assert.equal(
      remotePlaybackSchema.safeParse({ ...player, fadeRemaining }).success,
      false,
    )
})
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
  withCover = false,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-remote-server-'))
  await writeFile(
    path.join(root, 'remote.html'),
    '<!doctype html><html>Remote control</html>',
  )
  await mkdir(path.join(root, 'assets'))
  await writeFile(path.join(root, 'assets', 'remote-test.js'), '/* remote */')
  const snapshot = structuredClone(library)
  if (withCover) {
    snapshot.albums[0].coverPath = 'PRIVATE_cover-one.png'
    await writeFile(
      path.join(root, 'PRIVATE_cover-one.png'),
      await sharp({
        create: {
          width: 1000,
          height: 800,
          channels: 3,
          background: '#6650a3',
        },
      })
        .png()
        .toBuffer(),
    )
  }
  const make = () => {
    const instance = new RemoteServer({
      staticRoot: root,
      storagePath: path.join(root, 'remote-devices.json'),
      library: () => snapshot,
      coverPath: async (_id, expected, token) => {
        assert.equal(token, snapshot.token)
        return path.join(root, expected)
      },
      addresses: () => [{ label: 'Test Wi-Fi', address: '127.0.0.1' }],
      command: (request) =>
        command
          ? command(request, instance)
          : instance.complete({ id: request.id }),
    })
    return instance
  }
  const server = make()
  await server.initialize()
  server.publish(player)
  return {
    root,
    server,
    snapshot,
    make,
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
const controls = new Map<string, string>()
function post(
  base: string,
  route: string,
  data: unknown,
  cookie?: string,
  controlId = cookie ? controls.get(cookie) : undefined,
) {
  return fetch(base + route, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(controlId ? { 'X-Remote-Control': controlId } : {}),
    },
    body: JSON.stringify(data),
  })
}
async function pair(base: string, token: string, name = '先生のスマホ') {
  const response = await post(base, '/api/connect', { token, name })
  assert.equal(response.status, 200)
  const session = await response.json()
  assert.equal(session.controlId, null)
  const cookie = response.headers.get('set-cookie')!.split(';')[0]
  assert.match(cookie, /^dance_device=[a-f0-9]{64}$/)
  assert.match(response.headers.get('set-cookie')!, /Max-Age=31536000/)
  return cookie
}
async function claim(base: string, cookie: string) {
  const response = await post(base, '/api/claim', {}, cookie)
  assert.equal(response.status, 200)
  const session = await response.json()
  controls.set(cookie, session.controlId)
  return session
}
const get = (base: string, route: string, cookie: string) =>
  fetch(base + route, { headers: { Cookie: cookie } })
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

test('registered devices claim explicitly, share the owner name and release without losing registration or stopping audio', async () => {
  const requests: RemoteRequest[] = []
  const { server, cleanup } = await setup((request, server) => {
    requests.push(request)
    server.complete({ id: request.id })
  })
  try {
    const { base, token, status } = await start(server)
    assert.match(status.connections[0].qrCode, /^data:image\/png;base64,/)
    assert.equal((await fetch(base + '/api/library')).status, 401)
    const first = await pair(base, token)
    assert.equal(server.status().controlled, false)
    assert.equal(
      (await post(base, '/api/command', { type: 'stop' }, first)).status,
      409,
    )
    assert.equal(
      (await post(base, '/api/connect', { token, name: '別の端末' })).status,
      401,
    )
    const secondQR = await start(server)
    const second = await pair(base, secondQR.token, '受付のタブレット')
    const contenders = await Promise.all([
      post(base, '/api/claim', {}, first),
      post(base, '/api/claim', {}, second),
    ])
    assert.deepEqual(
      contenders.map((response) => response.status).sort(),
      [200, 409],
    )
    const winner = contenders[0].status === 200 ? first : second
    const waiting = winner === first ? second : first
    const owner = await claim(base, winner)
    const observer = await (await get(base, '/api/session', waiting)).json()
    assert.equal(observer.controller.name, owner.device.name)
    assert.equal(observer.controlId, null)
    assert.equal((await post(base, '/api/release', {}, waiting)).status, 409)
    assert.equal(
      (
        await post(
          base,
          '/api/command',
          { type: 'stop' },
          waiting,
          owner.controlId,
        )
      ).status,
      409,
    )
    assert.equal(
      (await post(base, '/api/command', { type: 'speed', value: 105 }, winner))
        .status,
      200,
    )
    assert.equal((await post(base, '/api/release', {}, winner)).status, 200)
    assert.equal(server.status().devices.length, 2)
    assert.equal((await get(base, '/api/session', winner)).status, 200)
    const next = await claim(base, waiting)
    assert.equal(server.status().controllerName, next.device.name)
    server.disconnect()
    assert.equal(server.status().controlled, false)
    assert.equal(
      (await post(base, '/api/command', { type: 'stop' }, waiting)).status,
      409,
    )
    const again = await claim(base, waiting)
    assert.notEqual(again.controlId, next.controlId)
    assert.equal(
      (
        await post(
          base,
          '/api/command',
          { type: 'stop' },
          waiting,
          next.controlId,
        )
      ).status,
      409,
    )
    assert.equal(requests.length, 1)
  } finally {
    await cleanup()
  }
})

test('device cookies and the bookmark port survive a PC restart, while ownership does not', async () => {
  const { root, server, make, cleanup } = await setup()
  let restored: RemoteServer | undefined
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    await claim(base, cookie)
    await server.close()
    restored = make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().addresses[0].url, base + '/')
    assert.equal(restored.status().controlled, false)
    const session = await (await get(base, '/api/session', cookie)).json()
    assert.equal(session.device.name, '先生のスマホ')
    assert.equal(session.controlId, null)
    await claim(base, cookie)
    await restored.stop()
    assert.equal((await post(base, '/api/claim', {}, cookie)).status, 409)
    assert.equal(restored.status().devices.length, 1)
    await restored.close()
    restored = make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().enabled, false)
    assert.equal(restored.status().devices.length, 1)
    await restored.start()
    await claim(base, cookie)
    const data = await (
      await import('node:fs/promises')
    ).readFile(path.join(root, 'remote-devices.json'), 'utf8')
    assert.doesNotMatch(data, new RegExp(cookie.split('=')[1]))
  } finally {
    await restored?.close()
    await cleanup()
  }
})

test('live state and ownership events reach spectators, reconnect keeps ownership, and forgetting the owner revokes only that device', async () => {
  const { server, cleanup } = await setup()
  const abort = new AbortController()
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    const owner = await claim(base, cookie)
    const other = await pair(base, (await start(server)).token, '別の端末')
    const data = await (await get(base, '/api/library', other)).text()
    assert.match(data, /Waltz/)
    assert.doesNotMatch(
      data,
      /PRIVATE_|private\/source|folderPath|filePath|memo|token/,
    )
    const response = await fetch(base + '/api/events', {
      headers: { Cookie: cookie },
      signal: abort.signal,
    })
    const reader = response.body!.getReader()
    assert.match(
      new TextDecoder().decode((await reader.read()).value),
      /event: session/,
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
    const resumed = await get(base, '/api/events', cookie)
    const resumedReader = resumed.body!.getReader()
    assert.match(
      new TextDecoder().decode((await resumedReader.read()).value),
      /"position":15/,
    )
    await server.forget(owner.device.id)
    assert.match(
      new TextDecoder().decode((await resumedReader.read()).value),
      /event: revoked/,
    )
    await resumedReader.cancel()
    assert.equal((await get(base, '/api/session', cookie)).status, 401)
    assert.equal((await get(base, '/api/session', other)).status, 200)
    assert.equal(server.status().controlled, false)
    await claim(base, other)
  } finally {
    abort.abort()
    await cleanup()
  }
})

test('remote endpoints validate names, commands, origins and static paths and never forward unauthorized actions', async () => {
  const requests: RemoteRequest[] = []
  const { root, server, cleanup } = await setup((request) =>
    requests.push(request),
  )
  try {
    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#6d5bd0' },
    })
      .png()
      .toBuffer()
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="12" fill="#6d5bd0"/></svg>'
    await writeFile(path.join(root, 'assets', 'icon-test.png'), png)
    await writeFile(path.join(root, 'assets', 'icon-test.svg'), svg)
    await writeFile(
      path.join(root, 'assets', 'private.wav'),
      'not a public asset',
    )
    const { base, token } = await start(server)
    for (const name of ['', ' '.repeat(3), 'A'.repeat(41)])
      assert.equal(
        (await post(base, '/api/connect', { token, name })).status,
        400,
      )
    const cookie = await pair(base, token, '  先生のスマホ  ')
    assert.equal(server.status().devices[0].name, '先生のスマホ')
    const nextQR = await start(server)
    assert.equal(
      (
        await post(base, '/api/connect', {
          token: nextQR.token,
          name: '先生のスマホ',
        })
      ).status,
      409,
    )
    assert.equal(
      (
        await post(base, '/api/connect', {
          token: nextQR.token,
          name: '別の端末',
        })
      ).status,
      200,
    )
    await claim(base, cookie)
    for (const data of [
      { type: 'speed', value: 101 },
      { type: 'speed', value: 999 },
      { type: 'adjustSpeed', direction: 2 },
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
      '/assets/private.wav',
      '/assets/%2e%2e%2fprivate.png',
    ])
      assert.equal((await fetch(base + file)).status, 404)
    assert.equal((await fetch(base + '/')).status, 200)
    assert.equal((await fetch(base + '/assets/remote-test.js')).status, 200)
    const pngResponse = await fetch(base + '/assets/icon-test.png')
    assert.equal(pngResponse.status, 200)
    assert.equal(pngResponse.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await pngResponse.arrayBuffer()), png)
    const svgResponse = await fetch(base + '/assets/icon-test.svg')
    assert.equal(svgResponse.status, 200)
    assert.equal(svgResponse.headers.get('content-type'), 'image/svg+xml')
    assert.equal(await svgResponse.text(), svg)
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

test('queue editing commands validate occurrence IDs and require the current ownership before forwarding', async () => {
  const requests: RemoteRequest[] = []
  const { server, cleanup } = await setup((request, instance) => {
    requests.push(request)
    instance.complete({ id: request.id })
  })
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    const id = crypto.randomUUID()
    const targetId = crypto.randomUUID()
    const commands = [
      { type: 'moveQueue', entryId: id, direction: -1 },
      { type: 'moveQueue', entryId: id, direction: 1 },
      { type: 'reorderQueue', entryId: id, targetId, edge: 'after' },
      { type: 'removeQueue', entryId: id, stopCurrent: false },
      { type: 'removeQueue', entryId: id, stopCurrent: true },
      { type: 'clearQueue' },
    ]
    for (const command of commands)
      assert.equal(
        (await post(base, '/api/command', command, cookie)).status,
        409,
      )
    await claim(base, cookie)
    for (const command of commands)
      assert.equal(
        (await post(base, '/api/command', command, cookie)).status,
        200,
      )
    assert.deepEqual(
      requests.map((request) => request.command),
      commands,
    )
    for (const invalid of [
      { type: 'moveQueue', entryId: id, direction: 0 },
      { type: 'moveQueue', entryId: 'bad', direction: 1 },
      { type: 'removeQueue', entryId: id },
      { type: 'removeQueue', entryId: id, stopCurrent: 'yes' },
      {
        type: 'reorderQueue',
        entryId: id,
        targetId: '../private',
        edge: 'after',
      },
      { type: 'reorderQueue', entryId: id, targetId, edge: 'middle' },
      { type: 'clearQueue', trackIds: [1] },
    ])
      assert.equal(
        (await post(base, '/api/command', invalid, cookie)).status,
        400,
      )
    const other = await pair(base, (await start(server)).token, '閲覧用')
    for (const command of commands)
      assert.equal(
        (await post(base, '/api/command', command, other)).status,
        409,
      )
    server.disconnect()
    for (const command of commands)
      assert.equal(
        (await post(base, '/api/command', command, cookie)).status,
        409,
      )
    assert.equal(requests.length, commands.length)
  } finally {
    await cleanup()
  }
})

test('relative seeks accept only a signed step from the current controller and respect readiness', async () => {
  const requests: RemoteRequest[] = []
  const { server, cleanup } = await setup((request, instance) => {
    requests.push(request)
    instance.complete({ id: request.id })
  })
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    assert.equal(
      (
        await post(
          base,
          '/api/command',
          { type: 'seekBy', direction: 1 },
          cookie,
        )
      ).status,
      409,
    )
    await claim(base, cookie)
    for (const direction of [-1, 1])
      assert.equal(
        (
          await post(
            base,
            '/api/command',
            { type: 'seekBy', direction },
            cookie,
          )
        ).status,
        200,
      )
    assert.deepEqual(
      requests.map((request) => request.command),
      [
        { type: 'seekBy', direction: -1 },
        { type: 'seekBy', direction: 1 },
      ],
    )
    for (const value of [
      { type: 'seekBy', direction: 0 },
      { type: 'seekBy', direction: 5 },
      { type: 'seekBy', direction: -5 },
      { type: 'seekBy', direction: '1' },
      { type: 'seekBy', direction: 1, seconds: 10 },
    ])
      assert.equal(
        (await post(base, '/api/command', value, cookie)).status,
        400,
      )
    const spectator = await pair(base, (await start(server)).token, '見学端末')
    assert.equal(
      (
        await post(
          base,
          '/api/command',
          { type: 'seekBy', direction: 1 },
          spectator,
        )
      ).status,
      409,
    )
    server.publish({ ...player, ready: false })
    assert.equal(
      (
        await post(
          base,
          '/api/command',
          { type: 'seekBy', direction: 1 },
          cookie,
        )
      ).status,
      409,
    )
    assert.equal(requests.length, 2)
  } finally {
    await cleanup()
  }
})

test('PC release cancels in-flight acknowledgements and old ownership cannot complete a new command', async () => {
  let received!: (request: RemoteRequest) => void
  const arrived = new Promise<RemoteRequest>((resolve) => {
    received = resolve
  })
  const { server, cleanup } = await setup((request) => received(request))
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    await claim(base, cookie)
    const pending = post(base, '/api/command', { type: 'toggle' }, cookie)
    const request = await arrived
    server.disconnect()
    assert.equal((await pending).status, 409)
    server.complete({ id: request.id })
    assert.equal(server.status().controlled, false)
    assert.equal((await get(base, '/api/session', cookie)).status, 200)
  } finally {
    await cleanup()
  }
})

test('stopping a pending QR startup cannot turn remote access back on', async () => {
  const { server, cleanup } = await setup()
  try {
    const pending = server.start()
    const rejected = assert.rejects(pending, /中止/)
    await server.stop()
    await rejected
    assert.equal(server.status().enabled, false)
    assert.equal(server.status().connections.length, 0)
    await server.start()
    assert.equal(server.status().enabled, true)
  } finally {
    await cleanup()
  }
})

test('a failed device save retains the invitation and does not publish a phantom registration', async () => {
  const { server, root, cleanup } = await setup()
  const fs = await import('node:fs/promises')
  const file = path.join(root, 'remote-devices.json')
  try {
    const { base, token } = await start(server)
    await fs.rename(file, file + '.before')
    await mkdir(file)
    assert.equal(
      (await post(base, '/api/connect', { token, name: '先生のスマホ' }))
        .status,
      500,
    )
    assert.deepEqual(server.status().devices, [])
    await rm(file, { recursive: true })
    await fs.rename(file + '.before', file)
    const cookie = await pair(base, token)
    await claim(base, cookie)
    assert.equal(server.status().devices.length, 1)
  } finally {
    await cleanup()
  }
})

test('renaming registered devices updates ownership names without changing cookies or playback and persists across restart', async () => {
  const requests: RemoteRequest[] = []
  const { server, make, cleanup } = await setup((request) =>
    requests.push(request),
  )
  let restored: RemoteServer | undefined
  try {
    const { base, token } = await start(server)
    const first = await pair(base, token, '先生のスマホ')
    const owner = await claim(base, first)
    const second = await pair(
      base,
      (await start(server)).token,
      '受付のタブレット',
    )
    const before = server.status().controllerId
    assert.equal(
      server.status().devices.find((device) => device.id === owner.device.id)
        ?.controlling,
      true,
    )
    await server.rename(owner.device.id, '  先生のｉＰｈｏｎｅ  ')
    assert.equal(server.status().controllerName, '先生のiPhone')
    assert.equal(server.status().controllerId, before)
    const self = await (await get(base, '/api/session', first)).json()
    const observer = await (await get(base, '/api/session', second)).json()
    assert.equal(self.device.name, '先生のiPhone')
    assert.equal(self.controlId, owner.controlId)
    assert.equal(observer.controller.name, '先生のiPhone')
    assert.deepEqual(
      await (await get(base, '/api/state', first)).json(),
      player,
    )
    for (const invalid of ['', ' ', 'A'.repeat(41), '受付のタブレット'])
      await assert.rejects(server.rename(owner.device.id, invalid))
    await assert.rejects(
      server.rename('00000000-0000-4000-8000-000000000001', '不明な端末'),
      /登録されていません/,
    )
    assert.equal(server.status().controllerName, '先生のiPhone')
    assert.equal(requests.length, 0)
    await server.close()
    restored = make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(
      (await (await get(base, '/api/session', first)).json()).device.name,
      '先生のiPhone',
    )
    assert.equal(
      (await (await get(base, '/api/session', second)).json()).device.name,
      '受付のタブレット',
    )
  } finally {
    await restored?.close()
    await cleanup()
  }
})

test('a failed device rename leaves the registered name and active ownership intact and can be retried', async () => {
  const { server, root, cleanup } = await setup()
  const fs = await import('node:fs/promises')
  const file = path.join(root, 'remote-devices.json')
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    const owner = await claim(base, cookie)
    await fs.rename(file, file + '.before')
    await mkdir(file)
    await assert.rejects(server.rename(owner.device.id, '新しい名前'))
    assert.equal(server.status().controllerName, '先生のスマホ')
    assert.equal(server.status().controllerId, owner.controlId)
    assert.equal((await get(base, '/api/session', cookie)).status, 200)
    await rm(file, { recursive: true })
    await fs.rename(file + '.before', file)
    await server.rename(owner.device.id, '新しい名前')
    assert.equal(server.status().controllerName, '新しい名前')
  } finally {
    await cleanup()
  }
})

test('confirmed takeover transfers ownership atomically, rejects the old lease and cancels its pending acknowledgement without sending stop', async () => {
  const requests: RemoteRequest[] = []
  let received!: () => void
  const arrived = new Promise<void>((resolve) => {
    received = resolve
  })
  const { server, cleanup } = await setup((request, server) => {
    requests.push(request)
    if (requests.length === 1) received()
    else server.complete({ id: request.id })
  })
  try {
    const { base, token } = await start(server)
    const first = await pair(base, token)
    const owner = await claim(base, first)
    const second = await pair(
      base,
      (await start(server)).token,
      '受付のタブレット',
    )
    const observer = await (await get(base, '/api/session', second)).json()
    assert.equal(observer.controller.id, owner.controlId)
    assert.equal((await post(base, '/api/claim', {}, second)).status, 409)
    assert.equal(
      (await post(base, '/api/claim', { takeOverFrom: owner.controlId }))
        .status,
      401,
    )
    const pending = post(
      base,
      '/api/command',
      { type: 'speed', value: 105 },
      first,
    )
    await arrived
    const statuses: boolean[] = []
    const off = server.subscribe((status) => statuses.push(status.controlled))
    const response = await post(
      base,
      '/api/claim',
      { takeOverFrom: observer.controller.id },
      second,
    )
    assert.equal(response.status, 200)
    const next = await response.json()
    controls.set(second, next.controlId)
    off()
    assert.deepEqual(statuses, [true])
    assert.equal((await pending).status, 409)
    server.complete({ id: requests[0].id })
    assert.equal(server.status().controllerId, next.controlId)
    assert.equal(server.status().controllerName, '受付のタブレット')
    assert.notEqual(next.controlId, owner.controlId)
    const old = await (await get(base, '/api/session', first)).json()
    assert.equal(old.controlId, null)
    assert.equal(old.controller.name, '受付のタブレット')
    assert.equal(
      (await post(base, '/api/command', { type: 'stop' }, first)).status,
      409,
    )
    assert.equal((await post(base, '/api/release', {}, first)).status, 409)
    assert.equal(
      (await post(base, '/api/command', { type: 'speed', value: 110 }, second))
        .status,
      200,
    )
    assert.deepEqual(
      await (await get(base, '/api/state', second)).json(),
      player,
    )
    assert.equal(server.status().devices.length, 2)
    assert.deepEqual(
      requests.map((request) => request.command.type),
      ['speed', 'speed'],
    )
  } finally {
    await cleanup()
  }
})

test('takeover confirmation is bound to the displayed ownership, rejecting changed owners, reacquired leases and malformed requests', async () => {
  const { server, cleanup } = await setup()
  try {
    const { base, token } = await start(server)
    const first = await pair(base, token, '先生')
    const original = await claim(base, first)
    const second = await pair(base, (await start(server)).token, '受付')
    const third = await pair(base, (await start(server)).token, '補助')
    const response = await post(
      base,
      '/api/claim',
      { takeOverFrom: original.controlId },
      third,
    )
    assert.equal(response.status, 200)
    const current = await response.json()
    assert.equal(
      (
        await post(
          base,
          '/api/claim',
          { takeOverFrom: original.controlId },
          second,
        )
      ).status,
      409,
    )
    assert.equal(server.status().controllerId, current.controlId)
    for (const invalid of [
      { force: true },
      { takeOverFrom: 'invalid' },
      { takeOverFrom: 1 },
    ])
      assert.equal(
        (await post(base, '/api/claim', invalid, second)).status,
        400,
      )
    server.disconnect()
    const reacquired = await claim(base, first)
    assert.notEqual(reacquired.controlId, original.controlId)
    assert.equal(
      (
        await post(
          base,
          '/api/claim',
          { takeOverFrom: original.controlId },
          second,
        )
      ).status,
      409,
    )
    server.disconnect()
    assert.equal(
      (
        await post(
          base,
          '/api/claim',
          { takeOverFrom: reacquired.controlId },
          second,
        )
      ).status,
      409,
    )
    assert.equal(server.status().controlled, false)
    await claim(base, second)
  } finally {
    await cleanup()
  }
})

test('remote cover thumbnails require registration, omit local paths and media tokens, update with the cover version and reject unsafe or broken images', async () => {
  const { server, root, snapshot, cleanup } = await setup(undefined, true)
  const fs = await import('node:fs/promises')
  try {
    const { base, token } = await start(server)
    const cookie = await pair(base, token)
    const data = await (await get(base, '/api/library', cookie)).json()
    const cover = data.albums[0].coverUrl as string
    assert.match(cover, /^\/api\/cover\/1\?v=[a-f0-9]{64}$/)
    assert.doesNotMatch(
      JSON.stringify(data),
      /PRIVATE_|folderPath|coverPath|filePath/,
    )
    assert.equal((await fetch(base + cover)).status, 401)
    const response = await get(base, cover, cookie)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/png')
    const first = Buffer.from(await response.arrayBuffer())
    const metadata = await sharp(first).metadata()
    assert.equal(metadata.width, 512)
    assert.ok(metadata.height! <= 512)
    for (const invalid of [
      '/api/cover/1?v=bad',
      cover + '&path=/etc/passwd',
      cover + '&v=other',
      '/api/cover/999?v=bad',
      '/api/cover/0?v=bad',
    ])
      assert.equal((await get(base, invalid, cookie)).status, 404)
    snapshot.albums[0].coverPath = 'PRIVATE_cover-two.png'
    await writeFile(
      path.join(root, snapshot.albums[0].coverPath),
      await sharp({
        create: { width: 600, height: 600, channels: 3, background: '#ba7768' },
      })
        .png()
        .toBuffer(),
    )
    const updated = await (await get(base, '/api/library', cookie)).json()
    assert.notEqual(updated.albums[0].coverUrl, cover)
    assert.equal((await get(base, cover, cookie)).status, 404)
    assert.notDeepEqual(
      Buffer.from(
        await (
          await get(base, updated.albums[0].coverUrl, cookie)
        ).arrayBuffer(),
      ),
      first,
    )
    snapshot.albums[0].coverPath = 'PRIVATE_linked.png'
    await fs.symlink(
      path.join(root, 'PRIVATE_cover-one.png'),
      path.join(root, snapshot.albums[0].coverPath),
    )
    let broken = await (await get(base, '/api/library', cookie)).json()
    assert.equal(
      (await get(base, broken.albums[0].coverUrl, cookie)).status,
      404,
    )
    snapshot.albums[0].coverPath = 'PRIVATE_invalid.png'
    await writeFile(
      path.join(root, snapshot.albums[0].coverPath),
      'not an image',
    )
    broken = await (await get(base, '/api/library', cookie)).json()
    assert.equal(
      (await get(base, broken.albums[0].coverUrl, cookie)).status,
      404,
    )
    await server.forget(server.status().devices[0].id)
    assert.equal(
      (await get(base, updated.albums[0].coverUrl, cookie)).status,
      401,
    )
  } finally {
    await cleanup()
  }
})

test('remote settings validate every field, require ownership and forward the exact settings without exposing local preferences', async () => {
  const requests: RemoteRequest[] = []
  const { server, cleanup } = await setup((request, server) => {
    requests.push(request)
    server.complete({ id: request.id })
  })
  try {
    const { base, token } = await start(server)
    const first = await pair(base, token)
    const second = await pair(base, (await start(server)).token, '受付')
    await claim(base, first)
    const value = {
      ...player.settings,
      mode: 'repeat-track',
      startDelay: 5,
      trackGap: 3,
      startDelayEnabled: true,
      trackGapEnabled: true,
      selectOnly: true,
      fadeOutEnabled: true,
      fadeOutAfter: 90,
    }
    for (const invalid of [
      { ...value, startDelay: 121 },
      { ...value, trackGap: -1 },
      { ...value, fadeOutAfter: 0 },
      { ...value, fadeOutAfter: 7201 },
      { ...value, selectOnly: 'true' },
      { ...value, startDelay: 1.5 },
      { ...value, mode: 'invalid' },
      { ...value, path: '/tmp' },
    ])
      assert.equal(
        (
          await post(
            base,
            '/api/command',
            { type: 'settings', value: invalid },
            first,
          )
        ).status,
        400,
      )
    assert.equal(
      (await post(base, '/api/command', { type: 'settings', value }, second))
        .status,
      409,
    )
    assert.equal(
      (await post(base, '/api/command', { type: 'settings', value }, first))
        .status,
      200,
    )
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0].command, { type: 'settings', value })
    server.disconnect()
    assert.equal(
      (await post(base, '/api/command', { type: 'settings', value }, first))
        .status,
      409,
    )
  } finally {
    await cleanup()
  }
})
