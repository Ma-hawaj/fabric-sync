import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { differenceLabel, formatBhd, methodLabel } from '../lib/branch-day'
import type { ClosingComparison } from '../types/branch-closing'

export function ComparisonTable({
  comparison,
  label,
}: {
  comparison: ClosingComparison
  label: string
}) {
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow>
          <TableHead>Method</TableHead>
          <TableHead className="text-end">Expected</TableHead>
          <TableHead className="text-end">Counted</TableHead>
          <TableHead className="text-end">Difference</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {comparison.lines.map((line) => (
          <TableRow key={line.method}>
            <TableCell>{methodLabel(line.method)}</TableCell>
            <TableCell className="text-end tabular-nums">
              {formatBhd(line.expected)}
            </TableCell>
            <TableCell className="text-end tabular-nums">
              {formatBhd(line.actual)}
            </TableCell>
            <TableCell
              className={`text-end tabular-nums ${line.difference ? 'font-medium text-destructive' : ''}`}
            >
              {differenceLabel(line.difference)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
