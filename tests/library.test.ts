import { test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import {
  BlobWriter,
  TextReader,
  Uint8ArrayReader,
  ZipWriter,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import assert from 'node:assert/strict'
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  rename,
  symlink,
  readFile,
  lstat,
  readdir,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { LibraryService } from '../electron/main/services/library'
import { safePath } from '../electron/main/services/paths'
import { mediaResponse, parseRange } from '../electron/main/services/media'
import {
  playbackPreferencesSchema,
  idSchema,
  albumDetailsSchema,
  trackDetailsSchema,
  tagsSchema,
  coverAdjustmentSchema,
  queueSchema,
  playlistDetailsSchema,
  groupDetailsSchema,
} from '../shared/validation'
import { PreferenceStore } from '../electron/main/services/preferences'
import { prepareCover } from '../electron/main/services/images'
import sharp from 'sharp'
import { prepareManagedLibrary } from '../electron/main/services/managed-library'
import {
  prepareAudioImport,
  copyAndHash,
  hashFile,
} from '../electron/main/services/importer'
import { ImportTask } from '../electron/main/services/import-task'
import type { ImportProgress, ImportPhase } from '../shared/import'
import { PORTABLE_ALBUM_MANIFEST } from '../shared/portable-album-transfer'
import { LibraryRepository } from '../electron/main/repositories/library'
import { DATABASE_VERSION, openDatabase } from '../electron/main/database'
import { nextTrackAfterEnd, PLAYBACK_MODES } from '../shared/playback'
import {
  albumMatchesTags,
  suggestDanceMetadataFromTitle,
  suggestDanceStyleFromTitle,
  trackMatchesTags,
  trackTagHeading,
  type TrackDanceStyleChange,
} from '../shared/tags'
import { DEFAULT_COVER_ADJUSTMENT, moveCover } from '../shared/cover'
import { trackTempoDisplay } from '../shared/tempo'
import { matchesAlbumTrack } from '../shared/album-track-filter'
import {
  cdCatalogCoverUrl,
  cdCatalogUrl,
  cdTempoBpm,
  matchCdTrack,
  readCdCatalogRows,
  suggestedCdReference,
} from '../shared/cd-catalog'
import {
  planAlbumTrackCsv,
  writeAlbumTrackCsv,
} from '../shared/album-track-csv'
import { coverUrl, mediaUrl } from '../shared/types'
import { resolvePlaylist } from '../shared/playlists'
import {
  nextAfterReservation,
  refreshReservation,
  resolveAnchor,
} from '../shared/reservations'
import {
  adjacentQueueEntry,
  MAX_QUEUE_LENGTH,
  moveQueueEntry,
  reorderQueueEntry,
  nextQueueEntry,
  resolveQueue,
} from '../shared/queue'

function tone(): Buffer {
  const result = Buffer.alloc(44 + 44100)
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

test('album groups share references, validate atomically, persist and leave albums, tags, playlists, queue and audio intact', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-groups-'))
  const source = path.join(workspace, 'source')
  const root = path.join(workspace, 'Library')
  const service = new LibraryService()
  try {
    for (const folder of ['Waltz', 'Rumba']) {
      await mkdir(path.join(source, folder), { recursive: true })
      await writeFile(path.join(source, folder, '01.wav'), tone())
    }
    await prepareManagedLibrary(root, null)
    await service.open(root)
    let snapshot = await service.importAudio([source])
    const [a, b] = snapshot.albums
    await service.updateAlbum(a.id, {
      title: a.title,
      artist: '',
      memo: 'keep',
      tags: ['デモ'],
    })
    const queue = [{ id: randomUUID(), trackId: a.tracks[0].id }]
    await service.saveQueue(queue)
    snapshot = await service.savePlaylist(null, {
      name: 'Playlist',
      entries: queue,
    })
    const originalAlbums = snapshot.albums
    const playlists = snapshot.playlists
    snapshot = await service.saveGroup(null, {
      name: ' ＰＡＲＴＹ　 ',
      albumIds: [b.id, a.id],
    })
    const party = snapshot.groups[0]
    assert.equal(party.name, 'PARTY')
    assert.deepEqual(
      party.albumIds,
      [a.id, b.id].sort((x, y) => x - y),
    )
    snapshot = await service.saveGroup(null, {
      name: 'レッスン',
      albumIds: [a.id],
    })
    const lesson = snapshot.groups.find((group) => group.name === 'レッスン')!
    const before = snapshot.groups
    for (const [id, details] of [
      [null, { name: 'party', albumIds: [] }],
      [lesson.id, { name: 'party', albumIds: [] }],
      [party.id, { name: 'invalid', albumIds: [a.id, 999999] }],
      [party.id, { name: 'invalid', albumIds: [a.id, a.id] }],
      [999999, { name: 'unknown', albumIds: [] }],
    ] as const) {
      await assert.rejects(
        service.saveGroup(id, {
          name: details.name,
          albumIds: [...details.albumIds],
        }),
      )
      assert.deepEqual(service.snapshot().groups, before)
    }
    for (const name of ['', '  ', 'a'.repeat(101), 'bad\0name'])
      assert.equal(
        groupDetailsSchema.safeParse({ name, albumIds: [] }).success,
        false,
      )
    const db = new Database(path.join(root, 'library.sqlite'))
    try {
      db.exec(
        `CREATE TRIGGER fail_group BEFORE INSERT ON album_group_members WHEN NEW.album_id = ${b.id} BEGIN SELECT RAISE(ABORT, 'group failure'); END`,
      )
      await assert.rejects(
        service.saveGroup(party.id, {
          name: 'Failed rename',
          albumIds: [a.id, b.id],
        }),
        /group failure/,
      )
      assert.deepEqual(service.snapshot().groups, before)
      db.exec('DROP TRIGGER fail_group')
    } finally {
      db.close()
    }
    snapshot = await service.saveGroup(party.id, {
      name: 'パーティ',
      albumIds: [b.id],
    })
    assert.deepEqual(
      snapshot.groups.find((group) => group.id === lesson.id)!.albumIds,
      [a.id],
    )
    assert.deepEqual(snapshot.albums, originalAlbums)
    assert.deepEqual(snapshot.playlists, playlists)
    assert.deepEqual(snapshot.queue, queue)
    const savedGroups = snapshot.groups
    service.close()
    snapshot = await service.open(root)
    assert.deepEqual(snapshot.groups, savedGroups)
    snapshot = await service.importAudio([source])
    assert.deepEqual(snapshot.groups, savedGroups)
    snapshot = await service.deleteGroup(party.id)
    assert.deepEqual(snapshot.groups, [lesson])
    assert.deepEqual(snapshot.albums, originalAlbums)
    assert.deepEqual(snapshot.playlists, playlists)
    assert.deepEqual(snapshot.queue, queue)
    await assert.rejects(service.deleteGroup(party.id), /見つかりません/)
    assert.deepEqual(
      await readFile(path.join(root, a.tracks[0].filePath)),
      tone(),
    )
    assert.deepEqual(
      await readFile(path.join(source, 'Waltz', '01.wav')),
      tone(),
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('v8 to v9 migration adds empty groups while preserving library data and managed migration carries groups', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-groups-migration-'),
  )
  const root = path.join(workspace, 'legacy')
  const service = new LibraryService()
  try {
    await mkdir(path.join(root, 'Album'), { recursive: true })
    await writeFile(path.join(root, 'Album', '01.wav'), tone())
    let snapshot = await service.open(root)
    const album = snapshot.albums[0]
    await service.updateAlbum(album.id, {
      title: 'Saved album',
      artist: 'Artist',
      memo: 'Memo',
      tags: ['デモ'],
    })
    const entries = [{ id: randomUUID(), trackId: album.tracks[0].id }]
    await service.saveQueue(entries)
    const before = await service.savePlaylist(null, {
      name: 'Saved playlist',
      entries,
    })
    service.close()
    const db = new Database(path.join(root, 'library.sqlite'))
    db.exec(
      'DROP TABLE album_group_members; DROP TABLE album_groups; PRAGMA user_version = 8;',
    )
    db.close()
    snapshot = await service.open(root)
    assert.deepEqual(snapshot.groups, [])
    assert.deepEqual(snapshot.albums, before.albums)
    assert.deepEqual(snapshot.queue, before.queue)
    assert.deepEqual(snapshot.playlists, before.playlists)
    snapshot = await service.saveGroup(null, {
      name: 'Saved group',
      albumIds: [album.id],
    })
    service.close()
    const managed = path.join(workspace, 'Managed')
    await prepareManagedLibrary(managed, root)
    const migrated = await service.open(managed)
    assert.deepEqual(migrated.groups, snapshot.groups)
    assert.deepEqual(migrated.albums, snapshot.albums)
    assert.deepEqual(migrated.playlists, snapshot.playlists)
    assert.deepEqual(migrated.queue, snapshot.queue)
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('named import previews filenames without copying, persists names, separates albums and deduplicates repeats', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-named-import-'))
  const source = path.join(workspace, 'source')
  const service = new LibraryService()
  try {
    await mkdir(source)
    const first = path.join(source, '01 Demo.wav')
    const second = path.join(source, '02 Waltz.wav')
    await writeFile(first, tone())
    await writeFile(second, tone())
    await mkdir(path.join(workspace, 'Library'))
    await service.open(path.join(workspace, 'Library'))
    let draft = (await service.prepareAudioImportDraft([second, first]))!
    assert.deepEqual(draft.albums, [
      { title: '01 Demo', source: '01 Demo.wav', fileCount: 2 },
    ])
    assert.equal(service.snapshot().albums.length, 0)
    assert.equal(
      (await readdir(service.snapshot().root)).some(
        (name) =>
          name !== 'library.sqlite' &&
          name !== 'library.sqlite-shm' &&
          name !== 'library.sqlite-wal',
      ),
      false,
    )
    await assert.rejects(
      service.confirmAudioImport(draft.id, ['   ']),
      /アルバム名/,
    )
    await assert.rejects(
      service.confirmAudioImport(draft.id, ['one', 'two']),
      /数が一致/,
    )
    let saved = await service.confirmAudioImport(draft.id, [
      '  パーティ / デモ  ',
    ])
    assert.equal(saved.albums[0].title, 'パーティ / デモ')
    assert.equal(saved.albums[0].tracks.length, 2)
    assert.equal(saved.albums[0].tracks[0].title, '01 Demo')
    await assert.rejects(
      service.confirmAudioImport(draft.id, ['reuse']),
      /無効/,
    )
    draft = (await service.prepareAudioImportDraft([second, first]))!
    saved = await service.confirmAudioImport(draft.id, ['パーティ / デモ'])
    assert.deepEqual(saved.importSummary, { imported: 0, skipped: 2 })
    assert.equal(saved.albums.length, 1)
    draft = (await service.prepareAudioImportDraft([first]))!
    saved = await service.confirmAudioImport(draft.id, ['別のアルバム'])
    assert.equal(saved.albums.length, 2)
    const album = saved.albums.find((item) => item.title === '別のアルバム')!
    draft = (await service.prepareAudioImportDraft([second], album.id))!
    saved = await service.confirmAudioImport(
      draft.id,
      draft.albums.map((item) => item.title),
    )
    // Identical content is skipped when adding to an existing album.
    assert.deepEqual(saved.importSummary, { imported: 0, skipped: 1 })
    assert.equal(
      saved.albums.find((item) => item.id === album.id)!.title,
      '別のアルバム',
    )
    service.close()
    saved = await service.open(path.join(workspace, 'Library'))
    assert.equal(saved.albums.length, 2)
    assert.deepEqual(await readFile(first), tone())
    assert.deepEqual(await readFile(second), tone())
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('audio ZIP previews one album, keeps distinct same-named songs, and checks the archive again before importing', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-audio-zip-'))
  const root = path.join(workspace, 'Library')
  const service = new LibraryService()
  try {
    await mkdir(root)
    await service.open(root)
    const zip = path.join(workspace, 'レッスン.ZIP')
    const first = tone()
    const second = Buffer.from(first)
    second[200] ^= 1
    const cover = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#6d5bd0' },
    })
      .png()
      .toBuffer()
    const writeArchive = async (audio: Buffer) => {
      const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
      await writer.add('Disc 1/01 ワルツ.wav', new Uint8ArrayReader(first))
      await writer.add('Disc 2/01 ワルツ.wav', new Uint8ArrayReader(audio), {
        level: 0,
      })
      await writer.add('Disc 1/front.png', new Uint8ArrayReader(cover))
      await writer.add('__MACOSX/._01 ワルツ.wav', new Uint8ArrayReader(first))
      await writer.add('案内.txt', new TextReader('案内'))
      await writeFile(
        zip,
        Buffer.from(await (await writer.close()).arrayBuffer()),
      )
    }
    await writeArchive(second)
    const draft = (await service.prepareAudioImportDraft([zip]))!
    assert.deepEqual(draft.albums, [
      { title: 'レッスン', source: 'レッスン.ZIP', fileCount: 2 },
    ])
    assert.deepEqual(service.snapshot().albums, [])
    const changed = Buffer.from(second)
    changed[210] ^= 1
    await writeArchive(changed)
    await assert.rejects(
      service.confirmAudioImport(draft.id, ['練習用']),
      /ZIPの内容が変わりました/,
    )
    assert.deepEqual(service.snapshot().albums, [])

    const importArchive = async () => {
      const next = (await service.prepareAudioImportDraft([zip]))!
      return service.confirmAudioImport(next.id, ['練習用'])
    }
    const imported = await importArchive()
    assert.deepEqual(imported.importSummary, { imported: 2, skipped: 0 })
    const [album] = imported.albums
    assert.equal(album.title, '練習用')
    assert.equal(path.basename(album.coverPath!), 'front.png')
    assert.deepEqual(
      album.tracks.map((track) => path.basename(track.filePath)).sort(),
      ['01 ワルツ (2).wav', '01 ワルツ.wav'],
    )
    assert.deepEqual(
      new Set(
        await Promise.all(
          album.tracks.map((track) =>
            hashFile(path.join(root, track.filePath)),
          ),
        ),
      ),
      new Set(
        [first, changed].map((audio) =>
          createHash('sha256').update(audio).digest('hex'),
        ),
      ),
    )
    const repeated = await importArchive()
    assert.deepEqual(repeated.importSummary, { imported: 0, skipped: 2 })
    assert.deepEqual(repeated.albums, imported.albums)
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Portable album import checks file hashes and skips the same album already imported on the PC', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-portable-import-'))
  const service = new LibraryService()
  try {
    await mkdir(path.join(workspace, 'Library'))
    const source = path.join(workspace, 'Practice')
    await mkdir(source)
    const bytes = tone()
    await writeFile(path.join(source, 'Original.wav'), bytes)
    await service.open(path.join(workspace, 'Library'))
    const original = (await service.importAudio([source])).albums[0]
    const hash = createHash('sha256').update(bytes).digest('hex')
    const name = `track-${hash}.wav`
    const manifest = {
      format: 'dance-music-portable-album',
      version: 1,
      albumId: randomUUID(),
      album: { title: 'Practice', artist: '', memo: '' },
      cover: null,
      tracks: [
        {
          name,
          hash,
          bytes: bytes.length,
          details: {
            title: 'Phone edit',
            artist: '',
            memo: '',
            trackNumber: 1,
          },
        },
      ],
    }
    const zip = path.join(workspace, 'album.zip')
    const writePackage = async (audio: Buffer) => {
      const writer = new ZipWriter(new BlobWriter(), {
        level: 0,
        useWebWorkers: false,
      })
      await writer.add(
        PORTABLE_ALBUM_MANIFEST,
        new TextReader(JSON.stringify(manifest)),
      )
      await writer.add(name, new Uint8ArrayReader(audio))
      await writeFile(
        zip,
        Buffer.from(await (await writer.close()).arrayBuffer()),
      )
    }
    await writePackage(bytes)
    const draft = (await service.prepareAudioImportDraft([zip]))!
    assert.deepEqual(draft.portableAlbumMatches, [
      { title: 'Practice', matched: 1 },
    ])
    const imported = await service.confirmAudioImport(draft.id, ['Practice'])
    assert.deepEqual(imported.importSummary, { imported: 0, skipped: 1 })
    assert.deepEqual(imported.albums, [original])

    const corrupted = Buffer.from(bytes)
    corrupted[corrupted.length - 1] ^= 1
    await writePackage(corrupted)
    const brokenDraft = (await service.prepareAudioImportDraft([zip]))!
    await assert.rejects(
      service.confirmAudioImport(brokenDraft.id, ['別のアルバム']),
      /破損/,
    )
    assert.deepEqual(service.snapshot().albums, [original])
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Portable recovery preserves the original track ID and rejects a stale deletion or a different saved audio file', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-portable-restore-'),
  )
  const root = path.join(workspace, 'Library')
  const source = path.join(root, 'Practice')
  const service = new LibraryService()
  try {
    await mkdir(source, { recursive: true })
    const bytes = tone()
    await writeFile(path.join(source, 'Original.wav'), bytes)
    const {
      albums: [album],
      token,
    } = await service.open(root)
    const [track] = album.tracks
    const hash = createHash('sha256').update(bytes).digest('hex')
    const name = `track-${hash}.wav`
    const recovery = {
      hostId: randomUUID(),
      albumId: album.id,
      tracks: [{ id: track.id, hash }],
    }
    const manifest = {
      format: 'dance-music-portable-album',
      version: 1,
      albumId: randomUUID(),
      recovery,
      album: { title: album.title, artist: '', memo: '' },
      cover: null,
      tracks: [
        {
          name,
          hash,
          bytes: bytes.length,
          details: {
            title: 'Saved title',
            artist: '',
            memo: '',
            trackNumber: 1,
          },
        },
      ],
    }
    const writer = new ZipWriter(new BlobWriter(), {
      level: 0,
      useWebWorkers: false,
    })
    await writer.add(
      PORTABLE_ALBUM_MANIFEST,
      new TextReader(JSON.stringify(manifest)),
    )
    await writer.add(name, new Uint8ArrayReader(bytes))
    const archive = await writer.close()
    const zip = path.join(workspace, 'album.zip')
    await writeFile(zip, Buffer.from(await archive.arrayBuffer()))
    const offer = {
      title: album.title,
      bytes: archive.size,
      trackCount: 1,
      recovery,
    }
    const signal = new AbortController().signal

    await service.deleteTrack(track.id)
    const stale = service.portableRecoveryPreflight(offer)!.stamp
    await service.restoreTrack(track.id)
    await service.deleteTrack(track.id)
    await assert.rejects(
      service.receivePortableAlbum(zip, offer, token, signal, stale),
      /状態が変わりました/,
    )
    const softRestored = await service.receivePortableAlbum(
      zip,
      offer,
      token,
      signal,
      service.portableRecoveryPreflight(offer)!.stamp,
    )
    assert.deepEqual(softRestored.albums[0].tracks[0], track)

    await service.deleteTrack(track.id)
    await service.purgeTrack(track.id, token)
    const wrong = {
      ...offer,
      recovery: {
        ...recovery,
        tracks: [{ id: track.id, hash: '0'.repeat(64) }],
      },
    }
    assert.throws(
      () => service.portableRecoveryPreflight(wrong),
      /音源が一致しません/,
    )
    const result = await service.receivePortableAlbum(
      zip,
      offer,
      token,
      signal,
      service.portableRecoveryPreflight(offer)!.stamp,
    )
    const restored = result.albums[0].tracks[0]
    assert.equal(restored.id, track.id)
    assert.equal(restored.albumId, album.id)
    assert.equal(restored.title, 'Saved title')
    assert.deepEqual(await readFile(path.join(root, restored.filePath)), bytes)
    assert.equal(service.portableRecoveryPreflight(offer)?.complete, true)
    assert.equal((await service.rescan()).albums[0].tracks.length, 1)
    await rename(
      path.join(root, restored.filePath),
      path.join(workspace, 'held.wav'),
    )
    assert.equal((await service.rescan()).albums[0].tracks[0].missing, true)
    const linked = service.portableRecoveryPreflight(offer)!
    assert.equal(linked.complete, true)
    const repeated = await service.receivePortableAlbum(
      zip,
      offer,
      token,
      signal,
      linked.stamp,
    )
    assert.deepEqual(repeated.importSummary, { imported: 0, skipped: 1 })
    assert.equal(repeated.albums[0].tracks[0].missing, true)

    await rename(
      path.join(workspace, 'held.wav'),
      path.join(root, restored.filePath),
    )
    const existingSource = path.join(workspace, 'older source', album.title)
    await mkdir(existingSource, { recursive: true })
    await writeFile(path.join(existingSource, 'Earlier copy.wav'), bytes)
    const existing = (await service.importAudio([existingSource])).albums.find(
      ({ id }) => id !== album.id,
    )!
    await service.deleteAlbum(album.id, [track.id], token)
    assert.equal(
      service.portableRecoveryPreflight(offer)?.reimportTitle,
      undefined,
    )
    const anotherSource = path.join(workspace, album.title)
    await mkdir(anotherSource)
    await writeFile(path.join(anotherSource, 'Another copy.wav'), bytes)
    const alreadyImported = (
      await service.importAudio([anotherSource])
    ).albums.find(({ id }) => id !== existing.id)!
    assert.notEqual(alreadyImported.id, album.id)
    const ambiguousSource = path.join(workspace, 'extra source', album.title)
    await mkdir(ambiguousSource, { recursive: true })
    await writeFile(path.join(ambiguousSource, 'Another copy.wav'), bytes)
    const ambiguous = (
      await service.importAudio([ambiguousSource])
    ).albums.find(({ id }) => id !== alreadyImported.id && id !== existing.id)!
    assert.throws(
      () => service.portableRecoveryPreflight(offer),
      /重複を避けるため/,
    )
    await service.deleteAlbum(
      ambiguous.id,
      ambiguous.tracks.map(({ id }) => id),
      token,
    )
    const duplicate = service.portableRecoveryPreflight(offer)!
    assert.equal(duplicate.reimportTitle, album.title)
    const merged = await service.receivePortableAlbum(
      zip,
      offer,
      token,
      signal,
      duplicate.stamp,
    )
    assert.deepEqual(merged.albums, [existing, alreadyImported])
    assert.deepEqual(merged.portableTrackLinks, [
      {
        fromAlbumId: album.id,
        fromTrackId: track.id,
        albumId: alreadyImported.id,
        trackId: alreadyImported.tracks[0].id,
        hash,
      },
    ])
    assert.equal(service.portableRecoveryPreflight(offer)?.complete, true)
    service.close()
    assert.deepEqual(
      (await service.open(root)).portableTrackLinks,
      merged.portableTrackLinks,
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('folder import naming, discarded/cancelled drafts, stale library tokens and unsupported sources', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-import-draft-'))
  const source = path.join(workspace, 'source')
  const service = new LibraryService()
  try {
    await mkdir(path.join(source, 'Waltz'), { recursive: true })
    await mkdir(path.join(source, 'Rumba'))
    await writeFile(path.join(source, 'Waltz', 'one.wav'), tone())
    await writeFile(path.join(source, 'Rumba', 'two.wav'), tone())
    const text = path.join(workspace, 'notes.txt')
    await writeFile(text, 'keep this')
    await mkdir(path.join(workspace, 'Library'))
    await service.open(path.join(workspace, 'Library'))
    let draft = (await service.prepareAudioImportDraft([source]))!
    assert.deepEqual(draft.albums.map((item) => item.title).sort(), [
      'Rumba',
      'Waltz',
    ])
    service.discardAudioImport(draft.id)
    await assert.rejects(
      service.confirmAudioImport(draft.id, ['one', 'two']),
      /無効/,
    )
    assert.equal(service.snapshot().albums.length, 0)
    const unsubscribe = service.onImportProgress((progress) => {
      if (progress?.canCancel) service.cancelImport(progress.id)
    })
    assert.equal(await service.prepareAudioImportDraft([source]), null)
    unsubscribe()
    assert.equal(service.getImportProgress(), null)
    await assert.rejects(service.prepareAudioImportDraft([text]), /MP3/)
    await assert.rejects(
      service.prepareAudioImportDraft([service.snapshot().root]),
      /保存先自身/,
    )
    draft = (await service.prepareAudioImportDraft([source]))!
    const result = await service.confirmAudioImport(
      draft.id,
      draft.albums.map((item) => `${item.title} 練習`),
    )
    assert.deepEqual(result.albums.map((item) => item.title).sort(), [
      'Rumba 練習',
      'Waltz 練習',
    ])
    draft = (await service.prepareAudioImportDraft([source]))!
    service.close()
    await mkdir(path.join(workspace, 'OtherLibrary'))
    await service.open(path.join(workspace, 'OtherLibrary'))
    await assert.rejects(
      service.confirmAudioImport(draft.id, ['one', 'two']),
      /無効/,
    )
    assert.equal(await readFile(text, 'utf8'), 'keep this')
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('nested import, natural order, duplicate prevention, persistence, missing/recovery, relocation, preservation', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-library-'))
  const root = path.join(workspace, 'original')
  const folder = path.join(root, 'Standard', 'Waltz')
  const service = new LibraryService()
  try {
    await mkdir(folder, { recursive: true })
    for (const name of ['10 Tenth.wav', '02 Second.wav', '01 First.wav'])
      await writeFile(path.join(folder, name), tone())
    await mkdir(path.join(root, 'Latin', 'Rumba'), { recursive: true })
    await writeFile(path.join(root, 'Latin', 'Rumba', '01 Rumba.wav'), tone())
    await writeFile(
      path.join(folder, 'cover.jpg'),
      Buffer.from('not decoded by scan'),
    )
    let snapshot = await service.open(root)
    assert.equal(snapshot.albums.length, 2)
    const album = snapshot.albums.find((a) => a.title === 'Waltz')!
    assert.deepEqual(
      album.tracks.map((t) => t.trackNumber),
      [1, 2, 10],
    )
    assert.equal(album.folderPath, 'Standard/Waltz')
    assert.equal(album.coverPath, 'Standard/Waltz/cover.jpg')
    assert.equal(album.tracks[0].duration, 1)
    assert.equal(album.tracks[0].title, '01 First')
    const ids = album.tracks.map((t) => t.id)
    const db = new Database(path.join(root, 'library.sqlite'))
    db.prepare(
      "UPDATE albums SET title = 'Edited title', memo = 'keep me' WHERE id = ?",
    ).run(album.id)
    db.prepare(
      "UPDATE tracks SET title = 'Edited track', memo = 'keep track' WHERE id = ?",
    ).run(ids[0])
    db.close()
    snapshot = await service.rescan()
    const edited = snapshot.albums.find((a) => a.id === album.id)!
    assert.equal(edited.title, 'Edited title')
    assert.equal(edited.memo, 'keep me')
    assert.equal(edited.tracks[0].title, 'Edited track')
    assert.deepEqual(
      edited.tracks.map((t) => t.id),
      ids,
    )
    await rm(path.join(folder, '01 First.wav'))
    snapshot = await service.rescan()
    assert.equal(
      snapshot.albums.find((a) => a.id === album.id)!.tracks[0].missing,
      true,
    )
    assert.ok(snapshot.warnings.some((w) => w.includes('1曲')))
    await writeFile(path.join(folder, '01 First.wav'), tone())
    await writeFile(path.join(folder, '03 New.wav'), tone())
    snapshot = await service.rescan()
    assert.equal(
      snapshot.albums.find((a) => a.id === album.id)!.tracks.length,
      4,
    )
    assert.equal(
      snapshot.albums.find((a) => a.id === album.id)!.tracks[0].missing,
      false,
    )
    service.close()
    const moved = path.join(workspace, 'relocated')
    await rename(root, moved)
    snapshot = await service.open(moved)
    assert.equal(
      snapshot.albums.find((a) => a.id === album.id)!.title,
      'Edited title',
    )
    assert.equal(
      snapshot.albums.find((a) => a.id === album.id)!.tracks[0].id,
      ids[0],
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('path traversal, symlink escape, linked database rejection, media range and root token isolation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-safe-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'dance-outside-'))
  const service = new LibraryService()
  try {
    await writeFile(path.join(root, '01 tone.wav'), tone())
    await writeFile(path.join(outside, 'secret.wav'), tone())
    await symlink(outside, path.join(root, 'escape'))
    await symlink(
      path.join(outside, 'secret.wav'),
      path.join(root, '02 linked.wav'),
    )
    const snapshot = await service.open(root)
    assert.equal(snapshot.albums.length, 1)
    assert.equal(snapshot.albums[0].tracks.length, 1)
    await assert.rejects(safePath(root, '../secret.wav'))
    await assert.rejects(safePath(root, '/etc/passwd'))
    await assert.rejects(safePath(root, 'escape/secret.wav'))
    await assert.rejects(safePath(root, '02 linked.wav'))
    const url = `dance-media://${snapshot.token}/track/${snapshot.albums[0].tracks[0].id}`
    let response = await mediaResponse(
      new Request(url, { headers: { Range: 'bytes=0-43' } }),
      service,
    )
    assert.equal(response.status, 206)
    assert.equal(
      response.headers.get('Content-Range'),
      `bytes 0-43/${tone().length}`,
    )
    assert.equal((await response.arrayBuffer()).byteLength, 44)
    response = await mediaResponse(
      new Request(url, { method: 'HEAD' }),
      service,
    )
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Content-Length'), String(tone().length))
    response = await mediaResponse(
      new Request(url, { headers: { Range: 'bytes=999999-' } }),
      service,
    )
    assert.equal(response.status, 416)
    assert.equal(
      (
        await mediaResponse(
          new Request(url.replace(snapshot.token, 'invalid')),
          service,
        )
      ).status,
      404,
    )
    assert.equal(
      (
        await mediaResponse(
          new Request(`dance-media://${snapshot.token}/track/../etc/passwd`),
          service,
        )
      ).status,
      404,
    )
    const original = await readFile(path.join(root, '01 tone.wav'))
    await assert.rejects(
      service.importCover(
        snapshot.albums[0].id,
        new Uint8Array([1, 2, 3]),
        'old-token',
      ),
      /切り替わりました/,
    )
    await service.importCover(
      snapshot.albums[0].id,
      new Uint8Array([1, 2, 3]),
      snapshot.token,
    )
    assert.deepEqual(await readFile(path.join(root, '01 tone.wav')), original)
    await symlink(outside, path.join(root, '.dance-bad'))
    service.close()
    await symlink(
      path.join(outside, 'secret.wav'),
      path.join(outside, 'library.sqlite'),
    )
    await assert.rejects(service.open(outside), /安全/)
  } finally {
    service.close()
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('album folder access resolves registered directories and rejects missing, external and linked paths', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-album-folder-'))
  const root = path.join(workspace, 'library')
  const albumFolder = path.join(root, 'Demo CD')
  const outside = path.join(workspace, 'outside')
  await mkdir(albumFolder, { recursive: true })
  await mkdir(outside)
  await writeFile(path.join(albumFolder, 'demo.wav'), tone())
  const service = new LibraryService()
  try {
    const snapshot = await service.open(root)
    const album = snapshot.albums[0]
    assert.equal(
      await service.albumDirectory(album.id),
      path.join(snapshot.root, 'Demo CD'),
    )
    await assert.rejects(service.albumDirectory(-1))
    await assert.rejects(service.albumDirectory(99999), /アルバム/)
    const db = new Database(path.join(root, 'library.sqlite'))
    try {
      db.prepare('UPDATE albums SET folder_path = ? WHERE id = ?').run(
        '../outside',
        album.id,
      )
      await assert.rejects(service.albumDirectory(album.id), /相対パス/)
      db.prepare('UPDATE albums SET folder_path = ? WHERE id = ?').run(
        'Demo CD',
        album.id,
      )
    } finally {
      db.close()
    }
    await rm(albumFolder, { recursive: true })
    await assert.rejects(service.albumDirectory(album.id), { code: 'ENOENT' })
    await symlink(outside, albumFolder)
    await assert.rejects(service.albumDirectory(album.id), /シンボリックリンク/)
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('range validation and IPC value validation', () => {
  assert.deepEqual(parseRange('bytes=2-5', 10), { start: 2, end: 5 })
  assert.deepEqual(parseRange('bytes=2-', 10), { start: 2, end: 9 })
  assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 })
  assert.equal(parseRange('bytes=-0', 10), null)
  assert.equal(parseRange('bytes=7-2', 10), null)
  assert.equal(parseRange('bytes=0-1,3-4', 10), null)
  assert.equal(parseRange('bytes=0-', 0), null)
  for (const invalid of [-1, 0, '1', NaN, Infinity])
    assert.equal(idSchema.safeParse(invalid).success, false)
  for (const speed of [49, 151, 93, 101, 100.5, 251, 255, NaN])
    assert.equal(
      playbackPreferencesSchema.safeParse({
        volume: 0.5,
        speed,
        playbackMode: 'single',
      }).success,
      false,
    )
  assert.equal(
    playbackPreferencesSchema.safeParse({
      volume: 1.1,
      speed: 100,
      playbackMode: 'single',
    }).success,
    false,
  )
  for (const speed of [50, 95, 100, 150, 155, 245, 250]) {
    assert.equal(
      playbackPreferencesSchema.safeParse({
        volume: 0.5,
        speed,
        playbackMode: 'single',
      }).success,
      true,
    )
  }
  for (const playbackMode of PLAYBACK_MODES) {
    assert.ok(
      playbackPreferencesSchema.safeParse({
        volume: 0.5,
        speed: 100,
        playbackMode,
      }).success,
    )
  }
  assert.equal(
    playbackPreferencesSchema.safeParse({
      volume: 0.5,
      speed: 100,
      playbackMode: 'unknown',
    }).success,
    false,
  )
})

test('playback modes advance within the album and skip unavailable tracks', () => {
  const tracks = [
    { id: 1, missing: false },
    { id: 2, missing: true },
    { id: 3, missing: false },
  ]
  assert.equal(nextTrackAfterEnd(tracks, 1, 'single'), null)
  assert.equal(nextTrackAfterEnd(tracks, 1, 'continuous'), tracks[2])
  assert.equal(nextTrackAfterEnd(tracks, 3, 'continuous'), null)
  assert.equal(nextTrackAfterEnd(tracks, 1, 'repeat-track'), tracks[0])
  assert.equal(nextTrackAfterEnd(tracks, 2, 'repeat-track'), null)
  assert.equal(nextTrackAfterEnd(tracks, 3, 'repeat-album'), tracks[0])
  assert.equal(nextTrackAfterEnd([tracks[0]], 1, 'repeat-album'), tracks[0])
  assert.equal(nextTrackAfterEnd([tracks[1]], 2, 'repeat-album'), null)
  for (const mode of PLAYBACK_MODES) {
    assert.equal(nextTrackAfterEnd([], 1, mode), null)
    assert.equal(nextTrackAfterEnd(tracks, 99, mode), null)
  }
})

test('queue navigation keeps duplicate occurrences distinct, skips missing audio and respects playback modes', () => {
  const queue = [
    { id: 'first', track: { missing: false } },
    { id: 'missing', track: { missing: true } },
    { id: 'repeat-occurrence', track: { missing: false } },
  ]
  assert.equal(nextQueueEntry(queue, 'first', 'single'), null)
  assert.equal(nextQueueEntry(queue, 'first', 'continuous'), queue[2])
  assert.equal(nextQueueEntry(queue, 'repeat-occurrence', 'continuous'), null)
  assert.equal(
    nextQueueEntry(queue, 'repeat-occurrence', 'repeat-album'),
    queue[0],
  )
  assert.equal(
    nextQueueEntry(queue, 'repeat-occurrence', 'repeat-track'),
    queue[2],
  )
  assert.equal(nextQueueEntry([queue[1]], 'missing', 'repeat-album'), null)
  assert.equal(nextQueueEntry([queue[0]], 'first', 'repeat-album'), queue[0])
  assert.equal(nextQueueEntry(queue, 'removed', 'continuous'), null)
  assert.equal(adjacentQueueEntry(queue, 'repeat-occurrence', -1), queue[0])
  assert.equal(adjacentQueueEntry(queue, 'first', -1), null)
  assert.equal(adjacentQueueEntry([], 'first', 1), null)
  const entries = queue.map((entry) => ({ id: entry.id, trackId: 1 }))
  assert.deepEqual(
    moveQueueEntry(entries, 'repeat-occurrence', -1).map((entry) => entry.id),
    ['first', 'repeat-occurrence', 'missing'],
  )
  assert.deepEqual(moveQueueEntry(entries, 'first', -1), entries)
  assert.deepEqual(moveQueueEntry(entries, 'unknown', 1), entries)
  assert.equal(entries[1].id, 'missing')
  const valid = { id: randomUUID(), trackId: 1 }
  assert.equal(
    queueSchema.safeParse([valid, { ...valid, id: randomUUID() }]).success,
    true,
  )
  for (const invalid of [
    [valid, valid],
    [{ ...valid, id: 'not-a-uuid' }],
    [{ ...valid, trackId: -1 }],
    [{ ...valid, filePath: '../outside' }],
    Array.from({ length: MAX_QUEUE_LENGTH + 1 }, () => ({
      id: randomUUID(),
      trackId: 1,
    })),
  ])
    assert.equal(queueSchema.safeParse(invalid).success, false)
})

test('drag reordering preserves duplicate occurrences and supports insertion above or below a target without mutation', () => {
  const entries = [
    { id: 'a', trackId: 1 },
    { id: 'b', trackId: 2 },
    { id: 'c', trackId: 1 },
    { id: 'd', trackId: 3 },
  ]
  const ids = (result: typeof entries) => result.map((entry) => entry.id)
  assert.deepEqual(ids(reorderQueueEntry(entries, 'a', 'd', 'after')), [
    'b',
    'c',
    'd',
    'a',
  ])
  assert.deepEqual(ids(reorderQueueEntry(entries, 'd', 'a', 'before')), [
    'd',
    'a',
    'b',
    'c',
  ])
  assert.deepEqual(ids(reorderQueueEntry(entries, 'c', 'a', 'after')), [
    'a',
    'c',
    'b',
    'd',
  ])
  assert.deepEqual(ids(reorderQueueEntry(entries, 'b', 'c', 'after')), [
    'a',
    'c',
    'b',
    'd',
  ])
  for (const [source, target] of [
    ['a', 'a'],
    ['missing', 'b'],
    ['a', 'missing'],
    ['b', 'c'],
  ])
    assert.deepEqual(
      reorderQueueEntry(entries, source, target, 'before'),
      entries,
    )
  assert.deepEqual(ids(entries), ['a', 'b', 'c', 'd'])
  assert.equal(reorderQueueEntry(entries, 'c', 'a', 'before')[0], entries[2])
})

test('queue migration, persistence, rollback, missing files, metadata changes and deletion preserve library data', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-queue-'))
  const source = path.join(workspace, 'source')
  const root = path.join(workspace, 'Library')
  const migrated = path.join(workspace, 'Migrated')
  const service = new LibraryService()
  try {
    for (const folder of ['A', 'B']) {
      await mkdir(path.join(source, folder), { recursive: true })
      await writeFile(path.join(source, folder, '01.wav'), tone())
    }
    await prepareManagedLibrary(root, null)
    await service.open(root)
    const imported = await service.importAudio([source])
    const [a, b] = imported.albums
    await service.updateAlbum(a.id, {
      title: a.title,
      artist: '',
      memo: 'keep',
      tags: ['デモ'],
    })
    service.close()
    const legacy = new Database(path.join(root, 'library.sqlite'))
    legacy.exec('DROP TABLE playback_queue; PRAGMA user_version = 5;')
    legacy.close()
    let saved = await service.open(root)
    assert.deepEqual(saved.queue, [])
    assert.deepEqual(saved.albums[0].tags, ['デモ'])
    const entries = [a.tracks[0], b.tracks[0], a.tracks[0]].map((track) => ({
      id: randomUUID(),
      trackId: track.id,
    }))
    saved = await service.saveQueue(entries)
    assert.deepEqual(saved.queue, entries)
    assert.deepEqual(
      resolveQueue(saved).map((entry) => entry.album.id),
      [a.id, b.id, a.id],
    )
    assert.equal(
      resolveQueue({ ...saved, queue: [{ id: randomUUID(), trackId: 999999 }] })
        .length,
      0,
    )
    await assert.rejects(
      service.saveQueue([...entries, { id: randomUUID(), trackId: 999999 }]),
      /キュー/,
    )
    assert.deepEqual(service.snapshot().queue, entries)
    const db = new Database(path.join(root, 'library.sqlite'))
    try {
      assert.equal(
        db.pragma('user_version', { simple: true }),
        DATABASE_VERSION,
      )
      db.exec(
        "CREATE TRIGGER fail_queue BEFORE INSERT ON playback_queue WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'queue failure'); END",
      )
      await assert.rejects(
        service.saveQueue([...entries].reverse()),
        /queue failure/,
      )
      assert.deepEqual(service.snapshot().queue, entries)
      db.exec('DROP TRIGGER fail_queue')
    } finally {
      db.close()
    }
    const reordered = moveQueueEntry(entries, entries[2].id, -1)
    await service.saveQueue(reordered)
    saved = await service.updateTrack(a.tracks[0].id, {
      title: 'Renamed',
      artist: 'Band',
      trackNumber: 9,
      memo: '',
    })
    assert.equal(resolveQueue(saved)[0].track.title, 'Renamed')
    await rm(path.join(root, b.tracks[0].filePath))
    saved = await service.rescan()
    assert.deepEqual(saved.queue, reordered)
    assert.equal(resolveQueue(saved)[2].track.missing, true)
    await writeFile(path.join(root, b.tracks[0].filePath), tone())
    saved = await service.importAudio([source])
    assert.deepEqual(saved.queue, reordered)
    service.close()
    saved = await service.open(root)
    assert.deepEqual(saved.queue, reordered)
    service.close()
    await prepareManagedLibrary(migrated, root)
    saved = await service.open(migrated)
    assert.deepEqual(saved.queue, reordered)
    saved = await service.deleteTrack(a.tracks[0].id)
    assert.deepEqual(saved.queue, [entries[1]])
    await assert.rejects(service.saveQueue(entries), /削除済み/)
    saved = await service.restoreTrack(a.tracks[0].id)
    assert.deepEqual(saved.queue, [entries[1]])
    assert.deepEqual((await service.saveQueue([])).queue, [])
    assert.deepEqual(await readFile(path.join(source, 'A', '01.wav')), tone())
    assert.deepEqual(
      await readFile(path.join(migrated, a.tracks[0].filePath)),
      tone(),
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('live reservations refresh metadata and availability and resume the original album or queue occurrence', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-reservations-'))
  const service = new LibraryService()
  try {
    for (const folder of ['A', 'B']) {
      await mkdir(path.join(root, folder))
      await writeFile(path.join(root, folder, '01.wav'), tone())
      await writeFile(path.join(root, folder, '02.wav'), tone())
    }
    const initial = await service.open(root)
    const [a, b] = initial.albums
    const entries = [a.tracks[0], b.tracks[0], a.tracks[0]].map((track) => ({
      id: randomUUID(),
      trackId: track.id,
    }))
    let saved = await service.saveQueue(entries)
    const albumAnchor = {
      albumId: a.id,
      trackId: a.tracks[0].id,
      queueEntryId: null,
    }
    const queueAnchor = { ...albumAnchor, queueEntryId: entries[0].id }
    const pending = {
      album: b,
      track: b.tracks[1],
      token: initial.token,
      queueEntryId: null,
      kind: 'final' as const,
      unavailable: false,
    }
    assert.equal(resolveAnchor(saved, albumAnchor)!.track.id, a.tracks[0].id)
    assert.equal(resolveAnchor(saved, queueAnchor)!.queueEntryId, entries[0].id)
    assert.equal(
      nextAfterReservation(saved, albumAnchor, 'continuous')!.track.id,
      a.tracks[1].id,
    )
    assert.equal(
      nextAfterReservation(saved, queueAnchor, 'continuous')!.track.id,
      b.tracks[0].id,
    )
    assert.equal(
      nextAfterReservation(
        saved,
        { ...queueAnchor, queueEntryId: entries[2].id },
        'continuous',
      ),
      null,
    )
    assert.equal(
      nextAfterReservation(
        saved,
        { ...queueAnchor, queueEntryId: entries[2].id },
        'repeat-album',
      )!.queueEntryId,
      entries[0].id,
    )
    assert.equal(nextAfterReservation(saved, queueAnchor, 'single'), null)
    assert.equal(nextAfterReservation(null, albumAnchor, 'continuous'), null)
    saved = await service.updateTrack(b.tracks[1].id, {
      title: 'Last Waltz',
      artist: 'Band',
      trackNumber: 2,
      memo: '',
    })
    assert.equal(refreshReservation(pending, saved)!.track.title, 'Last Waltz')
    assert.equal(
      refreshReservation(pending, { ...saved, token: 'another-library' }),
      null,
    )
    await rm(path.join(root, b.tracks[1].filePath))
    saved = await service.rescan()
    assert.equal(refreshReservation(pending, saved)!.unavailable, true)
    saved = await service.deleteTrack(b.tracks[1].id)
    assert.equal(refreshReservation(pending, saved)!.unavailable, true)
    saved = await service.saveQueue([])
    assert.equal(resolveAnchor(saved, queueAnchor), null)
    assert.equal(nextAfterReservation(saved, queueAnchor, 'repeat-album'), null)
  } finally {
    service.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('playlists retain duplicate order and unavailable tracks, persist independently of queues and leave media intact', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-playlists-'))
  const source = path.join(workspace, 'source')
  const root = path.join(workspace, 'Library')
  const migrated = path.join(workspace, 'Migrated')
  const service = new LibraryService()
  try {
    for (const folder of ['A', 'B']) {
      await mkdir(path.join(source, folder), { recursive: true })
      await writeFile(path.join(source, folder, '01.wav'), tone())
    }
    await prepareManagedLibrary(root, null)
    await service.open(root)
    const imported = await service.importAudio([source])
    const [a, b] = imported.albums
    const queue = [{ id: randomUUID(), trackId: a.tracks[0].id }]
    await service.saveQueue(queue)
    const entries = [a.tracks[0], b.tracks[0], a.tracks[0]].map((track) => ({
      id: randomUUID(),
      trackId: track.id,
    }))
    let saved = await service.savePlaylist(null, {
      name: '　Lesson Ｄｅｍｏ　',
      entries,
    })
    const playlist = saved.playlists[0]
    assert.equal(playlist.name, 'Lesson Demo')
    assert.deepEqual(playlist.entries, entries)
    assert.deepEqual(saved.queue, queue)
    await assert.rejects(
      service.savePlaylist(null, { name: 'lesson demo', entries: [] }),
      /同じ名前/,
    )
    for (const invalid of [
      { name: ' ', entries: [] },
      { name: 'x'.repeat(101), entries: [] },
      { name: 'test', entries: [entries[0], entries[0]] },
      { name: 'test', entries: [{ id: 'invalid', trackId: 1 }] },
      { name: 'test', entries: [], filePath: '../outside' },
    ])
      assert.equal(playlistDetailsSchema.safeParse(invalid).success, false)
    const reordered = moveQueueEntry(entries, entries[1].id, -1)
    saved = await service.savePlaylist(playlist.id, {
      name: 'デモ用',
      entries: reordered,
    })
    assert.deepEqual(saved.playlists[0].entries, reordered)
    await assert.rejects(
      service.savePlaylist(playlist.id, {
        name: 'invalid',
        entries: [{ id: randomUUID(), trackId: 99999 }],
      }),
      /登録されていない曲/,
    )
    assert.equal(service.snapshot().playlists[0].name, 'デモ用')
    const db = new Database(path.join(root, 'library.sqlite'))
    try {
      db.exec(
        "CREATE TRIGGER fail_playlist BEFORE INSERT ON playlist_entries WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'playlist failure'); END",
      )
      await assert.rejects(
        service.savePlaylist(playlist.id, { name: 'must roll back', entries }),
        /playlist failure/,
      )
      assert.equal(service.snapshot().playlists[0].name, 'デモ用')
      assert.deepEqual(service.snapshot().playlists[0].entries, reordered)
      db.exec('DROP TRIGGER fail_playlist')
    } finally {
      db.close()
    }
    saved = await service.queuePlaylist(playlist.id, 'append')
    assert.deepEqual(
      saved.queue.map((item) => item.trackId),
      [queue[0].trackId, ...reordered.map((entry) => entry.trackId)],
    )
    assert.equal(saved.queue[0].id, queue[0].id)
    assert.ok(
      saved.queue
        .slice(1)
        .every((item) => !entries.some((entry) => entry.id === item.id)),
    )
    saved = await service.queuePlaylist(playlist.id, 'replace')
    assert.deepEqual(
      saved.queue.map((entry) => entry.trackId),
      reordered.map((entry) => entry.trackId),
    )
    const loaded = saved.queue
    await rm(path.join(root, b.tracks[0].filePath))
    saved = await service.rescan()
    assert.equal(
      resolvePlaylist(saved, saved.playlists[0])[0].track.missing,
      true,
    )
    saved = await service.queuePlaylist(playlist.id, 'replace')
    assert.deepEqual(
      saved.queue.map((entry) => entry.trackId),
      [a.tracks[0].id, a.tracks[0].id],
    )
    assert.deepEqual(saved.playlists[0].entries, reordered)
    saved = await service.deleteTrack(a.tracks[0].id)
    assert.equal(
      resolvePlaylist(saved, saved.playlists[0]).filter(
        (entry) => entry.track.deletedAt,
      ).length,
      2,
    )
    saved = await service.savePlaylist(playlist.id, {
      name: 'デモ用・更新',
      entries: reordered,
    })
    await assert.rejects(
      service.savePlaylist(null, { name: 'deleted', entries: [entries[0]] }),
      /削除済み/,
    )
    const previousQueue = saved.queue
    await assert.rejects(
      service.queuePlaylist(playlist.id, 'replace'),
      /再生できる曲/,
    )
    assert.deepEqual(service.snapshot().queue, previousQueue)
    saved = await service.restoreTrack(a.tracks[0].id)
    assert.equal(
      resolvePlaylist(saved, saved.playlists[0]).filter(
        (entry) => entry.track.deletedAt,
      ).length,
      0,
    )
    await writeFile(path.join(root, b.tracks[0].filePath), tone())
    saved = await service.importAudio([source])
    assert.deepEqual(saved.playlists[0].entries, reordered)
    await service.saveQueue(loaded)
    service.close()
    saved = await service.open(root)
    assert.equal(saved.playlists[0].name, 'デモ用・更新')
    assert.deepEqual(saved.playlists[0].entries, reordered)
    service.close()
    await prepareManagedLibrary(migrated, root)
    saved = await service.open(migrated)
    assert.deepEqual(saved.playlists[0].entries, reordered)
    assert.deepEqual(saved.queue, loaded)
    saved = await service.deletePlaylist(playlist.id)
    assert.deepEqual(saved.playlists, [])
    assert.deepEqual(saved.queue, loaded)
    await assert.rejects(service.deletePlaylist(playlist.id), /見つかりません/)
    assert.deepEqual(
      await readFile(path.join(migrated, a.tracks[0].filePath)),
      tone(),
    )
    assert.deepEqual(await readFile(path.join(source, 'A', '01.wav')), tone())
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('v6 playlist migration preserves queue and tags and rejects queue overflow without changing either list', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-playlist-migrate-'))
  const service = new LibraryService()
  try {
    await writeFile(path.join(root, '01.wav'), tone())
    let saved = await service.open(root)
    const album = saved.albums[0]
    const trackId = album.tracks[0].id
    const queue = [{ id: randomUUID(), trackId }]
    await service.saveQueue(queue)
    await service.updateAlbum(album.id, {
      title: 'Existing',
      artist: '',
      memo: '',
      tags: ['デモ'],
    })
    service.close()
    const old = new Database(path.join(root, 'library.sqlite'))
    old.exec(
      'DROP TABLE playlist_entries; DROP TABLE playlists; PRAGMA user_version = 6;',
    )
    old.close()
    saved = await service.open(root)
    assert.deepEqual(saved.playlists, [])
    assert.deepEqual(saved.queue, queue)
    assert.deepEqual(saved.albums[0].tags, ['デモ'])
    assert.equal(saved.albums[0].title, 'Existing')
    saved = await service.savePlaylist(null, {
      name: 'Full',
      entries: Array.from({ length: MAX_QUEUE_LENGTH }, () => ({
        id: randomUUID(),
        trackId,
      })),
    })
    const playlist = saved.playlists[0]
    await assert.rejects(service.queuePlaylist(playlist.id, 'append'), /1000曲/)
    assert.deepEqual(service.snapshot().queue, queue)
    assert.equal(
      service.snapshot().playlists[0].entries.length,
      MAX_QUEUE_LENGTH,
    )
    saved = await service.queuePlaylist(playlist.id, 'replace')
    assert.equal(saved.queue.length, MAX_QUEUE_LENGTH)
    const checked = new Database(path.join(root, 'library.sqlite'))
    assert.equal(
      checked.pragma('user_version', { simple: true }),
      DATABASE_VERSION,
    )
    assert.deepEqual(checked.pragma('foreign_key_check'), [])
    checked.close()
  } finally {
    service.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('tag-priority headings show recognized dance styles and keep custom tags out of the heading', () => {
  assert.equal(
    trackTagHeading(['デモ', 'ＰＡＳＯ　ＤＯＢＬＥ', 'Waltz', 'ﾜﾙﾂ'], true),
    'ワルツ ・ パソドブレ',
  )
  assert.equal(trackTagHeading(['パーティー', '初心者向け'], true), '')
  assert.equal(
    trackTagHeading(['スクエア・ルンバ', 'Jitterbug', 'Rumba'], true),
    'ルンバ ・ ジルバ ・ スクエアルンバ',
  )
  assert.equal(trackTagHeading(['タンゴ'], false), '')
})

test('title suggestions recognize separate dance codes and specific names', () => {
  for (const [title, style] of [
    ['01_J', 'ジャイブ'],
    ['01_J - 曲名', 'ジャイブ'],
    ['０２＿Ｗ', 'ワルツ'],
    ['０２＿ＳＷ', 'ワルツ'],
    ['03_VW - 曲名', 'ヴェニーズワルツ'],
    ['04_Waltz-Nocturne', 'ワルツ'],
    ['05_曲名（Viennese Waltz）', 'ヴェニーズワルツ'],
    ['Square Rumba', 'スクエアルンバ'],
    ['Cha-Cha-Cha - 曲名', 'チャチャチャ'],
    ['曲名 - パソ・ドブレ', 'パソドブレ'],
    ['12_VienneseWaltz-Libiamo', 'ヴェニーズワルツ'],
    ['17_ChaChaCha-BonitoYSabroso', 'チャチャチャ'],
    ['18_ChaChaCha-Finally', 'チャチャチャ'],
    ['chachacha', 'チャチャチャ'],
    ['22_PasoDoble-EspañaCani', 'パソドブレ'],
    ['23_Salsa-IWillSurvive', 'マンボ'],
    ['23_サルサ-IWillSurvive', 'マンボ'],
    ['24_S - 曲名', 'サンバ'],
  ]) {
    assert.equal(suggestDanceStyleFromTitle(title), style, title)
  }
  for (const title of [
    'Jaaaa',
    '01_Jaaaa',
    '01_J2',
    '01J',
    'J - 曲名',
    '曲名 - J',
    'Blue Waltzing',
    '12_VienneseWaltzing',
    '17_ChaChaChaRemix',
    '23_Salsaland',
    '01_T - Waltz',
    'Waltz - 曲名 - Rumba',
    'Tango - 曲名 - SW 29',
    '曲名 - SW 29 BPM',
    '曲名 - SW 2026',
    '曲名 - SW 29 Remix',
    '曲名 - NSW 29',
    '曲名 - ATG32',
    '曲名 - SF29 BPM',
    '曲名 - QS500',
    '曲名 - VW58 Remix',
    'Waltz - 曲名 - TG32',
  ]) {
    assert.equal(suggestDanceStyleFromTitle(title), undefined, title)
  }
})

test('title suggestions pair a trailing ballroom code with its MPM', () => {
  for (const [title, style, mpm] of [
    ['Futari No Kimochi - SW 29', 'ワルツ', 29],
    ['Wu Ji - SW 28', 'ワルツ', 28],
    ['Mystic Waltz - SW 29', 'ワルツ', 29],
    ['Waltz Of Chihiro - SW 29', 'ワルツ', 29],
    ['曲名（ｓｗ　２９）', 'ワルツ', 29],
    ['曲名 - VW 59 MPM', 'ヴェニーズワルツ', 59],
    ['曲名 - T 32', 'タンゴ', 32],
    ['Bad Romance - TG32', 'タンゴ', 32],
    ['Sunrise Sunset - VW58', 'ヴェニーズワルツ', 58],
    ['Snowman - VW59', 'ヴェニーズワルツ', 59],
    ['I Like Chopin - SF29', 'スローフォックス', 29],
    ['The Final Countdown (Swing Metal Cover) - QS50', 'クイックステップ', 50],
    ['Roar - QS51', 'クイックステップ', 51],
    ['曲名（ｓｗ２９）', 'ワルツ', 29],
    ['曲名 - sf 29 MPM', 'スローフォックス', 29],
  ] as const) {
    assert.deepEqual(suggestDanceMetadataFromTitle(title), {
      style,
      mpm,
    })
  }
  assert.deepEqual(suggestDanceMetadataFromTitle('Waltz - 29'), {
    style: 'ワルツ',
  })
})

test('CD catalog matching uses the recording title, order and duration and only converts a confirmed tempo unit', () => {
  assert.equal(
    suggestedCdReference('Beautiful Dance Vol. 3 Fantasy Standard'),
    'BED-3',
  )
  assert.equal(
    cdCatalogUrl('ＢＥＤ－３'),
    'https://musicmarket.jp/www_imp_CD/DBED-3.htm',
  )
  assert.throws(
    () => cdCatalogUrl('http://127.0.0.1/www_imp_CD/DBED-3.htm'),
    /フオノ/,
  )
  assert.throws(
    () => cdCatalogUrl('https://musicmarket.jp/www_imp_CD/DBED-3.htm?next=1'),
    /フオノ/,
  )
  const rows = readCdCatalogRows([
    ['*', '2', 'The Prayer(ザ・プレイヤー)', '映画名', 'ワルツ', '28', '3:52'],
    ['', '3', 'Second Waltz', 'ワルツ', '29.5 MPM', '3:00'],
    ['', '4', 'Different Tango', 'タンゴ', '31 MPM', '3:00'],
    ['', '5', 'English BPM', 'タンゴ', '120 BPM', '3:00'],
  ])
  const track = {
    title: "The Prayer (from 'Quest For Camelot')",
    trackNumber: 2,
    duration: 234,
  }
  assert.deepEqual(matchCdTrack(track, rows), rows[0])
  assert.equal(matchCdTrack({ ...track, trackNumber: 7 }, rows), undefined)
  assert.equal(matchCdTrack({ ...track, duration: 252 }, rows), undefined)
  assert.equal(
    matchCdTrack({ ...track, title: 'The Prayer (ライブ版)' }, rows),
    undefined,
  )
  assert.equal(cdTempoBpm(rows[0]), undefined)
  assert.equal(cdTempoBpm(rows[0], 'mpm'), 84)
  assert.equal(cdTempoBpm(rows[1]), 88.5)
  assert.equal(cdTempoBpm(rows[2]), 124)
  assert.equal(cdTempoBpm({ ...rows[2], style: undefined }), undefined)
  assert.equal(cdTempoBpm(rows[3]), 120)
  const [ambiguous] = readCdCatalogRows([
    ['曲順', '曲名', '種目', 'BPM / MPM'],
    ['1', 'Waltz', 'ワルツ', '29'],
  ])
  assert.equal(cdTempoBpm(ambiguous), undefined)
})

test('CD catalog matching accepts the same film credit with or without From', () => {
  const rows = readCdCatalogRows([
    ['7', 'Suite Punta del Este(12 Monkeys)', 'タンゴ', '32', '2:02'],
  ])
  const track = {
    title: "Suite Punta Del Este (From '12 Monkeys')",
    trackNumber: 7,
    duration: 124,
  }
  const match = matchCdTrack(track, rows)
  assert.ok(match)
  assert.deepEqual(match, rows[0])
  assert.equal(match.style, 'タンゴ')
  assert.equal(cdTempoBpm(match, 'mpm'), 128)
  assert.equal(matchCdTrack({ ...track, duration: 127 }, rows), undefined)
  assert.equal(matchCdTrack({ ...track, trackNumber: 8 }, rows), undefined)
  assert.equal(
    matchCdTrack(
      { ...track, title: 'Suite Punta Del Este (From Other Film)' },
      rows,
    ),
    undefined,
  )
  assert.equal(
    matchCdTrack({ ...track, title: 'Suite Punta Del Este (Live)' }, rows),
    undefined,
  )
  assert.equal(
    matchCdTrack({ ...track, title: 'Suite Punta del Este (12 Monkeys)' }, [
      { ...rows[0], title: "Suite Punta del Este (From '12 Monkeys')" },
    ])?.number,
    7,
  )
})

test('Ballroom Miracles matches abbreviated soundtrack titles and compares displayed seconds', () => {
  const rows = readCdCatalogRows([
    [
      '12',
      "Annie's Theme(Father Of The Bride)",
      'ベニーズ・ワルツ',
      '59',
      '2:54',
    ],
    [
      '13',
      'Until(Kate & Leopold)(アンティル)',
      'ベニーズ・ワルツ',
      '59',
      '3:29',
    ],
    ['19', 'Holding Back The Years', 'スロー・フォックス', '28', '3:02'],
    [
      '20',
      'My Rival(Viva Las Vegas)(マイ・ライバル)',
      'クイックステップ',
      '50',
      '2:01',
    ],
  ])
  const rival = {
    title: "My Rival (Is A Baby Blue Racing Car) (From 'Viva Las Vegas')",
    trackNumber: 20,
    duration: 123,
  }
  const tracks = [
    {
      title: "Annie's Theme (From 'Father Of The Bride')",
      trackNumber: 12,
      duration: 174,
    },
    {
      title: "Until (From 'Kate And Leopold')",
      trackNumber: 13,
      duration: 208,
    },
    { title: 'Holding Back The Years', trackNumber: 19, duration: 186.75 },
    rival,
  ]
  assert.deepEqual(
    tracks.map((track) => matchCdTrack(track, rows)),
    rows,
  )
  assert.deepEqual(
    rows.map((track) => cdTempoBpm(track, 'mpm')),
    [177, 177, 112, 200],
  )
  for (const track of [
    { ...tracks[2], duration: 187 },
    { ...rival, trackNumber: undefined },
    { ...rival, duration: undefined },
    { ...rival, duration: 126 },
    { ...rival, title: "My Rival (Live) (From 'Viva Las Vegas')" },
    {
      ...rival,
      title: "My Rival (Is A Baby Blue Racing Car) (From 'Other Film')",
    },
  ]) {
    assert.equal(matchCdTrack(track, rows), undefined)
  }
})

test('the CD catalog jacket must be a cover for the same catalog entry', () => {
  assert.equal(
    cdCatalogCoverUrl('BED-3', '../Jacket-b/BED-3.jpg'),
    'https://musicmarket.jp/Jacket-b/BED-3.jpg',
  )
  assert.equal(cdCatalogCoverUrl('BED-3', '../Jacket-b/BED-4.jpg'), undefined)
  assert.equal(cdCatalogCoverUrl('BED-3', '/image/BED-3.jpg'), undefined)
  assert.equal(
    cdCatalogCoverUrl('BED-3', 'https://example.org/Jacket-b/BED-3.jpg'),
    undefined,
  )
})

test('saving title suggestions rejects a stale title or newly registered style atomically', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'dance-suggestion-save-'))
  const source = path.join(folder, 'source')
  const library = path.join(folder, 'Library')
  const service = new LibraryService()
  try {
    await mkdir(source)
    await writeFile(path.join(source, '01_J.wav'), tone())
    const secondAudio = tone()
    secondAudio[100] = 1
    await writeFile(path.join(source, '02_W.wav'), secondAudio)
    await prepareManagedLibrary(library, null)
    await service.open(library)
    const {
      token,
      albums: [album],
    } = await service.importAudio([source])
    const [first, second] = album.tracks
    const tracks: TrackDanceStyleChange[] = [
      {
        id: first.id,
        style: 'ジャイブ',
        before: [],
        expectedTitle: first.title,
      },
      {
        id: second.id,
        style: 'ワルツ',
        before: [],
        expectedTitle: second.title,
      },
    ]
    const save = () =>
      service.setAlbumDanceStyle({ token, albumId: album.id, tracks })

    const { title, artist, trackNumber, memo } = second
    const details = { title, artist, trackNumber, memo }
    await service.updateTrack(second.id, { ...details, title: '曲名を更新' })
    await assert.rejects(save, /曲名が変わりました/)
    assert.deepEqual(service.snapshot().albums[0].tracks[0].tags, [])

    await service.updateTrack(second.id, { ...details, tags: ['タンゴ'] })
    await assert.rejects(save, /種目が変わりました/)
    assert.deepEqual(
      service.snapshot().albums[0].tracks.map((track) => track.tags),
      [[], ['タンゴ']],
    )

    const saveBpm = (bpm: number, expectedBpm?: number) =>
      service.setAlbumDanceStyle({
        token,
        albumId: album.id,
        tracks: [{ id: second.id, before: ['タンゴ'], bpm, expectedBpm }],
      })
    await saveBpm(124)
    await assert.rejects(saveBpm(128), /BPMが変わりました/)
    await assert.rejects(saveBpm(128, 120), /BPMが変わりました/)
    const updated = await saveBpm(128, 124)
    assert.deepEqual(updated.albums[0].tracks[1].tags, ['タンゴ'])
    assert.equal(updated.albums[0].tracks[1].bpm, 128)
  } finally {
    service.close()
    await rm(folder, { recursive: true, force: true })
  }
})

test('album CSV round trips spreadsheet text and matches shuffled rows by ID', () => {
  const tracks = [
    {
      key: '曲-1',
      details: {
        title: '=1+2',
        artist: 'A, B',
        trackNumber: 1,
        memo: '「練習」\n"メモ"',
        bpm: 98.5,
        tags: ['Waltz', '練習'],
      },
    },
    {
      key: '曲-2',
      details: {
        title: "'Recorded",
        artist: '',
        trackNumber: 2,
        memo: '',
        bpm: null,
        tags: [],
      },
    },
  ]
  const exported = writeAlbumTrackCsv(tracks)
  assert.match(exported, /"'=1\+2"/u)
  assert.ok(exported.startsWith('\uFEFF'))
  assert.deepEqual(planAlbumTrackCsv(exported, tracks), [])
  const updated = writeAlbumTrackCsv([
    { ...tracks[1], details: { ...tracks[1].details, title: 'Change' } },
    {
      ...tracks[0],
      details: { ...tracks[0].details, tags: ['Mambo'], bpm: null },
    },
  ])
  const changes = planAlbumTrackCsv(updated, tracks)
  assert.deepEqual(
    changes.map(({ key, fields }) => [key, fields.map(({ label }) => label)]),
    [
      ['曲-2', ['曲名']],
      ['曲-1', ['BPM', 'ダンス種目', 'その他のタグ']],
    ],
  )
  assert.deepEqual(changes[1].after.tags, ['マンボ'])
  assert.throws(
    () => planAlbumTrackCsv(updated.replace('曲-1', '別の曲'), tracks),
    /3行目.*曲ID/u,
  )
  assert.throws(
    () => planAlbumTrackCsv(updated.replace('曲-1', '曲-2'), tracks),
    /3行目.*複数/u,
  )
  assert.throws(
    () => planAlbumTrackCsv(updated.replace('マンボ', 'マボ'), tracks),
    /3行目.*ダンス種目/u,
  )
})

test('MPM display uses consistent registered dance styles and preserves BPM when the meter is unknown', () => {
  const cases = [
    [[92.5, 'bpm', ['ワルツ']], { original: 92.5, unit: 'bpm' }],
    [[92.5, 'mpm', ['Waltz', 'デモ']], { original: 30.8, unit: 'mpm' }],
    [
      [128, 'mpm', ['タンゴ', 'スローフォックス']],
      { original: 32, unit: 'mpm' },
    ],
    [[128, 'mpm', ['タンゴ', 'ワルツ']], { original: 128, unit: 'bpm' }],
    [[104, 'mpm', ['サンバ']], { original: 52, unit: 'mpm' }],
    [[120, 'mpm', ['パソドブレ']], { original: 60, unit: 'mpm' }],
    [[126, 'mpm', ['マンボ']], { original: 126, unit: 'bpm' }],
    [[126, 'mpm', []], { original: 126, unit: 'bpm' }],
    [[90, 'mpm', ['ワルツ'], 90], { original: 30, unit: 'mpm', adjusted: 27 }],
    [
      [92.5, 'mpm', ['ワルツ'], 90],
      { original: 30.8, unit: 'mpm', adjusted: 27.8 },
    ],
    [
      [123, 'mpm', ['マンボ'], 80],
      { original: 123, unit: 'bpm', adjusted: 98.4 },
    ],
  ] as const
  for (const [args, expected] of cases) {
    const [bpm, unit, tags, speed] = args
    assert.deepEqual(trackTempoDisplay(bpm, unit, tags, speed), expected)
  }
})

test('album tempo filtering uses inclusive displayed MPM, rejects unknown meter, and accepts one-sided BPM bounds', () => {
  const track = { title: 'First', bpm: 86.9, tags: ['Waltz'] }
  const filter = {
    query: 'first',
    styles: ['ワルツ'],
    tempo: { unit: 'mpm', min: 27, max: 29 },
  } as const
  const matches = (candidate: typeof track) =>
    matchesAlbumTrack(candidate, 'Lesson', {
      ...filter,
      styles: [...filter.styles],
    })
  assert.equal(matches({ ...track, bpm: 81 }), true)
  assert.equal(matches(track), true)
  assert.equal(matches({ ...track, bpm: 87.3 }), false)
  assert.equal(matches({ ...track, tags: ['Waltz', 'Mambo'] }), false)
  assert.equal(matches({ ...track, tags: ['Viennese Waltz'] }), false)
  assert.equal(matches({ ...track, title: 'Other' }), false)
  const bpmOnly = {
    query: '',
    styles: [],
    tempo: { unit: 'bpm' as const, max: 90 },
  }
  assert.equal(
    matchesAlbumTrack({ ...track, tags: [] }, 'Lesson', bpmOnly),
    true,
  )
  assert.equal(
    matchesAlbumTrack({ ...track, bpm: null }, 'Lesson', bpmOnly),
    false,
  )
})

test('settings persist with serialized atomic writes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-prefs-'))
  try {
    const store = new PreferenceStore(root)
    await store.load()
    await Promise.all([
      store.updatePlayback({
        volume: 0.3,
        speed: 80,
        playbackMode: 'continuous',
      }),
      store.updateDisplay({
        tagPriority: true,
        tempoUnit: 'mpm',
        showOtherTagSuggestions: false,
      }),
      store.updatePlayback({
        volume: 0.6,
        speed: 125,
        playbackMode: 'repeat-album',
      }),
    ])
    const reopened = new PreferenceStore(root)
    await reopened.load()
    assert.equal(reopened.values.speed, 125)
    assert.equal(reopened.values.volume, 0.6)
    assert.equal(reopened.values.playbackMode, 'repeat-album')
    const {
      playbackMode: _mode,
      tagPriority,
      tempoUnit,
      showOtherTagSuggestions,
      ...oldSettings
    } = reopened.values
    assert.equal(_mode, 'repeat-album')
    assert.equal(tagPriority, true)
    assert.equal(tempoUnit, 'mpm')
    assert.equal(showOtherTagSuggestions, false)
    await writeFile(
      path.join(root, 'preferences.json'),
      JSON.stringify(oldSettings),
    )
    await reopened.load()
    assert.deepEqual(reopened.values, {
      ...oldSettings,
      playbackMode: 'single',
      tagPriority: false,
      tempoUnit: 'bpm',
      showOtherTagSuggestions: true,
    })
    const legacy = {
      ...reopened.values,
      libraryRoot: '/music-library',
      speed: 93,
      width: 1100,
      height: 750,
    }
    await writeFile(path.join(root, 'preferences.json'), JSON.stringify(legacy))
    await reopened.load()
    assert.deepEqual(reopened.values, { ...legacy, speed: 95 })
    await writeFile(path.join(root, 'preferences.json'), '{broken')
    await reopened.load()
    assert.equal(reopened.values.speed, 100)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('an unrelated database is rejected without modifying its records', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-unrelated-'))
  const service = new LibraryService()
  try {
    const db = new Database(path.join(root, 'library.sqlite'))
    db.exec(
      "CREATE TABLE unrelated (value TEXT); INSERT INTO unrelated VALUES ('preserved')",
    )
    db.close()
    await assert.rejects(service.open(root), /管理DBではありません/)
    const checked = new Database(path.join(root, 'library.sqlite'))
    assert.deepEqual(checked.prepare('SELECT * FROM unrelated').all(), [
      { value: 'preserved' },
    ])
    checked.close()
  } finally {
    service.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('versioned cover URLs serve the replacement and reject old versions and unsupported query parameters', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-cover-version-'))
  const service = new LibraryService()
  try {
    await writeFile(path.join(root, '01.wav'), tone())
    const initial = await service.open(root)
    const id = initial.albums[0].id
    const firstImage = await sharp({
      create: { width: 1, height: 1, channels: 4, background: '#ff0000' },
    })
      .png()
      .toBuffer()
    const secondImage = await sharp({
      create: { width: 2, height: 1, channels: 4, background: '#00ff00' },
    })
      .png()
      .toBuffer()
    const first = await service.importCover(id, firstImage, initial.token)
    const firstUrl = coverUrl(first.token, id, first.albums[0].coverPath!)
    let response = await mediaResponse(new Request(firstUrl), service)
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), firstImage)
    const second = await service.importCover(id, secondImage, initial.token)
    const secondUrl = coverUrl(second.token, id, second.albums[0].coverPath!)
    assert.notEqual(firstUrl, secondUrl)
    response = await mediaResponse(new Request(secondUrl), service)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), secondImage)
    assert.equal(
      (await mediaResponse(new Request(firstUrl), service)).status,
      404,
    )
    for (const invalid of [
      `${secondUrl}&other=1`,
      `${secondUrl}&v=duplicate`,
      `${mediaUrl(second.token, 'cover', id)}?v=`,
      `${mediaUrl(second.token, 'cover', id)}?v=${encodeURIComponent('../outside.png')}`,
      `${mediaUrl(second.token, 'track', second.albums[0].tracks[0].id)}?v=invalid`,
    ])
      assert.equal(
        (await mediaResponse(new Request(invalid), service)).status,
        404,
      )
  } finally {
    service.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('image validation and PNG normalization support JPEG, PNG and WebP', async () => {
  await assert.rejects(prepareCover(new Uint8Array()), /20MB/)
  await assert.rejects(prepareCover(new Uint8Array([1, 2, 3])), /有効な/)
  await assert.rejects(
    prepareCover(new Uint8Array(20 * 1024 * 1024 + 1)),
    /20MB/,
  )
  for (const format of ['png', 'jpeg', 'webp'] as const) {
    const source = await sharp({
      create: { width: 8, height: 6, channels: 4, background: '#6d5bd0' },
    })
      .toFormat(format)
      .toBuffer()
    const result = await prepareCover(source)
    const metadata = await sharp(result).metadata()
    assert.equal(metadata.format, 'png')
    assert.equal(metadata.width, 8)
    assert.equal(metadata.height, 6)
  }
})

test('managed import copies folders/files, skips repeats, preserves versions and plays after original removal', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-import-'))
  const root = path.join(workspace, 'Library')
  const original = path.join(workspace, 'source')
  const album = path.join(original, 'Waltz')
  const other = path.join(original, 'Rumba')
  const service = new LibraryService()
  try {
    await mkdir(album, { recursive: true })
    await mkdir(other)
    await writeFile(path.join(album, '01 First.wav'), tone())
    await writeFile(path.join(album, '02 Second.wav'), tone())
    await writeFile(path.join(other, '01 First.wav'), tone())
    const png = await sharp({
      create: { width: 2, height: 2, channels: 4, background: '#7564a0' },
    })
      .png()
      .toBuffer()
    await writeFile(path.join(album, 'cover.png'), png)
    await prepareManagedLibrary(root, null)
    await service.open(root)
    let saved = await service.importAudio([
      original,
      path.join(album, '01 First.wav'),
    ])
    assert.deepEqual(saved.importSummary, { imported: 3, skipped: 0 })
    assert.equal(saved.albums.length, 2)
    assert.equal(
      saved.albums.find((a) => a.title === 'Waltz')!.tracks.length,
      2,
    )
    assert.equal(
      await existsForTest(path.join(original, 'library.sqlite')),
      false,
    )
    const waltz = saved.albums.find((a) => a.title === 'Waltz')!
    assert.deepEqual(await readFile(path.join(root, waltz.coverPath!)), png)
    const initialIds = waltz.tracks.map((t) => t.id)
    saved = await service.importAudio([original])
    assert.deepEqual(saved.importSummary, { imported: 0, skipped: 3 })
    assert.deepEqual(
      saved.albums.find((a) => a.id === waltz.id)!.tracks.map((t) => t.id),
      initialIds,
    )
    await writeFile(path.join(album, '03 New.wav'), tone())
    saved = await service.importAudio([path.join(album, '03 New.wav')])
    assert.deepEqual(saved.importSummary, { imported: 1, skipped: 0 })
    const changed = tone()
    changed[44] = 10
    await writeFile(path.join(album, '01 First.wav'), changed)
    saved = await service.importAudio([original])
    assert.deepEqual(saved.importSummary, { imported: 1, skipped: 3 })
    const updated = saved.albums.find((a) => a.id === waltz.id)!
    assert.equal(updated.tracks.length, 4)
    assert.deepEqual(
      await readFile(path.join(root, waltz.tracks[0].filePath)),
      tone(),
    )
    assert.deepEqual(await readFile(path.join(album, '01 First.wav')), changed)
    await assert.rejects(service.importAudio([root]), /保存先自身/)
    await rm(original, { recursive: true, force: true })
    saved = await service.rescan()
    assert.equal(
      saved.albums.flatMap((a) => a.tracks).filter((t) => t.missing).length,
      0,
    )
    const response = await mediaResponse(
      new Request(`dance-media://${saved.token}/track/${waltz.tracks[0].id}`),
      service,
    )
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), tone())
    service.close()
    saved = await service.open(root)
    assert.equal(saved.albums.flatMap((a) => a.tracks).length, 5)
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

async function existsForTest(file: string): Promise<boolean> {
  try {
    await lstat(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

test('import progress counts files, bytes and duplicates and cancellation rolls back discovery, copies and metadata without changing existing data', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-import-progress-'))
  const root = path.join(workspace, 'Library')
  const original = path.join(workspace, 'Original')
  const extra = path.join(workspace, 'Extra')
  const service = new LibraryService()
  try {
    await mkdir(original)
    await mkdir(extra)
    await writeFile(path.join(original, '01.wav'), tone())
    const changed = tone()
    changed[44] = 10
    await writeFile(path.join(extra, '01.wav'), changed)
    changed[44] = 20
    await writeFile(path.join(extra, '02.wav'), changed)
    await prepareManagedLibrary(root, null)
    await service.open(root)
    const initial = await service.importAudio([original])
    const album = initial.albums[0]
    const entries = [{ id: randomUUID(), trackId: album.tracks[0].id }]
    await service.updateAlbum(album.id, {
      title: 'Keep',
      artist: '',
      memo: 'keep',
      tags: ['デモ'],
    })
    await service.saveQueue(entries)
    await service.savePlaylist(null, { name: 'Keep', entries })
    const before = service.snapshot()
    for (const [phase, target] of [
      ['discovering', undefined],
      ['copying', undefined],
      ['analyzing', undefined],
      ['analyzing', album.id],
    ] as [ImportPhase, number | undefined][]) {
      const events: (ImportProgress | null)[] = []
      let cancelled = false
      const off = service.onImportProgress((progress) => {
        events.push(progress)
        if (progress && progress.phase === phase && !cancelled) {
          cancelled = true
          assert.equal(service.cancelImport(randomUUID()), false)
          assert.equal(service.cancelImport(progress.id), true)
          assert.equal(service.cancelImport(progress.id), true)
        }
      })
      try {
        const stopped = await service.importAudio([extra], target)
        assert.equal(cancelled, true)
        assert.equal(stopped.importSummary?.cancelled, true)
        assert.deepEqual(service.snapshot(), before)
        assert.equal(service.getImportProgress(), null)
        assert.equal(events.at(-1), null)
        assert.ok(
          events.some(
            (event) => event?.phase === 'cancelling' && !event.canCancel,
          ),
        )
        if (await existsForTest(path.join(root, '.dance-imports')))
          assert.deepEqual(await readdir(path.join(root, '.dance-imports')), [])
        assert.deepEqual(
          await readFile(path.join(root, album.tracks[0].filePath)),
          tone(),
        )
        assert.deepEqual(await readFile(path.join(original, '01.wav')), tone())
        assert.equal((await service.rescan()).albums.length, 1)
      } finally {
        off()
      }
    }
    let lateId = ''
    const events: (ImportProgress | null)[] = []
    const off = service.onImportProgress((progress) => {
      events.push(progress)
      if (progress?.phase === 'committing') {
        lateId = progress.id
        assert.equal(progress.canCancel, false)
        assert.equal(service.cancelImport(progress.id), false)
      }
    })
    try {
      const saved = await service.importAudio([
        extra,
        path.join(extra, '01.wav'),
      ])
      assert.deepEqual(saved.importSummary, { imported: 2, skipped: 0 })
      const copied = events.findLast(
        (progress) => progress?.phase === 'copying',
      )!
      assert.equal(copied.totalFiles, 2)
      assert.equal(copied.processedFiles, 2)
      assert.equal(copied.copiedBytes, tone().length * 2)
      assert.equal(copied.totalBytes, tone().length * 2)
      assert.ok(events.some((progress) => progress?.phase === 'analyzing'))
      assert.equal(service.cancelImport(lateId), false)
      assert.equal(events.at(-1), null)
      events.length = 0
      const repeated = await service.importAudio([extra])
      assert.deepEqual(repeated.importSummary, { imported: 0, skipped: 2 })
      const skipped = events.findLast(
        (progress) => progress?.phase === 'copying',
      )!
      assert.equal(skipped.skipped, 2)
      assert.equal(skipped.processedFiles, 2)
      assert.equal(skipped.copiedBytes, skipped.totalBytes)
      assert.deepEqual(repeated.queue, entries)
      assert.deepEqual(repeated.playlists, before.playlists)
    } finally {
      off()
    }
    let stopping: Promise<void> | undefined
    const offStop = service.onImportProgress((progress) => {
      if (progress?.phase === 'copying' && !stopping)
        stopping = service.stopImport()
    })
    try {
      const stopped = await service.importAudio([extra])
      await stopping
      assert.equal(stopped.importSummary?.cancelled, true)
      assert.equal(service.getImportProgress(), null)
      assert.equal((await service.rescan()).albums.length, 2)
    } finally {
      offStop()
    }
  } finally {
    await service.stopImport()
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('copy cancellation aborts a large file stream without touching the source', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-copy-abort-'))
  try {
    const source = path.join(workspace, 'source.wav')
    const stage = path.join(workspace, 'stage')
    const content = Buffer.alloc(2 * 1024 * 1024, 7)
    await writeFile(source, content)
    const controller = new AbortController()
    let copied = 0
    await assert.rejects(
      copyAndHash(source, stage, controller.signal, (bytes) => {
        copied += bytes
        controller.abort()
      }),
      { name: 'AbortError' },
    )
    assert.ok(copied > 0 && copied < content.length)
    assert.deepEqual(await readFile(source), content)
    await assert.rejects(hashFile(source, controller.signal), {
      name: 'AbortError',
    })
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('cancelling publication removes only this batch after an earlier file was published', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-publish-abort-'))
  const root = path.join(workspace, 'Library')
  const source = path.join(workspace, 'Source')
  await mkdir(source)
  await writeFile(path.join(source, '01.wav'), tone())
  await writeFile(path.join(source, '02.wav'), tone())
  await prepareManagedLibrary(root, null)
  const db = openDatabase(path.join(root, 'library.sqlite'))
  try {
    const task = new ImportTask(() => {})
    const plan = await prepareAudioImport(
      root,
      [source],
      new LibraryRepository(db),
      undefined,
      task,
    )
    let checks = 0
    task.check = () => {
      if (++checks === 3) task.cancel()
      task.signal.throwIfAborted()
    }
    try {
      await assert.rejects(plan.publish(), { name: 'AbortError' })
      assert.equal(
        await existsForTest(path.join(root, plan.files[0].filePath)),
        true,
      )
      await plan.rollback()
      assert.equal(
        await existsForTest(path.join(root, plan.files[0].filePath)),
        false,
      )
      assert.deepEqual(await readFile(path.join(source, '01.wav')), tone())
      assert.deepEqual(new LibraryRepository(db).list(), [])
    } finally {
      await plan.cleanup()
    }
  } finally {
    db.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('an interrupted publication rolls back owned copies without overwriting a collision', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-import-rollback-'))
  const root = path.join(workspace, 'Library')
  const original = path.join(workspace, 'CD')
  await mkdir(original)
  await writeFile(path.join(original, '01.wav'), tone())
  await writeFile(path.join(original, '02.wav'), tone())
  await prepareManagedLibrary(root, null)
  const db = openDatabase(path.join(root, 'library.sqlite'))
  try {
    const repository = new LibraryRepository(db)
    const plan = await prepareAudioImport(root, [original], repository)
    const collision = path.join(root, plan.files[1].filePath)
    await mkdir(path.dirname(collision), { recursive: true })
    await writeFile(collision, 'existing file')
    try {
      await assert.rejects(plan.publish(), { code: 'EEXIST' })
      await plan.rollback()
      assert.equal(
        await existsForTest(path.join(root, plan.files[0].filePath)),
        false,
      )
      assert.equal(await readFile(collision, 'utf8'), 'existing file')
      assert.equal(repository.list().length, 0)
      assert.deepEqual(await readFile(path.join(original, '01.wav')), tone())
    } finally {
      await plan.cleanup()
    }
  } finally {
    db.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('import skips source symlinks and rejects destination symlinks without external writes', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-import-safe-'))
  const root = path.join(workspace, 'Library')
  const original = path.join(workspace, 'CD')
  const outside = path.join(workspace, 'outside')
  const service = new LibraryService()
  try {
    await mkdir(original)
    await mkdir(outside)
    await writeFile(path.join(original, '01.wav'), tone())
    await writeFile(path.join(outside, 'secret.wav'), tone())
    await symlink(outside, path.join(original, 'escape'))
    await symlink(
      path.join(outside, 'secret.wav'),
      path.join(original, '02.wav'),
    )
    await prepareManagedLibrary(root, null)
    await service.open(root)
    await symlink(outside, path.join(root, 'albums'))
    await assert.rejects(service.importAudio([original]), /シンボリックリンク/)
    assert.equal(service.snapshot().albums.length, 0)
    assert.deepEqual(await readdir(outside), ['secret.wav'])
    await rm(path.join(root, 'albums'))
    const saved = await service.importAudio([original])
    assert.deepEqual(saved.importSummary, { imported: 1, skipped: 0 })
    assert.ok(saved.warnings.some((w) => w.includes('シンボリックリンク')))
    assert.deepEqual(await readFile(path.join(outside, 'secret.wav')), tone())
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('legacy migration backs up SQLite consistently, preserves metadata and leaves original DB unchanged', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-migration-'))
  const original = path.join(workspace, 'original')
  const root = path.join(workspace, 'profile', 'Library')
  const folder = path.join(original, 'CD')
  const service = new LibraryService()
  try {
    await mkdir(folder, { recursive: true })
    await writeFile(path.join(folder, '01.wav'), tone())
    await writeFile(path.join(folder, '02.wav'), tone())
    const originalState = await service.open(original)
    const album = originalState.albums[0]
    const png = await sharp({
      create: { width: 2, height: 2, channels: 4, background: '#7564a0' },
    })
      .png()
      .toBuffer()
    const covered = await service.importCover(
      album.id,
      png,
      originalState.token,
    )
    service.close()
    const sourceDb = new Database(path.join(original, 'library.sqlite'))
    sourceDb
      .prepare(
        "UPDATE albums SET title = 'Edited CD', memo = 'keep me' WHERE id = ?",
      )
      .run(album.id)
    sourceDb
      .prepare(
        "UPDATE tracks SET title = 'Edited song', memo = 'keep track note' WHERE id = ?",
      )
      .run(album.tracks[0].id)
    sourceDb.exec(
      'DROP TABLE track_tags; DROP TABLE album_tags; DROP TABLE tags; DROP TABLE imported_files; DROP TABLE import_sources; PRAGMA user_version = 1;',
    )
    sourceDb.close()
    await rm(path.join(folder, '02.wav'))
    const dbBytes = await readFile(path.join(original, 'library.sqlite'))
    assert.equal(await prepareManagedLibrary(root, original), true)
    assert.deepEqual(
      await readFile(path.join(original, 'library.sqlite')),
      dbBytes,
    )
    let saved = await service.open(root)
    assert.equal(saved.albums[0].title, 'Edited CD')
    assert.equal(saved.albums[0].memo, 'keep me')
    assert.equal(saved.albums[0].tracks[0].title, 'Edited song')
    assert.equal(saved.albums[0].tracks[0].id, album.tracks[0].id)
    assert.equal(saved.albums[0].tracks[1].missing, true)
    assert.deepEqual(
      await readFile(path.join(root, covered.albums[0].coverPath!)),
      png,
    )
    saved = await service.importAudio([original])
    assert.deepEqual(saved.importSummary, { imported: 0, skipped: 1 })
    assert.equal(saved.albums.length, 1)
    await rm(original, { recursive: true, force: true })
    assert.equal(await prepareManagedLibrary(root, original), false)
    assert.equal((await service.rescan()).albums[0].tracks[0].missing, false)
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('failed legacy migration retains source data and does not publish a partial managed library', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-migration-fail-'))
  const original = path.join(workspace, 'original')
  const root = path.join(workspace, 'profile', 'Library')
  try {
    await mkdir(original)
    const db = new Database(path.join(original, 'library.sqlite'))
    db.exec(
      "CREATE TABLE unrelated (value TEXT); INSERT INTO unrelated VALUES ('preserved')",
    )
    db.close()
    const before = await readFile(path.join(original, 'library.sqlite'))
    await assert.rejects(
      prepareManagedLibrary(root, original),
      /対応していません/,
    )
    assert.equal(await existsForTest(root), false)
    assert.deepEqual(
      await readFile(path.join(original, 'library.sqlite')),
      before,
    )
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('legacy settings pointing to an audio folder without a database are copied into managed storage', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-legacy-folder-'))
  const original = path.join(workspace, 'original CD')
  const root = path.join(workspace, 'profile', 'Library')
  const service = new LibraryService()
  try {
    await mkdir(original)
    await writeFile(path.join(original, '01.wav'), tone())
    assert.equal(await prepareManagedLibrary(root, original), true)
    assert.equal(
      await existsForTest(path.join(original, 'library.sqlite')),
      false,
    )
    assert.deepEqual(await readFile(path.join(original, '01.wav')), tone())
    let snapshot = await service.open(root)
    assert.equal(snapshot.albums.length, 1)
    assert.equal(snapshot.albums[0].title, 'original CD')
    snapshot = await service.importAudio([original])
    assert.deepEqual(snapshot.importSummary, { imported: 0, skipped: 1 })
    const emptyOriginal = path.join(workspace, 'empty')
    const emptyTarget = path.join(workspace, 'empty-profile', 'Library')
    await mkdir(emptyOriginal)
    assert.equal(await prepareManagedLibrary(emptyTarget, emptyOriginal), true)
    const empty = new LibraryService()
    try {
      assert.equal((await empty.open(emptyTarget)).albums.length, 0)
    } finally {
      empty.close()
    }
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('album edits persist through rescan, reimport and restart without changing audio or paths', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-album-edit-'))
  const source = path.join(workspace, 'Original CD')
  const root = path.join(workspace, 'Library')
  const service = new LibraryService()
  try {
    await mkdir(source)
    await writeFile(path.join(source, '01.wav'), tone())
    await prepareManagedLibrary(root, null)
    await service.open(root)
    const initial = await service.importAudio([source])
    const album = initial.albums[0]
    const changes = {
      title: "  レッスン用 <CD> '2026'  ",
      artist: '  Various Artists  ',
      memo: 'ワルツ\n初級クラス\n',
    }
    let saved = await service.updateAlbum(album.id, changes)
    const check = () => {
      const edited = saved.albums.find((a) => a.id === album.id)!
      assert.equal(edited.title, "レッスン用 <CD> '2026'")
      assert.equal(edited.artist, 'Various Artists')
      assert.equal(edited.memo, changes.memo)
      assert.equal(edited.folderPath, album.folderPath)
      assert.deepEqual(edited.tracks, album.tracks)
    }
    check()
    saved = await service.rescan()
    check()
    saved = await service.importAudio([source])
    check()
    assert.deepEqual(saved.importSummary, { imported: 0, skipped: 1 })
    service.close()
    saved = await service.open(root)
    check()
    await assert.rejects(
      service.updateAlbum(album.id, { title: '   ', artist: '', memo: '' }),
      /アルバム名/,
    )
    await assert.rejects(
      service.updateAlbum(999999, { title: 'missing', artist: '', memo: '' }),
      /見つかりません/,
    )
    assert.equal(
      albumDetailsSchema.safeParse({ ...changes, folderPath: '../escape' })
        .success,
      false,
    )
    assert.equal(
      albumDetailsSchema.safeParse({ ...changes, title: 'x'.repeat(201) })
        .success,
      false,
    )
    assert.equal(
      albumDetailsSchema.safeParse({ ...changes, memo: 'x'.repeat(5001) })
        .success,
      false,
    )
    saved = service.snapshot()
    check()
    assert.deepEqual(await readFile(path.join(source, '01.wav')), tone())
    assert.deepEqual(
      await readFile(path.join(root, album.tracks[0].filePath)),
      tone(),
    )
    const cleared = await service.updateAlbum(album.id, {
      title: '新しいCD名',
      artist: '',
      memo: '',
    })
    assert.equal(cleared.albums[0].artist, '')
    assert.equal(cleared.albums[0].memo, '')
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('track edits, deletion and restoration retain metadata and copies across reload, reimport, migration and restart', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-track-lifecycle-'))
  const source = path.join(workspace, 'CD')
  const root = path.join(workspace, 'Library')
  const service = new LibraryService()
  try {
    await mkdir(source)
    const first = tone()
    first[44] = 1
    const second = tone()
    second[44] = 2
    await writeFile(path.join(source, '01.wav'), first)
    await writeFile(path.join(source, '02.wav'), second)
    await prepareManagedLibrary(root, null)
    await service.open(root)
    let saved = await service.importAudio([source])
    service.close()
    const legacy = new Database(path.join(root, 'library.sqlite'))
    legacy.exec('ALTER TABLE tracks DROP COLUMN bpm; PRAGMA user_version = 9;')
    legacy.close()
    saved = await service.open(root)
    const album = saved.albums[0]
    const original = album.tracks[1]
    assert.equal(original.bpm, null)
    const details = {
      title: "Edited song 'ワルツ'",
      artist: 'Dance Band',
      trackNumber: 0,
      memo: '初級\nゆっくり',
    }
    saved = await service.updateTrack(original.id, { ...details, bpm: 92.5 })
    assert.equal(saved.albums[0].tracks[0].id, original.id)
    assert.equal(saved.albums[0].tracks[0].memo, details.memo)
    assert.equal(saved.albums[0].tracks[0].bpm, 92.5)
    saved = await service.updateTrack(original.id, details)
    assert.equal(saved.albums[0].tracks[0].bpm, 92.5)
    for (const bpm of [0, -1, Infinity, NaN])
      assert.equal(
        trackDetailsSchema.safeParse({ ...details, bpm }).success,
        false,
      )
    await assert.rejects(
      service.updateTrack(original.id, { ...details, title: ' ' }),
      /曲名/,
    )
    for (const trackNumber of [-1, 1.5, 10000, NaN])
      assert.equal(
        trackDetailsSchema.safeParse({ ...details, trackNumber }).success,
        false,
      )
    assert.equal(
      trackDetailsSchema.safeParse({ ...details, filePath: '../escape' })
        .success,
      false,
    )
    saved = await service.deleteTrack(original.id)
    assert.equal(saved.albums[0].tracks.length, 1)
    assert.equal(saved.albums[0].deletedTracks[0].id, original.id)
    assert.deepEqual(await readFile(path.join(root, original.filePath)), second)
    assert.deepEqual(await readFile(path.join(source, '02.wav')), second)
    assert.equal(
      (
        await mediaResponse(
          new Request(`dance-media://${saved.token}/track/${original.id}`),
          service,
        )
      ).status,
      404,
    )
    await assert.rejects(
      service.updateTrack(original.id, details),
      /見つかりません/,
    )
    await assert.rejects(service.deleteTrack(original.id), /見つかりません/)
    saved = await service.rescan()
    assert.equal(saved.albums[0].tracks.length, 1)
    saved = await service.importAudio([source])
    assert.deepEqual(saved.importSummary, { imported: 0, skipped: 2 })
    assert.equal(saved.albums[0].deletedTracks[0].title, details.title)
    const clone = path.join(workspace, 'copy', 'Library')
    await prepareManagedLibrary(clone, root)
    const copied = new LibraryService()
    try {
      const state = await copied.open(clone)
      assert.equal(state.albums[0].deletedTracks[0].memo, details.memo)
      assert.equal(state.albums[0].tracks.length, 1)
    } finally {
      copied.close()
    }
    service.close()
    saved = await service.open(root)
    assert.equal(saved.albums[0].deletedTracks[0].id, original.id)
    saved = await service.restoreTrack(original.id)
    const restored = saved.albums[0].tracks[0]
    assert.equal(restored.id, original.id)
    assert.equal(restored.title, details.title)
    assert.equal(restored.memo, details.memo)
    assert.equal(restored.trackNumber, 0)
    assert.equal(restored.bpm, 92.5)
    assert.equal(restored.filePath, original.filePath)
    assert.equal(restored.deletedAt, null)
    await assert.rejects(service.restoreTrack(original.id), /見つかりません/)
    await service.deleteTrack(original.id)
    await rm(path.join(root, original.filePath))
    saved = await service.restoreTrack(original.id)
    assert.equal(saved.albums[0].tracks[0].missing, true)
    saved = await service.importAudio([source])
    assert.equal(saved.albums[0].tracks[0].missing, false)
    assert.equal(saved.albums[0].tracks[0].title, details.title)
    saved = await service.updateTrack(original.id, { ...details, bpm: null })
    assert.equal(saved.albums[0].tracks[0].bpm, null)
    for (const track of saved.albums[0].tracks)
      await service.deleteTrack(track.id)
    saved = await service.rescan()
    assert.equal(saved.albums.length, 1)
    assert.equal(saved.albums[0].tracks.length, 0)
    assert.equal(saved.albums[0].deletedTracks.length, 2)
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('permanent deletion removes only the managed copy, playlist entries and import records', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-track-purge-'))
  const source = path.join(workspace, 'CD')
  const root = path.join(workspace, 'Library')
  const service = new LibraryService()
  try {
    await mkdir(source)
    const first = tone()
    const second = tone()
    second[44] = 2
    await writeFile(path.join(source, '01.wav'), first)
    const original = path.join(source, '02.wav')
    await writeFile(original, second)
    await prepareManagedLibrary(root, null)
    await service.open(root)
    const imported = await service.importAudio([source])
    const [keep, target] = imported.albums[0].tracks
    const copy = path.join(root, target.filePath)
    const entries = [target, keep, target].map((track) => ({
      id: randomUUID(),
      trackId: track.id,
    }))
    await service.savePlaylist(null, { name: 'レッスン', entries })
    await assert.rejects(
      service.purgeTrack(target.id, imported.token),
      /見つかりません/,
    )
    await service.deleteTrack(target.id)
    await assert.rejects(
      service.purgeTrack(target.id, randomUUID()),
      /切り替わりました/,
    )

    const savedCopy = `${copy}.tmp`
    await rename(copy, savedCopy)
    await symlink(original, copy)
    await assert.rejects(
      service.purgeTrack(target.id, imported.token),
      /シンボリックリンク/,
    )
    assert.equal(service.snapshot().albums[0].deletedTracks[0].id, target.id)
    await rm(copy)
    await rename(savedCopy, copy)

    const removed = await service.purgeTrack(target.id, imported.token)
    assert.deepEqual(removed.albums[0].deletedTracks, [])
    assert.deepEqual(
      removed.albums[0].tracks.map((track) => track.id),
      [keep.id],
    )
    assert.deepEqual(removed.playlists[0].entries, [entries[1]])
    await assert.rejects(lstat(copy), { code: 'ENOENT' })
    assert.deepEqual(await readFile(original), second)
    assert.deepEqual(await readFile(path.join(root, keep.filePath)), first)
    await assert.rejects(service.restoreTrack(target.id), /見つかりません/)

    service.close()
    const reopened = await service.open(root)
    assert.deepEqual(
      reopened.albums[0].tracks.map((track) => track.id),
      [keep.id],
    )
    const reimported = await service.importAudio([source])
    assert.deepEqual(reimported.importSummary, { imported: 1, skipped: 1 })
    const again = reimported.albums[0].tracks.find(
      (track) => track.filePath === target.filePath,
    )!
    assert.equal(again.id, target.id)
    await service.deleteTrack(again.id)
    await rm(copy)
    assert.deepEqual(
      (await service.purgeTrack(again.id, reopened.token)).albums[0]
        .deletedTracks,
      [],
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('bulk purge validates the album and deleted status, and reports remaining tracks after a filesystem failure', async () => {
  const workspace = await mkdtemp(
    path.join(tmpdir(), 'dance-bulk-track-purge-'),
  )
  const root = path.join(workspace, 'Library')
  const source = path.join(workspace, 'Source')
  const service = new LibraryService()
  try {
    const albumTitles = ['First album', 'Second album']
    for (const [albumIndex, title] of albumTitles.entries()) {
      const folder = path.join(source, title)
      await mkdir(folder, { recursive: true })
      for (let index = 1; index <= 3; index++) {
        const audio = tone()
        audio[44] = albumIndex * 3 + index
        await writeFile(path.join(folder, `${index}.wav`), audio)
      }
    }
    await prepareManagedLibrary(root, null)
    await service.open(root)
    const {
      albums: [album, other],
      token,
    } = await service.importAudio([source])
    const [first, second, active] = album.tracks
    const foreign = other.tracks[0]
    for (const track of [first, second, foreign])
      await service.deleteTrack(track.id)
    for (const invalid of [active, foreign])
      await assert.rejects(
        service.purgeDeletedTracks(album.id, [first.id, invalid.id], token),
        /一覧が変わりました/,
      )
    assert.deepEqual(
      service.snapshot().albums[0].deletedTracks.map(({ id }) => id),
      [first.id, second.id],
    )

    const secondCopy = path.join(root, second.filePath)
    const secondSource = path.join(source, albumTitles[0], '2.wav')
    await rename(secondCopy, `${secondCopy}.tmp`)
    await symlink(secondSource, secondCopy)
    const partial = await service.purgeDeletedTracks(
      album.id,
      [first.id, second.id],
      token,
    )
    assert.match(partial.failure ?? '', /2曲中1曲/)
    assert.deepEqual(
      partial.library.albums[0].deletedTracks.map(({ id }) => id),
      [second.id],
    )
    assert.deepEqual(
      partial.library.albums[0].tracks.map(({ id }) => id),
      [active.id],
    )
    assert.deepEqual(
      partial.library.albums[1].deletedTracks.map(({ id }) => id),
      [foreign.id],
    )
    await assert.rejects(lstat(path.join(root, first.filePath)), {
      code: 'ENOENT',
    })

    await rm(secondCopy)
    await rename(`${secondCopy}.tmp`, secondCopy)
    const final = await service.purgeDeletedTracks(album.id, [second.id], token)
    assert.equal(final.failure, null)
    assert.deepEqual(final.library.albums[0].deletedTracks, [])
    await assert.rejects(lstat(secondCopy), { code: 'ENOENT' })
    assert.equal((await lstat(secondSource)).isFile(), true)
    assert.equal((await lstat(path.join(root, active.filePath))).isFile(), true)
    assert.equal(
      (await lstat(path.join(root, foreign.filePath))).isFile(),
      true,
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('reopening recovers an interrupted purge on either side of the database commit', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-track-purge-recovery-'))
  const service = new LibraryService()
  try {
    const filePath = '01.wav'
    const original = path.join(root, filePath)
    const directory = path.join(root, '.dance-imports')
    await mkdir(directory)
    await writeFile(original, tone())
    const opened = await service.open(root)
    const track = opened.albums[0].tracks[0]
    await service.deleteTrack(track.id)
    for (const committed of [false, true]) {
      service.close()
      const pending = { id: randomUUID(), filePath, committed: false }
      const staged = path.join(directory, `purge-${pending.id}`)
      const database = openDatabase(path.join(root, 'library.sqlite'))
      try {
        const repository = new LibraryRepository(database)
        repository.setPendingPurge(pending)
        await rename(original, staged)
        if (committed) repository.purgeDeletedTrack(track.id, filePath, pending)
      } finally {
        database.close()
      }
      const recovered = await service.open(root)
      assert.deepEqual(await readdir(directory), [])
      assert.deepEqual(recovered.warnings, [])
      if (committed) {
        assert.deepEqual(recovered.albums[0].deletedTracks, [])
        await assert.rejects(lstat(original), { code: 'ENOENT' })
      } else {
        assert.deepEqual(
          recovered.albums[0].deletedTracks.map((item) => item.id),
          [track.id],
        )
        assert.deepEqual(await readFile(original), tone())
      }
    }
  } finally {
    service.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('deleting an album removes its managed files and list entries and reuses IDs only for its verified reimport', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-delete-album-'))
  const root = path.join(workspace, 'Library')
  const service = new LibraryService()
  try {
    const keepFolder = path.join(workspace, 'Keep')
    const targetFolder = path.join(workspace, 'Target')
    await mkdir(keepFolder)
    await mkdir(targetFolder)
    const sourceOne = path.join(targetFolder, '01.wav')
    const sourceTwo = path.join(targetFolder, '02.wav')
    await writeFile(path.join(keepFolder, '01.wav'), tone())
    await writeFile(sourceOne, tone())
    const second = tone()
    second[44] = 1
    await writeFile(sourceTwo, second)
    await prepareManagedLibrary(root, null)
    await service.open(root)
    const keep = (await service.importAudio([keepFolder])).albums[0]
    const imported = await service.importAudio([targetFolder])
    const { token } = imported
    const album = imported.albums.find(({ title }) => title === 'Target')!
    const [first, last] = album.tracks
    const ids = [first.id, last.id]
    const cover = await sharp({
      create: { width: 1, height: 1, channels: 3, background: '#fff' },
    })
      .png()
      .toBuffer()
    const covered = await service.importCover(album.id, cover, token)
    const coverPath = covered.albums.find(
      ({ id }) => id === album.id,
    )!.coverPath!
    const entries = [keep.tracks[0], first, last].map((track) => ({
      id: randomUUID(),
      trackId: track.id,
    }))
    await service.savePlaylist(null, { name: 'Lesson', entries })
    await service.saveQueue(entries)
    await service.saveGroup(null, {
      name: 'Practice',
      albumIds: [keep.id, album.id],
    })
    await service.deleteTrack(last.id)

    await assert.rejects(
      service.deleteAlbum(album.id, ids, randomUUID()),
      /切り替わりました/,
    )
    await assert.rejects(
      service.deleteAlbum(album.id, [first.id], token),
      /曲が変わりました/,
    )
    const keptNote = path.join(root, album.folderPath, 'notes.txt')
    await writeFile(keptNote, 'keep this')
    const lastCopy = path.join(root, last.filePath)
    await rename(lastCopy, `${lastCopy}.tmp`)
    await symlink(sourceTwo, lastCopy)
    await assert.rejects(
      service.deleteAlbum(album.id, ids, token),
      /シンボリックリンク/,
    )
    assert.equal((await lstat(path.join(root, first.filePath))).isFile(), true)
    assert.equal(service.snapshot().albums.length, 2)
    await rm(lastCopy)
    await rename(`${lastCopy}.tmp`, lastCopy)

    const removed = await service.deleteAlbum(album.id, ids, token)
    assert.deepEqual(
      removed.albums.map(({ id }) => id),
      [keep.id],
    )
    assert.deepEqual(removed.groups[0].albumIds, [keep.id])
    assert.deepEqual(removed.playlists[0].entries, [entries[0]])
    assert.deepEqual(removed.queue, [entries[0]])
    for (const file of [first.filePath, last.filePath, coverPath])
      await assert.rejects(lstat(path.join(root, file)), { code: 'ENOENT' })
    assert.deepEqual(await readFile(sourceOne), tone())
    assert.deepEqual(await readFile(sourceTwo), second)
    assert.equal(await readFile(keptNote, 'utf8'), 'keep this')
    assert.equal(
      (await lstat(path.join(root, keep.tracks[0].filePath))).isFile(),
      true,
    )

    service.close()
    assert.deepEqual(
      (await service.open(root)).albums.map(({ id }) => id),
      [keep.id],
    )
    const reimported = await service.importAudio([targetFolder])
    const again = reimported.albums.find(({ title }) => title === 'Target')!
    assert.equal(again.id, album.id)
    assert.deepEqual(
      again.tracks.map(({ id }) => id),
      ids,
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('reopening recovers a partially staged album and cleans up a committed album purge', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dance-album-purge-recovery-'))
  const service = new LibraryService()
  try {
    const files = ['01.wav', '02.wav']
    const staging = path.join(root, '.dance-imports')
    await mkdir(staging)
    for (const file of files) await writeFile(path.join(root, file), tone())
    const opened = await service.open(root)
    const [album] = opened.albums
    for (const committed of [false, true]) {
      service.close()
      const pending = { id: randomUUID(), filePaths: files, committed: false }
      const database = openDatabase(path.join(root, 'library.sqlite'))
      try {
        const repository = new LibraryRepository(database)
        repository.setPendingPurge(pending)
        for (const [index, file] of (committed
          ? files
          : files.slice(0, 1)
        ).entries())
          await rename(
            path.join(root, file),
            path.join(staging, `purge-${pending.id}-${index}`),
          )
        if (committed) repository.purgeAlbum(album.id, pending)
      } finally {
        database.close()
      }
      const recovered = await service.open(root)
      assert.deepEqual(recovered.warnings, [])
      assert.deepEqual(await readdir(staging), [])
      if (committed) {
        assert.deepEqual(recovered.albums, [])
        for (const file of files)
          await assert.rejects(lstat(path.join(root, file)), { code: 'ENOENT' })
      } else {
        assert.equal(recovered.albums[0].tracks.length, 2)
        for (const file of files)
          assert.deepEqual(await readFile(path.join(root, file)), tone())
      }
    }
  } finally {
    service.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('adding audio targets the selected album, appends order and deduplicates without resurrecting deleted tracks', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-targeted-add-'))
  const source = path.join(workspace, 'Original')
  const extras = path.join(workspace, 'Extras')
  const root = path.join(workspace, 'Library')
  const service = new LibraryService()
  try {
    await mkdir(source)
    await mkdir(extras)
    const original = tone()
    original[44] = 1
    const bonus = tone()
    bonus[44] = 2
    await writeFile(path.join(source, '01.wav'), original)
    await writeFile(path.join(extras, '01.wav'), bonus)
    await writeFile(path.join(extras, 'renamed.wav'), bonus)
    await prepareManagedLibrary(root, null)
    await service.open(root)
    let saved = await service.importAudio([source])
    const id = saved.albums[0].id
    await service.updateAlbum(id, {
      title: 'My Album',
      artist: 'My Artist',
      memo: 'keep',
    })
    saved = await service.importAudio(
      [
        path.join(extras, '01.wav'),
        path.join(extras, 'renamed.wav'),
        path.join(source, '01.wav'),
      ],
      id,
    )
    assert.deepEqual(saved.importSummary, { imported: 1, skipped: 2 })
    assert.equal(saved.albums.length, 1)
    assert.equal(saved.albums[0].title, 'My Album')
    assert.equal(saved.albums[0].artist, 'My Artist')
    assert.deepEqual(
      saved.albums[0].tracks.map((t) => t.trackNumber),
      [1, 2],
    )
    const added = saved.albums[0].tracks[1]
    assert.equal(added.title, '01')
    assert.notEqual(added.filePath, saved.albums[0].tracks[0].filePath)
    await service.deleteTrack(added.id)
    saved = await service.importAudio([path.join(extras, 'renamed.wav')], id)
    assert.deepEqual(saved.importSummary, { imported: 0, skipped: 1 })
    assert.equal(saved.albums[0].deletedTracks[0].id, added.id)
    assert.equal(saved.albums[0].tracks.length, 1)
    const changed = tone()
    changed[44] = 3
    await writeFile(path.join(extras, '01.wav'), changed)
    saved = await service.importAudio([path.join(extras, '01.wav')], id)
    assert.deepEqual(
      saved.albums[0].tracks.map((t) => t.trackNumber),
      [1, 3],
    )
    saved = await service.restoreTrack(added.id)
    assert.deepEqual(
      saved.albums[0].tracks.map((t) => t.trackNumber),
      [1, 2, 3],
    )
    assert.deepEqual(await readFile(path.join(root, added.filePath)), bonus)
    saved = await service.importAudio([path.join(extras, '01.wav')])
    assert.equal(saved.albums.length, 2)
    await assert.rejects(
      service.importAudio([path.join(extras, '01.wav')], 999999),
      /見つかりません/,
    )
    assert.deepEqual(await readFile(path.join(source, '01.wav')), original)
    assert.deepEqual(await readFile(path.join(extras, '01.wav')), changed)
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('album and track tags normalize, filter and persist through edits, rescan, deletion, import and migration', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-tags-'))
  const source = path.join(workspace, 'source')
  const root = path.join(workspace, 'Library')
  const migrated = path.join(workspace, 'Migrated')
  const service = new LibraryService()
  try {
    for (const folder of ['A', 'B']) {
      await mkdir(path.join(source, folder), { recursive: true })
      await writeFile(path.join(source, folder, '01.wav'), tone())
    }
    await writeFile(path.join(source, 'A', '02.wav'), tone())
    await prepareManagedLibrary(root, null)
    await service.open(root)
    const original = await service.importAudio([source])
    const [a, b] = original.albums
    await service.updateAlbum(a.id, {
      title: a.title,
      artist: '',
      memo: 'keep',
      tags: ['デモ', ' Lesson '],
    })
    const details = {
      title: 'Waltz',
      artist: '',
      trackNumber: 1,
      memo: 'keep track',
    }
    await service.updateTrack(a.tracks[0].id, {
      ...details,
      tags: ['ﾜﾙﾂ', 'ワルツ', 'ＬＥＳＳＯＮ'],
    })
    await service.updateTrack(b.tracks[0].id, { ...details, tags: ['ワルツ'] })
    let snapshot = service.snapshot()
    const album = snapshot.albums.find((item) => item.id === a.id)!
    const track = album.tracks[0]
    assert.deepEqual(album.tags, ['Lesson', 'デモ'])
    assert.deepEqual(track.tags, ['Lesson', 'ワルツ'])
    assert.ok(trackMatchesTags(album, track, ['デモ', 'ワルツ']))
    assert.equal(
      trackMatchesTags(album, album.tracks[1], ['デモ', 'ワルツ']),
      false,
    )
    assert.ok(albumMatchesTags(album, ['デモ', 'ワルツ']))
    assert.equal(
      albumMatchesTags(
        snapshot.albums.find((item) => item.id === b.id)!,
        ['デモ', 'ワルツ'],
      ),
      false,
    )
    assert.ok(trackMatchesTags(album, track, ['ＬＥＳＳＯＮ']))
    await service.updateAlbum(a.id, {
      title: a.title,
      artist: '',
      memo: 'new memo',
    })
    await service.updateTrack(track.id, { ...details, memo: 'new track memo' })
    assert.deepEqual(
      service.snapshot().albums.find((item) => item.id === a.id)!.tags,
      album.tags,
    )
    assert.deepEqual(
      tagsSchema.parse(['　ﾜﾙﾂ ', 'ワルツ', 'Demo', 'ｄｅｍｏ']),
      ['ワルツ', 'Demo'],
    )
    for (const invalid of [
      [''],
      ['x'.repeat(31)],
      [23],
      Array.from({ length: 21 }, (_, index) => `tag${index}`),
      ['a,b'],
      ['a\0b'],
    ]) {
      assert.equal(tagsSchema.safeParse(invalid).success, false)
    }
    const db = new Database(path.join(root, 'library.sqlite'))
    try {
      assert.equal(
        db
          .prepare(
            "SELECT count(*) AS count FROM tags WHERE name_key = 'lesson'",
          )
          .pluck()
          .get(),
        1,
      )
      db.exec(
        "CREATE TRIGGER fail_tag BEFORE INSERT ON tags WHEN NEW.name = '拒否' BEGIN SELECT RAISE(ABORT, 'tag failure'); END",
      )
      await assert.rejects(
        service.updateAlbum(a.id, {
          title: 'must roll back',
          artist: '',
          memo: '',
          tags: ['拒否'],
        }),
        /tag failure/,
      )
      const unchanged = service
        .snapshot()
        .albums.find((item) => item.id === a.id)!
      assert.equal(unchanged.title, a.title)
      assert.deepEqual(unchanged.tags, album.tags)
      db.exec('DROP TRIGGER fail_tag')
    } finally {
      db.close()
    }
    for (const saved of [
      await service.rescan(),
      await service.importAudio([source]),
    ]) {
      assert.deepEqual(
        saved.albums.find((item) => item.id === a.id)!.tracks[0].tags,
        track.tags,
      )
    }
    await service.deleteTrack(track.id)
    snapshot = await service.rescan()
    assert.deepEqual(
      snapshot.albums.find((item) => item.id === a.id)!.deletedTracks[0].tags,
      track.tags,
    )
    assert.equal(
      albumMatchesTags(
        snapshot.albums.find((item) => item.id === a.id)!,
        ['ワルツ'],
      ),
      false,
    )
    await service.restoreTrack(track.id)
    await rm(path.join(root, track.filePath))
    snapshot = await service.rescan()
    const missing = snapshot.albums.find((item) => item.id === a.id)!.tracks[0]
    assert.equal(missing.missing, true)
    assert.deepEqual(missing.tags, track.tags)
    await writeFile(path.join(root, track.filePath), tone())
    service.close()
    snapshot = await service.open(root)
    assert.deepEqual(
      snapshot.albums.find((item) => item.id === a.id)!.tags,
      album.tags,
    )
    service.close()
    await prepareManagedLibrary(migrated, root)
    snapshot = await service.open(migrated)
    assert.deepEqual(
      snapshot.albums.find((item) => item.id === a.id)!.tracks[0].tags,
      track.tags,
    )
    await service.updateAlbum(a.id, {
      title: a.title,
      artist: '',
      memo: '',
      tags: [],
    })
    snapshot = await service.updateTrack(track.id, { ...details, tags: [] })
    assert.deepEqual(snapshot.albums.find((item) => item.id === a.id)!.tags, [])
    assert.deepEqual(
      snapshot.albums.find((item) => item.id === a.id)!.tracks[0].tags,
      [],
    )
    assert.deepEqual(
      snapshot.albums.find((item) => item.id === b.id)!.tracks[0].tags,
      ['ワルツ'],
    )
    assert.deepEqual(await readFile(path.join(source, 'A', '01.wav')), tone())
    assert.deepEqual(
      await readFile(path.join(migrated, track.filePath)),
      tone(),
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('cover positioning handles zoom, letterboxing and drag limits', () => {
  assert.deepEqual(
    moveCover(DEFAULT_COVER_ADJUSTMENT, 20, 20, 100, 100, 100, 100),
    DEFAULT_COVER_ADJUSTMENT,
  )
  assert.deepEqual(
    moveCover(
      { x: 50, y: 50, zoom: 2, rotation: 0 },
      25,
      -25,
      100,
      100,
      100,
      100,
    ),
    { x: 25, y: 75, zoom: 2, rotation: 0 },
  )
  assert.deepEqual(
    moveCover(
      { x: 50, y: 50, zoom: 2, rotation: 0 },
      999,
      -999,
      100,
      100,
      100,
      100,
    ),
    { x: 0, y: 100, zoom: 2, rotation: 0 },
  )
  assert.deepEqual(
    moveCover(DEFAULT_COVER_ADJUSTMENT, 20, 10, 100, 100, 200, 100),
    { x: 50, y: 70, zoom: 1, rotation: 0 },
  )
  assert.deepEqual(
    moveCover(DEFAULT_COVER_ADJUSTMENT, 10, 20, 100, 100, 100, 200),
    { x: 70, y: 50, zoom: 1, rotation: 0 },
  )
  assert.deepEqual(
    moveCover(DEFAULT_COVER_ADJUSTMENT, 20, 20, 0, 0, 0, 0),
    DEFAULT_COVER_ADJUSTMENT,
  )
  assert.deepEqual(
    moveCover(
      { x: 50, y: 50, zoom: 2, rotation: 90 },
      25,
      25,
      100,
      100,
      200,
      100,
    ),
    { x: 50, y: 25, zoom: 2, rotation: 90 },
  )
  const diagonal = moveCover(
    { x: 50, y: 50, zoom: 2, rotation: 45 },
    20,
    10,
    100,
    100,
    100,
    100,
  )
  const overflow = 200 * Math.SQRT2 - 100
  assert.ok(Math.abs(diagonal.x - (50 - (20 / overflow) * 100)) < 1e-8)
  assert.ok(Math.abs(diagonal.y - (50 - (10 / overflow) * 100)) < 1e-8)
  assert.deepEqual(
    coverAdjustmentSchema.parse({ x: 50, y: 50, zoom: 1 }),
    DEFAULT_COVER_ADJUSTMENT,
  )
  for (const adjustment of [
    { x: 50, y: 50, zoom: 1, rotation: 181 },
    { x: 50, y: 50, zoom: 1, rotation: -181 },
    { x: 50, y: 50, zoom: 1, rotation: NaN },
    { x: 50, y: 50, zoom: 1, rotation: Infinity },
    { x: -1, y: 50, zoom: 1, rotation: 0 },
    { x: 101, y: 50, zoom: 1, rotation: 0 },
    { x: 50, y: NaN, zoom: 1, rotation: 0 },
    { x: 50, y: 50, zoom: 0.9, rotation: 0 },
    { x: 50, y: 50, zoom: 3.1, rotation: 0 },
    { x: 50, y: 50, zoom: Infinity, rotation: 0 },
    { x: 50, y: 50, zoom: 1, rotation: 0, path: '../outside' },
  ])
    assert.equal(coverAdjustmentSchema.safeParse(adjustment).success, false)
})

test('cover adjustments migrate from v4 and persist without changing images, reset on replacement and reject stale saves', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-cover-adjust-'))
  const source = path.join(workspace, 'source')
  const root = path.join(workspace, 'Library')
  const migrated = path.join(workspace, 'Migrated')
  await mkdir(source)
  await writeFile(path.join(source, '01.wav'), tone())
  const image = await sharp({
    create: { width: 200, height: 100, channels: 4, background: '#6d5bd0' },
  })
    .png()
    .toBuffer()
  await writeFile(path.join(source, 'cover.png'), image)
  const service = new LibraryService()
  try {
    await prepareManagedLibrary(root, null)
    await service.open(root)
    let saved = await service.importAudio([source])
    const album = saved.albums[0]
    const details = {
      title: album.title,
      artist: '',
      memo: 'keep',
      tags: ['デモ'],
    }
    await service.updateAlbum(album.id, details)
    service.close()
    const old = new Database(path.join(root, 'library.sqlite'))
    old.exec(
      'ALTER TABLE albums DROP COLUMN cover_x; ALTER TABLE albums DROP COLUMN cover_y; ALTER TABLE albums DROP COLUMN cover_zoom; PRAGMA user_version = 4;',
    )
    old.close()
    saved = await service.open(root)
    assert.deepEqual(saved.albums[0].coverAdjustment, DEFAULT_COVER_ADJUSTMENT)
    assert.deepEqual(saved.albums[0].tags, ['デモ'])
    const adjustment = { x: 12.5, y: 78.2, zoom: 1.65, rotation: 12.3 }
    saved = await service.adjustCover(album.id, adjustment, album.coverPath!)
    assert.deepEqual(saved.albums[0].coverAdjustment, adjustment)
    await assert.rejects(
      service.adjustCover(
        album.id,
        { ...adjustment, zoom: 5, rotation: 0 },
        album.coverPath!,
      ),
    )
    await assert.rejects(
      service.adjustCover(album.id, adjustment, 'stale.png'),
      /画像が変更/,
    )
    for (const snapshot of [
      await service.rescan(),
      await service.importAudio([source]),
      await service.updateAlbum(album.id, details),
    ]) {
      assert.deepEqual(snapshot.albums[0].coverAdjustment, adjustment)
    }
    assert.deepEqual(await readFile(path.join(root, album.coverPath!)), image)
    assert.deepEqual(await readFile(path.join(source, 'cover.png')), image)
    service.close()
    saved = await service.open(root)
    assert.deepEqual(saved.albums[0].coverAdjustment, adjustment)
    service.close()
    await prepareManagedLibrary(migrated, root)
    saved = await service.open(migrated)
    assert.deepEqual(saved.albums[0].coverAdjustment, adjustment)
    saved = await service.importCover(album.id, image, saved.token)
    assert.deepEqual(saved.albums[0].coverAdjustment, DEFAULT_COVER_ADJUSTMENT)
    assert.notEqual(saved.albums[0].coverPath, album.coverPath)
    await assert.rejects(
      service.adjustCover(album.id, adjustment, album.coverPath!),
      /画像が変更/,
    )
    assert.deepEqual(
      service.snapshot().albums[0].coverAdjustment,
      DEFAULT_COVER_ADJUSTMENT,
    )
    const newPath = saved.albums[0].coverPath!
    await rm(path.join(migrated, newPath))
    await assert.rejects(service.adjustCover(album.id, adjustment, newPath), {
      code: 'ENOENT',
    })
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('v7 cover rotation migration retains existing crop, tags, queue and playlists with zero tilt', async () => {
  const root = await mkdtemp(
    path.join(tmpdir(), 'dance-cover-rotation-migrate-'),
  )
  const service = new LibraryService()
  try {
    await writeFile(path.join(root, '01.wav'), tone())
    const image = await sharp({
      create: { width: 160, height: 100, channels: 4, background: '#6d5bd0' },
    })
      .png()
      .toBuffer()
    await writeFile(path.join(root, 'cover.png'), image)
    let snapshot = await service.open(root)
    const album = snapshot.albums[0]
    const crop = { x: 23, y: 67, zoom: 1.71, rotation: 0 }
    await service.adjustCover(album.id, crop, album.coverPath!)
    await service.updateAlbum(album.id, {
      title: 'Keep album',
      artist: 'Artist',
      memo: 'keep',
      tags: ['デモ'],
    })
    const entries = [{ id: randomUUID(), trackId: album.tracks[0].id }]
    await service.saveQueue(entries)
    snapshot = await service.savePlaylist(null, {
      name: 'Keep playlist',
      entries,
    })
    const playlists = snapshot.playlists
    service.close()
    const old = new Database(path.join(root, 'library.sqlite'))
    old.exec(
      'ALTER TABLE albums DROP COLUMN cover_rotation; PRAGMA user_version = 7;',
    )
    old.close()
    snapshot = await service.open(root)
    assert.deepEqual(snapshot.albums[0].coverAdjustment, crop)
    assert.equal(snapshot.albums[0].title, 'Keep album')
    assert.deepEqual(snapshot.albums[0].tags, ['デモ'])
    assert.deepEqual(snapshot.queue, entries)
    assert.deepEqual(snapshot.playlists, playlists)
    await service.adjustCover(
      album.id,
      { ...crop, rotation: -179.9 },
      album.coverPath!,
    )
    service.close()
    snapshot = await service.open(root)
    assert.equal(snapshot.albums[0].coverAdjustment.rotation, -179.9)
    assert.deepEqual(await readFile(path.join(root, 'cover.png')), image)
    const db = new Database(path.join(root, 'library.sqlite'))
    try {
      assert.equal(
        db.pragma('user_version', { simple: true }),
        DATABASE_VERSION,
      )
      assert.deepEqual(db.pragma('foreign_key_check'), [])
    } finally {
      db.close()
    }
  } finally {
    service.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('schema v3 upgrades to tags while preserving existing metadata and deleted tracks', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-schema-v4-'))
  const service = new LibraryService()
  try {
    await writeFile(path.join(workspace, '01.wav'), tone())
    const initial = await service.open(workspace)
    const album = initial.albums[0]
    const track = album.tracks[0]
    await service.updateAlbum(album.id, {
      title: 'Existing',
      artist: 'Band',
      memo: 'keep',
    })
    await service.deleteTrack(track.id)
    service.close()
    const old = new Database(path.join(workspace, 'library.sqlite'))
    old.exec(
      'DROP TABLE track_tags; DROP TABLE album_tags; DROP TABLE tags; PRAGMA user_version = 3;',
    )
    old.close()
    const upgraded = await service.open(workspace)
    assert.equal(upgraded.albums[0].title, 'Existing')
    assert.equal(upgraded.albums[0].memo, 'keep')
    assert.deepEqual(upgraded.albums[0].tags, [])
    assert.equal(upgraded.albums[0].deletedTracks[0].id, track.id)
    assert.deepEqual(upgraded.albums[0].deletedTracks[0].tags, [])
    const restored = await service.restoreTrack(track.id)
    assert.equal(restored.albums[0].tracks[0].filePath, track.filePath)
    const db = new Database(path.join(workspace, 'library.sqlite'))
    assert.equal(db.pragma('user_version', { simple: true }), DATABASE_VERSION)
    assert.deepEqual(db.pragma('foreign_key_check'), [])
    db.close()
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})

test('schema v2 upgrades to recoverable track deletion while preserving existing records', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dance-schema-v3-'))
  const service = new LibraryService()
  try {
    await writeFile(path.join(workspace, '01.wav'), tone())
    const initial = await service.open(workspace)
    const track = initial.albums[0].tracks[0]
    service.close()
    const old = new Database(path.join(workspace, 'library.sqlite'))
    old.exec(
      'DROP TABLE track_tags; DROP TABLE album_tags; DROP TABLE tags; DROP INDEX tracks_deleted; DROP INDEX imported_files_hash; ALTER TABLE tracks DROP COLUMN deleted_at; PRAGMA user_version = 2;',
    )
    old.close()
    const upgraded = await service.open(workspace)
    assert.equal(upgraded.albums[0].tracks[0].id, track.id)
    assert.equal(upgraded.albums[0].tracks[0].deletedAt, null)
    assert.equal(upgraded.albums[0].deletedTracks.length, 0)
    assert.equal(
      (await service.deleteTrack(track.id)).albums[0].deletedTracks.length,
      1,
    )
    assert.equal(
      (await service.restoreTrack(track.id)).albums[0].tracks.length,
      1,
    )
  } finally {
    service.close()
    await rm(workspace, { recursive: true, force: true })
  }
})
