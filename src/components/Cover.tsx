import { Disc3 } from 'lucide-react'
import { useState, type CSSProperties } from 'react'
import type { Album } from '../../shared/types'
import { coverUrl } from '../../shared/types'
import type { CoverAdjustment } from '../../shared/cover'

export function coverImageStyle(adjustment: CoverAdjustment): CSSProperties {
  const position = `${adjustment.x}% ${adjustment.y}%`
  return {
    objectPosition: position,
    transformOrigin: position,
    transform: `scale(${adjustment.zoom})`,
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
          style={coverImageStyle(album!.coverAdjustment)}
          key={key}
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
