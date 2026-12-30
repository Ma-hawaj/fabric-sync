import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import type { Product } from '@/features/products/types/product'
import { ScanBar } from './scan-bar'

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const added = { ok: true, item: 'Cufflinks', detail: 'Quantity 1' } as const
const product = { id: 'p-1', name: 'Cufflinks', sku: 'CL-1' } as Product

function scan(value: string) {
  const input = screen.getByLabelText('Scan item')
  fireEvent.change(input, { target: { value } })
  fireEvent.keyDown(input, { key: 'Enter' })
  return input as HTMLInputElement
}

describe('ScanBar', () => {
  it('looks up the code on Enter and hands over the match', async () => {
    const lookup = vi.fn().mockResolvedValue({ kind: 'product', product })
    const onMatch = vi.fn().mockReturnValue(added)
    render(<ScanBar onMatch={onMatch} lookup={lookup} />)

    const input = scan('CL-1')

    expect(lookup).toHaveBeenCalledWith('CL-1')
    // Cleared for the next scan before the lookup finishes.
    expect(input.value).toBe('')
    await waitFor(() =>
      expect(onMatch).toHaveBeenCalledWith(
        { kind: 'product', product },
        'order',
      ),
    )
  })

  it('never submits a surrounding form', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault())
    const lookup = vi.fn().mockResolvedValue({ kind: 'none', code: 'X' })
    render(
      <form onSubmit={onSubmit}>
        <ScanBar onMatch={vi.fn()} lookup={lookup} />
      </form>,
    )

    scan('X')

    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('says when nothing or more than one item has the code', async () => {
    const lookup = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'none', code: 'X' })
      .mockResolvedValueOnce({ kind: 'ambiguous', code: 'Y' })
    const onMatch = vi.fn().mockReturnValue(added)
    render(<ScanBar onMatch={onMatch} lookup={lookup} />)

    scan('X')
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'No product or fabric has the code "X".',
      ),
    )
    scan('Y')
    await waitFor(() =>
      expect(vi.mocked(toast.error).mock.calls.at(-1)?.[0]).toMatch(
        /more than one item has the code "Y"/i,
      ),
    )
    expect(onMatch).not.toHaveBeenCalled()
  })

  it('raises a scan that could not be added, not only on the bar', async () => {
    const lookup = vi.fn().mockResolvedValue({ kind: 'product', product })
    const message = 'Cufflinks is out of stock.'
    render(<ScanBar onMatch={() => ({ ok: false, message })} lookup={lookup} />)

    scan('CL-1')

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))
    expect(screen.getByRole('status').textContent).toBe(message)
  })

  it('ignores an empty Enter', () => {
    const lookup = vi.fn()
    render(<ScanBar onMatch={vi.fn()} lookup={lookup} />)

    scan('   ')

    expect(lookup).not.toHaveBeenCalled()
  })

  it('sends fabric to an order unless staff choose to sell it alone', async () => {
    const match = { kind: 'material', material: { id: 'm-1' } }
    const lookup = vi.fn().mockResolvedValue(match)
    const onMatch = vi.fn().mockReturnValue(added)
    render(<ScanBar onMatch={onMatch} lookup={lookup} />)

    scan('F-1')
    await waitFor(() => expect(onMatch).toHaveBeenCalledWith(match, 'order'))

    fireEvent.click(screen.getByRole('radio', { name: 'Fabric only' }))
    // The next scan must land in the box, not press the option again.
    expect(document.activeElement).toBe(screen.getByLabelText('Scan item'))
    scan('F-1')
    await waitFor(() => expect(onMatch).toHaveBeenLastCalledWith(match, 'sale'))
  })

  it('offers the camera', () => {
    render(<ScanBar onMatch={vi.fn()} lookup={vi.fn()} />)

    expect(
      screen.getByRole('button', { name: 'Scan with camera' }),
    ).toBeTruthy()
  })
})
