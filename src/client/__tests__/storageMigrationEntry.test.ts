// @reads: src/client/main.tsx
// storageMigrationEntry.test.ts - Ordering oracle K7 (rename-agentboard-to-kawai
// Decision 7): the client entry imports the storage-key migration before
// anything that loads a persisted store, and the four stores read the new
// `kawai-*` keys with the legacy bytes as their fallback. The stores are
// imported dynamically, after a fake `localStorage` holds legacy keys, in
// the order `main.tsx` imports them.
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const ENTRY = path.resolve(import.meta.dir, '../main.tsx')

/** The module specifiers of `main.tsx`'s top-level imports, in order. */
function entryImports(source: string): string[] {
  return [...source.matchAll(/^import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map((match) => match[1]!)
}

class MapStorage {
  readonly map = new Map<string, string>()
  getItem(key: string): string | null { return this.map.get(key) ?? null }
  setItem(key: string, value: string): void { this.map.set(key, value) }
  removeItem(key: string): void { this.map.delete(key) }
  clear(): void { this.map.clear() }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null }
  get length(): number { return this.map.size }
}

describe('K7: migration before hydration through the client entry', () => {
  test('main.tsx imports the storage migration first', () => {
    const imports = entryImports(fs.readFileSync(ENTRY, 'utf8'))
    expect(imports[0]).toBe('./storageMigration')
    expect(imports.indexOf('./App')).toBeGreaterThan(0)
  })

  test('negative control: the import scanner sees a reordered entry', () => {
    expect(entryImports("import App from './App'\nimport './storageMigration'\n")).toEqual(['./App', './storageMigration'])
  })

  test('legacy keys reach the four stores under the kawai-* names', async () => {
    const storage = new MapStorage()
    storage.setItem('agentboard-settings', JSON.stringify({ state: { chatFontSize: 18 }, version: 7 }))
    storage.setItem('agentboard-theme', JSON.stringify({ state: { theme: 'light' }, version: 0 }))
    const globalAny = globalThis as { localStorage?: unknown; window?: unknown }
    globalAny.localStorage = storage
    globalAny.window ??= { localStorage: storage }

    const { storageMigrationOutcomes } = await import('../storageMigration')
    const { useSettingsStore } = await import('../stores/settingsStore')
    const { useThemeStore } = await import('../stores/themeStore')
    const { useWorkspaceStore } = await import('../stores/workspaceStore')
    const { useSessionStore } = await import('../stores/sessionStore')

    expect(storageMigrationOutcomes).toEqual({
      'kawai-settings': 'migrated',
      'kawai-theme': 'migrated',
      'kawai-workspace': 'none',
      'kawai-session': 'none',
    })
    expect(useSettingsStore.getState().chatFontSize).toBe(18)
    expect(useThemeStore.getState().theme).toBe('light')
    expect(storage.getItem('agentboard-settings')).toBeNull()
    expect(storage.getItem('agentboard-theme')).toBeNull()
    expect([
      useSettingsStore.persist.getOptions().name,
      useThemeStore.persist.getOptions().name,
      useWorkspaceStore.persist.getOptions().name,
      useSessionStore.persist.getOptions().name,
    ]).toEqual(['kawai-settings', 'kawai-theme', 'kawai-workspace', 'kawai-session'])
  })
})
