import {
  DIAGNOSTIC_LIMITS,
  diagnosticBytes,
  type DiagnosticRecord,
  type DiagnosticPersistence,
} from '../diagnostics/journal'

// Separate database: logging cannot block a music-library transaction or
// require migration/replacement of saved audio or registration data.
export function diagnosticPersistence(): DiagnosticPersistence {
  let database: Promise<IDBDatabase> | null = null
  const open = () =>
    (database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('dance-portable-diagnostics', 1)
      req.onupgradeneeded = () => {
        req.result.createObjectStore('events', {
          keyPath: 'sequence',
          autoIncrement: true,
        })
        req.result
          .createObjectStore('meta')
          .put({ entries: 0, bytes: 0 }, 'usage')
      }
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close()
          database = null
        }
        resolve(req.result)
      }
      req.onerror = () => {
        database = null
        reject(req.error)
      }
      req.onblocked = () => {
        database = null
        reject(new Error('診断ログの保存先を開けません。'))
      }
    }))
  return {
    async append(records) {
      const db = await open()
      return new Promise((resolve, reject) => {
        const tx = db.transaction(['events', 'meta'], 'readwrite')
        const events = tx.objectStore('events'),
          meta = tx.objectStore('meta')
        let totals = { entries: 0, bytes: 0 }
        tx.oncomplete = () => resolve(totals)
        tx.onabort = tx.onerror = () =>
          reject(tx.error ?? new Error('診断ログを保存できません。'))
        const usage = meta.get('usage')
        usage.onsuccess = () => {
          if (
            !usage.result ||
            !Number.isSafeInteger(usage.result.entries) ||
            usage.result.entries < 0 ||
            !Number.isSafeInteger(usage.result.bytes) ||
            usage.result.bytes < 0
          ) {
            tx.abort()
            return
          }
          totals = usage.result
          for (const record of records) {
            const bytes = diagnosticBytes(record)
            if (bytes > DIAGNOSTIC_LIMITS.recordBytes) continue
            events.add({ record, bytes })
            totals.entries++
            totals.bytes += bytes
          }
          const excess = () =>
            totals.entries > DIAGNOSTIC_LIMITS.entries ||
            totals.bytes > DIAGNOSTIC_LIMITS.bytes
          if (!excess()) {
            meta.put(totals, 'usage')
            return
          }
          const cursor = events.openCursor()
          cursor.onsuccess = () => {
            const item = cursor.result
            if (item && excess()) {
              totals.entries--
              totals.bytes -= item.value.bytes
              item.delete()
              item.continue()
            } else meta.put(totals, 'usage')
          }
        }
      })
    },
    async read() {
      const db = await open()
      return new Promise<DiagnosticRecord[]>((resolve, reject) => {
        const tx = db.transaction('events')
        const request = tx.objectStore('events').getAll()
        request.onsuccess = () =>
          resolve(request.result.map((item) => item.record))
        request.onerror = () => reject(request.error)
      })
    },
  }
}
