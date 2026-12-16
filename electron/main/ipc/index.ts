import {
  app,
  clipboard,
  dialog,
  ipcMain,
  shell,
  ShareMenu,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from 'electron'
import { version } from '../../../package.json'
import { UpdateService } from '../services/updates'
import { fetchCdCatalog, fetchCdCatalogCover } from '../services/cd-catalog'
import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  albumDetailsSchema,
  idSchema,
  trackDetailsSchema,
  coverAdjustmentSchema,
  queueSchema,
  playlistDetailsSchema,
  playlistQueueModeSchema,
  groupDetailsSchema,
  tempoUnitSchema,
} from '../../../shared/validation'
import type { LibraryService } from '../services/library'
import type { PreferenceStore } from '../services/preferences'
import type { AppState } from '../../../shared/types'
import { MAX_IMAGE_BYTES, prepareCover } from '../services/images'
import { prepareManagedLibrary } from '../services/managed-library'
import { exists } from '../services/importer'
import { z } from 'zod'
import { recoverInterruptedRestore } from '../services/backup'
import type { RemoteServer } from '../services/remote'
import type { RemoteCertificateService } from '../services/remote-certificate'
import { remotePlaybackSchema } from '../../../shared/remote'
import type { HistoryStore } from '../services/history'
import {
  ALBUM_CSV_EXPORT,
  albumCsvFilename,
  MAX_ALBUM_CSV_BYTES,
} from '../../../shared/album-track-csv'
import {
  historyInputSchema,
  historyFilterSchema,
  PC_ACTOR,
} from '../../../shared/history'

const updates = new UpdateService(version)

const HISTORY_OPERATIONS: Record<string, string> = {
  'queue:save': 'キューを編集',
  'playlist:queue': 'プレイリストをキューへ追加・再生',
  'album:update': 'アルバム情報を編集',
  'album:delete': 'アルバムを完全に削除',
  'track:update': '曲の情報を編集',
  'album:set-dance-style': '曲の種目を一括設定',
  'album:csv-apply': 'CSVから曲の情報を一括更新',
  'track:delete': '曲をライブラリから削除',
  'track:purge': '曲を完全に削除',
  'album:purge-deleted-tracks': '削除した曲を一括で完全に削除',
  'track:restore': '曲を復元',
  'playlist:save': 'プレイリストを保存',
  'playlist:delete': 'プレイリストを削除',
  'group:save': 'グループを保存',
  'group:delete': 'グループを削除',
  'library:confirm-audio-import': '音源を取り込み',
  'backup:restore': 'バックアップから復元',
}

export function registerIpc(
  window: BrowserWindow,
  library: LibraryService,
  preferences: PreferenceStore,
  rendererUrl: string,
  managedRoot: string,
  remote: RemoteServer,
  history: HistoryStore,
  remoteCertificate: RemoteCertificateService,
  openPortablePreview: (
    viewport: import('../../../shared/preview').PreviewViewport,
    mode: import('../../../shared/preview').PreviewMode,
  ) => Promise<void>,
): void {
  function trusted(event: IpcMainInvokeEvent): void {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame.url !== rendererUrl
    ) {
      throw new Error('許可されていない呼び出しです。')
    }
  }
  function handle(
    channel: string,
    operation: (...args: unknown[]) => unknown,
  ): void {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      trusted(event)
      const actor =
        remote.status().controlled &&
        (channel === 'queue:save' || channel === 'playlist:queue')
          ? {
              kind: 'remote' as const,
              name: remote.status().controllerName ?? '登録端末',
            }
          : PC_ACTOR
      try {
        const result = await operation(...args)
        if (
          result &&
          typeof result === 'object' &&
          ('albums' in result || 'library' in result)
        )
          remote.libraryChanged()
        if (HISTORY_OPERATIONS[channel])
          history.record({
            kind: 'operation',
            actor,
            track: null,
            position: null,
            speed: null,
            detail: HISTORY_OPERATIONS[channel],
          })
        return result
      } catch (error) {
        if (!channel.startsWith('history:'))
          history.record({
            kind: 'error',
            actor,
            track: null,
            position: null,
            speed: null,
            detail:
              `${channel}: ${error instanceof Error ? error.message : '操作に失敗しました。'}`.slice(
                0,
                2000,
              ),
          })
        console.error(`[${channel}]`, error)
        throw new Error(
          error instanceof Error ? error.message : '操作に失敗しました。',
        )
      }
    })
  }

  handle('updates:info', () => ({
    currentVersion: app.isPackaged ? app.getVersion() : version,
    architecture: process.arch,
    packaged: app.isPackaged,
  }))
  handle('updates:check', () => updates.check())
  handle('updates:open', () => shell.openExternal(updates.url))
  handle('preview:open', (viewport, mode) =>
    openPortablePreview(
      z.enum(['phone', 'tablet', 'desktop']).parse(viewport),
      z.enum(['standard', 'empty']).default('standard').parse(mode),
    ),
  )

  handle('history:record', (input) =>
    history.record(historyInputSchema.parse(input)),
  )
  handle('history:list', (input) =>
    history.list(historyFilterSchema.parse(input)),
  )
  handle('history:enabled', (value) =>
    history.setEnabled(z.boolean().parse(value)),
  )
  handle('history:export', async (input) => {
    const filter = historyFilterSchema.parse(input)
    const result = await dialog.showSaveDialog(window, {
      title: '使用履歴を書き出す',
      defaultPath: `Dance-Music-history-${new Date().toLocaleDateString('sv-SE')}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (result.canceled || !result.filePath) return null
    return { count: await history.exportCSV(result.filePath, filter) }
  })

  const offRemote = remote.subscribe((status) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send('remote:status', status)
  })
  window.once('closed', offRemote)
  handle('remote:status', () => remote.status())
  handle('remote:certificate-info', () => remoteCertificate.info())
  handle('remote:save-certificate', async () => {
    const info = await remoteCertificate.info()
    if (!info.available)
      throw new Error('HTTPS用の証明書が準備されていません。')
    const result = await dialog.showSaveDialog(window, {
      title: '端末接続用の証明書を保存',
      defaultPath: path.join(
        app.getPath('downloads'),
        'Dance-Music-Local-CA.cer',
      ),
      filters: [{ name: '公開証明書', extensions: ['cer'] }],
    })
    if (result.canceled || !result.filePath) return false
    await remoteCertificate.saveFile(result.filePath)
    return true
  })
  let certificateShare: ShareMenu | null = null
  let certificateSharePending = false
  handle('remote:share-certificate', async () => {
    if (process.platform !== 'darwin')
      throw new Error('証明書の共有はmacOSで利用できます。')
    if (certificateSharePending) return
    certificateSharePending = true
    try {
      const file = await remoteCertificate.shareFile()
      if (window.isDestroyed()) return
      certificateShare = new ShareMenu({ filePaths: [file] })
      await new Promise<void>((resolve) => {
        const closed = () => {
          certificateShare?.closePopup()
          resolve()
        }
        window.once('closed', closed)
        try {
          certificateShare!.popup({
            callback: () => {
              window.removeListener('closed', closed)
              resolve()
            },
          })
        } catch (failure) {
          window.removeListener('closed', closed)
          throw failure
        }
      })
    } finally {
      certificateShare = null
      certificateSharePending = false
    }
  })
  handle('remote:start', () => remote.start())
  handle('remote:portable-enabled', (enabled) =>
    remote.setPortableEnabled(z.boolean().parse(enabled)),
  )
  handle('remote:copy-url', (value) => {
    const url = z.string().max(2048).parse(value)
    const status = remote.status()
    if (
      !status.enabled ||
      ![...status.portableConnections, ...status.portableAddresses].some(
        (connection) => connection.url === url,
      )
    )
      throw new Error(
        '接続先が変わりました。接続画面からコピーし直してください。',
      )
    return clipboard.writeText(url)
  })
  handle('remote:disconnect', () => remote.disconnect())
  handle('remote:stop', () => remote.stop())
  handle('remote:forget', (id) => remote.forget(z.uuid().parse(id)))
  handle('remote:rename', (id, name) => remote.rename(z.uuid().parse(id), name))
  handle('remote:publish', (state) =>
    remote.publish(remotePlaybackSchema.parse(state)),
  )
  handle('remote:complete', (result) =>
    remote.complete(
      z
        .object({ id: z.uuid(), error: z.string().max(1000).optional() })
        .strict()
        .parse(result),
    ),
  )

  const unsubscribeImport = library.onImportProgress((progress) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send('library:import-progress', progress)
  })
  window.once('closed', unsubscribeImport)
  handle('library:import-progress', () => library.getImportProgress())
  handle('library:cancel-import', (id) =>
    library.cancelImport(z.uuid().parse(id)),
  )

  const unsubscribeBackup = library.onBackupProgress((progress) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send('backup:progress', progress)
  })
  window.once('closed', unsubscribeBackup)
  handle('backup:progress', () => library.getBackupProgress())
  handle('backup:cancel', (id) => library.cancelBackup(z.uuid().parse(id)))
  handle('backup:create', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: 'バックアップの保存先を選択',
      buttonLabel: 'ここにバックアップを作成',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return library.createBackup(result.filePaths[0])
  })
  handle('backup:choose', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: '復元するバックアップフォルダを選択',
      buttonLabel: 'このバックアップを確認',
      properties: ['openDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return library.inspectBackup(result.filePaths[0], managedRoot)
  })
  handle('backup:restore', async (id) => {
    const result = await library.restoreBackup(z.uuid().parse(id))
    if (result) {
      opened = true
      preferences.values.libraryRoot = result.library.root
      await preferences.save().catch(() => {
        result.library.warnings.push('保存先の設定を保存できませんでした。')
      })
    }
    return result
  })
  handle('backup:open-folder', async (id) => {
    const error = await shell.openPath(
      await library.backupDirectory(z.uuid().parse(id)),
    )
    if (error)
      throw new Error(
        'バックアップのフォルダを開けませんでした。Finderで保存先を確認してください。',
      )
  })

  let initialState: Promise<AppState> | null = null
  let opened = false
  async function openManaged(previousRoot: string | null) {
    await recoverInterruptedRestore(managedRoot)
    const migrated = await prepareManagedLibrary(managedRoot, previousRoot)
    const snapshot = await library.open(managedRoot)
    opened = true
    preferences.values.libraryRoot = snapshot.root
    try {
      await preferences.save()
    } catch {
      snapshot.warnings.push('保存先の設定を保存できませんでした。')
    }
    return { snapshot, migrated }
  }
  handle('library:initialize', () => {
    initialState ??= (async () => {
      let notice: string | null = null
      let snapshot = null
      try {
        const result = await openManaged(preferences.values.libraryRoot)
        snapshot = result.snapshot
        if (result.migrated)
          notice =
            '以前のライブラリをアプリの保存先へコピーしました。元の音源・管理情報はそのまま残しています。'
      } catch (error) {
        console.error('[library:initialize]', error)
        notice =
          'アプリの保存先を準備できませんでした。以前のライブラリがある場合は、保存場所を確認して「音源を取り込む」から元のライブラリフォルダを選択してください。空き容量や書き込み権限も確認してください。'
      }
      return { library: snapshot, preferences: preferences.values, notice }
    })()
    return initialState.then((state) => ({
      ...state,
      library: opened ? library.snapshot() : null,
      preferences: preferences.values,
    }))
  })

  handle('library:import-audio', async () => {
    await initialState
    const result = await dialog.showOpenDialog(window, {
      title: '音源ファイル、CDフォルダ、またはZIPを取り込む',
      properties: ['openFile', 'openDirectory', 'multiSelections'],
      filters: [
        { name: '音源・ZIP', extensions: ['mp3', 'wav', 'm4a', 'zip'] },
      ],
      buttonLabel: 'コピーして取り込む',
    })
    if (result.canceled || !result.filePaths[0]) return null
    if (!opened) {
      if (!preferences.values.libraryRoot) {
        await openManaged(null)
        return library.importAudio(result.filePaths)
      }
      const source = result.filePaths[0]
      if (
        result.filePaths.length !== 1 ||
        !(await stat(source)).isDirectory() ||
        !(await exists(path.join(source, 'library.sqlite')))
      ) {
        throw new Error(
          '移行元のlibrary.sqliteが入ったライブラリフォルダを選択してください。元のデータは変更していません。',
        )
      }
      const recovered = await openManaged(source)
      recovered.snapshot.importSummary = {
        imported: recovered.snapshot.albums
          .flatMap((a) => a.tracks)
          .filter((t) => !t.missing).length,
        skipped: 0,
      }
      return recovered.snapshot
    }
    return library.importAudio(result.filePaths)
  })
  handle('library:rescan', () => library.rescan())
  handle('library:choose-audio-import', async () => {
    await initialState
    const result = await dialog.showOpenDialog(window, {
      title: '音源ファイル、CDフォルダ、またはZIPを取り込む',
      properties: ['openFile', 'openDirectory', 'multiSelections'],
      filters: [
        {
          name: '音源・ZIP',
          extensions: ['mp3', 'wav', 'm4a', 'zip'],
        },
      ],
      buttonLabel: '選択する',
    })
    if (result.canceled || !result.filePaths.length) return null
    return library.prepareAudioImportDraft(result.filePaths)
  })
  handle('library:prepare-audio-import', async (input, albumId) => {
    await initialState
    const paths = z
      .array(z.string().min(1).max(32768))
      .min(1)
      .max(20000)
      .parse(input)
    return library.prepareAudioImportDraft(
      paths,
      albumId === undefined ? undefined : idSchema.parse(albumId),
    )
  })
  handle('library:confirm-audio-import', (id, names) =>
    library.confirmAudioImport(
      z.uuid().parse(id),
      z.array(z.string()).parse(names),
    ),
  )
  handle('library:discard-audio-import', (id) =>
    library.discardAudioImport(z.uuid().parse(id)),
  )
  handle('playlist:save', (id, details) =>
    library.savePlaylist(
      id === null ? null : idSchema.parse(id),
      playlistDetailsSchema.parse(details),
    ),
  )
  handle('playlist:delete', (id) => library.deletePlaylist(idSchema.parse(id)))
  handle('group:save', (id, details) => {
    const parsed = groupDetailsSchema.safeParse(details)
    if (!parsed.success) throw new Error(parsed.error.issues[0].message)
    return library.saveGroup(
      id === null ? null : idSchema.parse(id),
      parsed.data,
    )
  })
  handle('group:delete', (id) => library.deleteGroup(idSchema.parse(id)))
  handle('playlist:queue', (id, mode) =>
    library.queuePlaylist(
      idSchema.parse(id),
      playlistQueueModeSchema.parse(mode),
    ),
  )
  handle('queue:save', (entries) =>
    library.saveQueue(queueSchema.parse(entries)),
  )
  handle('album:update', (id, details) => {
    const parsed = albumDetailsSchema.safeParse(details)
    if (!parsed.success) throw new Error(parsed.error.issues[0].message)
    return library.updateAlbum(idSchema.parse(id), parsed.data)
  })
  handle('track:update', (id, details) => {
    const parsed = trackDetailsSchema.safeParse(details)
    if (!parsed.success) throw new Error(parsed.error.issues[0].message)
    return library.updateTrack(idSchema.parse(id), parsed.data)
  })
  handle('album:set-dance-style', (change) =>
    library.setAlbumDanceStyle(change),
  )
  handle('album:cd-catalog', (reference) =>
    fetchCdCatalog(z.string().max(512).parse(reference)),
  )
  handle('album:cd-catalog-cover', (reference, source) =>
    fetchCdCatalogCover(
      z.string().max(512).parse(reference),
      z.string().max(512).parse(source),
    ),
  )
  const albumCsvInput = z.string().max(MAX_ALBUM_CSV_BYTES)
  handle('album:csv-export', async (input) => {
    const { title, csv } = library.exportAlbumTrackCsv(idSchema.parse(input))
    const result = await dialog.showSaveDialog(window, {
      title: ALBUM_CSV_EXPORT,
      defaultPath: albumCsvFilename(title),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, csv, 'utf8')
    return true
  })
  handle('album:csv-preview', (id, csv) =>
    library.previewAlbumTrackCsv(idSchema.parse(id), albumCsvInput.parse(csv)),
  )
  handle('album:csv-apply', (id, csv, revision) =>
    library.applyAlbumTrackCsv(
      idSchema.parse(id),
      albumCsvInput.parse(csv),
      z
        .string()
        .regex(/^[a-f0-9]{64}$/u)
        .parse(revision),
    ),
  )
  handle('album:delete', (id, trackIds, token) =>
    library.deleteAlbum(
      idSchema.parse(id),
      idSchema.array().parse(trackIds),
      z.uuid().parse(token),
    ),
  )
  handle('track:delete', (id) => library.deleteTrack(idSchema.parse(id)))
  handle('track:purge', (id, token) =>
    library.purgeTrack(idSchema.parse(id), z.uuid().parse(token)),
  )
  handle('album:purge-deleted-tracks', (id, trackIds, token) =>
    library.purgeDeletedTracks(
      idSchema.parse(id),
      idSchema.array().nonempty().parse(trackIds),
      z.uuid().parse(token),
    ),
  )
  handle('track:restore', (id) => library.restoreTrack(idSchema.parse(id)))
  handle('track:show-in-folder', async (input) => {
    const id = idSchema.parse(input)
    let file: string
    try {
      file = await library.mediaPath(library.snapshot().token, 'track', id)
    } catch {
      throw new Error(
        '音源ファイルが見つからないか、アクセスできません。保存先を確認して再読み込みしてください。',
      )
    }
    shell.showItemInFolder(file)
  })
  handle('album:open-folder', async (input) => {
    const id = idSchema.parse(input)
    let directory: string
    try {
      directory = await library.albumDirectory(id)
    } catch {
      throw new Error(
        '保存先フォルダが見つからないか、アクセスできません。保存先を確認して再読み込みしてください。',
      )
    }
    const error = await shell.openPath(directory)
    if (error)
      throw new Error(
        '保存先フォルダを開けませんでした。Finderでアクセスできるか確認してください。',
      )
  })
  handle('album:add-tracks', async (input) => {
    const id = idSchema.parse(input)
    if (!library.snapshot().albums.some((album) => album.id === id))
      throw new Error('アルバムが見つかりません。')
    const result = await dialog.showOpenDialog(window, {
      title: 'このアルバムに追加する音源・ZIPを選択',
      buttonLabel: 'このアルバムに追加',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '音源・ZIP', extensions: ['mp3', 'wav', 'm4a', 'zip'] },
      ],
    })
    if (result.canceled || !result.filePaths.length) return null
    return library.importAudio(result.filePaths, id)
  })

  async function importImage(id: number, bytes: Uint8Array, token: string) {
    return library.importCover(id, await prepareCover(bytes), token)
  }

  handle('cover:choose', async (input) => {
    const id = idSchema.parse(input)
    const token = library.snapshot().token
    const result = await dialog.showOpenDialog(window, {
      title: 'ジャケット画像を選択',
      properties: ['openFile'],
      filters: [{ name: '画像', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    })
    if (result.canceled || !result.filePaths[0]) return null
    const file = result.filePaths[0]
    if (
      !['.jpg', '.jpeg', '.png', '.webp'].includes(
        path.extname(file).toLowerCase(),
      )
    )
      throw new Error('対応した画像を選択してください。')
    if ((await stat(file)).size > MAX_IMAGE_BYTES)
      throw new Error('画像は20MB以下にしてください。')
    return importImage(id, await readFile(file), token)
  })
  handle('cover:import', async (input, bytes, whenEmpty) => {
    const id = idSchema.parse(input)
    if (!(bytes instanceof ArrayBuffer))
      throw new Error('無効な画像データです。')
    if (whenEmpty === undefined)
      return importImage(id, new Uint8Array(bytes), library.snapshot().token)
    const { token } = z.strictObject({ token: z.uuid() }).parse(whenEmpty)
    return library.importCover(
      id,
      await prepareCover(new Uint8Array(bytes)),
      token,
      true,
    )
  })
  handle('cover:adjust', (input, adjustment, expectedCoverPath) => {
    if (typeof expectedCoverPath !== 'string')
      throw new Error('調整する画像が不明です。')
    return library.adjustCover(
      idSchema.parse(input),
      coverAdjustmentSchema.parse(adjustment),
      expectedCoverPath,
    )
  })
  handle('preferences:playback', (input) => preferences.updatePlayback(input))
  handle('preferences:tag-priority', async (input) => {
    const enabled = z.boolean().parse(input)
    await preferences.updateDisplay({ tagPriority: enabled })
    remote.publishTagPriority(preferences.values.tagPriority)
  })
  handle('preferences:other-tag-suggestions', (input) =>
    preferences.updateDisplay({
      showOtherTagSuggestions: z.boolean().parse(input),
    }),
  )
  handle('preferences:tempo-unit', (input) =>
    preferences.updateDisplay({ tempoUnit: tempoUnitSchema.parse(input) }),
  )
  handle('preferences:sidebar-collapsed', (input) =>
    preferences.updateDisplay({ sidebarCollapsed: z.boolean().parse(input) }),
  )
}
