import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { InvoiceActivity } from './invoice-activity'
import type { InvoiceHistoryEntry } from '../types/invoice-history'
import type { User } from '@/features/users/types/user'

const entries: InvoiceHistoryEntry[] = [
  { kind: 'created', at: '2026-11-01T09:00:00Z', actor: 'staff-1' },
  {
    kind: 'edited',
    id: 'edit-1',
    at: '2026-11-02T10:00:00Z',
    actor: 'staff-1',
    changes: [
      {
        path: 'header.targetDate',
        label: 'Target date',
        before: null,
        after: '2026-11-10',
      },
    ],
    totalBefore: 100,
    totalAfter: 100,
  },
  {
    kind: 'payment',
    id: 'pay-1',
    at: '2026-11-03T11:00:00Z',
    actor: 'staff-1',
    amount: 40,
    paymentType: 'cash',
    orderId: null,
  },
  {
    kind: 'correction',
    id: 'fix-1',
    at: '2026-11-04T12:00:00Z',
    actor: 'staff-1',
    paymentId: 'pay-1',
    action: 'edited',
    reason: 'Entered 40 instead of 30',
    amountBefore: 40,
    amountAfter: 30,
    paymentTypeBefore: 'cash',
    paymentTypeAfter: 'card',
  },
  {
    kind: 'uncollection',
    id: 'undo-1',
    orderId: 'order-1',
    orderNumber: 7,
    at: '2026-11-05T12:00:00Z',
    actor: 'staff-1',
    reason: 'Wrong order picked',
  },
]

const users: User[] = [
  {
    id: 'staff-1',
    name: 'Aisha',
    email: null,
    avatarUrl: null,
    roles: [],
    groups: [],
  },
]

function setup() {
  const client = new QueryClient()
  client.setQueryData(['invoices', 'invoice-1', 'history'], entries)
  client.setQueryData(['notifications', 'invoice-1'], [])
  client.setQueryData(['users'], users)
  return render(
    <QueryClientProvider client={client}>
      <InvoiceActivity invoiceId="invoice-1" />
    </QueryClientProvider>,
  )
}

describe('InvoiceActivity', () => {
  it('shows the newest events first and the rest on request', () => {
    setup()
    expect(screen.queryByText('Invoice created')).toBeNull()
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Show all 5' }))
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(5)
    expect(items[4].textContent).toContain('Invoice created')
  })

  it('renders creation, edit and payment events with the staff name', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Show all/ }))
    expect(screen.getByText('Invoice created')).toBeTruthy()
    expect(screen.getByText('Payment')).toBeTruthy()
    expect(screen.getAllByText('Aisha').length).toBeGreaterThan(0)
  })

  it('shows an undone collection with its reason', () => {
    setup()
    expect(screen.getByText('Collection undone')).toBeTruthy()
    expect(screen.getByText('Reason: Wrong order picked')).toBeTruthy()
  })

  it('expands an edit to show the field-level diff', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Show all/ }))
    const toggle = screen.getByRole('button', { name: /Edited 1 field/ })
    expect(screen.queryByText('Target date')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByText('Target date')).toBeTruthy()
    expect(screen.getByText('2026-11-10')).toBeTruthy()
  })

  it('shows a payment correction with its reason and both values', () => {
    setup()
    expect(screen.getByText('Payment corrected')).toBeTruthy()
    expect(screen.getByText(/Entered 40 instead of 30/)).toBeTruthy()
    expect(screen.getByText(/30\.000 card/)).toBeTruthy()
  })

  it('shows an empty state when there is no history', () => {
    const client = new QueryClient()
    client.setQueryData(['invoices', 'invoice-1', 'history'], [])
    client.setQueryData(['notifications', 'invoice-1'], [])
    render(
      <QueryClientProvider client={client}>
        <InvoiceActivity invoiceId="invoice-1" />
      </QueryClientProvider>,
    )
    expect(screen.getByText('No activity recorded.')).toBeTruthy()
  })
})
