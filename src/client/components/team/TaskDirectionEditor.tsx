// The human's direction editor (task-revision-publication 5.2, D1/D2): a
// draft of direction, acceptance, and rationale that **Save draft** keeps
// without publishing anything, and **Publish revision N** / **Publish and
// notify** turn into the next revision from the draft's base. A draft based
// on an older revision says so and offers **Rebase onto revision M**; the
// server refuses a stale publication and keeps the draft. Publishing needs a
// rationale. Command keys are armed in the task store per payload, so a
// double click or a resend after a reconnect publishes once. The draft also
// holds the implementation contract (implementation-contract D3, D7): the
// textarea starts from the saved draft's raw text, else the base revision's
// rendered contract; live parser problems disable publishing, and clearing
// a contract the task already carries is refused before it is sent.
//
// Draft provenance (owner-publication-handoff D3, H41–H44): when the form
// takes up its text from the server it also captures the draft identity it
// observed (a draft loaded from a publication handoff carries one) and its
// publish intent (`fromDraft`: it was editing a saved draft). Both stay fixed
// while the human edits, are sent with every save and publish, and are never
// re-read from a later draft snapshot; a refusal because another window
// replaced the draft (H43) keeps the text and offers **Refresh**.
import { useEffect, useState } from 'react'
import type { TaskDraft, TeamTaskSummary } from '@shared/teamTasks'
import { contractHashInput, parseContract, renderContract, type ContractProblem, type ImplementationContract } from '@shared/implementationContract'
import type { TaskAction } from '../../stores/teamTaskStore'
import PendingButton from './PendingButton'

/** The form an action sent, kept until the server's push shows it landed. */
interface SentForm {
  kind: 'draft' | 'publish' | 'discard'
  direction: string
  acceptance: string
  rationale: string
  contract: string
}

/** A contract's canonical form, '' for none: equal keys are the same contract. */
const contractKey = (contract: ImplementationContract | null | undefined) => (contract ? contractHashInput(contract) : '')
/** The text's contract key, or null while it does not parse. */
function textKey(text: string): string | null {
  if (!text.trim()) return ''
  const parsed = parseContract(text)
  return parsed.contract ? contractKey(parsed.contract) : null
}
const startText = (task: TeamTaskSummary) => (task.contract ? renderContract(task.contract) : '')

function landed(form: SentForm, task: TeamTaskSummary, draft: TaskDraft | null | undefined): boolean {
  if (form.kind === 'discard') return !draft
  if (form.kind === 'publish') {
    return task.direction === form.direction && (task.acceptance ?? '') === form.acceptance && contractKey(task.contract) === textKey(form.contract)
  }
  return !!draft && draft.direction === form.direction && (draft.acceptance ?? '') === form.acceptance && (draft.rationale ?? '') === form.rationale
    && (draft.contractText ?? '') === form.contract
}

/** Send a task action; `command` arms (or reuses) the slot's request key for it. */
export type TaskActFn = (action: TaskAction, message: Record<string, unknown>, command?: { slot: string; payload: string }) => void
export type TaskWorkingFn = (action: TaskAction) => boolean

/** The server's H43 refusal (`REPLACED_DRAFT_REFUSAL`): the stored draft is not the one this form loaded. */
export const REPLACED_DRAFT_MARK = 'The draft was replaced since this form loaded it'

export default function TaskDirectionEditor({ task, draft, connected, disabled, working, act, error }: {
  task: TeamTaskSummary
  draft: TaskDraft | null | undefined
  connected: boolean
  /** Disconnected, or an action is awaiting its result. */
  disabled: boolean
  working: TaskWorkingFn
  act: TaskActFn
  /** The task view's last action error, if any. */
  error?: string | null
}) {
  const [direction, setDirection] = useState(() => draft?.direction ?? task.direction)
  const [acceptance, setAcceptance] = useState(() => (draft ? draft.acceptance ?? '' : task.acceptance ?? ''))
  const [rationale, setRationale] = useState(() => draft?.rationale ?? '')
  const [contract, setContract] = useState(() => draft?.contractText ?? startText(task))
  /** The published revision the form edits; it never moves under unsaved text. */
  const [base, setBase] = useState(() => draft?.baseRevision ?? task.revision)
  /** A saved draft moves once the server shows its new base, keeping any local text. */
  const [rebaseTo, setRebaseTo] = useState<number | null>(null)
  /** Unsent edits: a push (a new revision, a saved draft) must not overwrite them. */
  const [touched, setTouched] = useState(false)
  /**
   * What the last action sent. The form is clean again only once the server
   * shows it — the draft saved, the revision published, the draft gone — so
   * a refusal (stale, key reuse) keeps every word and nothing flickers back
   * while the push is on its way.
   */
  const [sentForm, setSentForm] = useState<SentForm | null>(null)
  /** What the form was editing when its text was taken up: fixed until it re-syncs (H43, H44). */
  const [origin, setOrigin] = useState(() => ({ fromDraft: !!draft, observedDraft: draft?.lineageId ?? null }))
  const saveAction = `draft:save:${task.id}` as const
  const rebaseAction = `draft:rebase:${task.id}` as const
  const discardAction = `draft:discard:${task.id}` as const
  const publishAction = `publish:${task.id}:plain` as const
  const notifyAction = `publish:${task.id}:notify` as const
  const rebasing = working(rebaseAction)
  const saving = working(saveAction)
  const discarding = working(discardAction)
  const publishing = working(publishAction)
  const publishingAndNotifying = working(notifyAction)
  const frozen = rebasing || saving || discarding || publishing || publishingAndNotifying
  // Another task: start over.
  useEffect(() => { setTouched(false); setSentForm(null); setRebaseTo(null) }, [task.id])
  useEffect(() => {
    if (rebaseTo === null || frozen) return
    if (draft?.baseRevision === rebaseTo && (!draft.lineageId || draft.lineageId === origin.observedDraft)) {
      // Moving the base may unlink a prepared revision (H42).
      setBase(rebaseTo)
      if (!draft.lineageId && origin.observedDraft) setOrigin(current => ({ ...current, observedDraft: null }))
      setRebaseTo(null)
    } else if (!draft || error) {
      setRebaseTo(null)
    }
  }, [draft, error, origin.observedDraft, rebaseTo, frozen])
  useEffect(() => {
    if (!frozen && sentForm && landed(sentForm, task, draft)) {
      setSentForm(null)
      setTouched(false)
    }
  }, [sentForm, task, draft, frozen])
  // The form follows the saved draft, else the current revision — unless the
  // human is mid-edit, when the text and its base stay (a newer revision then
  // shows as stale instead of silently replacing their words).
  useEffect(() => {
    if (touched || frozen) return
    setDirection(draft?.direction ?? task.direction)
    setAcceptance(draft ? draft.acceptance ?? '' : task.acceptance ?? '')
    setRationale(draft?.rationale ?? '')
    // A draft saved before contracts has no text: start from the revision's.
    setContract(draft?.contractText ?? startText(task))
    setBase(draft?.baseRevision ?? task.revision)
    setOrigin({ fromDraft: !!draft, observedDraft: draft?.lineageId ?? null })
  }, [touched, frozen, task.id, task.revision, task.direction, task.acceptance, task.contractHash, draft?.updatedAt, draft?.baseRevision, draft?.direction, draft?.acceptance, draft?.rationale, draft?.contractText, draft?.lineageId])
  const edit = (setter: (value: string) => void) => (value: string) => {
    if (frozen) return
    setTouched(true)
    setter(value)
  }
  const sent = (form: SentForm) => { setTouched(true); setSentForm(form) }

  const stale = base < task.revision
  const problems: ContractProblem[] = contract.trim() ? parseContract(contract).problems : []
  /** Clearing is refused once a revision carried a contract (C6); say so before sending. */
  const clearsContract = !contract.trim() && !!task.contract
  const contractEdited = textKey(contract) !== contractKey(task.contract)
  const edited = direction.trim() !== task.direction || acceptance.trim() !== (task.acceptance ?? '') || contractEdited
  const unsaved = !draft || direction.trim() !== draft.direction || acceptance.trim() !== (draft.acceptance ?? '') ||
    rationale.trim() !== (draft.rationale ?? '') || contract !== (draft.contractText ?? startText(task))
  // A task without a contract and a blank field sends none (C1); otherwise the text, which the server parses.
  const sendsContract = !!contract.trim() || !!task.contract || !!draft?.contractText
  const canPublish = !disabled && !stale && edited && !!direction.trim() && !!rationale.trim() && problems.length === 0 && !clearsContract
  const observed = origin.observedDraft ? { observedDraft: origin.observedDraft } : {}
  const replaced = !!error?.includes(REPLACED_DRAFT_MARK)
  const publish = (notify: boolean) => {
    const fields = { baseRevision: base, direction: direction.trim(), acceptance: acceptance.trim(), ...(sendsContract ? { contract } : {}), rationale: rationale.trim(), notify }
    sent({ kind: 'publish', direction: fields.direction, acceptance: fields.acceptance, rationale: fields.rationale, contract })
    act(notify ? notifyAction : publishAction, { type: 'team-task-publish', ...fields, fromDraft: origin.fromDraft, ...observed },
      { slot: `publish:${task.id}`, payload: JSON.stringify({ ...fields, ...origin }) })
  }

  return <div className="mt-2 flex flex-col gap-2" data-testid="task-direction-editor">
    {draft && <p className="text-chat-meta text-secondary" data-testid="task-draft-status">
      Draft saved · based on revision {draft.baseRevision} · not published{draft.handoffId ? ' · loaded from a prepared revision' : ''}</p>}
    {replaced && touched && <div role="alert" className="text-chat-meta" data-testid="task-draft-replaced">
      Another window replaced this draft since you started editing; nothing was saved or published. Your text is kept here.
      <button type="button" className="btn ml-2 text-chat-meta" data-testid="task-draft-refresh" disabled={frozen}
        onClick={() => { setSentForm(null); setTouched(false) }}>
        Refresh to the stored draft</button>
    </div>}
    {(stale || rebasing) && <div role="alert" className="text-chat-meta" data-testid="task-draft-stale">
      {draft ? 'Draft' : 'Your edit'} based on revision {base}; current is {task.revision}. Read revision {task.revision}, then rebase to publish.
      {draft || rebasing
        ? <PendingButton className="btn ml-2 text-chat-meta" disabled={disabled} testId="task-rebase-draft"
          state={rebasing ? 'pending' : 'idle'} label={`Rebase onto revision ${task.revision}`} pendingLabel="Working…" onClick={() => {
            setRebaseTo(task.revision)
            act(rebaseAction, { type: 'team-task-draft', action: 'rebase', ...observed })
          }} />
        : <button type="button" className="btn ml-2 text-chat-meta" disabled={disabled} data-testid="task-rebase-draft"
          onClick={() => setBase(task.revision)}>Rebase onto revision {task.revision}</button>}
    </div>}
    <textarea className="input min-h-16 text-chat-body" aria-label="Draft direction" value={direction} disabled={!connected || frozen}
      onChange={event => edit(setDirection)(event.target.value)} />
    <textarea className="input min-h-12 text-chat-body" aria-label="Draft acceptance criteria" value={acceptance} disabled={!connected || frozen}
      onChange={event => edit(setAcceptance)(event.target.value)} />
    <textarea className="input min-h-24 font-mono text-chat-meta" aria-label="Draft implementation contract" value={contract} disabled={!connected || frozen}
      placeholder={'## Implementation contract (optional)\n### Acceptance\n- A1: …\n### Invariants\n### Scope\n- src/**\n### Verification\n- V1: …\n### Excluded'}
      onChange={event => edit(setContract)(event.target.value)} />
    {problems.length > 0 && <ul role="alert" className="text-chat-meta" data-testid="task-contract-problems">
      {problems.map(problem => <li key={`${problem.line}:${problem.message}`}>Line {problem.line}: {problem.message}</li>)}
    </ul>}
    {clearsContract && <p role="alert" className="text-chat-meta" data-testid="task-contract-clear-refused">
      This task already has a contract; it can be replaced but not removed.</p>}
    <input className="input text-chat-body" aria-label="Rationale" placeholder="Why this change (required to publish)" value={rationale}
      disabled={!connected || frozen} onChange={event => edit(setRationale)(event.target.value)} />
    <p className="text-chat-meta text-secondary">A draft publishes nothing — agents never see it. Publishing records revision {task.revision + 1};
      Publish and notify also sends the assignment's claimed agent a revision notice.</p>
    <div className="flex flex-wrap gap-2">
      <PendingButton testId="task-save-draft" disabled={disabled || !direction.trim() || !unsaved}
        state={saving ? 'pending' : 'idle'} label="Save draft" pendingLabel="Working…"
        onClick={() => {
          const fields = { direction: direction.trim(), acceptance: acceptance.trim(), rationale: rationale.trim(), ...(sendsContract ? { contract } : {}) }
          sent({ kind: 'draft', ...fields, contract })
          act(saveAction, { type: 'team-task-draft', action: 'save', baseRevision: base, ...fields, ...observed })
        }} />
      <PendingButton testId="task-publish" disabled={!canPublish}
        state={publishing ? 'pending' : 'idle'} label={`Publish revision ${task.revision + 1}`} pendingLabel="Working…" onClick={() => publish(false)} />
      <PendingButton className="btn btn-primary" testId="task-publish-notify" disabled={!canPublish}
        state={publishingAndNotifying ? 'pending' : 'idle'} label="Publish and notify" pendingLabel="Working…" onClick={() => publish(true)} />
      {draft && <PendingButton className="btn text-chat-meta" testId="task-discard-draft" disabled={disabled}
        state={discarding ? 'pending' : 'idle'} label="Discard draft" pendingLabel="Working…"
        onClick={() => {
          sent({ kind: 'discard', direction: '', acceptance: '', rationale: '', contract: '' })
          act(discardAction, { type: 'team-task-draft', action: 'discard' })
        }} />}
    </div>
  </div>
}
