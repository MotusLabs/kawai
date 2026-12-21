// Per-team task views (team-tasks 7.1/7.2, task-assignment 5.3): the
// team's task list, the selected task's detail, and in-flight human actions.
// Server snapshots are authoritative and replace local rows whole; closed
// views ignore late pushes, and a detail push for a task that is no longer
// selected is dropped. The create/assign form draft and its request key live
// here — never in component state — so a refusal, a reconnect, or a remount
// keeps every entered field, and a retry reuses the same key: the server
// replays the prior outcome instead of duplicating a task or an instruction.
// Publication and notify command keys (task-revision-publication D2/D4) live
// here too, per armed slot: reused while the payload is unchanged — a resend
// after a reconnect replays — and cleared when the server answers success, so
// a later Retry notification is a new command.
// A control reads its own pending entry by its action: the value is the action
// it sent (team-pending-feedback D8), so the one control that sent the request
// shows the pending label while the view's other controls only disable.
import { create } from 'zustand'
import type { ServerMessage } from '@shared/types'
import type { SessionDirectoryEntry } from '@shared/team'
import type { HumanTaskDetail, TaskDispatchPreview, TaskHandoffKind, TaskStatus, TaskTargetOptions, TeamTaskSummary } from '@shared/teamTasks'
import type { TeamCapacityAnswer } from '@shared/teamCapacity'
import type { RoleRequest } from '../components/team/TaskHandoffForm'
import { newClientId } from '../utils/clientId'
import { isDetailAssign, mergeTaskViews, withResultForms } from './taskViewMerge'

/**
 * A status change names its status (`status:<status>`), so only the pressed status button reads the pending label (team-pending-feedback D8).
 * The assign action names its sender the same way: `assign` is the detail's **Assign / send task**;
 * `assign:retry` and `assign:reassign` are its Retry assignment and Reassign confirm, and `assign:flow` is the
 * create-and-assign form's dispatch leg, which no control reads.
 */
export type TaskAction = 'create' | 'create-assign' | 'assign' | `assign:${'retry' | 'reassign' | 'flow'}` | 'note' | 'status' | `status:${TaskStatus}`
  | `accept:${string}` | `recheck:${string}` | `handoff:${TaskHandoffKind}:${string}`
  | `decide-dispute:${string}:${string}:${'uphold' | 'reject'}` | `release:${string}`
  | `notify:${string}:${number}:${'notify' | 'retry'}`
  | `handoff-${'publish' | 'load' | 'replace' | 'decline'}:${string}`
  | `draft:${'save' | 'rebase' | 'discard'}:${string}` | `publish:${string}:${'plain' | 'notify'}`

type FlowLeg = 'create' | 'assign'

const flowLegFor = (action: TaskAction): FlowLeg | undefined => {
  if (action === 'create' || action === 'create-assign') return 'create'
  if (action === 'assign:flow') return 'assign'
}

/** An armed publish or notify command: its key and the payload it names. */
export interface ArmedCommand {
  requestKey: string
  payload: string
}

interface CommandRequest extends ArmedCommand {
  slot: string
  seq: number
}

// Sends are ordered across team keys so their records can be compared after a move.
let commandSequence = 0

/** The create/assign form, kept across failures and reconnects (5.3). */
export interface TaskFormDraft {
  title: string
  direction: string
  acceptance: string
  /** Optional implementation contract text (implementation-contract D3); '' = none. */
  contract: string
  parentId: string
  worktree: string
  openspecChange: string
  /** A plan change to link (durable-plans D9): both or neither; '' = no link. */
  planId: string
  planChange: string
  /** The assignment target's kind; '' = none chosen (plain Create task). */
  targetKind: '' | 'group' | 'session'
  targetId: string
  /** A group target's worker choice (dispatch-worker-choice 4.3); '' = any worker. */
  worker: string
  instruction: string
}

export const emptyDraft = (): TaskFormDraft => ({
  title: '', direction: '', acceptance: '', contract: '', parentId: '', worktree: '', openspecChange: '', planId: '', planChange: '',
  targetKind: '', targetId: '', worker: '', instruction: '',
})

/**
 * One armed create intent and its stable request key (task-assignment D4).
 * `taskId` is set once the create leg committed — from then on only the
 * dispatch-side retry is offered, never a repeated create. A refused assign
 * keeps the flow (`assignFailed`) so **Retry assignment** reuses both the
 * task and the key.
 */
export interface TaskCreateFlow {
  requestKey: string
  mode: 'create' | 'create-and-assign'
  /** The committed task; null until the create leg succeeds. */
  taskId: string | null
  /** The last assign leg was refused: the form offers Retry assignment. */
  assignFailed: boolean
  /** The dispatch payload the key was armed for, once its leg was sent. */
  sentPayload?: { targetKind: 'group' | 'session'; targetId: string; worker?: string; instruction: string }
  /** The create payload the key was armed for, once its leg was sent. */
  sentCreatePayload?: TaskCreatePayload
  /** Sends under this flow's key whose result is still unknown. */
  legs?: Record<string, FlowLeg>
}

/** The normalized create fields a request key names (S1: re-key on change). */
export interface TaskCreatePayload {
  title: string
  direction: string
  acceptance: string | null
  contract: string | null
  parentId: string | null
  worktree: string | null
  openspecChange: string | null
  planId: string | null
  planChange: string | null
}

export interface AcceptResultForm {
  resultId: string
  reason: string
}

export interface ResultHandoffForm {
  kind: TaskHandoffKind
  request: RoleRequest
  /** The assignment already present when this form was opened. */
  openedOver: string | null
}

export interface ResultForms {
  accepting: AcceptResultForm | null
  handoff: ResultHandoffForm | null
}

export interface TaskView {
  open: boolean
  loading: boolean
  tasks: TeamTaskSummary[]
  /** The task whose detail is shown; null = the list. */
  selectedTaskId: string | null
  /** The human's view of the task: detail plus its draft. */
  detail: HumanTaskDetail | null
  /** Last known identity of killed participants named by its messages. */
  directory: SessionDirectoryEntry[]
  /** Actions awaiting their `team-task-result`, by request id. */
  pending: Record<string, TaskAction>
  /** Background waits still owed by a presentation the merge did not keep. */
  detached?: Record<string, true>
  /** The last refused action's message, until the next action or selection. */
  error: string | null
  /**
   * The result last applied for an assign request, by its request id; a control
   * kept mounted until its result reads its own. Optional: a hand-built view
   * (another slice's test) needs no field of this one.
   */
  assignResult?: { requestId: string; error: string | null } | null
  /** The create/assign form draft; survives refusals and reconnects. */
  draft: TaskFormDraft
  /** Open Results confirmations shared by Tasks and Today, by task id. */
  resultForms?: Record<string, ResultForms>
  /** The armed create intent with its request key; null when idle/complete. */
  flow: TaskCreateFlow | null
  /** The last dispatch preview, shown until the target changes. */
  preview: TaskDispatchPreview | null
  previewPending: Record<string, true>
  /** The pickers' team-scoped worktrees and changes (team-task-targets). */
  targets: TaskTargetOptions | null
  targetsLoading: boolean
  /** The worker pickers' data: the team's capacity (team-task-capacity, dispatch-worker-choice 4.3). */
  capacity: TeamCapacityAnswer | null
  /** Armed publish/notify commands by slot (`publish:<task>`, `notify:<task>:<revision>`); kept across reconnects. */
  commands: Record<string, ArmedCommand>
  /** Command sends whose outcome is still unknown, by request id. */
  commandRequests: Record<string, CommandRequest>
}

/** Whether a request sent with this action awaits its result: the control that sent it reads the pending label (team-pending-feedback D8). */
export function taskActionPending(view: Pick<TaskView, 'pending' | 'detached'> | undefined, action: TaskAction): boolean {
  if (!view) return false
  for (const [id, value] of Object.entries(view.pending)) if (value === action && !view.detached?.[id]) return true
  return false
}

export const closedTaskView = (): TaskView => ({
  open: false, loading: false, tasks: [], selectedTaskId: null, detail: null, directory: [], pending: {}, error: null,
  assignResult: null, draft: emptyDraft(), flow: null, preview: null, previewPending: {}, targets: null, targetsLoading: false, capacity: null,
  commands: {}, commandRequests: {},
})

interface TaskState {
  views: Record<string, TaskView>
  open: (teamKey: string, taskId?: string) => void
  close: (teamKey: string) => void
  /**
   * Move a view to the chat's new team key (team-workspace-pages D2): a key
   * changes when workspace discovery first places the chat in a repository.
   * On collision, both views' waits survive. The shown Tasks view supplies
   * the presentation when it moves.
   */
  rekey: (from: string, to: string, movedShown?: boolean) => void
  select: (teamKey: string, taskId: string | null) => void
  begin: (teamKey: string, requestId: string, action: TaskAction) => void
  /**
   * The latest unknown key for this slot and payload, then its matching armed
   * key, then a fresh one. Records the request it goes out with.
   */
  command: (teamKey: string, slot: string, payload: string, requestId: string) => string
  setDraft: (teamKey: string, patch: Partial<TaskFormDraft>) => void
  setAccepting: (teamKey: string, taskId: string, accepting: AcceptResultForm | null) => void
  setResultHandoff: (teamKey: string, taskId: string, handoff: ResultHandoffForm | null) => void
  /** Arm a create intent with a freshly minted request key. */
  armFlow: (teamKey: string, mode: TaskCreateFlow['mode']) => void
  /** Clear the last assign refusal so the retry effect re-sends it. */
  retryAssign: (teamKey: string) => void
  /** Record the dispatch payload the armed key is being used for. */
  flowSendAssign: (teamKey: string, payload: NonNullable<TaskCreateFlow['sentPayload']>) => void
  /** Record the create payload the armed key is being used for. */
  flowSendCreate: (teamKey: string, payload: TaskCreatePayload) => void
  /**
   * The connection came back: results for anything still pending were lost
   * with it, so their waiters are dropped. The armed flow keeps its request
   * key — the dispatch effect re-sends the assign leg under it (the server
   * replays the committed outcome), and the human's resubmit of a create
   * reuses the armed key the same way.
   */
  reconnected: (teamKey: string) => void
  /** Release waits anywhere the socket could have stranded them; keep their replay records. */
  dropPending: () => void
  beginPreview: (teamKey: string, requestId: string) => void
  applyPreviewResult: (message: Extract<ServerMessage, { type: 'team-task-preview-result' }>) => void
  beginTargets: (teamKey: string) => void
  applyTargetsResult: (message: Extract<ServerMessage, { type: 'team-task-targets-result' }>) => void
  applyCapacityResult: (message: Extract<ServerMessage, { type: 'team-task-capacity-result' }>) => void
  applySnapshot: (message: Extract<ServerMessage, { type: 'team-tasks-snapshot' }>) => void
  applyDetail: (message: Extract<ServerMessage, { type: 'team-task-detail' }>) => void
  applyResult: (message: Extract<ServerMessage, { type: 'team-task-result' }>) => void
}

const update = (state: TaskState, teamKey: string, patch: Partial<TaskView>) => {
  const view = state.views[teamKey]
  if (!view?.open) return state
  return { views: { ...state.views, [teamKey]: { ...view, ...patch } } }
}

/** Only a success retires the key, including every released alias of it. */
function settleCommand(view: TaskView, request: CommandRequest, requestId: string, succeeded: boolean): Partial<TaskView> {
  const commandRequests = { ...view.commandRequests }
  delete commandRequests[requestId]
  if (!succeeded) return { commandRequests }
  for (const [id, entry] of Object.entries(commandRequests)) {
    if (entry.requestKey === request.requestKey) delete commandRequests[id]
  }
  const commands = { ...view.commands }
  if (commands[request.slot]?.requestKey === request.requestKey) delete commands[request.slot]
  return { commands, commandRequests }
}

/** An authoritative detail closes a landed confirmation once its wait has settled. */
function landedResultForms(view: TaskView, detail: HumanTaskDetail | null, pending = view.pending): Partial<TaskView> {
  if (!detail) return {}
  const { id, assignment } = detail.task
  const forms = view.resultForms?.[id]
  if (!forms) return {}
  const { accepting, handoff } = forms
  const accepted = accepting && !taskActionPending({ pending, detached: view.detached }, `accept:${accepting.resultId}`) &&
    detail.results?.some(result => result.id === accepting.resultId && result.acceptedAt !== null)
  const handedOff = handoff && assignment && assignment.id !== handoff.openedOver && assignment.handoffKind === handoff.kind
  return accepted || handedOff
    ? withResultForms(view, id, { accepting: accepted ? null : accepting, handoff: handedOff ? null : handoff })
    : {}
}

export const useTeamTaskStore = create<TaskState>(set => ({
  views: {},
  open: (teamKey, taskId) => set(state => {
    const view = state.views[teamKey] ?? closedTaskView()
    const selectedTaskId = taskId ?? view.selectedTaskId
    return { views: { ...state.views, [teamKey]: {
      ...view, open: true, loading: !view.open, selectedTaskId,
      detail: view.detail?.task.id === selectedTaskId ? view.detail : null,
    } } }
  }),
  rekey: (from, to, movedShown = false) => set(state => {
    const view = state.views[from]
    if (!view || from === to) return state
    const views = { ...state.views }
    delete views[from]
    const kept = views[to]
    views[to] = kept ? mergeTaskViews(view, kept, movedShown) : view
    return { views }
  }),
  close: teamKey => set(state => {
    const views = { ...state.views }
    delete views[teamKey]
    return { views }
  }),
  select: (teamKey, taskId) => set(state => update(state, teamKey, {
    selectedTaskId: taskId, error: null, preview: null,
    detail: state.views[teamKey]?.detail?.task.id === taskId ? state.views[teamKey]!.detail : null,
  })),
  begin: (teamKey, requestId, action) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    const leg = flowLegFor(action)
    const flow = leg && view.flow ? { ...view.flow, legs: { ...view.flow.legs, [requestId]: leg } } : view.flow
    return update(state, teamKey, { pending: { ...view.pending, [requestId]: action }, error: null, flow })
  }),
  command: (teamKey, slot, payload, requestId) => {
    let requestKey: string | undefined
    set(state => {
      const view = state.views[teamKey]
      if (!view?.open) return state
      const commandRequests = { ...view.commandRequests }
      let latest: CommandRequest | undefined
      for (const entry of Object.values(commandRequests)) {
        if (entry.slot === slot && entry.payload === payload && (!latest || latest.seq < entry.seq)) latest = entry
      }
      const lead = view.commands[slot]
      requestKey = latest?.requestKey ?? (lead?.payload === payload ? lead.requestKey : undefined)
      if (requestKey === undefined) {
        requestKey = newClientId()
        // An unmatched arm supersedes released requests in this slot, but
        // every request still awaiting its result keeps its own record.
        for (const [id, entry] of Object.entries(commandRequests)) {
          if (entry.slot === slot && view.pending[id] === undefined) delete commandRequests[id]
        }
      }
      commandRequests[requestId] = { slot, requestKey, payload, seq: ++commandSequence }
      return update(state, teamKey, {
        commands: { ...view.commands, [slot]: { requestKey, payload } },
        commandRequests,
      })
    })
    return requestKey ?? newClientId()
  },
  setDraft: (teamKey, patch) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    return { views: { ...state.views, [teamKey]: { ...view, draft: { ...view.draft, ...patch } } } }
  }),
  setAccepting: (teamKey, taskId, accepting) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    const current = view.resultForms?.[taskId]?.accepting
    if (current && taskActionPending(view, `accept:${current.resultId}`)) return state
    return update(state, teamKey, withResultForms(view, taskId, { accepting }))
  }),
  setResultHandoff: (teamKey, taskId, handoff) => set(state => {
    const view = state.views[teamKey]
    return view?.open ? update(state, teamKey, withResultForms(view, taskId, { handoff })) : state
  }),
  armFlow: (teamKey, mode) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    return { views: { ...state.views, [teamKey]: { ...view,
      flow: { requestKey: newClientId(), mode, taskId: null, assignFailed: false },
      error: null,
    } } }
  }),
  retryAssign: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view?.open || !view.flow?.assignFailed) return state
    // Reuse the key for a true retry (the server replays the committed
    // outcome). An edited target, worker, or instruction is a new intent on the same
    // task — the prior dispatch wrote nothing, so a fresh key is safe and
    // the old one would be refused for a different payload.
    const draft = view.draft
    const payload = { targetKind: draft.targetKind as 'group' | 'session', targetId: draft.targetId,
      worker: draft.targetKind === 'group' ? draft.worker : '', instruction: draft.instruction }
    const changed = view.flow.sentPayload &&
      (view.flow.sentPayload.targetKind !== payload.targetKind || view.flow.sentPayload.targetId !== payload.targetId ||
        (view.flow.sentPayload.worker ?? '') !== payload.worker || view.flow.sentPayload.instruction !== payload.instruction)
    const flow = { ...view.flow, assignFailed: false, sentPayload: payload,
      ...(changed ? { requestKey: newClientId(), legs: {} } : {}) }
    return { views: { ...state.views, [teamKey]: { ...view, flow, error: null } } }
  }),
  beginPreview: (teamKey, requestId) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open) return state
    return { views: { ...state.views, [teamKey]: { ...view, previewPending: { ...view.previewPending, [requestId]: true } } } }
  }),
  applyPreviewResult: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open || !view.previewPending[message.requestId]) return state
    const previewPending = { ...view.previewPending }
    delete previewPending[message.requestId]
    if (view.detached?.[message.requestId]) {
      const detached = { ...view.detached }
      delete detached[message.requestId]
      return update(state, message.teamPath, { previewPending, detached })
    }
    return { views: { ...state.views, [message.teamPath]: { ...view, previewPending,
      preview: message.error || message.preview === undefined ? null : message.preview,
      error: message.error ?? view.error,
    } } }
  }),
  flowSendAssign: (teamKey, payload) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open || !view.flow) return state
    // Set on the first send only: re-sends under the same key carry the same
    // payload by construction, and retryAssign re-keys and re-records on a
    // changed intent — overwriting here would blur which payload the key names.
    if (view.flow.sentPayload !== undefined) return state
    return { views: { ...state.views, [teamKey]: { ...view, flow: { ...view.flow, sentPayload: payload } } } }
  }),
  flowSendCreate: (teamKey, payload) => set(state => {
    const view = state.views[teamKey]
    if (!view?.open || !view.flow) return state
    if (view.flow.sentCreatePayload !== undefined) return state
    return { views: { ...state.views, [teamKey]: { ...view, flow: { ...view.flow, sentCreatePayload: payload } } } }
  }),
  reconnected: teamKey => set(state => {
    const view = state.views[teamKey]
    if (!view?.open || Object.keys(view.pending).length === 0) return state
    return update(state, teamKey, { pending: {}, ...landedResultForms(view, view.detail, {}) })
  }),
  dropPending: () => set(state => {
    const waiting = Object.entries(state.views).filter(([, view]) =>
      Object.keys(view.pending).length || Object.keys(view.previewPending).length || Object.keys(view.detached ?? {}).length)
    if (waiting.length === 0) return state
    const views = { ...state.views }
    for (const [teamKey, view] of waiting) {
      views[teamKey] = { ...view, pending: {}, previewPending: {}, detached: {}, ...landedResultForms(view, view.detail, {}) }
    }
    return { views }
  }),
  beginTargets: teamKey => set(state => update(state, teamKey, { targetsLoading: true })),
  applyTargetsResult: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open) return state
    return { views: { ...state.views, [message.teamPath]: { ...view,
      targetsLoading: false,
      targets: message.targets ?? view.targets,
      error: message.error ?? view.error,
    } } }
  }),
  // A refused read keeps the last answer: the picker still offers its workers.
  applyCapacityResult: message => set(state =>
    message.capacity ? update(state, message.teamPath, { capacity: message.capacity }) : state),
  applySnapshot: message => set(state => update(state, message.teamPath, { loading: false, tasks: message.tasks })),
  applyDetail: ({ teamPath, detail, directory }) => set(state => {
    const view = state.views[teamPath]
    if (view?.selectedTaskId !== detail.task.id) return state
    return update(state, teamPath, { detail, directory, ...landedResultForms(view, detail) })
  }),
  applyResult: message => set(state => {
    const view = state.views[message.teamPath]
    if (!view?.open) return state
    const { requestId, error, teamPath } = message
    const action = view.pending[requestId]
    const command = view.commandRequests[requestId]
    const flow = view.flow
    const leg = flow?.legs?.[requestId]
    if (action === undefined && !command && !leg) return state
    const pending = { ...view.pending }
    delete pending[requestId]
    const settled = { pending, ...(command && settleCommand(view, command, requestId, error === undefined)) }
    if (view.detached?.[requestId]) {
      const detached = { ...view.detached }
      delete detached[requestId]
      return update(state, teamPath, { ...settled, detached, error: error ?? view.error })
    }
    if (flow && leg) {
      if (error !== undefined) {
        const legs = { ...flow.legs }
        delete legs[requestId]
        return update(state, teamPath, { ...settled, error, flow: {
          ...flow, legs, assignFailed: leg === 'assign' || flow.assignFailed,
        } })
      }
      if (leg === 'create' && flow.mode === 'create-and-assign' && message.task) {
        // The assign leg still needs the flow. Retire all aliases of the
        // committed create, including sends released by a dropped socket.
        const legs = Object.fromEntries(Object.entries(flow.legs ?? {}).filter(([, kind]) => kind !== leg))
        return update(state, teamPath, { ...settled, error: null, flow: { ...flow, legs, taskId: message.task.id } })
      }
      const taskId = leg === 'create' ? message.task?.id : flow.taskId
      return update(state, teamPath, {
        ...settled, error: null, flow: null,
        ...(taskId ? { draft: emptyDraft(), preview: null, selectedTaskId: taskId, detail: null } : {}),
      })
    }
    if (isDetailAssign(action)) {
      return update(state, teamPath, {
        ...settled, error: error ?? null, assignResult: { requestId, error: error ?? null },
        ...(error === undefined ? { preview: null } : {}),
      })
    }
    return update(state, teamPath, { ...settled, error: error ?? null, ...landedResultForms(view, view.detail, pending) })
  }),
}))
