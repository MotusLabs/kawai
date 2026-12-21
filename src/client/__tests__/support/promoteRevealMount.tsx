// The mount of Today's Promote link into the Plans view (teamPlansView.test.tsx,
// today-promotion-reminder W2): Today over its loaded plan list, its Promote
// link clicked, then — Today gone, as the host swaps the area — the Plans
// view mounted at the location the link navigated to, opened and selected
// as the host does. The server's frames reach the plan store through the
// protocol router. Focus is read through a focus document (focusDocument.ts):
// `document.activeElement` is the node a mounted element's ref holds — the
// body when none does — and a disabled control never takes it.
import { expect } from 'bun:test'
import { useEffect } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, SendClientMessage } from '@shared/types'
import type { PlanDetail } from '@shared/plans'
import type { IntegrationCandidate, PlanIntegrationView, PromotionView } from '@shared/planIntegration'
import type { PlanExecutionView } from '@shared/planExecution'
import TeamPlansView from '../../components/team/TeamPlansView'
import TodayView from '../../components/team/today/TodayView'
import { useTeamPlanStore } from '../../stores/teamPlanStore'
import { useTeamWorkspaceDataStore } from '../../stores/teamWorkspaceDataStore'
import type { TeamLocation } from '../../utils/teamLocation'
import { planContent, planDetail, planSummary, planRevision } from '../planViewFixtures'
import { createFocusDocument, type FocusNode } from './focusDocument'
import { createRouterHarness, resetCommandStores, workspaceSnapshot } from './teamCommandHarness'

/** A clean slate, as a visit to a team finds it: no plan view, no reveal, no workspace view. */
const reset = () => {
  useTeamPlanStore.setState({ views: {}, reveal: null })
  useTeamWorkspaceDataStore.setState({ views: {}, seen: new Set() })
  resetCommandStores()
}

export const TEAM = '/repo'
export const TITLE = 'Owed promotion'
export const sha = (char: string) => char.repeat(40)
const summary = () => planSummary('p', { title: TITLE, state: 'awaiting-promotion', currentApprovedRevision: 1, linkedTaskCount: 1 })

/** A landed change of the plan's execution, on `branch`. */
const landed = (branch: string): IntegrationCandidate => ({
  id: `cand-${branch}`, teamId: 't', branch, seq: 1, kind: 'increment', executionId: 'exec-1', change: 'api', resultId: null,
  roundId: null, promotionId: null, baselineSha: sha('0'), commitSha: sha('1'), treeSha: sha('f'), outside: null,
  state: 'landed', createdAt: '', decidedAt: null,
})
/** The branch's promotion of that change, running. */
const running = (branch: string): PromotionView => ({
  id: `promo-${branch}`, teamId: 't', planId: 'p', branch, number: 1, commandId: 'c', fromSha: sha('2'), throughSeq: 1,
  targetBranch: 'master', promotionBranch: `${branch}--promote-1`, prNumber: 7, prUrl: 'https://github.com/acme/app/pull/7', headSha: null,
  step: 'ci', moves: 0, state: 'running', outcome: null, outcomeDetail: null, mergeSha: null, treeVerified: null, fastForwarded: null,
  fastForwardNote: null, cancelReason: null, startedAt: '', finishedAt: null, ci: null,
})
/** A branch into master: `owed` (its landed change not promoted), `promoting` (that change's promotion runs), or `promoted`. */
export const branch = (name: string, standing: 'owed' | 'promoting' | 'promoted' = 'owed'): PlanIntegrationView => ({
  branch: name, targetBranch: 'master', head: sha('3'), createdSha: sha('0'), candidates: [landed(name)],
  promotedThroughSeq: standing === 'promoted' ? 1 : 0, promotions: standing === 'promoting' ? [running(name)] : [],
})
/** The plan's execution, finished: its change `api` landed on the integration branch. */
const execution = {
  id: 'exec-1', planId: 'p', revision: 1, contentHash: 'hash-1-0123456789', reportId: 'r', inputHash: 'i', landingMode: 'integration-branch', baseBranch: 'b1',
  baseCommit: sha('0'), floor: { version: 1, map: {} }, maxParallel: 2, mergeMethod: 'merge', state: 'finished', outcome: 'completed', stopReason: null,
  startedAt: '', finishedAt: '',
  changes: [{
    change: 'api', position: 0, state: 'landed', step: null, waiting: null, stopReason: null, stopDetail: null, taskId: 't1', worktree: null, branch: 'b1',
    baselineCommit: null, prNumber: null, prUrl: null, fixRounds: 0, generation: 1, passedAt: null, attempts: 1, attempt: null, instruction: null,
    latestRound: null, effects: [],
    landing: { planId: 'p', change: 'api', executionId: 'exec-1', mechanism: 'integration-branch', prNumber: null, prUrl: null,
      headSha: sha('1'), baseSha: sha('0'), mergeSha: sha('1'), landedAt: '', treeVerified: true, postCi: null },
  }],
} as unknown as PlanExecutionView
/** The plan's detail: approved revision 1, its execution landed `api`, and `views` its integration branches (absent when omitted). */
const detailOf = (views?: PlanIntegrationView[]): PlanDetail => planDetail(summary(), {
  revisions: [planRevision(1, 'approved', planContent({ changes: [{ change: 'api', group: 'middle-devs', acceptance: ['Store lands'], guidance: 'Pin the hash' }] }))],
  executions: [execution], integration: views, linkedTasks: [{ id: 't1', title: 'Build API', status: 'active', planChange: 'api' }],
})

/** The Plans area as the host mounts it (TeamWorkspaceView): the view opens and subscribes itself, the location's plan is selected, and the view renders inside. */
function PlansArea({ id, connected, epoch, sendMessage }: { id: string | null; connected: boolean; epoch: number; sendMessage: SendClientMessage }) {
  const view = useTeamPlanStore(state => state.views[TEAM])
  useEffect(() => { useTeamPlanStore.getState().open(TEAM) }, [])
  useEffect(() => {
    if (id !== (useTeamPlanStore.getState().views[TEAM]?.selected ?? null)) useTeamPlanStore.getState().select(TEAM, id)
  }, [id])
  if (!view) return null
  return <TeamPlansView teamPath={TEAM} view={view} sendMessage={sendMessage} connected={connected} connectionEpoch={epoch} sessions={[]} />
}

/** One test's mount: a focus document installed and every area it mounts, both until `restore`. */
export function promoteRevealMount() {
  reset()
  const focus = createFocusDocument()
  focus.install()
  const areas: TestRenderer.ReactTestRenderer[] = []
  const settle = () => focus.settle(areas)
  /** What each Promote click asked for and where it went: the reveal, and the history entries. */
  const arrivals: Array<{ reveal: unknown; navigated: TeamLocation[] }> = []
  /** The host swaps an area for another: the area unmounts, and the plan store's view stays, as across a tab switch. */
  const leave = (renderer: TestRenderer.ReactTestRenderer) => {
    areas.splice(areas.indexOf(renderer), 1)
    act(() => renderer.unmount())
    settle()
  }
  /** Today over its loaded plan list: the plan `p`, awaiting promotion. */
  function today() {
    const router = createRouterHarness()
    const navigated: TeamLocation[] = []
    let connected = true
    const element = () => <TodayView teamKey={TEAM} snapshot={workspaceSnapshot([])} navigate={location => navigated.push(location)}
      sendMessage={() => {}} connected={connected} connectionEpoch={0} sessions={[]} groups={[]} />
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => { useTeamWorkspaceDataStore.getState().open(TEAM); renderer = TestRenderer.create(element(), { createNodeMock: focus.createNodeMock }) })
    areas.push(renderer)
    router.push({ type: 'team-plans-snapshot', teamPath: TEAM, teamId: 't', plans: [summary()] })
    settle()
    return {
      renderer, navigated,
      /** The socket drops; the last list stays shown. */
      drop: () => { connected = false; act(() => renderer.update(element())); settle() },
    }
  }
  /** R1's way in: Today's Promote link for the plan is clicked — the socket already down when `connected` is false — and the host swaps Today for the Plans area. */
  function arrive(connected = true) {
    const view = today()
    if (!connected) view.drop()
    // The link, as a click reaches it.
    act(() => view.renderer.root.findAll(node => node.props['data-testid'] === 'today-promote')[0]!.props.onClick())
    settle()
    arrivals.push({ reveal: useTeamPlanStore.getState().reveal, navigated: view.navigated })
    // Today leaves; the list it loaded stays in the plan store's view.
    leave(view.renderer)
  }
  /** The Plans area at the location `id` names, connected or not. */
  function plans({ id, connected = true, epoch = 0 }: { id: string | null; connected?: boolean; epoch?: number }) {
    const router = createRouterHarness()
    const sent: ClientMessage[] = []
    const line = { connected, epoch }
    const element = () => <PlansArea id={id} connected={line.connected} epoch={line.epoch} sendMessage={message => sent.push(message)} />
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => { renderer = TestRenderer.create(element(), { createNodeMock: focus.createNodeMock }) })
    areas.push(renderer)
    settle()
    return {
      renderer, router, sent,
      /** The host elements carrying `data-testid` = `testId`. */
      byId: (testId: string) => renderer.root.findAll(node => node.props['data-testid'] === testId && typeof node.type === 'string'),
      /** The server pushes the plan's detail with its integration `views`. */
      detail: (views?: PlanIntegrationView[]) => { router.push({ type: 'team-plan-detail', teamPath: TEAM, teamId: 't', detail: detailOf(views) }); settle() },
      /** The connection drops, or returns — on a new epoch. */
      connection: (up: boolean) => {
        line.epoch = up && !line.connected ? line.epoch + 1 : line.epoch
        line.connected = up
        act(() => renderer.update(element())); settle()
      },
    }
  }
  /** The Plans area at the plan the link opened. */
  const opened = (connected = true) => {
    arrive(connected)
    const [location] = arrivals.at(-1)!.navigated
    expect(location).toMatchObject({ teamKey: TEAM, tab: 'plans' })
    return plans({ id: location!.id ?? null, connected })
  }
  /** The element in focus: in this area's tree, neither the body nor disabled. */
  const focusedElement = (area: ReturnType<typeof plans>) => {
    const active = document.activeElement as unknown as FocusNode
    const held = focus.holders(area.renderer, active)
    expect(active, 'focus is on an element, not the body').not.toBe(focus.body)
    expect(held, 'exactly one mounted element of the area holds it').toHaveLength(1)
    expect(held[0]!.props.disabled, 'the focused element is not disabled').not.toBe(true)
    return held[0]!
  }
  return {
    focus, areas, settle, leave, arrivals, today, arrive, opened, plans, focusedElement,
    /** Every area unmounts, then the focus document goes and the stores are as they were found: empty. */
    restore: () => {
      for (const renderer of areas.splice(0)) act(() => renderer.unmount())
      settle()
      focus.restore()
      reset()
    },
  }
}
