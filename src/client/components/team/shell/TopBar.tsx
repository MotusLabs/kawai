// The shared top bar (team-workspace-redesign D1): both shells render it, so
// the Sessions | Team switch sits at the left edge in either mode. Team
// mode follows it with the context heading and team switcher and fills
// its right side with the command palette button; Sessions keeps its own
// navigator header below and adds only the switch and, after a chat was
// opened from Team, Back to Team (when the pane is not a chat — a chat's
// header shows its own).
//
// The full-size bar is a whole 40 px (`h-10` is 2.5rem, 32.5 px at the
// app's 13 px root size): page chrome measured in whole pixels stays whole,
// and `.sessions-shell` in index.css declares the same height as
// `--shell-top-bar-height`, which the iOS terminal overlay subtracts.
import type { ReactNode } from 'react'
import type { ConnectionStatus } from '../../../stores/sessionStore'
import ModeSwitch, { type ShellMode } from './ModeSwitch'

const CONNECTION_TEXT: Record<ConnectionStatus, string> = {
  connected: 'Connected',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  disconnected: 'Disconnected',
}

const CONNECTION_DOT: Record<ConnectionStatus, string> = {
  connected: 'bg-working',
  connecting: 'bg-approval',
  reconnecting: 'bg-approval',
  disconnected: 'bg-danger',
}

export default function TopBar({ mode, markers, onSessions, onTeam, teamAvailable, connectionStatus, start, end, compact = false }: {
  mode: ShellMode
  markers: { team: number; sessions: number }
  onSessions: () => void
  onTeam: () => void
  teamAvailable: boolean
  connectionStatus: ConnectionStatus
  /** Content after the mode switch (Team: heading and team switcher). */
  start?: ReactNode
  /** Right side content before the connection state (Team: the palette button). */
  end?: ReactNode
  /** The narrow viewport's compact header (D9). */
  compact?: boolean
}) {
  return <header data-testid={`top-bar-${mode}`}
    className={`flex shrink-0 items-center gap-2 border-b border-border bg-elevated px-2 ${compact ? 'min-h-[44px]' : 'h-[40px]'}`}>
    <ModeSwitch mode={mode} markers={markers} onSessions={onSessions} onTeam={onTeam} teamAvailable={teamAvailable} />
    <div className="flex min-w-0 flex-1 items-center gap-2">{start}</div>
    <div className="flex shrink-0 items-center gap-2">
      {end}
      <span role="status" data-testid="connection-state" className="inline-flex items-center gap-1 text-xs text-secondary">
        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${CONNECTION_DOT[connectionStatus]}`} />
        <span className={compact ? 'sr-only' : ''}>{CONNECTION_TEXT[connectionStatus]}</span>
      </span>
    </div>
  </header>
}
