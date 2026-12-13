import Database from 'better-sqlite3'
import { randomUUID, createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  readdir,
  realpath,
  mkdir,
  mkdtemp,
  open,
  writeFile,
  rename,
  link,
  rm,
  statfs,
} from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { MAX_READABLE_DATABASE_VERSION, openDatabase } from '../database'
import { LibraryRepository } from '../repositories/library'
import { scanLibrary } from './scanner'
import { copyAndHash, hashFile, exists } from './importer'
import { safePath, validateDatabaseFiles } from './paths'
import type { BackupInfo, BackupProgress } from '../../../shared/backup'

export const BACKUP_MANIFEST = 'dance-music-backup.json'
const RESTORE_JOURNAL = '.dance-music-restore.json'
const DB = 'library.sqlite'
const SIDECARS = [
  'library.sqlite-wal',
  'library.sqlite-shm',
  'library.sqlite-journal',
]

function validRelative(value: string, folder = false): boolean {
  return (
    value.length > 0 &&
    !value.includes('\\') &&
    !value.includes('\0') &&
    !path.isAbsolute(value) &&
    ((folder && value === '.') ||
      value
        .split('/')
        .every(
          (part) =>
            part !== '..' &&
            part !== '.' &&
            part !== '' &&
            part !== '.dance-imports',
        ))
  )
}
const relativeSchema = z
  .string()
  .max(4096)
  .refine((value) => validRelative(value), 'バックアップ内のパスが不正です。')
const fileSchema = z
  .object({
    path: relativeSchema,
    bytes: z.number().int().nonnegative().safe(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
const manifestSchema = z
  .object({
    format: z.literal('dance-music-library-backup'),
    version: z.literal(1),
    id: z.uuid(),
    createdAt: z.iso.datetime(),
    schemaVersion: z.number().int().min(1).max(MAX_READABLE_DATABASE_VERSION),
    albumCount: z.number().int().nonnegative(),
    trackCount: z.number().int().nonnegative(),
    deletedTrackCount: z.number().int().nonnegative(),
    files: z.array(fileSchema).min(1).max(100000),
    missingFiles: z.array(relativeSchema).max(100000),
  })
  .strict()
  .superRefine((value, context) => {
    const paths = value.files.map((file) => file.path)
    if (
      !paths.includes(DB) ||
      new Set([...paths, ...value.missingFiles]).size !==
        paths.length + value.missingFiles.length ||
      paths.some((file) => file === BACKUP_MANIFEST || SIDECARS.includes(file))
    )
      context.addIssue({
        code: 'custom',
        message: 'バックアップのファイル一覧が不正です。',
      })
  })
export type BackupManifest = z.infer<typeof manifestSchema>
type BackupFile = z.infer<typeof fileSchema>

export class BackupTask {
  readonly controller = new AbortController()
  private lastSent = 0
  progress: BackupProgress
  constructor(
    operation: BackupProgress['operation'],
    private readonly notify: (progress: BackupProgress) => void,
  ) {
    this.progress = {
      id: randomUUID(),
      operation,
      phase: 'preparing',
      completedFiles: 0,
      totalFiles: 0,
      copiedBytes: 0,
      totalBytes: 0,
      currentFile: null,
      canCancel: true,
    }
  }
  get signal(): AbortSignal {
    return this.controller.signal
  }
  check(): void {
    this.signal.throwIfAborted()
  }
  update(values: Partial<BackupProgress>, force = false): void {
    const changed = values.phase && values.phase !== this.progress.phase
    this.progress = { ...this.progress, ...values }
    if (force || changed || Date.now() - this.lastSent >= 75) {
      this.lastSent = Date.now()
      this.notify({ ...this.progress })
    }
  }
  cancel(): boolean {
    if (this.signal.aborted) return true
    if (!this.progress.canCancel) return false
    this.controller.abort()
    this.update({ phase: 'cancelling', canCancel: false }, true)
    return true
  }
}

export function backupInfo(
  manifest: BackupManifest,
  root: string,
  id = manifest.id,
): BackupInfo {
  return {
    id,
    path: root,
    createdAt: manifest.createdAt,
    albumCount: manifest.albumCount,
    trackCount: manifest.trackCount,
    deletedTrackCount: manifest.deletedTrackCount,
    fileCount: manifest.files.length,
    totalBytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0),
    missingFiles: manifest.missingFiles.length,
  }
}
function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  )
}
function disjoint(a: string, b: string): void {
  if (contains(a, b) || contains(b, a))
    throw new Error(
      'ライブラリの保存先と重ならないフォルダを選択してください。',
    )
}
async function directory(input: string): Promise<string> {
  if ((await lstat(input)).isSymbolicLink())
    throw new Error('シンボリックリンクのフォルダは使用できません。')
  const root = await realpath(input)
  if (!(await lstat(root)).isDirectory())
    throw new Error('フォルダを選択してください。')
  return root
}
function checkDatabase(db: Database.Database): void {
  db.pragma('trusted_schema = OFF')
  const version = db.pragma('user_version', { simple: true }) as number
  if (version < 1 || version > MAX_READABLE_DATABASE_VERSION)
    throw new Error('対応していないバージョンのバックアップです。')
  if (
    db.pragma('quick_check', { simple: true }) !== 'ok' ||
    (db.pragma('foreign_key_check') as unknown[]).length
  )
    throw new Error('バックアップの管理情報が破損しています。')
  const tables = new Set(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[]
    ).map((row) => row.name),
  )
  for (const name of ['albums', 'tracks', 'settings'])
    if (!tables.has(name))
      throw new Error('Dance Music Libraryのバックアップではありません。')
  for (const [table, column, folder] of [
    ['albums', 'folder_path', true],
    ['albums', 'cover_path', false],
    ['albums', 'back_cover_path', false],
    ['tracks', 'file_path', false],
    ...(tables.has('import_sources')
      ? [['import_sources', 'folder_path', true] as const]
      : []),
    ...(tables.has('imported_files')
      ? [['imported_files', 'file_path', false] as const]
      : []),
  ] as const) {
    for (const row of db
      .prepare(
        `SELECT ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`,
      )
      .all() as { value: unknown }[]) {
      if (typeof row.value !== 'string' || !validRelative(row.value, folder))
        throw new Error('管理情報に不正な保存先が含まれています。')
    }
  }
}
function standaloneDatabase(file: string): void {
  const snapshot = new Database(file, { fileMustExist: true })
  try {
    if (snapshot.pragma('journal_mode = DELETE', { simple: true }) !== 'delete')
      throw new Error('独立したバックアップDBを作成できませんでした。')
  } finally {
    snapshot.close()
  }
}
async function requireStandaloneDatabase(root: string): Promise<void> {
  const handle = await open(
    await safePath(root, DB),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  )
  try {
    const header = Buffer.alloc(20)
    await handle.read(header, 0, 20, 0)
    if (header[18] !== 1 || header[19] !== 1)
      throw new Error(
        'バックアップのDBが独立した形式ではありません。別のバックアップを選択してください。',
      )
  } finally {
    await handle.close()
  }
}
function counts(db: Database.Database) {
  const albumCount = (
    db.prepare('SELECT COUNT(*) AS n FROM albums').get() as { n: number }
  ).n
  const hasDeleted = (
    db.pragma('table_info(tracks)') as { name: string }[]
  ).some((column) => column.name === 'deleted_at')
  const deletedTrackCount = hasDeleted
    ? (
        db
          .prepare(
            'SELECT COUNT(*) AS n FROM tracks WHERE deleted_at IS NOT NULL',
          )
          .get() as { n: number }
      ).n
    : 0
  const all = (
    db.prepare('SELECT COUNT(*) AS n FROM tracks').get() as { n: number }
  ).n
  return { albumCount, trackCount: all - deletedTrackCount, deletedTrackCount }
}
function references(db: Database.Database): string[] {
  return [
    ...new Set([
      ...(
        db.prepare('SELECT file_path AS value FROM tracks').all() as {
          value: string
        }[]
      ).map((row) => row.value),
      ...(
        db
          .prepare(
            'SELECT cover_path AS value FROM albums WHERE cover_path IS NOT NULL UNION SELECT back_cover_path AS value FROM albums WHERE back_cover_path IS NOT NULL',
          )
          .all() as { value: string }[]
      ).map((row) => row.value),
    ]),
  ]
}
async function inventory(
  root: string,
  task: BackupTask,
): Promise<{ path: string; bytes: number }[]> {
  const files: { path: string; bytes: number }[] = []
  async function visit(relative: string) {
    task.check()
    const folder = relative ? await safePath(root, relative) : root
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      task.check()
      if (!relative && (entry.name === DB || SIDECARS.includes(entry.name)))
        continue
      if (entry.name === '.dance-imports') continue
      if (!relative && entry.name === BACKUP_MANIFEST)
        throw new Error(
          'ライブラリ内にバックアップ用の管理ファイルがあります。保存先を確認してください。',
        )
      const name = relative ? `${relative}/${entry.name}` : entry.name
      if (!validRelative(name) || entry.isSymbolicLink())
        throw new Error('ライブラリ内に安全でないファイルパスがあります。')
      const file = await safePath(root, name)
      if (entry.isDirectory()) await visit(name)
      else if (entry.isFile())
        files.push({ path: name, bytes: (await lstat(file)).size })
      else throw new Error('バックアップできない種類のファイルがあります。')
    }
  }
  await visit('')
  return files.sort((a, b) => a.path.localeCompare(b.path))
}
async function entry(
  root: string,
  relative: string,
  task: BackupTask,
): Promise<BackupFile> {
  task.check()
  const file = await safePath(root, relative)
  const before = await lstat(file)
  if (!before.isFile())
    throw new Error('バックアップのファイル形式が不正です。')
  const sha256 = await hashFile(file, task.signal)
  const after = await lstat(file)
  if (
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.ino !== after.ino
  )
    throw new Error('処理中にファイルが変更されました。やり直してください。')
  return { path: relative, bytes: after.size, sha256 }
}
async function space(parent: string, bytes: number) {
  const info = await statfs(parent)
  if (info.bavail * info.bsize < bytes + 1024 * 1024)
    throw new Error(
      '保存先の空き容量が不足しています。空き容量を確保してください。',
    )
}
async function writeManifest(
  root: string,
  manifest: BackupManifest,
): Promise<void> {
  const contents = JSON.stringify(manifest, null, 2)
  if (Buffer.byteLength(contents) > 32 * 1024 * 1024)
    throw new Error('バックアップの管理情報が大きすぎます。')
  await writeFile(path.join(root, BACKUP_MANIFEST), contents, {
    flag: 'wx',
    mode: 0o600,
  })
}
function manifest(
  db: Database.Database,
  files: BackupFile[],
  createdAt = new Date().toISOString(),
): BackupManifest {
  const paths = new Set(files.map((file) => file.path))
  return manifestSchema.parse({
    format: 'dance-music-library-backup',
    version: 1,
    id: randomUUID(),
    createdAt,
    schemaVersion: db.pragma('user_version', { simple: true }),
    ...counts(db),
    files,
    missingFiles: references(db).filter((relative) => !paths.has(relative)),
  })
}
function backupName(prefix: string): string {
  return `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}`
}

export async function createLibraryBackup(
  root: string,
  db: Database.Database,
  parentInput: string,
  task: BackupTask,
): Promise<BackupInfo> {
  root = await directory(root)
  await validateDatabaseFiles(root)
  checkDatabase(db)
  const parent = await directory(parentInput)
  const destination = path.join(parent, backupName('DanceMusicLibrary-Backup'))
  disjoint(root, destination)
  const items = await inventory(root, task)
  await space(
    parent,
    items.reduce((sum, item) => sum + item.bytes, 0) +
      (await lstat(path.join(root, DB))).size,
  )
  const work = await mkdtemp(path.join(parent, '.dance-backup-'))
  try {
    task.check()
    await db.backup(path.join(work, DB))
    standaloneDatabase(path.join(work, DB))
    const files: BackupFile[] = [await entry(work, DB, task)]
    task.update(
      {
        phase: 'copying',
        totalFiles: items.length + 1,
        completedFiles: 1,
        totalBytes: items.reduce(
          (sum, item) => sum + item.bytes,
          files[0].bytes,
        ),
        copiedBytes: files[0].bytes,
      },
      true,
    )
    for (const item of items) {
      task.check()
      task.update({ currentFile: path.basename(item.path) })
      const file = await safePath(root, item.path)
      const target = path.join(work, item.path)
      await mkdir(path.dirname(target), { recursive: true })
      const sha256 = await copyAndHash(file, target, task.signal, (bytes) =>
        task.update({ copiedBytes: task.progress.copiedBytes + bytes }),
      )
      files.push({ path: item.path, bytes: (await lstat(target)).size, sha256 })
      task.update({ completedFiles: files.length })
    }
    task.update({ phase: 'verifying', completedFiles: 0 }, true)
    for (const file of files) {
      task.update({ currentFile: path.basename(file.path) })
      if ((await entry(work, file.path, task)).sha256 !== file.sha256)
        throw new Error('バックアップのコピーを確認できませんでした。')
      task.update({ completedFiles: task.progress.completedFiles + 1 })
    }
    const saved = manifest(db, files)
    await writeManifest(work, saved)
    task.check()
    task.update(
      { phase: 'switching', canCancel: false, currentFile: null },
      true,
    )
    if (await exists(destination))
      throw new Error('同名の保存先があります。やり直してください。')
    await rename(work, destination)
    return backupInfo(saved, destination)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

async function readJson(
  root: string,
  name: string,
  maxBytes: number,
): Promise<unknown> {
  const file = await safePath(root, name)
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes)
      throw new Error('管理ファイルのサイズまたは種類が不正です。')
    return JSON.parse(await handle.readFile('utf8'))
  } finally {
    await handle.close()
  }
}
export function manifestDigest(value: BackupManifest): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
export async function inspectLibraryBackup(
  input: string,
  currentRoot: string,
  task: BackupTask,
): Promise<{ root: string; manifest: BackupManifest }> {
  const root = await directory(input)
  disjoint(await directory(currentRoot), root)
  task.check()
  let saved: BackupManifest
  try {
    saved = manifestSchema.parse(
      await readJson(root, BACKUP_MANIFEST, 32 * 1024 * 1024),
    )
  } catch {
    throw new Error(
      'このフォルダは対応するバックアップではありません。バックアップのフォルダを選択してください。',
    )
  }
  for (const name of SIDECARS)
    if (await exists(path.join(root, name)))
      throw new Error(
        'バックアップにSQLiteの作業ファイルが含まれています。別のバックアップを選択してください。',
      )
  await validateDatabaseFiles(root)
  const dbFile = saved.files.find((file) => file.path === DB)!
  const actual = await entry(root, DB, task)
  if (actual.bytes !== dbFile.bytes || actual.sha256 !== dbFile.sha256)
    throw new Error('バックアップの管理情報が変更・破損しています。')
  await requireStandaloneDatabase(root)
  const db = new Database(await safePath(root, DB), {
    readonly: true,
    fileMustExist: true,
  })
  try {
    checkDatabase(db)
    if (
      db.pragma('user_version', { simple: true }) !== saved.schemaVersion ||
      JSON.stringify(counts(db)) !==
        JSON.stringify({
          albumCount: saved.albumCount,
          trackCount: saved.trackCount,
          deletedTrackCount: saved.deletedTrackCount,
        })
    )
      throw new Error('バックアップの件数またはバージョン情報が一致しません。')
    const listed = new Set([
      ...saved.files.map((file) => file.path),
      ...saved.missingFiles,
    ])
    if (references(db).some((relative) => !listed.has(relative)))
      throw new Error('バックアップに必要なファイル情報が不足しています。')
  } finally {
    db.close()
  }
  task.update(
    {
      totalFiles: saved.files.length,
      totalBytes: saved.files.reduce((sum, file) => sum + file.bytes, 0),
    },
    true,
  )
  for (const file of saved.files) {
    task.check()
    const actual = await lstat(await safePath(root, file.path))
    if (!actual.isFile() || actual.size !== file.bytes)
      throw new Error(
        `${path.basename(file.path)} が見つからないか破損しています。`,
      )
  }
  task.check()
  return { root, manifest: saved }
}

export async function prepareBackupRestore(
  source: string,
  saved: BackupManifest,
  currentRoot: string,
  task: BackupTask,
): Promise<{ stage: string; warnings: string[] }> {
  const checked = await inspectLibraryBackup(source, currentRoot, task)
  if (manifestDigest(checked.manifest) !== manifestDigest(saved))
    throw new Error(
      '選択後にバックアップが変更されました。選び直してください。',
    )
  const parent = path.dirname(await realpath(currentRoot))
  await space(
    parent,
    checked.manifest.files.reduce((sum, file) => sum + file.bytes, 0),
  )
  const stage = await mkdtemp(path.join(parent, '.dance-restore-stage-'))
  try {
    task.update({ phase: 'copying', completedFiles: 0, copiedBytes: 0 }, true)
    for (const file of saved.files) {
      task.check()
      task.update({ currentFile: path.basename(file.path) })
      const target = path.join(stage, file.path)
      await mkdir(path.dirname(target), { recursive: true })
      const hash = await copyAndHash(
        await safePath(checked.root, file.path),
        target,
        task.signal,
        (bytes) =>
          task.update({ copiedBytes: task.progress.copiedBytes + bytes }),
      )
      if (hash !== file.sha256 || (await lstat(target)).size !== file.bytes)
        throw new Error(
          `${path.basename(file.path)} の内容が変更・破損しています。`,
        )
      task.update({ completedFiles: task.progress.completedFiles + 1 })
    }
    task.update({ phase: 'verifying', completedFiles: 0 }, true)
    for (const file of saved.files) {
      task.update({ currentFile: path.basename(file.path) })
      if ((await entry(stage, file.path, task)).sha256 !== file.sha256)
        throw new Error('復元用コピーの検証に失敗しました。')
      task.update({ completedFiles: task.progress.completedFiles + 1 })
    }
    let db: Database.Database | null = openDatabase(path.join(stage, DB))
    let warnings: string[]
    try {
      checkDatabase(db)
      const repository = new LibraryRepository(db)
      const scanned = await scanLibrary(
        stage,
        new Set(repository.allFilePaths()),
        {
          signal: task.signal,
          onMetadata: (file) => task.update({ currentFile: file }),
        },
      )
      repository.importScan(scanned.albums)
      warnings = scanned.warnings
      repository.list()
      repository.queue()
      repository.playlists()
      repository.groups()
      db.pragma('wal_checkpoint(TRUNCATE)')
      db.close()
      db = null
    } finally {
      db?.close()
    }
    task.check()
    return { stage, warnings }
  } catch (error) {
    await rm(stage, { recursive: true, force: true })
    throw error
  }
}

export async function prepareRecovery(
  root: string,
  db: Database.Database,
  task: BackupTask,
): Promise<BackupManifest> {
  root = await directory(root)
  await validateDatabaseFiles(root)
  checkDatabase(db)
  const items = await inventory(root, task)
  const files: BackupFile[] = []
  task.update(
    {
      phase: 'protecting',
      totalFiles: items.length + 1,
      completedFiles: 0,
      currentFile: null,
    },
    true,
  )
  for (const item of items) {
    task.check()
    task.update({ currentFile: path.basename(item.path) })
    files.push(await entry(root, item.path, task))
    task.update({ completedFiles: files.length })
  }
  // The stable database hash is filled in after closing the live connection.
  return manifest(db, [
    { path: DB, bytes: 0, sha256: '0'.repeat(64) },
    ...files,
  ])
}

const journalSchema = z
  .object({
    root: z.string(),
    stage: z.string().regex(/^\.dance-restore-stage-[a-zA-Z0-9_-]+$/),
    recovery: z
      .string()
      .regex(/^DanceMusicLibrary-BeforeRestore-[a-zA-Z0-9_-]+$/),
    addedManifest: z.boolean(),
  })
  .strict()
async function journalPath(
  root: string,
): Promise<{ parent: string; file: string }> {
  const parent = await realpath(path.dirname(root))
  return { parent, file: path.join(parent, RESTORE_JOURNAL) }
}
export async function beginRestoreSwap(
  root: string,
  stage: string,
  saved: BackupManifest | null,
  task: BackupTask,
  close: () => void,
): Promise<{ id: string; path: string; isBackup: boolean }> {
  root = await directory(root)
  const { parent, file } = await journalPath(root)
  const recovery = path.join(
    parent,
    backupName('DanceMusicLibrary-BeforeRestore'),
  )
  const record = journalSchema.parse({
    root: path.basename(root),
    stage: path.basename(stage),
    recovery: path.basename(recovery),
    addedManifest: saved !== null,
  })
  task.check()
  task.update({ phase: 'switching', canCancel: false, currentFile: null }, true)
  const temporaryJournal = `${file}.tmp-${randomUUID()}`
  try {
    await writeFile(temporaryJournal, JSON.stringify(record), {
      flag: 'wx',
      mode: 0o600,
    })
    await link(temporaryJournal, file)
  } finally {
    await rm(temporaryJournal, { force: true })
  }
  close()
  if (saved) {
    standaloneDatabase(path.join(root, DB))
    saved.files[0] = await entry(root, DB, task)
  }
  await rename(root, recovery)
  if (saved) await writeManifest(recovery, saved)
  await rename(stage, root)
  return {
    id: saved?.id ?? randomUUID(),
    path: recovery,
    isBackup: saved !== null,
  }
}
export async function finishRestoreSwap(root: string): Promise<void> {
  const { file } = await journalPath(root)
  await rm(file)
}

// Recover a process interruption between the two directory renames. The old
// library is kept until the replacement has been opened successfully.
export async function recoverInterruptedRestore(
  root: string,
  rollback = false,
  expectedStage?: string,
): Promise<void> {
  const { parent, file } = await journalPath(root)
  if (!(await exists(file))) return
  const record = journalSchema.parse(
    await readJson(parent, RESTORE_JOURNAL, 8192),
  )
  if (expectedStage && record.stage !== path.basename(expectedStage))
    throw new Error(
      '別の復元処理の一時情報があります。データを保持して中断しました。',
    )
  if (record.root !== path.basename(root))
    throw new Error('復元の一時情報が一致しません。保存先を確認してください。')
  const stage = path.join(parent, record.stage)
  const recovery = path.join(parent, record.recovery)
  const hasRoot = await exists(root)
  const hasRecovery = await exists(recovery)
  if (!hasRoot || (rollback && hasRecovery)) {
    if (!hasRecovery)
      throw new Error(
        '復元前のデータを確認できません。復元用の一時フォルダを保持しています。',
      )
    await directory(recovery)
    if (hasRoot) {
      if (await exists(stage))
        throw new Error(
          '復元用フォルダが変更されています。データを保持して中断しました。',
        )
      await rename(root, stage)
    }
    await rename(recovery, root)
    if (
      record.addedManifest &&
      (await exists(path.join(root, BACKUP_MANIFEST)))
    )
      await rm(path.join(root, BACKUP_MANIFEST))
  } else await directory(root)
  if (await exists(stage)) {
    await directory(stage)
    await rm(stage, { recursive: true, force: true })
  }
  await rm(file)
}
