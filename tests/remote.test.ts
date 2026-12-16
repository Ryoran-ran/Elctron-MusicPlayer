import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RemoteServer } from '../electron/main/services/remote'
import {
  REMOTE_EVENTS_PATH,
  REMOTE_STATE_PATH,
  remoteCommandSchema,
  remotePlaybackSchema,
  remoteSettingsSchema,
  type RemoteRequest,
  type RemotePlayback,
} from '../shared/remote'
import type { LibrarySnapshot } from '../shared/types'
import sharp from 'sharp'
import { DEFAULT_COVER_ADJUSTMENT } from '../shared/cover'
import { createHash } from 'node:crypto'
import {
  parsePortableConnection,
  normalizePortableRegistration,
  PORTABLE_APP_URL,
  portableLaunchUrl,
  readPortableLaunch,
} from '../shared/portable'
import { execFileSync } from 'node:child_process'
import { request as httpsRequest } from 'node:https'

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
          bpm: 92.5,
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
  withAudio = false,
  previewOrigin?: () => string | null,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-remote-server-'))
  const snapshot = structuredClone(library)
  if (withAudio) {
    snapshot.albums[0].tracks[0].filePath = 'audio.wav'
    await writeFile(
      path.join(root, 'audio.wav'),
      Buffer.from('RIFF phase-one audio fixture'),
    )
  }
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
      previewOrigin,
      storagePath: path.join(root, 'remote-devices.json'),
      library: () => snapshot,
      audioPath: async (id, token) => {
        assert.equal(id, 1)
        assert.equal(token, snapshot.token)
        return path.join(root, 'audio.wav')
      },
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
  await server.start()
  const status = await server.setPortableEnabled(true)
  const link = parsePortableConnection(
    readPortableLaunch(new URL(status.portableConnections[0].url).hash)!,
  )
  return { status, base: link.base, token: link.invitation! }
}
const portableOrigin = new URL(PORTABLE_APP_URL).origin
const controls = new Map<string, string>()
function post(
  base: string,
  route: string,
  data: unknown,
  deviceToken?: string,
  controlId = deviceToken ? controls.get(deviceToken) : undefined,
) {
  return fetch(base + route, {
    method: 'POST',
    headers: {
      Origin: portableOrigin,
      'Content-Type': 'application/json',
      ...(deviceToken ? { Authorization: `Bearer ${deviceToken}` } : {}),
      ...(controlId ? { 'X-Remote-Control': controlId } : {}),
    },
    body: JSON.stringify(data),
  })
}
async function pair(base: string, token: string, name = '先生のスマホ') {
  const response = await post(base, '/api/portable/connect', { token, name })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('set-cookie'), null)
  const { session, deviceToken } = await response.json()
  assert.equal(session.controlId, null)
  assert.match(deviceToken, /^[a-f0-9]{64}$/)
  return deviceToken as string
}
async function claim(base: string, deviceToken: string) {
  const response = await post(base, '/api/claim', {}, deviceToken)
  assert.equal(response.status, 200)
  const session = await response.json()
  controls.set(deviceToken, session.controlId)
  return session
}
const get = (base: string, route: string, deviceToken: string) =>
  fetch(base + route, {
    headers: { Origin: portableOrigin, Authorization: `Bearer ${deviceToken}` },
  })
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

test('registered Portable devices can request a CD catalog from the PC', async (context) => {
  const { server, cleanup } = await setup()
  const original = globalThis.fetch
  const source = 'https://musicmarket.jp/www_imp_CD/DBED-3.htm'
  const html = '<table><tr><td>1</td><td>Practice</td></tr></table>'
  let catalogRequests = 0
  context.mock.method(
    globalThis,
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== source) return original(input, init)
      catalogRequests++
      return new Response(html, { headers: { 'Content-Type': 'text/html' } })
    },
  )
  try {
    const { base, token } = await start(server)
    const route = '/api/portable/cd-catalog?ref=BED-3'
    const unregistered = await original(base + route, {
      headers: { Origin: portableOrigin },
    })
    assert.equal(unregistered.status, 401)
    assert.equal(catalogRequests, 0)
    const device = await pair(base, token)
    const response = await get(base, route, device)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { html })
    assert.equal(catalogRequests, 1)
  } finally {
    await cleanup()
  }
})

test('registered devices claim explicitly, share the owner name and release without losing registration or stopping audio', async () => {
  const requests: RemoteRequest[] = []
  const { server, cleanup } = await setup((request, server) => {
    requests.push(request)
    server.complete({ id: request.id })
  })
  try {
    const { base, token, status } = await start(server)
    assert.match(
      status.portableConnections[0].qrCode,
      /^data:image\/png;base64,/,
    )
    assert.equal(
      (
        await fetch(base + '/api/library', {
          headers: { Origin: portableOrigin },
        })
      ).status,
      401,
    )
    const first = await pair(base, token)
    assert.equal(server.status().controlled, false)
    assert.equal(
      (await post(base, '/api/command', { type: 'stop' }, first)).status,
      409,
    )
    assert.equal(
      (await post(base, '/api/portable/connect', { token, name: '別の端末' }))
        .status,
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

test('Portable device tokens and the bookmark port survive a PC restart, while ownership does not', async () => {
  const { root, server, make, cleanup } = await setup()
  let restored: RemoteServer | undefined
  try {
    const { base, token } = await start(server)
    const deviceToken = await pair(base, token)
    await claim(base, deviceToken)
    await server.close()
    restored = make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().addresses[0].url, base + '/')
    assert.equal(restored.status().controlled, false)
    const session = await (await get(base, '/api/session', deviceToken)).json()
    assert.equal(session.device.name, '先生のスマホ')
    assert.equal(session.controlId, null)
    await claim(base, deviceToken)
    await restored.stop()
    assert.equal((await post(base, '/api/claim', {}, deviceToken)).status, 403)
    assert.equal(restored.status().devices.length, 1)
    await restored.close()
    restored = make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().enabled, false)
    assert.equal(restored.status().devices.length, 1)
    await start(restored)
    await claim(base, deviceToken)
    const data = await (
      await import('node:fs/promises')
    ).readFile(path.join(root, 'remote-devices.json'), 'utf8')
    assert.doesNotMatch(data, new RegExp(deviceToken))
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
    const deviceToken = await pair(base, token)
    const owner = await claim(base, deviceToken)
    const other = await pair(base, (await start(server)).token, '別の端末')
    const data = await (await get(base, '/api/library', other)).text()
    assert.match(data, /Waltz/)
    assert.doesNotMatch(
      data,
      /PRIVATE_MEDIA_TOKEN|PRIVATE_AUDIO_PATH|PRIVATE_FOLDER|private\/source|folderPath|filePath/,
    )
    const response = await fetch(base + '/api/events', {
      headers: {
        Origin: portableOrigin,
        Authorization: `Bearer ${deviceToken}`,
      },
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
    const resumed = await get(base, '/api/events', deviceToken)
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
    assert.equal((await get(base, '/api/session', deviceToken)).status, 401)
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
  const { server, cleanup } = await setup((request) => requests.push(request))
  try {
    const { base, token } = await start(server)
    for (const name of ['', ' '.repeat(3), 'A'.repeat(41)])
      assert.equal(
        (await post(base, '/api/portable/connect', { token, name })).status,
        400,
      )
    const deviceToken = await pair(base, token, '  先生のスマホ  ')
    assert.equal(server.status().devices[0].name, '先生のスマホ')
    const nextQR = await start(server)
    assert.equal(
      (
        await post(base, '/api/portable/connect', {
          token: nextQR.token,
          name: '先生のスマホ',
        })
      ).status,
      409,
    )
    assert.equal(
      (
        await post(base, '/api/portable/connect', {
          token: nextQR.token,
          name: '別の端末',
        })
      ).status,
      200,
    )
    await claim(base, deviceToken)
    for (const data of [
      { type: 'speed', value: 101 },
      { type: 'speed', value: 999 },
      { type: 'adjustSpeed', direction: 2 },
      { type: 'deleteTrack', trackId: 1 },
      { type: 'stop', path: '/tmp' },
      { type: 'reserve', trackId: -1, kind: 'next' },
    ])
      assert.equal(
        (await post(base, '/api/command', data, deviceToken)).status,
        400,
      )
    assert.equal(
      (
        await fetch(base + '/api/command', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${deviceToken}`,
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
    for (const route of ['/', '/remote.html']) {
      const oldPage = await fetch(base + route, { redirect: 'manual' })
      assert.equal(oldPage.status, 302)
      assert.equal(
        oldPage.headers.get('location'),
        portableLaunchUrl(base + '/'),
      )
    }
    assert.equal((await fetch(base + '/assets/remote-test.js')).status, 404)
    assert.equal(
      (await post(base, '/api/connect', { token, name: '旧リモコン' })).status,
      404,
    )
    assert.equal(
      (
        await fetch(base + '/api/session', {
          headers: {
            Origin: portableOrigin,
            Cookie: `dance_device=${deviceToken}`,
          },
        })
      ).status,
      401,
    )
    server.publish({ ...player, ready: false })
    assert.equal(
      (await post(base, '/api/command', { type: 'toggle' }, deviceToken))
        .status,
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
    const deviceToken = await pair(base, token)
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
        (await post(base, '/api/command', command, deviceToken)).status,
        409,
      )
    await claim(base, deviceToken)
    for (const command of commands)
      assert.equal(
        (await post(base, '/api/command', command, deviceToken)).status,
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
        (await post(base, '/api/command', invalid, deviceToken)).status,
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
        (await post(base, '/api/command', command, deviceToken)).status,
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
    const deviceToken = await pair(base, token)
    assert.equal(
      (
        await post(
          base,
          '/api/command',
          { type: 'seekBy', direction: 1 },
          deviceToken,
        )
      ).status,
      409,
    )
    await claim(base, deviceToken)
    for (const direction of [-1, 1])
      assert.equal(
        (
          await post(
            base,
            '/api/command',
            { type: 'seekBy', direction },
            deviceToken,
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
        (await post(base, '/api/command', value, deviceToken)).status,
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
          deviceToken,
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
    const deviceToken = await pair(base, token)
    await claim(base, deviceToken)
    const pending = post(base, '/api/command', { type: 'toggle' }, deviceToken)
    const request = await arrived
    server.disconnect()
    assert.equal((await pending).status, 409)
    server.complete({ id: request.id })
    assert.equal(server.status().controlled, false)
    assert.equal((await get(base, '/api/session', deviceToken)).status, 200)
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
    assert.equal(server.status().portableConnections.length, 0)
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
      (
        await post(base, '/api/portable/connect', {
          token,
          name: '先生のスマホ',
        })
      ).status,
      500,
    )
    assert.deepEqual(server.status().devices, [])
    await rm(file, { recursive: true })
    await fs.rename(file + '.before', file)
    const deviceToken = await pair(base, token)
    await claim(base, deviceToken)
    assert.equal(server.status().devices.length, 1)
  } finally {
    await cleanup()
  }
})

test('renaming registered devices updates ownership names without changing credentials or playback and persists across restart', async () => {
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
    const deviceToken = await pair(base, token)
    const owner = await claim(base, deviceToken)
    await fs.rename(file, file + '.before')
    await mkdir(file)
    await assert.rejects(server.rename(owner.device.id, '新しい名前'))
    assert.equal(server.status().controllerName, '先生のスマホ')
    assert.equal(server.status().controllerId, owner.controlId)
    assert.equal((await get(base, '/api/session', deviceToken)).status, 200)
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
    const deviceToken = await pair(base, token)
    const data = await (await get(base, '/api/library', deviceToken)).json()
    const cover = data.albums[0].coverUrl as string
    assert.match(cover, /^\/api\/cover\/1\?v=[a-f0-9]{64}$/)
    assert.doesNotMatch(
      JSON.stringify(data),
      /PRIVATE_MEDIA_TOKEN|PRIVATE_AUDIO_PATH|PRIVATE_FOLDER|PRIVATE_cover|folderPath|coverPath|filePath/,
    )
    assert.equal(
      (await fetch(base + cover, { headers: { Origin: portableOrigin } }))
        .status,
      401,
    )
    const response = await get(base, cover, deviceToken)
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
      assert.equal((await get(base, invalid, deviceToken)).status, 404)
    snapshot.albums[0].coverPath = 'PRIVATE_cover-two.png'
    await writeFile(
      path.join(root, snapshot.albums[0].coverPath),
      await sharp({
        create: { width: 600, height: 600, channels: 3, background: '#ba7768' },
      })
        .png()
        .toBuffer(),
    )
    const updated = await (await get(base, '/api/library', deviceToken)).json()
    assert.notEqual(updated.albums[0].coverUrl, cover)
    assert.equal((await get(base, cover, deviceToken)).status, 404)
    assert.notDeepEqual(
      Buffer.from(
        await (
          await get(base, updated.albums[0].coverUrl, deviceToken)
        ).arrayBuffer(),
      ),
      first,
    )
    snapshot.albums[0].coverPath = 'PRIVATE_linked.png'
    await fs.symlink(
      path.join(root, 'PRIVATE_cover-one.png'),
      path.join(root, snapshot.albums[0].coverPath),
    )
    let broken = await (await get(base, '/api/library', deviceToken)).json()
    assert.equal(
      (await get(base, broken.albums[0].coverUrl, deviceToken)).status,
      404,
    )
    snapshot.albums[0].coverPath = 'PRIVATE_invalid.png'
    await writeFile(
      path.join(root, snapshot.albums[0].coverPath),
      'not an image',
    )
    broken = await (await get(base, '/api/library', deviceToken)).json()
    assert.equal(
      (await get(base, broken.albums[0].coverUrl, deviceToken)).status,
      404,
    )
    await server.forget(server.status().devices[0].id)
    assert.equal(
      (await get(base, updated.albums[0].coverUrl, deviceToken)).status,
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
      preservePitch: false,
    }
    for (const invalid of [
      { ...value, startDelay: 121 },
      { ...value, trackGap: -1 },
      { ...value, fadeOutAfter: 0 },
      { ...value, fadeOutAfter: 7201 },
      { ...value, selectOnly: 'true' },
      { ...value, preservePitch: 'false' },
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

test('portable connection inputs accept only private LAN endpoints and never carry credentials in a public URL', () => {
  const token = 'a'.repeat(64)
  assert.deepEqual(
    parsePortableConnection(`https://192.168.1.2:52443/#pair=${token}`),
    { base: 'https://192.168.1.2:52443', invitation: token },
  )
  assert.equal(
    parsePortableConnection('http://127.0.0.1:1234/').invitation,
    null,
  )
  for (const url of [
    'https://example.com/',
    'https://192.168.1.2.evil.test/',
    'https://192.168.1.2@evil.test/',
    'file:///tmp/song',
    'http://8.8.8.8/',
    'http://192.168.1.2/api/state',
    'http://192.168.1.2/?token=secret',
    'http://192.168.1.2/#pair=invalid',
  ])
    assert.throws(() => parsePortableConnection(url))
})

test('smartphone launch links keep one-time invitations in a fragment and validate the PC endpoint before use', async () => {
  const token = 'a'.repeat(64)
  const connection = `https://192.168.1.2:52443/#pair=${token}`
  const url = new URL(portableLaunchUrl(connection))
  assert.equal(url.origin + url.pathname, PORTABLE_APP_URL)
  assert.equal(url.search, '')
  assert.equal(readPortableLaunch(url.hash), connection)
  assert.equal(
    readPortableLaunch(
      new URL(portableLaunchUrl('http://192.168.1.2:1234/')).hash,
    ),
    'http://192.168.1.2:1234/',
  )
  assert.equal(readPortableLaunch(''), null)
  assert.equal(readPortableLaunch('#something=else'), null)
  for (const input of [
    'https://evil.example/',
    'javascript:alert(1)',
    'http://192.168.1.2/#pair=invalid',
    'http://user:password@192.168.1.2/',
  ]) {
    assert.throws(() => portableLaunchUrl(input))
    assert.throws(() =>
      readPortableLaunch(`#${new URLSearchParams({ pc: input })}`),
    )
  }
  assert.throws(() =>
    readPortableLaunch(
      `#pc=${encodeURIComponent(connection)}&pc=${encodeURIComponent(connection)}`,
    ),
  )
  assert.throws(() =>
    readPortableLaunch(`#pc=${encodeURIComponent(connection)}&token=secret`),
  )
  const f = await setup(undefined, false, true)
  try {
    const { base, token } = await start(f.server)
    await f.server.setPortableEnabled(false)
    assert.deepEqual(f.server.status().portableConnections, [])
    await f.server.setPortableEnabled(true)
    const status = f.server.status()
    assert.equal(
      readPortableLaunch(new URL(status.portableConnections![0].url).hash),
      `${base}/#pair=${token}`,
    )
    assert.ok(
      status.portableConnections![0].qrCode.startsWith(
        'data:image/png;base64,',
      ),
    )
    assert.equal(
      readPortableLaunch(new URL(status.portableAddresses![0].url).hash),
      `${base}/`,
    )
    await pair(base, token)
    assert.deepEqual(f.server.status().portableConnections, [])
    await f.server.setPortableEnabled(false)
    assert.deepEqual(f.server.status().portableAddresses, [])
  } finally {
    await f.cleanup()
  }
})

test('the app preview accepts only its active exact origin and still requires opt-in and bearer registration', async () => {
  let origin: string | null = 'http://127.0.0.1:58321'
  const f = await setup(undefined, false, true, () => origin)
  try {
    const { base, token } = await start(f.server)
    const register = () =>
      fetch(`${base}/api/portable/connect`, {
        method: 'POST',
        headers: { Origin: origin!, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name: 'Portableテスト画面' }),
      })
    await f.server.setPortableEnabled(false)
    assert.equal((await register()).status, 403)
    await f.server.setPortableEnabled(true)
    const response = await register()
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('access-control-allow-origin'), origin)
    const { deviceToken } = await response.json()
    const state = (requestOrigin: string, authenticated = true) =>
      fetch(`${base}/api/state`, {
        headers: {
          Origin: requestOrigin,
          ...(authenticated ? { Authorization: `Bearer ${deviceToken}` } : {}),
        },
      })
    assert.equal((await state(origin, false)).status, 401)
    assert.equal((await state(origin)).status, 200)
    assert.equal(f.server.status().controlled, false)
    assert.equal((await state('http://127.0.0.1:58322')).status, 403)
    assert.equal((await state('http://localhost:58321')).status, 403)
    assert.equal((await state('https://evil.test')).status, 403)
    const previous = origin
    origin = null
    assert.equal((await state(previous)).status, 403)
  } finally {
    await f.cleanup()
  }
})

test('Portable playback state omits capabilities the client did not request', async () => {
  const { server, cleanup } = await setup()
  const abort = new AbortController()
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(5000)])
  try {
    const { base, token } = await start(server)
    await server.setPortableEnabled(true)
    const origin = 'https://ryoran-ran.github.io'
    const registration = await fetch(base + '/api/portable/connect', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, name: 'PWA検証端末' }),
      signal,
    })
    assert.equal(registration.status, 200)
    const { deviceToken } = await registration.json()
    const request = (route: string) =>
      fetch(base + route, {
        headers: { Origin: origin, Authorization: `Bearer ${deviceToken}` },
        signal,
      })
    assert.ok(
      remoteCommandSchema.safeParse({ type: 'speed', value: 250 }).success,
    )
    assert.ok(
      !remoteCommandSchema.safeParse({ type: 'speed', value: 255 }).success,
    )
    const olderSettings = remoteSettingsSchema.omit({ preservePitch: true })
    const olderSchema = remotePlaybackSchema.extend({ settings: olderSettings })
    const legacySchema = olderSchema.omit({ nextPlayback: true })
    const initial = {
      ...player,
      maxSpeed: 250,
      settings: { ...player.settings, preservePitch: false },
      fadeRemaining: null,
      nextPlayback: null,
    }
    server.publish(initial)
    const legacy = await (await request('/api/state')).json()
    assert.deepEqual(legacySchema.parse(legacy), {
      ...player,
      fadeRemaining: null,
    })
    assert.deepEqual(await (await request(REMOTE_STATE_PATH)).json(), initial)
    const older = { ...legacy, nextPlayback: null }
    assert.deepEqual(
      olderSchema.parse(
        await (await request('/api/state?nextPlayback=1')).json(),
      ),
      older,
    )

    const [legacyStream, olderStream, currentStream] = await Promise.all([
      request('/api/events'),
      request('/api/events?nextPlayback=1'),
      request(REMOTE_EVENTS_PATH),
    ])
    const legacyReader = legacyStream.body!.getReader()
    const olderReader = olderStream.body!.getReader()
    const currentReader = currentStream.body!.getReader()
    async function readState(reader: typeof legacyReader) {
      const decoder = new TextDecoder()
      let data = ''
      for (;;) {
        const { done, value } = await reader.read()
        assert.equal(done, false)
        data += decoder.decode(value, { stream: true })
        const state = /^event: state\ndata: (.+)\n\n/m.exec(data)
        if (state) return JSON.parse(state[1])
      }
    }
    assert.deepEqual(await readState(legacyReader), legacy)
    assert.deepEqual(await readState(olderReader), older)
    assert.deepEqual(await readState(currentReader), initial)

    const updated = {
      ...initial,
      speed: 250,
      settings: { ...initial.settings, preservePitch: true },
      position: 15,
      nextPlayback: { trackId: 2, final: false },
    }
    server.publish(updated)
    const previous = await (
      await request('/api/state?nextPlayback=1&preservePitch=1')
    ).json()
    assert.equal(previous.speed, 150)
    assert.equal('maxSpeed' in previous, false)
    assert.deepEqual(legacySchema.parse(await readState(legacyReader)), {
      ...legacy,
      speed: 150,
      position: 15,
    })
    assert.deepEqual(olderSchema.parse(await readState(olderReader)), {
      ...older,
      speed: 150,
      position: 15,
      nextPlayback: updated.nextPlayback,
    })
    assert.deepEqual(
      remotePlaybackSchema.parse(await readState(currentReader)),
      updated,
    )
  } finally {
    abort.abort()
    await cleanup()
  }
})

test('portable bridge is opt-in, uses origin-bound bearer registration, preserves ownership and verifies audio versions', async () => {
  const f = await setup(undefined, false, true)
  try {
    const { base, token } = await start(f.server)
    const origin = 'https://ryoran-ran.github.io'
    const register = () =>
      fetch(`${base}/api/portable/connect`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, name: 'PWA検証端末' }),
      })
    await f.server.setPortableEnabled(false)
    assert.equal((await register()).status, 403)
    await f.server.setPortableEnabled(true)
    const preflight = await fetch(`${base}/api/portable/connect`, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type',
      },
    })
    assert.equal(preflight.status, 204)
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
    assert.equal(
      preflight.headers.get('access-control-allow-credentials'),
      null,
    )
    const response = await register()
    assert.equal(response.status, 200)
    const identity = await response.json()
    assert.match(identity.deviceToken, /^[a-f0-9]{64}$/)
    const headers = {
      Origin: origin,
      Authorization: `Bearer ${identity.deviceToken}`,
    }
    const get = (route: string, extra = {}) =>
      fetch(`${base}${route}`, { headers: { ...headers, ...extra } })
    assert.equal(
      (await fetch(`${base}/api/state`, { headers: { Origin: origin } }))
        .status,
      401,
    )
    assert.equal(
      (await get('/api/state', { Origin: 'https://evil.test' })).status,
      403,
    )
    assert.equal(
      (
        await fetch(`${base}/api/state`, {
          headers: { Authorization: headers.Authorization },
        })
      ).status,
      403,
    )
    assert.equal((await get('/api/state')).status, 200)
    const savedMetadata = await (await get('/api/library')).json()
    assert.equal(savedMetadata.albums[0].memo, 'PRIVATE_MEMO')
    assert.equal(savedMetadata.albums[0].tracks[0].trackNumber, 1)
    assert.equal(savedMetadata.albums[0].tracks[0].bpm, 92.5)
    assert.equal(typeof savedMetadata.albums[0].tracks[0].memo, 'string')
    assert.doesNotMatch(
      JSON.stringify(savedMetadata),
      /PRIVATE_MEDIA_TOKEN|PRIVATE_AUDIO_PATH|PRIVATE_FOLDER|folderPath|filePath/,
    )
    const claim = await fetch(`${base}/api/claim`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    })
    const session = await claim.json()
    assert.ok(session.controlId)
    assert.equal(f.server.status().controllerName, 'PWA検証端末')
    const command = await fetch(`${base}/api/command`, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        'X-Remote-Control': session.controlId,
      },
      body: JSON.stringify({ type: 'toggle' }),
    })
    assert.equal(command.status, 200)
    const metadata = await (await get('/api/portable/audio/1/metadata')).json()
    assert.equal(metadata.hostId, identity.hostId)
    assert.equal(metadata.track.id, 1)
    assert.equal(metadata.track.bpm, 92.5)
    assert.equal(
      JSON.stringify(metadata).includes('PRIVATE_MEDIA_TOKEN'),
      false,
    )
    assert.equal(JSON.stringify(metadata).includes(f.root), false)
    assert.equal((await get('/api/portable/audio/1?v=outdated')).status, 409)
    const audio = await get(`/api/portable/audio/1?v=${metadata.hash}`)
    assert.equal(audio.status, 200)
    const bytes = Buffer.from(await audio.arrayBuffer())
    assert.equal(bytes.length, metadata.bytes)
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      metadata.hash,
    )
    assert.equal((await get('/api/portable/audio/999/metadata')).status, 404)
    f.snapshot.albums[0].tracks[0].deletedAt = '2026-12-06'
    assert.equal((await get('/api/portable/audio/1/metadata')).status, 404)
    await f.server.setPortableEnabled(false)
    assert.equal(f.server.status().controlled, false)
    assert.equal((await get('/api/state')).status, 403)
  } finally {
    await f.cleanup()
  }
})

test('portable permission, bearer registration and port survive PC restart, while explicit off and stop remain off', async () => {
  const f = await setup(undefined, false, true)
  let restored: RemoteServer | undefined
  try {
    const { base, token } = await start(f.server)
    await f.server.setPortableEnabled(true)
    const origin = 'https://ryoran-ran.github.io'
    const registered = await fetch(`${base}/api/portable/connect`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, name: '再起動テスト端末' }),
    })
    assert.equal(registered.status, 200)
    const identity = await registered.json()
    const headers = {
      Origin: origin,
      Authorization: `Bearer ${identity.deviceToken}`,
    }
    const claimed = await fetch(`${base}/api/claim`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(claimed.status, 200)
    assert.equal(f.server.status().controlled, true)
    const device = f.server.status().devices[0].id
    await f.server.close()
    restored = f.make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().portableEnabled, true)
    assert.equal(restored.status().addresses[0].url, `${base}/`)
    assert.equal(restored.status().controlled, false)
    assert.deepEqual(restored.status().portableConnections, [])
    const response = await fetch(`${base}/api/session`, { headers })
    assert.equal(response.status, 200)
    const session = await response.json()
    assert.equal(session.device.id, device)
    assert.equal(session.controlId, null)
    const metadata = await (
      await fetch(`${base}/api/portable/audio/1/metadata`, { headers })
    ).json()
    assert.equal(metadata.hostId, identity.hostId)
    await restored.setPortableEnabled(false)
    await restored.close()
    restored = f.make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().portableEnabled, false)
    assert.equal((await fetch(`${base}/api/session`, { headers })).status, 403)
    await restored.setPortableEnabled(true)
    assert.equal((await fetch(`${base}/api/session`, { headers })).status, 200)
    assert.deepEqual(
      restored.status().devices.map((item) => item.id),
      [device],
    )
    await claim(base, identity.deviceToken)
    const events = await fetch(base + REMOTE_EVENTS_PATH, {
      headers,
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(events.status, 200)
    assert.equal(restored.status().connected, true)
    const stopping = restored.stop()
    assert.equal(restored.status().connected, false)
    await restored.close()
    await stopping
    restored = f.make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().enabled, false)
    assert.equal(restored.status().portableEnabled, false)
    await restored.start()
    assert.equal(restored.status().portableEnabled, false)
    assert.equal((await fetch(`${base}/api/session`, { headers })).status, 403)
  } finally {
    await restored?.close()
    await f.cleanup()
  }
})

test('missing or corrupt portable permission stays off and a failed permission save leaves the current choice intact', async (t) => {
  const f = await setup(undefined, false, true)
  let restored: RemoteServer | undefined
  const file = path.join(f.root, 'remote-devices.json.portable.json')
  try {
    const { base, token } = await start(f.server)
    const deviceToken = await pair(base, token)
    await f.server.close()
    await rm(file)
    restored = f.make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().portableEnabled, false)
    await mkdir(file)
    await assert.rejects(restored.setPortableEnabled(true))
    assert.equal(restored.status().portableEnabled, false)
    await rm(file, { recursive: true })
    await restored.setPortableEnabled(true)
    await mkdir(`${file}.tmp`)
    await assert.rejects(restored.setPortableEnabled(false))
    assert.equal(restored.status().portableEnabled, true)
    await rm(`${file}.tmp`, { recursive: true })
    await restored.close()
    await writeFile(file, '{corrupt')
    const error = t.mock.method(console, 'error', () => {})
    restored = f.make()
    await restored.initialize()
    restored.publish(player)
    assert.equal(restored.status().portableEnabled, false)
    assert.equal(error.mock.callCount(), 1)
    assert.equal((await get(base, '/api/session', deviceToken)).status, 403)
    await restored.setPortableEnabled(true)
    assert.equal((await get(base, '/api/session', deviceToken)).status, 200)
    assert.equal(restored.status().devices.length, 1)
  } finally {
    await restored?.close()
    await f.cleanup()
  }
})

test('optional PC HTTPS uses a trusted certificate and the same portable registration without bypassing TLS verification', async () => {
  const f = await setup(undefined, false, true)
  try {
    const certFile = path.join(f.root, 'test-cert.pem')
    const keyFile = path.join(f.root, 'test-key.pem')
    const config = path.join(f.root, 'test-cert.cnf')
    await writeFile(
      config,
      '[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=localhost\n[v3]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n',
    )
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-config',
        config,
        '-keyout',
        keyFile,
        '-out',
        certFile,
      ],
      { stdio: 'pipe' },
    )
    const cert = await readFile(certFile)
    f.server.configureTLS({ cert, key: await readFile(keyFile) })
    const { base, token } = await start(f.server)
    assert.ok(base.startsWith('https://'))
    await f.server.setPortableEnabled(true)
    const origin = 'https://ryoran-ran.github.io'
    const result = await new Promise<{
      status: number
      origin: string | string[] | undefined
      data: { hostId: string; deviceToken: string }
    }>((resolve, reject) => {
      const req = httpsRequest(
        `${base}/api/portable/connect`,
        {
          ca: cert,
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json' },
        },
        (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk) => {
            body += chunk
          })
          response.on('end', () =>
            resolve({
              status: response.statusCode!,
              origin: response.headers['access-control-allow-origin'],
              data: JSON.parse(body),
            }),
          )
        },
      )
      req.on('error', reject)
      req.end(JSON.stringify({ token, name: 'HTTPS検証端末' }))
    })
    assert.equal(result.status, 200)
    assert.equal(result.origin, origin)
    assert.match(result.data.deviceToken, /^[a-f0-9]{64}$/)
    const firstHost = result.data.hostId
    await f.server.close()
    const next = f.make()
    try {
      next.configureTLS({ cert, key: await readFile(keyFile) })
      await next.initialize()
      next.publish(player)
      assert.equal(next.status().portableEnabled, true)
      assert.equal(next.status().devices.length, 1)
      assert.equal(next.status().addresses[0].url, `${base}/`)
      const resumed = await new Promise<number>((resolve, reject) => {
        const req = httpsRequest(
          `${base}/api/session`,
          {
            ca: cert,
            headers: {
              Origin: origin,
              Authorization: `Bearer ${result.data.deviceToken}`,
            },
          },
          (response) => {
            response.resume()
            response.on('end', () => resolve(response.statusCode!))
          },
        )
        req.on('error', reject)
        req.end()
      })
      assert.equal(resumed, 200)
      assert.equal(
        JSON.parse(
          await readFile(path.join(f.root, 'portable-host.json'), 'utf8'),
        ).id,
        firstHost,
      )
    } finally {
      await next.close()
    }
  } finally {
    await f.cleanup()
  }
})

test('portable QR and pasted registration URLs accept official wrappers and LAN links without trusting arbitrary websites', () => {
  const connection = `https://192.168.11.3:52443/#pair=${'a'.repeat(64)}`
  assert.equal(normalizePortableRegistration(connection), connection)
  assert.equal(
    normalizePortableRegistration(`  ${portableLaunchUrl(connection)}  `),
    connection,
  )
  assert.equal(
    normalizePortableRegistration('http://192.168.11.3:52443/'),
    'http://192.168.11.3:52443/',
  )
  const wrapped = new URL(portableLaunchUrl(connection))
  for (const input of [
    '',
    'plain text',
    'javascript:alert(1)',
    'file:///tmp/pc',
    'https://example.com/',
    `https://example.com/#pc=${encodeURIComponent(connection)}`,
    `${PORTABLE_APP_URL}other/#pc=${encodeURIComponent(connection)}`,
    `${PORTABLE_APP_URL}?pc=${encodeURIComponent(connection)}`,
    `${PORTABLE_APP_URL}#pc=${encodeURIComponent('https://example.com/#pair=secret')}`,
    `${wrapped.href}&pc=${encodeURIComponent(connection)}`,
    `${connection}&pair=${'b'.repeat(64)}`,
    `${connection}&extra=value`,
    `${PORTABLE_APP_URL}#unknown=value`,
    'a'.repeat(8193),
  ])
    assert.throws(() => normalizePortableRegistration(input), /接続用QRコード/)
})
