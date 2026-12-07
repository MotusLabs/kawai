// updateInstaller.test.ts - the orchestrated update verb. A source run
// installs the release under ~/.kawai/app with the git tree untouched; a
// compiled run swaps the live root, and a legacy `bin/agentboard` root gets
// the new binary under both names (rename-agentboard-to-kawai table U row
// U2); a checksum refusal leaves the live install and staging parent
// unchanged.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installUpdate } from '../updates/updateInstaller'
import { discoverInstallRoot, type DiscoverInstallRootOptions } from '../updates/installRoot'
import type { LatestRelease } from '../updates/releaseFeed'

const TARBALL_NAME = 'kawai-linux-x64.tar.gz'
const TARBALL_URL = `https://example.com/release/${TARBALL_NAME}`
const SUMS_URL = 'https://example.com/release/SHA256SUMS'

let workRoot = ''
let tarballBytes = new Uint8Array()
let tarballSha = ''

beforeEach(async () => {
  workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-update-install-'))
  await useTarball({ 'bin/kawai': '#!/bin/sh\necho new\n', 'dist/client/index.html': '<html>new</html>' })
})

/** Builds the release tarball the fetch fixture serves (a real tarball, so extraction runs the real path). */
async function useTarball(files: Record<string, string>): Promise<void> {
  const fixtureRoot = fs.mkdtempSync(path.join(workRoot, 'fixture-'))
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(fixtureRoot, relative)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, { mode: relative.startsWith('bin/') ? 0o755 : 0o644 })
  }
  const tarballPath = `${fixtureRoot}.tar.gz`
  const proc = Bun.spawn(['tar', '-czf', tarballPath, '-C', fixtureRoot, '.'], { stdout: 'ignore', stderr: 'ignore' })
  await proc.exited
  tarballBytes = new Uint8Array(fs.readFileSync(tarballPath))
  tarballSha = createHash('sha256').update(tarballBytes).digest('hex')
  fs.rmSync(fixtureRoot, { recursive: true, force: true })
  fs.rmSync(tarballPath, { force: true })
}

/** A compiled live root running `bin/<binName>`, discovered the production way. */
function compiledRoot(binName: string) {
  const root = path.join(workRoot, 'live')
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(root, 'dist', 'client'), { recursive: true })
  fs.writeFileSync(path.join(root, 'bin', binName), 'old', { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'dist', 'client', 'index.html'), 'old')
  return {
    root,
    // The caller's options (the update verb asks for provenance only) reach the real discovery.
    discover: (options?: DiscoverInstallRootOptions) => discoverInstallRoot({ ...options, execPath: path.join(root, 'bin', binName), isCompiled: true }),
  }
}

afterEach(() => {
  fs.rmSync(workRoot, { recursive: true, force: true })
})

const release: LatestRelease = {
  tag: 'v1.2.0-7',
  htmlUrl: null,
  assets: [
    { name: TARBALL_NAME, url: TARBALL_URL },
    { name: 'SHA256SUMS', url: SUMS_URL },
  ],
}

function fetchFixture(sumsText: string | null = `${tarballSha}  ${TARBALL_NAME}\n`): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === SUMS_URL && sumsText !== null) return new Response(sumsText, { status: 200 })
    if (url === TARBALL_URL) return new Response(tarballBytes.slice().buffer as ArrayBuffer, { status: 200 })
    return new Response('not found', { status: 404 })
  }) as unknown as typeof fetch
}

const snapshot = (base: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const entry of fs.readdirSync(base, { recursive: true })) {
    const full = path.join(base, String(entry))
    if (fs.statSync(full).isFile()) out[String(entry)] = fs.readFileSync(full, 'utf8')
  }
  return out
}

describe('installUpdate (source run)', () => {
  // @covers: app-updates › Source checkouts install the release binary without rebuilding › Source install lands the binary
  // @covers: app-updates › Source checkouts install the release binary without rebuilding › Git tree is untouched
  test('installs the release under ~/.kawai/app without touching the checkout', async () => {
    const home = path.join(workRoot, 'home')
    // The source checkout the server runs from: tracked files that must be
    // identical afterwards.
    const checkout = path.join(workRoot, 'checkout')
    fs.mkdirSync(path.join(checkout, 'src'), { recursive: true })
    fs.writeFileSync(path.join(checkout, 'package.json'), '{}')
    fs.writeFileSync(path.join(checkout, 'src', 'index.ts'), 'old')
    const checkoutBefore = snapshot(checkout)

    const result = await installUpdate({
      release,
      platform: 'linux-x64',
      discover: () => discoverInstallRoot({ isCompiled: false, homeDir: home }),
      fetchImpl: fetchFixture(),
    })

    expect(result.compiled).toBe(false)
    expect(result.root).toBe(path.join(home, '.kawai', 'app'))
    const installed = snapshot(result.root)
    expect(Object.keys(installed).sort()).toEqual(['bin/kawai', 'dist/client/index.html'])
    expect(installed['bin/kawai']).toContain('echo new')
    expect(installed['dist/client/index.html']).toContain('new')
    expect(fs.statSync(path.join(result.root, 'bin', 'kawai')).mode & 0o777).toBe(0o755)
    // The git tree is untouched: no tracked or untracked changes.
    expect(snapshot(checkout)).toEqual(checkoutBefore)
    // Staging is cleaned up beside the install target.
    expect(fs.readdirSync(path.join(home, '.kawai'))).toEqual(['app'])
  })
})

describe('installUpdate (compiled run)', () => {
  // @covers: app-updates › Update install places both installed paths › Both paths are replaced
  test('swaps the live root and invokes the restart verb', async () => {
    const { root, discover } = compiledRoot('kawai')
    let restarts = 0
    const result = await installUpdate({
      release,
      platform: 'linux-x64',
      discover,
      fetchImpl: fetchFixture(),
      restart: () => { restarts += 1 },
    })

    expect(result.compiled).toBe(true)
    expect(restarts).toBe(1)
    expect(Object.keys(snapshot(root)).sort()).toEqual(['bin/kawai', 'dist/client/index.html'])
    expect(fs.readFileSync(path.join(root, 'bin', 'kawai'), 'utf8')).toContain('echo new')
    expect(fs.readFileSync(path.join(root, 'dist', 'client', 'index.html'), 'utf8')).toContain('new')
  })

  test('U2: a legacy bin/agentboard root gets the new binary under both names', async () => {
    const { root, discover } = compiledRoot('agentboard')
    let restarts = 0
    await installUpdate({ release, platform: 'linux-x64', discover, fetchImpl: fetchFixture(), restart: () => { restarts += 1 } })

    const after = snapshot(root)
    expect(Object.keys(after).sort()).toEqual(['bin/agentboard', 'bin/kawai', 'dist/client/index.html'])
    expect(after['bin/kawai']).toBe('#!/bin/sh\necho new\n')
    expect(after['bin/agentboard']).toBe(after['bin/kawai'])
    expect(fs.statSync(path.join(root, 'bin', 'agentboard')).mode & 0o777).toBe(0o755)
    expect(restarts).toBe(1)
  })

  test('a legacy root refuses a tarball without bin/kawai before any live path moves', async () => {
    await useTarball({ 'bin/agentboard': 'stale layout', 'dist/client/index.html': '<html>new</html>' })
    const { root, discover } = compiledRoot('agentboard')
    const before = snapshot(root)
    let refusal: unknown
    await installUpdate({ release, platform: 'linux-x64', discover, fetchImpl: fetchFixture() }).catch((cause) => { refusal = cause })
    expect(String((refusal as Error).message)).toContain('ERR_UPDATE_TARBALL_EXTRACT')
    expect(snapshot(root)).toEqual(before)
  })

  test('a checksum mismatch refuses before any write into the live root', async () => {
    const { root, discover } = compiledRoot('kawai')
    const before = snapshot(root)
    const beforeParent = fs.readdirSync(workRoot)

    let refusal: unknown
    await installUpdate({
      release,
      platform: 'linux-x64',
      discover,
      fetchImpl: fetchFixture(`${'b'.repeat(64)}  ${TARBALL_NAME}\n`),
    }).catch((cause) => { refusal = cause })

    expect(String((refusal as Error).message)).toContain('ERR_UPDATE_CHECKSUM_MISMATCH')
    expect(snapshot(root)).toEqual(before)
    // Staging beside the live root is cleaned up after the refusal.
    expect(fs.readdirSync(workRoot).sort()).toEqual(beforeParent.slice().sort())
  })

  test('an unsupported running platform refuses with the named error', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'freebsd' })
    let refusal: unknown
    try {
      await installUpdate({
        release,
        discover: () => ({
          root: workRoot, binPath: workRoot, binName: 'kawai', livePaths: [], binAliases: [], clientDir: workRoot, compiled: true,
        }),
        fetchImpl: fetchFixture(),
      }).catch((cause) => { refusal = cause })
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform })
    }
    expect(String((refusal as Error).message)).toContain('ERR_UPDATE_UNSUPPORTED_PLATFORM')
  })
})

describe('I5 through installUpdate with real discovery (note-ea8e2e6c)', () => {
  // @covers: app-updates › Update install places both installed paths › Legacy install root is updated in place
  test('dual fault: the client placement and its undo fail; the retry settles the trusted root, revalidates the layout, and installs the release', async () => {
    const { root, discover } = compiledRoot('agentboard')
    const client = path.join(root, 'dist', 'client')
    const realRename = fs.renameSync.bind(fs)
    const faulted: string[] = []
    const spy = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === client) {
        faulted.push(path.basename(String(from)))
        throw new Error('injected rename fault into dist/client')
      }
      return realRename(from, to)
    })
    let first: unknown = null
    try {
      await installUpdate({ release, platform: 'linux-x64', discover, fetchImpl: fetchFixture() }).catch((cause) => { first = cause })
    } finally {
      spy.mockRestore()
    }
    // The staged client's placement failed, then putting the original back did.
    expect(faulted).toEqual(['client', 'client.update-aside'])
    expect(String((first as Error).message)).toContain('NOT restored')
    expect(fs.existsSync(client)).toBe(false)
    expect(snapshot(path.join(root, 'dist', 'client.update-aside'))).toEqual({ 'index.html': 'old' })
    expect(fs.existsSync(path.join(root, '.update-pending'))).toBe(true)
    // Strict discovery alone refuses this root: the retry must settle it first.
    expect(() => discoverInstallRoot({ execPath: path.join(root, 'bin', 'agentboard'), isCompiled: true })).toThrow('client bundle not found')

    let restarts = 0
    const result = await installUpdate({ release, platform: 'linux-x64', discover, fetchImpl: fetchFixture(), restart: () => { restarts += 1 } })
    expect(result).toEqual({ root, compiled: true })
    expect(restarts).toBe(1)
    expect(snapshot(root)).toEqual({
      'bin/agentboard': '#!/bin/sh\necho new\n',
      'bin/kawai': '#!/bin/sh\necho new\n',
      'dist/client/index.html': '<html>new</html>',
    })
  })

  test('an unreadable completed marker refuses the update with the asides, the live paths, and the marker kept', async () => {
    const { root, discover } = compiledRoot('kawai')
    fs.cpSync(path.join(root, 'dist', 'client'), path.join(root, 'dist', 'client.update-aside'), { recursive: true })
    fs.writeFileSync(path.join(root, '.update-swapped'), '{"livePaths":')
    const before = snapshot(root)
    let refusal: unknown = null
    await installUpdate({ release, platform: 'linux-x64', discover, fetchImpl: fetchFixture() }).catch((cause) => { refusal = cause })
    expect(String((refusal as Error).message)).toContain('ERR_UPDATE_SWAP_FAILED')
    expect(String((refusal as Error).message)).toContain(`the record ${path.join(root, '.update-swapped')} is unreadable`)
    expect(snapshot(root)).toEqual(before)
  })

  // @covers: app-updates › Update install places both installed paths › Partial layout is refused
  test('a root whose client is missing with nothing to settle is refused by the layout check after verification, with no live path changed', async () => {
    const { root, discover } = compiledRoot('kawai')
    fs.rmSync(path.join(root, 'dist', 'client'), { recursive: true })
    const before = snapshot(root)
    let fetched = 0
    const fetchImpl = (async (input: RequestInfo | URL) => { fetched += 1; return fetchFixture()(input) }) as unknown as typeof fetch
    let refusal: unknown = null
    await installUpdate({ release, platform: 'linux-x64', discover, fetchImpl }).catch((cause) => { refusal = cause })
    expect(String((refusal as Error).message)).toContain('ERR_UPDATE_UNEXPECTED_LAYOUT')
    expect(String((refusal as Error).message)).toContain('client bundle not found')
    expect(fetched).toBeGreaterThan(0)
    expect(snapshot(root)).toEqual(before)
  })
})
