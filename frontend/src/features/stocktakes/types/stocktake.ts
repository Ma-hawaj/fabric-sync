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
  /**
   * Net stock movement of the item here since it was counted: live while
   * the stocktake is open, as applied once confirmed. `null` if uncounted.
   */
  movementsAfter: number | null
  /** Stock moved since the count, so confirm won't set it to the count itself. */
  movedSinceCount: boolean
  /** What confirm sets (or set) the stock to: the count plus `movementsAfter`. */
  expectedQuantity: number | null
  /** Set at confirm: the change applied. */
  adjustment: number | null
  /**
   * Bumped by every save or clear of the item's count (one sequence for all
   * items), so a cell can order a refetched row against its own saves.
   * `null` until the item is first counted.
   */
  lineVersion: number | null
}

export interface SaveCountInput {
  itemKind: ItemKind
  itemId: string
  countedQuantity: number
}

/** What confirming would do right now (`GET /stocktakes/:id/preview`). */
export interface StocktakePreview {
  countedItems: number
  /** Items on the sheet with no saved count, which confirm leaves alone. */
  uncountedItems: number
  /** Counted items whose stock confirm would change. */
  changingItems: number
  /** Counted items whose stock moved after they were counted. */
  movedItems: number
  /** Items that must be recounted before confirm will go through. */
  belowZeroItems: number
  tooLargeItems: number
  /** The first few of the items to recount, by name. */
  recountItems: string[]
  materialChange: number
  productChange: number
}
