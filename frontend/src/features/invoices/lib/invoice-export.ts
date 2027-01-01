import { readinessLabel } from '@/features/notifications/readiness-controls'
import { pickedColumnsSheet } from '@/lib/export-columns'
import type { ExportColumn } from '@/lib/export-columns'
import { parseFilterDate } from '@/lib/filter-date'
import type { ExportSheet } from '@/lib/sheet-export'
import { invoiceReference } from './invoice-reference'
import { paymentTypeLabels } from './payment-type-labels'
import type { Invoice, PaymentStatus } from '../types/invoices'

/** Names the staff member behind an id, for the Created by column. */
export interface InvoiceExportContext {
  staffName: (userId: string) => string
}

const PAYMENT_STATUSES: Record<PaymentStatus, string> = {
  unpaid: 'Unpaid',
  partial: 'Partial',
  paid: 'Paid',
}

/**
 * Every column the invoices can be exported with, in file order. An id shared
 * with a table column holds what that column shows. An invoice stays one row,
 * so several customers or materials share a cell, separated by commas.
 */
export const INVOICE_EXPORT_COLUMNS: ExportColumn<
  Invoice,
  InvoiceExportContext
>[] = [
  {
    id: 'invoiceNumber',
    header: 'Invoice',
    group: 'Invoice',
    kind: 'text',
    value: (invoice) => invoiceReference(invoice.kind, invoice.invoiceNumber),
  },
  {
    id: 'kind',
    header: 'Type',
    group: 'Invoice',
    kind: 'text',
    value: (invoice) => (invoice.kind === 'repair' ? 'Repair' : 'Sale'),
  },
  {
    id: 'date',
    header: 'Date',
    group: 'Invoice',
    kind: 'datetime',
    value: (invoice) => new Date(invoice.date),
  },
  {
    id: 'targetDate',
    header: 'Target date',
    group: 'Invoice',
    kind: 'date',
    value: (invoice) => parseFilterDate(invoice.targetDate ?? undefined),
  },
  {
    id: 'createdBy',
    header: 'Created by',
    group: 'Invoice',
    kind: 'text',
    value: (invoice, { staffName }) =>
      invoice.createdBy && staffName(invoice.createdBy),
  },
  {
    id: 'customerNumber',
    header: 'Customer ID',
    group: 'Customer',
    kind: 'text',
    value: (invoice) =>
      invoice.customers
        .flatMap(({ customerNumber }) =>
          customerNumber == null ? [] : [`C-${customerNumber}`],
        )
        .join(', '),
  },
  {
    id: 'customerName',
    header: 'Customer name',
    group: 'Customer',
    kind: 'text',
    value: (invoice) =>
      invoice.customers.map(({ name }) => name).join(', ') ||
      'Walk-in customer',
  },
  {
    id: 'customerMobile',
    header: 'Customer mobile',
    group: 'Customer',
    kind: 'text',
    value: (invoice) =>
      invoice.customers
        .map(({ mobileNo }) => mobileNo)
        .filter(Boolean)
        .join(', '),
  },
  {
    id: 'itemCount',
    header: 'Items',
    group: 'Items',
    kind: 'number',
    value: (invoice) => invoice.itemCount,
  },
  {
    id: 'materials',
    header: 'Materials',
    group: 'Items',
    kind: 'text',
    value: (invoice) => invoice.materials.join(', '),
  },
  {
    id: 'productionLocations',
    header: 'Production',
    group: 'Items',
    kind: 'text',
    value: (invoice) => invoice.productionLocations.join(', '),
  },
  {
    id: 'readinessStatus',
    header: 'Readiness',
    group: 'Collection',
    kind: 'text',
    value: ({ readinessStatus, collectionMethod }) =>
      !readinessStatus || readinessStatus === 'not_applicable'
        ? null
        : readinessLabel(readinessStatus, collectionMethod),
  },
  {
    id: 'orderCount',
    header: 'Orders',
    group: 'Collection',
    kind: 'number',
    value: (invoice) => invoice.orderCount,
  },
  {
    id: 'collected',
    header: 'Orders collected',
    group: 'Collection',
    kind: 'number',
    value: (invoice) => invoice.collectedOrderCount,
  },
  {
    id: 'lastCollectedAt',
    header: 'Last collected',
    group: 'Collection',
    kind: 'datetime',
    value: (invoice) =>
      invoice.lastCollectedAt ? new Date(invoice.lastCollectedAt) : null,
  },
  {
    id: 'collectionMethod',
    header: 'Collection method',
    group: 'Collection',
    kind: 'text',
    value: (invoice) =>
      invoice.collectionMethod === 'delivery' ? 'Delivery' : 'Pickup',
  },
  {
    id: 'receivingLocation',
    header: 'Collection branch',
    group: 'Collection',
    kind: 'text',
    value: (invoice) => invoice.receivingLocation,
  },
  {
    id: 'paymentStatus',
    header: 'Payment',
    group: 'Money',
    kind: 'text',
    value: (invoice) => PAYMENT_STATUSES[invoice.paymentStatus],
  },
  {
    id: 'paymentMethod',
    header: 'Payment method',
    group: 'Money',
    kind: 'text',
    value: (invoice) =>
      invoice.paymentMethod && paymentTypeLabels[invoice.paymentMethod],
  },
  {
    id: 'salesAmount',
    header: 'Sales excl. VAT',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.salesAmount,
  },
  {
    id: 'totalPrice',
    header: 'Transaction total',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.totalPrice,
  },
  {
    id: 'amountCredited',
    header: 'Credited',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.amountCredited,
  },
  {
    id: 'netTotal',
    header: 'Total after credits',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.netTotal,
  },
  {
    id: 'giftCardRedeemed',
    header: 'Gift card used',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.giftCardRedeemed,
  },
  {
    id: 'amountPaid',
    header: 'Net paid',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.amountPaid,
  },
  {
    id: 'amountRefunded',
    header: 'Refunds',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.amountRefunded,
  },
  {
    id: 'refundDue',
    header: 'Refund due',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.refundDue,
  },
  {
    id: 'balanceDue',
    header: 'Balance',
    group: 'Money',
    kind: 'money',
    value: (invoice) => invoice.balanceDue,
  },
]

export function invoiceExportSheet(
  invoices: Invoice[],
  picked: string[],
  context: InvoiceExportContext,
): ExportSheet {
  return pickedColumnsSheet(
    'Invoices',
    INVOICE_EXPORT_COLUMNS,
    picked,
    invoices,
    context,
  )
}
