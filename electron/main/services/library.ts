import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { realpath, stat, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { openDatabase } from '../database'
import { LibraryRepository } from '../repositories/library'
import { safePath, validateDatabaseFiles } from './paths'
import { scanLibrary } from './scanner'
import {
  purgeAlbumCopies,
  purgeTrackCopy,
  recoverMediaPurge,
} from './track-purge'
import type {
  LibrarySnapshot,
  PurgeDeletedTracksResult,
} from '../../../shared/types'
import {
  discoverAudioImport,
  hashFile,
  prepareAudioImport,
  sourceKey,
  type PreparedImport,
} from './importer'
import { ImportTask, isImportAborted } from './import-task'
import {
  audioZipTitle,
  extractAudioZip,
  inspectAlbumZip,
  selectedZip,
  type AlbumZip,
} from './audio-zip'
import {
  extractPortableAlbum,
  withPortableAlbum,
} from './portable-album-transfer'
import {
  PortableRecoveryError,
  portableRecoveryState,
  recoverInterruptedPortableRecovery,
  restorePortableAlbum,
} from './portable-album-recovery'
import type {
  PortableAlbumLink,
  PortableAlbumLinkRequest,
  PortableAlbumOffer,
  PortableAlbumTransfer,
} from '../../../shared/portable-album-transfer'
import type { AudioImportDraft, ImportProgress } from '../../../shared/import'
import type {
  BackupInfo,
  BackupProgress,
  RestoreResult,
} from '../../../shared/backup'
import {
  BackupTask,
  createLibraryBackup,
  inspectLibraryBackup,
  backupInfo,
  prepareBackupRestore,
  prepareRecovery,
  beginRestoreSwap,
  finishRestoreSwap,
  recoverInterruptedRestore,
  type BackupManifest,
} from './backup'
import {
  albumDanceStyleSchema,
  albumDetailsSchema,
  idSchema,
  trackDetailsSchema,
  coverAdjustmentSchema,
  queueSchema,
  playlistDetailsSchema,
  playlistQueueModeSchema,
  importAlbumNamesSchema,
  groupDetailsSchema,
} from '../../../shared/validation'
import { trackDanceMetadataPatch } from '../../../shared/tags'
import type { AlbumDetails, TrackDetails } from '../../../shared/types'
import type { CoverAdjustment } from '../../../shared/cover'
import type { QueueEntry } from '../../../shared/queue'
import type {
  PlaylistDetails,
  PlaylistQueueMode,
} from '../../../shared/playlists'
import type { AlbumGroupDetails } from '../../../shared/groups'
import {
  planAlbumTrackCsv,
  writeAlbumTrackCsv,
} from '../../../shared/album-track-csv'

const pendingPurgeWarning =
  '完全削除の処理が保留中です。保存先へのアクセスを確認し、再読み込みしてください。'
const portableZipShelfOnly =
  'Portable版から書き出したアルバムZIPはCD棚の「音源を取り込む」から選んでください。'
type AlbumZipImport = AlbumZip & { title: string; signal?: AbortSignal }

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
  private audioImportDraft: {
    draft: AudioImportDraft
    token: string
    paths: string[]
    folders: string[]
    archive?: AlbumZip
  } | null = null

  private backupTask: BackupTask | null = null
  private backupFinished: Promise<void> | null = null
  private backupListeners = new Set<(progress: BackupProgress | null) => void>()
  private backupLocations = new Map<string, string>()
  private selectedBackup: {
    id: string
    root: string
    source: string
    token: string
    manifest: BackupManifest
  } | null = null

  getBackupProgress(): BackupProgress | null {
    return this.backupTask ? { ...this.backupTask.progress } : null
  }
  onBackupProgress(
    listener: (progress: BackupProgress | null) => void,
  ): () => void {
    this.backupListeners.add(listener)
    return () => {
      this.backupListeners.delete(listener)
    }
  }
  cancelBackup(id: string): boolean {
    return this.backupTask?.progress.id === id
      ? this.backupTask.cancel()
      : false
  }
  async stopBackup(): Promise<void> {
    this.backupTask?.cancel()
    await this.backupFinished
  }
  private async backupOperation<T>(
    operation: BackupProgress['operation'],
    action: (task: BackupTask) => Promise<T>,
  ): Promise<T | null> {
    return this.exclusive(async () => {
      const notify = (progress: BackupProgress | null) => {
        for (const listener of this.backupListeners)
          listener(progress ? { ...progress } : null)
      }
      const task = new BackupTask(operation, notify)
      this.backupTask = task
      let finish!: () => void
      this.backupFinished = new Promise<void>((resolve) => {
        finish = resolve
      })
      try {
        task.update({}, true)
        task.check()
        return await action(task)
      } catch (error) {
        if (isImportAborted(error, task.signal)) return null
        throw error
      } finally {
        this.backupTask = null
        this.backupFinished = null
        finish()
        notify(null)
      }
    })
  }
  createBackup(parent: string): Promise<BackupInfo | null> {
    return this.backupOperation('backup', async (task) => {
      await recoverMediaPurge(this.root, this.requireRepository())
      const saved = await createLibraryBackup(this.root, this.db!, parent, task)
      this.backupLocations.set(saved.id, saved.path)
      return saved
    })
  }
  inspectBackup(
    source: string,
    rootOverride?: string,
  ): Promise<BackupInfo | null> {
    return this.backupOperation('inspect', async (task) => {
      this.selectedBackup = null
      const root = this.root || rootOverride
      if (!root) throw new Error('ライブラリの保存先が不明です。')
      const checked = await inspectLibraryBackup(source, root, task)
      const id = randomUUID()
      this.selectedBackup = {
        id,
        root: await realpath(root),
        source: checked.root,
        manifest: checked.manifest,
        token: this.token,
      }
      return backupInfo(checked.manifest, checked.root, id)
    })
  }
  async backupDirectory(id: string): Promise<string> {
    const location = this.backupLocations.get(id)
    if (!location) throw new Error('バックアップの保存先が見つかりません。')
    if (!(await stat(await safePath(location, '.'))).isDirectory())
      throw new Error('保存先が見つかりません。')
    if ((await realpath(location)) !== location)
      throw new Error('保存先が変更されています。')
    return location
  }
  restoreBackup(id: string): Promise<RestoreResult | null> {
    return this.backupOperation('restore', async (task) => {
      const chosen = this.selectedBackup
      if (!chosen || chosen.id !== id || chosen.token !== this.token)
        throw new Error('復元するバックアップを選び直してください。')
      const root = chosen.root
      const wasOpen = this.db !== null
      if (this.repository) await recoverMediaPurge(this.root, this.repository)
      const oldToken = this.token
      const oldWarnings = this.warnings
      const prepared = await prepareBackupRestore(
        chosen.source,
        chosen.manifest,
        root,
        task,
      )
      let cleanup = true
      try {
        const recoveryManifest = this.db
          ? await prepareRecovery(root, this.db, task)
          : null
        task.check()
        try {
          const recovery = await beginRestoreSwap(
            root,
            prepared.stage,
            recoveryManifest,
            task,
            () => {
              this.db?.pragma('wal_checkpoint(TRUNCATE)')
              this.close()
            },
          )
          this.db = openDatabase(path.join(root, 'library.sqlite'))
          this.repository = new LibraryRepository(this.db)
          this.root = root
          this.token = randomUUID()
          this.warnings = prepared.warnings
          const snapshot = this.snapshot()
          await finishRestoreSwap(root)
          this.selectedBackup = null
          this.backupLocations.set(recovery.id, recovery.path)
          return { library: snapshot, recovery }
        } catch (error) {
          this.close()
          try {
            await recoverInterruptedRestore(root, true, prepared.stage)
            if (wasOpen) {
              this.db = openDatabase(path.join(root, 'library.sqlite'))
              this.repository = new LibraryRepository(this.db)
            }
            this.token = oldToken
            this.warnings = oldWarnings
          } catch {
            cleanup = false
            throw new Error(
              `復元を完了できませんでした。元のデータと一時フォルダを保持しています。保存先を確認してください: ${path.dirname(root)}`,
            )
          }
          throw error
        }
      } finally {
        if (cleanup) await rm(prepared.stage, { recursive: true, force: true })
      }
    })
  }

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
        await recoverInterruptedPortableRecovery(root, repository)
        const purgeWarnings = await this.purgeWarnings(root, repository)
        const paths = new Set(repository.allFilePaths())
        const result = await scanLibrary(root, paths)
        repository.importScan(result.albums)
        this.db?.close()
        this.db = db
        this.repository = repository
        this.root = root
        this.token = randomUUID()
        this.warnings = [...purgeWarnings, ...result.warnings]
        return this.snapshot()
      } catch (error) {
        db.close()
        throw error
      }
    })
  }

  private async scan(): Promise<LibrarySnapshot> {
    const repository = this.requireRepository()
    await recoverInterruptedPortableRecovery(this.root, repository)
    const purgeWarnings = await this.purgeWarnings(this.root, repository)
    const paths = new Set(repository.allFilePaths())
    const result = await scanLibrary(this.root, paths)
    repository.importScan(result.albums)
    this.warnings = [...purgeWarnings, ...result.warnings]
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

  setAlbumDanceStyle(input: unknown): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      const { albumId, token, tracks } = albumDanceStyleSchema.parse(input)
      if (token !== this.token)
        throw new Error(
          'ライブラリが切り替わりました。画面を開き直してください。',
        )
      const repository = this.requireRepository()
      const album = repository.list().find((item) => item.id === albumId)
      if (!album) throw new Error('アルバムが見つかりません。')
      const byId = new Map(album.tracks.map((track) => [track.id, track]))
      const updates = tracks.flatMap((change) => {
        const { id } = change
        const track = byId.get(id)
        if (!track || track.missing)
          throw new Error(
            '選んだ曲が見つかりません。画面を開き直してください。',
          )
        const patch = trackDanceMetadataPatch(track, change)
        if (!patch.tags && patch.bpm === undefined) return []
        const { title, artist, trackNumber, memo } = track
        return [{ id, details: { title, artist, trackNumber, memo, ...patch } }]
      })
      repository.updateTracks(updates)
      return this.snapshot()
    })
  }

  private albumTrackCsvRows(id: number) {
    const album = this.requireRepository()
      .list()
      .find((item) => item.id === id)
    if (!album) throw new Error('アルバムが見つかりません。')
    const rows = album.tracks.map(
      ({ id, filePath, title, artist, trackNumber, bpm, memo, tags }) => ({
        id,
        key: `曲-${createHash('sha256')
          .update(JSON.stringify([this.root, album.id, id, filePath]))
          .digest('hex')}`,
        details: { title, artist, trackNumber, bpm, memo, tags },
      }),
    )
    return { title: album.title, rows }
  }

  exportAlbumTrackCsv(id: number) {
    const { title, rows } = this.albumTrackCsvRows(id)
    return { title, csv: writeAlbumTrackCsv(rows) }
  }

  private planAlbumTrackUpdate(id: number, csv: string) {
    const { rows } = this.albumTrackCsvRows(id)
    const changes = planAlbumTrackCsv(csv, rows)
    const revision = createHash('sha256')
      .update(JSON.stringify([this.token, changes]))
      .digest('hex')
    return { rows, changes, revision }
  }

  previewAlbumTrackCsv(id: number, csv: string) {
    const { changes, revision } = this.planAlbumTrackUpdate(id, csv)
    return { changes, revision }
  }

  applyAlbumTrackCsv(id: number, csv: string, expectedRevision: string) {
    return this.exclusive(async () => {
      const { rows, changes, revision } = this.planAlbumTrackUpdate(id, csv)
      if (revision !== expectedRevision)
        throw new Error(
          '確認後に曲の情報が変わりました。CSVを読み直してください。',
        )
      const ids = new Map(rows.map((row) => [row.key, row.id]))
      this.requireRepository().updateTracks(
        changes.map(({ key, after }) => ({
          id: ids.get(key)!,
          details: after,
        })),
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

  saveGroup(
    id: number | null,
    details: AlbumGroupDetails,
  ): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      const parsed = groupDetailsSchema.safeParse(details)
      if (!parsed.success) throw new Error(parsed.error.issues[0].message)
      this.requireRepository().saveGroup(
        id === null ? null : idSchema.parse(id),
        parsed.data,
      )
      return this.snapshot()
    })
  }

  deleteGroup(id: number): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      this.requireRepository().deleteGroup(idSchema.parse(id))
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

  deleteAlbum(
    id: number,
    trackIds: number[],
    token: string,
  ): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      if (token !== this.token)
        throw new Error(
          'ライブラリが切り替わりました。アルバムを開き直してください。',
        )
      const repository = this.requireRepository()
      await purgeAlbumCopies(
        this.root,
        repository,
        idSchema.parse(id),
        idSchema.array().parse(trackIds),
      )
      return this.snapshotAfterPurge(repository)
    })
  }

  restoreTrack(id: number): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      const repository = this.requireRepository()
      await recoverMediaPurge(this.root, repository)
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

  purgeTrack(id: number, token: string): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      if (token !== this.token)
        throw new Error(
          'ライブラリが切り替わりました。曲を選び直してください。',
        )
      const repository = this.requireRepository()
      await purgeTrackCopy(this.root, repository, idSchema.parse(id))
      return this.snapshotAfterPurge(repository)
    })
  }

  purgeDeletedTracks(
    albumId: number,
    trackIds: number[],
    token: string,
  ): Promise<PurgeDeletedTracksResult> {
    return this.exclusive(async () => {
      if (token !== this.token)
        throw new Error(
          'ライブラリが切り替わりました。アルバムを開き直してください。',
        )
      const repository = this.requireRepository()
      const ids = [...new Set(idSchema.array().nonempty().parse(trackIds))]
      if (
        ids.some((id) => {
          const track = repository.track(id)
          return track?.albumId !== albumId || !track.deletedAt
        })
      )
        throw new Error(
          '削除した曲の一覧が変わりました。対象を確認してください。',
        )

      let deleted = 0
      let failure: string | null = null
      try {
        for (const id of ids) {
          await purgeTrackCopy(this.root, repository, id)
          deleted++
        }
      } catch (error) {
        const detail =
          error instanceof Error
            ? error.message
            : '音源の保存先を確認してください。'
        failure = `${ids.length}曲中${deleted}曲を削除し、処理を中断しました。${detail}`
      }
      return {
        library: await this.snapshotAfterPurge(repository),
        failure,
      }
    })
  }

  private async snapshotAfterPurge(repository: LibraryRepository) {
    const purgeWarnings = await this.purgeWarnings(this.root, repository)
    this.warnings = [
      ...purgeWarnings,
      ...this.warnings.filter((warning) => warning !== pendingPurgeWarning),
    ]
    return this.snapshot()
  }

  private async purgeWarnings(
    root: string,
    repository: LibraryRepository,
  ): Promise<string[]> {
    try {
      await recoverMediaPurge(root, repository)
      return []
    } catch {
      return [pendingPurgeWarning]
    }
  }

  async prepareAudioImportDraft(
    paths: string[],
    albumId?: number,
  ): Promise<AudioImportDraft | null> {
    return this.exclusive(async () => {
      const repository = this.requireRepository()
      const target =
        albumId === undefined
          ? null
          : repository.importTarget(idSchema.parse(albumId))
      if (albumId !== undefined && !target)
        throw new Error('曲を追加するアルバムが見つかりません。')
      this.audioImportDraft = null
      const task = new ImportTask((progress) => this.reportImport(progress))
      this.importTask = task
      let finish!: () => void
      this.importFinished = new Promise<void>((resolve) => {
        finish = resolve
      })
      try {
        task.update({}, true)
        const zip = await selectedZip(paths)
        if (zip) {
          const archive = await inspectAlbumZip(zip, task.signal)
          const manifest = 'manifest' in archive ? archive.manifest : undefined
          if (manifest && target) throw new Error(portableZipShelfOnly)
          task.check()
          const draft: AudioImportDraft = {
            id: randomUUID(),
            albumId,
            albums: [
              {
                title:
                  target?.title ?? manifest?.album.title ?? audioZipTitle(zip),
                source: path.basename(zip),
                fileCount:
                  'audioZip' in archive
                    ? archive.audioZip.tracks.length
                    : archive.manifest.tracks.length,
              },
            ],
          }
          if (manifest) {
            draft.portableAlbumMatches = repository
              .portableAlbumMatches(manifest.tracks.map((track) => track.hash))
              .map(({ title, matched }) => ({ title, matched: matched.length }))
          }
          this.audioImportDraft = {
            draft,
            token: this.token,
            paths: [...paths],
            folders: [],
            archive,
          }
          return draft
        }
        const { groups } = await discoverAudioImport(this.root, paths, task)
        task.check()
        const draft: AudioImportDraft = {
          id: randomUUID(),
          albumId,
          albums: [...groups.values()].map((group) => {
            const first = [...group.audio].sort((a, b) =>
              a.localeCompare(b, 'ja', { numeric: true }),
            )[0]
            return {
              title: (
                target?.title ??
                (group.fromDirectory
                  ? path.basename(group.folder)
                  : path.basename(first, path.extname(first)))
              ).slice(0, 200),
              source: group.fromDirectory ? path.basename(group.folder) : first,
              fileCount: group.audio.size,
            }
          }),
        }
        this.audioImportDraft = {
          draft,
          token: this.token,
          paths: [...paths],
          folders: [...groups.keys()],
        }
        return draft
      } catch (error) {
        if (isImportAborted(error, task.signal)) return null
        throw error
      } finally {
        this.importTask = null
        this.importFinished = null
        this.reportImport(null)
        finish()
      }
    })
  }

  discardAudioImport(id: string): void {
    if (this.audioImportDraft?.draft.id === id) this.audioImportDraft = null
  }

  get libraryToken() {
    return this.token
  }

  async findPortableAlbumLink(
    request: PortableAlbumLinkRequest,
    signal: AbortSignal,
  ): Promise<PortableAlbumLink | null> {
    const repository = this.requireRepository()
    const identity = sourceKey(`portable-album:${request.transferId}`)
    const folder = repository.importFolder(identity)
    if (folder) {
      const album = repository
        .list()
        .find((album) => album.folderPath === folder)
      if (!album) return null
      const idsByPath = new Map(
        [
          ...album.tracks.filter((track) => !track.missing),
          ...album.deletedTracks,
        ].map((track) => [track.filePath, track.id]),
      )
      const trackIds = request.tracks.map(({ name, hash }) =>
        idsByPath.get(repository.importedFile(identity, name, hash) ?? ''),
      )
      return trackIds.every((id) => id !== undefined) &&
        new Set(trackIds).size === trackIds.length
        ? { albumId: album.id, trackIds, total: album.tracks.length }
        : null
    }
    if (!request.allowContentMatch) return null
    const title = request.title.normalize('NFKC').toLowerCase()
    const matches = repository
      .portableAlbumMatches(request.tracks.map((track) => track.hash))
      .filter(
        (album) =>
          album.title.normalize('NFKC').toLowerCase() === title &&
          album.total === request.tracks.length &&
          album.matched.length === album.total,
      )
    if (matches.length !== 1) return null
    const [album] = matches
    const idsByHash = new Map<string, number[]>()
    for (const track of album.matched) {
      signal.throwIfAborted()
      if (
        (await hashFile(await safePath(this.root, track.path), signal)) !==
        track.hash
      )
        return null
      const ids = idsByHash.get(track.hash) ?? []
      ids.push(track.id)
      idsByHash.set(track.hash, ids)
    }
    return {
      albumId: album.id,
      trackIds: request.tracks.map(({ hash }) => idsByHash.get(hash)!.shift()!),
      total: album.total,
    }
  }

  portableRecoveryPreflight(offer: PortableAlbumOffer) {
    if (!offer.recovery) return
    const { stamp, complete, reimport } = portableRecoveryState(
      this.requireRepository(),
      offer.recovery,
      offer.title,
    )
    return { stamp, complete, reimportTitle: reimport?.title }
  }

  async receivePortableAlbum(
    file: string,
    offer: PortableAlbumOffer,
    libraryToken: string,
    signal: AbortSignal,
    recoveryStamp?: string,
  ): Promise<LibrarySnapshot> {
    const manifest = await withPortableAlbum(file, signal, (value) => value)
    signal.throwIfAborted()
    if (libraryToken !== this.token)
      throw new Error(
        'PCのライブラリが切り替わりました。スマホから送り直してください。',
      )
    if (
      manifest.album.title !== offer.title ||
      manifest.tracks.length !== offer.trackCount ||
      JSON.stringify(manifest.recovery) !== JSON.stringify(offer.recovery)
    )
      throw new Error(
        '受け取りを確認したアルバムと転送された内容が一致しません。',
      )
    const recovery = offer.recovery
    if (recovery) {
      if (
        !recoveryStamp ||
        recovery.tracks.some(
          ({ hash }, index) => manifest.tracks[index].hash !== hash,
        )
      )
        throw new PortableRecoveryError(
          '復旧対象の曲IDと転送された内容が一致しません。',
        )
      return this.exclusive(async () => {
        if (libraryToken !== this.token)
          throw new PortableRecoveryError(
            'PCのライブラリが切り替わりました。スマホから送り直してください。',
          )
        const repository = this.requireRepository()
        await recoverMediaPurge(this.root, repository)
        const importSummary = await restorePortableAlbum(
          this.root,
          repository,
          file,
          manifest,
          recovery,
          recoveryStamp,
          signal,
        )
        return { ...this.snapshot(), importSummary }
      })
    }
    return this.importAudio([file], undefined, undefined, {
      manifest,
      title: offer.title,
      signal,
    })
  }

  async confirmAudioImport(
    id: string,
    names: string[],
  ): Promise<LibrarySnapshot> {
    const selected = this.audioImportDraft
    if (!selected || selected.draft.id !== id || selected.token !== this.token)
      throw new Error(
        '取り込みの選択が無効になりました。もう一度選択してください。',
      )
    const parsed = importAlbumNamesSchema.safeParse(names)
    if (!parsed.success) throw new Error(parsed.error.issues[0].message)
    if (parsed.data.length !== selected.draft.albums.length)
      throw new Error('アルバム名の数が一致しません。')
    this.audioImportDraft = null
    if (selected.archive)
      return this.importAudio(
        selected.paths,
        selected.draft.albumId,
        undefined,
        {
          ...selected.archive,
          title: parsed.data[0],
        },
      )
    return this.importAudio(
      selected.paths,
      selected.draft.albumId,
      selected.draft.albumId === undefined
        ? new Map(
            selected.folders.map((folder, index) => [
              folder,
              parsed.data[index],
            ]),
          )
        : undefined,
    )
  }

  async importAudio(
    selectedPaths: string[],
    albumId?: number,
    albumNames?: Map<string, string>,
    reviewedArchive?: AlbumZipImport,
  ): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      const repository = this.requireRepository()
      await recoverInterruptedPortableRecovery(this.root, repository)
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
      let extracted: string | undefined
      let committed = false
      const transferSignal = reviewedArchive?.signal
      const stopTransfer = () => task.cancel()
      try {
        transferSignal?.throwIfAborted()
        transferSignal?.addEventListener('abort', stopTransfer, {
          once: true,
        })
        task.update({}, true)
        task.check()
        const zip = reviewedArchive
          ? selectedPaths[0]
          : await selectedZip(selectedPaths)
        let archive = reviewedArchive
        if (!archive && zip) {
          const inspected = await inspectAlbumZip(zip, task.signal)
          archive = {
            ...inspected,
            title:
              'manifest' in inspected
                ? inspected.manifest.album.title
                : audioZipTitle(zip),
          }
        }
        const portable = archive && 'manifest' in archive ? archive : undefined
        if (portable?.manifest.recovery)
          throw new PortableRecoveryError(
            'この音源はPortable版の復旧メニューから送ってください。',
          )
        if (portable && target) throw new Error(portableZipShelfOnly)
        let identity: string | undefined
        if (zip && archive) {
          extracted = await realpath(
            await mkdtemp(path.join(tmpdir(), 'dance-album-')),
          )
          if ('manifest' in archive) {
            identity = `portable-album:${archive.manifest.albumId}`
            await extractPortableAlbum(
              zip,
              archive.manifest,
              extracted,
              task.signal,
            )
            if (
              !repository.importFolder(sourceKey(identity)) &&
              (await this.hasMatchingPortableAlbum(
                repository,
                archive,
                task.signal,
              ))
            ) {
              return {
                ...this.snapshot(),
                importSummary: {
                  imported: 0,
                  skipped: archive.manifest.tracks.length,
                },
              }
            }
          } else {
            const destination = target
              ? `album:${target.id}`
              : `name:${archive.title}`
            identity = `audio-zip:${await realpath(zip)}\0${destination}`
            await extractAudioZip(zip, archive.audioZip, extracted, task)
          }
          selectedPaths = [extracted]
          albumNames = new Map([[extracted, archive.title]])
        }
        const previousFolder =
          identity && repository.importFolder(sourceKey(identity))
        prepared = await prepareAudioImport(
          this.root,
          selectedPaths,
          repository,
          target ?? undefined,
          task,
          albumNames,
          identity,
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
        const portableDetails =
          portable &&
          new Map(
            portable.manifest.tracks.map((track) => [
              track.name,
              track.details,
            ]),
          )
        repository.commitImport(
          result.albums,
          prepared.sources,
          prepared.files,
          portable &&
            portableDetails && {
              folderPath: prepared.sources[0].folderPath,
              album: previousFolder
                ? undefined
                : { ...portable.manifest.album, title: portable.title },
              adjustment: previousFolder
                ? undefined
                : portable.manifest.cover?.adjustment,
              tracks: new Map(
                prepared.files
                  .filter((file) => !existingPaths.has(file.filePath))
                  .map((file) => [
                    file.filePath,
                    portableDetails.get(file.sourceName)!,
                  ]),
              ),
            },
        )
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
        transferSignal?.removeEventListener('abort', stopTransfer)
        try {
          try {
            await prepared?.cleanup()
          } finally {
            if (extracted) await rm(extracted, { recursive: true, force: true })
          }
        } finally {
          this.importTask = null
          this.importFinished = null
          finish()
          this.reportImport(null)
        }
      }
    })
  }

  private async hasMatchingPortableAlbum(
    repository: LibraryRepository,
    { manifest, title }: { manifest: PortableAlbumTransfer; title: string },
    signal: AbortSignal,
  ) {
    const candidates = repository.portableAlbumMatches(
      manifest.tracks.map((track) => track.hash),
    )
    const normalizedTitle = title.normalize('NFKC').toLowerCase()
    for (const candidate of candidates) {
      if (
        candidate.title.normalize('NFKC').toLowerCase() !== normalizedTitle ||
        candidate.matched.length !== manifest.tracks.length ||
        candidate.total !== manifest.tracks.length
      )
        continue
      let matches = true
      for (const file of candidate.matched) {
        try {
          if (
            (await hashFile(await safePath(this.root, file.path), signal)) ===
            file.hash
          )
            continue
        } catch {
          signal.throwIfAborted()
        }
        matches = false
        break
      }
      if (matches) return true
    }
    return false
  }

  snapshot(): LibrarySnapshot {
    const repository = this.requireRepository()
    const albums = repository.list()
    const links = repository.portableTrackLinks()
    const missing = albums
      .flatMap((a) => a.tracks)
      .filter((t) => t.missing).length
    return {
      root: this.root,
      token: this.token,
      albums,
      queue: this.requireRepository().queue(),
      playlists: this.requireRepository().playlists(),
      groups: this.requireRepository().groups(),
      ...(links.length ? { portableTrackLinks: links } : {}),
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
    whenEmpty = false,
  ): Promise<LibrarySnapshot> {
    return this.exclusive(async () => {
      if (expectedToken !== this.token)
        throw new Error(
          'ライブラリが切り替わりました。画像を選び直してください。',
        )
      const repository = this.requireRepository()
      if (!repository.hasAlbum(id)) throw new Error('CDが見つかりません。')
      if (whenEmpty && repository.coverPath(id))
        throw new Error('このアルバムにはジャケット画像が登録されています。')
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
