import {
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LogRepairDialog } from './log-repair-dialog'
import type { OrderDetail, SoldProduct } from '../types/orders'

const { mutateAsync } = vi.hoisted(() => ({ mutateAsync: vi.fn() }))
vi.mock('../hooks/use-create-repair', () => ({
  useCreateRepair: () => ({ mutateAsync, isPending: false }),
}))
const { useCustomer } = vi.hoisted(() => ({ useCustomer: vi.fn() }))
vi.mock('@/features/customers/hooks/use-customer', () => ({ useCustomer }))
vi.mock('sonner', () => ({ toast: { promise: vi.fn() } }))
vi.mock('@/features/notifications/notification-dialog', () => ({
  NotificationDialog: ({
    invoiceId,
    kind,
    onClose,
  }: {
    invoiceId: string | null
    kind: string
    onClose: () => void
  }) => (
    <div role="dialog" aria-label="Invoice preview">
      {invoiceId} {kind}
      <button onClick={onClose}>Close preview</button>
    </div>
  ),
}))
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { roles: ['admin'] } }),
}))
vi.mock('@/lib/permissions', () => ({ canAccess: () => true }))
const { defaultBranch } = vi.hoisted(() => ({
  defaultBranch: vi.fn<() => { id: string; name: string } | null>(),
}))
vi.mock('@/features/locations/hooks/use-default-location', () => ({
  useApplicableDefaultLocation: defaultBranch,
}))
// The row the "add another garment" pickers hand back when one is picked.
const { extraGarment } = vi.hoisted(() => ({ extraGarment: vi.fn() }))
// The branch picker searches the server; here it is a plain select over the
// branches the dialog could start from or be switched to.
vi.mock('@/components/form/async-combobox', () => ({
  AsyncCombobox: ({
    id,
    value,
    onValueChange,
    onSelectRow,
    filters,
  }: {
    id: string
    filters?: unknown
    value: string | null
    onValueChange: (value: string | null) => void
    onSelectRow?: (row: unknown) => void
  }) => (
    <select
      id={id}
      data-filters={JSON.stringify(filters)}
      value={value ?? ''}
      onChange={(event) => {
        onValueChange(event.target.value || null)
        onSelectRow?.(extraGarment())
      }}
    >
      <option value="" />
      <option value="branch-original">Original</option>
      <option value="branch-desk">Desk</option>
      <option value="branch-other">Other</option>
    </select>
  ),
}))

const order = {
  id: 'order-1',
  customerId: 'customer-1',
  customerName: 'Test customer',
  material: 'Cotton',
  collectionMethod: 'pickup',
  receivingLocationId: 'branch-original',
  receivingLocation: 'Original',
  measurement: {
    id: 'measurement-1',
    readableId: 'C-23-001',
    date: new Date('2026-10-01'),
    type: 'body',
    fit: 'fit',
    chest: 42,
  },
} as OrderDetail

afterEach(cleanup)
beforeEach(() => {
  mutateAsync.mockReset()
  mutateAsync.mockResolvedValue({ invoiceId: '' })
  useCustomer.mockReset()
  useCustomer.mockReturnValue({ data: undefined, isError: false })
  extraGarment.mockReset()
  defaultBranch.mockReset()
  defaultBranch.mockReturnValue(null)
})

function enterReason() {
  fireEvent.change(screen.getByLabelText('Reason'), {
    target: { value: 'Adjust chest' },
  })
}

describe('LogRepairDialog', () => {
  it('previews the new repair invoice before it can be sent, then closes', async () => {
    mutateAsync.mockResolvedValue({ invoiceId: 'new-invoice' })
    const onOpenChange = vi.fn()
    render(<LogRepairDialog order={order} onOpenChange={onOpenChange} />)
    enterReason()
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    const preview = await screen.findByRole('dialog', {
      name: 'Invoice preview',
    })
    expect(preview.textContent).toContain('new-invoice invoice_created')
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('prompts for measurements and allows a repair without measurement changes', async () => {
    const onOpenChange = vi.fn()
    render(<LogRepairDialog order={order} onOpenChange={onOpenChange} />)
    expect(
      screen.getByRole('radiogroup', {
        name: 'Update measurements for this repair?',
      }),
    ).toBeTruthy()
    enterReason()
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          expect.objectContaining({
            reason: 'Adjust chest',
            measurement: undefined,
          }),
        ],
      }),
    )
  })

  it('offers the existing fits and saves a typed custom fit with edited measurements', async () => {
    render(<LogRepairDialog order={order} onOpenChange={vi.fn()} />)
    enterReason()
    fireEvent.click(screen.getByRole('radio', { name: 'Update measurements' }))
    const chest = screen.getByLabelText('Chest')
    expect((chest as HTMLInputElement).value).toBe('42')
    fireEvent.change(chest, { target: { value: '44' } })
    const fit = screen.getByRole<HTMLInputElement>('textbox', { name: 'Fit' })
    expect(fit.value).toBe('fit')
    expect(
      within(screen.getByRole('radiogroup', { name: 'Fit' }))
        .getAllByRole('radio')
        .map((option) => option.textContent),
    ).toEqual(['Fit', 'Medium', 'Loose'])
    for (const option of ['Fit', 'Medium', 'Loose']) {
      const preset = screen.getByRole('radio', { name: option, exact: true })
      fireEvent.click(preset)
      expect(fit.value).toBe(option.toLowerCase())
      expect(preset.getAttribute('aria-checked')).toBe('true')
    }
    fireEvent.change(screen.getByRole('textbox', { name: 'Fit' }), {
      target: { value: 'Slim with extra chest room' },
    })
    expect(
      screen
        .getByRole('radio', { name: 'Loose', exact: true })
        .getAttribute('aria-checked'),
    ).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          expect.objectContaining({
            measurement: expect.objectContaining({
              chest: 44,
              type: 'body',
              fit: 'Slim with extra chest room',
            }),
          }),
        ],
      }),
    )
  })

  it('keeps the dialog open when saving fails', async () => {
    mutateAsync.mockRejectedValue(new Error('Save failed'))
    const onOpenChange = vi.fn()
    render(<LogRepairDialog order={order} onOpenChange={onOpenChange} />)
    enterReason()
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('books the repair at the branch the order was collected from by default', async () => {
    render(<LogRepairDialog order={order} onOpenChange={vi.fn()} />)
    enterReason()
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ branchId: 'branch-original' }),
    )
  })

  it("starts from the staff member's own branch and can be changed", async () => {
    defaultBranch.mockReturnValue({ id: 'branch-desk', name: 'Desk' })
    render(<LogRepairDialog order={order} onOpenChange={vi.fn()} />)
    const branch = screen.getByLabelText<HTMLSelectElement>('Repair branch')
    expect(branch.value).toBe('branch-desk')
    expect(
      screen.getByText(/the order was collected from Original/),
    ).toBeTruthy()
    fireEvent.change(branch, { target: { value: 'branch-other' } })
    enterReason()
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ branchId: 'branch-other' }),
    )
  })

  it('needs a branch before a delivered order can be booked in', () => {
    render(
      <LogRepairDialog
        order={{ ...order, collectionMethod: 'delivery' }}
        onOpenChange={vi.fn()}
      />,
    )
    enterReason()
    const submit = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Log Repair',
    })
    expect(submit.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Repair branch'), {
      target: { value: 'branch-desk' },
    })
    expect(submit.disabled).toBe(false)
  })
})

const product: SoldProduct = {
  id: 'item-1',
  invoiceId: 'sale-1',
  invoiceNumber: 12,
  invoiceDate: '2026-12-01T10:00:00Z',
  productName: 'Black Bisht',
  quantity: 1,
  available: 1,
  customers: [
    { customerId: 'customer-1', name: 'Ali Hasan', mobileNo: '39001234' },
  ],
  branchId: 'branch-original',
  branchName: 'Original',
}

describe('LogRepairDialog for a premade item', () => {
  it('books it free against its sale line, where it was sold', async () => {
    render(<LogRepairDialog product={product} onOpenChange={vi.fn()} />)
    expect(screen.getByText('Black Bisht · INV-12')).toBeTruthy()
    enterReason()
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(mutateAsync).toHaveBeenCalledWith({
      items: [
        {
          productItemId: 'item-1',
          reason: 'Adjust chest',
          charge: 0,
          notes: undefined,
          measurement: undefined,
        },
      ],
      amountPaid: 0,
      paymentType: undefined,
      branchId: 'branch-original',
      customerId: 'customer-1',
    })
  })

  it("starts optional measurements from the customer's latest visit", async () => {
    useCustomer.mockReturnValue({
      data: {
        id: 'customer-1',
        measurements: [
          { ...order.measurement, id: 'latest', chest: 46 },
          order.measurement,
        ],
      },
      isError: false,
    })
    render(<LogRepairDialog product={product} onOpenChange={vi.fn()} />)
    enterReason()
    fireEvent.click(screen.getByRole('radio', { name: 'Add measurements' }))
    const chest = screen.getByLabelText<HTMLInputElement>('Chest')
    expect(chest.value).toBe('46')
    fireEvent.change(chest, { target: { value: '45' } })
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(mutateAsync.mock.calls[0][0].items[0].measurement.chest).toBe(45)
  })

  it('sends the measurements with every premade piece of the visit', async () => {
    useCustomer.mockReturnValue({
      data: { id: 'customer-1', measurements: [order.measurement] },
      isError: false,
    })
    const pair = { ...product, quantity: 2, available: 2 }
    extraGarment.mockReturnValue(pair)
    render(<LogRepairDialog product={pair} onOpenChange={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Add a premade item'), {
      target: { value: 'branch-other' },
    })
    for (const reason of screen.getAllByLabelText('Reason'))
      fireEvent.change(reason, { target: { value: 'Shorten' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Add measurements' }))
    fireEvent.click(screen.getByRole('button', { name: 'Log Repair' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    const { items } = mutateAsync.mock.calls[0][0]
    expect(items).toHaveLength(2)
    expect(items[0].measurement.chest).toBe(42)
    expect(items[1].measurement).toEqual(items[0].measurement)
  })

  it("adds a walk-in sale to the visit but not someone else's", () => {
    const named = (customerId: string, name: string) => ({
      ...product,
      id: `item-${customerId}`,
      productName: `Item of ${name}`,
      customers: [{ customerId, name, mobileNo: '39001234' }],
    })
    render(<LogRepairDialog product={product} onOpenChange={vi.fn()} />)
    const add = (row: SoldProduct, choice: string) => {
      extraGarment.mockReturnValue(row)
      fireEvent.change(screen.getByLabelText('Add a premade item'), {
        target: { value: choice },
      })
    }
    expect(
      JSON.parse(screen.getByLabelText('Add a premade item').dataset.filters!),
    ).toEqual([
      {
        id: 'repairableFor',
        value: ['customer-1', 'walk-in'],
        variant: 'multiSelect',
        operator: 'inArray',
      },
    ])
    add(named('customer-2', 'Ali Hasan Saleh'), 'branch-other')
    expect(screen.getAllByLabelText('Reason')).toHaveLength(1)
    add(named('customer-1', 'Ali Hasan'), 'branch-desk')
    expect(screen.getAllByLabelText('Reason')).toHaveLength(2)
    add({ ...product, id: 'item-walk-in', customers: [] }, 'branch-original')
    expect(screen.getAllByLabelText('Reason')).toHaveLength(3)
  })

  it('waits for the measurements to load before they can be saved', () => {
    render(<LogRepairDialog product={product} onOpenChange={vi.fn()} />)
    enterReason()
    fireEvent.click(screen.getByRole('radio', { name: 'Add measurements' }))
    expect(screen.getByText('Loading measurements...')).toBeTruthy()
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Log Repair' })
        .disabled,
    ).toBe(true)
  })

  it('needs a customer when the sale was a walk-in', () => {
    render(
      <LogRepairDialog
        product={{ ...product, customers: [] }}
        onOpenChange={vi.fn()}
      />,
    )
    enterReason()
    expect(screen.getByLabelText('Customer')).toBeTruthy()
    expect(screen.getByText(/walk-in sale/)).toBeTruthy()
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Log Repair' })
        .disabled,
    ).toBe(true)
  })

  it('asks whose item it is when the sale names several customers', async () => {
    render(
      <LogRepairDialog
        product={{
          ...product,
          customers: [
            ...product.customers,
            {
              customerId: 'customer-2',
              name: 'Omar Saleh',
              mobileNo: '39005678',
            },
          ],
        }}
        onOpenChange={vi.fn()}
      />,
    )
    enterReason()
    fireEvent.click(document.getElementById('repair-customer') as HTMLElement)
    const omar = await screen.findByRole('option', { name: /Omar Saleh/ })
    fireEvent.pointerDown(omar, { pointerType: 'mouse' })
    fireEvent.click(omar)
    const submit = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Log Repair',
      hidden: true,
    })
    await waitFor(() => expect(submit.disabled).toBe(false))
    fireEvent.click(submit)
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1))
    expect(mutateAsync.mock.calls[0][0].customerId).toBe('customer-2')
  })
})
