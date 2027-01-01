import type { PaymentType } from '../types/invoices'

export const paymentTypeLabels: Record<PaymentType, string> = {
  benefit: 'Benefit',
  cash: 'Cash',
  card: 'Card',
  coupon: 'Coupon',
}
