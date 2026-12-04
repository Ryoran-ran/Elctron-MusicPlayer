import { useEffect, useRef, useState } from 'react'
import { Download, History, RefreshCw, Search, X } from 'lucide-react'
import {
  HISTORY_LABELS,
  HISTORY_LIMIT,
  type HistoryFilter,
  type HistoryPage,
} from '../../shared/history'
import { errorMessage } from '../utils/errors'
import { formatTime } from './Player'
import '../styles/history.css'

export function HistoryPanel({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [filter, setFilter] = useState<HistoryFilter>({
    query: '',
    category: 'all',
  })
  const [cursors, setCursors] = useState<(number | undefined)[]>([undefined])
  const [page, setPage] = useState<HistoryPage | null>(null)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const result = await window.libraryApi.getHistory({
          ...filter,
          beforeId: cursors.at(-1),
        })
        if (active) {
          setPage(result)
          setError(null)
        }
      } catch (failure) {
        if (active) setError(errorMessage(failure))
      } finally {
        if (active) setLoading(false)
      }
    }
    setLoading(true)
    const delay = setTimeout(() => void load(), 150)
    const interval =
      cursors.length === 1 ? setInterval(() => void load(), 5000) : null
    return () => {
      active = false
      clearTimeout(delay)
      if (interval) clearInterval(interval)
    }
  }, [filter, cursors, revision])
  function update(next: Partial<HistoryFilter>) {
    setFilter((current) => ({ ...current, ...next }))
    setCursors([undefined])
  }
  async function toggle() {
    if (!page || working) return
    setWorking(true)
    setError(null)
    try {
      const result = await window.libraryApi.setHistoryEnabled(!page.enabled)
      setPage((current) =>
        current ? { ...current, enabled: result.enabled } : result,
      )
      setRevision((value) => value + 1)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setWorking(false)
    }
  }
  async function exportCSV() {
    setWorking(true)
    setError(null)
    setMessage(null)
    try {
      const result = await window.libraryApi.exportHistory(filter)
      if (result)
        setMessage(`${result.count.toLocaleString()}件を書き出しました。`)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setWorking(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="history-dialog"
      aria-labelledby="history-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!working) onClose()
      }}
    >
      <header className="editor-heading">
        <h2 id="history-title">
          <History size={22} /> 使用履歴
        </h2>
        <button
          className="icon-button"
          aria-label="使用履歴を閉じる"
          disabled={working}
          onClick={onClose}
        >
          <X size={22} />
        </button>
      </header>
      <div className="history-toolbar">
        <button
          className="history-switch"
          role="switch"
          aria-label="履歴を記録する"
          aria-checked={page?.enabled ?? false}
          disabled={!page || working}
          onClick={() => void toggle()}
        >
          <span className="history-switch-track">
            <i />
          </span>
          <strong>履歴を記録する</strong>
          <span>{page?.enabled ? 'オン' : 'オフ'}</span>
        </button>
        <div>
          <button
            className="button secondary"
            disabled={working || loading}
            onClick={() => setRevision((value) => value + 1)}
          >
            <RefreshCw size={15} />
            更新
          </button>
          <button
            className="button primary"
            disabled={working || loading || !page?.total}
            title="検索条件に一致するすべての履歴を書き出します"
            onClick={() => void exportCSV()}
          >
            <Download size={15} />
            CSVを書き出す
          </button>
        </div>
      </div>
      <div className="history-filters">
        <label className="history-search">
          <Search size={17} />
          <input
            type="search"
            aria-label="履歴を検索"
            placeholder="曲名・アルバム名・端末名・内容で検索"
            maxLength={200}
            value={filter.query}
            onChange={(event) => update({ query: event.target.value })}
          />
        </label>
        <select
          aria-label="履歴の種類"
          value={filter.category}
          onChange={(event) =>
            update({
              category: event.target.value as HistoryFilter['category'],
            })
          }
        >
          <option value="all">すべて</option>
          <option value="playback">再生・選択</option>
          <option value="operation">操作・設定</option>
          <option value="error">エラー</option>
        </select>
        <label>
          開始日
          <input
            type="date"
            aria-label="履歴の開始日"
            value={filter.from ?? ''}
            onChange={(event) =>
              update({ from: event.target.value || undefined })
            }
          />
        </label>
        <label>
          終了日
          <input
            type="date"
            aria-label="履歴の終了日"
            value={filter.to ?? ''}
            onChange={(event) =>
              update({ to: event.target.value || undefined })
            }
          />
        </label>
      </div>
      {(error || page?.error) && (
        <p className="notice" role="alert">
          {error ?? page?.error}
        </p>
      )}
      {message && (
        <p className="history-message" role="status">
          {message}
        </p>
      )}
      <div className="history-scroll" aria-busy={loading}>
        <table className="history-table">
          <thead>
            <tr>
              <th>日時・種類</th>
              <th>曲 / アルバム</th>
              <th>操作元</th>
              <th>位置 / 速度</th>
              <th>内容</th>
            </tr>
          </thead>
          <tbody>
            {page?.entries.map((item) => (
              <tr key={item.id} data-history-kind={item.kind}>
                <td>
                  <time dateTime={item.at}>
                    {new Date(item.at).toLocaleString('ja-JP', {
                      hour12: false,
                    })}
                  </time>
                  <span
                    className={`history-kind ${item.kind === 'error' ? 'is-error' : ''}`}
                  >
                    {HISTORY_LABELS[item.kind]}
                  </span>
                </td>
                <td>
                  <strong>{item.track?.title ?? '—'}</strong>
                  <small>{item.track?.albumTitle}</small>
                </td>
                <td>{item.actor.name}</td>
                <td>
                  {item.position == null ? '—' : formatTime(item.position)}
                  <small>{item.speed == null ? '' : `${item.speed}%`}</small>
                </td>
                <td>{item.detail || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!page?.entries.length && (
          <p className="history-empty">
            {loading ? '履歴を読み込んでいます…' : '表示する履歴はありません。'}
          </p>
        )}
      </div>
      <footer className="history-footer">
        <span>
          {page?.total.toLocaleString() ?? 0}件 · このPCに保存（直近
          {HISTORY_LIMIT.toLocaleString()}件）
        </span>
        <div>
          <button
            className="button secondary"
            disabled={cursors.length === 1 || loading || working}
            onClick={() => setCursors((current) => current.slice(0, -1))}
          >
            前の100件
          </button>
          <span>{cursors.length}ページ</span>
          <button
            className="button secondary"
            disabled={!page?.hasMore || loading || working}
            onClick={() =>
              setCursors((current) => [...current, page?.entries.at(-1)?.id])
            }
          >
            次の100件
          </button>
        </div>
      </footer>
    </dialog>
  )
}
