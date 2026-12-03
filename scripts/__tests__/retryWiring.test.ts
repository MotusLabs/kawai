// retryWiring.test.ts - The runner's real retry effects
// (test-runner-main-batch-retry tasks 1.2, 2.2, 2.5, D6): the main tier's
// guards 7 and 8 over a disposable repository (no `origin/master` is MB7; a
// modified and an untracked file read as changed; an unchanged file is
// eligible); a rerun's manifest entry is appended before the rerun spawns,
// and an unreadable manifest abandons the retry; the runner's tee keeps the
// child's bytes and the last 64 KiB; and the snapshot's freshness.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runGit } from '../../src/server/git/gitCommand'
import { readPlan, writePlannedReports } from '../lib/junitReports'
import { retryWiring } from '../lib/retryWiring'
import { hasCallerReporter, type PlannedBatch } from '../planBatches'
import { BatchFailedError, runBatchesAndPublish } from '../runPlan'
import { KEPT_OUTPUT_BYTES, parseRunArgs, teeStream } from '../test-runner'

let dir: string

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-retry-wiring-')))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
const git = (cwd: string, ...args: string[]) => {
  const result = runGit(args, { cwd, env: GIT_ENV })
  if (!result.ok) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

function wiring(cwd: string, junitReportDir?: string) {
  return retryWiring({
    enabled: true,
    ownsReports: true,
    junitReportDir,
    privateReportDir: path.join(dir, 'private'),
    firstIndex: 5,
    cwd,
    ci: false,
    fullRun: true,
  })
}

describe('guards 7 and 8 against a disposable repository (task 2.2)', () => {
  test('no origin/master is no merge-base (MB7); a modified and an untracked file read as changed; an unchanged one is eligible', () => {
    const repo = path.join(dir, 'repo')
    fs.mkdirSync(repo)
    git(repo, 'init', '-q', '-b', 'master')
    for (const name of ['a.test.ts', 'b.test.ts']) fs.writeFileSync(path.join(repo, name), 'x\n')
    fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.test.ts\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'base')
    expect(wiring(repo).main!.mergeBase()).toBeNull()

    const base = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'update-ref', 'refs/remotes/origin/master', base)
    fs.writeFileSync(path.join(repo, 'a.test.ts'), 'modified\n')
    fs.writeFileSync(path.join(repo, 'c.test.ts'), 'untracked\n')
    fs.writeFileSync(path.join(repo, 'ignored.test.ts'), 'ignored but still untracked\n')
    const main = wiring(repo).main!
    expect(main.mergeBase()).toBe(base)
    expect(main.changed(base, ['a.test.ts', './b.test.ts', 'c.test.ts', 'ignored.test.ts'])).toEqual([
      'a.test.ts', 'c.test.ts', 'ignored.test.ts',
    ])
  })
})

test('split and joined caller reporter flags keep their values out of the explicit test files', () => {
  for (const flags of [
    ['--reporter=junit'],
    ['--reporter', 'junit'],
    ['--reporter-outfile=out.test.ts'],
    ['--reporter-outfile', 'out.test.ts'],
  ]) {
    const args = parseRunArgs([...flags, 'explicit.test.ts'])
    expect(args.fileArgs).toEqual(['explicit.test.ts'])
    expect(args.passthrough).toEqual(flags)
    expect(hasCallerReporter(args.passthrough)).toBe(true)
  }
  expect(parseRunArgs(['-t', 'pattern.test.ts'])).toMatchObject({ fileArgs: [], passthrough: ['-t', 'pattern.test.ts'] })
})

describe('the manifest entry precedes the rerun (task 2.5, D5)', () => {
  const mainBatch = (): PlannedBatch => ({
    kind: 'parallel',
    label: 'main batch',
    cmd: ['bun', 'test', 'main'],
    files: ['src/a.test.ts'],
    report: '0-parallel-x.junit.xml',
    reportPath: path.join(dir, '0-parallel-x.junit.xml'),
  })

  test('a main rerun is appended as {tier, file, report, replaces} before it spawns', () => {
    writePlannedReports(dir, ['0-parallel-x.junit.xml'])
    const rerun = wiring(dir, dir).main!.planRerun(mainBatch(), './src/a.test.ts')
    const plan = readPlan(dir)
    expect(plan?.reruns).toEqual([
      { tier: 'main', file: 'src/a.test.ts', report: rerun.report!, replaces: '0-parallel-x.junit.xml' },
    ])
    expect(rerun.report).toMatch(/^5-main-rerun-.*\.junit\.xml$/)
    expect(rerun.cmd).toContain(`--reporter-outfile=${path.join(dir, rerun.report!)}`)
  })

  test('the entry is on disk when the rerun spawns, and an unreadable manifest abandons the retry: no rerun, the step fails', async () => {
    const spawnedWithEntry: boolean[] = []
    const run = () =>
      runBatchesAndPublish({
        batches: [mainBatch()],
        env: {},
        publishTimingsPath: null,
        publish: () => {},
        runCommand: async (cmd, _env, label) => {
          if (label === 'main batch') throw new BatchFailedError('Command failed (1)', { exitCode: 1, output: '' })
          const entries = readPlan(dir)?.reruns
          expect(entries).toMatchObject([{ tier: 'main', file: 'src/a.test.ts', replaces: '0-parallel-x.junit.xml' }])
          expect(cmd).toContain(`--reporter-outfile=${path.join(dir, entries![0]!.report)}`)
          spawnedWithEntry.push(true)
          return { exitCode: 0, output: '' }
        },
        retry: {
          ...wiring(dir, dir),
          main: {
            ...wiring(dir, dir).main!,
            mergeBase: () => 'base',
            changed: () => [],
            judge: (role, batch) =>
              role === 'first'
                ? {
                    ok: true,
                    cases: [{ file: 'src/a.test.ts', describe: [], name: 'a1', status: 'failed' }],
                    failing: new Map([['src/a.test.ts', [{ file: 'src/a.test.ts', describe: [], name: 'a1', status: 'failed' as const }]]]),
                  }
                : { ok: true, cases: [{ file: batch.file!, describe: [], name: 'a1', status: 'passed' }], failing: new Map() },
          },
        },
      })
    await expect(run()).rejects.toThrow('unreadable')
    expect(spawnedWithEntry).toEqual([])
    writePlannedReports(dir, ['0-parallel-x.junit.xml'])
    if (process.getuid?.() !== 0) {
      const planPath = path.join(dir, 'planned.json')
      fs.chmodSync(planPath, 0o400)
      try {
        await expect(run()).rejects.toThrow('EACCES')
        expect(readPlan(dir)?.reruns).toEqual([])
        expect(spawnedWithEntry).toEqual([])
      } finally {
        fs.chmodSync(planPath, 0o600)
      }
    }
    await run()
    expect(spawnedWithEntry).toEqual([true])
  })
})

describe('the runner keeps the child output (task 1.2)', () => {
  const tee = async (bytes: number) => {
    const child = Bun.spawn({
      cmd: [process.execPath, '-e', `
        const bytes = new Uint8Array(${bytes}).map((_, index) => index % 251)
        await Promise.all([Bun.write(Bun.stdout, bytes), Bun.write(Bun.stderr, bytes)])
      `],
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const capture = async (stream: ReadableStream<Uint8Array>) => {
      const seen: Uint8Array[] = []
      const kept = await teeStream(stream, (chunk) => { seen.push(Uint8Array.from(chunk)) })
      return { written: Buffer.concat(seen), kept }
    }
    const streams = await Promise.all([capture(child.stdout), capture(child.stderr)])
    expect(await child.exited).toBe(0)
    return { streams, expected: Buffer.from(new Uint8Array(bytes).map((_, i) => i % 251)) }
  }

  test('the terminal output is byte-identical to the child\'s', async () => {
    const { streams, expected } = await tee(10_000)
    for (const { written } of streams) expect(written.equals(expected)).toBe(true)
  })

  test('a child writing 1 MiB keeps exactly its last 64 KiB', async () => {
    const { streams, expected } = await tee(1024 * 1024)
    for (const { written, kept } of streams) {
      expect(written.equals(expected)).toBe(true)
      expect(kept.length).toBe(KEPT_OUTPUT_BYTES)
      expect(kept.equals(expected.subarray(expected.length - KEPT_OUTPUT_BYTES))).toBe(true)
    }
  })
})
