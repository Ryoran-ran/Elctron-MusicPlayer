import {
  useCallback,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ChevronDown, MoreHorizontal } from 'lucide-react'
import '../styles/track-menu.css'

export interface TrackMenuItem {
  label: string
  ariaLabel: string
  icon: ReactNode
  onSelect: () => void
  disabled?: boolean
  title?: string
  danger?: boolean
}

export function TrackMenu({
  label,
  triggerText,
  disabled,
  items,
}: {
  label: string
  triggerText?: string
  disabled: boolean
  items: TrackMenuItem[]
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const anchorAtOpen = useRef<{ left: number; top: number } | null>(null)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  const close = useCallback((restoreFocus = false) => {
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover()
    setOpen(false)
    if (restoreFocus) trigger.current?.focus()
  }, [])
  function choices(): HTMLButtonElement[] {
    return Array.from(
      menu.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ) ?? [],
    )
  }
  function show(last = false) {
    const element = menu.current
    const button = trigger.current
    if (!element || !button || disabled) return
    element.showPopover()
    setOpen(true)
    const anchor = button.getBoundingClientRect()
    anchorAtOpen.current = { left: anchor.left, top: anchor.top }
    const bounds = element.getBoundingClientRect()
    const below = anchor.bottom + 6
    setPosition({
      left: Math.max(
        12,
        Math.min(
          anchor.right - bounds.width,
          window.innerWidth - bounds.width - 12,
        ),
      ),
      top: Math.max(
        12,
        below + bounds.height <= window.innerHeight - 12
          ? below
          : anchor.top - bounds.height - 6,
      ),
    })
    const buttons = choices()
    buttons[last ? buttons.length - 1 : 0]?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!open) return
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target))
        return
      const before = anchorAtOpen.current
      const after = trigger.current?.getBoundingClientRect()
      // Focusing a row may have already scrolled before the menu opened.
      // Ignore that delayed event; close only when the anchor actually moves.
      if (
        !before ||
        !after ||
        Math.abs(before.left - after.left) > 0.5 ||
        Math.abs(before.top - after.top) > 0.5
      )
        close()
    }
    const onResize = () => close()
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, close])
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={
          triggerText ? 'button secondary' : 'icon-button track-menu-trigger'
        }
        aria-label={label}
        title={triggerText ? undefined : 'その他の操作'}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        popoverTarget={id}
        onClick={(event) => {
          event.preventDefault()
          if (menu.current?.matches(':popover-open')) close(true)
          else show()
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            show(event.key === 'ArrowUp')
          }
        }}
      >
        {triggerText ? (
          <>
            {triggerText}
            <ChevronDown size={15} aria-hidden="true" />
          </>
        ) : (
          <MoreHorizontal size={19} />
        )}
      </button>
      <div
        ref={menu}
        id={id}
        popover="auto"
        role="menu"
        aria-label={label}
        className="track-overflow"
        style={position}
        onToggle={(event) => setOpen(event.newState === 'open')}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close(true)
            return
          }
          if (event.key === 'Tab') {
            close(true)
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key))
            return
          event.preventDefault()
          const buttons = choices()
          const index = buttons.indexOf(
            document.activeElement as HTMLButtonElement,
          )
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : (index +
                    (event.key === 'ArrowDown' ? 1 : -1) +
                    buttons.length) %
                  buttons.length
          buttons[next]?.focus()
        }}
      >
        {items.map((item) => (
          <div key={item.ariaLabel} role="none">
            {item.danger && (
              <div className="track-menu-separator" role="separator" />
            )}
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`track-menu-item ${item.danger ? 'danger' : ''}`}
              aria-label={item.ariaLabel}
              title={item.title}
              disabled={item.disabled}
              onClick={() => {
                close(true)
                item.onSelect()
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          </div>
        ))}
      </div>
    </>
  )
}
