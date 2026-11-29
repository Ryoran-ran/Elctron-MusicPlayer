import { contextBridge, ipcRenderer } from 'electron'
import type { ImportProgress } from '../../shared/import'
import type { LibraryApi } from '../../shared/types'

const api: LibraryApi = {
  initialize: () => ipcRenderer.invoke('library:initialize'),
  importAudio: () => ipcRenderer.invoke('library:import-audio'),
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
  updateAlbum: (id, details) => ipcRenderer.invoke('album:update', id, details),
  addTracks: (id) => ipcRenderer.invoke('album:add-tracks', id),
  updateTrack: (id, details) => ipcRenderer.invoke('track:update', id, details),
  deleteTrack: (id) => ipcRenderer.invoke('track:delete', id),
  restoreTrack: (id) => ipcRenderer.invoke('track:restore', id),
  showTrackInFolder: (id) => ipcRenderer.invoke('track:show-in-folder', id),
  openAlbumFolder: (id) => ipcRenderer.invoke('album:open-folder', id),
  rescan: () => ipcRenderer.invoke('library:rescan'),
  saveQueue: (entries) => ipcRenderer.invoke('queue:save', entries),
  savePlaylist: (id, details) =>
    ipcRenderer.invoke('playlist:save', id, details),
  deletePlaylist: (id) => ipcRenderer.invoke('playlist:delete', id),
  queuePlaylist: (id, mode) => ipcRenderer.invoke('playlist:queue', id, mode),
  chooseCover: (id) => ipcRenderer.invoke('cover:choose', id),
  importCover: (id, bytes) => ipcRenderer.invoke('cover:import', id, bytes),
  adjustCover: (id, adjustment, expectedCoverPath) =>
    ipcRenderer.invoke('cover:adjust', id, adjustment, expectedCoverPath),
  savePreferences: (values) =>
    ipcRenderer.invoke('preferences:playback', values),
}
contextBridge.exposeInMainWorld('libraryApi', api)
