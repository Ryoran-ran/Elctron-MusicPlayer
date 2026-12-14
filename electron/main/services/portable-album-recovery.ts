import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import type {
  PortableAlbumRecovery,
  PortableAlbumTransfer,
} from '../../../shared/portable-album-transfer'
import type {
  LibraryRepository,
  PendingPortableRecovery,
} from '../repositories/library'
import { exists, hashFile } from './importer'
import { relativePath, safePath } from './paths'
import { extractPortableAlbum } from './portable-album-transfer'
import { scanLibrary } from './scanner'

export class PortableRecoveryError extends Error {}

export function portableRecoveryState(
  repository: LibraryRepository,
  recovery: PortableAlbumRecovery,
) {
  const album = repository.list().find(({ id }) => id === recovery.albumId)
  if (!album && !repository.portableDeletedAlbum(recovery.albumId))
    throw new PortableRecoveryError(
      'このPCで復旧できるアルバムIDが見つかりません。',
    )
  const existing = new Map(
    [...(album?.tracks ?? []), ...(album?.deletedTracks ?? [])].map((track) => [
      track.id,
      track,
    ]),
  )
  const tracks = recovery.tracks.map(({ id, hash }) => {
    const previous = existing.get(id)
    const deleted = repository.portableDeletedTrack(id)
    if (
      !previous &&
      (deleted?.albumId !== recovery.albumId || deleted.hash !== hash)
    )
      throw new PortableRecoveryError(
        'このPCで復旧できる曲IDと保存済み音源が一致しません。',
      )
    return {
      previous,
      stamp: [
        deleted?.revision,
        previous?.filePath,
        previous?.deletedAt,
        previous?.missing,
      ],
    }
  })
  return {
    album,
    tracks,
    complete: tracks.every(({ previous }) => previous && !previous.deletedAt),
    stamp: JSON.stringify([
      album?.folderPath,
      tracks.map(({ stamp }) => stamp),
    ]),
  }
}

function recoveryWork(id: string) {
  return `.dance-imports/restore-${id}`
}

export async function recoverInterruptedPortableRecovery(
  root: string,
  repository: LibraryRepository,
) {
  const pending = repository.pendingPortableRecovery()
  if (!pending) return
  const work = recoveryWork(pending.id)
  if (!pending.committed) {
    for (const { name, filePath } of pending.files) {
      if (!(await exists(path.join(root, filePath)))) continue
      const target = await safePath(root, filePath)
      const staged = await lstat(await safePath(root, `${work}/${name}`))
      const published = await lstat(target)
      if (staged.dev === published.dev && staged.ino === published.ino)
        await unlink(target)
    }
  }
  // Clear the journal first so a crash during stage cleanup cannot lose the rollback references.
  repository.setPendingPortableRecovery(null)
  if (await exists(path.join(root, work)))
    await rm(await safePath(root, work), { recursive: true, force: true })
}

export async function restorePortableAlbum(
  root: string,
  repository: LibraryRepository,
  file: string,
  manifest: PortableAlbumTransfer,
  recovery: PortableAlbumRecovery,
  stamp: string,
  signal: AbortSignal,
) {
  await recoverInterruptedPortableRecovery(root, repository)
  const state = portableRecoveryState(repository, recovery)
  if (state.stamp !== stamp)
    throw new PortableRecoveryError(
      'PCで曲の状態が変わりました。確認してから送り直してください。',
    )

  const id = randomUUID()
  const staging = path.join(root, recoveryWork(id))
  await mkdir(path.join(root, '.dance-imports'), { recursive: true })
  await safePath(root, '.dance-imports')
  await mkdir(staging)
  let journaled = false
  let committed = false
  try {
    await extractPortableAlbum(file, manifest, staging, signal)
    const { albums } = await scanLibrary(staging, undefined, {
      signal,
      onMetadata: () => {},
    })
    const durations = new Map(
      albums.flatMap((album) =>
        album.tracks.map((track) => [track.filePath, track.duration]),
      ),
    )
    const folderPath =
      state.album?.folderPath ??
      `albums/復旧したアルバム-${recovery.albumId}-${id.slice(0, 8)}`
    const pending: PendingPortableRecovery = { id, committed: false, files: [] }
    const tracks: Parameters<
      LibraryRepository['commitPortableRecovery']
    >[1][number][] = []
    for (const [index, identity] of recovery.tracks.entries()) {
      signal.throwIfAborted()
      const previous = state.tracks[index].previous
      if (previous && !previous.deletedAt) continue
      const item = manifest.tracks[index]
      let filePath: string | undefined
      if (previous && (await exists(path.join(root, previous.filePath)))) {
        if (
          (await hashFile(await safePath(root, previous.filePath), signal)) !==
          identity.hash
        )
          throw new PortableRecoveryError(
            'PCの音源と端末に保存された音源が一致しません。',
          )
      } else {
        if (
          previous &&
          repository.importedHash(previous.filePath) !== identity.hash
        )
          throw new PortableRecoveryError(
            'PCで欠けている音源と保存済み音源の対応を確認できません。',
          )
        filePath = path.posix.join(
          folderPath,
          `復旧-${identity.id}-${id.slice(0, 8)}${path.extname(item.name)}`,
        )
        pending.files.push({ name: item.name, filePath })
      }
      tracks.push({
        id: identity.id,
        previous,
        filePath,
        details: item.details,
        duration: durations.get(item.name) ?? null,
      })
    }
    if (!tracks.length) return { imported: 0, skipped: recovery.tracks.length }
    const cover = !state.album ? manifest.cover : null
    const coverPath = cover && path.posix.join(folderPath, cover.name)
    if (cover && coverPath)
      pending.files.push({ name: cover.name, filePath: coverPath })

    if (pending.files.length) {
      let folder = root
      for (const component of folderPath.split('/')) {
        if (!component || component === '..' || component.includes('\\'))
          throw new Error('無効な保存先です。')
        folder = path.join(folder, component)
        if (!(await exists(folder))) await mkdir(folder)
        await safePath(root, relativePath(root, folder) || '.')
      }
    }
    repository.setPendingPortableRecovery(pending)
    journaled = true
    for (const { name, filePath } of pending.files) {
      signal.throwIfAborted()
      const parent = await safePath(root, path.posix.dirname(filePath))
      await link(
        path.join(staging, name),
        path.join(parent, path.posix.basename(filePath)),
      )
    }
    signal.throwIfAborted()
    repository.commitPortableRecovery(
      {
        id: recovery.albumId,
        folderPath,
        details: manifest.album,
        coverPath,
        adjustment: cover?.adjustment,
      },
      tracks,
      pending,
    )
    committed = true
    return {
      imported: tracks.length,
      skipped: recovery.tracks.length - tracks.length,
    }
  } finally {
    if (journaled) {
      if (committed)
        await recoverInterruptedPortableRecovery(root, repository).catch(
          console.error,
        )
      else await recoverInterruptedPortableRecovery(root, repository)
    } else {
      await rm(staging, { recursive: true, force: true })
    }
  }
}
