import Database from 'better-sqlite3'

export const DATABASE_VERSION = 10
// Tempo analysis prototypes added only an optional tracks.tempo column in v11.
export const MAX_READABLE_DATABASE_VERSION = 11

export function openDatabase(file: string): Database.Database {
  const db = new Database(file)
  try {
    db.pragma('foreign_keys = ON')
    const version = db.pragma('user_version', { simple: true }) as number
    if (version > MAX_READABLE_DATABASE_VERSION)
      throw new Error(
        'このライブラリは新しいバージョンのアプリで作成されています。',
      )
    if (version === 0) {
      const tables = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )
        .all()
      if (tables.length)
        throw new Error(
          '既存のlibrary.sqliteはこのアプリの管理DBではありません。別のフォルダを選択してください。',
        )
      db.transaction(() => {
        db.exec(`
          CREATE TABLE albums (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            artist TEXT NOT NULL DEFAULT '',
            folder_path TEXT NOT NULL UNIQUE,
            cover_path TEXT,
            back_cover_path TEXT,
            memo TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          CREATE TABLE tracks (
            id INTEGER PRIMARY KEY,
            album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            artist TEXT NOT NULL DEFAULT '',
            track_number INTEGER NOT NULL,
            file_path TEXT NOT NULL UNIQUE,
            duration REAL,
            memo TEXT NOT NULL DEFAULT '',
            missing INTEGER NOT NULL DEFAULT 0 CHECK (missing IN (0, 1)),
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          CREATE INDEX tracks_album_order ON tracks(album_id, track_number, file_path);
          CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          PRAGMA user_version = 1;
        `)
      })()
    }
    if (version < 2) {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE import_sources (
            source_key TEXT PRIMARY KEY,
            folder_path TEXT NOT NULL
          );
          CREATE TABLE imported_files (
            source_key TEXT NOT NULL REFERENCES import_sources(source_key),
            source_name TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            file_path TEXT NOT NULL,
            PRIMARY KEY (source_key, source_name, content_hash)
          );
          PRAGMA user_version = 2;
        `)
      })()
    }
    if (version < 3) {
      db.transaction(() => {
        const columns = db.pragma('table_info(tracks)') as { name: string }[]
        if (!columns.some((column) => column.name === 'deleted_at')) {
          db.exec('ALTER TABLE tracks ADD COLUMN deleted_at TEXT')
        }
        db.exec(`CREATE INDEX IF NOT EXISTS tracks_deleted ON tracks(deleted_at, album_id);
          CREATE INDEX IF NOT EXISTS imported_files_hash ON imported_files(content_hash, file_path);
          PRAGMA user_version = 3;`)
      })()
    }
    if (version < 4) {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE tags (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            name_key TEXT NOT NULL UNIQUE
          );
          CREATE TABLE album_tags (
            album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
            tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (album_id, tag_id)
          );
          CREATE TABLE track_tags (
            track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
            tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (track_id, tag_id)
          );
          CREATE INDEX album_tags_tag ON album_tags(tag_id, album_id);
          CREATE INDEX track_tags_tag ON track_tags(tag_id, track_id);
          PRAGMA user_version = 4;
        `)
      })()
    }
    if (version < 5) {
      db.transaction(() => {
        const columns = db.pragma('table_info(albums)') as { name: string }[]
        for (const [name, value, min, max] of [
          ['cover_x', 50, 0, 100],
          ['cover_y', 50, 0, 100],
          ['cover_zoom', 1, 1, 3],
        ] as const) {
          if (!columns.some((column) => column.name === name))
            db.exec(
              `ALTER TABLE albums ADD COLUMN ${name} REAL NOT NULL DEFAULT ${value} CHECK (${name} BETWEEN ${min} AND ${max})`,
            )
        }
        db.pragma('user_version = 5')
      })()
    }
    if (version < 6) {
      db.transaction(() => {
        db.exec(`CREATE TABLE IF NOT EXISTS playback_queue (
          id TEXT PRIMARY KEY,
          track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          position INTEGER NOT NULL UNIQUE CHECK (position >= 0)
        );
        CREATE INDEX IF NOT EXISTS playback_queue_track ON playback_queue(track_id);
        PRAGMA user_version = 6;`)
      })()
    }
    if (version < 7) {
      db.transaction(() => {
        db.exec(`CREATE TABLE IF NOT EXISTS playlists (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS playlist_entries (
          playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
          position INTEGER NOT NULL CHECK (position >= 0),
          PRIMARY KEY (playlist_id, id), UNIQUE (playlist_id, position)
        );
        CREATE INDEX IF NOT EXISTS playlist_entries_track ON playlist_entries(track_id);
        PRAGMA user_version = 7;`)
      })()
    }
    if (version < 8) {
      db.transaction(() => {
        const columns = db.pragma('table_info(albums)') as { name: string }[]
        if (!columns.some((column) => column.name === 'cover_rotation'))
          db.exec(
            'ALTER TABLE albums ADD COLUMN cover_rotation REAL NOT NULL DEFAULT 0 CHECK (cover_rotation BETWEEN -180 AND 180)',
          )
        db.pragma('user_version = 8')
      })()
    }
    if (version < 9) {
      db.transaction(() => {
        db.exec(`CREATE TABLE IF NOT EXISTS album_groups (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS album_group_members (
          group_id INTEGER NOT NULL REFERENCES album_groups(id) ON DELETE CASCADE,
          album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
          PRIMARY KEY (group_id, album_id)
        );
        CREATE INDEX IF NOT EXISTS album_group_members_album ON album_group_members(album_id);
        PRAGMA user_version = 9;`)
      })()
    }
    if (version < 10) {
      db.transaction(() => {
        const columns = db.pragma('table_info(tracks)') as { name: string }[]
        if (!columns.some((column) => column.name === 'bpm'))
          db.exec('ALTER TABLE tracks ADD COLUMN bpm REAL CHECK (bpm > 0)')
        db.pragma('user_version = 10')
      })()
    }
    db.pragma('journal_mode = WAL')
    db.pragma('busy_timeout = 5000')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
