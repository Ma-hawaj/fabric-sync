export interface ClosingActivity {
  id: string
  invoiceId: string
  invoiceNumber: number
  invoiceKind: 'sale' | 'repair'
  occurredAt: string
  kind: 'sale' | 'credit' | 'payment' | 'refund' | 'gift_card_redemption'
  /** Null for sales and credits, and for a payment with no recorded method. */
  method: string | null
  amount: number
}

export interface Opening {
  id: string
  amount: number
  notes: string
  /** Set when this replaced an earlier amount. */
  supersedesId: string | null
  recordedAt: string
  recordedBy: string
}

export type ExpenseMethod = 'cash' | 'benefit' | 'card'

export interface BranchExpense {
  id: string
  amount: number
  paymentType: ExpenseMethod
  reason: string
  paidTo: string
  reference: string
  recordedAt: string
  recordedBy: string
  voidedAt: string | null
  voidedBy: string | null
  voidReason: string | null
}

export interface Tender {
  method: string
  invoicePayments: number
  repairPayments: number
  refunds: number
  net: number
  expenses: number
}

export interface ClosingCounts {
  cashAdded: number
  cashRemoved: number
  removalReference: string
  actualCash: number
  actualBenefit: number
  actualCard: number
  notes: string
}

export interface ComparisonLine {
  method: string
  recorded: number
  expected: number
  actual: number
  difference: number
}

export interface ClosingComparison {
  matched: boolean
  lines: ComparisonLine[]
}

export interface DayClosure {
  id: string
  late: boolean
  closedAt: string
  closedBy: string
  counts: ClosingCounts
  comparison: ClosingComparison
  reopenedAt: string | null
  reopenedBy: string | null
  reopenReason: string | null
}

/** Shape of GET /branch-closing: one branch on one business day. */
export interface BranchDayReport {
  branchId: string
  branchName: string
  date: string
  /** Today at the business. */
  businessDate: string
  timezone: string
  generatedAt: string
  /** Names these figures; closing is refused if they have changed since. */
  fingerprint: string
  opening: Opening | null
  /** What the last closing left in the drawer; null when a day between wasn't closed. */
  carriedCash: { date: string; amount: number } | null
  expenses: BranchExpense[]
  summary: {
    invoiceCount: number
    invoiceTotal: number
    taxableAmount: number
    vatAmount: number
    giftCardSales: number
    credits: number
    giftCardRedemptions: number
    giftCardRefunds: number
    unknownMethodCount: number
  }
  tenders: Tender[]
  activity: ClosingActivity[]
  closure: DayClosure | null
  /** Recorded, corrected or removed since the day was closed. */
  laterChanges: {
    before: ClosingActivity | null
    after: ClosingActivity | null
  }[]
  /** Only when those changes alter what the count should have been. */
  revisedComparison: ClosingComparison | null
  reopened: DayClosure[]
  unclosedDates: string[]
}

/** Shape of GET /branch-closing/status: whether the branch can trade now. */
export interface BranchDayStatus {
  branchId: string
  branchName: string
  date: string
  requireOpening: boolean
  openingRecorded: boolean
  closed: boolean
}
