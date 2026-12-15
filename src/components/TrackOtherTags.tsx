import { useEffect, useId, useRef } from 'react'
import { X } from 'lucide-react'
import '../styles/track-other-tags.css'

export function TrackTagTitle({
  title,
  tagHeading,
  headingId,
  otherTagCount = 0,
  status,
}: {
  title: string
  tagHeading: string | null
  headingId?: string
  otherTagCount?: number
  status?: string | null
}) {
  const Label = tagHeading ? 'span' : 'strong'
  const name = (
    <Label className="track-tag-name" title={title}>
      {title}
    </Label>
  )
  return (
    <>
      {tagHeading && (
        <strong id={headingId} title={tagHeading}>
          {tagHeading}
        </strong>
      )}
      {otherTagCount > 0 || status ? (
        <span className="track-tag-line">
          {name}
          {otherTagCount > 0 && (
            <span className="track-tag-summary">タグ{otherTagCount}件</span>
          )}
          {status && (
            <span className="track-tag-status" title={status}>
              {status}
            </span>
          )}
        </span>
      ) : (
        name
      )}
    </>
  )
}

export function TrackTagPreview({ tags }: { tags: readonly string[] }) {
  return (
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
  )
}

export type TrackOtherTagDetails = {
  title: string
  tags: readonly string[]
  label?: string
}

export function TrackOtherTagsDialog({
  details,
  onClose,
}: {
  details: TrackOtherTagDetails
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const label = details.label ?? 'その他のタグ'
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
        <h2 id={heading}>{label}</h2>
        <button
          type="button"
          className="track-tags-close"
          aria-label={`${label}を閉じる`}
          onClick={onClose}
        >
          <X size={20} />
        </button>
      </header>
      <p>{details.title}</p>
      <ul aria-label={`${label}一覧`}>
        {details.tags.map((tag) => (
          <li key={tag}>{tag}</li>
        ))}
      </ul>
    </dialog>
  )
}
