import { randomUUID } from 'node:crypto'
import { mkdtemp, open, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  PORTABLE_ALBUM_CHUNK_BYTES,
  type PortableAlbumOffer,
  type PortableAlbumReceipt,
} from '../../../shared/portable-album-transfer'

export class PortableAlbumReceiveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

interface Sender {
  id: string
  name: string
  origin: string
  libraryToken: string
}

interface Transfer {
  id: string
  sender: Sender
  offer: PortableAlbumOffer
  controller: AbortController
  directory: string | null
  received: number
  working: boolean
  timer?: ReturnType<typeof setTimeout>
  recoveryStamp?: string
}

export interface PortableAlbumInboxOptions {
  libraryToken: () => string
  recoveryPreflight?: (
    offer: PortableAlbumOffer,
  ) => { stamp: string; complete: boolean; reimportTitle?: string } | undefined
  approve: (
    offer: PortableAlbumOffer,
    sender: string,
    signal: AbortSignal,
    reimportTitle?: string,
  ) => Promise<boolean>
  import: (
    file: string,
    offer: PortableAlbumOffer,
    libraryToken: string,
    signal: AbortSignal,
    recoveryStamp?: string,
  ) => Promise<PortableAlbumReceipt>
}

export class PortableAlbumInbox {
  private current: Transfer | null = null

  constructor(private readonly options: PortableAlbumInboxOptions) {}

  libraryToken() {
    return this.options.libraryToken()
  }

  cancel(senderId?: string) {
    const transfer = this.current
    if (!transfer || (senderId && transfer.sender.id !== senderId)) return
    transfer.controller.abort()
    if (!transfer.working) void this.dispose(transfer).catch(console.error)
  }

  private async dispose(transfer: Transfer) {
    if (this.current !== transfer) return
    this.current = null
    clearTimeout(transfer.timer)
    if (transfer.directory)
      await rm(transfer.directory, { recursive: true, force: true })
  }

  private watchClient(transfer: Transfer, response: ServerResponse) {
    const closed = () => {
      if (!response.writableFinished) transfer.controller.abort()
    }
    if (response.destroyed) closed()
    response.once('close', closed)
    return () => response.off('close', closed)
  }

  private find(sender: Sender, id: string) {
    const transfer = this.current
    if (
      !transfer ||
      transfer.id !== id ||
      transfer.sender.id !== sender.id ||
      transfer.sender.origin !== sender.origin ||
      transfer.controller.signal.aborted
    )
      throw new PortableAlbumReceiveError(
        409,
        '受け取りの確認が無効になりました。スマホから送り直してください。',
      )
    if (transfer.sender.libraryToken !== sender.libraryToken) {
      this.cancel(sender.id)
      throw new PortableAlbumReceiveError(
        409,
        'PCのライブラリが切り替わりました。スマホから送り直してください。',
      )
    }
    return transfer
  }

  async request(
    sender: Sender,
    offer: PortableAlbumOffer,
    response: ServerResponse,
  ) {
    const previous = this.current
    if (previous) {
      if (previous.offer.recovery && offer.recovery) {
        const ids = new Set(previous.offer.recovery.tracks.map(({ id }) => id))
        if (offer.recovery.tracks.some(({ id }) => ids.has(id)))
          throw new PortableAlbumReceiveError(
            409,
            '同じ曲を先に受け付けた端末から復旧しています。完了後に保存済み音源が紐づきます。',
          )
      }
      if (
        previous.working ||
        previous.sender.id !== sender.id ||
        previous.sender.origin !== sender.origin
      )
        throw new PortableAlbumReceiveError(
          409,
          '別のアルバムを受け取り中です。完了してから送ってください。',
        )
      this.cancel(sender.id)
    }
    const recovery = this.options.recoveryPreflight?.(offer)
    if (offer.recovery && !recovery)
      throw new PortableAlbumReceiveError(
        409,
        'このPCは保存済み音源からの復旧に対応していません。',
      )
    if (recovery?.complete)
      return { receipt: { imported: 0, skipped: offer.trackCount } }
    const transfer: Transfer = {
      id: randomUUID(),
      sender,
      offer,
      controller: new AbortController(),
      directory: null,
      received: 0,
      working: true,
      recoveryStamp: recovery?.stamp,
    }
    this.current = transfer
    const unwatch = this.watchClient(transfer, response)
    const { signal } = transfer.controller
    try {
      transfer.timer = setTimeout(() => this.cancel(), 90_000)
      const approved = await this.options.approve(
        offer,
        sender.name,
        signal,
        recovery?.reimportTitle,
      )
      if (!approved || signal.aborted)
        throw new PortableAlbumReceiveError(
          409,
          'PCでの受け取りが中止されました。',
        )
      transfer.directory = await mkdtemp(
        path.join(tmpdir(), 'dance-album-inbox-'),
      )
      signal.throwIfAborted()
      clearTimeout(transfer.timer)
      transfer.timer = setTimeout(() => this.cancel(), 10 * 60_000)
      return { id: transfer.id }
    } catch (error) {
      await this.dispose(transfer)
      throw error
    } finally {
      transfer.working = false
      unwatch()
    }
  }

  async append(
    sender: Sender,
    id: string,
    offset: number,
    request: IncomingMessage,
    response: ServerResponse,
  ) {
    const transfer = this.find(sender, id)
    const size = Number(request.headers['content-length'])
    if (transfer.working || !transfer.directory || offset !== transfer.received)
      throw new PortableAlbumReceiveError(
        409,
        '転送位置が一致しません。スマホから送り直してください。',
      )
    if (
      request.headers['content-type'] !== 'application/octet-stream' ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > PORTABLE_ALBUM_CHUNK_BYTES ||
      offset + size > transfer.offer.bytes
    )
      throw new PortableAlbumReceiveError(
        400,
        '転送データのサイズが正しくありません。',
      )
    transfer.working = true
    const unwatch = this.watchClient(transfer, response)
    try {
      const handle = await open(
        path.join(transfer.directory, 'album.zip'),
        offset === 0 ? 'wx' : 'a',
        0o600,
      )
      try {
        let count = 0
        for await (const chunk of request) {
          transfer.controller.signal.throwIfAborted()
          count += chunk.length
          if (count > size)
            throw new PortableAlbumReceiveError(
              400,
              '転送データのサイズが正しくありません。',
            )
          await handle.writeFile(chunk)
        }
        if (count !== size)
          throw new PortableAlbumReceiveError(
            400,
            '転送データが途中で途切れました。',
          )
        transfer.controller.signal.throwIfAborted()
        transfer.received += count
        return transfer.received
      } finally {
        await handle.close()
      }
    } catch (error) {
      await this.dispose(transfer)
      throw error
    } finally {
      transfer.working = false
      unwatch()
    }
  }

  async complete(sender: Sender, id: string, response: ServerResponse) {
    const transfer = this.find(sender, id)
    if (
      transfer.working ||
      !transfer.directory ||
      transfer.received !== transfer.offer.bytes
    )
      throw new PortableAlbumReceiveError(
        409,
        'アルバムの受信が完了していません。',
      )
    transfer.working = true
    const unwatch = this.watchClient(transfer, response)
    try {
      return await this.options.import(
        path.join(transfer.directory, 'album.zip'),
        transfer.offer,
        transfer.sender.libraryToken,
        transfer.controller.signal,
        transfer.recoveryStamp,
      )
    } finally {
      unwatch()
      await this.dispose(transfer)
    }
  }

  cancelRequest(sender: Sender, id: string) {
    this.find(sender, id)
    this.cancel(sender.id)
  }
}
