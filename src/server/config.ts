import os from 'node:os'
import path from 'node:path'
import { resolveProjectPath } from './paths'
import { parseChatProviderEnv } from './chat/chatProviderEnv'
import { isEnvSet, readEnv } from './env'
import { homeFileNames } from './dataHome'
import { servedHome } from './dbSafety/dataHomeResolve'

const terminalModeRaw = process.env.TERMINAL_MODE
const terminalMode =
  terminalModeRaw === 'pty' ||
  terminalModeRaw === 'pipe-pane' ||
  terminalModeRaw === 'auto'
    ? terminalModeRaw
    : 'pty'

const homeDir = process.env.HOME || process.env.USERPROFILE || ''

const logPollIntervalMsRaw = Number(readEnv('LOG_POLL_MS'))
const logPollIntervalMs = Number.isFinite(logPollIntervalMsRaw)
  ? logPollIntervalMsRaw
  : 5000
const logPollMaxRaw = Number(readEnv('LOG_POLL_MAX'))
const logPollMax = Number.isFinite(logPollMaxRaw) ? logPollMaxRaw : 25
const rgThreadsRaw = Number(readEnv('RG_THREADS'))
const rgThreads = Number.isFinite(rgThreadsRaw) && rgThreadsRaw > 0
  ? Math.floor(rgThreadsRaw)
  : 1
const logMatchWorkerRaw = readEnv('LOG_MATCH_WORKER')
const logMatchWorker =
  !(logMatchWorkerRaw === 'false' || logMatchWorkerRaw === '0')
const logMatchProfile =
  readEnv('LOG_MATCH_PROFILE') === 'true' ||
  readEnv('LOG_MATCH_PROFILE') === '1'
const logWatchModeRaw = readEnv('LOG_WATCH_MODE')
const logWatchMode: 'watch' | 'poll' =
  logWatchModeRaw === 'poll' ? 'poll' : 'watch'

const enterRefreshDelayMsRaw = Number(readEnv('ENTER_REFRESH_MS'))
const enterRefreshDelayMs = Number.isFinite(enterRefreshDelayMsRaw)
  ? enterRefreshDelayMsRaw
  : 1000

const workingGracePeriodMsRaw = Number(readEnv('WORKING_GRACE_MS'))
const workingGracePeriodMs = Number.isFinite(workingGracePeriodMsRaw)
  ? workingGracePeriodMsRaw
  : 4000

// Max age for History sessions shown in UI (hours).
// The env var name is kept stable across the Inactive -> History rename.
const inactiveSessionMaxAgeHoursRaw = Number(readEnv('INACTIVE_MAX_AGE_HOURS'))
const historySessionMaxAgeHours = Number.isFinite(inactiveSessionMaxAgeHoursRaw)
  ? inactiveSessionMaxAgeHoursRaw
  : 24

// Exclude sessions from certain project directories (comma-separated paths)
// Sessions with projectPath starting with any of these will be filtered out
// Example: KAWAI_EXCLUDE_PROJECTS="/,/tmp" to exclude root and /tmp sessions
const excludeProjects = (readEnv('EXCLUDE_PROJECTS') || '')
  .split(',')
  .map((p) => p.trim())
  .filter(Boolean)

// Default patterns for sessions that should skip window matching when orphaned.
// These sessions are still tracked in the DB but won't trigger expensive
// ripgrep scans trying to match them to tmux windows.
// Special markers:
//   <codex-exec> - Codex sessions started via `codex exec` (headless)
// Path patterns support trailing * for prefix matching.
const defaultSkipMatchingPatterns = [
  '<codex-exec>',
  '/private/tmp/*',
  '/private/var/folders/*',
  '/var/folders/*',
  '/tmp/*',
]

// Allow override via env var (comma-separated). If set (even empty), replaces defaults.
// Set to empty string to disable skip matching entirely: readEnv treats an
// empty value as unset, so the "set at all" test asks isEnvSet.
const skipMatchingPatterns = isEnvSet('SKIP_MATCHING_PATTERNS')
  ? (readEnv('SKIP_MATCHING_PATTERNS') ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  : defaultSkipMatchingPatterns

// Logging config
const logLevelRaw = process.env.LOG_LEVEL?.toLowerCase()
const logLevel = ['debug', 'info', 'warn', 'error'].includes(logLevelRaw || '')
  ? (logLevelRaw as 'debug' | 'info' | 'warn' | 'error')
  : 'info'
// The settled data home (bootstrap resolves it before this module loads), else
// the passive home P; the legacy home keeps its legacy log name.
const dataHome = servedHome()
const defaultDataDir = dataHome.dir
const defaultLogFile = path.join(defaultDataDir, homeFileNames(dataHome.legacy).log)
const logFile = process.env.LOG_FILE ?? defaultLogFile
const tmuxServerPidFile =
  readEnv('TMUX_PID_FILE') ||
  path.join(defaultDataDir, 'tmux-server.pid')

const claudeConfigDir =
  process.env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude')
const codexHomeDir =
  process.env.CODEX_HOME || path.join(homeDir, '.codex')

const hostLabel = readEnv('HOST')?.trim() || os.hostname()

// RFC 1123 hostname validation
// Each label: 1-63 chars, alphanumeric + hyphen, no leading/trailing hyphen
const HOSTNAME_REGEX = /^([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9])(\.([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]))*$/

export function isValidHostname(hostname: string): boolean {
  return hostname.length > 0 && hostname.length <= 253 && HOSTNAME_REGEX.test(hostname)
}

const remoteHosts = (readEnv('REMOTE_HOSTS') || '')
  .split(',')
  .map((value) => value.trim())
  .filter((value) => {
    if (!value) return false
    if (!isValidHostname(value)) {
      console.warn(`[kawai] Invalid hostname in KAWAI_REMOTE_HOSTS: "${value}"`)
      return false
    }
    return true
  })

const remotePollMsRaw = Number(readEnv('REMOTE_POLL_MS'))
const remotePollMs = Number.isFinite(remotePollMsRaw) ? remotePollMsRaw : 2000

const remoteTimeoutMsRaw = Number(readEnv('REMOTE_TIMEOUT_MS'))
const remoteTimeoutMs = Number.isFinite(remoteTimeoutMsRaw) ? remoteTimeoutMsRaw : 4000

const remoteStaleMsRaw = Number(readEnv('REMOTE_STALE_MS'))
const remoteStaleMs = Number.isFinite(remoteStaleMsRaw)
  ? remoteStaleMsRaw
  : Math.max(remotePollMs * 3, 15000)

const remoteSshOpts = readEnv('REMOTE_SSH_OPTS') || ''
const remoteAllowControl = readEnv('REMOTE_ALLOW_CONTROL') === 'true'
// Allow attaching to (viewing/interacting with) remote terminals.
// Defaults to true when remoteAllowControl is enabled; can be set independently.
const remoteAllowAttach = isEnvSet('REMOTE_ALLOW_ATTACH')
  ? readEnv('REMOTE_ALLOW_ATTACH') === 'true'
  : remoteAllowControl

// Per-message WebSocket compression. Opt-in only (literal `true`): terminal
// output is escape-sequence-heavy, coalesced frames are fewer and larger, and
// per-frame deflate/inflate CPU sits directly on the keystroke-echo path on
// LAN/Tailscale links where bandwidth is not binding.
const wsPerMessageDeflate = readEnv('WS_DEFLATE') === 'true'

// Pause between consecutive tmux scrollback captures during a log-match pass
// (design D4). Match bursts otherwise monopolize the single-threaded tmux
// server and stall interactive terminal traffic. Clamped to 0–250 ms.
const logMatchYieldMsRaw = Number(readEnv('LOG_MATCH_YIELD_MS'))
const logMatchYieldMs = Number.isFinite(logMatchYieldMsRaw)
  ? Math.min(250, Math.max(0, Math.floor(logMatchYieldMsRaw)))
  : 25

const tmuxTimeoutMsRaw = Number(readEnv('TMUX_TIMEOUT_MS'))
const tmuxTimeoutMs = Number.isFinite(tmuxTimeoutMsRaw) && tmuxTimeoutMsRaw > 0
  ? Math.floor(tmuxTimeoutMsRaw)
  : 3000
const tmuxMutationTimeoutMsRaw = Number(readEnv('TMUX_MUTATION_TIMEOUT_MS'))
const tmuxMutationTimeoutMs = Number.isFinite(tmuxMutationTimeoutMsRaw) && tmuxMutationTimeoutMsRaw > 0
  ? Math.max(Math.floor(tmuxMutationTimeoutMsRaw), tmuxTimeoutMs)
  : Math.max(tmuxTimeoutMs * 5, 15000)

// Bind address for the server. HOSTNAME doubles as the machine name in many
// environments — containers and some CI images auto-export it — so a value
// that merely echoes os.hostname() is treated as ambient and the localhost
// default is kept instead of silently binding away from 127.0.0.1.
function resolveBindHostname(): string {
  const raw = process.env.HOSTNAME
  if (!raw) return '127.0.0.1'
  if (raw === os.hostname()) {
    console.warn(
      `[kawai] Ignoring HOSTNAME="${raw}" — it matches the machine hostname, ` +
        'so it was likely auto-exported by the environment. ' +
        'Binding 127.0.0.1; set HOSTNAME=0.0.0.0 to listen on all interfaces.',
    )
    return '127.0.0.1'
  }
  return raw
}

// Directory the UI pre-fills for new sessions when the browser has no explicit
// Default Project Directory. Overrides the server's working directory, so the
// server can be started from anywhere (e.g. a service unit) while the UI still
// points at the user's workdir. `~` is expanded here because service managers
// pass Environment= values through without shell expansion.
const projectDirRaw = readEnv('PROJECT_DIR')?.trim() || ''
const defaultProjectDir = projectDirRaw ? resolveProjectPath(projectDirRaw) : ''

// Provider environment for chat sessions (see chat/chatProviderEnv.ts), e.g.
// KAWAI_CHAT_ENV="ANTHROPIC_BASE_URL=https://gateway.example/anthropic;ANTHROPIC_MODEL=my-model".
// The Settings override, when set, replaces this at runtime.
const chatProviderEnv = parseChatProviderEnv(readEnv('CHAT_ENV'))

const pasteImageMaxBytesRaw = Number(readEnv('PASTE_IMAGE_MAX_BYTES'))
const pasteImageMaxBytes = Number.isFinite(pasteImageMaxBytesRaw) && pasteImageMaxBytesRaw > 0
  ? Math.floor(pasteImageMaxBytesRaw)
  : 40 * 1024 * 1024

export const config = {
  port: Number(process.env.PORT) || 4040,
  hostname: resolveBindHostname(),
  hostLabel,
  tmuxSession: process.env.TMUX_SESSION || 'kawai',
  /** `TMUX_SESSION` names the managed session, so no legacy rename runs (T1). */
  tmuxSessionOverridden: Boolean(process.env.TMUX_SESSION),
  defaultProjectDir,
  refreshIntervalMs: Number(process.env.REFRESH_INTERVAL_MS) || 2000,
  discoverPrefixes: (process.env.DISCOVER_PREFIXES || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
  pruneWsSessions: process.env.PRUNE_WS_SESSIONS !== 'false',
  // Prefer tmux window names over session names when displaying externally-discovered
  // sessions. Off by default, since window names often auto-rename to the running
  // process under tmux `automatic-rename on`. Enable when each window has a stable,
  // user-chosen name (e.g. one window per project in a shared session).
  preferWindowName: readEnv('PREFER_WINDOW_NAME') === 'true',
  // Preserve ANSI terminal colors by default. The persisted server setting can
  // override this at startup, including ambient NO_COLOR inherited by Kawai.
  terminalColorsEnabled: true,
  // Launch Kawai-created windows with Claude Code fullscreen ("no-flicker")
  // rendering enabled, so its mouse features (click-to-expand, click-to-position
  // cursor, wheel scroll) work in the browser terminal. Set
  // KAWAI_CLAUDE_NO_FLICKER=0 (or =false) to disable.
  claudeNoFlicker:
    readEnv('CLAUDE_NO_FLICKER') !== '0' &&
    readEnv('CLAUDE_NO_FLICKER') !== 'false',
  terminalMode,
  terminalMonitorTargets: process.env.TERMINAL_MONITOR_TARGETS !== 'false',
  // Allow killing external (discovered) sessions from UI
  allowKillExternal: process.env.ALLOW_KILL_EXTERNAL === 'true',
  // TLS config - set both to enable HTTPS
  tlsCert: process.env.TLS_CERT || '',
  tlsKey: process.env.TLS_KEY || '',
  logPollIntervalMs,
  logPollMax,
  rgThreads,
  logMatchWorker,
  logMatchProfile,
  logWatchMode,
  claudeConfigDir,
  codexHomeDir,
  claudeResumeCmd: process.env.CLAUDE_RESUME_CMD || 'claude --resume {sessionId}',
  codexResumeCmd: process.env.CODEX_RESUME_CMD || 'codex resume {sessionId}',
  piResumeCmd: process.env.PI_RESUME_CMD || 'pi --session {logFilePath}',
  enterRefreshDelayMs,
  workingGracePeriodMs,
  historySessionMaxAgeHours,
  excludeProjects,
  skipMatchingPatterns,
  logLevel,
  logFile,
  tmuxServerPidFile,
  remoteHosts,
  remotePollMs,
  remoteTimeoutMs,
  remoteStaleMs,
  remoteSshOpts,
  remoteAllowControl,
  remoteAllowAttach,
  tmuxTimeoutMs,
  tmuxMutationTimeoutMs,
  pasteImageMaxBytes,
  chatProviderEnv,
  wsPerMessageDeflate,
  logMatchYieldMs,
}
