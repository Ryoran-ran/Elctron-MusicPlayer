import { useEffect, useRef, useState } from 'react'
import { Archive, History, ExternalLink, Settings, X } from 'lucide-react'
import { PREVIEW_VIEWPORTS, type PreviewViewport } from '../../shared/preview'
import { errorMessage } from '../utils/errors'
import '../styles/settings.css'

export function SettingsPanel({
  backupDisabled,
  onBackup,
  onHistory,
  tagPriority,
  showOtherTagSuggestions,
  displayDisabled,
  onTagPriorityChange,
  onOtherTagSuggestionsChange,
  onClose,
}: {
  backupDisabled: boolean
  onBackup: () => void
  onHistory: () => void
  tagPriority: boolean
  showOtherTagSuggestions: boolean
  displayDisabled: boolean
  onTagPriorityChange: (enabled: boolean) => Promise<void>
  onOtherTagSuggestionsChange: (enabled: boolean) => Promise<void>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [viewport, setViewport] = useState<PreviewViewport>('phone')
  const [working, setWorking] = useState(false)
  const [savingDisplay, setSavingDisplay] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const focus = document.activeElement
    const element = dialog.current
    element?.showModal()
    return () => {
      element?.close()
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus()
    }
  }, [])
  async function openPreview() {
    if (working) return
    setWorking(true)
    setError(null)
    try {
      await window.libraryApi.openPortablePreview(viewport)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }
  async function saveDisplay(save: () => Promise<void>) {
    setSavingDisplay(true)
    setError(null)
    try {
      await save()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSavingDisplay(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="settings-dialog"
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!working) onClose()
      }}
    >
      <header className="editor-heading">
        <h2 id="settings-title">
          <Settings size={23} />
          設定
        </h2>
        <button
          className="icon-button"
          aria-label="設定を閉じる"
          disabled={working}
          onClick={onClose}
        >
          <X size={22} />
        </button>
      </header>
      <div className="settings-choices">
        <button
          aria-label="バックアップ"
          disabled={working || backupDisabled}
          onClick={onBackup}
        >
          <Archive size={22} />
          <span>
            <strong>バックアップ</strong>
            <small>ライブラリの保存・復元</small>
          </span>
        </button>
        <button aria-label="使用履歴" disabled={working} onClick={onHistory}>
          <History size={22} />
          <span>
            <strong>使用履歴</strong>
            <small>再生・操作の記録</small>
          </span>
        </button>
      </div>
      <section className="settings-display" aria-labelledby="display-title">
        <h3 id="display-title">表示設定</h3>
        <label>
          <input
            type="checkbox"
            role="switch"
            checked={tagPriority}
            disabled={working || savingDisplay || displayDisabled}
            onChange={(event) => {
              const enabled = event.target.checked
              void saveDisplay(() => onTagPriorityChange(enabled))
            }}
          />
          タグを優先
        </label>
        <p>
          曲一覧でダンス種目と再生時間を大きく表示します。接続中のPortable版にも反映します。
        </p>
        <label>
          <input
            type="checkbox"
            role="switch"
            checked={showOtherTagSuggestions}
            disabled={working || savingDisplay || displayDisabled}
            onChange={(event) => {
              const enabled = event.target.checked
              void saveDisplay(() => onOtherTagSuggestionsChange(enabled))
            }}
          />
          その他のタグ候補を表示
        </label>
        <p>曲・アルバムの編集画面に候補ボタンを表示します。</p>
      </section>
      <section className="settings-preview" aria-labelledby="preview-title">
        <h3 id="preview-title">Portable版のテスト画面</h3>
        <p>別ウィンドウで表示します。保存曲・端末登録はテスト画面専用です。</p>
        <div>
          <label>
            表示サイズ
            <select
              aria-label="テスト画面の表示サイズ"
              value={viewport}
              disabled={working}
              onChange={(event) =>
                setViewport(event.target.value as PreviewViewport)
              }
            >
              {Object.entries(PREVIEW_VIEWPORTS).map(([key, size]) => (
                <option key={key} value={key}>
                  {size.label}（幅{size.width}px）
                </option>
              ))}
            </select>
          </label>
          <button
            className="button primary"
            disabled={working}
            onClick={() => void openPreview()}
          >
            <ExternalLink size={17} />
            {working ? '開いています…' : 'テスト画面を開く'}
          </button>
        </div>
        <small>
          開いている場合は同じウィンドウのサイズを変更します。iPhone固有の動作は実機で確認してください。
        </small>
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
      </section>
    </dialog>
  )
}
