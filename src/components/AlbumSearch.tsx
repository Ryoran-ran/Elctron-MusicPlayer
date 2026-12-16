import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Search, X } from 'lucide-react'
import {
  danceStyle,
  otherTrackTags,
  trackDanceStyles,
  type DanceStyle,
} from '../../shared/tags'
import type { AlbumSearchValues } from '../../shared/album-track-filter'
import { TEMPO_UNITS, type TempoUnit } from '../../shared/tempo'
import { DanceStyleGroups, TagFilter } from './Tags'
import '../styles/album-search.css'

type SearchProps = AlbumSearchValues & {
  tags?: string[]
  options: readonly DanceStyle[]
  tagOptions?: readonly string[]
  tempoUnit: TempoUnit
  tempoAvailable?: boolean
  onApply: (search: AlbumSearchValues & { tags: string[] }) => void
}

export function AlbumSearch({
  query,
  styles,
  tags,
  tempo,
  tempoUnit,
  tempoAvailable = true,
  options,
  tagOptions,
  onApply,
}: SearchProps) {
  const [open, setOpen] = useState(false)
  const summary = useId()
  const styleCount = trackDanceStyles([...styles, ...(tags ?? [])]).length
  const tagCount = otherTrackTags(tags ?? []).length
  const label = tempoAvailable
    ? '曲名・種目・テンポで絞り込む'
    : '曲名・種目で絞り込む'
  return (
    <>
      <button
        type="button"
        className="album-search"
        aria-label={label}
        aria-describedby={
          query || styleCount || tagCount || tempo ? summary : undefined
        }
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Search size={19} aria-hidden="true" />
        <span id={summary} className="album-search-summary">
          <span>{query || label}</span>
          {styleCount > 0 && <small>{styleCount}種目</small>}
          {tagCount > 0 && <small>タグ{tagCount}件</small>}
          {tempo && (
            <small>{`${tempo.min ?? ''}〜${tempo.max ?? ''} ${tempo.unit.toUpperCase()}`}</small>
          )}
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      {open && (
        <AlbumSearchDialog
          query={query}
          styles={styles}
          tags={tags}
          tempo={tempo}
          tempoUnit={tempoUnit}
          tempoAvailable={tempoAvailable}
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

function readTempoBound(input: string): number | undefined {
  const value = input.normalize('NFKC').trim()
  if (!value) return
  const number = Number(value)
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value) &&
    Number.isFinite(number) &&
    number > 0
    ? number
    : NaN
}

function AlbumSearchDialog({
  query,
  styles,
  tags,
  tempo,
  tempoUnit,
  tempoAvailable,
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
  const [unit, setUnit] = useState(tempo?.unit ?? tempoUnit)
  const [lower, setLower] = useState(tempo?.min?.toString() ?? '')
  const [upper, setUpper] = useState(tempo?.max?.toString() ?? '')
  const [submitted, setSubmitted] = useState(false)
  const min = tempoAvailable ? readTempoBound(lower) : undefined
  const max = tempoAvailable ? readTempoBound(upper) : undefined
  const tempoError =
    Number.isNaN(min) || Number.isNaN(max)
      ? 'テンポは0より大きい数値で入力してください。'
      : min !== undefined && max !== undefined && min > max
        ? '上限は下限以上にしてください。'
        : ''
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
          setSubmitted(true)
          if (tempoError) return
          onApply({
            query: draftQuery.trim(),
            styles: options.filter((style) => draftStyles.includes(style)),
            tags: draftTags,
            ...(min !== undefined || max !== undefined
              ? { tempo: { unit, min, max } }
              : {}),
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
        <div className="album-search-body">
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
          {tempoAvailable && (
            <fieldset
              className="album-search-tempo"
              aria-describedby={`${title}-tempo-hint`}
            >
              <legend>テンポ範囲</legend>
              <div className="album-search-tempo-fields">
                <label>
                  下限
                  <input
                    inputMode="decimal"
                    placeholder="指定なし"
                    value={lower}
                    aria-invalid={!!(submitted && tempoError)}
                    onChange={(event) => setLower(event.target.value)}
                  />
                </label>
                <label>
                  上限
                  <input
                    inputMode="decimal"
                    placeholder="指定なし"
                    value={upper}
                    aria-invalid={!!(submitted && tempoError)}
                    onChange={(event) => setUpper(event.target.value)}
                  />
                </label>
                <label>
                  単位
                  <select
                    value={unit}
                    onChange={(event) =>
                      setUnit(event.target.value as TempoUnit)
                    }
                  >
                    {TEMPO_UNITS.map((option) => (
                      <option key={option} value={option}>
                        {option.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <small id={`${title}-tempo-hint`}>
                {unit === 'mpm'
                  ? '小節/分。換算できる曲が対象です。'
                  : '拍/分。BPMが登録された曲が対象です。'}
              </small>
              {submitted && tempoError && <p role="alert">{tempoError}</p>}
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
        </div>
        <footer>
          <button
            type="button"
            disabled={
              !draftQuery &&
              !draftStyles.length &&
              !draftTags.length &&
              !lower &&
              !upper
            }
            onClick={() => {
              setDraftQuery('')
              setDraftStyles([])
              setDraftTags([])
              setLower('')
              setUpper('')
              setUnit(tempoUnit)
              setSubmitted(false)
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
