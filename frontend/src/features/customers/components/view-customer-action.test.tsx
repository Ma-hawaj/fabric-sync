import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { RowActions } from '@/components/data-table/row-actions'
import { viewCustomerAction } from './view-customer-action'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to: _to,
    params,
    ...props
  }: ComponentProps<'a'> & { to: string; params: { customerId: string } }) => (
    <a href={params.customerId} {...props} />
  ),
}))

describe('viewCustomerAction', () => {
  it('tells customers who share a name apart by their number', async () => {
    const action = viewCustomerAction([
      { customerId: 'c-1', name: 'Ahmed', mobileNo: '33110000' },
      { customerId: 'c-2', name: 'Ahmed', mobileNo: '33220000' },
    ])
    render(<RowActions groups={[{ label: 'View', items: [action] }]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Actions' }))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'View Customer' }),
    )
    const second = await screen.findByRole('menuitem', { name: /33220000/ })
    expect(second.getAttribute('href')).toBe('c-2')
    expect(screen.getByRole('menuitem', { name: /33110000/ })).toBeTruthy()
  })
})
