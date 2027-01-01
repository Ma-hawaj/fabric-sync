import { describe, expect, it } from 'vitest'
import { stageOrdersSearch } from './stage-orders'
import type { OrderStage } from '../types/order-stage'

const stage = (name: string, sortOrder: number, rest = {}) =>
  ({
    id: name,
    name,
    sortOrder,
    isActive: true,
    requiresDelivery: false,
    ...rest,
  }) as OrderStage

const retired = stage('Old', 1, { isActive: false })
const delivery = stage('Delivery', 2, { requiresDelivery: true })
const cutting = stage('Cutting', 3)
const sewing = stage('Cut,Sew', 4)
const stages = [sewing, cutting, delivery, retired]

describe('stageOrdersSearch', () => {
  it('includes untouched orders at the stage every order starts at', () => {
    expect(stageOrdersSearch(cutting, stages)).toEqual({
      stage: 'Not started,Cutting',
    })
  })

  it('matches only the stage itself anywhere else', () => {
    expect(stageOrdersSearch(sewing, stages)).toEqual({ stage: 'Cut%2CSew' })
    expect(stageOrdersSearch(retired, stages)).toEqual({ stage: 'Old' })
    expect(stageOrdersSearch(delivery, stages)).toEqual({ stage: 'Delivery' })
  })
})
