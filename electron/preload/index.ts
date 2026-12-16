import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { BackupProgress } from '../../shared/backup'
import type { ImportProgress } from '../../shared/import'
import type { LibraryApi, LibrarySnapshot } from '../../shared/types'
import type { RemoteStatus, RemoteRequest } from '../../shared/remote'

const api: LibraryApi = {
  openPortablePreview: (viewport, mode) =>
    ipcRenderer.invoke('preview:open', viewport, mode),
  getUpdateInfo: () => ipcRenderer.invoke('updates:info'),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  openReleasePage: () => ipcRenderer.invoke('updates:open'),
  recordHistory: (input) => ipcRenderer.invoke('history:record', input),
  getHistory: (filter) => ipcRenderer.invoke('history:list', filter),
  setHistoryEnabled: (enabled) =>
    ipcRenderer.invoke('history:enabled', enabled),
  exportHistory: (filter) => ipcRenderer.invoke('history:export', filter),
  getRemoteStatus: () => ipcRenderer.invoke('remote:status'),
  startRemote: () => ipcRenderer.invoke('remote:start'),
  copyRemoteUrl: (url) => ipcRenderer.invoke('remote:copy-url', url),
  getRemoteCertificateInfo: () => ipcRenderer.invoke('remote:certificate-info'),
  shareRemoteCertificate: () => ipcRenderer.invoke('remote:share-certificate'),
  saveRemoteCertificate: () => ipcRenderer.invoke('remote:save-certificate'),
  setPortableRemoteEnabled: (enabled) =>
    ipcRenderer.invoke('remote:portable-enabled', enabled),
  disconnectRemote: () => ipcRenderer.invoke('remote:disconnect'),
  stopRemote: () => ipcRenderer.invoke('remote:stop'),
  forgetRemoteDevice: (id) => ipcRenderer.invoke('remote:forget', id),
  renameRemoteDevice: (id, name) =>
    ipcRenderer.invoke('remote:rename', id, name),
  publishRemotePlayback: (state) => ipcRenderer.invoke('remote:publish', state),
  completeRemoteCommand: (result) =>
    ipcRenderer.invoke('remote:complete', result),
  onRemoteStatus: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, status: RemoteStatus) =>
      listener(status)
    ipcRenderer.on('remote:status', receive)
    return () => {
      ipcRenderer.removeListener('remote:status', receive)
    }
  },
  onRemoteCommand: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      request: RemoteRequest,
    ) => listener(request)
    ipcRenderer.on('remote:command', receive)
    return () => {
      ipcRenderer.removeListener('remote:command', receive)
    }
  },
  initialize: () => ipcRenderer.invoke('library:initialize'),
  onPortableAlbumImported: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      snapshot: LibrarySnapshot,
    ) => listener(snapshot)
    ipcRenderer.on('library:portable-album-imported', receive)
    return () =>
      ipcRenderer.removeListener('library:portable-album-imported', receive)
  },
  importAudio: () => ipcRenderer.invoke('library:import-audio'),
  chooseAudioImport: () => ipcRenderer.invoke('library:choose-audio-import'),
  prepareDroppedAudio: (files, albumId) => {
    const paths = files.map((file) => webUtils.getPathForFile(file))
    if (!paths.length || paths.some((file) => !file))
      return Promise.reject(
        new Error(
          'Finderから音源ファイル、フォルダ、またはZIPをドロップしてください。',
        ),
      )
    return ipcRenderer.invoke('library:prepare-audio-import', paths, albumId)
  },
  confirmAudioImport: (id, names) =>
    ipcRenderer.invoke('library:confirm-audio-import', id, names),
  discardAudioImport: (id) =>
    ipcRenderer.invoke('library:discard-audio-import', id),
  getImportProgress: () => ipcRenderer.invoke('library:import-progress'),
  cancelImport: (id) => ipcRenderer.invoke('library:cancel-import', id),
  onImportProgress: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      progress: ImportProgress | null,
    ) => listener(progress)
    ipcRenderer.on('library:import-progress', receive)
    return () => {
      ipcRenderer.removeListener('library:import-progress', receive)
    }
  },
  createBackup: () => ipcRenderer.invoke('backup:create'),
  chooseBackup: () => ipcRenderer.invoke('backup:choose'),
  restoreBackup: (id) => ipcRenderer.invoke('backup:restore', id),
  openBackupFolder: (id) => ipcRenderer.invoke('backup:open-folder', id),
  getBackupProgress: () => ipcRenderer.invoke('backup:progress'),
  cancelBackup: (id) => ipcRenderer.invoke('backup:cancel', id),
  onBackupProgress: (listener) => {
    const receive = (
      _event: Electron.IpcRendererEvent,
      progress: BackupProgress | null,
    ) => listener(progress)
    ipcRenderer.on('backup:progress', receive)
    return () => {
      ipcRenderer.removeListener('backup:progress', receive)
    }
  },
  updateAlbum: (id, details) => ipcRenderer.invoke('album:update', id, details),
  addTracks: (id) => ipcRenderer.invoke('album:add-tracks', id),
  updateTrack: (id, details) => ipcRenderer.invoke('track:update', id, details),
  setAlbumDanceStyle: (change) =>
    ipcRenderer.invoke('album:set-dance-style', change),
  fetchCdCatalog: (reference) =>
    ipcRenderer.invoke('album:cd-catalog', reference),
  fetchCdCatalogCover: (reference, source) =>
    ipcRenderer.invoke('album:cd-catalog-cover', reference, source),
  exportAlbumTrackCsv: (id) => ipcRenderer.invoke('album:csv-export', id),
  previewAlbumTrackCsv: (id, csv) =>
    ipcRenderer.invoke('album:csv-preview', id, csv),
  applyAlbumTrackCsv: (id, csv, revision) =>
    ipcRenderer.invoke('album:csv-apply', id, csv, revision),
  deleteAlbum: (id, trackIds, token) =>
    ipcRenderer.invoke('album:delete', id, trackIds, token),
  deleteTrack: (id) => ipcRenderer.invoke('track:delete', id),
  purgeTrack: (id, token) => ipcRenderer.invoke('track:purge', id, token),
  purgeDeletedTracks: (albumId, trackIds, token) =>
    ipcRenderer.invoke('album:purge-deleted-tracks', albumId, trackIds, token),
  restoreTrack: (id) => ipcRenderer.invoke('track:restore', id),
  showTrackInFolder: (id) => ipcRenderer.invoke('track:show-in-folder', id),
  openAlbumFolder: (id) => ipcRenderer.invoke('album:open-folder', id),
  rescan: () => ipcRenderer.invoke('library:rescan'),
  saveQueue: (entries) => ipcRenderer.invoke('queue:save', entries),
  savePlaylist: (id, details) =>
    ipcRenderer.invoke('playlist:save', id, details),
  deletePlaylist: (id) => ipcRenderer.invoke('playlist:delete', id),
  saveGroup: (id, details) => ipcRenderer.invoke('group:save', id, details),
  deleteGroup: (id) => ipcRenderer.invoke('group:delete', id),
  queuePlaylist: (id, mode) => ipcRenderer.invoke('playlist:queue', id, mode),
  chooseCover: (id) => ipcRenderer.invoke('cover:choose', id),
  importCover: (id, bytes, whenEmpty) =>
    ipcRenderer.invoke('cover:import', id, bytes, whenEmpty),
  adjustCover: (id, adjustment, expectedCoverPath) =>
    ipcRenderer.invoke('cover:adjust', id, adjustment, expectedCoverPath),
  savePreferences: (values) =>
    ipcRenderer.invoke('preferences:playback', values),
  saveTagPriority: (enabled) =>
    ipcRenderer.invoke('preferences:tag-priority', enabled),
  saveTempoUnit: (unit) => ipcRenderer.invoke('preferences:tempo-unit', unit),
  saveOtherTagSuggestions: (enabled) =>
    ipcRenderer.invoke('preferences:other-tag-suggestions', enabled),
  saveSidebarCollapsed: (collapsed) =>
    ipcRenderer.invoke('preferences:sidebar-collapsed', collapsed),
}
contextBridge.exposeInMainWorld('libraryApi', api)
