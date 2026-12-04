// The rework alert threshold control (team-workspace-redesign D5): "Flag at
// N+ rounds", 2–10, on the flow strip and in Agents' header. It sends the
// human-only `team-workspace-rework-threshold-set` through the rework store;
// the value shown is the snapshot's, so every open view follows the save; a
// refusal renders inline, and the control is disabled while disconnected or
// while a save waits.
import type { SendClientMessage } from '@shared/types'
import { DEFAULT_REWORK_ALERT_ROUNDS, REWORK_ALERT_MAX, REWORK_ALERT_MIN } from '@shared/flowStrip'
import { useTeamReworkStore } from '../../../stores/teamReworkStore'

const CHOICES = Array.from({ length: REWORK_ALERT_MAX - REWORK_ALERT_MIN + 1 }, (_, index) => REWORK_ALERT_MIN + index)

export default function ReworkThresholdControl({ teamPath, value, connected, sendMessage }: {
  teamPath: string
  /** The snapshot's threshold; absent reads as the default. */
  value: number | undefined
  connected: boolean
  sendMessage: SendClientMessage
}) {
  const save = useTeamReworkStore(state => state.thresholds[teamPath])
  const current = value ?? DEFAULT_REWORK_ALERT_ROUNDS
  return <div className="inline-flex flex-wrap items-center gap-1 text-xs" data-testid="rework-threshold">
    <label className="inline-flex items-center gap-1">
      <span>Flag at</span>
      <select aria-label="Flag tasks sent back at this many rounds" data-testid="rework-threshold-select"
        className="rounded border border-team-border bg-transparent px-1 py-0.5" value={current}
        disabled={!connected || save?.pending === true}
        onChange={event => useTeamReworkStore.getState().setThreshold(sendMessage, teamPath, Number(event.target.value))}>
        {CHOICES.map(rounds => <option key={rounds} value={rounds}>{rounds}</option>)}
      </select>
      <span>+ rounds</span>
    </label>
    {save?.error && <span role="alert" data-testid="rework-threshold-error" className="text-team-stopped">{save.error}</span>}
  </div>
}
