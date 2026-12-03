// Observable inputs and outputs of the pre-review-conflict-update tables.
// A star is immaterial. The tests drive the executor and compare these rows
// without deriving any expected result from the implementation.
export const proofRows = [
  { id: 'P1', eligible: 'yes', evidence: 'both', indication: 'exact conflict', proof: 'matches', decision: 'conflict first', lookups: 1, predictions: 1, rechecks: 1 },
  { id: 'P2', eligible: 'yes', evidence: 'both', indication: 'exact conflict', proof: 'inconclusive', decision: 'ordinary CI', lookups: 1, predictions: 1, rechecks: 1 },
  { id: 'P3', eligible: 'yes', evidence: 'both', indication: 'other', proof: '*', decision: 'ordinary CI', lookups: 1, predictions: 0, rechecks: 0 },
  { id: 'P4', eligible: 'yes', evidence: 'unavailable', indication: '*', proof: '*', decision: 'stage due', lookups: 0, predictions: 0, rechecks: 0 },
  { id: 'P5', eligible: 'no', evidence: '*', indication: '*', proof: '*', decision: 'existing stage', lookups: 0, predictions: 0, rechecks: 0 },
] as const

export const ciRows = [
  { id: 'C1', evidence: 'empty', elapsed: '<30m', decision: 'wait' },
  { id: 'C2', evidence: 'empty', elapsed: '>=30m', decision: 'ci-missing' },
  { id: 'C3', evidence: 'final failure', elapsed: '*', decision: 'failed round' },
  { id: 'C4', evidence: 'pending', elapsed: '<3h', decision: 'wait' },
  { id: 'C5', evidence: 'pending', elapsed: '>=3h', decision: 'ci-timeout' },
  { id: 'C6', evidence: 'rerunnable failure', elapsed: '*', decision: 'one rerun' },
  { id: 'C7', evidence: 'uncovered floor', elapsed: '*', decision: 'ci-missing' },
  { id: 'C8', evidence: 'pass', elapsed: '*', decision: 'review' },
] as const

export const lineageRows = [
  { id: 'L1', governing: 'absent', ancestry: '*', decision: 'no-cost update' },
  { id: 'L2', governing: 'known', ancestry: 'head omits B0', decision: 'D12 conflict failure' },
  { id: 'L3', governing: 'known', ancestry: 'head contains B0; base strictly newer', decision: 'no-cost update' },
  { id: 'L4', governing: 'known', ancestry: 'unreadable or base not proved newer with B0 contained', decision: 'ordinary CI' },
  { id: 'L5', governing: 'indeterminate', ancestry: '*', decision: 'ordinary CI' },
] as const

export const mutationRows = [
  { id: 'M1', authority: 'replaced or stopped', selection: '*', transaction: '*', decision: 'no stale write' },
  { id: 'M2', authority: 'current', selection: '*', transaction: 'interrupted or refused', decision: 'no partial decision' },
  { id: 'M3', authority: 'current', selection: 'mint', transaction: 'committed', decision: 'superseded and one owed update' },
  { id: 'M4', authority: 'current', selection: 'failure', transaction: 'committed', decision: 'failed round and evidence' },
] as const

export const accountingRows = [
  { id: 'B1', standing: 'due', count: 'below limit', decision: 'charge and one correction' },
  { id: 'B2', standing: 'due', count: 'at limit', decision: 'charge and one diagnosis' },
  { id: 'B3', standing: 'accounted', count: '*', decision: 'no additional accounting' },
] as const

export const handoffRows = [
  { id: 'H1', standing: 'ineligible', gate: '*', send: '*', decision: 'no additional handoff' },
  { id: 'H2', standing: 'owed', gate: 'covered', send: '*', decision: 'still owed' },
  { id: 'H3', standing: 'owed', gate: 'open', send: 'interrupted', decision: 'still owed' },
  { id: 'H4', standing: 'owed', gate: 'open', send: 'committed', decision: 'one handoff and stamp' },
  { id: 'H5', standing: 'owed', gate: 'open', send: 'refused', decision: 'instruction-failed' },
  { id: 'H6', standing: 'same work, replaced pins', gate: '*', send: '*', decision: 'current successor' },
] as const

export const restartRows = [
  { id: 'R1', boundary: 'mint not committed', decision: 'fresh proof' },
  { id: 'R2', boundary: 'mint committed; send uncommitted', decision: 'resume recorded pins' },
  { id: 'R3', boundary: 'send committed', decision: 'no duplicate' },
] as const

export const conflictProperties = {
  I1: { seed: 0x4741, cases: 40 },
  I2: { seed: 0x4742, cases: 40 },
  I3: { seed: 0x4743, cases: 40 },
  I4: { seed: 0x4744, cases: 40 },
  I5: { seed: 0x4745, cases: 40 },
} as const
