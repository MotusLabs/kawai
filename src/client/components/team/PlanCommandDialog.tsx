// An inline confirmation for one human plan command (durable-plans D7/D12):
// opening it mints the dialog's command id in the plan store (`arm`), every
// send from it reuses that id while the payload is unchanged — so a resend
// after a lost result replays on the server — and the store re-mints when
// the payload changes. The dialog closes itself once the store retires its
// slot (the command succeeded); a refusal keeps it open with the entered
// reason but turns Confirm off for that command — retrying it would meet the
// same state — until the human closes and reopens the dialog, which arms a
// new command against the current state. Optional reason field; every control disables while disconnected.
// While the request Confirm sent is pending, Confirm alone reads "Working…"
// (team-pending-feedback D8 P1); the view's other controls stay disabled without the label.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ClientMessage, SendClientMessage } from '@shared/types'
import { useTeamPlanStore, type PlanAction, type PlanView } from '../../stores/teamPlanStore'
import { newClientId } from '../../utils/clientId'
import PendingButton from './PendingButton'

/** Send a plan command from a dialog slot: the slot's command id, a fresh request id, and the pending entry. */
export function sendPlanCommand(teamPath: string, sendMessage: SendClientMessage, action: PlanAction, slot: string,
  payload: Record<string, unknown>, build: (ids: { requestId: string; commandId: string }) => ClientMessage) {
  const store = useTeamPlanStore.getState()
  const requestId = newClientId()
  const commandId = store.command(teamPath, slot, JSON.stringify(payload), requestId)
  store.begin(teamPath, requestId, action)
  sendMessage(build({ requestId, commandId }))
}

/** Whether a request sent from this dialog's slot with its action is still pending: the one control that reads the label. */
export function dialogWorking(view: PlanView | undefined, slot: string, action: PlanAction): boolean {
  if (!view) return false
  return Object.keys(view.pending).some(requestId => view.pending[requestId] === action && view.commandRequests[requestId] === slot)
}

export default function PlanCommandDialog({ teamPath, slot, action, openLabel, confirmLabel, testId, connected, busy, disabled = false, reason, primary = false, children, onOpen, onConfirm }: {
  teamPath: string
  /** The dialog's command slot: the store keeps its armed command there. */
  slot: string
  /** The plan action Confirm sends; its pending request is the one Confirm waits for. */
  action: PlanAction
  openLabel: string
  confirmLabel: string
  testId: string
  connected: boolean
  busy: boolean
  disabled?: boolean
  /** A reason field; `required` blocks confirming while it is empty. */
  reason?: { label: string; required: boolean }
  primary?: boolean
  children?: ReactNode
  /** Runs when the dialog opens: the place to capture the state the human is shown. */
  onOpen?: () => void
  onConfirm: (reason: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(false)
  const [text, setText] = useState('')
  const armed = useTeamPlanStore(state => state.views[teamPath]?.commands[slot])
  const working = useTeamPlanStore(state => dialogWorking(state.views[teamPath], slot, action))
  const firstField = useRef<HTMLTextAreaElement | HTMLButtonElement | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (open && sent && !armed) {
      setOpen(false)
      setSent(false)
      setText('')
    }
  }, [open, sent, armed])
  useEffect(() => { if (open) firstField.current?.focus() }, [open])
  // Closing returns focus to the button that opened the dialog.
  const [returnFocus, setReturnFocus] = useState(false)
  useEffect(() => {
    if (!open && returnFocus) {
      opener.current?.focus()
      setReturnFocus(false)
    }
  }, [open, returnFocus])
  const dismiss = () => { setOpen(false); setSent(false); setReturnFocus(true) }

  if (!open) {
    return <button ref={opener} type="button" className={`btn text-chat-meta ${primary ? 'btn-primary' : ''}`} data-testid={testId}
      disabled={!connected || busy || disabled} onClick={() => {
        useTeamPlanStore.getState().arm(teamPath, slot)
        onOpen?.()
        setOpen(true)
      }}>{openLabel}</button>
  }
  const refused = armed?.refused === true
  const blocked = !connected || busy || disabled || refused || (reason?.required === true && !text.trim())
  return <div role="group" aria-label={openLabel} className="mt-2 w-full border border-border p-2" data-testid={`${testId}-dialog`}
    onKeyDown={event => { if (event.key === 'Escape') dismiss() }}>
    {children}
    {reason && <label className="mt-1 flex flex-col gap-1 text-chat-meta">
      <span>{reason.label}{reason.required ? ' (required)' : ' (optional)'}</span>
      <textarea ref={node => { firstField.current = node }} className="input min-h-12 text-chat-body" value={text} disabled={!connected}
        onChange={event => setText(event.target.value)} />
    </label>}
    {refused && <p className="mt-1 text-chat-meta text-secondary" data-testid={`${testId}-refused`}>
      Refused. Close and reopen this dialog to try again against the current state.
    </p>}
    <div className="mt-2 flex gap-2">
      <PendingButton ref={node => { if (!reason) firstField.current = node }} state={working ? 'pending' : 'idle'}
        label={confirmLabel} pendingLabel="Working…" disabled={blocked}
        className={`btn text-chat-meta ${primary ? 'btn-primary' : ''}`} testId={`${testId}-confirm`}
        onClick={() => {
          setSent(true)
          onConfirm(text.trim())
        }} />
      <button type="button" className="btn text-chat-meta" onClick={dismiss}>Cancel</button>
    </div>
  </div>
}
