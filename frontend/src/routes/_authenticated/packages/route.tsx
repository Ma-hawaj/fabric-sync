import { Outlet, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/packages')({
  staticData: { title: 'Packages' },
  component: Outlet,
})
