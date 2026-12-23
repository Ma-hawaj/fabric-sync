import { describe, expect, it } from 'vitest'
import type { User } from '@/features/users/types/user'
import {
  COMPLETED,
  assignableUsers,
  NOT_STARTED,
  currentStageLabel,
  isRepairFinished,
  isStageLocked,
  lastRecordedStage,
  moveTargets,
  nextStage,
  openRepairCount,
  planStageMove,
  quickDoneBlockedReason,
  repairStatusLabel,
  stageFilterOptions,
  stageLockedReason,
  stageMoveSummary,
  stageStatusLabel,
  stageTimingLabel,
} from './order-tracking'
import type {
  Order,
  OrderRepair,
  OrderStageEntry,
  OrderStageStatus,
} from '../types/orders'

function stage(
  name: string,
  sortOrder: number,
  status: OrderStageStatus,
  overrides: Partial<OrderStageEntry> = {},
): OrderStageEntry {
  return {
    stageId: `stage-${sortOrder}`,
    name,
    sortOrder,
    requiresDelivery: false,
    applicable: true,
    status,
    startedAt: null,
    completedAt: null,
    locationId: null,
    location: null,
    notes: null,
    assigneeId: null,
    assigneeName: null,
    ...overrides,
  }
}

function order(overrides: Partial<Order>): Order {
  return {
    id: 'order-1',
    orderNumber: 7,
    invoiceId: 'invoice-1',
    invoiceNumber: 42,
    invoiceDate: new Date('2026-07-01'),
    measurementId: 'measurement-1',
    customerNumber: 23,
    customerName: 'Abdullah Al-Otaibi',
    customerMobile: '0501234567',
    material: 'Japanese Cotton',
    materialSource: 'shop',
    materialSku: 'JC-001',
    materialAmount: 3.5,
    price: 450,
    isUrgent: false,
    urgentCharge: 0,
    status: 'pending',
    outcome: 'active',
    closureReason: null,
    closedAt: null,
    closedBy: null,
    creditAmount: null,
    retainedCharge: 0,
    restoredMaterialQuantity: 0,
    collectedAt: null,
    thobeType: null,
    fPocket: null,
    sPocket: null,
    collar: null,
    sleeve: null,
    patti: null,
    emd: null,
    moreDetails: null,
    productionLocationId: 'workshop',
    productionLocation: 'Central Workshop',
    productionLocationInferred: false,
    receivingLocationId: 'branch',
    receivingLocation: 'Riyadh Main Branch',
    stages: [],
    currentStage: null,
    repairs: [],
    invoiceTotalPrice: 830,
    invoiceAmountPaid: 0,
    invoicePaymentStatus: 'unpaid',
    invoiceBalanceDue: 830,
    invoiceGiftCardRedeemed: 0,
    invoicePaymentMethod: null,
    ...overrides,
  }
}

function repair(overrides: Partial<OrderRepair>): OrderRepair {
  return {
    id: 'repair-1',
    invoiceId: 'repair-invoice-1',
    invoiceNumber: 2,
    reason: 'Sleeve too long',
    reportedOn: '2026-07-20',
    charge: 0,
    invoiceTotal: 0,
    balanceDue: 0,
    paymentStatus: 'paid',
    status: 'open',
    completedAt: null,
    receivedAt: null,
    fixedMeasurementId: null,
    notes: null,
    ...overrides,
  }
}

const FULL_CHECKLIST = [
  stage('Cutting', 1, 'pending'),
  stage('Sewing', 2, 'pending'),
  stage('Finishing', 3, 'pending'),
  stage('Location delivery', 4, 'pending', { requiresDelivery: true }),
]

describe('currentStageLabel', () => {
  it('reads as not started when nothing has been recorded', () => {
    expect(
      currentStageLabel(
        order({ stages: FULL_CHECKLIST, currentStage: 'Cutting' }),
      ),
    ).toBe(NOT_STARTED)
  })

  it('names the outstanding stage once work has begun', () => {
    const stages = [
      stage('Cutting', 1, 'done'),
      stage('Sewing', 2, 'pending'),
      stage('Finishing', 3, 'pending'),
    ]
    expect(currentStageLabel(order({ stages, currentStage: 'Sewing' }))).toBe(
      'Sewing',
    )
  })

  it('reads as completed once nothing applicable is outstanding', () => {
    const stages = [stage('Cutting', 1, 'done'), stage('Sewing', 2, 'done')]
    expect(currentStageLabel(order({ stages, currentStage: null }))).toBe(
      COMPLETED,
    )
  })

  it('reads as completed when only a non-applicable delivery is left', () => {
    // Produced at the branch the customer collects from, so the delivery stage
    // never applied and the order is finished after Finishing.
    const stages = [
      stage('Cutting', 1, 'done'),
      stage('Sewing', 2, 'done'),
      stage('Finishing', 3, 'done'),
      stage('Location delivery', 4, 'pending', {
        requiresDelivery: true,
        applicable: false,
      }),
    ]
    expect(currentStageLabel(order({ stages, currentStage: null }))).toBe(
      COMPLETED,
    )
  })
})

describe('stageFilterOptions', () => {
  it('lists every stage in checklist order, bracketed by the two derived labels', () => {
    const options = stageFilterOptions([
      order({ stages: FULL_CHECKLIST }),
      order({ id: 'order-2', stages: [stage('Cutting', 1, 'done')] }),
    ])
    expect(options).toEqual([
      NOT_STARTED,
      'Cutting',
      'Sewing',
      'Finishing',
      'Location delivery',
      COMPLETED,
      'Cancelled',
      'Returned',
    ])
  })
})

describe('stageStatusLabel', () => {
  it('calls out a stage that does not apply ahead of its status', () => {
    expect(
      stageStatusLabel(
        stage('Location delivery', 4, 'pending', {
          requiresDelivery: true,
          applicable: false,
        }),
      ),
    ).toBe('Not needed')
  })

  it('labels the recorded states', () => {
    expect(stageStatusLabel(stage('Cutting', 1, 'done'))).toBe('Done')
    expect(stageStatusLabel(stage('Cutting', 1, 'skipped'))).toBe('Skipped')
    expect(stageStatusLabel(stage('Cutting', 1, 'pending'))).toBe('Pending')
  })
})

describe('stageTimingLabel', () => {
  it('is null for a stage nothing has reached yet', () => {
    expect(stageTimingLabel(stage('Finishing', 3, 'pending'))).toBeNull()
  })

  it('shows a waiting-since time for the current stage', () => {
    const label = stageTimingLabel(
      stage('Sewing', 2, 'pending', { startedAt: '2026-07-20T10:00:00Z' }),
    )
    expect(label).toMatch(/^Waiting since/)
  })

  it('shows a start-to-finish range for a recorded stage', () => {
    const label = stageTimingLabel(
      stage('Cutting', 1, 'done', {
        startedAt: '2026-07-20T10:00:00Z',
        completedAt: '2026-07-20T12:30:00Z',
      }),
    )
    expect(label).toMatch(/→/)
    expect(label).not.toMatch(/waiting/i)
  })
})

describe('openRepairCount', () => {
  it('counts only repairs that still need work', () => {
    const repairs = [
      repair({ id: 'a', status: 'open' }),
      repair({ id: 'b', status: 'in_progress' }),
      repair({ id: 'c', status: 'completed' }),
      repair({ id: 'd', status: 'cancelled' }),
      repair({ id: 'e', status: 'received' }),
    ]
    expect(openRepairCount(order({ repairs }))).toBe(2)
  })

  it('is zero for an order that never came back', () => {
    expect(openRepairCount(order({}))).toBe(0)
  })
})

describe('repairStatusLabel', () => {
  it('renders the stored snake_case status readably', () => {
    expect(repairStatusLabel('in_progress')).toBe('In progress')
    expect(repairStatusLabel('open')).toBe('Open')
    expect(repairStatusLabel('received')).toBe('Collected')
  })
})

describe('isRepairFinished', () => {
  it('treats completed, cancelled and received as finished', () => {
    expect(isRepairFinished('completed')).toBe(true)
    expect(isRepairFinished('cancelled')).toBe(true)
    expect(isRepairFinished('received')).toBe(true)
    expect(isRepairFinished('open')).toBe(false)
    expect(isRepairFinished('in_progress')).toBe(false)
  })
})

describe('planStageMove', () => {
  const garment = order({
    stages: [
      stage('Cutting', 1, 'done'),
      stage('Sewing', 2, 'skipped'),
      stage('Finishing', 3, 'pending'),
      stage('Location delivery', 4, 'pending', { requiresDelivery: true }),
      stage('Checking', 5, 'pending'),
    ],
  })
  const names = (stageId: string | null) => {
    const plan = planStageMove(garment, stageId)
    return [plan.complete, plan.reopen].map((list) =>
      list.map((entry) => entry.name),
    )
  }

  it('completes only the pending stages before the target', () => {
    expect(names('stage-5')).toEqual([['Finishing', 'Location delivery'], []])
    expect(names(null)).toEqual([
      ['Finishing', 'Location delivery', 'Checking'],
      [],
    ])
  })

  it('reopens the target and everything recorded after it', () => {
    expect(names('stage-1')).toEqual([[], ['Cutting', 'Sewing']])
  })

  it('leaves stages that do not apply alone', () => {
    const plan = planStageMove(
      order({
        stages: [
          stage('Location delivery', 1, 'pending', { applicable: false }),
          stage('Checking', 2, 'pending'),
        ],
      }),
      null,
    )
    expect(plan.complete.map((entry) => entry.name)).toEqual(['Checking'])
  })

  it('says what will happen, including where a delivery goes', () => {
    expect(stageMoveSummary(planStageMove(garment, 'stage-5'), garment)).toBe(
      'Marks Finishing and Location delivery done. Delivered to Riyadh Main Branch.',
    )
    expect(stageMoveSummary(planStageMove(garment, 'stage-2'), garment)).toBe(
      'Reopens Sewing.',
    )
  })

  it('does not offer retired stages or closed orders', () => {
    const catalog = [{ id: 'stage-2', isActive: false }]
    expect(moveTargets(garment, catalog).map((s) => s.name)).toEqual([
      'Cutting',
      'Finishing',
      'Location delivery',
      'Checking',
    ])
    expect(moveTargets({ ...garment, outcome: 'cancelled' }, [])).toEqual([])
  })
})

describe('stageLockedReason', () => {
  it('is null for the current stage', () => {
    expect(stageLockedReason(FULL_CHECKLIST, 'stage-1')).toBeNull()
    expect(isStageLocked(FULL_CHECKLIST, 'stage-1')).toBe(false)
  })

  it('locks a pending stage behind an earlier pending one', () => {
    expect(stageLockedReason(FULL_CHECKLIST, 'stage-3')).toMatch(/Cutting/)
    expect(isStageLocked(FULL_CHECKLIST, 'stage-3')).toBe(true)
  })

  it('unlocks a stage once its predecessors are done or skipped', () => {
    const stages = [
      stage('Cutting', 1, 'done'),
      stage('Sewing', 2, 'skipped'),
      stage('Finishing', 3, 'pending'),
    ]
    expect(stageLockedReason(stages, 'stage-3')).toBeNull()
  })

  it('locks a recorded stage while a later one is still recorded', () => {
    const stages = [
      stage('Cutting', 1, 'done'),
      stage('Sewing', 2, 'done'),
      stage('Finishing', 3, 'pending'),
    ]
    expect(stageLockedReason(stages, 'stage-1')).toMatch(/Sewing/)
    expect(isStageLocked(stages, 'stage-1')).toBe(true)
  })

  it('leaves the last recorded stage reopenable', () => {
    const stages = [
      stage('Cutting', 1, 'done'),
      stage('Sewing', 2, 'done'),
      stage('Finishing', 3, 'pending'),
    ]
    expect(stageLockedReason(stages, 'stage-2')).toBeNull()
  })

  it('treats a non-applicable delivery as transparent in both directions', () => {
    const stages = [
      stage('Cutting', 1, 'done'),
      stage('Location delivery', 4, 'pending', {
        requiresDelivery: true,
        applicable: false,
      }),
      stage('Finishing', 3, 'pending'),
    ]
    // Finishing waits on Cutting, not on the delivery that never applies.
    expect(stageLockedReason(stages, 'stage-3')).toBeNull()
    // And a non-applicable stage itself is never actionable.
    expect(
      stageLockedReason(
        [stage('Cutting', 1, 'pending'), ...stages.slice(1)],
        'stage-4',
      ),
    ).toBeNull()
  })

  it('is null for an unknown stage', () => {
    expect(stageLockedReason(FULL_CHECKLIST, 'stage-99')).toBeNull()
  })
})

describe('assignableUsers', () => {
  const user = (id: string): User => ({
    id,
    name: id.toUpperCase(),
    email: null,
    avatarUrl: null,
    roles: [],
    groups: [],
  })
  const users = [user('a'), user('b'), user('c')]

  it('offers only the stage staff', () => {
    expect(assignableUsers(users, ['c', 'a'], null).map((u) => u.id)).toEqual([
      'a',
      'c',
    ])
  })

  it('offers nobody when the stage has no staff', () => {
    expect(assignableUsers(users, [], undefined)).toEqual([])
  })

  it('keeps the current assignee even if no longer on the stage', () => {
    expect(assignableUsers(users, ['a'], 'b').map((u) => u.id)).toEqual([
      'a',
      'b',
    ])
  })

  it('ignores staff ids missing from the user directory', () => {
    expect(assignableUsers(users, ['gone'], null)).toEqual([])
  })
})

describe('table stage actions', () => {
  const stages = [
    stage('Cutting', 1, 'done'),
    stage('Delivery', 2, 'pending', {
      applicable: false,
      requiresDelivery: true,
    }),
    stage('Stitching', 3, 'pending'),
    stage('Ironing', 4, 'pending'),
  ]

  it('acts on the first applicable pending stage', () => {
    expect(nextStage(order({ stages }))?.name).toBe('Stitching')
  })

  it('reopens the newest recorded applicable stage', () => {
    const progressed = [stages[0], stages[1], stage('Stitching', 3, 'skipped')]
    expect(lastRecordedStage(order({ stages: progressed }))?.name).toBe(
      'Stitching',
    )
    expect(
      lastRecordedStage(order({ stages: [stage('Cutting', 1, 'pending')] })),
    ).toBeNull()
  })

  it('offers nothing on a finished or closed order', () => {
    expect(nextStage(order({ stages: [stage('Cutting', 1, 'done')] }))).toBe(
      null,
    )
    expect(nextStage(order({ stages, outcome: 'cancelled' }))).toBeNull()
    expect(lastRecordedStage(order({ stages, outcome: 'returned' }))).toBeNull()
  })

  it('blocks a delivery with nowhere to deliver to', () => {
    const delivery = stage('Delivery', 2, 'pending', { requiresDelivery: true })
    expect(
      quickDoneBlockedReason(order({ receivingLocationId: null }), delivery),
    ).toMatch(/receiving branch/i)
    expect(
      quickDoneBlockedReason(order({ receivingLocationId: 'b-1' }), delivery),
    ).toBeNull()
    expect(quickDoneBlockedReason(order({}), stages[2])).toBeNull()
  })
})
