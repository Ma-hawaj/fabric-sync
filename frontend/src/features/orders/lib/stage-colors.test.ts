import { describe, expect, it } from 'vitest'

import { stageColor } from './stage-colors'

const stages = [
  { name: 'Cutting', sortOrder: 2, isActive: true },
  { name: 'Order cutting', sortOrder: 1, isActive: true },
  { name: 'Retired', sortOrder: 3, isActive: false },
  ...['A', 'B', 'C', 'D', 'E'].map((name, index) => ({
    name,
    sortOrder: 10 + index,
    isActive: true,
  })),
]

describe('stage colours', () => {
  it('colours stages by their place in the active checklist', () => {
    expect(stageColor('Order cutting', stages).dot).toBe('bg-stage-1')
    expect(stageColor('Cutting', stages).dot).toBe('bg-stage-2')
    expect(stageColor('A', stages).dot).toBe('bg-stage-3')
  })

  it('cycles the palette past six stages', () => {
    // Seventh active stage wraps round to the first colour.
    expect(stageColor('E', stages).dot).toBe('bg-stage-1')
  })

  it('keeps the house colours either side of the checklist', () => {
    expect(stageColor('Completed', stages).badge).toContain('text-success')
    expect(stageColor('Not started', stages).badge).toContain(
      'text-muted-foreground',
    )
    expect(stageColor('Cancelled', stages).badge).toContain(
      'text-muted-foreground',
    )
    expect(stageColor('Retired', stages).badge).toContain(
      'text-muted-foreground',
    )
  })
})
