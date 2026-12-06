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
      // Each path costs at most two forward renames (aside, place); index
      // 2 * paths means "no failure".
      const failAt = Math.floor(rand() * (2 * layout.livePaths.length + 1))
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
        if (calls === failAt + 1) throw new Error(`injected failure at rename ${failAt}`)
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
      const label = `case ${index} (${layout.name}, fail at ${failAt})`
      if (message === 'no error') {
        const expected: Record<string, string> = {}
        for (const live of layout.livePaths) {
          if (live === 'dist/client') expected['dist/client/index.html'] = '<html>new</html>'
          else expected[live] = '#!/bin/sh\n# new\n'
        }
        expect({ label, after }).toEqual({ label, after: expected })
      } else {
        expect({ label, message: message.includes('restored unchanged') }).toEqual({ label, message: true })
        expect({ label, after }).toEqual({ label, after: before })
      }
    }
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
