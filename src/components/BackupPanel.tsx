import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  FolderOpen,
  LoaderCircle,
  RotateCcw,
  Square,
  X,
} from 'lucide-react'
import type {
  BackupInfo,
  BackupProgress,
  RestoreResult,
} from '../../shared/backup'
import type { LibrarySnapshot } from '../../shared/types'
import { errorMessage } from '../utils/errors'

function size(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KB`
    : bytes < 1024 * 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function BackupPanel({
  library,
  progress,
  otherBusy,
  onBusyChange,
  onStopPlayback,
  onRestored,
  onClose,
}: {
  library: LibrarySnapshot | null
  progress: BackupProgress | null
  otherBusy: boolean
  onBusyChange: (busy: boolean) => void
  onStopPlayback: () => void
  onRestored: (result: RestoreResult) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [working, setWorking] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [preview, setPreview] = useState<BackupInfo | null>(null)
  const [location, setLocation] = useState<{ id: string; path: string } | null>(
    null,
  )
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const locked = working || progress !== null || otherBusy
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  async function run(action: () => Promise<void>) {
    if (locked) return
    setWorking(true)
    onBusyChange(true)
    setError(null)
    setMessage(null)
    try {
      await action()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setWorking(false)
      onBusyChange(false)
    }
  }
  async function create() {
    const saved = await window.libraryApi.createBackup()
    if (!saved) {
      setMessage('バックアップの作成を中止しました。')
      return
    }
    setLocation(saved)
    setMessage(
      `バックアップを作成しました。${saved.albumCount}枚・${saved.trackCount}曲、${size(saved.totalBytes)}を保存しました。${saved.missingFiles ? ` 元から見つからない${saved.missingFiles}件のファイルは登録情報を保持しています。` : ''}`,
    )
  }
  async function choose() {
    const selected = await window.libraryApi.chooseBackup()
    if (selected) {
      setPreview(selected)
      setLocation(null)
    }
  }
  async function restore() {
    if (!preview) return
    onStopPlayback()
    const result = await window.libraryApi.restoreBackup(preview.id)
    if (!result) {
      setMessage('復元を中止しました。現在のライブラリを保持しています。')
      return
    }
    onRestored(result)
    setPreview(null)
    setLocation(result.recovery)
    setMessage(
      `バックアップから復元しました。変更前の${result.recovery.isBackup ? 'ライブラリもバックアップとして' : 'データもフォルダに'}残しています。`,
    )
  }
  async function cancel() {
    if (!progress?.canCancel || cancelling) return
    setCancelling(true)
    try {
      await window.libraryApi.cancelBackup(progress.id)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setCancelling(false)
    }
  }
  const phase = progress
    ? {
        preparing: 'ファイルを確認しています…',
        copying: 'ファイルをコピーしています…',
        verifying: 'コピーした内容を検証しています…',
        protecting: '復元前のライブラリを保護しています…',
        switching:
          progress.operation === 'backup'
            ? 'バックアップを仕上げています…'
            : 'ライブラリを切り替えています…',
        cancelling: '中止して一時ファイルを片付けています…',
      }[progress.phase]
    : ''
  const percent =
    progress?.phase === 'copying' && progress.totalBytes
      ? Math.min(100, (progress.copiedBytes / progress.totalBytes) * 100)
      : progress &&
          ['verifying', 'protecting'].includes(progress.phase) &&
          progress.totalFiles
        ? Math.min(100, (progress.completedFiles / progress.totalFiles) * 100)
        : undefined
  return (
    <dialog
      ref={dialog}
      className="album-editor backup-dialog"
      aria-labelledby="backup-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!locked) onClose()
      }}
    >
      <div className="editor-heading">
        <h2 id="backup-title">バックアップと復元</h2>
        <button
          className="icon-button"
          aria-label="バックアップ画面を閉じる"
          disabled={locked}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </div>
      <p className="editor-description">
        音源・画像・編集情報・タグ・キュー・プレイリストを、ひとつのバックアップフォルダに保存します。
      </p>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="import-summary" role="status">
          {message}
        </div>
      )}
      {progress && (
        <section
          className="backup-progress"
          aria-label="バックアップ処理の状況"
        >
          <strong role="status">
            <LoaderCircle size={16} className="spin" />
            {phase}
          </strong>
          <p className="backup-current-file" title={progress.currentFile ?? ''}>
            {progress.currentFile ?? ' '}
          </p>
          <progress
            max={100}
            value={percent}
            aria-label="バックアップ処理の進捗"
          />
          <div className="backup-progress-details">
            <span>
              {progress.completedFiles} / {progress.totalFiles}ファイル
              {progress.phase === 'copying'
                ? ` · ${size(progress.copiedBytes)} / ${size(progress.totalBytes)}`
                : ''}
            </span>
            <button
              className="button secondary"
              disabled={!progress.canCancel || cancelling}
              onClick={() => void cancel()}
            >
              <Square size={14} />
              {cancelling || progress.phase === 'cancelling'
                ? '中止処理中…'
                : '処理を中止'}
            </button>
          </div>
        </section>
      )}
      {preview ? (
        <section className="backup-preview" aria-label="復元内容の確認">
          <h3>このバックアップから復元しますか？</h3>
          <dl>
            <div>
              <dt>作成日時</dt>
              <dd>{new Date(preview.createdAt).toLocaleString('ja-JP')}</dd>
            </div>
            <div>
              <dt>内容</dt>
              <dd>
                {preview.albumCount}枚のアルバム・{preview.trackCount}曲
              </dd>
            </div>
            <div>
              <dt>削除済みの曲</dt>
              <dd>{preview.deletedTrackCount}曲（復元用の音源も含む）</dd>
            </div>
            <div>
              <dt>サイズ</dt>
              <dd>
                {size(preview.totalBytes)}・{preview.fileCount}ファイル
              </dd>
            </div>
          </dl>
          <p className="backup-path">{preview.path}</p>
          {preview.missingFiles > 0 && (
            <p className="backup-warning">
              元から見つからないファイルが{preview.missingFiles}
              件あります。登録情報を保持して復元します。
            </p>
          )}
          <p className="backup-warning">
            現在のライブラリをこの内容に置き換えます。復元前のデータも自動的に退避します。復元を開始すると、再生と再生予約を停止します。
          </p>
          <div className="editor-actions">
            <button
              className="button secondary"
              disabled={locked}
              onClick={() => {
                setPreview(null)
                setError(null)
                setMessage(null)
              }}
            >
              戻る
            </button>
            <button
              className="button primary"
              disabled={locked}
              onClick={() => void run(restore)}
            >
              <RotateCcw size={16} />
              この内容で復元
            </button>
          </div>
        </section>
      ) : (
        <div className="backup-choices">
          <button
            className="button primary"
            disabled={locked || !library}
            onClick={() => void run(create)}
          >
            <Archive size={17} />
            バックアップを作成
          </button>
          <button
            className="button secondary"
            disabled={locked}
            onClick={() => void run(choose)}
          >
            <RotateCcw size={17} />
            バックアップから復元
          </button>
        </div>
      )}
      {location && (
        <section className="backup-location" aria-label="保存先">
          <p className="backup-path">{location.path}</p>
          <button
            className="button secondary"
            disabled={locked}
            onClick={() =>
              void run(() => window.libraryApi.openBackupFolder(location.id))
            }
          >
            <FolderOpen size={16} />
            保存先を開く
          </button>
        </section>
      )}
      {!preview && (
        <div className="editor-actions">
          <button
            className="button secondary"
            disabled={locked}
            onClick={onClose}
          >
            閉じる
          </button>
        </div>
      )}
    </dialog>
  )
}
