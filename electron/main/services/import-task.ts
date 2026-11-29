import { randomUUID } from 'node:crypto'
import type { ImportProgress } from '../../../shared/import'

export class ImportTask {
  readonly controller = new AbortController()
  private lastSent = 0
  progress: ImportProgress = {
    id: randomUUID(),
    phase: 'discovering',
    totalFiles: 0,
    processedFiles: 0,
    imported: 0,
    skipped: 0,
    copiedBytes: 0,
    totalBytes: 0,
    analyzedFiles: 0,
    totalToAnalyze: 0,
    currentFile: null,
    canCancel: true,
  }

  constructor(private readonly notify: (progress: ImportProgress) => void) {}

  get signal(): AbortSignal {
    return this.controller.signal
  }

  check(): void {
    this.signal.throwIfAborted()
  }

  update(values: Partial<ImportProgress>, force = false): void {
    const phaseChanged = values.phase && values.phase !== this.progress.phase
    this.progress = { ...this.progress, ...values }
    if (force || phaseChanged || Date.now() - this.lastSent >= 75) {
      this.lastSent = Date.now()
      this.notify({ ...this.progress })
    }
  }

  cancel(): boolean {
    if (this.signal.aborted) return true
    if (!this.progress.canCancel) return false
    this.controller.abort()
    this.update({ phase: 'cancelling', canCancel: false }, true)
    return true
  }
}

export function isImportAborted(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted && error instanceof Error && error.name === 'AbortError'
}
