import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Stocktake, StocktakePreview } from '../types/stocktake'
import {
  CloseStocktakeDialog,
  ConfirmSummary,
  applyLabel,
} from './close-stocktake-dialog'

const previewState = vi.hoisted(() => ({
  value: {},
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('../hooks/use-stocktakes', () => ({
  useStocktakePreview: () => previewState.value,
}))
vi.mock('../hooks/use-stocktake-mutations', () => ({
  useCloseStocktake: () => ({ mutateAsync: vi.fn() }),
}))

afterEach(cleanup)

const PREVIEW: StocktakePreview = {
  countedItems: 40,
  changingItems: 6,
  movedItems: 3,
  belowZeroItems: 0,
  tooLargeItems: 0,
  recountItems: [],
  materialChange: -4.5,
  productChange: 2,
}

function summary(
  preview: StocktakePreview | undefined,
  extra: Partial<Parameters<typeof ConfirmSummary>[0]> = {},
) {
  return render(
    <ConfirmSummary
      preview={preview}
      isLoading={false}
      isError={false}
      onRetry={vi.fn()}
      {...extra}
    />,
  )
}

describe('ConfirmSummary', () => {
  it('says how much will change and which counts moved since counting', () => {
    const review = vi.fn()
    summary(PREVIEW, { onReviewMoved: review })
    expect(
      screen.getByText(
        /6 items will change stock \(−4\.5 fabric, \+2 products\)/,
      ),
    ).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(
      /3 counted items had stock sold, received or moved after they were counted/,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Review them' }))
    expect(review).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says when nothing will change and nothing moved', () => {
    summary({
      ...PREVIEW,
      changingItems: 0,
      movedItems: 0,
      materialChange: 0,
      productChange: 0,
    })
    expect(screen.getByText(/Every count matches/)).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('asks for a recount before confirming, naming the items', () => {
    summary({
      ...PREVIEW,
      belowZeroItems: 12,
      recountItems: ['Linen 1', 'Silk 4'],
    })
    const alert = screen.getByRole('alert').textContent
    expect(alert).toMatch(/12 items need recounting first/)
    expect(alert).toMatch(/Linen 1, Silk 4 and 10 more/)
  })

  it('reports a failed check with a retry', () => {
    const retry = vi.fn()
    summary(undefined, { isError: true, onRetry: retry })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalled()
  })
})

describe('applyLabel', () => {
  it('names how many changes the button applies', () => {
    expect(applyLabel(undefined)).toBe('Apply counts')
    expect(applyLabel(PREVIEW)).toBe('Apply 6 changes')
    expect(applyLabel({ ...PREVIEW, changingItems: 1 })).toBe('Apply 1 change')
    expect(applyLabel({ ...PREVIEW, changingItems: 0 })).toBe(
      'Confirm, no changes',
    )
  })
})

describe('CloseStocktakeDialog', () => {
  const stocktake = {
    id: 'st-1',
    location: 'Main Store',
    note: null,
    sheetItems: 50,
    countedItems: 40,
  } as Stocktake

  function confirmButton(state: Record<string, unknown>) {
    previewState.value = {
      data: PREVIEW,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
      ...state,
    }
    render(
      <CloseStocktakeDialog
        stocktake={stocktake}
        action="confirm"
        onOpenChange={vi.fn()}
      />,
    )
    return screen.getByRole<HTMLButtonElement>('button', {
      name: /^Apply|^Confirm/,
    })
  }

  it('confirms with a fresh preview', () => {
    expect(confirmButton({}).disabled).toBe(false)
    expect(screen.getByRole('button', { name: 'Apply 6 changes' })).toBeTruthy()
  })

  it('waits while an earlier preview is being refreshed', () => {
    const button = confirmButton({ isFetching: true })
    expect(button.disabled).toBe(true)
    expect(screen.getByText(/Checking what will change/)).toBeTruthy()
  })

  it('stays blocked when the refresh failed, even with an earlier answer', () => {
    expect(confirmButton({ isError: true }).disabled).toBe(true)
  })

  it('stays blocked while items need recounting', () => {
    expect(
      confirmButton({ data: { ...PREVIEW, belowZeroItems: 1 } }).disabled,
    ).toBe(true)
  })
})
