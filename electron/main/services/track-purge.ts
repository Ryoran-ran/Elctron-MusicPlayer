import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import type {
  LibraryRepository,
  PendingTrackPurge,
} from '../repositories/library'
import { safePath } from './paths'
import { audioExtensions } from './scanner'

function missing(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes(
    (error as NodeJS.ErrnoException).code ?? '',
  )
}

async function regularFile(
  root: string,
  relative: string,
): Promise<string | null> {
  try {
    const file = await safePath(root, relative)
    if (!(await lstat(file)).isFile())
      throw new Error('通常のファイルを確認できませんでした。')
    return file
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

function stagePath(pending: PendingTrackPurge) {
  return `.dance-imports/purge-${pending.id}`
}

function checkAudioPath(filePath: string) {
  if (!audioExtensions.has(path.posix.extname(filePath).toLowerCase()))
    throw new Error('登録された音源のパスを確認できませんでした。')
}

export async function recoverTrackPurge(
  root: string,
  repository: LibraryRepository,
): Promise<void> {
  const pending = repository.pendingTrackPurge()
  if (!pending) return
  const staged = await regularFile(root, stagePath(pending))
  if (staged) {
    if (!pending.committed) {
      checkAudioPath(pending.filePath)
      // Validate the full path before rebuilding the destination, even when the file is missing.
      await regularFile(root, pending.filePath)
      const folder = await safePath(root, path.posix.dirname(pending.filePath))
      const destination = path.join(
        folder,
        path.posix.basename(pending.filePath),
      )
      try {
        await link(staged, destination)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const existing = await lstat(destination)
        const original = await lstat(staged)
        // The previous recovery may already have restored the link.
        if (
          !existing.isFile() ||
          existing.dev !== original.dev ||
          existing.ino !== original.ino
        )
          throw new Error(
            '取り込み先に別のファイルがあるため、削除の取り消しを完了できません。',
          )
      }
    }
    await unlink(staged)
  }
  repository.setPendingTrackPurge(null)
}

export async function purgeTrackCopy(
  root: string,
  repository: LibraryRepository,
  id: number,
): Promise<void> {
  await recoverTrackPurge(root, repository)
  const track = repository.track(id)
  if (!track?.deletedAt) throw new Error('完全に削除する曲が見つかりません。')
  const { filePath } = track
  checkAudioPath(filePath)
  const original = await regularFile(root, filePath)
  if (!original) {
    repository.purgeDeletedTrack(id, filePath, null)
    return
  }

  await mkdir(path.join(root, '.dance-imports'), { recursive: true })
  const staging = await safePath(root, '.dance-imports')
  const pending = { id: randomUUID(), filePath, committed: false }
  const staged = path.join(staging, path.posix.basename(stagePath(pending)))
  repository.setPendingTrackPurge(pending)
  try {
    await rename(original, staged)
    repository.purgeDeletedTrack(id, filePath, pending)
  } catch (error) {
    await recoverTrackPurge(root, repository)
    throw error
  }
}
