// The Plans view's list (durable-plans 8.2, plans-list-filter): list rows with state, approved revision,
// and pin or Alignment unassessed; the one-column list → detail flow's list side; and the list filter:
// closed plans hidden unless the Show closed plans toggle admits them, the search by title or plan id,
// and the empty-state messages, each list outcome read whole, rows and messages together; the toggle
// and the query stay per team in the workspace store across a visit to a plan, send nothing, and leave
// whole the rail's snapshot. A plan awaiting promotion stays listed (plan-completes-on-promotion A6).
// The detail and Today's Promote link are teamPlansView.test.tsx's. The mount is planViewMount.tsx.
import { afterEach, expect, test } from 'bun:test'
import { act } from 'react-test-renderer'
import type { PlanSummary } from '@shared/plans'
import { railCounts } from '../components/team/shell/TeamRail'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { planDetail, planInState, planSummary } from './planViewFixtures'
import { mount, textOf, unmountPlanViews } from './planViewMount'

afterEach(unmountPlanViews)

// A team with one plan in each state the scenarios name, in the server's order.
const LIST_PLANS = () => [planInState('draft-1', 'draft', 'Wave C'), planInState('done-1', 'completed', 'Wave B'), planInState('run-1', 'in-progress', 'Billing'), planInState('gone-1', 'cancelled', 'Legacy')]
const OPEN_ROWS = ['draft-1', 'run-1']
const EVERY_ROW = ['draft-1', 'done-1', 'run-1', 'gone-1']
/** Mount the list over `plans`, the snapshot of a freshly opened team. */
const mountList = (plans: PlanSummary[] = LIST_PLANS(), teamPath = '/repo') => mount(() =>
  useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath, teamId: 't', plans }), teamPath)
type ById = ReturnType<typeof mount>['byId']
const search = (byId: ById, value: string) => act(() => byId('plans-search').props.onChange({ target: { value } }))
const toggle = (byId: ById, on: boolean) => act(() => byId('plans-show-closed').props.onChange({ target: { checked: on } }))
/** The toggle's label: the text around its checkbox. */
const toggleLabel = (byId: ById) => textOf(byId('plans-show-closed').parent!)
const slot = (teamPath: string) => useTeamWorkspaceStore.getState().views[teamPath]!.tabs.plans
/** A list outcome whole, table T's two outputs asserted together: the rows top to bottom, and the messages above them (none, or the row's exact text). */
const outcome = (view: ReturnType<typeof mount>) => ({ rows: view.rows(), messages: ['plans-empty', 'plans-filter-empty'].flatMap(testId => view.renderer.root.findAllByProps({ 'data-testid': testId }).map(textOf)) })
/** The outcome after typing `query`, the toggle turned on first when `showClosed`. */
const listed = (view: ReturnType<typeof mount>, query: string, showClosed = false) => { if (showClosed) toggle(view.byId, true); search(view.byId, query); return outcome(view) }
/** The plans whose title or id contains the trimmed query, ignoring case, as the requirement words it and not as the filter computes it. */
const matches = (plans: PlanSummary[], query: string) => plans.filter(plan => [plan.title, plan.id].some(text => text.toLowerCase().includes(query.trim().toLowerCase())))

test('the list shows title, state, approved revision, and the pin or Alignment unassessed; the view subscribes itself', () => {
  const { sent, byId, renderer } = mount(() => useTeamPlanStore.getState().applySnapshot({
    type: 'team-plans-snapshot', teamPath: '/repo', teamId: 't', plans: [
      planSummary('p1', { state: 'ready', currentApprovedRevision: 2, pin: { strategyId: 's', revision: 4, hash: 'feedbeef00112233' } }),
      planSummary('p2', { state: 'ready', currentApprovedRevision: 1, pin: null }),
      planSummary('p3'),
    ],
  }))
  expect(sent).toEqual([{ type: 'team-plans-open', teamPath: '/repo' }])
  expect(textOf(byId('plan-row-p1'))).toContain('Ready')
  expect(textOf(byId('plan-row-p1'))).toContain('Approved revision 2 · Strategy revision 4')
  expect(textOf(byId('plan-row-p2'))).toContain('Alignment unassessed')
  expect(textOf(byId('plan-row-p3'))).toContain('Draft')
  expect(textOf(byId('plan-row-p3'))).toContain('No approved revision')
  act(() => renderer.unmount())
  expect(sent.at(-1)).toEqual({ type: 'team-plans-close', teamPath: '/repo' })
})

// @covers: plan-workspace › Plans have a dependency-oriented workspace › Repository without a plan
test('an empty team explains who creates plans', () => {
  const view = mount(() => useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath: '/repo', teamId: 't', plans: [] }))
  // T1 whole: the exact text, no row, and, with no plan to filter, no search, no toggle and no filter message.
  expect(outcome(view)).toEqual({ rows: [], messages: ['No plans yet. A lead whose group sets canCreatePlans: true drafts one with the plan tools; you review and approve it here.'] })
  for (const testId of ['plan-list', 'plans-filter', 'plans-search', 'plans-show-closed', 'plans-filter-empty']) expect(view.has(testId)).toBe(false)
})

// @covers: plans › The Plans list hides closed plans by default › Closed plans hidden by default
test('closed plans are hidden by default: only the Draft and In progress plans are listed, and the toggle reads Show closed plans (2)', () => {
  const view = mountList()
  expect(outcome(view)).toEqual({ rows: OPEN_ROWS, messages: [] })
  expect(textOf(view.byId('plan-row-draft-1'))).toContain('Draft')
  expect(textOf(view.byId('plan-row-run-1'))).toContain('In progress')
  expect(view.has('plan-row-done-1')).toBe(false)
  expect(view.has('plan-row-gone-1')).toBe(false)
  expect(toggleLabel(view.byId)).toBe('Show closed plans (2)')
  expect(view.byId('plans-show-closed').props.checked).toBe(false)
  expect(view.byId('plans-show-closed').props.disabled).toBe(false)
})

// @covers: plans › The Plans list hides closed plans by default › Toggle shows every plan
test('Show closed plans lists every plan in the server order; turning it off hides them again', () => {
  const view = mountList()
  toggle(view.byId, true)
  expect(outcome(view)).toEqual({ rows: EVERY_ROW, messages: [] })
  expect(textOf(view.byId('plan-row-done-1'))).toContain('Completed')
  expect(textOf(view.byId('plan-row-gone-1'))).toContain('Cancelled')
  expect(view.byId('plans-show-closed').props.checked).toBe(true)
  expect(slot('/repo').filters).toEqual({ showClosed: true })
  toggle(view.byId, false)
  expect(outcome(view)).toEqual({ rows: OPEN_ROWS, messages: [] })
  // Off drops the key: the default is the absent key.
  expect(slot('/repo').filters).toEqual({})
  expect(view.sent).toEqual([{ type: 'team-plans-open', teamPath: '/repo' }])
})

// @covers: plans › The Plans list hides closed plans by default › Closed plan opened by id
test('a URL-selected Completed plan opens its detail whatever the toggle, and Back returns to the list with the plan still hidden', () => {
  // The host selects the plan the URL names, as its location effect does.
  for (const [teamPath, showClosed] of [['/repo', false], ['/other', true]] as const) {
    const view = mountList(LIST_PLANS(), teamPath)
    const { byId, has, rerender, sent } = view
    if (showClosed) toggle(byId, true)
    act(() => useTeamPlanStore.getState().select(teamPath, 'done-1'))
    rerender()
    expect(sent.at(-1)).toEqual({ type: 'team-plan-open', teamPath, planId: 'done-1' })
    expect(has('plans-search')).toBe(false)
    act(() => useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath, teamId: 't', detail: planDetail(LIST_PLANS()[1]!) }))
    rerender()
    expect(textOf(view.renderer.root.findByProps({ id: 'plan-title' }))).toBe('Wave B')
    expect(textOf(byId('plan-detail-state'))).toContain('Completed')
    act(() => byId('plan-back').props.onClick())
    rerender()
    expect(sent.at(-1)).toEqual({ type: 'team-plan-close', teamPath, planId: 'done-1' })
    expect(has('plan-row-done-1')).toBe(showClosed)
    expect(outcome(view)).toEqual({ rows: showClosed ? EVERY_ROW : OPEN_ROWS, messages: [] })
  }
})

// @covers: plans › The Plans list hides closed plans by default › Toggle survives a visit to a plan
test('the toggle and the search survive opening a plan and going back', () => {
  const view = mountList()
  expect(listed(view, '  wave ', true)).toEqual({ rows: ['draft-1', 'done-1'], messages: [] })
  act(() => view.byId('plan-row-draft-1').props.onClick())
  view.rerender()
  expect(view.has('plan-list')).toBe(false)
  expect(view.has('plans-search')).toBe(false)
  act(() => view.byId('plan-back').props.onClick())
  view.rerender()
  // The list unmounted meanwhile; component state would have reset here.
  expect(view.byId('plans-show-closed').props.checked).toBe(true)
  expect(view.byId('plans-search').props.value).toBe('  wave ')
  expect(outcome(view)).toEqual({ rows: ['draft-1', 'done-1'], messages: [] })
})

// @covers: plans › The Plans list hides closed plans by default › Only closed plans
test('when every plan is closed the list says there are no open plans and offers the toggle, instead of saying the team has no plans', () => {
  const view = mountList([planInState('done-1', 'completed', 'Wave B'), planInState('gone-1', 'cancelled', 'Legacy')])
  // Not the empty team's message: the no-open-plans one, and no row, under a whitespace-only query too (it stays typed below).
  expect(outcome(view)).toEqual({ rows: [], messages: ['No open plans. Show closed plans to see 2.'] })
  expect(listed(view, '   ')).toEqual({ rows: [], messages: ['No open plans. Show closed plans to see 2.'] })
  expect(view.has('plan-list')).toBe(false)
  expect(toggleLabel(view.byId)).toBe('Show closed plans (2)')
  expect(view.byId('plans-show-closed').props.disabled).toBe(false)
  toggle(view.byId, true)
  expect(outcome(view)).toEqual({ rows: ['done-1', 'gone-1'], messages: [] })
})

// @covers: plans › The Plans list hides closed plans by default › A plan awaiting promotion stays listed
test('a plan awaiting promotion is listed by default, labelled Awaiting promotion, and the toggle counts only the Completed plan', () => {
  const view = mountList([planInState('wait-1', 'awaiting-promotion', 'Wave D'), planInState('done-1', 'completed', 'Wave B')])
  expect(outcome(view)).toEqual({ rows: ['wait-1'], messages: [] })
  expect(textOf(view.byId('plan-row-wait-1'))).toContain('Awaiting promotion')
  expect(toggleLabel(view.byId)).toBe('Show closed plans (1)')
})

// @covers: plans › The Plans list filters by search › Search by title ignores case
test('the search matches a title ignoring case and surrounding spaces', () => {
  const view = mountList([planInState('c', 'draft', 'Wave C'), planInState('b', 'ready', 'Billing')])
  expect(view.byId('plans-search').props['aria-label']).toBe('Search plans')
  expect(listed(view, '  wave ')).toEqual({ rows: ['c'], messages: [] })
  expect(view.byId('plans-search').props.value).toBe('  wave ')
  expect(slot('/repo').search).toBe('  wave ')
})

test('a whitespace-only search narrows nothing', () => {
  const view = mountList()
  expect(listed(view, '   ')).toEqual({ rows: OPEN_ROWS, messages: [] })
})

// Table T at the list, the row between T4 and T5 that the scenarios do not name.
test('a query matching an open plan and a hidden closed one lists the open match and says nothing; with the toggle on it lists both in order', () => {
  const view = mountList()
  expect(matches(LIST_PLANS(), 'wave').map(plan => plan.id)).toEqual(['draft-1', 'done-1'])
  expect(listed(view, 'wave')).toEqual({ rows: ['draft-1'], messages: [] })
  expect(listed(view, 'wave', true)).toEqual({ rows: ['draft-1', 'done-1'], messages: [] })
})

// @covers: plans › The Plans list filters by search › Search by id
test('the search matches a plan id', () => {
  const view = mountList()
  expect(listed(view, 'run-1')).toEqual({ rows: ['run-1'], messages: [] })
})

// @covers: plans › The Plans list filters by search › Search does not reveal hidden plans
test('the search does not reveal hidden closed plans: no plan is listed, the list says no plan matches, and the toggle still offers them', () => {
  // The scenario names a Completed sole match; a Cancelled one is its variant. The fixture is asserted first, so a substituted snapshot cannot pass.
  for (const [teamPath, query, sole, closed] of [['/completed', '  wave b ', 'done-1', 'completed'], ['/cancelled', '  legacy ', 'gone-1', 'cancelled']] as const) {
    expect(matches(LIST_PLANS(), query).map(plan => [plan.id, plan.state])).toEqual([[sole, closed]])
    const view = mountList(LIST_PLANS(), teamPath)
    // Toggle off: no row, the message names the trimmed query, and the toggle still counts the closed plans.
    expect(listed(view, query)).toEqual({ rows: [], messages: [`No plans match “${query.trim()}”.`] })
    expect(view.has('plan-list')).toBe(false)
    expect(toggleLabel(view.byId)).toBe('Show closed plans (2)')
    expect(view.byId('plans-show-closed').props.disabled).toBe(false)
    expect(view.byId('plans-show-closed').props.checked).toBe(false)
    // Toggle on: the same query lists that plan, and the list says nothing.
    toggle(view.byId, true)
    expect(outcome(view)).toEqual({ rows: [sole], messages: [] })
  }
})

// @covers: plans › The Plans list filters by search › Search across closed plans
test('with the toggle on the search reaches a Completed plan', () => {
  const view = mountList()
  expect(listed(view, 'wave b', true)).toEqual({ rows: ['done-1'], messages: [] })
  expect(textOf(view.byId('plan-row-done-1'))).toContain('Completed')
  // T5 with the toggle on: no row, and the message still names the query, not the closed plans.
  expect(listed(view, 'zzz')).toEqual({ rows: [], messages: ['No plans match “zzz”.'] })
})

test('toggling and typing send no message and change no store but the workspace store', () => {
  const { byId, sent } = mountList()
  const before = useTeamPlanStore.getState()
  toggle(byId, true)
  search(byId, 'wave')
  toggle(byId, false)
  expect(sent).toEqual([{ type: 'team-plans-open', teamPath: '/repo' }])
  // The same state object: no snapshot, selection, or pending command moved.
  expect(useTeamPlanStore.getState()).toBe(before)
  // The rail counts that snapshot, not the list: two plans stay open while one row is listed.
  const snapshot = useTeamPlanStore.getState().views['/repo']!.plans
  expect(snapshot!.map(plan => plan.id)).toEqual(EVERY_ROW)
  expect(railCounts(null, snapshot)).toEqual({ plans: { count: 2, label: '2 open' } })
  expect(slot('/repo').search).toBe('wave')
  expect(slot('/repo').filters).toEqual({})
})

test('the toggle and the search are kept per team', () => {
  const first = mountList(LIST_PLANS(), '/one')
  expect(listed(first, 'wave', true)).toEqual({ rows: ['draft-1', 'done-1'], messages: [] })
  expect(slot('/one')).toMatchObject({ search: 'wave', filters: { showClosed: true } })
  const second = mountList(LIST_PLANS(), '/two')
  expect(outcome(second)).toEqual({ rows: OPEN_ROWS, messages: [] })
  expect(second.byId('plans-show-closed').props.checked).toBe(false)
  expect(second.byId('plans-search').props.value).toBe('')
})

test('the search and the toggle stay enabled while disconnected', () => {
  const view = mountList()
  view.rerender({ connected: false })
  // Neither carries a disabled attribute: they read the snapshot and send nothing.
  expect(view.byId('plans-search').props.disabled).not.toBe(true)
  expect(view.byId('plans-show-closed').props.disabled).toBe(false)
  // Both applied while disconnected: Wave C and the closed Wave B match, listed only because the toggle is on.
  expect(listed(view, 'wave', true)).toEqual({ rows: ['draft-1', 'done-1'], messages: [] })
})

test('with no closed plan the toggle still renders, disabled, reading Show closed plans (0)', () => {
  const view = mountList([planInState('a', 'draft', 'Wave C'), planInState('b', 'ready', 'Billing')])
  expect(toggleLabel(view.byId)).toBe('Show closed plans (0)')
  expect(view.byId('plans-show-closed').props.disabled).toBe(true)
  expect(listed(view, 'zzz')).toEqual({ rows: [], messages: ['No plans match “zzz”.'] })
})
