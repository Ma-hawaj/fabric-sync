import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { CustomerDetail, CustomerDetailPage } from './customer-detail'
import type { Customer } from './types/customers'

// The page links back to the list, to the edit page and to each invoice;
// stub Link so the tests don't need a router, building the href from `to` and
// `params` so the links stay assertable.
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
  }: {
    children: React.ReactNode
    to: string
    params?: Record<string, string>
  }) => (
    <a
      href={Object.entries(params ?? {}).reduce(
        (href, [key, value]) => href.replace(`$${key}`, value),
        to,
      )}
    >
      {children}
    </a>
  ),
}))

const CUSTOMER: Customer = {
  id: 'cust-1',
  customerNumber: 23,
  name: 'Ahmed Al-Mansoori',
  mobileNo: '+971-50-1234567',
  measurements: [
    {
      id: 'meas-1',
      customerId: 'cust-1',
      readableId: 'C-23-001',
      date: new Date('2026-07-01'),
      chest: 108,
      sleeveLength: '62',
      foWidth: 8,
    },
  ],
  invoices: [
    {
      id: 'inv-1',
      invoiceNumber: 42,
      invoiceDate: new Date('2026-07-28'),
      targetDate: new Date('2026-08-04'),
      totalPrice: 300,
      paymentStatus: 'partial',
      balanceDue: 180,
    },
  ],
}

function renderSheet(customer: Customer) {
  const client = new QueryClient()
  return render(
    <QueryClientProvider client={client}>
      <CustomerDetail customer={customer} />
    </QueryClientProvider>,
  )
}

describe('CustomerDetailPage', () => {
  it('loads the customer by id and links back to the list and to editing', () => {
    const client = new QueryClient()
    client.setQueryData(['customers', CUSTOMER.id], CUSTOMER)
    render(
      <QueryClientProvider client={client}>
        <CustomerDetailPage customerId={CUSTOMER.id} />
      </QueryClientProvider>,
    )

    expect(
      screen.getByRole('heading', { level: 1, name: 'Ahmed Al-Mansoori' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Customers' }).getAttribute('href'),
    ).toBe('/customers')
    expect(
      screen.getByRole('link', { name: 'Edit' }).getAttribute('href'),
    ).toBe('/customers/cust-1/edit')
  })

  it('links to updating measurements, or adding the first ones', () => {
    const { unmount } = renderSheet(CUSTOMER)
    expect(
      screen
        .getByRole('link', { name: 'Update measurements' })
        .getAttribute('href'),
    ).toBe('/customers/cust-1/measurements')
    unmount()

    renderSheet({ ...CUSTOMER, measurements: [] })
    // Both the header and the empty state offer it.
    expect(
      screen.getAllByRole('link', { name: 'Add measurements' }),
    ).toHaveLength(2)
  })

  it('keeps the picked measurement visit when the customer refetches', () => {
    const older = {
      ...CUSTOMER.measurements[0],
      id: 'meas-0',
      readableId: 'C-23-000',
      date: new Date('2026-01-01'),
      chest: 99,
    }
    const withHistory = {
      ...CUSTOMER,
      measurements: [CUSTOMER.measurements[0], older],
    }
    const client = new QueryClient()
    const view = (customer: Customer) => (
      <QueryClientProvider client={client}>
        <CustomerDetail customer={customer} />
      </QueryClientProvider>
    )
    const { rerender } = render(view(withHistory))

    fireEvent.click(screen.getByRole('button', { name: /C-23-000/ }))
    expect(screen.queryAllByText('99').length).toBeGreaterThan(0)

    // A refetch hands over a fresh object with the same records.
    rerender(
      view({ ...withHistory, measurements: [...withHistory.measurements] }),
    )
    expect(
      screen
        .getByRole('button', { name: /C-23-000/ })
        .getAttribute('aria-pressed'),
    ).toBe('true')
    expect(screen.queryAllByText('99').length).toBeGreaterThan(0)
  })

  it('shows the readable customer ID', () => {
    renderSheet(CUSTOMER)
    expect(screen.getByText('C-23')).toBeTruthy()
    expect(screen.getByText('C-23-001')).toBeTruthy()
  })

  it('shows fraction symbols in the grid and thobe sheet', () => {
    renderSheet({
      ...CUSTOMER,
      measurements: [
        { ...CUSTOMER.measurements[0], chest: 42.5, waist: 30.375 },
      ],
    })

    expect(screen.getAllByText('42 ½')).toHaveLength(3)
    expect(screen.getAllByText('30 ⅜')).toHaveLength(3)
  })

  it('keeps every field of a shown group in place, leaving missing values empty', () => {
    renderSheet(CUSTOMER)

    expect(screen.queryByText('Body Dimensions')).toBeTruthy()
    expect(screen.queryByText('Style & Finishing')).toBeTruthy()
    expect(screen.queryByText('Pockets')).toBeTruthy()
    // Waist was not recorded, but its slot stays so the recorded fields
    // keep their grid positions.
    expect(screen.queryByText('Waist')).toBeTruthy()
    expect(screen.queryAllByText('108').length).toBeGreaterThan(0)
    // Body Dimensions has 20 fields and 2 recorded values; Style &
    // Finishing has 2 fields and 1 recorded value; Pockets has 5 fields
    // and none recorded. Every other slot holds a placeholder.
    expect(document.body.querySelectorAll('[data-empty]').length).toBe(24)
  })

  it('shows the record type and fit above the diagram groups', () => {
    renderSheet({
      ...CUSTOMER,
      measurements: [
        { ...CUSTOMER.measurements[0], type: 'thobe', fit: 'loose' },
      ],
    })

    expect(screen.queryByText('Record Details')).toBeTruthy()
    expect(screen.queryByText('thobe')).toBeTruthy()
    expect(screen.queryByText('loose')).toBeTruthy()
  })

  it('hides the record details for a legacy snapshot without them', () => {
    renderSheet(CUSTOMER)

    expect(screen.queryByText('Record Details')).toBeNull()
  })

  it('draws the thobe sheet alongside the measurements', () => {
    renderSheet(CUSTOMER)

    expect(screen.queryByLabelText('Thobe measurements')).toBeTruthy()
  })

  it('highlights the hovered measurement on the sheet', () => {
    renderSheet(CUSTOMER)

    // 'Chest' also names the sheet slot, so take the metric list's label.
    const label = screen
      .getAllByText('Chest')
      .find((el) => el.tagName === 'SPAN')
    expect(label).toBeTruthy()
    const row = label!.closest('div')!

    expect(screen.queryByTestId('value-chest')).toBeTruthy()
    expect(
      screen.getByTestId('value-chest').getAttribute('data-active'),
    ).toBeNull()

    fireEvent.mouseEnter(row)
    expect(screen.getByTestId('value-chest').getAttribute('data-active')).toBe(
      'true',
    )

    fireEvent.mouseLeave(row)
    expect(
      screen.getByTestId('value-chest').getAttribute('data-active'),
    ).toBeNull()
  })

  it('shows a ghost on the sheet for a hovered but unrecorded measurement', () => {
    renderSheet(CUSTOMER)

    // Waist was never recorded, so its slot only exists while hovered.
    expect(screen.queryByTestId('value-waist')).toBeNull()
    const label = screen
      .getAllByText('Waist')
      .find((el) => el.tagName === 'SPAN')
    expect(label).toBeTruthy()
    const row = label!.closest('div')!

    fireEvent.mouseEnter(row)
    const slot = screen.getByTestId('value-waist')
    expect(slot.getAttribute('data-active')).toBe('true')
    expect(slot.querySelector('circle')).toBeTruthy()

    fireEvent.mouseLeave(row)
    expect(screen.queryByTestId('value-waist')).toBeNull()
  })

  it('shows the customer invoices with links to their pages', () => {
    renderSheet(CUSTOMER)

    expect(
      screen.queryByText('No invoices on file for this customer.'),
    ).toBeNull()
    const link = screen.getByRole('link', { name: 'INV-42' })
    expect(link.getAttribute('href')).toBe('/invoices/inv-1')
    expect(screen.queryByText('BHD 300.00')).toBeTruthy()
    expect(
      screen.getByRole('columnheader', { name: 'Invoice total' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('columnheader', { name: 'Shared invoice balance' }),
    ).toBeTruthy()
    expect(screen.getByText('BHD 180.00')).toBeTruthy()
    expect(
      screen.getByText(
        'Totals and balances cover the whole invoice, including orders for family or friends.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText('partial')).toBeTruthy()
  })

  it('shows an empty state for a customer with no invoices', () => {
    renderSheet({ ...CUSTOMER, invoices: [] })

    expect(
      screen.queryByText('No invoices on file for this customer.'),
    ).toBeTruthy()
  })
})
