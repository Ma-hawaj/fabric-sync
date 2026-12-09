// Shapes of the stock endpoints: GET /stock-movements and
// PUT /{materials,products}/:id/reorder-levels.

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
  /** The confirmed stocktake behind a `stocktake` movement. */
  stocktakeId: string | null
  actorId: string | null
  actorName: string | null
  note: string | null
}

export interface ReorderLevelInput {
  locationId: string
  /** `null` clears the level. */
  reorderLevel: number | null
}
