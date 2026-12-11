import {
  useEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from 'react'

const space = (event: KeyboardEvent) =>
  event.code === 'Space' || event.key === ' '
const editingControls =
  'input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"], [role="slider"], [role="spinbutton"], [role="checkbox"], [role="switch"], [role="radio"], [role="listbox"]'
const interactiveControls =
  'button, a[href], summary, [role="button"], [role="menuitem"], [role="option"], [role="tab"], [role="treeitem"]'
const blockingSurfaces =
  'dialog[open]:not([aria-modal="false"]), [role="dialog"][aria-modal="true"], [popover]:popover-open, [data-reorder-dragging="true"]'

export function preventPlaybackButtonFocus(
  event: MouseEvent<HTMLButtonElement>,
) {
  if (event.button !== 0) return
  event.preventDefault()
  const active = event.currentTarget.ownerDocument.activeElement
  if (active instanceof HTMLElement) active.blur()
}

export const playerInfoButtonProps = {
  'data-playback-shortcut': '',
  onMouseDown: preventPlaybackButtonFocus,
  onKeyUp(event: ReactKeyboardEvent<HTMLButtonElement>) {
    // Reserve Space for playback, including when the shortcut is unavailable.
    if (space(event.nativeEvent)) event.preventDefault()
  },
}

export function usePlaybackShortcuts(
  enabled: boolean,
  toggle: () => void,
  stop: () => void,
) {
  useEffect(() => {
    if (!enabled) return
    let held = false
    const keydown = (event: KeyboardEvent) => {
      if (!space(event)) return
      // Consume repeats from a handled press, including after focus has moved.
      if (held) {
        event.preventDefault()
        return
      }
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return
      const target =
        event.target instanceof Element ? event.target : document.activeElement
      if (
        document.querySelector(blockingSurfaces) ||
        target?.closest(editingControls) ||
        (target instanceof HTMLElement && target.isContentEditable)
      )
        return
      if (
        target?.closest(interactiveControls) &&
        !target.closest('[data-playback-shortcut]')
      )
        return
      event.preventDefault()
      held = true
      if (!event.repeat) {
        if (event.shiftKey) stop()
        else toggle()
      }
    }
    const keyup = (event: KeyboardEvent) => {
      if (!held || !space(event)) return
      // Also suppress the focused button's native Space click on key release.
      event.preventDefault()
      held = false
    }
    const blur = () => {
      held = false
    }
    document.addEventListener('keydown', keydown)
    document.addEventListener('keyup', keyup, true)
    window.addEventListener('blur', blur)
    return () => {
      document.removeEventListener('keydown', keydown)
      document.removeEventListener('keyup', keyup, true)
      window.removeEventListener('blur', blur)
    }
  }, [enabled, toggle, stop])
}
