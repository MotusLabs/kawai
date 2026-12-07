// env.ts - The one place a legacy AGENTBOARD_* environment name is read
// (rename-agentboard-to-kawai Decision 1, table E). `readEnv('CHAT_ENV')`
// returns `KAWAI_CHAT_ENV` when it is non-empty, else `AGENTBOARD_CHAT_ENV`
// when that is non-empty, else undefined. The first legacy read of a name in
// a process writes one deprecation warning naming both names; the value is
// never written, printed, or logged (I1). The console is used because the
// logger is not set up yet when config.ts loads. Worker threads load their own
// copy of this module but share the process: only the main thread warns, and
// it loads every module a worker reads names in (config.ts, dataHome.ts), so
// each legacy name warns once per process. The follow-up change that drops the
// legacy names removes the fallback here.
import { isMainThread } from 'node:worker_threads'

export const KAWAI_ENV_PREFIX = 'KAWAI_'
export const LEGACY_ENV_PREFIX = 'AGENTBOARD_'

type Env = Record<string, string | undefined>

export interface EnvReader {
  /** The first non-empty of `KAWAI_<name>`, `AGENTBOARD_<name>`; undefined when neither is. */
  read(name: string, env?: Env): string | undefined
  /** Whether either name is defined at all, even as an empty string; reads no value. */
  isSet(name: string, env?: Env): boolean
}

/** The deprecation text for one suffix. It holds both names and nothing else. */
export function legacyEnvWarning(name: string): string {
  return `[kawai] ${LEGACY_ENV_PREFIX}${name} is deprecated; use ${KAWAI_ENV_PREFIX}${name}`
}

/**
 * A reader with its own warn-once memory. `env` and `warn` are resolved at
 * each call, so tests that change `process.env` or spy on `console.warn`
 * see their change.
 */
export function createEnvReader(
  options: { env?: () => Env; warn?: (message: string) => void; mainThread?: boolean } = {},
): EnvReader {
  const warned = new Set<string>()
  const currentEnv = options.env ?? (() => process.env)
  const mainThread = options.mainThread ?? isMainThread
  const warn = options.warn ?? ((message: string) => { if (mainThread) console.warn(message) })
  return {
    read(name, env = currentEnv()) {
      const next = env[`${KAWAI_ENV_PREFIX}${name}`]
      if (next !== undefined && next !== '') return next
      const legacy = env[`${LEGACY_ENV_PREFIX}${name}`]
      if (legacy === undefined || legacy === '') return undefined
      if (!warned.has(name)) {
        warned.add(name)
        warn(legacyEnvWarning(name))
      }
      return legacy
    },
    isSet(name, env = currentEnv()) {
      return env[`${KAWAI_ENV_PREFIX}${name}`] !== undefined
        || env[`${LEGACY_ENV_PREFIX}${name}`] !== undefined
    },
  }
}

let processReader = createEnvReader()

/** Forget which legacy names already warned in this process (tests only). */
export function resetEnvWarnings(): void {
  processReader = createEnvReader()
}

/** `KAWAI_<name>`, else the deprecated `AGENTBOARD_<name>` (warned once per process). */
export function readEnv(name: string, env?: Env): string | undefined {
  return processReader.read(name, env)
}

/** Whether `KAWAI_<name>` or `AGENTBOARD_<name>` is defined, even empty. */
export function isEnvSet(name: string, env?: Env): boolean {
  return processReader.isSet(name, env)
}

/** Both spellings of one suffix, for code that strips or recognizes a variable it does not read. */
export function envNames(name: string): readonly [string, string] {
  return [`${KAWAI_ENV_PREFIX}${name}`, `${LEGACY_ENV_PREFIX}${name}`]
}
