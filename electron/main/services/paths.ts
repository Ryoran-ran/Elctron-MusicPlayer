import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

export function relativePath(root: string, absolute: string): string {
  const relative = path.relative(root, absolute)
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error('ライブラリの外にはアクセスできません。')
  }
  return relative.split(path.sep).join('/')
}

// Every component is checked; links inside the library are deliberately unsupported.
export async function safePath(
  root: string,
  relative: string,
): Promise<string> {
  if (
    relative.includes('\0') ||
    relative.includes('\\') ||
    path.isAbsolute(relative)
  ) {
    throw new Error('無効なファイルパスです。')
  }
  const parts = relative.split('/')
  if (parts.some((part) => part === '..' || part === ''))
    throw new Error('無効な相対パスです。')
  let current = root
  for (const part of parts) {
    if (part === '.') continue
    current = path.join(current, part)
    if ((await lstat(current)).isSymbolicLink())
      throw new Error('シンボリックリンクは利用できません。')
  }
  const actual = await realpath(current)
  relativePath(root, actual)
  return actual
}

export async function validateDatabaseFiles(root: string): Promise<void> {
  for (const file of [
    'library.sqlite',
    'library.sqlite-wal',
    'library.sqlite-shm',
    'library.sqlite-journal',
  ]) {
    try {
      const stat = await lstat(path.join(root, file))
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) {
        throw new Error(`${file} が安全な通常ファイルではありません。`)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}
