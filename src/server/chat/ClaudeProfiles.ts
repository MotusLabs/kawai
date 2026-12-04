// Launch configuration for chat sessions, resolved from the layered profile
// catalog (see profileCatalog.ts). Resolution copies inherited/global settings
// and never changes process.env. Every variable the catalog names as a
// credential is withheld from every launch; a credentialed provider's session
// receives its own token as ANTHROPIC_AUTH_TOKEN instead (openrouter-provider
// D3), and a provider's bound headers as ANTHROPIC_CUSTOM_HEADERS, in the
// process env only (relay-headers H3).
import fs from 'node:fs'
import os from 'node:os'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeProfileMetadata } from '../../shared/chat'
import {
  effectiveChatEnv,
  withheldCredentialNames,
  withoutCredentials,
  type ChatProviderEnv,
} from './chatProviderEnv'
import { resolutionEnv, setEnvEntry } from './credentialComposition'
import { catalogRegisteredNames, RegisteredNameRefusal, StoreTransportRefusal, type RegistryContext } from './secretNameRegistry'
import { CODEX_PROVIDER_LABEL, resolveCodexHome, type CodexLaunchConfiguration } from './codexProfiles'
import {
  PROFILE_CONTROLLED_ENV,
  resolveProfileCatalog,
  type CatalogProfile,
  type ProfileCatalogContext,
} from './profileCatalog'

export { PROFILE_CONTROLLED_ENV } from './profileCatalog'
export type { CodexLaunchConfiguration } from './codexProfiles'
export type { ProfileCatalogContext } from './profileCatalog'

export type ClaudeLaunchConfiguration = Pick<Options, 'env' | 'model' | 'settings'> & {
  /** Operator-trusted wrapper launched in place of the standard binary. */
  executable?: string
  /** The runtime discriminant (design D4); always `claude` here. */
  runtime: 'claude'
}

/** What one profile resolves to: the Claude SDK launch or the Codex launch. */
export type ChatLaunchConfiguration = ClaudeLaunchConfiguration | CodexLaunchConfiguration

/** Public catalog view: picker metadata plus per-file validation failures. */
export interface ClaudeProfileCatalogView {
  profiles: ClaudeProfileMetadata[]
  /** Catalog file failures; the rest of the catalog remains usable. */
  errors: string[]
}

/**
 * Catalog identifiers, labels, providers, and runtimes for a project path —
 * the only fields that may cross the client boundary — together with catalog
 * file failures, so invalid files are reported instead of silently skipped.
 * Catalog order (D13): the provider holding `default` first, then providers
 * in file order, each with its models in order — so `default` always leads
 * the list — then Codex entries in file order, each its own home-derived
 * provider under the fixed Codex label (R2).
 */
export function claudeProfileCatalog(
  ctx: ProfileCatalogContext = {}
): ClaudeProfileCatalogView {
  const { profiles, providers, errors } = resolveProfileCatalog(ctx)
  const metadata: ClaudeProfileCatalogView['profiles'] = []
  for (const [providerId, provider] of providers) {
    for (const modelKey of provider.models) {
      const profile = profiles.get(modelKey)
      if (!profile) continue
      metadata.push({ id: modelKey, label: profile.label, providerId, providerLabel: provider.label, runtime: 'claude' })
    }
  }
  for (const [id, profile] of profiles) {
    if (profile.runtime !== 'codex') continue
    metadata.push({ id, label: profile.label, providerId: profile.providerId, providerLabel: CODEX_PROVIDER_LABEL, runtime: 'codex' })
  }
  return { profiles: metadata, errors }
}

/** Identifier/label list only; see claudeProfileCatalog for the full view. */
export function claudeProfileMetadata(
  ctx: ProfileCatalogContext = {}
): ClaudeProfileMetadata[] {
  return claudeProfileCatalog(ctx).profiles
}

/** No store-sourced names: a resolution without a credential snapshot. */
const NO_NAMES: ReadonlySet<string> = new Set()

/**
 * The registered secret names at `ctx`'s catalog (provider-relay-setup D2):
 * the set every launch withholds — parsed-layer catalog names in any entry
 * state, plus the credential store's secret-source keys and the persisted
 * retained names when a registry context is supplied. The Codex
 * launch path reads it here, since its configuration carries no env.
 */
export function withheldCredentialNamesAt(
  ctx: ProfileCatalogContext = {},
  retainedNamesDb?: RegistryContext
): Set<string> {
  return catalogRegisteredNames(retainedNamesDb, resolveProfileCatalog(ctx))
}

export function resolveClaudeProfile(
  id: string = 'default',
  globalEnv: ChatProviderEnv = {},
  ctx: ProfileCatalogContext = {},
  onCatalogErrors?: (errors: string[]) => void,
  retainedNamesDb?: RegistryContext,
  storeSourced: ReadonlySet<string> = NO_NAMES
): ChatLaunchConfiguration {
  return resolveClaudeProfileDetail(id, globalEnv, ctx, onCatalogErrors, retainedNamesDb, storeSourced).launch
}

/** One resolution with the facts a spawn composes over (mimo-million-token-context D3). */
export interface ResolvedClaudeProfile {
  launch: ChatLaunchConfiguration
  /** The catalog entry the launch resolved from. */
  profile: CatalogProfile
  /** This resolution's registered-name set; empty for a Codex entry, which withholds elsewhere. */
  registered: ReadonlySet<string>
}

/**
 * resolveClaudeProfile with its catalog entry and the registered-name set it
 * derived, so the spawn checks its own composed names against the very set
 * this launch was filtered by — read once, never re-derived or extended.
 */
export function resolveClaudeProfileDetail(
  id: string = 'default',
  globalEnv: ChatProviderEnv = {},
  ctx: ProfileCatalogContext = {},
  onCatalogErrors?: (errors: string[]) => void,
  retainedNamesDb?: RegistryContext,
  /** The names whose override value the credential store supplies, from the
   * same snapshot as globalEnv (provider-credential-store A1, r5). */
  storeSourced: ReadonlySet<string> = NO_NAMES
): ResolvedClaudeProfile {
  const catalog = resolveProfileCatalog(ctx)
  // A failed file skips silently otherwise; report it (the rest resolves).
  if (catalog.errors.length > 0) onCatalogErrors?.(catalog.errors)
  const profile = catalog.profiles.get(id)
  if (!profile) {
    throw new Error(`Unknown Claude profile "${id}". Restore its catalog file entry before resuming.`)
  }
  // Codex entries (design D4) resolve to the launch the app-server spawn
  // needs: the home resolved exactly as the catalog's own home-provider id
  // is (R2), so stamp and provider id can never disagree. Codex entries
  // carry no catalog env — configuration travels as `-c` overrides. They
  // never touch credentials: withholding (D3) covers every launch — the
  // Codex spawn drops withheldCredentialNamesAt's set in codexSpawnEnv,
  // alongside the ANTHROPIC_*/CLAUDE_CODE_* variables.
  if (profile.runtime === 'codex') {
    return { profile, registered: new Set(), launch: {
      runtime: 'codex',
      codexHome: resolveCodexHome(
        { codexHome: profile.codexHome },
        {
          CODEX_HOME: ctx.serverCodexHome ?? process.env.CODEX_HOME,
          HOME: ctx.homeDir ?? process.env.HOME ?? os.homedir(),
        },
      ),
      network: profile.network ?? true,
      ...(profile.model !== undefined ? { model: profile.model } : {}),
    } }
  }
  // The registered-name set (provider-relay-setup D2): parsed-layer catalog
  // names plus the retained names, observed and persisted per launch when a
  // store is supplied — a name seen here survives its entry's later removal.
  const registered = catalogRegisteredNames(retainedNamesDb, catalog)
  const serverEnv = effectiveChatEnv(globalEnv)
  // Every launch passes an explicit, filtered environment (openrouter-provider
  // D3): never a bare inheritance of process.env, so the catalog-named
  // credentials stay out of default and executable-backed launches too. The
  // filter runs before every branch's own operations (table W).
  const base = withoutCredentials(serverEnv, registered)
  return { profile, registered, launch: buildClaudeLaunch(profile, base, serverEnv, registered, storeSourced) }
}

/**
 * The overlay entries a launch may copy (table W rows 2/8): a registered
 * name never re-enters under its own name through a profile's env — the key
 * is dropped, not refused, because the overlay adds nothing the launch
 * needs. On the named-profile branches the controlled refusal below already
 * dominates every possible entry (a parsed catalog's env keys are all
 * profile-controlled), so this helper is load-bearing on the wrapper branch.
 */
function withoutRegistered(env: Record<string, string>, registered: ReadonlySet<string>): Record<string, string> {
  if (registered.size === 0) return env
  const filtered: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (!registered.has(name)) setEnvEntry(filtered, name, value)
  }
  return filtered
}

/**
 * The launch configuration for one resolved Claude catalog profile
 * (openrouter-provider D3): an explicit env always, the provider's own token
 * injected for credentialed profiles, and — for every launch that receives a
 * token — the base URL and transport variables pinned in both the env and the
 * flag-layer settings.env, so no user or project Claude settings file can
 * redirect or intercept the key. Exported for tests; resolveClaudeProfile is
 * the only production caller.
 */
export function buildClaudeLaunch(
  profile: CatalogProfile,
  base: Record<string, string | undefined>,
  serverEnv: Record<string, string | undefined>,
  registered: ReadonlySet<string>,
  storeSourced: ReadonlySet<string> = NO_NAMES
): ClaudeLaunchConfiguration {
  // The provider's own token, read before the names are withheld (D3/D4).
  const credential = profile.authTokenEnv !== undefined
    ? { ANTHROPIC_AUTH_TOKEN: serverEnv[profile.authTokenEnv] ?? '', ...BLANK_OTHER_CREDENTIALS }
    : undefined
  // A provider binding headers is credential-bearing (relay-headers H4): it
  // takes the pinned branch below even without a token.
  const bearing = credential !== undefined || profile.headers !== undefined
  const hasOverrides =
    Object.keys(profile.env).length > 0 || profile.model !== undefined || profile.executable !== undefined
  // A file entry that sets nothing inherits the (filtered) global environment.
  if (!hasOverrides && !bearing) {
    return { env: base, runtime: 'claude' }
  }
  if (profile.executable) {
    // The wrapper owns provider configuration: the base environment (minus
    // withheld ones) passes through, entry values are pre-applied, and no
    // inline controlled settings are injected — those would override the
    // wrapper's own exports and defeat the delegation. It never receives a
    // named credential (D2): the parser refuses credentialed executables, and
    // a catalog that bypassed the parser must not hand the key to a wrapper
    // that can send it anywhere. A wrapper that needs a key sets its own.
    // The overlay skips registered names (rows 2/8): the branch composes no
    // neutralization of its own, so a dropped key leaves a safe launch.
    return {
      env: { ...base, ...withoutRegistered(profile.env, registered) },
      executable: profile.executable,
      runtime: 'claude',
      ...(profile.model !== undefined ? { model: profile.model } : {}),
    }
  }
  // Correction B (provider-relay-setup): a branch that composes its own
  // neutralization map refuses a registered name outright — composing it
  // would deliver the name, and dropping the key would silently weaken the
  // protection the branch exists to provide. The credentialed branch composes
  // the controlled blanks, the route pins, and the credential blanks into
  // settings.env; the named noncredentialed branch composes the controlled
  // map alone. The credentialed branch also writes the token's output name,
  // ANTHROPIC_AUTH_TOKEN (the W2 channel): a registered ANTHROPIC_AUTH_TOKEN
  // refuses too, whichever variable the provider's authTokenEnv names
  // (provider-credential-store I3/M7) — the launch would otherwise carry a
  // registered name under its own name.
  const controlledCollisions = PROFILE_CONTROLLED_ENV.filter(name => registered.has(name))
  // The composed headers (relay-headers H3), refused before anything spawns
  // when a value could synthesize another header.
  const headers = composeHeaders(profile.headers, serverEnv)
  if (bearing) {
    const written = [
      // The headers key is written unless every binding resolved empty (OD-H1).
      ...(credential ? ['ANTHROPIC_AUTH_TOKEN'] : []), ...(headers !== undefined || profile.headers === undefined ? [CUSTOM_HEADERS] : []),
      'ANTHROPIC_BASE_URL', ...TRANSPORT_PIN_ENV,
    ]
    const pinnedCollisions = written.filter(name => registered.has(name))
    const blankCollisions = credential ? Object.keys(BLANK_OTHER_CREDENTIALS).filter(name => registered.has(name)) : []
    const collisions = [...new Set([...controlledCollisions, ...pinnedCollisions, ...blankCollisions])].sort()
    if (collisions.length > 0) throw new RegisteredNameRefusal('credentialed', collisions)
    // The transport pins below copy each key's effective value into the flag
    // layer; a non-empty value from the credential store refuses instead
    // (provider-credential-store A1, r5). A blank store entry still pins ''.
    const storeTransport = TRANSPORT_PIN_ENV.filter(name => storeSourced.has(name) && (serverEnv[name] ?? '') !== '')
    if (storeTransport.length > 0) throw new StoreTransportRefusal([...storeTransport].sort())
  } else if (controlledCollisions.length > 0) {
    throw new RegisteredNameRefusal('named-profile', controlledCollisions)
  }
  const env = base
  const controlled: ChatProviderEnv = {}
  for (const name of PROFILE_CONTROLLED_ENV) {
    delete env[name]
    // Blank file-layer values neutralize inherited settings for absent fields.
    controlled[name] = profile.env[name] ?? ''
  }
  Object.assign(env, profile.env, credential)
  if (!bearing) {
    return {
      env,
      settings: { env: controlled },
      runtime: 'claude',
      ...(profile.model !== undefined ? { model: profile.model } : {}),
    }
  }
  // A launch that carries the key pins its route (D3): the provider's trusted
  // base URL and the transport variables, in the process env and the flag
  // layer alike, each to the server environment's own value or empty. The
  // token itself never rides in settings (argv).
  const pinned: ChatProviderEnv = { ANTHROPIC_BASE_URL: profile.env.ANTHROPIC_BASE_URL ?? '' }
  for (const name of TRANSPORT_PIN_ENV) {
    pinned[name] = serverEnv[name] ?? ''
  }
  Object.assign(env, pinned)
  // The composed headers ride the process env only, never the flag layer
  // (I1). OD-H1 (a): an ambient value never reaches the pinned relay — the
  // composed value replaces it, bindings that all resolve empty leave the
  // key absent (HC4), and a token launch without bindings blanks it (HC8).
  if (headers !== undefined) env[CUSTOM_HEADERS] = headers
  else if (profile.headers !== undefined) delete env[CUSTOM_HEADERS]
  else env[CUSTOM_HEADERS] = ''
  return {
    env,
    settings: { env: { ...controlled, ...pinned, ...(credential ? BLANK_OTHER_CREDENTIALS : {}) } },
    runtime: 'claude',
    ...(profile.model !== undefined ? { model: profile.model } : {}),
  }
}

const CUSTOM_HEADERS = 'ANTHROPIC_CUSTOM_HEADERS'

/**
 * A header value Kawai refuses to compose (relay-headers H3): CR, LF, or NUL
 * could synthesize another header. Names the header only, never the value;
 * a RegisteredNameRefusal subclass, so every pre-spawn refusal site settles
 * the send failed the same way and no child starts.
 */
export class HeaderValueRefusal extends RegisteredNameRefusal {
  constructor(header: string) {
    super('credentialed', [header])
    this.message =
      `Header ${JSON.stringify(header)} cannot be sent: its variable's value contains a line break or NUL, ` +
      `which could add another header. Fix the stored value and launch again.`
    this.name = 'HeaderValueRefusal'
  }
}

/**
 * The `Name: Value` lines of a provider's bound headers, newline-joined in
 * binding order, from the composed credential resolution (relay-headers H3).
 * A variable resolving empty omits its header; no non-empty one leaves the
 * variable undefined. A CR, LF, or NUL value throws HeaderValueRefusal.
 */
export function composeHeaders(
  bindings: Record<string, string> | undefined,
  serverEnv: Record<string, string | undefined>
): string | undefined {
  const lines: string[] = []
  for (const [name, variable] of Object.entries(bindings ?? {})) {
    const raw = serverEnv[variable]
    const value = typeof raw === 'string' ? raw : ''
    if (value === '') continue
    if (value.includes('\r') || value.includes('\n') || value.includes('\0')) throw new HeaderValueRefusal(name)
    lines.push(`${name}: ${value}`)
  }
  return lines.length > 0 ? lines.join('\n') : undefined
}

/** Credentials a credentialed provider's session must not fall back to (D3). */
const BLANK_OTHER_CREDENTIALS = { ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '' } as const

/**
 * The route variables a settings file could otherwise use to redirect or
 * intercept a credentialed launch (openrouter-provider D3): pinned on every
 * launch that carries a key, to the server environment's own value or empty.
 */
export const TRANSPORT_PIN_ENV = [
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_EXTRA_CA_CERTS',
] as const

/**
 * The provider and token variable a profile must authenticate with, when its
 * provider names one (openrouter-provider D4); undefined otherwise.
 */
export function profileCredential(
  id: string = 'default',
  ctx: ProfileCatalogContext = {}
): { providerLabel: string; authTokenEnv: string } | undefined {
  const catalog = resolveProfileCatalog(ctx)
  const profile = catalog.profiles.get(id)
  if (profile?.authTokenEnv === undefined) return undefined
  const providerLabel = catalog.providers.get(profile.providerId)?.label ?? profile.providerId
  return { providerLabel, authTokenEnv: profile.authTokenEnv }
}

/**
 * The creation gate's credential refusal (openrouter-provider D4), shared by
 * session creation and the connection test (relay-setup-flow D8): a profile
 * whose provider declares a token variable needs it set in the resolution
 * environment; nothing else substitutes. Undefined when the gate passes or
 * the provider declares no token.
 */
export function credentialGateRefusal(
  id: string,
  ctx: ProfileCatalogContext,
  providerEnv: Record<string, string>
): string | undefined {
  const credential = profileCredential(id, ctx)
  if (!credential) return undefined
  return resolutionEnv(providerEnv)[credential.authTokenEnv]?.trim()
    ? undefined
    : `Provider ${credential.providerLabel} needs ${credential.authTokenEnv} in the server environment.`
}

/** The zone a profile's provider writes zone-less reset times in, if configured. */
export function profileLimitResetTimeZone(id: string = 'default', ctx: ProfileCatalogContext = {}): string | undefined {
  return resolveProfileCatalog(ctx).profiles.get(id)?.limitResetTimeZone
}

/**
 * Verify an operator-named executable before any spawn. Errors are actionable
 * by construction: they name the profile, the path, and what is wrong.
 */
export function verifyProfileExecutable(profileId: string, executablePath: string): void {
  const fail = (reason: string): never => {
    throw new Error(`Profile "${profileId}" executable ${reason}: ${executablePath}`)
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(executablePath)
  } catch {
    throw new Error(`Profile "${profileId}" executable was not found: ${executablePath}`)
  }
  if (!stat.isFile()) fail('is not a file')
  try {
    fs.accessSync(executablePath, fs.constants.X_OK)
  } catch {
    fail('is not executable')
  }
}

/** Stable identity for every launch setting used by an availability probe. */
export function claudeLaunchKey(launch: ClaudeLaunchConfiguration): string {
  const env = Object.entries(launch.env ?? {}).sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify([env, launch.model, launch.settings, launch.executable])
}
