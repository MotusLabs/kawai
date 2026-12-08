// updateFlow.integration.test.ts - the L3 update flow end to end against a
// fake release server and a temp install root: download → verify → extract →
// all-or-restore swap → restart verb. It runs on a `bin/kawai` root and on a
// legacy `~/.agentboard/app/bin/agentboard` root (rename-agentboard-to-kawai
// checkpoint 5.11): the new files land (both binary names in the legacy
// root), the restart verb fires after the swap, a checksum mismatch leaves
// the root byte-identical, and a mid-swap failure restores every path —
// including the legacy root's third path, with no new `bin/kawai` left.
// The release serves both the Kawai and the legacy tarball, so the flow is
// shown to take the Kawai one.
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installUpdate } from '../updates/updateInstaller'
import { discoverInstallRoot } from '../updates/installRoot'

const NEW_BINARY = '#!/bin/sh\necho new binary\n'
let workRoot = ''
let server: ReturnType<typeof Bun.serve> | null = null

afterEach(() => {
  server?.stop(true)
  server = null
  fs.rmSync(workRoot, { recursive: true, force: true })
})

/** A live install root running `bin/<binName>`, under a disposable home. */
function makeLiveRoot(binName: 'kawai' | 'agentboard'): string {
  workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-update-flow-'))
  const root = binName === 'kawai'
    ? path.join(workRoot, 'live')
    : path.join(workRoot, 'home', '.agentboard', 'app')
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(root, 'dist', 'client'), { recursive: true })
  fs.writeFileSync(path.join(root, 'bin', binName), 'old binary', { mode: 0o755 })
  fs.writeFileSync(path.join(root, 'dist', 'client', 'index.html'), 'old client')
  return root
}

/** Build a real tar.gz over the given file map ({relativePath: content}). */
async function makeTarball(files: Record<string, string>): Promise<Uint8Array> {
  const fixtureRoot = fs.mkdtempSync(path.join(workRoot, 'fixture-'))
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(fixtureRoot, relative)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content, { mode: relative.startsWith('bin/') ? 0o755 : 0o644 })
  }
  // Top-level entries actually present, so a partial map tars cleanly.
  const entries = [...new Set(Object.keys(files).map((relative) => relative.split('/')[0]!))]
  const tarballPath = `${fixtureRoot}.tar.gz`
  const proc = Bun.spawn(['tar', '-czf', tarballPath, '-C', fixtureRoot, ...entries], { stdout: 'ignore', stderr: 'ignore' })
  expect(await proc.exited).toBe(0)
  const bytes = new Uint8Array(fs.readFileSync(tarballPath))
  fs.rmSync(fixtureRoot, { recursive: true, force: true })
  fs.rmSync(tarballPath, { force: true })
  return bytes
}

interface FakeRelease {
  tarball: Uint8Array
  /** Overrides the published hash; defaults to the tarball's real hash. */
  publishedSha?: string
}

/**
 * Serve SHA256SUMS, the Kawai tarball, and a legacy tarball whose bytes are
 * not the release's (an update that took it would land the wrong build).
 */
function serveRelease(release: FakeRelease): { baseUrl: string; requested: string[] } {
  const sha = createHash('sha256').update(release.tarball).digest('hex')
  const published = release.publishedSha ?? sha
  const legacyBytes = new Uint8Array([1, 2, 3])
  const legacySha = createHash('sha256').update(legacyBytes).digest('hex')
  const requested: string[] = []
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const url = new URL(request.url)
      requested.push(url.pathname)
      if (url.pathname === '/release/kawai-linux-x64.tar.gz') {
        return new Response(release.tarball.slice().buffer as ArrayBuffer, { status: 200 })
      }
      if (url.pathname === '/release/agentboard-linux-x64.tar.gz') {
        return new Response(legacyBytes.slice().buffer as ArrayBuffer, { status: 200 })
      }
      if (url.pathname === '/release/SHA256SUMS') {
        return new Response(`${legacySha}  agentboard-linux-x64.tar.gz\n${published}  kawai-linux-x64.tar.gz\n`, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    },
  })
  return { baseUrl: `http://127.0.0.1:${server.port}`, requested }
}

const releaseAt = (baseUrl: string) => ({
  tag: 'v1.2.0-7',
  htmlUrl: null,
  assets: [
    { name: 'agentboard-linux-x64.tar.gz', url: `${baseUrl}/release/agentboard-linux-x64.tar.gz` },
    { name: 'kawai-linux-x64.tar.gz', url: `${baseUrl}/release/kawai-linux-x64.tar.gz` },
    { name: 'SHA256SUMS', url: `${baseUrl}/release/SHA256SUMS` },
  ],
})

const snapshot = (base: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const entry of fs.readdirSync(base, { recursive: true })) {
    const full = path.join(base, String(entry))
    if (fs.statSync(full).isFile()) out[String(entry)] = fs.readFileSync(full, 'utf8')
  }
  return out
}

type BinName = 'kawai' | 'agentboard'
const LANDED: Record<BinName, string[]> = {
  kawai: ['bin/kawai', 'dist/client/index.html'],
  agentboard: ['bin/agentboard', 'bin/kawai', 'dist/client/index.html'],
}
const discoverAt = (root: string, binName: BinName) => () =>
  discoverInstallRoot({ execPath: path.join(root, 'bin', binName), isCompiled: true })

async function expectFlowLands(binName: BinName): Promise<void> {
  const root = makeLiveRoot(binName)
  const discoverLive = discoverAt(root, binName)
  const tarball = await makeTarball({ 'bin/kawai': NEW_BINARY, 'dist/client/index.html': '<html>new client</html>' })
  const { baseUrl, requested } = serveRelease({ tarball })
  // The restart verb records what the supervisor would start: the files
  // under the root at that moment.
  const restarts: Array<Record<string, string>> = []

  const result = await installUpdate({
    release: releaseAt(baseUrl),
    platform: 'linux-x64',
    discover: discoverLive,
    restart: () => { restarts.push(snapshot(discoverLive().root)) },
  })

  expect(result).toEqual({ root, compiled: true })
  const after = snapshot(root)
  expect(Object.keys(after).sort()).toEqual(LANDED[binName])
  for (const binary of LANDED[binName].filter((entry) => entry.startsWith('bin/'))) {
    expect(after[binary]).toBe(NEW_BINARY)
    expect(fs.statSync(path.join(root, binary)).mode & 0o777).toBe(0o755)
  }
  expect(after['dist/client/index.html']).toBe('<html>new client</html>')
  // The restart verb ran once, after the swap, on the new build.
  expect(restarts).toEqual([after])
  expect(requested).toEqual(['/release/SHA256SUMS', '/release/kawai-linux-x64.tar.gz'])
  // No staging leftovers beside the live root.
  expect(fs.readdirSync(path.dirname(root)).filter((entry) => entry.includes('-update-'))).toEqual([])
}

async function expectMismatchUnchanged(binName: BinName): Promise<void> {
  const root = makeLiveRoot(binName)
  const tarball = await makeTarball({ 'bin/kawai': NEW_BINARY, 'dist/client/index.html': '<html>new client</html>' })
  const { baseUrl } = serveRelease({ tarball, publishedSha: 'f'.repeat(64) })
  const before = snapshot(root)
  const restarts: number[] = []

  let refusal: unknown
  await installUpdate({
    release: releaseAt(baseUrl),
    platform: 'linux-x64',
    discover: discoverAt(root, binName),
    restart: () => { restarts.push(1) },
  }).catch((cause) => { refusal = cause })

  expect(String((refusal as Error).message)).toContain('ERR_UPDATE_CHECKSUM_MISMATCH')
  expect(snapshot(root)).toEqual(before)
  expect(restarts).toEqual([])
}

async function expectLastPathFailureRestores(binName: BinName): Promise<void> {
  const root = makeLiveRoot(binName)
  // A verifiable but partial tarball: the binaries are placed, then placing
  // the missing dist/client fails and every path is restored (the third
  // path in a legacy root; a new bin/kawai is removed again).
  const tarball = await makeTarball({ 'bin/kawai': NEW_BINARY })
  const { baseUrl } = serveRelease({ tarball })
  const before = snapshot(root)
  const restarts: number[] = []

  let refusal: unknown
  await installUpdate({
    release: releaseAt(baseUrl),
    platform: 'linux-x64',
    discover: discoverAt(root, binName),
    restart: () => { restarts.push(1) },
  }).catch((cause) => { refusal = cause })

  expect(String((refusal as Error).message)).toContain('The previous install was restored unchanged')
  expect(snapshot(root)).toEqual(before)
  expect(restarts).toEqual([])
}

describe('L3 update flow (fake release server)', () => {
  // @covers: app-updates › Update install places both installed paths › Both paths are replaced
  test('a bin/kawai root: download → verify → extract → swap → restart lands the new files', async () => {
    await expectFlowLands('kawai')
  })

  // @covers: app-updates › Update install places both installed paths › Legacy install root is updated in place
  test('a legacy ~/.agentboard/app/bin/agentboard root lands bin/kawai and bin/agentboard, then restarts', async () => {
    await expectFlowLands('agentboard')
  })

  test('a bin/kawai root: a checksum mismatch leaves the install byte-identical', async () => {
    await expectMismatchUnchanged('kawai')
  })

  test('a legacy root: a checksum mismatch leaves the install byte-identical', async () => {
    await expectMismatchUnchanged('agentboard')
  })

  test('a bin/kawai root: a mid-swap failure on the last path restores both paths', async () => {
    await expectLastPathFailureRestores('kawai')
  })

  test('a legacy root: a failure on the third swap path restores all three', async () => {
    await expectLastPathFailureRestores('agentboard')
  })
})
