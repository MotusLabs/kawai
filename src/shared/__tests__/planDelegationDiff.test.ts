// plan-lead-delegation D1, D4, D5: `delegate` normalization and structure,
// the operational diff (rows O1–O20 verbatim), inheritance, the domain
// rules, and Q1 — diff soundness against the generator's recorded kinds,
// never the function's own output.
import { describe, expect, test } from 'bun:test'
import { normalizePlanContent, type PlanContent } from '../plans'
import { planStructureErrors } from '../planChecks'
import { inheritanceOf, inheritanceViolations, itemDomain, operationalDiff, warningDomain } from '../planDelegation'
import { planInput } from './planFixtures'
import { mulberry32 } from './contractFixtures'
import { propertyCases } from '../../server/__tests__/helpers/propertyCases'

const base = (overrides: Record<string, unknown> = {}): PlanContent => normalizePlanContent(planInput({
  roles: [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'lead', profiles: [] }],
  leadGroup: 'lead',
  extraChecks: [{ name: 'smoke', description: 'Smoke run', command: 'bun run smoke' }],
  delegate: { operationalRevisions: true },
  changes: [
    { change: 'api', dependsOn: [], group: 'middle-devs', acceptance: ['API lands'], extraChecks: [], guidance: '' },
    { change: 'ui', dependsOn: ['api'], group: 'middle-devs', acceptance: [], extraChecks: [], guidance: 'Use the store' },
    { change: 'docs', dependsOn: [], group: 'middle-devs', acceptance: [], extraChecks: [], guidance: '' },
  ],
  ...overrides,
}))

type Edit = (content: PlanContent) => void
const edit = (fn: Edit): PlanContent => {
  const next = structuredClone(base())
  fn(next)
  return normalizePlanContent(next)
}

describe('delegate in plan content (D1)', () => {
  // @covers: plan-delegation › Plan content may delegate to the Lead role › Delegation without a Lead role refused
  test('a delegation without a Lead role is a structure error naming it', () => {
    const content = normalizePlanContent(planInput({ delegate: { start: true } }))
    expect(planStructureErrors(content).some(error => error.includes('delegate') && error.includes('Lead role'))).toBe(true)
    expect(planStructureErrors(base())).toEqual([])
  })

  test('only true switches are kept; none on omits the field', () => {
    expect(normalizePlanContent(planInput({ delegate: { start: false } }))).not.toHaveProperty('delegate')
    expect(normalizePlanContent(planInput({ delegate: {} }))).not.toHaveProperty('delegate')
    expect(normalizePlanContent(planInput({ delegate: { start: 'yes', deliveryDecisions: true, other: true } })).delegate).toEqual({ deliveryDecisions: true })
    expect(normalizePlanContent(planInput())).toEqual(normalizePlanContent(planInput({ delegate: { start: false } })))
  })
})

// Rows O1–O20, verbatim: edit → result.
const O: Array<[string, string, Edit, string[]]> = [
  ['O1', 'role profiles changed to []', c => { c.roles[0]!.profiles = [] }, []],
  ['O2', 'role group added', c => { c.roles.push({ group: 'qa', profiles: [] }) }, []],
  ['O3', 'change group changed', c => { c.changes[0]!.group = 'senior-devs' }, []],
  ['O4', 'change reviewGroup set', c => { c.changes[0]!.reviewGroup = 'reviewers' }, []],
  ['O5', 'plan reviewGroup changed', c => { c.reviewGroup = 'middle-devs' }, []],
  ['O6', 'guidance changed', c => { c.changes[1]!.guidance = 'New pins' }, []],
  ['O7', 'dependsOn edge added', c => { c.changes[2]!.dependsOn = ['api'] }, []],
  ['O8', 'plan check added; change check added', c => {
    c.extraChecks.push({ name: 'e2e', description: 'E2E', command: null })
    c.changes[0]!.extraChecks.push({ name: 'perf', description: 'Perf', command: null })
  }, []],
  ['O9', 'dependsOn edge removed', c => { c.changes[1]!.dependsOn = [] }, ['changes[ui].dependsOn']],
  ['O10', 'plan check removed', c => { c.extraChecks = [] }, ['extraChecks']],
  ['O11', 'check command edited', c => { c.extraChecks[0]!.command = 'bun run smoke --all' }, ['extraChecks']],
  ['O12', 'goal edited', c => { c.goal = 'Another goal' }, ['goal']],
  ['O13', 'change added', c => { c.changes.push({ ...c.changes[1]!, change: 'extra', dependsOn: [] }) }, ['changes']],
  ['O14', 'changes reordered', c => { c.changes.reverse() }, ['changes']],
  ['O15', 'change acceptance edited', c => { c.changes[0]!.acceptance = ['API lands twice'] }, ['changes[api].acceptance']],
  ['O16', 'fixes edited', c => { c.changes[0]!.fixes = ['task-1'] }, ['changes[api].fixes']],
  ['O17', 'landing changed', c => { c.landing = { mode: 'integration-branch', branch: 'integration/x' } }, ['landing']],
  ['O18', 'leadGroup changed', c => { c.leadGroup = 'reviewers' }, ['leadGroup']],
  ['O19', 'delegate changed', c => { c.delegate = { operationalRevisions: true, start: true } }, ['delegate']],
  ['O20', 'goal, landing, and a removed check', c => { c.goal = 'Other'; c.landing = { mode: 'integration-branch', branch: 'integration/x' }; c.extraChecks = [] }, ['goal', 'extraChecks', 'landing']],
]

describe('operationalDiff rows O1–O20 (D5)', () => {
  // One literal title per row, so a coverage citation can name it.
  const row = (id: string) => {
    const [, , fn, expected] = O.find(entry => entry[0] === id)!
    expect(operationalDiff(base(), edit(fn))).toEqual(expected)
  }
  test('the table holds O1–O20, each with its literal test below', () => {
    expect(O.map(entry => entry[0])).toEqual(Array.from({ length: 20 }, (_, index) => `O${index + 1}`))
  })
  test('O1: role profiles changed to []', () => row('O1'))
  test('O2: role group added', () => row('O2'))
  test('O3: change group changed', () => row('O3'))
  test('O4: change reviewGroup set', () => row('O4'))
  test('O5: plan reviewGroup changed', () => row('O5'))
  test('O6: guidance changed', () => row('O6'))
  test('O7: dependsOn edge added', () => row('O7'))
  test('O8: plan check added; change check added', () => row('O8'))
  test('O9: dependsOn edge removed', () => row('O9'))
  test('O10: plan check removed', () => row('O10'))
  test('O11: check command edited', () => row('O11'))
  test('O12: goal edited', () => row('O12'))
  test('O13: change added', () => row('O13'))
  test('O14: changes reordered', () => row('O14'))
  test('O15: change acceptance edited', () => row('O15'))
  test('O16: fixes edited', () => row('O16'))
  test('O17: landing changed', () => row('O17'))
  test('O18: leadGroup changed', () => row('O18'))
  test('O19: delegate changed', () => row('O19'))
  test('O20: goal, landing, and a removed check', () => row('O20'))
})

describe('inheritance (D4)', () => {
  const approved = { revision: 3, content: base(), pin: { strategyId: 's', revision: 1, hash: 'h' } }
  test('inherits when delegated, pins equal, and the diff is empty', () => {
    expect(inheritanceOf(approved, edit(c => { c.roles[0]!.profiles = [] }), approved.pin)).toBe(3)
  })
  test('a goal edit, a moved pin, a missing grant, or no approved revision inherit nothing', () => {
    expect(inheritanceOf(approved, edit(c => { c.goal = 'x' }), approved.pin)).toBeNull()
    expect(inheritanceOf(approved, base(), { ...approved.pin, revision: 2 })).toBeNull()
    expect(inheritanceViolations(approved, base(), null)).toEqual(['pin'])
    const ungranted = { ...approved, content: base({ delegate: { start: true } }) }
    expect(inheritanceOf(ungranted, base({ delegate: { start: true } }), approved.pin)).toBeNull()
    expect(inheritanceOf(null, base(), null)).toBeNull()
  })
})

describe('domains (D2)', () => {
  const row = (kind: 'alignment' | 'question' | 'finding', payload: unknown) => ({ id: 'x', kind, payload })
  // The domain helper alone. Not the witness of plan-validation's `Missing
  // domain reads as product` (a question stored and shown as product).
  test('a missing or unknown domain reads as product', () => {
    expect(itemDomain(row('question', { text: 'q' }))).toBe('product')
    expect(itemDomain(row('question', { text: 'q', domain: 'ops' }))).toBe('product')
    expect(itemDomain(row('finding', { text: 'f', domain: 'delivery' }))).toBe('delivery')
    expect(itemDomain(row('alignment', { conditions: [{ text: 'c', gate: 'start', domain: 'delivery' }, { text: 'd', gate: 'start' }] }), 0)).toBe('delivery')
    expect(itemDomain(row('alignment', { conditions: [{ text: 'c', gate: 'start', domain: 'delivery' }] }), 1)).toBe('product')
  })
  test('check warnings are delivery; finding warnings take the finding\'s domain', () => {
    const rows = [{ id: 'f1', kind: 'finding' as const, payload: { domain: 'delivery' } }, { id: 'f2', kind: 'finding' as const, payload: {} }]
    expect(warningDomain('relations:overlap:a+b:cap', rows)).toBe('delivery')
    expect(warningDomain('change-claimed-elsewhere:api', rows)).toBe('delivery')
    expect(warningDomain('finding:f1', rows)).toBe('delivery')
    expect(warningDomain('finding:f2', rows)).toBe('product')
    expect(warningDomain('finding:gone', rows)).toBe('product')
  })
})

// Q1: kinds O1–O8 are operational; each forbidden kind yields exactly its names.
type Kind = { kind: string; forbidden: boolean; apply: (c: PlanContent, rand: () => number) => string[] }
const pick = <T>(rand: () => number, list: readonly T[]): T => list[Math.floor(rand() * list.length)]!
const KINDS: Kind[] = [
  { kind: 'profiles', forbidden: false, apply: (c, r) => { pick(r, c.roles).profiles = [`p${Math.floor(r() * 9)}`]; return [] } },
  { kind: 'role-added', forbidden: false, apply: c => { if (!c.roles.some(role => role.group === 'qa')) c.roles.push({ group: 'qa', profiles: [] }); return [] } },
  { kind: 'group', forbidden: false, apply: (c, r) => { pick(r, c.changes).group = pick(r, ['lead', 'reviewers', 'middle-devs']); return [] } },
  { kind: 'change-review', forbidden: false, apply: (c, r) => { pick(r, c.changes).reviewGroup = 'reviewers'; return [] } },
  { kind: 'plan-review', forbidden: false, apply: c => { c.reviewGroup = 'lead'; return [] } },
  { kind: 'guidance', forbidden: false, apply: (c, r) => { pick(r, c.changes).guidance = `g${r()}`; return [] } },
  { kind: 'edge-added', forbidden: false, apply: c => { const last = c.changes.at(-1)!; if (c.changes.length > 1 && !last.dependsOn.includes(c.changes[0]!.change)) last.dependsOn.push(c.changes[0]!.change); return [] } },
  { kind: 'check-added', forbidden: false, apply: (c, r) => { pick(r, c.changes).extraChecks.push({ name: `n${Math.floor(r() * 1e6)}`, description: 'd', command: null }); return [] } },
  { kind: 'goal', forbidden: true, apply: c => { c.goal += '!'; return ['goal'] } },
  { kind: 'landing', forbidden: true, apply: c => { c.landing = { mode: 'integration-branch', branch: 'integration/q1' }; return ['landing'] } },
  { kind: 'acceptance', forbidden: true, apply: c => { c.changes[0]!.acceptance.push('more'); return [`changes[${c.changes[0]!.change}].acceptance`] } },
  { kind: 'plan-check-removed', forbidden: true, apply: c => { c.extraChecks = []; return ['extraChecks'] } },
  { kind: 'lead', forbidden: true, apply: c => { c.leadGroup = 'reviewers'; return ['leadGroup'] } },
]

function generated(rand: () => number): PlanContent {
  const count = 1 + Math.floor(rand() * 5)
  const names = Array.from({ length: count }, (_, index) => `change-${index}`)
  return normalizePlanContent(planInput({
    changes: names.map((change, index) => ({
      change, dependsOn: index > 0 && rand() < 0.5 ? [names[index - 1]] : [], group: 'middle-devs', acceptance: [`a${index}`],
      extraChecks: rand() < 0.5 ? [{ name: `c${index}`, description: 'd', command: 'x' }] : [], guidance: '',
    })),
    extraChecks: [{ name: 'smoke', description: 'Smoke', command: 'bun run smoke' }],
    roles: [{ group: 'middle-devs', profiles: [] }, { group: 'reviewers', profiles: [] }, { group: 'lead', profiles: [] }],
    leadGroup: 'lead',
  }))
}

describe('Q1 diff soundness (D5)', () => {
  const CASES = 200
  test('Q1: 200 seeded edit sequences match the recorded kinds (seed 0xde1e)', () => {
    const rand = mulberry32(0xde1e)
    for (let i = 0; i < propertyCases(CASES); i += 1) {
      const original = generated(rand)
      const next = structuredClone(original)
      const steps = 1 + Math.floor(rand() * 4)
      for (let s = 0; s < steps; s += 1) pick(rand, KINDS.filter(kind => !kind.forbidden)).apply(next, rand)
      expect({ i, diff: operationalDiff(original, normalizePlanContent(next)) }).toEqual({ i, diff: [] })
      const forbidden = pick(rand, KINDS.filter(kind => kind.forbidden))
      const names = forbidden.apply(next, rand)
      expect({ i, kind: forbidden.kind, diff: operationalDiff(original, normalizePlanContent(next)) }).toEqual({ i, kind: forbidden.kind, diff: names })
    }
  })
})
