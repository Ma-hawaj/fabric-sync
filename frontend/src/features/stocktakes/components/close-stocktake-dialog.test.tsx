import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countMutationKey } from '../hooks/use-stocktake-mutations'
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
vi.mock('../hooks/use-stocktake-mutations', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCloseStocktake: () => ({ mutateAsync: vi.fn() }),
}))

afterEach(cleanup)

const PREVIEW: StocktakePreview = {
  countedItems: 40,
  uncountedItems: 10,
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

  function confirmButton(
    state: Record<string, unknown>,
    client = new QueryClient(),
  ) {
    previewState.value = {
      data: PREVIEW,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
      ...state,
    }
    render(
      <QueryClientProvider client={client}>
        <CloseStocktakeDialog
          stocktake={stocktake}
          action="confirm"
          onOpenChange={vi.fn()}
        />
      </QueryClientProvider>,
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

  it('waits for a count still saving after staff left the sheet', async () => {
    const client = new QueryClient()
    let finish = () => {}
    const answered = new Promise<void>((resolve) => (finish = resolve))
    const saving = client
      .getMutationCache()
      .build(client, {
        mutationKey: countMutationKey('st-1'),
        mutationFn: () => answered,
      })
      .execute(undefined)
    const button = confirmButton({}, client)
    expect(button.disabled).toBe(true)
    await act(async () => {
      finish()
      await saving
    })
    await waitFor(() => expect(button.disabled).toBe(false))
  })

  it('counts what is left uncounted from the fresh preview', () => {
    // The page still says 40 of 50; since then two items joined the catalog
    // and one more count was saved.
    confirmButton({
      data: { ...PREVIEW, countedItems: 41, uncountedItems: 11 },
    })
    expect(screen.getByText(/^11 items were not counted/)).toBeTruthy()
  })

  it('stays blocked while items need recounting', () => {
    expect(
      confirmButton({ data: { ...PREVIEW, belowZeroItems: 1 } }).disabled,
    ).toBe(true)
  })
})
