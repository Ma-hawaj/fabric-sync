import type {
  GiftCardRedemptionDraft,
  InvoiceGiftCardDraft,
  InvoiceCustomerDraft,
  InvoiceOrderDraft,
  InvoiceProductDraft,
  NumberInput,
} from '../types/invoice-form'

export function numberOrZero(value: NumberInput): number {
  return value === '' ? 0 : value
}

// Each garment carries its calculated preview; an incomplete price counts
// as zero in the summary and prevents submission.
// A packaged thobe adds nothing itself: its package's price covers it.
export function computeOrderLineTotal(order: InvoiceOrderDraft): number {
  if (order.packageKey) return 0
  return typeof order.price === 'number' && order.price > 0 ? order.price : 0
}

export function computePackageTotal(
  packages: ReadonlyArray<{ price: number }>,
): number {
  return Math.round(packages.reduce((sum, p) => sum + p.price, 0) * 100) / 100
}

export function computeOrderUrgentCharge(order: InvoiceOrderDraft): number {
  if (!order.isUrgent) return 0
  const charge = order.urgentCharge
  return typeof charge === 'number' && Number.isFinite(charge) && charge > 0
    ? Math.round(charge * 100) / 100
    : 0
}

export function computeUrgentCharges(
  customers: InvoiceCustomerDraft[],
): number {
  return (
    Math.round(
      customers.reduce(
        (sum, customer) =>
          sum +
          customer.orders.reduce(
            (total, order) => total + computeOrderUrgentCharge(order),
            0,
          ),
        0,
      ) * 100,
    ) / 100
  )
}

// Retail products and direct material sales are priced per unit. Round each
// line before adding it to the invoice, matching the stored backend total.
// The unit price is gross (VAT included), like an order price.
export function computeProductLineTotal(
  line: Pick<InvoiceProductDraft, 'quantity' | 'unitPrice'>,
): number {
  const quantity = typeof line.quantity === 'number' ? line.quantity : 0
  const unitPrice = typeof line.unitPrice === 'number' ? line.unitPrice : 0
  return quantity > 0 && unitPrice > 0
    ? Math.round(quantity * unitPrice * 100) / 100
    : 0
}

// A card is sold at face value — there is nothing to multiply out.
export function computeGiftCardLineTotal(line: InvoiceGiftCardDraft): number {
  return typeof line.amount === 'number' && line.amount > 0 ? line.amount : 0
}

export function computeRedemptionTotal(
  redemption: GiftCardRedemptionDraft,
): number {
  return typeof redemption.amount === 'number' && redemption.amount > 0
    ? redemption.amount
    : 0
}

/** Sum rounded redemption amounts only for cards verified as taxed at issue. */
export function computePrepaidTotal(
  redemptions: GiftCardRedemptionDraft[],
): number {
  return (
    Math.round(
      redemptions.reduce(
        /** Include only the portion whose lookup established prepaid VAT. */
        (sum, line) =>
          sum + (line.taxedAtIssue ? computeRedemptionTotal(line) : 0),
        0,
      ) * 100,
    ) / 100
  )
}

// The net (taxable) part inside a gross figure, and the VAT inside it. The
// VAT is the remainder — gross minus net — so the two always add back to the
// gross the customer was quoted, to the fils.
export function extractNet(gross: number, vatRate: number): number {
  return Math.round((gross / (1 + vatRate)) * 100) / 100
}

export function extractVat(gross: number, vatRate: number): number {
  return Math.round((gross - extractNet(gross, vatRate)) * 100) / 100
}

export interface InvoiceGrossTotals {
  prepaidAmount: number
  /** Everything VAT applies to, as entered gross. */
  grossSubtotal: number
  giftCardSales: number
  discountAmount: number
  /** The discounted gross — what the customer actually owes before tender. */
  gross: number
  taxable: number
  vat: number
  total: number
  redeemed: number
  paid: number
  balanceDue: number
}

function discountOf(
  discountBase: number,
  discount: number,
  discountUnit: 'amount' | 'percent',
): number {
  const raw =
    discountUnit === 'percent' ? discountBase * (discount / 100) : discount
  return Math.max(0, Math.min(Math.round(raw * 100) / 100, discountBase))
}

/**
 * Mirror backend gross pricing for the live preview using the supplied VAT rate.
 * Discounts affect merchandise and urgent charges; only verified prepaid value
 * reduces new VAT. All redeemed credit reduces the balance due, including
 * uninvoiced credit.
 */
export function computeInvoiceTotals(input: {
  vatRate: number
  orderTotal: number
  productTotal: number
  giftCardSales: number
  discount: number
  discountUnit: 'amount' | 'percent'
  deliveryCharge?: number
  urgentCharge?: number
  redeemed: number
  prepaidAmount?: number
  paid: number
}): InvoiceGrossTotals {
  const grossSubtotal =
    Math.round((input.orderTotal + input.productTotal) * 100) / 100
  const urgentCharge = Math.round((input.urgentCharge ?? 0) * 100) / 100
  // Urgent fees are discountable; delivery and voucher funding are not.
  const discountBase = Math.round((grossSubtotal + urgentCharge) * 100) / 100
  const discountAmount = discountOf(
    discountBase,
    input.discount,
    input.discountUnit,
  )
  const deliveryCharge = Math.round((input.deliveryCharge ?? 0) * 100) / 100
  const gross =
    Math.round((discountBase - discountAmount + deliveryCharge) * 100) / 100
  const giftCardSales = Math.round(input.giftCardSales * 100) / 100
  const total = Math.round((gross + giftCardSales) * 100) / 100
  const redeemed = Math.min(input.redeemed, total)
  const prepaidAmount = Math.max(
    0,
    Math.min(input.prepaidAmount ?? 0, redeemed),
  )
  const taxableGross =
    Math.round(Math.max(total - prepaidAmount, 0) * 100) / 100
  const taxable = extractNet(taxableGross, input.vatRate)
  const vat = extractVat(taxableGross, input.vatRate)
  const paid = input.paid
  const balanceDue = Math.max(total - redeemed - paid, 0)

  return {
    prepaidAmount,
    grossSubtotal,
    giftCardSales,
    discountAmount,
    gross,
    taxable,
    vat,
    total,
    redeemed,
    paid,
    balanceDue,
  }
}

export function formatVatPercent(vatRate: number): string {
  return Number((vatRate * 100).toFixed(4)).toString()
}
