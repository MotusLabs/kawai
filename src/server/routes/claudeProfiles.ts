// Public profile metadata and validation for session-create profile inputs.
// The catalog is resolved for the request's project path, so a `.kawai`
// directory in the project (or anywhere above it) extends the picker; `~`
// paths expand to the server home. File failures ride along as `errors` so
// invalid catalog files are reported, not silently skipped. With setup deps
// (relay-setup-flow) the payload also carries the source listing, and the
// preview, connection-test, and availability routes mount beside it;
// mountProviderSetupRoutes mounts them with the catalog-edit routes.
import { Hono } from 'hono'
import { claudeProfileCatalog, claudeProfileMetadata, type ProfileCatalogContext } from '../chat/ClaudeProfiles'
import { sweepCatalogTemps, type CatalogEditDeps } from '../chat/catalogEdit'
import { createCatalogEditRoutes, CATALOG_EDIT_ROUTE } from './catalogEdit'
import { logger } from '../logger'

function catalogContext(projectPath: unknown): ProfileCatalogContext {
  if (typeof projectPath !== 'string') return {}
  const trimmed = projectPath.trim()
  return trimmed ? { projectPath: trimmed } : {}
}

export function createClaudeProfileRoutes() {
  const routes = new Hono()
  routes.get('/', c => c.json(claudeProfileCatalog(catalogContext(c.req.query('projectPath')))))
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
}

/**
 * Mount the profile routes and the setup surface (relay-setup-flow), as
 * bootstrap does. Temp files a crashed save stranded beside the user catalog
 * are swept first (SW3).
 */
export function mountProviderSetupRoutes(app: Hono, deps: ProviderSetupRouteDeps): void {
  const swept = sweepCatalogTemps(deps.catalogEdit().ctx.homeDir)
  if (swept.length > 0) logger.warn('catalog_edit_temp_swept', { count: swept.length })
  app.route('/api/chat/profiles', createClaudeProfileRoutes())
  app.route(CATALOG_EDIT_ROUTE, createCatalogEditRoutes({ deps: deps.catalogEdit, ...(deps.ready ? { ready: deps.ready } : {}) }))
}
