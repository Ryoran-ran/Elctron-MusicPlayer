export const DIAGNOSTIC_REVISION = 2
export const DIAGNOSTIC_LIMITS = {
  entries: 2000,
  bytes: 4 * 1024 * 1024,
  recordBytes: 12 * 1024,
  pending: 128,
  memory: 128,
} as const
type Value =
  null | boolean | number | string | Value[] | { [key: string]: Value }
export interface DiagnosticRecord {
  id: string
  session: string
  at: string
  elapsed: number
  event: string
  state: Value
  detail: Value
}
export interface DiagnosticPersistence {
  append(
    records: DiagnosticRecord[],
  ): Promise<{ entries: number; bytes: number }>
  read(): Promise<DiagnosticRecord[]>
}

// Do not serialize browser objects, credentials, media URLs or error stacks.
function clean(value: unknown, depth = 0): Value {
  if (value == null || depth > 7) return null
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string')
    return value
      .replace(
        /(?:https?:|blob:|file:|dance-media:)[^\s"<>]*/gi,
        '[URL omitted]',
      )
      .slice(0, 512)
  if (Array.isArray(value))
    return value.slice(0, 8).map((item) => clean(item, depth + 1))
  if (typeof value !== 'object') return null
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 64)
      .flatMap(([key, item]) =>
        /token|password|credential|registration|pair|url|src|stack/i.test(key)
          ? []
          : [[key.slice(0, 80), clean(item, depth + 1)]],
      ),
  )
}
export const diagnosticBytes = (record: DiagnosticRecord) =>
  new TextEncoder().encode(JSON.stringify(record)).byteLength

// Storage and timers are independent of playback. There is only one writer,
// with bounded pending/recovery buffers, even if storage is slow or fails.
export class DiagnosticJournal {
  readonly session = crypto.randomUUID()
  private sequence = 0
  private pending: DiagnosticRecord[] = []
  private memory: DiagnosticRecord[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private writing: Promise<void> | null = null
  private retryAfter = 0
  private closed = false
  private listeners = new Set<() => void>()
  private status = {
    entries: 0,
    bytes: 0,
    dropped: 0,
    error: null as string | null,
  }
  constructor(
    private readonly persistence: DiagnosticPersistence,
    readonly version: string,
  ) {}
  snapshot = () => this.status
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private update(values: Partial<typeof this.status>) {
    this.status = { ...this.status, ...values }
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        /* Observers cannot affect playback or writes. */
      }
    }
  }
  record = (event: string, state: unknown, detail?: unknown): string | null => {
    try {
      if (this.closed) return null
      const record: DiagnosticRecord = {
        id: `${this.session}:${++this.sequence}`,
        session: this.session,
        at: new Date().toISOString(),
        elapsed: performance.now(),
        event: event.slice(0, 80),
        state: clean(state),
        detail: clean(detail),
      }
      if (diagnosticBytes(record) > DIAGNOSTIC_LIMITS.recordBytes) {
        this.update({ dropped: this.status.dropped + 1 })
        return null
      }
      this.memory.push(record)
      if (this.memory.length > DIAGNOSTIC_LIMITS.memory) this.memory.shift()
      this.pending.push(record)
      if (this.pending.length > DIAGNOSTIC_LIMITS.pending) {
        // Prefer retaining the user's incident marker when events arrive in a burst.
        const index = this.pending.findIndex(
          (item) => item.event !== 'user-report',
        )
        this.pending.splice(Math.max(0, index), 1)
        this.update({ dropped: this.status.dropped + 1 })
      }
      if (!this.timer && !this.writing) this.schedule()
      return record.id
    } catch {
      return null
    }
  }
  private schedule() {
    if (this.closed || this.timer || !this.pending.length) return
    this.timer = setTimeout(
      () => {
        this.timer = null
        void this.flush()
      },
      Math.max(1000, this.retryAfter - Date.now()),
    )
  }
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.writing) {
      await this.writing
      // A marker may arrive just after the previous writer's final batch.
      if (this.pending.length && !this.status.error) await this.flush()
      return
    }
    this.writing = this.write().finally(() => {
      this.writing = null
      this.schedule()
    })
    return this.writing
  }
  private async write() {
    while (this.pending.length) {
      const batch = this.pending.splice(0, 64)
      try {
        const totals = await this.persistence.append(batch)
        this.retryAfter = 0
        this.update({ ...totals, error: null })
      } catch {
        const retry = [...batch, ...this.pending]
        this.pending = retry.slice(-DIAGNOSTIC_LIMITS.pending)
        this.retryAfter = Date.now() + 10000
        this.update({
          dropped: this.status.dropped + retry.length - this.pending.length,
          error:
            '診断ログを端末に保存できません。現在のメモリー上の記録は出力できます。',
        })
        return
      }
    }
  }
  async report(
    state: unknown,
    symptom: 'no-sound' | 'sound-present' = 'no-sound',
  ) {
    const id = this.record('user-report', state, { symptom })
    if (!id) throw new Error('異常発生を記録できませんでした。')
    await this.flush()
    if (this.status.error) throw new Error(this.status.error)
    return id
  }
  async export() {
    await this.flush()
    let saved: DiagnosticRecord[] = []
    try {
      saved = await this.persistence.read()
    } catch {
      this.update({
        error:
          '保存済みの診断ログを読み出せません。現在のメモリー上の記録を出力します。',
      })
    }
    const unique = new Map(
      [...saved, ...this.memory, ...this.pending].map((record) => [
        record.id,
        record,
      ]),
    )
    const records = [...unique.values()]
      .sort(
        (a, b) =>
          a.at.localeCompare(b.at) ||
          a.session.localeCompare(b.session) ||
          a.elapsed - b.elapsed,
      )
      .slice(-DIAGNOSTIC_LIMITS.entries)
    let bytes = records.reduce(
      (sum, record) => sum + diagnosticBytes(record),
      0,
    )
    while (bytes > DIAGNOSTIC_LIMITS.bytes && records.length)
      bytes -= diagnosticBytes(records.shift()!)
    return {
      format: 'dance-portable-playback-diagnostics',
      schema: 1,
      diagnosticsRevision: DIAGNOSTIC_REVISION,
      version: this.version,
      exportedAt: new Date().toISOString(),
      currentSession: this.session,
      limits: DIAGNOSTIC_LIMITS,
      storageError: this.status.error,
      droppedInSession: this.status.dropped,
      records,
    }
  }
  dispose() {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    void this.flush()
    this.listeners.clear()
  }
}
