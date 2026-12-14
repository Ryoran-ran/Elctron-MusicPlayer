import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import type {
  LibraryRepository,
  PendingAlbumPurge,
  PendingPurge,
  PendingTrackPurge,
} from '../repositories/library'
import { safePath } from './paths'
import { audioExtensions } from './scanner'
import { hashFile } from './importer'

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

function stagedFiles(pending: PendingPurge) {
  const name = `.dance-imports/purge-${pending.id}`
  return 'filePaths' in pending
    ? pending.filePaths.map((filePath, index) => ({
        filePath,
        stage: `${name}-${index}`,
      }))
    : [{ filePath: pending.filePath, stage: name }]
}

function checkAudioPath(filePath: string) {
  if (!audioExtensions.has(path.posix.extname(filePath).toLowerCase()))
    throw new Error('登録された音源のパスを確認できませんでした。')
}

function checkCoverPath(filePath: string) {
  if (!/\.(?:jpe?g|png|webp)$/i.test(filePath))
    throw new Error('ジャケット画像のパスを確認できませんでした。')
}

export async function recoverMediaPurge(
  root: string,
  repository: LibraryRepository,
): Promise<void> {
  const pending = repository.pendingPurge()
  if (!pending) return
  for (const { filePath, stage } of stagedFiles(pending)) {
    const staged = await regularFile(root, stage)
    if (!staged) continue
    if (!pending.committed) {
      if (!('filePaths' in pending)) checkAudioPath(filePath)
      else if (!audioExtensions.has(path.posix.extname(filePath).toLowerCase()))
        checkCoverPath(filePath)
      // Validate the full path before rebuilding the destination, even when the file is missing.
      await regularFile(root, filePath)
      const folder = await safePath(root, path.posix.dirname(filePath))
      const destination = path.join(folder, path.posix.basename(filePath))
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
  repository.setPendingPurge(null)
}

export async function purgeTrackCopy(
  root: string,
  repository: LibraryRepository,
  id: number,
): Promise<void> {
  await recoverMediaPurge(root, repository)
  const track = repository.track(id)
  if (!track?.deletedAt) throw new Error('完全に削除する曲が見つかりません。')
  const { filePath } = track
  checkAudioPath(filePath)
  const original = await regularFile(root, filePath)
  const hash = original
    ? await hashFile(original).catch(() => null)
    : repository.importedHash(filePath)
  if (!original) {
    repository.purgeDeletedTrack(id, filePath, null, hash)
    return
  }

  const pending: PendingTrackPurge = {
    id: randomUUID(),
    filePath,
    committed: false,
  }
  await stagePurge(root, repository, pending, [original], () =>
    repository.purgeDeletedTrack(id, filePath, pending, hash),
  )
}

export async function purgeAlbumCopies(
  root: string,
  repository: LibraryRepository,
  id: number,
  trackIds: number[],
) {
  await recoverMediaPurge(root, repository)
  const album = repository.list().find((item) => item.id === id)
  if (!album) throw new Error('削除するアルバムが見つかりません。')
  const tracks = [...album.tracks, ...album.deletedTracks]
  const expected = new Set(trackIds)
  if (
    tracks.length !== expected.size ||
    tracks.some((track) => !expected.has(track.id))
  )
    throw new Error('アルバムの曲が変わりました。対象を確認し直してください。')
  const paths = tracks.map(({ filePath }) => {
    checkAudioPath(filePath)
    if (path.posix.dirname(filePath) !== album.folderPath)
      throw new Error('アルバムの保存先にある曲を確認できませんでした。')
    return filePath
  })
  for (const cover of repository.unsharedAlbumCovers(id)) {
    checkCoverPath(cover)
    paths.push(cover)
  }
  const filePaths: string[] = []
  const originals: string[] = []
  const hashes = new Map<string, string | null>()
  for (const filePath of paths) {
    const original = await regularFile(root, filePath)
    if (audioExtensions.has(path.posix.extname(filePath).toLowerCase()))
      hashes.set(
        filePath,
        original
          ? await hashFile(original).catch(() => null)
          : repository.importedHash(filePath),
      )
    if (original) {
      filePaths.push(filePath)
      originals.push(original)
    }
  }
  if (!filePaths.length) {
    repository.purgeAlbum(id, null, hashes)
    return
  }
  const pending: PendingAlbumPurge = {
    id: randomUUID(),
    filePaths,
    committed: false,
  }
  await stagePurge(root, repository, pending, originals, () =>
    repository.purgeAlbum(id, pending, hashes),
  )
}

async function stagePurge(
  root: string,
  repository: LibraryRepository,
  pending: PendingPurge,
  originals: string[],
  commit: () => void,
) {
  await mkdir(path.join(root, '.dance-imports'), { recursive: true })
  const staging = await safePath(root, '.dance-imports')
  repository.setPendingPurge(pending)
  try {
    for (const [index, { stage }] of stagedFiles(pending).entries())
      await rename(
        originals[index],
        path.join(staging, path.posix.basename(stage)),
      )
    commit()
  } catch (error) {
    await recoverMediaPurge(root, repository)
    throw error
  }
}
