// The Sessions | Team mode switch (team-workspace-redesign D1) and its
// attention markers. Team carries the count of human-required attention
// items of the last team shown (from that team's attention state, kept
// subscribed in Sessions mode); Sessions carries a dot when a chat that is
// not a member of that team waits on the human. An item counts on one side
// only (MK1–MK3), and each marker names itself for assistive technology
// (MK4) — the visible badge is decoration beside that text.
import type { Session } from '@shared/types'
import type { WorkspaceRepository } from '@shared/workspace'
import { attentionCounts, useTeamWorkspaceDataStore } from '../../../stores/teamWorkspaceDataStore'
import { teamKeyOf } from '../../../utils/teamKey'

export type ShellMode = 'sessions' | 'team'

/**
 * The markers' counts (MK1–MK3): the team's human-required items, and the
 * live sessions outside that team waiting on the human (a chat or terminal
 * whose status is `permission`). A chat of the team counts only on Team,
 * because the team's snapshot already lists its approval or question.
 */
export function modeMarkers(input: {
  teamKey: string | null
  attention: Parameters<typeof attentionCounts>[0]
  sessions: readonly Session[]
  repositories: readonly WorkspaceRepository[] | null | undefined
}): { team: number; sessions: number } {
  const team = input.teamKey === null ? 0 : attentionCounts(input.attention).human
  const sessions = input.sessions.filter(session => {
    if (session.status !== 'permission' || session.archivedAt) return false
    const member = session.kind === 'chat' && session.remote !== true && input.teamKey !== null
      && teamKeyOf(session.projectPath, input.repositories) === input.teamKey
    return !member
  }).length
  return { team, sessions }
}

/** The markers of `teamKey` from the live stores. */
export function useModeMarkers(teamKey: string | null, sessions: readonly Session[], repositories: readonly WorkspaceRepository[] | null | undefined) {
  const attention = useTeamWorkspaceDataStore(state => teamKey ? state.views[teamKey]?.attention : undefined)
  return modeMarkers({ teamKey, attention: attention ?? [], sessions, repositories })
}

export const teamMarkerLabel = (count: number): string =>
  count === 1 ? '1 item needs you' : `${count} items need you`

export const sessionsMarkerLabel = (count: number): string =>
  count === 1 ? '1 chat needs you' : `${count} chats need you`

export default function ModeSwitch({ mode, markers, onSessions, onTeam, teamAvailable, compact = false }: {
  mode: ShellMode
  markers: { team: number; sessions: number }
  onSessions: () => void
  onTeam: () => void
  /** False when there is no team to open (no repository discovered and no chat). */
  teamAvailable: boolean
  /** The phone bar's switch: 44 px targets (N1). */
  compact?: boolean
}) {
  const button = `inline-flex ${compact ? 'min-h-[44px]' : 'min-h-[32px]'} items-center gap-1.5 rounded px-2.5 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--team-focus,#7aa2ff)]`
  const active = 'bg-white/10 text-primary font-medium'
  const idle = 'text-secondary hover:text-primary hover:bg-white/5'
  return <div role="group" aria-label="Mode" className={`flex shrink-0 items-center gap-0.5 rounded border border-border ${compact ? '' : 'p-0.5'}`} data-testid="mode-switch">
    <button type="button" aria-pressed={mode === 'sessions'} data-testid="mode-sessions"
      className={`${button} ${mode === 'sessions' ? active : idle}`} onClick={onSessions}>
      Sessions
      {markers.sessions > 0 && <span data-testid="mode-sessions-marker" className="inline-flex items-center gap-1">
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-approval" />
        <span className="sr-only">{sessionsMarkerLabel(markers.sessions)}</span>
      </span>}
    </button>
    <button type="button" aria-pressed={mode === 'team'} data-testid="mode-team" disabled={!teamAvailable}
      className={`${button} ${mode === 'team' ? active : idle} disabled:opacity-50`} onClick={onTeam}>
      Team
      {markers.team > 0 && <span data-testid="mode-team-marker" className="inline-flex items-center">
        <span aria-hidden="true" className="min-w-[1.25rem] rounded-full bg-approval px-1.5 text-center text-xs font-semibold text-black">{markers.team}</span>
        <span className="sr-only">{teamMarkerLabel(markers.team)}</span>
      </span>}
    </button>
  </div>
}
