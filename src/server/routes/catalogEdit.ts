// The setup editor's catalog routes (relay-setup-flow group 1), mounted at
// /api/chat/catalog: GET /providers reads the user-level providers (names
// only) with the stamp an edit must carry; POST /providers saves one provider
// through the owned write path (catalogEdit.ts). A conflict answers 409, a
// refusal 400, and the first-save replace preview 200 with nothing written.
// Credential values in a request go to the store only; nothing here logs a
// request body.
import { Hono } from 'hono'
import { readEditState, saveProviderEntry, type CatalogEditDeps } from '../chat/catalogEdit'
import { logger } from '../logger'

export interface CatalogEditRouteDeps {
  deps: () => CatalogEditDeps
  /** Settles when the startup credential migration finished, so a save never races it. */
  ready?: Promise<unknown>
}

export const CATALOG_EDIT_ROUTE = '/api/chat/catalog'

export function createCatalogEditRoutes(options: CatalogEditRouteDeps): Hono {
  const routes = new Hono()
  routes.get('/providers', (c) => c.json(readEditState(options.deps().ctx)))
  routes.post('/providers', async (c) => {
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      body = null
    }
    await options.ready?.catch(() => undefined)
    const outcome = await saveProviderEntry(options.deps(), body)
    if (outcome.kind === 'conflict') return c.json(outcome, 409)
    if (outcome.kind === 'refused') {
      // The field only: never the body, a value, or a variable's contents.
      logger.warn('catalog_edit_refused', { field: outcome.field })
      return c.json(outcome, 400)
    }
    return c.json(outcome)
  })
  return routes
}
