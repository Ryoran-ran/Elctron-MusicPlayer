import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import {
  PORTABLE_MAX_BYTES,
  portableAudioSchema,
} from '../../../shared/portable'
import type { LibrarySnapshot } from '../../../shared/types'

export async function portableAudio(
  snapshot: LibrarySnapshot,
  id: number,
  hostId: string,
  resolve: (id: number, token: string) => Promise<string>,
) {
  const album = snapshot.albums.find((album) =>
    album.tracks.some(
      (track) => track.id === id && !track.missing && !track.deletedAt,
    ),
  )
  const track = album?.tracks.find((track) => track.id === id)
  if (!album || !track) throw new Error('音源が見つかりません。')
  const file = await open(
    await resolve(id, snapshot.token),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  )
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size <= 0 || info.size > PORTABLE_MAX_BYTES)
      throw new Error('技術検証では1曲128MiB以下の音源を使用してください。')
    const mime = {
      '.mp3': 'audio/mpeg',
      '.m4a': 'audio/mp4',
      '.wav': 'audio/wav',
    }[path.extname(track.filePath).toLowerCase()]
    if (!mime) throw new Error('対応する音源ではありません。')
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      )
      if (!bytesRead) throw new Error('音源が変更されました。')
      offset += bytesRead
    }
    const after = await file.stat()
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs)
      throw new Error('音源が変更されました。')
    const metadata = portableAudioSchema.parse({
      hostId,
      hash: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      mime,
      album: {
        id: album.id,
        title: album.title,
        artist: album.artist,
        memo: album.memo,
        tags: album.tags,
        coverAdjustment: album.coverAdjustment,
      },
      track: {
        id: track.id,
        title: track.title,
        artist: track.artist,
        memo: track.memo,
        tags: track.tags,
        duration: track.duration,
        bpm: track.bpm,
        trackNumber: track.trackNumber,
      },
    })
    return { metadata, bytes }
  } finally {
    await file.close()
  }
}
