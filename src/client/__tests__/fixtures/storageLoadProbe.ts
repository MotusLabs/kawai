// storageLoadProbe.ts - One fresh page load for storageMigrationReload.test.ts
// (rename-agentboard-to-kawai Decision 7, table K rows K3 and K3a). A child
// process stands in for a reload: its module registry is new, and only the
// persistent map the parent hands it survives. It installs a `localStorage`
// over that map (`alters` appends a byte to every write, like a storage
// layer that changes what it stores), runs the client entry's migration
// module, records the map as the migration left it, then loads the real
// settings store and prints one JSON line.
import fs from 'node:fs'

const [mapFile, setMode] = process.argv.slice(2) as [string, 'ok' | 'alters']
const map = new Map<string, string>(Object.entries(JSON.parse(fs.readFileSync(mapFile, 'utf8')) as Record<string, string>))
const storage = {
  getItem: (key: string) => map.get(key) ?? null,
  setItem: (key: string, value: string) => { map.set(key, setMode === 'alters' ? `${value}#` : value) },
  removeItem: (key: string) => { map.delete(key) },
  clear: () => map.clear(),
  key: (index: number) => [...map.keys()][index] ?? null,
  get length() { return map.size },
}
const globalAny = globalThis as { localStorage?: unknown; window?: unknown }
globalAny.localStorage = storage
globalAny.window = { localStorage: storage }

const { storageMigrationOutcomes } = await import('../../storageMigration')
const afterMigration = Object.fromEntries(map)
const { useSettingsStore } = await import('../../stores/settingsStore')
fs.writeFileSync(mapFile, JSON.stringify(Object.fromEntries(map)))
process.stdout.write(`LOAD ${JSON.stringify({
  outcome: storageMigrationOutcomes['kawai-settings'],
  afterMigration,
  chatFontSize: useSettingsStore.getState().chatFontSize,
})}\n`)
process.exit(0)
