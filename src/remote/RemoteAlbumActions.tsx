import { Download, MoreHorizontal, Trash2 } from 'lucide-react'
import {
  useRemoteActionMenu,
  type RemoteLibraryAction,
} from './useRemoteActionMenu'

interface AlbumAction {
  disabled: boolean
  onSelect: () => void
}
export function RemoteAlbumActions({
  title,
  download,
  remove,
  actions = [],
}: {
  title: string
  download?: AlbumAction
  remove?: AlbumAction
  actions?: RemoteLibraryAction[]
}) {
  const details = useRemoteActionMenu()
  return (
    <details
      ref={details}
      className="remote-track-actions remote-album-actions"
    >
      <summary role="button" aria-label={`${title}のアルバム操作`}>
        <MoreHorizontal size={21} />
      </summary>
      <div
        className="remote-track-menu"
        aria-label={`${title}のアルバム操作メニュー`}
      >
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
        {!!actions.length && (download || remove) && <hr />}
        {download && (
          <button
            aria-label={`${title}を端末へまとめて保存`}
            disabled={download.disabled}
            onClick={() => {
              details.current!.open = false
              download.onSelect()
            }}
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
            onClick={() => {
              details.current!.open = false
              remove.onSelect()
            }}
          >
            <Trash2 size={18} />
            端末内の曲を一括削除
          </button>
        )}
      </div>
    </details>
  )
}
