import { useEffect, useRef } from 'react'
import {
  MoreHorizontal,
  ListPlus,
  Flag,
  ArrowUp,
  ArrowDown,
  X,
} from 'lucide-react'
export function RemoteTrackActions({
  title,
  disabled,
  reserveDisabled = false,
  onReserve,
  queue,
}: {
  title: string
  disabled: boolean
  reserveDisabled?: boolean
  onReserve: (kind: 'next' | 'final') => void
  queue?: {
    canMoveUp: boolean
    canMoveDown: boolean
    onMove: (direction: -1 | 1) => void
    onRemove: () => void
  }
}) {
  const details = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !details.current?.contains(event.target) &&
        details.current
      )
        details.current.open = false
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && details.current?.open) {
        details.current.open = false
        details.current.querySelector('summary')?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [])
  return (
    <details ref={details} className="remote-track-actions">
      <summary
        role="button"
        aria-label={`${title}の操作`}
        aria-disabled={disabled}
        onClick={(event) => {
          if (disabled) event.preventDefault()
        }}
      >
        <MoreHorizontal size={21} />
      </summary>
      <div className="remote-track-menu" aria-label={`${title}の操作メニュー`}>
        <button
          disabled={disabled || reserveDisabled}
          onClick={() => {
            details.current!.open = false
            onReserve('next')
          }}
        >
          <ListPlus size={18} />
          次に再生
        </button>
        <button
          disabled={disabled || reserveDisabled}
          onClick={() => {
            details.current!.open = false
            onReserve('final')
          }}
        >
          <Flag size={18} />
          最後の曲として予約
        </button>
        {queue && (
          <>
            <hr />
            <button
              disabled={disabled || !queue.canMoveUp}
              onClick={() => {
                details.current!.open = false
                queue.onMove(-1)
              }}
            >
              <ArrowUp size={18} />
              上へ移動
            </button>
            <button
              disabled={disabled || !queue.canMoveDown}
              onClick={() => {
                details.current!.open = false
                queue.onMove(1)
              }}
            >
              <ArrowDown size={18} />
              下へ移動
            </button>
            <hr />
            <button
              className="remote-danger"
              disabled={disabled}
              onClick={() => {
                details.current!.open = false
                queue.onRemove()
              }}
            >
              <X size={18} />
              キューから外す
            </button>
          </>
        )}
      </div>
    </details>
  )
}
