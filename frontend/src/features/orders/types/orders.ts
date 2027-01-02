import type { Measurement } from '@/features/customers/types/customers'

export type OrderStatus = 'pending' | 'ready' | 'collected'
export type InvoicePaymentStatus = 'unpaid' | 'partial' | 'paid'
export type PaymentType = 'benefit' | 'cash' | 'card' | 'coupon'

/** `pending` is the absence of a recorded action, not a stored value. */
export type OrderStageStatus = 'pending' | 'done' | 'skipped'
export type RepairStatus =
  'open' | 'in_progress' | 'completed' | 'cancelled' | 'received'

// One entry of an assembled checklist. The backend derives these by overlaying
// what has been recorded onto the live stage catalog, so a stage added or
// retired on the Order Stages page shows up here immediately.
export interface OrderStageEntry {
  stageId: string
  name: string
  sortOrder: number
  requiresDelivery: boolean
  /**
   * False when a delivery stage doesn't apply because the garment is produced
   * where the customer collects it. A non-applicable entry never blocks the
   * order.
   */
  applicable: boolean
  status: OrderStageStatus
  /**
   * Derived, not stored: the moment the previous stage finished (or the pass
   * began, for the first stage). Set once a stage is recorded, or for the one
   * currently outstanding; null for anything further down the queue.
   */
  startedAt: string | null
  completedAt: string | null
  locationId: string | null
  location: string | null
  notes: string | null
  /**
   * Who's assigned, independent of `status` — a stage can be assigned before
   * it's done. Null when nobody has been assigned.
   */
  assigneeId: string | null
  assigneeName: string | null
}

// A return for rework. An order can accumulate several over its life. A
// repair is tracked by its own record and status, not a second pass through
// the order's stage checklist. Once completed it is handed back via the
// receive step (`received`). Every repair has its own invoice, free ones
// included: the invoice is the only place the price lives, and handover money
// is a payment on it. A measurement fix
// is a new customer measurement row referenced by `fixedMeasurementId`; the
// order's own snapshot never moves.
export interface OrderRepair {
  id: string
  invoiceId: string
  invoiceNumber: number
  reason: string
  reportedOn: string
  /** What the customer pays for the repair, VAT included. */
  charge: number
  invoiceTotal: number
  balanceDue: number
  paymentStatus: 'paid' | 'partial' | 'unpaid'
  status: RepairStatus
  completedAt: string | null
  receivedAt: string | null
  fixedMeasurementId: string | null
  notes: string | null
}

// One repair with its garment context, as GET /repairs and every repair write
// return it — the shape the global Repairs page filters and sorts without
// joining client-side. The garment is either a tailored order or a premade
// product: exactly one of `orderId` and `productItemId` is set.
export interface RepairListItem {
  id: string
  orderId: string | null
  orderNumber: number | null
  /** The sale invoice's product line, for a premade item. */
  productItemId: string | null
  /** The sale the garment came from. */
  invoiceId: string
  invoiceNumber: number
  repairInvoiceId: string
  repairInvoiceNumber: number
  /** The invoice the ready-for-pickup notification is sent under. */
  pickupInvoiceId: string
  customerId: string
  customerName: string
  customerMobile: string
  /** What is being repaired: an order's fabric, or the product's name. */
  garment: string
  reason: string
  reportedOn: string
  charge: number
  invoiceTotal: number
  balanceDue: number
  paymentStatus: 'paid' | 'partial' | 'unpaid'
  status: RepairStatus
  completedAt: string | null
  receivedAt: string | null
  fixedMeasurementId: string | null
  notes: string | null
}

// A premade product line that can be repaired (GET /repairs/products).
export interface SoldProduct {
  /** The sale line, sent back as `productItemId`. */
  id: string
  invoiceId: string
  invoiceNumber: number
  invoiceDate: string
  productName: string
  quantity: number
  /** Pieces still free to book in: sold, less returned and already in repair. */
  available: number
  /** Everyone the sale names; empty for a walk-in. */
  customers: SoldProductCustomer[]
  branchId: string | null
  branchName: string | null
}

export interface SoldProductCustomer {
  customerId: string
  name: string
  mobileNo: string
}

// One row of GET /orders — an order line joined with its invoice, customer,
// and material. invoiceDate arrives as an ISO date string and is parsed to a
// Date in use-orders.ts for the table's date-range filter.
//
// An invoice is settled through any number of payments (the ledger);
// invoiceAmountPaid is their sum and invoicePaymentMethod the most recent
// one's method.
export interface Order {
  id: string
  /**
   * The tailor-quotable identity (`ORD-###`) — a bare number here, formatted
   * for display by the consumer, the same way `OrderDetail.invoiceNumber`
   * stays a number below.
   */
  orderNumber: number
  invoiceId: string
  /** The parent invoice's number, shown next to the order's own. */
  invoiceNumber: number
  invoiceDate: Date
  measurementId: string
  customerId: string
  customerNumber: number
  customerName: string
  customerMobile: string
  material: string
  materialSource: 'shop' | 'customer' | 'unknown'
  /** The material's SKU — what the printed order sheet shows instead of the name. */
  materialSku: string | null
  materialAmount: number
  price: number
  isUrgent: boolean
  urgentCharge: number
  status: OrderStatus
  outcome: 'active' | 'cancelled' | 'returned'
  closureReason: string | null
  closedAt: string | null
  closedBy: string | null
  creditAmount: number | null
  retainedCharge: number
  restoredMaterialQuantity: number
  /**
   * When the customer collected the garment, as an ISO datetime — parsed to
   * a Date in use-orders.ts for the table. Null while still pending.
   */
  collectedAt: Date | null
  readyAt?: string | null
  /**
   * The invoice's promised date, as a bare `YYYY-MM-DD` calendar day, when
   * staff set one. What the Overdue and Due-this-week quick filters compare.
   */
  targetDate?: string | null
  readyBy?: string | null
  /**
   * Whether the workshop has this order's sheet on paper: never printed
   * (`not_needed` once staff say it needs none), edited since it was printed (`dismissed` once staff say that needs no new
   * sheet), or up to date.
   */
  sheetStatus?:
    'not_printed' | 'not_needed' | 'changed' | 'dismissed' | 'printed'
  /** What the sheet would say now; names the change a dismissal is for. */
  sheetVersion?: string
  /** Null when never printed, or printed before the app kept track. */
  sheetPrintedAt?: string | null
  sheetPrintedBy?: string | null
  sheetDismissedAt?: string | null
  sheetDismissedBy?: string | null
  /**
   * The made-to-measure design choices, as stored on the order — the same
   * values the invoice PDF renders as chips per line. Null when the slot was
   * left blank. A value that matches no catalog id is a legacy free-text
   * value (e.g. "Saudi") and still prints as text.
   */
  thobeType: string | null
  fPocket: string | null
  sPocket: string | null
  collar: string | null
  sleeve: string | null
  patti: string | null
  emd: string | null
  /** Free-text line note, shown beneath the design choices. */
  moreDetails: string | null
  /**
   * Where the garment is made. An explicit assignment always wins; absent
   * one, a material stocked at exactly one location is inferred — see
   * productionLocationInferred. Null when neither is available.
   */
  materialLocationId?: string | null
  materialLocation?: string | null
  productionLocationId: string | null
  productionLocation: string | null
  /** True when productionLocation was inferred rather than assigned by staff. */
  productionLocationInferred: boolean
  /** Where the customer collects, taken from the invoice's branch. */
  collectionMethod?: 'delivery' | 'pickup'
  customerAddress?: string | null
  receivingLocationId: string | null
  receivingLocation: string | null
  stages: OrderStageEntry[]
  /** First applicable stage still outstanding; null once the build is done. */
  currentStage: string | null
  repairs: OrderRepair[]
  invoiceTotalPrice: number
  invoiceAmountPaid: number
  invoicePaymentStatus: InvoicePaymentStatus
  invoiceBalanceDue: number
  /** Gift card tender on the invoice — settled alongside ledger payments. */
  invoiceGiftCardRedeemed: number
  invoicePaymentMethod: PaymentType | null
}

// Shape of GET /orders/:id — the whole order row plus the measurement
// snapshot the garment was cut to (the one the invoice's order links to, not
// the customer's full history). Both readable numbers ride along: the
// order's own (`orderNumber`) titles the page, the invoice's
// (`invoiceNumber`) names the bill it belongs to.
export interface OrderDetail extends Order {
  /**
   * The invoice's human-readable identity (`INV-###`) — a tax invoice needs a
   * number you can hand someone, and the uuidv7 order id gives neither.
   */
  invoiceNumber: number
  /**
   * The exact measurements taken for this garment. A repeat order cuts to a
   * fresh snapshot, so this is one Measurement, not a list.
   */
  measurement: Measurement
}
