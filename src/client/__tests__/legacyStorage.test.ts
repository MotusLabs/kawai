// legacyStorage.test.ts - Table K (K1–K6, K3a, K8, K9) verbatim for the browser
// storage key rename (rename-agentboard-to-kawai Decision 7), over a fake
// persistent `localStorage` whose `setItem` can throw `QuotaExceededError`,
// silently drop or alter the write, or race another tab's write, while
// `getItem` and `removeItem` keep working.
import { afterEach, describe, expect, test } from 'bun:test'
import { migrateLegacyStorageKeys, migrateStorageKey, resetRetainedKeys, STORAGE_KEY_RENAMES, withLegacyFallback, type StorageKeyOutcome } from '../utils/legacyStorage'
import { safeStorage } from '../utils/storage'

type SetMode = 'ok' | 'throws' | 'drops' | 'alters' | 'competes'

class FakeStorage {
  readonly map = new Map<string, string>()
  setMode: SetMode = 'ok'
  getThrows = false
  writes: string[] = []
  removals: string[] = []

  getItem(key: string): string | null {
    if (this.getThrows) throw new Error('SecurityError: storage disabled')
    return this.map.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.writes.push(key)
    if (this.setMode === 'throws') {
      const error = new Error('quota exceeded')
      error.name = 'QuotaExceededError'
      throw error
    }
    if (this.setMode === 'drops') return
    // 'competes': another tab writes the same key right after this write lands.
    this.map.set(key, this.setMode === 'alters' ? `${value}#` : this.setMode === 'competes' ? OTHER_TAB_BYTES : value)
  }

  removeItem(key: string): void {
    this.removals.push(key)
    this.map.delete(key)
  }
}

const globalAny = globalThis as { localStorage?: unknown }
const originalLocalStorage = globalAny.localStorage
afterEach(() => {
  resetRetainedKeys()
  if (originalLocalStorage === undefined) delete globalAny.localStorage
  else globalAny.localStorage = originalLocalStorage
})

const LEGACY = 'agentboard-settings'
const NEXT = 'kawai-settings'
const NEW_BYTES = '{"state":{"chatFontSize":15},"version":7}'
const LEGACY_BYTES = '{"state":{"chatFontSize":18},"version":7}'
const MALFORMED = '{"state":{"chatFont'
const OTHER_TAB_BYTES = '{"state":{"chatFontSize":21},"version":7}'

interface Row {
  id: string
  next: string | null
  legacy: string | null
  setMode?: SetMode
  unavailable?: 'throws' | 'missing'
  outcome: StorageKeyOutcome
  /** The bytes the store hydrates from (`null`: defaults). */
  hydrates: string | null
  /** Persistent state after the migration. */
  after: { next: string | null; legacy: string | null }
}

// design.md "Acceptance oracles" › K, verbatim (K7 is the ordering oracle in
// storageMigrationEntry.test.ts).
const TABLE_K: Row[] = [
  { id: 'K1', next: NEW_BYTES, legacy: null, outcome: 'none', hydrates: NEW_BYTES, after: { next: NEW_BYTES, legacy: null } },
  { id: 'K2', next: null, legacy: LEGACY_BYTES, outcome: 'migrated', hydrates: LEGACY_BYTES, after: { next: LEGACY_BYTES, legacy: null } },
  { id: 'K3', next: NEW_BYTES, legacy: LEGACY_BYTES, outcome: 'kept-new', hydrates: NEW_BYTES, after: { next: NEW_BYTES, legacy: null } },
  { id: 'K3a (altered new value)', next: `${LEGACY_BYTES}#`, legacy: LEGACY_BYTES, outcome: 'retained', hydrates: LEGACY_BYTES, after: { next: `${LEGACY_BYTES}#`, legacy: LEGACY_BYTES } },
  { id: 'K3a (malformed new value)', next: MALFORMED, legacy: LEGACY_BYTES, outcome: 'retained', hydrates: LEGACY_BYTES, after: { next: MALFORMED, legacy: LEGACY_BYTES } },
  { id: 'K3a (no state object)', next: '{"version":7}', legacy: LEGACY_BYTES, outcome: 'retained', hydrates: LEGACY_BYTES, after: { next: '{"version":7}', legacy: LEGACY_BYTES } },
  { id: 'K4', next: null, legacy: null, outcome: 'none', hydrates: null, after: { next: null, legacy: null } },
  { id: 'K5 (getItem throws)', next: NEW_BYTES, legacy: LEGACY_BYTES, unavailable: 'throws', outcome: 'unavailable', hydrates: null, after: { next: NEW_BYTES, legacy: LEGACY_BYTES } },
  { id: 'K5 (no localStorage)', next: null, legacy: null, unavailable: 'missing', outcome: 'unavailable', hydrates: null, after: { next: null, legacy: null } },
  { id: 'K6', next: null, legacy: MALFORMED, outcome: 'migrated', hydrates: MALFORMED, after: { next: MALFORMED, legacy: null } },
  { id: 'K8', next: null, legacy: LEGACY_BYTES, setMode: 'throws', outcome: 'retained', hydrates: LEGACY_BYTES, after: { next: null, legacy: LEGACY_BYTES } },
  { id: 'K9 (read-back absent)', next: null, legacy: LEGACY_BYTES, setMode: 'drops', outcome: 'retained', hydrates: LEGACY_BYTES, after: { next: null, legacy: LEGACY_BYTES } },
  { id: 'K9 (read-back differs)', next: null, legacy: LEGACY_BYTES, setMode: 'alters', outcome: 'retained', hydrates: LEGACY_BYTES, after: { next: `${LEGACY_BYTES}#`, legacy: LEGACY_BYTES } },
]

function seed(row: Row): FakeStorage {
  const fake = new FakeStorage()
  if (row.next !== null) fake.map.set(NEXT, row.next)
  if (row.legacy !== null) fake.map.set(LEGACY, row.legacy)
  fake.setMode = row.setMode ?? 'ok'
  return fake
}

describe('migrateStorageKey — table K', () => {
  // @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › Settings survive the upgrade
  // @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › New key is never overwritten
  test('table K rows K1-K6, K3a, K8, K9 hold verbatim', () => {
    for (const row of TABLE_K) {
      const fake = seed(row)
      if (row.unavailable === 'missing') delete globalAny.localStorage
      else globalAny.localStorage = fake
      if (row.unavailable === 'throws') fake.getThrows = true

      const outcome = migrateStorageKey(LEGACY, NEXT)
      expect({ row: row.id, outcome }).toEqual({ row: row.id, outcome: row.outcome })

      // The store's persist storage: safeStorage wrapped with the fallback.
      const hydrated = withLegacyFallback(safeStorage, LEGACY).getItem(NEXT)
      expect({ row: row.id, hydrated }).toEqual({ row: row.id, hydrated: row.hydrates })

      fake.getThrows = false
      const after = { next: fake.map.get(NEXT) ?? null, legacy: fake.map.get(LEGACY) ?? null }
      expect({ row: row.id, after }).toEqual({ row: row.id, after: row.after })
      if (row.outcome === 'none' || row.outcome === 'unavailable') {
        expect({ row: row.id, writes: fake.writes, removals: fake.removals }).toEqual({ row: row.id, writes: [], removals: [] })
      }
      if (row.outcome === 'kept-new') expect({ row: row.id, writes: fake.writes }).toEqual({ row: row.id, writes: [] })
      // K3a: an existing new value is never written over and nothing is removed.
      if (row.id.startsWith('K3a')) expect({ row: row.id, writes: fake.writes, removals: fake.removals }).toEqual({ row: row.id, writes: [], removals: [] })
    }
  })

  // @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › A failed copy keeps the legacy settings
  test('K8 reload control: the legacy key survives a reload and the copy is retried', () => {
    const fake = seed({ id: 'K8', next: null, legacy: LEGACY_BYTES, setMode: 'throws' } as Row)
    globalAny.localStorage = fake
    expect(migrateStorageKey(LEGACY, NEXT)).toBe('retained')
    // A reload: the persistent map is all that survives.
    const reloaded = new FakeStorage()
    for (const [key, value] of fake.map) reloaded.map.set(key, value)
    reloaded.setMode = 'throws'
    globalAny.localStorage = reloaded
    expect(reloaded.map.get(LEGACY)).toBe(LEGACY_BYTES)
    expect(migrateStorageKey(LEGACY, NEXT)).toBe('retained')
    expect(withLegacyFallback(safeStorage, LEGACY).getItem(NEXT)).toBe(LEGACY_BYTES)
    // Storage recovers: the next load completes the copy.
    reloaded.setMode = 'ok'
    expect(migrateStorageKey(LEGACY, NEXT)).toBe('migrated')
    expect({ next: reloaded.map.get(NEXT), legacy: reloaded.map.get(LEGACY) ?? null }).toEqual({ next: LEGACY_BYTES, legacy: null })
  })

  test('K9 competing-writer control: another tab\'s new-key bytes are kept, and this load hydrates the legacy bytes', () => {
    const fake = seed({ id: 'K9', next: null, legacy: LEGACY_BYTES, setMode: 'competes' } as Row)
    globalAny.localStorage = fake
    expect(migrateStorageKey(LEGACY, NEXT)).toBe('retained')
    // Neither persistent value is removed: the new key holds the other tab's bytes.
    expect({ next: fake.map.get(NEXT), legacy: fake.map.get(LEGACY) }).toEqual({ next: OTHER_TAB_BYTES, legacy: LEGACY_BYTES })
    expect(fake.removals).toEqual([])
    expect(withLegacyFallback(safeStorage, LEGACY).getItem(NEXT)).toBe(LEGACY_BYTES)
    // The valid-new control: the next load finds a usable new value (K3), keeps it, and drops the legacy key.
    resetRetainedKeys()
    fake.setMode = 'ok'
    expect(migrateStorageKey(LEGACY, NEXT)).toBe('kept-new')
    expect({ next: fake.map.get(NEXT), legacy: fake.map.get(LEGACY) ?? null }).toEqual({ next: OTHER_TAB_BYTES, legacy: null })
    expect(withLegacyFallback(safeStorage, LEGACY).getItem(NEXT)).toBe(OTHER_TAB_BYTES)
  })

  test('the four keys migrate independently', () => {
    const fake = new FakeStorage()
    fake.map.set('agentboard-theme', '{"state":{"theme":"light"},"version":0}')
    fake.map.set('kawai-workspace', '{"state":{"leftPaneFraction":0.4},"version":0}')
    fake.map.set('agentboard-workspace', '{"state":{"leftPaneFraction":0.3},"version":0}')
    globalAny.localStorage = fake
    expect(migrateLegacyStorageKeys()).toEqual({
      'kawai-settings': 'none',
      'kawai-theme': 'migrated',
      'kawai-workspace': 'kept-new',
      'kawai-session': 'none',
    })
    expect(STORAGE_KEY_RENAMES.map(([legacy]) => legacy)).toEqual([
      'agentboard-settings', 'agentboard-theme', 'agentboard-workspace', 'agentboard-session',
    ])
    expect(fake.map.get('kawai-theme')).toBe('{"state":{"theme":"light"},"version":0}')
    expect(fake.map.get('kawai-workspace')).toBe('{"state":{"leftPaneFraction":0.4},"version":0}')
    expect(fake.map.has('agentboard-workspace')).toBe(false)
  })

  test('the fallback writes and removes only the new key', () => {
    const fake = new FakeStorage()
    fake.map.set(LEGACY, LEGACY_BYTES)
    globalAny.localStorage = fake
    const storage = withLegacyFallback(safeStorage, LEGACY)
    storage.setItem(NEXT, NEW_BYTES)
    expect(storage.getItem(NEXT)).toBe(NEW_BYTES)
    storage.removeItem(NEXT)
    expect(fake.map.get(LEGACY)).toBe(LEGACY_BYTES)
    expect(fake.removals).toEqual([NEXT])
  })
})
