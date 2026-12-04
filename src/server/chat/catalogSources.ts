// The configuration source listing (relay-setup-flow group 2; umbrella D7):
// every catalog file the resolution walks — shipped (or its embedded copy),
// user level, and each existing project file — with its status and, for a
// rejection, the full reason and the supported setting to use instead; and
// every credential variable of the composed environment with its presence,
// kind, and source, read from the credential store's own projection (never
// the raw seed). Migration skips and launch-env collisions are listed. Values
// never appear: names, states, and sources only.
import fs from 'node:fs'
import type { CredentialListing } from '../../shared/credentials'
import type { CatalogSourceRow, ConfigurationSources, CredentialSourceRow } from '../../shared/providerSetup'
import { profileCatalogLevels, resolveProfileCatalog, type ProfileCatalogContext } from './profileCatalog'

/** The supported way to reach a rejected entry's intent (D7, LP5). */
export function supportedSetting(reason: string): string {
  if (reason.includes('ANTHROPIC_CUSTOM_HEADERS')) {
    return 'Bind header names to credential variables with "headers" on a provider in the user-level ~/.kawai/providers.json, and import each value in Settings → Credentials.'
  }
  if (reason.includes('is not profile-controlled')) {
    return 'Keep credentials out of catalog files: name the variable with "authTokenEnv" or "headers" in the user-level ~/.kawai/providers.json and set its value in Settings → Credentials.'
  }
  if (reason.includes('allowed only')) return 'Move the field into the user-level ~/.kawai catalog, which only the operator writes.'
  if (reason.includes('invalid JSON') || reason.includes('cannot be read')) return 'Repair or remove the file; the other catalog files keep resolving.'
  return 'Fix the named field and save the file again; the other catalog files keep resolving.'
}

/** The supported setting for a launch-env collision (provider-credential-store W7/W8). */
export const COLLISION_SUPPORTED =
  'A launch-env entry under a registered credential name is never delivered: reclassify it as a secret-source in Settings → Credentials and bind it with "authTokenEnv" or "headers".'

export interface SourceListingDeps {
  /** The credential store's projection (Settings listing); absent in harnesses without a store. */
  credentialListing?: () => CredentialListing
  /** The server's own environment, for a declared variable neither the store nor the seed provides. */
  processEnv?: Record<string, string | undefined>
}

/** The listing for one catalog context. */
export function configurationSources(ctx: ProfileCatalogContext, deps: SourceListingDeps = {}): ConfigurationSources {
  const levels = profileCatalogLevels(ctx)
  const catalog = resolveProfileCatalog(ctx)
  const files: CatalogSourceRow[] = []
  for (const level of levels) {
    const exists = fs.existsSync(level.file)
    const rejection = catalog.fileErrors.get(level.file)
    const warnings = catalog.errors.filter(error => error.startsWith(`${level.file}:`) && error !== rejection)
    if (level.tier >= 2 && !exists) continue
    const tier: CatalogSourceRow['tier'] = level.shipped ? (exists ? 'shipped' : 'embedded') : level.tier === 1 ? 'user' : 'project'
    const embeddedRejection = level.shipped && !exists ? catalog.fileErrors.get(`embedded:${level.kind}`) : undefined
    const reason = rejection ?? embeddedRejection
    files.push({
      file: level.file,
      tier,
      status: reason !== undefined ? 'rejected' : exists || level.embeddedFallback ? 'loaded' : 'missing',
      ...(reason !== undefined ? { reason, supported: supportedSetting(reason) } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    })
  }
  const listing = deps.credentialListing?.()
  const credentials: CredentialSourceRow[] = (listing?.rows ?? []).map(row => ({
    name: row.name, state: row.state, kind: row.kind, source: row.source,
  }))
  const listed = new Set(credentials.map(row => row.name))
  for (const name of [...catalog.credentialNames].sort()) {
    if (listed.has(name)) continue
    const value = (deps.processEnv ?? process.env)[name]
    credentials.push(value !== undefined
      ? { name, state: value === '' ? 'blank' : 'set', kind: null, source: 'process' }
      : { name, state: 'unset', kind: null, source: 'none' })
  }
  return {
    replaceInEffect: levels.some(level => level.tier === 1),
    files,
    credentials,
    migrationSkipped: [...(listing?.migration.skipped ?? [])],
    collisions: (listing?.rows ?? []).filter(row => row.collision).map(row => ({ name: row.name, supported: COLLISION_SUPPORTED })),
  }
}
