import { CheckIcon, MapPinIcon } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { useAllLocations } from '../hooks/use-locations'
import {
  useChangeDefaultLocation,
  usePreferences,
} from '../hooks/use-default-location'

export function DefaultLocationMenu() {
  const { data: preferences } = usePreferences()
  const { data: locations } = useAllLocations()
  const change = useChangeDefaultLocation()

  const active = locations.filter((location) => location.isActive)
  const currentId = preferences?.defaultLocationId ?? null

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <MapPinIcon />
        Default location
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem onClick={() => change(null)}>
          <span className="flex-1">None</span>
          {currentId === null && <CheckIcon />}
        </DropdownMenuItem>
        {active.map((location) => (
          <DropdownMenuItem key={location.id} onClick={() => change(location)}>
            <span className="flex-1">{location.name}</span>
            {currentId === location.id && <CheckIcon />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
