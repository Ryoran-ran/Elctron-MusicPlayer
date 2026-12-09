import {
  useRemoteActionMenu,
  type RemoteLibraryAction,
} from './useRemoteActionMenu'
import { MoreHorizontal, ListPlus, Flag, Download, Trash2 } from 'lucide-react'
export function RemoteTrackActions({
  title,
  sourceLabel,
  disabled,
  reserveDisabled = false,
  onReserve,
  storage,
  actions = [],
}: {
  title: string
  sourceLabel?: string
  disabled: boolean
  reserveDisabled?: boolean
  onReserve: (kind: 'next' | 'final') => void
  storage?: {
    saved: boolean
    disabled: boolean
    onSelect: () => void
  }
  actions?: RemoteLibraryAction[]
}) {
  const details = useRemoteActionMenu()
  const menuDisabled =
    (disabled || reserveDisabled) && !storage && !sourceLabel && !actions.length
  return (
    <details ref={details} className="remote-track-actions">
      <summary
        role="button"
        aria-label={`${title}の操作`}
        aria-disabled={menuDisabled}
        onClick={(event) => {
          if (menuDisabled) event.preventDefault()
        }}
      >
        <MoreHorizontal size={21} />
      </summary>
      <div className="remote-track-menu" aria-label={`${title}の操作メニュー`}>
        {sourceLabel && (
          <p className="remote-track-menu-source">{sourceLabel}</p>
        )}
        {actions.map(({ label, icon, disabled, danger, action }) => (
          <button
            key={label}
            disabled={disabled}
            className={danger ? 'remote-danger' : undefined}
            onClick={() => {
              details.current!.open = false
              action()
            }}
          >
            {icon}
            {label}
          </button>
        ))}
        {!!actions.length && <hr />}
        {storage && (
          <>
            <button
              className={storage.saved ? 'remote-danger' : undefined}
              aria-label={`${title}を${storage.saved ? '端末内から削除' : '端末へ保存'}`}
              disabled={storage.disabled}
              onClick={() => {
                details.current!.open = false
                storage.onSelect()
              }}
            >
              {storage.saved ? <Trash2 size={18} /> : <Download size={18} />}
              {storage.saved ? '端末内から削除' : '端末へダウンロード'}
            </button>
            <hr />
          </>
        )}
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
      </div>
    </details>
  )
}
