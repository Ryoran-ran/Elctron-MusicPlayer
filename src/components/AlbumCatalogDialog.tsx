import { useId, useState } from 'react'
import {
  cdCatalogCoverUrl,
  cdCatalogUrl,
  cdTempoBpm,
  decodeCdCatalog,
  matchCdTrack,
  MAX_CD_CATALOG_BYTES,
  readCdCatalogRows,
  suggestedCdReference,
  type CdCatalogTrack,
  type CdTempoUnit,
} from '../../shared/cd-catalog'
import { trackDanceStyles, type TrackDanceStyleChange } from '../../shared/tags'
import { errorMessage } from '../utils/errors'
import { EditorSaveFooter } from './EditorSaveFooter'
import { TrackDialog } from './TrackDialogs'

export const cdCatalogLabel = 'CD情報から種目・BPMを取得'

const tempoUnitOptions: {
  unit?: CdTempoUnit
  label: string
  detail: string
}[] = [
  { label: '参考値', detail: '表示のみ' },
  { unit: 'mpm', label: '小節/分', detail: 'MPM' },
  { unit: 'bpm', label: '拍/分', detail: 'BPM' },
]

export type CatalogArtwork = {
  fetch: (reference: string, source: string) => Promise<string>
  save: (image: Blob) => Promise<void>
}

export type CatalogTargetTrack = {
  id: number
  title: string
  tags: readonly string[]
  trackNumber?: number
  duration?: number | null
  bpm?: number | null
}

export function AlbumCatalogDialog({
  title,
  tracks,
  fetchCatalog,
  artwork,
  onSave,
  onBack,
  onClose,
}: {
  title: string
  tracks: readonly CatalogTargetTrack[]
  fetchCatalog?: (reference: string) => Promise<string>
  artwork?: CatalogArtwork
  onSave: (changes: TrackDanceStyleChange[], message: string) => Promise<void>
  onBack: () => void
  onClose: () => void
}) {
  const tempoUnitId = useId()
  const [reference, setReference] = useState(() => suggestedCdReference(title))
  const [preview, setPreview] = useState<{
    source: string
    matches: { track: CatalogTargetTrack; entry: CdCatalogTrack }[]
    trackCount: number
    image?: string
    imageError?: string
  } | null>(null)
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set())
  const [unit, setUnit] = useState<CdTempoUnit | undefined>(undefined)
  const [updateBpm, setUpdateBpm] = useState(false)
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [imageSaved, setImageSaved] = useState(false)
  const busy = reading || saving
  const matches = (preview?.matches ?? []).map(({ track, entry }) => {
    const before = trackDanceStyles(track.tags)
    const style = before.length ? undefined : entry.style
    const candidate = cdTempoBpm(entry, unit)
    const replacement =
      track.bpm != null && candidate !== track.bpm ? candidate : undefined
    const bpm =
      track.bpm == null || (updateBpm && replacement !== undefined)
        ? candidate
        : undefined
    const change: TrackDanceStyleChange | undefined =
      style !== undefined || bpm !== undefined
        ? {
            id: track.id,
            expectedTitle: track.title,
            before,
            style,
            bpm,
            expectedBpm:
              bpm === undefined ? undefined : (track.bpm ?? undefined),
          }
        : undefined
    return { track, entry, before, change, replacement }
  })
  const changes = matches.flatMap(({ track, change }) =>
    change && !excluded.has(track.id) ? [change] : [],
  )

  async function load(
    read: () => Promise<string>,
    source: string,
    online = false,
  ) {
    if (busy) return
    setReading(true)
    setError(null)
    setPreview(null)
    setImageSaved(false)
    try {
      const template = document.createElement('template')
      template.innerHTML = await read()
      const rows = Array.from(template.content.querySelectorAll('tr'), (row) =>
        Array.from(row.cells, (cell) => cell.textContent ?? ''),
      )
      const catalog = readCdCatalogRows(rows)
      if (!catalog.length)
        throw new Error(
          '曲目を読み取れませんでした。フオノのCD曲目表を確認してください。',
        )
      const matches = tracks.flatMap((track) => {
        const entry = matchCdTrack(track, catalog)
        return entry ? [{ track, entry }] : []
      })
      let image: string | undefined
      let imageError: string | undefined
      if (online && artwork && matches.length) {
        const imageUrl = Array.from(
          template.content.querySelectorAll('img'),
          (element) =>
            cdCatalogCoverUrl(source, element.getAttribute('src') ?? ''),
        ).find((url) => url !== undefined)
        if (imageUrl) {
          try {
            image = await artwork.fetch(source, imageUrl)
          } catch (failure) {
            imageError = errorMessage(failure)
          }
        }
      }
      setPreview({
        source,
        matches,
        trackCount: tracks.length,
        image,
        imageError,
      })
      setExcluded(new Set())
      setUnit(undefined)
      setUpdateBpm(false)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setReading(false)
    }
  }

  function fetchPage() {
    if (!fetchCatalog) return
    try {
      const url = cdCatalogUrl(reference)
      void load(() => fetchCatalog(url), url, true)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  async function save() {
    if (busy || !changes.length) return
    setSaving(true)
    setError(null)
    try {
      await onSave(changes, `${changes.length}曲のCD情報を保存しました。`)
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function saveImage() {
    if (busy || !artwork || !preview?.image || imageSaved) return
    setSaving(true)
    setError(null)
    try {
      const base64 = /^data:image\/png;base64,([a-z0-9+/=]+)$/iu.exec(
        preview.image,
      )?.[1]
      if (!base64) throw new Error('画像形式を確認できませんでした。')
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
      await artwork.save(new Blob([bytes], { type: 'image/png' }))
      setImageSaved(true)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  return (
    <TrackDialog
      title={cdCatalogLabel}
      busy={busy}
      onClose={onClose}
      fixedFooter
      focusHeading
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div className="editor-form-fields cd-catalog-fields">
          <p>{title}</p>
          {fetchCatalog ? (
            <div className="cd-catalog-source">
              <label>
                フオノのCD品番・曲目ページURL
                <input
                  value={reference}
                  maxLength={512}
                  placeholder="BED-3"
                  disabled={busy}
                  onChange={(event) => {
                    setReference(event.currentTarget.value)
                    setPreview(null)
                    setError(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && reference.trim() && !busy) {
                      event.preventDefault()
                      fetchPage()
                    }
                  }}
                />
              </label>
              <button
                type="button"
                className="button secondary"
                disabled={busy || !reference.trim()}
                onClick={fetchPage}
              >
                {reading ? '確認中…' : '曲目と照合'}
              </button>
            </div>
          ) : (
            <p className="cd-catalog-source-name">
              PCに接続すると、曲目ページのURLから取得できます。
            </p>
          )}
          <label>
            {fetchCatalog
              ? '保存した曲目表を使う'
              : 'フオノの曲目表を読み込む（HTML）'}
            <input
              type="file"
              accept=".htm,.html,text/html"
              disabled={busy}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (!file) return
                void load(async () => {
                  if (file.size > MAX_CD_CATALOG_BYTES)
                    throw new Error(
                      '曲目表は512KB以内のHTMLファイルを選んでください。',
                    )
                  return decodeCdCatalog(
                    new Uint8Array(await file.arrayBuffer()),
                  )
                }, file.name)
              }}
            />
          </label>
          {preview && (
            <>
              <p className="cd-catalog-source-name">出典 {preview.source}</p>
              {preview.image && (
                <div className="cd-catalog-artwork">
                  <img src={preview.image} alt="CDのジャケット画像" />
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy || imageSaved || !artwork}
                    onClick={() => void saveImage()}
                  >
                    {imageSaved
                      ? 'ジャケット画像を登録済み'
                      : 'このジャケット画像を登録'}
                  </button>
                </div>
              )}
              {preview.imageError && (
                <p className="cd-catalog-source-name">{preview.imageError}</p>
              )}
              {matches.some(
                ({ entry }) => entry.tempo && !entry.tempo.unit,
              ) && (
                <fieldset className="cd-catalog-tempo-unit" disabled={busy}>
                  <legend>単位の記載がないテンポ</legend>
                  <div className="cd-catalog-tempo-options">
                    {tempoUnitOptions.map((option) => (
                      <label key={option.label}>
                        <input
                          type="radio"
                          name={tempoUnitId}
                          value={option.unit ?? ''}
                          checked={unit === option.unit}
                          onChange={() => {
                            setUnit(option.unit)
                            setUpdateBpm(false)
                          }}
                        />
                        <span>{option.label}</span>
                        <small>{option.detail}</small>
                      </label>
                    ))}
                  </div>
                  <small className="cd-catalog-source-name">
                    小節/分を選ぶと、種目に合わせてBPMに換算します。
                  </small>
                </fieldset>
              )}
              {matches.some(({ replacement }) => replacement !== undefined) && (
                <label className="cd-catalog-update-bpm">
                  <input
                    type="checkbox"
                    checked={updateBpm}
                    disabled={busy}
                    onChange={(event) =>
                      setUpdateBpm(event.currentTarget.checked)
                    }
                  />
                  登録済みのBPMも更新する
                </label>
              )}
              <p role="status">
                {matches.length} / {preview.trackCount}曲が一致 ·{' '}
                {changes.length}曲を保存予定
              </p>
              {!matches.length && (
                <p>
                  曲順・曲名・再生時間に一致する曲がありません。CDの版を確認してください。
                </p>
              )}
              {!!matches.length && (
                <ul className="cd-catalog-matches" aria-label="CDの照合結果">
                  {matches.map(
                    ({ track, entry, before, change, replacement }) => (
                      <li key={track.id}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`${track.title}のCD情報を保存`}
                            checked={!!change && !excluded.has(track.id)}
                            disabled={busy || !change}
                            onChange={(event) => {
                              const included = event.currentTarget.checked
                              setExcluded((previous) => {
                                const next = new Set(previous)
                                if (included) next.delete(track.id)
                                else next.add(track.id)
                                return next
                              })
                            }}
                          />
                          <span>
                            <strong>{track.title}</strong>
                            {entry.style && (
                              <small>
                                CDの種目 {entry.style}
                                {before.length
                                  ? ` · 登録済み ${before.join('・')}`
                                  : ''}
                              </small>
                            )}
                            {entry.tempo && (
                              <small>
                                掲載テンポ {entry.tempo.value}{' '}
                                {entry.tempo.unit?.toUpperCase() ??
                                  '（単位の記載なし）'}
                              </small>
                            )}
                            {track.bpm != null && (
                              <small>登録済み {track.bpm} BPM</small>
                            )}
                            {change?.bpm !== undefined ? (
                              <small>保存するBPM {change.bpm}</small>
                            ) : (
                              replacement !== undefined && (
                                <small>CDのBPM {replacement}</small>
                              )
                            )}
                          </span>
                        </label>
                      </li>
                    ),
                  )}
                </ul>
              )}
            </>
          )}
        </div>
        <EditorSaveFooter
          error={error}
          saving={saving}
          saveDisabled={reading || !changes.length}
          saveLabel="CD情報を保存"
          cancelLabel="曲に戻る"
          cancelDisabled={reading}
          onCancel={onBack}
        />
      </form>
    </TrackDialog>
  )
}
