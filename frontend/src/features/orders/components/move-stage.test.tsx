import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Button } from '@/components/ui/button'
import { MoveStageMenu, useStageMove } from './move-stage'
import { currentQuestion } from '../lib/order-sheets'
import type { Order } from '../types/orders'

const { mutateAsync } = vi.hoisted(() => ({ mutateAsync: vi.fn() }))
vi.mock('../hooks/use-move-order', () => ({
  useMoveOrder: () => ({ mutateAsync, isPending: false }),
}))
vi.mock('@/features/order-stages/hooks/use-order-stages', () => ({
  useOrderStages: () => ({ data: [] }),
}))
vi.mock('sonner', () => ({ toast: { promise: vi.fn() } }))

const order = {
  id: 'order-1',
  orderNumber: 7,
  outcome: 'active',
  status: 'pending',
  stages: ['Cutting', 'Stitching', 'Finishing', 'Ironing'].map(
    (name, index) => ({
      stageId: name,
      name,
      sortOrder: index,
      requiresDelivery: false,
      applicable: true,
      status: index === 0 ? 'done' : 'pending',
    }),
  ),
} as unknown as Order

function Harness({ moved }: { moved: Order }) {
  const move = useStageMove(moved)
  return (
    <>
      <MoveStageMenu order={moved} move={move} trigger={<Button />}>
        Move
      </MoveStageMenu>
      {move.confirmDialog}
    </>
  )
}

async function choose(name: RegExp, moved = order) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness moved={moved} />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Move' }))
  fireEvent.click(await screen.findByRole('menuitem', { name }))
}

beforeEach(() => {
  mutateAsync.mockReset()
  mutateAsync.mockResolvedValue(order)
})

describe('MoveStageMenu', () => {
  it('moves several stages ahead in one click', async () => {
    await choose(/^Ironing.*Marks Stitching and Finishing done/)
    expect(mutateAsync).toHaveBeenCalledTimes(1)
    expect(mutateAsync).toHaveBeenCalledWith({
      orderId: 'order-1',
      stageId: 'Ironing',
      reopen: false,
    })
  })

  it('finishes every stage', async () => {
    await choose(/^All stages done/)
    expect(mutateAsync).toHaveBeenCalledWith({
      orderId: 'order-1',
      stageId: null,
      reopen: false,
    })
  })

  it('asks before moving back, but not about the sheet', async () => {
    await choose(/^Cutting.*Reopens Cutting/, {
      ...order,
      sheetStatus: 'not_printed',
    })
    const confirm = await screen.findByRole('button', { name: 'Move Back' })
    expect(mutateAsync).not.toHaveBeenCalled()
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        orderId: 'order-1',
        stageId: 'Cutting',
        reopen: true,
      }),
    )
    expect(currentQuestion()).toBeNull()
  })

  it('warns about a missing sheet when a move back completes stages too', async () => {
    const recorded = ['pending', 'pending', 'done', 'pending'] as const
    await choose(/^Finishing.*Marks.*Reopens Finishing/, {
      ...order,
      sheetStatus: 'not_printed',
      stages: order.stages.map((stage, index) => ({
        ...stage,
        status: recorded[index],
      })),
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Move Back' }))
    expect(currentQuestion()?.kind).toBe('warn')
    expect(mutateAsync).not.toHaveBeenCalled()
  })
})
