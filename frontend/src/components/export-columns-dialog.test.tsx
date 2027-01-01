import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { ExportColumnsDialog } from './export-columns-dialog'

const COLUMNS = [
  { id: 'number', header: 'Order', group: 'Order' },
  { id: 'date', header: 'Date', group: 'Order' },
  { id: 'price', header: 'Price', group: 'Money' },
]

function open(total = 12, onExport = vi.fn().mockResolvedValue(total)) {
  const { unmount } = render(
    <ExportColumnsDialog
      name="orders"
      noun={{ one: 'order', other: 'orders' }}
      columns={COLUMNS}
      // The table also shows columns that can't be exported.
      tableColumns={['number', 'price', 'actions']}
      total={total}
      pending={false}
      onExport={onExport}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  return { onExport, unmount }
}

const checked = () =>
  COLUMNS.filter(
    ({ header }) =>
      screen
        .getByRole('checkbox', { name: header })
        .getAttribute('aria-checked') === 'true',
  ).map(({ id }) => id)

const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }))

describe('ExportColumnsDialog', () => {
  beforeEach(() => localStorage.clear())

  it("starts from the table's columns and exports the picked ones", () => {
    const { onExport } = open()
    expect(screen.getByText(/12 orders matching/)).toBeTruthy()
    expect(checked()).toEqual(['number', 'price'])

    fireEvent.click(screen.getByRole('checkbox', { name: 'Date' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Order' }))
    press('Export Excel')
    expect(onExport).toHaveBeenCalledWith('xlsx', ['price', 'date'])
  })

  it('remembers the last exported choice', async () => {
    const first = open()
    press('Select all')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Price' }))
    press('Export CSV')
    expect(first.onExport).toHaveBeenCalledWith('csv', ['number', 'date'])
    await act(async () => {})
    first.unmount()

    open()
    expect(checked()).toEqual(['number', 'date'])
    press('Same as table')
    expect(checked()).toEqual(['number', 'price'])
  })

  it('keeps the previous choice when an export fails', async () => {
    localStorage.setItem('fabric-sync:export-columns:orders', '["date"]')
    const failed = open(12, vi.fn().mockRejectedValue(new Error('offline')))
    press('Select all')
    press('Export CSV')
    await act(async () => {})
    failed.unmount()

    open()
    expect(checked()).toEqual(['date'])
  })

  it('needs at least one column and one row', () => {
    const { unmount } = open()
    press('Clear')
    const button = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Export Excel' })
    expect(button().disabled).toBe(true)
    press('Select all')
    expect(button().disabled).toBe(false)
    unmount()

    open(0)
    expect(button().disabled).toBe(true)
  })
})
