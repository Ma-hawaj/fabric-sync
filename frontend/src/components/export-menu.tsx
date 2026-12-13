import { ChevronDownIcon, DownloadIcon } from 'lucide-react'
import { toast } from 'sonner'

import { buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { ExportFormat } from '@/lib/sheet-export'

interface ExportMenuProps {
  /** Writes and downloads the file; resolves to the number of rows. */
  onExport: (format: ExportFormat) => Promise<number>
  pending: boolean
  /** "1 product" / "12 products" — names the rows in the success toast. */
  describe: (count: number) => string
}

/** A list page's Export button: Excel or CSV of what the table matches. */
export function ExportMenu({ onExport, pending, describe }: ExportMenuProps) {
  const run = (format: ExportFormat) => {
    toast.promise(onExport(format), {
      loading: 'Preparing export…',
      success: (count) => `Exported ${describe(count)}.`,
      error: 'Could not export. Please try again.',
    })
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={buttonVariants({ variant: 'outline' })}
        disabled={pending}
      >
        <DownloadIcon className="h-4 w-4" />
        Export
        <ChevronDownIcon className="h-4 w-4 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={() => run('xlsx')}>
          Excel (.xlsx)
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => run('csv')}>
          CSV (.csv)
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
