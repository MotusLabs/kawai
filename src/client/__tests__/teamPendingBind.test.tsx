// team-pending-feedback table B rows B1–B4 and table P row P11 (design.md D1
// and D8): the role Bind picker's wait lives in `teamCommandStore`, outside
// any plan workspace view, so it works in the Plans list's conversation with
// no plan selected. `TeamPlansView` is mounted on its store view (the list,
// no plan selected), every server frame goes through the real protocol
// router, and the team-key move is slice 3's own rekey. The picker's status
// and refusal sit outside the select's label: B1–B3 read the select's name.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage, Session } from '@shared/types'
import type { WorkspaceRepository, WorkspaceSnapshot } from '@shared/workspace'
import type { WorkspaceBindingView } from '@shared/planWorkspace'
import TeamPlansView from '../components/team/TeamPlansView'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamPlanWorkspaceStore } from '../stores/teamPlanWorkspaceStore'
import { bindTarget, useTeamCommandStore, type BindCommandEntry } from '../stores/teamCommandStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import { releaseStrandedWaits } from '../protocol/connectionWaits'
import { createRouterHarness, resetCommandStores, textOf } from './support/teamCommandHarness'

type BindFrame = Extract<ClientMessage, { type: 'team-plan-workspace-bind' }>
const TEAM = '/repo'
/** A worktree's key before repository discovery reports it; it moves to `TEAM` once it does. */
const WT = '/repo/wt'
const REFUSED = 'Session is bound to another role.'
const OPEN = { disabled: false, busy: false }
const LOCKED = { disabled: true, busy: true }

const renderers: TestRenderer.ReactTestRenderer[] = []
let h: ReturnType<typeof createRouterHarness>

beforeEach(() => { resetCommandStores(); clearTeamKeyAliases(); h = createRouterHarness() })
afterEach(() => {
  for (const renderer of renderers.splice(0)) act(() => renderer.unmount())
  resetCommandStores()
  useTeamPlanStore.setState({ views: {}, reveal: null })
  useTeamPlanWorkspaceStore.setState({ views: {}, teamBindings: {} })
  useWorkspaceStore.setState({ snapshot: null })
  clearTeamKeyAliases()
})

const chat = (id: string, projectPath: string): Session =>
  ({ id, name: id, projectPath, status: 'waiting', kind: 'chat', approvalPolicy: 'manual' }) as unknown as Session

/** The Plans area over the plan store's view, as the Team page mounts it. */
function PlansHost({ sent, teamPath, connected, epoch, sessions }: {
  sent: ClientMessage[]
  teamPath: string
  connected: boolean
  epoch: number
  sessions: Session[]
}) {
  const view = useTeamPlanStore(state => state.views[teamPath])
  if (!view) return null
  return <TeamPlansView teamPath={teamPath} view={view} sendMessage={next => { sent.push(next) }}
    connected={connected} connectionEpoch={epoch} sessions={sessions} />
}

/** The Plans list with the repository conversation open: no plan is selected. */
function mount({ teamPath = TEAM, projectPath = teamPath }: { teamPath?: string; projectPath?: string } = {}) {
  const sent: ClientMessage[] = []
  // Two same-team chats: once one is bound, the other stays its replace candidate.
  const sessions = [chat('s-a', projectPath), chat('s-b', projectPath)]
  useTeamPlanStore.getState().open(teamPath)
  act(() => { useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath, teamId: 't', plans: [] }) })
  let props = { teamPath, connected: true, epoch: 0 }
  let renderer!: TestRenderer.ReactTestRenderer
  const element = () => <PlansHost sent={sent} sessions={sessions} {...props} />
  act(() => { renderer = TestRenderer.create(element()) })
  renderers.push(renderer)
  const byId = (testId: string) => renderer.root.findByProps({ 'data-testid': testId })
  const has = (testId: string) => renderer.root.findAllByProps({ 'data-testid': testId }).length > 0
  // The list's toggle opens the conversation (plans-conversation-toggle is the list's: no plan is selected).
  act(() => { byId('plans-conversation-toggle').props.onClick() })
  const panel = {
    sent,
    byId,
    has,
    /** The picker's observable state: `disabled` and `aria-busy`. */
    picker: () => ({ disabled: byId('conversation-bind-picker').props.disabled === true, busy: byId('conversation-bind-picker').props['aria-busy'] === 'true' }),
    /** The status line and the alert under the picker, when either shows. */
    lines: () => ({
      status: has('conversation-bind-status') ? textOf(byId('conversation-bind-status')) : null,
      alert: has('conversation-bind-error') ? textOf(byId('conversation-bind-error')) : null,
    }),
    /**
     * The select's name as a label gives it: everything its wrapping label
     * reads, the select's own options aside. The status and the alert stay
     * outside it, so the name is the idle one's while it waits or is refused.
     */
    name: () => {
      const label = byId('conversation-bind-picker').parent!
      return label.children.map(child => typeof child === 'string' ? child : child.type === 'select' ? '' : textOf(child)).join('')
    },
    /** The ids the select names in `aria-describedby`: the status while pending, the alert while refused. */
    describedBy: () => byId('conversation-bind-picker').props['aria-describedby'],
    idOf: (testId: string) => byId(testId).props.id as string,
    pick: (id: string) => act(() => { byId('conversation-bind-picker').props.onChange({ target: { value: id } }) }),
    rerender: (next: Partial<typeof props>) => { props = { ...props, ...next }; act(() => { renderer.update(element()) }) },
  }
  expect(panel.has('plan-workspace-conversation')).toBe(true)
  expect(panel.has('plan-detail')).toBe(false)
  return panel
}
type Panel = ReturnType<typeof mount>
const binds = (sent: ClientMessage[]) => sent.filter((next): next is BindFrame => next.type === 'team-plan-workspace-bind')
const entry = (teamPath = TEAM, role: 'architect' | 'lead' = 'architect'): BindCommandEntry | undefined => {
  const found = useTeamCommandStore.getState().entries[bindTarget(teamPath, role)]
  return found?.kind === 'bind' ? found : undefined
}
const result = (requestId: string, error?: string): ServerMessage => error === undefined
  ? { type: 'team-plan-workspace-result', teamPath: TEAM, requestId }
  : { type: 'team-plan-workspace-result', teamPath: TEAM, requestId, error }
/** B1: pick a chat; the frame it sent and its request id. */
const pickAndSend = (panel: Panel, teamPath = TEAM) => {
  panel.pick('s-a')
  const [frame] = binds(panel.sent)
  expect(frame).toMatchObject({ type: 'team-plan-workspace-bind', teamPath, role: 'architect', sessionId: 's-a', expectedVersion: null })
  return frame!
}

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Bind shows its pending state with no plan selected
test('B1: pick a chat in the Bind picker (no plan selected): one team-plan-workspace-bind frame; the select is disabled with aria-busy="true"; a status line reads "Binding…"', () => {
  const panel = mount()
  expect(panel.picker()).toEqual(OPEN)
  expect(panel.lines()).toEqual({ status: null, alert: null })
  expect({ name: panel.name(), describedBy: panel.describedBy() }).toEqual({ name: 'Bind existing chat…', describedBy: undefined })
  const frame = pickAndSend(panel)
  expect(binds(panel.sent)).toHaveLength(1)
  expect(panel.picker()).toEqual(LOCKED)
  expect(panel.lines()).toEqual({ status: 'Binding…', alert: null })
  // The status is outside the label and describes the select by id: the select keeps its idle name while it waits.
  expect({ name: panel.name(), describesStatus: panel.describedBy() === panel.idOf('conversation-bind-status') })
    .toEqual({ name: 'Bind existing chat…', describesStatus: true })
  // The wait is the command store's entry for the team and role — no plan workspace view carries it.
  expect(useTeamPlanWorkspaceStore.getState().views).toEqual({})
  expect(entry()).toEqual({ kind: 'bind', requestId: frame.requestId, state: 'pending', error: null })
  // The pick in flight owns the target: a stale change on the locked select sends nothing.
  panel.pick('s-a')
  expect(binds(panel.sent)).toHaveLength(1)
  // The other role is another target: its picker is not locked.
  act(() => { panel.byId('conversation-role-lead').props.onClick() })
  expect(panel.picker()).toEqual(OPEN)
  expect(panel.lines()).toEqual({ status: null, alert: null })
  act(() => { panel.byId('conversation-role-architect').props.onClick() })
  expect(panel.picker()).toEqual(LOCKED)
  expect(panel.lines()).toEqual({ status: 'Binding…', alert: null })
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Bind shows its pending state with no plan selected
test('B2: B1, then its result ok: true — the select is enabled; no alert', () => {
  const panel = mount()
  const frame = pickAndSend(panel)
  h.push(result(frame.requestId))
  expect({ picker: panel.picker(), lines: panel.lines(), entry: entry() ?? null }).toEqual({ picker: OPEN, lines: { status: null, alert: null }, entry: null })
  // The committed binding arrives as its push: the line names it, and Replace is offered, enabled.
  const binding: WorkspaceBindingView = { role: 'architect', sessionId: 's-a', version: 1, availability: 'live', name: 's-a' }
  h.push({ type: 'team-plan-workspace-bindings', teamPath: TEAM, teamId: 't', bindings: [binding] })
  expect(textOf(panel.byId('conversation-binding-line-architect'))).toContain('Architect: s-a')
  expect(panel.picker()).toEqual(OPEN)
  expect(panel.lines()).toEqual({ status: null, alert: null })
  // The picker now replaces the bound chat and is named for that.
  expect({ name: panel.name(), describedBy: panel.describedBy() }).toEqual({ name: 'Replace architect with…', describedBy: undefined })
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Bind shows its pending state with no plan selected
test('B3: B1, then its result ok: false E — the select is enabled; E is shown under it', () => {
  const panel = mount()
  const frame = pickAndSend(panel)
  h.push(result(frame.requestId, REFUSED))
  expect(panel.picker()).toEqual(OPEN)
  expect(panel.lines()).toEqual({ status: null, alert: REFUSED })
  expect(entry()).toEqual({ kind: 'bind', requestId: frame.requestId, state: 'refused', error: REFUSED })
  // Under the picker: the alert follows the select in document order, outside its label.
  const order = panel.byId('plan-workspace-conversation').findAll(() => true)
  expect(order.indexOf(panel.byId('conversation-bind-picker')) < order.indexOf(panel.byId('conversation-bind-error'))).toBe(true)
  // The alert describes the select by id, so the refusal leaves the select's name the idle one's.
  expect({ name: panel.name(), describesError: panel.describedBy() === panel.idOf('conversation-bind-error') })
    .toEqual({ name: 'Bind existing chat…', describesError: true })
  // The refusal stays until the next pick, which replaces it with a new wait.
  panel.pick('s-a')
  expect(binds(panel.sent)).toHaveLength(2)
  // The next pick is a fresh command: its request id and its command id both differ from the refused pick's, and the entry carries the new request.
  const second = binds(panel.sent)[1]!
  expect({ request: second.requestId !== frame.requestId, command: second.commandId !== frame.commandId }).toEqual({ request: true, command: true })
  expect(entry()).toEqual({ kind: 'bind', requestId: second.requestId, state: 'pending', error: null })
  expect(panel.lines()).toEqual({ status: 'Binding…', alert: null })
  expect(panel.describedBy()).toBe(panel.idOf('conversation-bind-status'))
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Bind shows its pending state with no plan selected
test('a pick after a successful Bind, to another candidate, is a new command: a fresh request id and command id, the session picked and the binding’s version as expectedVersion', () => {
  const panel = mount()
  const first = pickAndSend(panel)
  h.push(result(first.requestId))
  const binding: WorkspaceBindingView = { role: 'architect', sessionId: 's-a', version: 1, availability: 'live', name: 's-a' }
  h.push({ type: 'team-plan-workspace-bindings', teamPath: TEAM, teamId: 't', bindings: [binding] })
  expect(panel.picker()).toEqual(OPEN)
  // Replace architect with the other same-team chat.
  panel.pick('s-b')
  const [second] = binds(panel.sent).slice(1)
  expect(second).toMatchObject({ type: 'team-plan-workspace-bind', teamPath: TEAM, role: 'architect', sessionId: 's-b', expectedVersion: 1 })
  expect({ request: second!.requestId !== first.requestId, command: second!.commandId !== first.commandId }).toEqual({ request: true, command: true })
  expect({ picker: panel.picker(), lines: panel.lines(), entry: entry() ?? null })
    .toEqual({ picker: LOCKED, lines: { status: 'Binding…', alert: null }, entry: { kind: 'bind', requestId: second!.requestId, state: 'pending', error: null } })
})

// @covers: team-command-feedback › Plan workspace and audit controls show their pending state › Bind shows its pending state with no plan selected
test('B4: B1, then the connection drops and reconnects — the select is enabled; no alert', () => {
  const panel = mount()
  const frame = pickAndSend(panel)
  // The socket drops: stranded waits release app-wide, then the host renders offline.
  act(() => { releaseStrandedWaits('disconnected') })
  panel.rerender({ connected: false })
  expect({ picker: panel.picker(), lines: panel.lines(), entry: entry() ?? null })
    .toEqual({ picker: { disabled: true, busy: false }, lines: { status: null, alert: null }, entry: null })
  // It comes back (a new epoch): nothing is pending, so the picker is offered again.
  panel.rerender({ connected: true, epoch: 1 })
  expect({ picker: panel.picker(), lines: panel.lines(), entry: entry() ?? null })
    .toEqual({ picker: OPEN, lines: { status: null, alert: null }, entry: null })
  // A result for the request the drop stranded settles nothing.
  h.push(result(frame.requestId, REFUSED))
  expect(panel.lines()).toEqual({ status: null, alert: null })
  expect(panel.picker()).toEqual(OPEN)
})

test('a team-key move while Bind is pending carries the bind: entry to the new key: the picker stays locked there and settles on its result', () => {
  // The page is open on an undiscovered worktree's key; its chat keys the same way until discovery.
  const panel = mount({ teamPath: WT })
  const frame = pickAndSend(panel, WT)
  expect(entry(WT)).toMatchObject({ requestId: frame.requestId, state: 'pending' })
  expect(panel.picker()).toEqual(LOCKED)
  // Discovery reports the repository: the worktree's key moves to the main checkout, the page follows.
  const repository: WorkspaceRepository = {
    id: 'r1', name: 'repo', commonDir: '/repo/.git',
    worktrees: [
      { id: '/repo', repositoryId: 'r1', path: '/repo', headRevision: 'a'.repeat(40), detached: false, isMain: true, dirty: false, openspec: { changes: [], stale: false } },
      { id: WT, repositoryId: 'r1', path: WT, headRevision: 'b'.repeat(40), detached: false, isMain: false, dirty: false, openspec: { changes: [], stale: false } },
    ],
    branches: [], stale: false,
  }
  act(() => {
    useWorkspaceStore.setState({ snapshot: { repositories: [repository], generatedAt: '2026-12-18T09:00:00.000Z' } as WorkspaceSnapshot })
    rekeyTeamViewsForTests(WT, TEAM)
    // The open page follows its team's key in the same step (D3), so it never renders a key no view answers.
    panel.rerender({ teamPath: TEAM })
  })
  expect({ old: entry(WT) ?? null, moved: entry(TEAM) ?? null })
    .toEqual({ old: null, moved: { kind: 'bind', requestId: frame.requestId, state: 'pending', error: null } })
  expect({ picker: panel.picker(), lines: panel.lines() }).toEqual({ picker: LOCKED, lines: { status: 'Binding…', alert: null } })
  // The server answers the request on the key it was sent with; the result follows the entry.
  h.push({ type: 'team-plan-workspace-result', teamPath: WT, requestId: frame.requestId })
  expect({ picker: panel.picker(), lines: panel.lines(), moved: entry(TEAM) ?? null })
    .toEqual({ picker: OPEN, lines: { status: null, alert: null }, moved: null })
})

test('P11: role Bind picker — while the teamCommandStore entry bind:<teamPath>:<role> is pending the select is disabled with aria-busy and reads "Binding…" in a status line; once the entry clears the select is enabled and the status gone', () => {
  const panel = mount()
  expect(panel.picker()).toEqual(OPEN)
  expect(panel.lines()).toEqual({ status: null, alert: null })
  let requestId = ''
  act(() => { requestId = useTeamCommandStore.getState().beginBind(TEAM, 'architect')! })
  expect(Object.keys(useTeamCommandStore.getState().entries)).toEqual([`bind:${TEAM}:architect`])
  expect(panel.picker()).toEqual(LOCKED)
  expect(panel.lines()).toEqual({ status: 'Binding…', alert: null })
  h.push(result(requestId))
  expect(panel.picker()).toEqual(OPEN)
  expect(panel.lines()).toEqual({ status: null, alert: null })
})
