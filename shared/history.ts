import { z } from 'zod'
import { MAX_SPEED, MIN_SPEED } from './playback'

export const HISTORY_LIMIT = 100_000
export const HISTORY_KINDS = [
  'select',
  'play',
  'resume',
  'pause',
  'stop',
  'ended',
  'seek',
  'speed',
  'settings',
  'reservation',
  'operation',
  'error',
  'session',
] as const
export const HISTORY_LABELS: Record<(typeof HISTORY_KINDS)[number], string> = {
  select: '曲を選択',
  play: '再生開始',
  resume: '再生を再開',
  pause: '一時停止',
  stop: '停止',
  ended: '曲が終了',
  seek: '再生位置を変更',
  speed: '速度を変更',
  settings: '再生設定',
  reservation: '再生予約',
  operation: '操作',
  error: 'エラー',
  session: 'アプリ',
}
export const historyActorSchema = z
  .object({
    kind: z.enum(['pc', 'remote', 'automatic']),
    name: z.string().min(1).max(80),
  })
  .strict()
export type HistoryActor = z.infer<typeof historyActorSchema>
export const PC_ACTOR: HistoryActor = { kind: 'pc', name: 'PC' }
export const AUTOMATIC_ACTOR: HistoryActor = {
  kind: 'automatic',
  name: '自動再生',
}
export const historyInputSchema = z
  .object({
    kind: z.enum(HISTORY_KINDS),
    actor: historyActorSchema,
    track: z
      .object({
        id: z.number().int().positive(),
        albumId: z.number().int().positive(),
        title: z.string().max(1000),
        albumTitle: z.string().max(1000),
      })
      .strict()
      .nullable(),
    position: z.number().finite().min(0).max(86400).nullable(),
    speed: z.number().finite().min(MIN_SPEED).max(MAX_SPEED).nullable(),
    detail: z.string().max(2000),
  })
  .strict()
export type HistoryInput = z.infer<typeof historyInputSchema>
export interface HistoryEntry extends HistoryInput {
  id: number
  at: string
  sessionId: string
}
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`)
    return (
      Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    )
  }, '正しい日付を入力してください。')
export const historyFilterSchema = z
  .object({
    query: z.string().max(200).default(''),
    category: z.enum(['all', 'playback', 'operation', 'error']).default('all'),
    from: day.optional(),
    to: day.optional(),
    beforeId: z.number().int().positive().optional(),
  })
  .strict()
  .refine(
    (value) => !value.from || !value.to || value.from <= value.to,
    '開始日は終了日以前にしてください。',
  )
export type HistoryFilter = z.infer<typeof historyFilterSchema>
export interface HistoryPage {
  entries: HistoryEntry[]
  total: number
  hasMore: boolean
  enabled: boolean
  error: string | null
}
