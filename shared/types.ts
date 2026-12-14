import type { UpdateInfo, UpdateResult } from './updates'
import type { PlaybackMode, PlaybackSettings } from './playback'
import type { CoverAdjustment } from './cover'
import type { QueueEntry } from './queue'
import type { Playlist, PlaylistDetails, PlaylistQueueMode } from './playlists'
import type { AudioImportDraft, ImportProgress } from './import'
import type { BackupInfo, BackupProgress, RestoreResult } from './backup'
import type { AlbumCsvPreview } from './album-track-csv'
import type { TrackDanceStyleChange } from './tags'
import type { AlbumGroup, AlbumGroupDetails } from './groups'
import type { HistoryInput, HistoryFilter, HistoryPage } from './history'
import type { TempoUnit } from './tempo'
import type {
  RemoteStatus,
  RemotePlayback,
  RemoteRequest,
  RemoteResult,
  RemoteCertificateInfo,
} from './remote'

export interface Track {
  id: number
  albumId: number
  title: string
  artist: string
  trackNumber: number
  filePath: string
  duration: number | null
  bpm?: number | null
  missing: boolean
  memo: string
  deletedAt: string | null
  tags: string[]
}

export interface Album {
  id: number
  title: string
  artist: string
  folderPath: string
  coverPath: string | null
  coverAdjustment: CoverAdjustment
  memo: string
  tracks: Track[]
  deletedTracks: Track[]
  tags: string[]
}

export interface AlbumDetails {
  title: string
  artist: string
  memo: string
  tags?: string[]
}

export interface TrackDetails {
  title: string
  artist: string
  trackNumber: number
  bpm?: number | null
  memo: string
  tags?: string[]
}

export interface PortableTrackLink {
  fromAlbumId: number
  fromTrackId: number
  albumId: number
  trackId: number
  hash: string
}

export interface LibrarySnapshot {
  root: string
  token: string
  albums: Album[]
  queue: QueueEntry[]
  playlists: Playlist[]
  groups: AlbumGroup[]
  warnings: string[]
  portableTrackLinks?: PortableTrackLink[]
  importSummary?: { imported: number; skipped: number; cancelled?: boolean }
}

export interface PurgeDeletedTracksResult {
  library: LibrarySnapshot
  failure: string | null
}

export interface Preferences extends PlaybackSettings {
  libraryRoot: string | null
  volume: number
  speed: number
  playbackMode: PlaybackMode
  tagPriority: boolean
  tempoUnit: TempoUnit
  showOtherTagSuggestions: boolean
  sidebarCollapsed: boolean
  width: number
  height: number
}

export interface AppState {
  library: LibrarySnapshot | null
  preferences: Preferences
  notice: string | null
}

export interface LibraryApi {
  openPortablePreview(
    viewport: import('./preview').PreviewViewport,
    mode?: import('./preview').PreviewMode,
  ): Promise<void>
  getUpdateInfo(): Promise<UpdateInfo>
  checkForUpdates(): Promise<UpdateResult>
  openReleasePage(): Promise<void>
  recordHistory(input: HistoryInput): Promise<boolean>
  getHistory(filter: HistoryFilter): Promise<HistoryPage>
  setHistoryEnabled(enabled: boolean): Promise<HistoryPage>
  exportHistory(filter: HistoryFilter): Promise<{ count: number } | null>
  getRemoteStatus(): Promise<RemoteStatus>
  startRemote(): Promise<RemoteStatus>
  copyRemoteUrl(url: string): Promise<void>
  getRemoteCertificateInfo(): Promise<RemoteCertificateInfo>
  shareRemoteCertificate(): Promise<void>
  saveRemoteCertificate(): Promise<boolean>
  setPortableRemoteEnabled(enabled: boolean): Promise<RemoteStatus>
  disconnectRemote(): Promise<RemoteStatus>
  stopRemote(): Promise<RemoteStatus>
  forgetRemoteDevice(id: string): Promise<RemoteStatus>
  renameRemoteDevice(id: string, name: string): Promise<RemoteStatus>
  onRemoteStatus(listener: (status: RemoteStatus) => void): () => void
  publishRemotePlayback(state: RemotePlayback): Promise<void>
  onRemoteCommand(listener: (request: RemoteRequest) => void): () => void
  completeRemoteCommand(result: RemoteResult): Promise<void>
  initialize(): Promise<AppState>
  onPortableAlbumImported(
    listener: (library: LibrarySnapshot) => void,
  ): () => void
  importAudio(): Promise<LibrarySnapshot | null>
  chooseAudioImport(): Promise<AudioImportDraft | null>
  prepareDroppedAudio(
    files: File[],
    albumId?: number,
  ): Promise<AudioImportDraft | null>
  confirmAudioImport(id: string, albumNames: string[]): Promise<LibrarySnapshot>
  discardAudioImport(id: string): Promise<void>
  getImportProgress(): Promise<ImportProgress | null>
  onImportProgress(
    listener: (progress: ImportProgress | null) => void,
  ): () => void
  cancelImport(id: string): Promise<boolean>
  createBackup(): Promise<BackupInfo | null>
  chooseBackup(): Promise<BackupInfo | null>
  restoreBackup(id: string): Promise<RestoreResult | null>
  openBackupFolder(id: string): Promise<void>
  getBackupProgress(): Promise<BackupProgress | null>
  onBackupProgress(
    listener: (progress: BackupProgress | null) => void,
  ): () => void
  cancelBackup(id: string): Promise<boolean>
  updateAlbum(albumId: number, details: AlbumDetails): Promise<LibrarySnapshot>
  addTracks(albumId: number): Promise<LibrarySnapshot | null>
  updateTrack(trackId: number, details: TrackDetails): Promise<LibrarySnapshot>
  setAlbumDanceStyle(change: {
    token: string
    albumId: number
    tracks: TrackDanceStyleChange[]
  }): Promise<LibrarySnapshot>
  fetchCdCatalog(reference: string): Promise<string>
  fetchCdCatalogCover(reference: string, source: string): Promise<string>
  exportAlbumTrackCsv(albumId: number): Promise<boolean>
  previewAlbumTrackCsv(albumId: number, csv: string): Promise<AlbumCsvPreview>
  applyAlbumTrackCsv(
    albumId: number,
    csv: string,
    revision: string,
  ): Promise<LibrarySnapshot>
  deleteAlbum(
    albumId: number,
    trackIds: number[],
    libraryToken: string,
  ): Promise<LibrarySnapshot>
  deleteTrack(trackId: number): Promise<LibrarySnapshot>
  purgeTrack(trackId: number, libraryToken: string): Promise<LibrarySnapshot>
  purgeDeletedTracks(
    albumId: number,
    trackIds: number[],
    libraryToken: string,
  ): Promise<PurgeDeletedTracksResult>
  restoreTrack(trackId: number): Promise<LibrarySnapshot>
  showTrackInFolder(trackId: number): Promise<void>
  openAlbumFolder(albumId: number): Promise<void>
  rescan(): Promise<LibrarySnapshot>
  chooseCover(albumId: number): Promise<LibrarySnapshot | null>
  importCover(
    albumId: number,
    bytes: ArrayBuffer,
    whenEmpty?: { token: string },
  ): Promise<LibrarySnapshot>
  adjustCover(
    albumId: number,
    adjustment: CoverAdjustment,
    expectedCoverPath: string,
  ): Promise<LibrarySnapshot>
  saveQueue(entries: QueueEntry[]): Promise<LibrarySnapshot>
  savePlaylist(
    id: number | null,
    details: PlaylistDetails,
  ): Promise<LibrarySnapshot>
  deletePlaylist(id: number): Promise<LibrarySnapshot>
  saveGroup(
    id: number | null,
    details: AlbumGroupDetails,
  ): Promise<LibrarySnapshot>
  deleteGroup(id: number): Promise<LibrarySnapshot>
  queuePlaylist(id: number, mode: PlaylistQueueMode): Promise<LibrarySnapshot>
  savePreferences(
    values: Pick<Preferences, 'volume' | 'speed' | 'playbackMode'> &
      Partial<PlaybackSettings>,
  ): Promise<void>
  saveTagPriority(enabled: boolean): Promise<void>
  saveTempoUnit(unit: TempoUnit): Promise<void>
  saveOtherTagSuggestions(enabled: boolean): Promise<void>
  saveSidebarCollapsed(collapsed: boolean): Promise<void>
}

export function mediaUrl(
  token: string,
  kind: 'track' | 'cover',
  id: number,
): string {
  return `dance-media://${token}/${kind}/${id}`
}

export function coverUrl(token: string, id: number, coverPath: string): string {
  return `${mediaUrl(token, 'cover', id)}?v=${encodeURIComponent(coverPath)}`
}
