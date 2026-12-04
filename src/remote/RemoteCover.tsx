import { useState } from 'react'
import { Disc3 } from 'lucide-react'
import type { RemoteLibrary } from '../../shared/remote'
import { coverImageStyle } from '../components/Cover'

export type RemoteAlbum = RemoteLibrary['albums'][number]
export function RemoteCover({
  album,
  className = '',
}: {
  album?: RemoteAlbum | null
  className?: string
}) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [failed, setFailed] = useState<string | null>(null)
  const source = album?.coverUrl
  return (
    <span className={`remote-cover ${className}`}>
      {source && source !== failed ? (
        <img
          key={source}
          src={source}
          alt={`${album.title} のジャケット`}
          loading="lazy"
          style={coverImageStyle(album.coverAdjustment, size)}
          onLoad={(event) =>
            setSize({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          onError={() => setFailed(source)}
        />
      ) : (
        <span
          className="remote-cover-placeholder"
          aria-label={`${album?.title ?? '音楽'}の代替ジャケット`}
        >
          <Disc3 strokeWidth={1.2} />
          <span>{album?.title ?? 'Dance Music'}</span>
        </span>
      )}
    </span>
  )
}
export function PlaylistCover({ albums }: { albums: RemoteAlbum[] }) {
  const covers = albums.slice(0, 4)
  const tiles =
    covers.length > 1
      ? Array.from({ length: 4 }, (_, index) => covers[index % covers.length])
      : covers
  return (
    <span
      className={`remote-playlist-cover ${covers.length > 1 ? 'mosaic' : ''}`}
    >
      {covers.length ? (
        tiles.map((album, index) => (
          <RemoteCover key={`${album.id}-${index}`} album={album} />
        ))
      ) : (
        <RemoteCover />
      )}
    </span>
  )
}
