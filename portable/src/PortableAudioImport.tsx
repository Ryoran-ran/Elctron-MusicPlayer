import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FileAudio, FolderOpen } from 'lucide-react'
import { editAlbum } from './storage/album-edits'
import { importFile } from './storage/library'
import { preparePortableCover } from './PortableLibraryDialog'
import { errorMessage } from '../../src/utils/errors'
import { audioExtensions, coverNames } from '../../shared/import'
import type { ZipAudioFile } from './audio-zip'

interface AlbumTarget {
  key: string
  title: string
  nextNumber: number
}

interface ImportGroup {
  key: string
  title: string
  files: (File | ZipAudioFile)[]
  nextNumber: number
  cover?: File
}

const zipExtension = /\.zip$/i
const titleOrder = new Intl.Collator('ja', { numeric: true })

export function PortableAudioImport({
  album,
  inboxTitle = '端末から取り込み',
  disabled,
  run,
  onComplete,
}: {
  album?: AlbumTarget
  inboxTitle?: string
  disabled: boolean
  run: (save: () => Promise<void>) => Promise<void>
  onComplete: (message: string) => void
}) {
  const [groups, setGroups] = useState<ImportGroup[]>([])
  const [source, setSource] = useState<'files' | 'folder' | 'zip'>('files')
  const [readingZip, setReadingZip] = useState(false)
  const [destination, setDestination] = useState<'inbox' | 'album'>('inbox')
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const filesInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const operation = useRef<AbortController | null>(null)
  const canPickFolder = 'webkitdirectory' in HTMLInputElement.prototype
  const createAlbum = !album && (source !== 'files' || destination === 'album')
  const total = groups.reduce((sum, group) => sum + group.files.length, 0)
  useEffect(() => () => operation.current?.abort(), [])

  async function choose(files: File[], folder: boolean) {
    if (operation.current || !files.length) return
    setError('')
    setProgress('')
    setDestination('inbox')
    if (
      !folder &&
      !album &&
      files.some((file) => zipExtension.test(file.name))
    ) {
      setGroups([])
      setSource('zip')
      if (files.length !== 1) {
        setError('ZIPは1つずつ選んでください。')
        return
      }
      const [file] = files
      const controller = new AbortController()
      operation.current = controller
      setReadingZip(true)
      try {
        const { readAudioZip } = await import('./audio-zip')
        const audio = await readAudioZip(file, controller.signal)
        controller.signal.throwIfAborted()
        setGroups([
          {
            key: `device:${crypto.randomUUID()}`,
            title:
              file.name.replace(zipExtension, '').trim().slice(0, 200) ||
              '取り込んだアルバム',
            files: audio,
            nextNumber: 1,
          },
        ])
      } catch (failure) {
        if (!controller.signal.aborted) setError(errorMessage(failure))
      } finally {
        operation.current = null
        setReadingZip(false)
      }
      return
    }

    const next = new Map<string, ImportGroup>()
    const covers = new Map<string, File>()
    for (const file of files) {
      const folderPath = folder
        ? file.webkitRelativePath.split('/').slice(0, -1)
        : []
      const path = folderPath.join('/')
      if (folder && coverNames.test(file.name)) {
        const previous = covers.get(path)
        if (!previous || titleOrder.compare(file.name, previous.name) < 0)
          covers.set(path, file)
      }
      if (!audioExtensions.test(file.name)) continue
      let group = next.get(path)
      if (!group) {
        group = {
          key: album?.key ?? `device:${crypto.randomUUID()}`,
          title:
            album?.title ??
            (folderPath.at(-1) || file.name.replace(/\.[^.]+$/, '')).slice(
              0,
              200,
            ),
          files: [],
          nextNumber: album?.nextNumber ?? 1,
        }
        next.set(path, group)
      }
      group.files.push(file)
    }
    if (!next.size) setError('MP3・M4A・WAVの音源が見つかりませんでした。')
    setSource(folder ? 'folder' : 'files')
    setGroups(
      [...next].map(([path, group]) => ({ ...group, cover: covers.get(path) })),
    )
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      disabled ||
      !groups.length ||
      operation.current ||
      (createAlbum && groups.some((group) => !group.title.trim()))
    )
      return
    const controller = new AbortController()
    operation.current = controller
    setError('')
    let processed = 0
    let stored = 0
    const failures: string[] = []
    const artworkFailures: string[] = []
    try {
      await run(async () => {
        for (const group of groups) {
          const title = group.title.trim()
          let nextNumber = group.nextNumber
          let hasSaved = false
          for (const file of group.files.toSorted((a, b) =>
            titleOrder.compare(a.name, b.name),
          )) {
            if (controller.signal.aborted) return
            setProgress(`${processed}/${total}曲 · ${file.name}`)
            try {
              const audio =
                file instanceof File
                  ? file
                  : await file.extract(controller.signal)
              await importFile(
                audio,
                album || createAlbum
                  ? {
                      key: group.key,
                      title,
                      trackNumber: Math.min(9999, nextNumber),
                    }
                  : undefined,
                controller.signal,
              )
              nextNumber++
              stored++
              hasSaved = true
            } catch (failure) {
              if (controller.signal.aborted) return
              failures.push(`${file.name} · ${errorMessage(failure)}`)
            }
            processed++
          }
          if (hasSaved && createAlbum) {
            let cover: Blob | undefined
            if (group.cover && !controller.signal.aborted) {
              try {
                cover = await preparePortableCover(group.cover)
              } catch (failure) {
                artworkFailures.push(
                  `${group.cover.name} · ${errorMessage(failure)}`,
                )
              }
            }
            await editAlbum(group.key, (previous) => ({
              ...previous,
              title,
              cover: previous.cover ?? cover,
            }))
          }
        }
      })
      if (controller.signal.aborted)
        setError(
          `取り込みを中止しました。保存が完了した曲はアルバムに残ります（${stored}/${total}曲）。`,
        )
      else if (failures.length)
        setError(
          `${stored}/${total}曲を取り込みました。\n${failures.slice(0, 3).join('\n')}${failures.length > 3 ? `\nほか${failures.length - 3}曲` : ''}`,
        )
      else if (artworkFailures.length) {
        setGroups([])
        setError(
          `${stored}曲を取り込みました。登録できなかった画像があります。\n${artworkFailures.slice(0, 3).join('\n')}`,
        )
      } else {
        setGroups([])
        onComplete(`${stored}曲を端末に取り込みました。`)
      }
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      operation.current = null
      setProgress('')
    }
  }

  return (
    <form
      className="portable-batch-import"
      onSubmit={(event) => void submit(event)}
    >
      <fieldset disabled={disabled || readingZip}>
        <div className="portable-import-pickers">
          <button
            type="button"
            className="remote-primary portable-import-files"
            onClick={() => filesInput.current?.click()}
          >
            <FileAudio size={18} aria-hidden="true" />
            {album ? '音源を選ぶ' : '音源・ZIPを選ぶ'}
          </button>
          <input
            ref={filesInput}
            type="file"
            accept={
              album ? '.mp3,.m4a,.wav' : '.mp3,.m4a,.wav,.zip,application/zip'
            }
            multiple
            hidden
            onChange={(event) => {
              void choose(Array.from(event.currentTarget.files ?? []), false)
              event.currentTarget.value = ''
            }}
          />
          {!album && canPickFolder && (
            <>
              <button
                type="button"
                className="portable-import-folder"
                onClick={() => folderInput.current?.click()}
              >
                <FolderOpen size={18} aria-hidden="true" />
                フォルダごと取り込む
              </button>
              <input
                type="file"
                multiple
                hidden
                ref={(input) => {
                  folderInput.current = input
                  input?.setAttribute('webkitdirectory', '')
                }}
                onChange={(event) => {
                  void choose(Array.from(event.currentTarget.files ?? []), true)
                  event.currentTarget.value = ''
                }}
              />
            </>
          )}
        </div>
        {readingZip && (
          <p className="portable-import-selection" role="status">
            ZIPを確認しています…
          </p>
        )}
        {total > 0 && (
          <p className="portable-import-selection" role="status">
            {total === 1 && source !== 'zip'
              ? groups[0].files[0].name
              : `${total}曲を選択中`}
          </p>
        )}
        {!album && source === 'files' && total > 0 && (
          <label className="portable-import-destination">
            保存先
            <select
              value={destination}
              onChange={(event) => {
                setDestination(
                  event.target.value === 'album' ? 'album' : 'inbox',
                )
              }}
            >
              <option value="inbox">{inboxTitle}</option>
              <option value="album">新しいアルバム</option>
            </select>
          </label>
        )}
        {createAlbum &&
          groups.map((group, index) => (
            <div className="portable-import-group" key={group.key}>
              <label>
                アルバム名
                <input
                  type="text"
                  value={group.title}
                  required
                  maxLength={200}
                  onChange={(event) => {
                    const title = event.currentTarget.value
                    setGroups((current) =>
                      current.map((item, position) =>
                        position === index ? { ...item, title } : item,
                      ),
                    )
                  }}
                />
              </label>
              {groups.length > 1 && <small>{group.files.length}曲</small>}
            </div>
          ))}
        {!!groups.length && (
          <button
            className="remote-primary"
            disabled={
              createAlbum && groups.some((group) => !group.title.trim())
            }
          >
            {album ? '曲を追加する' : '取り込む'}
          </button>
        )}
      </fieldset>
      {progress && (
        <div className="portable-import-progress">
          <span role="status">{progress}</span>
          <button type="button" onClick={() => operation.current?.abort()}>
            取り込みを中止
          </button>
        </div>
      )}
      {error && (
        <p className="remote-error" role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
