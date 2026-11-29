import type { LibrarySnapshot } from './types'

export interface BackupInfo {
  id: string
  path: string
  createdAt: string
  albumCount: number
  trackCount: number
  deletedTrackCount: number
  fileCount: number
  totalBytes: number
  missingFiles: number
}

export interface RestoreResult {
  library: LibrarySnapshot
  recovery: { id: string; path: string; isBackup: boolean }
}

export interface BackupProgress {
  id: string
  operation: 'backup' | 'inspect' | 'restore'
  phase:
    | 'preparing'
    | 'copying'
    | 'verifying'
    | 'protecting'
    | 'switching'
    | 'cancelling'
  completedFiles: number
  totalFiles: number
  copiedBytes: number
  totalBytes: number
  currentFile: string | null
  canCancel: boolean
}
