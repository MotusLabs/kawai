// storageMigrationRetained.test.ts - Table K row K8 through the client entry's
// migration module and the real stores (rename-agentboard-to-kawai Decision 7,
// task 2.2): when every persistent write fails, the legacy keys stay in
// persistent storage and each store still hydrates from their bytes through
// its legacy fallback. Its own file, so the stores load after the failing
// storage is installed.
import { describe, expect, test } from 'bun:test'

class QuotaStorage {
  readonly map = new Map<string, string>()
  getItem(key: string): string | null { return this.map.get(key) ?? null }
  setItem(): void {
    const error = new Error('quota exceeded')
    error.name = 'QuotaExceededError'
    throw error
  }
  removeItem(key: string): void { this.map.delete(key) }
  clear(): void { this.map.clear() }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null }
  get length(): number { return this.map.size }
}

describe('K8 through the client entry', () => {
  // @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › A failed copy keeps the legacy settings
  test('a quota-failing write keeps every legacy key and its settings in effect', async () => {
    const storage = new QuotaStorage()
    const settings = JSON.stringify({ state: { chatFontSize: 18 }, version: 7 })
    const theme = JSON.stringify({ state: { theme: 'light' }, version: 0 })
    const workspace = JSON.stringify({ state: { leftPaneFraction: 0.31 }, version: 0 })
    storage.map.set('agentboard-settings', settings)
    storage.map.set('agentboard-theme', theme)
    storage.map.set('agentboard-workspace', workspace)
    const globalAny = globalThis as { localStorage?: unknown; window?: unknown }
    globalAny.localStorage = storage
    globalAny.window ??= { localStorage: storage }

    const { storageMigrationOutcomes } = await import('../storageMigration')
    const { useSettingsStore } = await import('../stores/settingsStore')
    const { useThemeStore } = await import('../stores/themeStore')

    expect(storageMigrationOutcomes['kawai-settings']).toBe('retained')
    expect(storageMigrationOutcomes['kawai-theme']).toBe('retained')
    expect(useSettingsStore.getState().chatFontSize).toBe(18)
    expect(useThemeStore.getState().theme).toBe('light')
    expect([...storage.map.keys()].sort()).toEqual(['agentboard-settings', 'agentboard-theme', 'agentboard-workspace'])
    expect(storage.map.get('agentboard-settings')).toBe(settings)
  })
})
