import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Search, X } from 'lucide-react'
import {
  danceStyle,
  otherTrackTags,
  trackDanceStyles,
  type DanceStyle,
} from '../../shared/tags'
import { DanceStyleGroups, TagFilter } from './Tags'
import '../styles/album-search.css'

type SearchFilters = { query: string; styles: DanceStyle[]; tags: string[] }
type SearchProps = Omit<SearchFilters, 'tags'> & {
  tags?: string[]
  options: readonly DanceStyle[]
  tagOptions?: readonly string[]
  onApply: (search: SearchFilters) => void
}

export function AlbumSearch({
  query,
  styles,
  tags,
  options,
  tagOptions,
  onApply,
}: SearchProps) {
  const [open, setOpen] = useState(false)
  const summary = useId()
  const styleCount = trackDanceStyles([...styles, ...(tags ?? [])]).length
  const tagCount = otherTrackTags(tags ?? []).length
  return (
    <>
      <button
        type="button"
        className="album-search"
        aria-label="曲名・種目で絞り込む"
        aria-describedby={
          query || styles.length || tags?.length ? summary : undefined
        }
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Search size={19} aria-hidden="true" />
        <span id={summary} className="album-search-summary">
          <span>{query || '曲名・種目で絞り込む'}</span>
          {styleCount > 0 && <small>{styleCount}種目</small>}
          {tagCount > 0 && <small>タグ{tagCount}件</small>}
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      {open && (
        <AlbumSearchDialog
          query={query}
          styles={styles}
          tags={tags}
          options={options}
          tagOptions={tagOptions}
          onClose={() => setOpen(false)}
          onApply={(search) => {
            onApply(search)
            setOpen(false)
          }}
        />
      )}
    </>
  )
}

function AlbumSearchDialog({
  query,
  styles,
  tags,
  options,
  tagOptions,
  onClose,
  onApply,
}: SearchProps & {
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const title = useId()
  const [draftQuery, setDraftQuery] = useState(query)
  const [draftStyles, setDraftStyles] = useState(styles)
  const [draftTags, setDraftTags] = useState(tags ?? [])
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => element.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="album-search-dialog"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onApply({
            query: draftQuery.trim(),
            styles: options.filter((style) => draftStyles.includes(style)),
            tags: draftTags,
          })
        }}
      >
        <header>
          <h2 id={title} ref={heading} tabIndex={-1}>
            アルバム内を絞り込む
          </h2>
          <button
            type="button"
            className="album-search-close"
            aria-label="絞り込みを閉じる"
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </header>
        <input
          type="search"
          aria-label="曲・アルバムを検索"
          placeholder="曲名・アルバム名で検索"
          value={draftQuery}
          onChange={(event) => setDraftQuery(event.target.value)}
        />
        {options.length > 0 && (
          <fieldset>
            <legend>種目（複数選択可）</legend>
            <DanceStyleGroups
              options={options}
              renderStyle={(style) => (
                <label key={style}>
                  <input
                    type="checkbox"
                    checked={draftStyles.includes(style)}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setDraftStyles((current) =>
                        checked
                          ? [...current, style]
                          : current.filter((item) => item !== style),
                      )
                    }}
                  />
                  {style}
                </label>
              )}
            />
          </fieldset>
        )}
        {!!(tagOptions?.length || draftTags.length) && (
          <details open={!!tags?.length || undefined}>
            <summary>
              {draftTags.some(danceStyle) ? '追加の絞り込み' : 'その他のタグ'}
            </summary>
            <TagFilter
              tags={tagOptions ?? []}
              selected={draftTags}
              onChange={setDraftTags}
            />
          </details>
        )}
        <footer>
          <button
            type="button"
            disabled={!draftQuery && !draftStyles.length && !draftTags.length}
            onClick={() => {
              setDraftQuery('')
              setDraftStyles([])
              setDraftTags([])
            }}
          >
            クリア
          </button>
          <button type="submit" className="album-search-apply">
            適用
          </button>
        </footer>
      </form>
    </dialog>
  )
}
