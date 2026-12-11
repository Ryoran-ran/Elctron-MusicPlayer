import { LoaderCircle } from 'lucide-react'
import '../styles/editor-form.css'

export function EditorSaveFooter({
  error,
  saving,
  saveDisabled,
  onCancel,
}: {
  error: string | null
  saving: boolean
  saveDisabled: boolean
  onCancel: () => void
}) {
  return (
    <footer className="editor-save-footer">
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <div className="editor-actions">
        <button
          type="button"
          className="button secondary"
          disabled={saving}
          onClick={onCancel}
        >
          キャンセル
        </button>
        <button
          type="submit"
          className="button primary"
          disabled={saving || saveDisabled}
        >
          {saving && <LoaderCircle size={16} className="spin" />}
          {saving ? '保存中…' : '保存する'}
        </button>
      </div>
    </footer>
  )
}
