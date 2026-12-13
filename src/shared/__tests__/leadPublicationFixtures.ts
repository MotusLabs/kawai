// The Lead bounds tables' base contract (plan-lead-task-publication design,
// "Acceptance oracles"): A1 A2 | I1 | s/** | V1 V2 | X1, shared by the pure
// table and the same rows through task_amend.
import type { ImplementationContract } from '../implementationContract'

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

/**
 * The same contract as the object a revision stores, built from the fixture's
 * bullets alone (never from the parser or the store under test): each
 * `- <id>: <text>` clause as `{ id, text }`, each Scope bullet as its glob.
 */
export function contractObject(over: Parts = {}): ImplementationContract {
  const parts = { ...BASE_PARTS, ...over }
  const clauses = (lines: string[]) => lines.map(line => {
    const match = /^- ([A-Z]\d+): (.*)$/.exec(line)
    if (!match) throw new Error(`Unexpected clause bullet: ${line}`)
    return { id: match[1]!, text: match[2]! }
  })
  return {
    version: 1, acceptance: clauses(parts.a), invariants: clauses(parts.i), scope: parts.s.map(line => line.slice(2)),
    verification: clauses(parts.v), excluded: clauses(parts.x),
  }
}
