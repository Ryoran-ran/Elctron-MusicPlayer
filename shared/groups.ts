export interface AlbumGroup {
  id: number
  name: string
  albumIds: number[]
}

export interface AlbumGroupDetails {
  name: string
  albumIds: number[]
}

export const MAX_GROUP_ALBUMS = 20000

export function normalizeGroupName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ')
}
