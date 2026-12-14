import {
  app,
  BrowserWindow,
  dialog,
  nativeImage,
  protocol,
  session,
} from 'electron'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'
import { LibraryService } from './services/library'
import { PreferenceStore } from './services/preferences'
import { mediaResponse } from './services/media'
import { registerIpc } from './ipc'
import { RemoteServer } from './services/remote'
import { RemoteCertificateService } from './services/remote-certificate'
import { HistoryStore } from './services/history'
import { PC_ACTOR } from '../../shared/history'
import { PortablePreview } from './services/portable-preview'
import { PortableAlbumReceiveError } from './services/portable-album-inbox'
import { PortableRecoveryError } from './services/portable-album-recovery'

const directory = path.dirname(fileURLToPath(import.meta.url))
const certificateDirectory = path.resolve(directory, '../../.remote-https')
const iconPath = path.join(directory, '../renderer/assets/app-icon-512.png')
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'dance-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
])
app.setName('Dance Music Library')
const remoteCertificate = new RemoteCertificateService({
  caPath:
    process.env.DANCE_REMOTE_CA ??
    (!app.isPackaged && !process.env.DANCE_REMOTE_CERT
      ? path.join(certificateDirectory, 'ca.pem')
      : undefined),
  serverCertificatePath:
    process.env.DANCE_REMOTE_CERT ||
    (!app.isPackaged
      ? path.join(certificateDirectory, 'server.pem')
      : undefined),
  exportRoot: path.join(app.getPath('userData'), 'remote-public-certificates'),
})
const library = new LibraryService()
let window: BrowserWindow | null = null
let preferences: PreferenceStore
let quitting = false
const portablePreview = new PortablePreview(
  path.join(directory, '../portable'),
  app.getPath('userData'),
)
const history = new HistoryStore(
  path.join(app.getPath('userData'), 'history.sqlite'),
)
const remote = new RemoteServer({
  previewOrigin: () => portablePreview.activeOrigin,
  storagePath: path.join(app.getPath('userData'), 'remote-devices.json'),
  library: () => library.snapshot(),
  audioPath: (id, token) => library.mediaPath(token, 'track', id),
  coverPath: (id, expectedPath, token) =>
    library.mediaPath(token, 'cover', id, expectedPath),
  findPortableAlbumLink: (request, signal) =>
    library.findPortableAlbumLink(request, signal),
  portableAlbum: {
    libraryToken: () => library.libraryToken,
    recoveryPreflight: (offer) => {
      try {
        return library.portableRecoveryPreflight(offer)
      } catch (error) {
        if (error instanceof PortableRecoveryError)
          throw new PortableAlbumReceiveError(409, error.message)
        throw error
      }
    },
    approve: async (offer, sender, signal, reimportTitle) => {
      if (!window || window.isDestroyed() || quitting || signal.aborted)
        return false
      const { response } = await dialog.showMessageBox(window, {
        type: 'question',
        title: offer.recovery
          ? 'Portable版から曲を復旧'
          : 'Portable版からアルバムを受け取る',
        message: offer.recovery
          ? `「${offer.title}」の曲を復旧しますか？`
          : `「${offer.title}」を受け取りますか？`,
        detail: `送信元 ${sender}\n${offer.trackCount}曲・約${(offer.bytes / 1024 ** 2).toFixed(1)} MiB\n${reimportTitle ? `再取り込み済みの曲は「${reimportTitle}」の既存の登録に紐づけ、PCの曲情報を使用します。` : offer.recovery ? '元の曲IDで復旧します。登録済みの曲はそのまま使います。' : '同じ名前で全曲が一致する場合は取り込み済みとして扱います。'}`,
        buttons: [offer.recovery ? '復旧する' : '受け取る', 'キャンセル'],
        defaultId: 1,
        cancelId: 1,
        signal,
      })
      return response === 0
    },
    import: async (file, offer, token, signal, recoveryStamp) => {
      if (!window || window.isDestroyed() || quitting)
        throw new PortableAlbumReceiveError(
          409,
          'PC版の画面を開いてから送り直してください。',
        )
      let snapshot
      try {
        snapshot = await library.receivePortableAlbum(
          file,
          offer,
          token,
          signal,
          recoveryStamp,
        )
      } catch (error) {
        if (error instanceof PortableRecoveryError)
          throw new PortableAlbumReceiveError(409, error.message)
        console.error('[portable-album:import]', error)
        throw new PortableAlbumReceiveError(
          409,
          'PCでアルバムを取り込めませんでした。空き容量やPC側の操作状況を確認してください。',
        )
      }
      const result = snapshot.importSummary
      if (!result || result.cancelled)
        throw new PortableAlbumReceiveError(409, 'PCで取り込みを中止しました。')
      remote.libraryChanged()
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send('library:portable-album-imported', snapshot)
      return { imported: result.imported, skipped: result.skipped }
    },
  },
  command: (request) => {
    if (!window || window.isDestroyed() || window.webContents.isDestroyed())
      throw new Error('操作画面が開いていません。')
    window.webContents.send('remote:command', request)
  },
})

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  app
    .whenReady()
    .then(async () => {
      preferences = new PreferenceStore(app.getPath('userData'))
      await preferences.load()
      remote.publishTagPriority(preferences.values.tagPriority)
      await history.initialize()
      if (process.env.DANCE_REMOTE_CERT || process.env.DANCE_REMOTE_KEY) {
        if (!process.env.DANCE_REMOTE_CERT || !process.env.DANCE_REMOTE_KEY)
          throw new Error(
            'DANCE_REMOTE_CERTとDANCE_REMOTE_KEYを両方設定してください。',
          )
        remote.configureTLS({
          cert: await readFile(process.env.DANCE_REMOTE_CERT),
          key: await readFile(process.env.DANCE_REMOTE_KEY),
        })
      }
      await remote.initialize().catch(console.error)
      protocol.handle('dance-media', (request) =>
        mediaResponse(request, library),
      )
      session.defaultSession.setPermissionRequestHandler(
        (_contents, _permission, callback) => callback(false),
      )
      session.defaultSession.setPermissionCheckHandler(() => false)
      if (process.platform === 'darwin') {
        const icon = nativeImage.createFromPath(iconPath)
        if (!icon.isEmpty()) app.dock?.setIcon(icon)
      }
      // Renderer stays offline; explicit release checks use Main process fetch.
      if (app.isPackaged || !process.env.ELECTRON_RENDERER_URL) {
        session.defaultSession.webRequest.onBeforeRequest(
          (details, callback) => {
            callback({ cancel: /^https?:|^wss?:/.test(details.url) })
          },
        )
      }
      createWindow()
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
      })
    })
    .catch((error: unknown) => {
      console.error(error)
      app.quit()
    })
}

function createWindow(): void {
  const rendererFile = path.join(directory, '../renderer/index.html')
  const rendererUrl = process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL).toString()
    : pathToFileURL(rendererFile).toString()
  window = new BrowserWindow({
    width: preferences.values.width,
    height: preferences.values.height,
    minWidth: 920,
    minHeight: 640,
    title: 'Dance Music Library',
    icon: iconPath,
    backgroundColor: '#f7f8fc',
    webPreferences: {
      preload: path.join(directory, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })
  const current = window
  current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  current.webContents.on('will-navigate', (event) => event.preventDefault())
  current.webContents.on('will-attach-webview', (event) =>
    event.preventDefault(),
  )
  registerIpc(
    current,
    library,
    preferences,
    rendererUrl,
    path.join(app.getPath('userData'), 'Library'),
    remote,
    history,
    remoteCertificate,
    (viewport, mode) => portablePreview.open(viewport, current, mode),
  )
  const captureWindowSize = () => {
    if (!current.isMaximized() && !current.isFullScreen()) {
      const [width, height] = current.getSize()
      preferences.values.width = Math.max(920, Math.min(7680, width))
      preferences.values.height = Math.max(640, Math.min(4320, height))
    }
  }
  current.on('close', () => {
    captureWindowSize()
    if (!quitting) void preferences.save().catch(console.error)
  })
  current.on('closed', () => {
    void portablePreview.close()
    remote.resetHost()
    window = null
  })
  current.webContents.on('did-start-loading', () => remote.resetHost())
  current.webContents.on('render-process-gone', (_event, details) => {
    history.record({
      kind: 'error',
      actor: PC_ACTOR,
      track: null,
      position: null,
      speed: null,
      detail: `操作画面が終了しました: ${details.reason}`,
    })
    remote.resetHost()
  })
  if (process.env.ELECTRON_RENDERER_URL) void current.loadURL(rendererUrl)
  else void current.loadFile(rendererFile)
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  if (window && !window.isMaximized() && !window.isFullScreen()) {
    const [width, height] = window.getSize()
    preferences.values.width = Math.max(920, Math.min(7680, width))
    preferences.values.height = Math.max(640, Math.min(4320, height))
  }
  void (preferences?.save() ?? Promise.resolve())
    .catch(console.error)
    .then(() => library.stopImport())
    .then(() => library.stopBackup())
    .then(() => remote.close())
    .then(() => portablePreview.close())
    .then(() => history.flush())
    .finally(() => {
      history.record({
        kind: 'session',
        actor: PC_ACTOR,
        track: null,
        position: null,
        speed: null,
        detail: 'アプリを終了しました',
      })
      history.close()
      library.close()
      app.quit()
    })
})
