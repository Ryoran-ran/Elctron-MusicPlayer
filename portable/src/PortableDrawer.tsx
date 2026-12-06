import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export function PortableDrawer({
  onClose,
  returnFocusRef,
  children,
}: {
  onClose: () => void
  returnFocusRef: RefObject<HTMLButtonElement | null>
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current!
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    element.showModal()
    return () => {
      element.close()
      document.body.style.overflow = overflow
      returnFocusRef.current?.focus({ preventScroll: true })
    }
  }, [returnFocusRef])
  return createPortal(
    <dialog
      ref={dialog}
      id="portable-menu"
      className="portable-drawer"
      aria-labelledby="portable-menu-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose()
      }}
    >
      <div className="portable-drawer-heading">
        <h2 id="portable-menu-title">メニュー</h2>
        <button
          className="remote-icon"
          aria-label="メニューを閉じる"
          onClick={onClose}
          autoFocus
        >
          <X size={21} />
        </button>
      </div>
      {children}
    </dialog>,
    document.body,
  )
}
