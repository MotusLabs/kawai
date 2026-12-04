// Tier merge for the layered catalog (design D2/D3): levels merge farthest
// first, and within each level its `providers.json` before its legacy
// `profiles.json` (see profileCatalogLevels). Same-id providers merge with the nearer scalar winning and env
// merging per key. A model key defined under two providers of different
// operator levels is an error naming both, the nearer definition ignored;
// a nearer definition of a SHIPPED model key re-homes instead, starting
// from the shipped model's flattened settings, so an existing project
// override keeps its launch settings. Legacy entries read as one-model
// providers (D3) unless their id names an existing provider. A provider
// holding credential variable names from a trusted file has its route fixed
// by the trusted tiers (openrouter-provider D2): a project file that would
// set its base URL, or move one of its models elsewhere, is ignored whole.
// A provider binding `headers` is credential-bearing too (relay-headers H4);
// its header map merges as one scalar, the nearer map replacing the farther.
// The `autoCompactWindow` scalar merges like the others (nearer wins; a
// model's over its provider's; a re-homed key keeps its own).
import type { ParsedProvider, PartialProfile } from './profileCatalog'

/** The settings a re-homed model carries from the shipped provider it left. */
export interface InheritedSettings {
  env: Record<string, string>
  label?: string
  model?: string
  executable?: string
  limitResetTimeZone?: string
  authTokenEnv?: string
  balanceKeyEnv?: string
  headers?: Record<string, string>
  /** The trusted file that bound `headers`, rejected whole when they break D2. */
  headersFile?: string
  autoCompactWindow?: number
}

/**
 * A merged Codex profile (design D4, ruling R1): held outside every
 * provider, since R2 derives its provider from the resolved home. `codexHome`
 * and `network` are trusted-tier and only ever set by the base level, so no
 * nearer file overwrites them here.
 */
export interface MergedCodexProfile {
  label?: string
  model?: string
  codexHome?: string
  network?: boolean
  /** The first file that defined it, for conflict errors. */
  originFile: string
}

export interface MergedModel {
  label?: string
  model?: string
  env: Record<string, string>
  /** The window preference (mimo-million-token-context D2): nearer wins, over the provider's. */
  autoCompactWindow?: number
  inherited?: InheritedSettings
}

export interface MergedProvider {
  label?: string
  env: Record<string, string>
  executable?: string
  limitResetTimeZone?: string
  /** Credential variable names; only trusted files set them. */
  authTokenEnv?: string
  balanceKeyEnv?: string
  /** Header name → credential variable (relay-headers H1); trusted files only. */
  headers?: Record<string, string>
  /** The nearest file that set `headers`. */
  headersFile?: string
  autoCompactWindow?: number
  models: Map<string, MergedModel>
  /** An operator file introduced this provider; overlays never change it (F2). */
  operatorOrigin: boolean
  /** The first file that defined it, for duplicate-key errors. */
  originFile: string
}

/** The flattened settings of one model under its provider, env included. */
export function flattenModel(provider: MergedProvider, model: MergedModel): {
  label?: string
  model?: string
  env: Record<string, string>
  executable?: string
  limitResetTimeZone?: string
  authTokenEnv?: string
  balanceKeyEnv?: string
  headers?: Record<string, string>
  headersFile?: string
  autoCompactWindow?: number
} {
  return {
    label: model.label ?? model.inherited?.label ?? provider.label,
    model: model.model ?? model.inherited?.model,
    env: { ...model.inherited?.env, ...provider.env, ...model.env },
    executable: provider.executable ?? model.inherited?.executable,
    limitResetTimeZone: provider.limitResetTimeZone ?? model.inherited?.limitResetTimeZone,
    authTokenEnv: provider.authTokenEnv ?? model.inherited?.authTokenEnv,
    balanceKeyEnv: provider.balanceKeyEnv ?? model.inherited?.balanceKeyEnv,
    headers: provider.headers ?? model.inherited?.headers,
    headersFile: provider.headers ? provider.headersFile : model.inherited?.headersFile,
    // A model's own window, else the one a re-homed key carried, else its provider's.
    autoCompactWindow: model.autoCompactWindow ?? model.inherited?.autoCompactWindow ?? provider.autoCompactWindow,
  }
}

/** Whether one set of settings names a credential variable: a token, a
 * balance key, or a header binding (relay-headers H4). */
export function namesCredential(settings: Pick<InheritedSettings, CredentialField> | undefined): boolean {
  return credentialFields(settings ? [settings] : []) !== ''
}

type CredentialField = 'authTokenEnv' | 'balanceKeyEnv' | 'headers'

/** The credential fields some of `settings` set, comma-joined, for messages that name them. */
export function credentialFields(settings: Pick<InheritedSettings, CredentialField>[]): string {
  const fields: CredentialField[] = ['authTokenEnv', 'balanceKeyEnv', 'headers']
  return fields.filter(field => settings.some(one => one[field] !== undefined)).join(', ')
}

/** Whether a provider, or a model it took over, names a credential variable. */
export function providerCredentialed(provider: MergedProvider): boolean {
  if (namesCredential(provider)) return true
  for (const model of provider.models.values()) {
    if (namesCredential(model.inherited)) return true
  }
  return false
}

/**
 * Whether the provider is the host CLI login (plan-workspace LC5.4): the
 * catalog neither re-homes its base URL nor names a credential variable for
 * it, so the usage readings that follow the host login (`report`, `pull`)
 * describe this provider's own allowance. Derived from the catalog only,
 * never from the model name.
 */
export function hostLoginProvider(provider: MergedProvider | null | undefined): boolean {
  if (provider == null) return false
  if (providerCredentialed(provider)) return false
  return !('ANTHROPIC_BASE_URL' in provider.env)
}

/** The settings a re-homed model carries away from the provider it left. */
function inheritedFrom(flat: ReturnType<typeof flattenModel>): InheritedSettings {
  return {
    env: flat.env,
    label: flat.label,
    model: flat.model,
    executable: flat.executable,
    limitResetTimeZone: flat.limitResetTimeZone,
    authTokenEnv: flat.authTokenEnv,
    balanceKeyEnv: flat.balanceKeyEnv,
    headers: flat.headers,
    headersFile: flat.headersFile,
    autoCompactWindow: flat.autoCompactWindow,
  }
}

/** Where a model key sits, and whether an operator file has defined it (B2). */
interface KeyHolder {
  provider: string
  /** An operator file defined or overlaid this key; provider facts never do. */
  operator: boolean
  /** The operator file that defined the key, for duplicate errors. */
  originFile: string
  /** The provider is the key's own one-model provider (legacy chain, re-home, reserved). */
  own: boolean
  /** The key is a Codex profile, held outside every provider (R1); provider is unused. */
  codex?: true
}

/** Where a key was first placed as a Claude profile (D4 runtime origin tiers). */
interface KeyOrigin {
  /** The directory tier (see CatalogLevel.tier) of the first Claude placement. */
  tier: number
  file: string
}

/** Provider ids taken by legacy entries naming a shipped-only provider (B1). */
export function reservedProviderId(id: string): string {
  return `profile:${id}`
}

export class CatalogMerger {
  /** Providers in first-seen (farthest file first) order. */
  readonly providers = new Map<string, MergedProvider>()
  /** Codex profiles (R1), in first-seen order; never inside a provider. */
  readonly codexProfiles = new Map<string, MergedCodexProfile>()
  readonly errors: string[] = []
  /** Trusted files whose `headers` break D2, with the refusal (relay-headers
   * HP7): the caller merges again without them, so the file is rejected whole. */
  readonly rejectedFiles = new Map<string, string>()
  /** Model key → where it sits now and which file put it there. */
  private holders = new Map<string, KeyHolder>()
  /**
   * Model key → its runtime origin (D4): the farthest tier defining it as
   * Claude. Written once, by the first Claude placement; re-homes and
   * overlays move the holder, never the origin, and a Codex placement
   * writes none (a same-tier release removes it). The implicit `default` is
   * a tier-0 Claude key from the start of the merge.
   */
  private origins = new Map<string, KeyOrigin>([['default', { tier: 0, file: '(implicit)' }]])

  /** Place a Claude key; its origin is recorded only by the first placement. */
  private setHolder(key: string, holder: KeyHolder, tier: number): void {
    this.holders.set(key, holder)
    if (!this.origins.has(key)) this.origins.set(key, { tier, file: holder.originFile })
  }

  /**
   * Merge one parsed `providers.json` (design D2, rev 5 table): pass one
   * applies every provider's facts (P1/P2 — an overlay merges into either
   * tier by D2's rules and reaches every key the provider holds, while the
   * tier stays what the introducing file set); pass two then places every
   * model key (P3) against those merged facts, so JSON key order never
   * changes an outcome and a re-home carries its own level's overlay.
   */
  addProviders(file: string, shipped: boolean, providers: Map<string, ParsedProvider>, tier: number, trusted: boolean): void {
    // D2's whole-file refusals apply to untrusted levels only — project
    // files agents can write; the level assembly marks shipped and user
    // trusted (its single source, beside the tier the runtime origins use).
    if (!trusted) {
      const refusal = this.untrustedProviderRefusal(file, providers)
      if (refusal) {
        this.errors.push(refusal)
        return
      }
    }
    for (const [id, provider] of providers) {
      const merged = this.providers.get(id)
      if (!merged) {
        // P1: a new provider takes the introducing file's tier.
        this.providers.set(id, {
          label: provider.label,
          env: { ...provider.env },
          executable: provider.executable,
          limitResetTimeZone: provider.limitResetTimeZone,
          authTokenEnv: provider.authTokenEnv,
          balanceKeyEnv: provider.balanceKeyEnv,
          headers: provider.headers,
          headersFile: provider.headers ? file : undefined,
          autoCompactWindow: provider.autoCompactWindow,
          models: new Map(),
          operatorOrigin: !shipped,
          originFile: file,
        })
        continue
      }
      // P2: the overlay's facts merge by D2's rules into either tier.
      merged.label = provider.label ?? merged.label
      merged.env = { ...merged.env, ...provider.env }
      merged.executable = provider.executable ?? merged.executable
      merged.limitResetTimeZone = provider.limitResetTimeZone ?? merged.limitResetTimeZone
      merged.authTokenEnv = provider.authTokenEnv ?? merged.authTokenEnv
      merged.balanceKeyEnv = provider.balanceKeyEnv ?? merged.balanceKeyEnv
      merged.headers = provider.headers ?? merged.headers
      if (provider.headers) merged.headersFile = file
      merged.autoCompactWindow = provider.autoCompactWindow ?? merged.autoCompactWindow
    }
    for (const [id, provider] of providers) {
      const merged = this.providers.get(id)!
      for (const [key, model] of provider.models) {
        const existing = merged.models.get(key)
        if (existing) {
          // P3: the key is already this provider's; it merges.
          existing.label = model.label ?? existing.label
          existing.model = model.model ?? existing.model
          existing.env = { ...existing.env, ...model.env }
          existing.autoCompactWindow = model.autoCompactWindow ?? existing.autoCompactWindow
          if (!shipped) {
            const holder = this.holders.get(key)!
            holder.operator = true
            holder.originFile = file
          }
          continue
        }
        const holder = this.holders.get(key)
        if (holder !== undefined && holder.codex) {
          // D4: providers.json cannot claim a Codex profile — the file is
          // reported and the Codex profile stays usable outside it.
          this.errors.push(`${file}: model "${key}" is defined as a Codex profile (${holder.originFile}); providers.json cannot hold it, and the model key is ignored.`)
          continue
        }
        if (holder !== undefined && holder.provider !== id) {
          if (holder.operator) {
            this.errors.push(`${file}: model "${key}" is already defined under provider "${holder.provider}" (${holder.originFile}); the nearer definition is ignored.`)
            continue
          }
          // Re-home: the still-shipped key leaves its provider (D2),
          // carrying its flattened settings below this provider's overlay.
          const holderProvider = this.providers.get(holder.provider)!
          const flat = flattenModel(holderProvider, holderProvider.models.get(key)!)
          holderProvider.models.delete(key)
          this.setHolder(key, { provider: id, operator: !shipped, originFile: file, own: false }, tier)
          merged.models.set(key, {
            label: model.label ?? flat.label,
            model: model.model ?? flat.model,
            env: model.env,
            autoCompactWindow: model.autoCompactWindow,
            inherited: inheritedFrom(flat),
          })
          continue
        }
        // P3: a new key joins X with X's merged facts plus its own — the
        // flatten applies this provider's (already overlaid) env.
        this.setHolder(key, { provider: id, operator: !shipped, originFile: file, own: false }, tier)
        merged.models.set(key, { label: model.label, model: model.model, env: { ...model.env }, autoCompactWindow: model.autoCompactWindow })
      }
    }
  }

  /**
   * Merge one parsed `profiles.json`: entries read as one-model providers
   * (D3). Resolution order (lead ruling B1): the id is a model key first —
   * overlay its own one-model provider, re-home a still-shipped key, ignore
   * an operator key under another provider with an error; then an operator
   * provider's id merges into it; otherwise the entry becomes a new
   * one-model provider — one naming a shipped-only provider takes the
   * reserved `profile:<id>` id and leaves the shipped provider unchanged.
   */
  addProfiles(file: string, shipped: boolean, entries: Map<string, PartialProfile>, tier: number, trusted: boolean): void {
    // D2's whole-file refusals apply to untrusted levels only, as in
    // addProviders: the level assembly marks shipped and user trusted.
    if (!trusted) {
      const refusal = this.untrustedProfilesRefusal(file, entries)
      if (refusal) {
        this.errors.push(refusal)
        return
      }
    }
    for (const [id, entry] of entries) {
      if (entry.runtime === 'codex') {
        this.addCodexProfile(file, id, entry, tier)
        continue
      }
      const holder = this.holders.get(id)
      if (holder?.codex) {
        // Cross-level runtime disagreement (D4): a Claude-shaped entry (an
        // explicit runtime or any Claude-only field) cannot overlay a Codex
        // profile. A label- or model-only entry stays runtime-neutral and
        // overlays it instead.
        const claudeShaped = entry.runtime === 'claude'
          || Object.keys(entry.env).length > 0
          || entry.executable !== undefined
          || entry.limitResetTimeZone !== undefined
          || entry.autoCompactWindow !== undefined
        if (claudeShaped) {
          this.errors.push(`${file}: profile "${id}" is a Claude entry here but a Codex entry in ${holder.originFile}; the entry is ignored.`)
          continue
        }
        const codex = this.codexProfiles.get(id)!
        codex.label = entry.label ?? codex.label
        codex.model = entry.model ?? codex.model
        continue
      }
      if (holder !== undefined) {
        const holderProvider = this.providers.get(holder.provider)!
        if (holder.own) {
          this.mergeIntoProvider(holderProvider, id, entry, shipped, file)
          continue
        }
        if (holder.operator) {
          this.errors.push(`${file}: profile "${id}" is a model of provider "${holder.provider}" (${holder.originFile}); the entry is ignored.`)
          continue
        }
        // Re-home into a one-model provider over the shipped settings.
        const flat = flattenModel(holderProvider, holderProvider.models.get(id)!)
        holderProvider.models.delete(id)
        this.providers.set(id, {
          label: entry.label ?? flat.label,
          env: {},
          executable: entry.executable ?? flat.executable,
          limitResetTimeZone: entry.limitResetTimeZone ?? flat.limitResetTimeZone,
          models: new Map([[id, {
            label: entry.label ?? flat.label,
            model: entry.model ?? flat.model,
            env: { ...entry.env },
            autoCompactWindow: entry.autoCompactWindow,
            inherited: { ...inheritedFrom(flat), executable: undefined, limitResetTimeZone: undefined },
          }]]),
          operatorOrigin: !shipped,
          originFile: file,
        })
        this.setHolder(id, { provider: id, operator: !shipped, originFile: file, own: true }, tier)
        continue
      }
      const provider = this.providers.get(id)
      if (provider && provider.operatorOrigin) {
        this.mergeIntoProvider(provider, id, entry, shipped, file)
        continue
      }
      if (provider) {
        // The id names a shipped-only provider: a reserved one-model
        // provider holds the entry, and the shipped provider is unchanged.
        const reservedId = reservedProviderId(id)
        this.providers.set(reservedId, {
          label: entry.label,
          env: {},
          executable: entry.executable,
          limitResetTimeZone: entry.limitResetTimeZone,
          models: new Map([[id, { label: entry.label, model: entry.model, env: { ...entry.env }, autoCompactWindow: entry.autoCompactWindow }]]),
          operatorOrigin: !shipped,
          originFile: file,
        })
        this.setHolder(id, { provider: reservedId, operator: !shipped, originFile: file, own: true }, tier)
        continue
      }
      // A brand-new one-model provider: the entry's env sits on the model,
      // so a later same-key entry merges per key exactly as it did when the
      // catalog was flat.
      this.providers.set(id, {
        label: entry.label,
        env: {},
        executable: entry.executable,
        limitResetTimeZone: entry.limitResetTimeZone,
        models: new Map([[id, { label: entry.label, model: entry.model, env: { ...entry.env }, autoCompactWindow: entry.autoCompactWindow }]]),
        operatorOrigin: !shipped,
        originFile: file,
      })
      this.setHolder(id, { provider: id, operator: !shipped, originFile: file, own: true }, tier)
    }
  }

  /**
   * D2 for a project `providers.json`, checked before anything merges so key
   * order never matters: the file may not set a credentialed provider's base
   * URL, nor re-home a model a credentialed provider holds. A key held as a
   * Codex profile is skipped: profiles.json cannot name credentials (the
   * parser refuses them), so a Codex holder is never credentialed, and
   * providers.json claiming the key is the merge pass's own per-entry error.
   */
  private untrustedProviderRefusal(file: string, providers: Map<string, ParsedProvider>): string | undefined {
    for (const [id, provider] of providers) {
      const merged = this.providers.get(id)
      if (merged && providerCredentialed(merged) && 'ANTHROPIC_BASE_URL' in provider.env) {
        return routeRefusal(file, id)
      }
      for (const key of provider.models.keys()) {
        const holder = this.holders.get(key)
        if (holder === undefined || holder.provider === id || holder.operator || holder.codex) continue
        if (this.keyCredentialed(holder.provider, key)) return rehomeRefusal(file, key, holder.provider)
      }
    }
    return undefined
  }

  /**
   * D2 for a project `profiles.json`: the same two refusals, by entry id.
   * Codex entries are skipped and left to D4: an entry carrying `runtime:
   * 'codex'` has no env (the parser refuses `codexHome`/`network` outside
   * trusted tiers), so it can set no base URL, and over a Claude-held
   * credentialed key it moves nothing — D4's cross-level rule ignores the
   * entry per entry during the merge, because the key's runtime origin is a
   * farther-tier Claude placement. Refusing the file whole would name a
   * re-home that cannot happen and drop harmless sibling entries with it.
   * A Claude-shaped entry over a Codex profile is likewise skipped: a Codex
   * profile never holds credentials, and the runtime mismatch is D4's
   * per-entry error.
   */
  private untrustedProfilesRefusal(file: string, entries: Map<string, PartialProfile>): string | undefined {
    for (const [id, entry] of entries) {
      if (entry.runtime === 'codex') continue
      const holder = this.holders.get(id)
      if (holder?.codex) continue
      if (holder !== undefined) {
        if (!this.keyCredentialed(holder.provider, id)) continue
        if (holder.own) {
          if ('ANTHROPIC_BASE_URL' in entry.env) return routeRefusal(file, holder.provider)
          continue
        }
        if (!holder.operator) return rehomeRefusal(file, id, holder.provider)
        continue
      }
      const provider = this.providers.get(id)
      if (provider?.operatorOrigin && providerCredentialed(provider) && 'ANTHROPIC_BASE_URL' in entry.env) {
        return routeRefusal(file, id)
      }
    }
    return undefined
  }

  /** Whether a placed key's flattened settings name a credential variable. */
  private keyCredentialed(providerId: string, key: string): boolean {
    // A Codex holder's provider id is '' (no provider); an unknown provider
    // or key is never credentialed — the merge's per-entry rules decide.
    const provider = this.providers.get(providerId)
    const model = provider?.models.get(key)
    if (!provider || !model) return false
    return namesCredential(flattenModel(provider, model))
  }

  /**
   * A Codex entry (D4/R1): held outside every provider. The key's runtime
   * origin decides: none, and the entry is a new Codex profile; on this
   * entry's own tier, the same directory's providers.json model key is
   * released for it (R2: providers.json cannot hold a Codex profile); on a
   * farther tier, the Claude profile never flips — the nearer Codex entry is
   * ignored with that file's error, mirroring the Claude-over-Codex
   * direction. `codexHome` and `network` arrive only from
   * trusted files (the parser enforces it), so a nearer overlay never
   * overwrites them.
   */
  private addCodexProfile(file: string, id: string, entry: PartialProfile, tier: number): void {
    const holder = this.holders.get(id)
    const origin = this.origins.get(id)
    if (origin !== undefined && origin.tier < tier) {
      // Cross-level runtime disagreement (D4): the key was first defined as
      // Claude on a farther tier; a nearer file cannot change the runtime.
      this.errors.push(`${file}: profile "${id}" is a Codex entry here but a Claude entry in ${origin.file}; the entry is ignored.`)
      return
    }
    if (holder !== undefined && !holder.codex) {
      // Same tier: only this directory's providers.json can hold the key,
      // since nearer files are not merged yet (R2 release).
      const provider = this.providers.get(holder.provider)!
      provider.models.delete(id)
      // The key is Codex from here on: no Claude origin remains, so a
      // nearer Codex entry overlays it like any other Codex profile.
      this.origins.delete(id)
      this.errors.push(`${file}: profile "${id}" is a model of provider "${holder.provider}" (${holder.originFile}); providers.json cannot hold a Codex profile, so the model key is released and "${id}" stays a Codex profile.`)
    }
    const existing = this.codexProfiles.get(id)
    if (existing) {
      existing.label = entry.label ?? existing.label
      existing.model = entry.model ?? existing.model
      return
    }
    this.codexProfiles.set(id, {
      label: entry.label,
      model: entry.model,
      codexHome: entry.codexHome,
      network: entry.network,
      originFile: file,
    })
    this.holders.set(id, { provider: '', operator: true, originFile: file, own: false, codex: true })
  }

  /** A legacy entry whose id names an existing operator provider merges into it. */
  private mergeIntoProvider(provider: MergedProvider, id: string, entry: PartialProfile, shipped: boolean, file: string): void {
    if (!shipped) {
      const holder = this.holders.get(id)
      if (holder) {
        holder.operator = true
        holder.originFile = file
      }
    }
    const model = provider.models.get(id)
    if (model) {
      // The provider holds a model of the entry's key (the one-model legacy
      // chain): the entry overlays that model, nearest value per key.
      model.label = entry.label ?? model.label
      model.model = entry.model ?? model.model
      model.env = { ...model.env, ...entry.env }
      model.autoCompactWindow = entry.autoCompactWindow ?? model.autoCompactWindow
      // Keep a one-model provider's label equal to its model's, so the
      // picker renders the pair as the plain option it has always been.
      if (provider.models.size === 1) provider.label = entry.label ?? provider.label
    } else {
      // Provider-level facts; a startup model with no matching model key has
      // no place to land and is reported, never dropped silently (F2).
      provider.label = entry.label ?? provider.label
      provider.env = { ...provider.env, ...entry.env }
      provider.autoCompactWindow = entry.autoCompactWindow ?? provider.autoCompactWindow
      if (entry.model !== undefined) {
        this.errors.push(`${file}: model "${entry.model}" is ignored: provider "${id}" holds other models and takes no startup model.`)
      }
    }
    provider.executable = entry.executable ?? provider.executable
    provider.limitResetTimeZone = entry.limitResetTimeZone ?? provider.limitResetTimeZone
  }

  /** The implicit `default` (D4): joined to a `default` provider, else synthesized. */
  finish(): void {
    if (!this.holders.has('default')) {
      const provider = this.providers.get('default')
      if (provider) {
        // A `default` provider holding other keys takes the implicit one.
        provider.models.set('default', { label: 'Default', env: {} })
      } else {
        // No `default` anywhere: synthesize the whole provider.
        this.providers.set('default', {
          label: 'Default',
          env: {},
          models: new Map([['default', { label: 'Default', env: {} }]]),
          operatorOrigin: false,
          originFile: '(implicit)',
        })
      }
      this.setHolder('default', { provider: 'default', operator: false, originFile: '(implicit)', own: true }, 0)
    }
    // D2's invariants run on every path: a `default` provider holding only
    // other keys reaches here too, and skipping the check on that path let a
    // project file park one to keep a base-URL-less credentialed provider.
    this.enforceTrustedCredentialInvariants()
  }

  /**
   * D2's trusted-tier invariants, on the merged tiers (openrouter-provider):
   * a credentialed provider takes a non-empty base URL from a trusted tier —
   * the key always has one known destination — and no credentialed model
   * carries an executable, so no wrapper ever chooses where the key goes.
   * Checked here because both facts can be assembled across the two trusted
   * files (an executable arriving through a profiles.json entry, a base URL
   * supplied by the sibling file). A provider breaking either is dropped
   * whole, naming it: fail-closed, no session launches through an unknown
   * route or a wrapper with the key, and every other provider stays usable.
   */
  private enforceTrustedCredentialInvariants(): void {
    // Deleting from a Map during for…of iteration is safe, so no array copy.
    for (const [id, provider] of this.providers) {
      // Every rule below judges the same units: each model flattened under
      // its provider, or — with no model — the provider's own settings, so
      // provider-level facts (route, headers, executable) are judged whatever
      // the model count (relay-headers F6/F7); a model only adds what it
      // inherited. No rule runs before, or exits ahead of, this list.
      const units = provider.models.size === 0
        ? [flattenModel(provider, { env: {} })]
        : [...provider.models.values()].map(model => flattenModel(provider, model))
      const credentialedModels = units.filter(namesCredential)
      const headerRefusal = headersRefusal(id, credentialedModels)
      if (headerRefusal) {
        this.rejectedFiles.set(headerRefusal.file, headerRefusal.message)
        this.providers.delete(id)
        continue
      }
      if (credentialedModels.length === 0) continue
      // The flattened env is the truth: a re-homed model can carry the base
      // URL in its inherited settings when the provider's own env lacks it.
      if (credentialedModels.some(flat => !flat.env.ANTHROPIC_BASE_URL)) {
        this.providers.delete(id)
        this.errors.push(`${provider.originFile}: provider "${id}" names credential variables (${credentialFields(credentialedModels)}), but no trusted tier gives it a non-empty ANTHROPIC_BASE_URL; the provider is dropped so its key cannot leave for an unknown destination.`)
        continue
      }
      if (provider.executable !== undefined || credentialedModels.some(flat => flat.executable !== undefined)) {
        this.providers.delete(id)
        this.errors.push(`${provider.originFile}: provider "${id}" has credential variables (${credentialFields(credentialedModels)}) and must not set executable; the wrapper would choose where the key is sent. The provider is dropped.`)
      }
    }
  }
}

/**
 * Why a header binding rejects its file (relay-headers HP7, PH1): the
 * provider has no trusted base URL, or a header variable is also its
 * authTokenEnv, which would compose the value under ANTHROPIC_AUTH_TOKEN too.
 */
function headersRefusal(id: string, models: ReturnType<typeof flattenModel>[]): { file: string; message: string } | undefined {
  for (const flat of models) {
    if (flat.headers === undefined || flat.headersFile === undefined) continue
    const file = flat.headersFile
    if (!flat.env.ANTHROPIC_BASE_URL) {
      return { file, message: `${file}: provider "${id}" binds headers, but no trusted tier gives it a non-empty ANTHROPIC_BASE_URL; the file is rejected so a header value cannot leave for an unknown destination.` }
    }
    const shared = Object.entries(flat.headers).find(([, variable]) => variable === flat.authTokenEnv)
    if (shared) {
      return { file, message: `${file}: provider "${id}" binds header ${JSON.stringify(shared[0])} to ${shared[1]}, which is also its authTokenEnv; a header value must reach the launch only as ANTHROPIC_CUSTOM_HEADERS, so the file is rejected.` }
    }
  }
  return undefined
}

function routeRefusal(file: string, providerId: string): string {
  return `${file}: provider "${providerId}" has credential variables from a trusted catalog, so a project file may not set its ANTHROPIC_BASE_URL; the file is ignored.`
}

function rehomeRefusal(file: string, key: string, providerId: string): string {
  return `${file}: model "${key}" belongs to provider "${providerId}", which has credential variables from a trusted catalog, so a project file may not move it to another provider; the file is ignored.`
}
