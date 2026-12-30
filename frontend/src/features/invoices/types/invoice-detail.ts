import type { ReadinessFields } from '@/features/notifications/readiness-controls'
import type { PaymentStatus, PaymentType } from './invoices'

export type InvoiceLineKind =
  'order' | 'product' | 'material' | 'gift_card' | 'repair'

export interface InvoiceParty {
  /** The stored customer this party is; links to their page. */
  customerId?: string | null
  /** Shown as `C-<n>`; absent on parties that aren't stored customers. */
  customerNumber?: number | null
  name: string
  mobileNo: string
  address?: string | null
}

/**
 * One line of the invoice. Tailoring orders and retail items are two different
 * tables on the backend but one list here — `kind` is what tells them apart.
 *
 * `quantity` is metres of material for an order and a unit count for a
 * product, which is what `unit` distinguishes. An order is priced as a whole
 * line rather than per metre, so its `unitPrice` and `lineTotal` are equal.
 */
export interface InvoiceLine {
  isUrgent: boolean
  urgentCharge: number
  kind: InvoiceLineKind
  /** Only set for an `order` line — lets it link straight to that order's tracking. */
  orderId: string | null
  /** Only set for a `product` line — what a repair of it is booked against. */
  itemId?: string | null
  /** The `InvoiceDetail.packages` entry this line was sold in. */
  packageId?: string | null
  description: string
  /** The made-to-measure specification, already joined into one string. */
  detail: string | null
  /** Who the garment is for; an invoice can carry orders for several people. */
  customer: InvoiceParty | null
  quantity: number
  unit: string | null
  unitPrice: number
  lineTotal: number
  /** Merchandise and paid single-purpose voucher sales are taxable. */
  taxable: boolean
}

export interface InvoiceRedemption {
  code: string
  amount: number
}

/** The arithmetic behind the total, as the backend computed it. */
export interface InvoiceTotals {
  prepaidAmount?: number
  salesAmount?: number
  deliveryCharge?: number
  urgentCharge: number
  subtotal: number
  discount: number
  discountUnit: 'amount' | 'percent'
  discountAmount: number
  taxable: number
  vatRate: number
  vat: number
  giftCardSales: number
  total: number
  giftCardRedeemed: number
  amountPaid: number
  amountCredited: number
  cashRefunded: number
  giftCardRefunded: number
  netTotal: number
  netAmountPaid: number
  netGiftCardRedeemed: number
  refundDue: number
  balanceDue: number
}

/** One row of the invoice's payments ledger, oldest first. */
export interface InvoicePayment {
  recordedBy: string | null
  id: string
  amount: number
  /** Null only on legacy rows imported without a recorded method. */
  paymentType: PaymentType | null
  paidAt: string
  /** The pickup this was taken at, when it was taken at one. */
  orderId: string | null
  /** The branch whose drawer it went into. */
  branchId?: string | null
  branchName?: string | null
}

/** Shape of GET /invoices/:id. */
export interface InvoiceDetail extends ReadinessFields {
  packages?: Array<{ id: string; name: string; price: number }>
  /** A repair is billed on its own invoice, separate from the sale. */
  kind?: 'sale' | 'repair'
  documentKind?: 'tax_invoice' | 'redemption_receipt'
  issuingBranchName?: string | null
  createdBy: string | null
  collectionMethod: 'delivery' | 'pickup'
  id: string
  invoiceNumber: number
  /** Server-set creation moment, as an ISO datetime with the time of day. */
  date: string
  /** The promised delivery date, editable on the form. Null when none was promised. */
  targetDate: string | null
  createdAt: string
  branchName: string | null
  /** Named directly only on a retail sale; a tailoring invoice leaves it null. */
  buyer: InvoiceParty | null
  paymentStatus: PaymentStatus
  /** The most recent payment's method, if anything has been paid. */
  paymentMethod: PaymentType | null
  /** Goods receipt, separate from money: every order collected. */
  collected: boolean
  /** Tailoring garments only, excluding retail products and gift cards. */
  orderCount: number
  collectedOrderCount: number
  /**
   * Latest collection across the invoice's tailoring lines, as an ISO
   * datetime. Null until the first order is collected.
   */
  lastCollectedAt: string | null
  lines: InvoiceLine[]
  redemptions: InvoiceRedemption[]
  payments: InvoicePayment[]
  hasAdjustments: boolean
  totals: InvoiceTotals
}
