// @reads: src/client/main.tsx
// storageMigrationEntry.test.ts - Ordering oracle K7 (rename-agentboard-to-kawai
// Decision 7): the client entry actively imports the storage-key migration
// before anything that loads a persisted store, and the four stores read the
// new `kawai-*` keys. The scanner ignores commented-out imports, and the
// hydration test runs the entry's own active imports that precede `./App`
// (read from `main.tsx`, never listed by hand), so an entry without the
// migration import leaves the legacy key in place and fails the persistence
// assertions.
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const CLIENT_DIR = path.resolve(import.meta.dir, '..')
const ENTRY = path.join(CLIENT_DIR, 'main.tsx')

/** The module specifiers of a module's active top-level imports, in order (comments removed first). */
function entryImports(source: string): string[] {
  const active = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  return [...active.matchAll(/^import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map((match) => match[1]!)
}

/** The entry's active imports that run before `./App`, as importable paths. */
function importsBeforeApp(source: string): string[] {
  const imports = entryImports(source)
  const app = imports.indexOf('./App')
  expect(app).toBeGreaterThan(-1)
  return imports.slice(0, app).map((specifier) => (specifier.startsWith('.') ? path.join(CLIENT_DIR, specifier) : specifier))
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
  test('main.tsx actively imports the storage migration first', () => {
    const imports = entryImports(fs.readFileSync(ENTRY, 'utf8'))
    expect(imports[0]).toBe('./storageMigration')
    expect(imports.indexOf('./App')).toBeGreaterThan(0)
  })

  test('negative controls: the scanner sees a reordered entry and ignores a commented-out import', () => {
    expect(entryImports("import App from './App'\nimport './storageMigration'\n")).toEqual(['./App', './storageMigration'])
    expect(entryImports("/* import './storageMigration' */\nimport React from 'react'\nimport App from './App'\n")).toEqual(['react', './App'])
    expect(entryImports("// import './storageMigration'\nimport App from './App'\n")).toEqual(['./App'])
    const disabled = "/*\nimport './storageMigration'\n*/\nimport App from './App'\n"
    expect(importsBeforeApp(disabled)).toEqual([])
  })

  test('the entry imports move the legacy bytes to kawai-* before the four stores hydrate', async () => {
    const storage = new MapStorage()
    const settings = JSON.stringify({ state: { chatFontSize: 18 }, version: 7 })
    const theme = JSON.stringify({ state: { theme: 'light' }, version: 0 })
    storage.setItem('agentboard-settings', settings)
    storage.setItem('agentboard-theme', theme)
    const globalAny = globalThis as { localStorage?: unknown; window?: unknown }
    globalAny.localStorage = storage
    globalAny.window ??= { localStorage: storage }

    for (const module of importsBeforeApp(fs.readFileSync(ENTRY, 'utf8'))) await import(module)
    const { useSettingsStore } = await import('../stores/settingsStore')
    const { useThemeStore } = await import('../stores/themeStore')
    const { useWorkspaceStore } = await import('../stores/workspaceStore')
    const { useSessionStore } = await import('../stores/sessionStore')

    // The copy is durable and the legacy keys are gone: the entry ran the migration.
    expect(storage.getItem('kawai-settings')).toBe(settings)
    expect(storage.getItem('kawai-theme')).toBe(theme)
    expect(storage.getItem('agentboard-settings')).toBeNull()
    expect(storage.getItem('agentboard-theme')).toBeNull()
    const { storageMigrationOutcomes } = await import('../storageMigration')
    expect(storageMigrationOutcomes).toEqual({
      'kawai-settings': 'migrated',
      'kawai-theme': 'migrated',
      'kawai-workspace': 'none',
      'kawai-session': 'none',
    })
    expect(useSettingsStore.getState().chatFontSize).toBe(18)
    expect(useThemeStore.getState().theme).toBe('light')
    expect([
      useSettingsStore.persist.getOptions().name,
      useThemeStore.persist.getOptions().name,
      useWorkspaceStore.persist.getOptions().name,
      useSessionStore.persist.getOptions().name,
    ]).toEqual(['kawai-settings', 'kawai-theme', 'kawai-workspace', 'kawai-session'])
  })
})
