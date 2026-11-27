// The undo window wherever the human is (team-workspace-redesign D9, N4):
// mounted by App above both shells, it shows a scheduled decision answer's
// time left and **Undo answer** after the answer view is left — another area
// or a chat — and the notice when the send was cancelled (disconnect, or the
// card answered elsewhere), the draft kept for when the decision is opened
// again. It reads `teamPendingAnswerStore` only; the send is the store's.
import { useTeamPendingAnswerStore } from '../../../stores/teamPendingAnswerStore'
import { useSecondsLeft } from './PhoneDecisionView'

export default function PendingAnswerBar() {
  const pending = useTeamPendingAnswerStore(state => state.pending)
  const notice = useTeamPendingAnswerStore(state => state.notice)
  const secondsLeft = useSecondsLeft(pending?.deadline ?? null)
  if (!pending && !notice) return null
  return <div role="status" data-testid="pending-answer-bar"
    // `team-shell` carries the Team tokens, so the bar keeps its look over the Sessions shell too.
    className="team-shell fixed inset-x-2 bottom-14 z-20 flex items-center gap-2 rounded border border-team-border bg-team-panel p-2 text-sm text-team-text shadow">
    {pending
      ? <><span className="flex-1">Decision answer sends in {secondsLeft} s</span>
        <button type="button" className="btn min-h-[44px] min-w-[44px]" data-testid="pending-answer-undo"
          onClick={() => useTeamPendingAnswerStore.getState().undo()}>Undo answer</button></>
      : <><span className="flex-1" data-testid="pending-answer-notice">{notice}</span>
        <button type="button" className="btn min-h-[44px] min-w-[44px]" data-testid="pending-answer-dismiss"
          onClick={() => useTeamPendingAnswerStore.setState({ notice: null })}>Dismiss</button></>}
  </div>
}
