// Provider environment for chat sessions: KEY=VALUE overrides (base URL,
// model names, gateway token) applied only to the Claude Agent SDK processes
// spawned for chat — never to tmux terminal sessions. Seeded from
// KAWAI_CHAT_ENV (read through env.ts); the credential store's entries compose over the seed
// per variable (credentialComposition.ts owns resolution and delivery; the
// helpers here delegate to it). The SDK's `env` option REPLACES the
// subprocess environment rather than merging it, so the merge with
// process.env happens in that one place. Registered credential names are
// withheld from every launch. validateChatProviderEnv stays the legacy
// Settings map's validator, which the upgrade migration reads.
import { deliveryEnv, resolutionEnv, setEnvEntry } from './credentialComposition'
import { registeredSecretNames } from './secretNameRegistry'

export type ChatProviderEnv = Record<string, string>

/** One credential resolution snapshot (provider-credential-store A1, r5):
 * the overrides above the process env and the names whose value the
 * credential store supplies, read together. */
export interface ProviderEnvSnapshot {
  env: ChatProviderEnv
  storeSourced: ReadonlySet<string>
}

/** The legacy Settings validator's bounds, unchanged at that input boundary. */
export const CHAT_PROVIDER_ENV_MAX_ENTRIES = 32
export const CHAT_PROVIDER_ENV_MAX_VALUE_LENGTH = 4096

// The legacy name shape, refusing __proto__ exactly as the store's
// STORE_NAME does (refuse-proto-env-name; credentialStoreAdmissionEquivalence
// pins the two): the prototype accessor's name can never survive a plain copy.
const ENV_NAME = /^(?!__proto__$)[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Validate an untrusted value (a Settings PUT body or stored JSON) as a
 * provider environment. Returns a human-readable refusal instead of dropping
 * bad entries, so the operator sees why their setting was not applied.
 */
export function validateChatProviderEnv(
  value: unknown
): { ok: true; env: ChatProviderEnv } | { ok: false; error: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: 'Provider environment must be an object of NAME: value pairs.' }
  }
  const entries = Object.entries(value)
  if (entries.length > CHAT_PROVIDER_ENV_MAX_ENTRIES) {
    return { ok: false, error: `At most ${CHAT_PROVIDER_ENV_MAX_ENTRIES} variables are allowed.` }
  }
  const env: ChatProviderEnv = {}
  for (const [name, raw] of entries) {
    if (!ENV_NAME.test(name)) {
      return { ok: false, error: `"${name}" is not a valid environment variable name.` }
    }
    if (typeof raw !== 'string') {
      return { ok: false, error: `${name} must be a string.` }
    }
    if (raw.length > CHAT_PROVIDER_ENV_MAX_VALUE_LENGTH) {
      return { ok: false, error: `${name} is longer than ${CHAT_PROVIDER_ENV_MAX_VALUE_LENGTH} characters.` }
    }
    if (raw.includes('\0')) {
      return { ok: false, error: `${name} contains a NUL character.` }
    }
    setEnvEntry(env, name, raw)
  }
  return { ok: true, env }
}

/**
 * Parse KAWAI_CHAT_ENV ("KEY=VALUE;KEY=VALUE"). Values may contain "="
 * (only the first splits). Malformed pairs are skipped with a warning: a typo
 * in a service file must not stop the server from starting. The warning names
 * the entry's position and the defect, never its text: an entry without "="
 * or with an invalid name may be a secret pasted whole (invariant I1 of
 * rename-agentboard-to-kawai). A __proto__ pair is logged by that fixed name.
 */
export function parseChatProviderEnv(raw: string | undefined): ChatProviderEnv {
  const env: ChatProviderEnv = {}
  for (const [index, pair] of (raw ?? '').split(';').entries()) {
    const trimmed = pair.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    const name = eq === -1 ? trimmed : trimmed.slice(0, eq).trim()
    if (eq === -1 || !ENV_NAME.test(name)) {
      if (eq !== -1 && name === '__proto__') console.warn(`[kawai] Ignoring malformed KAWAI_CHAT_ENV entry "${name}": it is not a valid environment variable name.`)
      else console.warn(malformedEntryWarning(index + 1, eq === -1 ? 'no-delimiter' : 'invalid-name'))
      continue
    }
    setEnvEntry(env, name, trimmed.slice(eq + 1).trim())
  }
  return env
}

/** The value-free warning for a skipped KAWAI_CHAT_ENV entry at 1-based `position`. */
export function malformedEntryWarning(position: number, defect: 'no-delimiter' | 'invalid-name'): string {
  const why = defect === 'no-delimiter' ? 'it has no "=" between a name and a value' : 'its name is not a valid environment variable name'
  return `[kawai] Ignoring malformed KAWAI_CHAT_ENV entry ${position}: ${why}.`
}

/** Server env plus overrides — the resolution composition (S3). */
export function effectiveChatEnv(
  providerEnv: ChatProviderEnv
): Record<string, string | undefined> {
  return resolutionEnv(providerEnv)
}

/**
 * The SDK `env` option for a chat spawn: omitted when there are no overrides,
 * so an unconfigured server spawns exactly as before.
 */
export function buildChatOptionsEnv(
  providerEnv: ChatProviderEnv
): Record<string, string | undefined> | undefined {
  return Object.keys(providerEnv).length > 0 ? effectiveChatEnv(providerEnv) : undefined
}

/**
 * The registered catalog names a resolved catalog carries (provider-relay-setup
 * D2): every credential variable named at any parsed catalog layer, in any
 * entry state — collected by `resolveProfileCatalog` before the merge, so
 * removing a provider's entry, dropping it, or (§3) disabling it never stops
 * withholding. Retained names, header variables and store keys join through
 * the registry (secretNameRegistry.ts); this is the catalog's contribution.
 */
export function withheldCredentialNames(catalog: {
  credentialNames: ReadonlySet<string>
}): Set<string> {
  return registeredSecretNames({ catalogNames: catalog.credentialNames })
}

/** A copy of `env` without the withheld names — the delivery composition (S3). */
export function withoutCredentials(
  env: Record<string, string | undefined>,
  names: ReadonlySet<string>
): Record<string, string | undefined> {
  return deliveryEnv(env, names)
}
