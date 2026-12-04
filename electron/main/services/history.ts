import Database from 'better-sqlite3'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  HISTORY_LIMIT,
  HISTORY_LABELS,
  PC_ACTOR,
  historyInputSchema,
  historyFilterSchema,
  type HistoryInput,
  type HistoryEntry,
  type HistoryFilter,
  type HistoryPage,
} from '../../../shared/history'

const APPLICATION_ID = 0x444d4849
type Row = { id: number; at: string; session_id: string; payload: string }
function entry(row: Row): HistoryEntry {
  return {
    ...historyInputSchema.parse(JSON.parse(row.payload)),
    id: row.id,
    at: row.at,
    sessionId: row.session_id,
  }
}
function csv(value: unknown) {
  let text = value == null ? '' : String(value)
  if (/^[\s]*[=+\-@]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`
  return `"${text.replaceAll('"', '""')}"`
}
export class HistoryStore {
  private db: Database.Database | null = null
  private failure: string | null = null
  private enabled = true
  private readonly sessionId = randomUUID()
  private readonly exports = new Set<Promise<number>>()
  constructor(
    private readonly file: string,
    private readonly limit = HISTORY_LIMIT,
  ) {}
  async initialize() {
    try {
      await mkdir(path.dirname(this.file), { recursive: true })
      const db = new Database(this.file)
      this.db = db
      const identifier = db.pragma('application_id', { simple: true }) as number
      const tables = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )
        .all()
      if (
        (identifier !== APPLICATION_ID && tables.length) ||
        (identifier && identifier !== APPLICATION_ID)
      )
        throw new Error('履歴DBの形式が異なります。')
      if ((db.pragma('user_version', { simple: true }) as number) > 1)
        throw new Error('新しいバージョンの履歴です。')
      db.pragma('journal_mode = WAL')
      db.exec(`CREATE TABLE IF NOT EXISTS history_events (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, session_id TEXT NOT NULL, kind TEXT NOT NULL, actor_name TEXT NOT NULL, track_title TEXT NOT NULL, album_title TEXT NOT NULL, detail TEXT NOT NULL, payload TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS history_kind ON history_events(kind, id);
        CREATE TABLE IF NOT EXISTS history_settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL);
        INSERT OR IGNORE INTO history_settings(id,enabled) VALUES(1,1);
        PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = 1;`)
      this.enabled = !!(
        db.prepare('SELECT enabled FROM history_settings WHERE id=1').get() as {
          enabled: number
        }
      ).enabled
      this.record({
        kind: 'session',
        actor: PC_ACTOR,
        track: null,
        position: null,
        speed: null,
        detail: 'アプリを起動しました',
      })
    } catch {
      this.db?.close()
      this.db = null
      this.failure =
        '使用履歴を開けません。保存先の空き容量・アクセス権を確認してください。音楽の再生は継続できます。'
    }
  }
  record(value: HistoryInput): boolean {
    if (!this.enabled || !this.db) return false
    try {
      const input = historyInputSchema.parse(value)
      const db = this.db
      db.transaction(() => {
        db.prepare(
          'INSERT INTO history_events(at,session_id,kind,actor_name,track_title,album_title,detail,payload) VALUES(?,?,?,?,?,?,?,?)',
        ).run(
          new Date().toISOString(),
          this.sessionId,
          input.kind,
          input.actor.name,
          input.track?.title ?? '',
          input.track?.albumTitle ?? '',
          input.detail,
          JSON.stringify(input),
        )
        db.prepare(
          'DELETE FROM history_events WHERE id <= (SELECT id FROM history_events ORDER BY id DESC LIMIT 1 OFFSET ?)',
        ).run(this.limit)
      })()
      this.failure = null
      return true
    } catch {
      this.failure =
        '履歴を保存できませんでした。保存先の空き容量・アクセス権を確認してください。'
      return false
    }
  }
  setEnabled(value: boolean) {
    if (!this.db) throw new Error(this.failure ?? '使用履歴を開けません。')
    this.db
      .prepare('UPDATE history_settings SET enabled=? WHERE id=1')
      .run(value ? 1 : 0)
    this.enabled = value
    return this.list({ query: '', category: 'all' })
  }
  private where(filter: HistoryFilter, paging: boolean) {
    const conditions: string[] = []
    const values: (string | number)[] = []
    if (filter.query.trim()) {
      conditions.push(
        "(track_title LIKE ? ESCAPE '\\' OR album_title LIKE ? ESCAPE '\\' OR actor_name LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')",
      )
      const query = `%${filter.query.trim().replace(/[\\%_]/g, '\\$&')}%`
      values.push(query, query, query, query)
    }
    if (filter.category === 'playback')
      conditions.push(
        "kind IN ('play','resume','pause','stop','ended','select')",
      )
    if (filter.category === 'operation')
      conditions.push(
        "kind IN ('seek','speed','settings','reservation','operation','session')",
      )
    if (filter.category === 'error') conditions.push("kind='error'")
    if (filter.from) {
      conditions.push('at>=?')
      values.push(new Date(`${filter.from}T00:00:00`).toISOString())
    }
    if (filter.to) {
      const end = new Date(`${filter.to}T00:00:00`)
      end.setDate(end.getDate() + 1)
      conditions.push('at<?')
      values.push(end.toISOString())
    }
    if (paging && filter.beforeId) {
      conditions.push('id<?')
      values.push(filter.beforeId)
    }
    return {
      sql: conditions.length ? ` AND ${conditions.join(' AND ')}` : '',
      values,
    }
  }
  list(value: HistoryFilter): HistoryPage {
    const filter = historyFilterSchema.parse(value)
    if (!this.db)
      return {
        entries: [],
        total: 0,
        hasMore: false,
        enabled: this.enabled,
        error: this.failure,
      }
    const where = this.where(filter, true)
    const all = this.where(filter, false)
    const rows = this.db
      .prepare(
        `SELECT id,at,session_id,payload FROM history_events WHERE 1=1${where.sql} ORDER BY id DESC LIMIT 101`,
      )
      .all(...where.values) as Row[]
    return {
      entries: rows.slice(0, 100).map(entry),
      total: (
        this.db
          .prepare(
            `SELECT count(*) AS n FROM history_events WHERE 1=1${all.sql}`,
          )
          .get(...all.values) as { n: number }
      ).n,
      hasMore: rows.length > 100,
      enabled: this.enabled,
      error: this.failure,
    }
  }
  exportCSV(file: string, value: HistoryFilter): Promise<number> {
    const operation = this.writeCSV(file, value)
    this.exports.add(operation)
    void operation.finally(() => this.exports.delete(operation)).catch(() => {})
    return operation
  }
  async flush() {
    await Promise.allSettled([...this.exports])
  }
  private async writeCSV(file: string, value: HistoryFilter): Promise<number> {
    if (!this.db) throw new Error(this.failure ?? '使用履歴を開けません。')
    const where = this.where(historyFilterSchema.parse(value), false)
    const maximum = (
      this.db
        .prepare('SELECT COALESCE(MAX(id),0) AS n FROM history_events')
        .get() as { n: number }
    ).n
    const temporary = `${file}.${randomUUID()}.tmp`
    const output = await open(temporary, 'wx', 0o600)
    let count = 0
    let after = 0
    try {
      await output.writeFile(
        '\uFEFF' +
          [
            '日時',
            '種類',
            '曲名',
            'アルバム名',
            '操作元',
            '再生位置（秒）',
            '再生速度（%）',
            '内容',
          ]
            .map(csv)
            .join(',') +
          '\r\n',
      )
      while (true) {
        const rows = this.db
          .prepare(
            `SELECT id,at,session_id,payload FROM history_events WHERE id>? AND id<=?${where.sql} ORDER BY id LIMIT 500`,
          )
          .all(after, maximum, ...where.values) as Row[]
        if (!rows.length) break
        const lines = rows.map((row) => {
          const item = entry(row)
          return [
            new Date(item.at).toLocaleString('ja-JP', {
              hour12: false,
              timeZoneName: 'short',
            }),
            HISTORY_LABELS[item.kind],
            item.track?.title,
            item.track?.albumTitle,
            item.actor.name,
            item.position == null ? '' : Math.round(item.position * 10) / 10,
            item.speed,
            item.detail,
          ]
            .map(csv)
            .join(',')
        })
        await output.writeFile(lines.join('\r\n') + '\r\n')
        count += rows.length
        after = rows.at(-1)!.id
      }
      await output.sync()
      await output.close()
      await rename(temporary, file)
      return count
    } catch (error) {
      await output.close().catch(() => {})
      await unlink(temporary).catch(() => {})
      throw error
    }
  }
  close() {
    this.db?.close()
    this.db = null
  }
}
