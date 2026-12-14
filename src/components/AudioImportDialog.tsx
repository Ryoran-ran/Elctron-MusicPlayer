import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Download, X } from 'lucide-react'
import type { AudioImportDraft } from '../../shared/import'
import { importAlbumNamesSchema } from '../../shared/validation'

export function AudioImportDialog({
  draft,
  onConfirm,
  onClose,
}: {
  draft: AudioImportDraft
  onConfirm: (names: string[]) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const firstInput = useRef<HTMLInputElement>(null)
  const [names, setNames] = useState(draft.albums.map((album) => album.title))
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    firstInput.current?.select()
    return () => element?.close()
  }, [])
  function submit(event: FormEvent) {
    event.preventDefault()
    const parsed = importAlbumNamesSchema.safeParse(names)
    if (!parsed.success) {
      setError(parsed.error.issues[0].message)
      return
    }
    onConfirm(parsed.data)
  }
  return (
    <dialog
      ref={dialog}
      className="album-editor audio-import-dialog"
      aria-labelledby="audio-import-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <form onSubmit={submit}>
        <div className="editor-heading">
          <h2 id="audio-import-title">音源を取り込む</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="取り込みを閉じる"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>
        <p className="editor-description">
          {draft.portableAlbumMatches
            ? 'Portable版から音源と曲情報を取り込みます。同じ名前で全曲が一致するアルバムは取り込み済みとして扱います。'
            : 'アルバム名を確認して取り込みます。'}
        </p>
        {!!draft.portableAlbumMatches?.length && (
          <div className="notice">
            同じ音源を含むアルバム
            <ul>
              {draft.portableAlbumMatches.slice(0, 5).map((album, index) => (
                <li key={index}>
                  {album.title}（{album.matched}曲が一致）
                </li>
              ))}
            </ul>
            {draft.portableAlbumMatches.length > 5 &&
              `ほか${draft.portableAlbumMatches.length - 5}枚`}
          </div>
        )}
        {error && (
          <div className="notice" role="alert">
            {error}
          </div>
        )}
        <div className="import-album-fields">
          {draft.albums.map((album, index) => (
            <fieldset key={index}>
              <label htmlFor={`import-album-${index}`}>
                アルバム名{draft.albums.length > 1 ? ` ${index + 1}` : ''}
              </label>
              <span className="import-source" title={album.source}>
                {album.source} · {album.fileCount}曲
              </span>
              <input
                ref={index === 0 ? firstInput : undefined}
                id={`import-album-${index}`}
                value={names[index]}
                maxLength={200}
                required
                autoComplete="off"
                onChange={(event) =>
                  setNames((current) =>
                    current.map((name, i) =>
                      i === index ? event.target.value : name,
                    ),
                  )
                }
              />
            </fieldset>
          ))}
        </div>
        <div className="editor-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={names.some((name) => !name.trim())}
          >
            <Download size={16} />
            取り込む
          </button>
        </div>
      </form>
    </dialog>
  )
}
