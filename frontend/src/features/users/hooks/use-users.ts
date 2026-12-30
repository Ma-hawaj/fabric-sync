import { queryOptions, useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/api'
import type { User } from '../types/user'

async function fetchUsers(): Promise<User[]> {
  const { data } = await apiClient.get<User[]>('/users')
  return data
}

/** Shared with code that needs the staff list outside a component. */
export const usersQuery = queryOptions({
  queryKey: ['users'],
  queryFn: fetchUsers,
  staleTime: 1000 * 60 * 5,
})

export function useUsers({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ ...usersQuery, enabled })
}
