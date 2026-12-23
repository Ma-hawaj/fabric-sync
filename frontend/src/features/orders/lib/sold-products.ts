import type { AsyncComboboxOption } from '@/lib/async-combobox'
import type { SoldProduct } from '../types/orders'

/**
 * A sold product in a repair picker. `taken` pieces are already on this visit;
 * once none are left the row stays visible but can't be chosen.
 */
export function soldProductOption(
  product: SoldProduct,
  taken = 0,
): AsyncComboboxOption {
  const left = product.available - taken
  const who =
    product.customers.map((c) => `${c.name} · ${c.mobileNo}`).join(', ') ||
    'Walk-in'
  return {
    value: product.id,
    label: `${product.productName} · INV-${product.invoiceNumber} · ${who}`,
    disabled: left <= 0,
    hint:
      left <= 0
        ? 'None left to repair'
        : left > 1
          ? `${left} pieces`
          : undefined,
  }
}
