import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type { SaveCountInput, SheetRow } from '../types/stocktake'
import { CountCell } from './count-cell'
import type { CountActions } from './count-cell'

afterEach(cleanup)

function sheetRow(overrides: Partial<SheetRow> = {}): SheetRow {
  return {
    stocktakeId: 'st-1',
    itemKind: 'material',
    itemId: 'mat-1',
    name: 'Linen',
    sku: null,
    family: null,
    unit: 'meters',
    systemQuantity: 20,
    stocked: true,
    countedQuantity: null,
    systemAtCount: null,
    variance: null,
    countStatus: 'uncounted',
    countedAt: null,
    countedByName: null,
    movementsAfter: null,
    movedSinceCount: false,
    expectedQuantity: null,
    adjustment: null,
    ...overrides,
  }
}

function actions(): CountActions & {
  save: ReturnType<typeof vi.fn>
  clear: ReturnType<typeof vi.fn>
} {
  return {
    // Like the real save: resolves with the saved row, whose `countedAt`
    // the fixtures below spell `t<quantity>`.
    save: vi.fn((input: SaveCountInput) =>
      Promise.resolve({ countedAt: `t${input.countedQuantity}` }),
    ),
    clear: vi.fn().mockResolvedValue({}),
  }
}

describe('CountCell', () => {
  it('saves on Enter and moves to the next row', () => {
    const handlers = actions()
    render(
      <>
        <CountCell row={sheetRow()} actions={handlers} readOnly={false} />
        <CountCell
          row={sheetRow({ itemId: 'mat-2', name: 'Cotton' })}
          actions={handlers}
          readOnly={false}
        />
      </>,
    )
    const input = screen.getByLabelText('Count for Linen')
    fireEvent.change(input, { target: { value: '18.5' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(handlers.save).toHaveBeenCalledWith({
      itemKind: 'material',
      itemId: 'mat-1',
      countedQuantity: 18.5,
    })
    expect(document.activeElement).toBe(
      screen.getByLabelText('Count for Cotton'),
    )
    // The blur that moving focus causes doesn't save it a second time.
    fireEvent.blur(input)
    expect(handlers.save).toHaveBeenCalledTimes(1)
  })

  it('refuses an invalid count without saving', () => {
    const handlers = actions()
    render(<CountCell row={sheetRow()} actions={handlers} readOnly={false} />)
    const input = screen.getByLabelText('Count for Linen')
    input.focus()
    fireEvent.change(input, { target: { value: '-2' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(handlers.save).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/zero or more/i)
    expect(document.activeElement).toBe(input)
  })

  it('reverts on Escape and never saves an unchanged count', () => {
    const handlers = actions()
    render(
      <CountCell
        row={sheetRow({ countedQuantity: 7, countStatus: 'short' })}
        actions={handlers}
        readOnly={false}
      />,
    )
    const input = screen.getByLabelText<HTMLInputElement>('Count for Linen')
    expect(input.value).toBe('7')
    fireEvent.change(input, { target: { value: '9' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('7')
    fireEvent.blur(input)
    // Emptying a counted cell puts the count back rather than saving zero.
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(input.value).toBe('7')
    expect(handlers.save).not.toHaveBeenCalled()
  })

  it('shows the server refusing a count', async () => {
    const handlers = actions()
    handlers.save.mockRejectedValueOnce(
      new ApiError('this stocktake is already confirmed', 409),
    )
    render(<CountCell row={sheetRow()} actions={handlers} readOnly={false} />)
    const input = screen.getByLabelText('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.blur(input)
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /already confirmed/,
    )
  })

  it('clears a saved count', () => {
    const handlers = actions()
    const row = sheetRow({ countedQuantity: 4, countStatus: 'short' })
    render(<CountCell row={row} actions={handlers} readOnly={false} />)
    fireEvent.click(screen.getByLabelText('Clear count for Linen'))
    expect(handlers.clear).toHaveBeenCalledWith(row)
  })

  it('is plain text once the stocktake is closed', () => {
    render(
      <CountCell
        row={sheetRow({ countedQuantity: 4.5 })}
        actions={actions()}
        readOnly
      />,
    )
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('4.5')).toBeTruthy()
  })

  it('saves an unchanged count on Enter, as a recount', () => {
    const handlers = actions()
    render(
      <CountCell
        row={sheetRow({ countedQuantity: 5, countStatus: 'short' })}
        actions={handlers}
        readOnly={false}
      />,
    )
    const input = screen.getByLabelText('Count for Linen')
    fireEvent.blur(input)
    expect(handlers.save).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(handlers.save).toHaveBeenCalledWith({
      itemKind: 'material',
      itemId: 'mat-1',
      countedQuantity: 5,
    })
  })

  it("follows someone else's count unless an edit is unsaved", () => {
    const handlers = actions()
    const { rerender } = render(
      <CountCell row={sheetRow()} actions={handlers} readOnly={false} />,
    )
    const input = screen.getByLabelText<HTMLInputElement>('Count for Linen')
    const counted = (value: number) =>
      sheetRow({
        countedQuantity: value,
        countStatus: 'short',
        countedAt: `2026-12-09T10:0${value}:00Z`,
        countedByName: 'Salim',
      })

    // Untouched: the other count replaces the empty draft.
    rerender(<CountCell row={counted(8)} actions={handlers} readOnly={false} />)
    expect(input.value).toBe('8')

    // Mid-edit: the edit stays, and the other count is shown beside it.
    fireEvent.change(input, { target: { value: '12' } })
    rerender(<CountCell row={counted(9)} actions={handlers} readOnly={false} />)
    expect(input.value).toBe('12')
    expect(screen.getByRole('status').textContent).toMatch(/Salim saved 9/)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('9')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('sends one save at a time per cell, the latest last', async () => {
    let finish = () => {}
    const handlers = actions()
    handlers.save.mockImplementationOnce(
      () =>
        new Promise<{ countedAt: string }>(
          (resolve) => (finish = () => resolve({ countedAt: 't3' })),
        ),
    )
    render(<CountCell row={sheetRow()} actions={handlers} readOnly={false} />)
    const input = screen.getByLabelText('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: '4' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(handlers.save).toHaveBeenCalledTimes(1)
    await act(async () => {
      finish()
      await Promise.resolve()
    })
    expect(handlers.save).toHaveBeenCalledTimes(2)
    expect(handlers.save).toHaveBeenLastCalledWith({
      itemKind: 'material',
      itemId: 'mat-1',
      countedQuantity: 4,
    })
  })

  it('keeps a newer count on screen when an earlier one comes back', async () => {
    let finish = () => {}
    const handlers = actions()
    handlers.save.mockImplementationOnce(
      () =>
        new Promise<{ countedAt: string }>(
          (resolve) => (finish = () => resolve({ countedAt: 't3' })),
        ),
    )
    const { rerender } = render(
      <CountCell row={sheetRow()} actions={handlers} readOnly={false} />,
    )
    const input = screen.getByLabelText<HTMLInputElement>('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: '4' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => {
      finish()
      await Promise.resolve()
    })
    // The refetch after save 3 lands while save 4 is the latest sent.
    const saved = (value: number) =>
      sheetRow({ countedQuantity: value, countedAt: `t${value}` })
    rerender(<CountCell row={saved(3)} actions={handlers} readOnly={false} />)
    expect(input.value).toBe('4')
    expect(screen.queryByRole('status')).toBeNull()
    // Enter recounts what's on screen (4), never the earlier 3.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(handlers.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ countedQuantity: 4 }),
    )
    expect(
      handlers.save.mock.calls.filter(
        ([sent]) => (sent as { countedQuantity: number }).countedQuantity === 3,
      ),
    ).toHaveLength(1)
    rerender(<CountCell row={saved(4)} actions={handlers} readOnly={false} />)
    expect(input.value).toBe('4')
  })

  it('scopes a failed save to itself', async () => {
    let fail = (_e: unknown) => {}
    const handlers = actions()
    handlers.save.mockImplementationOnce(
      () => new Promise<void>((_, reject) => (fail = reject)),
    )
    render(<CountCell row={sheetRow()} actions={handlers} readOnly={false} />)
    const input = screen.getByLabelText('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: '4' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => {
      fail(new ApiError('busy', 500))
      await Promise.resolve()
      await Promise.resolve()
    })
    // Save 4 still counts as sent: leaving the field doesn't send it twice.
    fireEvent.blur(input)
    expect(handlers.save).toHaveBeenCalledTimes(2)
    // And its success clears save 3's error.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('stops showing progress once a clear finishes', async () => {
    const handlers = actions()
    render(
      <CountCell
        row={sheetRow({ countedQuantity: 4, countStatus: 'short' })}
        actions={handlers}
        readOnly={false}
      />,
    )
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Clear count for Linen'))
      await Promise.resolve()
    })
    expect(screen.queryByLabelText('Saving')).toBeNull()
  })

  it('keeps an edit typed after a save when that save comes back', async () => {
    const handlers = actions()
    const { rerender } = render(
      <CountCell row={sheetRow()} actions={handlers} readOnly={false} />,
    )
    const input = screen.getByLabelText<HTMLInputElement>('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.blur(input)
    await act(async () => {
      await Promise.resolve()
    })
    fireEvent.change(input, { target: { value: '34' } })
    rerender(
      <CountCell
        row={sheetRow({ countedQuantity: 3, countedAt: 't3' })}
        actions={handlers}
        readOnly={false}
      />,
    )
    expect(input.value).toBe('34')
    expect(screen.queryByRole('status')).toBeNull()
    // And leaving the field saves the newer edit.
    fireEvent.blur(input)
    expect(handlers.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ countedQuantity: 34 }),
    )
  })

  it("shows another counter's count that lands after ours", async () => {
    const handlers = actions()
    const { rerender } = render(
      <CountCell row={sheetRow()} actions={handlers} readOnly={false} />,
    )
    const input = screen.getByLabelText<HTMLInputElement>('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => {
      await Promise.resolve()
    })
    // Our save is done, and the refetch brings Salim's 8, saved after it.
    rerender(
      <CountCell
        row={sheetRow({
          countedQuantity: 8,
          countedAt: 't8',
          countedByName: 'Salim',
        })}
        actions={handlers}
        readOnly={false}
      />,
    )
    expect(screen.getByRole('status').textContent).toMatch(/Salim saved 8/)
    // Enter re-asserts ours.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(handlers.save).toHaveBeenCalledTimes(2)
  })

  it('saves every recount of the same quantity on Enter', async () => {
    const handlers = actions()
    const row = sheetRow({ countedQuantity: 5, countedAt: 't1' })
    const { rerender } = render(
      <CountCell row={row} actions={handlers} readOnly={false} />,
    )
    const input = screen.getByLabelText('Count for Linen')
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => {
      await Promise.resolve()
    })
    rerender(
      <CountCell
        row={{ ...row, countedAt: 't2' }}
        actions={handlers}
        readOnly={false}
      />,
    )
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(handlers.save).toHaveBeenCalledTimes(2)
  })

  it('reports a failed save until it is discarded', async () => {
    const reportUnsaved = vi.fn()
    const handlers = { ...actions(), reportUnsaved }
    handlers.save.mockRejectedValueOnce(new ApiError('busy', 500))
    render(<CountCell row={sheetRow()} actions={handlers} readOnly={false} />)
    const input = screen.getByLabelText('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.blur(input)
    await screen.findByRole('alert')
    expect(reportUnsaved).toHaveBeenLastCalledWith('material:mat-1', {
      name: 'Linen',
      text: '3',
    })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(reportUnsaved).toHaveBeenLastCalledWith('material:mat-1', null)
  })

  it('sends one save when Enter moves focus and blurs the field', async () => {
    const handlers = actions()
    render(
      <>
        <CountCell row={sheetRow()} actions={handlers} readOnly={false} />
        <CountCell
          row={sheetRow({ itemId: 'mat-2', name: 'Cotton' })}
          actions={handlers}
          readOnly={false}
        />
      </>,
    )
    const input = screen.getByLabelText('Count for Linen')
    input.focus()
    fireEvent.change(input, { target: { value: '9' } })
    // The real key handler: focus moves to Cotton, which blurs Linen before
    // React has re-rendered.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(document.activeElement).toBe(
      screen.getByLabelText('Count for Cotton'),
    )
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(handlers.save).toHaveBeenCalledTimes(1)
  })

  it('reconciles a count that arrived while its own save was in flight', async () => {
    let finish = () => {}
    const handlers = actions()
    handlers.save.mockImplementationOnce(
      () =>
        new Promise<{ countedAt: string }>(
          (resolve) =>
            (finish = () => resolve({ countedAt: '2026-12-12T10:00:00Z' })),
        ),
    )
    const { rerender } = render(
      <CountCell row={sheetRow()} actions={handlers} readOnly={false} />,
    )
    const input = screen.getByLabelText<HTMLInputElement>('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.blur(input)
    // Salim's 8, saved after ours, arrives before our save answers.
    rerender(
      <CountCell
        row={sheetRow({
          countedQuantity: 8,
          countedAt: '2026-12-12T10:00:05Z',
          countedByName: 'Salim',
        })}
        actions={handlers}
        readOnly={false}
      />,
    )
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => {
      finish()
      await Promise.resolve()
    })
    expect(screen.getByRole('status').textContent).toMatch(/Salim saved 8/)
  })

  it("tells another counter's later save of the same value from ours", async () => {
    const handlers = actions()
    handlers.save
      .mockResolvedValueOnce({ countedAt: '2026-12-12T10:00:00Z' })
      .mockResolvedValueOnce({ countedAt: '2026-12-12T10:00:01Z' })
    const { rerender } = render(
      <CountCell row={sheetRow()} actions={handlers} readOnly={false} />,
    )
    const input = screen.getByLabelText<HTMLInputElement>('Count for Linen')
    fireEvent.change(input, { target: { value: '3' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.change(input, { target: { value: '4' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    // Salim then saves 3 — the value we sent first — after our 4.
    rerender(
      <CountCell
        row={sheetRow({
          countedQuantity: 3,
          countedAt: '2026-12-12T10:00:09Z',
          countedByName: 'Salim',
        })}
        actions={handlers}
        readOnly={false}
      />,
    )
    expect(input.value).toBe('4')
    expect(screen.getByRole('status').textContent).toMatch(/Salim saved 3/)
  })

  it('settles a failed count when it is cleared', async () => {
    const reportUnsaved = vi.fn()
    const handlers = { ...actions(), reportUnsaved }
    handlers.save.mockRejectedValueOnce(new ApiError('busy', 500))
    render(
      <CountCell
        row={sheetRow({ countedQuantity: 4, countedAt: 't4' })}
        actions={handlers}
        readOnly={false}
      />,
    )
    const input = screen.getByLabelText<HTMLInputElement>('Count for Linen')
    fireEvent.change(input, { target: { value: '6' } })
    fireEvent.blur(input)
    await screen.findByRole('alert')
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Clear count for Linen'))
      await Promise.resolve()
    })
    expect(reportUnsaved).toHaveBeenLastCalledWith('material:mat-1', null)
    expect(input.value).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('restores a failed count the sheet kept while the row was away', () => {
    render(
      <CountCell
        row={sheetRow({ countedQuantity: 4, countedAt: 't4' })}
        actions={{ ...actions(), unsavedDraft: () => '7' }}
        readOnly={false}
      />,
    )
    expect(
      screen.getByLabelText<HTMLInputElement>('Count for Linen').value,
    ).toBe('7')
    expect(screen.getByRole('alert').textContent).toMatch(/did not save/)
  })
})
