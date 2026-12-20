// team-pending-feedback table P, row P4 (design.md D8): the Metrics tab's
// commands — a proposal card's Accept, Reject, Link (Replace link) and
// Unlink, an opened recommendation's Accept, Reject, Defer and Link
// intervention, an experiment's Record, Link member, Stop and Complete, and
// the settings form's Save — render through `PendingButton` over their slots
// in `metricsStore`. While its slot is busy the control that armed it reads
// "Working…", disabled and busy; its siblings on the slot disable without the
// label; each reads its plain label once the slot clears. The Team page's
// real host (`TeamWorkspaceView`) is mounted on a report and on the Metrics
// tab, and every server frame goes through the real protocol router
// (`createMessageRouter`, hazard M1). The fixtures and the host are the
// slice's shared ones (`support/pendingMetricsFixtures.ts`,
// `support/pendingMetricsHost.tsx`).
//
// Table P, row P4 (design.md D8), verbatim:
// | P4 | Metrics commands (`metricsStore.arm`; `metrics/AdviceDecisions.tsx`, `metrics/Experiments.tsx`) | the slot's `busy` | "Working…" |
// The row turns over each command group (one test each); a title holds no
// backtick, so a coverage map can cite it. Three more tests take the
// production order, where the command's committed data is published before
// its result: the control that sent it leaves with its data when the data no
// longer offers its action, else it keeps "Working…"; its slot stays busy
// until the result, and every remaining control stays disabled meanwhile.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { WorkflowSnapshot } from '@shared/processRecommendations'
import type { ProcessReport } from '@shared/processReports'
import { useMetricsStore } from '../stores/metricsStore'
import { snapshotFrame } from './support/pendingMetricsSnapshot'
import { AT, TEAM, accepted, change, experiment, incident, proposal, report, workflow } from './support/pendingMetricsFixtures'
import {
  WORKING, WORKING_LABEL, alerts, answer, byTestId, button, card, click, commands, expectWorking, find, mount, pendingRouter, plain,
  restorePendingPage, resetPendingPage, submit, typeInto,
} from './support/pendingMetricsHost'
import { buttonState, textOf } from './support/teamCommandHarness'

const P4 = WORKING_LABEL
const REPORT = { teamKey: TEAM, tab: 'insights', window: '7d', id: 'r-1' } as const
const METRICS = { teamKey: TEAM, tab: 'insights', window: '7d' } as const

let h: ReturnType<typeof pendingRouter>

beforeEach(() => {
  resetPendingPage()
  h = pendingRouter()
})
afterEach(() => { restorePendingPage() })

// ---- the proposal card -----------------------------------------------------------------------

test('P4: Metrics commands (a proposal card: Accept, Reject, Link, Replace link, Unlink); a busy slot → "Working…"', () => {
  mount(REPORT)
  h.push(snapshotFrame(TEAM, AT, { reports: [report] }))
  // Accept armed the decide slot: it alone reads the pending label.
  click(button(card('p-new'), 'Accept'))
  expect(commands()).toHaveLength(1)
  expect(commands()[0]).toMatchObject({ type: 'process-proposal-decide', teamPath: TEAM, proposalId: 'p-new', decision: 'accepted' })
  expectWorking(card('p-new'))
  expect(buttonState(button(card('p-new'), 'Reject'))).toEqual(plain('Reject', true))
  expect(card('p-new').find(node => node.props['aria-label'] === 'Decision reason').props.disabled).toBe(true)
  // Its success clears the slot: plain labels again.
  answer()
  expect(buttonState(button(card('p-new'), 'Accept'))).toEqual(plain('Accept'))
  expect(buttonState(button(card('p-new'), 'Reject'))).toEqual(plain('Reject'))
  // Reject is its own control on the same slot.
  click(button(card('p-new'), 'Reject'))
  expect(commands().at(-1)).toMatchObject({ decision: 'rejected' })
  expectWorking(card('p-new'))
  expect(buttonState(button(card('p-new'), 'Accept'))).toEqual(plain('Accept', true))
  // A refusal clears the slot too: plain, enabled, with the text inline.
  answer('Proposal p-new was already rejected; a decision is final.')
  expect(buttonState(button(card('p-new'), 'Reject'))).toEqual(plain('Reject'))
  expect(alerts(card('p-new'))).toEqual(['Proposal p-new was already rejected; a decision is final.'])

  // Link is the link slot's own control; the current link is not offered again.
  typeInto(card('p-open'), 'Version change', 's-c')
  click(button(card('p-open'), 'Link'))
  expect(commands().at(-1)).toMatchObject({ type: 'process-proposal-link', proposalId: 'p-open', changeStartId: 's-c' })
  expectWorking(card('p-open'))
  expect(card('p-open').find(node => node.props['aria-label'] === 'Version change').props.disabled).toBe(true)
  answer()
  expect(buttonState(button(card('p-open'), 'Link'))).toEqual(plain('Link'))
  // Unlink and Replace link share one link slot: each is its own control.
  click(button(card('p-done'), 'Unlink'))
  expect(commands().at(-1)).toMatchObject({ type: 'process-proposal-link', proposalId: 'p-done', changeStartId: null })
  expectWorking(card('p-done'))
  expect(buttonState(button(card('p-done'), 'Replace link'))).toEqual(plain('Replace link', true))
  answer()
  // With no version change chosen, Replace link is disabled as at the base: plain, and not busy.
  expect(buttonState(button(card('p-done'), 'Replace link'))).toEqual(plain('Replace link', true))
  typeInto(card('p-done'), 'Version change', 's-c')
  click(button(card('p-done'), 'Replace link'))
  expectWorking(card('p-done'))
  expect(buttonState(button(card('p-done'), 'Unlink'))).toEqual(plain('Unlink', true))
  answer()
  expect(buttonState(button(card('p-done'), 'Unlink'))).toEqual(plain('Unlink'))
})

// ---- an opened recommendation ---------------------------------------------------------------

test('P4: Metrics commands (an opened recommendation: Accept, Reject, Defer, Link intervention); a busy slot → "Working…"', () => {
  mount(METRICS)
  h.push(snapshotFrame(TEAM, AT, { recommendations: [incident], workflow }))
  click(byTestId('advice-row').findByType('button'))
  const decide = (decision: string) => byTestId(`advice-decide-${decision}`)
  const decideState = (decision: string) => buttonState(decide(decision))
  const idle: Record<string, ReturnType<typeof plain>> = { accepted: plain('Accept v2'), rejected: plain('Reject v2'), deferred: plain('Defer v2') }
  /** A sibling on the slot while another decision waits: its plain label, disabled as at the base, never busy. */
  const quiet: Record<string, ReturnType<typeof plain>> = { accepted: plain('Accept v2', true), rejected: plain('Reject v2', true), deferred: plain('Defer v2', true) }
  const decisions = Object.keys(idle)
  const reason = () => byTestId('advice-decisions').find(node => node.props['aria-label'] === 'Decision reason')
  const interventionId = () => byTestId('advice-decisions').find(node => node.props['aria-label'] === 'Intervention record id')
  // Each decision button is its own control on the advice slot.
  for (const decision of decisions) {
    const others = decisions.filter(other => other !== decision)
    expect(decideState(decision)).toEqual(idle[decision])
    click(decide(decision))
    expect(commands().at(-1)).toMatchObject({ type: 'process-advice-decide', teamPath: TEAM, recommendationId: 'rec-1', assessmentVersion: 2, decision })
    expectWorking(byTestId('advice-decisions'), WORKING.label)
    expect(decideState(decision)).toEqual(WORKING)
    for (const other of others) expect(decideState(other)).toEqual(quiet[other])
    // The reason field and the link form disable with the slot.
    expect(reason().props.disabled).toBe(true)
    expect(buttonState(byTestId('advice-link'))).toEqual(plain('Link intervention', true))
    expect(interventionId().props.disabled).toBe(true)
    // Its success clears the slot: plain labels again.
    answer()
    for (const other of [...others, decision]) expect(decideState(other)).toEqual(idle[other])
    expect(reason().props.disabled).toBe(false)
  }
  // Link intervention is the intervention slot's own control (a form submit).
  typeInto(byTestId('advice-decisions'), 'Intervention record id', 'start-9')
  expect(buttonState(byTestId('advice-link'))).toEqual(plain('Link intervention'))
  submit(byTestId('advice-link'))
  expect(commands().at(-1)).toMatchObject({ type: 'process-intervention-link', teamPath: TEAM, recommendationId: 'rec-1', targetId: 'start-9' })
  expectWorking(byTestId('advice-decisions'))
  expect(buttonState(byTestId('advice-link'))).toEqual(WORKING)
  expect(decideState('accepted')).toEqual(plain('Accept v2', true))
  expect(decideState('rejected')).toEqual(plain('Reject v2', true))
  // A refusal clears the slot with its text inline.
  answer('No start start-9')
  expect(buttonState(byTestId('advice-link'))).toEqual(plain('Link intervention'))
  expect(textOf(byTestId('advice-link-error'))).toBe('No start start-9')
})

// ---- an experiment and the settings form ---------------------------------------------------

test('P4: Metrics commands (an experiment: Record, Link member, Stop, Complete; the settings form: Save); a busy slot → "Working…"', () => {
  mount(METRICS)
  h.push(snapshotFrame(TEAM, AT, { workflow }))
  const record = () => byTestId('experiment-record')
  const stop = () => byTestId('experiment-stop')
  const complete = () => byTestId('experiment-complete')
  const link = () => byTestId('experiment-link')
  const save = () => byTestId('workflow-settings-save')
  const member = () => byTestId('experiment').find(node => node.props['aria-label'] === 'Member id')
  const idle = () => {
    expect(buttonState(stop())).toEqual(plain('Stop'))
    expect(buttonState(complete())).toEqual(plain('Complete'))
    expect(buttonState(link())).toEqual(plain('Link member', true))
  }
  // Record arms the form's own slot: its fields disable with it.
  typeInto(byTestId('experiments'), 'Title', 'Model trial')
  submit(record())
  expect(commands().at(-1)).toMatchObject({ type: 'process-experiment', teamPath: TEAM, action: 'record', definition: { title: 'Model trial' } })
  expectWorking(byTestId('experiments'))
  expect(byTestId('experiment-title').props.disabled).toBe(true)
  answer()
  expect(buttonState(record())).toEqual(plain('Record'))
  expect(byTestId('experiment-title').props.disabled).toBe(false)
  // Stop, Complete and Link member share the entry's slot: each is its own control.
  idle()
  click(stop())
  expect(commands().at(-1)).toMatchObject({ type: 'process-experiment', teamPath: TEAM, experimentId: 'exp-1', action: 'stop' })
  expectWorking(byTestId('experiment'))
  expect(buttonState(complete())).toEqual(plain('Complete', true))
  expect(buttonState(link())).toEqual(plain('Link member', true))
  expect(member().props.disabled).toBe(true)
  answer()
  idle()
  click(complete())
  expect(commands().at(-1)).toMatchObject({ action: 'complete' })
  expectWorking(byTestId('experiment'))
  expect(buttonState(stop())).toEqual(plain('Stop', true))
  answer()
  idle()
  typeInto(byTestId('experiment'), 'Member id', 'start-9')
  expect(buttonState(link())).toEqual(plain('Link member'))
  click(link())
  expect(commands().at(-1)).toMatchObject({ action: 'link', targetId: 'start-9' })
  expectWorking(byTestId('experiment'))
  expect(buttonState(stop())).toEqual(plain('Stop', true))
  // A refusal clears the slot with its text inline; the member id is still typed, so Link member is enabled.
  answer('No start start-9')
  expect(buttonState(stop())).toEqual(plain('Stop'))
  expect(buttonState(complete())).toEqual(plain('Complete'))
  expect(buttonState(link())).toEqual(plain('Link member'))
  expect(textOf(byTestId('experiment-error'))).toBe('No start start-9')
  // Save is the settings form's one command (a form submit): its fields disable with it.
  expect(buttonState(save())).toEqual(plain('Save'))
  typeInto(byTestId('workflow-settings'), 'Time zone', 'Europe/Berlin')
  submit(save())
  expect(commands().at(-1)).toMatchObject({ type: 'process-workflow-settings', teamPath: TEAM, timeZone: 'Europe/Berlin' })
  expectWorking(byTestId('workflow-settings'))
  expect(byTestId('workflow-time-zone').props.disabled).toBe(true)
  answer('Unknown time zone. Nothing was stored.')
  expect(buttonState(save())).toEqual(plain('Save'))
  expect(byTestId('workflow-time-zone').props.disabled).toBe(false)
  expect(textOf(byTestId('workflow-settings-error'))).toBe('Unknown time zone. Nothing was stored.')
})

// ---- the production order: the committed data lands before the result --------------------------------
//
// A command commits and publishes before its result frame: the service's
// commit hook sends every subscriber a fresh snapshot and every open report
// its detail (`metricsConnections.ts`, `publish`), and the result follows to
// its sender. When the new data no longer offers the action, the control that
// sent it leaves with the data, as D1 says of a control whose row leaves the
// data (a decided card has no Accept; a stopped experiment has no Stop); else
// it stays and keeps "Working…". Either way its slot stays busy until the
// result, so every remaining control of the card, entry or form stays
// disabled, without the label (A2, I1).

test('P4, production order (a proposal card): the decided card is published before the result; Accept left with its data, and Link stays disabled until the result, then it is enabled', () => {
  mount(REPORT)
  h.push(snapshotFrame(TEAM, AT, { reports: [report] }))
  const newCard = () => card('p-new')
  const pick = () => newCard().find(node => node.props['aria-label'] === 'Version change')
  const slot = () => useMetricsStore.getState().views[TEAM]!.commands['decide:p-new']
  click(button(newCard(), 'Accept'))
  expectWorking(newCard())
  // The decision committed and was published: a fresh snapshot, then the open report's detail.
  const decided: ProcessReport = { ...report, proposals: [
    proposal('p-new', { decision: accepted, candidates: [change('s-b', 'bbbbbbbbbbbb'), change('s-c', 'cccccccccccc')] }), ...report.proposals.slice(1)] }
  h.push(snapshotFrame(TEAM, '2026-12-19T10:00:01.000Z', { reports: [decided] }),
    { type: 'process-report-detail', teamPath: TEAM, teamId: `${TEAM}/.git`, reportId: 'r-1', report: decided })
  // Accept left with its data: the card reads decided, and nothing on it reads "Working…".
  expect(textOf(newCard().find(node => node.props['data-testid'] === 'proposal-decision'))).toContain('Accepted')
  expect(newCard().findAll(node => node.type === 'button' && textOf(node) === P4)).toHaveLength(0)
  // Its slot still waits: the card's remaining controls stay disabled, without the label.
  expect(slot()).toMatchObject({ busy: true, origin: 'accepted' })
  expect(pick().props.disabled).toBe(true)
  expect(buttonState(button(newCard(), 'Link'))).toEqual(plain('Link', true))
  // Its result clears the slot: the controls are enabled again.
  answer()
  expect(slot()).toBeUndefined()
  expect(pick().props.disabled).toBe(false)
  typeInto(newCard(), 'Version change', 's-b')
  expect(buttonState(button(newCard(), 'Link'))).toEqual(plain('Link'))
})

test('P4, production order (an experiment): the stopped experiment is published before the result; Stop left with its data, and its slot stays busy until the result', () => {
  mount(METRICS)
  h.push(snapshotFrame(TEAM, AT, { workflow }))
  const slot = () => useMetricsStore.getState().views[TEAM]!.commands['experiment:exp-1']
  click(byTestId('experiment-stop'))
  expectWorking(byTestId('experiment'))
  // The stop committed and was published: the workflow carries the stopped experiment.
  const stopped: WorkflowSnapshot = { ...workflow, experiments: [{ ...experiment, state: 'stopped' }] }
  h.push(snapshotFrame(TEAM, '2026-12-19T10:00:01.000Z', { workflow: stopped }))
  // Stop left with its data: the entry offers no command, so nothing reads "Working…".
  expect(find('experiment-stop')).toHaveLength(0)
  expect(byTestId('experiment').props['data-state']).toBe('stopped')
  expect(byTestId('experiments').findAll(node => node.type === 'button' && textOf(node) === P4)).toHaveLength(0)
  // Its slot still waits for the result, then clears.
  expect(slot()).toMatchObject({ busy: true, origin: 'stop' })
  answer()
  expect(slot()).toBeUndefined()
})

test('P4, production order (the entry and the form keep their controls): the committed data is published first; "Working…" stays and the siblings stay disabled until the result, then they are enabled', () => {
  mount(METRICS)
  h.push(snapshotFrame(TEAM, AT, { workflow }))
  const entry = () => byTestId('experiment')
  const stop = () => byTestId('experiment-stop')
  const complete = () => byTestId('experiment-complete')
  const link = () => byTestId('experiment-link')
  const member = () => entry().find(node => node.props['aria-label'] === 'Member id')
  const slots = () => useMetricsStore.getState().views[TEAM]!.commands
  // Link member: the committed data is the linked member, and the entry keeps its controls.
  typeInto(entry(), 'Member id', 'start-9')
  click(link())
  expect(commands().at(-1)).toMatchObject({ action: 'link', targetId: 'start-9' })
  expectWorking(entry())
  const linked = { ...experiment, members: [{ arm: 'treatment' as const, targetKind: 'start' as const, targetId: 'start-9', linkedAt: '2026-12-19T10:00:01.000Z' }] }
  h.push(snapshotFrame(TEAM, '2026-12-19T10:00:01.000Z', { workflow: { ...workflow, experiments: [linked] } }))
  // The sender stays and keeps its label; its siblings stay disabled; the slot stays busy.
  expectWorking(entry())
  expect(buttonState(stop())).toEqual(plain('Stop', true))
  expect(buttonState(complete())).toEqual(plain('Complete', true))
  expect(member().props.disabled).toBe(true)
  expect(slots()['experiment:exp-1']).toMatchObject({ busy: true, origin: 'link' })
  answer()
  expect(slots()['experiment:exp-1']).toBeUndefined()
  expect(buttonState(stop())).toEqual(plain('Stop'))
  expect(buttonState(complete())).toEqual(plain('Complete'))
  // The member id is still typed, so Link member is enabled too.
  expect(buttonState(link())).toEqual(plain('Link member'))
  expect(member().props.disabled).toBe(false)
  // Record: the committed data is the recorded experiment in the list, and the form keeps its controls.
  const record = () => byTestId('experiment-record')
  typeInto(byTestId('experiments'), 'Title', 'Model trial')
  submit(record())
  expect(commands().at(-1)).toMatchObject({ type: 'process-experiment', teamPath: TEAM, action: 'record', definition: { title: 'Model trial' } })
  expectWorking(byTestId('experiments'))
  const second = { ...experiment, id: 'exp-2', definition: { ...experiment.definition, title: 'Model trial' } }
  h.push(snapshotFrame(TEAM, '2026-12-19T10:00:02.000Z', { workflow: { ...workflow, experiments: [linked, second] } }))
  expect(find('experiment')).toHaveLength(2)
  expectWorking(byTestId('experiments'))
  expect(byTestId('experiment-title').props.disabled).toBe(true)
  expect(slots()['experiment:new']).toMatchObject({ busy: true, origin: 'record' })
  answer()
  expect(slots()['experiment:new']).toBeUndefined()
  expect(buttonState(record())).toEqual(plain('Record'))
  expect(byTestId('experiment-title').props.disabled).toBe(false)
})
