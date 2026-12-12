import { useState } from 'react'
import {
  ALBUM_CSV_IMPORT,
  MAX_ALBUM_CSV_BYTES,
  type AlbumCsvChange,
} from '../../shared/album-track-csv'
import { errorMessage } from '../utils/errors'
import { EditorSaveFooter } from './EditorSaveFooter'
import { TrackDialog } from './TrackDialogs'
import '../styles/album-track-csv.css'

export function AlbumTrackCsvDialog<
  Preview extends { changes: AlbumCsvChange[] },
>({
  title,
  onPreview,
  onApply,
  onClose,
}: {
  title: string
  onPreview: (csv: string) => Promise<Preview>
  onApply: (csv: string, preview: Preview) => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState<{ csv: string; preview: Preview } | null>(
    null,
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const changes = draft?.preview.changes ?? []

  async function read(file: File) {
    setPending(true)
    setError(null)
    setDraft(null)
    try {
      if (file.size > MAX_ALBUM_CSV_BYTES)
        throw new Error('8MB以下のCSVを選択してください。')
      let csv: string
      try {
        csv = new TextDecoder('utf-8', { fatal: true }).decode(
          await file.arrayBuffer(),
        )
      } catch {
        throw new Error('CSV UTF-8形式で保存したファイルを選択してください。')
      }
      const preview = await onPreview(csv)
      setDraft({ csv, preview })
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  async function apply() {
    if (!draft || pending || !changes.length) return
    setPending(true)
    setError(null)
    try {
      await onApply(draft.csv, draft.preview)
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  return (
    <TrackDialog
      title={ALBUM_CSV_IMPORT}
      busy={pending}
      onClose={onClose}
      fixedFooter
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void apply()
        }}
      >
        <div className="editor-form-fields album-track-csv-fields">
          <p className="album-track-csv-title">{title}</p>
          <p className="editor-description">
            このアルバムから書き出したCSVを選び、変更内容を確認してください。BPM、タグ、メモなどの任意項目を空欄にすると、その項目が消去されます。
          </p>
          <label>
            CSVファイル
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={pending}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void read(file)
              }}
            />
          </label>
          {draft && (
            <>
              <p role="status">
                {changes.length
                  ? `${changes.length}曲を更新`
                  : '更新する曲はありません。'}
              </p>
              {!!changes.length && (
                <ul className="album-track-csv-changes" aria-label="変更内容">
                  {changes.map(({ key, before, fields }) => (
                    <li key={key}>
                      <strong>{before.title}</strong>
                      <dl>
                        {fields.map((field) => (
                          <div key={field.label}>
                            <dt>{field.label}</dt>
                            <dd>
                              <span>{field.before || '空欄'}</span>
                              <span aria-label="変更後">
                                {' '}
                                → {field.after || '空欄'}
                              </span>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
        <EditorSaveFooter
          error={error}
          saving={pending}
          saveDisabled={!changes.length}
          saveLabel="一括更新する"
          onCancel={onClose}
        />
      </form>
    </TrackDialog>
  )
}
