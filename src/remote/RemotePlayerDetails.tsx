import { useEffect, useRef, type ReactNode, type RefObject } from 'react'
import {
  ChevronDown,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Tag,
  X,
} from 'lucide-react'
import {
  playerInfoButtonProps,
  preventPlaybackButtonFocus,
} from '../features/player/usePlaybackShortcuts'
import { useRemoteActionMenu } from './useRemoteActionMenu'
import { useSwipe } from './useSwipe'

export type PlayerDetailsSide = 'left' | 'right'

export function RemotePlayerDetails({
  id,
  docked,
  side,
  onSideChange,
  trigger,
  children,
  onClose,
  onShowTags,
}: {
  id: string
  docked: boolean
  side: PlayerDetailsSide
  onSideChange?: (side: PlayerDetailsSide) => void
  trigger: RefObject<HTMLButtonElement | null>
  children: ReactNode
  onClose: () => void
  onShowTags?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const dismissedWithPointer = useRef(false)
  const actions = useRemoteActionMenu()
  const switchSide = docked ? onSideChange : undefined
  const nextSide = side === 'left' ? 'right' : 'left'
  const SideIcon = nextSide === 'left' ? PanelLeft : PanelRight
  const detailsSwipe = useSwipe('down', () => {
    dismissedWithPointer.current = true
    onClose()
  })
  useEffect(() => {
    if (docked) return
    const element = dialog.current
    const returnFocus = trigger.current
    element?.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => {
      element?.close()
      if (!dismissedWithPointer.current && returnFocus?.isConnected) {
        returnFocus.focus({ preventScroll: true })
      }
    }
  }, [docked, trigger])
  return (
    <dialog
      ref={dialog}
      id={id}
      open={docked || undefined}
      className={`remote-player-details${docked ? ' portable-player-info' : ''}`}
      aria-labelledby={`${id}-title`}
      aria-modal={!docked}
      onKeyDown={(event) => {
        if (!docked || event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <header {...(!docked ? detailsSwipe : {})}>
        <button
          {...(docked
            ? playerInfoButtonProps
            : { onMouseDown: preventPlaybackButtonFocus })}
          className="remote-icon"
          aria-label="再生詳細を閉じる"
          onClick={(event) => {
            dismissedWithPointer.current = event.detail > 0
            onClose()
          }}
        >
          {docked ? <X size={19} /> : <ChevronDown size={24} />}
        </button>
        <h2 ref={heading} id={`${id}-title`} tabIndex={docked ? undefined : -1}>
          {docked ? '曲の情報' : '再生コントロール'}
        </h2>
        <div className="remote-player-detail-actions">
          {(onShowTags || switchSide) && (
            <details
              ref={actions}
              className="remote-track-actions"
              onKeyDown={(event) => {
                if (event.key === 'Escape' && actions.current?.open) {
                  event.preventDefault()
                  event.stopPropagation()
                  actions.current.open = false
                  actions.current.querySelector('summary')?.focus()
                }
              }}
            >
              <summary
                role="button"
                aria-label={
                  docked ? '曲の情報のメニュー' : '再生中の曲のメニュー'
                }
              >
                <MoreHorizontal size={21} />
              </summary>
              <div className="remote-track-menu">
                {switchSide && (
                  <button
                    type="button"
                    onMouseDown={preventPlaybackButtonFocus}
                    onClick={(event) => {
                      const menu = actions.current!
                      menu.open = false
                      if (event.detail === 0)
                        menu
                          .querySelector('summary')
                          ?.focus({ preventScroll: true })
                      switchSide(nextSide)
                    }}
                  >
                    <SideIcon size={18} aria-hidden="true" />
                    曲の情報を{nextSide === 'left' ? '左' : '右'}に表示
                  </button>
                )}
                {onShowTags && (
                  <button
                    type="button"
                    onClick={() => {
                      const menu = actions.current!
                      menu.open = false
                      menu
                        .querySelector('summary')
                        ?.focus({ preventScroll: true })
                      onShowTags()
                    }}
                  >
                    <Tag size={18} />
                    タグ一覧
                  </button>
                )}
              </div>
            </details>
          )}
        </div>
      </header>
      <div className="remote-player-details-body">{children}</div>
    </dialog>
  )
}
