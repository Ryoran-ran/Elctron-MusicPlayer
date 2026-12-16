import { lstat } from 'node:fs/promises'
import path from 'node:path'
import type { Entry } from '@zip.js/zip.js/lib/zip-core-native.js'
import { audioExtensions, coverNames } from '../../../shared/import'
import { PORTABLE_MAX_BYTES } from '../../../shared/portable'
import {
  PORTABLE_ALBUM_MANIFEST,
  type PortableAlbumTransfer,
} from '../../../shared/portable-album-transfer'
import { MAX_IMAGE_BYTES } from './images'
import { readPortableAlbum } from './portable-album-transfer'
import { MAX_ZIP_BYTES, withZipArchive, writeZipEntry } from './zip-archive'
import type { ImportTask } from './import-task'

type AudioZipFile = {
  index: number
  originalName: string
  name: string
  bytes: number
  crc32?: number
}

type AudioZipPlan = { tracks: AudioZipFile[]; cover?: AudioZipFile }
export type AlbumZip =
  { manifest: PortableAlbumTransfer } | { audioZip: AudioZipPlan }

export async function selectedZip(paths: readonly string[]) {
  for (const file of paths) {
    if (!/\.zip$/i.test(file) || (await lstat(file)).isDirectory()) continue
    if (paths.length !== 1) throw new Error('ZIPは1つずつ選んでください。')
    return file
  }
}

export function audioZipTitle(file: string) {
  return (
    Array.from(path.basename(file, path.extname(file)).trim())
      .slice(0, 200)
      .join('') || '取り込んだ音源'
  )
}

function planAudioZip(
  entries: readonly Entry[],
  signal: AbortSignal,
): AudioZipPlan {
  const tracks: AudioZipFile[] = []
  let cover: AudioZipFile | undefined
  let totalBytes = 0
  const names = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    signal.throwIfAborted()
    const kind = (entry.unixMode ?? 0) & 0o170000
    if (entry.directory || (kind !== 0 && kind !== 0o100000)) continue
    const parts = entry.filename.split(/[\\/]/)
    if (
      parts.some(
        (part) => !part || part.startsWith('.') || part === '__MACOSX',
      ) ||
      /^[a-z]:/i.test(parts[0])
    )
      continue
    const filename = parts.at(-1)!
    const audio = audioExtensions.test(filename)
    if (!audio && (cover || !coverNames.test(filename))) continue
    if (entry.encrypted)
      throw new Error('パスワード付きのZIPは取り込めません。')
    if (![0, 8].includes(entry.compressionMethod))
      throw new Error('このZIPの圧縮方式には対応していません。')
    const bytes = entry.uncompressedSize
    if (
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > (audio ? PORTABLE_MAX_BYTES : MAX_IMAGE_BYTES)
    )
      throw new Error(
        audio
          ? 'ZIPの中の音源は1曲128 MiBまで取り込めます。'
          : 'ZIPの中のジャケット画像は20 MiBまで取り込めます。',
      )
    if (!bytes) continue
    totalBytes += bytes
    if (totalBytes > MAX_ZIP_BYTES)
      throw new Error('ZIPから展開できる音源と画像は合計1 GiBまでです。')
    const extension = path.extname(filename).toLowerCase()
    let stem =
      path
        .basename(filename, path.extname(filename))
        .trim()
        .replace(/[\p{Cc}:]/gu, '_') || '音源'
    if (Buffer.byteLength(stem) > 230)
      stem = Array.from(stem).slice(0, 50).join('')
    let name = stem + extension
    for (
      let duplicate = 2;
      names.has(name.normalize('NFKC').toLowerCase());
      duplicate++
    ) {
      name = `${stem} (${duplicate})${extension}`
    }
    names.add(name.normalize('NFKC').toLowerCase())
    const file = {
      index,
      originalName: entry.filename,
      bytes,
      crc32: entry.crc32,
      name,
    }
    if (audio) tracks.push(file)
    else cover = file
  }
  if (!tracks.length)
    throw new Error('ZIPにMP3・M4A・WAVの音源が見つかりませんでした。')
  return { tracks, cover }
}

export async function inspectAlbumZip(
  file: string,
  signal: AbortSignal,
): Promise<AlbumZip> {
  return withZipArchive(file, signal, async (entries) => {
    if (entries.some((entry) => entry.filename === PORTABLE_ALBUM_MANIFEST)) {
      const { manifest } = await readPortableAlbum(entries, signal)
      return { manifest }
    }
    return { audioZip: planAudioZip(entries, signal) }
  })
}

export async function extractAudioZip(
  file: string,
  expected: AudioZipPlan,
  destination: string,
  task: ImportTask,
) {
  await withZipArchive(file, task.signal, async (entries) => {
    if (
      entries.some((entry) => entry.filename === PORTABLE_ALBUM_MANIFEST) ||
      JSON.stringify(planAudioZip(entries, task.signal)) !==
        JSON.stringify(expected)
    )
      throw new Error('ZIPの内容が変わりました。もう一度選択してください。')
    const files = expected.cover
      ? [...expected.tracks, expected.cover]
      : expected.tracks
    for (const item of files) {
      const entry = entries[item.index]
      if (entry.directory)
        throw new Error('ZIPの内容が変わりました。もう一度選択してください。')
      task.update({ currentFile: item.name })
      // Only generated leaf names are used for writing, never archive paths.
      await writeZipEntry(entry, path.join(destination, item.name), task.signal)
    }
  })
}
