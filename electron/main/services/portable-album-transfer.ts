import path from 'node:path'
import type { Entry, FileEntry } from '@zip.js/zip.js/lib/zip-core-native.js'
import {
  PORTABLE_ALBUM_MANIFEST,
  PORTABLE_ALBUM_MANIFEST_MAX_BYTES,
  PORTABLE_ALBUM_MAX_BYTES,
  PORTABLE_ALBUM_MAX_TRACKS,
  portableAlbumTransferSchema,
  type PortableAlbumTransfer,
} from '../../../shared/portable-album-transfer'
import { withZipArchive, writeZipEntry } from './zip-archive'

export async function readPortableAlbum(
  entries: readonly Entry[],
  signal: AbortSignal,
) {
  const filesByName = new Map<string, FileEntry>()
  for (const entry of entries) {
    signal.throwIfAborted()
    if (
      entry.directory ||
      entry.encrypted ||
      ![0, 8].includes(entry.compressionMethod) ||
      filesByName.has(entry.filename) ||
      filesByName.size >= PORTABLE_ALBUM_MAX_TRACKS + 2
    )
      throw new Error('ZIPのファイル構成が正しくありません。')
    filesByName.set(entry.filename, entry)
  }
  const entry = filesByName.get(PORTABLE_ALBUM_MANIFEST)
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
    filesByName.size !== files.length + 1 ||
    files.some(
      (item) => filesByName.get(item.name)?.uncompressedSize !== item.bytes,
    ) ||
    files.reduce((total, item) => total + item.bytes, entry.uncompressedSize) >
      PORTABLE_ALBUM_MAX_BYTES
  )
    throw new Error('ZIPの内容と曲情報が一致しません。')
  return { manifest, filesByName }
}

export async function withPortableAlbum<T>(
  file: string,
  signal: AbortSignal,
  use: (
    manifest: PortableAlbumTransfer,
    entries: ReadonlyMap<string, FileEntry>,
  ) => Promise<T> | T,
) {
  return withZipArchive(file, signal, async (entries) => {
    const { manifest, filesByName } = await readPortableAlbum(entries, signal)
    return use(manifest, filesByName)
  })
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
      // File names come from the validated manifest, never from ZIP paths.
      await writeZipEntry(
        entries.get(item.name)!,
        path.join(destination, item.name),
        signal,
        item.hash,
      )
    }
  })
}
