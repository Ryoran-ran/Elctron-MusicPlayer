export const RELEASE_REPOSITORY = 'Ryoran-ran/Elctron-MusicPlayer'
export const RELEASES_URL = `https://github.com/${RELEASE_REPOSITORY}/releases`

export interface UpdateInfo {
  currentVersion: string
  architecture: string
  packaged: boolean
}

export interface UpdateResult {
  status: 'available' | 'current' | 'unpublished'
  latestVersion: string | null
  notes: string
  publishedAt: string | null
}

// Public releases use stable SemVer tags. Previews never replace stable builds.
export function stableVersion(value: string): number[] | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value)
  if (!match) return null
  const parts = match.slice(1).map(Number)
  return parts.every(Number.isSafeInteger) ? parts : null
}

export function isNewerVersion(latest: string, current: string): boolean {
  const next = stableVersion(latest)
  const previous = stableVersion(current)
  if (!next || !previous) return false
  for (let index = 0; index < 3; index++) {
    if (next[index] !== previous[index]) return next[index] > previous[index]
  }
  return false
}
