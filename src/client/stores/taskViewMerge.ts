// Task-view collision rules (task-detail-pending-feedback D1–D5).
import type { ResultForms, TaskAction, TaskView } from './teamTaskStore'

export const isDetailAssign = (action: TaskAction | undefined): boolean =>
  action === 'assign' || action === 'assign:retry' || action === 'assign:reassign'

const owedKeys = (view: TaskView): Set<string> => new Set(
  Object.entries(view.commandRequests).flatMap(([id, entry]) => view.pending[id] === undefined ? [] : [entry.requestKey]),
)

export function withResultForms(view: TaskView, taskId: string, patch: Partial<ResultForms>): Pick<TaskView, 'resultForms'> {
  const current = view.resultForms?.[taskId] ?? { accepting: null, handoff: null }
  const forms = { ...current, ...patch }
  const resultForms = { ...view.resultForms }
  if (forms.accepting || forms.handoff) resultForms[taskId] = forms
  else delete resultForms[taskId]
  return { resultForms }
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

  return {
    ...kept, selectedTaskId: winner.selectedTaskId, detail: winner.detail, directory: winner.directory,
    preview: winner.preview, error: winner.error, assignResult: winner.assignResult,
    draft: form.draft, flow: form.flow,
    pending: { ...moved.pending, ...kept.pending }, previewPending: { ...moved.previewPending, ...kept.previewPending },
    detached, commands, commandRequests: { ...moved.commandRequests, ...kept.commandRequests },
    resultForms: winner.resultForms,
  }
}
