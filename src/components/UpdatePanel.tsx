import { useEffect, useRef, useState } from 'react'
import { ExternalLink, RefreshCw, X } from 'lucide-react'
import type { UpdateInfo, UpdateResult } from '../../shared/updates'
import { errorMessage } from '../utils/errors'
import '../styles/updates.css'

export function UpdatePanel({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [result, setResult] = useState<UpdateResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    let active = true
    void window.libraryApi.getUpdateInfo().then(
      (value) => {
        if (active) setInfo(value)
      },
      (failure) => {
        if (active) setError(errorMessage(failure))
      },
    )
    return () => {
      active = false
      element?.close()
    }
  }, [])
  async function check() {
    setChecking(true)
    setError(null)
    try {
      setResult(await window.libraryApi.checkForUpdates())
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setChecking(false)
    }
  }
  async function open() {
    try {
      await window.libraryApi.openReleasePage()
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  return (
    <dialog
      ref={dialog}
      className="update-dialog"
      aria-labelledby="update-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header className="editor-heading">
        <h2 id="update-title">アプリの更新</h2>
        <button
          className="icon-button"
          aria-label="アプリの更新を閉じる"
          onClick={onClose}
        >
          <X size={22} />
        </button>
      </header>
      <div className="update-version">
        <strong>Dance Music Library</strong>
        <span>バージョン {info?.currentVersion ?? '…'}</span>
        <small>
          {info?.architecture === 'arm64'
            ? 'Apple Silicon'
            : info?.architecture === 'x64'
              ? 'Intel Mac'
              : ''}
          {info && !info.packaged ? ' · 開発版' : ''}
        </small>
      </div>
      <p className="update-help">
        更新を確認し、ダウンロードしたアプリに入れ替えます。入れ替える前にアプリを終了してください。音源や設定は引き継がれます。
      </p>
      <p className="update-help">更新前のバックアップをおすすめします。</p>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <div role="status" className="update-status">
        {checking
          ? '更新を確認しています…'
          : result?.status === 'available'
            ? `新しいバージョン ${result.latestVersion} を利用できます。`
            : result?.status === 'current'
              ? '利用できる新しい更新はありません。'
              : result?.status === 'unpublished'
                ? '配布版はまだ公開されていません。'
                : '「更新を確認」を押すと、公開バージョンを確認します。'}
      </div>
      {result?.status === 'available' && result.notes && (
        <section className="update-notes">
          <h3>更新内容</h3>
          <p>{result.notes}</p>
        </section>
      )}
      <footer className="update-actions">
        <button
          className="button secondary"
          disabled={checking || !info}
          onClick={() => void check()}
        >
          <RefreshCw size={16} />
          更新を確認
        </button>
        <button
          className={`button ${result?.status === 'available' ? 'primary' : 'secondary'}`}
          onClick={() => void open()}
        >
          <ExternalLink size={16} />
          {result?.status === 'available'
            ? 'ダウンロードページを開く'
            : '配布ページを開く'}
        </button>
      </footer>
    </dialog>
  )
}
