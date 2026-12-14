import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import path from 'node:path'
import {
  BlobReader,
  ZipReader,
  type FileEntry,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import {
  PORTABLE_ALBUM_MANIFEST,
  PORTABLE_ALBUM_MANIFEST_MAX_BYTES,
  PORTABLE_ALBUM_MAX_BYTES,
  PORTABLE_ALBUM_MAX_TRACKS,
  portableAlbumTransferSchema,
  type PortableAlbumTransfer,
} from '../../../shared/portable-album-transfer'

class TransferReader extends BlobReader {
  override readUint8Array(offset: number, length: number) {
    if (length > 8 * 1024 ** 2)
      throw new Error('ZIPのファイル一覧が大きすぎます。')
    return super.readUint8Array(offset, length)
  }
}

export async function withPortableAlbum<T>(
  file: string,
  signal: AbortSignal,
  use: (
    manifest: PortableAlbumTransfer,
    entries: ReadonlyMap<string, FileEntry>,
  ) => Promise<T> | T,
) {
  const info = await lstat(file)
  if (!info.isFile() || info.size > PORTABLE_ALBUM_MAX_BYTES)
    throw new Error('Portable版から書き出した1 GiB以下のZIPを選んでください。')
  const reader = new ZipReader(new TransferReader(await openAsBlob(file)), {
    useWebWorkers: false,
  })
  try {
    const entries = new Map<string, FileEntry>()
    for await (const entry of reader.getEntriesGenerator()) {
      signal.throwIfAborted()
      if (
        entry.directory ||
        entry.encrypted ||
        ![0, 8].includes(entry.compressionMethod) ||
        entries.has(entry.filename) ||
        entries.size >= PORTABLE_ALBUM_MAX_TRACKS + 2
      )
        throw new Error('ZIPのファイル構成が正しくありません。')
      entries.set(entry.filename, entry)
    }
    const entry = entries.get(PORTABLE_ALBUM_MANIFEST)
    if (!entry || entry.uncompressedSize > PORTABLE_ALBUM_MANIFEST_MAX_BYTES)
      throw new Error('Portable版から書き出したアルバムZIPを選んでください。')
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let text = ''
    let bytes = 0
    await entry.getData(
      new WritableStream<Uint8Array>({
        write(chunk) {
          bytes += chunk.byteLength
          if (bytes > entry.uncompressedSize)
            throw new Error('アルバム情報が大きすぎます。')
          text += decoder.decode(chunk, { stream: true })
        },
      }),
      { checkCrc32: true, signal },
    )
    text += decoder.decode()
    const manifest = portableAlbumTransferSchema.parse(JSON.parse(text))
    const files = manifest.cover
      ? [...manifest.tracks, manifest.cover]
      : manifest.tracks
    if (
      entries.size !== files.length + 1 ||
      files.some(
        (item) => entries.get(item.name)?.uncompressedSize !== item.bytes,
      ) ||
      files.reduce(
        (total, item) => total + item.bytes,
        entry.uncompressedSize,
      ) > PORTABLE_ALBUM_MAX_BYTES
    )
      throw new Error('ZIPの内容と曲情報が一致しません。')
    return await use(manifest, entries)
  } finally {
    await reader.close()
  }
}

export async function extractPortableAlbum(
  file: string,
  expected: PortableAlbumTransfer,
  destination: string,
  signal: AbortSignal,
) {
  await withPortableAlbum(file, signal, async (manifest, entries) => {
    if (JSON.stringify(manifest) !== JSON.stringify(expected))
      throw new Error('ZIPの内容が変わりました。もう一度選択してください。')
    const files = manifest.cover
      ? [...manifest.tracks, manifest.cover]
      : manifest.tracks
    for (const item of files) {
      signal.throwIfAborted()
      const hash = createHash('sha256')
      let bytes = 0
      // File names come from the validated manifest, never from ZIP paths.
      const handle = await open(path.join(destination, item.name), 'wx', 0o600)
      try {
        await entries.get(item.name)!.getData(
          new WritableStream<Uint8Array>({
            async write(chunk) {
              bytes += chunk.byteLength
              if (bytes > item.bytes)
                throw new Error('ZIP内のファイルサイズが正しくありません。')
              hash.update(chunk)
              await handle.writeFile(chunk)
            },
          }),
          { checkCrc32: true, signal },
        )
      } finally {
        await handle.close()
      }
      if (bytes !== item.bytes || hash.digest('hex') !== item.hash)
        throw new Error('ZIP内の音源または画像が破損しています。')
    }
  })
}
