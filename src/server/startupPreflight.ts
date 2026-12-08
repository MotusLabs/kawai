// Boot preflight run before anything binds or spawns: refuse to start when
// the port already has a listener (exit 1 naming the owning process), and
// prune orphaned per-connection tmux sessions (`<tmuxSession>-ws-*` and the
// legacy `agentboard-ws-*`, none attached) left by a previous server process.
// A viewer is a grouped session sharing its base's windows, so one is killed
// only while its session group keeps a member that is not being pruned: an
// independent session under a ws prefix, or a viewer whose group has no
// surviving member, owns windows nothing else keeps and is left alone (I3).
// The tmux server itself checks that condition and kills in one step
// (`if-shell -F`), so a group change after the listing never makes the kill
// take the last holder of a group's windows.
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

type ListedSession = { id: string; name: string; attached: number; group: string | null }

/** One `list-sessions` snapshot with stable session ids; null when tmux fails or times out. */
function listSessionsForPrune(): ListedSession[] | null {
  let result: ReturnType<typeof Bun.spawnSync>
  try {
    result = Bun.spawnSync(
      ['tmux', ...withTmuxUtf8Flag([
        'list-sessions',
        '-F',
        buildTmuxFormat(['#{session_id}', '#{session_name}', '#{session_attached}', '#{session_grouped}', '#{session_group}']),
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
      return null
    }
  } catch {
    return null
  }
  if (result.exitCode !== 0) {
    return null
  }
  const listed: ListedSession[] = []
  for (const line of splitTmuxLines(result.stdout?.toString() ?? '')) {
    const parts = splitTmuxFields(line, 5)
    if (!parts) continue
    const [id, name, attachedRaw, groupedRaw, groupRaw] = parts
    if (!id || !name) continue
    listed.push({
      id,
      name,
      attached: Number.parseInt(attachedRaw ?? '', 10),
      group: groupedRaw === '1' && groupRaw ? groupRaw : null,
    })
  }
  return listed
}

const GUARD_SESSION_ID = /^\$[0-9]+$/

/**
 * The one literal boundary of the prune guard: `value` as an fnmatch (`m:`)
 * pattern that matches exactly `value`. fnmatch specials take a backslash;
 * `#`, `,` and `}` become one-character classes (`[#]`, `[#,]`, `[#}]`), so no
 * format escape survives expansion: tmux keeps `##[` escaped as two bytes in
 * an expanded argument, which made a `==` comparison against a `#[literal]`
 * group read unequal (review F5).
 */
export function literalPattern(value: string): string {
  return value.replace(/[\\*?[\]#,}]/g, (char) =>
    char === '#' ? '[#]' : char === ',' ? '[#,]' : char === '}' ? '[#}]' : `\\${char}`)
}

function allOf(conditions: string[]): string {
  return conditions.reduce((left, right) => `#{&&:${left},${right}}`)
}

/**
 * The `if-shell -F` condition, evaluated by the tmux server on the viewer
 * `viewerId`, under which killing it keeps every window: the viewer is still
 * an unattached member of `group` under a ws prefix and not the base, and a
 * distinct member of `group` that is not itself prunable exists now. Group,
 * base and prefixes enter the format only through `literalPattern`, so any
 * session name is guarded by an exact match (review F5). Null only when
 * `viewerId` is not a session id.
 */
export function wsPruneGuard(viewerId: string, group: string, base: string, prefixes: string[]): string | null {
  if (!GUARD_SESSION_ID.test(viewerId) || prefixes.length === 0) {
    return null
  }
  const sameGroup = `#{m:${literalPattern(group)},#{session_group}}`
  const prefixed = prefixes
    .map((prefix) => `#{m:${literalPattern(prefix)}*,#{session_name}}`)
    .reduce((left, right) => `#{||:${left},${right}}`)
  const prunable = allOf([
    `#{==:#{m:${literalPattern(base)},#{session_name}},0}`,
    prefixed,
    '#{==:#{session_attached},0}',
    '#{==:#{session_grouped},1}',
  ])
  const survivor = `#{?${allOf([sameGroup, `#{!=:#{session_id},${viewerId}}`])},#{?${prunable},,1},}`
  return allOf([
    `#{==:#{session_id},${viewerId}}`,
    sameGroup,
    prunable,
    `#{!=:#{S:${survivor}},}`,
  ])
}

export function pruneOrphanedWsSessions(): void {
  if (!config.pruneWsSessions) {
    return
  }

  // Both the managed and the legacy `agentboard-ws-` prefixes (T7). The
  // configured base is never a candidate, even when its name carries a ws
  // prefix (T8).
  const prefixes = wsSessionPrefixes(config.tmuxSession)
  const isCandidate = ({ name, attached, group }: ListedSession) =>
    name !== config.tmuxSession && prefixes.some((prefix) => name.startsWith(prefix)) &&
    !Number.isNaN(attached) && attached === 0 && group !== null
  // A group's windows survive the prune only through a member that is not a candidate.
  const hasSurvivor = (listed: ListedSession[], session: ListedSession) =>
    listed.some((other) => other.id !== session.id && other.group === session.group && !isCandidate(other))

  const listed = listSessionsForPrune()
  if (!listed) {
    return
  }
  let pruned = 0

  for (const candidate of listed.filter((session) => isCandidate(session) && hasSurvivor(listed, session))) {
    // The listing only proposes; the server re-checks the viewer and a
    // surviving member at the kill itself, by the stable session id.
    const guard = wsPruneGuard(candidate.id, candidate.group!, config.tmuxSession, prefixes)
    if (!guard) {
      logger.warn('ws_session_prune_skipped', { reason: 'unguardable_session_id', session: candidate.name })
      continue
    }
    try {
      const killResult = Bun.spawnSync(
        ['tmux', 'if-shell', '-F', '-t', candidate.id, guard, `kill-session -t '${candidate.id}'`],
        { stdout: 'pipe', stderr: 'pipe', timeout: config.tmuxTimeoutMs },
      )
      if (killResult.signalCode === 'SIGTERM' || killResult.exitCode !== 0) {
        continue
      }
      const gone = Bun.spawnSync(['tmux', 'has-session', '-t', candidate.id], {
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: config.tmuxTimeoutMs,
      })
      if (gone.exitCode === 1) {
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
