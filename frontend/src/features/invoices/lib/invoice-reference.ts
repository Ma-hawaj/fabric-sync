/** Sales and repairs are numbered separately; the prefix tells them apart. */
export function invoiceReference(
  kind: 'sale' | 'repair' | undefined,
  number: number | string,
): string {
  return `${kind === 'repair' ? 'REP' : 'INV'}-${number}`
}
