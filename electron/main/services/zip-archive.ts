import { openAsBlob } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import {
  BlobReader,
  ZipReader,
  type Entry,
  type FileEntry,
} from '@zip.js/zip.js/lib/zip-core-native.js'

export const MAX_ZIP_BYTES = 1024 ** 3
const MAX_ZIP_ENTRIES = 1024

class BoundedZipReader extends BlobReader {
  override readUint8Array(offset: number, length: number) {
    // zip.js reads the entire central directory at once.
    if (length > 8 * 1024 ** 2)
      throw new Error('ZIPのファイル一覧が大きすぎます。')
    return super.readUint8Array(offset, length)
  }
}

export async function withZipArchive<T>(
  file: string,
  signal: AbortSignal,
  use: (entries: readonly Entry[]) => Promise<T> | T,
): Promise<T> {
  signal.throwIfAborted()
  const info = await lstat(file)
  if (!info.isFile() || info.size > MAX_ZIP_BYTES)
    throw new Error('1 GiB以下のZIPファイルを選んでください。')
  const reader = new ZipReader(new BoundedZipReader(await openAsBlob(file)), {
    useWebWorkers: false,
  })
  try {
    const entries: Entry[] = []
    try {
      for await (const entry of reader.getEntriesGenerator()) {
        signal.throwIfAborted()
        entries.push(entry)
        if (entries.length > MAX_ZIP_ENTRIES) break
      }
    } catch (error) {
      signal.throwIfAborted()
      throw new Error(
        'ZIPを読み込めませんでした。ファイルを確認してください。',
        { cause: error },
      )
    }
    if (entries.length > MAX_ZIP_ENTRIES)
      throw new Error('ZIPに含まれるファイルやフォルダが多すぎます。')
    signal.throwIfAborted()
    return await use(entries)
  } finally {
    await reader.close()
  }
}

export async function writeZipEntry(
  entry: FileEntry,
  destination: string,
  signal: AbortSignal,
  expectedHash?: string,
) {
  signal.throwIfAborted()
  const hash = expectedHash ? createHash('sha256') : undefined
  let bytes = 0
  const handle = await open(destination, 'wx', 0o600)
  try {
    await entry.getData(
      new WritableStream<Uint8Array>({
        async write(chunk) {
          bytes += chunk.byteLength
          if (bytes > entry.uncompressedSize)
            throw new Error('ZIP内のファイルサイズが正しくありません。')
          hash?.update(chunk)
          await handle.writeFile(chunk)
        },
      }),
      { checkCrc32: true, signal },
    )
    if (
      bytes !== entry.uncompressedSize ||
      (hash && hash.digest('hex') !== expectedHash)
    )
      throw new Error('ZIP内のファイルの内容が一致しません。')
  } catch (error) {
    signal.throwIfAborted()
    throw new Error('ZIP内の音源または画像が破損しています。', { cause: error })
  } finally {
    await handle.close()
  }
}
