import {
  parsePortableConnection,
  normalizePortableRegistration,
  portableAudioSchema,
  PORTABLE_MAX_BYTES,
} from '../../../shared/portable'
import { cdCatalogRequestPath } from '../../../shared/cd-catalog'
import {
  REMOTE_EVENTS_PATH,
  REMOTE_STATE_PATH,
  remotePlaybackSchema,
  type RemoteCommand,
  type RemoteLibrary,
  type RemotePlayback,
  type RemoteSession,
} from '../../../shared/remote'
import {
  ApiError,
  type MusicClient,
  type MusicSnapshot,
} from '../../../src/remote/client'
import { pairs, savePair, storeAudio, type SavedPair } from '../storage/library'
import {
  PORTABLE_ALBUM_CHUNK_BYTES,
  PORTABLE_ALBUM_LINK_PATH,
  PORTABLE_ALBUM_TRANSFER_PATH,
  portableAlbumLinkSchema,
  type PortableAlbumLinkRequest,
  type PortableAlbumRecovery,
  type PortableAlbumReceipt,
} from '../../../shared/portable-album-transfer'

export interface RemoteSnapshot extends MusicSnapshot {
  connected: boolean
  session: RemoteSession | null
  player: RemotePlayback | null
  library: RemoteLibrary | null
  error: string | null
}
const initial = (): RemoteSnapshot => ({
  phase: 'idle',
  connected: false,
  session: null,
  player: null,
  library: null,
  error: null,
})
const COVER_RETRY_DELAYS = [400, 1200]

function waitForCoverRetry(delay: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, delay)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

export class RemoteProvider implements MusicClient {
  readonly target = 'remote' as const
  coverVersion = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private enabled = false
  private offline = () => {
    if (!this.enabled) return
    this.cancelConnection()
    this.connectionFailed(
      'offline',
      'PCとの通信が切れました。PCの再生は継続します。端末で再生へ切り替えることもできます。',
    )
    this.scheduleReconnect()
  }
  private online = () => {
    if (this.enabled && !this.state.connected) void this.reconnect()
  }
  constructor() {
    window.addEventListener('offline', this.offline)
    window.addEventListener('online', this.online)
  }
  state = initial()
  pair: SavedPair | null = null
  private connection: AbortController | null = null
  private revision = 0
  private busy = false
  private listeners = new Set<() => void>()
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  snapshot = () => this.state
  private update(values: Partial<RemoteSnapshot>) {
    this.state = { ...this.state, ...values }
    for (const listener of this.listeners) listener()
  }
  private connectionFailed(
    phase: 'offline' | 'failed' | 'revoked',
    error: string,
  ) {
    // Keep the first failure visible throughout retries. A revoked credential
    // may require registration, so surface that even during an existing outage.
    if (this.state.error && (phase !== 'revoked' || this.state.phase === phase))
      return
    this.update({ connected: false, phase, error })
  }
  private options(init: RequestInit, signal?: AbortSignal): RequestInit {
    // Supported Chromium versions use this hint for local-network permission.
    const options: RequestInit & { targetAddressSpace: string } = {
      ...init,
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal,
      targetAddressSpace:
        this.pair?.base.includes('127.0.0.1') ||
        this.pair?.base.includes('localhost')
          ? 'loopback'
          : 'local',
      headers: {
        ...init.headers,
        ...(this.pair?.token
          ? { Authorization: `Bearer ${this.pair.token}` }
          : {}),
      },
    }
    return options
  }
  private async json<T>(
    path: string,
    data?: unknown,
    signal?: AbortSignal,
    timeout = 12000,
  ): Promise<T> {
    if (!this.pair) throw new Error('PCを登録してください。')
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.throwIfAborted()
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await fetch(
        `${this.pair.base}${path}`,
        this.options(
          {
            method: data === undefined ? 'GET' : 'POST',
            headers: {
              ...(data === undefined
                ? {}
                : { 'Content-Type': 'application/json' }),
              ...(this.state.session?.controlId
                ? { 'X-Remote-Control': this.state.session.controlId }
                : {}),
            },
            body: data === undefined ? undefined : JSON.stringify(data),
          },
          controller.signal,
        ),
      )
      const value = await response.json()
      if (!response.ok)
        throw new ApiError(
          response.status,
          value.error ?? 'PCへの操作に失敗しました。',
        )
      return value as T
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }
  private connectionMessage(error: unknown, base: string) {
    if (error instanceof ApiError) return error.message
    const crossHTTP =
      location.protocol === 'https:' && new URL(base).protocol === 'http:'
    return crossHTTP
      ? 'PCへ接続できませんでした。公開画面はHTTPSですが、PCの接続先はHTTPです。ブラウザーで通信が制限される場合があります。同じWi-FiとPC側の許可を確認し、iPhoneではPCをHTTPSで起動して証明書を信頼する設定を行ってください。'
      : 'PCへ接続できませんでした。同じWi-Fi・PC側の音源保存の許可・ブラウザーのLAN権限を確認してください。HTTPS接続ではPCの証明書をこの端末が信頼している必要があります。'
  }
  async register(input: string, name: string) {
    const { base, invitation } = parsePortableConnection(
      normalizePortableRegistration(input),
    )
    const saved = (await pairs()).find((pair) => pair.base === base)
    if (saved) {
      await this.connect(saved)
      // An old QR invitation may already be consumed. Reuse the registered
      // credential first; only an explicit fresh invitation can replace a
      // registration rejected by the PC. Network failures must not re-register.
      if (this.state.phase !== 'revoked' || !invitation) return
    }
    if (!invitation)
      throw new Error(
        'この接続先の登録情報がありません。PCの初回登録用QRコードを読み取ってください。',
      )
    const temporary: SavedPair = { base, token: '', hostId: '', name }
    this.disconnect()
    this.pair = temporary
    this.update({ phase: 'loading', error: null })
    try {
      const result = await this.json<{
        deviceToken: string
        hostId: string
        session: RemoteSession
      }>('/api/portable/connect', { token: invitation, name })
      if (
        !/^[a-f0-9]{64}$/.test(result.deviceToken) ||
        !/^[a-f0-9-]{36}$/.test(result.hostId)
      )
        throw new Error('登録情報が正しくありません。')
      const pair = {
        base,
        token: result.deviceToken,
        hostId: result.hostId,
        name: result.session.device.name,
      }
      await savePair(pair)
      await this.connect(pair)
    } catch (error) {
      if (this.pair === temporary) {
        this.pair = null
        this.update(initial())
      }
      throw new Error(this.connectionMessage(error, base))
    }
  }
  async connect(pair: SavedPair) {
    const changedHost = this.pair?.hostId !== pair.hostId
    this.cancelConnection()
    const revision = this.revision
    const controller = new AbortController()
    this.connection = controller
    this.pair = pair
    this.enabled = true
    if (changedHost) this.update({ ...initial(), phase: 'loading' })
    else if (!this.state.error)
      this.update({
        connected: false,
        phase: this.state.library ? 'offline' : 'loading',
      })
    const signal = controller.signal
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      const [session, player, library] = await Promise.all([
        this.json<RemoteSession>('/api/session', undefined, signal),
        this.json<RemotePlayback>(REMOTE_STATE_PATH, undefined, signal),
        this.json<RemoteLibrary>('/api/library', undefined, signal),
      ])
      const playback = remotePlaybackSchema.parse(player)
      const response = await fetch(
        `${pair.base}${REMOTE_EVENTS_PATH}`,
        this.options({}, signal),
      )
      if (response.status === 401)
        throw new ApiError(
          401,
          '端末の登録が解除されました。登録し直してください。',
        )
      if (!response.ok || !response.body) throw new Error('stream')
      if (revision !== this.revision) return
      this.coverVersion++
      this.update({
        session,
        player: playback,
        library,
        connected: true,
        phase: 'connected',
        error: null,
      })
      void this.watch(response.body, controller, revision)
    } catch (error) {
      controller.abort()
      if (revision === this.revision) {
        const revoked = error instanceof ApiError && error.status === 401
        this.connectionFailed(
          revoked ? 'revoked' : this.state.library ? 'offline' : 'failed',
          this.connectionMessage(error, pair.base),
        )
        if (!revoked) this.scheduleReconnect()
      }
    } finally {
      clearTimeout(timer)
    }
  }
  async reconnect() {
    if (this.pair) await this.connect(this.pair)
  }
  async fetchCdCatalog(reference: string): Promise<string> {
    const result = await this.json<{ html: string }>(
      cdCatalogRequestPath(reference),
    )
    return result.html
  }
  async fetchCdCatalogCover(reference: string, cover: string): Promise<string> {
    const result = await this.json<{ image: string }>(
      cdCatalogRequestPath(reference, cover),
    )
    return result.image
  }
  private scheduleReconnect() {
    if (!this.enabled || this.retryTimer) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (this.enabled) void this.reconnect()
    }, 3000)
  }
  loadCover = async (source: string, signal: AbortSignal) => {
    const pair = this.pair
    if (!pair || !/^\/api\/cover\/[1-9]\d*\?v=[a-f0-9]{64}$/.test(source))
      throw new Error('画像が見つかりません。')
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      if (this.pair !== pair) throw new Error('PCの接続先が変わりました。')
      try {
        return await this.fetchCover(`${pair.base}${source}`, signal)
      } catch (error) {
        signal.throwIfAborted()
        const delay = COVER_RETRY_DELAYS[attempt]
        // The PC also returns 404 when it cannot read an advertised jacket.
        const retryable =
          !(error instanceof ApiError) ||
          error.status === 404 ||
          error.status === 408 ||
          error.status === 429 ||
          error.status >= 500
        if (delay === undefined || !retryable || this.pair !== pair) throw error
        await waitForCoverRetry(delay, signal)
      }
    }
  }

  private async fetchCover(url: string, signal: AbortSignal): Promise<Blob> {
    const controller = new AbortController()
    const abort = () => controller.abort(signal.reason)
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => controller.abort(), 6000)
    try {
      const response = await fetch(url, this.options({}, controller.signal))
      if (!response.ok)
        throw new ApiError(response.status, '画像を取得できません。')
      const blob = await response.blob()
      if (blob.size > 2 * 1024 * 1024 || blob.type !== 'image/png')
        throw new ApiError(422, '画像を取得できません。')
      return blob
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
  private async watch(
    stream: ReadableStream<Uint8Array>,
    controller: AbortController,
    revision: number,
  ) {
    try {
      const reader = stream.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      try {
        while (!controller.signal.aborted) {
          const { done, value } = await reader.read()
          if (done) throw new Error('disconnected')
          buffer += decoder.decode(value, { stream: true })
          if (buffer.length > 1_000_000) throw new Error('oversized event')
          let end: number
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const event = buffer.slice(0, end)
            buffer = buffer.slice(end + 2)
            if (revision !== this.revision) return
            const type = /^event: (.+)$/m.exec(event)?.[1]
            const data = /^data: (.+)$/m.exec(event)?.[1]
            if (!data) continue
            if (type === 'state')
              this.update({
                player: remotePlaybackSchema.parse(JSON.parse(data)),
                connected: true,
              })
            if (type === 'session')
              this.update({ session: JSON.parse(data) as RemoteSession })
            if (type === 'revoked') throw new Error('revoked')
            if (type === 'library') {
              const library = await this.json<RemoteLibrary>('/api/library')
              if (revision === this.revision) this.update({ library })
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
    } catch {
      if (revision !== this.revision || controller.signal.aborted) return
      this.connectionFailed(
        'offline',
        'PCとの通信が切れました。PCの再生は継続します。再接続するか、端末で再生へ切り替えてください。',
      )
      this.scheduleReconnect()
    }
  }
  private cancelConnection() {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.revision++
    this.connection?.abort()
    this.connection = null
  }
  dispose() {
    this.enabled = false
    this.cancelConnection()
    window.removeEventListener('offline', this.offline)
    window.removeEventListener('online', this.online)
    this.listeners.clear()
  }
  disconnect() {
    this.enabled = false
    this.cancelConnection()
    this.pair = null
    this.update(initial())
  }
  async claim(takeOverFrom?: string) {
    const session = await this.json<RemoteSession>(
      '/api/claim',
      takeOverFrom ? { takeOverFrom } : {},
    )
    this.update({ session })
    return session
  }
  async release(expectedControlId?: string | null) {
    if (
      expectedControlId !== undefined &&
      expectedControlId !== this.state.session?.controlId
    )
      throw new ApiError(
        409,
        '操作端末が変わりました。現在の状態を確認してください。',
      )
    if (!this.state.session) throw new Error('PCへ接続してください。')
    const session = this.state.session.controlId
      ? await this.json<RemoteSession>('/api/release', {})
      : this.state.session
    this.update({ session })
    return session
  }
  async command(command: RemoteCommand, expectedControlId?: string | null) {
    if (
      expectedControlId !== undefined &&
      expectedControlId !== this.state.session?.controlId
    )
      throw new ApiError(
        409,
        '操作端末が変わりました。現在の状態を確認してください。',
      )
    if (this.busy) throw new Error('前の操作の完了をお待ちください。')
    if (!this.state.connected || !this.state.session?.controlId)
      throw new Error('接続と操作権を確認してください。')
    this.busy = true
    try {
      await this.json('/api/command', command)
    } finally {
      this.busy = false
    }
  }
  async findAlbumLink(request: PortableAlbumLinkRequest, signal: AbortSignal) {
    const value = await this.json<unknown>(
      PORTABLE_ALBUM_LINK_PATH,
      request,
      signal,
    )
    return portableAlbumLinkSchema.nullable().parse(value)
  }
  async sendAlbum(
    zip: Blob,
    title: string,
    trackCount: number,
    signal: AbortSignal,
    progress: (message: string) => void,
    recovery?: PortableAlbumRecovery,
  ): Promise<PortableAlbumReceipt> {
    const pair = this.pair
    if (!pair || !this.state.connected)
      throw new Error('PCへ接続してください。')
    const samePC = () =>
      this.pair?.base === pair.base && this.pair.token === pair.token
    progress('PCで受け取りを確認してください…')
    const start = await this.json<{
      id?: string
      receipt?: PortableAlbumReceipt
    }>(
      PORTABLE_ALBUM_TRANSFER_PATH,
      { title, trackCount, bytes: zip.size, recovery },
      signal,
      95_000,
    ).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404)
        throw new Error('PC版を更新してからアルバムを送ってください。')
      throw error
    })
    if (recovery && start.receipt) return start.receipt
    const { id } = start
    if (!id || !/^[a-f0-9-]{36}$/.test(id))
      throw new Error('PCから受け取り情報を取得できませんでした。')
    const transfer = `${PORTABLE_ALBUM_TRANSFER_PATH}/${id}`
    try {
      for (
        let offset = 0;
        offset < zip.size;
        offset += PORTABLE_ALBUM_CHUNK_BYTES
      ) {
        signal.throwIfAborted()
        if (!samePC()) throw new Error('接続先のPCが変わりました。')
        progress(`PCへ送信中 · ${Math.floor((offset / zip.size) * 100)}%`)
        const part = zip.slice(offset, offset + PORTABLE_ALBUM_CHUNK_BYTES)
        const response = await fetch(
          `${pair.base}${transfer}/chunk/${offset}`,
          this.options(
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: part,
            },
            signal,
          ),
        )
        const result = await response.json()
        if (!response.ok)
          throw new ApiError(
            response.status,
            result.error ?? 'PCへ転送できませんでした。',
          )
        if (result.received !== offset + part.size)
          throw new Error('PC側の受信サイズが一致しません。')
      }
      if (!samePC()) throw new Error('接続先のPCが変わりました。')
      progress('PCでアルバムを取り込み中…')
      return await this.json<PortableAlbumReceipt>(
        `${transfer}/complete`,
        {},
        signal,
        5 * 60_000,
      )
    } catch (error) {
      if (samePC())
        await this.json(`${transfer}/cancel`, {}, undefined, 2000).catch(
          () => {},
        )
      throw error
    }
  }
  async download(
    trackId: number,
    signal: AbortSignal,
    progress: (value: string) => void,
    options: { confirm?: boolean } = {},
  ) {
    signal.throwIfAborted()
    if (!Number.isSafeInteger(trackId) || trackId <= 0)
      throw new Error('曲を選択してください。')
    const pair = this.pair
    if (!pair || !this.state.connected)
      throw new Error('PCへ接続してください。')
    progress('音源と容量を確認中')
    const metadata = portableAudioSchema.parse(
      await this.json(
        `/api/portable/audio/${trackId}/metadata`,
        undefined,
        signal,
      ),
    )
    signal.throwIfAborted()
    if (metadata.hostId !== pair.hostId)
      throw new Error('PCの識別情報が変わりました。登録し直してください。')
    if (
      options.confirm !== false &&
      !window.confirm(
        `「${metadata.track.title}」1曲・約${(metadata.bytes / 1024 / 1024).toFixed(1)}MiBを端末へ保存しますか？`,
      )
    )
      return
    signal.throwIfAborted()
    const response = await fetch(
      `${pair.base}/api/portable/audio/${trackId}?v=${metadata.hash}`,
      this.options({}, signal),
    )
    if (!response.ok || !response.body)
      throw new Error(
        '音源を取得できません。PCへの接続を確認して再試行してください。',
      )
    const reader = response.body.getReader()
    const parts: Uint8Array<ArrayBuffer>[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > metadata.bytes || size > PORTABLE_MAX_BYTES)
          throw new Error('音源の容量が一致しません。')
        parts.push(value as Uint8Array<ArrayBuffer>)
        progress(`ダウンロード中 ${Math.floor((size / metadata.bytes) * 100)}%`)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    if (size !== metadata.bytes)
      throw new Error('ダウンロードが途中で終了しました。保存していません。')
    signal.throwIfAborted()
    let cover: Blob | undefined
    const album = this.state.library?.albums.find(
      (album) => album.id === metadata.album.id,
    )
    if (
      album?.coverUrl &&
      /^\/api\/cover\/[1-9]\d*\?v=[a-f0-9]{64}$/.test(album.coverUrl)
    ) {
      const response = await fetch(
        `${pair.base}${album.coverUrl}`,
        this.options({}, signal),
      )
      if (response.ok) {
        const blob = await response.blob()
        if (blob.size <= 2 * 1024 * 1024 && blob.type === 'image/png')
          cover = blob
      }
    }
    progress('音源を検証して保存中')
    return storeAudio(
      new Blob(parts, { type: metadata.mime }),
      {
        key: `${metadata.hostId}:${metadata.track.id}:${metadata.hash}`,
        title: metadata.track.title,
        album: metadata.album.title,
        mime: metadata.mime,
        metadata,
        albumTrackCount: album?.tracks.length,
        cover,
        coverSource: cover
          ? album?.coverUrl
          : album?.coverUrl
            ? undefined
            : null,
      },
      metadata.hash,
      signal,
    )
  }
}
