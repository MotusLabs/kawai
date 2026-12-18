// The Team pending-button primitive (team-pending-feedback D1): a `<button>`
// rendered from its command state. It is disabled while pending or done (or
// when the caller disables it), marked `aria-busy="true"` only while
// pending, and reads its pending or done label in those states. A refusal
// renders separately through `Refusal` (`role="alert"`) under the controls.
import type { ReactNode } from 'react'

export type PendingButtonState = 'idle' | 'pending' | 'done' | 'refused'

export default function PendingButton({ state, label, pendingLabel, doneLabel, disabled = false, onClick, className = 'btn', type = 'button', testId }: {
  state: PendingButtonState
  label: ReactNode
  pendingLabel: ReactNode
  doneLabel?: ReactNode
  disabled?: boolean
  onClick?: () => void
  className?: string
  type?: 'button' | 'submit'
  testId?: string
}) {
  const text = state === 'pending' ? pendingLabel : state === 'done' && doneLabel !== undefined ? doneLabel : label
  return <button type={type} className={className} data-testid={testId} data-state={state}
    disabled={disabled || state === 'pending' || state === 'done'}
    aria-busy={state === 'pending' ? 'true' : undefined}
    onClick={onClick}>{text}</button>
}

/** A command's refusal, shown inline under its controls. */
export function Refusal({ text }: { text: string | null }) {
  if (!text) return null
  return <p role="alert" data-testid="today-refusal" className="mt-1 text-sm text-team-stopped">Refused: {text}</p>
}
