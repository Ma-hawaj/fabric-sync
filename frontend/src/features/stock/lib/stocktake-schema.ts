import { z } from 'zod'
import type {
  ConfirmStocktakeInput,
  ItemKind,
  StocktakeSheetRow,
} from '../types/stock'

// A blank string means "not counted", distinct from a count of 0.
export type CountInput = number | ''

export interface StocktakeLineValues {
  itemKind: ItemKind
  itemId: string
  /** The system quantity the sheet showed — sent back so the server can tell
   * whether stock moved while staff were counting. */
  expected: number
  counted: CountInput
}

export interface StocktakeFormValues {
  locationId: string
  note: string
  lines: StocktakeLineValues[]
}

/** One blank line per item on the sheet, in the sheet's order. */
export function createStocktakeForm(
  locationId: string,
  sheet: StocktakeSheetRow[] = [],
): StocktakeFormValues {
  return {
    locationId,
    note: '',
    lines: sheet.map((row) => ({
      itemKind: row.itemKind,
      itemId: row.itemId,
      expected: row.systemQuantity,
      counted: '',
    })),
  }
}

const round2 = (value: number) => Math.round(value * 100) / 100

/** Counted minus system quantity, or `null` while the line is uncounted. */
export function lineVariance(line: StocktakeLineValues): number | null {
  return line.counted === '' ? null : round2(line.counted - line.expected)
}

export interface StocktakeSummary {
  counted: number
  /** Counted lines whose count differs from the system quantity. */
  adjusted: number
  /** Sum of every counted line's variance. */
  netVariance: number
}

export function summarizeStocktake(
  lines: StocktakeLineValues[],
): StocktakeSummary {
  let counted = 0
  let adjusted = 0
  let netVariance = 0
  for (const line of lines) {
    const variance = lineVariance(line)
    if (variance === null) continue
    counted += 1
    if (variance !== 0) adjusted += 1
    netVariance += variance
  }
  return { counted, adjusted, netVariance: round2(netVariance) }
}

/** The request: only the lines staff actually counted. */
export function stocktakePayload(
  values: StocktakeFormValues,
): ConfirmStocktakeInput {
  const note = values.note.trim()
  return {
    locationId: values.locationId,
    ...(note ? { note } : {}),
    lines: values.lines.flatMap((line) =>
      line.counted === ''
        ? []
        : [
            {
              itemKind: line.itemKind,
              itemId: line.itemId,
              expectedQuantity: line.expected,
              countedQuantity: line.counted,
            },
          ],
    ),
  }
}

const hasAtMostTwoDecimals = (value: number) =>
  Math.abs(Math.round(value * 100) - value * 100) < 1e-6

export const stocktakeSchema = z
  .object({
    locationId: z.string().min(1, 'Pick a location to count.'),
    note: z.string().max(1000, 'Keep the note under 1000 characters.'),
    lines: z.array(
      z.object({
        itemKind: z.enum(['material', 'product']),
        itemId: z.string(),
        expected: z.number(),
        counted: z.union([z.number(), z.literal('')]),
      }),
    ),
  })
  .superRefine((value, ctx) => {
    value.lines.forEach((line, index) => {
      if (line.counted === '') return
      if (line.counted < 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'Enter a count of 0 or more.',
          path: ['lines', index, 'counted'],
        })
      } else if (!hasAtMostTwoDecimals(line.counted)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Use at most two decimal places.',
          path: ['lines', index, 'counted'],
        })
      }
    })
    if (value.locationId && !value.lines.some((line) => line.counted !== '')) {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter at least one count.',
        path: ['lines'],
      })
    }
  })

/**
 * Lays a refreshed sheet over the lines being counted: system quantities come
 * from the new sheet, counts already entered are kept. Used after a 409, when
 * stock moved during the count, so staff review the new variances rather than
 * recount everything.
 */
export function mergeSheet(
  lines: StocktakeLineValues[],
  sheet: StocktakeSheetRow[],
): StocktakeLineValues[] {
  const counted = new Map(
    lines.map((line) => [`${line.itemKind}:${line.itemId}`, line.counted]),
  )
  return sheet.map((row) => ({
    itemKind: row.itemKind,
    itemId: row.itemId,
    expected: row.systemQuantity,
    counted: counted.get(`${row.itemKind}:${row.itemId}`) ?? '',
  }))
}

/** Whether a sheet row is shown under the page's search and scope controls. */
export function sheetRowVisible(
  row: StocktakeSheetRow,
  search: string,
  stockedOnly: boolean,
  counted: boolean,
): boolean {
  if (stockedOnly && !row.stocked && !counted) return false
  const needle = search.trim().toLowerCase()
  if (!needle) return true
  return [row.name, row.sku, row.family].some((value) =>
    value?.toLowerCase().includes(needle),
  )
}
