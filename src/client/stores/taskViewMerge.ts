// Task-view collision rules and Results confirmation ownership
// (task-detail-pending-feedback D1–D5, D9–D10).
import type { HumanTaskDetail } from '@shared/teamTasks'
import type { AcceptResultForm, ResultForms, ResultHandoffForm, TaskAction, TaskView } from './teamTaskStore'

export const isDetailAssign = (action: TaskAction | undefined): boolean =>
  action === 'assign' || action === 'assign:retry' || action === 'assign:reassign'

const owedKeys = (view: TaskView): Set<string> => new Set(
  Object.entries(view.commandRequests).flatMap(([id, entry]) => view.pending[id] === undefined ? [] : [entry.requestKey]),
)

type TaskWaits = Pick<TaskView, 'pending' | 'detached'>

function matchingRequests(view: TaskWaits, action: TaskAction): string[] {
  return Object.keys(view.pending).filter(id => view.pending[id] === action && !view.detached?.[id])
}

/** Only the control matching a non-detached wait reads the pending label. */
export function taskActionPending(view: TaskWaits | undefined, action: TaskAction): boolean {
  return view !== undefined && matchingRequests(view, action).length > 0
}

const acceptAction = ({ resultId }: AcceptResultForm) => `accept:${resultId}` as const
export const resultHandoffAction = ({ kind, resultId }: ResultHandoffForm) => `handoff:${kind}:${resultId}` as const

export function withResultForms(view: TaskView, taskId: string, patch: Partial<ResultForms>): Pick<TaskView, 'resultForms'> {
  const current = view.resultForms?.[taskId] ?? { accepting: null, handoff: null }
  const forms = { ...current, ...patch }
  const resultForms = { ...view.resultForms }
  if (forms.accepting || forms.handoff) resultForms[taskId] = forms
  else delete resultForms[taskId]
  return { resultForms }
}

/** An authoritative detail closes its matching confirmation after settlement. */
export function landedResultForms(view: TaskView, detail: HumanTaskDetail | null, pending = view.pending): Partial<TaskView> {
  if (!detail) return {}
  const { id, assignment } = detail.task
  const forms = view.resultForms?.[id]
  if (!forms) return {}
  const { accepting, handoff } = forms
  const waits = { pending, detached: view.detached }
  const accepted = accepting && !taskActionPending(waits, acceptAction(accepting)) &&
    detail.results?.some(result => result.id === accepting.resultId && result.acceptedAt !== null)
  const handedOff = handoff && assignment && !taskActionPending(waits, resultHandoffAction(handoff)) &&
    assignment.id !== handoff.openedOver && assignment.handoffKind === handoff.kind && assignment.resultId === handoff.resultId
  return accepted || handedOff
    ? withResultForms(view, id, { accepting: accepted ? null : accepting, handoff: handedOff ? null : handoff })
    : {}
}

function mergeResultForms(winner: TaskView, other: TaskView, detached: NonNullable<TaskView['detached']>): TaskView['resultForms'] {
  if (!other.resultForms) return winner.resultForms
  const merged = { ...winner.resultForms }
  // Identical pending values on opposite sides still bind their own entries.
  // Read binding before combining their requests and marking new detaches.
  const choose = <T,>(current: T | null | undefined, candidate: T | null, actionOf: (entry: T) => TaskAction): T | null => {
    const losingIds = candidate ? matchingRequests(other, actionOf(candidate)) : []
    if (!candidate || losingIds.length === 0) return current ?? null
    if (!current || !taskActionPending(winner, actionOf(current))) return candidate
    for (const id of losingIds) detached[id] = true
    return current
  }
  for (const [taskId, forms] of Object.entries(other.resultForms)) {
    const current = merged[taskId]
    const accepting = choose(current?.accepting, forms.accepting, acceptAction)
    const handoff = choose(current?.handoff, forms.handoff, resultHandoffAction)
    if (accepting || handoff) merged[taskId] = { accepting, handoff }
  }
  return merged
}

export function mergeTaskViews(moved: TaskView, kept: TaskView, movedShown: boolean): TaskView {
  const winner = movedShown ? moved : kept
  const other = movedShown ? kept : moved
  const form = winner.flow === null && Object.values(winner.draft).every(value => value === '') ? other : winner
  const droppedForm = form === winner ? other : winner
  const detached = { ...moved.detached, ...kept.detached }
  for (const id of Object.keys(droppedForm.flow?.legs ?? {})) {
    if (droppedForm.pending[id] !== undefined) detached[id] = true
  }
  for (const [id, action] of Object.entries(other.pending)) {
    if (isDetailAssign(action)) detached[id] = true
  }
  for (const id of Object.keys(other.previewPending)) detached[id] = true

  const movedOwed = owedKeys(moved)
  const keptOwed = owedKeys(kept)
  const commands = { ...kept.commands }
  for (const [slot, command] of Object.entries(moved.commands)) {
    const lead = kept.commands[slot]
    if (!lead || (movedOwed.has(command.requestKey) && !keptOwed.has(lead.requestKey))) commands[slot] = command
  }

  const resultForms = mergeResultForms(winner, other, detached)
  return {
    ...kept, selectedTaskId: winner.selectedTaskId, detail: winner.detail, directory: winner.directory,
    preview: winner.preview, error: winner.error, assignResult: winner.assignResult,
    draft: form.draft, flow: form.flow,
    pending: { ...moved.pending, ...kept.pending }, previewPending: { ...moved.previewPending, ...kept.previewPending },
    detached, commands, commandRequests: { ...moved.commandRequests, ...kept.commandRequests },
    resultForms,
  }
}
