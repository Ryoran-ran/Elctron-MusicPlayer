import { useState } from 'react'
import {
  ArrowUpRight,
  Disc3,
  Download,
  FolderOpen,
  ImagePlus,
  ListChecks,
  Move,
  Pencil,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  ALBUM_CSV_EXPORT,
  ALBUM_CSV_IMPORT,
} from '../../shared/album-track-csv'
import type { Album } from '../../shared/types'
import { formatTime } from '../features/player/formatTime'
import { Cover } from './Cover'
import { danceStyleBatchLabel } from './DanceStyleBatchDialog'
import { TagList } from './Tags'
import { TrackMenu } from './TrackMenu'

export function AlbumHeader({
  album,
  token,
  disabled,
  onZoom,
  onChooseCover,
  onAdjustCover,
  onDropCover,
  onEdit,
  onEditStyles,
  onExportCsv,
  onImportCsv,
  onDelete,
  onOpenFolder,
}: {
  album: Album
  token: string
  disabled: boolean
  onZoom: () => void
  onChooseCover: () => void
  onAdjustCover: () => void
  onDropCover: (files: File[]) => void
  onEdit: () => void
  onEditStyles: () => void
  onExportCsv: () => void
  onImportCsv: () => void
  onDelete: () => void
  onOpenFolder: () => void
}) {
  const [dragging, setDragging] = useState(false)
  return (
    <section className="album-detail">
      <div
        className={dragging ? 'cover-drop dragging' : 'cover-drop'}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setDragging(false)
          onDropCover(Array.from(event.dataTransfer.files))
        }}
      >
        <button
          className="cover-zoom"
          aria-label="ジャケットを拡大"
          onClick={onZoom}
        >
          <Cover key={album.coverPath} album={album} token={token} />
        </button>
        <div className="cover-actions">
          <button
            className="cover-edit"
            disabled={disabled}
            onClick={onChooseCover}
          >
            <ImagePlus size={16} /> 画像を{album.coverPath ? '変更' : '登録'}
          </button>
          {album.coverPath && (
            <button
              className="cover-edit"
              aria-label="画像の位置を調整"
              disabled={disabled}
              onClick={onAdjustCover}
            >
              <Move size={15} /> 位置を調整
            </button>
          )}
        </div>
        <span className="drop-hint">ドラッグ＆ドロップで画像を登録</span>
      </div>
      <div className="album-information">
        <span className="eyebrow accent">YOUR CD COLLECTION</span>
        <h1>{album.title}</h1>
        <p>{album.artist || 'アーティスト未登録'}</p>
        <div
          className="album-actions"
          role="group"
          aria-label="アルバムの編集操作"
        >
          <button
            className="button secondary"
            disabled={disabled}
            onClick={onEdit}
          >
            <Pencil size={16} /> 情報を編集
          </button>
          <TrackMenu
            label={`${album.title}のアルバム操作`}
            disabled={disabled}
            items={[
              {
                label: danceStyleBatchLabel,
                ariaLabel: danceStyleBatchLabel,
                icon: <ListChecks size={16} />,
                disabled: !album.tracks.some((track) => !track.missing),
                onSelect: onEditStyles,
              },
              {
                label: ALBUM_CSV_EXPORT,
                ariaLabel: ALBUM_CSV_EXPORT,
                icon: <Download size={16} />,
                disabled: !album.tracks.length,
                onSelect: onExportCsv,
              },
              {
                label: ALBUM_CSV_IMPORT,
                ariaLabel: ALBUM_CSV_IMPORT,
                icon: <Upload size={16} />,
                disabled: !album.tracks.length,
                onSelect: onImportCsv,
              },
              {
                label: 'アルバムを削除',
                ariaLabel: 'アルバムを削除',
                icon: <Trash2 size={16} />,
                danger: true,
                onSelect: onDelete,
              },
            ]}
          />
        </div>
        <TagList tags={album.tags} />
        <div className="album-stats">
          <Disc3 size={16} />
          <span>{album.tracks.length}曲</span>
          <span>·</span>
          <span>
            {formatTime(
              album.tracks.reduce(
                (sum, track) => sum + (track.duration ?? 0),
                0,
              ),
            )}
          </span>
        </div>
        <p className="folder-label">
          <FolderOpen size={14} />
          アプリに保存済み
          <button
            className="saved-folder-button"
            disabled={disabled}
            title="アプリに保存したアルバムのフォルダをFinderで開く"
            onClick={onOpenFolder}
          >
            保存先を開く <ArrowUpRight size={12} />
          </button>
        </p>
        {album.memo && <p className="album-memo">{album.memo}</p>}
      </div>
    </section>
  )
}
