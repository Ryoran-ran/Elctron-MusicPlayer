import { useCallback, useMemo, useRef, useState } from 'react'
import {
  Disc3,
  LoaderCircle,
  Play,
  Search,
  Square,
  TextSearch,
  X,
} from 'lucide-react'
import {
  danceStyle,
  danceStyleGroups,
  suggestDanceMetadataFromTitle,
  tagKey,
  trackDanceStyles,
  type DanceStyle,
  type TrackDanceStyleChange,
} from '../../shared/tags'
import { trackBeatsPerMeasure } from '../../shared/tempo'
import { errorMessage } from '../utils/errors'
import {
  AlbumCatalogDialog,
  cdCatalogLabel,
  type CatalogTargetTrack,
  type CatalogArtwork,
} from './AlbumCatalogDialog'
import { EditorSaveFooter } from './EditorSaveFooter'
import { TrackDialog } from './TrackDialogs'
import { TrackMenu } from './TrackMenu'
import { DanceStyleGroups } from './Tags'
import { useTrackSelection } from './useTrackSelection'
import { useTrackPreview } from './useTrackPreview'
import '../styles/dance-style-batch.css'

export const danceStyleBatchLabel = 'まとめて編集'
const suggestionLabel = '曲名から種目・MPMを推測'

type DanceSuggestion = Pick<CatalogTargetTrack, 'id' | 'title'> & {
  before: DanceStyle[]
  suggested: DanceStyle | undefined
  style: DanceStyle | undefined
  tempo?: { mpm: number; bpm: number }
  includeTempo: boolean
}

function titleSuggestions(tracks: readonly CatalogTargetTrack[]) {
  const rows: DanceSuggestion[] = []
  for (const { id, title, tags, bpm } of tracks) {
    const before = trackDanceStyles(tags)
    const { style, mpm } = suggestDanceMetadataFromTitle(title)
    const beats = style && trackBeatsPerMeasure[style]
    const tempo =
      bpm == null && mpm && beats ? { mpm, bpm: mpm * beats } : undefined
    // A tagged track can only receive a missing tempo for its existing style.
    if (before.length && (!tempo || before.length !== 1 || before[0] !== style))
      continue
    rows.push({
      id,
      title,
      before,
      suggested: style,
      style,
      tempo,
      includeTempo: !!tempo,
    })
  }
  return rows
}

function suggestionChanges(rows: DanceSuggestion[]) {
  const changes: TrackDanceStyleChange[] = []
  for (const {
    id,
    title,
    before,
    style,
    suggested,
    tempo,
    includeTempo,
  } of rows) {
    if (!style) continue
    const bpm = includeTempo && style === suggested ? tempo?.bpm : undefined
    if (before.length && bpm === undefined) continue
    changes.push({
      id,
      expectedTitle: title,
      before,
      style: before.length ? undefined : style,
      bpm,
    })
  }
  return changes
}

export function DanceStyleBatchDialog({
  title,
  tracks,
  fetchCdCatalog,
  catalogArtwork,
  loadPreview,
  previewOutput,
  onSave,
  onClose,
}: {
  title: string
  tracks: readonly CatalogTargetTrack[]
  fetchCdCatalog?: (reference: string) => Promise<string>
  catalogArtwork?: CatalogArtwork
  loadPreview: (id: number) => string | Promise<Blob>
  previewOutput: { active: boolean; volume: number; muted: boolean }
  onSave: (changes: TrackDanceStyleChange[], message: string) => Promise<void>
  onClose: () => void
}) {
  const selection = useTrackSelection()
  const audition = useTrackPreview(loadPreview, previewOutput.active)
  const [step, setStep] = useState<
    'tracks' | 'style' | 'suggestions' | 'catalog'
  >('tracks')
  const [suggestions, setSuggestions] = useState<DanceSuggestion[]>([])
  const [query, setQuery] = useState('')
  const [style, setStyle] = useState<DanceStyle | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const selectionStatus = useRef<HTMLSpanElement>(null)
  const trackList = useRef<HTMLDivElement>(null)
  const trackScroll = useRef(0)
  const restoreTrackList = useCallback((list: HTMLDivElement | null) => {
    trackList.current = list
    if (list) list.scrollTop = trackScroll.current
  }, [])
  const focusStep = useCallback((heading: HTMLHeadingElement | null) => {
    heading?.focus({ preventScroll: true })
  }, [])
  const search = tagKey(query)
  const visibleTracks = tracks.filter((track) =>
    tagKey(track.title).includes(search),
  )
  const visibleIds = visibleTracks.map(({ id }) => id)
  const selected = new Set(selection.ids)
  const targets = tracks.filter(({ id }) => selected.has(id))
  const candidates = useMemo(() => titleSuggestions(tracks), [tracks])
  const changed =
    style === null
      ? []
      : targets.flatMap((track) => {
          const before = trackDanceStyles(track.tags)
          return before.length === 1 && before[0] === style
            ? []
            : [{ track, before }]
        })
  const overwrites = changed.filter(({ before }) => before.length > 0)
  const changes: TrackDanceStyleChange[] =
    step === 'suggestions'
      ? suggestionChanges(suggestions)
      : style
        ? changed.map(({ track, before }) => ({ id: track.id, before, style }))
        : []
  const savesTempo = changes.some((change) => change.bpm !== undefined)

  function updateQuery(value: string) {
    setQuery(value)
    if (trackList.current) trackList.current.scrollTop = 0
  }

  function openSuggestions() {
    trackScroll.current = trackList.current?.scrollTop ?? 0
    setSuggestions(candidates)
    setStep('suggestions')
  }

  function updateSuggestion(
    id: number,
    patch: Partial<Pick<DanceSuggestion, 'style' | 'includeTempo'>>,
  ) {
    setSuggestions((previous) =>
      previous.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    )
    setError(null)
  }

  function backToTracks() {
    audition.stop()
    setError(null)
    setStep('tracks')
  }

  async function save() {
    if (saving || !changes.length) return
    audition.stop()
    setSaving(true)
    setError(null)
    try {
      await onSave(
        changes,
        step === 'style'
          ? `${changes.length}曲に「${style}」を登録しました。`
          : savesTempo
            ? `${changes.length}曲の登録内容を保存しました。`
            : `${changes.length}曲のダンス種目を登録しました。`,
      )
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  if (step === 'catalog') {
    return (
      <AlbumCatalogDialog
        title={title}
        tracks={tracks}
        fetchCatalog={fetchCdCatalog}
        artwork={catalogArtwork}
        onSave={onSave}
        onBack={backToTracks}
        onClose={onClose}
      />
    )
  }

  return (
    <TrackDialog
      title={danceStyleBatchLabel}
      busy={saving}
      onClose={onClose}
      fixedFooter
      focusHeading
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (step !== 'tracks') {
            void save()
          } else if (targets.length) {
            trackScroll.current = trackList.current?.scrollTop ?? 0
            setStep('style')
          }
        }}
      >
        <div className="dance-style-batch-header">
          <div className="dance-style-batch-summary">
            <strong title={title}>{title}</strong>
            <span role="status" tabIndex={-1} ref={selectionStatus}>
              {step === 'suggestions'
                ? `${changes.length}曲を登録予定`
                : `${targets.length}曲を選択中`}
            </span>
          </div>
          {step === 'suggestions' ? (
            <h3 tabIndex={-1} ref={focusStep} key="suggestions">
              {suggestionLabel}
            </h3>
          ) : step === 'style' ? (
            <h3 tabIndex={-1} ref={focusStep} key="style">
              登録する種目
            </h3>
          ) : (
            <>
              <h3 tabIndex={-1} ref={focusStep} key="tracks">
                対象の曲を選ぶ
              </h3>
              <div className="dance-style-batch-search">
                <Search size={17} aria-hidden="true" />
                <input
                  ref={searchInput}
                  type="search"
                  aria-label="曲名で絞り込む"
                  placeholder="曲名で絞り込む"
                  value={query}
                  onChange={(event) => updateQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                      event.preventDefault()
                  }}
                />
                {query && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="検索をクリア"
                    onClick={() => {
                      updateQuery('')
                      searchInput.current?.focus({ preventScroll: true })
                    }}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="dance-style-batch-buttons">
                <div className="dance-style-batch-selection-actions">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={visibleIds.every((id) => selected.has(id))}
                    onClick={() => selection.include(visibleIds)}
                  >
                    {search ? '結果を選択' : 'すべて選択'}
                  </button>
                  {!!targets.length && (
                    <button
                      type="button"
                      className="dance-style-batch-clear"
                      aria-label="選択を解除"
                      onClick={() => {
                        selection.clear()
                        selectionStatus.current?.focus({ preventScroll: true })
                      }}
                    >
                      解除
                    </button>
                  )}
                </div>
                <TrackMenu
                  label="種目・BPM"
                  triggerText="種目・BPM"
                  disabled={!tracks.length}
                  items={[
                    {
                      label: suggestionLabel,
                      ariaLabel: suggestionLabel,
                      icon: <TextSearch size={17} aria-hidden="true" />,
                      disabled: !candidates.length,
                      onSelect: openSuggestions,
                    },
                    {
                      label: cdCatalogLabel,
                      ariaLabel: cdCatalogLabel,
                      icon: <Disc3 size={17} aria-hidden="true" />,
                      onSelect: () => {
                        trackScroll.current = trackList.current?.scrollTop ?? 0
                        setStep('catalog')
                      },
                    },
                  ]}
                />
              </div>
            </>
          )}
        </div>
        {step === 'suggestions' ? (
          <div
            className="editor-form-fields dance-style-batch"
            key="suggestions"
          >
            <p className="dance-style-suggestions-help">
              種目の候補を確認し、必要に応じて選び直してください。
              {suggestions.some((row) => row.tempo) &&
                'テンポを保存しない曲はチェックを外してください。'}
            </p>
            {previewOutput.active && (
              <p className="dance-style-suggestions-help">
                通常の再生が止まると試聴できます。
              </p>
            )}
            {audition.notice && (
              <p className="dance-style-suggestions-help" role="status">
                {audition.notice}
              </p>
            )}
            <audio
              ref={audition.attachAudio}
              hidden
              onEnded={audition.stop}
              onError={audition.onMediaError}
            />
            <ul
              className="dance-style-suggestions"
              aria-label="種目とMPMの候補"
            >
              {suggestions.map((row) => {
                const {
                  id,
                  title,
                  suggested,
                  style,
                  before,
                  tempo,
                  includeTempo,
                } = row
                const phase =
                  audition.preview?.id === id ? audition.preview.phase : null
                const active = phase === 'playing' || phase === 'loading'
                return (
                  <li key={id}>
                    <button
                      type="button"
                      className="icon-button dance-style-preview-button"
                      aria-label={
                        active ? `${title}の試聴を停止` : `${title}を試聴`
                      }
                      data-active={active ? '' : undefined}
                      disabled={saving || previewOutput.active}
                      onClick={() =>
                        void audition.toggle(
                          id,
                          previewOutput.volume,
                          previewOutput.muted,
                        )
                      }
                    >
                      {phase === 'loading' ? (
                        <LoaderCircle size={18} aria-hidden="true" />
                      ) : active ? (
                        <Square size={16} aria-hidden="true" />
                      ) : (
                        <Play
                          size={18}
                          fill="currentColor"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                    <label className="dance-style-choice">
                      <span>{title}</span>
                      {before.length ? (
                        <span>{before[0]}（登録済み）</span>
                      ) : (
                        <select
                          aria-label={`${title}の種目`}
                          data-unassigned={style ? undefined : ''}
                          value={style ?? ''}
                          disabled={saving}
                          onChange={(event) => {
                            updateSuggestion(id, {
                              style: danceStyle(event.currentTarget.value),
                            })
                          }}
                        >
                          <option value="">
                            {suggested ? '登録しない' : '候補なし'}
                          </option>
                          {danceStyleGroups.map(({ label, styles }) => (
                            <optgroup key={label} label={label}>
                              {styles.map((name) => (
                                <option key={name} value={name}>
                                  {name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      )}
                    </label>
                    {tempo && style === suggested && (
                      <label className="dance-style-tempo">
                        <input
                          type="checkbox"
                          aria-label={`${title}の${tempo.mpm} MPMを保存`}
                          checked={includeTempo}
                          disabled={saving}
                          onChange={(event) =>
                            updateSuggestion(id, {
                              includeTempo: event.currentTarget.checked,
                            })
                          }
                        />
                        {tempo.mpm} MPM（{tempo.bpm} BPM）
                      </label>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ) : step === 'style' ? (
          <div className="editor-form-fields dance-style-batch" key="style">
            <fieldset
              className="dance-tag-options dance-style-batch-options"
              aria-label="登録する種目"
              disabled={saving}
            >
              <DanceStyleGroups
                renderStyle={(name) => (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={style === name}
                    onClick={() => {
                      setStyle(name)
                      setError(null)
                    }}
                  >
                    {name}
                  </button>
                )}
              />
            </fieldset>
            {style && (
              <section
                className="dance-style-batch-preview"
                aria-label="登録内容"
              >
                <p>
                  {changed.length
                    ? `${changed.length}曲に「${style}」を登録します。`
                    : `選んだ曲には「${style}」が登録済みです。`}
                </p>
                {overwrites.length > 0 && (
                  <>
                    <p>
                      うち{overwrites.length}曲の登録済みの種目を置き換えます。
                    </p>
                    <ul className="dance-style-batch-overwrites">
                      {overwrites.map(({ track, before }) => (
                        <li key={track.id}>
                          <strong>{track.title}</strong>
                          <small>
                            {before.join('・')} → {style}
                          </small>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            )}
          </div>
        ) : (
          <div
            className="editor-form-fields dance-style-batch"
            key="tracks"
            ref={restoreTrackList}
          >
            <ul className="dance-style-batch-tracks" aria-label="対象の曲">
              {visibleTracks.map((track) => {
                const styles = trackDanceStyles(track.tags)
                return (
                  <li key={track.id}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`${track.title}を選択`}
                        checked={selected.has(track.id)}
                        onChange={(event) =>
                          selection.change(track.id, event, visibleIds)
                        }
                      />
                      <span
                        className="dance-style-batch-track-title"
                        title={track.title}
                      >
                        {track.title}
                      </span>
                      <small
                        className="dance-style-batch-track-style"
                        data-unassigned={styles.length ? undefined : ''}
                      >
                        {styles.length ? styles.join('・') : '種目未登録'}
                      </small>
                    </label>
                  </li>
                )
              })}
            </ul>
            {!visibleTracks.length && <p>一致する曲がありません。</p>}
          </div>
        )}
        <EditorSaveFooter
          error={error}
          saving={saving}
          saveDisabled={step === 'tracks' ? !targets.length : !changes.length}
          saveLabel={
            step === 'tracks'
              ? '種目を選ぶ'
              : step === 'style' && overwrites.length
                ? '種目を上書きして保存'
                : savesTempo
                  ? '候補を保存'
                  : '種目を保存'
          }
          cancelLabel={step === 'tracks' ? undefined : '曲に戻る'}
          onCancel={step === 'tracks' ? onClose : backToTracks}
        />
      </form>
    </TrackDialog>
  )
}
