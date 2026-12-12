import { Fragment, useRef, useState, type MouseEvent } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  MoreHorizontal,
  Trash2,
} from 'lucide-react'
import {
  useRemoteActionMenu,
  type RemoteLibraryAction,
} from './useRemoteActionMenu'

interface AlbumAction {
  disabled: boolean
  onSelect: () => void
}
export interface RemoteAlbumMenu {
  primary: RemoteLibraryAction[]
  other: RemoteLibraryAction[]
}

export function RemoteAlbumActions({
  title,
  download,
  remove,
  menu,
}: {
  title: string
  download?: AlbumAction
  remove?: AlbumAction
  menu?: RemoteAlbumMenu
}) {
  const details = useRemoteActionMenu()
  const [showOther, setShowOther] = useState(false)
  const focusNavigation = useRef(false)
  const actions = (showOther ? menu?.other : menu?.primary) ?? []

  function navigate(other: boolean, event: MouseEvent<HTMLButtonElement>) {
    focusNavigation.current = event.detail === 0
    setShowOther(other)
  }
  function focusNavigationButton(button: HTMLButtonElement | null) {
    if (!button || !focusNavigation.current) return
    focusNavigation.current = false
    button.focus({ preventScroll: true })
  }
  function select(action: () => void) {
    if (details.current) details.current.open = false
    setShowOther(false)
    action()
  }
  return (
    <details
      ref={details}
      className="remote-track-actions remote-album-actions"
      onToggle={(event) => {
        if (!event.currentTarget.open) setShowOther(false)
      }}
    >
      <summary
        role="button"
        aria-label={`${title}のアルバム操作`}
        onClick={() => setShowOther(false)}
      >
        <MoreHorizontal size={21} />
      </summary>
      <div
        key={showOther ? 'other' : 'primary'}
        className="remote-track-menu"
        aria-label={`${title}のアルバム操作メニュー`}
      >
        {showOther && (
          <>
            <button
              type="button"
              ref={focusNavigationButton}
              onClick={(event) => navigate(false, event)}
            >
              <ChevronLeft size={18} aria-hidden="true" />
              戻る
            </button>
            <hr />
          </>
        )}
        {actions.map(({ label, icon, disabled, danger, action }, index) => (
          <Fragment key={label}>
            {showOther && danger && index > 0 && <hr />}
            <button
              type="button"
              disabled={disabled}
              className={danger ? 'remote-danger' : undefined}
              onClick={() => select(action)}
            >
              {icon}
              {label}
            </button>
          </Fragment>
        ))}
        {!showOther && !!menu?.other.length && (
          <button
            type="button"
            ref={focusNavigationButton}
            className="remote-album-menu-forward"
            onClick={(event) => navigate(true, event)}
          >
            その他の操作
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        )}
        {!!actions.length && (download || remove) && <hr />}
        {download && (
          <button
            aria-label={`${title}を端末へまとめて保存`}
            disabled={download.disabled}
            onClick={() => select(download.onSelect)}
          >
            <Download size={18} />
            まとめてダウンロード
          </button>
        )}
        {download && remove && <hr />}
        {remove && (
          <button
            className="remote-danger"
            aria-label={`${title}の保存曲を端末内から一括削除`}
            disabled={remove.disabled}
            onClick={() => select(remove.onSelect)}
          >
            <Trash2 size={18} />
            端末内の曲を一括削除
          </button>
        )}
      </div>
    </details>
  )
}
