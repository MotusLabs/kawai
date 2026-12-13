// The Lead bounds tables' base contract (plan-lead-task-publication design,
// "Acceptance oracles"): A1 A2 | I1 | s/** | V1 V2 | X1, shared by the pure
// table and the same rows through task_amend.

export type Parts = Partial<Record<'a' | 'i' | 's' | 'v' | 'x', string[]>>

/** The base contract of the bounds table: A1 A2 | I1 | s/** | V1 V2 | X1. */
export const BASE_PARTS: Required<Parts> = {
  a: ['- A1: Lists tasks', '- A2: Shows owners'],
  i: ['- I1: Never twice'],
  s: ['- s/**'],
  v: ['- V1: bun run check passes', '- V2: openspec validate passes'],
  x: ['- X1: No UI'],
}

export function contractText(over: Parts = {}): string {
  const parts = { ...BASE_PARTS, ...over }
  return ['## Implementation contract',
    '### Acceptance', ...parts.a, '### Invariants', ...parts.i, '### Scope', ...parts.s,
    '### Verification', ...parts.v, '### Excluded', ...parts.x].join('\n')
}
