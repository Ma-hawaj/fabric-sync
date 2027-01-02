import { describe, expect, it } from 'vitest'
import { getOrderColumns } from '../components/order-columns'
import { ORDER_EXPORT_COLUMNS, orderExportSheet } from './order-export'
import type { Order } from '../types/orders'

const ORDER = {
  orderNumber: 7,
  invoiceNumber: 42,
  invoiceDate: new Date(2026, 6, 1, 18, 30),
  targetDate: '2026-07-20',
  customerNumber: 23,
  customerName: 'Abdullah',
  customerMobile: '+97333112233',
  materialSource: 'customer',
  materialAmount: 3.5,
  price: 45,
  status: 'ready',
  collectionMethod: 'delivery',
  outcome: 'active',
  currentStage: 'Stitching',
  stages: [
    {
      name: 'Cutting',
      sortOrder: 1,
      applicable: true,
      status: 'done',
      assigneeName: 'Ali',
    },
    {
      name: 'Stitching',
      sortOrder: 2,
      applicable: true,
      status: 'pending',
      assigneeName: 'Omar',
    },
  ],
  repairs: [],
  invoiceBalanceDue: 12,
  invoicePaymentStatus: 'partial',
  invoicePaymentMethod: null,
} as unknown as Order

describe('orderExportSheet', () => {
  it('writes only the picked columns, in the declared order', () => {
    const sheet = orderExportSheet(
      [ORDER],
      ['balanceDue', 'stageAssignee', 'orderNumber', 'stage', 'targetDate'],
    )
    expect(sheet.columns.map((column) => column.header)).toEqual([
      'Order',
      'Promised',
      'Stage',
      'Assigned to',
      'Invoice balance due',
    ])
    expect(sheet.rows).toEqual([
      ['ORD-7', new Date(2026, 6, 20), 'Stitching', 'Omar', 12],
    ])
  })

  it('writes the words staff read rather than stored values', () => {
    expect(
      orderExportSheet(
        [ORDER],
        [
          'invoiceNumber',
          'outcome',
          'customerNumber',
          'materialSource',
          'status',
          'invoicePaymentStatus',
          'paymentMethod',
        ],
      ).rows[0],
    ).toEqual([
      'INV-42',
      'Active',
      'C-23',
      'Customer',
      'Ready for delivery',
      'Partial',
      null,
    ])
  })

  it('writes the sheet status only while it matters', () => {
    const sheets = (
      [
        { status: 'pending', sheetStatus: 'not_printed' },
        { status: 'pending', sheetStatus: 'changed' },
        { status: 'pending', sheetStatus: 'dismissed' },
        { status: 'pending', sheetStatus: 'not_needed' },
        { status: 'pending', sheetStatus: 'printed' },
        { status: 'collected', sheetStatus: 'not_printed' },
      ] as const
    ).map((state) => ({ ...ORDER, ...state }))
    expect(orderExportSheet(sheets, ['sheetStatus']).rows).toEqual([
      ['Not printed'],
      ['Changed since print'],
      ['No reprint needed'],
      ['No sheet needed'],
      ['Printed'],
      [null],
    ])
  })

  it('offers every column of the table that holds data', () => {
    const noop = () => {}
    const table = getOrderColumns([], [], [], [], noop).map((column) =>
      'id' in column ? column.id : column.accessorKey,
    )
    const ids = ORDER_EXPORT_COLUMNS.map((column) => column.id)
    expect(table.filter((id) => !ids.includes(id))).toEqual([
      'search',
      'next',
      'actions',
    ])
    expect(new Set(ids).size).toBe(ids.length)
  })
})
