import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { networkInterfaces } from 'node:os'
import {
  createServer as createHttpsServer,
  type Server as HttpsServer,
} from 'node:https'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile, access, writeFile } from 'node:fs/promises'
import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import sharp from 'sharp'
import { MAX_IMAGE_BYTES } from './images'
import path from 'node:path'
import QRCode from 'qrcode'
import { z } from 'zod'
import {
  REMOTE_NEXT_PLAYBACK_QUERY,
  REMOTE_TAG_PRIORITY_EVENT,
  remoteCommandSchema,
  remoteLibrary,
  remoteDeviceNameSchema,
  type RemotePlayback,
  type RemoteRequest,
  type RemoteResult,
  type RemoteStatus,
  type RemoteSession,
} from '../../../shared/remote'
import type { LibrarySnapshot } from '../../../shared/types'
import { RemoteDeviceStore } from './remote-devices'
import { PORTABLE_ORIGINS, portableLaunchUrl } from '../../../shared/portable'
import { portableAudio } from './portable-audio'

const assetTypes: Record<string, string> = {
  js: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  svg: 'image/svg+xml',
}

export function localAddresses(): { label: string; address: string }[] {
  return Object.entries(networkInterfaces()).flatMap(([name, interfaces]) =>
    (interfaces ?? [])
      .filter(
        (item) =>
          item.family === 'IPv4' &&
          !item.internal &&
          /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(
            item.address,
          ),
      )
      .map((item) => ({
        label: `${name} · ${item.address}`,
        address: item.address,
      })),
  )
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify(value))
}
async function body(request: IncomingMessage): Promise<unknown> {
  if (!request.headers['content-type']?.startsWith('application/json'))
    throw new HttpError(415, '無効なリクエストです。')
  let text = ''
  for await (const part of request) {
    text += part.toString()
    if (Buffer.byteLength(text) > 4096)
      throw new HttpError(413, 'リクエストが大きすぎます。')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, '無効なリクエストです。')
  }
}

export class RemoteServer {
  private server: Server | HttpsServer | null = null
  private portableEnabled = false
  private portableDevices = new Set<string>()
  private hostIdentity: Promise<string> | null = null
  private enabled = false
  private invitation: string | null = null
  private controller: { id: string; deviceId: string } | null = null
  private connections: RemoteStatus['connections'] = []
  private portableConnections: RemoteStatus['connections'] = []
  private addresses: RemoteStatus['addresses'] = []
  private streams = new Map<ServerResponse, string>()
  private nextPlaybackStreams = new WeakSet<ServerResponse>()
  private hosts = new Set<string>()
  private player: RemotePlayback | null = null
  private tagPriority = false
  private listeners = new Set<(status: RemoteStatus) => void>()
  private pending = new Map<
    string,
    {
      controllerId: string
      resolve: () => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private starting: Promise<RemoteStatus> | null = null
  private generation = 0
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private readonly store: RemoteDeviceStore
  private covers = new Map<string, Promise<Buffer>>()

  constructor(
    private readonly options: {
      staticRoot: string
      storagePath: string
      library: () => LibrarySnapshot
      coverPath?: (
        id: number,
        expectedPath: string,
        token: string,
      ) => Promise<string>
      command: (request: RemoteRequest) => void
      addresses?: typeof localAddresses
      audioPath?: (id: number, token: string) => Promise<string>
      tls?: { cert: Buffer; key: Buffer }
      previewOrigin?: () => string | null
    },
  ) {
    this.store = new RemoteDeviceStore(options.storagePath)
  }

  async initialize() {
    await this.store.load()
    this.portableEnabled =
      this.store.values.enabled &&
      this.store.portableEnabled &&
      !!this.options.audioPath
    if (this.store.values.enabled) await this.open().catch(console.error)
  }

  status(): RemoteStatus {
    return {
      portableEnabled: this.portableEnabled,
      portableConnections: this.portableEnabled ? this.portableConnections : [],
      portableAddresses: this.portableEnabled
        ? this.addresses.map((item) => ({
            ...item,
            url: portableLaunchUrl(item.url),
          }))
        : [],
      enabled: this.enabled,
      controlled: this.controller !== null,
      connected: [...this.streams.values()].includes(
        this.controller?.deviceId ?? '',
      ),
      controllerId: this.controller?.id ?? null,
      controllerName:
        this.store.values.devices.find(
          (item) => item.id === this.controller?.deviceId,
        )?.name ?? null,
      devices: this.store.values.devices.map(({ id, name }) => ({
        id,
        name,
        connected: [...this.streams.values()].includes(id),
        controlling: this.controller?.deviceId === id,
      })),
      addresses: this.addresses,
      connections: this.connections,
    }
  }
  configureTLS(tls: { cert: Buffer; key: Buffer }) {
    if (this.server)
      throw new Error('接続を開始する前に証明書を設定してください。')
    this.options.tls = tls
  }
  async setPortableEnabled(enabled: boolean) {
    if (enabled && (!this.enabled || !this.options.audioPath))
      throw new Error('端末接続を開始してからPWAの検証を許可してください。')
    await this.store.setPortablePermission(enabled)
    this.portableEnabled = enabled && this.enabled
    if (!enabled) {
      if (this.controller && this.portableDevices.has(this.controller.deviceId))
        this.disconnect()
      for (const [stream, id] of this.streams) {
        if (this.portableDevices.has(id)) {
          stream.end()
          this.streams.delete(stream)
        }
      }
    }
    this.notify()
    return this.status()
  }
  private portableIdentity() {
    this.hostIdentity ??= (async () => {
      const file = path.join(
        path.dirname(this.options.storagePath),
        'portable-host.json',
      )
      try {
        return z.uuid().parse(JSON.parse(await readFile(file, 'utf8')).id)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        const id = randomUUID()
        await writeFile(file, JSON.stringify({ id }), {
          mode: 0o600,
          flag: 'wx',
        })
        return id
      }
    })()
    return this.hostIdentity
  }
  subscribe(listener: (status: RemoteStatus) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private notify() {
    const state = this.status()
    for (const listener of this.listeners) listener(state)
    for (const [stream, deviceId] of this.streams) {
      const session = this.session(deviceId)
      if (session) this.send(stream, 'session', session)
    }
  }
  publish(player: RemotePlayback) {
    this.player = player
    if (!this.streams.size) return
    const compatible = this.playbackSnapshot(false)
    for (const stream of this.streams.keys()) {
      this.send(
        stream,
        'state',
        this.nextPlaybackStreams.has(stream) ? player : compatible,
      )
    }
  }
  private playbackSnapshot(includeNextPlayback: boolean) {
    if (includeNextPlayback || this.player?.nextPlayback === undefined)
      return this.player
    // Already deployed Portable clients reject fields outside their schema.
    const compatible = { ...this.player }
    delete compatible.nextPlayback
    return compatible
  }
  publishTagPriority(enabled: boolean) {
    if (this.tagPriority === enabled) return
    this.tagPriority = enabled
    for (const [stream, id] of this.streams) {
      if (this.portableDevices.has(id))
        this.send(stream, REMOTE_TAG_PRIORITY_EVENT, enabled)
    }
  }
  libraryChanged() {
    if (this.streams.size) this.event('library', {})
  }
  private send(stream: ServerResponse, name: string, value: unknown) {
    if (name !== 'state' || !stream.writableNeedDrain)
      stream.write(`event: ${name}\ndata: ${JSON.stringify(value)}\n\n`)
  }
  private event(name: string, value: unknown) {
    for (const stream of this.streams.keys()) this.send(stream, name, value)
  }
  private session(deviceId: string): RemoteSession | null {
    const device = this.store.values.devices.find(
      (item) => item.id === deviceId,
    )
    if (!device) return null
    const owner = this.store.values.devices.find(
      (item) => item.id === this.controller?.deviceId,
    )
    return {
      device: { id: device.id, name: device.name },
      controller:
        owner && this.controller
          ? { id: this.controller.id, deviceId: owner.id, name: owner.name }
          : null,
      controlId:
        this.controller?.deviceId === device.id ? this.controller.id : null,
      enabled: this.enabled,
    }
  }
  private portableOrigin(origin: string) {
    return (
      (PORTABLE_ORIGINS as readonly string[]).includes(origin) ||
      origin === this.options.previewOrigin?.()
    )
  }
  private authorized(request: IncomingMessage) {
    const bearer = /^Bearer ([a-f0-9]{64})$/.exec(
      request.headers.authorization ?? '',
    )?.[1]
    const portable =
      !!request.headers.origin &&
      request.headers.origin !==
        `${this.options.tls ? 'https' : 'http'}://${request.headers.host}` &&
      this.portableOrigin(request.headers.origin)
    if ((bearer || portable) && (!this.portableEnabled || !portable))
      throw new HttpError(403, 'PCでPWAの技術検証を許可してください。')
    const token = portable
      ? bearer
      : /(?:^|;\s*)dance_device=([a-f0-9]{64})(?:;|$)/.exec(
          request.headers.cookie ?? '',
        )?.[1]
    const hash = token ? createHash('sha256').update(token).digest('hex') : ''
    const device = this.store.values.devices.find(
      (item) => item.tokenHash === hash,
    )
    if (!device)
      throw new HttpError(
        401,
        '端末が登録されていません。PCのQRコードから登録してください。',
      )
    return device
  }
  private control(request: IncomingMessage) {
    const device = this.authorized(request)
    if (
      !this.enabled ||
      this.controller?.deviceId !== device.id ||
      request.headers['x-remote-control'] !== this.controller.id
    )
      throw new HttpError(
        409,
        '操作権がありません。「操作する」から取得してください。',
      )
    return this.controller
  }
  start(): Promise<RemoteStatus> {
    this.starting ??= this.begin().finally(() => {
      this.starting = null
    })
    return this.starting
  }
  private async begin(): Promise<RemoteStatus> {
    if (this.enabled && this.invitation) return this.status()
    const generation = this.generation
    if (!this.player?.ready)
      throw new Error('PCの読み込みが終わってから接続してください。')
    await this.open(generation)
    const addresses = this.addresses
    const invitation = randomBytes(32).toString('hex')
    const connections = await Promise.all(
      addresses.map(async ({ label, url: base }) => {
        const url = `${base}#pair=${invitation}`
        const portableUrl = portableLaunchUrl(url)
        return {
          label,
          url,
          qrCode: await QRCode.toDataURL(url, {
            width: 320,
            margin: 4,
            errorCorrectionLevel: 'M',
          }),
          portable: {
            label,
            url: portableUrl,
            qrCode: await QRCode.toDataURL(portableUrl, {
              width: 320,
              margin: 4,
              errorCorrectionLevel: 'M',
            }),
          },
        }
      }),
    )
    if (generation !== this.generation || !this.player?.ready)
      throw new Error('接続の準備が中止されました。もう一度表示してください。')
    this.invitation = invitation
    this.connections = connections.map(({ label, url, qrCode }) => ({
      label,
      url,
      qrCode,
    }))
    this.portableConnections = connections.map(
      (connection) => connection.portable,
    )
    this.notify()
    return this.status()
  }
  private async open(generation = this.generation) {
    const addresses = (this.options.addresses ?? localAddresses)()
    if (!addresses.length)
      throw new Error(
        '接続先が見つかりません。PCを教室のWi-Fiに接続してください。',
      )
    await access(path.join(this.options.staticRoot, 'remote.html')).catch(
      () => {
        throw new Error(
          '接続画面が見つかりません。アプリをビルドしてから再起動してください。',
        )
      },
    )
    if (generation !== this.generation)
      throw new Error('接続の準備が中止されました。')
    if (!this.server) {
      const listener = (request: IncomingMessage, response: ServerResponse) => {
        void this.handle(request, response).catch((error: unknown) => {
          if (response.headersSent) {
            response.destroy()
            return
          }
          json(response, error instanceof HttpError ? error.status : 500, {
            error:
              error instanceof HttpError
                ? error.message
                : 'PCで処理を完了できませんでした。',
          })
        })
      }
      const server = this.options.tls
        ? createHttpsServer(this.options.tls, listener)
        : createServer(listener)
      server.requestTimeout = 10000
      server.headersTimeout = 10000
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(this.store.values.port, '0.0.0.0', () => {
          server.removeListener('error', reject)
          resolve()
        })
      })
      this.server = server
      server.on('error', () => {
        this.enabled = false
        this.disconnect()
      })
      this.heartbeat = setInterval(() => {
        for (const stream of this.streams.keys())
          if (!stream.writableNeedDrain) stream.write(': heartbeat\n\n')
      }, 15000)
      this.heartbeat.unref()
    }
    const port = (this.server.address() as { port: number }).port
    await this.store.update((values) => {
      if (generation !== this.generation)
        throw new Error('接続の準備が中止されました。')
      values.port = port
      values.enabled = true
    })
    if (generation !== this.generation)
      throw new Error('接続の準備が中止されました。')
    this.hosts = new Set([
      ...addresses.map(({ address }) => `${address}:${port}`),
      `127.0.0.1:${port}`,
      `localhost:${port}`,
    ])
    this.addresses = addresses.map(({ label, address }) => ({
      label,
      url: `${this.options.tls ? 'https' : 'http'}://${address}:${port}/`,
    }))
    this.enabled = true
    this.notify()
  }
  disconnect() {
    this.generation++
    this.invitation = null
    this.controller = null
    this.connections = []
    this.portableConnections = []
    this.cancelPending()
    this.notify()
    return this.status()
  }
  private cancelPending() {
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.reject(new HttpError(409, '操作権が解除されました。'))
    }
    this.pending.clear()
  }
  async stop() {
    this.portableEnabled = false
    this.enabled = false
    this.disconnect()
    // Queue the complete stop before awaiting, so close().flush also waits
    // for both settings when the user quits immediately after switching off.
    await Promise.all([
      this.store.setPortablePermission(false),
      this.store.update((values) => {
        values.enabled = false
      }),
    ])
    return this.status()
  }
  async forget(deviceId: string) {
    await this.store.update((values) => {
      values.devices = values.devices.filter((item) => item.id !== deviceId)
    })
    for (const [stream, id] of this.streams) {
      if (id !== deviceId) continue
      this.send(stream, 'revoked', {})
      stream.end()
      this.streams.delete(stream)
    }
    if (this.controller?.deviceId === deviceId) this.disconnect()
    else this.notify()
    return this.status()
  }
  async rename(deviceId: string, input: unknown) {
    const parsed = remoteDeviceNameSchema.safeParse(input)
    if (!parsed.success)
      throw new Error('端末名は1〜40文字で入力してください。')
    const name = parsed.data
    await this.store.update((values) => {
      const device = values.devices.find((item) => item.id === deviceId)
      if (!device) throw new Error('この端末は登録されていません。')
      if (
        values.devices.some(
          (item) =>
            item.id !== deviceId &&
            item.name.toLowerCase() === name.toLowerCase(),
        )
      )
        throw new Error(
          'その端末名は登録済みです。別の名前を入力してください。',
        )
      device.name = name
    })
    this.notify()
    return this.status()
  }
  resetHost() {
    this.disconnect()
    this.player = null
  }
  complete(result: RemoteResult) {
    const item = this.pending.get(result.id)
    if (!item) return
    this.pending.delete(result.id)
    clearTimeout(item.timer)
    if (item.controllerId !== this.controller?.id)
      item.reject(new HttpError(409, '操作権が解除されました。'))
    else if (result.error) item.reject(new HttpError(409, result.error))
    else item.resolve()
  }
  private execute(
    command: RemoteRequest['command'],
    controllerId: string,
  ): Promise<void> {
    if (!this.player?.ready)
      throw new HttpError(409, 'PCの処理が終わるまでお待ちください。')
    if (this.pending.size)
      throw new HttpError(409, '前の操作の完了をお待ちください。')
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new HttpError(
            504,
            'PCからの応答がありません。再生状態を確認してください。',
          ),
        )
      }, 8000)
      this.pending.set(id, { controllerId, resolve, reject, timer })
      try {
        this.options.command({ id, controllerId, command })
      } catch {
        this.complete({ id, error: 'PCの操作画面が開いていません。' })
      }
    })
  }
  private async handle(request: IncomingMessage, response: ServerResponse) {
    const host = request.headers.host ?? ''
    if (!this.hosts.has(host))
      throw new HttpError(403, '許可されていない接続です。')
    const origin = request.headers.origin
    const protocol = this.options.tls ? 'https' : 'http'
    const portable =
      !!origin &&
      origin !== `${protocol}://${host}` &&
      this.portableOrigin(origin) &&
      this.portableEnabled &&
      this.enabled
    if (origin && origin !== `${protocol}://${host}` && !portable)
      throw new HttpError(403, '許可されていない接続です。')
    if (portable) {
      response.setHeader('Access-Control-Allow-Origin', origin!)
      response.setHeader('Vary', 'Origin')
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      response.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Remote-Control',
      )
      response.setHeader(
        'Access-Control-Expose-Headers',
        'Content-Length, Content-Type',
      )
      if (request.method === 'OPTIONS') {
        response.writeHead(204)
        response.end()
        return
      }
    }
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cache-Control', 'no-store')
    const url = new URL(request.url ?? '/', `${protocol}://${host}`)
    const portableConnect = url.pathname === '/api/portable/connect'
    if (portableConnect && !portable)
      throw new HttpError(403, 'PCでPWAの技術検証を許可してください。')
    if (
      (url.pathname === '/api/connect' || portableConnect) &&
      request.method === 'POST'
    ) {
      if (portable && !portableConnect)
        throw new HttpError(403, 'PWA用の登録画面を使用してください。')
      const parsed = z
        .object({
          token: z.string().regex(/^[a-f0-9]{64}$/),
          name: remoteDeviceNameSchema,
        })
        .strict()
        .safeParse(await body(request))
      if (!parsed.success)
        throw new HttpError(400, 'QRコードを読み取り直してください。')
      if (
        !this.enabled ||
        !this.invitation ||
        parsed.data.token !== this.invitation
      )
        throw new HttpError(
          401,
          'このQRコードは使えません。PCで新しいQRコードを表示してください。',
        )
      if (!this.player?.ready)
        throw new HttpError(
          409,
          'PCの処理が終わってから「接続する」を押してください。',
        )
      const portableHostId = portableConnect
        ? await this.portableIdentity()
        : null
      const device = {
        id: randomUUID(),
        name: parsed.data.name,
        tokenHash: '',
      }
      const token = randomBytes(32).toString('hex')
      device.tokenHash = createHash('sha256').update(token).digest('hex')
      const invitation = this.invitation
      const generation = this.generation
      this.invitation = null
      try {
        await this.store.update((values) => {
          if (values.devices.length >= 32)
            throw new HttpError(
              409,
              '登録できる端末は32台までです。PCで不要な端末の登録を解除してください。',
            )
          if (
            values.devices.some(
              (item) => item.name.toLowerCase() === device.name.toLowerCase(),
            )
          )
            throw new HttpError(
              409,
              'その端末名は登録済みです。別の名前を入力してください。',
            )
          values.devices.push(device)
        })
      } catch (error) {
        if (generation === this.generation) this.invitation = invitation
        throw error
      }
      if (generation !== this.generation || !this.enabled) {
        await this.store.update((values) => {
          values.devices = values.devices.filter(
            (item) => item.id !== device.id,
          )
        })
        throw new HttpError(
          409,
          '端末の登録が中止されました。PCでQRコードを表示し直してください。',
        )
      }
      this.connections = []
      this.portableConnections = []
      this.notify()
      response.setHeader(
        'Set-Cookie',
        `dance_device=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${this.options.tls ? '; Secure' : ''}`,
      )
      if (portableConnect) {
        this.portableDevices.add(device.id)
        json(response, 200, {
          session: this.session(device.id),
          deviceToken: token,
          hostId: portableHostId,
        })
      } else json(response, 200, this.session(device.id))
      return
    }
    if (url.pathname.startsWith('/api/')) {
      const device = this.authorized(request)
      if (portable) this.portableDevices.add(device.id)
      const audio = /^\/api\/portable\/audio\/([1-9]\d*)(\/metadata)?$/.exec(
        url.pathname,
      )
      if (audio && request.method === 'GET') {
        if (!portable || !this.options.audioPath)
          throw new HttpError(403, 'PWAから接続してください。')
        try {
          const { metadata, bytes } = await portableAudio(
            this.options.library(),
            Number(audio[1]),
            await this.portableIdentity(),
            this.options.audioPath,
          )
          this.authorized(request)
          if (audio[2]) {
            json(response, 200, metadata)
            return
          }
          if (
            url.searchParams.get('v') !== metadata.hash ||
            [...url.searchParams.keys()].some((key) => key !== 'v') ||
            url.searchParams.getAll('v').length !== 1
          )
            throw new HttpError(
              409,
              '音源が変更されました。ダウンロードをやり直してください。',
            )
          response.setHeader('Content-Type', metadata.mime)
          response.setHeader('Content-Length', bytes.length)
          response.end(bytes)
        } catch (error) {
          if (error instanceof HttpError) throw error
          throw new HttpError(
            404,
            '音源を取得できません。ファイルの存在・形式と128MiB以下であることをPCで確認してください。',
          )
        }
        return
      }
      if (url.pathname === '/api/session' && request.method === 'GET') {
        json(response, 200, this.session(device.id))
        return
      }
      if (url.pathname === '/api/claim' && request.method === 'POST') {
        const parsed = z
          .object({ takeOverFrom: z.uuid().optional() })
          .strict()
          .safeParse(await body(request))
        if (!parsed.success)
          throw new HttpError(400, '操作内容が正しくありません。')
        this.authorized(request)
        if (!this.enabled || !this.player?.ready)
          throw new HttpError(
            409,
            'PCの端末接続が有効になるまでお待ちください。',
          )
        const expected = parsed.data.takeOverFrom
        if (expected && this.controller?.id !== expected)
          throw new HttpError(
            409,
            '操作端末が変わりました。現在の端末を確認して、もう一度操作してください。',
          )
        if (
          this.controller &&
          this.controller.deviceId !== device.id &&
          !expected
        )
          throw new HttpError(
            409,
            `${this.status().controllerName}が操作中です。確認してから操作を引き継いでください。`,
          )
        if (this.controller?.deviceId !== device.id) {
          this.cancelPending()
          this.controller = { id: randomUUID(), deviceId: device.id }
        }
        this.notify()
        json(response, 200, this.session(device.id))
        return
      }
      if (url.pathname === '/api/release' && request.method === 'POST') {
        this.control(request)
        this.disconnect()
        json(response, 200, this.session(device.id))
        return
      }
      if (url.pathname === '/api/state' && request.method === 'GET') {
        const includeNextPlayback =
          url.searchParams.get(REMOTE_NEXT_PLAYBACK_QUERY) === '1'
        json(response, 200, this.playbackSnapshot(includeNextPlayback))
        return
      }
      if (url.pathname === '/api/library' && request.method === 'GET') {
        json(
          response,
          200,
          remoteLibrary(
            this.options.library(),
            (value) => createHash('sha256').update(value).digest('hex'),
            portable,
          ),
        )
        return
      }
      const cover = /^\/api\/cover\/([1-9]\d*)$/.exec(url.pathname)
      if (cover && request.method === 'GET') {
        const snapshot = this.options.library()
        const album = snapshot.albums.find(
          (item) => item.id === Number(cover[1]),
        )
        const versions = url.searchParams.getAll('v')
        if (
          !album?.coverPath ||
          !this.options.coverPath ||
          versions.length !== 1 ||
          [...url.searchParams.keys()].some((key) => key !== 'v') ||
          versions[0] !==
            createHash('sha256').update(album.coverPath).digest('hex')
        )
          throw new HttpError(404, '画像が見つかりません。')
        const key = `${snapshot.token}:${album.id}:${versions[0]}`
        let thumbnail = this.covers.get(key)
        if (!thumbnail) {
          const resolvePath = this.options.coverPath
          const expected = album.coverPath
          thumbnail = (async () => {
            const file = await open(
              await resolvePath(album.id, expected, snapshot.token),
              constants.O_RDONLY | constants.O_NOFOLLOW,
            )
            try {
              const info = await file.stat()
              if (!info.isFile() || info.size > MAX_IMAGE_BYTES)
                throw new Error('Invalid image')
              const image = sharp(await file.readFile(), {
                limitInputPixels: 144_000_000,
                animated: false,
              })
              const metadata = await image.metadata()
              if (!['jpeg', 'png', 'webp'].includes(metadata.format ?? ''))
                throw new Error('Invalid image')
              return await image
                .rotate()
                .resize({
                  width: 512,
                  height: 512,
                  fit: 'inside',
                  withoutEnlargement: true,
                })
                .png()
                .toBuffer()
            } finally {
              await file.close()
            }
          })()
          if (this.covers.size >= 64)
            this.covers.delete(this.covers.keys().next().value!)
          this.covers.set(key, thumbnail)
        }
        try {
          const bytes = await thumbnail
          this.authorized(request)
          response.setHeader('Content-Type', 'image/png')
          response.end(bytes)
        } catch (error) {
          this.covers.delete(key)
          if (error instanceof HttpError) throw error
          throw new HttpError(404, '画像を読み込めません。')
        }
        return
      }
      if (url.pathname === '/api/events' && request.method === 'GET') {
        const includeNextPlayback =
          url.searchParams.get(REMOTE_NEXT_PLAYBACK_QUERY) === '1'
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
        })
        const initialState = this.playbackSnapshot(includeNextPlayback)
        response.write(
          `retry: 1000\nevent: state\ndata: ${JSON.stringify(initialState)}\n\n`,
        )
        this.streams.set(response, device.id)
        if (includeNextPlayback) this.nextPlaybackStreams.add(response)
        this.send(response, 'session', this.session(device.id))
        if (portable)
          this.send(response, REMOTE_TAG_PRIORITY_EVENT, this.tagPriority)
        this.notify()
        response.on('close', () => {
          this.streams.delete(response)
          this.notify()
        })
        return
      }
      if (url.pathname === '/api/command' && request.method === 'POST') {
        const controller = this.control(request)
        const parsed = remoteCommandSchema.safeParse(await body(request))
        if (!parsed.success)
          throw new HttpError(400, '操作内容が正しくありません。')
        // The body may arrive after the PC revoked this session.
        if (this.control(request).id !== controller.id)
          throw new HttpError(409, '操作権が解除されました。')
        await this.execute(parsed.data, controller.id)
        json(response, 200, { ok: true })
        return
      }
      throw new HttpError(404, '見つかりません。')
    }
    if (request.method !== 'GET') throw new HttpError(405, '無効な操作です。')
    const asset = /^\/assets\/([a-zA-Z0-9_.-]+\.(js|css|png|svg))$/.exec(
      url.pathname,
    )
    if (url.pathname !== '/' && url.pathname !== '/remote.html' && !asset)
      throw new HttpError(404, '見つかりません。')
    const file = asset
      ? path.join(this.options.staticRoot, 'assets', asset[1])
      : path.join(this.options.staticRoot, 'remote.html')
    let bytes: Buffer
    try {
      bytes = await readFile(file)
    } catch {
      throw new HttpError(404, '見つかりません。')
    }
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    )
    response.setHeader(
      'Content-Type',
      asset ? assetTypes[asset[2]] : 'text/html; charset=utf-8',
    )
    response.end(bytes)
  }
  async close() {
    this.portableEnabled = false
    this.enabled = false
    this.disconnect()
    await this.starting?.catch(() => {})
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    const server = this.server
    this.server = null
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    await this.store.flush()
    this.covers.clear()
  }
}
