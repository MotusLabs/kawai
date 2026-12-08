// storageMigrationReload.test.ts - Table K rows K3 and K3a across real fresh
// loads (rename-agentboard-to-kawai Decision 7; Lead decision-a114735a). Each
// load is a child process (fixtures/storageLoadProbe.ts) running the client
// entry's migration module and the real settings store over the persistent
// map the previous load left. An altered write leaves an unusable new value:
// every later load keeps both keys and hydrates the readable legacy settings.
// The control: a usable new value (another tab's) wins on reload and the
// legacy key goes (K3).
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PROBE = path.join(import.meta.dir, 'fixtures', 'storageLoadProbe.ts')
const LEGACY_BYTES = '{"state":{"chatFontSize":18},"version":7}'
const OTHER_TAB_BYTES = '{"state":{"chatFontSize":15},"version":7}'
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

interface Load {
  outcome: string
  afterMigration: Record<string, string>
  chatFontSize: number
}

/** A persistent map that survives from one fresh load to the next. */
function persistentMap(initial: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-storage-reload-'))
  dirs.push(dir)
  const file = path.join(dir, 'localStorage.json')
  fs.writeFileSync(file, JSON.stringify(initial))
  return file
}

function freshLoad(mapFile: string, setMode: 'ok' | 'alters'): Load {
  const child = Bun.spawnSync([process.execPath, PROBE, mapFile, setMode], { env: { ...process.env }, stdout: 'pipe', stderr: 'pipe' })
  const line = child.stdout.toString().split('\n').find((entry) => entry.startsWith('LOAD '))
  if (child.exitCode !== 0 || !line) throw new Error(`load failed: exit ${child.exitCode}\n${child.stderr.toString()}`)
  return JSON.parse(line.slice('LOAD '.length)) as Load
}

describe('K3 and K3a across fresh loads', () => {
  // @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › A failed copy keeps the legacy settings
  // @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › An unusable new value keeps the legacy settings
  test('K3a: after an altered write, every fresh load keeps both keys and hydrates the legacy settings', () => {
    const mapFile = persistentMap({ 'agentboard-settings': LEGACY_BYTES })

    const first = freshLoad(mapFile, 'alters')
    expect(first.outcome).toBe('retained')
    expect(first.afterMigration).toEqual({ 'agentboard-settings': LEGACY_BYTES, 'kawai-settings': `${LEGACY_BYTES}#` })
    expect(first.chatFontSize).toBe(18)

    for (const load of [2, 3]) {
      const reload = freshLoad(mapFile, 'ok')
      expect({ load, outcome: reload.outcome }).toEqual({ load, outcome: 'retained' })
      // The migration removed nothing: the readable legacy bytes are still durable.
      expect({ load, legacy: reload.afterMigration['agentboard-settings'] }).toEqual({ load, legacy: LEGACY_BYTES })
      expect({ load, next: reload.afterMigration['kawai-settings'] }).toEqual({ load, next: `${LEGACY_BYTES}#` })
      expect({ load, chatFontSize: reload.chatFontSize }).toEqual({ load, chatFontSize: 18 })
    }
  })

  // @covers: runtime-naming › Browser settings carry over to the Kawai storage keys › New key is never overwritten
  test('K3 control: a usable new value from another tab wins on reload and the legacy key goes', () => {
    const mapFile = persistentMap({ 'agentboard-settings': LEGACY_BYTES, 'kawai-settings': OTHER_TAB_BYTES })
    const reload = freshLoad(mapFile, 'ok')
    expect(reload.outcome).toBe('kept-new')
    expect(reload.afterMigration).toEqual({ 'kawai-settings': OTHER_TAB_BYTES })
    expect(reload.chatFontSize).toBe(15)
  })
})
