import type { BranchDayReport, DayClosure } from './types/branch-closing'

const NO_TAKINGS = {
  invoicePayments: 0,
  repairPayments: 0,
  refunds: 0,
  net: 0,
  expenses: 0,
}

/** An open day: 20 in the drawer, 52 net cash taken, 2.5 spent from it. */
export function reportFixture(
  overrides: Partial<BranchDayReport> = {},
): BranchDayReport {
  return {
    branchId: '00000000-0000-4000-8000-000000000001',
    branchName: 'Main Branch',
    date: '2026-12-20',
    businessDate: '2026-12-20',
    timezone: 'Asia/Bahrain',
    generatedAt: '2026-12-20T18:00:00Z',
    fingerprint: 'fingerprint-1',
    opening: {
      id: 'opening-1',
      amount: 20,
      notes: '',
      supersedesId: null,
      recordedAt: '2026-12-20T05:00:00Z',
      recordedBy: 'staff-1',
    },
    carriedCash: null,
    expenses: [
      {
        id: 'expense-1',
        amount: 2.5,
        paymentType: 'cash',
        reason: '=Delivery',
        paidTo: 'Driver',
        reference: '',
        recordedAt: '2026-12-20T09:00:00Z',
        recordedBy: 'staff-1',
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
      },
    ],
    summary: {
      invoiceCount: 1,
      invoiceTotal: 110,
      taxableAmount: 100,
      vatAmount: 10,
      giftCardSales: 0,
      credits: 5,
      giftCardRedemptions: 0,
      giftCardRefunds: 0,
      unknownMethodCount: 0,
    },
    tenders: [
      {
        method: 'cash',
        invoicePayments: 50,
        repairPayments: 7,
        refunds: 5,
        net: 52,
        expenses: 2.5,
      },
      { ...NO_TAKINGS, method: 'benefit' },
      { ...NO_TAKINGS, method: 'card' },
      { ...NO_TAKINGS, method: 'coupon', invoicePayments: 10, net: 10 },
    ],
    activity: [
      {
        id: 'payment-1',
        invoiceId: 'invoice-1',
        invoiceNumber: 12,
        invoiceKind: 'repair',
        // 00:30 the same day in Bahrain, still the day before in UTC.
        occurredAt: '2026-12-19T21:30:00Z',
        kind: 'payment',
        method: 'cash',
        amount: 7,
      },
    ],
    closure: null,
    laterChanges: [],
    revisedComparison: null,
    reopened: [],
    unclosedDates: [],
    ...overrides,
  }
}

export function closureFixture(
  overrides: Partial<DayClosure> = {},
): DayClosure {
  return {
    id: 'closure-1',
    late: false,
    closedAt: '2026-12-20T18:00:00Z',
    closedBy: 'staff-1',
    counts: {
      cashAdded: 0,
      cashRemoved: 0,
      removalReference: '',
      actualCash: 69,
      actualBenefit: 0,
      actualCard: 0,
      notes: 'Half a dinar short',
    },
    comparison: {
      matched: false,
      lines: [
        {
          method: 'cash',
          recorded: 52,
          expected: 69.5,
          actual: 69,
          difference: -0.5,
        },
      ],
    },
    reopenedAt: null,
    reopenedBy: null,
    reopenReason: null,
    ...overrides,
  }
}
