// The Plans view's detail (durable-plans 8.2): the claimed alignment, progress, waits and tasks outside
// the revision, the floor beside the extra checks, the diff summary; Approve / Withdraw, draft discard,
// history, close and reopen with reasons; disabled controls while disconnected; refusals inline; focus
// moving into the detail and labelled dialogs. A plan awaiting promotion needs a reason to complete
// (plan-completes-on-promotion A6). The list and its filter are teamPlansList.test.tsx's.
// Today's Promote link (today-promotion-reminder D3) is design table R, run here as a table through the
// mounted views (W2): Today over its loaded list, its Promote link clicked, then the Plans view mounted
// at the location it navigated to (support/promoteRevealMount.tsx). Focus is read from
// `document.activeElement` through a focus document (support/focusDocument.ts), which refuses a disabled
// control and hands the focus back to the body when the focused element leaves the tree. Rows R10–R13
// cover a plan whose detail was never loaded.
// The detail's mount is planViewMount.tsx.
import { afterEach, expect, test } from 'bun:test'
import { act } from 'react-test-renderer'
import { heldNode, type FocusNode } from './support/focusDocument'
import type { ClientMessage } from '@shared/types'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { approvedPlanDetail as approvedDetail, planContent as content, planDetail, planSummary, planRevision as revision } from './planViewFixtures'
import { mount, textOf, unmountPlanViews } from './planViewMount'
import { branch, promoteRevealMount, sha, TEAM, TITLE } from './support/promoteRevealMount'

afterEach(unmountPlanViews)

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

// ---- Today's Promote link, to the plan's enabled Promote control (today-promotion-reminder D3, W2) ------

/** Design table R (design.md, "R — the Promote link"), verbatim: Id | Detail when the Plans view consumes the reveal | Focused element. */
const TABLE_R: ReadonlyArray<readonly [id: string, detail: string, focus: string]> = [
  ['R1', 'one branch with something to promote; connected; no promote request waiting; no running execution', "that branch's Promote to <target>… opener"],
  ['R2', 'two branches, both with something to promote', "the first branch's opener (panel order)"],
  ['R3', 'the only owed branch has a running promotion (no opener rendered)', 'the plan title'],
  ['R4', 'integration views absent from the detail', 'the plan title'],
  ['R5', 'the reveal was consumed, then the detail re-renders', 'focus unchanged (one-shot)'],
  ['R6', 'as R1, but disconnected with the detail cached', 'the plan title'],
  ['R7', 'as R1, but a `promote` request of the plan view waits', 'the plan title'],
  ['R8', "two branches: the first's promotion runs, the second has something to promote", "the second branch's opener"],
  ['R9', 'two branches: the first has nothing to promote, the second has', "the second branch's opener"],
  ['R10 (F11)', 'none: the plan was never opened, the list was loaded, then the connection dropped before Promote', 'the plan title from the list summary, above "Loading plan…"; the reveal still pending'],
  ['R11 (F11)', 'R10, then the connection returns and the detail loads with one branch that has something to promote', "that branch's opener (the reveal applies once)"],
  ['R12 (F11)', "R10, then the detail loads with the only owed branch's promotion running", 'the plan title (the same element; focus not on the body)'],
  ['R13 (F11)', 'none (never opened), connected; the detail loads as in R1', 'the title while loading, then the R1 opener'],
]
const rowOf = (id: string) => TABLE_R.find(row => row[0] === id)!

type Mount = ReturnType<typeof promoteRevealMount>
/** A row's end: its Plans area; the branch whose opener its scenario leaves in focus (null: the plan title); and `waiting` while no detail has loaded to consume its reveal (R10). */
type Outcome = { area: ReturnType<Mount['plans']>; opener: string | null; waiting?: true }

/** The loading state of a plan never opened (F11): its title from the list summary is focused, "Loading plan…" under it, and no detail yet. Returns the focused node. */
function loadingTitle(area: ReturnType<Mount['plans']>, h: Mount) {
  const held = h.focusedElement(area)
  expect(held.props.id, 'the plan title is focused while loading').toBe('plan-title')
  expect(textOf(held), 'the title from the list summary').toBe(TITLE)
  expect(area.byId('plan-detail'), 'no detail yet').toHaveLength(0)
  expect(textOf(held.parent!), 'the title above "Loading plan…"').toBe(`← All plans${TITLE}Loading plan…`)
  return h.focus.activeElement
}

/** R12 as its row reads (the socket still down) and once the connection returned first: with no opener to land on, the same heading keeps the focus. */
const r12 = (reconnected: boolean) => (h: Mount): Outcome => {
  const area = h.opened(false)
  const before = loadingTitle(area, h)
  if (reconnected) area.connection(true)
  area.detail([branch('b1', 'promoting')])
  expect(h.focus.activeElement, 'the same heading keeps the focus').toBe(before)
  expect(h.focus.focused, 'nothing takes the focus again').toEqual(['plan-title'])
  return { area, opener: null }
}

/** Each row's path to the moment its detail column describes. */
const SCENARIOS: Record<string, (h: Mount) => Outcome> = {
  R1: h => { const area = h.opened(); area.detail([branch('b1')]); return { area, opener: 'b1' } },
  R2: h => { const area = h.opened(); area.detail([branch('b1'), branch('b2')]); return { area, opener: 'b1' } },
  R3: h => { const area = h.opened(); area.detail([branch('b1', 'promoting')]); return { area, opener: null } },
  R4: h => { const area = h.opened(); area.detail(); return { area, opener: null } },
  R5: h => {
    const area = h.opened()
    area.detail([branch('b1')])
    expect(h.focusedElement(area).props['data-testid']).toBe('plan-promote-open')
    const [title] = area.renderer.root.findAll(node => node.type === 'h3' && node.props.id === 'plan-title')
    const heading = heldNode(title!) as FocusNode
    heading.focus()
    const first = useTeamPlanStore.getState().views[TEAM]!.detail
    area.detail([branch('b1')])
    expect(useTeamPlanStore.getState().views[TEAM]!.detail, 'the detail re-rendered').not.toBe(first)
    expect(document.activeElement, 'the user’s focus stays on the title').toBe(heading as unknown as Element)
    expect(h.focus.focused.filter(name => name === 'plan-promote-open'), 'focused once').toHaveLength(1)
    return { area, opener: null }
  },
  R6: h => {
    // Opened once while connected: its detail stays cached across the areas.
    const first = h.plans({ id: 'p' })
    first.detail([branch('b1')])
    h.leave(first.renderer)
    const area = h.opened(false)
    // The cached detail renders its opener, disabled; nothing goes out.
    expect(area.byId('plan-promote-open')[0]!.props.disabled).toBe(true)
    expect(area.sent).toEqual([])
    return { area, opener: null }
  },
  R7: h => {
    // An earlier visit confirmed a promote whose result never came, so its request waits.
    const first = h.plans({ id: 'p' })
    first.detail([branch('b1')])
    act(() => first.byId('plan-promote-open')[0]!.props.onClick())
    const preview = first.sent.find(message => message.type === 'team-plan-promotion-preview') as Extract<ClientMessage, { type: 'team-plan-promotion-preview' }>
    first.router.push({ type: 'team-plan-result', teamPath: TEAM, requestId: preview.requestId,
      promotionPreview: { branch: 'b1', targetBranch: 'master', head: sha('3'), failures: [], throughSeq: 1, carried: [], outside: [] } })
    act(() => first.byId('plan-promote-confirm')[0]!.props.onClick())
    expect(first.sent.at(-1)?.type).toBe('team-plan-promote')
    h.leave(first.renderer)
    const area = h.opened()
    expect(area.byId('plan-promote-open')[0]!.props.disabled).toBe(true)
    return { area, opener: null }
  },
  R8: h => { const area = h.opened(); area.detail([branch('b1', 'promoting'), branch('b2')]); return { area, opener: 'b2' } },
  R9: h => { const area = h.opened(); area.detail([branch('b1', 'promoted'), branch('b2')]); return { area, opener: 'b2' } },
  'R10 (F11)': h => {
    const area = h.opened(false)
    loadingTitle(area, h)
    // Nothing goes out on a dropped socket, so no detail arrives: the reveal waits.
    expect(area.sent).toEqual([])
    return { area, opener: null, waiting: true }
  },
  'R11 (F11)': h => {
    const area = h.opened(false)
    loadingTitle(area, h)
    area.connection(true)
    area.detail([branch('b1')])
    expect(h.focus.focused, 'the reveal applies once the detail loads').toEqual(['plan-title', 'plan-promote-open'])
    return { area, opener: 'b1' }
  },
  'R12 (F11)': r12(false),
  'R13 (F11)': h => {
    const area = h.opened()
    loadingTitle(area, h)
    area.detail([branch('b1')])
    expect(h.focus.focused, 'the title while loading, then the opener').toEqual(['plan-title', 'plan-promote-open'])
    return { area, opener: 'b1' }
  },
}

/** Run one row: its scenario, then its focus column read off `document.activeElement` — the element mounted, enabled, and the one the column names. */
function run(id: string, scenario: (h: Mount) => Outcome = SCENARIOS[id]!) {
  const h = promoteRevealMount()
  try {
    const { area, opener, waiting } = scenario(h)
    const column = rowOf(id)[2]
    const held = h.focusedElement(area)
    if (opener === null) {
      expect(held.props.id, `${id}: the plan title is focused`).toBe('plan-title')
      expect(textOf(held)).toBe(TITLE)
      expect(column).toContain(id === 'R5' ? 'focus unchanged (one-shot)' : 'the plan title')
    } else {
      expect(held.props['data-testid'], `${id}: the Promote opener is focused`).toBe('plan-promote-open')
      expect(textOf(held)).toBe('Promote to master…')
      // The branch block it sits in names the branch it promotes.
      const block = area.byId('plan-integration-branch').find(branch => branch.findAll(node => node === held).length > 0)
      expect(block, `${id}: inside a branch block`).toBeDefined()
      expect(textOf(block!.findAll(node => node.type === 'span')[0]!), `${id}: the branch it promotes`).toBe(opener)
      // It scrolled into view within the pane.
      expect(h.focus.scrolled).toContain('plan-promote-open')
    }
    // I2: consumed, once — unless no detail has loaded to consume it (R10).
    const reveal = useTeamPlanStore.getState().reveal
    if (waiting) expect(reveal, `${id}: the reveal still waits`).toEqual({ teamKey: TEAM, planId: 'p', anchor: 'plan-promote' })
    else expect(reveal, `${id}: the reveal is consumed`).toBeNull()
    // A4, on the way in: the link asked for the plan's `plan-promote` reveal and made one history entry, to the plan in the Plans area.
    expect(h.arrivals).toHaveLength(1)
    expect(h.arrivals[0]).toEqual({ reveal: { teamKey: TEAM, planId: 'p', anchor: 'plan-promote' }, navigated: [{ teamKey: TEAM, tab: 'plans', id: 'p' }] })
  } finally {
    h.restore()
  }
}

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Promote opens the plan's Promote control
test('R1, R2: the reveal lands on a Promote to <target>… opener — the first enabled one, in panel order', () => {
  for (const id of ['R1', 'R2']) run(id)
})

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Promote during a running promotion focuses the plan title
test('R3, R4: with no enabled opener to land on, the reveal lands on the plan title', () => {
  for (const id of ['R3', 'R4']) run(id)
})

test('R5: the reveal is one-shot — a re-rendered detail leaves the focus where it is', () => {
  run('R5')
})

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Promote while disconnected focuses the plan title
test('R6, R7: a disabled opener is never focused; the title takes the focus instead', () => {
  for (const id of ['R6', 'R7']) run(id)
})

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Promote opens the plan's Promote control
test('R8, R9: the first branch with something to promote takes the focus, whichever branch it is', () => {
  for (const id of ['R8', 'R9']) run(id)
})

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Promote for a plan never opened focuses its title while loading
test('R10: a plan never opened shows its title from the list while loading, and the reveal waits', () => {
  run('R10 (F11)')
})

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Promote for a plan never opened focuses its title while loading
test('R11: once the connection returns and the detail loads, the waiting reveal applies — once', () => {
  run('R11 (F11)')
})

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Promote for a plan never opened focuses its title while loading
test('R12: a detail that loads with no opener to land on leaves the same title focused, on a dropped socket and once it returned', () => {
  run('R12 (F11)')
  run('R12 (F11)', r12(true))
})

// @covers: team-workspace › Today reminds the owner of plans awaiting promotion › Promote opens the plan's Promote control
test('R13: connected and never opened, the title takes the focus while loading, then the opener', () => {
  run('R13 (F11)')
})
