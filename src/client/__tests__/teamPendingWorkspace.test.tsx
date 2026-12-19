// team-pending-feedback table W rows W5–W7 and table P rows P9 and P10
// (design.md D6 and D8): the reference Add form's armed command id, and the
// pending labels of Add and Remove. `TeamPlansView` is mounted on the plan
// store's view with a plan selected, so the real composition runs
// (PlanWorkspaceSection → PlanWorkspaceReader), and every server frame goes
// through the real protocol router.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import type { WorkspaceRefView, WorkspaceSnapshot } from '@shared/planWorkspace'
import TeamPlansView from '../components/team/TeamPlansView'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamPlanWorkspaceStore, type PlanWorkspaceView } from '../stores/teamPlanWorkspaceStore'
import { approvedPlanDetail } from './planViewFixtures'
import { buttonState, createRouterHarness, findButton, resetCommandStores, textOf } from './support/teamCommandHarness'

type AddFrame = Extract<ClientMessage, { type: 'team-plan-workspace-ref-add' }>
type RemoveFrame = Extract<ClientMessage, { type: 'team-plan-workspace-ref-remove' }>
const TEAM = '/repo'
const PLAN = 'p1'
const REFUSED = 'Reference label is already used.'
const IDLE_ADD = { label: 'Add', disabled: false, busy: false }
const PENDING_ADD = { label: 'Adding…', disabled: true, busy: true }
const IDLE_REMOVE = { label: 'Remove', disabled: false, busy: false }
const PENDING_REMOVE = { label: 'Removing…', disabled: true, busy: true }

const renderers: TestRenderer.ReactTestRenderer[] = []
let h: ReturnType<typeof createRouterHarness>

beforeEach(() => { resetCommandStores(); h = createRouterHarness() })
afterEach(() => {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  useTeamPlanStore.setState({ views: {}, reveal: null })
  useTeamPlanWorkspaceStore.setState({ views: {}, teamBindings: {} })
})

const ref = (id: string): WorkspaceRefView => ({
  id, planId: PLAN, label: `Ref ${id}`, kind: 'external', changeName: null,
  worktreeId: null, relativePath: null, url: `https://example.internal/${id}`, createdAt: '2026-12-18T09:00:00.000Z',
})
const snapshot = (references: WorkspaceRefView[]): WorkspaceSnapshot => ({
  plan: { id: PLAN, title: 'Plan p1', lifecycle: 'open' }, displayedVersion: null, bindings: [], references,
})
const result = (requestId: string, error?: string): ServerMessage => error === undefined
  ? { type: 'team-plan-workspace-result', teamPath: TEAM, requestId, replayed: false }
  : { type: 'team-plan-workspace-result', teamPath: TEAM, requestId, error }
const adds = (sent: ClientMessage[]) => sent.filter((next): next is AddFrame => next.type === 'team-plan-workspace-ref-add')
const removes = (sent: ClientMessage[]) => sent.filter((next): next is RemoveFrame => next.type === 'team-plan-workspace-ref-remove')
const view = () => useTeamPlanWorkspaceStore.getState().views[TEAM] as PlanWorkspaceView

/** The Plans area on the plan store's view, as the Team page mounts it. */
function PlansHost({ sent, connected }: { sent: ClientMessage[]; connected: boolean }) {
  const view = useTeamPlanStore(state => state.views[TEAM])
  if (!view) return null
  return <TeamPlansView teamPath={TEAM} view={view} sendMessage={next => { sent.push(next) }} connected={connected} connectionEpoch={0} sessions={[]} />
}

/** The Plans area with p1 open and its workspace snapshot applied: it lists `refs` and displays no version. */
function mount(refs: WorkspaceRefView[] = []) {
  const sent: ClientMessage[] = []
  useTeamPlanStore.getState().open(TEAM)
  useTeamPlanStore.getState().select(TEAM, PLAN)
  let connected = true
  let renderer!: TestRenderer.ReactTestRenderer
  const element = () => <PlansHost sent={sent} connected={connected} />
  act(() => { renderer = TestRenderer.create(element()) })
  renderers.push(renderer)
  h.push({ type: 'team-plan-detail', teamPath: TEAM, teamId: 't', detail: approvedPlanDetail() })
  const push = (references: WorkspaceRefView[]) =>
    h.push({ type: 'team-plan-workspace-snapshot', teamPath: TEAM, teamId: 't', planId: PLAN, workspace: snapshot(references) })
  push(refs)
  const byId = (testId: string) => renderer.root.findByProps({ 'data-testid': testId })
  const field = (label: string) => renderer.root.findByProps({ 'aria-label': label })
  return {
    sent, byId,
    has: (testId: string) => renderer.root.findAllByProps({ 'data-testid': testId }).length > 0,
    /** A button's observable state: its label, `disabled` and `aria-busy`. */
    state: (testId: string) => {
      const found = findButton(renderer.root, testId)
      if (!found) throw new Error(`No button ${testId}`)
      return buttonState(found)
    },
    /** The section's own alert and the Add form's, when either shows. */
    alerts: () => ({
      section: renderer.root.findAllByProps({ 'data-testid': 'plan-workspace-error' }).map(textOf).join(' | ') || null,
      form: renderer.root.findAllByProps({ 'data-testid': 'reader-add-error' }).map(textOf).join(' | ') || null,
    }),
    push,
    openForm: () => act(() => { byId('reader-add-ref').props.onClick() }),
    /** An external reference's two fields; one act per change, as a user's keystrokes arrive. */
    external: (label: string, url: string) => {
      act(() => { field('Reference kind').props.onChange({ target: { value: 'external' } }) })
      act(() => { field('Reference label').props.onChange({ target: { value: label } }) })
      act(() => { field('External URL').props.onChange({ target: { value: url } }) })
    },
    fields: () => ({ label: field('Reference label').props.value, url: field('External URL').props.value }),
    confirm: () => act(() => { byId('reader-add-confirm').props.onClick() }),
    cancel: () => act(() => {
      byId('reader-add-form').findAll(node => node.type === 'button' && textOf(node) === 'Cancel')[0]!.props.onClick()
    }),
    remove: (id: string) => act(() => { byId(`reader-remove-${id}`).props.onClick() }),
    rerender: (next: { connected: boolean }) => { connected = next.connected; act(() => { renderer.update(element()) }) },
  }
}
type Panel = ReturnType<typeof mount>

/** Fill an external reference and click Add: the frame this click sent (the newest one). */
const submitExternal = (panel: Panel, label: string, url: string) => {
  panel.external(label, url)
  panel.confirm()
  const frame = adds(panel.sent).at(-1)
  expect(frame).toMatchObject({ type: 'team-plan-workspace-ref-add', teamPath: TEAM, planId: PLAN, label, kind: 'external', url })
  return frame!
}
const openAndSubmit = (panel: Panel, label: string, url: string) => {
  panel.openForm()
  return submitExternal(panel, label, url)
}

// @covers: team-command-feedback › Withdraw and reference Add reuse one armed command id › Add reference keeps its id for an unchanged payload
// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › A refused Add keeps the form open
test('W5: Add reference: open, Add, refused, Add (unchanged) — K, K', () => {
  const panel = mount()
  const first = openAndSubmit(panel, 'Spec', 'https://example.internal/spec')
  expect(panel.state('reader-add-confirm')).toEqual(PENDING_ADD)
  h.push(result(first.requestId, REFUSED))
  // A refusal keeps the form open, with its fields, and shows E inside it — not in the section's alert.
  expect({ form: panel.has('reader-add-form'), fields: panel.fields(), alerts: panel.alerts() })
    .toEqual({ form: true, fields: { label: 'Spec', url: 'https://example.internal/spec' }, alerts: { section: null, form: REFUSED } })
  expect(panel.state('reader-add-confirm')).toEqual(IDLE_ADD)
  panel.confirm()
  const [again] = adds(panel.sent).slice(1)
  expect(again.commandId).toBe(first.commandId)
  expect(again.requestId).not.toBe(first.requestId)
  expect({ armed: view().refAdd?.commandId, sent: adds(panel.sent).length }).toEqual({ armed: first.commandId, sent: 2 })
})

// @covers: team-command-feedback › Withdraw and reference Add reuse one armed command id › Add reference keeps its id for an unchanged payload
test('W6: Add reference: open, Add, refused, edit, Add — K, K′ ≠ K', () => {
  const panel = mount()
  const first = openAndSubmit(panel, 'Spec', 'https://example.internal/spec')
  h.push(result(first.requestId, REFUSED))
  // An edit is a different payload: the server refuses a reused id whose payload differs.
  const edited = submitExternal(panel, 'Spec', 'https://example.internal/other')
  expect(edited.commandId).not.toBe(first.commandId)
  expect(view().refAdd?.commandId).toBe(edited.commandId)
})

test('W7: Add reference: open, close, open, Add — the id minted at the second open', () => {
  const panel = mount()
  panel.openForm()
  const firstOpen = view().refAdd?.commandId ?? null
  expect(typeof firstOpen).toBe('string')
  panel.cancel()
  // Closed: the form and its armed command are gone.
  expect({ form: panel.has('reader-add-form'), armed: view().refAdd }).toEqual({ form: false, armed: null })
  panel.openForm()
  const secondOpen = view().refAdd?.commandId ?? null
  expect(typeof secondOpen).toBe('string')
  expect(secondOpen).not.toBe(firstOpen)
  const frame = submitExternal(panel, 'Spec', 'https://example.internal/spec')
  expect(frame.commandId).toBe(secondOpen!)
})

test('a successful Add closes the form and retires its armed command; the new reference arrives with the next snapshot', () => {
  const panel = mount()
  const frame = openAndSubmit(panel, 'Spec', 'https://example.internal/spec')
  expect(view().refAdd?.commandId).toBe(frame.commandId)
  const added: WorkspaceRefView = { ...ref('new'), label: 'Spec' }
  h.push({ type: 'team-plan-workspace-result', teamPath: TEAM, requestId: frame.requestId, ref: added, replayed: false })
  expect({ form: panel.has('reader-add-form'), opener: panel.state('reader-add-ref'), armed: view().refAdd, pending: view().pending, alerts: panel.alerts() })
    .toEqual({ form: false, opener: { label: 'Add reference', disabled: false, busy: false }, armed: null, pending: {}, alerts: { section: null, form: null } })
  panel.push([added])
  expect(panel.has('reader-ref-new')).toBe(true)
  // The next form arms a command of its own.
  panel.openForm()
  expect(view().refAdd?.commandId).not.toBe(frame.commandId)
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › A refused Add keeps the form open
test('a pending Add cannot be cancelled: Cancel is disabled and inert until the result, the form keeps its payload and armed id, and the refusal shows inline', () => {
  const panel = mount()
  const frame = openAndSubmit(panel, 'Spec', 'https://example.internal/spec')
  const FIELDS = { label: 'Spec', url: 'https://example.internal/spec' }
  const cancel = () => buttonState(panel.byId('reader-add-form').findAll(node => node.type === 'button' && textOf(node) === 'Cancel')[0]!)
  // Cancel's handler runs as for a pressed button: the form, its fields and its armed command stay, and the Add still waits.
  panel.cancel()
  expect({ form: panel.has('reader-add-form'), fields: panel.fields(), armed: view().refAdd?.commandId, pending: view().pending, confirm: panel.state('reader-add-confirm'), cancel: cancel() })
    .toEqual({ form: true, fields: FIELDS, armed: frame.commandId, pending: { [frame.requestId]: { command: 'ref-add', target: null } }, confirm: PENDING_ADD,
      cancel: { label: 'Cancel', disabled: true, busy: false } })
  // The refusal finds the form: it shows inline, the section's alert stays empty, and Cancel is idle again.
  h.push(result(frame.requestId, REFUSED))
  expect({ form: panel.has('reader-add-form'), fields: panel.fields(), alerts: panel.alerts(), confirm: panel.state('reader-add-confirm'), cancel: cancel(), armed: view().refAdd?.commandId })
    .toEqual({ form: true, fields: FIELDS, alerts: { section: null, form: REFUSED }, confirm: IDLE_ADD, cancel: { label: 'Cancel', disabled: false, busy: false }, armed: frame.commandId })
  // The Add again keeps its id, and a success still closes the form.
  panel.confirm()
  const again = adds(panel.sent).at(-1)!
  expect(again.commandId).toBe(frame.commandId)
  h.push({ type: 'team-plan-workspace-result', teamPath: TEAM, requestId: again.requestId, ref: { ...ref('new'), label: 'Spec' }, replayed: false })
  expect({ form: panel.has('reader-add-form'), opener: panel.state('reader-add-ref'), alerts: panel.alerts() })
    .toEqual({ form: false, opener: { label: 'Add reference', disabled: false, busy: false }, alerts: { section: null, form: null } })
})

test('an Add whose result was lost with the connection is offered again and resends its armed id', () => {
  const panel = mount()
  const first = openAndSubmit(panel, 'Spec', 'https://example.internal/spec')
  expect(panel.state('reader-add-confirm')).toEqual(PENDING_ADD)
  // The connection drops and comes back: the form stays open, the wait is released, the armed command stays.
  panel.rerender({ connected: false })
  expect(panel.has('reader-add-form')).toBe(true)
  panel.rerender({ connected: true })
  expect({ form: panel.has('reader-add-form'), confirm: panel.state('reader-add-confirm'), pending: view().pending, armed: view().refAdd?.commandId })
    .toEqual({ form: true, confirm: IDLE_ADD, pending: {}, armed: first.commandId })
  panel.confirm()
  const [again] = adds(panel.sent).slice(1)
  expect({ commandId: again!.commandId, freshRequest: again!.requestId !== first.requestId }).toEqual({ commandId: first.commandId, freshRequest: true })
})

test('P9: Reference Add — while a ref-add request is pending its Add reads "Adding…" (disabled, busy); once the entry clears it reads "Add", enabled', () => {
  const panel = mount()
  expect(panel.has('reader-add-confirm')).toBe(false)
  panel.openForm()
  expect(panel.state('reader-add-confirm')).toEqual(IDLE_ADD)
  const frame = submitExternal(panel, 'Spec', 'https://example.internal/spec')
  expect({ confirm: panel.state('reader-add-confirm'), pending: view().pending[frame.requestId] })
    .toEqual({ confirm: PENDING_ADD, pending: { command: 'ref-add', target: null } })
  h.push(result(frame.requestId, REFUSED))
  expect({ confirm: panel.state('reader-add-confirm'), pending: view().pending }).toEqual({ confirm: IDLE_ADD, pending: {} })
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Remove shows its pending label on its row
test('P10: Reference Remove — while a ref-remove request for this ref id is pending its Remove reads "Removing…" (disabled, busy); other rows read "Remove"; once it settles the plain label returns', () => {
  const panel = mount([ref('x'), ref('y')])
  expect({ x: panel.state('reader-remove-x'), y: panel.state('reader-remove-y') }).toEqual({ x: IDLE_REMOVE, y: IDLE_REMOVE })
  panel.remove('x')
  const [frame] = removes(panel.sent)
  expect(frame).toMatchObject({ type: 'team-plan-workspace-ref-remove', teamPath: TEAM, refId: 'x' })
  expect({ x: panel.state('reader-remove-x'), y: panel.state('reader-remove-y'), pending: view().pending[frame!.requestId] })
    .toEqual({ x: PENDING_REMOVE, y: IDLE_REMOVE, pending: { command: 'ref-remove', target: 'x' } })
  // Its own request unsettled: a second click on X's Remove sends nothing.
  panel.remove('x')
  expect(removes(panel.sent)).toHaveLength(1)
  h.push(result(frame!.requestId, 'Reference is pinned by an execution.'))
  expect({ x: panel.state('reader-remove-x'), y: panel.state('reader-remove-y'), pending: view().pending, alerts: panel.alerts() })
    .toEqual({ x: IDLE_REMOVE, y: IDLE_REMOVE, pending: {}, alerts: { section: 'Reference is pinned by an execution.', form: null } })
})

test('Remove keeps a fresh command id per click: a repeat after its refusal is a new command', () => {
  const panel = mount([ref('x')])
  panel.remove('x')
  const [first] = removes(panel.sent)
  h.push(result(first!.requestId, 'Reference is pinned by an execution.'))
  panel.remove('x')
  const [again] = removes(panel.sent).slice(1)
  expect(again!.commandId).not.toBe(first!.commandId)
  expect(again!.requestId).not.toBe(first!.requestId)
})
