// updateSwap.test.ts - the all-or-restore swap. Every live path comes from
// the staged release on success; a failure placing a later path restores the
// earlier ones so the install is unchanged; nothing else in the root is
// touched and no aside copies survive. A legacy root swaps three paths
// (`bin/kawai`, `bin/agentboard`, `dist/client`; rename-agentboard-to-kawai
// table U row U2), and property PU checks all-or-restore over seeded failure
// points, including a `bin/kawai` that did not exist before.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractTarball, swapInstallPaths } from '../updates/updateSwap'
import { recoverInterruptedSwap, SWAP_DONE, SWAP_PENDING, writeSwapRecord } from '../updates/updateSwapRecovery'
import { propertyCases } from './helpers/propertyCases'

const TWO_PATHS = ['bin/kawai', 'dist/client']
const LEGACY_PATHS = ['bin/kawai', 'bin/agentboard', 'dist/client']

let workRoot = ''
let root = ''
let stagedRoot = ''

beforeEach(() => {
  workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-update-swap-'))
  root = path.join(workRoot, 'live')
  stagedRoot = path.join(workRoot, 'staged')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(stagedRoot, { recursive: true })
})

afterEach(() => {
  fs.rmSync(workRoot, { recursive: true, force: true })
})

function seedTree(base: string, marker: string, binaries: string[] = ['kawai']): void {
  fs.mkdirSync(path.join(base, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(base, 'dist', 'client'), { recursive: true })
  for (const name of binaries) {
    fs.writeFileSync(path.join(base, 'bin', name), `#!/bin/sh\n# ${marker}\n`, { mode: 0o755 })
  }
  fs.writeFileSync(path.join(base, 'dist', 'client', 'index.html'), `<html>${marker}</html>`)
}

/** File paths + contents under a root, proving exactly what changed. */
const snapshot = (base: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const entry of fs.readdirSync(base, { recursive: true })) {
    const full = path.join(base, String(entry))
    if (fs.statSync(full).isFile()) out[String(entry)] = fs.readFileSync(full, 'utf8')
  }
  return out
}

function swapError(run: () => void): string {
  try {
    run()
  } catch (cause) {
    return String((cause as Error).message)
  }
  return 'no error'
}

describe('swapInstallPaths', () => {
  test('replaces both live paths from the staged release', () => {
    seedTree(root, 'old')
    seedTree(stagedRoot, 'new')
    swapInstallPaths({ root, stagedRoot, livePaths: TWO_PATHS })
    const after = snapshot(root)
    expect(after['bin/kawai']).toContain('new')
    expect(after['dist/client/index.html']).toContain('new')
    // No aside copies or staging leftovers remain in the live root.
    expect(Object.keys(after).sort()).toEqual(['bin/kawai', 'dist/client/index.html'])
    // The executable bit survives the move (tar preserved it in staging).
    expect(fs.statSync(path.join(root, 'bin', 'kawai')).mode & 0o777).toBe(0o755)
  })

  test('U2: a legacy root gets bin/kawai beside bin/agentboard, both from the release', () => {
    seedTree(root, 'old', ['agentboard'])
    seedTree(stagedRoot, 'new', ['kawai', 'agentboard'])
    swapInstallPaths({ root, stagedRoot, livePaths: LEGACY_PATHS })
    const after = snapshot(root)
    expect(Object.keys(after).sort()).toEqual(['bin/agentboard', 'bin/kawai', 'dist/client/index.html'])
    expect(after['bin/kawai']).toBe(after['bin/agentboard'])
    expect(after['bin/kawai']).toContain('new')
    expect(after['dist/client/index.html']).toContain('new')
  })

  test('a failure on the third legacy path restores all three, and the new bin/kawai is removed', () => {
    seedTree(root, 'old', ['agentboard'])
    // Staged release without dist/client: the third placement fails after
    // bin/kawai (fresh) and bin/agentboard (moved aside) were placed.
    fs.mkdirSync(path.join(stagedRoot, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(stagedRoot, 'bin', 'kawai'), 'new')
    fs.writeFileSync(path.join(stagedRoot, 'bin', 'agentboard'), 'new')
    const before = snapshot(root)
    expect(swapError(() => swapInstallPaths({ root, stagedRoot, livePaths: LEGACY_PATHS }))).toContain(
      'The previous install was restored unchanged',
    )
    expect(snapshot(root)).toEqual(before)
    expect(fs.existsSync(path.join(root, 'bin', 'kawai'))).toBe(false)
  })

  test('a failure placing the second path restores the first, unchanged', () => {
    seedTree(root, 'old')
    // Partial staged release: bin present, dist/client missing — the second
    // placement fails after the binary was already swapped.
    fs.mkdirSync(path.join(stagedRoot, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(stagedRoot, 'bin', 'kawai'), '#!/bin/sh\n# new\n', { mode: 0o755 })
    const before = snapshot(root)
    expect(swapError(() => swapInstallPaths({ root, stagedRoot, livePaths: TWO_PATHS }))).toContain('ERR_UPDATE_SWAP_FAILED')
    expect(snapshot(root)).toEqual(before)
  })

  test('a failure placing the first path restores its own aside copy', () => {
    seedTree(root, 'old')
    // Staged release missing its binary: the first placement fails after the
    // live binary was already moved aside.
    fs.mkdirSync(path.join(stagedRoot, 'dist', 'client'), { recursive: true })
    fs.writeFileSync(path.join(stagedRoot, 'dist', 'client', 'index.html'), '<html>new</html>')
    const before = snapshot(root)
    expect(swapError(() => swapInstallPaths({ root, stagedRoot, livePaths: TWO_PATHS }))).toContain('ERR_UPDATE_SWAP_FAILED')
    expect(snapshot(root)).toEqual(before)
  })

  test('populates a fresh install root (source-run install)', () => {
    seedTree(stagedRoot, 'new')
    swapInstallPaths({ root, stagedRoot, livePaths: TWO_PATHS })
    const after = snapshot(root)
    expect(after['bin/kawai']).toContain('new')
    expect(after['dist/client/index.html']).toContain('new')
  })

  test('a failed fresh install leaves no partial binary behind', () => {
    // Partial staged release: bin present, dist/client missing — the second
    // placement fails after the fresh binary was already placed. With no
    // aside copies to restore, rollback must remove what was placed.
    fs.mkdirSync(path.join(stagedRoot, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(stagedRoot, 'bin', 'kawai'), '#!/bin/sh\n# new\n', { mode: 0o755 })
    expect(swapError(() => swapInstallPaths({ root, stagedRoot, livePaths: TWO_PATHS }))).toContain('ERR_UPDATE_SWAP_FAILED')
    expect(snapshot(root)).toEqual({})
  })
})

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The four starting layouts PU draws from: which old paths exist, and the swap's paths. */
const LAYOUTS = [
  { name: 'kawai root', old: ['kawai'], livePaths: TWO_PATHS },
  { name: 'legacy root, first bin/kawai', old: ['agentboard'], livePaths: LEGACY_PATHS },
  { name: 'legacy root with bin/kawai', old: ['kawai', 'agentboard'], livePaths: LEGACY_PATHS },
  { name: 'fresh root', old: null, livePaths: TWO_PATHS },
] as const

describe('property PU: swap all-or-restore', () => {
  const SEED = 0x4b415735
  const CASES = 100
  test('PU: seeded failure points over the two- and three-path swaps leave every path new or every path old (100 cases)', () => {
    const rand = mulberry32(SEED)
    const runs = propertyCases(CASES)
    for (let index = 0; index < CASES; index += 1) {
      const layout = LAYOUTS[Math.floor(rand() * LAYOUTS.length)]!
      // Renames per run: the record's two, then at most two per path; a fault
      // index past them means "no failure". `faults` 2 also fails the next
      // rename, which is the rollback's undo of the failed placement (or of
      // the last placed path).
      const failAt = Math.floor(rand() * (2 * layout.livePaths.length + 3))
      const faults = rand() < 0.5 ? 1 : 2
      if (index >= runs) continue
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(stagedRoot, { recursive: true, force: true })
      fs.mkdirSync(root, { recursive: true })
      if (layout.old !== null) seedTree(root, 'old', [...layout.old])
      const binaries = layout.livePaths.filter((p) => p.startsWith('bin/')).map((p) => p.slice(4))
      seedTree(stagedRoot, 'new', binaries)
      const before = snapshot(root)

      const realRename = fs.renameSync.bind(fs)
      let calls = 0
      const rename = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        calls += 1
        if (calls > failAt && calls <= failAt + faults) throw new Error(`injected failure at rename ${calls - 1}`)
        return realRename(from, to)
      })
      let message = 'no error'
      try {
        swapInstallPaths({ root, stagedRoot, livePaths: layout.livePaths })
      } catch (cause) {
        message = String((cause as Error).message)
      } finally {
        rename.mockRestore()
      }

      const after = snapshot(root)
      const label = `case ${index} (${layout.name}, fail at ${failAt} x${faults})`
      if (message === 'no error') {
        const expected: Record<string, string> = {}
        for (const live of layout.livePaths) {
          if (live === 'dist/client') expected['dist/client/index.html'] = '<html>new</html>'
          else expected[live] = '#!/bin/sh\n# new\n'
        }
        expect({ label, after }).toEqual({ label, after: expected })
      } else if (message.includes('restored unchanged')) {
        expect({ label, after }).toEqual({ label, after: before })
      } else {
        // An undo failed: the report must say so, and the next run's recovery
        // must bring back every original byte before changing anything.
        expect({ label, notRestored: message.includes('NOT restored') }).toEqual({ label, notRestored: true })
        recoverInterruptedSwap(root, layout.livePaths)
        expect({ label, recovered: snapshot(root) }).toEqual({ label, recovered: before })
      }
    }
  })
})

describe('I5 dual faults and recovery (note-60201bc3)', () => {
  /** Fail the renames whose 1-based call numbers are listed; the rest run. */
  function failRenames(failing: number[]): { restore: () => void } {
    const realRename = fs.renameSync.bind(fs)
    let calls = 0
    const spy = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      calls += 1
      if (failing.includes(calls)) throw new Error(`injected rename fault ${calls}`)
      return realRename(from, to)
    })
    return { restore: () => spy.mockRestore() }
  }

  test('dual fault: the third path\'s placement and its undo fail; the report says NOT restored and keeps the original client', () => {
    seedTree(root, 'old', ['agentboard'])
    seedTree(stagedRoot, 'new', ['kawai', 'agentboard'])
    const before = snapshot(root)
    // Renames: 1-2 record; 3 place bin/kawai (fresh); 4-5 bin/agentboard;
    // 6 dist/client aside; 7 its placement (fails); then rollback in
    // reverse, whose first rename (8) is dist/client's undo (fails).
    const faults = failRenames([7, 8])
    let error = ''
    try {
      swapInstallPaths({ root, stagedRoot, livePaths: LEGACY_PATHS })
    } catch (cause) {
      error = String((cause as Error).message)
    } finally {
      faults.restore()
    }
    expect(error).toContain('injected rename fault 7')
    expect(error).toContain('injected rename fault 8')
    expect(error).toContain('NOT restored')
    expect(error).not.toContain('restored unchanged')
    const aside = path.join(root, 'dist', 'client.update-aside')
    expect(error).toContain(aside)
    // The two binaries were put back; the original client survives only at its aside.
    expect(fs.existsSync(path.join(root, 'dist', 'client'))).toBe(false)
    expect(fs.readFileSync(path.join(aside, 'index.html'), 'utf8')).toBe('<html>old</html>')
    expect(fs.readFileSync(path.join(root, 'bin', 'agentboard'), 'utf8')).toContain('old')
    expect(fs.existsSync(path.join(root, 'bin', 'kawai'))).toBe(false)

    // The retry: recovery puts the last original back before the new swap, which then lands.
    seedTree(stagedRoot, 'new', ['kawai', 'agentboard'])
    const seen: Array<Record<string, string>> = []
    const realRename = fs.renameSync.bind(fs)
    const watch = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).endsWith('.update-pending.tmp') && seen.length === 0) {
        // The retry's own record, mid-write, is not part of the install.
        const { [`${SWAP_PENDING}.tmp`]: _record, ...install } = snapshot(root)
        seen.push(install)
      }
      return realRename(from, to)
    })
    try {
      swapInstallPaths({ root, stagedRoot, livePaths: LEGACY_PATHS })
    } finally {
      watch.mockRestore()
    }
    // Before the retry recorded anything, the old install was whole again.
    expect(seen).toEqual([before])
    expect(snapshot(root)).toEqual({
      'bin/agentboard': '#!/bin/sh\n# new\n',
      'bin/kawai': '#!/bin/sh\n# new\n',
      'dist/client/index.html': '<html>new</html>',
    })
  })

  test('working-undo control: a failed third placement whose undo works reports restored unchanged', () => {
    seedTree(root, 'old', ['agentboard'])
    seedTree(stagedRoot, 'new', ['kawai', 'agentboard'])
    const before = snapshot(root)
    const faults = failRenames([7])
    let error = ''
    try {
      swapInstallPaths({ root, stagedRoot, livePaths: LEGACY_PATHS })
    } catch (cause) {
      error = String((cause as Error).message)
    } finally {
      faults.restore()
    }
    expect(error).toContain('The previous install was restored unchanged')
    expect(snapshot(root)).toEqual(before)
  })

  test('a crash before the swap completed: the next run puts every original back and removes fresh placements', () => {
    seedTree(root, 'old', ['agentboard'])
    const before = snapshot(root)
    // The state a crash leaves after bin/kawai (fresh) and bin/agentboard were placed and dist/client moved aside.
    writeSwapRecord(root, SWAP_PENDING, { livePaths: LEGACY_PATHS, fresh: ['bin/kawai'] })
    fs.writeFileSync(path.join(root, 'bin', 'kawai'), 'new')
    fs.renameSync(path.join(root, 'bin', 'agentboard'), path.join(root, 'bin', 'agentboard.update-aside'))
    fs.writeFileSync(path.join(root, 'bin', 'agentboard'), 'new')
    fs.renameSync(path.join(root, 'dist', 'client'), path.join(root, 'dist', 'client.update-aside'))
    recoverInterruptedSwap(root, LEGACY_PATHS)
    expect(snapshot(root)).toEqual(before)
  })

  test('a crash after the swap completed: stale asides go and the new install stays', () => {
    seedTree(root, 'new', ['kawai', 'agentboard'])
    fs.mkdirSync(path.join(root, 'dist', 'client.update-aside'))
    fs.writeFileSync(path.join(root, 'dist', 'client.update-aside', 'index.html'), '<html>old</html>')
    writeSwapRecord(root, SWAP_DONE, { livePaths: LEGACY_PATHS, fresh: [] })
    const expected = snapshot(root)
    delete expected['dist/client.update-aside/index.html']
    delete expected[SWAP_DONE]
    recoverInterruptedSwap(root, LEGACY_PATHS)
    expect(snapshot(root)).toEqual(expected)
  })

  test('an unreadable record refuses the run and deletes nothing', () => {
    seedTree(root, 'old')
    fs.renameSync(path.join(root, 'dist', 'client'), path.join(root, 'dist', 'client.update-aside'))
    fs.writeFileSync(path.join(root, SWAP_PENDING), '{not json')
    const before = snapshot(root)
    expect(swapError(() => recoverInterruptedSwap(root, TWO_PATHS))).toContain('could not be settled')
    expect(snapshot(root)).toEqual(before)
  })

  test('an older updater\'s aside: put back when its live path is missing, kept and refused when both exist', () => {
    seedTree(root, 'old')
    fs.renameSync(path.join(root, 'dist', 'client'), path.join(root, 'dist', 'client.update-aside'))
    recoverInterruptedSwap(root, TWO_PATHS)
    expect(fs.readFileSync(path.join(root, 'dist', 'client', 'index.html'), 'utf8')).toBe('<html>old</html>')

    fs.writeFileSync(path.join(root, 'bin', 'kawai.update-aside'), 'which one?')
    expect(swapError(() => swapInstallPaths({ root, stagedRoot, livePaths: TWO_PATHS }))).toContain('inspect and remove')
    expect(fs.readFileSync(path.join(root, 'bin', 'kawai.update-aside'), 'utf8')).toBe('which one?')
  })
})

describe('extractTarball', () => {
  test('extracts a real tarball into staging', async () => {
    const fixtureRoot = path.join(workRoot, 'fixture')
    seedTree(fixtureRoot, 'from-tar')
    const tarballPath = path.join(workRoot, 'fixture.tar.gz')
    const proc = Bun.spawn(['tar', '-czf', tarballPath, '-C', fixtureRoot, 'bin', 'dist'], { stdout: 'ignore', stderr: 'pipe' })
    expect(await proc.exited).toBe(0)

    const extractDir = path.join(workRoot, 'extracted')
    fs.mkdirSync(extractDir)
    await extractTarball({ tarballPath, stagingDir: extractDir })
    const after = snapshot(extractDir)
    expect(after['bin/kawai']).toContain('from-tar')
    expect(after['dist/client/index.html']).toContain('from-tar')
  })

  test('a corrupt tarball refuses with the named error', async () => {
    const tarballPath = path.join(workRoot, 'corrupt.tar.gz')
    fs.writeFileSync(tarballPath, 'not a tarball')
    const extractDir = path.join(workRoot, 'extracted')
    fs.mkdirSync(extractDir)
    let refusal: unknown
    try {
      await extractTarball({ tarballPath, stagingDir: extractDir })
    } catch (cause) {
      refusal = cause
    }
    expect(String((refusal as Error).message)).toContain('ERR_UPDATE_TARBALL_EXTRACT')
  })
})
