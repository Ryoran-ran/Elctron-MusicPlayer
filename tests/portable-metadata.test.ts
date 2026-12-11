import { test } from 'node:test'
import assert from 'node:assert/strict'
import { savedMetadata } from '../portable/src/storage/saved-metadata'
import type { SavedTrack } from '../portable/src/storage/library'
import type { RemoteLibrary } from '../shared/remote'
import { DEFAULT_COVER_ADJUSTMENT } from '../shared/cover'

function fixture() {
  const saved: SavedTrack = {
    key: 'stable-key',
    hash: 'a'.repeat(64),
    title: 'Old track',
    album: 'Old album',
    bytes: 100,
    mime: 'audio/wav',
    savedAt: '2026-12-01',
    cover: new Blob(['cover']),
    coverSource: '/api/cover/1?v=original',
    albumTrackCount: 10,
    metadata: {
      hostId: '00000000-0000-4000-8000-000000000000',
      hash: 'a'.repeat(64),
      bytes: 100,
      mime: 'audio/wav',
      album: {
        id: 1,
        title: 'Old album',
        artist: 'Old artist',
        memo: 'Old album memo',
        tags: ['old'],
        coverAdjustment: DEFAULT_COVER_ADJUSTMENT,
      },
      track: {
        id: 2,
        title: 'Old track',
        artist: 'Old singer',
        memo: 'Old track memo',
        tags: ['old'],
        duration: 30,
        bpm: 90,
        trackNumber: 2,
      },
    },
  }
  const album: RemoteLibrary['albums'][number] = {
    id: 1,
    title: 'New album',
    artist: 'New artist',
    memo: 'New album memo',
    tags: ['party'],
    coverUrl: null,
    coverAdjustment: { ...DEFAULT_COVER_ADJUSTMENT, zoom: 2 },
    tracks: [
      {
        id: 2,
        title: 'New track',
        artist: 'New singer',
        memo: 'New track memo',
        tags: ['waltz'],
        duration: 35,
        bpm: 94.5,
        trackNumber: 5,
        missing: false,
      },
    ],
  }
  return { saved, album }
}
test('saved descriptive metadata follows PC edits while retaining exact media, cover, key and save date', () => {
  const { saved, album } = fixture()
  const updated = savedMetadata(saved, album)
  assert.equal(updated.title, 'New track')
  assert.equal(updated.album, 'New album')
  assert.equal(updated.albumTrackCount, 1)
  assert.deepEqual(updated.metadata!.track, {
    id: 2,
    title: 'New track',
    artist: 'New singer',
    memo: 'New track memo',
    tags: ['waltz'],
    duration: 35,
    bpm: 94.5,
    trackNumber: 5,
  })
  for (const key of [
    'key',
    'hash',
    'bytes',
    'mime',
    'savedAt',
    'cover',
    'coverSource',
  ] as const)
    assert.equal(updated[key], saved[key])
  assert.equal(updated.metadata!.hash, saved.metadata!.hash)
  assert.equal(saved.title, 'Old track')
})

test('unchanged metadata returns the existing record to avoid repeated writes', () => {
  const { saved, album } = fixture()
  const updated = savedMetadata(saved, album)
  assert.equal(savedMetadata(updated, album), updated)
})

test('older PC snapshots update names and tags but retain optional track metadata', () => {
  const { saved, album } = fixture()
  delete album.memo
  delete album.tracks[0].memo
  delete album.tracks[0].trackNumber
  delete album.tracks[0].bpm
  const updated = savedMetadata(saved, album)
  assert.equal(updated.metadata!.track.trackNumber, 2)
  assert.equal(updated.metadata!.track.memo, 'Old track memo')
  assert.equal(updated.metadata!.track.bpm, 90)
  assert.equal(updated.metadata!.album.memo, 'Old album memo')
  assert.equal(updated.title, 'New track')
})

test('clearing PC descriptive fields clears their saved copies without altering the cover', () => {
  const { saved, album } = fixture()
  album.artist = album.memo = ''
  album.tags = []
  album.tracks[0].artist = album.tracks[0].memo = ''
  album.tracks[0].tags = []
  album.tracks[0].duration = null
  album.tracks[0].bpm = null
  album.tracks[0].trackNumber = 0
  const updated = savedMetadata(saved, album)
  assert.equal(updated.metadata!.album.artist, '')
  assert.equal(updated.metadata!.album.memo, '')
  assert.deepEqual(updated.metadata!.track.tags, [])
  assert.equal(updated.metadata!.track.memo, '')
  assert.equal(updated.metadata!.track.duration, null)
  assert.equal(updated.metadata!.track.bpm, null)
  assert.equal(updated.metadata!.track.trackNumber, 0)
  assert.equal(updated.cover, saved.cover)
  assert.equal(
    updated.metadata!.album.coverAdjustment,
    saved.metadata!.album.coverAdjustment,
  )
})

test('a PC-deleted track keeps its audio and last known track information while its album may be renamed', () => {
  const { saved, album } = fixture()
  album.tracks = []
  const updated = savedMetadata(saved, album)
  assert.equal(updated.title, saved.title)
  assert.equal(updated.album, 'New album')
  assert.equal(updated.metadata!.track, saved.metadata!.track)
  assert.equal(updated.key, saved.key)
})

test('device-imported songs and unmatched albums are left unchanged', () => {
  const { saved, album } = fixture()
  const imported = { ...saved, metadata: undefined }
  assert.equal(savedMetadata(imported, album), imported)
  assert.equal(savedMetadata(saved, { ...album, id: 3 }), saved)
})
