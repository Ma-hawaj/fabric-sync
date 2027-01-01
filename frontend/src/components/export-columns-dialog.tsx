import { useState } from 'react'
import { DownloadIcon } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  NoExportColumnsError,
  columnsInTable,
  readExportColumns,
  saveExportColumns,
} from '@/lib/export-columns'
import type { ExportColumnOption } from '@/lib/export-columns'
import type { ExportFormat } from '@/lib/sheet-export'

interface ExportColumnsDialogProps {
  /** Names the list; the last picked columns are remembered under it. */
  name: string
  noun: { one: string; other: string }
  columns: ExportColumnOption[]
  /** Ids of the columns the table shows now: the starting choice. */
  tableColumns: string[]
  /** How many rows the table's filters match. */
  total: number
  /**
   * The table's rows are families, exported as one row per member, so `total`
   * isn't the number of rows the file will have.
   */
  grouped?: boolean
  pending: boolean
  /** Writes and downloads the file; resolves to the number of rows. */
  onExport: (format: ExportFormat, columns: string[]) => Promise<number>
}

/**
 * A list page's Export button with a choice of columns. It opens on the
 * columns exported last time on this device, else the ones the table shows.
 */
export function ExportColumnsDialog({
  name,
  noun,
  columns,
  tableColumns,
  total,
  grouped = false,
  pending,
  onExport,
}: ExportColumnsDialogProps) {
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<string[]>([])

  const shown = columnsInTable(columns, tableColumns)
  const groups = [...new Set(columns.map((column) => column.group))]
  const describe = (count: number) =>
    `${count.toLocaleString()} ${count === 1 ? noun.one : noun.other}`

  const run = (format: ExportFormat) => {
    const exported = onExport(format, picked).then((count) => {
      // Only once it worked: a failed export keeps the previous choice.
      saveExportColumns(name, picked)
      return count
    })
    toast.promise(exported, {
      loading: 'Preparing export…',
      success: (count) => `Exported ${describe(count)}.`,
      error: (error) =>
        error instanceof NoExportColumnsError
          ? error.message
          : 'Could not export. Please try again.',
    })
    setOpen(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setPicked(readExportColumns(name, columns) ?? shown)
        setOpen(next)
      }}
    >
      <DialogTrigger
        render={
          <Button
            variant="outline"
            className="h-8 font-normal max-sm:px-2"
            disabled={pending}
          />
        }
      >
        <DownloadIcon className="text-muted-foreground" />
        <span className="max-sm:sr-only">Export</span>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Export {noun.other}</DialogTitle>
          <DialogDescription>
            {total === 0
              ? `No ${noun.other} match the table's filters.`
              : `${grouped ? `Every ${noun.one}` : describe(total)} matching the table's filters, on every page. Choose the columns to include.`}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPicked(columns.map(({ id }) => id))}
          >
            Select all
          </Button>
          <Button variant="outline" size="sm" onClick={() => setPicked([])}>
            Clear
          </Button>
          <Button variant="outline" size="sm" onClick={() => setPicked(shown)}>
            Same as table
          </Button>
          <span
            className="ms-auto text-muted-foreground tabular-nums"
            aria-live="polite"
          >
            {picked.length} of {columns.length} selected
          </span>
        </div>
        <div className="space-y-4 overflow-y-auto">
          {groups.map((group) => (
            <fieldset key={group}>
              <legend className="mb-1 font-medium text-muted-foreground">
                {group}
              </legend>
              <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-3">
                {columns
                  .filter((column) => column.group === group)
                  .map(({ id, header }) => (
                    <label
                      key={id}
                      className="flex items-center gap-2 py-1.5 text-sm"
                    >
                      <Checkbox
                        checked={picked.includes(id)}
                        onCheckedChange={(checked) =>
                          setPicked((previous) =>
                            checked
                              ? [...previous, id]
                              : previous.filter((entry) => entry !== id),
                          )
                        }
                      />
                      {header}
                    </label>
                  ))}
              </div>
            </fieldset>
          ))}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={picked.length === 0 || total === 0}
            onClick={() => run('csv')}
          >
            Export CSV
          </Button>
          <Button
            disabled={picked.length === 0 || total === 0}
            onClick={() => run('xlsx')}
          >
            Export Excel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
