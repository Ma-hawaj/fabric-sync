// Shapes of the stocktake endpoints (backend `features/stocktakes`).

import type { ItemKind } from '@/features/stock/types/stock'

export type StocktakeStatus = 'open' | 'confirmed' | 'abandoned'

/** A stocktake and its progress, as `GET /stocktakes` and `/stocktakes/:id` return it. */
export interface Stocktake {
  id: string
  locationId: string
  location: string
  status: StocktakeStatus
  note: string | null
  startedAt: string
  startedById: string | null
  startedByName: string | null
  closedAt: string | null
  closedById: string | null
  closedByName: string | null
  /** Items the sheet lists: every material plus the products on it. */
  sheetItems: number
  countedItems: number
  /** Counted items that differ from what the system held when counted. */
  varianceItems: number
  /** Set at confirm: how many counted lines changed stock. */
  adjustedLines: number | null
}

export type CountStatus = 'uncounted' | 'match' | 'over' | 'short'

/** One item on a stocktake's sheet, counted or not. */
export interface SheetRow {
  stocktakeId: string
  itemKind: ItemKind
  itemId: string
  name: string
  sku: string | null
  family: string | null
  unit: string | null
  /** What the system holds at the location now. */
  systemQuantity: number
  /** Whether the item has a stock row at the location at all. */
  stocked: boolean
  countedQuantity: number | null
  /** What the system held when the item was counted. */
  systemAtCount: number | null
  /** `countedQuantity - systemAtCount`. */
  variance: number | null
  countStatus: CountStatus
  countedAt: string | null
  countedByName: string | null
  /** Set at confirm: movements after the count, and the change applied. */
  movementsAfter: number | null
  adjustment: number | null
}

export interface SaveCountInput {
  itemKind: ItemKind
  itemId: string
  countedQuantity: number
}
