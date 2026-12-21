// Table TD of team-workspace-redesign/design.md (D3): each attention kind on
// Today expands in place to the control that owns its action, and that
// control sends exactly the existing command — one test per row, asserting
// the message sent — renders a refusal inline, and is disabled while
// disconnected. Rows AD3 (an item without detail renders its link) and TY
// (Today's composition, focus move, no re-toast on reconnect) follow. The
// plan and task controls read the real plan and task stores, as the areas do.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { AttentionItem } from '@shared/teamWorkspace'
import type { PlanDetail } from '@shared/plans'
import { normalizePlanContent } from '@shared/plans'
import type { DecisionCard, PlanDecisionCardView } from '@shared/planDecisions'
import type { PlanExecutionView } from '@shared/planExecution'
import type { HumanTaskDetail, TaskResult, TeamTaskSummary } from '@shared/teamTasks'
import TodayView from '../components/team/today/TodayView'
import TeamTaskDetail from '../components/team/TeamTaskDetail'
import { todayControlOf } from '../components/team/today/todayControlKind'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { useTeamLocationStore, resetTeamLocationForTests } from '../hooks/useTeamLocation'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import { releaseStrandedWaits } from '../protocol/connectionWaits'
import { createRouterHarness, resetCommandStores, workspaceSnapshot as snapshotOf } from './support/teamCommandHarness'
import type { TeamLocation } from '../utils/teamLocation'
import { planSummary } from './planViewFixtures'
import { sectionResult } from './support/taskSectionFixtures'
import { detail as taskViewDetail, M, resultFrame, view } from './support/teamTaskRekeyFixtures'
import { fireEvent } from './support/taskFieldEvents'

const TEAM = '/repo'
const item = (id: string, extra: Partial<AttentionItem> = {}): AttentionItem => ({
  id, kind: id.split(':')[0]!, cause: `cause of ${id}`, owner: { kind: 'session', id: 'dev-1', label: 'Dev one' },
  impact: {}, nextAction: 'Act', link: { kind: 'chat', id: 'dev-1' }, requiresHuman: true, ...extra,
})
const approval = item('approval:dev-1:req-1', { detail: { kind: 'approval', sessionId: 'dev-1', requestId: 'req-1', tool: 'Bash', command: 'bun run check', truncated: false } })
const question = item('question:dev-1:req-2', { detail: { kind: 'question', sessionId: 'dev-1', requestId: 'req-2',
  questions: [{ question: 'Which library?', header: 'Library', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] } })

let sent: ClientMessage[] = []
let navigated: TeamLocation[] = []
let renderer: TestRenderer.ReactTestRenderer | null = null
let focused: string[] = []
const originalFetch = globalThis.fetch

beforeEach(() => {
  sent = []; navigated = []; focused = []
  globalThis.fetch = (async () => Response.json({ groups: [{ id: 'devs', label: 'Developers', description: '' }], errors: [] })) as unknown as typeof fetch
})
afterEach(() => {
  if (renderer) act(() => renderer!.unmount())
  renderer = null
  globalThis.fetch = originalFetch
  useTeamPlanStore.setState({ views: {}, reveal: null })
  useTeamTaskStore.setState({ views: {} })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  clearTeamKeyAliases()
  resetTeamLocationForTests()
  resetCommandStores()
})

const element = (attention: AttentionItem[], connected = true, teamKey = TEAM) => <TodayView teamKey={teamKey} snapshot={snapshotOf(attention)}
  navigate={location => { navigated.push(location) }} sendMessage={message => { sent.push(message) }}
  connected={connected} connectionEpoch={0} sessions={[]} groups={['devs']} />
// TodayView renders the team's accepted workspace snapshot; the store holds the same one, which Today's
// chat request controls read at send time (teamCommandStore's guard).
const seedToday = (attention: AttentionItem[], teamKey = TEAM) =>
  useTeamWorkspaceDataStore.setState(state => ({ views: { ...state.views, [teamKey]: { ...state.views[teamKey], teamId: 't', snapshot: snapshotOf(attention) } } }))
const mount = (attention: AttentionItem[], connected = true) => {
  act(() => {
    seedToday(attention)
    renderer = TestRenderer.create(element(attention, connected), {
      // The queue hands focus by selector (`[data-item-id="…"] button`); the mock records which item it reached.
      createNodeMock: node => ({
        focus: () => { focused.push(String(node.props['data-testid'] ?? node.type)) },
        querySelector: (selector: string) => ({ focus: () => { focused.push(selector) } }),
      }),
    })
  })
  return { update: (next: AttentionItem[], isConnected = connected, teamKey = TEAM) => act(() => {
    seedToday(next, teamKey)
    renderer!.update(element(next, isConnected, teamKey))
  }) }
}
const all = (testId: string) => renderer!.root.findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string')
const one = (testId: string) => all(testId)[0]!
const textOf = (node: TestRenderer.ReactTestInstance | string): string => typeof node === 'string' ? node : node.children.map(textOf).join('')
const expand = (itemId: string) => act(() => {
  renderer!.root.find(node => node.props['data-item-id'] === itemId && typeof node.type === 'string')
    .findAll(node => node.props['data-testid'] === 'attention-expand')[0]!.props.onClick()
})
const commands = () => sent.filter(message => !message.type.endsWith('-open') && !message.type.endsWith('-close'))

const acceptance = item('pending-acceptance:T', { link: { kind: 'task', id: 'T' } })
const acceptanceDetail = { ...taskViewDetail('T'), results: [sectionResult('R', 'T')] }
const reasonField = () => renderer!.root.find(node => node.type === 'input' && node.props['aria-label'] === 'Acceptance reason')
const acceptButton = () => one('task-accept-confirm-button')
const acceptCancel = () => one('task-accept-confirm').find(node => node.type === 'button' && textOf(node) === 'Cancel')
const click = (id: string) => {
  expect(one(id).props.disabled).toBe(false)
  act(() => one(id).props.onClick())
}

function startAcceptance(router = createRouterHarness(), teamPath = TEAM) {
  expand(acceptance.id)
  router.push({ type: 'team-task-detail', teamPath, teamId: 'team', detail: acceptanceDetail, directory: [] })
}

function openAcceptance(reason: string) {
  click('task-accept')
  fireEvent.change(reasonField(), { target: { value: reason } })
}

function sendAcceptance(teamPath: string, reason: string): string {
  click('task-accept-confirm-button')
  const frame = sent.findLast(message => message.type === 'team-task-accept-result')
  expect(frame).toMatchObject({ teamPath, taskId: 'T', resultId: 'R', reason })
  return frame!.requestId
}

function expectAcceptance(reason: string, pending: boolean) {
  expect(reasonField().props.value).toBe(reason)
  expect(textOf(acceptButton())).toBe(pending ? 'Working…' : 'Accept result')
  expect(acceptButton().props['aria-busy']).toBe(pending ? 'true' : undefined)
  expect(acceptButton().props.disabled).toBe(pending)
}

test('PS14: Today’s acceptance retains its reason across an item collapse and shares it with Tasks', () => {
  const ui = mount([acceptance])
  startAcceptance()
  openAcceptance('Reason X')
  click('task-accept-confirm-button')
  expect(commands()).toEqual([expect.objectContaining({ type: 'team-task-accept-result', teamPath: TEAM, resultId: 'R', reason: 'Reason X' })])
  expand(acceptance.id)
  expect(all('today-acceptance')).toHaveLength(0)
  expand(acceptance.id)
  expectAcceptance('Reason X', true)
  act(() => renderer!.update(<TeamTaskDetail teamPath={TEAM} projectPath={TEAM} view={useTeamTaskStore.getState().views[TEAM]!}
    sendMessage={message => { sent.push(message) }} connected sessions={[]} />))
  expectAcceptance('Reason X', true)
  ui.update([acceptance])
  expand(acceptance.id)
  expectAcceptance('Reason X', true)
})

test('PS16–PS18 and PS20: Today keeps the bound confirmation through team-key collisions', () => {
  for (const row of ['moved bound', 'both bound', 'neither bound'] as const) {
    const router = createRouterHarness()
    const ui = mount([acceptance])
    startAcceptance(router)
    openAcceptance('Y')
    const winner = row === 'both bound' ? sendAcceptance(TEAM, 'Y') : null
    expand(acceptance.id)
    ui.update([acceptance], true, M)
    startAcceptance(router, M)
    openAcceptance('X')
    const moved = row !== 'neither bound' ? sendAcceptance(M, 'X') : null
    expand(acceptance.id)
    expect(all('today-acceptance')).toHaveLength(0)
    act(() => {
      useTeamLocationStore.getState().navigate({ teamKey: M, tab: 'today' })
      rekeyTeamViewsForTests(M, TEAM)
    })
    expect(useTeamLocationStore.getState().location).toEqual({ teamKey: TEAM, tab: 'today' })
    ui.update([acceptance])
    expand(acceptance.id)

    const reason = row === 'moved bound' ? 'X' : 'Y'
    expectAcceptance(reason, moved !== null)
    expect(reasonField().props.disabled).toBe(moved !== null)
    expect(acceptCancel().props.disabled).toBe(moved !== null)
    if (row === 'moved bound') fireEvent.change(reasonField(), { target: { value: 'Z' } })
    expectAcceptance(reason, moved !== null)
    expect(view().resultForms?.T?.accepting).toEqual({ resultId: 'R', reason })
    if (winner && moved) {
      expect(view().detached).toEqual({ [moved]: true })
      router.push(resultFrame(winner, { error: 'Try again' }))
      expect(textOf(one('today-refusal'))).toContain('Try again')
      expect(view().pending).toEqual({ [moved]: 'accept:R' })
      expect(reasonField().props.disabled).toBe(false)
      expect(acceptCancel().props.disabled).toBe(false)
      fireEvent.change(reasonField(), { target: { value: 'Z' } })
      expect(reasonField().props.value).toBe('Z')
      expect(textOf(acceptButton())).toBe('Accept result')
      expect(acceptButton().props.disabled).toBe(true)
      expect(acceptButton().props['aria-busy']).toBeUndefined()
      expect(view().resultForms?.T?.accepting).toEqual({ resultId: 'R', reason: 'Z' })
      router.push(resultFrame(moved, {}, M))
      expectAcceptance('Z', false)
      expect(view().resultForms?.T?.accepting).toEqual({ resultId: 'R', reason: 'Z' })
    }
    act(() => renderer!.unmount())
    renderer = null
    useTeamTaskStore.setState({ views: {} })
    clearTeamKeyAliases()
  }
})

test('PS24: an accepted reconnect snapshot closes Today’s released confirmation', () => {
  const router = createRouterHarness()
  const ui = mount([acceptance])
  startAcceptance(router)
  openAcceptance('X')
  sendAcceptance(TEAM, 'X')
  ui.update([acceptance], false)
  act(() => releaseStrandedWaits('disconnected'))
  ui.update([acceptance], true)
  router.push({ type: 'team-task-detail', teamPath: TEAM, teamId: 'team', directory: [],
    detail: { ...acceptanceDetail, results: [sectionResult('R', 'T', { acceptedAt: 'now' })] } })
  expect(all('task-accept-confirm')).toHaveLength(0)
  expect(view().resultForms?.T?.accepting).toBeUndefined()
  expect(view().pending).toEqual({})
  expect(textOf(one('task-accept'))).toBe('Accept result')
  expect(one('task-accept').props.disabled).toBe(true)
})

describe('TD — Today inline controls', () => {
  // @covers: team-workspace › Today lists what needs the human and acts in place › Approve from Today
  test('TD1: Approve once sends chat-approval for the item\'s request with a clientRequestId; its correlated refusal renders inline; Deny sends deny', () => {
    const router = createRouterHarness()
    mount([approval])
    expand(approval.id)
    expect(textOf(one('today-approval-command'))).toBe('bun run check')
    act(() => { one('today-approve').props.onClick() })
    expect(commands()).toEqual([{ type: 'chat-approval', sessionId: 'dev-1', requestId: 'req-1', decision: 'allow', clientRequestId: expect.any(String) }])
    const clientRequestId = (commands()[0] as { clientRequestId: string }).clientRequestId
    // An untagged error is never this control's refusal; its own correlated result is.
    router.push({ type: 'error', message: 'No pending approval with id req-1; it may already be answered or cancelled' })
    expect(all('today-refusal')).toHaveLength(0)
    router.push({ type: 'chat-request-result', sessionId: 'dev-1', requestId: 'req-1', clientRequestId, action: 'approval', ok: false,
      error: 'No pending approval with id req-1; it may already be answered or cancelled' })
    expect(textOf(one('today-refusal'))).toContain('No pending approval with id req-1')
    act(() => { one('today-deny').props.onClick() })
    expect(commands().at(-1)).toEqual({ type: 'chat-approval', sessionId: 'dev-1', requestId: 'req-1', decision: 'deny', clientRequestId: expect.any(String) })
    expect(all('today-refusal')).toHaveLength(0)
  })

  test('TD2: the question form sends chat-answer with the chosen option for the item\'s request', () => {
    mount([question])
    expand(question.id)
    const radio = renderer!.root.findAll(node => node.type === 'input' && node.props.name === 'req-2-Library')[0]!
    act(() => { radio.props.onChange({ target: { checked: true } }) })
    act(() => { renderer!.root.findByType('form').props.onSubmit({ preventDefault: () => {} }) })
    expect(commands()).toEqual([{ type: 'chat-answer', sessionId: 'dev-1', requestId: 'req-2', answers: { 'Which library?': { options: ['A'] } }, clientRequestId: expect.any(String) }])
    const clientRequestId = (commands()[0] as { clientRequestId: string }).clientRequestId
    createRouterHarness().push({ type: 'chat-request-result', sessionId: 'dev-1', requestId: 'req-2', clientRequestId, action: 'answer', ok: false,
      error: 'No pending question with id req-2; the session has no in-flight turn' })
    expect(textOf(one('today-refusal'))).toContain('req-2')
  })

  const card = (over: Partial<DecisionCard> = {}): DecisionCard => ({
    id: 'card-1', kind: 'question', teamId: 't', planId: 'plan-1', revision: 1, change: 'api', taskId: 'task-1',
    question: 'Keep the v1 endpoint?', options: ['keep v1', 'drop v1'], context: 'Callers may still use it.',
    askedBy: { session: 'dev-1', group: 'middle-devs', profile: 'glm' },
    addressedTo: 'owner', addressedGroup: null, messageId: null, createdAt: '2026-10-14T00:00:00.000Z', ...over,
  })
  const changeRow = (state: string): PlanExecutionView['changes'][number] => ({
    change: 'api', position: 0, state, step: null, waiting: null, stopReason: state === 'stopped' ? 'task-closed' : null, stopDetail: null,
    taskId: 'task-1', worktree: '/w', branch: 'api', baselineCommit: 'b', prNumber: null, prUrl: null,
    fixRounds: 0, generation: 1, passedAt: null, attempts: 1, attempt: null, instruction: null, latestRound: null, landing: null, effects: [],
  } as PlanExecutionView['changes'][number])
  const planDetail = (decisions: PlanDecisionCardView[], changes: PlanExecutionView['changes'] = []): PlanDetail => ({
    plan: planSummary('plan-1', { state: 'in-progress', currentApprovedRevision: 1 }),
    revisions: [{ revision: 1, status: 'approved', content: normalizePlanContent({ goal: 'Ship', changes: [{ change: 'api' }] }),
      contentHash: 'hash-1', pin: null, author: { kind: 'agent', sessionId: 'lead' }, createdAt: '2026-10-14T00:00:00.000Z' }],
    drafts: [], events: [], linkedTasks: [], progress: null, decisions,
    executions: [{ id: 'exec-1', planId: 'plan-1', revision: 1, contentHash: 'h', reportId: 'r', inputHash: 'i', landingMode: 'direct',
      baseBranch: 'master', baseCommit: 'abc', floor: { version: 1, map: {} }, maxParallel: 2, mergeMethod: 'merge',
      state: 'running', outcome: null, stopReason: null, startedAt: '', finishedAt: null, changes } as unknown as PlanExecutionView],
  })
  const applyPlan = (detail: PlanDetail) => act(() => {
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: TEAM, teamId: 't', detail } as never)
  })

  // @covers: team-workspace › Today lists what needs the human and acts in place › Answer a decision card from Today
  test('TD3: expanding opens the plan detail; the plan\'s own card sends team-plan-decide with the card id', () => {
    const decision = item('decision-question:card-1', { link: { kind: 'card', id: 'card-1', planId: 'plan-1' } })
    mount([decision])
    expand(decision.id)
    expect(sent).toContainEqual({ type: 'team-plan-open', teamPath: TEAM, planId: 'plan-1' })
    applyPlan(planDetail([{ card: card(), state: 'open', decisions: [], current: null, fixes: [], commits: [] }]))
    act(() => { one('plan-decision-answer').props.onClick() })
    act(() => { renderer!.root.find(node => node.props['aria-label'] === 'Option 2: drop v1').props.onChange() })
    act(() => { one('plan-decision-answer-confirm').props.onClick() })
    expect(commands()).toEqual([expect.objectContaining({ type: 'team-plan-decide', teamPath: TEAM, planId: 'plan-1', cardId: 'card-1', choice: null, optionIndex: 2 })])
    // Collapsing closes the detail subscription.
    expand(decision.id)
    expect(sent.at(-1)).toEqual({ type: 'team-plan-close', teamPath: TEAM, planId: 'plan-1' })
  })

  const task = (): TeamTaskSummary => ({ id: 't1', teamId: 'team', title: 'Export', status: 'active', creator: { kind: 'human', sessionId: null },
    parentId: null, worktree: '/repo-feat', openspecChange: null, revision: 2, direction: 'CSV export', acceptance: 'A CSV downloads',
    createdAt: '', updatedAt: '', participants: [], assignment: null })
  const result: TaskResult = { id: 'r1', taskId: 't1', summary: 'Result r1', commit: 'abc123', diff: null, worktree: '/repo-feat',
    tests: [], limitations: null, taskRevision: 2, submittedBy: { kind: 'agent', sessionId: 'dev' }, supersedesResultId: null, supersededBy: null,
    acceptedBy: null, acceptedAt: null, needsReevaluation: false, findings: [], createdAt: '2026-10-14T00:00:00.000Z' }
  const taskDetail: HumanTaskDetail = { task: task(), revisions: [], journal: [], subtasks: [], assignments: [], messages: [], results: [result] }

  test('TD4: expanding opens the task detail; Accept result sends team-task-accept-result; a refusal renders inline', async () => {
    const acceptance = item('pending-acceptance:t1', { link: { kind: 'task', id: 't1' } })
    mount([acceptance])
    expand(acceptance.id)
    expect(sent).toContainEqual({ type: 'team-task-open', teamPath: TEAM, taskId: 't1' })
    await act(async () => {
      useTeamTaskStore.getState().applyDetail({ type: 'team-task-detail', teamPath: TEAM, teamId: 'team', detail: taskDetail, directory: [] })
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    act(() => { one('task-accept').props.onClick() })
    act(() => { one('task-accept-confirm-button').props.onClick() })
    const accept = commands()[0] as Extract<ClientMessage, { type: 'team-task-accept-result' }>
    expect(accept).toEqual({ type: 'team-task-accept-result', teamPath: TEAM, requestId: accept.requestId, taskId: 't1', resultId: 'r1' })
    act(() => { useTeamTaskStore.getState().applyResult({ type: 'team-task-result', teamPath: TEAM, requestId: accept.requestId, ok: false, error: 'Result is not outstanding' } as never) })
    expect(textOf(one('today-refusal'))).toContain('Result is not outstanding')
    // Return for fixes is the task view's own handoff form.
    expect(all('task-handoff-fix')).toHaveLength(1)
  })

  test('TD5: an uncertain delivery sends the Mailbox\'s retry, discard, and hand-off with request ids; refusals render inline', () => {
    const router = createRouterHarness()
    const delivery = item('uncertain-delivery:m1', { link: { kind: 'message', id: 'm1' } })
    // Today's accepted workspace data holds the item, as the live page's store does.
    act(() => { useTeamWorkspaceDataStore.setState({ views: { [TEAM]: { teamId: 't', snapshot: snapshotOf([delivery]) } } }) })
    mount([delivery])
    expand(delivery.id)
    const requestOf = (index: number) => (commands()[index] as { requestId: string }).requestId
    act(() => { one('today-retry').props.onClick() })
    router.push({ type: 'team-mailbox-result', teamPath: TEAM, requestId: requestOf(0), messageId: 'm1', action: 'retry', ok: false,
      error: 'Message state changed; this action is no longer available' })
    expect(textOf(one('today-refusal'))).toContain('no longer available')
    act(() => { one('today-discard').props.onClick() })
    router.push({ type: 'team-mailbox-result', teamPath: TEAM, requestId: requestOf(1), messageId: 'm1', action: 'discard', ok: false, error: 'stale' })
    act(() => { renderer!.root.find(node => node.props['aria-label'] === 'Hand off target').props.onChange({ target: { value: 'devs' } }) })
    act(() => { renderer!.root.find(node => node.type === 'button' && textOf(node) === 'Hand off').props.onClick() })
    expect(commands()).toEqual([
      { type: 'team-mailbox-retry', teamPath: TEAM, messageId: 'm1', requestId: expect.any(String) },
      { type: 'team-mailbox-discard', teamPath: TEAM, messageId: 'm1', requestId: expect.any(String) },
      { type: 'team-mailbox-hand-off', teamPath: TEAM, messageId: 'm1', requestId: expect.any(String), target: { kind: 'group', id: 'devs' } },
    ])
    router.push({ type: 'team-mailbox-hand-off-result', teamPath: TEAM, messageId: 'm1', requestId: requestOf(2), ok: false, error: 'Unknown group nope' })
    expect(textOf(one('parked-hand-off'))).toContain('Unknown group nope')
  })

  test('TD6: a stopped change mounts the plan\'s execution section, whose Retry sends team-plan-execution-retry', () => {
    const stop = item('plan-stop:exec-1:api:0', { link: { kind: 'plan', id: 'plan-stop:exec-1:api:0', planId: 'plan-1', change: 'api' } })
    mount([stop])
    expand(stop.id)
    expect(sent).toContainEqual({ type: 'team-plan-open', teamPath: TEAM, planId: 'plan-1' })
    applyPlan(planDetail([], [changeRow('stopped')]))
    act(() => { one('plan-execution-retry-command').props.onClick() })
    act(() => { one('plan-execution-retry-command-confirm').props.onClick() })
    expect(commands()).toEqual([expect.objectContaining({ type: 'team-plan-execution-retry', teamPath: TEAM, executionId: 'exec-1', change: 'api' })])
    expect(todayControlOf(item('plan-promotion:x', { link: { kind: 'plan', id: 'plan-1' } }))).toBe('plan-execution')
  })

  test('TD7, TD9, TD10: plan conditions open the plan, violations open the audit, an unknown kind keeps its raw kind and opens', () => {
    const condition = item('plan-condition:c1', { link: { kind: 'plan', id: 'plan-1' } })
    const violation = item('outbound-violation:v1', { link: { kind: 'audit', id: '' } })
    const unknown = item('plan-hold:h1', { link: { kind: 'task', id: 't9' } })
    mount([condition, violation, unknown])
    for (const [entry, label] of [[condition, 'Open plan'], [violation, 'Open audit'], [unknown, 'Open']] as const) {
      expand(entry.id)
      const control = one('today-open')
      expect(textOf(control.findByProps({ 'data-testid': 'today-open-button' }))).toBe(label)
      act(() => { control.findByProps({ 'data-testid': 'today-open-button' }).props.onClick() })
    }
    expect(textOf(renderer!.root.find(node => node.props['data-item-id'] === unknown.id && typeof node.type === 'string'))).toContain('plan-hold')
    expect(navigated).toEqual([{ teamKey: TEAM, tab: 'plans', id: 'plan-1' }, { teamKey: TEAM, tab: 'audit' }, { teamKey: TEAM, tab: 'tasks', id: 't9' }])
    expect(commands()).toEqual([])
  })

  test('every inline control is disabled while disconnected', () => {
    const delivery = item('uncertain-delivery:m1', { link: { kind: 'message', id: 'm1' } })
    const ui = mount([approval, delivery], false)
    expand(approval.id)
    expect([one('today-approve').props.disabled, one('today-deny').props.disabled]).toEqual([true, true])
    expand(delivery.id)
    expect([one('today-retry').props.disabled, one('today-discard').props.disabled]).toEqual([true, true])
    ui.update([approval, delivery], true)
    expect([one('today-retry').props.disabled, one('today-discard').props.disabled]).toEqual([false, false])
  })

  // @covers: team-workspace › Today lists what needs the human and acts in place › An unknown kind still has a way forward
  test('TD10 table: every kind maps to its control; approvals without detail and plan items without a plan fall back to Open', () => {
    const rows: Array<[AttentionItem, string]> = [
      [approval, 'approval'], [question, 'question'], [item('approval:x'), 'open'], [item('question:x'), 'open'],
      [item('decision-question:c', { link: { kind: 'card', id: 'c', planId: 'p' } }), 'decision'],
      [item('decision-question:c', { link: { kind: 'card', id: 'c' } }), 'open'],
      [item('pending-acceptance:t'), 'acceptance'], [item('uncertain-delivery:m'), 'delivery'],
      [item('plan-stop:s', { link: { kind: 'plan', id: 'p' } }), 'plan-execution'],
      [item('plan-stall:s', { link: { kind: 'plan', id: 'p' } }), 'open-plan'], [item('plan-fix:s', { link: { kind: 'plan', id: 'p' } }), 'open-plan'],
      [item('rework-stuck:t'), 'rework'], [item('outbound-violation:v'), 'open-audit'], [item('something-new:z'), 'open'],
    ]
    expect(rows.map(([entry]) => [entry.id, todayControlOf(entry)])).toEqual(rows.map(([entry, control]) => [entry.id, control]))
  })
})

describe('AD3 and TY — Today composition', () => {
  test('AD3: an approval item without detail renders with its link and an Open control', () => {
    const bare = item('approval:dev-1:old')
    mount([bare])
    expect(textOf(one('attention-action'))).toContain('Open chat')
    expand(bare.id)
    expect(all('today-approval')).toHaveLength(0)
    expect(all('today-open')).toHaveLength(1)
  })

  // @covers: team-workspace › Today lists what needs the human and acts in place › Today keeps each owning action available
  test('TY1: Needs you holds exactly the human-required items; Waiting on agents (folded) the agent waits; a kind filter narrows Needs you', () => {
    const wait = item('staffing-wait:m', { requiresHuman: false })
    mount([approval, question, wait])
    const human = one('attention-human').findAll(node => node.props['data-testid'] === 'attention-item').map(node => node.props['data-item-id'])
    expect(human).toEqual([approval.id, question.id])
    expect(all('attention-agent-toggle')[0]!.props['aria-expanded']).toBe(false)
    act(() => { all('today-kind').find(node => node.props['data-kind'] === 'question')!.props.onClick() })
    expect(one('attention-human').findAll(node => node.props['data-testid'] === 'attention-item').map(node => node.props['data-item-id'])).toEqual([question.id])
  })

  test('TY2: resolving the expanded item moves focus and the expanded slot to the next item', () => {
    const third = item('approval:dev-1:req-3', { detail: { ...approval.detail!, requestId: 'req-3' } as AttentionItem['detail'] })
    const ui = mount([approval, third])
    expand(approval.id)
    // Focus sits inside the first item's control.
    act(() => { one('team-attention-queue').props.onFocus({ target: { closest: () => ({ dataset: { itemId: approval.id } }) } }) })
    const css = (globalThis as { CSS?: unknown }).CSS
    ;(globalThis as { CSS?: unknown }).CSS = { escape: (value: string) => value }
    try { ui.update([third]) } finally { (globalThis as { CSS?: unknown }).CSS = css }
    expect(focused.at(-1)).toBe(`[data-item-id="${third.id}"] button`)
    expect(all('attention-control')).toHaveLength(1)
    expect(one('attention-control').findAll(node => node.props['data-testid'] === 'today-approval')).toHaveLength(1)
    act(() => { one('today-approve').props.onClick() })
    expect(commands().at(-1)).toEqual({ type: 'chat-approval', sessionId: 'dev-1', requestId: 'req-3', decision: 'allow', clientRequestId: expect.any(String) })
  })

  test('TY3: a reconnect replaying unchanged items raises no toast; a new item does', () => {
    const store = useTeamWorkspaceDataStore.getState()
    store.open(TEAM)
    const frame = (attention: AttentionItem[]) => ({ type: 'team-workspace-snapshot' as const, teamPath: TEAM, teamId: 't', ...snapshotOf(attention) })
    expect(store.apply(frame([approval]))).toEqual([])
    expect(store.apply(frame([approval])).map(entry => entry.id)).toEqual([])
    expect(store.apply(frame([approval, question])).map(entry => entry.id)).toEqual([question.id])
  })

  // @covers: team-workspace › The morning summary groups the interval's outcomes › Capacity waits state their runtime bound (E13)
  test('the last 24 hours: only the runtime-only capacity bucket states its bound', () => {
    mount([])
    const notes = all('summary-runtime-only')
    expect(notes).toHaveLength(1)
    expect(notes[0]!.parent!.props['data-bucket']).toBe('capacityWaits')
    expect(notes[0]!.children.join('')).toContain('Runtime only')
  })

  // @covers: team-workspace › Today lists what needs the human and acts in place › Today shows the work overview
  test('Today shows the task flow, plans in flight, live agents, and the last 24 hours beside the inbox', () => {
    useTeamPlanStore.getState().open(TEAM)
    act(() => {
      useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath: TEAM, teamId: 't', plans: [
        planSummary('p-live', { title: 'Ship v2', state: 'in-progress' }), planSummary('p-draft', { title: 'Later', state: 'draft' })] })
    })
    const task = { id: 't-1', title: 'Export', status: 'open', stage: 'implementing', accountable: null, groupId: null, worktree: null,
      waitingReason: null, needsReevaluation: false, acknowledgement: null, nextAction: null, requiresHuman: false,
      stageSince: '2026-10-14T00:00:00.000Z', reworkRounds: 0, planId: null, reworkStuck: false } as never
    const group = { id: 'devs', label: 'Developers', members: [{ sessionId: 'dev-1', name: 'Dev one', spawned: true, profile: 'opus',
      status: 'working', taskId: 't-1' }] } as never
    act(() => {
      renderer = TestRenderer.create(<TodayView teamKey={TEAM} snapshot={{ ...snapshotOf([approval]), tasks: [task], members: [group] }}
        navigate={() => {}} sendMessage={message => { sent.push(message) }} connected connectionEpoch={0}
        sessions={[]} groups={['devs']} />)
    })
    expect(all('team-attention-queue')).toHaveLength(1)
    expect(textOf(one('flow-strip'))).toContain('Task flow')
    expect(all('today-plan').map(node => textOf(node))).toEqual(['Ship v2'])
    expect(all('today-agent').map(node => textOf(node))).toEqual(['Dev one'])
    expect(all('today-bucket').length).toBeGreaterThanOrEqual(5)
  })

  // @covers: team-workspace › Today lists what needs the human and acts in place › A second answer is refused
  test('an approval answered elsewhere: the stale Approve is refused inline, and the item leaves on the next update', () => {
    const { update } = mount([approval])
    expand(approval.id)
    act(() => { one('today-approve').props.onClick() })
    const clientRequestId = (commands()[0] as { clientRequestId: string }).clientRequestId
    createRouterHarness().push({ type: 'chat-request-result', sessionId: 'dev-1', requestId: 'req-1', clientRequestId, action: 'approval', ok: false,
      error: 'No pending approval with id req-1; it may already be answered or cancelled' })
    expect(textOf(one('today-refusal'))).toContain('No pending approval with id req-1')
    update([])
    expect(renderer!.root.findAll(node => node.props['data-item-id'] === approval.id)).toHaveLength(0)
    expect(all('today-refusal')).toHaveLength(0)
  })
})
