import { describe, expect, it } from 'vitest'
import type { OrderStage } from '@/features/order-stages/types/order-stage'
import { editableStages, stagesForUser } from './user-stages'

const stage = (
  id: string,
  sortOrder: number,
  workerIds: string[],
  isActive = true,
): OrderStage => ({
  id,
  name: id,
  sortOrder,
  requiresDelivery: false,
  customerMilestone: false,
  isActive,
  workerIds,
})

const stages = [
  stage('stitching', 3, ['u1', 'u2']),
  stage('cutting', 1, ['u1']),
  stage('ironing', 5, []),
  stage('old', 9, ['u1'], false),
  stage('older', 10, [], false),
]

describe('stagesForUser', () => {
  it('lists the stages a person is on, in checklist order', () => {
    expect(stagesForUser(stages, 'u1').map((s) => s.id)).toEqual([
      'cutting',
      'stitching',
      'old',
    ])
    expect(stagesForUser(stages, 'u3')).toEqual([])
  })
})

describe('editableStages', () => {
  it('offers active stages plus retired ones the person is still on', () => {
    expect(editableStages(stages, 'u1').map((s) => s.id)).toEqual([
      'cutting',
      'stitching',
      'ironing',
      'old',
    ])
    expect(editableStages(stages, 'u2').map((s) => s.id)).toEqual([
      'cutting',
      'stitching',
      'ironing',
    ])
  })
})
