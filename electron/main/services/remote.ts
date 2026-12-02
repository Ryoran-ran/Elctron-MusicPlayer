import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { networkInterfaces } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, access } from 'node:fs/promises'
import path from 'node:path'
import QRCode from 'qrcode'
import { z } from 'zod'
import {
  remoteCommandSchema,
  remoteLibrary,
  type RemotePlayback,
  type RemoteRequest,
  type RemoteResult,
  type RemoteStatus,
} from '../../../shared/remote'
import type { LibrarySnapshot } from '../../../shared/types'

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
  private server: Server | null = null
  private enabled = false
  private invitation: string | null = null
  private controller: { id: string; token: string } | null = null
  private connections: RemoteStatus['connections'] = []
  private streams = new Set<ServerResponse>()
  private hosts = new Set<string>()
  private player: RemotePlayback | null = null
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

  constructor(
    private readonly options: {
      staticRoot: string
      library: () => LibrarySnapshot
      command: (request: RemoteRequest) => void
      addresses?: typeof localAddresses
    },
  ) {}

  status(): RemoteStatus {
    return {
      enabled: this.enabled,
      controlled: this.controller !== null,
      connected: this.streams.size > 0,
      controllerId: this.controller?.id ?? null,
      connections: this.controller ? [] : this.connections,
    }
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
  }
  publish(player: RemotePlayback) {
    this.player = player
    this.event('state', player)
  }
  libraryChanged() {
    if (this.controller) this.event('library', {})
  }
  private event(name: string, value: unknown) {
    const data = `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`
    for (const stream of this.streams) {
      if (name === 'revoked' || !stream.writableNeedDrain) stream.write(data)
    }
  }
  private authorized(request: IncomingMessage) {
    const token = /(?:^|;\s*)dance_remote=([a-f0-9]{64})(?:;|$)/.exec(
      request.headers.cookie ?? '',
    )?.[1]
    if (!this.enabled || !this.controller || token !== this.controller.token)
      throw new HttpError(
        401,
        'PCから接続が解除されました。新しいQRコードを読み取ってください。',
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
    if (this.enabled) return this.status()
    const generation = this.generation
    if (!this.player?.ready)
      throw new Error('PCの読み込みが終わってから接続してください。')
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
    if (!this.server) {
      const server = createServer((request, response) => {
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
      })
      server.requestTimeout = 10000
      server.headersTimeout = 10000
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '0.0.0.0', () => {
          server.removeListener('error', reject)
          resolve()
        })
      })
      this.server = server
      server.on('error', () => this.disconnect())
      this.heartbeat = setInterval(() => {
        for (const stream of this.streams) stream.write(': heartbeat\n\n')
      }, 15000)
      this.heartbeat.unref()
    }
    const port = (this.server.address() as { port: number }).port
    const invitation = randomBytes(32).toString('hex')
    const connections = await Promise.all(
      addresses.map(async ({ label, address }) => {
        const url = `http://${address}:${port}/#pair=${invitation}`
        return {
          label,
          url,
          qrCode: await QRCode.toDataURL(url, {
            width: 320,
            margin: 4,
            errorCorrectionLevel: 'M',
          }),
        }
      }),
    )
    if (generation !== this.generation || !this.player?.ready)
      throw new Error('接続の準備が中止されました。もう一度表示してください。')
    this.hosts = new Set([
      ...addresses.map(({ address }) => `${address}:${port}`),
      `127.0.0.1:${port}`,
      `localhost:${port}`,
    ])
    this.invitation = invitation
    this.connections = connections
    this.enabled = true
    this.notify()
    return this.status()
  }
  disconnect() {
    this.generation++
    this.enabled = false
    this.invitation = null
    this.controller = null
    this.connections = []
    this.event('revoked', {})
    for (const stream of this.streams) stream.end()
    this.streams.clear()
    for (const item of this.pending.values()) {
      clearTimeout(item.timer)
      item.reject(new HttpError(401, '接続が解除されました。'))
    }
    this.pending.clear()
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
      item.reject(new HttpError(401, '接続が解除されました。'))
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
    if (origin && origin !== `http://${host}`)
      throw new HttpError(403, '許可されていない接続です。')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cache-Control', 'no-store')
    const url = new URL(request.url ?? '/', `http://${host}`)
    if (url.pathname === '/api/connect' && request.method === 'POST') {
      const parsed = z
        .object({ token: z.string().regex(/^[a-f0-9]{64}$/) })
        .strict()
        .safeParse(await body(request))
      if (!parsed.success)
        throw new HttpError(400, 'QRコードを読み取り直してください。')
      if (
        !this.enabled ||
        !this.invitation ||
        this.controller ||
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
      const controller = {
        id: randomUUID(),
        token: randomBytes(32).toString('hex'),
      }
      this.controller = controller
      this.invitation = null
      this.notify()
      response.setHeader(
        'Set-Cookie',
        `dance_remote=${controller.token}; HttpOnly; SameSite=Strict; Path=/`,
      )
      json(response, 200, { ok: true })
      return
    }
    if (url.pathname.startsWith('/api/')) {
      const controller = this.authorized(request)
      if (url.pathname === '/api/state' && request.method === 'GET') {
        json(response, 200, this.player)
        return
      }
      if (url.pathname === '/api/library' && request.method === 'GET') {
        json(response, 200, remoteLibrary(this.options.library()))
        return
      }
      if (url.pathname === '/api/events' && request.method === 'GET') {
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
        })
        response.write(
          `retry: 1000\nevent: state\ndata: ${JSON.stringify(this.player)}\n\n`,
        )
        this.streams.add(response)
        this.notify()
        response.on('close', () => {
          this.streams.delete(response)
          this.notify()
        })
        return
      }
      if (url.pathname === '/api/command' && request.method === 'POST') {
        const parsed = remoteCommandSchema.safeParse(await body(request))
        if (!parsed.success)
          throw new HttpError(400, '操作内容が正しくありません。')
        // The body may arrive after the PC revoked this session.
        if (this.authorized(request).id !== controller.id)
          throw new HttpError(401, '接続が解除されました。')
        await this.execute(parsed.data, controller.id)
        json(response, 200, { ok: true })
        return
      }
      throw new HttpError(404, '見つかりません。')
    }
    if (request.method !== 'GET') throw new HttpError(405, '無効な操作です。')
    const asset = /^\/assets\/([a-zA-Z0-9_.-]+\.(js|css))$/.exec(url.pathname)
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
      asset
        ? asset[2] === 'js'
          ? 'text/javascript'
          : 'text/css'
        : 'text/html; charset=utf-8',
    )
    response.end(bytes)
  }
  async close() {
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
  }
}
