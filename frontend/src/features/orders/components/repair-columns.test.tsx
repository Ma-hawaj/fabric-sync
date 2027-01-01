import { fireEvent, render, screen } from '@testing-library/react'
import { flexRender } from '@tanstack/react-table'
import { describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { getRepairColumns } from './repair-columns'
import type { RepairListItem } from '../types/orders'

vi.mock('@tanstack/react-router', () => ({
  // Keeps the props the menu puts on its link, the menuitem role included.
  Link: ({
    to,
    params: _params,
    ...props
  }: ComponentProps<'a'> & { to: string; params?: unknown }) => (
    <a href={to} {...props} />
  ),
}))

const repair = {
  id: 'repair-1',
  orderId: 'order-1',
  orderNumber: 7,
  productItemId: null,
  invoiceId: 'invoice-1',
  repairInvoiceId: 'invoice-2',
  customerId: 'customer-1',
  customerName: 'Ahmed',
  status: 'open',
} as RepairListItem

async function openMenu(overrides: Partial<RepairListItem> = {}) {
  const noop = vi.fn()
  const actions = getRepairColumns({
    onManageOrder: noop,
    onNotify: noop,
    onReceive: noop,
    onPrintInvoice: noop,
    onPrintSlip: noop,
    onSetStatus: noop,
  }).find((column) => column.id === 'actions')
  render(
    <>
      {flexRender(actions?.cell, {
        row: { original: { ...repair, ...overrides } },
      } as never)}
    </>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
  await screen.findByRole('menu')
  return screen.getAllByRole('menuitem').map((item) => item.textContent)
}

describe('repair row actions', () => {
  it('links a tailored garment to its order', async () => {
    const items = await openMenu()
    expect(items).toContain('Manage Order')
    expect(items).toContain('View Order')
    expect(items).not.toContain('View Sale Invoice')
  })

  it('links a premade item to its sale, since it has no order', async () => {
    const items = await openMenu({
      orderId: null,
      orderNumber: null,
      productItemId: 'item-1',
    })
    expect(items).not.toContain('Manage Order')
    expect(items).not.toContain('View Order')
    expect(items).toContain('View Sale Invoice')
    // The work on the repair is the same either way.
    expect(items).toContain('Start Work')
    expect(items).toContain('Mark Collected')
    expect(items).toContain('Cancel Repair')
  })
})
