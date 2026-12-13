// Bounds rows B1–B16 and property P1 (plan-lead-task-publication design,
// "Acceptance oracles"), against the pure Lead bounds. B17 (the notice) and
// the same rows through the production task_amend tool live in
// src/server/__tests__/leadTaskPublication.test.ts.
import { describe, expect, test } from 'bun:test'
import { parseContract, type ContractClause, type ImplementationContract } from '../implementationContract'
import { describeViolations, leadBoundsRefusal, leadBoundsViolations, type LeadBoundsBase, type LeadBoundsNext } from '../leadPublication'
import { mulberry32 } from './contractFixtures'
import { BASE_PARTS, contractText, type Parts } from './leadPublicationFixtures'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'

function contract(over: Parts = {}): ImplementationContract {
  const parsed = parseContract(contractText(over))
  if (!parsed.contract) throw new Error(`fixture does not parse: ${JSON.stringify(parsed.problems)}`)
  return parsed.contract
}

const base: LeadBoundsBase = { acceptance: 'ok', contract: contract() }

interface Row { id: string; edit: string; next: LeadBoundsNext; baseOverride?: LeadBoundsBase; refused: string | null }

const ROWS: Row[] = [
  { id: 'B1', edit: 'direction only, no contract', next: {}, refused: null },
  { id: 'B2', edit: 'Scope adds t/**', next: { contract: contract({ s: ['- s/**', '- t/**'] }) }, refused: null },
  { id: 'B3', edit: 'Scope removes s/**, adds u/**', next: { contract: contract({ s: ['- u/**'] }) }, refused: null },
  { id: 'B4', edit: 'V2 text changed', next: { contract: contract({ v: ['- V1: bun run check passes', '- V2: openspec validate exits 0'] }) }, refused: null },
  { id: 'B5', edit: 'V3 added', next: { contract: contract({ v: [...BASE_PARTS.v, '- V3: e2e passes'] }) }, refused: null },
  { id: 'B6', edit: 'V2 removed', next: { contract: contract({ v: ['- V1: bun run check passes'] }) }, refused: 'V2 removed' },
  { id: 'B7', edit: 'A1 text changed', next: { contract: contract({ a: ['- A1: Lists all tasks', '- A2: Shows owners'] }) }, refused: 'A1 edited' },
  { id: 'B8', edit: 'A3 added', next: { contract: contract({ a: [...BASE_PARTS.a, '- A3: Pages'] }) }, refused: 'A3 added' },
  { id: 'B9', edit: 'I1 removed', next: { contract: contract({ i: [] }) }, refused: 'I1 removed' },
  { id: 'B10', edit: 'X2 added', next: { contract: contract({ x: [...BASE_PARTS.x, '- X2: No API'] }) }, refused: 'X2 added' },
  { id: 'B11', edit: 'X1 removed', next: { contract: contract({ x: [] }) }, refused: 'X1 removed' },
  { id: 'B12', edit: 'A1 and A2 swapped', next: { contract: contract({ a: ['- A2: Shows owners', '- A1: Lists tasks'] }) }, refused: 'A1 moved, A2 moved' },
  { id: 'B13', edit: 'acceptance text ok2', next: { acceptance: 'ok2' }, refused: 'acceptance criteria changed' },
  { id: 'B14', edit: 'acceptance text "  ok  "', next: { acceptance: '  ok  ' }, refused: null },
  {
    id: 'B15', edit: 'A1 edited, V2 removed, X2 added',
    next: { contract: contract({ a: ['- A1: Lists all tasks', '- A2: Shows owners'], v: ['- V1: bun run check passes'], x: [...BASE_PARTS.x, '- X2: No API'] }) },
    refused: 'A1 edited, V2 removed, X2 added',
  },
  { id: 'B16', edit: 'base has no contract; one supplied', baseOverride: { acceptance: 'ok', contract: null }, next: { contract: contract() }, refused: 'A1 added, A2 added, I1 added, X1 added' },
]

describe('Lead bounds (design D2, rows B1–B16)', () => {
  const check = (id: string) => {
    const row = ROWS.find(entry => entry.id === id)!
    const violations = leadBoundsViolations(row.baseOverride ?? base, row.next)
    expect(violations.length === 0 ? null : describeViolations(violations)).toBe(row.refused)
  }
  test('B1: direction only, no contract', () => check('B1'))
  test('B2: Scope adds t/**', () => check('B2'))
  test('B3: Scope removes s/**, adds u/**', () => check('B3'))
  test('B4: V2 text changed', () => check('B4'))
  test('B5: V3 added', () => check('B5'))
  test('B6: V2 removed', () => check('B6'))
  test('B7: A1 text changed', () => check('B7'))
  test('B8: A3 added', () => check('B8'))
  test('B9: I1 removed', () => check('B9'))
  test('B10: X2 added', () => check('B10'))
  test('B11: X1 removed', () => check('B11'))
  test('B12: A1 and A2 swapped', () => check('B12'))
  test('B13: acceptance text ok2', () => check('B13'))
  test('B14: acceptance text "  ok  "', () => check('B14'))
  test('B15: A1 edited, V2 removed, X2 added', () => check('B15'))
  test('B16: base has no contract; one supplied', () => check('B16'))

  test('the refusal names every violation and the review paths', () => {
    const text = leadBoundsRefusal(leadBoundsViolations(base, ROWS.find(row => row.id === 'B15')!.next))
    expect(text).toContain('it changed: A1 edited, V2 removed, X2 added.')
    expect(text).toContain('Nothing was published.')
    expect(text).toContain('task_request_publication')
    expect(text).toContain('decision_ask')
    expect(text).toContain('publication_handoff_id')
    expect(text).toContain('persisted plan-change task')
    expect(text).toContain('fix and correction tasks')
  })
})

// P1: allowed edit kinds never violate; adding one forbidden edit yields
// exactly the violation the generator recorded. The reference is the
// recorded kind, never the function's own output.
const P1_SEED = 0x1ead
const P1_CASES = 200
const CLAUSE_ALPHABET = 'abcdefgh01234567 ` '
type ForbiddenPart = 'acceptance' | 'invariants' | 'excluded' | 'verification' | 'criteria'
type Forbidden = { part: ForbiddenPart; kind: 'added' | 'removed' | 'edited' | 'changed'; subject: string }

function pickText(rand: () => number): string {
  const len = 6 + Math.floor(rand() * 14)
  let body = ''
  for (let i = 0; i < len; i++) body += CLAUSE_ALPHABET[Math.floor(rand() * CLAUSE_ALPHABET.length)]!
  const cleaned = body.trim()
  return cleaned.length > 0 ? `a${cleaned}z` : 'a `text` z'
}

function clauses(rand: () => number, letter: string): ContractClause[] {
  const count = 1 + Math.floor(rand() * 6)
  return Array.from({ length: count }, (_, index) => ({ id: `${letter}${index + 1}`, text: pickText(rand) }))
}

function generateLeadBase(rand: () => number): { base: LeadBoundsBase; direction: string } {
  const scopeCount = 1 + Math.floor(rand() * 6)
  const scope = Array.from({ length: scopeCount }, (_, index) => `src/p${index}/**`)
  const acceptance = rand() < 0.2 ? null : pickText(rand)
  return {
    direction: pickText(rand),
    base: {
      acceptance,
      contract: {
        version: 1,
        acceptance: clauses(rand, 'A'),
        invariants: clauses(rand, 'I'),
        scope,
        verification: clauses(rand, 'V'),
        excluded: clauses(rand, 'X'),
      },
    },
  }
}

function allowedEdit(rand: () => number, from: ImplementationContract): { next: ImplementationContract; directionChanged: boolean } {
  const next = structuredClone(from)
  let directionChanged = false
  const steps = 1 + Math.floor(rand() * 5)
  for (let step = 0; step < steps; step++) {
    const pick = Math.floor(rand() * 5)
    if (pick === 0) directionChanged = true
    else if (pick === 1) next.scope = [...new Set([...next.scope, `gen/${Math.floor(rand() * 12)}/**`])]
    else if (pick === 2 && next.scope.length > 1) next.scope = next.scope.slice(1)
    else if (pick === 3 && next.verification.length) {
      const at = Math.floor(rand() * next.verification.length)
      next.verification[at] = { ...next.verification[at]!, text: pickText(rand) }
    } else {
      const used = new Set(next.verification.map(clause => clause.id))
      let n = next.verification.length + 1
      while (used.has(`V${n}`)) n++
      next.verification.push({ id: `V${n}`, text: pickText(rand) })
    }
  }
  return { next, directionChanged }
}

function forbiddenEdit(
  rand: () => number,
  next: ImplementationContract,
  from: ImplementationContract,
  baseAcceptance: string | null,
): { recorded: Forbidden; acceptance?: string | null } | null {
  const parts = ['acceptance', 'invariants', 'excluded'] as const
  const choice = Math.floor(rand() * 5)
  if (choice === 4) {
    const changed = baseAcceptance === null ? pickText(rand) : (rand() < 0.5 ? '' : `${baseAcceptance} \`diff\``)
    return { recorded: { part: 'criteria', kind: 'changed', subject: 'acceptance criteria' }, acceptance: changed }
  }
  if (choice === 3) {
    // Only a clause the base has can be removed from it.
    const original = new Set(from.verification.map(clause => clause.id))
    const candidates = next.verification.filter(clause => original.has(clause.id))
    if (candidates.length === 0 || next.verification.length < 2) return null
    const victim = candidates[Math.floor(rand() * candidates.length)]!
    next.verification = next.verification.filter(clause => clause.id !== victim.id)
    return { recorded: { part: 'verification', kind: 'removed', subject: victim.id } }
  }
  const part = parts[choice]!
  const list = next[part]
  const op = Math.floor(rand() * 3)
  if (op === 0 || list.length === 0) {
    const used = new Set(list.map(clause => clause.id))
    const letter = part === 'acceptance' ? 'A' : part === 'invariants' ? 'I' : 'X'
    let n = list.length + 1
    while (used.has(`${letter}${n}`)) n++
    list.push({ id: `${letter}${n}`, text: pickText(rand) })
    return { recorded: { part, kind: 'added', subject: `${letter}${n}` } }
  }
  const at = Math.floor(rand() * list.length)
  if (op === 1) {
    if (part === 'acceptance' && list.length < 2) return null
    const removed = list.splice(at, 1)[0]!
    return { recorded: { part, kind: 'removed', subject: removed.id } }
  }
  list[at] = { ...list[at]!, text: `${list[at]!.text} changed` }
  return { recorded: { part, kind: 'edited', subject: list[at]!.id } }
}

test('P1: Lead bounds soundness, seed 1ead, 200 cases', () => {
  const rand = mulberry32(P1_SEED)
  const seen = new Set<ForbiddenPart>()
  for (let index = 0; index < propertyCases(P1_CASES); index++) {
    const { base: generated } = generateLeadBase(rand)
    const from = generated.contract!
    const { next: allowed } = allowedEdit(rand, from)
    const allowedAcceptance = generated.acceptance === null ? (rand() < 0.5 ? undefined : '   ') : ` ${generated.acceptance} `
    expect(leadBoundsViolations(generated, { acceptance: allowedAcceptance, contract: allowed })).toEqual([])
    const tampered = structuredClone(allowed)
    const edit = forbiddenEdit(rand, tampered, from, generated.acceptance)
    if (!edit) continue
    seen.add(edit.recorded.part)
    const violations = leadBoundsViolations(generated, { acceptance: edit.acceptance, contract: tampered })
    expect(violations).toContainEqual({ subject: edit.recorded.subject, kind: edit.recorded.kind })
    const others = violations.filter(violation => violation.subject !== edit.recorded.subject)
    for (const other of others) {
      expect(edit.recorded.kind).toBe('removed')
      expect(other.kind).toBe('moved')
      expect(other.subject[0]).toBe(edit.recorded.subject[0])
    }
  }
  expect(seen).toEqual(new Set<ForbiddenPart>(['acceptance', 'invariants', 'excluded', 'verification', 'criteria']))
})
