import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
  symlink,
  lstat,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import Database from 'better-sqlite3'
import { LibraryService } from '../electron/main/services/library'
import { prepareManagedLibrary } from '../electron/main/services/managed-library'
import {
  BACKUP_MANIFEST,
  createLibraryBackup,
  BackupTask,
  prepareBackupRestore,
  prepareRecovery,
  beginRestoreSwap,
  recoverInterruptedRestore,
  inspectLibraryBackup,
} from '../electron/main/services/backup'
import { openDatabase } from '../electron/main/database'
import { hashFile } from '../electron/main/services/importer'
import type { BackupProgress } from '../shared/backup'

function tone() {
  const result = Buffer.alloc(44144)
  result.write('RIFF')
  result.writeUInt32LE(result.length - 8, 4)
  result.write('WAVEfmt ', 8)
  result.writeUInt32LE(16, 16)
  result.writeUInt16LE(1, 20)
  result.writeUInt16LE(1, 22)
  result.writeUInt32LE(22050, 24)
  result.writeUInt32LE(44100, 28)
  result.writeUInt16LE(2, 32)
  result.writeUInt16LE(16, 34)
  result.write('data', 36)
  result.writeUInt32LE(44100, 40)
  return result
}
async function setup() {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-backup-test-'))
  const root = path.join(workspace, 'Library')
  const source = path.join(workspace, 'source')
  const backups = path.join(workspace, 'Backups')
  await mkdir(source)
  await mkdir(backups)
  for (const name of ['01.wav', '02.wav', '03.wav'])
    await writeFile(path.join(source, name), tone())
  await prepareManagedLibrary(root, null)
  const service = new LibraryService()
  await service.open(root)
  await service.importAudio([source])
  return { workspace, root, source, backups, service }
}

test('restoring an older v8 backup migrates groups, retains previous data and preserves the source backup', async () => {
  const { workspace, root, backups, service } = await setup()
  try {
    const before = service.snapshot()
    service.close()
    const db = new Database(path.join(root, 'library.sqlite'))
    let backup: Awaited<ReturnType<typeof createLibraryBackup>>
    try {
      db.exec(
        'DROP TABLE album_group_members; DROP TABLE album_groups; PRAGMA user_version = 8;',
      )
      backup = await createLibraryBackup(
        root,
        db,
        backups,
        new BackupTask('backup', () => {}),
      )
    } finally {
      db.close()
    }
    const savedHash = await hashFile(path.join(backup.path, 'library.sqlite'))
    await service.open(root)
    await service.saveGroup(null, {
      name: 'After backup',
      albumIds: [before.albums[0].id],
    })
    const preview = (await service.inspectBackup(backup.path))!
    const restored = (await service.restoreBackup(preview.id))!
    assert.deepEqual(restored.library.groups, [])
    assert.deepEqual(restored.library.albums, before.albums)
    assert.equal(
      await hashFile(path.join(backup.path, 'library.sqlite')),
      savedHash,
    )
    const savedDb = new Database(path.join(backup.path, 'library.sqlite'), {
      readonly: true,
    })
    try {
      assert.equal(savedDb.pragma('user_version', { simple: true }), 8)
    } finally {
      savedDb.close()
    }
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a library opened by the tempo prototype remains readable and restorable', async () => {
  const { workspace, root, backups, service } = await setup()
  try {
    const before = service.snapshot()
    const track = before.albums[0].tracks[0]
    const database = path.join(root, 'library.sqlite')
    service.close()
    const prototype = new Database(database)
    prototype.exec(
      'ALTER TABLE tracks ADD COLUMN tempo TEXT; PRAGMA user_version = 11;',
    )
    const tempo = JSON.stringify({ style: 'ワルツ', beats: 3 })
    prototype
      .prepare('UPDATE tracks SET bpm = ?, tempo = ? WHERE id = ?')
      .run(90.5, tempo, track.id)
    prototype.close()

    const reopened = await service.open(root)
    assert.equal(reopened.albums[0].tracks[0].bpm, 90.5)
    await service.updateTrack(track.id, {
      title: track.title,
      artist: track.artist,
      trackNumber: track.trackNumber,
      memo: '編集の確認',
    })
    const backup = (await service.createBackup(backups))!
    const preview = (await service.inspectBackup(backup.path))!
    const restored = (await service.restoreBackup(preview.id))!
    const restoredTrack = restored.library.albums[0].tracks[0]
    assert.equal(restoredTrack.bpm, 90.5)
    assert.equal(restoredTrack.memo, '編集の確認')

    service.close()
    const check = new Database(database, { readonly: true })
    try {
      assert.equal(check.pragma('user_version', { simple: true }), 11)
      assert.deepEqual(
        check.prepare('SELECT tempo FROM tracks WHERE id = ?').get(track.id),
        { tempo },
      )
    } finally {
      check.close()
    }
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('full backup restores audio, covers, crop, metadata, deleted/missing tracks, tags, queue, playlists and import history, retaining a usable recovery backup', async () => {
  const { workspace, root, source, backups, service } = await setup()
  try {
    let saved = service.snapshot()
    const album = saved.albums[0]
    const [a, deleted, missing] = album.tracks
    const png = await sharp({
      create: { width: 120, height: 90, channels: 4, background: '#6d5bd0' },
    })
      .png()
      .toBuffer()
    saved = await service.importCover(album.id, png, saved.token)
    await service.adjustCover(
      album.id,
      { x: 12, y: 67, zoom: 1.8, rotation: -12.3 },
      saved.albums[0].coverPath!,
    )
    await service.updateAlbum(album.id, {
      title: 'Backup album',
      artist: 'Artist',
      memo: 'Album memo',
      tags: ['デモ'],
    })
    await service.updateTrack(a.id, {
      title: 'Saved track',
      artist: 'Track artist',
      memo: 'Track memo',
      trackNumber: 7,
      tags: ['ワルツ'],
    })
    const entries = [a, deleted, a, missing].map((track) => ({
      id: randomUUID(),
      trackId: track.id,
    }))
    await service.savePlaylist(null, { name: 'Saved playlist', entries })
    await service.saveGroup(null, { name: 'Saved group', albumIds: [album.id] })
    await service.saveGroup(null, { name: 'Empty group', albumIds: [] })
    await service.saveQueue([entries[0], entries[2]])
    await service.deleteTrack(deleted.id)
    await rm(path.join(root, missing.filePath))
    await writeFile(path.join(root, 'notes.txt'), 'unregistered file retained')
    const before = await service.rescan()
    const progress: (BackupProgress | null)[] = []
    const off = service.onBackupProgress((value) => progress.push(value))
    const backup = (await service.createBackup(backups))!
    off()
    assert.equal(backup.albumCount, 1)
    assert.equal(backup.trackCount, 2)
    assert.equal(backup.deletedTrackCount, 1)
    assert.equal(backup.missingFiles, 1)
    assert.ok(progress.some((value) => value?.phase === 'copying'))
    assert.equal(progress.at(-1), null)
    assert.equal(
      await hashFile(path.join(source, '01.wav')),
      await hashFile(path.join(root, a.filePath)),
    )
    const manifestBytes = await readFile(
      path.join(backup.path, BACKUP_MANIFEST),
    )
    const manifest = JSON.parse(manifestBytes.toString())
    const backupDbHash = await hashFile(
      path.join(backup.path, 'library.sqlite'),
    )
    await service.updateAlbum(album.id, {
      title: 'Changed after backup',
      artist: '',
      memo: '',
      tags: [],
    })
    await service.saveQueue([])
    await service.saveGroup(
      before.groups.find((group) => group.name === 'Saved group')!.id,
      { name: 'Changed group', albumIds: [] },
    )
    await service.savePlaylist(before.playlists[0].id, {
      name: 'Changed playlist',
      entries: [],
    })
    await service.restoreTrack(deleted.id)
    await writeFile(path.join(root, 'notes.txt'), 'new version')
    const changed = service.snapshot()
    const preview = (await service.inspectBackup(backup.path))!
    assert.notEqual(preview.id, backup.id)
    assert.equal(
      (await readdir(backup.path)).some(
        (name) => name.endsWith('-wal') || name.endsWith('-shm'),
      ),
      false,
    )
    const restored = (await service.restoreBackup(preview.id))!
    assert.notEqual(restored.library.token, before.token)
    assert.deepEqual(restored.library.albums, before.albums)
    assert.deepEqual(restored.library.queue, before.queue)
    assert.deepEqual(restored.library.playlists, before.playlists)
    assert.deepEqual(restored.library.groups, before.groups)
    assert.equal(restored.recovery.isBackup, true)
    assert.equal(
      await readFile(path.join(root, 'notes.txt'), 'utf8'),
      'unregistered file retained',
    )
    assert.deepEqual(await readFile(path.join(root, a.filePath)), tone())
    assert.deepEqual(await readFile(path.join(root, deleted.filePath)), tone())
    assert.deepEqual(
      await readFile(path.join(root, before.albums[0].coverPath!)),
      png,
    )
    await assert.rejects(
      service.mediaPath(before.token, 'track', a.id),
      /切り替わり/,
    )
    assert.deepEqual(
      await readFile(
        await service.mediaPath(restored.library.token, 'track', a.id),
      ),
      tone(),
    )
    assert.equal(
      await hashFile(path.join(backup.path, 'library.sqlite')),
      backupDbHash,
    )
    assert.deepEqual(
      await readFile(path.join(backup.path, BACKUP_MANIFEST)),
      manifestBytes,
    )
    assert.equal(
      manifest.files.some((file: { path: string }) =>
        file.path.includes('.dance-imports'),
      ),
      false,
    )
    const recovery = (await service.inspectBackup(restored.recovery.path))!
    const undone = (await service.restoreBackup(recovery.id))!
    assert.deepEqual(undone.library.albums, changed.albums)
    assert.deepEqual(undone.library.queue, changed.queue)
    assert.deepEqual(undone.library.playlists, changed.playlists)
    assert.deepEqual(undone.library.groups, changed.groups)
    assert.equal(
      await readFile(path.join(root, 'notes.txt'), 'utf8'),
      'new version',
    )
    service.close()
    saved = await service.open(root)
    assert.deepEqual(saved.playlists, changed.playlists)
    assert.deepEqual(saved.groups, changed.groups)
    const originalBackup = (await service.inspectBackup(backup.path))!
    await service.restoreBackup(originalBackup.id)
    // Re-import restores the formerly missing copy and keeps original IDs and edits.
    saved = await service.importAudio([source])
    assert.equal(saved.importSummary!.imported, 1)
    assert.equal(saved.albums[0].title, 'Backup album')
    assert.equal(
      saved.albums[0].tracks.find((track) => track.id === a.id)!.title,
      'Saved track',
    )
    assert.equal(saved.albums[0].deletedTracks[0].id, deleted.id)
    assert.equal(
      (await readdir(workspace)).some((name) =>
        name.startsWith('.dance-restore'),
      ),
      false,
    )
  } finally {
    await service.stopBackup()
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('backup integrity and path validation reject corrupt, changed, incomplete and linked data before touching the live library', async () => {
  const { workspace, root, backups, service } = await setup()
  try {
    const before = service.snapshot()
    await assert.rejects(service.createBackup(root), /重ならない/)
    const info = (await service.createBackup(backups))!
    const originalManifest = await readFile(
      path.join(info.path, BACKUP_MANIFEST),
      'utf8',
    )
    const manifest = JSON.parse(originalManifest)
    const audio = manifest.files.find((file: { path: string }) =>
      file.path.endsWith('.wav'),
    )
    const audioPath = path.join(info.path, audio.path)
    const originalAudio = await readFile(audioPath)
    let preview = (await service.inspectBackup(info.path))!
    const corrupt = Buffer.from(originalAudio)
    corrupt[44] = 19
    await writeFile(audioPath, corrupt)
    await assert.rejects(service.restoreBackup(preview.id), /変更・破損/)
    assert.deepEqual(service.snapshot(), before)
    await writeFile(audioPath, originalAudio)
    preview = (await service.inspectBackup(info.path))!
    await writeFile(
      path.join(info.path, BACKUP_MANIFEST),
      JSON.stringify({ ...manifest, createdAt: '2020-01-01T00:00:00.000Z' }),
    )
    await assert.rejects(service.restoreBackup(preview.id), /選択後に/)
    for (const changed of [
      { ...manifest, version: 2 },
      {
        ...manifest,
        files: [...manifest.files, { ...audio, path: '../outside.wav' }],
      },
      {
        ...manifest,
        files: manifest.files.filter(
          (file: { path: string }) => file.path !== audio.path,
        ),
      },
    ]) {
      await writeFile(
        path.join(info.path, BACKUP_MANIFEST),
        JSON.stringify(changed),
      )
      await assert.rejects(service.inspectBackup(info.path))
      assert.deepEqual(service.snapshot(), before)
    }
    await writeFile(path.join(info.path, BACKUP_MANIFEST), originalManifest)
    await rm(audioPath)
    await symlink(
      path.join(root, before.albums[0].tracks[0].filePath),
      audioPath,
    )
    await assert.rejects(service.inspectBackup(info.path), /シンボリック/)
    await rm(audioPath)
    await writeFile(audioPath, originalAudio)
    const alias = path.join(workspace, 'linked-backup')
    await symlink(info.path, alias)
    await assert.rejects(service.inspectBackup(alias), /シンボリック/)
    const dbPath = path.join(info.path, 'library.sqlite')
    const dbBytes = await readFile(dbPath)
    await writeFile(dbPath, Buffer.from('not a database'))
    await assert.rejects(service.inspectBackup(info.path), /変更・破損/)
    await writeFile(dbPath, dbBytes)
    await writeFile(path.join(info.path, 'library.sqlite-wal'), '')
    await assert.rejects(service.inspectBackup(info.path), /作業ファイル/)
    await rm(path.join(info.path, 'library.sqlite-wal'))
    assert.deepEqual(service.snapshot(), before)
    assert.equal(
      (await readdir(workspace)).some((name) =>
        name.startsWith('.dance-restore'),
      ),
      false,
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('backup and restore cancellation clean only their own staging and late cancellation is rejected', async () => {
  const { workspace, root, backups, service } = await setup()
  try {
    let blocked: Promise<unknown> | undefined
    const offBackup = service.onBackupProgress((progress) => {
      if (progress?.operation === 'backup' && progress.phase === 'copying') {
        blocked = service.rescan().catch((error) => error)
        assert.equal(service.cancelBackup(randomUUID()), false)
        service.cancelBackup(progress.id)
      }
    })
    assert.equal(await service.createBackup(backups), null)
    offBackup()
    assert.match(String(await blocked), /読み込み中/)
    assert.deepEqual(await readdir(backups), [])
    const info = (await service.createBackup(backups))!
    const before = service.snapshot()
    for (const phase of ['copying', 'protecting']) {
      const preview = (await service.inspectBackup(info.path))!
      const off = service.onBackupProgress((progress) => {
        if (progress?.operation === 'restore' && progress.phase === phase)
          service.cancelBackup(progress.id)
      })
      assert.equal(await service.restoreBackup(preview.id), null)
      off()
      assert.deepEqual(service.snapshot(), before)
      assert.equal(service.getBackupProgress(), null)
      assert.equal(
        (await readdir(workspace)).some(
          (name) =>
            name.startsWith('.dance-restore') ||
            name.startsWith('DanceMusicLibrary-BeforeRestore'),
        ),
        false,
      )
    }
    let stopping: Promise<void> | undefined
    const offStop = service.onBackupProgress((progress) => {
      if (progress?.phase === 'copying') stopping = service.stopBackup()
    })
    assert.equal(await service.createBackup(backups), null)
    await stopping
    offStop()
    const offLate = service.onBackupProgress((progress) => {
      if (progress?.phase === 'switching')
        assert.equal(service.cancelBackup(progress.id), false)
    })
    assert.ok(await service.createBackup(backups))
    offLate()
    assert.deepEqual(service.snapshot(), before)
    assert.equal(
      (await lstat(path.join(root, 'library.sqlite'))).isFile(),
      true,
    )
  } finally {
    await service.stopBackup()
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('interrupted directory switches recover the original library or retain the completed restore and its automatic backup', async () => {
  const { workspace, root, backups, service } = await setup()
  try {
    const info = (await service.createBackup(backups))!
    const album = service.snapshot().albums[0]
    await service.updateAlbum(album.id, {
      title: 'Before restore',
      artist: '',
      memo: '',
      tags: [],
    })
    const before = service.snapshot()
    const task = new BackupTask('restore', () => {})
    const checked = await inspectLibraryBackup(info.path, root, task)
    const prepared = await prepareBackupRestore(
      info.path,
      checked.manifest,
      root,
      task,
    )
    const db = openDatabase(path.join(root, 'library.sqlite'))
    const recovery = await prepareRecovery(root, db, task)
    db.close()
    await rm(prepared.stage, { recursive: true, force: true })
    await assert.rejects(
      beginRestoreSwap(root, prepared.stage, recovery, task, () =>
        service.close(),
      ),
      { code: 'ENOENT' },
    )
    await recoverInterruptedRestore(root)
    assert.deepEqual((await service.open(root)).albums, before.albums)
    assert.equal(
      (await readdir(workspace)).includes('.dance-music-restore.json'),
      false,
    )
    const task2 = new BackupTask('restore', () => {})
    const next = await prepareBackupRestore(
      info.path,
      checked.manifest,
      root,
      task2,
    )
    const db2 = openDatabase(path.join(root, 'library.sqlite'))
    const recovery2 = await prepareRecovery(root, db2, task2)
    db2.close()
    const moved = await beginRestoreSwap(
      root,
      next.stage,
      recovery2,
      task2,
      () => service.close(),
    )
    await recoverInterruptedRestore(root)
    assert.equal((await service.open(root)).albums[0].title, 'source')
    const previous = (await service.inspectBackup(moved.path))!
    assert.equal(previous.albumCount, 1)
    assert.equal(
      (await service.restoreBackup(previous.id))!.library.albums[0].title,
      'Before restore',
    )
    await writeFile(
      path.join(workspace, '.dance-music-restore.json'),
      JSON.stringify({
        root: 'Library',
        stage: '../outside',
        recovery: 'DanceMusicLibrary-BeforeRestore-invalid',
        addedManifest: false,
      }),
    )
    await assert.rejects(recoverInterruptedRestore(root))
    assert.equal(service.snapshot().albums[0].title, 'Before restore')
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a valid backup can restore into a library with a corrupt database while retaining the original raw data', async () => {
  const { workspace, backups, service } = await setup()
  const broken = new LibraryService()
  try {
    const info = (await service.createBackup(backups))!
    const root = path.join(workspace, 'Broken')
    await mkdir(root)
    await writeFile(path.join(root, 'library.sqlite'), 'corrupt original data')
    await writeFile(path.join(root, 'keep.txt'), 'keep raw data')
    const preview = (await broken.inspectBackup(info.path, root))!
    const restored = (await broken.restoreBackup(preview.id))!
    assert.equal(restored.library.albums[0].tracks.length, 3)
    assert.equal(restored.recovery.isBackup, false)
    assert.equal(
      await readFile(
        path.join(restored.recovery.path, 'library.sqlite'),
        'utf8',
      ),
      'corrupt original data',
    )
    assert.equal(
      await readFile(path.join(restored.recovery.path, 'keep.txt'), 'utf8'),
      'keep raw data',
    )
  } finally {
    service.close()
    broken.close()
    await rm(workspace, { recursive: true, force: true })
  }
})
