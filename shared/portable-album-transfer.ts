import { z } from 'zod'
import { PORTABLE_MAX_BYTES } from './portable'
import {
  albumDetailsSchema,
  coverAdjustmentSchema,
  trackDetailsSchema,
} from './validation'

export const PORTABLE_ALBUM_MANIFEST = 'dance-music-album.json'
export const PORTABLE_ALBUM_MAX_TRACKS = 1000
export const PORTABLE_ALBUM_MAX_BYTES = 1024 ** 3
export const PORTABLE_ALBUM_MANIFEST_MAX_BYTES = 2 * 1024 ** 2
export const PORTABLE_ALBUM_TRANSFER_PATH = '/api/portable/album-transfer'
export const PORTABLE_ALBUM_CHUNK_BYTES = 4 * 1024 ** 2

export const portableAlbumOfferSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    trackCount: z.number().int().min(1).max(PORTABLE_ALBUM_MAX_TRACKS),
    bytes: z.number().int().min(1).max(PORTABLE_ALBUM_MAX_BYTES),
  })
  .strict()

export type PortableAlbumOffer = z.infer<typeof portableAlbumOfferSchema>
export type PortableAlbumReceipt = { imported: number; skipped: number }

const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const portableAlbumTransferSchema = z
  .object({
    format: z.literal('dance-music-portable-album'),
    version: z.literal(1),
    albumId: z.uuid(),
    album: albumDetailsSchema,
    cover: z
      .object({
        name: z.enum(['cover.jpg', 'cover.png', 'cover.webp']),
        hash,
        bytes: z
          .number()
          .int()
          .positive()
          .max(10 * 1024 ** 2),
        adjustment: coverAdjustmentSchema,
      })
      .nullable(),
    tracks: z
      .array(
        z.object({
          name: z.string().regex(/^track-[a-f0-9]{64}\.(mp3|m4a|wav)$/),
          hash,
          bytes: z.number().int().positive().max(PORTABLE_MAX_BYTES),
          details: trackDetailsSchema,
        }),
      )
      .min(1)
      .max(PORTABLE_ALBUM_MAX_TRACKS),
  })
  .refine(
    ({ tracks }) =>
      new Set(tracks.map((track) => track.name)).size === tracks.length,
  )

export type PortableAlbumTransfer = z.infer<typeof portableAlbumTransferSchema>
