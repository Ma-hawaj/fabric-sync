import { Outlet, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/stocktakes')({
  staticData: { title: 'Stocktakes' },
  component: Outlet,
})
