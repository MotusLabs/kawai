// Per-file temporary directories for the runner-provided variables (design
// D3, checkpoint-1 decision D-a): scripts/test-runner.ts passes this preload
// to every `bun test` child with --preload, and it runs before each test
// file's code. It creates a fresh directory beneath the parent runner's run
// root and points the five variables at it, so parallel files — and
// successive files on one reused worker — never share runner-provided paths.
// HOME joins them so nothing under the runner reads the real ~/.kawai,
// ~/.agentboard, or ~/.claude (a user-level routing rule there once broke
// clean-master runs).
//
// The preload then removes the launching shell's provider variables from
// process.env, so a local run sees what CI sees (CI exports none; an ambient
// ANTHROPIC_BASE_URL once made the host-login worker look supported to tests
// that expect it unsupported, and an ambient key reaches env-comparing
// output): every ANTHROPIC_* and OPENROUTER_* name, the exact names
// OPENAI_API_KEY, OPENAI_BASE_URL, KAWAI_CHAT_ENV and its legacy name
// AGENTBOARD_CHAT_ENV, and every
// credential or env name the shipped provider catalog
// (config/providers.default.json) declares outside those families. The
// removal goes by name only — no value is read or printed — and runs before
// the file's code, so a test file may set any of these variables itself and
// keeps its own value. It reaches process.env, which every spawn that passes
// an env reads; a Bun.spawn with no `env` option gives its child the
// process's startup environment, which no preload can change.
//
// Everything else passes through unchanged, the transport variables
// (HTTPS_PROXY, HTTP_PROXY, NO_PROXY, NODE_TLS_REJECT_UNAUTHORIZED,
// NODE_EXTRA_CA_CERTS) included. A bare `bun test` (no runner) has no
// KAWAI_TEST_RUN_ROOT: it removes nothing and keeps the old shared-process
// mode.
import fs from 'node:fs'
import path from 'node:path'

// Every variable of these families selects or authenticates a model
// provider, whether or not any list names it.
const PROVIDER_ENV_PREFIXES = ['ANTHROPIC_', 'OPENROUTER_']

// Provider variables outside those families. The catalog's declared names
// are listed here rather than read at startup: the hook and runner fixtures
// copy this preload alone into repositories that have no catalog.
// scripts/__tests__/testPreloadProviderEnv.test.ts reads the shipped catalog
// and fails when it declares a name this file leaves in place, so a catalog
// that adds or drops one updates the list in the same change.
const PROVIDER_ENV_NAMES = [
  // Codex authority names (CODEX_FAMILY_NAMES in the agent-runtime package).
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  // The server's own chat-env seed carries credentials and routing.
  'KAWAI_CHAT_ENV',
  // Its deprecated name, still read by the server (env.ts).
  'AGENTBOARD_CHAT_ENV',
  // config/providers.default.json: provider "zai". Its other declared names
  // (the routing and model maps, the OpenRouter keys) carry the prefixes.
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
]

// Deletes the provider variables from process.env, by name.
function removeProviderEnv(): void {
  for (const name of Object.keys(process.env)) {
    if (PROVIDER_ENV_NAMES.includes(name) || PROVIDER_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))) {
      delete process.env[name]
    }
  }
}

const runRoot = process.env.KAWAI_TEST_RUN_ROOT

if (runRoot) {
  const fileRoot = fs.mkdtempSync(path.join(runRoot, 'file-'))
  const homeDir = path.join(fileRoot, 'home')
  const claudeDir = path.join(fileRoot, 'claude')
  const codexDir = path.join(fileRoot, 'codex')
  fs.mkdirSync(homeDir, { recursive: true })
  fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true })
  fs.mkdirSync(path.join(codexDir, 'sessions'), { recursive: true })
  process.env.HOME = homeDir
  process.env.CLAUDE_CONFIG_DIR = claudeDir
  process.env.CODEX_HOME = codexDir
  process.env.LOG_FILE = path.join(fileRoot, 'kawai.log')
  process.env.KAWAI_DB_PATH = path.join(fileRoot, 'kawai.db')
  removeProviderEnv()
}
