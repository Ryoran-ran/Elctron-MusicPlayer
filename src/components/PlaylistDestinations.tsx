import { useId, useState } from 'react'
import { ListMusic, Plus } from 'lucide-react'
import './PlaylistDestinations.css'

export type PlaylistDestination = number | 'new' | null

export function PlaylistDestinations({
  playlists,
  value,
  onChange,
  disabled,
}: {
  playlists: readonly {
    id: number
    name: string
    entries: readonly unknown[]
  }[]
  value: PlaylistDestination
  onChange: (value: PlaylistDestination) => void
  disabled: boolean
}) {
  const group = useId()
  const [query, setQuery] = useState('')
  const normalize = (text: string) =>
    text.normalize('NFKC').toLowerCase().trim()
  const search = normalize(query)
  const visible = playlists.filter((playlist) =>
    normalize(playlist.name).includes(search),
  )
  return (
    <div className="playlist-destinations">
      {playlists.length > 6 && (
        <input
          type="search"
          aria-label="プレイリスト名を検索"
          placeholder="プレイリスト名で検索"
          value={query}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing)
              event.preventDefault()
          }}
        />
      )}
      <div
        className="playlist-destination-list"
        role="radiogroup"
        aria-label="追加先のプレイリスト"
      >
        <label className="playlist-destination-row">
          <Plus size={20} aria-hidden="true" />
          <strong>新しいプレイリストを作成</strong>
          <input
            type="radio"
            name={group}
            checked={value === 'new'}
            disabled={disabled}
            onChange={() => onChange('new')}
          />
        </label>
        {visible.map((playlist) => (
          <label key={playlist.id} className="playlist-destination-row">
            <ListMusic size={20} aria-hidden="true" />
            <span>
              <strong>{playlist.name}</strong>
              <small>{playlist.entries.length}曲</small>
            </span>
            <input
              type="radio"
              name={group}
              aria-label={playlist.name}
              checked={value === playlist.id}
              disabled={disabled}
              onChange={() => onChange(playlist.id)}
            />
          </label>
        ))}
        {!visible.length && query && (
          <p className="playlist-destination-empty">
            一致するプレイリストがありません。
          </p>
        )}
      </div>
    </div>
  )
}
