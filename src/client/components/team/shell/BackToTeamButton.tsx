// Back to Team (team-workspace-redesign D1, M4–M6): shown in Sessions while
// `returnTo` is set — a chat was opened from Team mode — and activating it
// reopens that exact Team location, selection included. Selecting a chat any
// other way clears `returnTo`, which hides it. The chat header shows it for a
// chat; the Sessions top bar shows it for any other pane.
import { backToTeam } from '../../../hooks/useTeamLocation'
import { useTeamWorkspaceStore } from '../../../stores/teamWorkspaceStore'

export default function BackToTeamButton({ className = '' }: { className?: string }) {
  const returnTo = useTeamWorkspaceStore(state => state.returnTo)
  if (!returnTo) return null
  return <button type="button" data-testid="back-to-team" onClick={backToTeam}
    className={`inline-flex min-h-[28px] items-center rounded-full border border-accent px-2.5 text-xs text-accent hover:bg-accent/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${className}`}>
    <span aria-hidden="true">←&nbsp;</span>Back to Team
  </button>
}

