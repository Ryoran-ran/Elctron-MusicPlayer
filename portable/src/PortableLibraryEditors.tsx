import { useState } from 'react'
import { AlbumEditor } from '../../src/components/AlbumEditor'
import { CoverEditor } from '../../src/components/CoverEditor'
import {
  DeletedTracks,
  TrackDeletion,
  TrackEditor,
} from '../../src/components/TrackDialogs'
import {
  ReorderGrip,
  useTrackReorder,
} from '../../src/components/useTrackReorder'
import { DEFAULT_COVER_ADJUSTMENT } from '../../shared/cover'
import type { RemoteLibrary } from '../../shared/remote'
import type { PortableClient } from './providers/portable-client'
import { PortableAudioImport } from './PortableAudioImport'
import {
  PortableLibraryDialog,
  preparePortableCover,
} from './PortableLibraryDialog'
import { editAlbum } from './storage/album-edits'
import { editTracks, mediaBlob, savedAlbumKey } from './storage/library'
import { trackDanceMetadataPatch } from '../../shared/tags'
import { DanceStyleBatchDialog } from '../../src/components/DanceStyleBatchDialog'
import { errorMessage } from '../../src/utils/errors'
import { AlbumTrackCsvDialog } from '../../src/components/AlbumTrackCsvDialog'
import {
  applyDeviceAlbumTrackCsv,
  previewDeviceAlbumTrackCsv,
} from './storage/album-track-csv'

export type LibraryEditor = { albumId: number } & (
  | {
      kind:
        | 'album'
        | 'cover'
        | 'adjust'
        | 'add'
        | 'deleted'
        | 'reorder'
        | 'csv'
        | 'dance-style'
    }
  | { kind: 'track' | 'delete'; trackId: number }
)

type LibraryTrack = RemoteLibrary['albums'][number]['tracks'][number]
const trackDetails = (track: LibraryTrack) => ({
  ...track,
  trackNumber: track.trackNumber ?? 0,
  memo: track.memo ?? '',
})

export function PortableLibraryEditors({
  editor,
  client,
  busy,
  showOtherTagSuggestions,
  run,
  fetchCdCatalog,
  fetchCdCatalogCover,
  onClose,
  onComplete,
}: {
  editor: LibraryEditor
  client: PortableClient
  busy: boolean
  showOtherTagSuggestions: boolean
  run: (save: () => Promise<void>) => Promise<void>
  fetchCdCatalog?: (reference: string) => Promise<string>
  fetchCdCatalogCover?: (reference: string, source: string) => Promise<string>
  onClose: () => void
  onComplete: (message: string) => void
}) {
  const selected = client.deviceAlbum(editor.albumId)
  if (!selected) return null
  const { key, album, deleted } = selected
  const saveAlbum = (save: Parameters<typeof editAlbum>[1]) =>
    run(() =>
      editAlbum(key, (previous) => ({ title: album.title, ...save(previous) })),
    )
  const tags = new Set([
    ...album.tags,
    ...album.tracks.flatMap((track) => track.tags),
  ])
  const track =
    'trackId' in editor &&
    album.tracks.find((item) => item.id === editor.trackId)
  const keyFor = (id: number) => {
    const stored = client.deviceTrack(id)
    if (!stored) throw new Error('端末で取り込んだ曲が見つかりません。')
    return stored.key
  }
  switch (editor.kind) {
    case 'dance-style': {
      const device = client.local.snapshot()
      const computer =
        client.target === 'remote' ? client.remote.snapshot() : null
      return (
        <DanceStyleBatchDialog
          title={album.title}
          tracks={album.tracks}
          loadPreview={(id) => {
            const track = client.deviceTrack(id)
            if (!track || track.deletedAt)
              throw new Error('端末で取り込んだ曲が見つかりません。')
            return mediaBlob(track.hash)
          }}
          previewOutput={{
            active: !!(
              device.loadingTrack ||
              device.player?.playing ||
              device.player?.waiting != null ||
              computer?.player?.playing ||
              computer?.player?.waiting != null
            ),
            volume: device.player?.volume ?? 1,
            muted: device.player?.muted ?? false,
          }}
          fetchCdCatalog={fetchCdCatalog}
          catalogArtwork={
            !album.coverUrl && fetchCdCatalogCover
              ? {
                  fetch: fetchCdCatalogCover,
                  save: async (cover) => {
                    const latest = client.deviceAlbum(editor.albumId)
                    if (!latest || latest.key !== key)
                      throw new Error('アルバムを開き直してください。')
                    if (latest.album.coverUrl)
                      throw new Error(
                        'このアルバムにはジャケット画像が登録されています。',
                      )
                    let saved = false
                    await saveAlbum((previous) => {
                      if (previous.cover) return previous
                      saved = true
                      return {
                        ...previous,
                        cover,
                        adjustment: DEFAULT_COVER_ADJUSTMENT,
                      }
                    })
                    if (!saved)
                      throw new Error(
                        'このアルバムにはジャケット画像が登録されています。',
                      )
                  },
                }
              : undefined
          }
          onSave={async (changes, message) => {
            const changesByKey = new Map(
              changes.map((change) => [keyFor(change.id), change]),
            )
            await run(() =>
              editTracks([...changesByKey.keys()], (stored) => {
                if (stored.deletedAt || savedAlbumKey(stored) !== key)
                  throw new Error(
                    '選んだ曲が見つかりません。画面を開き直してください。',
                  )
                const patch = trackDanceMetadataPatch(
                  {
                    title: stored.edits?.title ?? stored.title,
                    tags: stored.edits?.tags ?? [],
                    bpm: stored.edits?.bpm,
                  },
                  changesByKey.get(stored.key)!,
                )
                return patch.tags || patch.bpm !== undefined
                  ? { ...stored, edits: { ...stored.edits, ...patch } }
                  : stored
              }),
            )
            onComplete(message)
          }}
          onClose={onClose}
        />
      )
    }

    case 'csv':
      return (
        <AlbumTrackCsvDialog
          title={album.title}
          onPreview={(csv) => previewDeviceAlbumTrackCsv(key, csv)}
          onApply={async (_csv, { changes }) => {
            await run(() => applyDeviceAlbumTrackCsv(key, changes))
            onComplete(`${changes.length}曲の情報を更新しました。`)
          }}
          onClose={onClose}
        />
      )
    case 'album':
      return (
        <AlbumEditor
          album={{ ...album, memo: album.memo ?? '' }}
          compact
          tagSuggestions={[...tags]}
          showOtherTagSuggestions={showOtherTagSuggestions}
          showSelectedOtherTags={showOtherTagSuggestions}
          onSave={(details) =>
            saveAlbum((previous) => ({ ...previous, details }))
          }
          onClose={onClose}
        />
      )
    case 'cover':
      return (
        <ArtworkDialog
          busy={busy}
          onClose={onClose}
          onSave={(cover) =>
            saveAlbum((previous) => ({
              ...previous,
              cover,
              adjustment: DEFAULT_COVER_ADJUSTMENT,
            }))
          }
          onRemove={
            album.coverUrl
              ? () =>
                  saveAlbum((previous) => ({
                    ...previous,
                    cover: undefined,
                    adjustment: DEFAULT_COVER_ADJUSTMENT,
                  }))
              : undefined
          }
        />
      )
    case 'adjust':
      return (
        album.coverUrl && (
          <CoverEditor
            title={album.title}
            imageUrl={album.coverUrl}
            initialAdjustment={album.coverAdjustment}
            onSave={(adjustment) =>
              saveAlbum((previous) => ({ ...previous, adjustment }))
            }
            onClose={onClose}
          />
        )
      )
    case 'add':
      return (
        <PortableLibraryDialog title="曲を追加" busy={busy} onClose={onClose}>
          <PortableAudioImport
            album={{
              key,
              title: album.title,
              nextNumber:
                Math.max(
                  0,
                  ...[...album.tracks, ...deleted].map(
                    (item) => item.trackNumber ?? 0,
                  ),
                ) + 1,
            }}
            disabled={busy}
            run={run}
            onComplete={onComplete}
          />
        </PortableLibraryDialog>
      )
    case 'track':
      return (
        track && (
          <TrackEditor
            track={trackDetails(track)}
            tagSuggestions={[...tags]}
            showOtherTagSuggestions={showOtherTagSuggestions}
            showSelectedOtherTags={showOtherTagSuggestions}
            onSave={(details) =>
              run(() =>
                editTracks([keyFor(track.id)], (stored) => ({
                  ...stored,
                  edits: details,
                })),
              )
            }
            onClose={onClose}
          />
        )
      )
    case 'delete':
      return (
        track && (
          <TrackDeletion
            track={track}
            playing={client.local.playback.track?.key === keyFor(track.id)}
            onDelete={() =>
              run(() =>
                editTracks([keyFor(track.id)], (stored) => ({
                  ...stored,
                  deletedAt: new Date().toISOString(),
                })),
              )
            }
            onClose={onClose}
          />
        )
      )
    case 'deleted': {
      const purge = (ids: number[]) =>
        run(async () => {
          await editAlbum(key, (previous) => ({
            title: album.title,
            ...previous,
          }))
          await client.purgeDeletedDeviceTracks(key, ids)
        })
      return (
        <DeletedTracks
          album={{
            title: album.title,
            deletedTracks: deleted.map(trackDetails),
          }}
          onRestore={(id) =>
            run(() =>
              editTracks([keyFor(id)], (stored) => ({
                ...stored,
                deletedAt: null,
              })),
            )
          }
          onPurge={(id) => purge([id])}
          onPurgeAll={purge}
          onClose={onClose}
        />
      )
    }
    case 'reorder':
      return (
        <ReorderDialog
          tracks={album.tracks}
          busy={busy}
          onClose={onClose}
          onSave={(ids) =>
            run(async () => {
              const order = new Map(
                ids.map((id, index) => [keyFor(id), index + 1]),
              )
              await editTracks([...order.keys()], (stored) => ({
                ...stored,
                edits: { ...stored.edits, trackNumber: order.get(stored.key)! },
              }))
            })
          }
        />
      )
  }
}

function ArtworkDialog({
  busy,
  onClose,
  onSave,
  onRemove,
}: {
  busy: boolean
  onClose: () => void
  onSave: (image: Blob) => Promise<void>
  onRemove?: () => Promise<void>
}) {
  const [processing, setProcessing] = useState(false)
  const [error, setError] = useState('')
  const pending = busy || processing
  async function perform(save: () => Promise<void>) {
    setProcessing(true)
    setError('')
    try {
      await save()
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setProcessing(false)
    }
  }
  return (
    <PortableLibraryDialog
      title="ジャケット画像を登録"
      busy={pending}
      onClose={onClose}
    >
      <fieldset disabled={pending}>
        <label>
          画像ファイルを選択
          <input
            type="file"
            accept="image/*"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              if (file)
                void perform(async () =>
                  onSave(await preparePortableCover(file)),
                )
              event.currentTarget.value = ''
            }}
          />
        </label>
        {onRemove && (
          <button
            type="button"
            className="remote-danger"
            onClick={() => {
              if (confirm('この端末のジャケット画像を削除しますか？'))
                void perform(onRemove)
            }}
          >
            画像を削除
          </button>
        )}
      </fieldset>
      {error && (
        <p role="alert" className="remote-error">
          {error}
        </p>
      )}
    </PortableLibraryDialog>
  )
}

function ReorderDialog({
  tracks,
  busy,
  onSave,
  onClose,
}: {
  tracks: LibraryTrack[]
  busy: boolean
  onSave: (ids: number[]) => Promise<void>
  onClose: () => void
}) {
  const reorder = useTrackReorder({
    entries: tracks.map((track) => ({
      id: String(track.id),
      trackId: track.id,
    })),
    disabled: busy,
    onSave: (entries) => onSave(entries.map((entry) => entry.trackId)),
  })
  return (
    <PortableLibraryDialog title="曲を並べ替え" busy={busy} onClose={onClose}>
      <p className="editor-description">
        曲の左にある取っ手をドラッグして移動します。
      </p>
      <p role="status" className="remote-sr-only">
        {reorder.message}
      </p>
      {reorder.error && (
        <p role="alert" className="remote-error">
          {reorder.error}
        </p>
      )}
      <ol className="portable-track-order" ref={reorder.containerRef}>
        {tracks.map((track) => (
          <li key={track.id} {...reorder.rowProps(String(track.id))}>
            <ReorderGrip
              label={`${track.title}を移動`}
              {...reorder.handleProps(String(track.id))}
            />
            <span>{track.title}</span>
          </li>
        ))}
      </ol>
    </PortableLibraryDialog>
  )
}
