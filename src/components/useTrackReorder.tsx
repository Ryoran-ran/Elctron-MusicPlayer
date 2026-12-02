import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
} from 'react'
import { GripVertical } from 'lucide-react'
import {
  moveQueueEntry,
  reorderQueueEntry,
  type QueueEntry,
} from '../../shared/queue'
import { errorMessage } from '../utils/errors'

type Target = { id: string; edge: 'before' | 'after' }
type Movement = { id: string; targetId: string; edge: 'before' | 'after' }
interface Gesture {
  id: string
  order: string[]
  pointerId: number
  element: HTMLButtonElement
  x: number
  y: number
  started: boolean
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (
    let parent: HTMLElement | null = element;
    parent;
    parent = parent.parentElement
  ) {
    if (
      parent.scrollHeight > parent.clientHeight &&
      /auto|scroll/.test(getComputedStyle(parent).overflowY)
    )
      return parent
  }
  return document.scrollingElement as HTMLElement | null
}

export function useTrackReorder({
  entries,
  disabled,
  onSave,
  holdDelay = 0,
}: {
  entries: readonly QueueEntry[]
  disabled: boolean
  onSave: (entries: QueueEntry[], movement: Movement) => Promise<void>
  holdDelay?: number
}) {
  const container = useRef<HTMLElement | null>(null)
  const active = useRef<Gesture | null>(null)
  const point = useRef({ x: 0, y: 0 })
  const target = useRef<Target | null>(null)
  const latest = useRef({ entries, disabled, onSave })
  latest.current = { entries, disabled, onSave }
  const pending = useRef(false)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [hover, setHover] = useState<Target | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(null)

  const release = useCallback(() => {
    if (holdTimer.current) clearTimeout(holdTimer.current)
    holdTimer.current = null
    const gesture = active.current
    active.current = null
    if (gesture?.element.hasPointerCapture(gesture.pointerId))
      gesture.element.releasePointerCapture(gesture.pointerId)
  }, [])
  const finish = useCallback(
    (cancelled = false) => {
      release()
      target.current = null
      setDragging(null)
      setHover(null)
      if (cancelled) setMessage('並べ替えを取り消しました。')
    },
    [release],
  )
  const hit = useCallback((x: number, y: number): Target | null => {
    const row = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>('[data-reorder-id]')
    if (
      !row ||
      !container.current?.contains(row) ||
      row.dataset.reorderId === active.current?.id
    )
      return null
    const bounds = row.getBoundingClientRect()
    return {
      id: row.dataset.reorderId!,
      edge: y < bounds.top + bounds.height / 2 ? 'before' : 'after',
    }
  }, [])
  const mark = useCallback((next: Target | null) => {
    if (target.current?.id === next?.id && target.current?.edge === next?.edge)
      return
    target.current = next
    setHover(next)
  }, [])
  const save = useCallback(async (next: QueueEntry[], movement: Movement) => {
    if (
      pending.current ||
      latest.current.disabled ||
      next.every(
        (entry, index) => entry.id === latest.current.entries[index]?.id,
      )
    )
      return
    pending.current = true
    setError(null)
    try {
      await latest.current.onSave(next, movement)
      setMessage('曲の順番を保存しました。')
    } catch (failure) {
      setError(errorMessage(failure))
      setMessage('並べ替えを保存できませんでした。元の順番を保持しています。')
    } finally {
      pending.current = false
    }
  }, [])

  useEffect(() => {
    const blur = () => {
      if (active.current) finish(true)
    }
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('blur', blur)
      release()
    }
  }, [finish, release])
  useEffect(() => {
    if (disabled && active.current) finish(true)
  }, [disabled, finish])
  useEffect(() => {
    if (!dragging) return
    let frame = 0
    const cancel = (event?: globalThis.KeyboardEvent) => {
      if (event && event.key !== 'Escape') return
      if (event) {
        event.preventDefault()
        event.stopPropagation()
      }
      finish(true)
    }
    const blur = () => cancel()
    const tick = () => {
      if (!active.current || latest.current.disabled) {
        finish(true)
        return
      }
      const element = container.current
      const scroll = element && scrollParent(element)
      if (scroll) {
        const bounds =
          scroll === document.scrollingElement
            ? { left: 0, right: innerWidth, top: 0, bottom: innerHeight }
            : scroll.getBoundingClientRect()
        const { x, y } = point.current
        if (
          x >= bounds.left &&
          x <= bounds.right &&
          y >= bounds.top - 24 &&
          y <= bounds.bottom + 24
        ) {
          const delta =
            y < bounds.top + 36
              ? -Math.min(14, (bounds.top + 36 - y) / 2)
              : y > bounds.bottom - 36
                ? Math.min(14, (y - bounds.bottom + 36) / 2)
                : 0
          if (delta) scroll.scrollTop += delta
        }
      }
      mark(hit(point.current.x, point.current.y))
      frame = requestAnimationFrame(tick)
    }
    document.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', blur)
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', cancel, true)
      window.removeEventListener('blur', blur)
    }
  }, [dragging, finish, hit, mark])

  return {
    containerRef: (element: HTMLElement | null) => {
      container.current = element
    },
    message,
    error,
    handleProps(id: string) {
      return {
        disabled: disabled || entries.length < 2,
        onPointerDown(event: PointerEvent<HTMLButtonElement>) {
          if (
            disabled ||
            pending.current ||
            entries.length < 2 ||
            event.button !== 0 ||
            active.current
          )
            return
          event.preventDefault()
          event.currentTarget.focus({ preventScroll: true })
          event.currentTarget.setPointerCapture(event.pointerId)
          active.current = {
            id,
            order: entries.map((entry) => entry.id),
            pointerId: event.pointerId,
            element: event.currentTarget,
            x: event.clientX,
            y: event.clientY,
            started: false,
          }
          point.current = { x: event.clientX, y: event.clientY }
          if (holdDelay > 0) {
            const gesture = active.current
            holdTimer.current = setTimeout(() => {
              holdTimer.current = null
              if (active.current !== gesture || latest.current.disabled) return
              gesture.started = true
              setDragging(id)
              setError(null)
              setMessage('曲を移動できます。移動先で離すと順番を保存します。')
            }, holdDelay)
          }
        },
        onPointerMove(event: PointerEvent<HTMLButtonElement>) {
          const gesture = active.current
          if (!gesture || gesture.pointerId !== event.pointerId) return
          if (latest.current.disabled) {
            finish(true)
            return
          }
          point.current = { x: event.clientX, y: event.clientY }
          if (!gesture.started) {
            if (holdDelay > 0) {
              if (
                Math.hypot(
                  event.clientX - gesture.x,
                  event.clientY - gesture.y,
                ) > 8
              )
                finish(true)
              return
            }
            if (
              Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) <
              5
            )
              return
            gesture.started = true
            setDragging(id)
            setError(null)
            setMessage(
              '移動先の曲の上半分か下半分で離してください。Escで取り消せます。',
            )
          }
          event.preventDefault()
          mark(hit(event.clientX, event.clientY))
        },
        onPointerUp(event: PointerEvent<HTMLButtonElement>) {
          const gesture = active.current
          if (!gesture || gesture.pointerId !== event.pointerId) return
          event.preventDefault()
          const destination = gesture.started
            ? hit(event.clientX, event.clientY)
            : null
          const current = latest.current
          finish(gesture.started && !destination)
          if (!destination || current.disabled) return
          if (
            gesture.order.length !== current.entries.length ||
            gesture.order.some(
              (entryId, index) => current.entries[index]?.id !== entryId,
            )
          ) {
            setMessage('曲の一覧が更新されたため、並べ替えを取り消しました。')
            return
          }
          void save(
            reorderQueueEntry(
              current.entries,
              gesture.id,
              destination.id,
              destination.edge,
            ),
            {
              id: gesture.id,
              targetId: destination.id,
              edge: destination.edge,
            },
          )
        },
        onPointerCancel: () => finish(true),
        onLostPointerCapture() {
          if (active.current) finish(true)
        },
        onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
          if (disabled || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
          event.preventDefault()
          const index = entries.findIndex((entry) => entry.id === id)
          const next = entries[index + (event.key === 'ArrowUp' ? -1 : 1)]
          if (!next) return
          void save(
            moveQueueEntry(entries, id, event.key === 'ArrowUp' ? -1 : 1),
            {
              id,
              targetId: next.id,
              edge: event.key === 'ArrowUp' ? 'before' : 'after',
            },
          )
        },
      }
    },
    rowProps(id: string) {
      return {
        'data-reorder-id': id,
        'data-reorder-dragging': dragging === id ? 'true' : undefined,
        'data-reorder-edge': hover?.id === id ? hover.edge : undefined,
      }
    },
  }
}

export function ReorderGrip({
  label,
  ...props
}: ReturnType<ReturnType<typeof useTrackReorder>['handleProps']> & {
  label: string
}) {
  return (
    <button
      type="button"
      className="reorder-handle"
      aria-label={label}
      title="ドラッグで並べ替え（↑↓キーでも移動できます）"
      {...props}
    >
      <GripVertical size={16} />
    </button>
  )
}
