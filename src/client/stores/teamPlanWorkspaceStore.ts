// Per-team Plan workspace views (plan-workspace §5, design D1/D8): the open
// plan's workspace snapshot, its composed checklists and documents, the
// keyed reference command results, and the view state — expansions, the
// selected change and document, and the row filter. The Bind picker's wait
// lives in `teamCommandStore` under `bind:<teamPath>:<role>`, so it works
// with no plan selected (team-pending-feedback D1); only its results for
// reference commands reach this store. Server snapshots are
// authoritative and replace local state whole; a push for a plan that is no
// longer open is dropped, like the Plans view's late detail. View state is
// client-local (never sent to the server) and survives tab switches, so
// returning from a chat restores the same selection (spec: preserves access
// and reconnect state). One workspace per team at a time, matching the
// Plans view's single detail pane; selecting another plan resets the view,
// and the section's effect ends the old subscription.
import { create } from 'zustand'
import { newClientId } from '../utils/clientId'
import type { ServerMessage } from '@shared/types'
import type {
  WorkspaceArtifactsView, WorkspaceBindingView, WorkspaceChecklist, WorkspaceChecklistUnavailable,
  WorkspaceDocumentView, WorkspaceSnapshot, WorkspaceVersionSelector,
} from '@shared/planWorkspace'
import { routedTeamPath } from '../utils/teamKeyAliases'

/** The WBS row filters (design D2): all, work in flight, or work waiting on a cause. */
export type WorkspaceFilter = 'all' | 'active' | 'blocked'
/** The keyed workspace commands this store tracks (design D4/D6). */
export type WorkspaceCommand = 'ref-add' | 'ref-remove'

/** One command awaiting its `team-plan-workspace-result`: its kind and the target it names (a ref id for Remove). */
export interface WorkspacePending {
  command: WorkspaceCommand
  target: string | null
}

/**
 * The Add form's armed command (team-pending-feedback D6): minted when the
 * form opens, reused while the payload is unchanged, and gone when the form
 * closes or its Add succeeds. `payload` is the serialized payload it was last
 * sent with (null = not sent yet); `requestId` names that send.
 */
export interface ArmedRefAdd {
  commandId: string
  payload: string | null
  requestId: string | null
}

/** The document the reader displays: the subscription identity (design D4). */
export interface WorkspaceDocumentSelection {
  worktreeId: string
  relativePath: string
}

export const documentKey = (selection: WorkspaceDocumentSelection): string =>
  `${selection.worktreeId}\0${selection.relativePath}`

/**
 * The one authoritative bindings slot per team (Q1, Lead-authorized):
 * per-plan snapshots and team bindings pushes reconcile here per role by the
 * CAS version, so the two read paths can never diverge. Versions only grow;
 * an equal version refreshes availability in place (neither side is older).
 */
export const mergeBindings = (
  current: WorkspaceBindingView[] | undefined,
  incoming: WorkspaceBindingView[],
): WorkspaceBindingView[] => {
  if (!current || current.length === 0) return incoming
  const byRole = new Map(current.map(binding => [binding.role, binding]))
  for (const next of incoming) {
    const existing = byRole.get(next.role)
    if (!existing || next.version >= existing.version) byRole.set(next.role, next)
  }
  return [...byRole.values()]
}

export interface PlanWorkspaceView {
  planId: string
  /** The open's version selector; null = the default (approved, else newest in review, else newest draft). */
  version: WorkspaceVersionSelector | null
  /** The selected execution id; null = the latest execution (design D2). */
  executionId: string | null
  /** null until the first snapshot. */
  snapshot: WorkspaceSnapshot | null
  /** The server-assigned team id from the snapshot wire message (V2's addressee). */
  teamId: string | null
  /** Composed checklists by change name. */
  checklists: Record<string, { checklist: WorkspaceChecklist | null; unavailable: WorkspaceChecklistUnavailable | null }>
  /** Composed documents by subscription key. */
  documents: Record<string, WorkspaceDocumentView>
  /** Canonical artifact enumerations by change name (5.3, lazy descriptors). */
  artifacts: Record<string, WorkspaceArtifactsView>
  /** Keyed commands awaiting their `team-plan-workspace-result`, by request id. */
  pending: Record<string, WorkspacePending>
  /** The last command refusal and the command that earned it, until the next command or a success. */
  error: string | null
  errorCommand: WorkspaceCommand | null
  /** The Add form's armed command while the form is open (D6); null when it is closed. */
  refAdd: ArmedRefAdd | null
  // View state (design D8), client-local:
  /** Changes whose checklist rows are expanded. */
  expanded: string[]
  /** The selected change (the reader's scope and the map's highlight). */
  selectedChange: string | null
  /** The document the reader displays; null while none is open. */
  selectedDocument: WorkspaceDocumentSelection | null
  filter: WorkspaceFilter
}

const emptyView = (planId: string): PlanWorkspaceView => ({
  planId, version: null, executionId: null, snapshot: null, teamId: null,
  checklists: {}, documents: {}, artifacts: {},
  pending: {}, error: null, errorCommand: null, refAdd: null, expanded: [], selectedChange: null, selectedDocument: null, filter: 'all',
})

interface PlanWorkspaceState {
  views: Record<string, PlanWorkspaceView>
  /** The team bindings slot (Q1): reconciled from plan snapshots and bindings pushes. */
  teamBindings: Record<string, WorkspaceBindingView[]>
  open: (teamKey: string, planId: string) => void
  /** Drop the view (the tab closed); an unmount keeps it for the return trip. */
  close: (teamKey: string) => void
  rekey: (from: string, to: string) => void
  /** A displayed-version or execution pick (design D2); the section re-sends the open. */
  setVersion: (teamKey: string, version: WorkspaceVersionSelector | null) => void
  setExecution: (teamKey: string, executionId: string | null) => void
  toggleExpanded: (teamKey: string, change: string) => void
  selectChange: (teamKey: string, change: string | null) => void
  openDocument: (teamKey: string, selection: WorkspaceDocumentSelection | null) => void
  setFilter: (teamKey: string, filter: WorkspaceFilter) => void
  /** `target` names what the command settles: a ref id for Remove, null for Add. */
  begin: (teamKey: string, requestId: string, command: WorkspaceCommand, target?: string | null) => void
  /** The Add form opened: mint its command id (D6). */
  armRefAdd: (teamKey: string) => void
  /** The Add form closed: its armed command, and a refusal of its own, go with it. */
  disarmRefAdd: (teamKey: string) => void
  /** The command id an Add from the open form sends with `payload`: the armed one unless the payload changed since its last send. */
  refAddCommand: (teamKey: string, payload: string, requestId: string) => string
  /** The connection came back: results of pending commands are lost, so stop waiting. */
  reconnected: (teamKey: string) => void
  applySnapshot: (message: Extract<ServerMessage, { type: 'team-plan-workspace-snapshot' }>) => void
  applyChecklist: (message: Extract<ServerMessage, { type: 'team-plan-workspace-checklist' }>) => void
  applyDocument: (message: Extract<ServerMessage, { type: 'team-plan-workspace-document' }>) => void
  applyArtifacts: (message: Extract<ServerMessage, { type: 'team-plan-workspace-artifacts' }>) => void
  applyBindings: (message: Extract<ServerMessage, { type: 'team-plan-workspace-bindings' }>) => void
  applyResult: (message: Extract<ServerMessage, { type: 'team-plan-workspace-result' }>) => void
}

const update = (state: PlanWorkspaceState, teamKey: string, patch: Partial<PlanWorkspaceView>) => {
  const view = state.views[teamKey]
  if (!view) return state
  return { views: { ...state.views, [teamKey]: { ...view, ...patch } } }
}

export const useTeamPlanWorkspaceStore = create<PlanWorkspaceState>(set => ({
  views: {},
  teamBindings: {},
  open: (teamKey, planId) => set(state => {
    const view = state.views[teamKey]
    if (view?.planId === planId) return state
    return { views: { ...state.views, [teamKey]: emptyView(planId) } }
  }),
  close: teamKey => set(state => {
    if (!state.views[teamKey]) return state
    const views = { ...state.views }
    delete views[teamKey]
    return { views }
  }),
  rekey: (from, to) => set(state => {
    if (from === to) return state
    const view = state.views[from]
    const bindings = state.teamBindings[from]
    if (!view && !bindings) return state
    const views = { ...state.views }
    const teamBindings = { ...state.teamBindings }
    if (view) {
      delete views[from]
      if (!views[to]) views[to] = view
    }
    if (bindings) {
      delete teamBindings[from]
      if (!teamBindings[to]) teamBindings[to] = bindings
    }
    return { views, teamBindings }
  }),
  setVersion: (teamKey, version) => set(state => update(state, teamKey, { version })),
  setExecution: (teamKey, executionId) => set(state => update(state, teamKey, { executionId })),
  toggleExpanded: (teamKey, change) => set(state => {
    const view = state.views[teamKey]
    if (!view) return state
    const expanded = view.expanded.includes(change)
      ? view.expanded.filter(name => name !== change)
      : [...view.expanded, change]
    return update(state, teamKey, { expanded })
  }),
  selectChange: (teamKey, change) => set(state => update(state, teamKey, { selectedChange: change })),
  openDocument: (teamKey, selection) => set(state => update(state, teamKey, { selectedDocument: selection })),
  setFilter: (teamKey, filter) => set(state => update(state, teamKey, { filter })),
  begin: (teamKey, requestId, command, target = null) => set(state => update(state, teamKey, {
    pending: { ...state.views[teamKey]?.pending, [requestId]: { command, target } }, error: null, errorCommand: null,
  })),
  armRefAdd: teamKey => set(state => update(state, teamKey, { refAdd: { commandId: newClientId(), payload: null, requestId: null } })),
  disarmRefAdd: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view || view.refAdd === null) return state
    // The form's own refusal shows inside it, so it leaves with the form.
    return view.errorCommand === 'ref-add'
      ? update(state, teamKey, { refAdd: null, error: null, errorCommand: null })
      : update(state, teamKey, { refAdd: null })
  }),
  refAddCommand: (teamKey, payload, requestId) => {
    let commandId: string = newClientId()
    set(state => {
      const view = state.views[teamKey]
      if (!view) return state
      const armed = view.refAdd
      // An edit mints a new id: the server refuses a reused id whose payload differs (D6).
      if (armed && (armed.payload === null || armed.payload === payload)) commandId = armed.commandId
      return update(state, teamKey, { refAdd: { commandId, payload, requestId } })
    })
    return commandId
  },
  reconnected: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view || Object.keys(view.pending).length === 0) return state
    return update(state, teamKey, { pending: {} })
  }),
  applySnapshot: message => set(state => {
    const key = routedTeamPath(message.teamPath, state.views)
    const view = state.views[key]
    // The snapshot's bindings reconcile into the team slot like a push (Q1).
    const merged = mergeBindings(state.teamBindings[key], message.workspace.bindings)
    const teamBindings = state.teamBindings[key] === merged
      ? state.teamBindings : { ...state.teamBindings, [key]: merged }
    if (!view || view.planId !== message.planId) return { teamBindings }
    return { teamBindings, ...update(state, key, { snapshot: message.workspace, teamId: message.teamId }) }
  }),
  applyChecklist: message => set(state => {
    const key = routedTeamPath(message.teamPath, state.views)
    const view = state.views[key]
    if (!view || view.planId !== message.planId) return state
    return update(state, key, {
      checklists: { ...view.checklists, [message.changeName]: { checklist: message.checklist, unavailable: message.unavailable } },
    })
  }),
  applyDocument: message => set(state => {
    const key = routedTeamPath(message.teamPath, state.views)
    const view = state.views[key]
    if (!view || view.planId !== message.planId) return state
    const keyId = documentKey({ worktreeId: message.worktreeId, relativePath: message.relativePath })
    return update(state, key, { documents: { ...view.documents, [keyId]: message.view } })
  }),
  applyArtifacts: message => set(state => {
    const key = routedTeamPath(message.teamPath, state.views)
    const view = state.views[key]
    if (!view || view.planId !== message.planId) return state
    return update(state, key, {
      artifacts: { ...view.artifacts, [message.changeName]: message.view },
    })
  }),
  applyBindings: message => set(state => {
    const key = routedTeamPath(message.teamPath, state.views)
    const merged = mergeBindings(state.teamBindings[key], message.bindings)
    if (state.teamBindings[key] === merged) return state
    return { teamBindings: { ...state.teamBindings, [key]: merged } }
  }),
  applyResult: message => set(state => {
    const key = routedTeamPath(message.teamPath, state.views)
    const view = state.views[key]
    if (!view) return state
    const sent = view.pending[message.requestId]
    if (!sent) return state
    const pending = { ...view.pending }
    delete pending[message.requestId]
    if (message.error) {
      return update(state, key, { pending, error: message.error, errorCommand: sent.command })
    }
    // A committed reference change arrives again in the re-pushed snapshot,
    // so the result only settles the request. A successful Add closes its
    // form: the armed command goes with it (D6), unless the form was closed
    // and reopened meanwhile — that form arms a command of its own.
    const stillArmed = view.refAdd?.requestId === message.requestId
    return update(state, key, { pending, error: null, errorCommand: null, ...(sent.command === 'ref-add' && stillArmed ? { refAdd: null } : {}) })
  }),
}))

/** True while a request of `command` is pending — for Remove, one that names this ref id (D8 rows P9 and P10). */
export const workspacePending = (view: Pick<PlanWorkspaceView, 'pending'>, command: WorkspaceCommand, target: string | null = null): boolean =>
  Object.values(view.pending).some(entry => entry.command === command && (command !== 'ref-remove' || entry.target === target))
