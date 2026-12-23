import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { CountSaves } from '../lib/count-saves'
import type { CountWritten } from '../lib/count-saves'
import type { SaveCountInput, SheetRow } from '../types/stocktake'
import { CountCell } from './count-cell'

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
    lineVersion: null,
    ...overrides,
  }
}

/** A refetched row holding `quantity` (or no count) at line `version`. */
function counted(
  quantity: number | null,
  version: number,
  by = 'Huda',
): SheetRow {
  return sheetRow({
    countedQuantity: quantity,
    countStatus: quantity === null ? 'uncounted' : 'short',
    countedByName: quantity === null ? null : by,
    lineVersion: version,
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * A sheet's store whose requests answer with increasing line versions, like
 * the server: the first save is version 1, the next 2, and so on.
 */
function setup() {
  let version = 0
  const save = vi.fn(
    (_input: SaveCountInput): Promise<CountWritten | undefined> =>
      Promise.resolve({ lineVersion: ++version }),
  )
  const clear = vi.fn((_item: unknown): Promise<CountWritten | undefined> =>
    Promise.resolve({ lineVersion: ++version }),
  )
  const saves = new CountSaves()
  saves.runner = { save, clear }
  return { saves, save, clear }
}

const input = () => screen.getByLabelText<HTMLInputElement>('Count for Linen')
const flush = () => act(async () => {})

describe('CountCell', () => {
  it('saves on Enter and moves to the next row', () => {
    const { saves, save } = setup()
    render(
      <>
        <CountCell row={sheetRow()} saves={saves} readOnly={false} />
        <CountCell
          row={sheetRow({ itemId: 'mat-2', name: 'Cotton' })}
          saves={saves}
          readOnly={false}
        />
      </>,
    )
    fireEvent.change(input(), { target: { value: '18.5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(save).toHaveBeenCalledWith({
      itemKind: 'material',
      itemId: 'mat-1',
      countedQuantity: 18.5,
    })
    expect(document.activeElement).toBe(
      screen.getByLabelText('Count for Cotton'),
    )
    // The blur that moving focus causes doesn't save it a second time.
    fireEvent.blur(input())
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('refuses an invalid count without saving', () => {
    const { saves, save } = setup()
    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    input().focus()
    fireEvent.change(input(), { target: { value: '-2' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/zero or more/i)
    expect(document.activeElement).toBe(input())
  })

  it('reverts on Escape and never saves an unchanged count', () => {
    const { saves, save } = setup()
    render(<CountCell row={counted(7, 3)} saves={saves} readOnly={false} />)
    expect(input().value).toBe('7')
    fireEvent.change(input(), { target: { value: '9' } })
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(input().value).toBe('7')
    fireEvent.blur(input())
    // Emptying a counted cell puts the count back rather than saving zero.
    fireEvent.change(input(), { target: { value: '' } })
    fireEvent.blur(input())
    expect(input().value).toBe('7')
    expect(save).not.toHaveBeenCalled()
  })

  it('shows the server refusing a count', async () => {
    const { saves, save } = setup()
    save.mockRejectedValueOnce(
      new ApiError('this stocktake is already confirmed', 409),
    )
    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.blur(input())
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /already confirmed/,
    )
    expect([...saves.getUnsaved().values()]).toEqual([
      { name: 'Linen', text: '3' },
    ])
  })

  it('clears a saved count', async () => {
    const { saves, clear } = setup()
    render(<CountCell row={counted(4, 1)} saves={saves} readOnly={false} />)
    fireEvent.click(screen.getByLabelText('Clear count for Linen'))
    expect(clear).toHaveBeenCalledWith({
      itemKind: 'material',
      itemId: 'mat-1',
    })
    expect(input().value).toBe('')
    await flush()
    // The progress indicator goes once the clear is answered.
    expect(screen.queryByLabelText('Saving')).toBeNull()
  })

  it('is plain text once the stocktake is closed', () => {
    const { saves } = setup()
    render(
      <CountCell
        row={sheetRow({ countedQuantity: 4.5 })}
        saves={saves}
        readOnly
      />,
    )
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('4.5')).toBeTruthy()
  })

  it('saves an unchanged count on Enter, as a recount', () => {
    const { saves, save } = setup()
    render(<CountCell row={counted(5, 2)} saves={saves} readOnly={false} />)
    fireEvent.blur(input())
    expect(save).not.toHaveBeenCalled()
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("follows someone else's count unless an edit is unsaved", () => {
    const { saves } = setup()
    const { rerender } = render(
      <CountCell row={sheetRow()} saves={saves} readOnly={false} />,
    )
    rerender(<CountCell row={counted(8, 4)} saves={saves} readOnly={false} />)
    expect(input().value).toBe('8')
    fireEvent.change(input(), { target: { value: '6' } })
    rerender(<CountCell row={counted(9, 5)} saves={saves} readOnly={false} />)
    expect(input().value).toBe('6')
    expect(screen.getByRole('status').textContent).toMatch(/Huda saved 9/)
    // Esc takes theirs.
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(input().value).toBe('9')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('sends one save at a time per cell, the latest last', async () => {
    const { saves, save } = setup()
    const first = deferred<CountWritten>()
    save.mockReturnValueOnce(first.promise)
    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    fireEvent.change(input(), { target: { value: '4' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(save).toHaveBeenCalledTimes(1)
    await act(async () => first.resolve({ lineVersion: 10 }))
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1][0].countedQuantity).toBe(4)
  })

  it('keeps saves in order and failures with their own count across a remount', async () => {
    // A row leaves the page (paging, filtering) with a save in flight and
    // comes back: a count typed then still waits for the first.
    const { saves, save } = setup()
    const first = deferred<CountWritten>()
    save.mockReturnValueOnce(first.promise)
    const view = render(
      <CountCell row={sheetRow()} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    view.unmount()

    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    // The remounted cell shows what is being saved.
    expect(input().value).toBe('3')
    expect(screen.getByLabelText('Saving')).toBeTruthy()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    fireEvent.change(input(), { target: { value: '4' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(save).toHaveBeenCalledTimes(1)

    // The first succeeding doesn't clear the second's failure.
    await act(async () => first.resolve({ lineVersion: 1 }))
    await flush()
    expect(save).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('alert').textContent).toMatch(/Could not save/)
    expect([...saves.getUnsaved().values()]).toEqual([
      { name: 'Linen', text: '4' },
    ])
  })

  it('lets a later save resolve an earlier failure, not the reverse', async () => {
    const { saves, save } = setup()
    const first = deferred<CountWritten>()
    save.mockReturnValueOnce(first.promise)
    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    fireEvent.change(input(), { target: { value: '4' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await act(async () => first.reject(new ApiError('Could not save', 500)))
    await flush()
    expect(save).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(saves.getUnsaved().size).toBe(0)
  })

  it('tells a later clear by someone else from a never-counted item', async () => {
    const { saves } = setup()
    const { rerender } = render(
      <CountCell row={sheetRow()} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    // A read from before our save (no count yet) is stale.
    rerender(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    expect(input().value).toBe('5')
    // Someone else's clear after it is not.
    rerender(
      <CountCell row={counted(null, 7)} saves={saves} readOnly={false} />,
    )
    expect(input().value).toBe('')
  })

  it('ignores a stale row after our save was acknowledged', async () => {
    const { saves } = setup()
    const { rerender } = render(
      <CountCell row={counted(2, 0)} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    // Our save (version 1) refetched…
    rerender(<CountCell row={counted(5, 1)} saves={saves} readOnly={false} />)
    expect(input().value).toBe('5')
    // …then another query's cached row from before it.
    rerender(<CountCell row={counted(2, 0)} saves={saves} readOnly={false} />)
    expect(input().value).toBe('5')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('keeps an edit typed after a save when that save comes back', async () => {
    const { saves } = setup()
    const { rerender } = render(
      <CountCell row={sheetRow()} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    fireEvent.change(input(), { target: { value: '6' } })
    rerender(<CountCell row={counted(5, 1)} saves={saves} readOnly={false} />)
    expect(input().value).toBe('6')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('defers a row that arrives while its own save is in flight', async () => {
    const { saves, save } = setup()
    const pending = deferred<CountWritten>()
    save.mockReturnValueOnce(pending.promise)
    const { rerender } = render(
      <CountCell row={counted(2, 0)} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    // Someone else's count lands before ours is answered…
    rerender(<CountCell row={counted(9, 4)} saves={saves} readOnly={false} />)
    expect(input().value).toBe('5')
    // …and ours, answered after it, is the newer one.
    await act(async () => pending.resolve({ lineVersion: 5 }))
    expect(input().value).toBe('5')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it("tells another counter's later save of the same value from ours", async () => {
    const { saves } = setup()
    const { rerender } = render(
      <CountCell row={sheetRow()} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    rerender(
      <CountCell row={counted(5, 8, 'Ali')} saves={saves} readOnly={false} />,
    )
    // Theirs, newer than ours: the cell follows it, no conflict to show.
    fireEvent.change(input(), { target: { value: '6' } })
    rerender(
      <CountCell row={counted(7, 9, 'Ali')} saves={saves} readOnly={false} />,
    )
    expect(screen.getByRole('status').textContent).toMatch(/Ali saved 7/)
  })

  it('saves a second Enter of the same count while the first is in flight', async () => {
    const { saves, save } = setup()
    const first = deferred<CountWritten>()
    save.mockReturnValueOnce(first.promise)
    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    fireEvent.blur(input())
    fireEvent.keyDown(input(), { key: 'Enter' })
    await act(async () => first.resolve({ lineVersion: 1 }))
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('shows the pending count on Esc and does not save the old one on blur', async () => {
    const { saves, save } = setup()
    const first = deferred<CountWritten>()
    save.mockReturnValueOnce(first.promise)
    render(<CountCell row={counted(2, 0)} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    fireEvent.change(input(), { target: { value: '8' } })
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(input().value).toBe('5')
    fireEvent.blur(input())
    await act(async () => first.resolve({ lineVersion: 1 }))
    fireEvent.blur(input())
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('reports a failed save until it is discarded', async () => {
    const { saves, save } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    expect(saves.getUnsaved().size).toBe(1)
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(saves.getUnsaved().size).toBe(0)
    expect(input().value).toBe('')
  })

  it('settles a failed count when it is cleared', async () => {
    const { saves, save, clear } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    render(<CountCell row={counted(4, 1)} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    expect(saves.getUnsaved().size).toBe(1)
    fireEvent.click(screen.getByLabelText('Clear count for Linen'))
    await flush()
    expect(clear).toHaveBeenCalledTimes(1)
    expect(saves.getUnsaved().size).toBe(0)
    expect(input().value).toBe('')
  })

  it('restores a failed count when the row comes back', async () => {
    const { saves, save } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    const view = render(
      <CountCell row={sheetRow()} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    view.unmount()
    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    expect(input().value).toBe('3')
    expect(screen.getByRole('alert').textContent).toMatch(/Could not save/)
  })

  it('restores the pending retry, not the older failure, on remount', async () => {
    const { saves, save } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    const retry = deferred<CountWritten>()
    save.mockReturnValueOnce(retry.promise)
    const view = render(
      <CountCell row={sheetRow()} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    fireEvent.change(input(), { target: { value: '4' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    view.unmount()
    render(<CountCell row={sheetRow()} saves={saves} readOnly={false} />)
    expect(input().value).toBe('4')
    // Leaving the field doesn't queue the older count behind the retry.
    fireEvent.blur(input())
    await act(async () => retry.resolve({ lineVersion: 1 }))
    expect(save).toHaveBeenCalledTimes(2)
    expect(saves.getUnsaved().size).toBe(0)
  })

  it('sends a return to the old count typed while another is pending', async () => {
    const { saves, save } = setup()
    const first = deferred<CountWritten>()
    save.mockReturnValueOnce(first.promise)
    render(<CountCell row={counted(2, 0)} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    fireEvent.change(input(), { target: { value: '2' } })
    fireEvent.blur(input())
    await act(async () => first.resolve({ lineVersion: 1 }))
    await flush()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1][0].countedQuantity).toBe(2)
  })

  it('keeps a failed count when clearing fails too', async () => {
    const { saves, save, clear } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    clear.mockRejectedValueOnce(new ApiError('Could not clear', 500))
    render(<CountCell row={counted(4, 1)} saves={saves} readOnly={false} />)
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    fireEvent.click(screen.getByLabelText('Clear count for Linen'))
    await flush()
    expect(saves.getUnsaved().size).toBe(1)
    expect(input().value).toBe('3')
  })

  it("doesn't fall back to our older count after seeing a newer one", async () => {
    const { saves } = setup()
    const { rerender } = render(
      <CountCell row={sheetRow()} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '5' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    rerender(
      <CountCell row={counted(7, 9, 'Ali')} saves={saves} readOnly={false} />,
    )
    await flush()
    expect(input().value).toBe('7')
    // A cached row with our own, older save.
    rerender(<CountCell row={counted(5, 1)} saves={saves} readOnly={false} />)
    await flush()
    expect(input().value).toBe('7')
    fireEvent.change(input(), { target: { value: '6' } })
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(input().value).toBe('7')
  })

  it('restores a failed count when a clear fails after a remount', async () => {
    const { saves, save, clear } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    const clearing = deferred<CountWritten>()
    clear.mockReturnValueOnce(clearing.promise)
    const view = render(
      <CountCell row={counted(4, 1)} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    fireEvent.click(screen.getByLabelText('Clear count for Linen'))
    view.unmount()
    render(<CountCell row={counted(4, 1)} saves={saves} readOnly={false} />)
    expect(input().value).toBe('')
    await act(async () => clearing.reject(new ApiError('Could not clear', 500)))
    await flush()
    expect(input().value).toBe('3')
    expect(saves.getUnsaved().size).toBe(1)
    // Enter retries the failed count.
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ countedQuantity: 3 }),
    )
    expect(saves.getUnsaved().size).toBe(0)
  })

  it("keeps a restored failed count over another counter's clear that landed meanwhile", async () => {
    const { saves, save, clear } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    const clearing = deferred<CountWritten>()
    clear.mockReturnValueOnce(clearing.promise)
    const view = render(
      <CountCell row={counted(4, 1)} saves={saves} readOnly={false} />,
    )
    fireEvent.change(input(), { target: { value: '3' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    fireEvent.click(screen.getByLabelText('Clear count for Linen'))
    view.unmount()
    const { rerender } = render(
      <CountCell row={counted(4, 1)} saves={saves} readOnly={false} />,
    )
    // Salim clears it while our clear is still pending.
    rerender(
      <CountCell row={counted(null, 5)} saves={saves} readOnly={false} />,
    )
    await act(async () => clearing.reject(new ApiError('Could not clear', 500)))
    await flush()
    expect(input().value).toBe('3')
    expect(screen.getByRole('status').textContent).toMatch(/saved no count/)
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ countedQuantity: 3 }),
    )
    expect(saves.getUnsaved().size).toBe(0)
  })

  it('keeps a failed same-quantity recount over a clear that landed meanwhile', async () => {
    const { saves, save, clear } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    const clearing = deferred<CountWritten>()
    clear.mockReturnValueOnce(clearing.promise)
    const view = render(
      <CountCell row={counted(3, 1)} saves={saves} readOnly={false} />,
    )
    // A recount that finds the same 3 fails to save.
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    expect(saves.getUnsaved().size).toBe(1)
    fireEvent.click(screen.getByLabelText('Clear count for Linen'))
    view.unmount()
    const { rerender } = render(
      <CountCell row={counted(3, 1)} saves={saves} readOnly={false} />,
    )
    rerender(
      <CountCell row={counted(null, 5)} saves={saves} readOnly={false} />,
    )
    await act(async () => clearing.reject(new ApiError('Could not clear', 500)))
    await flush()
    expect(input().value).toBe('3')
    expect(screen.getByRole('status').textContent).toMatch(/saved no count/)
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ countedQuantity: 3 }),
    )
    expect(saves.getUnsaved().size).toBe(0)
  })

  it('keeps a failed same-quantity recount when someone else clears it', async () => {
    const { saves, save } = setup()
    save.mockRejectedValueOnce(new ApiError('Could not save', 500))
    const { rerender } = render(
      <CountCell row={counted(3, 1)} saves={saves} readOnly={false} />,
    )
    fireEvent.keyDown(input(), { key: 'Enter' })
    await flush()
    rerender(
      <CountCell row={counted(null, 5)} saves={saves} readOnly={false} />,
    )
    expect(input().value).toBe('3')
    expect(screen.getByRole('status').textContent).toMatch(/saved no count/)
  })
})
