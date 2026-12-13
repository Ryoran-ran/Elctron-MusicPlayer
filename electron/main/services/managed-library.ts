import Database from 'better-sqlite3'
import { lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { MAX_READABLE_DATABASE_VERSION, openDatabase } from '../database'
import { LibraryRepository, type ImportedFile } from '../repositories/library'
import { copyAndHash, exists, sourceKey, NoAudioFilesError } from './importer'
import { LibraryService } from './library'
import { safePath, validateDatabaseFiles } from './paths'
import { scanLibrary } from './scanner'

// Build a complete, independently playable copy before publishing a managed root.
// Existing audio, images and the source DB are never moved or overwritten.
export async function prepareManagedLibrary(
  target: string,
  previousRoot: string | null,
): Promise<boolean> {
  await mkdir(path.dirname(target), { recursive: true })
  target = path.join(
    await realpath(path.dirname(target)),
    path.basename(target),
  )
  if (await exists(target)) {
    if ((await lstat(target)).isSymbolicLink())
      throw new Error('アプリ保存先にシンボリックリンクは使用できません。')
    return false
  }
  const staging = await mkdtemp(
    path.join(path.dirname(target), '.library-migration-'),
  )
  let database: Database.Database | null = null
  try {
    if (previousRoot && path.resolve(previousRoot) !== path.resolve(target)) {
      const source = await realpath(previousRoot)
      const relativeTarget = path.relative(source, target)
      if (
        relativeTarget === '' ||
        (!relativeTarget.startsWith('..' + path.sep) &&
          relativeTarget !== '..' &&
          !path.isAbsolute(relativeTarget))
      ) {
        throw new Error(
          '以前のライブラリ内にアプリ保存先があります。音源フォルダを選び直してください。',
        )
      }
      if (!(await exists(path.join(source, 'library.sqlite')))) {
        // Older settings can point to an ordinary audio folder without a DB.
        // Copy its audio using the regular importer; never create a DB there.
        const temporaryLibrary = new LibraryService()
        try {
          await temporaryLibrary.open(staging)
          try {
            await temporaryLibrary.importAudio([source])
          } catch (error) {
            if (!(error instanceof NoAudioFilesError)) throw error
          }
        } finally {
          temporaryLibrary.close()
        }
      } else {
        await validateDatabaseFiles(source)
        const original = new Database(
          await safePath(source, 'library.sqlite'),
          {
            readonly: true,
            fileMustExist: true,
          },
        )
        try {
          const version = original.pragma('user_version', {
            simple: true,
          }) as number
          if (version < 1 || version > MAX_READABLE_DATABASE_VERSION)
            throw new Error('以前のライブラリDBの形式に対応していません。')
          await original.backup(path.join(staging, 'library.sqlite'))
        } finally {
          original.close()
        }

        database = openDatabase(path.join(staging, 'library.sqlite'))
        const repository = new LibraryRepository(database)
        const existing = repository.list()
        const scan = await scanLibrary(
          source,
          new Set(repository.allFilePaths()),
        )
        const mediaPaths = new Set([
          ...existing.flatMap((a) => [
            ...a.tracks.map((t) => t.filePath),
            ...a.deletedTracks.map((t) => t.filePath),
            ...(a.coverPath ? [a.coverPath] : []),
          ]),
          ...scan.albums.flatMap((a) => [
            ...a.tracks.map((t) => t.filePath),
            ...(a.coverPath ? [a.coverPath] : []),
          ]),
        ])
        const hashes = new Map<string, string>()
        for (const relative of mediaPaths) {
          let originalPath: string
          try {
            originalPath = await safePath(source, relative)
          } catch (error) {
            // Missing originals remain missing records; unsafe paths abort migration.
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
            throw error
          }
          const destination = path.join(staging, relative)
          await mkdir(path.dirname(destination), { recursive: true })
          hashes.set(relative, await copyAndHash(originalPath, destination))
        }
        const copied = await scanLibrary(
          staging,
          new Set(repository.allFilePaths()),
        )
        const folders = new Set([
          ...existing.map((a) => a.folderPath),
          ...copied.albums.map((a) => a.folderPath),
        ])
        const sources = Array.from(folders, (folderPath) => ({
          key: sourceKey(path.resolve(source, folderPath)),
          folderPath,
        }))
        const importedFiles: ImportedFile[] = copied.albums.flatMap((a) =>
          a.tracks.map((t) => ({
            sourceKey: sourceKey(path.resolve(source, a.folderPath)),
            sourceName: path.basename(t.filePath),
            hash: hashes.get(t.filePath)!,
            filePath: t.filePath,
          })),
        )
        repository.commitImport(copied.albums, sources, importedFiles)
        database.close()
        database = null
      }
    } else {
      const empty = openDatabase(path.join(staging, 'library.sqlite'))
      empty.close()
    }
    if (await exists(target))
      throw new Error('保存先が変更されました。アプリを再起動してください。')
    await rename(staging, target)
    return Boolean(previousRoot)
  } catch (error) {
    database?.close()
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}
