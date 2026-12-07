import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Activity, Download, Flag } from 'lucide-react'
import type { DiagnosticJournal } from './diagnostics/journal'
import type { LocalPlayback } from './providers/local'

export function PortableDiagnostics({
  journal,
  playback,
  notify,
}: {
  journal: DiagnosticJournal
  playback: LocalPlayback
  notify: (text: string, kind: 'success' | 'error') => void
}) {
  const status = useSyncExternalStore(journal.subscribe, journal.snapshot)
  const [busy, setBusy] = useState(false)
  const download = useRef<{
    url: string
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  useEffect(
    () => () => {
      if (download.current) {
        clearTimeout(download.current.timer)
        URL.revokeObjectURL(download.current.url)
      }
    },
    [],
  )
  async function run(exporting: boolean) {
    if (busy) return
    setBusy(true)
    try {
      if (!exporting) {
        await journal.report(playback.diagnosticSnapshot())
        notify('音が出ない状態を診断ログに記録しました。', 'success')
        return
      }
      journal.record('export-request', playback.diagnosticSnapshot())
      const data = await journal.export()
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json',
      })
      if (download.current) {
        clearTimeout(download.current.timer)
        URL.revokeObjectURL(download.current.url)
      }
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `Dance-Music-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
      document.body.append(anchor)
      anchor.click()
      anchor.remove()
      download.current = {
        url,
        timer: setTimeout(() => {
          URL.revokeObjectURL(url)
          download.current = null
        }, 60000),
      }
    } catch (error) {
      notify(
        error instanceof Error
          ? error.message
          : '診断ログを出力できませんでした。',
        'error',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="portable-panel portable-diagnostics">
      <summary>
        <Activity size={18} />
        再生の診断
      </summary>
      <p>
        音が出なくなったら、再起動する前に状態を記録してください。再生は止まりません。
      </p>
      <button disabled={busy} onClick={() => void run(false)}>
        <Flag size={18} />
        音が出ない状態を記録
      </button>
      <button disabled={busy} onClick={() => void run(true)}>
        <Download size={18} />
        診断ログを出力
      </button>
      <small>
        端末再生の状態を自動記録します。再起動後も保持し、最大2,000件・約4MiBで古い記録から削除します。音源・曲名・接続用URLは含みません。
      </small>
      <small role="status">
        保存済み {status.entries}件
        {status.dropped ? `・記録の混雑による省略 ${status.dropped}件` : ''}
      </small>
      {status.error && (
        <p role="alert" className="remote-error">
          {status.error}
        </p>
      )}
    </details>
  )
}
