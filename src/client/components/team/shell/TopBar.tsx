// The page header both shells share (team-workspace-redesign D1, D9): one
// bar, the same in Sessions and Team mode and on desktop and phone, laid out
// as
//
//   [Sessions | Team] [context heading] [start] ……… [end] [update] [settings] [connection]
//
// The heading is the context name (chat-context-name D3) and carries the
// server version as its tooltip. `start` holds the mode's context control
// (Team: the team switcher; Sessions: Back to Team) and `end` its actions
// (Team: the ⌘K palette button, or the areas menu on a phone; Sessions: New
// session). The update chip, Settings, the Tailscale address, and the
// connection state are the same in both modes.
//
// The full-size bar is a whole 40 px (`h-10` is 2.5rem, 32.5 px at the
// app's 13 px root size): page chrome measured in whole pixels stays whole.
// The compact bar (below 768 px) is a whole 48 px so its mode switch can be
// a 44 px target (N1). `.sessions-shell` in index.css declares both heights
// as `--shell-top-bar-height`, which the iOS terminal overlay subtracts.
import { useState, type ReactNode } from 'react'
import ArrowUpIcon from '@untitledui-icons/react/line/esm/ArrowUpIcon'
import Copy01Icon from '@untitledui-icons/react/line/esm/Copy01Icon'
import Settings02Icon from '@untitledui-icons/react/line/esm/Settings02Icon'
import type { ConnectionStatus } from '../../../stores/sessionStore'
import { useUpdateStore } from '../../../stores/updateStore'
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

/** The square icon button of the bar's right side; `compact` makes it a 44 px target. */
export function topBarIconButton(compact: boolean): string {
  return `flex ${compact ? 'size-[44px]' : 'size-7'} shrink-0 items-center justify-center rounded border border-border text-secondary transition-all hover:bg-hover hover:text-primary active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--team-focus,#7aa2ff)]`
}

export default function TopBar({
  mode, markers, onSessions, onTeam, teamAvailable, connectionStatus, heading, version = null, tailscaleIp = null,
  onOpenSettings, start, end, compact = false,
}: {
  mode: ShellMode
  markers: { team: number; sessions: number }
  onSessions: () => void
  onTeam: () => void
  teamAvailable: boolean
  connectionStatus: ConnectionStatus
  /** The context name (chat-context-name D3). */
  heading: string
  /** Server build version from /api/server-info, shown on hovering the heading. */
  version?: string | null
  /** The Tailscale address; shown on the full-size bar, click copies the remote URL. */
  tailscaleIp?: string | null
  /** Opens Settings; the full-size bar shows the button. */
  onOpenSettings?: () => void
  /** The mode's context control, after the heading. */
  start?: ReactNode
  /** The mode's actions, before the shared controls. */
  end?: ReactNode
  /** The narrow viewport's compact bar (D9). */
  compact?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const update = useUpdateStore(state => state.update)
  const updateTarget = update?.target ?? null
  const openUpdatePanel = useUpdateStore(state => state.openPanel)
  const copyTailscaleUrl = () => {
    if (!tailscaleIp) return
    navigator.clipboard.writeText(`http://${tailscaleIp}:${window.location.port || '4040'}`)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return <header data-testid={`top-bar-${mode}`} data-compact={compact ? 'true' : undefined}
    className={`flex shrink-0 items-center gap-2 border-b border-border bg-elevated px-2 ${compact ? 'h-[48px]' : 'h-[40px]'}`}>
    <ModeSwitch mode={mode} markers={markers} onSessions={onSessions} onTeam={onTeam} teamAvailable={teamAvailable} compact={compact} />
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <h1 data-testid="context-heading" title={version ? `Kawai v${version}` : undefined}
        className="min-w-0 max-w-[20rem] shrink truncate text-sm font-semibold tracking-tight text-primary">
        {heading}
      </h1>
      {start}
    </div>
    <div className="flex shrink-0 items-center gap-1.5">
      {end}
      {/* Persistent while an update exists — a durability signal, not a
          toast; it clears only when the running base is current again. */}
      {updateTarget && <button type="button" onClick={openUpdatePanel} data-testid="update-chip"
        aria-label={compact ? `Update available: ${updateTarget.base}` : undefined}
        className={`flex ${compact ? 'size-[44px] justify-center' : 'h-7 px-2'} items-center gap-1 rounded border border-approval text-xs text-approval transition-colors hover:bg-hover`}
        title={`Update available: ${updateTarget.tag} (running ${update?.current ?? '?'})`}>
        <ArrowUpIcon width={12} height={12} className="shrink-0" />
        {!compact && updateTarget.base}
      </button>}
      {!compact && onOpenSettings && <button type="button" onClick={onOpenSettings} className={topBarIconButton(false)}
        title="Settings" aria-label="Settings">
        <Settings02Icon width={14} height={14} />
      </button>}
      {!compact && tailscaleIp && <button type="button" onClick={copyTailscaleUrl}
        className="ml-1 inline-flex items-center gap-1 text-xs text-muted/70 transition-colors hover:text-muted"
        title="Tailscale IP - click to copy remote access URL">
        <span className="translate-y-[1px] leading-none">{copied ? 'Copied!' : tailscaleIp}</span>
        {!copied && <Copy01Icon width={12} height={12} className="shrink-0" />}
      </button>}
      <span role="status" data-testid="connection-state" className="ml-1 inline-flex items-center gap-1 text-xs text-secondary">
        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${CONNECTION_DOT[connectionStatus]}`} />
        <span className={compact ? 'sr-only' : ''}>{CONNECTION_TEXT[connectionStatus]}</span>
      </span>
    </div>
  </header>
}
