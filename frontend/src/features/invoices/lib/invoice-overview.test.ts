import { describe, expect, it } from 'vitest'
import type { InvoiceDetail } from '../types/invoice-detail'
import {
  garmentProgress,
  groupLines,
  invoiceHeadline,
  nextStep,
} from './invoice-overview'

function detail(values: object = {}, totals: object = {}): InvoiceDetail {
  return {
    orderCount: 3,
    collectedOrderCount: 0,
    readyOrderCount: 0,
    pendingOrderCount: 3,
    readinessStatus: 'in_progress',
    collected: false,
    collectionMethod: 'pickup',
    branchName: 'Riffa',
    targetDate: '2026-12-28',
    paymentStatus: 'partial',
    buyer: null,
    lines: [],
    totals: { balanceDue: 0, refundDue: 0, ...totals },
    ...values,
  } as unknown as InvoiceDetail
}

const done = { collected: true, collectedOrderCount: 3 }
const retail = { orderCount: 0, readinessStatus: 'not_applicable' }

describe('invoiceHeadline and nextStep', () => {
  it.each([
    [detail(), 'In production', 'ready'],
    [
      detail({ readinessStatus: 'partially_ready' }),
      'Partially ready',
      'ready',
    ],
    [detail({ readinessStatus: 'ready' }), 'Ready for pickup', 'collect'],
    [
      detail({ readinessStatus: 'ready', collectionMethod: 'delivery' }),
      'Ready for delivery',
      'collect',
    ],
    [detail(done), 'Collected and paid', null],
    [detail(done, { balanceDue: 5 }), 'Collected, balance due', null],
    [detail(done, { refundDue: 5 }), 'Collected, refund due', null],
    // Every order is vacuously collected when there are none.
    [detail({ ...retail, collected: true }), 'Partially paid', null],
  ])('reads %#: %s', (invoice, label, step) => {
    expect(invoiceHeadline(invoice).label).toBe(label)
    expect(nextStep(invoice)).toBe(step)
  })
})

describe('garmentProgress', () => {
  it('counts ready garments and names the pickup branch and date', () => {
    expect(garmentProgress(detail({ readyOrderCount: 1 }))).toEqual({
      title: '1 of 3 garments ready',
      description: 'Pickup at Riffa, due Dec 28, 2026',
      total: 3,
      done: 1,
    })
  })

  it('counts collected garments apart from the ready ones', () => {
    const progress = garmentProgress(
      detail({ collectedOrderCount: 1, readyOrderCount: 1 }),
    )
    expect(progress?.title).toBe('1 of 3 garments collected, 1 ready')
    expect(progress?.done).toBe(2)
  })

  it('has nothing to show for a sale without garments', () => {
    expect(garmentProgress(detail(retail))).toBeNull()
  })
})

describe('groupLines', () => {
  const khalid = { name: 'Khalid', mobileNo: '1', customerNumber: 6 }
  const omar = { name: 'Omar', mobileNo: '1', customerNumber: 7 }

  it('groups by person, with unnamed items last', () => {
    const groups = groupLines(
      detail({
        lines: [
          { description: 'Shemagh', customer: null },
          { description: 'A', customer: khalid },
          { description: 'B', customer: omar },
          { description: 'C', customer: khalid },
        ],
      }),
    )
    expect(
      groups.map((group) => [
        group.customer?.name,
        group.lines.map((line) => line.description),
      ]),
    ).toEqual([
      ['Khalid', ['A', 'C']],
      ['Omar', ['B']],
      [undefined, ['Shemagh']],
    ])
  })

  it('gives a retail buyer their unnamed items', () => {
    const groups = groupLines(
      detail({
        buyer: khalid,
        lines: [{ description: 'Shemagh', customer: null }],
      }),
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].customer).toEqual(khalid)
  })
})
