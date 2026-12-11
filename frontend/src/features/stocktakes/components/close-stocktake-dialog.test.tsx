import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StocktakePreview } from '../types/stocktake'
import { ConfirmSummary, applyLabel } from './close-stocktake-dialog'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

afterEach(cleanup)

const PREVIEW: StocktakePreview = {
  countedItems: 40,
  changingItems: 6,
  movedItems: 3,
  belowZeroItems: 0,
  tooLargeItems: 0,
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

  it('asks for a recount before confirming', () => {
    summary({ ...PREVIEW, belowZeroItems: 2 })
    expect(screen.getByRole('alert').textContent).toMatch(
      /2 items need recounting first/,
    )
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
