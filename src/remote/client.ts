import type {
  RemoteCommand,
  RemoteLibrary,
  RemotePlayback,
  RemoteSession,
  RemoteSettings,
} from '../../shared/remote'
import type { CollectionManager } from './collections'
import type { LibraryViewEntity } from '../features/library/view-state'

export type LocalEngine = 'webAudio' | 'direct'

export type ConnectionPhase =
  | 'idle'
  | 'loading'
  | 'register'
  | 'connected'
  | 'offline'
  | 'revoked'
  | 'failed'
export interface MusicSnapshot {
  phase: ConnectionPhase
  connected: boolean
  library: RemoteLibrary | null
  player: RemotePlayback | null
  loadingTrack?: boolean
  leadInEnabled?: boolean
  engine?: LocalEngine
  canSwitchEngine?: boolean
  session: RemoteSession | null
  error: string | null
}
export interface AlbumSaveStatus {
  source: 'pc' | 'device' | 'sample'
  managedByPC?: boolean
  saved: number
  total: number | null
}
export interface MusicClient {
  readonly target: 'remote' | 'local'
  readonly coverVersion?: number
  libraryViewKey?: (type: LibraryViewEntity, id: number) => string | undefined
  snapshot(): MusicSnapshot
  subscribe(listener: () => void): () => void
  command(
    command: RemoteCommand,
    expectedControlId?: string | null,
  ): Promise<void>
  saveLocalPlaybackSettings?: (
    settings: RemoteSettings,
    leadInEnabled: boolean,
    engine: LocalEngine,
    signal: AbortSignal,
  ) => Promise<void>
  claim(takeOverFrom?: string): Promise<RemoteSession>
  release(expectedControlId?: string | null): Promise<RemoteSession>
  reconnect(): Promise<void>
  loadCover?: (source: string, signal: AbortSignal) => Promise<Blob>
  albumSaveStatus?: (albumId: number) => AlbumSaveStatus | undefined
  collections?: CollectionManager
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}
