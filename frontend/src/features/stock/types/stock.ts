// Shapes of the stock endpoints: GET /stock-movements, GET /stocktakes/sheet,
// POST /stocktakes and PUT /{materials,products}/:id/reorder-levels.

export type ItemKind = 'material' | 'product'

export type StockReason =
  | 'opening'
  | 'receipt'
  | 'sale'
  | 'sale_edit'
  | 'return'
  | 'cancellation'
  | 'transfer_out'
  | 'transfer_in'
  | 'adjustment'
  | 'stocktake'
  | 'other'

/** One row of the append-only stock ledger. */
export interface StockMovement {
  id: string
  createdAt: string
  itemKind: ItemKind
  itemId: string
  itemName: string
  sku: string | null
  family: string | null
  unit: string | null
  locationId: string
  location: string
  /** Signed: negative takes stock off. */
  quantityChange: number
  /** The location's quantity of the item right after this change. */
  balance: number
  reason: StockReason
  invoiceId: string | null
  /** `INV-12` / `REP-3`. */
  invoiceReference: string | null
  invoiceItemId: string | null
  orderId: string | null
  returnLineId: string | null
  transferId: string | null
  stocktakeId: string | null
  actorId: string | null
  actorName: string | null
  note: string | null
}

/** One item on a stocktake sheet: what the system holds at the location. */
export interface StocktakeSheetRow {
  itemKind: ItemKind
  itemId: string
  name: string
  sku: string | null
  family: string | null
  unit: string | null
  systemQuantity: number
  reorderLevel: number | null
  /** False when the item has no stock row at the location yet. */
  stocked: boolean
}

export interface StocktakeLineInput {
  itemKind: ItemKind
  itemId: string
  expectedQuantity: number
  countedQuantity: number
}

export interface ConfirmStocktakeInput {
  locationId: string
  note?: string
  lines: StocktakeLineInput[]
}

export interface ConfirmedStocktake {
  id: string
  countedLines: number
  adjustedLines: number
}

export interface ReorderLevelInput {
  locationId: string
  /** `null` clears the level. */
  reorderLevel: number | null
}
