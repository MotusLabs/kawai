// Boot preflight run before anything binds or spawns: refuse to start when
// the port already has a listener (exit 1 naming the owning process), and
// prune orphaned per-connection tmux sessions (`<tmuxSession>-ws-*` and the
// legacy `agentboard-ws-*`, none attached) left by a previous server process.
// A viewer is a grouped session sharing its base's windows, so one is killed
// only while its session group keeps a member that is not being pruned: an
// independent session under a ws prefix, or a viewer whose group has no
// surviving member, owns windows nothing else keeps and is left alone (I3).
import { config } from './config'
import type { SessionDatabase } from './db'
import { logger } from './logger'
import type { SessionManager } from './SessionManager'
import {
  buildTmuxFormat,
  LEGACY_TMUX_SESSION,
  splitTmuxFields,
  splitTmuxLines,
  withTmuxUtf8Flag,
  wsSessionPrefixes,
} from './tmuxFormat'

export function checkPortAvailable(port: number): void {
  let result: ReturnType<typeof Bun.spawnSync>
  try {
    // Use -sTCP:LISTEN to only match processes actually listening on the port,
    // not stale/closed connections from other processes (e.g. Playwright/Chrome)
    result = Bun.spawnSync(['lsof', '-i', `:${port}`, '-sTCP:LISTEN', '-t'], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
  } catch {
    return
  }
  const pids = result.stdout?.toString().trim() ?? ''
  if (pids) {
    const pidList = pids.split('\n').filter(Boolean)
    const pid = pidList[0]
    // Get process name
    let processName = 'unknown'
    try {
      const nameResult = Bun.spawnSync(['ps', '-p', pid, '-o', 'comm='], {
        stdout: 'pipe',
        stderr: 'pipe',
      })
      processName = nameResult.stdout?.toString().trim() || 'unknown'
    } catch {
    }
    logger.error('port_in_use', { port, pid, processName })
    process.exit(1)
  }
}

export interface StartupSessionOptions {
  /** The managed session name the stored targets move to (config's by default). */
  managedSession?: string
  /** The viewer prune; tests on a private socket run it in a child launched with that socket. */
  prune?: () => void
}

/**
 * Startup's tmux step (rename-agentboard-to-kawai T3, T5, T6, T7): ensure the
 * managed session exists (renaming a lone legacy `agentboard` one), move the
 * stored window targets to it in one transaction before the first refresh
 * when the session was renamed or an interrupted rename left rows behind,
 * scrub leaked launch env, and prune orphaned viewers when the group lookup
 * is reliable. bootstrap calls it; the private-socket checkpoint test runs
 * the same function, so a startup without the rewrite fails it.
 */
export function ensureManagedSessionAtStartup(
  sessionManager: Pick<SessionManager, 'ensureSession' | 'scrubLeakedGlobalEnvironment'>,
  db: Pick<SessionDatabase, 'rewriteWindowSessionPrefix'>,
  { managedSession = config.tmuxSession, prune = pruneOrphanedWsSessions }: StartupSessionOptions = {},
): void {
  // Ensure the base tmux session exists so listing/orphan logic has a real
  // session to read from. SessionManager creates it with a placeholder window
  // (filtered out of listings) when missing.
  try {
    const ensureResult = sessionManager.ensureSession()
    // Stored targets follow the renamed session before the first refresh
    // (T3), and again whenever an interrupted rename left them behind (T6).
    if (ensureResult.rewriteLegacyTargets) {
      const rewritten = db.rewriteWindowSessionPrefix(LEGACY_TMUX_SESSION, managedSession, {
        clearTarget: ensureResult.renamedLegacySession,
      })
      if (ensureResult.renamedLegacySession || rewritten > 0) {
        logger.info('tmux_legacy_targets_rewritten', { from: LEGACY_TMUX_SESSION, to: managedSession, rows: rewritten })
      }
    }
    // One-time: if an older build booted the tmux daemon with leaked
    // launch env (NODE_ENV=production etc.), scrub it so new windows are clean.
    // Startup only — never per refresh tick (each unset is a tmux spawn).
    const scrubbedEnvVars = sessionManager.scrubLeakedGlobalEnvironment()
    if (scrubbedEnvVars.length > 0) {
      logger.info('tmux_global_env_scrubbed', { vars: scrubbedEnvVars })
    }
    if (ensureResult.canPruneWsSessions) {
      prune()
    } else {
      logger.warn('ws_session_prune_skipped', {
        reason: 'session_group_lookup_unavailable',
      })
    }
  } catch (error) {
    logger.warn('startup_ensure_session_failed', {
      message: error instanceof Error ? error.message : String(error),
    })
  }
}

export function pruneOrphanedWsSessions(): void {
  if (!config.pruneWsSessions) {
    return
  }

  // Both the managed and the legacy `agentboard-ws-` prefixes (T7). A base
  // session never carries a `-ws-` suffix, so none is ever matched (T8).
  const prefixes = wsSessionPrefixes(config.tmuxSession)

  let result: ReturnType<typeof Bun.spawnSync>
  try {
    result = Bun.spawnSync(
      ['tmux', ...withTmuxUtf8Flag([
        'list-sessions',
        '-F',
        buildTmuxFormat(['#{session_name}', '#{session_attached}', '#{session_grouped}', '#{session_group}']),
      ])],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: config.tmuxTimeoutMs,
      }
    )
    if (result.signalCode === 'SIGTERM' || result.exitCode === null) {
      logger.warn('ws_session_prune_skipped', {
        reason: 'tmux_timeout',
        timeoutMs: config.tmuxTimeoutMs,
      })
      return
    }
  } catch {
    return
  }

  if (result.exitCode !== 0) {
    return
  }

  const output = result.stdout?.toString() ?? ''
  if (!output) {
    return
  }
  const listed: Array<{ name: string; attached: number; group: string | null }> = []
  for (const line of splitTmuxLines(output)) {
    const parts = splitTmuxFields(line, 4)
    if (!parts) continue
    const [name, attachedRaw, groupedRaw, groupRaw] = parts
    if (!name) continue
    listed.push({
      name,
      attached: Number.parseInt(attachedRaw ?? '', 10),
      group: groupedRaw === '1' && groupRaw ? groupRaw : null,
    })
  }
  // Candidates: unattached sessions under a ws prefix that belong to a group.
  const candidates = listed.filter(({ name, attached, group }) =>
    prefixes.some((prefix) => name.startsWith(prefix)) && !Number.isNaN(attached) && attached === 0 && group !== null)
  const candidateNames = new Set(candidates.map(({ name }) => name))
  // A group's windows survive the prune only through a member that is not a candidate.
  const keptGroups = new Set(listed.filter(({ name, group }) => group !== null && !candidateNames.has(name)).map(({ group }) => group))
  let pruned = 0

  for (const { name, group } of candidates) {
    if (!keptGroups.has(group)) continue
    try {
      const killResult = Bun.spawnSync(['tmux', 'kill-session', '-t', name], {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: config.tmuxTimeoutMs,
      })
      if (killResult.signalCode === 'SIGTERM' || killResult.exitCode === null) {
        continue
      }
      if (killResult.exitCode === 0) {
        pruned += 1
      }
    } catch {
      // Ignore kill errors
    }
  }

  if (pruned > 0) {
    logger.info('ws_sessions_pruned', { count: pruned })
  }
}
