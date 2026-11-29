import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { Readable } from 'node:stream'
import path from 'node:path'
import type { LibraryService } from './library'

const contentTypes: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

export function parseRange(
  header: string,
  size: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2]) || size === 0) return null
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]))
  const end = match[1]
    ? match[2]
      ? Math.min(size - 1, Number(match[2]))
      : size - 1
    : size - 1
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start > end ||
    start >= size ||
    start < 0
  )
    return null
  return { start, end }
}

export async function mediaResponse(
  request: Request,
  library: LibraryService,
): Promise<Response> {
  if (!['GET', 'HEAD'].includes(request.method))
    return new Response(null, { status: 405 })
  let file: Awaited<ReturnType<typeof open>> | undefined
  try {
    const url = new URL(request.url)
    const match = /^\/(track|cover)\/([1-9]\d*)$/.exec(url.pathname)
    const versions = url.searchParams.getAll('v')
    if (
      !match ||
      url.hash ||
      (url.search &&
        (match[1] !== 'cover' ||
          versions.length !== 1 ||
          !versions[0] ||
          versions[0].length > 1024 ||
          [...url.searchParams.keys()].some((key) => key !== 'v'))) ||
      !Number.isSafeInteger(Number(match[2]))
    )
      return new Response(null, { status: 404 })
    const kind = match[1] as 'track' | 'cover'
    const absolute = await library.mediaPath(
      url.hostname,
      kind,
      Number(match[2]),
      versions[0],
    )
    const extension = path.extname(absolute).toLowerCase()
    const allowed =
      kind === 'track'
        ? ['.mp3', '.wav', '.m4a']
        : ['.jpg', '.jpeg', '.png', '.webp']
    if (!allowed.includes(extension)) return new Response(null, { status: 403 })
    file = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW)
    const info = await file.stat()
    if (!info.isFile()) throw new Error('Not a file')
    const headers = new Headers({
      'Content-Type': contentTypes[extension],
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    const rangeHeader = request.headers.get('Range')
    const range = rangeHeader ? parseRange(rangeHeader, info.size) : null
    if (rangeHeader && !range) {
      await file.close()
      file = undefined
      headers.set('Content-Range', `bytes */${info.size}`)
      return new Response(null, { status: 416, headers })
    }
    headers.set(
      'Content-Length',
      String(range ? range.end - range.start + 1 : info.size),
    )
    if (range)
      headers.set(
        'Content-Range',
        `bytes ${range.start}-${range.end}/${info.size}`,
      )
    if (request.method === 'HEAD' || info.size === 0) {
      await file.close()
      file = undefined
      return new Response(null, { status: range ? 206 : 200, headers })
    }
    const stream = file.createReadStream({ ...(range ?? {}), autoClose: true })
    file = undefined // The stream now owns the handle, including cancellation/close.
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      status: range ? 206 : 200,
      headers,
    })
  } catch {
    await file?.close()
    return new Response('ファイルが見つからないか、アクセスできません。', {
      status: 404,
    })
  }
}
