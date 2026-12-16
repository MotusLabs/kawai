// The Plans view's Validation section (plan-validation 11.1/11.2): standing
// badges with counts and changed parts, the report grouped by the four UX
// rows, each decision dialog's validation, refusal, and command-id replay,
// the reused answer prefill, the Unassessed capture link, the approve
// dialog's standing with an inline validation-current refusal, and every
// control disabled while disconnected. Then the condition controls
// (resolve-carried-conditions): design.md's tables K, C, H, B and T are
// committed below as data and each row is one case on the whole Plans view;
// the report boundary, the newest decision on a target and the Resolve
// condition dialog are each a table over both gates and every index.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { PlanRevision } from '@shared/plans'
import { normalizePlanContent } from '@shared/plans'
import type { AlignmentValue, AssessmentRow, DecisionRecord, Finding, PlanRevisionValidation } from '@shared/planValidation'
import { carriedConditionsOf } from '@shared/planValidation'
import TeamPlansView from '../components/team/TeamPlansView'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { planDetail, planSummary } from './planViewFixtures'

afterEach(() => { useTeamPlanStore.setState({ views: {} }) })

const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')

const pin = { strategyId: 's1', revision: 3, hash: 'abcdef0123456789' }
const revision = (number: number, status: PlanRevision['status']): PlanRevision => ({
  revision: number, status, content: normalizePlanContent({ goal: 'Ship', changes: [{ change: 'api', group: 'middle-devs' }] }),
  contentHash: `hash-${number}`, pin, author: { kind: 'agent', sessionId: 'lead' }, createdAt: '2026-10-14T00:00:00.000Z',
})

const finding = (key: string, severity: Finding['severity'], row: Finding['row'], message = key): Finding =>
  ({ check: key.split(':')[0]!, key, severity, row, subject: key, message })

const section = (overrides: Partial<PlanRevisionValidation> = {}): PlanRevisionValidation => ({
  revision: 1,
  standing: { state: 'not-validated' },
  report: null,
  assessments: [],
  decisions: [],
  ...overrides,
})

const report = (findings: Finding[], ready = false, extra: Partial<NonNullable<PlanRevisionValidation['report']>> = {}) => ({
  id: 'pvr-1', planId: 'p1', revision: 1, seq: 1, inputHash: 'h', inputs: {
    checksVersion: 1, plan: { planId: 'p1', revision: 1, contentHash: 'hash-1' }, impactStateKey: 'impact',
    adapter: { tool: 'openspec' as const, version: '1.14.2', capabilities: [] }, changes: [],
    catalog: { groups: {}, profiles: 'p' }, claims: { branch: [], changes: {} }, records: { assessments: [], decisions: [] },
  },
  findings, relations: [], evidence: { changes: {}, branch: null, capacity: [] },
  readiness: {
    ready, errors: findings.filter(entry => entry.severity === 'error').map(entry => entry.key),
    unansweredQuestions: [], unacceptedWarnings: findings.filter(entry => entry.severity === 'warning').map(entry => entry.key),
    alignment: { state: 'unassessed' as const, reason: null, effective: null }, carriedConditions: [],
  },
  ready, requestedBy: { kind: 'human' as const, sessionId: null }, createdAt: '2026-10-14T00:00:00.000Z', dryRun: false as const,
  ...extra,
})

const mount = (validation: PlanRevisionValidation[], revisionPin: PlanRevision['pin'] = pin, status: PlanRevision['status'] = 'in_review') => {
  useTeamPlanStore.getState().open('/repo', 'p1')
  // An approved revision is a Ready plan's: the view mounts its section through `currentApprovedRevision`.
  const plan = planSummary('p1', status === 'approved' ? { state: 'ready', currentApprovedRevision: 1 } : { state: 'draft' })
  const detail = planDetail(plan, { revisions: [{ ...revision(1, status), pin: revisionPin }] })
  act(() => {
    useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath: '/repo', teamId: 't', plans: [detail.plan] })
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail, validation })
  })
  const sent: ClientMessage[] = []
  let connected = true
  let renderer!: TestRenderer.ReactTestRenderer
  const sendMessage = (message: ClientMessage) => { sent.push(message) }
  const element = (epoch = 0) => <TeamPlansView teamPath="/repo" view={useTeamPlanStore.getState().views['/repo']!}
    sendMessage={sendMessage} connected={connected} connectionEpoch={epoch} sessions={[]} onCaptureStrategy={() => {}} />
  act(() => {
    renderer = TestRenderer.create(element(), { createNodeMock: _node => ({ focus: () => {} }) })
  })
  const rerender = (next: { connected?: boolean } = {}) => {
    if (next.connected !== undefined) connected = next.connected
    act(() => { renderer.update(element()) })
  }
  const byId = (testId: string) => renderer.root.findByProps({ 'data-testid': testId })
  const has = (testId: string) => renderer.root.findAllByProps({ 'data-testid': testId }).length > 0
  /** The server pushes a newer validation detail for the same plan. */
  const apply = (next: PlanRevisionValidation[]) => {
    act(() => { useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail, validation: next }) })
    rerender()
  }
  return { renderer, sent, rerender, byId, has, apply }
}

test('each standing badge: Not validated, Blocked with counts, Ready, Out of date naming parts', () => {
  const blocked = mount([section({
    standing: { state: 'blocked', reportSeq: 1 },
    report: report([finding('openspec-valid:api', 'error', 'intent'), finding('relations:overlap:a+b:chat', 'warning', 'scope')]),
  })])
  expect(textOf(blocked.byId('plan-validation-1-standing'))).toContain('Blocked')
  expect(textOf(blocked.byId('plan-validation-1-standing'))).toContain('1 error, 0 unanswered questions, 1 unaccepted warning')
  act(() => blocked.renderer.unmount())

  const ready = mount([section({ standing: { state: 'current', reportSeq: 2 }, report: report([], true) })])
  expect(textOf(ready.byId('plan-validation-1-standing'))).toContain('Ready')
  act(() => ready.renderer.unmount())

  const stale = mount([section({ standing: { state: 'out-of-date', reportSeq: 1, changedParts: ["api's artifacts", 'the group reviewers'] }, report: report([], true) })])
  expect(textOf(stale.byId('plan-validation-1-standing'))).toContain("Out of date (api's artifacts, the group reviewers)")
  act(() => stale.renderer.unmount())

  const none = mount([])
  expect(textOf(none.byId('plan-validation-1-standing'))).toContain('Not validated')
  act(() => none.renderer.unmount())
})

test('the report is grouped by the four rows', () => {
  const { byId } = mount([section({
    standing: { state: 'blocked', reportSeq: 1 },
    report: report([
      finding('strategy-impact:gate', 'error', 'alignment'),
      finding('openspec-valid:api', 'error', 'intent'),
      finding('implementation-contract:api', 'error', 'intent'),
      finding('relations:overlap:a+b:chat', 'warning', 'scope'),
      finding('capacity:middle-devs', 'evidence', 'readiness'),
    ]),
  })])
  expect(textOf(byId('plan-validation-1-row-alignment'))).toContain('strategy-impact')
  expect(textOf(byId('plan-validation-1-row-intent'))).toContain('openspec-valid')
  expect(textOf(byId('plan-validation-1-row-intent'))).toContain('implementation-contract')
  expect(textOf(byId('plan-validation-1-row-scope'))).toContain('relations')
  expect(textOf(byId('plan-validation-1-row-readiness'))).toContain('capacity')
})

test('an empty pin shows Unassessed with the capture link', () => {
  const { byId } = mount([], null)
  expect(textOf(byId('plan-validation-1-unassessed'))).toContain('Unassessed: no approved strategy')
  expect(byId('plan-validation-1-capture')).toBeTruthy()
})

test('Validate sends the wire message and disables while disconnected', () => {
  const { sent, byId, rerender } = mount([])
  act(() => { byId('plan-validate-1').props.onClick() })
  expect(sent.at(-1)).toMatchObject({ type: 'team-plan-validate', planId: 'p1', revision: 1 })
  rerender({ connected: false })
  expect(byId('plan-validate-1').props.disabled).toBe(true)
})

test('the answer dialog blocks on text, sends with its command id, and replays the same id', () => {
  const asked = section({
    standing: { state: 'blocked', reportSeq: 1 },
    report: report([], false, { readiness: {
      ready: false, errors: [], unansweredQuestions: ['pas-q1'], unacceptedWarnings: [],
      alignment: { state: 'unassessed', reason: null, effective: null }, carriedConditions: [],
    } }),
    assessments: [{ id: 'pas-q1', revision: 1, kind: 'question', payload: { text: 'which migration?', mandatory: true, subject: null }, author: { kind: 'agent', sessionId: 'dev' }, createdAt: '2026-10-14T00:00:00.000Z' }],
  })
  const { sent, byId, has } = mount([asked])
  // Open the answer dialog.
  act(() => { byId('plan-answer-1-pas-q1').props.onClick() })
  expect(has('plan-answer-1-pas-q1-dialog')).toBe(true)
  // Confirm blocks while the text is empty.
  expect(byId('plan-answer-1-pas-q1-confirm').props.disabled).toBe(true)
  const dialog = byId('plan-answer-1-pas-q1-dialog')
  act(() => { dialog.findByProps({ value: '' }).props.onChange({ target: { value: 'the documented one' } }) })
  expect(byId('plan-answer-1-pas-q1-confirm').props.disabled).toBe(false)
  act(() => { byId('plan-answer-1-pas-q1-confirm').props.onClick() })
  const answer = sent.at(-1)!
  expect(answer).toMatchObject({ type: 'team-plan-validation-decide', kind: 'answer', target: 'pas-q1', text: 'the documented one', planId: 'p1', revision: 1 })
  const commandId = (answer as { commandId: string }).commandId
  // A resend of the same payload keeps the command id (a lost result replays).
  act(() => { byId('plan-answer-1-pas-q1-confirm').props.onClick() })
  expect((sent.at(-1) as { commandId: string }).commandId).toBe(commandId)
})

test('a refusal keeps the dialog open with Confirm off until reopened', () => {
  const asked = section({
    standing: { state: 'blocked', reportSeq: 1 },
    report: report([]),
    assessments: [{ id: 'pas-q1', revision: 1, kind: 'question', payload: { text: 'which?', mandatory: true, subject: null }, author: { kind: 'agent', sessionId: 'dev' }, createdAt: '2026-10-14T00:00:00.000Z' }],
  })
  const { sent, byId, has } = mount([asked])
  act(() => { byId('plan-answer-1-pas-q1').props.onClick() })
  const dialog = byId('plan-answer-1-pas-q1-dialog')
  act(() => { dialog.findByProps({ value: '' }).props.onChange({ target: { value: 'an answer' } }) })
  act(() => { byId('plan-answer-1-pas-q1-confirm').props.onClick() })
  // The send recorded a pending request; the server refuses it.
  const pendingId = (sent.find(message => message.type === 'team-plan-validation-decide') as { requestId: string } | undefined)?.requestId
  expect(pendingId).toBeTruthy()
  act(() => {
    useTeamPlanStore.getState().applyResult({ type: 'team-plan-result', teamPath: '/repo', requestId: pendingId!, error: 'not a question' })
  })
  expect(has('plan-answer-1-pas-q1-refused')).toBe(true)
  expect(byId('plan-answer-1-pas-q1-confirm').props.disabled).toBe(true)
})

test('an earlier revision answer to the same question prefills the dialog', () => {
  const earlier = section({
    revision: 0,
    standing: { state: 'not-validated' },
    assessments: [{ id: 'pas-old', revision: 0, kind: 'question', payload: { text: 'which migration?', mandatory: true, subject: null }, author: { kind: 'agent', sessionId: 'dev' }, createdAt: '2026-10-13T00:00:00.000Z' }],
    decisions: [{ id: 'pvd-old', kind: 'answer', target: 'pas-old', text: 'the documented one', scope: null, createdAt: '2026-10-13T01:00:00.000Z' }],
  })
  const asked = section({
    standing: { state: 'blocked', reportSeq: 1 },
    report: report([]),
    assessments: [{ id: 'pas-q1', revision: 1, kind: 'question', payload: { text: 'which migration?', mandatory: true, subject: null }, author: { kind: 'agent', sessionId: 'dev' }, createdAt: '2026-10-14T00:00:00.000Z' }],
  })
  const { renderer, byId } = mount([earlier, asked])
  act(() => { byId('plan-answer-1-pas-q1').props.onClick() })
  const field = renderer.root.findByProps({ value: 'the documented one' })
  expect(field).toBeTruthy()
})

test('a warning finding carries its Accept control; unaccepted keys only', () => {
  const warned = section({
    standing: { state: 'blocked', reportSeq: 1 },
    report: report([finding('relations:overlap:api+ui:chat', 'warning', 'scope')]),
  })
  const { byId, has } = mount([warned])
  expect(has('plan-accept-1-relations:overlap:api+ui:chat')).toBe(true)
  act(() => { byId('plan-accept-1-relations:overlap:api+ui:chat').props.onClick() })
  expect(has('plan-accept-1-relations:overlap:api+ui:chat-dialog')).toBe(true)
})

test('the approve dialog shows the standing and an inline validation-current refusal with Validate', () => {
  const asked = section({ standing: { state: 'blocked', reportSeq: 1 }, report: report([finding('openspec-valid:api', 'error', 'intent')]) })
  const { sent, byId, rerender } = mount([asked])
  expect(textOf(byId('plan-approve-standing-1'))).toContain('Validation: Blocked')
  // A stored refusal lands in the view's failures: it renders inline.
  act(() => {
    const requestId = 'approve-req'
    useTeamPlanStore.getState().begin('/repo', requestId, 'approve')
    useTeamPlanStore.getState().applyResult({ type: 'team-plan-result', teamPath: '/repo', requestId,
      error: 'Approval refused: validation-current: report 1 not ready',
      failures: [{ name: 'validation-current', message: 'report 1 not ready: 1 errors, 0 unanswered questions, 1 unaccepted warnings, alignment not assessed' }] })
  })
  expect(textOf(byId('plan-approve-refused-1'))).toContain('report 1 not ready')
  expect(textOf(byId('plan-approve-refused-1'))).toContain('1 errors, 0 unanswered questions, 1 unaccepted warnings')
  act(() => { byId('plan-approve-refused-1-validate').props.onClick() })
  expect(sent.at(-1)).toMatchObject({ type: 'team-plan-validate', planId: 'p1', revision: 1 })
  // L-2: the refusal's Validate disables while another command is pending.
  // begin(B) alone would clear the failures that render the button, so the
  // reachable sequence is begin(A: approve), begin(B: validate), then A's
  // refused result — applyResult deletes only its own request id, so B keeps
  // the view busy while A's failures show the refusal and its Validate.
  const approveId = 'req-approve'
  act(() => {
    useTeamPlanStore.getState().begin('/repo', approveId, 'approve')
    useTeamPlanStore.getState().begin('/repo', 'req-validate', 'validate')
    useTeamPlanStore.getState().applyResult({ type: 'team-plan-result', teamPath: '/repo', requestId: approveId,
      error: 'Approval refused: validation-current', failures: [{ name: 'validation-current', message: 'not ready' }] })
  })
  // The view object rides a prop, so hand the tree the updated store state.
  rerender()
  expect(byId('plan-approve-refused-1-validate').props.disabled).toBe(true)
})

// --- resolve-carried-conditions: the condition controls ---

type Gate = 'ready' | 'start' | 'acceptance'
type AlignmentRow = Extract<AssessmentRow, { kind: 'alignment' }>
type View = ReturnType<typeof mount>
const at = (minute: number): string => `2026-10-14T00:${String(minute).padStart(2, '0')}:00.000Z`
/** An alignment assessment (`conditions` are gate and text pairs); `createdAt` alone says which is newest, the order the shared rule reads. */
const alignment = (id: string, assessment: AlignmentValue, conditions: Array<[gate: Gate, text: string]>, minute: number): AlignmentRow => ({
  id, revision: 1, kind: 'alignment', author: { kind: 'agent', sessionId: 'lead' }, createdAt: at(minute),
  payload: { assessment, outcomes: [], conditions: conditions.map(([gate, text]) => ({ gate, text })), experiment: null, conflicts: [], rationale: `${id} rationale` },
})
const resolution = (target: string, text: string, minute = 59): DecisionRecord =>
  ({ id: `pvd-${target}-${minute}`, kind: 'resolve-condition', target, text, scope: null, createdAt: at(minute) })
/** Two decisions on a target, oldest first: a resolved line shows the second. */
const decidedOn = (target: string): DecisionRecord[] => [resolution(target, 'an earlier note', 30), resolution(target, 'the dry run passed')]
/**
 * The section holding `assessments`. With `stored` (the targets its Ready
 * report holds resolved) the report carries the shared rule's conditions;
 * null means no report at all.
 */
const carrying = (assessments: AssessmentRow[], decisions: DecisionRecord[] = [], stored: string[] | null = []): PlanRevisionValidation => section({
  assessments, decisions,
  ...(stored === null ? {} : {
    standing: { state: 'current', reportSeq: 1 },
    report: report([], true, { readiness: {
      ready: true, errors: [], unansweredQuestions: [], unacceptedWarnings: [],
      alignment: { state: 'passes', reason: null, effective: null },
      carriedConditions: carriedConditionsOf(assessments, decisions).map(entry => ({ ...entry, resolved: stored.includes(entry.target) })),
    } }),
  }),
})
/** One condition row as tables K and C read it: its line without the control's label, and which named nodes it holds. */
const conditionRow = (view: View, kind: 'carried' | 'condition', target: string) => {
  const id = `plan-validation-1-${kind}-${target.replace('#', '-')}`
  const row = view.byId(id)
  const within = (testId: string) => row.findAll(node => node.props['data-testid'] === testId).length > 0
  return {
    // The delegation provenance (domain tag, decider, Revoke; plan-lead-delegation D9) has its own tests.
    line: textOf(row).replace('Resolve condition', '').replace(/ \[(product|delivery)\]/g, '').replace(/ — by (the owner|Lead \S+)( \(inherited from revision \d+\))? Revoke/g, ''),
    control: within(`plan-resolve-1-${target.replace('#', '-')}`),
    resolved: within(`${id}-resolved`),
    hint: within(`${id}-hint`),
  }
}
/** How many Resolve condition controls the whole view offers one target (invariant I2: at most one). */
const controlsFor = (view: View, target: string) => view.renderer.root.findAllByProps({ 'data-testid': `plan-resolve-1-${target.replace('#', '-')}` }).length
const unmount = (view: View) => act(() => view.renderer.unmount())

// design.md table C, verbatim: a report-backed condition row's inputs (gate, carried, newest, decided) and what it shows.
const C = [
  { id: 'C1', gate: 'ready', carried: false, newest: true, decided: false, control: true, reason: '', line: false },
  { id: 'C2', gate: 'ready', carried: false, newest: true, decided: true, control: false, reason: '', line: true },
  { id: 'C3', gate: 'start, acceptance', carried: true, newest: true, decided: '*', control: false, reason: 'listed under Start and acceptance conditions', line: false },
  { id: 'C4', gate: 'start, acceptance', carried: false, newest: false, decided: false, control: false, reason: 'not carried: a newer alignment assessment replaces this one', line: false },
  { id: 'C5', gate: 'start, acceptance', carried: false, newest: false, decided: true, control: false, reason: 'not carried: a newer alignment assessment replaces this one', line: true },
  { id: 'C6', gate: 'start, acceptance', carried: false, newest: true, decided: false, control: false, reason: 'not carried: a <assessment value> assessment carries no conditions', line: false },
  { id: 'C7', gate: 'start, acceptance', carried: false, newest: true, decided: true, control: false, reason: 'not carried: a <assessment value> assessment carries no conditions', line: true },
] as const
type CSpec = (typeof C)[number]
/** The two gates a row naming "start, acceptance" runs for. */
const BOTH: Gate[] = ['start', 'acceptance']
/**
 * The section realizing one table C row for `gate`: `pas-c` holds a `ready`
 * condition and then the row's, superseded by a newer alignment unless the
 * row is newest. A newest row that is not carried sits on an `aligned` assessment.
 */
const cSection = (spec: CSpec, gate: Gate, decided: boolean): PlanRevisionValidation => carrying([
  alignment('pas-c', spec.newest && !spec.carried && gate !== 'ready' ? 'aligned' : 'aligned-with-conditions', [['ready', 'A dry run passes'], [gate, 'CI is green']], 10),
  ...(spec.newest ? [] : [alignment('pas-new', 'aligned-with-conditions', [['start', 'A later condition']], 20)]),
], decided ? decidedOn(`pas-c#${gate === 'ready' ? 0 : 1}`) : [])
/** Table C's outcome for one row and gate, as the row reads: the row's own reason, its `<assessment value>` here `aligned`. */
const cLine = (spec: CSpec, gate: Gate): string => `condition ${gate === 'ready' ? 1 : 2} (${gate}): ${gate === 'ready' ? 'A dry run passes' : 'CI is green'}`
  + (spec.reason === '' ? '' : ` — ${spec.reason.replace('a <assessment value>', 'an aligned')}`)
  + (spec.line ? ' — Resolved: the dry run passed' : '')
const cCase = (id: CSpec['id'], gate: Gate, decided = false) => {
  const view = mount([cSection(C.find(entry => entry.id === id)!, gate, decided)])
  const target = `pas-c#${gate === 'ready' ? 0 : 1}`
  expect(conditionRow(view, 'condition', target)).toEqual({
    line: cLine(C.find(entry => entry.id === id)!, gate), control: id === 'C1', resolved: id === 'C2' || ((id === 'C5' || id === 'C7') && decided), hint: false,
  })
  // The one control a target may have: C1's in its row, or the carried list's for an undecided C3 target.
  expect(controlsFor(view, target)).toBe(id === 'C1' || (id === 'C3' && !decided) ? 1 : 0)
  unmount(view)
}
/** A C4–C7 row runs for the start and the acceptance gate; its assessment's own `ready` condition keeps its control. */
const cBoth = (id: CSpec['id'], decided: boolean) => {
  for (const gate of BOTH) cCase(id, gate, decided)
  const view = mount([cSection(C.find(entry => entry.id === id)!, 'start', decided)])
  expect(conditionRow(view, 'condition', 'pas-c#0')).toEqual({ line: 'condition 1 (ready): A dry run passes', control: true, resolved: false, hint: false })
  unmount(view)
}

test('C1: an unresolved ready condition offers Resolve condition, with no reason and no line', () => cCase('C1', 'ready'))
test('C2: a resolved ready condition shows its rationale and no control', () => cCase('C2', 'ready', true))
test('C3: a carried start or acceptance condition, decided or not, points to the list and shows no line', () => {
  for (const gate of BOTH) for (const decided of [false, true]) cCase('C3', gate, decided)
})
// @covers: plan-validation › The owner resolves conditions of every gate from the view › An older assessment's conditions are not carried
test('C4: an older assessment\'s unresolved condition is not carried, says a newer assessment replaces it, and its ready condition keeps its control', () => cBoth('C4', false))
// @covers: plan-validation › The owner resolves conditions of every gate from the view › An older assessment's conditions are not carried
test('C5: an older assessment\'s resolved condition says a newer assessment replaces it and keeps its rationale', () => cBoth('C5', true))
// @covers: plan-validation › The owner resolves conditions of every gate from the view › A newest assessment that carries no conditions
test('C6: a condition of a newest aligned assessment says it carries no conditions, never that a newer assessment replaces it', () => cBoth('C6', false))
// @covers: plan-validation › The owner resolves conditions of every gate from the view › A newest assessment that carries no conditions
test('C7: a resolved condition of a newest aligned assessment says it carries no conditions and keeps its rationale', () => cBoth('C7', true))

// design.md tables K and H: a carried row's control and resolved line, and the hint beside a resolved `start` row.
/** The newest assessment holds two unresolved `start` conditions; its Ready report carries both unresolved. */
const TWO_STARTS = carrying([alignment('pas-a', 'aligned-with-conditions', [['start', 'CI is green'], ['start', 'A dry run passes']], 10)])
/** The newest assessment holds one `start` condition resolved by two decisions; `stored` names what its Ready report holds resolved (null: no report). */
const RESOLVED_START = (stored: string[] | null) =>
  carrying([alignment('pas-a', 'aligned-with-conditions', [['start', 'CI is green']], 10)], decidedOn('pas-a#0'), stored)
/** A carried row of one `CI is green` condition as table K reads it: unresolved, it offers Resolve condition. */
const unresolvedRow = (gate: Gate) => ({ line: `${gate} condition 1: CI is green`, control: true, resolved: false, hint: false })
/** The same row once resolved (K2): the newest decision as its line, no control and — a `start` row — its table H hint. */
const resolvedRow = (gate: Gate, hint: string | null = null) =>
  ({ line: `${gate} condition 1: CI is green — Resolved: the dry run passed${hint === null ? '' : ` — ${hint}`}`, control: false, resolved: true, hint: hint !== null })

// @covers: plan-validation › The owner resolves conditions of every gate from the view › Two start conditions on an approved revision
test('K1: an approved revision\'s two unresolved start conditions each offer Resolve condition and no resolved line', () => {
  const view = mount([TWO_STARTS], pin, 'approved')
  expect(textOf(view.byId('plan-validation-1-standing'))).toBe('Ready')
  expect([0, 1].map(index => conditionRow(view, 'carried', `pas-a#${index}`))).toEqual([
    { line: 'start condition 1: CI is green', control: true, resolved: false, hint: false },
    { line: 'start condition 2: A dry run passes', control: true, resolved: false, hint: false },
  ])
})
test('K2: a resolved condition shows the newest decision on it as its resolved line, and no control', () => {
  const view = mount([carrying([alignment('pas-a', 'aligned-with-conditions', [['acceptance', 'The owner signs off']], 10)],
    [resolution('pas-a#0', 'a first note', 30), resolution('pas-a#0', 'signed at the review', 59)], null)])
  expect(conditionRow(view, 'carried', 'pas-a#0')).toEqual({ line: 'acceptance condition 1: The owner signs off — Resolved: signed at the review', control: false, resolved: true, hint: false })
  expect(textOf(view.byId('plan-validation-1-carried-pas-a-0-resolved'))).toBe('Resolved: signed at the review')
})
// @covers: plan-validation › The owner resolves conditions of every gate from the view › A start condition resolved before any report
test('H1: a resolved start condition with no report says Validate before Start, while an acceptance row carries no hint', () => {
  const view = mount([carrying([alignment('pas-a', 'aligned-with-conditions', [['start', 'CI is green'], ['acceptance', 'The owner signs off']], 10)],
    [resolution('pas-a#0', 'the dry run passed'), resolution('pas-a#1', 'signed at the review')], null)])
  expect(conditionRow(view, 'carried', 'pas-a#0')).toEqual({ line: 'start condition 1: CI is green — Resolved: the dry run passed — Validate before Start', control: false, resolved: true, hint: true })
  expect(conditionRow(view, 'carried', 'pas-a#1')).toEqual({ line: 'acceptance condition 2: The owner signs off — Resolved: signed at the review', control: false, resolved: true, hint: false })
})
test('H2: a resolved start condition the newest report holds unresolved, or does not hold, says Validate again', () => {
  // Held unresolved: the report was made before the decision. Not held: a report from before the assessment.
  for (const detail of [RESOLVED_START([]), { ...RESOLVED_START([]), report: report([], true) }]) {
    const view = mount([detail])
    expect(conditionRow(view, 'carried', 'pas-a#0')).toEqual({ line: 'start condition 1: CI is green — Resolved: the dry run passed — Validate again: Start reads the newest report', control: false, resolved: true, hint: true })
    unmount(view)
  }
})
test('H3: a resolved start condition the newest report holds resolved carries no hint', () => {
  const view = mount([RESOLVED_START(['pas-a#0'])])
  expect(conditionRow(view, 'carried', 'pas-a#0')).toEqual({ line: 'start condition 1: CI is green — Resolved: the dry run passed', control: false, resolved: true, hint: false })
})

// design.md table B: what renders at the report boundary — the carried list, the report, the alignment list.
const LISTS = ['plan-validation-1-carried-conditions', 'plan-validation-1-report', 'plan-validation-1-assessments']
/** The newest assessment carrying one `CI is green` condition of `gate`. */
const CARRIED = (gate: Gate) => [alignment('pas-a', 'aligned-with-conditions', [[gate, 'CI is green']], 10)]
const UNCARRIED = [alignment('pas-a', 'aligned', [['start', 'CI is green']], 10)]
const lists = (detail: PlanRevisionValidation) => {
  const view = mount([detail])
  const shown = LISTS.map(id => view.has(id))
  unmount(view)
  return shown
}
/**
 * One table B boundary for a carried condition of each gate, unresolved and
 * resolved: the lists, the carried row (tables K and H) and — with a report —
 * its alignment row (C3), read as one outcome. `stored` is what the report
 * holds resolved (null: no report); `startHint` is a resolved start row's table H hint.
 */
const boundary = (shown: boolean[], stored: string[] | null, startHint: string | null) => {
  for (const gate of BOTH) for (const resolved of [false, true]) {
    const view = mount([carrying(CARRIED(gate), resolved ? decidedOn('pas-a#0') : [], stored)])
    expect([LISTS.map(id => view.has(id)), conditionRow(view, 'carried', 'pas-a#0'), stored === null ? null : conditionRow(view, 'condition', 'pas-a#0')])
      .toEqual([shown, resolved ? resolvedRow(gate, gate === 'start' ? startHint : null) : unresolvedRow(gate),
        stored === null ? null : { line: `condition 1 (${gate}): CI is green — listed under Start and acceptance conditions`, control: false, resolved: false, hint: false }])
    unmount(view)
  }
}
test('B1: with no report the carried list renders — an unresolved condition still offers Resolve condition, a resolved one keeps its line and hint — and the alignment list does not', () => {
  boundary([true, false, false], null, 'Validate before Start')
})
test('B2: with a report both lists render, the carried condition\'s alignment row points to the list, and its carried row keeps its control or its line and hint', () => {
  boundary([true, true, true], [], 'Validate again: Start reads the newest report')
})
test('B3: with no report and nothing carried, neither list renders', () => expect(lists(carrying(UNCARRIED, [], null))).toEqual([false, false, false]))
test('B4: with a report and nothing carried, only the alignment list renders', () => expect(lists(carrying(UNCARRIED))).toEqual([false, true, true]))

// design.md table T: one resolved carried target before and after a newer alignment assessment.
// @covers: plan-validation › The owner resolves conditions of every gate from the view › A resolved condition becomes historical
test('T1: a newer alignment assessment moves a resolved carried start condition out of the list, into a replaced row that keeps its rationale', () => {
  const before = RESOLVED_START([])
  const view = mount([before])
  expect(conditionRow(view, 'carried', 'pas-a#0')).toEqual({ line: 'start condition 1: CI is green — Resolved: the dry run passed — Validate again: Start reads the newest report', control: false, resolved: true, hint: true })
  expect(conditionRow(view, 'condition', 'pas-a#0')).toEqual({ line: 'condition 1 (start): CI is green — listed under Start and acceptance conditions', control: false, resolved: false, hint: false })
  view.apply([{ ...before, assessments: [...before.assessments, alignment('pas-new', 'aligned-with-conditions', [['start', 'A later condition']], 20)] }])
  expect(view.has('plan-validation-1-carried-pas-a-0')).toBe(false)
  expect(conditionRow(view, 'condition', 'pas-a#0')).toEqual({ line: 'condition 1 (start): CI is green — not carried: a newer alignment assessment replaces this one — Resolved: the dry run passed', control: false, resolved: true, hint: false })
})

// Design D2/D3: a resolved line is the newest `resolve-condition` decision on its own target. Every row that shows one — the carried
// list's (K2) and the report's ready (C2), replaced (C5) and not carried (C7) rows — against the ways decisions can compete.
/** An older assessment, superseded by a newest one that holds a `ready`, a `start` and an `acceptance` condition. */
const TWO_ASSESSMENTS: AlignmentRow[] = [
  alignment('pas-old', 'aligned-with-conditions', [['start', 'An older condition'], ['ready', 'An older check']], 5),
  alignment('pas-a', 'aligned-with-conditions', [['ready', 'A dry run passes'], ['start', 'CI is green'], ['acceptance', 'The owner signs off']], 10),
]
/** A row that can show a resolved line: where it renders, its assessments, and whether it offers Resolve condition while unresolved. */
const LINED: Array<{ kind: 'carried' | 'condition'; assessments: AlignmentRow[]; target: string; line: string; control: boolean }> = [
  { kind: 'carried', assessments: TWO_ASSESSMENTS, target: 'pas-a#2', line: 'acceptance condition 3: The owner signs off', control: true },
  { kind: 'condition', assessments: TWO_ASSESSMENTS, target: 'pas-a#0', line: 'condition 1 (ready): A dry run passes', control: true },
  { kind: 'condition', assessments: TWO_ASSESSMENTS, target: 'pas-old#0', line: 'condition 1 (start): An older condition — not carried: a newer alignment assessment replaces this one', control: false },
  { kind: 'condition', assessments: [TWO_ASSESSMENTS[0], alignment('pas-a', 'aligned', [['ready', 'A dry run passes'], ['start', 'CI is green']], 10)],
    target: 'pas-a#1', line: 'condition 2 (start): CI is green — not carried: an aligned assessment carries no conditions', control: false },
]
// @covers: plan-validation › The owner resolves conditions of every gate from the view › An older assessment's conditions are not carried
// @covers: plan-validation › The owner resolves conditions of every gate from the view › A newest assessment that carries no conditions
test('a resolved line is the newest resolve-condition decision on its own target — the last of three, one among decisions on its siblings — and a sibling\'s or another kind\'s decision alone leaves the row unresolved', () => {
  for (const { kind, assessments, target, line, control } of LINED) {
    const beside = assessments.flatMap(entry => entry.payload.conditions.map((_, index) => `${entry.id}#${index}`))
      .filter(other => other !== target).map(other => resolution(other, 'a sibling note'))
    for (const [decisions, text] of [
      [[...decidedOn(target), resolution(target, 'the final note')], 'the final note'],
      [[beside[0], ...decidedOn(target), ...beside.slice(1)], 'the dry run passed'],
      [[...beside, { ...resolution(target, 'another kind'), kind: 'accept-warning' }], null],
    ] as Array<[DecisionRecord[], string | null]>) {
      const view = mount([carrying(assessments, decisions, kind === 'carried' ? null : [])])
      expect(conditionRow(view, kind, target)).toEqual(text === null ? { line, control, resolved: false, hint: false }
        : { line: `${line} — Resolved: ${text}`, control: false, resolved: true, hint: false })
      unmount(view)
    }
  }
})

// The Resolve condition dialog (design D5, A3) from every row that offers the control in TWO_ASSESSMENTS: the carried list's `start` and
// `acceptance` rows (K1) and the report's `ready` rows (C1), on the newest assessment and on an older one, at the first, a middle and the last index.
const WITH_CONTROLS = carrying(TWO_ASSESSMENTS)
const CONTROLS = [
  { target: 'pas-a#0', line: 'ready condition: A dry run passes' }, { target: 'pas-a#1', line: 'start condition: CI is green' },
  { target: 'pas-a#2', line: 'acceptance condition: The owner signs off' }, { target: 'pas-old#1', line: 'ready condition: An older check' },
]
const controlOf = (target: string) => `plan-resolve-1-${target.replace('#', '-')}`
const typeInto = (view: View, target: string, text: string) =>
  act(() => { view.byId(`${controlOf(target)}-dialog`).findByProps({ value: '' }).props.onChange({ target: { value: text } }) })

test('Resolve condition names its gate and text in the dialog, from the list and from a ready row, and Confirm waits for a rationale', () => {
  const view = mount([WITH_CONTROLS])
  for (const { target, line } of CONTROLS) {
    act(() => { view.byId(controlOf(target)).props.onClick() })
    expect(textOf(view.byId(`${controlOf(target)}-dialog`))).toContain(line)
    expect(textOf(view.byId(`${controlOf(target)}-dialog`))).toContain('How it is resolved (required)')
    expect(view.byId(`${controlOf(target)}-confirm`).props.disabled).toBe(true)
    typeInto(view, target, '   ')
    expect(view.byId(`${controlOf(target)}-confirm`).props.disabled).toBe(true)
  }
})

// Not the witness of `Acceptance condition releases a held change` (acceptanceConditionResolve): this row asserts only the decide the dialog sends.
test('Resolve condition sends one decide carrying its kind, target, the revision, and the command id armed when its dialog opened', () => {
  const view = mount([WITH_CONTROLS])
  const armed: Record<string, string> = {}
  for (const { target } of CONTROLS) {
    act(() => { view.byId(controlOf(target)).props.onClick() })
    armed[target] = useTeamPlanStore.getState().views['/repo']!.commands[`resolve:p1:1:${target}`]!.commandId
    typeInto(view, target, ' the dry run passed ')
    act(() => { view.byId(`${controlOf(target)}-confirm`).props.onClick() })
  }
  // One decide per confirm, each the whole decide of its own row: no field of another row's.
  expect(view.sent.filter(message => message.type === 'team-plan-validation-decide')).toEqual(CONTROLS.map(({ target }) => ({
    type: 'team-plan-validation-decide', teamPath: '/repo', requestId: expect.any(String), planId: 'p1', revision: 1,
    kind: 'resolve-condition', target, text: 'the dry run passed', scope: null, commandId: armed[target],
  })))
  expect(new Set(Object.values(armed)).size).toBe(CONTROLS.length)
})

test('a refused Resolve condition keeps its dialog open with Confirm off until it is reopened', () => {
  const view = mount([WITH_CONTROLS])
  for (const { target } of CONTROLS) {
    act(() => { view.byId(controlOf(target)).props.onClick() })
    typeInto(view, target, 'the dry run passed')
    act(() => { view.byId(`${controlOf(target)}-confirm`).props.onClick() })
    const requestId = (view.sent.at(-1) as { requestId: string }).requestId
    act(() => { useTeamPlanStore.getState().applyResult({ type: 'team-plan-result', teamPath: '/repo', requestId, error: 'not a condition of this revision' }) })
    expect([view.has(`${controlOf(target)}-dialog`), textOf(view.byId(`${controlOf(target)}-refused`)), view.byId(`${controlOf(target)}-confirm`).props.disabled])
      .toEqual([true, 'Refused. Close and reopen this dialog to try again against the current state.', true])
  }
})

test('every condition control disables while disconnected or busy', () => {
  const view = mount([WITH_CONTROLS])
  const disabled = () => CONTROLS.map(({ target }) => view.byId(controlOf(target)).props.disabled)
  expect(disabled()).toEqual([false, false, false, false])
  view.rerender({ connected: false })
  expect(disabled()).toEqual([true, true, true, true])
  view.rerender({ connected: true })
  act(() => { useTeamPlanStore.getState().begin('/repo', 'req-validate', 'validate') })
  view.rerender()
  expect(disabled()).toEqual([true, true, true, true])
})
