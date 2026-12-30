import type { AsyncComboboxOption } from '@/lib/async-combobox'
import type { SoldProduct } from '../types/orders'

/**
 * Whether a sold product can join this customer's visit. A sale that names
 * nobody can; one that names people must name this customer.
 */
export function soldTo(product: SoldProduct, customerId: string): boolean {
  return (
    product.customers.length === 0 ||
    product.customers.some((customer) => customer.customerId === customerId)
  )
}

/**
 * A sold product in a repair picker. `taken` pieces are already on this visit;
 * once none are left the row stays visible but can't be chosen, and neither can
 * a sale to somebody other than the visit's `customerId`.
 */
export function soldProductOption(
  product: SoldProduct,
  taken = 0,
  customerId?: string,
): AsyncComboboxOption {
  const left = product.available - taken
  const otherCustomer = customerId !== undefined && !soldTo(product, customerId)
  const who =
    product.customers.map((c) => `${c.name} · ${c.mobileNo}`).join(', ') ||
    'Walk-in'
  return {
    value: product.id,
    label: `${product.productName} · INV-${product.invoiceNumber} · ${who}`,
    disabled: otherCustomer || left <= 0,
    hint: otherCustomer
      ? 'Another customer'
      : left <= 0
        ? 'None left to repair'
        : left > 1
          ? `${left} pieces`
          : undefined,
  }
}
