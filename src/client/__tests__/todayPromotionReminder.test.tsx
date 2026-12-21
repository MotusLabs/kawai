// Today's reminder of plans awaiting promotion (today-promotion-reminder):
// design table L, committed verbatim, run against the mounted TodayView. A
// row's event moves a model of what the server derives a plan's state from
// (planDeliveryOf → planDelivery → planDisplayState); its frames reach Today
// through the protocol router's `team-plans-snapshot` handling (W1), never a
// store call. Each row is judged by its own columns: the state its frames
// leave the plan, and the phrases of its Today column. Every frame also
// asserts the invariant I1 — Today lists exactly the frame's awaiting plans
// of the shown team, in list order — and L14 reads the attention queue, the
// toast manager, the rail counts and the wire. The phone layout's rows are
// phoneToday.test.tsx's; where the Promote link's reveal lands is
// teamPlansView.test.tsx's (its table R).
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import { planDisplayState, type PlanDisplayState, type PlanLifecycle, type PlanSummary } from '@shared/plans'
import { planDelivery, type DeliveryExecution } from '@shared/planDelivery'
import { unpromoted, type IntegrationCandidate, type PlanIntegrationView, type PromotionView } from '@shared/planIntegration'
import TodayView from '../components/team/today/TodayView'
import { toastManager } from '../components/Toast'
import { railCounts } from '../components/team/shell/TeamRail'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { createRouterHarness, resetCommandStores, workspaceSnapshot } from './support/teamCommandHarness'
import type { TeamLocation } from '../utils/teamLocation'
import { planSummary } from './planViewFixtures'

/** Design table L (design.md, "L — appearance and departure"), verbatim: Id | Plan and event | Plan list `state` | Today. */
const TABLE_L: ReadonlyArray<readonly [id: string, event: string, state: string, today: string]> = [
  ['L1', 'integration plan, last change landed, unpromoted', '`awaiting-promotion`', 'listed with Promote'],
  ['L2', 'L1, then a promotion starts and runs', '`awaiting-promotion`', 'still listed'],
  ['L3', 'L2, then the promotion is cancelled', '`awaiting-promotion`', 'still listed'],
  ['L4', 'L2, then the promotion fails', '`awaiting-promotion`', 'still listed (the reminder only)'],
  ['L5a', 'L2, the promotion merges and no branch of the plan holds unpromoted landed work (archive C3)', '`completed`', 'not listed'],
  ['L5b', 'two branches B1 and B2 owe promotion; B1\'s promotion merges, B2 still owes (archive C4, T4)', '`awaiting-promotion`', 'still listed'],
  ['L6', 'L2, the merge leaves the plan open and delivered (archive C3a)', '`in-progress`', 'not listed; shown under Plans in flight'],
  ['L7', 'L1, then the owner completes with a reason or cancels', '`completed` / `cancelled`', 'not listed'],
  ['L8', 'L1, then the owner approves a newer revision', '`in-progress`', 'not listed; shown under Plans in flight'],
  ['L9', 'a `direct` plan', 'never `awaiting-promotion`', 'never listed'],
  ['L10', 'no plan awaits promotion', '—', 'section absent'],
  ['L11', 'plan list not loaded (`plans` null)', '—', 'section absent'],
  ['L12', 'two plans awaiting promotion', 'both', 'both listed in list order'],
  ['L13', 'team A has one, team B none; Today switches from A to B', '—', 'section absent; A\'s plan not listed'],
  ['L14', 'L1', '—', 'no attention item, toast or rail count added'],
]
type Row = (typeof TABLE_L)[number]
const rowOf = (id: string): Row => TABLE_L.find(row => row[0] === id)!

// --- the server's derivation, as a model the rows' events move -------------

/** What `planDeliveryOf` reads for a plan: its lifecycle, approved revision, links, last execution and integration branches. */
interface Model { lifecycle: PlanLifecycle; approved: number | null; links: number; last: DeliveryExecution | null; views: PlanIntegrationView[] }
const sha = (char: string) => char.repeat(40)
const landed = (branch: string, seq: number): IntegrationCandidate => ({
  id: `cand-${branch}-${seq}`, teamId: 't', branch, seq, kind: 'increment', executionId: 'exec-1', change: `change-${seq}`, resultId: null,
  roundId: null, promotionId: null, baselineSha: sha('0'), commitSha: sha(String(seq)), treeSha: sha('f'), outside: null, state: 'landed', createdAt: '', decidedAt: null,
})
const branch = (name: string, over: Partial<PlanIntegrationView> = {}): PlanIntegrationView =>
  ({ branch: name, targetBranch: 'master', head: sha('3'), createdSha: sha('0'), candidates: [landed(name, 1)], promotions: [], promotedThroughSeq: 0, ...over })
const promotion = (name: string, over: Partial<PromotionView> = {}): PromotionView => ({
  id: `promo-${name}`, teamId: 't', planId: 'p', branch: name, number: 1, commandId: 'c', fromSha: sha('2'), throughSeq: 1, targetBranch: 'master',
  promotionBranch: `${name}--promote-1`, prNumber: 7, prUrl: 'https://github.com/acme/app/pull/7', headSha: null, step: 'ci', moves: 0,
  state: 'running', outcome: null, outcomeDetail: null, mergeSha: null, treeVerified: null, fastForwarded: null, fastForwardNote: null,
  cancelReason: null, startedAt: '', finishedAt: null, ci: null, ...over,
})

const INTEGRATION: DeliveryExecution = { state: 'done', revision: 1, landingMode: 'integration-branch' }
const DIRECT: DeliveryExecution = { state: 'done', revision: 1, landingMode: 'direct' }
/** L1's plan: approved, two linked tasks, its last execution landed one increment on each of `branches`, none promoted. */
const awaiting = (branches: string[]): Model => ({ lifecycle: 'open', approved: 1, links: 2, last: INTEGRATION, views: branches.map(name => branch(name)) })
const draft: Model = { lifecycle: 'open', approved: null, links: 0, last: null, views: [] }
/** An approved plan whose execution still runs, on no integration branch yet. */
const inProgress: Model = { ...draft, approved: 1, links: 2, last: { ...INTEGRATION, state: 'running' }, views: [] }
const owed = awaiting(['b1'])

/** The server's reading and displayed state of a model (PlanStore.summary → planDeliveryOf → planDisplayState). */
const deliveryOf = (model: Model) =>
  planDelivery({ lifecycle: model.lifecycle, currentApprovedRevision: model.approved, last: model.last, unpromoted: unpromoted(model.views) })
const stateOf = (model: Model): PlanDisplayState =>
  planDisplayState({ lifecycle: model.lifecycle, currentApprovedRevision: model.approved }, model.links, deliveryOf(model))

type Event = (model: Model) => Model
const on = (model: Model, name: string, change: (view: PlanIntegrationView) => PlanIntegrationView): Model =>
  ({ ...model, views: model.views.map(view => view.branch !== name ? view : change(view)) })
/** L2: the promotion of `name` starts and runs; it has delivered nothing yet. */
const starts = (name: string): Event => model => on(model, name, view => ({ ...view, promotions: [promotion(name), ...view.promotions] }))
/** The promotion of `name` finishes with `outcome`; only a merge carried the branch's landed work. */
const finishes = (name: string, outcome: PromotionView['outcome']): Event => model => on(model, name, view => ({
  ...view, promotedThroughSeq: outcome === 'merged' ? Math.max(view.promotedThroughSeq, 1) : view.promotedThroughSeq,
  promotions: view.promotions.map(row => row.branch === name ? { ...row, state: 'finished', outcome, finishedAt: '' } : row),
}))
/** A merged finish completes the plan when its reading is delivered and no branch owes (promotionFinish.ts; archive C3); a replayed completion leaves it open (C3a). */
const merges = ({ replayed = false } = {}): Event => (model): Model => {
  const merged = finishes('b1', 'merged')(model)
  return deliveryOf(merged) === 'delivered' && !replayed ? { ...merged, lifecycle: 'completed' } : merged
}
const closes = (lifecycle: PlanLifecycle): Event => model => ({ ...model, lifecycle })

type Plan = readonly [id: string, model: Model]
/** One plan list the server sends: the plans in list order, and the team whose it is. */
interface Frame { team: string; plans: Plan[] }
const TEAM = '/repo'
const frame = (plans: Plan[], team = TEAM): Frame => ({ team, plans })
/** The plan `p` as `first`, then after each event: one frame per step. */
const through = (first: Model, ...events: Event[]): Frame[] => {
  const frames = [frame([['p', first]])]
  for (const event of events) frames.push(frame([['p', event(frames.at(-1)!.plans[0]![1])]]))
  return frames
}

/** A closed plan, whatever it owed when it closed. */
const closed = (lifecycle: PlanLifecycle): Model => ({ lifecycle, approved: 1, links: 2, last: INTEGRATION, views: [] })
/** A direct plan's draft, beside an integration branch that looks unpromoted throughout its life. */
const direct = (over: Partial<Model> = {}): Model => ({ lifecycle: 'open', approved: null, links: 0, last: null, views: [branch('b1')], ...over })

/** Each row's event as the plan list frames it produces (the server re-sends the list on every write); a row with two outcomes has two sequences. */
const SCRIPTS: Record<string, Frame[][]> = {
  L1: [through(owed)],
  L2: [through(owed, starts('b1'))],
  L3: [through(owed, starts('b1'), finishes('b1', 'cancelled'))],
  L4: [through(owed, starts('b1'), finishes('b1', 'failed:ci-failed'))],
  L5a: [through(owed, starts('b1'), merges())],
  L5b: [through(awaiting(['b1', 'b2']), starts('b1'), merges())],
  L6: [through(owed, starts('b1'), merges({ replayed: true }))],
  L7: [through(owed, closes('completed')), through(owed, closes('cancelled'))],
  L8: [through(owed, model => ({ ...model, approved: 2 }))],
  // Draft, ready, its execution running, then landed — a direct landing completes the plan (T3).
  L9: [through(direct(), model => ({ ...model, approved: 1 }), model => ({ ...model, last: { ...DIRECT, state: 'running' } }), model => ({ ...model, last: DIRECT, lifecycle: 'completed' }))],
  L10: [[frame([['x', inProgress], ['y', draft], ['z', closed('completed')], ['w', closed('cancelled')]])]],
  L11: [[]],
  L12: [[frame([['x', inProgress], ['a', awaiting(['b1'])], ['y', draft], ['b', awaiting(['b2'])]])]],
  L13: [[frame([['a', awaiting(['b1'])]], '/alpha'), frame([['b', awaiting(['b1'])], ['x', inProgress]], '/beta'), frame([['y', inProgress]], '/gamma')]],
  L14: [through(owed)],
}

const renderers: TestRenderer.ReactTestRenderer[] = []
const all = (renderer: TestRenderer.ReactTestRenderer, testId: string) =>
  renderer.root.findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string')
const textOf = (node: TestRenderer.ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(textOf).join('')
const summaryOf = ([id, model]: Plan): PlanSummary =>
  planSummary(id, { state: stateOf(model), lifecycle: model.lifecycle, currentApprovedRevision: model.approved, linkedTaskCount: model.links })
const listFrame = (frame: Frame): Extract<ServerMessage, { type: 'team-plans-snapshot' }> =>
  ({ type: 'team-plans-snapshot', teamPath: frame.team, teamId: 't', plans: frame.plans.map(summaryOf) })

/** Today over the team's snapshot with nothing needing the human. */
function mountToday(team: string) {
  const sent: ClientMessage[] = []
  const navigated: TeamLocation[] = []
  let connected = true
  let shown = team
  const element = (teamKey: string) => <TodayView teamKey={teamKey} snapshot={workspaceSnapshot([])} navigate={location => navigated.push(location)}
    sendMessage={message => sent.push(message)} connected={connected} connectionEpoch={0} sessions={[]} groups={[]} />
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => { useTeamWorkspaceDataStore.getState().open(team); renderer = TestRenderer.create(element(team)) })
  renderers.push(renderer)
  return {
    renderer, sent, navigated,
    /** The host moves Today to another team. */
    to: (teamKey: string) => { shown = teamKey; act(() => { renderer.update(element(teamKey)) }) },
    /** The socket drops with the last list still shown. */
    drop: () => { connected = false; act(() => { renderer.update(element(shown)) }) },
    /** The Promote link of the plan `id`. */
    promote: (id: string) => all(renderer, 'today-promote').find(node => node.props['aria-label'] === `Promote Plan ${id}`)!,
  }
}

interface Reading { section: number; rows: Array<{ title: string; name: string; label: string }>; inFlight: string[]; attention: string[] }

/** What Today shows: the reminder's rows with each Promote link's accessible name, Plans in flight, and the attention items. */
function read(renderer: TestRenderer.ReactTestRenderer): Reading {
  const section = all(renderer, 'today-awaiting-promotion')
  return {
    section: section.length,
    rows: section.flatMap(node => node.findAll(child => child.type === 'li')).map(row =>
      ({ title: textOf(row.findByType('span')), name: row.findByType('button').props['aria-label'], label: textOf(row.findByType('button')) })),
    inFlight: all(renderer, 'today-plan').map(textOf),
    attention: all(renderer, 'attention-item').map(node => String(node.props['data-item-id'])),
  }
}

let toasts: unknown[] = []
/** L14: nothing but the list arrived — no attention item, toast, rail count, server message or plan-state change. */
function nothingAdded(view: ReturnType<typeof mountToday>, router: ReturnType<typeof createRouterHarness>, frame: Frame) {
  expect(read(view.renderer).attention).toEqual([])
  // The workspace push that follows any plan write finds nothing newly human-required, so raises no toast.
  router.push({ type: 'team-workspace', teamPath: frame.team, teamId: 't', ...workspaceSnapshot([]) })
  expect(useTeamWorkspaceDataStore.getState().seen.size).toBe(0)
  expect(toasts).toEqual([])
  const plans = useTeamPlanStore.getState().views[frame.team]!.plans!
  // The rail counts the plan as any open plan — as it would In progress — and no Needs you count appears.
  const snapshot = workspaceSnapshot([])
  expect(railCounts(snapshot, plans)).toEqual({ plans: { count: 1, label: '1 open' } })
  expect(railCounts(snapshot, plans)).toEqual(railCounts(snapshot, [{ ...plans[0]!, state: 'in-progress' }]))
  // Today sent only its list subscription, and the list is the server's, unchanged.
  expect(view.sent).toEqual([{ type: 'team-plans-open', teamPath: frame.team }])
  expect(plans).toEqual(listFrame(frame).plans)
}

/** Run one table row: its frames through the router to the mounted TodayView, judged by the row's own columns. */
function run(id: string) {
  const [, , state, today] = rowOf(id)
  const says = (phrase: string) => today.includes(phrase)
  // The state column's backticked states; two outcomes name two.
  const literals = (state.match(/`[^`]+`/g) ?? []).map(text => text.slice(1, -1) as PlanDisplayState)
  for (const [index, frames] of SCRIPTS[id]!.entries()) {
    reset()
    const router = createRouterHarness()
    const view = mountToday(frames[0]?.team ?? TEAM)
    let team = frames[0]?.team ?? TEAM
    // The row's plans: those awaiting in its first frame, else every plan of it.
    const first = frames[0]?.plans ?? []
    const owedHere = first.filter(([, model]) => stateOf(model) === 'awaiting-promotion')
    const subjects = (owedHere.length > 0 ? owedHere : first).map(([plan]) => plan)
    const title = (plan: string) => `Plan ${plan}`
    const states = (frame: Frame) => frame.plans.filter(([plan]) => subjects.includes(plan)).map(([, model]) => stateOf(model))
    const listed = (reading: Reading) => reading.rows.map(row => row.title)
    const readings: Reading[] = [read(view.renderer)]
    expect(readings[0]!.section, `${id}: before the list loads`).toBe(0)
    for (const [step, frame] of frames.entries()) {
      if (frame.team !== team) { view.to(frame.team); team = frame.team }
      router.push(listFrame(frame))
      const reading = read(view.renderer)
      readings.push(reading)
      // I1: the section renders only while the frame holds an awaiting plan, and lists exactly those, in list order, each titled with its Promote link.
      const shown = frame.plans.filter(([, model]) => stateOf(model) === 'awaiting-promotion').map(([plan]) => ({ title: title(plan), name: `Promote ${title(plan)}`, label: 'Promote' }))
      expect(reading.section, `${id}: the section`).toBe(shown.length > 0 ? 1 : 0)
      expect(reading.rows, `${id}: the rows`).toEqual(shown)
      if (says('never')) expect(states(frame), `${id}: never`).not.toContain(literals[0])
      if (says('still listed')) expect(listed(reading), `${id}: still listed`).toContain(title(subjects[0]!))
      if (says('never listed')) expect(listed(reading)).not.toContain(title(subjects[0]!))
      if (says("A's plan not listed") && step > 0) expect(listed(reading)).not.toContain(title(subjects[0]!))
    }
    const last = readings.at(-1)!
    // The state column: each sequence ends in the state it names (two outcomes, two literals).
    if (!says('never') && literals.length > 0) expect(states(frames.at(-1)!), `${id}: the state column`).toContain(literals.length === SCRIPTS[id]!.length ? literals[index]! : literals.at(-1)!)
    if (says('not listed')) expect(listed(last)).not.toContain(title(subjects[0]!))
    if (says('shown under Plans in flight')) expect(last.inFlight).toContain(title(subjects[0]!))
    if (says('section absent')) expect(last.section, `${id}: section absent`).toBe(0)
    if (says('both listed in list order')) expect(listed(last)).toEqual(subjects.map(title))
    if (says('the reminder only')) expect(last.attention).toEqual([])
    if (says('no attention item, toast or rail count added')) nothingAdded(view, router, frames.at(-1)!)
  }
}

/** A clean slate between rows: every mounted view gone and every store empty, so a row starts before its list loads. */
function reset() {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  useTeamPlanStore.setState({ views: {}, reveal: null })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  resetCommandStores()
}

let toastSpy: ReturnType<typeof spyOn>
beforeEach(() => {
  toasts = []
  toastSpy = spyOn(toastManager, 'add').mockImplementation(((toast: unknown) => { toasts.push(toast); return 't' }) as never)
})
afterEach(() => {
  reset()
  toastSpy.mockRestore()
})

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › A plan awaiting promotion is listed
test('L1, L12: a plan awaiting promotion is listed by title with its Promote link, in list order', () => { run('L1'); run('L12') })
test('L2, L4: a promotion that runs or fails keeps the reminder, and nothing else is raised', () => { run('L2'); run('L4') })
// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › A cancelled promotion keeps the reminder
test('L3: a cancelled promotion keeps the reminder', () => run('L3'))
// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › A promoted plan leaves the list
test('L5a: a promotion that merges the last owed work completes the plan, and it leaves', () => run('L5a'))
// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › A partial promotion keeps the reminder
test('L5b: a merged promotion of one branch keeps the reminder while another branch still owes', () => run('L5b'))
test('L6, L8: a merge that leaves the plan delivered, or a newer approved revision, ends the reminder; the plan stays under Plans in flight', () => { run('L6'); run('L8') })
// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › A closed plan leaves the list
test('L7: a plan the owner completes or cancels leaves', () => run('L7'))
test('L9: a direct plan is never listed', () => run('L9'))
test('L10, L11: no plan awaiting, or no list yet, shows no section', () => { run('L10'); run('L11') })
// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Another team's plans are not listed
test('L13: another team\'s plans are not listed', () => run('L13'))
// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › The reminder raises no attention item
test('L14: the reminder adds no attention item, toast, rail count, server message or plan-state change', () => run('L14'))

test('Promote asks for the plan\'s plan-promote reveal and opens the plan in the Plans area, commanding nothing; disconnected, the last list stays and Promote still opens it', () => {
  const view = mountToday(TEAM)
  // L12's list: a and b await promotion.
  createRouterHarness().push(listFrame(SCRIPTS.L12![0]![0]!))
  const commands = () => view.sent.filter(message => !message.type.endsWith('-open') && !message.type.endsWith('-close'))
  act(() => view.promote('b').props.onClick())
  // D3: the reveal names the plan and its enabled Promote opener; the Plans view consumes it.
  expect(useTeamPlanStore.getState().reveal).toEqual({ teamKey: TEAM, planId: 'b', anchor: 'plan-promote' })
  expect(view.navigated).toEqual([{ teamKey: TEAM, tab: 'plans', id: 'b' }])
  // Today commands nothing (X2): the Plans area owns the promotion.
  expect(commands()).toEqual([])
  view.drop()
  expect(read(view.renderer).rows.map(row => row.title)).toEqual(['Plan a', 'Plan b'])
  act(() => view.promote('a').props.onClick())
  expect(useTeamPlanStore.getState().reveal).toEqual({ teamKey: TEAM, planId: 'a', anchor: 'plan-promote' })
  expect(view.navigated.at(-1)).toEqual({ teamKey: TEAM, tab: 'plans', id: 'a' })
  expect(commands()).toEqual([])
})
