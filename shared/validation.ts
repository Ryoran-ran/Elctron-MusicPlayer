import { z } from 'zod'
import {
  normalizeSpeed,
  PLAYBACK_MODES,
  MIN_SPEED,
  MAX_SPEED,
  SPEED_STEP,
  MAX_PLAYBACK_DELAY,
  MAX_FADE_OUT_AFTER,
  DEFAULT_FADE_OUT_AFTER,
} from './playback'
import {
  danceStyleLabels,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  normalizeTag,
  uniqueTags,
} from './tags'
import { MAX_QUEUE_LENGTH } from './queue'
import { normalizePlaylistName } from './playlists'
import { MAX_GROUP_ALBUMS, normalizeGroupName } from './groups'
import { TEMPO_UNITS } from './tempo'

export const tagsSchema = z
  .array(
    z
      .string()
      .transform(normalizeTag)
      .pipe(
        z
          .string()
          .min(1, 'タグ名を入力してください。')
          .regex(/^[^,、\p{Cc}]+$/u, 'タグ名にカンマや制御文字は使えません。')
          .max(
            MAX_TAG_LENGTH,
            `タグ名は${MAX_TAG_LENGTH}文字以内にしてください。`,
          ),
      ),
  )
  .max(MAX_TAGS, `タグは${MAX_TAGS}個まで登録できます。`)
  .transform(uniqueTags)

export const idSchema = z.number().int().positive().safe()

const danceStyleSchema = z.enum(danceStyleLabels)
export const albumDanceStyleSchema = z.strictObject({
  token: z.uuid(),
  albumId: idSchema,
  tracks: z
    .array(
      z
        .strictObject({
          id: idSchema,
          before: z.array(danceStyleSchema).max(danceStyleLabels.length),
          style: danceStyleSchema.optional(),
          bpm: z.number().positive().optional(),
          expectedBpm: z.number().positive().optional(),
          expectedTitle: z.string().optional(),
        })
        .refine(
          (track) => track.style !== undefined || track.bpm !== undefined,
        ),
    )
    .min(1)
    .refine(
      (tracks) => new Set(tracks.map(({ id }) => id)).size === tracks.length,
    ),
})

export const groupDetailsSchema = z
  .object({
    name: z
      .string()
      .transform(normalizeGroupName)
      .pipe(
        z
          .string()
          .min(1, 'グループ名を入力してください。')
          .max(100, 'グループ名は100文字以内にしてください。')
          .regex(/^[^\p{Cc}]+$/u, 'グループ名に制御文字は使えません。'),
      ),
    albumIds: z
      .array(idSchema)
      .max(
        MAX_GROUP_ALBUMS,
        `グループは${MAX_GROUP_ALBUMS}枚まで登録できます。`,
      )
      .refine(
        (ids) => new Set(ids).size === ids.length,
        '同じアルバムを重複して登録できません。',
      ),
  })
  .strict()
export const importAlbumNamesSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'アルバム名を入力してください。')
      .max(200, 'アルバム名は200文字以内にしてください。'),
  )
  .min(1)
export const playlistDetailsSchema = z
  .object({
    name: z
      .string()
      .transform(normalizePlaylistName)
      .pipe(
        z
          .string()
          .min(1, 'プレイリスト名を入力してください。')
          .max(100, 'プレイリスト名は100文字以内にしてください。')
          .regex(/^[^\p{Cc}]+$/u, 'プレイリスト名に制御文字は使えません。'),
      ),
    entries: z
      .array(z.object({ id: z.uuid(), trackId: idSchema }).strict())
      .max(
        MAX_QUEUE_LENGTH,
        `プレイリストは${MAX_QUEUE_LENGTH}曲まで登録できます。`,
      )
      .refine(
        (entries) =>
          new Set(entries.map((entry) => entry.id)).size === entries.length,
        '項目IDが重複しています。',
      ),
  })
  .strict()
export const playlistQueueModeSchema = z.enum(['append', 'replace'])
export const queueSchema = z
  .array(
    z
      .object({
        id: z.uuid(),
        trackId: idSchema,
      })
      .strict(),
  )
  .max(MAX_QUEUE_LENGTH, `再生キューは${MAX_QUEUE_LENGTH}曲まで登録できます。`)
  .refine(
    (entries) =>
      new Set(entries.map((entry) => entry.id)).size === entries.length,
    'キュー内の項目IDが重複しています。',
  )
export const coverAdjustmentSchema = z
  .object({
    x: z.number().min(0).max(100),
    y: z.number().min(0).max(100),
    zoom: z.number().min(1).max(3),
    rotation: z.number().min(-180).max(180).default(0),
  })
  .strict()
export const albumDetailsSchema = z
  .object({
    tags: tagsSchema.optional(),
    title: z
      .string()
      .trim()
      .min(1, 'アルバム名を入力してください。')
      .max(200, 'アルバム名は200文字以内にしてください。'),
    artist: z
      .string()
      .trim()
      .max(200, 'アーティスト名は200文字以内にしてください。'),
    memo: z.string().max(5000, 'メモは5,000文字以内にしてください。'),
  })
  .strict()
export const bpmSchema = z
  .number()
  .positive('BPMは0より大きい数値で入力してください。')
  .nullable()
  .optional()

export const trackDetailsSchema = z
  .object({
    tags: tagsSchema.optional(),
    bpm: bpmSchema,
    title: z
      .string()
      .trim()
      .min(1, '曲名を入力してください。')
      .max(200, '曲名は200文字以内にしてください。'),
    artist: z
      .string()
      .trim()
      .max(200, 'アーティスト名は200文字以内にしてください。'),
    trackNumber: z
      .number()
      .int('トラック番号は整数にしてください。')
      .min(0, 'トラック番号は0以上にしてください。')
      .max(9999, 'トラック番号は9,999以下にしてください。'),
    memo: z.string().max(5000, 'メモは5,000文字以内にしてください。'),
  })
  .strict()

export const playbackPreferencesSchema = z
  .object({
    volume: z.number().min(0).max(1),
    speed: z
      .number()
      .int()
      .min(MIN_SPEED)
      .max(MAX_SPEED)
      .multipleOf(SPEED_STEP),
    playbackMode: z.enum(PLAYBACK_MODES),
    preservePitch: z.boolean().optional(),
    startDelay: z.number().int().min(0).max(MAX_PLAYBACK_DELAY).optional(),
    trackGap: z.number().int().min(0).max(MAX_PLAYBACK_DELAY).optional(),
    startDelayEnabled: z.boolean().optional(),
    trackGapEnabled: z.boolean().optional(),
    selectOnly: z.boolean().optional(),
    fadeOutEnabled: z.boolean().optional(),
    fadeOutAfter: z.number().int().min(1).max(MAX_FADE_OUT_AFTER).optional(),
  })
  .strict()

export const tempoUnitSchema = z.enum(TEMPO_UNITS)

export const preferencesSchema = playbackPreferencesSchema
  .extend({
    tagPriority: z.boolean().default(false),
    tempoUnit: tempoUnitSchema.default('bpm').catch('bpm'),
    showOtherTagSuggestions: z.boolean().default(true),
    sidebarCollapsed: z.boolean().default(false),
    portableQrOnly: z.boolean().optional(),
    playbackMode: z.enum(PLAYBACK_MODES).default('single'),
    preservePitch: z.boolean().default(true).catch(true),
    startDelay: z.number().int().min(0).max(MAX_PLAYBACK_DELAY).default(0),
    trackGap: z.number().int().min(0).max(MAX_PLAYBACK_DELAY).default(0),
    selectOnly: z.boolean().default(false),
    fadeOutEnabled: z.boolean().default(false),
    fadeOutAfter: z
      .number()
      .int()
      .min(1)
      .max(MAX_FADE_OUT_AFTER)
      .default(DEFAULT_FADE_OUT_AFTER),
    // Preserve other saved preferences when upgrading from 1% increments.
    speed: z
      .number()
      .int()
      .min(MIN_SPEED)
      .max(MAX_SPEED)
      .transform(normalizeSpeed),
    libraryRoot: z.string().nullable(),
    width: z.number().int().min(920).max(7680),
    height: z.number().int().min(640).max(4320),
  })
  .transform((values) => {
    // Read profiles written by the temporary QR switch without retaining it.
    delete values.portableQrOnly
    return {
      ...values,
      // Preserve the behavior of profiles saved before the explicit switches.
      startDelayEnabled: values.startDelayEnabled ?? values.startDelay > 0,
      trackGapEnabled: values.trackGapEnabled ?? values.trackGap > 0,
    }
  })

export const defaultPreferences = {
  libraryRoot: null,
  volume: 0.8,
  speed: 100,
  preservePitch: true,
  playbackMode: 'single' as const,
  tagPriority: false,
  tempoUnit: 'bpm' as const,
  showOtherTagSuggestions: true,
  sidebarCollapsed: false,
  startDelay: 0,
  trackGap: 0,
  startDelayEnabled: false,
  trackGapEnabled: false,
  selectOnly: false,
  fadeOutEnabled: false,
  fadeOutAfter: DEFAULT_FADE_OUT_AFTER,
  width: 1280,
  height: 860,
}
