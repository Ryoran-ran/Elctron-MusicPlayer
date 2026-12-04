import { Disc3 } from 'lucide-react'
import { useState, type CSSProperties } from 'react'
import type { Album } from '../../shared/types'
import { coverUrl } from '../../shared/types'
import { coverBounds, type CoverAdjustment } from '../../shared/cover'

export function coverImageStyle(
  adjustment: CoverAdjustment,
  imageSize: { width: number; height: number },
): CSSProperties {
  // Covers and the editor preview use square frames. Translate in screen axes,
  // then rotate around the image centre so dragging stays aligned with the pointer.
  const bounds = coverBounds(
    adjustment,
    1,
    1,
    imageSize.width || 1,
    imageSize.height || 1,
  )
  const x = (1 - bounds.width) * (adjustment.x - 50)
  const y = (1 - bounds.height) * (adjustment.y - 50)
  return {
    objectPosition: '50% 50%',
    transformOrigin: '50% 50%',
    transform: `translate(${x}%, ${y}%) rotate(${adjustment.rotation}deg) scale(${adjustment.zoom})`,
  }
}

export function Cover({
  album,
  token,
  className = '',
}: {
  album: Album | null
  token?: string
  className?: string
}) {
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 })
  const [failedSource, setFailedSource] = useState<string | null>(null)
  const source =
    album?.coverPath && token
      ? coverUrl(token, album.id, album.coverPath)
      : null
  // Change the URL itself so Chromium also invalidates its decoded image cache.
  const key = source
  return (
    <div className={`cover ${className}`}>
      {source && key !== failedSource ? (
        <img
          src={source}
          alt={`${album?.title} のジャケット`}
          loading="lazy"
          style={coverImageStyle(album!.coverAdjustment, imageSize)}
          key={key}
          onLoad={(event) =>
            setImageSize({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          onError={() => setFailedSource(key)}
        />
      ) : (
        <div className="cover-placeholder">
          <Disc3 strokeWidth={1} />
          <span>{album?.title ?? 'DANCE MUSIC'}</span>
        </div>
      )}
    </div>
  )
}
