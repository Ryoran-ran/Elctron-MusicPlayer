import { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'
import '../styles/track-other-tags.css'

export function TrackTagTitle({
  title,
  tags,
  primary = false,
}: {
  title: string
  tags: readonly string[]
  primary?: boolean
}) {
  if (!tags.length)
    return primary ? <strong>{title}</strong> : <span>{title}</span>
  const Label = primary ? 'strong' : 'span'
  return (
    <span className="track-tag-line">
      <Label className="track-tag-name">{title}</Label>
      <span className="track-other-tags" aria-hidden="true">
        {tags.slice(0, 2).map((tag) => (
          <span className="track-other-tag" key={tag} title={tag}>
            {tag}
          </span>
        ))}
        {[0, 1, 2].map((visible) => {
          const remaining = tags.length - visible
          return (
            remaining > 0 && (
              <span
                className="track-other-tag-count"
                data-visible={visible}
                key={visible}
              >
                +{remaining}
              </span>
            )
          )
        })}
      </span>
    </span>
  )
}

export type TrackOtherTagDetails = { title: string; tags: readonly string[] }

export function TrackOtherTagsDialog({
  details,
  onClose,
}: {
  details: TrackOtherTagDetails
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useEffect(() => {
    const trigger = document.activeElement
    const dialog = ref.current!
    dialog.showModal()
    return () => {
      dialog.close()
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className="track-tags-dialog"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header>
        <h2 id={heading}>その他のタグ</h2>
        <button
          type="button"
          className="track-tags-close"
          aria-label="その他のタグを閉じる"
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </header>
      <p>{details.title}</p>
      <ul aria-label="その他のタグ一覧">
        {details.tags.map((tag) => (
          <li key={tag}>{tag}</li>
        ))}
      </ul>
    </dialog>
  )
}
