import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { printHtmlDocument } from '@/lib/print-document'
import { PrintLabelsDialog } from './print-labels-dialog'
import type { LabelItem } from './print-labels-dialog'

vi.mock('@/lib/print-document', () => ({
  printHtmlDocument: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const cufflinks: LabelItem = {
  id: 'p-1',
  name: 'Gold Cufflinks',
  sku: 'CL-1',
  detail: 'BHD 12.500',
}

function open(
  items: LabelItem[],
  saveSku?: (item: LabelItem, sku: string) => Promise<void>,
) {
  const onOpenChange = vi.fn()
  render(
    <PrintLabelsDialog
      title="Print product label"
      items={items}
      onOpenChange={onOpenChange}
      skuPrefix="P"
      saveSku={saveSku}
    />,
  )
  return { onOpenChange }
}

describe('PrintLabelsDialog', () => {
  it('prints the requested copies and closes', async () => {
    const { onOpenChange } = open([cufflinks])

    fireEvent.change(screen.getByLabelText('Copies'), {
      target: { value: '3' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Print 3 labels' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    const [source, label] = vi.mocked(printHtmlDocument).mock.calls[0]
    expect(label).toBe('labels')
    const html = typeof source === 'string' ? source : await source()
    expect(html.match(/class="page"/g)).toHaveLength(3)
    expect(html).toContain('CL-1')
  })

  it('generates and saves a SKU for an item without one', async () => {
    const saveSku = vi.fn().mockResolvedValue(undefined)
    open([{ ...cufflinks, sku: null }], saveSku)

    const print = screen.getByRole('button', { name: /print/i })
    expect(print.hasAttribute('disabled')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Generate SKU' }))

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Print 1 label' }),
      ).toBeTruthy(),
    )
    expect(saveSku).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p-1' }),
      expect.stringMatching(/^P\d{8}$/),
    )
    expect(screen.queryByRole('button', { name: 'Generate SKU' })).toBeNull()
  })

  it('only reports a missing SKU to someone who cannot edit', () => {
    open([{ ...cufflinks, sku: null }])

    expect(screen.queryByRole('button', { name: /generate/i })).toBeNull()
    expect(screen.getByText(/ask someone who can edit/i)).toBeTruthy()
  })

  it('explains a SKU a barcode cannot carry and offers QR instead', () => {
    open([{ ...cufflinks, sku: 'قماش-1' }])

    expect(screen.getByRole('alert').textContent).toMatch(
      /can't go in a barcode.*QR code instead/,
    )

    fireEvent.click(screen.getByRole('radio', { name: 'QR code' }))

    expect(screen.queryByRole('alert')).toBeNull()
    expect(
      screen
        .getByRole('button', { name: 'Print 1 label' })
        .hasAttribute('disabled'),
    ).toBe(false)
  })

  it('counts labels across several items', () => {
    open([cufflinks, { ...cufflinks, id: 'p-2', sku: 'TB-22' }])

    fireEvent.change(screen.getByLabelText('Copies of each'), {
      target: { value: '2' },
    })

    expect(screen.getByRole('button', { name: 'Print 4 labels' })).toBeTruthy()
  })
})
