import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { realpath, stat, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { openDatabase } from '../database'
import { LibraryRepository } from '../repositories/library'
import { safePath, validateDatabaseFiles } from './paths'
import { scanLibrary } from './scanner'
import type { LibrarySnapshot } from '../../../shared/types'
import { prepareAudioImport, type PreparedImport } from './importer'
import { ImportTask, isImportAborted } from './import-task'
import type { ImportProgress } from '../../../shared/import'
import {
  albumDetailsSchema,
  idSchema,
  trackDetailsSchema,
  coverAdjustmentSchema,
  queueSchema,
  playlistDetailsSchema,
  playlistQueueModeSchema,
} from '../../../shared/validation'
import type { AlbumDetails, TrackDetails } from '../../../shared/types'
import type { CoverAdjustment } from '../../../shared/cover'
import type { QueueEntry } from '../../../shared/queue'
import type {
  PlaylistDetails,
  PlaylistQueueMode,
} from '../../../shared/playlists'

export class LibraryService {
  private db: Database.Database | null = null
  private repository: LibraryRepository | null = null
  private root = ''
  private token = ''
  private busy = false
  private warnings: string[] = []
  private importTask: ImportTask | null = null
  private importFinished: Promise<void> | null = null
  private importListeners = new Set<(progress: ImportProgress | null) => void>()

  getImportProgress(): ImportProgress | null {
    return this.importTask ? { ...this.importTask.progress } : null
  }

  onImportProgress(
    listener: (progress: ImportProgress | null) => void,
  ): () => void {
    this.importListeners.add(listener)
    return () => {
      this.importListeners.delete(listener)
    }
  }

  private reportImport(progress: ImportProgress | null): void {
    for (const listener of this.importListeners)
      listener(progress ? { ...progress } : null)
  }

  cancelImport(id: string): boolean {
    return this.importTask?.progress.id === id
      ? this.importTask.cancel()
      : false
  }

  async stopImport(): Promise<void> {
    this.importTask?.cancel()
    await this.importFinished
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('読み込み中です。完了までお待ちください。')
    this.busy = true
    try {
      return await operation()
    } finally {
      this.busy = false
    }
  }

  async open(folder: string): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      const root = await realpath(folder)
      if (!(await stat(root)).isDirectory())
        throw new Error('フォルダを選択してください。')
      if (this.root === root && this.db) return this.scan()
      await validateDatabaseFiles(root)
      const db = openDatabase(path.join(root, 'library.sqlite'))
      const repository = new LibraryRepository(db)
      try {
        const paths = new Set(repository.allFilePaths())
        const result = await scanLibrary(root, paths)
        repository.importScan(result.albums)
        this.db?.close()
        this.db = db
        this.repository = repository
        this.root = root
        this.token = randomUUID()
        this.warnings = result.warnings
        return this.snapshot()
      } catch (error) {
        db.close()
        throw error
      }
    })
  }

  private async scan(): Promise<LibrarySnapshot> {
    const repository = this.requireRepository()
    const paths = new Set(repository.allFilePaths())
    const result = await scanLibrary(this.root, paths)
    repository.importScan(result.albums)
    this.warnings = result.warnings
    return this.snapshot()
  }

  rescan(): Promise<LibrarySnapshot> {
    return this.exclusive(() => this.scan())
  }

  updateAlbum(id: number, details: AlbumDetails): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      this.requireRepository().updateAlbum(
        idSchema.parse(id),
        albumDetailsSchema.parse(details),
      )
      return this.snapshot()
    })
  }

  updateTrack(id: number, details: TrackDetails): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      this.requireRepository().updateTrack(
        idSchema.parse(id),
        trackDetailsSchema.parse(details),
      )
      return this.snapshot()
    })
  }

  savePlaylist(
    id: number | null,
    details: PlaylistDetails,
  ): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      this.requireRepository().savePlaylist(
        id === null ? null : idSchema.parse(id),
        playlistDetailsSchema.parse(details),
      )
      return this.snapshot()
    })
  }

  deletePlaylist(id: number): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      this.requireRepository().deletePlaylist(idSchema.parse(id))
      return this.snapshot()
    })
  }

  queuePlaylist(id: number, mode: PlaylistQueueMode): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      this.requireRepository().queuePlaylist(
        idSchema.parse(id),
        playlistQueueModeSchema.parse(mode),
      )
      return this.snapshot()
    })
  }

  saveQueue(entries: QueueEntry[]): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      this.requireRepository().saveQueue(queueSchema.parse(entries))
      return this.snapshot()
    })
  }

  deleteTrack(id: number): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      this.requireRepository().deleteTrack(idSchema.parse(id))
      return this.snapshot()
    })
  }

  restoreTrack(id: number): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      const repository = this.requireRepository()
      const track = repository.track(idSchema.parse(id))
      if (!track?.deletedAt) throw new Error('復元する曲が見つかりません。')
      let missing = false
      try {
        missing = !(
          await stat(await safePath(this.root, track.filePath))
        ).isFile()
      } catch (error) {
        if (
          !['ENOENT', 'ENOTDIR'].includes(
            (error as NodeJS.ErrnoException).code ?? '',
          )
        )
          throw error
        missing = true
      }
      repository.restoreTrack(id, missing)
      return this.snapshot()
    })
  }

  async importAudio(
    selectedPaths: string[],
    albumId?: number,
  ): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      const repository = this.requireRepository()
      const target =
        albumId === undefined
          ? undefined
          : repository.importTarget(idSchema.parse(albumId))
      if (albumId !== undefined && !target)
        throw new Error('曲を追加するアルバムが見つかりません。')
      const task = new ImportTask((progress) => this.reportImport(progress))
      this.importTask = task
      let finish!: () => void
      this.importFinished = new Promise<void>((resolve) => {
        finish = resolve
      })
      let prepared: PreparedImport | undefined
      let committed = false
      try {
        task.update({}, true)
        task.check()
        prepared = await prepareAudioImport(
          this.root,
          selectedPaths,
          repository,
          target ?? undefined,
          task,
        )
        await prepared.publish()
        const existingPaths = new Set(repository.allFilePaths())
        const previousAlbum = target
          ? repository.list().find((album) => album.id === target.id)
          : undefined
        let nextNumber = Math.max(
          0,
          ...[
            ...(previousAlbum?.tracks ?? []),
            ...(previousAlbum?.deletedTracks ?? []),
          ].map((track) => track.trackNumber),
        )
        const totalToAnalyze = new Set(
          prepared.files
            .map((file) => file.filePath)
            .filter((file) => !existingPaths.has(file)),
        ).size
        task.update(
          { phase: 'analyzing', currentFile: null, totalToAnalyze },
          true,
        )
        task.check()
        const result = await scanLibrary(this.root, existingPaths, {
          signal: task.signal,
          onMetadata: (file, done) =>
            task.update({
              currentFile: file,
              analyzedFiles: task.progress.analyzedFiles + (done ? 1 : 0),
              totalToAnalyze: Math.max(
                task.progress.totalToAnalyze,
                task.progress.analyzedFiles + 1,
              ),
            }),
        })
        for (const album of result.albums) {
          album.title = prepared.titles.get(album.folderPath) ?? album.title
          for (const track of album.tracks) {
            if (
              target &&
              prepared.trackTitles.has(track.filePath) &&
              !existingPaths.has(track.filePath)
            )
              track.trackNumber = ++nextNumber
            if (
              track.title ===
              path.basename(track.filePath, path.extname(track.filePath))
            ) {
              track.title =
                prepared.trackTitles.get(track.filePath) ?? track.title
            }
          }
        }
        task.check()
        task.update(
          { phase: 'committing', currentFile: null, canCancel: false },
          true,
        )
        repository.commitImport(result.albums, prepared.sources, prepared.files)
        committed = true
        this.warnings = [...prepared.warnings, ...result.warnings]
        const snapshot = this.snapshot()
        snapshot.importSummary = {
          imported: prepared.imported,
          skipped: prepared.skipped,
        }
        return snapshot
      } catch (error) {
        task.update({ canCancel: false }, true)
        if (prepared && !committed) await prepared.rollback()
        if (isImportAborted(error, task.signal)) {
          const snapshot = this.snapshot()
          snapshot.importSummary = { imported: 0, skipped: 0, cancelled: true }
          return snapshot
        }
        throw error
      } finally {
        try {
          await prepared?.cleanup()
        } finally {
          this.importTask = null
          this.importFinished = null
          finish()
          this.reportImport(null)
        }
      }
    })
  }

  snapshot(): LibrarySnapshot {
    const albums = this.requireRepository().list()
    const missing = albums
      .flatMap((a) => a.tracks)
      .filter((t) => t.missing).length
    return {
      root: this.root,
      token: this.token,
      albums,
      queue: this.requireRepository().queue(),
      playlists: this.requireRepository().playlists(),
      warnings: [
        ...this.warnings,
        ...(missing
          ? [
              `${missing}曲の音楽ファイルが見つかりません。登録情報は保持しています。`,
            ]
          : []),
      ],
    }
  }

  async albumDirectory(id: number): Promise<string> {
    id = idSchema.parse(id)
    const album = this.snapshot().albums.find((item) => item.id === id)
    if (!album) throw new Error('アルバムが見つかりません。')
    const directory = await safePath(this.root, album.folderPath)
    if (!(await stat(directory)).isDirectory())
      throw new Error('保存先フォルダが見つかりません。')
    return directory
  }

  async mediaPath(
    token: string,
    kind: 'track' | 'cover',
    id: number,
    expectedCoverPath?: string,
  ): Promise<string> {
    if (token !== this.token) throw new Error('ライブラリが切り替わりました。')
    const repository = this.requireRepository()
    const relative =
      kind === 'track' ? repository.trackPath(id) : repository.coverPath(id)
    if (!relative) throw new Error('ファイルが登録されていません。')
    if (
      expectedCoverPath !== undefined &&
      (kind !== 'cover' || relative !== expectedCoverPath)
    )
      throw new Error('画像が変更されています。')
    const file = await safePath(this.root, relative)
    if (!(await stat(file)).isFile())
      throw new Error('ファイルが見つかりません。')
    return file
  }

  adjustCover(
    id: number,
    adjustment: CoverAdjustment,
    expectedCoverPath: string,
  ): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      id = idSchema.parse(id)
      const parsed = coverAdjustmentSchema.parse(adjustment)
      await this.mediaPath(this.token, 'cover', id)
      this.requireRepository().adjustCover(id, parsed, expectedCoverPath)
      return this.snapshot()
    })
  }

  async importCover(
    id: number,
    png: Uint8Array,
    expectedToken: string,
  ): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      if (expectedToken !== this.token)
        throw new Error(
          'ライブラリが切り替わりました。画像を選び直してください。',
        )
      const repository = this.requireRepository()
      if (!repository.hasAlbum(id)) throw new Error('CDが見つかりません。')
      const relativeDir = '.dance-covers'
      await mkdir(path.join(this.root, relativeDir), { recursive: true })
      const directory = await safePath(this.root, relativeDir)
      const name = `${randomUUID()}.png`
      // O_EXCL prevents an existing file (including a symlink) from being overwritten.
      await writeFile(path.join(directory, name), png, {
        flag: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        mode: 0o600,
      })
      repository.setCover(id, `${relativeDir}/${name}`)
      return this.snapshot()
    })
  }

  private requireRepository(): LibraryRepository {
    if (!this.repository)
      throw new Error('ライブラリフォルダを選択してください。')
    return this.repository
  }

  close(): void {
    this.db?.close()
    this.db = null
    this.repository = null
  }
}
