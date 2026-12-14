import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import type {
  PortableAlbumRecovery,
  PortableAlbumTransfer,
} from '../../../shared/portable-album-transfer'
import {
  portableTitleKey,
  type LibraryRepository,
  type PendingPortableRecovery,
} from '../repositories/library'
import type { Album, PortableTrackLink } from '../../../shared/types'
import { exists, hashFile } from './importer'
import { relativePath, safePath } from './paths'
import { extractPortableAlbum } from './portable-album-transfer'
import { scanLibrary } from './scanner'

export class PortableRecoveryError extends Error {}

export function portableRecoveryState(
  repository: LibraryRepository,
  recovery: PortableAlbumRecovery,
  title: string,
) {
  const albums = repository.list()
  const album = albums.find(({ id }) => id === recovery.albumId)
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
  const persistedLinks = new Map(
    repository.portableTrackLinks().map((link) => [link.fromTrackId, link]),
  )
  const tracks = recovery.tracks.map(({ id, hash }) => {
    const previous = existing.get(id)
    const deleted = repository.portableDeletedTrack(id)
    const link = persistedLinks.get(id)
    if (
      !previous &&
      (deleted?.albumId !== recovery.albumId || deleted.hash !== hash)
    )
      throw new PortableRecoveryError(
        'このPCで復旧できる曲IDと保存済み音源が一致しません。',
      )
    if (
      link &&
      (link.hash !== hash ||
        !albums
          .find(({ id }) => id === link.albumId)
          ?.tracks.some(({ id }) => id === link.trackId))
    )
      throw new PortableRecoveryError(
        '曲の紐づけが変わりました。Portable版をPCに再接続してからお試しください。',
      )
    return {
      previous,
      linked: !!link,
      stamp: [
        link,
        deleted?.revision,
        previous?.filePath,
        previous?.deletedAt,
        previous?.missing,
      ],
    }
  })
  const unlinked = recovery.tracks.filter(
    (_, index) => !tracks[index].previous && !tracks[index].linked,
  )
  const reimport = unlinked.length
    ? findReimport(repository, recovery.albumId, title, album, unlinked)
    : undefined
  return {
    album,
    tracks,
    reimport,
    complete: tracks.every(
      ({ previous, linked }) => linked || (previous && !previous.deletedAt),
    ),
    stamp: JSON.stringify([
      album?.folderPath,
      tracks.map(({ stamp }) => stamp),
      reimport,
    ]),
  }
}

function findReimport(
  repository: LibraryRepository,
  albumId: number,
  title: string,
  album: Album | undefined,
  requested: PortableAlbumRecovery['tracks'],
) {
  const originals = repository.portableDeletedTracks(albumId)
  const hashes = (album ? requested : originals).flatMap(({ hash }) =>
    hash ? [hash] : [],
  )
  const candidates = repository.portableAlbumMatches(hashes, true)
  if (!album) {
    const lastAlbumId = Math.max(
      0,
      ...originals.map((track) => track.lastAlbumId ?? 0),
    )
    const sameTitle = candidates.filter(
      (candidate) =>
        candidate.id > lastAlbumId &&
        portableTitleKey(candidate.title) === portableTitleKey(title),
    )
    if (!sameTitle.length) return
    const matches = sameTitle.filter(({ total, matched }) =>
      originalHashesMatch(originals, total, matched),
    )
    if (matches.length !== 1 || sameTitle.length !== 1)
      throw new PortableRecoveryError(
        '同じ名前と音源のアルバムがすでにあります。重複を避けるため、PCの登録を確認してください。',
      )
    return {
      title: matches[0].title,
      links: originals.map(({ id, hash }) => {
        const target = matches[0].matched.find((track) => track.hash === hash)!
        return {
          fromAlbumId: albumId,
          fromTrackId: id,
          albumId: matches[0].id,
          trackId: target.id,
          hash: target.hash,
          path: target.path,
        }
      }),
    }
  }
  const candidate = candidates.find(({ id }) => id === albumId)
  if (!candidate) return
  const links = requested.flatMap(({ id, hash }) => {
    const original = originals.find((track) => track.id === id)
    const sameAudio = candidate.matched.filter(
      (track) => track.hash === hash && track.id > (original?.lastTrackId ?? 0),
    )
    if (!sameAudio.length) return []
    const matches = sameAudio.filter((file) =>
      album.tracks.some(
        (track) =>
          track.id === file.id &&
          portableTitleKey(track.title) === original?.titleKey,
      ),
    )
    if (matches.length !== 1)
      throw new PortableRecoveryError(
        'アルバム内に同じ音源があります。紐づける曲をPCで確認してください。',
      )
    const target = matches[0]
    return [
      {
        fromAlbumId: albumId,
        fromTrackId: id,
        albumId,
        trackId: target.id,
        hash,
        path: target.path,
      },
    ]
  })
  if (new Set(links.map(({ trackId }) => trackId)).size !== links.length)
    throw new PortableRecoveryError(
      '同じ音源の曲を区別できません。紐づける曲をPCで確認してください。',
    )
  return links.length ? { title: album.title, links } : undefined
}

function originalHashesMatch(
  originals: ReturnType<LibraryRepository['portableDeletedTracks']>,
  total: number,
  matched: readonly { hash: string }[],
) {
  const hashes = new Set(originals.map(({ hash }) => hash))
  return (
    total === originals.length &&
    matched.length === total &&
    hashes.size === total &&
    !hashes.has(null) &&
    new Set(matched.map(({ hash }) => hash)).size === total &&
    matched.every(({ hash }) => hashes.has(hash))
  )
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
  const state = portableRecoveryState(
    repository,
    recovery,
    manifest.album.title,
  )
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
    const links: PortableTrackLink[] = []
    for (const { path: filePath, ...link } of state.reimport?.links ?? []) {
      if (
        (await hashFile(await safePath(root, filePath), signal)) !== link.hash
      )
        throw new PortableRecoveryError(
          'PCに取り込み済みの音源が変わりました。確認してから送り直してください。',
        )
      links.push(link)
    }
    const linking = new Set(links.map(({ fromTrackId }) => fromTrackId))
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
      if (
        state.tracks[index].linked ||
        linking.has(identity.id) ||
        (previous && !previous.deletedAt)
      )
        continue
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
    if (!tracks.length) {
      signal.throwIfAborted()
      repository.linkPortableReimport(links)
      return { imported: 0, skipped: recovery.tracks.length }
    }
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
      links,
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
