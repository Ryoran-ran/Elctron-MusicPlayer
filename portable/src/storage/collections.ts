import { z } from 'zod'
import { normalizePlaylistName } from '../../../shared/playlists'
import { normalizeGroupName, MAX_GROUP_ALBUMS } from '../../../shared/groups'
import { MAX_QUEUE_LENGTH } from '../../../shared/queue'

const name = (normalize: (value: string) => string) =>
  z
    .string()
    .transform(normalize)
    .pipe(
      z
        .string()
        .min(1, '名前を入力してください。')
        .max(100, '名前は100文字以内にしてください。')
        .regex(/^[^\p{Cc}]+$/u, '名前に制御文字は使えません。'),
    )
const trackKey = z.string().startsWith('track:').max(500)
const albumKey = z.string().startsWith('album:').max(500)
const entry = z
  .object({
    id: z.uuid(),
    key: trackKey,
    title: z.string().max(200),
    album: z.string().max(200),
  })
  .strict()
const unique = <T>(items: T[], key: (item: T) => string) =>
  new Set(items.map(key)).size === items.length
export const devicePlaylistSchema = z
  .object({
    id: z.uuid(),
    name: name(normalizePlaylistName),
    entries: z
      .array(entry)
      .max(MAX_QUEUE_LENGTH, `プレイリストは${MAX_QUEUE_LENGTH}曲までです。`)
      .refine(
        (items) => unique(items, (item) => item.id),
        '項目IDが重複しています。',
      ),
  })
  .strict()
export const deviceGroupSchema = z
  .object({
    id: z.uuid(),
    name: name(normalizeGroupName),
    albums: z
      .array(z.object({ key: albumKey, title: z.string().max(200) }).strict())
      .max(MAX_GROUP_ALBUMS)
      .refine(
        (items) => unique(items, (item) => item.key),
        'アルバムが重複しています。',
      ),
  })
  .strict()
export const deviceCollectionsSchema = z
  .object({
    version: z.literal(1),
    playlists: z
      .array(devicePlaylistSchema)
      .max(1000)
      .refine(
        (items) =>
          unique(items, (item) => item.id) &&
          unique(items, (item) => item.name.toLowerCase()),
        'プレイリストの名前またはIDが重複しています。',
      ),
    groups: z
      .array(deviceGroupSchema)
      .max(1000)
      .refine(
        (items) =>
          unique(items, (item) => item.id) &&
          unique(items, (item) => item.name.toLowerCase()),
        'グループの名前またはIDが重複しています。',
      ),
  })
  .strict()
export type DeviceCollections = z.infer<typeof deviceCollectionsSchema>
export const emptyDeviceCollections = (): DeviceCollections => ({
  version: 1,
  playlists: [],
  groups: [],
})
