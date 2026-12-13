import { useCallback, useRef, useState } from 'react'
import {
  tagKey,
  trackDanceStyles,
  type DanceStyle,
  type TrackDanceStyleChange,
} from '../../shared/tags'
import { errorMessage } from '../utils/errors'
import { EditorSaveFooter } from './EditorSaveFooter'
import { TrackDialog } from './TrackDialogs'
import { DanceStyleGroups } from './Tags'
import { useTrackSelection } from './useTrackSelection'
import '../styles/dance-style-batch.css'

export const danceStyleBatchLabel = 'まとめて編集'

type BatchTrack = {
  id: number
  title: string
  tags: readonly string[]
}

export function DanceStyleBatchDialog({
  title,
  tracks,
  onSave,
  onClose,
}: {
  title: string
  tracks: readonly BatchTrack[]
  onSave: (style: DanceStyle, changes: TrackDanceStyleChange[]) => Promise<void>
  onClose: () => void
}) {
  const selection = useTrackSelection()
  const [choosingStyle, setChoosingStyle] = useState(false)
  const [query, setQuery] = useState('')
  const [style, setStyle] = useState<DanceStyle | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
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

  async function save() {
    if (!choosingStyle || !style || saving || !changed.length) return
    setSaving(true)
    setError(null)
    try {
      await onSave(
        style,
        changed.map(({ track, before }) => ({ id: track.id, before })),
      )
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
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
          if (choosingStyle) {
            void save()
          } else if (targets.length) {
            trackScroll.current = trackList.current?.scrollTop ?? 0
            setChoosingStyle(true)
          }
        }}
      >
        <div className="dance-style-batch-header">
          <div className="dance-style-batch-summary">
            <strong title={title}>{title}</strong>
            <span role="status">{targets.length}曲を選択中</span>
          </div>
          {choosingStyle ? (
            <h3 tabIndex={-1} ref={focusStep} key="style">
              登録する種目
            </h3>
          ) : (
            <>
              <h3 tabIndex={-1} ref={focusStep} key="tracks">
                対象の曲を選ぶ
              </h3>
              <input
                type="search"
                aria-label="曲名で絞り込む"
                placeholder="曲名で絞り込む"
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value)
                  if (trackList.current) trackList.current.scrollTop = 0
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.preventDefault()
                }}
              />
              <div className="dance-style-batch-buttons">
                <button
                  type="button"
                  className="button secondary"
                  disabled={visibleIds.every((id) => selected.has(id))}
                  onClick={() => selection.include(visibleIds)}
                >
                  {search ? '表示中をすべて選択' : 'すべて選択'}
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={!targets.length}
                  onClick={selection.clear}
                >
                  選択を解除
                </button>
              </div>
            </>
          )}
        </div>
        {choosingStyle ? (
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
                      <span>
                        {track.title}
                        {!!styles.length && <small>{styles.join('・')}</small>}
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
            {!visibleTracks.length && <p>一致する曲がありません。</p>}
          </div>
        )}
        {choosingStyle ? (
          <EditorSaveFooter
            error={error}
            saving={saving}
            saveDisabled={!changed.length}
            saveLabel={
              overwrites.length ? '種目を上書きして保存' : '種目を保存'
            }
            cancelLabel="曲に戻る"
            onCancel={() => {
              setError(null)
              setChoosingStyle(false)
            }}
          />
        ) : (
          <EditorSaveFooter
            error={null}
            saving={false}
            saveDisabled={!targets.length}
            saveLabel="種目を選ぶ"
            onCancel={onClose}
          />
        )}
      </form>
    </TrackDialog>
  )
}
