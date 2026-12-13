// Evidence provided by the live source, separate from the usage display.
export type ReceiptProof = { allowedBySource: boolean } & (
  | { kind: 'push' }
  | { kind: 'pull'; issuedAt?: number | undefined; observedAt?: number | undefined }
)

export const RECOVERABLE_WINDOWS: ReadonlySet<string> = new Set(['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'])

export function provesNewReading(proof: ReceiptProof, eventAt: number, receiptAt: number): boolean {
  if (eventAt >= receiptAt || !Number.isFinite(eventAt)) return false
  if (proof.kind === 'push') return true
  const stamps = [proof.issuedAt, proof.observedAt].filter(stamp => stamp !== undefined)
  return stamps.length > 0 && stamps.every(stamp => Number.isFinite(stamp) && eventAt < stamp && stamp <= receiptAt)
}
