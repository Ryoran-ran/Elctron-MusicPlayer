export type ImportPhase =
  'discovering' | 'copying' | 'analyzing' | 'committing' | 'cancelling'

export const coverNames = /^(cover|front|folder)\.(jpg|jpeg|png|webp)$/i
export const audioExtensions = /\.(mp3|m4a|wav)$/i

export interface ImportProgress {
  id: string
  phase: ImportPhase
  totalFiles: number
  processedFiles: number
  imported: number
  skipped: number
  copiedBytes: number
  totalBytes: number
  analyzedFiles: number
  totalToAnalyze: number
  currentFile: string | null
  canCancel: boolean
}

export interface AudioImportDraft {
  id: string
  albumId?: number
  albums: { title: string; source: string; fileCount: number }[]
  portableAlbumMatches?: { title: string; matched: number }[]
}
