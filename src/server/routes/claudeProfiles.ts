// Public profile metadata and validation for session-create profile inputs.
// The catalog is resolved for the request's project path, so a `.kawai`
// directory in the project (or anywhere above it) extends the picker; `~`
// paths expand to the server home. File failures ride along as `errors` so
// invalid catalog files are reported, not silently skipped. With setup deps
// (relay-setup-flow) the payload also carries the source listing, and the
// preview, connection-test, and availability routes mount beside it;
// mountProviderSetupRoutes mounts them with the catalog-edit routes.
import os from 'node:os'
import { Hono } from 'hono'
import type { CredentialListing } from '../../shared/credentials'
import { claudeProfileCatalog, claudeProfileMetadata, type ProfileCatalogContext } from '../chat/ClaudeProfiles'
import { sweepCatalogTemps, type CatalogEditDeps } from '../chat/catalogEdit'
import { configurationSources } from '../chat/catalogSources'
import { ConnectionTester } from '../chat/connectionTest'
import { ModelAvailability, registerLiveAvailability } from '../chat/modelsList'
import { previewProfile } from '../chat/profilePreview'
import type { ClaudeSpawnInput } from '../chat/provider/claudeRuntimeLaunch'
import { createCatalogEditRoutes, CATALOG_EDIT_ROUTE } from './catalogEdit'
import { logger } from '../logger'

function catalogContext(projectPath: unknown): ProfileCatalogContext {
  if (typeof projectPath !== 'string') return {}
  const trimmed = projectPath.trim()
  return trimmed ? { projectPath: trimmed } : {}
}

/** The setup surface's collaborators (relay-setup-flow F2, D6-D8, D10). */
export interface ProfileSetupDeps {
  /** Creation's spawn inputs for a profile at a path (the manager's, read-only). */
  spawnInput: (profileId: string, projectPath: string) => Promise<ClaudeSpawnInput>
  /** The credential store's names-only listing. */
  credentialListing?: () => CredentialListing
  /** Test seams. */
  tester?: ConnectionTester
  models?: ModelAvailability
  /** The connection test's budget (default CONNECTION_TEST_BUDGET_MS); a test seam. */
  testBudgetMs?: number
}

export function createClaudeProfileRoutes(setup?: ProfileSetupDeps) {
  const routes = new Hono()
  routes.get('/', c => {
    const ctx = catalogContext(c.req.query('projectPath'))
    const view = claudeProfileCatalog(ctx)
    if (!setup) return c.json(view)
    return c.json({ ...view, sources: configurationSources(ctx, setup.credentialListing ? { credentialListing: setup.credentialListing } : {}) })
  })
  if (!setup) return routes
  const models = setup.models ?? new ModelAvailability({ spawnInput: setup.spawnInput })
  // Live failed turns read this cache for their list note (4.4); they never fetch.
  registerLiveAvailability(models)
  const tester = setup.tester ?? new ConnectionTester({
    spawnInput: setup.spawnInput,
    ...(setup.testBudgetMs !== undefined ? { budgetMs: setup.testBudgetMs } : {}),
    listEvidence: async ({ profileId, projectPath, signal }) => {
      const target = await models.targetFor(profileId, projectPath)
      if (!target) return { evidence: null, generation: null }
      await models.list(target, signal).catch(() => undefined)
      return models.evidence(target)
    },
  })
  // A profile at a path; the server home stands in when no path was chosen yet.
  const target = (profileId: unknown, projectPath: unknown): { profileId: string; projectPath: string } | string => {
    if (typeof profileId !== 'string' || !profileId) return 'A profile id is required.'
    const path = catalogContext(projectPath).projectPath ?? os.homedir()
    if (!claudeProfileMetadata({ projectPath: path }).some(profile => profile.id === profileId)) return `Unknown Claude profile "${profileId}".`
    return { profileId, projectPath: path }
  }
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
  routes.get('/preview', async c => {
    const t = target(c.req.query('profileId'), c.req.query('projectPath'))
    if (typeof t === 'string') return c.json({ error: t }, 400)
    try {
      const spawn = await setup.spawnInput(t.profileId, t.projectPath)
      const catalog = await models.availability(t.profileId, t.projectPath).catch(() => ({ state: 'unknown' as const, reason: 'catalog unavailable' }))
      return c.json(previewProfile({ ...t, spawn, catalog }))
    } catch (error) {
      // Resolution errors name profiles, files, and variables, never a value.
      return c.json({ error: message(error) }, 400)
    }
  })
  routes.post('/test', async c => {
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null
    const t = target(body?.profileId, body?.projectPath)
    if (typeof t === 'string') return c.json({ error: t }, 400)
    try {
      // A client that goes away cancels the test (D9-12): the group is reaped.
      return c.json(await tester.test(t.profileId, t.projectPath, c.req.raw.signal))
    } catch (error) {
      return c.json({ kind: 'error', profileId: t.profileId, message: message(error) })
    }
  })
  routes.get('/availability', async c => {
    const path = catalogContext(c.req.query('projectPath')).projectPath ?? os.homedir()
    return c.json({ absent: await models.absentProfiles(path).catch(() => []) })
  })
  return routes
}

export function profileRequestError(message: Record<string, unknown>): string | null {
  if (message.kind !== 'chat') {
    return message.claudeProfileId !== undefined ? 'Claude profiles apply only to chat sessions.' : null
  }
  if (['env', 'providerEnv', 'settings', 'model', 'command', 'executable', 'claudeExecutablePath', 'pathToClaudeCodeExecutable'].some(key => message[key] !== undefined)) {
    return 'Choose a Claude profile by identifier; custom environment, executables, model, settings, or commands are not accepted.'
  }
  if (message.claudeProfileId !== undefined && !claudeProfileMetadata(catalogContext(message.projectPath)).some(profile => profile.id === message.claudeProfileId)) {
    return `Unknown Claude profile "${String(message.claudeProfileId)}".`
  }
  return null
}

export interface ProviderSetupRouteDeps {
  /** The catalog-edit path's collaborators (home, credential store write). */
  catalogEdit: () => CatalogEditDeps
  /** Settles when the startup credential migration finished. */
  ready?: Promise<unknown>
  /** The preview, test, availability, and listing collaborators. */
  setup?: ProfileSetupDeps
}

/**
 * Mount the profile routes and the setup surface (relay-setup-flow), as
 * bootstrap does. Temp files a crashed save stranded beside the user catalog
 * are swept first (SW3).
 */
export function mountProviderSetupRoutes(app: Hono, deps: ProviderSetupRouteDeps): void {
  const swept = sweepCatalogTemps(deps.catalogEdit().ctx.homeDir)
  if (swept.length > 0) logger.warn('catalog_edit_temp_swept', { count: swept.length })
  app.route('/api/chat/profiles', createClaudeProfileRoutes(deps.setup))
  app.route(CATALOG_EDIT_ROUTE, createCatalogEditRoutes({ deps: deps.catalogEdit, ...(deps.ready ? { ready: deps.ready } : {}) }))
}
