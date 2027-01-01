import { describe, expect, it } from 'vitest'
import { getInvoiceColumns } from '../components/invoice-columns'
import { INVOICE_EXPORT_COLUMNS, invoiceExportSheet } from './invoice-export'
import type { Invoice } from '../types/invoices'

const INVOICE = {
  kind: 'repair',
  invoiceNumber: 5,
  date: '2026-10-17T10:00:00Z',
  createdBy: 'u1',
  customers: [
    { name: 'Ahmed', mobileNo: '+97333112233', customerNumber: 3 },
    { name: 'Omar', mobileNo: '+97333445566', customerNumber: null },
  ],
  materials: ['Cotton', 'Linen'],
  orderCount: 3,
  collectedOrderCount: 1,
  readinessStatus: 'not_applicable',
  collectionMethod: 'pickup',
  paymentStatus: 'paid',
  paymentMethod: 'benefit',
  totalPrice: 90,
} as unknown as Invoice

const context = { staffName: (id: string) => `Staff ${id}` }

describe('invoiceExportSheet', () => {
  it('keeps an invoice on one row, joining its customers', () => {
    const sheet = invoiceExportSheet(
      [INVOICE],
      [
        'invoiceNumber',
        'kind',
        'createdBy',
        'customerNumber',
        'customerName',
        'customerMobile',
        'materials',
        'readinessStatus',
        'orderCount',
        'collected',
        'paymentStatus',
        'paymentMethod',
        'totalPrice',
      ],
      context,
    )
    expect(sheet.rows).toEqual([
      [
        'REP-5',
        'Repair',
        'Staff u1',
        'C-3',
        'Ahmed, Omar',
        '+97333112233, +97333445566',
        'Cotton, Linen',
        null,
        3,
        1,
        'Paid',
        'Benefit',
        90,
      ],
    ])
  })

  it('names a sale with no customer as the table does', () => {
    const sheet = invoiceExportSheet(
      [{ ...INVOICE, customers: [], createdBy: null }],
      ['createdBy', 'customerName', 'customerMobile'],
      context,
    )
    expect(sheet.rows).toEqual([[null, 'Walk-in customer', '']])
  })

  it('offers every column of the table that holds data', () => {
    const noop = () => {}
    const table = getInvoiceColumns(
      [],
      [],
      [],
      noop,
      noop,
      noop,
      noop,
      noop,
    ).map((column) => ('id' in column ? column.id : column.accessorKey))
    const ids = INVOICE_EXPORT_COLUMNS.map((column) => column.id)
    expect(table.filter((id) => !ids.includes(id))).toEqual([
      'search',
      'expand',
      'actions',
    ])
    expect(new Set(ids).size).toBe(ids.length)
  })
})
