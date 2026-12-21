// @reads: packages/agent-runtime/__tests__/fixtures/tmpLeakFixture.test.ts, packages/agent-runtime/__tests__/fixtures/tmpLeakIsolateFixtureA.test.ts, packages/agent-runtime/__tests__/fixtures/tmpLeakIsolateFixtureB.test.ts, packages/agent-runtime/__tests__/helpers/tempRootCleanup.ts
// Regression for the /tmp mkdtemp leak (task W4 tmp-leak, r1 A2/A3): the
// helpers used to leave `agent-runtime-claude-*` and
// `agent-runtime-codex-driver-*` roots in TMPDIR forever — about 897k
// leaked entries by 2026-12-20. The child run is the A1/A2 witness: a
// genuinely failing file that creates roots through both helpers must
// leave its private empty TMPDIR without either prefix after exit. The
// in-process assertions are the A3 witness: nothing may remove a root
// while a test can still touch it, whether shared across tests or borrowed
// between roots as a home. The isolate child run is the r4 A2 witness: two
// fixture files in ONE `bun test --isolate` keep each describe-level root
// until that file's last test and leave neither prefix after the child
// exits. A bare multi-file run without --isolate is out of scope (r4 X5):
// the cleanup module loads once there and later files' roots remain.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { codexRoot } from './helpers/codexDriverHarness.js'
import { fakeClaudeHome } from './helpers/fakeClaudeHome.js'

const REPO_ROOT = join(import.meta.dir, '..', '..', '..')
const FIXTURE_PATH = join(REPO_ROOT, 'packages', 'agent-runtime', '__tests__', 'fixtures', 'tmpLeakFixture.test.ts')
const ISOLATE_FIXTURE_A = join(REPO_ROOT, 'packages', 'agent-runtime', '__tests__', 'fixtures', 'tmpLeakIsolateFixtureA.test.ts')
const ISOLATE_FIXTURE_B = join(REPO_ROOT, 'packages', 'agent-runtime', '__tests__', 'fixtures', 'tmpLeakIsolateFixtureB.test.ts')
const CLEANUP_MODULE = join(REPO_ROOT, 'packages', 'agent-runtime', '__tests__', 'helpers', 'tempRootCleanup.ts')
const PREFIXES = ['agent-runtime-claude-', 'agent-runtime-codex-driver-']

interface ChildRun {
  exitCode: number | null
  signalCode: number | string | null
  output: string
}

/** Runs `bun test [--isolate] <files>` in a child whose TMPDIR is `childTmp`. */
async function runBunTest(files: string[], childTmp: string, isolate: boolean): Promise<ChildRun> {
  const home = join(childTmp, 'home')
  mkdirSync(home)
  const proc = Bun.spawn({
    cmd: [process.execPath, 'test', ...(isolate ? ['--isolate'] : []), ...files],
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      TMPDIR: childTmp,
      KAWAI_TMP_LEAK_FIXTURE: '1',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [exitCode, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return { exitCode, signalCode: proc.signalCode, output: `${stdout}\n${stderr}` }
}

/** Runs the flagged failing fixture in a child `bun test` whose TMPDIR is `childTmp`. */
function runFailingChild(childTmp: string): Promise<ChildRun> {
  return runBunTest([FIXTURE_PATH], childTmp, false)
}

describe('the test helpers remove their tmp roots at exit (W4 tmp-leak r1)', () => {
  test('a failing file that creates roots through both helpers leaves neither prefix in its TMPDIR', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'tmp-leak-a2-'))
    try {
      const childTmp = join(scratch, 'child-tmp')
      mkdirSync(childTmp)
      const run = await runFailingChild(childTmp)
      expect(run.signalCode).toBeNull()
      expect(run.exitCode).not.toBeNull()
      expect(run.exitCode).not.toBe(0) // the fixture's deliberate failure, asserted
      expect(run.output).toContain('deliberate failure') // the fixture ran, not a discovery error
      expect(run.output).toMatch(/\b2 pass\b/) // its shared-root tests passed before the deliberate one
      const leftovers = readdirSync(childTmp).filter((entry) => PREFIXES.some((prefix) => entry.startsWith(prefix)))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  test('two fixture files in one isolated child run keep each describe-level root until its file ends and leave neither prefix behind', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'tmp-leak-isolate-'))
    try {
      const childTmp = join(scratch, 'child-tmp')
      mkdirSync(childTmp)
      const run = await runBunTest([ISOLATE_FIXTURE_A, ISOLATE_FIXTURE_B], childTmp, true)
      expect(run.signalCode).toBeNull()
      expect(run.exitCode).toBe(0) // both fixtures pass; the roots are what is at stake
      expect(run.output).toMatch(/\b4 pass\b/) // two files, two tests each, all green
      const leftovers = readdirSync(childTmp).filter((entry) => PREFIXES.some((prefix) => entry.startsWith(prefix)))
      expect(leftovers).toEqual([])
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  test('no root is removed while a test can still run: shared roots and a borrowed home stay usable', () => {
    const shared = codexRoot()
    const claude = fakeClaudeHome()
    const borrowed = codexRoot(shared.home)
    writeFileSync(join(claude.root, 'work', 'probe.txt'), 'claude')
    writeFileSync(join(shared.root, 'work', 'probe.txt'), 'codex')
    writeFileSync(join(borrowed.home, 'probe.txt'), 'home')
    expect(readFileSync(join(claude.root, 'work', 'probe.txt'), 'utf8')).toBe('claude')
    expect(readFileSync(join(shared.home, 'probe.txt'), 'utf8')).toBe('home')
    expect(existsSync(borrowed.root)).toBe(true)
    expect(existsSync(shared.root)).toBe(true)
    expect(existsSync(claude.root)).toBe(true)
  })

  test('a root registered with trackTempRoot directly is removed at a plain exit, outside the test runner', async () => {
    // bun test never fires the process's own 'exit' listeners, so the
    // module's backstop path can only be observed from a plain `bun -e`
    // child: it registers a root of its own and exits successfully, and
    // this test asserts the root is gone afterwards.
    const scratch = mkdtempSync(join(tmpdir(), 'tmp-leak-direct-'))
    try {
      const childTmp = join(scratch, 'child-tmp')
      mkdirSync(childTmp)
      const script = [
        `const { mkdtempSync, writeFileSync } = require('node:fs')`,
        `const { tmpdir } = require('node:os')`,
        `const { join } = require('node:path')`,
        `const dir = mkdtempSync(join(tmpdir(), 'direct-root-'))`,
        `const { trackTempRoot } = await import(${JSON.stringify(CLEANUP_MODULE)})`,
        `trackTempRoot(dir)`,
        `writeFileSync(join(dir, 'marker.txt'), 'x')`,
        `process.stdout.write(dir)`,
      ].join('\n')
      const proc = Bun.spawn({
        cmd: [process.execPath, '-e', script],
        cwd: scratch,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(childTmp, 'home'), TMPDIR: childTmp },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [exitCode, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
      expect(exitCode).toBe(0)
      const root = stdout.trim()
      expect(root).toContain('direct-root-')
      expect(existsSync(join(root, 'marker.txt'))).toBe(false)
      expect(existsSync(root)).toBe(false)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
