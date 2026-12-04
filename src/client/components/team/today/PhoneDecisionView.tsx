// The phone answer view for a decision card (team-workspace-redesign D9,
// N2–N5): full screen, the question and its options as large targets, an
// optional written answer, and **Send** pinned at the bottom. Send schedules
// the answer in `teamPendingAnswerStore` instead of sending it; while it
// waits the view shows the time left, **Undo**, and the next item that
// blocks a plan. Undo, a disconnect, or the card being answered elsewhere
// brings the view back with the choice kept (and a notice for the latter
// two). The send itself — once, at the deadline, with the scheduled command
// id — is the store's, so leaving this view changes nothing.
import { useEffect, useState } from 'react'
import type { SendClientMessage } from '@shared/types'
import { useTeamPendingAnswerStore } from '../../../stores/teamPendingAnswerStore'
import { usePlanDetail } from './TodayDetailControls'

const TARGET = 'min-h-[44px] min-w-[44px]'

/** Whole seconds left until `deadline`, ticking once a second while shown. */
export function useSecondsLeft(deadline: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (deadline === null) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [deadline])
  return deadline === null ? 0 : Math.max(0, Math.ceil((deadline - now) / 1000))
}

export default function PhoneDecisionView({ teamPath, planId, cardId, connected, connectionEpoch, sendMessage, onClose, next }: {
  teamPath: string
  planId: string
  cardId: string
  connected: boolean
  connectionEpoch: number
  sendMessage: SendClientMessage
  onClose: () => void
  /** The next item that blocks a plan, offered once an answer is scheduled. */
  next: { label: string; open: () => void } | null
}) {
  const { detail } = usePlanDetail(teamPath, planId, connected, connectionEpoch, sendMessage)
  const pending = useTeamPendingAnswerStore(state => state.pending)
  const kept = useTeamPendingAnswerStore(state => state.kept)
  const notice = useTeamPendingAnswerStore(state => state.notice)
  const mine = pending?.draft.cardId === cardId && pending.draft.planId === planId ? pending : null
  const restored = kept?.cardId === cardId && kept.planId === planId ? kept : null
  const [optionIndex, setOptionIndex] = useState<number | null>(restored?.optionIndex ?? null)
  const [written, setWritten] = useState(restored?.choice ?? '')
  // A cancel or Undo returns the kept choice to the form.
  useEffect(() => {
    if (!restored) return
    setOptionIndex(restored.optionIndex)
    setWritten(restored.choice ?? '')
  }, [restored])
  const secondsLeft = useSecondsLeft(mine?.deadline ?? null)
  const cardView = detail ? (detail.decisions ?? []).find(entry => entry.card.id === cardId) ?? null : null
  const close = <button type="button" className={`${TARGET} px-2 text-sm`} data-testid="phone-decision-close" onClick={onClose}>← Back</button>
  if (!detail) return <section className="fixed inset-0 z-30 flex flex-col bg-team-bg p-3" data-testid="phone-decision" aria-label="Decision">
    {close}<p role="status" className="text-sm text-team-text-2">Loading the decision…</p>
  </section>
  const choice = written.trim() ? { choice: written.trim(), optionIndex: null } : optionIndex !== null ? { choice: null, optionIndex } : null
  const open = cardView?.state === 'open'
  return <section className="fixed inset-0 z-30 flex flex-col bg-team-bg" data-testid="phone-decision" aria-label="Decision">
    <div className="flex items-center gap-2 border-b border-team-border px-2">{close}</div>
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      {notice && restored && <p role="alert" className="mb-2 text-sm text-team-attention" data-testid="phone-decision-notice">{notice}</p>}
      {!cardView && <p className="text-sm text-team-text-2" data-testid="phone-decision-missing">This decision is no longer open on the plan.</p>}
      {cardView && <>
        <h2 className="font-semibold">{cardView.card.question}</h2>
        {cardView.card.context && <p className="mt-1 whitespace-pre-wrap text-sm text-team-text-2">{cardView.card.context}</p>}
        {!open && !mine && <p className="mt-2 text-sm text-team-text-2" data-testid="phone-decision-closed">This decision has been answered.</p>}
        {open && !mine && <fieldset className="mt-3 flex flex-col gap-2">
          <legend className="text-sm text-team-text-2">Choose an answer</legend>
          {cardView.card.options.map((option, index) => <button key={index} type="button" aria-pressed={optionIndex === index + 1 && !written.trim()}
            data-testid="phone-decision-option" className={`${TARGET} border px-3 text-left ${optionIndex === index + 1 && !written.trim() ? 'border-team-focus' : 'border-team-border'}`}
            onClick={() => { setOptionIndex(index + 1); setWritten('') }}>{option}</button>)}
          <textarea aria-label="Or write an answer" className="input min-h-[44px]" value={written} onChange={event => setWritten(event.target.value)} />
        </fieldset>}
        {mine && <div className="mt-3" data-testid="phone-decision-pending" role="status">
          <p className="text-sm">Sending in {secondsLeft} s. Closing or reloading this browser tab cancels it.</p>
          {next && <button type="button" className={`${TARGET} mt-2 border border-team-border px-3 text-left text-sm`} data-testid="phone-decision-next"
            onClick={next.open}>Next: {next.label}</button>}
        </div>}
      </>}
    </div>
    <div className="sticky bottom-0 flex gap-2 border-t border-team-border bg-team-panel p-2" data-testid="phone-decision-actions">
      {mine
        ? <button type="button" className={`${TARGET} btn flex-1`} data-testid="phone-decision-undo"
          onClick={() => useTeamPendingAnswerStore.getState().undo()}>Undo</button>
        : <button type="button" className={`${TARGET} btn btn-primary flex-1`} data-testid="phone-decision-send"
          disabled={!connected || !open || choice === null || pending !== null}
          onClick={() => useTeamPendingAnswerStore.getState().schedule({ teamPath, planId, cardId, ...choice!, rationale: null }, sendMessage)}>
          Send
        </button>}
    </div>
  </section>
}
