// The residual-map rows of the bound table M that carry a refused name
// (provider-credential-store M2; refuse-proto-env-name; review F1 of
// task-33b4c2c5). A Settings map found beside the migration stamp is ignored
// and listed by name. readMap takes an entry named __proto__ out of the map
// before validation, so the stamped path adds that name to the listing
// itself: listed from the validated remainder alone, a residual map holding
// the name showed neither the name nor the diagnostic (I1). Each "start" is
// a fresh store instance and one migration run, as a server restart would
// be; the harness is that of credentialMigration.test.ts, where the rest of
// table M lives.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CredentialMigrationState } from '../../shared/credentials'
import { CredentialComposition, deliveryEnv, resolutionEnv } from '../chat/credentialComposition'
import { CHAT_PROVIDER_ENV_KEY, MIGRATION_STAMP_KEY, MIGRATION_TEXT, migrateLegacyProviderEnv, migrationStatus } from '../chat/credentialMigration'
import { createCredentialStore } from '../chat/credentialStore'
import type { SessionDatabase } from '../db'
import { freshTestDatabase } from './helpers/testDatabase'

const PROTO = '__proto__'
/** An object with own entries under computed keys: the literal `{ __proto__: … }` sets the prototype instead. */
const envOf = (...pairs: Array<[string, string]>): Record<string, string> => Object.fromEntries(pairs)
/** Own entries only, by descriptor: an inherited accessor (Object.prototype.constructor) never counts. */
const own = (object: object, name: string): unknown =>
  Object.hasOwn(object, name) ? Object.getOwnPropertyDescriptor(object, name)!.value : undefined

let root: string
let home: string
let db: SessionDatabase

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-cred-mig-res-')))
  home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  db = freshTestDatabase(path.join(root, 'test.db'))
})

afterEach(() => {
  db.close()
  fs.rmSync(root, { recursive: true, force: true })
})

const storeFile = () => path.join(home, '.kawai', 'credentials.json')
const seedMap = (env: Record<string, string>) => db.setAppSetting(CHAT_PROVIDER_ENV_KEY, JSON.stringify(env))
const settings = () => db.db.query('SELECT key, value FROM app_settings ORDER BY key').all() as { key: string; value: string }[]
const storeBytes = () => (fs.existsSync(storeFile()) ? fs.readFileSync(storeFile(), 'utf8') : null)
const complete = (skipped: string[], ignored: string[]): CredentialMigrationState =>
  ({ state: 'complete', text: ignored.length > 0 ? MIGRATION_TEXT.ignored : null, skipped, ignored })

/** One server start: a fresh store and one migration run; what a name's delivery came to. */
async function start() {
  const store = createCredentialStore(storeFile())
  const state = await migrateLegacyProviderEnv({ db, store })
  const composition = new CredentialComposition({ store, seed: {}, processEnv: () => ({}) })
  const delivery = deliveryEnv(resolutionEnv(composition.overrides(), {}), new Set())
  return { state, migration: composition.listing(new Set(), state).migration, delivered: (name: string) => own(delivery, name) }
}

describe('table M — a residual map beside the stamp, holding a refused name', () => {
  // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Migration skips a legacy `__proto__` entry
  test('M2: a residual map holding __proto__ is ignored and lists the name with the fixed text at the start and at the restart — no write, the map and stamp as found', async () => {
    const cases = [
      { residual: envOf([PROTO, 'zq-res-proto'], ['RESIDUAL_A', 'zq-res-a']), ignored: ['RESIDUAL_A', PROTO] },
      { residual: envOf([PROTO, 'zq-res-proto']), ignored: [PROTO] },
    ]
    for (const { residual, ignored } of cases) {
      // A completed migration that skipped nothing, then a map written back beside its stamp.
      db.setAppSetting(MIGRATION_STAMP_KEY, JSON.stringify({ version: 1, skipped: [] }))
      seedMap(residual)
      const before = { rows: settings(), bytes: storeBytes() }
      const expected = complete([], ignored)
      const names = Object.keys(residual)
      expect({ names, status: migrationStatus(db) }).toEqual({ names, status: expected })
      for (const nth of ['start', 'restart']) {
        const run = await start()
        // The names and the fixed text, names only; the two rows and the store as found.
        expect({ names, nth, state: run.state, migration: run.migration, rows: settings(), bytes: storeBytes() })
          .toEqual({ names, nth, state: expected, migration: expected, rows: before.rows, bytes: before.bytes })
        // Never delivered, the refused name included.
        expect(names.map(name => [name, run.delivered(name)])).toEqual(names.map(name => [name, undefined]))
        expect(JSON.stringify([run.state, run.migration])).not.toContain('zq-res')
      }
    }
  })

  test('the names admission keeps are listed as before, and a remainder the validator refuses lists nothing, its row standing', async () => {
    const rows = [
      // I2: sorted beside the stamp's own skip names.
      {
        residual: envOf(['prototype', 'zq-res-prototype'], ['Mixed_Legacy_Name', 'zq-res-mixed'], ['constructor', 'zq-res-constructor']),
        expected: complete(['OLD_SKIP'], ['Mixed_Legacy_Name', 'constructor', 'prototype']),
      },
      // Unreadable to the validator: no name is listed and no text shown, as for every
      // unreadable residual map; the map's row is what carries its names on.
      { residual: envOf([PROTO, 'zq-res-proto'], ['BAD-NAME', 'zq-res-bad']), expected: complete(['OLD_SKIP'], []) },
    ]
    for (const { residual, expected } of rows) {
      db.setAppSetting(MIGRATION_STAMP_KEY, JSON.stringify({ version: 1, skipped: ['OLD_SKIP'] }))
      seedMap(residual)
      const before = settings()
      const run = await start()
      expect({ names: Object.keys(residual), state: run.state, rows: settings() }).toEqual({ names: Object.keys(residual), state: expected, rows: before })
      expect(JSON.stringify(run.state)).not.toContain('zq-res')
    }
  })
})
