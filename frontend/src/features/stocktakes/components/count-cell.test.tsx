import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type { SheetRow } from '../types/stocktake'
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
    save: vi.fn().mockResolvedValue({}),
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
      () => new Promise<void>((resolve) => (finish = resolve)),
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
      () => new Promise<void>((resolve) => (finish = resolve)),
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
    // Enter now doesn't send 4 again, and never resends 3.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(handlers.save).toHaveBeenCalledTimes(2)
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
})
