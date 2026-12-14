import type Database from 'better-sqlite3'
import { z } from 'zod'
import type {
  Album,
  AlbumDetails,
  Track,
  TrackDetails,
  PortableTrackLink,
} from '../../../shared/types'
import type { ScannedAlbum } from '../services/scanner'
import { tagKey } from '../../../shared/tags'
import type { CoverAdjustment } from '../../../shared/cover'
import type { QueueEntry } from '../../../shared/queue'
import { MAX_QUEUE_LENGTH } from '../../../shared/queue'
import type {
  Playlist,
  PlaylistDetails,
  PlaylistQueueMode,
} from '../../../shared/playlists'
import { normalizePlaylistName } from '../../../shared/playlists'
import { createHash, randomUUID } from 'node:crypto'
import type { AlbumGroup, AlbumGroupDetails } from '../../../shared/groups'
import { normalizeGroupName } from '../../../shared/groups'

export interface ImportSource {
  key: string
  folderPath: string
}
export interface ImportedFile {
  sourceKey: string
  sourceName: string
  hash: string
  filePath: string
}

export interface ImportTarget {
  id: number
  title: string
  folderPath: string
}

const pendingTrackPurgeKey = 'pending-track-purge'
const lastPurgedTrackIdKey = 'last-purged-track-id'
const lastPurgedAlbumIdKey = 'last-purged-album-id'
const portableDeletedTrackKey = (id: number) => `portable-deleted-track:${id}`
const portableDeletedAlbumKey = (id: number) => `portable-deleted-album:${id}`
const portableLinkKey = (id: number) => `portable-track-link:${id}`
const portableLinkSchema = z.object({
  fromAlbumId: z.number().int().positive(),
  fromTrackId: z.number().int().positive(),
  albumId: z.number().int().positive(),
  trackId: z.number().int().positive(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
})
const importIdentity = (key: string, name: string) =>
  createHash('sha256').update(`${key}\0${name}`).digest('hex')
export const portableTitleKey = (title: string) =>
  createHash('sha256')
    .update(title.normalize('NFKC').trim().toLowerCase())
    .digest('hex')
const portableRecoveryKey = 'pending-portable-recovery'
const deletedTrackSchema = z.object({
  albumId: z.number().int().positive(),
  hash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  revision: z.uuid(),
  sources: z.array(z.string()).optional(),
  titleKey: z.string().optional(),
  lastTrackId: z.number().int().nonnegative().optional(),
  lastAlbumId: z.number().int().nonnegative().optional(),
})
const pendingPortableRecoverySchema = z.object({
  id: z.uuid(),
  committed: z.boolean(),
  files: z.array(
    z.object({
      name: z
        .string()
        .regex(/^(track-[a-f0-9]{64}\.(mp3|m4a|wav)|cover\.(jpg|png|webp))$/),
      filePath: z.string().min(1),
    }),
  ),
})
export type PendingPortableRecovery = z.infer<
  typeof pendingPortableRecoverySchema
>
const pendingTrackPurgeSchema = z.object({
  id: z.uuid(),
  filePath: z.string().min(1),
  committed: z.boolean(),
})
export type PendingTrackPurge = z.infer<typeof pendingTrackPurgeSchema>
const pendingAlbumPurgeSchema = z.object({
  id: z.uuid(),
  filePaths: z.array(z.string().min(1)).nonempty(),
  committed: z.boolean(),
})
export type PendingAlbumPurge = z.infer<typeof pendingAlbumPurgeSchema>
const pendingPurgeSchema = z.union([
  pendingTrackPurgeSchema,
  pendingAlbumPurgeSchema,
])
export type PendingPurge = z.infer<typeof pendingPurgeSchema>

interface AlbumRow {
  id: number
  title: string
  artist: string
  folder_path: string
  cover_path: string | null
  cover_x: number
  cover_y: number
  cover_zoom: number
  cover_rotation: number
  memo: string
}
interface TrackRow {
  id: number
  album_id: number
  title: string
  artist: string
  track_number: number
  file_path: string
  duration: number | null
  bpm: number | null
  missing: number
  memo: string
  deleted_at: string | null
}

function mapTrack(t: TrackRow, tags: string[] = []): Track {
  return {
    id: t.id,
    albumId: t.album_id,
    title: t.title,
    artist: t.artist,
    trackNumber: t.track_number,
    filePath: t.file_path,
    duration: t.duration,
    bpm: t.bpm,
    missing: Boolean(t.missing),
    memo: t.memo,
    deletedAt: t.deleted_at,
    tags,
  }
}

export class LibraryRepository {
  constructor(private readonly db: Database.Database) {}

  groups(): AlbumGroup[] {
    const members = new Map<number, number[]>()
    const rows = this.db
      .prepare(
        'SELECT group_id, album_id FROM album_group_members ORDER BY album_id',
      )
      .all() as { group_id: number; album_id: number }[]
    for (const row of rows) {
      const ids = members.get(row.group_id) ?? []
      ids.push(row.album_id)
      members.set(row.group_id, ids)
    }
    return (
      this.db
        .prepare(
          'SELECT id, name FROM album_groups ORDER BY name COLLATE NOCASE, id',
        )
        .all() as { id: number; name: string }[]
    ).map((group) => ({ ...group, albumIds: members.get(group.id) ?? [] }))
  }

  saveGroup(id: number | null, details: AlbumGroupDetails): void {
    this.db.transaction(() => {
      if (
        id !== null &&
        !this.db.prepare('SELECT id FROM album_groups WHERE id = ?').get(id)
      )
        throw new Error('グループが見つかりません。')
      const key = normalizeGroupName(details.name).toLowerCase()
      const duplicate = this.db
        .prepare('SELECT id FROM album_groups WHERE name_key = ?')
        .get(key) as { id: number } | undefined
      if (duplicate && duplicate.id !== id)
        throw new Error(
          '同じ名前のグループがあります。別の名前を入力してください。',
        )
      const albums = new Set(
        (
          this.db.prepare('SELECT id FROM albums').all() as { id: number }[]
        ).map((album) => album.id),
      )
      if (details.albumIds.some((albumId) => !albums.has(albumId)))
        throw new Error('登録されていないアルバムは追加できません。')
      const groupId =
        id ??
        Number(
          this.db
            .prepare('INSERT INTO album_groups (name, name_key) VALUES (?, ?)')
            .run(details.name, key).lastInsertRowid,
        )
      if (id !== null)
        this.db
          .prepare(
            'UPDATE album_groups SET name = ?, name_key = ? WHERE id = ?',
          )
          .run(details.name, key, id)
      this.db
        .prepare('DELETE FROM album_group_members WHERE group_id = ?')
        .run(groupId)
      const insert = this.db.prepare(
        'INSERT INTO album_group_members (group_id, album_id) VALUES (?, ?)',
      )
      for (const albumId of details.albumIds) insert.run(groupId, albumId)
    })()
  }

  deleteGroup(id: number): void {
    if (
      !this.db.prepare('DELETE FROM album_groups WHERE id = ?').run(id).changes
    )
      throw new Error('グループが見つかりません。')
  }

  playlists(): Playlist[] {
    const entries = new Map<number, QueueEntry[]>()
    const rows = this.db
      .prepare(
        'SELECT playlist_id, id, track_id AS trackId FROM playlist_entries ORDER BY position',
      )
      .all() as (QueueEntry & { playlist_id: number })[]
    for (const row of rows) {
      const list = entries.get(row.playlist_id) ?? []
      list.push({ id: row.id, trackId: row.trackId })
      entries.set(row.playlist_id, list)
    }
    return (
      this.db
        .prepare(
          'SELECT id, name FROM playlists ORDER BY name COLLATE NOCASE, id',
        )
        .all() as { id: number; name: string }[]
    ).map((row) => ({ ...row, entries: entries.get(row.id) ?? [] }))
  }

  savePlaylist(id: number | null, details: PlaylistDetails): void {
    this.db.transaction(() => {
      const previous =
        id === null ? null : this.playlists().find((item) => item.id === id)
      if (id !== null && !previous)
        throw new Error('プレイリストが見つかりません。')
      const key = normalizePlaylistName(details.name).toLowerCase()
      const duplicate = this.db
        .prepare('SELECT id FROM playlists WHERE name_key = ?')
        .get(key) as { id: number } | undefined
      if (duplicate && duplicate.id !== id)
        throw new Error(
          '同じ名前のプレイリストがあります。別の名前を入力してください。',
        )
      const tracks = new Map(
        (
          this.db.prepare('SELECT id, deleted_at FROM tracks').all() as {
            id: number
            deleted_at: string | null
          }[]
        ).map((track) => [track.id, track]),
      )
      for (const entry of details.entries) {
        const track = tracks.get(entry.trackId)
        if (
          !track ||
          (track.deleted_at &&
            !previous?.entries.some(
              (old) => old.id === entry.id && old.trackId === entry.trackId,
            ))
        )
          throw new Error(
            '削除済み、または登録されていない曲は追加できません。',
          )
      }
      const playlistId =
        id ??
        Number(
          this.db
            .prepare('INSERT INTO playlists (name, name_key) VALUES (?, ?)')
            .run(details.name, key).lastInsertRowid,
        )
      if (id !== null)
        this.db
          .prepare('UPDATE playlists SET name = ?, name_key = ? WHERE id = ?')
          .run(details.name, key, id)
      this.db
        .prepare('DELETE FROM playlist_entries WHERE playlist_id = ?')
        .run(playlistId)
      const insert = this.db.prepare(
        'INSERT INTO playlist_entries (playlist_id, id, track_id, position) VALUES (?, ?, ?, ?)',
      )
      details.entries.forEach((entry, position) =>
        insert.run(playlistId, entry.id, entry.trackId, position),
      )
    })()
  }

  deletePlaylist(id: number): void {
    if (!this.db.prepare('DELETE FROM playlists WHERE id = ?').run(id).changes)
      throw new Error('プレイリストが見つかりません。')
  }

  queuePlaylist(id: number, mode: PlaylistQueueMode): void {
    this.db.transaction(() => {
      if (!this.db.prepare('SELECT id FROM playlists WHERE id = ?').get(id))
        throw new Error('プレイリストが見つかりません。')
      const tracks = this.db
        .prepare(
          `SELECT e.track_id AS id FROM playlist_entries e JOIN tracks t ON t.id = e.track_id
        WHERE e.playlist_id = ? AND t.deleted_at IS NULL AND t.missing = 0 ORDER BY e.position`,
        )
        .all(id) as { id: number }[]
      if (!tracks.length)
        throw new Error('このプレイリストには再生できる曲がありません。')
      const entries = mode === 'append' ? this.queue() : []
      if (entries.length + tracks.length > MAX_QUEUE_LENGTH)
        throw new Error(
          `再生キューは${MAX_QUEUE_LENGTH}曲まで登録できます。キューを減らしてから追加してください。`,
        )
      this.saveQueue([
        ...entries,
        ...tracks.map((track) => ({ id: randomUUID(), trackId: track.id })),
      ])
    })()
  }

  queue(): QueueEntry[] {
    return this.db
      .prepare(
        `SELECT q.id, q.track_id AS trackId FROM playback_queue q
      JOIN tracks t ON t.id = q.track_id WHERE t.deleted_at IS NULL ORDER BY q.position`,
      )
      .all() as QueueEntry[]
  }

  saveQueue(entries: QueueEntry[]): void {
    this.db.transaction(() => {
      const active = new Set(
        (
          this.db
            .prepare('SELECT id FROM tracks WHERE deleted_at IS NULL')
            .all() as { id: number }[]
        ).map((track) => track.id),
      )
      if (entries.some((entry) => !active.has(entry.trackId)))
        throw new Error(
          '削除済み、または見つからない曲がキューに含まれています。',
        )
      this.db.prepare('DELETE FROM playback_queue').run()
      const insert = this.db.prepare(
        'INSERT INTO playback_queue (id, track_id, position) VALUES (?, ?, ?)',
      )
      entries.forEach((entry, index) =>
        insert.run(entry.id, entry.trackId, index),
      )
    })()
  }

  private tagMap(kind: 'album' | 'track'): Map<number, string[]> {
    const tags = new Map<number, string[]>()
    const rows = this.db
      .prepare(
        `SELECT r.${kind}_id AS id, t.name FROM ${kind}_tags r
      JOIN tags t ON t.id = r.tag_id ORDER BY t.name, t.id`,
      )
      .all() as { id: number; name: string }[]
    for (const row of rows) {
      const names = tags.get(row.id) ?? []
      names.push(row.name)
      tags.set(row.id, names)
    }
    return tags
  }

  private setTags(kind: 'album' | 'track', id: number, tags: string[]): void {
    this.db.prepare(`DELETE FROM ${kind}_tags WHERE ${kind}_id = ?`).run(id)
    const insert = this.db.prepare(
      'INSERT INTO tags (name, name_key) VALUES (?, ?) ON CONFLICT(name_key) DO NOTHING',
    )
    const get = this.db.prepare('SELECT id FROM tags WHERE name_key = ?')
    const link = this.db.prepare(
      `INSERT INTO ${kind}_tags (${kind}_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING`,
    )
    for (const name of tags) {
      const key = tagKey(name)
      insert.run(name, key)
      const tag = get.get(key) as { id: number }
      link.run(id, tag.id)
    }
  }

  importScan(albums: ScannedAlbum[]): void {
    const insertAlbum = this.db
      .prepare(`INSERT INTO albums (id, title, artist, folder_path, cover_path)
      VALUES (MAX(
        COALESCE((SELECT MAX(id) FROM albums), 0),
        COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = '${lastPurgedAlbumIdKey}'), 0)
      ) + 1, @title, @artist, @folderPath, @coverPath) ON CONFLICT(folder_path) DO NOTHING`)
    const getAlbum = this.db.prepare(
      'SELECT id FROM albums WHERE folder_path = ?',
    )
    const setCover = this.db.prepare(
      'UPDATE albums SET cover_path = ? WHERE id = ? AND cover_path IS NULL',
    )
    // Keep removed IDs retired so saved references on other devices cannot match a new track.
    const insertTrack = this.db.prepare(`INSERT INTO tracks
      (id, album_id, title, artist, track_number, file_path, duration)
      VALUES (MAX(
        COALESCE((SELECT MAX(id) FROM tracks), 0),
        COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = '${lastPurgedTrackIdKey}'), 0)
      ) + 1, @albumId, @title, @artist, @trackNumber, @filePath, @duration)
      ON CONFLICT(file_path) DO UPDATE SET missing = 0`)
    this.db.transaction(() => {
      this.db.prepare('UPDATE tracks SET missing = 1').run()
      for (const album of albums) {
        insertAlbum.run({
          title: album.title,
          artist: album.artist,
          folderPath: album.folderPath,
          coverPath: album.coverPath,
        })
        const row = getAlbum.get(album.folderPath) as { id: number }
        if (album.coverPath) setCover.run(album.coverPath, row.id)
        for (const track of album.tracks)
          insertTrack.run({ ...track, albumId: row.id })
      }
    })()
  }

  list(): Album[] {
    const albumTags = this.tagMap('album')
    const trackTags = this.tagMap('track')
    const tracksByAlbum = new Map<number, Track[]>()
    const deletedByAlbum = new Map<number, Track[]>()
    for (const t of this.db
      .prepare(
        'SELECT * FROM tracks ORDER BY track_number, file_path COLLATE NOCASE, id',
      )
      .all() as TrackRow[]) {
      const collection = t.deleted_at ? deletedByAlbum : tracksByAlbum
      const list = collection.get(t.album_id) ?? []
      list.push(mapTrack(t, trackTags.get(t.id)))
      collection.set(t.album_id, list)
    }
    return (
      this.db
        .prepare('SELECT * FROM albums ORDER BY title COLLATE NOCASE, id')
        .all() as AlbumRow[]
    ).map((a) => ({
      id: a.id,
      title: a.title,
      artist: a.artist,
      folderPath: a.folder_path,
      coverPath: a.cover_path,
      coverAdjustment: {
        x: a.cover_x,
        y: a.cover_y,
        zoom: a.cover_zoom,
        rotation: a.cover_rotation,
      },
      memo: a.memo,
      tracks: tracksByAlbum.get(a.id) ?? [],
      deletedTracks: deletedByAlbum.get(a.id) ?? [],
      tags: albumTags.get(a.id) ?? [],
    }))
  }

  trackPath(id: number): string | null {
    const row = this.db
      .prepare(
        'SELECT file_path FROM tracks WHERE id = ? AND deleted_at IS NULL',
      )
      .get(id) as { file_path: string } | undefined
    return row?.file_path ?? null
  }

  coverPath(id: number): string | null {
    const row = this.db
      .prepare('SELECT cover_path FROM albums WHERE id = ?')
      .get(id) as { cover_path: string | null } | undefined
    return row?.cover_path ?? null
  }

  hasAlbum(id: number): boolean {
    return Boolean(
      this.db.prepare('SELECT id FROM albums WHERE id = ?').get(id),
    )
  }

  setCover(id: number, relative: string): void {
    this.db
      .prepare(
        "UPDATE albums SET cover_path = ?, cover_x = 50, cover_y = 50, cover_zoom = 1, cover_rotation = 0, updated_at = datetime('now') WHERE id = ?",
      )
      .run(relative, id)
  }

  adjustCover(
    id: number,
    adjustment: CoverAdjustment,
    expectedCoverPath: string,
  ): void {
    const result = this.db
      .prepare(
        `UPDATE albums SET cover_x = @x, cover_y = @y, cover_zoom = @zoom, cover_rotation = @rotation,
      updated_at = datetime('now') WHERE id = @id AND cover_path = @expectedCoverPath`,
      )
      .run({ id, ...adjustment, expectedCoverPath })
    if (!result.changes)
      throw new Error(
        '画像が変更されています。閉じてから調整画面を開き直してください。',
      )
  }

  updateAlbum(id: number, details: AlbumDetails): void {
    this.db.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE albums SET title = @title, artist = @artist,
      memo = @memo, updated_at = datetime('now') WHERE id = @id`,
        )
        .run({ id, ...details })
      if (!result.changes) throw new Error('編集するアルバムが見つかりません。')
      if (details.tags !== undefined) this.setTags('album', id, details.tags)
    })()
  }

  track(id: number): Track | null {
    const row = this.db.prepare('SELECT * FROM tracks WHERE id = ?').get(id) as
      TrackRow | undefined
    return row ? mapTrack(row, this.tagMap('track').get(id)) : null
  }

  allFilePaths(): string[] {
    return (
      this.db.prepare('SELECT file_path FROM tracks').all() as {
        file_path: string
      }[]
    ).map((row) => row.file_path)
  }

  importTarget(id: number): ImportTarget | null {
    const row = this.db
      .prepare('SELECT id, title, folder_path FROM albums WHERE id = ?')
      .get(id) as { id: number; title: string; folder_path: string } | undefined
    return row
      ? { id: row.id, title: row.title, folderPath: row.folder_path }
      : null
  }

  importedFileInAlbum(albumId: number, hash: string): string | null {
    const row = this.db
      .prepare(
        `SELECT f.file_path FROM imported_files f
      JOIN tracks t ON t.file_path = f.file_path
      WHERE t.album_id = ? AND f.content_hash = ? LIMIT 1`,
      )
      .get(albumId, hash) as { file_path: string } | undefined
    return row?.file_path ?? null
  }

  updateTrack(id: number, details: TrackDetails): void {
    this.db.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE tracks SET title = @title, artist = @artist,
      track_number = @trackNumber, memo = @memo,
      bpm = CASE WHEN @hasBpm THEN @bpm ELSE bpm END, updated_at = datetime('now')
      WHERE id = @id AND deleted_at IS NULL`,
        )
        .run({
          ...details,
          id,
          hasBpm: Number(details.bpm !== undefined),
          bpm: details.bpm ?? null,
        })
      if (!result.changes) throw new Error('編集する曲が見つかりません。')
      if (details.tags !== undefined) this.setTags('track', id, details.tags)
    })()
  }

  updateTracks(
    updates: readonly { id: number; details: TrackDetails }[],
  ): void {
    this.db.transaction(() => {
      for (const { id, details } of updates) this.updateTrack(id, details)
    })()
  }

  deleteTrack(id: number): void {
    this.db.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE tracks SET deleted_at = datetime('now'),
      updated_at = datetime('now') WHERE id = ? AND deleted_at IS NULL`,
        )
        .run(id)
      if (!result.changes) throw new Error('削除する曲が見つかりません。')
      this.recordPortableDeletion(id, null)
      this.db.prepare('DELETE FROM playback_queue WHERE track_id = ?').run(id)
    })()
  }

  restoreTrack(id: number, missing: boolean): void {
    this.db.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE tracks SET deleted_at = NULL, missing = ?,
      updated_at = datetime('now') WHERE id = ? AND deleted_at IS NOT NULL`,
        )
        .run(Number(missing), id)
      if (!result.changes) throw new Error('復元する曲が見つかりません。')
      this.db
        .prepare('DELETE FROM settings WHERE key = ?')
        .run(portableDeletedTrackKey(id))
    })()
  }

  pendingPurge(): PendingPurge | null {
    const row = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(pendingTrackPurgeKey) as { value: string } | undefined
    return row ? pendingPurgeSchema.parse(JSON.parse(row.value)) : null
  }

  setPendingPurge(pending: PendingPurge | null): void {
    if (!pending) {
      this.db
        .prepare('DELETE FROM settings WHERE key = ?')
        .run(pendingTrackPurgeKey)
      return
    }
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(pendingTrackPurgeKey, JSON.stringify(pending))
  }

  purgeDeletedTrack(
    id: number,
    filePath: string,
    pending: PendingTrackPurge | null,
    hash: string | null = null,
  ): void {
    this.db.transaction(() => {
      this.recordPortableDeletion(id, hash)
      const result = this.db
        .prepare(
          'DELETE FROM tracks WHERE id = ? AND file_path = ? AND deleted_at IS NOT NULL',
        )
        .run(id, filePath)
      if (!result.changes) throw new Error('完全に削除する曲が見つかりません。')
      this.db
        .prepare('DELETE FROM imported_files WHERE file_path = ?')
        .run(filePath)
      this.retireId(lastPurgedTrackIdKey, id)
      if (pending) this.setPendingPurge({ ...pending, committed: true })
    })()
  }

  importedHash(filePath: string): string | null {
    const rows = this.db
      .prepare(
        'SELECT DISTINCT content_hash AS hash FROM imported_files WHERE file_path = ? LIMIT 2',
      )
      .all(filePath) as { hash: string }[]
    return rows.length === 1 ? rows[0].hash : null
  }

  private recordPortableDeletion(id: number, hash: string | null) {
    const track = this.db
      .prepare(
        'SELECT album_id AS albumId, file_path AS filePath, title FROM tracks WHERE id = ?',
      )
      .get(id) as
      { albumId: number; filePath: string; title: string } | undefined
    if (track) {
      const sources = hash
        ? (
            this.db
              .prepare(
                'SELECT source_key AS key, source_name AS name FROM imported_files WHERE file_path = ? AND content_hash = ?',
              )
              .all(track.filePath, hash) as { key: string; name: string }[]
          ).map(({ key, name }) => importIdentity(key, name))
        : []
      const lastIds = hash
        ? (this.db
            .prepare(
              `SELECT
            MAX(COALESCE((SELECT MAX(id) FROM tracks), 0), COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = ?), 0)) AS lastTrackId,
            MAX(COALESCE((SELECT MAX(id) FROM albums), 0), COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = ?), 0)) AS lastAlbumId`,
            )
            .get(lastPurgedTrackIdKey, lastPurgedAlbumIdKey) as {
            lastTrackId: number
            lastAlbumId: number
          })
        : undefined
      this.db
        .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run(
          portableDeletedTrackKey(id),
          JSON.stringify({
            albumId: track.albumId,
            hash,
            revision: randomUUID(),
            titleKey: portableTitleKey(track.title),
            ...lastIds,
            ...(sources.length ? { sources } : {}),
          }),
        )
    }
  }

  portableDeletedTrack(id: number) {
    const row = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(portableDeletedTrackKey(id)) as { value: string } | undefined
    return row ? deletedTrackSchema.parse(JSON.parse(row.value)) : null
  }

  portableDeletedAlbum(id: number): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM settings WHERE key = ?')
      .get(portableDeletedAlbumKey(id))
  }

  portableDeletedTracks(albumId?: number) {
    const rows = this.db
      .prepare(
        `SELECT substr(key, ${'portable-deleted-track:'.length + 1}) AS id, value FROM settings WHERE key GLOB 'portable-deleted-track:*'`,
      )
      .all() as { id: string; value: string }[]
    return rows
      .map(({ id, value }) => ({
        id: Number(id),
        ...deletedTrackSchema.parse(JSON.parse(value)),
      }))
      .filter((track) => albumId === undefined || track.albumId === albumId)
  }

  portableTrackLinks(): PortableTrackLink[] {
    const rows = this.db
      .prepare(
        "SELECT value FROM settings WHERE key GLOB 'portable-track-link:*'",
      )
      .all() as { value: string }[]
    return rows.map(({ value }) => portableLinkSchema.parse(JSON.parse(value)))
  }

  linkPortableReimport(links: readonly PortableTrackLink[]) {
    if (!links.length) return
    this.db.transaction(() => {
      const put = this.db.prepare(
        'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
      )
      const linked = this.portableTrackLinks()
      for (const link of links) {
        if (
          this.portableDeletedTrack(link.fromTrackId)?.albumId !==
          link.fromAlbumId
        )
          throw new Error('紐づける元の曲が見つかりません。')
        put.run(portableLinkKey(link.fromTrackId), JSON.stringify(link))
        for (const previous of linked.filter(
          ({ albumId, trackId }) =>
            albumId === link.fromAlbumId && trackId === link.fromTrackId,
        )) {
          put.run(
            portableLinkKey(previous.fromTrackId),
            JSON.stringify({
              ...previous,
              albumId: link.albumId,
              trackId: link.trackId,
            }),
          )
        }
      }
    })()
  }

  pendingPortableRecovery(): PendingPortableRecovery | null {
    const row = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(portableRecoveryKey) as { value: string } | undefined
    return row
      ? pendingPortableRecoverySchema.parse(JSON.parse(row.value))
      : null
  }

  setPendingPortableRecovery(pending: PendingPortableRecovery | null) {
    if (pending)
      this.db
        .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run(portableRecoveryKey, JSON.stringify(pending))
    else
      this.db
        .prepare('DELETE FROM settings WHERE key = ?')
        .run(portableRecoveryKey)
  }

  commitPortableRecovery(
    album: {
      id: number
      folderPath: string
      details: AlbumDetails
      coverPath: string | null
      adjustment?: CoverAdjustment
    },
    tracks: readonly {
      id: number
      previous: Track | undefined
      filePath: string | undefined
      details: TrackDetails
      duration: number | null
    }[],
    pending: PendingPortableRecovery,
    links: readonly PortableTrackLink[] = [],
  ) {
    this.db.transaction(() => {
      const clear = this.db.prepare('DELETE FROM settings WHERE key = ?')
      if (!this.importTarget(album.id)) {
        if (!this.portableDeletedAlbum(album.id))
          throw new Error('復旧するアルバムが見つかりません。')
        this.db
          .prepare(
            'INSERT INTO albums (id, title, folder_path, cover_path) VALUES (?, ?, ?, ?)',
          )
          .run(album.id, album.details.title, album.folderPath, album.coverPath)
        this.updateAlbum(album.id, album.details)
        if (album.adjustment && album.coverPath)
          this.adjustCover(album.id, album.adjustment, album.coverPath)
        clear.run(portableDeletedAlbumKey(album.id))
      }
      for (const { id, previous, filePath, details, duration } of tracks) {
        if (previous) {
          const result = this.db
            .prepare(
              `UPDATE tracks SET deleted_at = NULL, missing = 0,
            file_path = COALESCE(?, file_path), updated_at = datetime('now')
            WHERE id = ? AND album_id = ? AND deleted_at IS NOT NULL`,
            )
            .run(filePath ?? null, id, album.id)
          if (!result.changes)
            throw new Error('復旧する曲の状態が変わりました。')
        } else {
          if (!filePath || this.portableDeletedTrack(id)?.albumId !== album.id)
            throw new Error('復旧する曲が見つかりません。')
          this.db
            .prepare(
              'INSERT INTO tracks (id, album_id, title, artist, track_number, file_path, duration) VALUES (?, ?, ?, ?, ?, ?, ?)',
            )
            .run(
              id,
              album.id,
              details.title,
              details.artist,
              details.trackNumber,
              filePath,
              duration,
            )
          this.updateTrack(id, details)
        }
        clear.run(portableDeletedTrackKey(id))
      }
      this.linkPortableReimport(links)
      this.setPendingPortableRecovery({ ...pending, committed: true })
    })()
  }

  private retireId(key: string, id: number): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = MAX(CAST(settings.value AS INTEGER), CAST(excluded.value AS INTEGER))`,
      )
      .run(key, String(id))
  }

  unsharedAlbumCovers(id: number): string[] {
    const rows = this.db
      .prepare(
        `
      WITH covers AS (
        SELECT cover_path AS path FROM albums WHERE id = @id
        UNION SELECT back_cover_path AS path FROM albums WHERE id = @id
      )
      SELECT path FROM covers WHERE path IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM albums WHERE id <> @id AND (cover_path = covers.path OR back_cover_path = covers.path)
      )`,
      )
      .all({ id }) as { path: string }[]
    return rows.map((row) => row.path)
  }

  purgeAlbum(
    id: number,
    pending: PendingAlbumPurge | null,
    hashes = new Map<string, string | null>(),
  ): void {
    this.db.transaction(() => {
      const album = this.importTarget(id)
      if (!album) throw new Error('削除するアルバムが見つかりません。')
      const { last } = this.db
        .prepare('SELECT MAX(id) AS last FROM tracks WHERE album_id = ?')
        .get(id) as { last: number | null }
      if (last !== null) this.retireId(lastPurgedTrackIdKey, last)
      this.retireId(lastPurgedAlbumIdKey, id)
      const tracks = this.db
        .prepare(
          'SELECT id, file_path AS filePath FROM tracks WHERE album_id = ?',
        )
        .all(id) as { id: number; filePath: string }[]
      for (const track of tracks)
        this.recordPortableDeletion(
          track.id,
          hashes.get(track.filePath) ?? null,
        )
      this.db
        .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run(portableDeletedAlbumKey(id), '1')
      this.db
        .prepare(
          'DELETE FROM imported_files WHERE file_path IN (SELECT file_path FROM tracks WHERE album_id = ?)',
        )
        .run(id)
      this.db
        .prepare(
          `DELETE FROM import_sources WHERE folder_path = ? AND NOT EXISTS (
        SELECT 1 FROM imported_files WHERE imported_files.source_key = import_sources.source_key
      )`,
        )
        .run(album.folderPath)
      this.db.prepare('DELETE FROM albums WHERE id = ?').run(id)
      if (pending) this.setPendingPurge({ ...pending, committed: true })
    })()
  }

  importFolder(key: string): string | null {
    const row = this.db
      .prepare('SELECT folder_path FROM import_sources WHERE source_key = ?')
      .get(key) as { folder_path: string } | undefined
    return row?.folder_path ?? null
  }

  importedFile(key: string, name: string, hash: string): string | null {
    const row = this.db
      .prepare(
        'SELECT file_path FROM imported_files WHERE source_key = ? AND source_name = ? AND content_hash = ?',
      )
      .get(key, name, hash) as { file_path: string } | undefined
    return row?.file_path ?? null
  }

  portableAlbumMatches(hashes: readonly string[], allMatches = false) {
    const wanted = new Map<string, number>()
    for (const hash of hashes) wanted.set(hash, (wanted.get(hash) ?? 0) + 1)
    const albums = new Map<
      number,
      {
        id: number
        title: string
        total: number
        matched: { id: number; path: string; hash: string }[]
        used: Map<string, number>
      }
    >()
    const rows = this.db
      .prepare(
        `WITH matching_files AS (
          SELECT file_path, MIN(content_hash) AS hash FROM imported_files
          WHERE content_hash IN (${[...wanted].map(() => '?').join(', ')}) GROUP BY file_path
        ), track_counts AS (
          SELECT album_id, COUNT(*) AS total FROM tracks WHERE deleted_at IS NULL GROUP BY album_id
        )
        SELECT a.id, a.title, c.total, t.id AS trackId, t.file_path AS path, f.hash
        FROM matching_files f JOIN tracks t ON t.file_path = f.file_path
        JOIN albums a ON t.album_id = a.id JOIN track_counts c ON c.album_id = a.id
        WHERE t.deleted_at IS NULL AND t.missing = 0
        ORDER BY t.track_number, t.id`,
      )
      .iterate(...wanted.keys()) as Iterable<{
      id: number
      trackId: number
      title: string
      path: string
      hash: string
      total: number
    }>
    for (const row of rows) {
      let album = albums.get(row.id)
      if (!album) {
        album = {
          id: row.id,
          title: row.title,
          total: row.total,
          matched: [],
          used: new Map(),
        }
        albums.set(row.id, album)
      }
      const used = album.used.get(row.hash) ?? 0
      if (allMatches || used < (wanted.get(row.hash) ?? 0)) {
        album.matched.push({ id: row.trackId, path: row.path, hash: row.hash })
        album.used.set(row.hash, used + 1)
      }
    }
    return [...albums.values()].filter((album) => album.matched.length > 0)
  }

  private reclaimImportedIds(albums: ScannedAlbum[], files: ImportedFile[]) {
    const linked = new Set(
      this.portableTrackLinks().map(({ fromTrackId }) => fromTrackId),
    )
    const bySource = new Map<string, { id: number; albumId: number }[]>()
    for (const track of this.portableDeletedTracks()) {
      if (!track.hash || linked.has(track.id)) continue
      for (const source of track.sources ?? []) {
        const key = `${source}:${track.hash}`
        const matches = bySource.get(key) ?? []
        matches.push(track)
        bySource.set(key, matches)
      }
    }
    if (!bySource.size) return
    const existing = new Set(this.allFilePaths())
    const byPath = new Map<string, { id: number; albumId: number }>()
    const conflicts = new Set<string>()
    for (const file of files) {
      if (existing.has(file.filePath)) continue
      const matches = bySource.get(
        `${importIdentity(file.sourceKey, file.sourceName)}:${file.hash}`,
      )
      if (!matches) continue
      const previous = byPath.get(file.filePath)
      if (matches.length > 1 || (previous && previous.id !== matches[0].id))
        conflicts.add(file.filePath)
      else byPath.set(file.filePath, matches[0])
    }
    const findAlbum = this.db.prepare(
      'SELECT id FROM albums WHERE folder_path = ?',
    )
    const insertAlbum = this.db.prepare(
      'INSERT INTO albums (id, title, artist, folder_path, cover_path) VALUES (?, ?, ?, ?, ?)',
    )
    const insertTrack = this.db.prepare(
      'INSERT INTO tracks (id, album_id, title, artist, track_number, file_path, duration) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    const clear = this.db.prepare('DELETE FROM settings WHERE key = ?')
    for (const album of albums) {
      if (album.tracks.some(({ filePath }) => conflicts.has(filePath))) continue
      const matches = album.tracks.flatMap((track) => {
        const match = byPath.get(track.filePath)
        return match ? [{ track, match }] : []
      })
      const original = matches[0]?.match.albumId
      if (
        !original ||
        matches.some(({ match }) => match.albumId !== original) ||
        new Set(matches.map(({ match }) => match.id)).size !== matches.length
      )
        continue
      const current = findAlbum.get(album.folderPath) as
        { id: number } | undefined
      if (
        current
          ? current.id !== original
          : !this.portableDeletedAlbum(original) || this.importTarget(original)
      )
        continue
      if (matches.some(({ match }) => this.track(match.id))) continue
      if (!current) {
        insertAlbum.run(
          original,
          album.title,
          album.artist,
          album.folderPath,
          album.coverPath,
        )
        clear.run(portableDeletedAlbumKey(original))
      }
      for (const { track, match } of matches) {
        insertTrack.run(
          match.id,
          original,
          track.title,
          track.artist,
          track.trackNumber,
          track.filePath,
          track.duration,
        )
        clear.run(portableDeletedTrackKey(match.id))
      }
    }
  }

  commitImport(
    albums: ScannedAlbum[],
    sources: ImportSource[],
    files: ImportedFile[],
    portable?: {
      folderPath: string
      album?: AlbumDetails
      adjustment?: CoverAdjustment
      tracks: ReadonlyMap<string, TrackDetails>
    },
  ): void {
    this.db.transaction(() => {
      this.reclaimImportedIds(albums, files)
      this.importScan(albums)
      if (portable) {
        const album = this.db
          .prepare('SELECT id, cover_path FROM albums WHERE folder_path = ?')
          .get(portable.folderPath) as
          { id: number; cover_path: string | null } | undefined
        if (!album) throw new Error('取り込んだアルバムが見つかりません。')
        if (portable.album) this.updateAlbum(album.id, portable.album)
        if (portable.adjustment && album.cover_path)
          this.adjustCover(album.id, portable.adjustment, album.cover_path)
        const trackId = this.db.prepare(
          'SELECT id FROM tracks WHERE file_path = ?',
        )
        for (const [filePath, details] of portable.tracks) {
          const track = trackId.get(filePath) as { id: number } | undefined
          if (!track) throw new Error('取り込んだ曲が見つかりません。')
          this.updateTrack(track.id, details)
        }
      }
      const insertSource = this.db.prepare(
        'INSERT INTO import_sources (source_key, folder_path) VALUES (?, ?) ON CONFLICT(source_key) DO NOTHING',
      )
      const insertFile = this.db
        .prepare(`INSERT INTO imported_files (source_key, source_name, content_hash, file_path)
        VALUES (?, ?, ?, ?) ON CONFLICT(source_key, source_name, content_hash) DO UPDATE SET file_path = excluded.file_path`)
      for (const source of sources)
        insertSource.run(source.key, source.folderPath)
      for (const file of files)
        insertFile.run(
          file.sourceKey,
          file.sourceName,
          file.hash,
          file.filePath,
        )
    })()
  }
}
