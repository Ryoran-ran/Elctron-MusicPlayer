import { useRef, type MouseEvent, type TouchEvent } from 'react'

type Direction = 'right' | 'up' | 'down'
const interactive =
  'input, select, textarea, [contenteditable], a, summary, details, [role="slider"], button:not(.remote-track-title, .remote-compact-track)'
const edgeMargin = 24
const minTravel = 64
const maxGestureTime = 850

export function useSwipe(direction: Direction, onSwipe?: () => void) {
  const start = useRef<{
    id: number
    x: number
    y: number
    time: number
  } | null>(null)
  const lastSwipe = useRef(-Infinity)
  function movement(
    touch: Pick<Touch, 'clientX' | 'clientY'>,
    origin: { x: number; y: number },
  ) {
    const x = touch.clientX - origin.x
    const y = touch.clientY - origin.y
    return direction === 'right'
      ? [x, Math.abs(y)]
      : [direction === 'up' ? -y : y, Math.abs(x)]
  }
  return {
    onTouchStart(event: TouchEvent) {
      lastSwipe.current = -Infinity
      start.current = null
      if (!onSwipe || event.touches.length !== 1) return
      const touch = event.touches[0]
      const target = event.target
      if (!(target instanceof Element) || target.closest(interactive)) return
      if (
        touch.clientX < edgeMargin ||
        touch.clientX > window.innerWidth - edgeMargin
      )
        return
      start.current = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        time: performance.now(),
      }
    },
    onTouchMove(event: TouchEvent) {
      const origin = start.current
      if (!origin) return
      const touch = event.touches[0]
      if (event.touches.length !== 1 || touch.identifier !== origin.id) {
        start.current = null
        return
      }
      const [along, across] = movement(touch, origin)
      if (along < -16 || (across > 18 && across > along)) start.current = null
    },
    onTouchCancel() {
      start.current = null
    },
    onTouchEnd(event: TouchEvent) {
      const origin = start.current
      start.current = null
      if (
        !origin ||
        !onSwipe ||
        event.touches.length !== 0 ||
        event.changedTouches.length !== 1
      )
        return
      const touch = event.changedTouches[0]
      if (
        touch.identifier !== origin.id ||
        performance.now() - origin.time > maxGestureTime
      )
        return
      const [along, across] = movement(touch, origin)
      if (along < minTravel || along < across * 1.5) return
      lastSwipe.current = performance.now()
      onSwipe()
    },
    onClickCapture(event: MouseEvent) {
      // Do not turn the same touch into a click if the browser synthesizes one.
      const click = event.nativeEvent
      if (
        'pointerType' in click &&
        click.pointerType &&
        click.pointerType !== 'touch'
      )
        return
      if (event.detail > 0 && performance.now() - lastSwipe.current < 450) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
  }
}
