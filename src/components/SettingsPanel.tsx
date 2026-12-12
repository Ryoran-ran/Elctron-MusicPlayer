import { useEffect, useId, useRef, useState } from 'react'
import {
  Archive,
  ChevronRight,
  History,
  ExternalLink,
  Settings,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import {
  PREVIEW_VIEWPORTS,
  type PreviewMode,
  type PreviewViewport,
} from '../../shared/preview'
import { errorMessage } from '../utils/errors'
import '../styles/settings.css'

export function SettingsPanel({
  backupDisabled,
  onBackup,
  onHistory,
  onPlaybackSettings,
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
  onPlaybackSettings: () => void
  tagPriority: boolean
  showOtherTagSuggestions: boolean
  displayDisabled: boolean
  onTagPriorityChange: (enabled: boolean) => Promise<void>
  onOtherTagSuggestionsChange: (enabled: boolean) => Promise<void>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [viewport, setViewport] = useState<PreviewViewport>('phone')
  const [openingPreview, setOpeningPreview] = useState<PreviewMode | null>(null)
  const working = openingPreview !== null
  const [savingDisplay, setSavingDisplay] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [displayError, setDisplayError] = useState<string | null>(null)
  useEffect(() => {
    const focus = document.activeElement
    const element = dialog.current
    element?.showModal()
    return () => {
      element?.close()
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus()
    }
  }, [])
  async function openPreview(mode: PreviewMode) {
    if (working) return
    setOpeningPreview(mode)
    setPreviewError(null)
    try {
      await window.libraryApi.openPortablePreview(viewport, mode)
    } catch (error) {
      setPreviewError(errorMessage(error))
    } finally {
      setOpeningPreview(null)
    }
  }
  async function saveDisplay(save: () => Promise<void>) {
    setSavingDisplay(true)
    setDisplayError(null)
    try {
      await save()
    } catch (failure) {
      setDisplayError(errorMessage(failure))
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
      <header className="settings-heading">
        <h2 id="settings-title">
          <span className="settings-heading-icon">
            <Settings size={20} aria-hidden="true" />
          </span>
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
      <div className="settings-body">
        <div className="settings-choices">
          <button
            type="button"
            aria-label="再生設定"
            disabled={working}
            onClick={onPlaybackSettings}
          >
            <SlidersHorizontal size={20} aria-hidden="true" />
            <span>
              <strong>再生設定</strong>
              <small>曲の選択、タイマー、フェードアウト</small>
            </span>
            <ChevronRight
              size={16}
              aria-hidden="true"
              className="settings-choice-arrow"
            />
          </button>
        </div>
        <section aria-labelledby="display-title">
          <h3 id="display-title">表示設定</h3>
          <div className="settings-switches">
            <SettingSwitch
              label="タグを優先"
              description="このPCの曲一覧でダンス種目と再生時間を強調します。"
              checked={tagPriority}
              disabled={working || savingDisplay || displayDisabled}
              onChange={(enabled) =>
                void saveDisplay(() => onTagPriorityChange(enabled))
              }
            />
            <SettingSwitch
              label="その他のタグ候補を表示"
              description="曲・アルバムの編集画面に候補ボタンを表示します。"
              checked={showOtherTagSuggestions}
              disabled={working || savingDisplay || displayDisabled}
              onChange={(enabled) =>
                void saveDisplay(() => onOtherTagSuggestionsChange(enabled))
              }
            />
          </div>
          {displayError && (
            <p className="notice error" role="alert">
              {displayError}
            </p>
          )}
        </section>
        <section aria-labelledby="settings-library-title">
          <h3 id="settings-library-title">ライブラリ管理</h3>
          <div className="settings-choices">
            <button
              type="button"
              aria-label="バックアップ"
              disabled={working || backupDisabled}
              onClick={onBackup}
            >
              <Archive size={20} aria-hidden="true" />
              <span>
                <strong>バックアップ</strong>
                <small>ライブラリの保存・復元</small>
              </span>
              <ChevronRight
                size={16}
                aria-hidden="true"
                className="settings-choice-arrow"
              />
            </button>
            <button
              type="button"
              aria-label="使用履歴"
              disabled={working}
              onClick={onHistory}
            >
              <History size={20} aria-hidden="true" />
              <span>
                <strong>使用履歴</strong>
                <small>再生・操作の記録</small>
              </span>
              <ChevronRight
                size={16}
                aria-hidden="true"
                className="settings-choice-arrow"
              />
            </button>
          </div>
        </section>
        <section aria-labelledby="preview-title">
          <h3 id="preview-title">Portable版のテスト画面</h3>
          <div className="settings-preview">
            <div className="settings-preview-controls">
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
                type="button"
                className="button primary"
                disabled={working}
                onClick={() => void openPreview('standard')}
              >
                <ExternalLink size={16} aria-hidden="true" />
                {openingPreview === 'standard'
                  ? '開いています…'
                  : 'テスト画面を開く'}
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={working}
                onClick={() => void openPreview('empty')}
              >
                <ExternalLink size={16} aria-hidden="true" />
                {openingPreview === 'empty'
                  ? '開いています…'
                  : '空のテスト画面を開く'}
              </button>
            </div>
            <p>
              空のテスト画面では、曲を取り込む前の状態を確認できます。閉じると、その画面で取り込んだ曲や設定は消去されます。
            </p>
            {previewError && (
              <p className="notice error" role="alert">
                {previewError}
              </p>
            )}
          </div>
        </section>
      </div>
    </dialog>
  )
}

function SettingSwitch({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  disabled: boolean
  onChange: (enabled: boolean) => void
}) {
  const id = useId()
  return (
    <label className="settings-switch-row">
      <span className="settings-switch-copy">
        <strong id={id}>{label}</strong>
        <small id={`${id}-description`}>{description}</small>
      </span>
      <span className="settings-switch">
        <input
          type="checkbox"
          role="switch"
          aria-labelledby={id}
          aria-describedby={`${id}-description`}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="settings-switch-track" aria-hidden="true" />
      </span>
    </label>
  )
}
