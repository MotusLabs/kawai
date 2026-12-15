// The Plans view's delegation provenance (plan-lead-delegation D9, task
// 5.2), on the whole view: the plan detail names the Lead role and its
// switches; each item shows its domain; each effective decision its decider
// and, when inherited, its source revision; the owner's Revoke sends a
// `revoke` naming the revision and target; a revoked target reads
// unresolved and offers its control again, through the shared
// `effectiveDecision` rule (owner precedence); and a superseded revision the
// running execution reads keeps its section with Revoke (OR).
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import { normalizePlanContent, type PlanRevision } from '@shared/plans'
import type { AssessmentRow, DecisionRecord, PlanRevisionValidation } from '@shared/planValidation'
import TeamPlansView from '../components/team/TeamPlansView'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { planDetail, planSummary } from './planViewFixtures'

afterEach(() => { useTeamPlanStore.setState({ views: {} }) })

const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const at = (minute: number) => `2026-10-14T00:${String(minute).padStart(2, '0')}:00.000Z`
const pin = { strategyId: 's1', revision: 3, hash: 'abcdef0123456789' }
const CONTENT = normalizePlanContent({
  goal: 'Ship', changes: [{ change: 'api', group: 'middle-devs' }], roles: [{ group: 'leads', profiles: [] }],
  leadGroup: 'leads', delegate: { deliveryDecisions: true, start: true },
})
const revision = (number: number, status: PlanRevision['status'], content = CONTENT): PlanRevision => ({
  revision: number, status, content, contentHash: `hash-${number}`, pin, author: { kind: 'agent', sessionId: 'lead' }, createdAt: at(0),
})

/** Revision 1's alignment: one delivery acceptance condition (`pas-a#0`) and one untagged one (`pas-a#1`); plus a product question. */
const ALIGNMENT: AssessmentRow = {
  id: 'pas-a', revision: 1, kind: 'alignment', author: { kind: 'agent', sessionId: 'rev' }, createdAt: at(1),
  payload: {
    assessment: 'aligned-with-conditions', outcomes: [], experiment: null, conflicts: [], rationale: 'two conditions',
    conditions: [{ text: 'The smoke run passes', gate: 'acceptance', domain: 'delivery' }, { text: 'Docs are updated', gate: 'acceptance' }],
  },
}
const QUESTION: AssessmentRow = {
  id: 'pas-q', revision: 1, kind: 'question', author: { kind: 'agent', sessionId: 'rev' }, createdAt: at(2),
  payload: { text: 'Which base?', mandatory: false, subject: null, domain: 'delivery' },
}
const lead = (id: string, target: string, minute: number, on = 1): DecisionRecord => ({
  id, kind: 'resolve-condition', target, text: `lead note ${minute}`, scope: null, createdAt: at(minute), revision: on, actor: { kind: 'agent', sessionId: 'lead-1' },
})
const owner = (id: string, kind: DecisionRecord['kind'], target: string, minute: number): DecisionRecord => ({
  id, kind, target, text: `owner ${kind} ${minute}`, scope: null, createdAt: at(minute),
})
const entry = (number: number, decisions: DecisionRecord[], assessments: AssessmentRow[] = [ALIGNMENT, QUESTION]): PlanRevisionValidation =>
  ({ revision: number, standing: { state: 'not-validated' }, report: null, assessments, decisions })

/** The whole Plans view on a plan whose `revisions` include an approved one, with `validation` pushed. */
function mount(revisions: PlanRevision[], validation: PlanRevisionValidation[]) {
  const approved = revisions.find(row => row.status === 'approved')?.revision ?? null
  useTeamPlanStore.getState().open('/repo', 'p1')
  const plan = planSummary('p1', approved === null ? { state: 'draft' } : { state: 'ready', currentApprovedRevision: approved })
  const detail = planDetail(plan, { revisions })
  act(() => {
    useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath: '/repo', teamId: 't', plans: [detail.plan] })
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail, validation })
  })
  const sent: ClientMessage[] = []
  let renderer!: TestRenderer.ReactTestRenderer
  const element = () => <TeamPlansView teamPath="/repo" view={useTeamPlanStore.getState().views['/repo']!}
    sendMessage={message => { sent.push(message) }} connected connectionEpoch={0} sessions={[]} onCaptureStrategy={() => {}} />
  act(() => { renderer = TestRenderer.create(element(), { createNodeMock: () => ({ focus: () => {} }) }) })
  const all = (testId: string) => renderer.root.findAllByProps({ 'data-testid': testId })
  const byId = (testId: string) => all(testId)[0]!
  const apply = (next: PlanRevisionValidation[]) => act(() => {
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail, validation: next })
    renderer.update(element())
  })
  return { renderer, sent, all, byId, apply, unmount: () => act(() => renderer.unmount()) }
}

const ROW = 'plan-validation-1-carried-pas-a-0'

test('the plan detail names the Lead role and its delegated switches', () => {
  const view = mount([revision(1, 'approved')], [entry(1, [])])
  expect(textOf(view.byId('plan-delegation'))).toContain('Lead role leads; delegated: delivery decisions, Start.')
  view.unmount()
  const plain = mount([revision(1, 'approved', normalizePlanContent({ goal: 'Ship', changes: [{ change: 'api', group: 'middle-devs' }] }))], [entry(1, [])])
  expect(textOf(plain.byId('plan-delegation'))).toContain('No Lead role: only the human decides, approves, and starts.')
  plain.unmount()
})

test('each item shows its domain; a missing domain reads as product', () => {
  const view = mount([revision(1, 'approved')], [entry(1, [])])
  expect(view.byId(`${ROW}-domain`).props['data-domain']).toBe('delivery')
  expect(view.byId('plan-validation-1-carried-pas-a-1-domain').props['data-domain']).toBe('product')
  view.unmount()
})

// Not the witness of `Owner revokes a Lead resolution` (the condition unresolved again and a waiting change still held: delegationRevokeHold R8 and
// delegationLandingComposed C3–C3b). This row is the view's half: the Revoke it sends and the resolved line it drops once the revoke is pushed.
test('a Lead-decided condition shows its session, and Revoke sends the owner\'s revoke on that revision and target', () => {
  const view = mount([revision(1, 'approved')], [entry(1, [lead('pvd-l', 'pas-a#0', 10)])])
  expect(textOf(view.byId(`${ROW}-resolved`))).toBe('Resolved: lead note 10')
  expect(view.byId(`${ROW}-decider`).props['data-decider']).toBe('lead-1')
  expect(textOf(view.byId(`${ROW}-decider`))).toBe('by Lead lead-1')
  act(() => { view.byId('plan-revoke-1-pas-a#0').props.onClick() })
  act(() => {
    view.byId('plan-revoke-1-pas-a#0-dialog').findByType('textarea').props.onChange({ target: { value: 'not signed off' } })
  })
  act(() => { view.byId('plan-revoke-1-pas-a#0-confirm').props.onClick() })
  expect(view.sent.filter(message => message.type === 'team-plan-validation-decide')).toEqual([expect.objectContaining({
    type: 'team-plan-validation-decide', planId: 'p1', revision: 1, kind: 'revoke', target: 'pas-a#0', text: 'not signed off', scope: null,
  })])
  // The pushed revoke: the condition reads unresolved and offers Resolve condition again.
  view.apply([entry(1, [lead('pvd-l', 'pas-a#0', 10), owner('pvd-r', 'revoke', 'pas-a#0', 11)])])
  expect(view.all(`${ROW}-resolved`)).toHaveLength(0)
  expect(view.all('plan-resolve-1-pas-a-0')).toHaveLength(1)
  view.unmount()
})

test('owner precedence: an older owner resolution outranks a newer Lead one, and the decider is the owner', () => {
  const view = mount([revision(1, 'approved')], [entry(1, [owner('pvd-o', 'resolve-condition', 'pas-a#0', 10), lead('pvd-l', 'pas-a#0', 20)])])
  expect(textOf(view.byId(`${ROW}-resolved`))).toBe('Resolved: owner resolve-condition 10')
  expect(view.byId(`${ROW}-decider`).props['data-decider']).toBe('owner')
  view.unmount()
})

test('an inherited condition and its inherited Lead resolution name their source revision', () => {
  const view = mount([revision(1, 'superseded'), revision(2, 'approved')], [entry(2, [lead('pvd-l', 'pas-a#0', 10)])])
  expect(textOf(view.byId('plan-validation-2-carried-pas-a-0-source'))).toBe(' (inherited from revision 1)')
  expect(textOf(view.byId('plan-validation-2-carried-pas-a-0-decider-inherited'))).toBe(' (inherited from revision 1)')
  view.unmount()
})

test('a superseded revision the running execution reads keeps its section with Revoke (OR)', () => {
  const view = mount([revision(1, 'superseded'), revision(2, 'approved')], [entry(1, [lead('pvd-l', 'pas-a#0', 10)]), entry(2, [])])
  expect(view.all('plan-running-superseded-1')).toHaveLength(1)
  expect(view.all('plan-validation-1')).toHaveLength(1)
  expect(view.all('plan-revoke-1-pas-a#0')).toHaveLength(1)
  view.unmount()
})

const answer = (id: string, target: string, minute: number, by: 'owner' | 'lead'): DecisionRecord => ({
  id, kind: 'answer', target, text: `${by} answer ${minute}`, scope: null, createdAt: at(minute), revision: 1,
  ...(by === 'lead' ? { actor: { kind: 'agent' as const, sessionId: 'lead-1' } } : {}),
})
const QUESTION_2: AssessmentRow = { ...QUESTION, id: 'pas-q2', revision: 2 }

/** Revision 2's report (the question list shows under one): no findings, one unanswered question. */
const REPORT_2 = {
  id: 'pvr-2', planId: 'p1', revision: 2, seq: 1, inputHash: 'h', inputs: {
    checksVersion: 1, plan: { planId: 'p1', revision: 2, contentHash: 'hash-2' }, impactStateKey: 'impact',
    adapter: { tool: 'openspec' as const, version: '1.14.2', capabilities: [] }, changes: [],
    catalog: { groups: {}, profiles: 'p' }, claims: { branch: [], changes: {} }, records: { assessments: [], decisions: [] },
  },
  findings: [], relations: [], evidence: { changes: {}, branch: null, capacity: [] },
  readiness: {
    ready: false, errors: [], unansweredQuestions: ['pas-q2'], unacceptedWarnings: [],
    alignment: { state: 'unassessed' as const, reason: null, effective: null }, carriedConditions: [],
  },
  ready: false, requestedBy: { kind: 'human' as const, sessionId: null }, createdAt: at(30), dryRun: false as const,
} as NonNullable<PlanRevisionValidation['report']>

/** The Answer dialog's prefill on revision 2's question, reused from revision 1's answers to the same text. */
function prefill(earlier: DecisionRecord[]): string {
  const asked: PlanRevisionValidation = { ...entry(2, [], [QUESTION_2]), standing: { state: 'blocked', reportSeq: 1 }, report: REPORT_2 }
  const view = mount([revision(1, 'approved'), revision(2, 'in_review')], [entry(1, earlier, [QUESTION]), asked])
  act(() => { view.byId('plan-answer-2-pas-q2').props.onClick() })
  const text = view.byId('plan-answer-2-pas-q2-dialog').findAllByType('textarea')[0]!.props.value as string
  view.unmount()
  return text
}

test('the reused answer is the effective one: an owner answer after a Lead answer wins, and a revoked answer offers nothing', () => {
  expect(prefill([answer('pvd-l', 'pas-q', 10, 'lead'), answer('pvd-o', 'pas-q', 20, 'owner')])).toBe('owner answer 20')
  expect(prefill([answer('pvd-o', 'pas-q', 10, 'owner'), answer('pvd-l', 'pas-q', 20, 'lead')])).toBe('owner answer 10')
  expect(prefill([answer('pvd-l', 'pas-q', 10, 'lead'), owner('pvd-r', 'revoke', 'pas-q', 20)])).toBe('')
  expect(prefill([answer('pvd-l', 'pas-q', 10, 'lead')])).toBe('lead answer 10')
})

/** A question raised with no `domain` at all: the row `plan_assess` stores for one. */
const UNTAGGED: AssessmentRow = {
  id: 'pas-q3', revision: 2, kind: 'question', author: { kind: 'agent', sessionId: 'rev' }, createdAt: at(3),
  payload: { text: 'Which base?', mandatory: false, subject: null },
}

// @covers: plan-validation › Agents raise questions and findings; only the owner answers or accepts › Missing domain reads as product
test('a question raised without a domain is listed under Questions as a product question', () => {
  const asked: PlanRevisionValidation = { ...entry(2, [], [UNTAGGED, QUESTION_2]), standing: { state: 'blocked', reportSeq: 1 }, report: REPORT_2 }
  const view = mount([revision(1, 'approved'), revision(2, 'in_review')], [entry(1, []), asked])
  const row = view.byId('plan-validation-2-question-pas-q3')
  expect({
    listed: view.byId('plan-validation-2-questions').findAll(node => node.props['data-testid'] === 'plan-validation-2-question-pas-q3').length,
    row: textOf(row),
    tags: row.findAll(node => node.props['data-domain'] !== undefined).map(node => [textOf(node), node.props['data-domain']]),
  }).toEqual({ listed: 1, row: 'Optional: Which base? [product]Answer', tags: [['[product]', 'product']] })
  // Control: the question tagged `delivery` beside it keeps its tag.
  expect(textOf(view.byId('plan-validation-2-question-pas-q2-domain'))).toBe('[delivery]')
  view.unmount()
})
