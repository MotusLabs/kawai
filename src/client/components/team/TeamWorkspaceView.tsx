// Team mode's area router (team-workspace-redesign D2; team-workspace-pages
// §5): the rail of areas — Today; Work: Plans, Tasks, Conversations;
// Direction: Strategy; Team: Agents, Insights, Outbound audit — beside the
// current area's view. The page is the team views' only host (D4); each
// view drives its own wire subscription, keyed by the team key, and the
// workspace snapshot (attention, rows, members) is subscribed here for every
// area. The URL location (D3) names the area, sub-view, and selection;
// navigation goes through `useTeamLocationStore` so Back and Forward move
// with it. Today hosts the attention queue with its inline controls (D3);
// Conversations the Messages view (Threads) and the Mailbox view
// (Delivery); Agents the Members view; Insights the Metrics view.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { SendClientMessage, ServerMessage } from '@shared/types'
import { workspaceSessionReferenceInput } from '@shared/sessionReferences'
import { isClosedTaskStatus } from '@shared/teamWorkspace'
import { useReferencedSessions } from '../../hooks/useReferencedSessions'
import { useSessionStore, selectSessionFromRows } from '../../stores/sessionStore'
import { useStrategyStore } from '../../stores/strategyStore'
import { useTeamMessageStore } from '../../stores/teamMessageStore'
import { useTeamWorkspaceStore } from '../../stores/teamWorkspaceStore'
import { useTeamWorkspaceDataStore, workspaceSnapshotFor } from '../../stores/teamWorkspaceDataStore'
import { useTeamMailboxStore } from '../../stores/teamMailboxStore'
import { useTeamPlanStore } from '../../stores/teamPlanStore'
import { useTeamAuditStore } from '../../stores/teamAuditStore'
import { useTeamTaskStore } from '../../stores/teamTaskStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useTeamLocationStore } from '../../hooks/useTeamLocation'
import { knownTeamKeys } from '../../utils/teamKey'
import { openParticipantChat } from '../chat/openParticipant'
import { useTeamGroups } from '../chat/useTeamGroups'
import ProductStrategyView from './ProductStrategyView'
import { runTasksEntrySelection } from './tasksEntrySelection'
import ConversationsView from './ConversationsView'
import AgentsView from './AgentsView'
import AreaLayout from './shell/AreaLayout'
import TeamApprovalDefaultControl from './TeamApprovalDefaultControl'
import TeamSetupControl from './TeamSetupControl'
import TeamPlansView from './TeamPlansView'
import TeamAuditView from './TeamAuditView'
import TeamTasksView from './TeamTasksView'
import TodayView from './today/TodayView'
import TeamRail from './shell/TeamRail'
import BottomBar from './shell/BottomBar'
import MetricsView, { resolveMetricsWindow } from './metrics/MetricsView'
import { useMetricsStore } from '../../stores/metricsStore'
import {
  AREA_LABELS,
  conversationSubOf,
  strategySubOf,
  type TeamArea,
  type TeamLocation,
} from '../../utils/teamLocation'

// Full-open replies are correlated within this browser page.
let nextFullOpen = 0

export default function TeamWorkspaceView({ teamKey, location, sendMessage, subscribe, onOpenNewSession, connected, connectionEpoch, onCreateWorktree, narrow = false, workspaceActivation }: {
  teamKey: string
  location: TeamLocation
  sendMessage: SendClientMessage
  /** The chat lifecycle subscription (the conversation panel's reset/create flows). */
  subscribe?: (listener: (message: ServerMessage) => void) => () => void
  /** Opens the normal New Session dialog (App-owned) for an unbound conversation role;
      `onDismissed` reports how the dialog flow ended (create-then-bind arm, B5). */
  onOpenNewSession?: (teamPath: string, onDismissed?: (created: boolean) => void) => void
  connected: boolean
  connectionEpoch: number
  /** Opens the repository branch browser (the task pickers' worktree creation). */
  onCreateWorktree?: (projectPath: string) => void
  /** Below 768 px (D9): the bottom bar replaces the rail, and Today renders as the phone inbox. */
  narrow?: boolean
  workspaceActivation?: object
}) {
  // The page follows the location store directly, so a navigation re-renders
  // it even when a host's prop has not caught up; the prop seeds the first
  // render (App already gates mounting on a location existing).
  const storedLocation = useTeamLocationStore(state => state.location)
  const currentLocation = storedLocation ?? location
  const area = currentLocation.tab
  const closedRows = area === 'tasks'
  const localActivation = useMemo(() => ({}), [teamKey, connected, connectionEpoch])
  const activation = workspaceActivation ?? localActivation
  const liveRows = useSessionStore(state => state.sessions)
  const archivedRows = useSessionStore(state => state.archivedChats)
  const hasLoaded = useSessionStore(state => state.hasLoaded)
  const repositories = useWorkspaceStore(state => state.snapshot?.repositories)
  const workspace = useTeamWorkspaceStore(state => state.views[teamKey])
  const strategy = useStrategyStore(state => state.views[teamKey])
  const workspaceData = useTeamWorkspaceDataStore(state => state.views[teamKey])
  const snapshot = workspaceSnapshotFor(workspaceData, activation)
  const navigate = useTeamLocationStore(state => state.navigate)

  // The page is open for this team; state stays across visits (D8).
  useEffect(() => {
    useTeamWorkspaceStore.getState().open(teamKey)
    return () => useTeamWorkspaceStore.getState().close(teamKey)
  }, [teamKey])
  // The URL's tab is the last-used tab (the header Team button reopens it).
  useEffect(() => { useTeamWorkspaceStore.getState().setTab(teamKey, currentLocation.tab) }, [teamKey, currentLocation.tab])

  // A key is known when it is a discovered repository's main checkout or a
  // chat's team key (the same population the server accepts, D1); anything
  // else opens the tab's default view with a notice (D3) and no subscription.
  const known = useMemo(
    () => knownTeamKeys(repositories, [...liveRows, ...archivedRows.values()]),
    [repositories, liveRows, archivedRows],
  )
  const unknown = hasLoaded && !known.has(teamKey)
  useEffect(() => {
    useTeamWorkspaceStore.getState().setNotice(teamKey, unknown ? `Unknown repository ${teamKey}` : null)
  }, [teamKey, unknown])

  // The rail's review marker and the Strategy area read the strategy snapshot.
  useEffect(() => {
    if (!connected || unknown) return
    useStrategyStore.getState().open(teamKey)
    sendMessage({ type: 'strategy-open', teamPath: teamKey })
    return () => sendMessage({ type: 'strategy-close', teamPath: teamKey })
  }, [teamKey, connected, connectionEpoch, unknown, sendMessage])

  // The attention queue and morning summary read the workspace snapshot: one
  // authoritative snapshot on open and on every reconnect, then pushes (D6).
  useEffect(() => {
    if (!connected || unknown) return
    const requestId = `workspace-open-${++nextFullOpen}`
    useTeamWorkspaceDataStore.getState().beginFullOpen(teamKey, { requestId, closedRows, activation })
    sendMessage({ type: 'team-workspace-open', teamPath: teamKey, requestId, ...(closedRows ? { closedRows } : {}) })
    return () => {
      useTeamWorkspaceDataStore.getState().endFullOpen(teamKey, requestId)
      sendMessage({ type: 'team-workspace-close', teamPath: teamKey })
    }
  }, [teamKey, connected, unknown, sendMessage, closedRows, activation])

  // Conversations (D6): its view owns the Threads and Delivery subscriptions;
  // the URL names the sub-view and the selected thread (D3).
  const conversationSub = conversationSubOf(currentLocation)
  const messagesOpen = area === 'conversations' && conversationSub === 'threads' && !unknown
  const mailboxOpen = area === 'conversations' && conversationSub === 'delivery' && !unknown
  const messages = useTeamMessageStore(state => state.views[teamKey])
  const mailbox = useTeamMailboxStore(state => state.views[teamKey])

  // Tasks (5.5): the list subscription plus the selected task's detail, as
  // the chat host had them. The URL names the selection (D3): a reload or a
  // link re-selects it, and a location naming a task the team does not have
  // opens the list with a notice instead.
  const tasksOpen = area === 'tasks' && !unknown
  const tasks = useTeamTaskStore(state => state.views[teamKey])
  useEffect(() => {
    if (!connected || !tasksOpen) return
    useTeamTaskStore.getState().open(teamKey)
    sendMessage({ type: 'team-tasks-open', teamPath: teamKey })
    return () => sendMessage({ type: 'team-tasks-close', teamPath: teamKey })
  }, [teamKey, connected, connectionEpoch, tasksOpen, sendMessage])
  // Entering is told apart here (the tab having just opened); the body lives
  // in tasksEntrySelection.ts so tests can drive StrictMode's same-closure
  // replay directly.
  const wasTasksOpen = useRef(false)
  useEffect(() => {
    if (!connected || !tasksOpen) { wasTasksOpen.current = false; return }
    const entering = !wasTasksOpen.current
    wasTasksOpen.current = true
    runTasksEntrySelection({ entering, closureLocationId: currentLocation.id, teamKey, navigate })
  }, [tasksOpen, teamKey, currentLocation.id, connected, tasks?.loading, tasks?.tasks]) // eslint-disable-line react-hooks/exhaustive-deps
  const selectedTaskId = tasks?.selectedTaskId ?? null
  useEffect(() => {
    if (!connected || !tasksOpen || !selectedTaskId) return
    sendMessage({ type: 'team-task-open', teamPath: teamKey, taskId: selectedTaskId })
    return () => sendMessage({ type: 'team-task-close', teamPath: teamKey, taskId: selectedTaskId })
  }, [teamKey, connected, connectionEpoch, tasksOpen, selectedTaskId, sendMessage])

  // Plans (durable-plans 8.3): the host-agnostic view owns its list and
  // detail subscriptions; the store view stays open across tab switches. The
  // URL names the selected plan (D3), so a reload or a link reopens it.
  const plansOpen = area === 'plans' && !unknown
  const plans = useTeamPlanStore(state => state.views[teamKey])
  useEffect(() => {
    if (!plansOpen) return
    useTeamPlanStore.getState().open(teamKey)
  }, [plansOpen, teamKey])
  useEffect(() => {
    if (!plansOpen) return
    const store = useTeamPlanStore.getState()
    if ((currentLocation.id ?? null) !== (store.views[teamKey]?.selected ?? null)) store.select(teamKey, currentLocation.id ?? null)
  }, [plansOpen, teamKey, currentLocation.id])

  // Audit (execution-safety-recovery D9): the host-agnostic view owns its
  // subscription; the URL names the selected call, so a link reopens it.
  const auditOpen = area === 'audit' && !unknown
  const audit = useTeamAuditStore(state => state.views[teamKey])
  useEffect(() => {
    if (!auditOpen) return
    useTeamAuditStore.getState().open(teamKey)
  }, [auditOpen, teamKey])
  useEffect(() => {
    if (!auditOpen) return
    const store = useTeamAuditStore.getState()
    if ((currentLocation.id ?? null) !== (store.views[teamKey]?.selected ?? null)) store.select(teamKey, currentLocation.id ?? null)
  }, [auditOpen, teamKey, currentLocation.id])

  // Metrics (team-process-metrics 7.2): the view owns its subscription; the
  // URL names the window (D5).
  const metricsOpen = area === 'insights' && !unknown
  const metrics = useMetricsStore(state => state.views[teamKey])
  useEffect(() => {
    if (!metricsOpen) return
    resolveMetricsWindow(teamKey, currentLocation.window, window => navigate({ teamKey, tab: 'insights', window }, { replace: true }))
  }, [metricsOpen, teamKey, currentLocation.window, navigate])
  const workspaceReferences = (area === 'agents' || area === 'today') && snapshot
    ? workspaceSessionReferenceInput({
        tasks: snapshot.closedRows === false ? snapshot.tasks : snapshot.tasks.filter(row => !isClosedTaskStatus(row.status)),
        attention: snapshot.attention, members: snapshot.members,
      })
    : null
  const sessions = useReferencedSessions(messagesOpen ? messages : mailboxOpen ? mailbox
    : tasksOpen ? (snapshot ? tasks : null) : plansOpen ? plans : auditOpen ? audit : metricsOpen ? metrics
    : area === 'strategy' ? strategy : workspaceReferences)
  // Report authors and link actors by name; a killed session shows its id.
  const sessionName = useCallback((sessionId: string) => selectSessionFromRows(sessions, sessionId)?.name ?? sessionId, [sessions])

  // Recipient dropdowns iterate live rows; rendered archived identities resolve by id.
  const liveSessions = useMemo(
    () => liveRows.map(row => ({ id: row.id, name: row.name, groupId: row.groupId ?? null })),
    [liveRows],
  )
  // The groups list feeds the Messages composer and the Mailbox and Today hand-offs.
  const groups = useTeamGroups(messagesOpen || mailboxOpen || (area === 'today' && !unknown), teamKey)

  const openArea = (next: TeamArea) => navigate(next === 'conversations'
    ? { teamKey, tab: next, sub: 'threads' } : { teamKey, tab: next })
  const plansList = plans?.plans ?? null

  return <main data-testid="team-workspace" data-team-key={teamKey} className="flex min-h-0 min-w-0 flex-1 bg-team-bg text-team-text">
    {!narrow && <TeamRail area={area} onOpen={openArea} snapshot={snapshot} plans={plansList} strategy={strategy} />}
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="border-b border-team-border px-3 py-2">
      <h2 className="truncate font-medium" data-testid="team-workspace-title" title={teamKey}>{AREA_LABELS[area]}</h2>
      {!connected && <p role="status" className="mt-1 text-sm text-team-text-2">Disconnected — reconnect to update this team.</p>}
      {workspace?.notice && <p role="status" data-testid="team-workspace-notice" className="mt-1 text-sm text-team-text-2">{workspace.notice}</p>}
    </header>
    {/* The current area's view; an unknown area reads as Today, so the body always has a view. */}
    <div className="flex min-h-0 flex-1 flex-col" data-testid={`team-area-body-${area}`}>
      {area === 'today' && <TodayView teamKey={teamKey} snapshot={snapshot} navigate={navigate}
        sendMessage={sendMessage} {...(subscribe ? { subscribe } : {})} connected={connected && !unknown} connectionEpoch={connectionEpoch}
        sessions={liveRows} groups={groups.groups.map(group => group.id)} narrow={narrow} />}
      {area === 'conversations' && !unknown && <ConversationsView teamKey={teamKey} sub={conversationSub} selectedId={currentLocation.id}
        sendMessage={sendMessage} {...(subscribe ? { subscribe } : {})} connected={connected} connectionEpoch={connectionEpoch}
        sessions={liveSessions} groups={groups.groups.map(group => ({ id: group.id, label: group.label }))} navigate={navigate} />}
      {area === 'strategy' && !unknown && strategy && <ProductStrategyView
        teamPath={teamKey} view={strategy} sendMessage={sendMessage} connected={connected}
        sub={strategySubOf(currentLocation) ?? 'overview'} revision={currentLocation.id}
        onNavigate={next => navigate({
          teamKey, tab: 'strategy', sub: next.sub,
          ...(next.revision !== undefined ? { id: String(next.revision) } : {}),
        })}
      />}
      {area === 'agents' && !unknown && <AgentsView teamKey={teamKey}
        members={snapshot?.members ?? []} loaded={snapshot != null}
        selectedGroup={currentLocation.id} reworkAlertRounds={snapshot?.reworkAlertRounds}
        connected={connected} sendMessage={sendMessage} navigate={navigate}
        onOpenSession={openParticipantChat}
        approvalControl={snapshot != null && <TeamApprovalDefaultControl
          teamPath={teamKey} value={snapshot.approvalDefault ?? null}
          autoRequestedBy={snapshot.autoRequestedBy ?? []} connected={connected} sendMessage={sendMessage} />}
        setupControl={snapshot != null && <TeamSetupControl
          teamPath={teamKey} available={snapshot.setupAvailable === true}
          connected={connected} sendMessage={sendMessage} />} />}
      {tasksOpen && tasks && <TeamTasksView
        teamPath={teamKey} projectPath={teamKey} view={tasks} rows={workspaceSnapshotFor(workspaceData, activation, true)?.tasks}
        waitingForWorkspace={snapshot === null} sendMessage={sendMessage} connected={connected}
        connectionEpoch={connectionEpoch}
        onSelectedTask={taskId => navigate(taskId
          ? { teamKey, tab: 'tasks', id: taskId }
          : { teamKey, tab: 'tasks' })}
        onOpenThread={threadId => navigate({ teamKey, tab: 'conversations', sub: 'threads', id: threadId })}
        onOpenMailbox={() => navigate({ teamKey, tab: 'conversations', sub: 'delivery' })}
        onOpenSession={openParticipantChat}
        {...(onCreateWorktree ? { onCreateWorktree: () => onCreateWorktree(teamKey) } : {})}
      />}
      {plansOpen && plans && <TeamPlansView
        teamPath={teamKey} view={plans} sendMessage={sendMessage} subscribe={subscribe}
        onOpenNewSession={onDismissed => onOpenNewSession?.(teamKey, onDismissed)} connected={connected}
        connectionEpoch={connectionEpoch} sessions={sessions}
        onOpenTask={taskId => navigate({ teamKey, tab: 'tasks', id: taskId })}
        onSelectedPlan={planId => navigate(planId ? { teamKey, tab: 'plans', id: planId } : { teamKey, tab: 'plans' })}
        onOpenImpactReview={revision => navigate({ teamKey, tab: 'strategy', sub: 'impact', id: String(revision) })}
        onCaptureStrategy={() => navigate({ teamKey, tab: 'strategy', sub: 'overview' })}
      />}
      {auditOpen && audit && <AreaLayout area="audit"><TeamAuditView
        teamPath={teamKey} view={audit} sendMessage={sendMessage} connected={connected}
        connectionEpoch={connectionEpoch}
        onSelectedCall={callId => navigate(callId ? { teamKey, tab: 'audit', id: callId } : { teamKey, tab: 'audit' })}
      /></AreaLayout>}
      {metricsOpen && <AreaLayout area="insights"><MetricsView
        teamPath={teamKey} view={metrics} locationWindow={currentLocation.window} reportId={currentLocation.id} sendMessage={sendMessage}
        connected={connected} connectionEpoch={connectionEpoch} nameOf={sessionName}
        onWindow={(window, options) => navigate({ teamKey, tab: 'insights', window }, options)}
        onOpenReport={reportId => navigate({ teamKey, tab: 'insights', window: currentLocation.window, ...(reportId ? { id: reportId } : {}) })}
        onOpenTask={taskId => navigate({ teamKey, tab: 'tasks', id: taskId })}
        onOpenThread={threadId => navigate({ teamKey, tab: 'conversations', sub: 'threads', id: threadId })}
      /></AreaLayout>}
    </div>
    {narrow && <BottomBar area={area} onOpen={openArea} snapshot={snapshot} plans={plansList} />}
    </div>
  </main>
}
