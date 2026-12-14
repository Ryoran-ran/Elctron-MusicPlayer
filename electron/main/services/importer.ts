import { createHash, randomUUID } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import {
  lstat,
  readdir,
  realpath,
  mkdir,
  mkdtemp,
  open,
  link,
  unlink,
  rm,
  rmdir,
  stat,
} from 'node:fs/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import type {
  ImportedFile,
  ImportSource,
  LibraryRepository,
  ImportTarget,
} from '../repositories/library'
import { audioExtensions } from './scanner'
import { coverNames } from '../../../shared/import'
import { relativePath, safePath } from './paths'
import type { ImportTask } from './import-task'

export function sourceKey(folder: string): string {
  return createHash('sha256').update(folder).digest('hex')
}

export class NoAudioFilesError extends Error {
  constructor() {
    super(
      '取り込める音源がありません。MP3・WAV・M4Aの入ったフォルダを選択してください。',
    )
  }
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== '..' &&
      !path.isAbsolute(relative))
  )
}

export async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function hashFile(
  file: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    if (!(await handle.stat()).isFile())
      throw new Error('通常ファイルではありません。')
    const hash = createHash('sha256')
    for await (const chunk of handle.createReadStream({
      autoClose: false,
      signal,
    })) {
      signal?.throwIfAborted()
      hash.update(chunk)
    }
    signal?.throwIfAborted()
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

// Copy through an opened non-symlink handle; the source is never opened for writing.
export async function copyAndHash(
  source: string,
  target: string,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
): Promise<string> {
  signal?.throwIfAborted()
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = await handle.stat()
    if (!before.isFile()) throw new Error('通常ファイルではありません。')
    const hash = createHash('sha256')
    const digest = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk)
        onBytes?.(chunk.length)
        callback(null, chunk)
      },
    })
    await pipeline(
      handle.createReadStream({ autoClose: false }),
      digest,
      createWriteStream(target, { flags: 'wx', mode: 0o600 }),
      { signal },
    )
    signal?.throwIfAborted()
    const after = await handle.stat()
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw new Error(
        '取り込み中に元ファイルが変更されました。もう一度取り込んでください。',
      )
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

export interface AudioImportGroup {
  folder: string
  audio: Set<string>
  cover: string | null
  fromDirectory: boolean
}
interface StagedFile {
  stage: string
  destination: string
}
export interface PreparedImport {
  sources: ImportSource[]
  files: ImportedFile[]
  titles: Map<string, string>
  trackTitles: Map<string, string>
  imported: number
  skipped: number
  warnings: string[]
  publish(): Promise<void>
  rollback(): Promise<void>
  cleanup(): Promise<void>
}

export async function discoverAudioImport(
  root: string,
  selectedPaths: string[],
  task?: ImportTask,
): Promise<{ groups: Map<string, AudioImportGroup>; warnings: string[] }> {
  task?.check()
  root = await realpath(root)
  if (!selectedPaths.length)
    throw new Error('音源またはCDフォルダを選択してください。')
  const groups = new Map<string, AudioImportGroup>()
  const warnings: string[] = []
  const addFile = async (
    folder: string,
    file: string,
    fromDirectory: boolean,
  ) => {
    let group = groups.get(folder)
    if (!group) {
      const entries = await readdir(folder, { withFileTypes: true })
      const cover = entries
        .filter((e) => e.isFile() && coverNames.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name))[0]
      group = {
        folder,
        audio: new Set(),
        cover: cover?.name ?? null,
        fromDirectory,
      }
      groups.set(folder, group)
    }
    group.fromDirectory ||= fromDirectory
    task?.check()
    if (!group.audio.has(file)) {
      const bytes = (await stat(await safePath(folder, file))).size
      group.audio.add(file)
      task?.update({
        totalFiles: task.progress.totalFiles + 1,
        totalBytes: task.progress.totalBytes + bytes,
        currentFile: file,
      })
    }
  }
  const visit = async (folder: string, boundary: string): Promise<void> => {
    task?.check()
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      task?.check()
      if (entry.isSymbolicLink()) {
        warnings.push(`${entry.name}: シンボリックリンクは取り込みません。`)
        continue
      }
      if (
        entry.isDirectory() &&
        !['.dance-covers', '.dance-imports'].includes(entry.name)
      ) {
        await visit(
          await safePath(
            boundary,
            relativePath(boundary, path.join(folder, entry.name)),
          ),
          boundary,
        )
      } else if (
        entry.isFile() &&
        audioExtensions.has(path.extname(entry.name).toLowerCase())
      ) {
        await addFile(folder, entry.name, true)
      }
    }
  }
  for (const selected of selectedPaths) {
    task?.check()
    if ((await lstat(selected)).isSymbolicLink())
      throw new Error('シンボリックリンクは取り込めません。')
    const actual = await realpath(selected)
    if (contains(root, actual) || contains(actual, root))
      throw new Error(
        'アプリの保存先自身は取り込めません。元の音源を選択してください。',
      )
    const info = await lstat(actual)
    if (info.isDirectory()) await visit(actual, actual)
    else if (
      info.isFile() &&
      audioExtensions.has(path.extname(actual).toLowerCase())
    )
      await addFile(path.dirname(actual), path.basename(actual), false)
    else
      throw new Error(
        'MP3・WAV・M4A、または音源の入ったフォルダを選択してください。',
      )
  }
  task?.check()
  if (!groups.size) throw new NoAudioFilesError()

  return { groups, warnings }
}

export async function prepareAudioImport(
  root: string,
  selectedPaths: string[],
  repository: LibraryRepository,
  target?: ImportTarget,
  task?: ImportTask,
  albumNames?: Map<string, string>,
  sourceIdentity?: string,
): Promise<PreparedImport> {
  task?.check()
  root = await realpath(root)
  const { groups, warnings } = await discoverAudioImport(
    root,
    selectedPaths,
    task,
  )
  if (
    albumNames &&
    (albumNames.size !== groups.size ||
      [...groups.keys()].some((folder) => !albumNames.has(folder)))
  )
    throw new Error(
      '取り込み元の内容が変わりました。もう一度選択してください。',
    )

  task?.update({ phase: 'copying', currentFile: null }, true)
  task?.check()
  await mkdir(path.join(root, '.dance-imports'), { recursive: true })
  const temporaryRoot = await safePath(root, '.dance-imports')
  const work = await mkdtemp(path.join(temporaryRoot, 'batch-'))
  const sources: ImportSource[] = []
  const files: ImportedFile[] = []
  const staged: StagedFile[] = []
  const published: StagedFile[] = []
  const madeDirectories: string[] = []
  const titles = new Map<string, string>()
  const trackTitles = new Map<string, string>()
  const planned = new Set<string>()
  const plannedHashes = new Map<string, string>()
  let skipped = 0
  let imported = 0

  const sameContent = async (
    relative: string,
    hash: string,
  ): Promise<boolean> => {
    if (!(await exists(path.join(root, relative)))) return false
    return (
      (await hashFile(await safePath(root, relative), task?.signal)) === hash
    )
  }
  const targetDirectory = async (relative: string): Promise<string> => {
    let current = root
    for (const part of relative.split('/')) {
      if (part === '.') continue
      current = path.join(current, part)
      if (!(await exists(current))) {
        await mkdir(current)
        madeDirectories.push(current)
      }
      await safePath(root, relativePath(root, current))
      if (!(await stat(current)).isDirectory())
        throw new Error('保存先がフォルダではありません。')
    }
    return current
  }
  const rollback = async () => {
    for (const file of [...published].reverse()) {
      const saved = await lstat(file.stage)
      if (!(await exists(file.destination))) continue
      const current = await lstat(file.destination)
      if (saved.ino !== current.ino || saved.dev !== current.dev)
        throw new Error(
          '保存先が変更されたため、取り込みの取り消しを完了できませんでした。再読み込みしてください。',
        )
      await unlink(file.destination)
    }
    // Only empty directories created by this operation may be removed.
    for (const directory of [...madeDirectories].reverse()) {
      try {
        await rmdir(directory)
      } catch (error) {
        if (
          !['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(
            (error as NodeJS.ErrnoException).code ?? '',
          )
        )
          throw error
      }
    }
  }
  try {
    for (const group of groups.values()) {
      task?.check()
      const key = sourceKey(
        sourceIdentity ??
          (target
            ? `${group.folder}\0album:${target.id}`
            : albumNames &&
                albumNames.get(group.folder) !== path.basename(group.folder)
              ? `${group.folder}\0name:${albumNames.get(group.folder)}`
              : group.folder),
      )
      const title =
        target?.title ??
        albumNames?.get(group.folder) ??
        path.basename(group.folder)
      const safeName =
        Array.from(title)
          .slice(0, 50)
          .join('')
          .replace(/[\\/:\0]/g, '_') || 'Imported CD'
      const previousFolder = repository.importFolder(key)
      const folderPath =
        target?.folderPath ??
        previousFolder ??
        `albums/${safeName} [${key.slice(0, 12)}]`
      // DB paths from a previous version are checked before creating anything.
      relativePath(root, path.resolve(root, folderPath))
      if (
        folderPath.split('/').includes('..') ||
        path.isAbsolute(folderPath) ||
        folderPath.includes('\\')
      )
        throw new Error('保存先の相対パスが不正です。')
      sources.push({ key, folderPath })
      titles.set(folderPath, title)
      for (const name of Array.from(group.audio).sort((a, b) =>
        a.localeCompare(b, 'ja', { numeric: true }),
      )) {
        task?.check()
        task?.update({ currentFile: name })
        const source = await safePath(group.folder, name)
        const stage = path.join(work, randomUUID())
        const hash = await copyAndHash(source, stage, task?.signal, (bytes) => {
          task?.update({ copiedBytes: task.progress.copiedBytes + bytes })
        })
        task?.check()
        const inBatch = target ? plannedHashes.get(hash) : undefined
        if (inBatch) {
          skipped++
          task?.update({ skipped, processedFiles: imported + skipped })
          files.push({
            sourceKey: key,
            sourceName: name,
            hash,
            filePath: inBatch,
          })
          await unlink(stage)
          continue
        }
        const previous =
          (target ? repository.importedFileInAlbum(target.id, hash) : null) ??
          repository.importedFile(key, name, hash)
        let relative = previous ?? path.posix.join(folderPath, name)
        if (await sameContent(relative, hash)) {
          skipped++
          task?.update({ skipped, processedFiles: imported + skipped })
          files.push({
            sourceKey: key,
            sourceName: name,
            hash,
            filePath: relative,
          })
          await unlink(stage)
          continue
        }
        if (
          (await exists(path.join(root, relative))) ||
          planned.has(relative)
        ) {
          const extension = path.extname(name)
          const stem = Array.from(path.basename(name, extension))
            .slice(0, 50)
            .join('')
          let suffix = 0
          do {
            relative = path.posix.join(
              folderPath,
              `${stem} [${hash.slice(0, 12)}${suffix ? `-${suffix}` : ''}]${extension}`,
            )
            suffix++
          } while (
            (await exists(path.join(root, relative))) ||
            planned.has(relative)
          )
        }
        planned.add(relative)
        if (target) plannedHashes.set(hash, relative)
        staged.push({ stage, destination: path.join(root, relative) })
        trackTitles.set(relative, path.basename(name, path.extname(name)))
        files.push({
          sourceKey: key,
          sourceName: name,
          hash,
          filePath: relative,
        })
        imported++
        task?.update({ imported, processedFiles: imported + skipped })
      }
      if (group.cover && !target && !(sourceIdentity && previousFolder)) {
        const relative = path.posix.join(folderPath, group.cover)
        if (
          !(await exists(path.join(root, relative))) &&
          !planned.has(relative)
        ) {
          const stage = path.join(work, randomUUID())
          task?.update({ currentFile: group.cover })
          await copyAndHash(
            await safePath(group.folder, group.cover),
            stage,
            task?.signal,
          )
          planned.add(relative)
          staged.push({ stage, destination: path.join(root, relative) })
        }
      }
    }
    task?.check()
    task?.update({ currentFile: null }, true)
    return {
      sources,
      files,
      titles,
      trackTitles,
      imported,
      skipped,
      warnings,
      async publish() {
        for (const file of staged) {
          task?.check()
          const directory = await targetDirectory(
            relativePath(root, path.dirname(file.destination)),
          )
          const destination = path.join(
            directory,
            path.basename(file.destination),
          )
          await link(file.stage, destination) // Atomic publication that never overwrites.
          published.push({ ...file, destination })
          task?.check()
        }
      },
      rollback,
      cleanup: () => rm(work, { recursive: true, force: true }),
    }
  } catch (error) {
    await rm(work, { recursive: true, force: true })
    throw error
  }
}
