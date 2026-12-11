import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import os from 'node:os'
import path from 'node:path'
import { legacyEnvWarning, resetEnvWarnings } from '../env'

const ORIGINAL_ENV = {
  PORT: process.env.PORT,
  HOSTNAME: process.env.HOSTNAME,
  TMUX_SESSION: process.env.TMUX_SESSION,
  REFRESH_INTERVAL_MS: process.env.REFRESH_INTERVAL_MS,
  DISCOVER_PREFIXES: process.env.DISCOVER_PREFIXES,
  PRUNE_WS_SESSIONS: process.env.PRUNE_WS_SESSIONS,
  TERMINAL_MODE: process.env.TERMINAL_MODE,
  TERMINAL_MONITOR_TARGETS: process.env.TERMINAL_MONITOR_TARGETS,
  TLS_CERT: process.env.TLS_CERT,
  TLS_KEY: process.env.TLS_KEY,
  KAWAI_LOG_POLL_MS: process.env.KAWAI_LOG_POLL_MS,
  KAWAI_LOG_POLL_MAX: process.env.KAWAI_LOG_POLL_MAX,
  KAWAI_RG_THREADS: process.env.KAWAI_RG_THREADS,
  KAWAI_LOG_MATCH_WORKER: process.env.KAWAI_LOG_MATCH_WORKER,
  KAWAI_LOG_MATCH_PROFILE: process.env.KAWAI_LOG_MATCH_PROFILE,
  KAWAI_LOG_WATCH_MODE: process.env.KAWAI_LOG_WATCH_MODE,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
  CLAUDE_RESUME_CMD: process.env.CLAUDE_RESUME_CMD,
  CODEX_RESUME_CMD: process.env.CODEX_RESUME_CMD,
  PI_RESUME_CMD: process.env.PI_RESUME_CMD,
  KAWAI_HOST: process.env.KAWAI_HOST,
  KAWAI_REMOTE_HOSTS: process.env.KAWAI_REMOTE_HOSTS,
  KAWAI_REMOTE_POLL_MS: process.env.KAWAI_REMOTE_POLL_MS,
  KAWAI_REMOTE_TIMEOUT_MS: process.env.KAWAI_REMOTE_TIMEOUT_MS,
  KAWAI_REMOTE_STALE_MS: process.env.KAWAI_REMOTE_STALE_MS,
  KAWAI_REMOTE_SSH_OPTS: process.env.KAWAI_REMOTE_SSH_OPTS,
  KAWAI_REMOTE_ALLOW_CONTROL: process.env.KAWAI_REMOTE_ALLOW_CONTROL,
  KAWAI_TMUX_TIMEOUT_MS: process.env.KAWAI_TMUX_TIMEOUT_MS,
  KAWAI_TMUX_MUTATION_TIMEOUT_MS: process.env.KAWAI_TMUX_MUTATION_TIMEOUT_MS,
  KAWAI_PASTE_IMAGE_MAX_BYTES: process.env.KAWAI_PASTE_IMAGE_MAX_BYTES,
  KAWAI_PROJECT_DIR: process.env.KAWAI_PROJECT_DIR,
  KAWAI_CHAT_ENV: process.env.KAWAI_CHAT_ENV,
  KAWAI_WS_DEFLATE: process.env.KAWAI_WS_DEFLATE,
  KAWAI_LOG_MATCH_YIELD_MS: process.env.KAWAI_LOG_MATCH_YIELD_MS,
}

// Every KAWAI_/AGENTBOARD_ name present at load, so a test's legacy or new
// spelling is put back (or removed) whatever the listed keys are.
const PREFIXED_AT_LOAD = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => key.startsWith('KAWAI_') || key.startsWith('AGENTBOARD_')),
)

function restoreEnv() {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  for (const key of Object.keys(process.env)) {
    if ((key.startsWith('KAWAI_') || key.startsWith('AGENTBOARD_')) && !(key in PREFIXED_AT_LOAD)) {
      delete process.env[key]
    }
  }
  for (const [key, value] of Object.entries(PREFIXED_AT_LOAD)) process.env[key] = value
  resetEnvWarnings()
}

async function loadConfig(tag: string) {
  const modulePath = `../config?${tag}`
  const module = await import(modulePath)
  return module.config as {
    port: number
    hostname: string
    tmuxSession: string
    tmuxSessionOverridden: boolean
    refreshIntervalMs: number
    discoverPrefixes: string[]
    pruneWsSessions: boolean
    terminalMode: string
    terminalMonitorTargets: boolean
    terminalColorsEnabled: boolean
    tlsCert: string
    tlsKey: string
    logPollIntervalMs: number
    logPollMax: number
    rgThreads: number
    logMatchWorker: boolean
    logMatchProfile: boolean
    logWatchMode: 'watch' | 'poll'
    claudeConfigDir: string
    codexHomeDir: string
    claudeResumeCmd: string
    codexResumeCmd: string
    piResumeCmd: string
    hostLabel: string
    remoteHosts: string[]
    remotePollMs: number
    remoteTimeoutMs: number
    remoteStaleMs: number
    remoteSshOpts: string
    remoteAllowControl: boolean
    remoteAllowAttach: boolean
    skipMatchingPatterns: string[]
    tmuxTimeoutMs: number
    tmuxMutationTimeoutMs: number
    pasteImageMaxBytes: number
    defaultProjectDir: string
    chatProviderEnv: Record<string, string>
    wsDeflate: 'large' | 'all' | 'off'
    logMatchYieldMs: number
  }
}

afterEach(() => {
  restoreEnv()
})

describe('config', () => {
  test('uses defaults when env is unset', async () => {
    for (const key of Object.keys(ORIGINAL_ENV)) {
      delete process.env[key]
      if (key.startsWith('KAWAI_')) delete process.env[`AGENTBOARD_${key.slice('KAWAI_'.length)}`]
    }

    const config = await loadConfig('defaults')
    expect(config.port).toBe(4040)
    expect(config.hostname).toBe('127.0.0.1')
    expect(config.tmuxSession).toBe('kawai')
    expect(config.tmuxSessionOverridden).toBe(false)
    expect(config.refreshIntervalMs).toBe(2000)
    expect(config.discoverPrefixes).toEqual([])
    expect(config.pruneWsSessions).toBe(true)
    expect(config.terminalMode).toBe('pty')
    expect(config.terminalMonitorTargets).toBe(true)
    expect(config.terminalColorsEnabled).toBe(true)
    expect(config.tlsCert).toBe('')
    expect(config.tlsKey).toBe('')
    expect(config.logPollIntervalMs).toBe(5000)
    expect(config.logPollMax).toBe(25)
    expect(config.rgThreads).toBe(1)
    expect(config.logMatchWorker).toBe(true)
    expect(config.logMatchProfile).toBe(false)
    expect(config.logWatchMode).toBe('watch')
    expect(config.claudeResumeCmd).toBe('claude --resume {sessionId}')
    expect(config.codexResumeCmd).toBe('codex resume {sessionId}')
    expect(config.piResumeCmd).toBe('pi --session {logFilePath}')
    expect(config.hostLabel).toBe(os.hostname())
    expect(config.remoteHosts).toEqual([])
    expect(config.remotePollMs).toBe(2000)
    expect(config.remoteTimeoutMs).toBe(4000)
    expect(config.remoteStaleMs).toBe(15000)
    expect(config.remoteSshOpts).toBe('')
    expect(config.remoteAllowControl).toBe(false)
    expect(config.tmuxTimeoutMs).toBe(3000)
    expect(config.tmuxMutationTimeoutMs).toBe(15000)
    expect(config.pasteImageMaxBytes).toBe(40 * 1024 * 1024)
    expect(config.defaultProjectDir).toBe('')
  })

  test('parses env overrides and trims discover prefixes', async () => {
    process.env.PORT = '9090'
    process.env.HOSTNAME = '127.0.0.1'
    process.env.TMUX_SESSION = 'demo'
    process.env.REFRESH_INTERVAL_MS = '3000'
    process.env.DISCOVER_PREFIXES = ' alpha, beta ,,gamma '
    process.env.PRUNE_WS_SESSIONS = 'false'
    process.env.TERMINAL_MODE = 'pipe-pane'
    process.env.TERMINAL_MONITOR_TARGETS = 'false'
    process.env.TLS_CERT = '/tmp/cert.pem'
    process.env.TLS_KEY = '/tmp/key.pem'
    process.env.KAWAI_LOG_POLL_MS = '7000'
    process.env.KAWAI_LOG_POLL_MAX = '123'
    process.env.KAWAI_RG_THREADS = '4'
    process.env.KAWAI_LOG_MATCH_WORKER = 'false'
    process.env.KAWAI_LOG_MATCH_PROFILE = 'true'
    process.env.KAWAI_LOG_WATCH_MODE = 'poll'
    process.env.CLAUDE_CONFIG_DIR = '/tmp/claude'
    process.env.CODEX_HOME = '/tmp/codex'
    process.env.CLAUDE_RESUME_CMD = 'claude --resume={sessionId}'
    process.env.CODEX_RESUME_CMD = 'codex --resume={sessionId}'
    process.env.PI_RESUME_CMD = 'pi --session={logFilePath}'
    process.env.KAWAI_HOST = 'blade'
    process.env.KAWAI_REMOTE_HOSTS = 'mba,carbon,worm'
    process.env.KAWAI_REMOTE_POLL_MS = '12000'
    process.env.KAWAI_REMOTE_TIMEOUT_MS = '9000'
    process.env.KAWAI_REMOTE_STALE_MS = '50000'
    process.env.KAWAI_REMOTE_SSH_OPTS = '-o StrictHostKeyChecking=accept-new'
    process.env.KAWAI_REMOTE_ALLOW_CONTROL = 'true'
    process.env.KAWAI_TMUX_TIMEOUT_MS = '4500'
    process.env.KAWAI_TMUX_MUTATION_TIMEOUT_MS = '12000'
    process.env.KAWAI_PASTE_IMAGE_MAX_BYTES = '4096'

    const config = await loadConfig('overrides')
    expect(config.port).toBe(9090)
    expect(config.hostname).toBe('127.0.0.1')
    expect(config.tmuxSession).toBe('demo')
    expect(config.tmuxSessionOverridden).toBe(true)
    expect(config.refreshIntervalMs).toBe(3000)
    expect(config.discoverPrefixes).toEqual(['alpha', 'beta', 'gamma'])
    expect(config.pruneWsSessions).toBe(false)
    expect(config.terminalMode).toBe('pipe-pane')
    expect(config.terminalMonitorTargets).toBe(false)
    expect(config.tlsCert).toBe('/tmp/cert.pem')
    expect(config.tlsKey).toBe('/tmp/key.pem')
    expect(config.logPollIntervalMs).toBe(7000)
    expect(config.logPollMax).toBe(123)
    expect(config.rgThreads).toBe(4)
    expect(config.logMatchWorker).toBe(false)
    expect(config.logMatchProfile).toBe(true)
    expect(config.logWatchMode).toBe('poll')
    expect(config.claudeConfigDir).toBe('/tmp/claude')
    expect(config.codexHomeDir).toBe('/tmp/codex')
    expect(config.claudeResumeCmd).toBe('claude --resume={sessionId}')
    expect(config.codexResumeCmd).toBe('codex --resume={sessionId}')
    expect(config.piResumeCmd).toBe('pi --session={logFilePath}')
    expect(config.hostLabel).toBe('blade')
    expect(config.remoteHosts).toEqual(['mba', 'carbon', 'worm'])
    expect(config.remotePollMs).toBe(12000)
    expect(config.remoteTimeoutMs).toBe(9000)
    expect(config.remoteStaleMs).toBe(50000)
    expect(config.remoteSshOpts).toBe('-o StrictHostKeyChecking=accept-new')
    expect(config.remoteAllowControl).toBe(true)
    expect(config.tmuxTimeoutMs).toBe(4500)
    expect(config.tmuxMutationTimeoutMs).toBe(12000)
    expect(config.pasteImageMaxBytes).toBe(4096)
  })

  test('ignores ambient HOSTNAME that echoes the machine hostname', async () => {
    process.env.HOSTNAME = os.hostname()
    delete process.env.KAWAI_REMOTE_HOSTS
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const config = await loadConfig('ambient-hostname')
      expect(config.hostname).toBe('127.0.0.1')
      expect(warnSpy).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('treats empty HOSTNAME as unset', async () => {
    process.env.HOSTNAME = ''

    const config = await loadConfig('empty-hostname')
    expect(config.hostname).toBe('127.0.0.1')
  })

  test('C7–C10: the effective WS_DEFLATE value selects off, all, or the large default', async () => {
    delete process.env.AGENTBOARD_WS_DEFLATE
    for (const [id, value, expected] of [
      ['C7', 'false', 'off'], ['C8', 'true', 'all'],
      ['C9', '', 'large'], ['C9', 'TRUE', 'large'], ['C9', '1', 'large'],
      ['C9', ' false', 'large'], ['C10', undefined, 'large'],
    ] as const) {
      if (value === undefined) delete process.env.KAWAI_WS_DEFLATE
      else process.env.KAWAI_WS_DEFLATE = value
      expect((await loadConfig(`deflate-${id}-${value}`)).wsDeflate, id).toBe(expected)
    }
  })

  test('logMatchYieldMs defaults to 25 and clamps to 0-250', async () => {
    delete process.env.KAWAI_LOG_MATCH_YIELD_MS
    expect((await loadConfig('yield-default')).logMatchYieldMs).toBe(25)

    process.env.KAWAI_LOG_MATCH_YIELD_MS = '0'
    expect((await loadConfig('yield-zero')).logMatchYieldMs).toBe(0)

    process.env.KAWAI_LOG_MATCH_YIELD_MS = '80'
    expect((await loadConfig('yield-80')).logMatchYieldMs).toBe(80)

    process.env.KAWAI_LOG_MATCH_YIELD_MS = '9999'
    expect((await loadConfig('yield-high')).logMatchYieldMs).toBe(250)

    process.env.KAWAI_LOG_MATCH_YIELD_MS = '-5'
    expect((await loadConfig('yield-negative')).logMatchYieldMs).toBe(0)

    process.env.KAWAI_LOG_MATCH_YIELD_MS = 'junk'
    expect((await loadConfig('yield-junk')).logMatchYieldMs).toBe(25)
  })

  test('honors deliberately set HOSTNAME values', async () => {
    process.env.HOSTNAME = '0.0.0.0'
    delete process.env.KAWAI_REMOTE_HOSTS
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const config = await loadConfig('deliberate-hostname')
      expect(config.hostname).toBe('0.0.0.0')
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('keeps honoring HOSTNAME=localhost', async () => {
    process.env.HOSTNAME = 'localhost'

    const config = await loadConfig('localhost-hostname')
    expect(config.hostname).toBe('localhost')
  })

  test('defaults to watch mode for invalid KAWAI_LOG_WATCH_MODE', async () => {
    process.env.KAWAI_LOG_WATCH_MODE = 'invalid'

    const config = await loadConfig('invalid-watch-mode')
    expect(config.logWatchMode).toBe('watch')
  })

  test('falls back to default paste image cap for invalid values', async () => {
    process.env.KAWAI_PASTE_IMAGE_MAX_BYTES = '0'
    expect((await loadConfig('paste-zero')).pasteImageMaxBytes).toBe(40 * 1024 * 1024)

    process.env.KAWAI_PASTE_IMAGE_MAX_BYTES = '-1'
    expect((await loadConfig('paste-negative')).pasteImageMaxBytes).toBe(40 * 1024 * 1024)

    process.env.KAWAI_PASTE_IMAGE_MAX_BYTES = 'lots'
    expect((await loadConfig('paste-nan')).pasteImageMaxBytes).toBe(40 * 1024 * 1024)

    process.env.KAWAI_PASTE_IMAGE_MAX_BYTES = '1024.9'
    expect((await loadConfig('paste-fractional')).pasteImageMaxBytes).toBe(1024)
  })

  test('resolves KAWAI_PROJECT_DIR to an absolute path', async () => {
    process.env.KAWAI_PROJECT_DIR = '  /srv/work/projects  '

    const config = await loadConfig('project-dir-absolute')
    expect(config.defaultProjectDir).toBe('/srv/work/projects')
  })

  test('expands a leading ~ in KAWAI_PROJECT_DIR', async () => {
    const home = process.env.HOME || process.env.USERPROFILE || ''
    process.env.KAWAI_PROJECT_DIR = '~/work'

    const config = await loadConfig('project-dir-tilde')
    expect(config.defaultProjectDir).toBe(path.join(home, 'work'))
  })

  test('treats a blank KAWAI_PROJECT_DIR as unset', async () => {
    process.env.KAWAI_PROJECT_DIR = '   '

    const config = await loadConfig('project-dir-blank')
    expect(config.defaultProjectDir).toBe('')
  })

  test('chatProviderEnv is empty when KAWAI_CHAT_ENV is unset', async () => {
    delete process.env.KAWAI_CHAT_ENV
    expect((await loadConfig('chat-env-unset')).chatProviderEnv).toEqual({})
  })

  test('parses KAWAI_CHAT_ENV into chatProviderEnv', async () => {
    process.env.KAWAI_CHAT_ENV =
      'ANTHROPIC_BASE_URL=https://gw.example/anthropic;ANTHROPIC_MODEL=gw-pro'
    expect((await loadConfig('chat-env-set')).chatProviderEnv).toEqual({
      ANTHROPIC_BASE_URL: 'https://gw.example/anthropic',
      ANTHROPIC_MODEL: 'gw-pro',
    })
  })
})

// Table E through the real config.ts module load (tasks 1.2, 1.7): one
// legacy case per kind of setting, the precedence row E4, and the secrecy
// failure path of property PE.
describe('config legacy AGENTBOARD_ names', () => {
  function captureWarnings() {
    const warnings: string[] = []
    const spy = spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    })
    return { warnings, restore: () => spy.mockRestore() }
  }

  test('a legacy numeric setting is used and warned once without its value (E2, E8)', async () => {
    delete process.env.KAWAI_LOG_POLL_MS
    process.env.AGENTBOARD_LOG_POLL_MS = '7321'
    const { warnings, restore } = captureWarnings()
    try {
      expect((await loadConfig('legacy-numeric-1')).logPollIntervalMs).toBe(7321)
      expect((await loadConfig('legacy-numeric-2')).logPollIntervalMs).toBe(7321)
    } finally {
      restore()
    }
    expect(warnings.filter((w) => w.includes('AGENTBOARD_LOG_POLL_MS'))).toEqual([legacyEnvWarning('LOG_POLL_MS')])
    expect(warnings.join('\n')).not.toContain('7321')
  })

  test('a legacy boolean setting is used (E2)', async () => {
    delete process.env.KAWAI_REMOTE_ALLOW_CONTROL
    process.env.AGENTBOARD_REMOTE_ALLOW_CONTROL = 'true'
    const { restore } = captureWarnings()
    try {
      const config = await loadConfig('legacy-boolean')
      expect(config.remoteAllowControl).toBe(true)
      expect(config.remoteAllowAttach).toBe(true)
    } finally {
      restore()
    }
  })

  // @covers: runtime-naming › Operator environment variables use the KAWAI_ prefix › New name configures the server
  test('KAWAI_REMOTE_HOSTS configures the remote hosts with no warning (E1)', async () => {
    process.env.KAWAI_REMOTE_HOSTS = 'host-a'
    process.env.AGENTBOARD_REMOTE_HOSTS = 'host-legacy'
    const { warnings, restore } = captureWarnings()
    try {
      expect((await loadConfig('new-list')).remoteHosts).toEqual(['host-a'])
    } finally {
      restore()
    }
    expect(warnings.filter((w) => w.includes('REMOTE_HOSTS'))).toEqual([])
  })

  test('a legacy list setting reaches the remote hosts (E2, checkpoint 1.7)', async () => {
    delete process.env.KAWAI_REMOTE_HOSTS
    process.env.AGENTBOARD_REMOTE_HOSTS = 'host-a'
    const { warnings, restore } = captureWarnings()
    try {
      expect((await loadConfig('legacy-list')).remoteHosts).toEqual(['host-a'])
    } finally {
      restore()
    }
    expect(warnings.filter((w) => w.includes('REMOTE_HOSTS'))).toEqual([legacyEnvWarning('REMOTE_HOSTS')])
  })

  // @covers: runtime-naming › Operator environment variables use the KAWAI_ prefix › New name wins over legacy name
  // @covers: terminal-streaming › WebSocket compression applies to large non-terminal messages › Compression enabled explicitly
  test('KAWAI_WS_DEFLATE=true wins over AGENTBOARD_WS_DEFLATE=false (E4)', async () => {
    process.env.KAWAI_WS_DEFLATE = 'true'
    process.env.AGENTBOARD_WS_DEFLATE = 'false'
    const { warnings, restore } = captureWarnings()
    try {
      expect((await loadConfig('ws-deflate-precedence')).wsDeflate).toBe('all')
    } finally {
      restore()
    }
    expect(warnings.filter((w) => w.includes('WS_DEFLATE'))).toEqual([])
  })

  // @covers: runtime-naming › Operator environment variables use the KAWAI_ prefix › Legacy name still configures the server
  // @covers: runtime-naming › Legacy environment names log a deprecation warning › Secrets are not logged
  test('a secret-shaped legacy AGENTBOARD_CHAT_ENV configures chat and never reaches the console (PE)', async () => {
    delete process.env.KAWAI_CHAT_ENV
    const secret = 'sk-ant-legacy-secret-9f2c'
    process.env.AGENTBOARD_CHAT_ENV = `ANTHROPIC_API_KEY=${secret};ANTHROPIC_MODEL=legacy-model`
    const { warnings, restore } = captureWarnings()
    try {
      expect((await loadConfig('legacy-chat-env')).chatProviderEnv).toEqual({
        ANTHROPIC_API_KEY: secret,
        ANTHROPIC_MODEL: 'legacy-model',
      })
    } finally {
      restore()
    }
    expect(warnings).toContain(legacyEnvWarning('CHAT_ENV'))
    expect(warnings.join('\n')).not.toContain(secret)
    expect(warnings.join('\n')).not.toContain('legacy-model')
  })

  test('an empty skip-pattern override under either name still disables skip matching', async () => {
    delete process.env.KAWAI_SKIP_MATCHING_PATTERNS
    process.env.AGENTBOARD_SKIP_MATCHING_PATTERNS = ''
    expect((await loadConfig('skip-empty-legacy')).skipMatchingPatterns).toEqual([])
    delete process.env.AGENTBOARD_SKIP_MATCHING_PATTERNS
    process.env.KAWAI_SKIP_MATCHING_PATTERNS = ''
    expect((await loadConfig('skip-empty-new')).skipMatchingPatterns).toEqual([])
    process.env.KAWAI_SKIP_MATCHING_PATTERNS = '/a/*'
    expect((await loadConfig('skip-set-new')).skipMatchingPatterns).toEqual(['/a/*'])
  })

  test('an empty remote-attach override keeps attach off even with control on', async () => {
    process.env.KAWAI_REMOTE_ALLOW_CONTROL = 'true'
    process.env.KAWAI_REMOTE_ALLOW_ATTACH = ''
    expect((await loadConfig('attach-empty')).remoteAllowAttach).toBe(false)
  })
})
