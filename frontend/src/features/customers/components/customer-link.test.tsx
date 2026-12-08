import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CustomerLink } from './customer-link'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
  }: {
    children: React.ReactNode
    to: string
    params: { customerId: string }
  }) => <a href={to.replace('$customerId', params.customerId)}>{children}</a>,
}))

describe('CustomerLink', () => {
  it('links a stored customer to their page', () => {
    render(<CustomerLink customerId="cust-1">Ahmed</CustomerLink>)

    expect(
      screen.getByRole('link', { name: 'Ahmed' }).getAttribute('href'),
    ).toBe('/customers/cust-1')
  })

  it('renders plain text when there is no customer to open', () => {
    render(<CustomerLink customerId={null}>Gift card recipient</CustomerLink>)

    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('Gift card recipient')).toBeTruthy()
  })
})
