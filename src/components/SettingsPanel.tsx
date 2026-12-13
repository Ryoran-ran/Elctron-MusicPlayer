import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Archive,
  ArrowLeft,
  ChevronRight,
  History,
  ExternalLink,
  Library,
  Monitor,
  Settings,
  SlidersHorizontal,
  Smartphone,
  X,
  type LucideIcon,
} from 'lucide-react'
import {
  PREVIEW_VIEWPORTS,
  type PreviewMode,
  type PreviewViewport,
} from '../../shared/preview'
import type { TempoUnit } from '../../shared/tempo'
import { TempoUnitSetting } from './TempoUnitSetting'
import { errorMessage } from '../utils/errors'
import '../styles/settings.css'

const settingsPages = [
  {
    id: 'display',
    title: '表示設定',
    description: 'タグ優先表示、BPM・MPM',
    icon: Monitor,
  },
  {
    id: 'library',
    title: 'ライブラリ管理',
    description: 'バックアップ、使用履歴、タグ候補',
    icon: Library,
  },
  {
    id: 'preview',
    title: 'Portable版のテスト画面',
    description: '画面サイズを選び、通常または空のテスト画面を開きます。',
    icon: Smartphone,
  },
] as const

type SettingsPage = (typeof settingsPages)[number]['id']

export function SettingsPanel({
  backupDisabled,
  onBackup,
  onHistory,
  onPlaybackSettings,
  tagPriority,
  tempoUnit,
  showOtherTagSuggestions,
  displayDisabled,
  onTagPriorityChange,
  onTempoUnitChange,
  onOtherTagSuggestionsChange,
  onClose,
}: {
  backupDisabled: boolean
  onBackup: () => void
  onHistory: () => void
  onPlaybackSettings: () => void
  tagPriority: boolean
  tempoUnit: TempoUnit
  showOtherTagSuggestions: boolean
  displayDisabled: boolean
  onTagPriorityChange: (enabled: boolean) => Promise<void>
  onTempoUnitChange: (unit: TempoUnit) => Promise<void>
  onOtherTagSuggestionsChange: (enabled: boolean) => Promise<void>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const previousPage = useRef<SettingsPage | null>(null)
  const [page, setPage] = useState<SettingsPage | null>(null)
  const title = settingsPages.find(({ id }) => id === page)?.title ?? '設定'
  const [viewport, setViewport] = useState<PreviewViewport>('phone')
  const [openingPreview, setOpeningPreview] = useState<PreviewMode | null>(null)
  const working = openingPreview !== null
  const [savingDisplay, setSavingDisplay] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [displayError, setDisplayError] = useState<string | null>(null)
  const navigationDisabled = working || savingDisplay
  useEffect(() => {
    const focus = document.activeElement
    const element = dialog.current
    element?.showModal()
    return () => {
      element?.close()
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus()
    }
  }, [])
  useLayoutEffect(() => {
    body.current?.scrollTo(0, 0)
    if (page) {
      previousPage.current = page
      heading.current?.focus({ preventScroll: true })
    } else if (previousPage.current) {
      body.current
        ?.querySelector<HTMLButtonElement>(
          `[data-settings-page="${previousPage.current}"]`,
        )
        ?.focus({ preventScroll: true })
    }
  }, [page])
  function backToList() {
    setDisplayError(null)
    setPreviewError(null)
    setPage(null)
  }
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
        if (navigationDisabled) return
        if (page) backToList()
        else onClose()
      }}
    >
      <header className="settings-heading">
        <div className="settings-heading-title">
          {page ? (
            <button
              type="button"
              className="icon-button settings-back"
              aria-label="設定一覧に戻る"
              title="設定一覧に戻る"
              disabled={navigationDisabled}
              onClick={backToList}
            >
              <ArrowLeft size={20} aria-hidden="true" />
            </button>
          ) : (
            <span className="settings-heading-icon">
              <Settings size={20} aria-hidden="true" />
            </span>
          )}
          <h2 id="settings-title" ref={heading} tabIndex={-1}>
            {title}
          </h2>
        </div>
        <button
          className="icon-button"
          aria-label="設定を閉じる"
          disabled={navigationDisabled}
          onClick={onClose}
        >
          <X size={22} />
        </button>
      </header>
      <div className="settings-body" ref={body}>
        {!page && (
          <nav className="settings-choices settings-menu" aria-label="設定項目">
            <SettingsChoice
              title="再生設定"
              description="曲の選択、タイマー、フェードアウト"
              icon={SlidersHorizontal}
              onClick={onPlaybackSettings}
            />
            {settingsPages.map(({ id, ...item }) => (
              <SettingsChoice
                key={id}
                page={id}
                {...item}
                onClick={() => setPage(id)}
              />
            ))}
          </nav>
        )}
        {page === 'display' && (
          <div className="settings-switches">
            <SettingSwitch
              label="タグを優先"
              description="曲一覧と曲の情報でダンス種目を先に表示します。"
              checked={tagPriority}
              disabled={working || savingDisplay || displayDisabled}
              onChange={(enabled) =>
                void saveDisplay(() => onTagPriorityChange(enabled))
              }
            />
            <TempoUnitSetting
              value={tempoUnit}
              disabled={working || savingDisplay || displayDisabled}
              onChange={(unit) =>
                void saveDisplay(() => onTempoUnitChange(unit))
              }
            />
          </div>
        )}
        {page === 'library' && (
          <>
            <div className="settings-choices">
              <SettingsChoice
                title="バックアップ"
                description="ライブラリの保存・復元"
                icon={Archive}
                disabled={working || backupDisabled}
                onClick={onBackup}
              />
              <SettingsChoice
                title="使用履歴"
                description="再生・操作の記録"
                icon={History}
                onClick={onHistory}
              />
            </div>
            <div className="settings-switches">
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
          </>
        )}
        {displayError && (
          <p className="notice error" role="alert">
            {displayError}
          </p>
        )}
        {page === 'preview' && (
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
        )}
      </div>
    </dialog>
  )
}

function SettingsChoice({
  title,
  description,
  icon: Icon,
  page,
  disabled,
  onClick,
}: {
  title: string
  description: string
  icon: LucideIcon
  page?: SettingsPage
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={title}
      data-settings-page={page}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={20} aria-hidden="true" />
      <span>
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
      <ChevronRight
        size={16}
        aria-hidden="true"
        className="settings-choice-arrow"
      />
    </button>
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
