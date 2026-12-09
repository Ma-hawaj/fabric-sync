import { z } from 'zod'
import type { Location } from '@/features/locations/types/location'
import { stockLocations } from '@/features/locations/lib/location-filters'
import type { ReorderLevelInput } from '../types/stock'

// A blank string means "no reorder level here".
export type LevelInput = number | ''

/**
 * The level every stock row starts with — existing rows when the ledger
 * migration ran, and new rows when stock first reaches a location. The value
 * itself is the column DEFAULT in `backend/migrations/0006_stock_ledger.sql`;
 * this copy only tells staff about it.
 */
export const DEFAULT_REORDER_LEVEL = 10

export interface ReorderLevelRow {
  locationId: string
  location: string
  /** What the level was when the dialog opened, to send only changes. */
  initial: LevelInput
  reorderLevel: LevelInput
}

export interface ReorderLevelsFormValues {
  levels: ReorderLevelRow[]
}

/** The stock the item already has, per location, with any level set there. */
export interface ItemLocationStock {
  locationId: string
  location: string
  reorderLevel?: number | null
}

/**
 * One row per location the item is stocked at, plus every other active
 * stock-holding location — a level can be set before stock first arrives.
 */
export function createReorderLevelsForm(
  stock: ItemLocationStock[],
  locations: Location[],
): ReorderLevelsFormValues {
  const rows: ReorderLevelRow[] = stock.map((entry) => {
    const level = entry.reorderLevel ?? ''
    return {
      locationId: entry.locationId,
      location: entry.location,
      initial: level,
      reorderLevel: level,
    }
  })
  for (const location of stockLocations(locations)) {
    if (rows.some((row) => row.locationId === location.id)) continue
    rows.push({
      locationId: location.id,
      location: location.name,
      initial: '',
      reorderLevel: '',
    })
  }
  return { levels: rows }
}

/** The request body: only the locations whose level changed. */
export function changedReorderLevels(
  values: ReorderLevelsFormValues,
): ReorderLevelInput[] {
  return values.levels.flatMap((row) =>
    row.reorderLevel === row.initial
      ? []
      : [
          {
            locationId: row.locationId,
            reorderLevel: row.reorderLevel === '' ? null : row.reorderLevel,
          },
        ],
  )
}

const hasAtMostTwoDecimals = (value: number) =>
  Math.abs(Math.round(value * 100) - value * 100) < 1e-6

export const reorderLevelsSchema = z
  .object({
    levels: z.array(
      z.object({
        locationId: z.string(),
        location: z.string(),
        initial: z.union([z.number(), z.literal('')]),
        reorderLevel: z.union([z.number(), z.literal('')]),
      }),
    ),
  })
  .superRefine((value, ctx) => {
    value.levels.forEach((row, index) => {
      if (row.reorderLevel === '') return
      if (row.reorderLevel < 0 || !hasAtMostTwoDecimals(row.reorderLevel)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Enter 0 or more, with at most two decimal places.',
          path: ['levels', index, 'reorderLevel'],
        })
      }
    })
    if (value.levels.every((row) => row.reorderLevel === row.initial)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Change at least one reorder level.',
        path: ['levels'],
      })
    }
  })
