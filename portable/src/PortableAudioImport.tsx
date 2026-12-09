import { useEffect, useRef, useState, type FormEvent } from 'react'
import { editAlbum } from './storage/album-edits'
import { importFile } from './storage/library'
import { preparePortableCover } from './PortableLibraryDialog'
import { errorMessage } from '../../src/utils/errors'
import { coverNames } from '../../shared/import'

interface AlbumTarget {
  key: string
  title: string
  nextNumber: number
}

interface ImportGroup {
  key: string
  title: string
  files: File[]
  nextNumber: number
  cover?: File
}

const audioExtensions = /\.(mp3|m4a|wav)$/i
const titleOrder = new Intl.Collator('ja', { numeric: true })

export function PortableAudioImport({
  album,
  disabled,
  run,
  onComplete,
}: {
  album?: AlbumTarget
  disabled: boolean
  run: (save: () => Promise<void>) => Promise<void>
  onComplete: (message: string) => void
}) {
  const [groups, setGroups] = useState<ImportGroup[]>([])
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const operation = useRef<AbortController | null>(null)
  const canPickFolder = 'webkitdirectory' in HTMLInputElement.prototype
  useEffect(() => () => operation.current?.abort(), [])

  function choose(files: FileList | null, folder: boolean) {
    if (operation.current || !files?.length) return
    setError('')
    setProgress('')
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
    setGroups(
      [...next].map(([path, group]) => ({ ...group, cover: covers.get(path) })),
    )
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || !groups.length || operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setError('')
    const total = groups.reduce((sum, group) => sum + group.files.length, 0)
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
              await importFile(
                file,
                {
                  key: group.key,
                  title,
                  trackNumber: Math.min(9999, nextNumber),
                },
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
          if (hasSaved && !album) {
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
      <fieldset disabled={disabled}>
        {!album && canPickFolder && (
          <label>
            フォルダを選択
            <input
              type="file"
              multiple
              ref={(input) => {
                input?.setAttribute('webkitdirectory', '')
              }}
              onChange={(event) => {
                choose(event.currentTarget.files, true)
                event.currentTarget.value = ''
              }}
            />
          </label>
        )}
        <label>
          {album ? '追加する音源ファイル' : '複数の音源ファイルを選択'}
          <input
            type="file"
            accept=".mp3,.m4a,.wav"
            multiple
            onChange={(event) => {
              choose(event.currentTarget.files, false)
              event.currentTarget.value = ''
            }}
          />
        </label>
        {groups.map((group, index) => (
          <div className="portable-import-group" key={group.key}>
            {!album && (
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
            )}
            <small>{group.files.length}曲を選択中</small>
          </div>
        ))}
        {!!groups.length && (
          <button
            className="remote-primary"
            disabled={groups.some((group) => !group.title.trim())}
          >
            {album ? '曲を追加する' : 'アルバムとして取り込む'}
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
