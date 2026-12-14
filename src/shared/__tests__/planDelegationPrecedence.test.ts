// plan-lead-delegation D3 (invariant OP): rows R1–R6 and R9–R11 of the
// effective-decision table, pure over decision sequences on one target and
// one view, and Q2 — readiness and the live carried conditions agree with a
// fold model of OP over every revision's view of random chains with equal
// timestamps. R7, R8, and R12–R12d run through the services elsewhere.
import { describe, expect, test } from 'bun:test'
import { carriedConditionsOf, validationReadiness, type AssessmentRow, type DecisionRecord } from '../planValidation'
import { decidedAs, effectiveDecision } from '../planDelegation'
import { mulberry32 } from './contractFixtures'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'

const OWNER = { kind: 'human' as const, sessionId: null }
const L = { kind: 'agent' as const, sessionId: 'chat-lead-1' }
const L2 = { kind: 'agent' as const, sessionId: 'chat-lead-2' }

let seq = 0
const d = (actor: DecisionRecord['actor'], kind: DecisionRecord['kind'], at = '2026-12-01T00:00:00Z', target = 't'): DecisionRecord => ({
  id: `pvd-${++seq}`, kind, target, text: 'why', scope: null, createdAt: at, actor,
})
const decided = (sequence: DecisionRecord[]) => decidedAs(sequence, 'accept-warning', 't')

// Rows R1–R6, R9–R11, verbatim: sequence (insertion order) → decided.
describe('effective decision rows (D3)', () => {
  test('R1: no decision → not decided', () => expect(decided([])).toBe(false))
  test('R2: owner accept → decided', () => expect(decided([d(OWNER, 'accept-warning')])).toBe(true))
  test('R3: L accept → decided', () => expect(decided([d(L, 'accept-warning')])).toBe(true))
  test('R4: owner accept, owner revoke → not decided', () => expect(decided([d(OWNER, 'accept-warning'), d(OWNER, 'revoke')])).toBe(false))
  test('R5: L accept, owner revoke → not decided', () => expect(decided([d(L, 'accept-warning'), d(OWNER, 'revoke')])).toBe(false))
  test('R6: owner accept, owner revoke, owner accept → decided', () => {
    expect(decided([d(OWNER, 'accept-warning'), d(OWNER, 'revoke'), d(OWNER, 'accept-warning')])).toBe(true)
  })
  // @covers: plan-validation › Readiness is derived from the report › A Lead decision after an owner revoke
  test('R9: owner revoke, then a newer L accept (written past the service) → not decided', () => {
    expect(decided([d(OWNER, 'revoke', '2026-12-01T00:00:00Z'), d(L, 'accept-warning', '2026-12-02T00:00:00Z')])).toBe(false)
  })
  test('R10: owner accept on A, newer L2 accept on N, view of N → decided, the owner\'s is effective', () => {
    const owner = { ...d(OWNER, 'accept-warning', '2026-12-01T00:00:00Z'), revision: 3 }
    const lead = { ...d(L2, 'accept-warning', '2026-12-02T00:00:00Z'), revision: 4 }
    expect(decided([owner, lead])).toBe(true)
    expect(effectiveDecision([owner, lead], 't')?.id).toBe(owner.id)
  })
  // @covers: plan-delegation › Owner decisions take precedence over the Lead's › Lead decisions supersede each other
  test('R11: L accept, L2 accept → decided, L2\'s is effective', () => {
    const later = d(L2, 'accept-warning')
    expect(effectiveDecision([d(L, 'accept-warning'), later], 't')?.id).toBe(later.id)
  })
  test('equal timestamps keep the view order; a decision on another target never counts', () => {
    const tie = '2026-12-01T00:00:00Z'
    expect(decided([d(OWNER, 'accept-warning', tie), d(OWNER, 'revoke', tie)])).toBe(false)
    expect(decided([d(OWNER, 'revoke', tie), d(OWNER, 'accept-warning', tie)])).toBe(true)
    expect(decided([d(OWNER, 'accept-warning', tie, 'other')])).toBe(false)
    expect(decidedAs([d(OWNER, 'answer')], 'accept-warning', 't')).toBe(false)
  })
  test('a decision without an actor (recorded before the change) reads as the owner\'s', () => {
    const legacy: DecisionRecord = { id: 'pvd-legacy', kind: 'revoke', target: 't', text: 'x', scope: null, createdAt: '2026-01-01T00:00:00Z' }
    expect(decided([legacy, d(L, 'accept-warning', '2026-12-01T00:00:00Z')])).toBe(false)
  })
})

// Q2: random chains of 1–3 revisions; owner and Lead decisions and owner revokes on 1–3 targets.
const TARGETS = ['a#0', 'a#1', 'q1'] as const
const kindOf = (target: string): DecisionRecord['kind'] => (target === 'q1' ? 'answer' : 'resolve-condition')
const assessments: AssessmentRow[] = [
  {
    id: 'a', revision: 1, kind: 'alignment', createdAt: '2026-11-01T00:00:00Z', author: { kind: 'agent', sessionId: 'chat-v' },
    payload: { assessment: 'aligned-with-conditions', outcomes: [], conditions: [{ text: 'c0', gate: 'start' }, { text: 'c1', gate: 'acceptance' }], experiment: null, conflicts: [], rationale: 'r' },
  },
  { id: 'q1', revision: 1, kind: 'question', createdAt: '2026-11-01T00:00:00Z', author: { kind: 'agent', sessionId: 'chat-v' }, payload: { text: 'q', mandatory: true, subject: null } },
]

/** The fold model of OP: the view in store order, owner state overriding Lead state. */
function model(view: readonly DecisionRecord[], target: string): boolean {
  let owner: string | null = null
  let lead: string | null = null
  for (const decision of view) {
    if (decision.target !== target) continue
    if (decision.actor?.kind === 'agent') lead = decision.kind
    else owner = decision.kind
  }
  return owner !== null ? owner !== 'revoke' : lead !== null
}

describe('Q2 owner precedence (D3)', () => {
  const CASES = 200
  test(`Q2: ${CASES} seeded chains agree with the fold model in readiness and the carried conditions (seed 0xde1e2)`, () => {
    const rand = mulberry32(0xde1e2)
    for (let i = 0; i < propertyCases(CASES); i += 1) {
      const length = 1 + Math.floor(rand() * 3)
      const count = 1 + Math.floor(rand() * 8)
      const targets = TARGETS.slice(0, 1 + Math.floor(rand() * 3))
      const rows: Array<DecisionRecord & { revision: number; insert: number }> = []
      for (let k = 0; k < count; k += 1) {
        const target = targets[Math.floor(rand() * targets.length)]!
        const roll = rand()
        const actor = roll < 0.4 ? OWNER : roll < 0.7 ? L : L2
        const kind = actor === OWNER && rand() < 0.4 ? 'revoke' : kindOf(target)
        const at = `2026-12-0${1 + Math.floor(rand() * 2)}T00:00:00Z`
        rows.push({ ...d(actor, kind, at, target), revision: 1 + Math.floor(rand() * length), insert: k })
      }
      for (let revision = 1; revision <= length; revision += 1) {
        // The store's total order over chain(revision): created_at, then insertion.
        const view = rows.filter(row => row.revision <= revision)
          .sort((x, y) => (x.createdAt === y.createdAt ? x.insert - y.insert : x.createdAt < y.createdAt ? -1 : 1))
        const readiness = validationReadiness([], { strategyId: 's', revision: 1, hash: 'h' }, assessments, view)
        const carried = carriedConditionsOf(assessments, view)
        const expected = {
          'a#0': model(view, 'a#0'), 'a#1': model(view, 'a#1'), q1: model(view, 'q1'),
        }
        const label = { i, revision }
        expect({ ...label, carried }).toEqual({ ...label, carried: readiness.carriedConditions })
        expect({ ...label, a0: carried[0]!.resolved, a1: carried[1]!.resolved, q1: !readiness.unansweredQuestions.includes('q1') })
          .toEqual({ ...label, a0: expected['a#0'], a1: expected['a#1'], q1: expected.q1 })
      }
    }
  })
})
