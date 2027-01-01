import { invoiceReference } from '@/features/invoices/lib/invoice-reference'
import { paymentTypeLabels } from '@/features/invoices/lib/payment-type-labels'
import { pickedColumnsSheet } from '@/lib/export-columns'
import type { ExportColumn } from '@/lib/export-columns'
import { parseFilterDate } from '@/lib/filter-date'
import type { ExportSheet } from '@/lib/sheet-export'
import {
  collectionStatusLabel,
  currentStageLabel,
  hasActiveRepair,
  nextStage,
  openRepairCount,
} from './order-tracking'
import { sheetStatusLabel } from './order-sheets'
import type { Order } from '../types/orders'

const OUTCOMES: Record<Order['outcome'], string> = {
  active: 'Active',
  cancelled: 'Cancelled',
  returned: 'Returned',
}

const PAYMENT_STATUSES: Record<Order['invoicePaymentStatus'], string> = {
  unpaid: 'Unpaid',
  partial: 'Partial',
  paid: 'Paid',
}

const MATERIAL_SOURCES: Record<Order['materialSource'], string | null> = {
  shop: 'Shop',
  customer: 'Customer',
  unknown: null,
}

/**
 * Every column the orders can be exported with, in file order. An id shared
 * with a table column holds what that column shows. The invoice's money is
 * headed "Invoice …" because it repeats on each of the invoice's orders, so
 * adding the column up would count it more than once.
 */
export const ORDER_EXPORT_COLUMNS: ExportColumn<Order>[] = [
  {
    id: 'orderNumber',
    header: 'Order',
    group: 'Order',
    kind: 'text',
    value: (order) => `ORD-${order.orderNumber}`,
  },
  {
    id: 'invoiceNumber',
    header: 'Invoice',
    group: 'Order',
    kind: 'text',
    value: (order) => invoiceReference('sale', order.invoiceNumber),
  },
  {
    id: 'invoiceDate',
    header: 'Invoice date',
    group: 'Order',
    kind: 'date',
    value: (order) => order.invoiceDate,
  },
  {
    id: 'targetDate',
    header: 'Promised',
    group: 'Order',
    kind: 'date',
    value: (order) => parseFilterDate(order.targetDate ?? undefined),
  },
  {
    id: 'isUrgent',
    header: 'Urgent',
    group: 'Order',
    kind: 'boolean',
    value: (order) => order.isUrgent,
  },
  {
    id: 'outcome',
    header: 'Outcome',
    group: 'Order',
    kind: 'text',
    value: (order) => OUTCOMES[order.outcome],
  },
  {
    id: 'moreDetails',
    header: 'Order notes',
    group: 'Order',
    kind: 'text',
    value: (order) => order.moreDetails,
  },
  {
    id: 'customerNumber',
    header: 'Customer ID',
    group: 'Customer',
    kind: 'text',
    value: (order) => `C-${order.customerNumber}`,
  },
  {
    id: 'customerName',
    header: 'Customer name',
    group: 'Customer',
    kind: 'text',
    value: (order) => order.customerName,
  },
  {
    id: 'customerMobile',
    header: 'Customer mobile',
    group: 'Customer',
    kind: 'text',
    value: (order) => order.customerMobile,
  },
  {
    id: 'customerAddress',
    header: 'Customer address',
    group: 'Customer',
    kind: 'text',
    value: (order) => order.customerAddress,
  },
  {
    id: 'material',
    header: 'Material',
    group: 'Material',
    kind: 'text',
    value: (order) => order.material,
  },
  {
    id: 'materialSku',
    header: 'Material SKU',
    group: 'Material',
    kind: 'text',
    value: (order) => order.materialSku,
  },
  {
    id: 'materialSource',
    header: 'Material from',
    group: 'Material',
    kind: 'text',
    value: (order) => MATERIAL_SOURCES[order.materialSource],
  },
  {
    id: 'materialAmount',
    header: 'Quantity (m)',
    group: 'Material',
    kind: 'number',
    value: (order) => order.materialAmount,
  },
  {
    id: 'stage',
    header: 'Stage',
    group: 'Production',
    kind: 'text',
    value: currentStageLabel,
  },
  {
    id: 'sheetStatus',
    header: 'Sheet',
    group: 'Production',
    kind: 'text',
    value: sheetStatusLabel,
  },
  {
    id: 'stageAssignee',
    header: 'Assigned to',
    group: 'Production',
    kind: 'text',
    value: (order) => nextStage(order)?.assigneeName,
  },
  {
    id: 'productionLocation',
    header: 'Production',
    group: 'Production',
    kind: 'text',
    value: (order) => order.productionLocation,
  },
  {
    id: 'repairs',
    header: 'Open repairs',
    group: 'Production',
    kind: 'number',
    value: openRepairCount,
  },
  {
    id: 'hasActiveRepair',
    header: 'Active repair',
    group: 'Production',
    kind: 'boolean',
    value: hasActiveRepair,
  },
  {
    id: 'status',
    header: 'Collection',
    group: 'Collection',
    kind: 'text',
    value: collectionStatusLabel,
  },
  {
    id: 'receivingLocation',
    header: 'Collection branch',
    group: 'Collection',
    kind: 'text',
    value: (order) => order.receivingLocation,
  },
  {
    id: 'readyAt',
    header: 'Ready since',
    group: 'Collection',
    kind: 'datetime',
    value: (order) => (order.readyAt ? new Date(order.readyAt) : null),
  },
  {
    id: 'collectedAt',
    header: 'Collected at',
    group: 'Collection',
    kind: 'datetime',
    value: (order) => order.collectedAt,
  },
  {
    id: 'price',
    header: 'Price',
    group: 'Money',
    kind: 'money',
    value: (order) => order.price,
  },
  {
    id: 'urgentCharge',
    header: 'Urgent charge',
    group: 'Money',
    kind: 'money',
    value: (order) => order.urgentCharge,
  },
  {
    id: 'invoiceTotalPrice',
    header: 'Invoice total',
    group: 'Money',
    kind: 'money',
    value: (order) => order.invoiceTotalPrice,
  },
  {
    id: 'invoiceAmountPaid',
    header: 'Invoice paid',
    group: 'Money',
    kind: 'money',
    value: (order) => order.invoiceAmountPaid,
  },
  {
    id: 'balanceDue',
    header: 'Invoice balance due',
    group: 'Money',
    kind: 'money',
    value: (order) => order.invoiceBalanceDue,
  },
  {
    id: 'invoicePaymentStatus',
    header: 'Payment status',
    group: 'Money',
    kind: 'text',
    value: (order) => PAYMENT_STATUSES[order.invoicePaymentStatus],
  },
  {
    id: 'paymentMethod',
    header: 'Payment method',
    group: 'Money',
    kind: 'text',
    value: (order) =>
      order.invoicePaymentMethod &&
      paymentTypeLabels[order.invoicePaymentMethod],
  },
]

export function orderExportSheet(
  orders: Order[],
  picked: string[],
): ExportSheet {
  return pickedColumnsSheet(
    'Orders',
    ORDER_EXPORT_COLUMNS,
    picked,
    orders,
    undefined,
  )
}
