import {
  RELEASE_REPOSITORY,
  RELEASES_URL,
  isNewerVersion,
  stableVersion,
  type UpdateResult,
} from '../../../shared/updates'

export class UpdateService {
  private pending: Promise<UpdateResult> | null = null
  private releaseUrl = RELEASES_URL

  constructor(
    private readonly version: string,
    private readonly request: typeof fetch = fetch,
  ) {}

  get url(): string {
    return this.releaseUrl
  }

  check(): Promise<UpdateResult> {
    // Repeated clicks / reopened windows share a single in-flight request.
    if (this.pending) return this.pending
    this.pending = this.load().finally(() => {
      this.pending = null
    })
    return this.pending
  }

  private async load(): Promise<UpdateResult> {
    try {
      const response = await this.request(
        `https://api.github.com/repos/${RELEASE_REPOSITORY}/releases/latest`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': `Dance-Music-Library/${this.version}`,
          },
          signal: AbortSignal.timeout(10000),
          redirect: 'error',
        },
      )
      if (response.status === 404)
        return {
          status: 'unpublished',
          latestVersion: null,
          notes: '',
          publishedAt: null,
        }
      if (response.status === 403 || response.status === 429)
        throw new Error(
          '確認が混み合っています。時間をおいて再確認してください。',
        )
      if (!response.ok) throw new Error('公開情報を取得できませんでした。')
      // Bound the payload even when Content-Length is absent or incorrect.
      const reader = response.body?.getReader()
      if (!reader) throw new Error('公開情報が空です。')
      const chunks: Uint8Array[] = []
      let size = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.length
          if (size > 1024 * 1024) throw new Error('公開情報が大きすぎます。')
          chunks.push(value)
        }
      } finally {
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
      const release = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (
        !release ||
        typeof release.tag_name !== 'string' ||
        !stableVersion(release.tag_name) ||
        release.draft !== false ||
        release.prerelease !== false
      )
        throw new Error('公開バージョンの形式を確認できませんでした。')
      const latest = release.tag_name.replace(/^v/, '')
      const available = isNewerVersion(latest, this.version)
      if (
        available &&
        (!Array.isArray(release.assets) ||
          !release.assets.some(
            (asset: { name?: unknown; state?: unknown }) =>
              asset &&
              asset.name ===
                `Dance-Music-Library-${latest}-mac-${process.arch}.dmg` &&
              asset.state === 'uploaded',
          ))
      )
        throw new Error(
          'このMac向けの配布ファイルはまだ準備されていません。後でもう一度確認してください。',
        )
      // Never open a URL supplied by the renderer or a release response.
      this.releaseUrl = `${RELEASES_URL}/tag/${encodeURIComponent(release.tag_name)}`
      return {
        status: available ? 'available' : 'current',
        latestVersion: latest,
        notes:
          typeof release.body === 'string' ? release.body.slice(0, 12000) : '',
        publishedAt:
          typeof release.published_at === 'string' &&
          Number.isFinite(Date.parse(release.published_at))
            ? release.published_at
            : null,
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'Error') throw error
      throw new Error(
        '更新を確認できません。インターネット接続を確認して、もう一度お試しください。',
      )
    }
  }
}
