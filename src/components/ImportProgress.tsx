import { LoaderCircle, Square } from 'lucide-react'
import type { ImportProgress } from '../../shared/import'

function bytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  if (value < 1024 * 1024 * 1024)
    return `${(value / 1024 / 1024).toFixed(1)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function ImportProgressPanel({
  progress,
  cancelling,
  onCancel,
}: {
  progress: ImportProgress
  cancelling: boolean
  onCancel: () => void
}) {
  const stopping = cancelling || progress.phase === 'cancelling'
  const title = stopping
    ? '取り込みを中止しています…'
    : {
        discovering: '取り込む音源を探しています…',
        copying: '音源をコピーしています…',
        analyzing: '曲情報を読み込んでいます…',
        committing: 'ライブラリへ保存しています…',
        cancelling: '取り込みを中止しています…',
      }[progress.phase]
  const ratio =
    progress.phase === 'copying' && progress.totalBytes > 0
      ? Math.min(1, progress.copiedBytes / progress.totalBytes)
      : progress.phase === 'analyzing' && progress.totalToAnalyze > 0
        ? Math.min(1, progress.analyzedFiles / progress.totalToAnalyze)
        : undefined
  return (
    <section className="import-progress" aria-label="音源の取り込み">
      <div className="import-progress-heading">
        <div>
          <strong role="status">
            <LoaderCircle size={16} className="spin" />
            {title}
          </strong>
          <span
            className="import-current-file"
            title={progress.currentFile ?? ''}
          >
            {progress.currentFile ?? ' '}
          </span>
        </div>
        <button
          className="button secondary"
          disabled={!progress.canCancel || stopping}
          onClick={onCancel}
        >
          <Square size={14} />
          {stopping ? '中止処理中…' : '取り込みを中止'}
        </button>
      </div>
      <progress
        aria-label={
          progress.phase === 'analyzing'
            ? '曲情報の読み取り進捗'
            : '音源コピーの進捗'
        }
        max={100}
        value={
          stopping ? undefined : ratio === undefined ? undefined : ratio * 100
        }
      />
      <div className="import-progress-stats">
        <span>
          {progress.phase === 'discovering'
            ? `${progress.totalFiles}曲を見つけました`
            : progress.phase === 'analyzing'
              ? `曲情報 ${progress.analyzedFiles} / ${progress.totalToAnalyze}曲`
              : `処理済み ${progress.processedFiles} / ${progress.totalFiles}曲 · 重複${progress.skipped}曲`}
        </span>
        <span>
          {bytes(progress.copiedBytes)} / {bytes(progress.totalBytes)}
          {ratio === undefined ? '' : ` · ${Math.floor(ratio * 100)}%`}
        </span>
      </div>
      <p className="import-progress-help">
        {progress.phase === 'committing'
          ? '保存の確定中です。この処理が終わるまでお待ちください。'
          : '中止すると今回の取り込み全体を取り消します。元の音源と既存のライブラリは残ります。'}
      </p>
    </section>
  )
}
