import type { Album, Track } from './types'

export const MAX_TAGS = 20
export const MAX_TAG_LENGTH = 30

export function normalizeTag(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
}

export function tagKey(value: string): string {
  return normalizeTag(value).toLowerCase()
}

export function splitTags(value: string): string[] {
  return value
    .split(/[,，、\n]/u)
    .map(normalizeTag)
    .filter(Boolean)
}

export function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  return tags.filter((tag) => {
    const key = tagKey(tag)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function trackTagHeading(tags: readonly string[], tagPriority: boolean) {
  return tagPriority ? uniqueTags(tags).join(' ・ ') : ''
}

export function trackMatchesTags(
  album: Album,
  track: Track,
  filters: readonly string[],
): boolean {
  const keys = new Set([...album.tags, ...track.tags].map(tagKey))
  return filters.every((tag) => keys.has(tagKey(tag)))
}

export function albumMatchesTags(
  album: Album,
  filters: readonly string[],
): boolean {
  const keys = new Set(album.tags.map(tagKey))
  return (
    filters.every((tag) => keys.has(tagKey(tag))) ||
    album.tracks.some((track) => trackMatchesTags(album, track, filters))
  )
}
