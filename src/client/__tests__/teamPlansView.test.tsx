// The Plans view (durable-plans 8.2): list rows with state, approved revision, and pin or Alignment
// unassessed; the detail's claimed alignment, progress, waits and tasks outside the revision, the
// floor beside the extra checks, the diff summary; Approve / Withdraw, draft discard, history, close
// and reopen with reasons; disabled controls while disconnected; refusals inline; focus moving into
// the detail and labelled dialogs; the one-column list → detail → back flow; the view owning its
// subscriptions; and an open Approve dialog pinning the approved revision it was shown. The list's
// filter (plans-list-filter): closed plans hidden unless the Show closed plans toggle admits them, the
// search by title or plan id, and the empty-state messages, each list outcome read whole, rows and
// messages together; the toggle and the query stay per team in the workspace store across a visit to a
// plan, send nothing, and leave whole the rail's snapshot. A plan awaiting promotion stays listed and
// its Complete dialog needs a reason (plan-completes-on-promotion A6). The mount is planViewMount.tsx.
import { afterEach, expect, test } from 'bun:test'
import { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { PlanSummary } from '@shared/plans'
import { railCounts } from '../components/team/shell/TeamRail'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamWorkspaceStore } from '../stores/teamWorkspaceStore'
import { approvedPlanDetail as approvedDetail, planContent as content, planDetail, planInState, planSummary, planRevision as revision } from './planViewFixtures'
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

test('list → detail → back: selecting opens the detail subscription and moves focus to the title', () => {
  const detail = approvedDetail()
  const { sent, focused, byId, has, rerender } = mount(() => useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath: '/repo', teamId: 't', plans: [detail.plan] }))
  act(() => byId('plan-row-p1').props.onClick())
  rerender()
  expect(sent.at(-1)).toEqual({ type: 'team-plan-open', teamPath: '/repo', planId: 'p1' })
  expect(has('plan-list')).toBe(false)
  act(() => useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail }))
  rerender()
  expect(focused).toContain('plan-title')
  expect(byId('plan-detail').props['aria-labelledby']).toBe('plan-title')
  act(() => byId('plan-back').props.onClick())
  rerender()
  expect(sent.at(-1)).toEqual({ type: 'team-plan-close', teamPath: '/repo', planId: 'p1' })
  expect(has('plan-list')).toBe(true)
})

test('the detail shows the claimed alignment, progress, waits, outside tasks, the floor beside the extra checks, and the diff', () => {
  const { byId } = mount(() => {
    useTeamPlanStore.getState().select('/repo', 'p1')
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail: approvedDetail() })
  })
  expect(textOf(byId('plan-alignment'))).toContain('claimed by the author, not assessed')
  expect(textOf(byId('plan-alignment'))).toContain('Cites UC1')
  expect(textOf(byId('plan-pin'))).toContain('Strategy revision 3')
  expect(textOf(byId('plan-change-api'))).toContain('In progress')
  expect(textOf(byId('plan-change-api'))).toContain('Build API — Active')
  expect(textOf(byId('plan-change-ui'))).toContain('Waits on api')
  expect(textOf(byId('plan-change-ui'))).toContain('review reviewers')
  expect(textOf(byId('plan-outside-revision'))).toContain('Old docs — Open (change docs)')
  for (const label of ['Lint', 'Typecheck', 'Unit tests', 'CI end-to-end', 'Clean reviewer verdict']) expect(textOf(byId('plan-floor'))).toContain(label)
  expect(textOf(byId('plan-change-ui').findByProps({ 'data-testid': 'plan-change-checks' }))).toContain('a11y — Axe clean')
  expect(textOf(byId('plan-extra-checks'))).toContain('perf — Under 50 ms')
  expect(textOf(byId('plan-landing'))).toContain('Integration branch wave-c')
  expect(textOf(byId('plan-roles'))).toContain('middle-devs: default → glm')
  const diff = textOf(byId('plan-diff'))
  expect(diff).toContain('Compared with approved revision 1')
  expect(diff).toContain('changed: Goal, Changes')
  expect(diff).toContain('added cli')
  expect(diff).toContain('changes reordered')
  expect(textOf(byId('plan-history'))).toContain('Approved revision 1 · Human')
  expect(textOf(byId('plan-revision-list'))).toContain('Revision 2 — In review')
})

test('a change with its own review group shows it; one without shows the plan\'s', () => {
  const body = content({
    changes: [{ ...content().changes[0]!, reviewGroup: 'senior-devs' }, content().changes[1]!],
    roles: [{ group: 'middle-devs', profiles: [] }, { group: 'senior-devs', profiles: [] }, { group: 'reviewers', profiles: [] }],
  })
  const detail = approvedDetail()
  detail.revisions = [revision(1, 'approved', body)]
  const { byId } = mount(() => {
    useTeamPlanStore.getState().select('/repo', 'p1')
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail })
  })
  expect(textOf(byId('plan-change-api'))).toContain('review senior-devs')
  expect(textOf(byId('plan-change-ui'))).toContain('review reviewers')
})

test('an unapproved plan shows the in-review revision as not the direction, with Alignment unassessed', () => {
  const plan = planSummary('p1')
  const { byId } = mount(() => {
    useTeamPlanStore.getState().select('/repo', 'p1')
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail: planDetail(plan, { revisions: [revision(1, 'in_review', content(), null)] }) })
  })
  expect(textOf(byId('plan-not-approved'))).toContain('not approved')
  expect(textOf(byId('plan-pin'))).toBe('Alignment unassessed')
  expect(textOf(byId('plan-diff'))).toContain('No approved revision yet')
  expect(byId('plan-complete').props.disabled).toBe(true)
})

const openDetail = () => mount(() => {
  useTeamPlanStore.getState().select('/repo', 'p1')
  useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail: approvedDetail() })
})

test('Approve names the exact revision, hash, and the approved revision seen, under the dialog\'s command id; a refusal needs a reopen', () => {
  const { sent, byId, has, rerender } = openDetail()
  act(() => byId('plan-approve-2').props.onClick())
  rerender()
  const dialog = byId('plan-approve-2-dialog')
  expect(dialog.props.role).toBe('group')
  expect(dialog.props['aria-label']).toBe('Approve revision 2')
  expect(textOf(dialog)).toContain('hash-2-0123456789')
  expect(textOf(dialog)).toContain('superseding revision 1')
  act(() => byId('plan-approve-2-confirm').props.onClick())
  rerender()
  const approve = sent.find(message => message.type === 'team-plan-approve') as Extract<ClientMessage, { type: 'team-plan-approve' }>
  expect(approve).toMatchObject({ teamPath: '/repo', planId: 'p1', revision: 2, contentHash: 'hash-2-0123456789', expectedApprovedRevision: 1 })
  expect(approve.commandId).toBe(useTeamPlanStore.getState().views['/repo']!.commands['approve:p1:2']!.commandId)
  // Busy while waiting: the confirm disables.
  expect(byId('plan-approve-2-confirm').props.disabled).toBe(true)
  // A refusal shows inline with each failing precondition; the dialog stays.
  act(() => useTeamPlanStore.getState().applyResult({ type: 'team-plan-result', teamPath: '/repo', requestId: approve.requestId, error: 'Approval refused',
    reason: 'precondition', failures: [{ name: 'strategy-pin-current', message: 'Ask the author to resubmit' }] }))
  rerender()
  expect(textOf(byId('plan-error'))).toContain('strategy-pin-current: Ask the author to resubmit')
  // The refused command cannot be confirmed again: the same state would refuse it.
  expect(byId('plan-approve-2-confirm').props.disabled).toBe(true)
  expect(textOf(byId('plan-approve-2-refused'))).toContain('Close and reopen this dialog')
  // Close and reopen: a new command against the current state, Confirm enabled.
  act(() => byId('plan-approve-2-dialog').findAll(node => node.type === 'button' && textOf(node) === 'Cancel')[0]!.props.onClick())
  rerender()
  act(() => byId('plan-approve-2').props.onClick())
  rerender()
  expect(byId('plan-approve-2-confirm').props.disabled).toBe(false)
  expect(has('plan-approve-2-refused')).toBe(false)
  act(() => byId('plan-approve-2-confirm').props.onClick())
  const retry = sent.filter(message => message.type === 'team-plan-approve').at(-1) as typeof approve
  expect(retry.commandId).not.toBe(approve.commandId)
  expect(retry.requestId).not.toBe(approve.requestId)
  // Success retires the slot and closes the dialog.
  act(() => useTeamPlanStore.getState().applyResult({ type: 'team-plan-result', teamPath: '/repo', requestId: retry.requestId, replayed: false }))
  rerender()
  rerender()
  expect(byId('plan-approve-2').props.children).toBe('Approve revision 2')
})

test('Withdraw, draft discard, cancel with a required reason, and complete naming unfinished changes', () => {
  const { sent, byId, rerender } = openDetail()
  const last = () => sent.at(-1) as Record<string, unknown>
  act(() => byId('plan-withdraw-2').props.onClick())
  rerender()
  act(() => byId('plan-withdraw-2-confirm').props.onClick())
  expect(last()).toMatchObject({ type: 'team-plan-withdraw', planId: 'p1', revision: 2, commandId: expect.any(String) })
  act(() => useTeamPlanStore.getState().reconnected('/repo'))
  rerender()
  act(() => byId('plan-discard-lead').props.onClick())
  rerender()
  act(() => byId('plan-discard-lead-confirm').props.onClick())
  expect(last()).toMatchObject({ type: 'team-plan-withdraw', planId: 'p1', draftId: 'lead' })
  act(() => useTeamPlanStore.getState().reconnected('/repo'))
  rerender()
  act(() => byId('plan-cancel').props.onClick())
  rerender()
  expect(byId('plan-cancel-confirm').props.disabled).toBe(true)
  const reason = byId('plan-cancel-dialog').findByType('textarea')
  act(() => reason.props.onChange({ target: { value: 'Superseded by wave D' } }))
  rerender()
  expect(byId('plan-cancel-confirm').props.disabled).toBe(false)
  act(() => byId('plan-cancel-confirm').props.onClick())
  expect(last()).toMatchObject({ type: 'team-plan-finish', planId: 'p1', outcome: 'cancelled', reason: 'Superseded by wave D' })
  act(() => useTeamPlanStore.getState().reconnected('/repo'))
  rerender()
  act(() => byId('plan-complete').props.onClick())
  rerender()
  expect(textOf(byId('plan-complete-dialog'))).toContain('Changes not done: api, ui')
  expect(byId('plan-complete-confirm').props.disabled).toBe(true)
})

// @covers: plans › The human closes and reopens plans › Completing an unpromoted plan needs a reason
test('the Complete dialog of a plan awaiting promotion, every change done, requires a reason and sends it', () => {
  const detail = approvedDetail()
  detail.plan = { ...detail.plan, state: 'awaiting-promotion' }
  detail.progress = { ...detail.progress!, changes: detail.progress!.changes.map(change => ({ ...change, status: 'done' as const })) }
  const { sent, byId, rerender } = mount(() => {
    useTeamPlanStore.getState().select('/repo', 'p1')
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail })
  })
  act(() => byId('plan-complete').props.onClick())
  rerender()
  expect(textOf(byId('plan-complete-unpromoted'))).toBe('The landed work is not promoted yet. Completing anyway needs a reason.')
  expect(textOf(byId('plan-complete-dialog'))).not.toContain('Changes not done')
  expect(byId('plan-complete-confirm').props.disabled).toBe(true)
  act(() => byId('plan-complete-dialog').findByType('textarea').props.onChange({ target: { value: 'Shipping it as is' } }))
  rerender()
  expect(byId('plan-complete-confirm').props.disabled).toBe(false)
  act(() => byId('plan-complete-confirm').props.onClick())
  expect(sent.at(-1)).toMatchObject({ type: 'team-plan-finish', planId: 'p1', outcome: 'completed', reason: 'Shipping it as is' })
})

test('a closed plan offers Reopen', () => {
  const closed = approvedDetail()
  closed.plan = { ...closed.plan, lifecycle: 'cancelled', state: 'cancelled' }
  const { sent, byId, has, rerender } = mount(() => {
    useTeamPlanStore.getState().select('/repo', 'p1')
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail: closed })
  })
  expect(has('plan-complete')).toBe(false)
  expect(byId('plan-approve-2').props.disabled).toBe(true)
  act(() => byId('plan-reopen').props.onClick())
  rerender()
  act(() => byId('plan-reopen-confirm').props.onClick())
  expect(sent.at(-1)).toMatchObject({ type: 'team-plan-reopen', planId: 'p1', commandId: expect.any(String) })
})

test('every control disables while disconnected; reconnecting re-subscribes and drops waiting requests', () => {
  const { sent, byId, rerender, renderer } = openDetail()
  act(() => useTeamPlanStore.getState().begin('/repo', 'lost', 'approve'))
  rerender({ connected: false })
  // The view and its workspace section each show a status region.
  const statuses = renderer.root.findAllByProps({ role: 'status' }).map(textOf)
  expect(statuses.some(text => text.includes('Disconnected'))).toBe(true)
  for (const id of ['plan-approve-2', 'plan-withdraw-2', 'plan-discard-lead', 'plan-complete', 'plan-cancel']) expect(byId(id).props.disabled).toBe(true)
  const before = sent.length
  rerender({ connected: true, epoch: 1 })
  // The re-subscription now includes the workspace's (plan-workspace 5.1).
  expect(sent.slice(before).filter(message => message.type.endsWith('-open'))).toEqual([
    { type: 'team-plan-workspace-open', teamPath: '/repo', planId: 'p1' },
    { type: 'team-plans-open', teamPath: '/repo' },
    { type: 'team-plan-open', teamPath: '/repo', planId: 'p1' },
  ])
  expect(useTeamPlanStore.getState().views['/repo']!.pending).toEqual({})
})

test('a reconnect seen only as a new epoch still drops waiting requests', () => {
  const { sent, byId, rerender } = openDetail()
  act(() => useTeamPlanStore.getState().begin('/repo', 'lost', 'approve'))
  rerender()
  expect(byId('plan-approve-2').props.disabled).toBe(true)
  const before = sent.length
  rerender({ epoch: 1 })
  expect(sent.slice(before).filter(message => message.type.endsWith('-open'))).toEqual([
    { type: 'team-plan-workspace-open', teamPath: '/repo', planId: 'p1' },
    { type: 'team-plans-open', teamPath: '/repo' },
    { type: 'team-plan-open', teamPath: '/repo', planId: 'p1' },
  ])
  expect(useTeamPlanStore.getState().views['/repo']!.pending).toEqual({})
  rerender({ epoch: 1 })
  expect(byId('plan-approve-2').props.disabled).toBe(false)
})

test('an open Approve dialog keeps the approved revision it was shown, so an approval landing meanwhile makes it stale', () => {
  const { sent, byId, rerender } = openDetail()
  act(() => byId('plan-approve-2').props.onClick())
  rerender()
  // Another tab approves revision 3 meanwhile; the push reaches this view.
  const moved = approvedDetail()
  moved.plan = { ...moved.plan, currentApprovedRevision: 3 }
  act(() => useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail: moved }))
  rerender()
  expect(textOf(byId('plan-approve-2-dialog'))).toContain('superseding revision 1')
  act(() => byId('plan-approve-2-confirm').props.onClick())
  expect(sent.find(message => message.type === 'team-plan-approve')).toMatchObject({ revision: 2, expectedApprovedRevision: 1 })
})
