import {
  BlobReader,
  BlobWriter,
  TextReader,
  ZipWriter,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import {
  PORTABLE_ALBUM_MANIFEST,
  PORTABLE_ALBUM_MANIFEST_MAX_BYTES,
  PORTABLE_ALBUM_MAX_BYTES,
  portableAlbumTransferSchema,
} from '../../shared/portable-album-transfer'
import type { RemoteLibrary } from '../../shared/remote'
import { editAlbum } from './storage/album-edits'
import {
  ALBUM_EDIT_PREFIX,
  digest,
  getSetting,
  mediaBlob,
  type SavedTrack,
} from './storage/library'
import type { AlbumEdit } from './storage/album-edits'

const audioExtensions = new Map([
  ['audio/mpeg', 'mp3'],
  ['audio/mp4', 'm4a'],
  ['audio/wav', 'wav'],
])
const coverNames = new Map([
  ['image/jpeg', 'cover.jpg'],
  ['image/png', 'cover.png'],
  ['image/webp', 'cover.webp'],
])

export async function buildPortableAlbum(
  key: string,
  album: RemoteLibrary['albums'][number],
  records: SavedTrack[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (records.length !== album.tracks.length || !records.length)
    throw new Error('書き出す曲が見つかりません。')
  const edit = await getSetting<AlbumEdit>(ALBUM_EDIT_PREFIX + key)
  let albumId = edit?.transferId
  if (!albumId) {
    await editAlbum(key, (current) => {
      albumId = current.transferId ?? crypto.randomUUID()
      return { ...current, transferId: albumId }
    })
  }
  const cover = edit?.cover
  const coverName = cover && coverNames.get(cover.type)
  if (cover && !coverName)
    throw new Error('ジャケット画像の形式を確認してください。')
  const stableOrder = album.tracks.every(
    (track, index) =>
      index === 0 ||
      (track.trackNumber ?? 0) > (album.tracks[index - 1].trackNumber ?? 0),
  )
  const tracks = await Promise.all(
    album.tracks.map(async (track, index) => {
      const record = records[index]
      const extension = audioExtensions.get(record.mime)
      if (!extension) throw new Error('書き出せない音源形式が含まれています。')
      return {
        name: `track-${await digest(new Blob([record.key]))}.${extension}`,
        hash: record.hash,
        bytes: record.bytes,
        details: {
          title: track.title,
          artist: track.artist,
          memo: track.memo ?? '',
          tags: track.tags,
          bpm: track.bpm ?? null,
          trackNumber: stableOrder ? (track.trackNumber ?? 0) : index + 1,
        },
      }
    }),
  )
  const manifest = portableAlbumTransferSchema.parse({
    format: 'dance-music-portable-album',
    version: 1,
    albumId,
    album: {
      title: album.title,
      artist: album.artist,
      memo: album.memo ?? '',
      tags: album.tags,
    },
    cover:
      cover && coverName
        ? {
            name: coverName,
            hash: await digest(cover),
            bytes: cover.size,
            adjustment: album.coverAdjustment,
          }
        : null,
    tracks,
  })
  const text = JSON.stringify(manifest)
  const manifestBytes = new TextEncoder().encode(text).byteLength
  if (
    manifestBytes > PORTABLE_ALBUM_MANIFEST_MAX_BYTES ||
    manifestBytes +
      (cover?.size ?? 0) +
      tracks.reduce((sum, track) => sum + track.bytes, 0) >
      PORTABLE_ALBUM_MAX_BYTES - 1024 ** 2
  )
    throw new Error('アルバムが大きすぎます。書き出せるサイズは1 GiBまでです。')

  const writer = new ZipWriter(new BlobWriter('application/zip'), {
    level: 0,
    useWebWorkers: false,
  })
  let zip: Blob
  try {
    await writer.add(PORTABLE_ALBUM_MANIFEST, new TextReader(text))
    if (cover && coverName) await writer.add(coverName, new BlobReader(cover))
    for (const track of tracks) {
      signal?.throwIfAborted()
      const blob = await mediaBlob(track.hash)
      if (blob.size !== track.bytes)
        throw new Error('音源のサイズが保存時の記録と一致しません。')
      await writer.add(track.name, new BlobReader(blob), { signal })
    }
  } finally {
    zip = await writer.close()
  }
  signal?.throwIfAborted()
  return zip
}

export async function exportPortableAlbum(
  key: string,
  album: RemoteLibrary['albums'][number],
  records: SavedTrack[],
) {
  const zip = await buildPortableAlbum(key, album, records)
  const url = URL.createObjectURL(zip)
  const link = document.createElement('a')
  link.href = url
  const safeTitle = Array.from(album.title, (letter) =>
    letter.charCodeAt(0) < 32 || /[\\/:*?"<>|]/u.test(letter) ? '_' : letter,
  )
    .slice(0, 80)
    .join('')
  link.download = `${safeTitle}-Portable.zip`
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
