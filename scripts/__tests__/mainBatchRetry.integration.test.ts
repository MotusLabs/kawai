// mainBatchRetry.integration.test.ts - PC1 (a–c) of
// test-runner-main-batch-retry design.md (hazard M1): the real unit-suite
// runner, `bun scripts/test-runner.ts --skip-real-tmux` with no file
// arguments, spawning real `bun test` children in a disposable git
// repository set up like realTmuxRetry.integration.test.ts — the preload
// copied, a local `origin/master` ref at the base commit, `CI` unset. One
// main-batch file fails its first run and passes its second, keyed by a
// marker in an ignored directory of the repository, which also counts its
// runs.
// @reads: scripts/test-preload.ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { runGit } from '../../src/server/git/gitCommand'
import { readPlan } from '../lib/junitReports'
import { isRunSnapshotName, parseTimingsRecord, TIMINGS_FILE_NAME } from '../testTimings'
import { recordsDir } from '../../src/server/checks/checkRecords'

const REPO_ROOT = path.resolve(import.meta.dir, '..', '..')
const RUNNER = path.join(REPO_ROOT, 'scripts', 'test-runner.ts')
const COMMIT_ENV = {
  GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
}
// Beneath the driving repository (ignored): the runner's bare --preload path
// resolves at the nearest enclosing package.json (treeTestList's pattern).
const FIXTURES_PARENT = path.join(REPO_ROOT, '.kawai-fixture-probes')
const FLAKY = 'src/server/__tests__/flaky.test.ts'
const PLAIN = 'src/server/__tests__/plain.test.ts'
const BOOM = 'src/server/__tests__/boom.test.ts'
// No CI, no retry switch and no report directory inherited from the driving
// run.
const LOCAL_ENV = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }

let repo: string

function git(...args: string[]): string {
  const result = runGit(args, { cwd: repo, timeoutMs: 10_000, env: COMMIT_ENV })
  if (!result.ok) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  fs.writeFileSync(path.join(repo, file), content)
}

const FLAKY_SOURCE = `import { test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
const runs = path.join(${JSON.stringify('REPO')}, '.runs')
test('fails on its first run only', async () => {
  fs.mkdirSync(runs, { recursive: true })
  fs.appendFileSync(path.join(runs, 'flaky'), 'run\\n')
  if (fs.readFileSync(path.join(runs, 'flaky'), 'utf8').split('\\n').filter(Boolean).length === 1) {
    await Bun.sleep(30)
    throw new Error('first attempt fails on purpose')
  }
  const snapshot = path.join(process.env.KAWAI_TEST_RUN_ROOT!, 'timings.json')
  if (fs.existsSync(snapshot)) fs.copyFileSync(snapshot, path.join(runs, 'main-timings.json'))
})
`

const flakyRuns = () => {
  try {
    return fs.readFileSync(path.join(repo, '.runs', 'flaky'), 'utf8').split('\n').filter(Boolean).length
  } catch {
    return 0
  }
}

beforeEach(() => {
  fs.mkdirSync(FIXTURES_PARENT, { recursive: true })
  repo = fs.realpathSync(fs.mkdtempSync(path.join(FIXTURES_PARENT, 'main-batch-retry-')))
  git('init', '-q', '--initial-branch=master')
  for (const tree of ['src/client/__tests__', 'src/shared/__tests__', 'scripts/__tests__']) {
    fs.mkdirSync(path.join(repo, tree), { recursive: true })
  }
  write('.gitignore', '.runs/\n')
  write('scripts/test-preload.ts', fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'test-preload.ts'), 'utf8'))
  write(PLAIN, "import { test } from 'bun:test'\ntest('plain', () => {})\n")
  write(FLAKY, FLAKY_SOURCE.replace(JSON.stringify('REPO'), JSON.stringify(repo)))
  git('add', '.')
  git('commit', '-q', '-m', 'fixture')
  git('update-ref', 'refs/remotes/origin/master', git('rev-parse', 'HEAD'))
})

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true })
  try {
    fs.rmdirSync(FIXTURES_PARENT)
  } catch {
    // a concurrent probe run still holds the parent
  }
})

async function runner(extraEnv: Record<string, string> = {}, args = ['--skip-real-tmux']) {
  const proc = Bun.spawn({
    cmd: [process.execPath, RUNNER, ...args],
    cwd: repo,
    env: { ...LOCAL_ENV, ...extraEnv },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return { exitCode: await proc.exited, output: `${stdout}\n${stderr}` }
}

describe('PC1: the real runner retries a load-failed main-batch file', () => {
  // @covers: dev-checks › A failed main-batch file is retried once in a full run › One load-failed file
  // @covers: dev-checks › A retried run's timings come from a fresh main-batch snapshot › Published after a retry
  test('PC1 (a) MB2: exit 0, the flaky file ran twice, and the manifest lists its main rerun', async () => {
    const reports = fs.mkdtempSync(path.join(FIXTURES_PARENT, 'reports-'))
    try {
      const { exitCode, output } = await runner({ KAWAI_TEST_JUNIT_DIR: reports })
      if (exitCode !== 0) throw new Error(`the runner failed:\n${output}`)
      expect(flakyRuns()).toBe(2)
      expect(readPlan(reports)?.reruns).toMatchObject([{ tier: 'main', file: FLAKY }])
      // TM2: the retry sees the first batch's snapshot. That same set of
      // durations, including the failed file's, is published after it passes.
      const firstTimings = parseTimingsRecord(fs.readFileSync(path.join(repo, '.runs', 'main-timings.json'), 'utf8'))
      expect(Object.keys(firstTimings?.files ?? {}).map((file) => file.replace(/^\.\//, '')).sort()).toEqual([FLAKY, PLAIN].sort())
      const records = recordsDir(repo)
      expect(parseTimingsRecord(fs.readFileSync(path.join(records, TIMINGS_FILE_NAME), 'utf8'))).toEqual(firstTimings)
      const kept = fs.readdirSync(records).filter(isRunSnapshotName)
      expect(kept).toHaveLength(1)
      expect(parseTimingsRecord(fs.readFileSync(path.join(records, kept[0]!), 'utf8'))).toEqual(firstTimings)
    } finally {
      fs.rmSync(reports, { recursive: true, force: true })
    }
  }, 180_000)

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › A file the branch changes
  test('PC1 (b) MB6: with the flaky file modified in the working tree, exit non-zero and no second run', async () => {
    fs.appendFileSync(path.join(repo, FLAKY), '// edited\n')
    const { exitCode, output } = await runner()
    expect(exitCode).not.toBe(0)
    expect(flakyRuns()).toBe(1)
    expect(output).toContain(`changed since the merge-base: ${FLAKY}`)
  }, 180_000)

  // @covers: dev-checks › A main-batch failure is complete only when fully accounted › A file that failed to load
  test('PC1 (c) MB8: a file that throws at load beside the flaky file gives exit non-zero, no rerun, and a C-c diagnostic', async () => {
    write(BOOM, "import { test } from 'bun:test'\nthrow new Error('load boom')\ntest('never', () => {})\n")
    git('add', '.')
    git('commit', '-q', '-m', 'boom')
    git('update-ref', 'refs/remotes/origin/master', git('rev-parse', 'HEAD'))
    const { exitCode, output } = await runner()
    expect(exitCode).not.toBe(0)
    expect(flakyRuns()).toBe(1)
    expect(output).toContain('incomplete: C-c')
  }, 180_000)
})

test('MB9: KAWAI_TEST_NO_RETRY=1 turns off a complete main retry', async () => {
  const { exitCode, output } = await runner({ KAWAI_TEST_NO_RETRY: '1' })
  expect(exitCode).not.toBe(0)
  expect(output).toContain('retries off')
  expect(flakyRuns()).toBe(1)
}, 180_000)

// @covers: dev-checks › A failed real-tmux file is retried once › Retries turned off
test('EV10: a caller reporter disables retries in either tier and leaves an empty plan', async () => {
  const reports = fs.mkdtempSync(path.join(FIXTURES_PARENT, 'reports-'))
  try {
    const callerReport = path.join(repo, '.runs', 'caller.junit.xml')
    const flags = ['--reporter', 'junit', '--reporter-outfile', callerReport]
    const env = { KAWAI_TEST_JUNIT_DIR: reports }
    const first = await runner(env, ['--skip-real-tmux', ...flags])
    expect(first.exitCode, first.output).not.toBe(0)
    expect(first.output).toContain('caller reporter')
    expect(flakyRuns()).toBe(1)
    expect(fs.existsSync(callerReport)).toBe(true)
    expect(fs.readdirSync(reports)).toEqual(['planned.json'])
    expect(readPlan(reports)).toEqual({ reports: [], reruns: [] })

    fs.rmSync(path.join(repo, '.runs'), { recursive: true })
    const tmuxFile = 'src/server/__tests__/integration.test.ts'
    write(tmuxFile, FLAKY_SOURCE.replace(JSON.stringify('REPO'), JSON.stringify(repo)))
    const second = await runner(env, [tmuxFile, ...flags])
    expect(second.exitCode, second.output).not.toBe(0)
    expect(second.output).toContain('Real-tmux files failed, retries off (caller reporter)')
    expect(flakyRuns()).toBe(1)
    expect(fs.existsSync(callerReport)).toBe(true)
    expect(fs.readdirSync(reports)).toEqual(['planned.json'])
    expect(readPlan(reports)).toEqual({ reports: [], reruns: [] })
  } finally {
    fs.rmSync(reports, { recursive: true, force: true })
  }
}, 180_000)

test('a process that inherits the batch pipes is reaped before the runner waits for EOF', async () => {
  write(FLAKY, "import { test } from 'bun:test'\ntest('passes', () => {})\n")
  // Put the sleeping process in the batch leader's group. A process
  // spawned by a test worker can be reaped by Bun before the runner sees it.
  write('.runs/bin/bun', `#!/bin/sh
sleep 30 &
printf '%s\\n' "$!" > "$PIPE_PROBE_PID"
exec "$PIPE_PROBE_BUN" "$@"
`)
  const bin = path.join(repo, '.runs', 'bin')
  fs.chmodSync(path.join(bin, 'bun'), 0o700)
  const pidFile = path.join(repo, '.runs', 'pipe-probe.pid')
  const { exitCode, output } = await runner({
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    PIPE_PROBE_PID: pidFile,
    PIPE_PROBE_BUN: process.execPath,
  })
  expect(Number(fs.readFileSync(pidFile, 'utf8'))).toBeGreaterThan(0)
  expect(exitCode, output).toBe(0)
  expect(output).toContain('killed leftover processes of batch: main batch')
}, 180_000)
