import {
  BlobReader,
  ZipReader,
  type Entry,
  type FileEntry,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import { audioExtensions } from '../../shared/import'
import { PORTABLE_MAX_BYTES } from '../../shared/portable'

const MAX_ARCHIVE_BYTES = 1024 ** 3
const MAX_ENTRIES = 1024
const MAX_READ_BYTES = 8 * 1024 ** 2

export interface ZipAudioFile {
  name: string
  extract(signal: AbortSignal): Promise<File>
}

class AudioZipReader extends BlobReader {
  override readUint8Array(offset: number, length: number) {
    // zip.js reads the entire central directory at once. Bound that read even
    // when the archive claims that its directory spans most of the file.
    if (length > MAX_READ_BYTES)
      throw new Error('ZIPのファイル一覧が大きすぎます。')
    return super.readUint8Array(offset, length)
  }
}

async function extractAudio(
  entry: FileEntry,
  name: string,
  signal: AbortSignal,
) {
  const chunks: BlobPart[] = []
  let bytes = 0
  const output = new WritableStream<Uint8Array<ArrayBuffer>>({
    write(chunk) {
      bytes += chunk.byteLength
      if (bytes > entry.uncompressedSize)
        throw new Error('Invalid ZIP entry size')
      chunks.push(chunk)
    },
  })
  try {
    await entry.getData(output, { checkCrc32: true, signal })
    if (bytes !== entry.uncompressedSize)
      throw new Error('Invalid ZIP entry size')
    return new File(chunks, name)
  } catch (error) {
    signal.throwIfAborted()
    throw new Error('ZIP内の音源を読み込めませんでした。', { cause: error })
  }
}

export async function readAudioZip(file: File, signal: AbortSignal) {
  signal.throwIfAborted()
  if (file.size > MAX_ARCHIVE_BYTES)
    throw new Error('1 GiB以下のZIPを選んでください。')

  const reader = new ZipReader(new AudioZipReader(file), {
    useWebWorkers: false,
  })
  const entries: Entry[] = []
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      signal.throwIfAborted()
      entries.push(entry)
      if (entries.length > MAX_ENTRIES) break
    }
  } catch (error) {
    signal.throwIfAborted()
    throw new Error('ZIPを読み込めませんでした。ファイルを確認してください。', {
      cause: error,
    })
  } finally {
    await reader.close()
  }
  if (entries.length > MAX_ENTRIES)
    throw new Error('ZIPに含まれるファイルやフォルダが多すぎます。')

  const audio: ZipAudioFile[] = []
  let totalBytes = 0
  for (const entry of entries) {
    if (entry.directory) continue
    const path = entry.filename.split(/[\\/]/)
    const name = path.at(-1) ?? ''
    if (
      !audioExtensions.test(name) ||
      path.some((part) => part === '__MACOSX' || part.startsWith('.'))
    )
      continue
    if (entry.encrypted)
      throw new Error('パスワード付きのZIPは取り込めません。')
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8)
      throw new Error('このZIPの圧縮方式には対応していません。')
    const bytes = entry.uncompressedSize
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > PORTABLE_MAX_BYTES)
      throw new Error('ZIPの中の音源は1曲128 MiBまで取り込めます。')
    if (!bytes) continue
    totalBytes += bytes
    if (totalBytes > MAX_ARCHIVE_BYTES)
      throw new Error('展開後の音源の合計は1 GiBまで取り込めます。')
    audio.push({ name, extract: (signal) => extractAudio(entry, name, signal) })
  }
  if (!audio.length)
    throw new Error('ZIPにMP3・M4A・WAVの音源が見つかりませんでした。')
  return audio
}
