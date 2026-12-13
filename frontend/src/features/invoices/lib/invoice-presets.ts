import type { PresetRule, TablePreset } from '@/lib/table-presets'

/**
 * The Invoices page's quick filters: the money ones. What a customer owes is
 * the invoice's, so these live here rather than on Orders. Both count sale
 * and repair invoices alike, oldest sale first.
 */

export type InvoicePresetId = 'unpaid' | 'ready-owing'

const owing: PresetRule = {
  id: 'paymentStatus',
  value: ['unpaid', 'partial'],
  variant: 'multiSelect',
  operator: 'inArray',
}

export const INVOICE_PRESETS: (TablePreset & { id: InvoicePresetId })[] = [
  {
    // Anything still owed on, whatever state the garments are in: partly
    // paid counts, and so does an invoice handed over on credit.
    id: 'unpaid',
    label: 'Unpaid',
    tone: 'warning',
    rules: () => [owing],
    sort: [{ id: 'date', desc: false }],
  },
  {
    // Something is waiting at the counter and the balance isn't settled: the
    // invoices to chase when the customer comes in.
    id: 'ready-owing',
    label: 'Ready, owes money',
    tone: 'neutral',
    rules: () => [
      {
        id: 'readinessStatus',
        value: ['ready', 'partially_ready'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
      owing,
    ],
    sort: [{ id: 'date', desc: false }],
  },
]
