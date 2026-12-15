// One owner decision dialog of the Validation section (plan-validation D11):
// a one-field (or text-plus-scope) decision on one command slot. The dialog
// mints its command id when it opens and re-mints only when its payload
// changes; it closes once the command settles, and a refusal asks for a
// reopen against the current state. Every control disables while
// disconnected.
import { useEffect, useState, type ReactNode } from 'react'
import type { SendClientMessage } from '@shared/types'
import type { DecisionRecord } from '@shared/planValidation'
import { useTeamPlanStore } from '../../stores/teamPlanStore'
import { sendPlanCommand } from './PlanCommandDialog'

/** Send one owner decision from a dialog slot (D6/D11). */
function sendDecision(teamPath: string, sendMessage: SendClientMessage, slot: string,
  payload: { planId: string; revision: number; kind: DecisionRecord['kind']; target: string; text: string; scope: string | null }) {
  sendPlanCommand(teamPath, sendMessage, 'decide', slot, payload as unknown as Record<string, unknown>,
    ids => ({ type: 'team-plan-validation-decide', teamPath, requestId: ids.requestId, ...payload, commandId: ids.commandId }))
}

/** A one-field (or text-plus-scope) owner decision, on one command slot (D6/D11). */
export function DecisionDialog({ teamPath, sendMessage, planId, revision, kind, target, slot, openLabel, confirmLabel, textLabel, testId, connected, busy, disabled = false, needsScope = false, initialText = '', children }: {
  teamPath: string
  sendMessage: SendClientMessage
  planId: string
  revision: number
  kind: DecisionRecord['kind']
  target: string
  slot: string
  openLabel: string
  confirmLabel: string
  textLabel: string
  testId: string
  connected: boolean
  busy: boolean
  disabled?: boolean
  /** An exception or an exploration authorization requires its scope (D6). */
  needsScope?: boolean
  /** Prefill (a reused answer); reset when the dialog opens. */
  initialText?: string
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(false)
  const [text, setText] = useState('')
  const [scope, setScope] = useState('')
  const armed = useTeamPlanStore(state => state.views[teamPath]?.commands[slot])
  useEffect(() => {
    if (open && sent && !armed) {
      setOpen(false)
      setSent(false)
      setText('')
      setScope('')
    }
  }, [open, sent, armed])
  if (!open) {
    return <button type="button" className="btn text-chat-meta" data-testid={testId}
      disabled={!connected || busy || disabled} onClick={() => {
        useTeamPlanStore.getState().arm(teamPath, slot)
        setText(initialText)
        setOpen(true)
      }}>{openLabel}</button>
  }
  const refused = armed?.refused === true
  const blocked = !connected || busy || disabled || refused || !text.trim() || (needsScope && !scope.trim())
  return <div role="group" aria-label={openLabel} className="mt-2 w-full border border-border p-2" data-testid={`${testId}-dialog`}>
    {children}
    <label className="mt-1 flex flex-col gap-1 text-chat-meta">
      <span>{textLabel} (required)</span>
      <textarea className="input min-h-12 text-chat-body" value={text} disabled={!connected} onChange={event => setText(event.target.value)} />
    </label>
    {needsScope && <label className="mt-1 flex flex-col gap-1 text-chat-meta">
      <span>Scope (required)</span>
      <textarea className="input min-h-8 text-chat-body" value={scope} disabled={!connected} onChange={event => setScope(event.target.value)} />
    </label>}
    {refused && <p className="mt-1 text-chat-meta text-secondary" data-testid={`${testId}-refused`}>
      Refused. Close and reopen this dialog to try again against the current state.
    </p>}
    <div className="mt-2 flex gap-2">
      <button type="button" className="btn text-chat-meta" data-testid={`${testId}-confirm`} disabled={blocked}
        onClick={() => {
          setSent(true)
          sendDecision(teamPath, sendMessage, slot, {
            planId, revision, kind, target,
            text: text.trim(), scope: needsScope ? scope.trim() : null,
          })
        }}>{confirmLabel}</button>
      <button type="button" className="btn text-chat-meta" onClick={() => { setOpen(false); setSent(false) }}>Cancel</button>
    </div>
  </div>
}
