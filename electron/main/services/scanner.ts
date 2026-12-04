import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { parseFile } from 'music-metadata'
import { relativePath, safePath } from './paths'

export interface ScannedTrack {
  title: string
  artist: string
  trackNumber: number
  filePath: string
  duration: number | null
}
export interface ScannedAlbum {
  title: string
  artist: string
  folderPath: string
  coverPath: string | null
  tracks: ScannedTrack[]
}
export const audioExtensions = new Set(['.mp3', '.wav', '.m4a'])
export const coverNames = /^(cover|front|folder)\.(jpg|jpeg|png|webp)$/i
const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' })

export async function scanLibrary(
  root: string,
  existingPaths = new Set<string>(),
  options?: {
    signal: AbortSignal
    onMetadata: (file: string, done: boolean) => void
  },
): Promise<{ albums: ScannedAlbum[]; warnings: string[] }> {
  const albums: ScannedAlbum[] = []
  const warnings: string[] = []
  async function visit(folder: string): Promise<void> {
    options?.signal.throwIfAborted()
    // A failed directory read aborts the scan, preventing false missing-file updates.
    const entries = (await readdir(folder, { withFileTypes: true })).sort(
      (a, b) => collator.compare(a.name, b.name),
    )
    const files = entries.filter(
      (entry) =>
        entry.isFile() &&
        audioExtensions.has(path.extname(entry.name).toLowerCase()),
    )
    if (files.length) {
      const tracks: ScannedTrack[] = []
      let artist = ''
      for (const [index, file] of files.entries()) {
        options?.signal.throwIfAborted()
        const absolute = path.join(folder, file.name)
        const filePath = relativePath(root, absolute)
        const fallback = path.basename(file.name, path.extname(file.name))
        const prefix = /^\s*(\d{1,3})(?:[\s._-]|$)/.exec(file.name)
        const track: ScannedTrack = {
          title: fallback,
          artist: '',
          trackNumber: prefix ? Number(prefix[1]) : index + 1,
          filePath,
          duration: null,
        }
        // Existing metadata is retained, so repeat scans need no metadata decoding.
        if (!existingPaths.has(filePath)) {
          options?.onMetadata(file.name, false)
          options?.signal.throwIfAborted()
          try {
            const safe = await safePath(root, filePath)
            const metadata = await parseFile(safe, {
              duration: true,
              skipCovers: true,
            })
            track.title = metadata.common.title?.trim() || fallback
            track.artist = metadata.common.artist?.trim() || ''
            if (metadata.common.track.no && metadata.common.track.no > 0)
              track.trackNumber = metadata.common.track.no
            const duration = metadata.format.duration
            track.duration =
              duration && Number.isFinite(duration) ? duration : null
            artist ||= metadata.common.albumartist?.trim() || track.artist
          } catch {
            options?.signal.throwIfAborted()
            warnings.push(
              `${filePath}: 曲情報を取得できませんでした。ファイル名で登録しました。`,
            )
          }
        }
        options?.signal.throwIfAborted()
        if (!existingPaths.has(filePath)) options?.onMetadata(file.name, true)
        tracks.push(track)
      }
      const cover = entries.find(
        (entry) => entry.isFile() && coverNames.test(entry.name),
      )
      albums.push({
        title: path.basename(folder),
        artist,
        folderPath: relativePath(root, folder) || '.',
        coverPath: cover
          ? relativePath(root, path.join(folder, cover.name))
          : null,
        tracks,
      })
    }
    for (const entry of entries) {
      options?.signal.throwIfAborted()
      if (
        entry.isDirectory() &&
        !['.dance-covers', '.dance-imports'].includes(entry.name)
      ) {
        const relative = relativePath(root, path.join(folder, entry.name))
        const safe = await safePath(root, relative)
        if ((await stat(safe)).isDirectory()) await visit(safe)
      }
    }
  }
  await visit(root)
  options?.signal.throwIfAborted()
  return { albums, warnings }
}
