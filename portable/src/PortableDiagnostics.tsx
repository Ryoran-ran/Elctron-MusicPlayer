import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Download, Flag, CheckCircle2, RotateCcw } from 'lucide-react'
import type { DiagnosticJournal } from './diagnostics/journal'
import type { LocalPlayback } from './providers/local'

export function PortableDiagnostics({
  journal,
  local,
  playback,
  notify,
  onRecover,
  recovering,
}: {
  local: boolean
  journal: DiagnosticJournal
  playback: LocalPlayback
  notify: (text: string, kind: 'success' | 'error') => void
  onRecover?: () => void
  recovering: boolean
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
  async function run(action: 'export' | 'no-sound' | 'sound-present') {
    if (busy) return
    setBusy(true)
    try {
      if (action !== 'export') {
        await journal.report(playback.incidentSnapshot(), action)
        notify(
          action === 'no-sound'
            ? '音が出ない状態を診断ログに記録しました。'
            : '正常に聞こえる状態を診断ログに記録しました。',
          'success',
        )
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
    <section
      className="portable-panel portable-diagnostics"
      aria-label="診断操作"
    >
      <strong>
        端末の再生方式{' '}
        {playback.direct ? '直接再生（試験版）' : '標準（Web Audio）'}
      </strong>
      <p>
        音が出ないときは曲を変える前に状態を記録してください。再生は止まりません。
        {local &&
          '記録後に停止し、再生設定で方式を切り替えます。端末の音量を下げて同じ曲を再生し、聞こえた場合も記録してください。'}
      </p>
      <button disabled={busy} onClick={() => void run('no-sound')}>
        <Flag size={18} />
        音が出ない状態を記録
      </button>
      <button disabled={busy} onClick={() => void run('sound-present')}>
        <CheckCircle2 size={18} />
        正常に聞こえる状態を記録
      </button>
      {local && !playback.direct && onRecover && (
        <button disabled={busy} aria-disabled={recovering} onClick={onRecover}>
          <RotateCcw size={18} />
          {recovering ? '音声出力を復旧しています…' : '音声出力を復旧'}
        </button>
      )}
      <button disabled={busy} onClick={() => void run('export')}>
        <Download size={18} />
        診断ログを出力
      </button>
      <small>
        端末再生の状態を自動記録します。再起動後も保持し、最大2,000件・約4MiBで古い記録から削除します。音源・曲名・接続用URLは含みません。
      </small>
      <small>
        {playback.direct
          ? '直接再生では音声信号を測定できません。聞こえ方は上のボタンで記録してください。'
          : '表示中の再生では約2秒ごとに音声信号の大きさを記録します。曲の無音区間だけでは異常と判定しません。一時停止後も直前の測定結果を残します。'}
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
    </section>
  )
}
