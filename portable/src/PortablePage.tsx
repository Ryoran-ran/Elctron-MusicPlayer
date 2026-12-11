import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft } from 'lucide-react'

export function PortablePage({
  title,
  onClose,
  backLabel = 'ライブラリに戻る',
  returnFocusRef,
  children,
}: {
  title: string
  onClose: () => void
  backLabel?: string
  returnFocusRef: RefObject<HTMLElement | null>
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLElement>(null)
  const titleId = useId()

  useEffect(() => {
    const element = dialog.current!
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    element.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => {
      element.close()
      document.body.style.overflow = previousOverflow
      returnFocusRef.current?.focus({ preventScroll: true })
    }
  }, [returnFocusRef])

  return createPortal(
    <dialog
      ref={dialog}
      className="portable-page"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header ref={heading} className="portable-page-header" tabIndex={-1}>
        <div>
          <button
            type="button"
            className="remote-icon"
            aria-label={backLabel}
            onClick={onClose}
          >
            <ArrowLeft size={21} />
          </button>
          <h1 id={titleId}>{title}</h1>
        </div>
      </header>
      <div className="portable-page-content">{children}</div>
    </dialog>,
    document.body,
  )
}
