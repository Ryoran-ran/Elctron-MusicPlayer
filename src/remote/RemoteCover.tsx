import { createContext, useContext, useEffect, useState } from 'react'
import { Disc3 } from 'lucide-react'
import type { RemoteLibrary } from '../../shared/remote'
import { coverImageStyle } from '../components/Cover'

export type RemoteAlbum = RemoteLibrary['albums'][number]
export const CoverLoaderContext = createContext<
  ((source: string, signal: AbortSignal) => Promise<Blob>) | undefined
>(undefined)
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
  const loader = useContext(CoverLoaderContext)
  const [resolved, setResolved] = useState<{
    source: string
    url: string
  } | null>(null)
  useEffect(() => {
    if (!source || !loader || source.startsWith('blob:')) return
    setFailed(null)
    const controller = new AbortController()
    let url: string | null = null
    void loader(source, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        url = URL.createObjectURL(blob)
        setResolved({ source, url })
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(source)
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [source, loader])
  const imageSource =
    loader && !source?.startsWith('blob:')
      ? resolved && resolved.source === source
        ? resolved.url
        : null
      : source
  return (
    <span className={`remote-cover ${className}`}>
      {source && imageSource && source !== failed ? (
        <img
          key={imageSource}
          src={imageSource}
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
