// mainBatchRetry.test.ts - Tables MB (the main tier's outcome), CT (the two
// tiers composed) and TM (the timings record) of test-runner-main-batch-retry
// design.md, verbatim, through runBatchesAndPublish with injected effects
// (helpers/mainRetryHarness.ts). The real composition runs in
// mainBatchRetry.integration.test.ts (PC1).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { snapshotFreshness } from '../test-runner'
import { isRunSnapshotName, publishTimingsSnapshot, seedTimingsSnapshot, TIMINGS_FILE_NAME } from '../testTimings'
import { expectedRetries, MAIN_FILES, runScenario, TMUX_FILES, type Scenario, type ScenarioRun } from './helpers/mainRetryHarness'

const [A, B, C] = MAIN_FILES as [string, string, string]
const [T1, T2, T3] = TMUX_FILES as [string, string, string]

function expectFailed(run: ScenarioRun, ...parts: string[]) {
  expect(run.thrown).toBeInstanceOf(Error)
  for (const part of parts) expect(run.thrown!.message).toContain(part)
}

function expectNoTmux(run: ScenarioRun) {
  expect(run.ran.filter((label) => label.startsWith('real-tmux'))).toEqual([])
}

describe('Table MB: the main tier (D2, D4)', () => {
  // MB rows run with no real-tmux tier, so the main tier's outcome is the
  // step's; MB0–MB1 add a passing tier to show nothing is attempted.
  const mb = (main: Scenario['main'], extra: Partial<Scenario> = {}) => runScenario({ main, tmux: null, ...extra })

  test('MB0: no main batch scheduled → absent, nothing attempted', async () => {
    const run = await runScenario({ main: null, tmux: { failing: [] } })
    expect(run.thrown).toBeUndefined()
    expect(run.ran.includes('main batch')).toBe(false)
    expect(run.mainReruns).toEqual([])
    expect(run.outcome?.retries).toEqual([])
  })

  test('MB1: main passes → passed, nothing attempted', async () => {
    const run = await mb({ first: 'pass' })
    expect(run.thrown).toBeUndefined()
    expect(run.judged).toEqual([])
    expect(run.outcome?.retries).toEqual([])
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › One load-failed file
  test('MB2: one complete unchanged failure, its rerun passes → retried(1) with its failed tests', async () => {
    const run = await mb({ first: [B] })
    expect(run.thrown).toBeUndefined()
    expect(run.mainReruns).toEqual([B])
    expect(run.outcome?.retries).toEqual(expectedRetries([B], []))
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › Two load-failed files
  test('MB3: two complete unchanged failures, both reruns pass → retried(2) in report order', async () => {
    const run = await mb({ first: [C, A] })
    expect(run.thrown).toBeUndefined()
    expect(run.mainReruns).toEqual([C, A])
    expect(run.outcome?.retries).toEqual(expectedRetries([C, A], []))
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › The rerun fails too
  test('MB4: a rerun fails → failed, naming each still-failing file with both attempts, every failed file attempted', async () => {
    const run = await runScenario({ main: { first: [A, B], rerunFailures: { [A]: 'C-a' } }, tmux: { failing: [] } })
    expect(run.mainReruns).toEqual([A, B])
    expectFailed(run, 'Main-batch rerun failed', A, `${A} › first`, `rerun: ${A} › rerun`, `${B} (main)`)
    expect(run.thrown!.message).not.toContain(`${B} —`)
    expectNoTmux(run)
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › Three main-batch files fail
  test('MB5: three files fail → failed: cap, naming the files, none attempted', async () => {
    const run = await runScenario({ main: { first: [A, B, C] }, tmux: { failing: [] } })
    expect(run.mainReruns).toEqual([])
    expectFailed(run, 'cap', A, B, C)
    expectNoTmux(run)
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › A file the branch changes
  test('MB6: a failed file is changed → failed: changed, naming it, none attempted', async () => {
    const run = await mb({ first: [A] }, { changed: [A] })
    expect(run.mainReruns).toEqual([])
    expectFailed(run, 'changed', A)
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › One changed and one unchanged file
  test('MB6: one changed and one unchanged failed file → neither rerun', async () => {
    const run = await mb({ first: [A, B] }, { changed: [B] })
    expect(run.mainReruns).toEqual([])
    expectFailed(run, 'changed', B)
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › No merge-base
  test('MB7: no merge-base → failed: no merge-base, none attempted', async () => {
    const run = await mb({ first: [A] }, { mergeBase: false })
    expect(run.mainReruns).toEqual([])
    expectFailed(run, 'no merge-base')
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › An incomplete failure
  test('MB8: an incomplete failure → failed: incomplete, naming the first failing condition', async () => {
    const run = await mb({ first: [A], incomplete: 'C-e' })
    expect(run.mainReruns).toEqual([])
    expectFailed(run, 'incomplete: C-e')
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › Main-batch retry turned off
  test('MB9: retries off → failed: retries off, nothing judged or attempted', async () => {
    const run = await mb({ first: [A] }, { off: true })
    expect(run.judged).toEqual([])
    expect(run.mainReruns).toEqual([])
    expectFailed(run, 'retries off')
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › Under CI
  test('MB10: CI → failed: CI, nothing attempted', async () => {
    const run = await mb({ first: [A] }, { ci: true })
    expect(run.mainReruns).toEqual([])
    expectFailed(run, '(CI)')
  })

  // @covers: dev-checks › A failed main-batch file is retried once in a full run › Explicit files
  test('MB11: not a full run → failed: not a full run, nothing attempted', async () => {
    const run = await mb({ first: [A] }, { full: false })
    expect(run.mainReruns).toEqual([])
    expectFailed(run, 'not a full run')
  })

  test('MB12: a caller reporter → failed: caller reporter, nothing attempted', async () => {
    const run = await mb({ first: [A] }, { own: false })
    expect(run.mainReruns).toEqual([])
    expectFailed(run, 'caller reporter')
  })

  test('MB13: a signal during a rerun → interrupted, the refusal propagates, files up to the signal attempted', async () => {
    const run = await runScenario({ main: { first: [A, B], rerunSignal: A }, tmux: { failing: [] } })
    expect(run.thrown?.constructor.name).toBe('BatchRefusedError')
    expect(run.mainReruns).toEqual([A])
    expect(run.outcome).toBeUndefined()
    expectNoTmux(run)
  })
})

describe('Table CT: the tiers composed (D10)', () => {
  const tiers = {
    absent: null,
    passed: { first: 'pass' as const },
    retried: (k: number) => ({ first: [A, B].slice(0, k) }),
    failed: { first: [A, B, C] },
  }
  const tmux = {
    absent: null,
    passed: { failing: [] },
    retried: (j: number) => ({ failing: [T1, T2].slice(0, j) }),
    failed: { failing: [T1, T2, T3] },
  }

  test('CT1: absent × absent → pass, none recorded', async () => {
    const run = await runScenario({ main: tiers.absent, tmux: tmux.absent })
    expect(run.thrown).toBeUndefined()
    expect(run.outcome?.retries).toEqual([])
  })
  test('CT2: absent × passed → pass, none recorded', async () => {
    const run = await runScenario({ main: tiers.absent, tmux: tmux.passed })
    expect(run.outcome?.retries).toEqual([])
  })
  // @covers: dev-checks › A failed real-tmux file is retried once › A run with only real-tmux files
  test('CT3: absent × retried(j) (nightly shape) → pass, j real-tmux', async () => {
    for (const j of [1, 2]) {
      const run = await runScenario({ main: tiers.absent, tmux: tmux.retried(j) })
      expect(run.thrown).toBeUndefined()
      expect(run.outcome?.retries).toEqual(expectedRetries([], [T1, T2].slice(0, j)))
    }
  })
  test('CT4: absent × failed → fail, none recorded', async () => {
    const run = await runScenario({ main: tiers.absent, tmux: tmux.failed })
    expectFailed(run, '3 real-tmux files failed')
  })
  test('CT5: passed × absent → pass, none recorded', async () => {
    const run = await runScenario({ main: tiers.passed, tmux: tmux.absent })
    expect(run.outcome?.retries).toEqual([])
  })
  test('CT6: passed × passed → pass, none recorded', async () => {
    const run = await runScenario({ main: tiers.passed, tmux: tmux.passed })
    expect(run.outcome?.retries).toEqual([])
  })
  test('CT7: passed × retried(j) → pass, j real-tmux', async () => {
    for (const j of [1, 2]) {
      const run = await runScenario({ main: tiers.passed, tmux: tmux.retried(j) })
      expect(run.outcome?.retries).toEqual(expectedRetries([], [T1, T2].slice(0, j)))
    }
  })
  test('CT8: passed × failed → fail, none recorded', async () => {
    expectFailed(await runScenario({ main: tiers.passed, tmux: tmux.failed }), 'real-tmux files failed')
  })
  // @covers: dev-checks › A failed real-tmux file is retried once › No real-tmux tier
  test('CT9: retried(k) × absent → pass, k main', async () => {
    for (const k of [1, 2]) {
      const run = await runScenario({ main: tiers.retried(k), tmux: tmux.absent })
      expect(run.outcome?.retries).toEqual(expectedRetries([A, B].slice(0, k), []))
    }
  })
  test('CT10: retried(k) × passed → pass, k main', async () => {
    for (const k of [1, 2]) {
      const run = await runScenario({ main: tiers.retried(k), tmux: tmux.passed })
      expect(run.outcome?.retries).toEqual(expectedRetries([A, B].slice(0, k), []))
      // Every real-tmux file ran after the main reruns.
      expect(run.ran.indexOf(`real-tmux: ${T1}`))
        .toBeGreaterThan(run.ran.lastIndexOf(`main rerun: ${[A, B][k - 1]}`))
    }
  })
  // @covers: dev-checks › A failed real-tmux file is retried once › Both tiers retried
  test('CT11: retried(k) × retried(j) → pass, k main then j real-tmux, for 1+1, 1+2, 2+1, 2+2', async () => {
    for (const k of [1, 2]) {
      for (const j of [1, 2]) {
        const run = await runScenario({ main: tiers.retried(k), tmux: tmux.retried(j) })
        expect(run.thrown).toBeUndefined()
        expect(run.outcome?.retries).toEqual(expectedRetries([A, B].slice(0, k), [T1, T2].slice(0, j)))
      }
    }
  })
  // @covers: dev-checks › A failed real-tmux file is retried once › A main retry, then three real-tmux failures
  test('CT12: retried(k) × failed (≥3, a failed rerun, or off/caller with 1–2) → fail, k main reruns attempted', async () => {
    const three = await runScenario({ main: tiers.retried(2), tmux: tmux.failed })
    expect(three.mainReruns).toEqual([A, B])
    expect(three.tmuxReruns).toEqual([])
    expectFailed(three, '3 real-tmux files failed')
    const rerunFails = await runScenario({ main: tiers.retried(1), tmux: { failing: [T1], rerunFails: [T1] } })
    expect(rerunFails.tmuxReruns).toEqual([T1])
    expectFailed(rerunFails, 'Real-tmux rerun failed')
    const caller = await runScenario({ main: { first: 'pass' }, own: false, tmux: tmux.retried(1) })
    expect(caller.tmuxReruns).toEqual([])
    expectFailed(caller, 'caller reporter')
  })
  // @covers: dev-checks › A failed real-tmux file is retried once › A main-batch failure
  test('CT13: failed × anything → fail, no real-tmux file runs', async () => {
    const run = await runScenario({ main: tiers.failed, tmux: tmux.passed })
    expectNoTmux(run)
    expectFailed(run, 'cap')
  })
  test('CT14: a signal during any rerun → the refusal propagates, nothing recorded', async () => {
    const main = await runScenario({ main: { first: [A], rerunSignal: A }, tmux: tmux.passed })
    expect(main.thrown?.constructor.name).toBe('BatchRefusedError')
    expect(main.outcome).toBeUndefined()
    const serial = await runScenario({ main: tiers.retried(1), tmux: { failing: [T1, T2], rerunSignal: T1 } })
    expect(serial.thrown?.constructor.name).toBe('BatchRefusedError')
    expect(serial.mainReruns).toEqual([A])
    expect(serial.tmuxReruns).toEqual([T1])
    expect(serial.outcome).toBeUndefined()
  })
})

describe('Table TM: the timings record (D6); the real-tmux tier is absent', () => {
  const oldRecord = JSON.stringify({ version: 1, files: { [A]: 10, [B]: 20 } })
  const freshRecord = JSON.stringify({ version: 1, files: Object.fromEntries(MAIN_FILES.map((file, index) => [file, index + 100])) })
  let dir: string
  let recordsDir: string
  let snapshot: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'main-retry-timings-'))
    recordsDir = path.join(dir, 'records')
    fs.mkdirSync(recordsDir)
    fs.writeFileSync(path.join(recordsDir, TIMINGS_FILE_NAME), oldRecord)
    fs.writeFileSync(path.join(recordsDir, 'timings-20260101T000000Z-1.json'), oldRecord)
    snapshot = seedTimingsSnapshot(dir, oldRecord)
  })

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const records = () => Object.fromEntries(
    fs.readdirSync(recordsDir).map((name) => [name, fs.readFileSync(path.join(recordsDir, name))])
  )
  const rewrite = (bytes: string, offset = 1_000) => {
    fs.writeFileSync(snapshot, bytes)
    // File times may lag wall time on a same-tick write.
    const mtime = new Date(Date.now() + offset)
    fs.utimesSync(snapshot, mtime, mtime)
  }
  const runWithTimings = (duringMain: () => void, main: Scenario['main'] = { first: [A] }) => runScenario({
    main,
    tmux: null,
    publishPath: snapshot,
    timingEffects: {
      snapshot: snapshotFreshness(snapshot),
      duringMain,
      publish: (candidate) => {
        expect(candidate).toBe(snapshot)
        expect(publishTimingsSnapshot(recordsDir, candidate, (file) => MAIN_FILES.includes(file))).not.toBeNull()
      },
    },
  })

  test('TM1: the main batch passes on its first attempt → published as today; passed; pass', async () => {
    const run = await runScenario({ main: { first: 'pass' }, tmux: null, fresh: false })
    expect(run.published).toEqual(['/snapshot.json'])
    expect(run.thrown).toBeUndefined()
  })
  // @covers: dev-checks › A retried run's timings come from a fresh main-batch snapshot › Published after a retry
  test('TM2: a retried run with a fresh snapshot → published; retried(1); pass', async () => {
    const before = records()
    const run = await runWithTimings(() => rewrite(freshRecord))
    expect(run.published).toEqual([snapshot])
    expect(run.outcome?.retries).toEqual(expectedRetries([A], []))
    const after = records()
    expect(after[TIMINGS_FILE_NAME]?.toString()).toBe(freshRecord)
    const snapshots = Object.keys(after).filter((name) => isRunSnapshotName(name) && before[name] === undefined)
    expect(snapshots).toHaveLength(1)
    expect(after[snapshots[0]!]?.toString()).toBe(freshRecord)
  })
  // @covers: dev-checks › A retried run's timings come from a fresh main-batch snapshot › No snapshot after a failed batch
  test('TM3: a retried run whose snapshot is missing or does not parse → nothing published; retried(1); pass', async () => {
    const before = records()
    for (const mutation of [() => fs.unlinkSync(snapshot), () => rewrite('{"version":'), () => rewrite('{}')]) {
      const run = await runWithTimings(mutation)
      expect(run.published).toEqual([])
      expect(run.outcome?.retries).toEqual(expectedRetries([A], []))
      expect(records()).toEqual(before)
    }
  })
  // @covers: dev-checks › A retried run's timings come from a fresh main-batch snapshot › An untouched seed
  // @covers: dev-checks › Slowest files start first › A retried run with a stale snapshot
  test('TM4: a retried run whose snapshot is identical to its seed or older than the spawn → nothing published; pass', async () => {
    const before = records()
    for (const mutation of [() => rewrite(oldRecord), () => rewrite(freshRecord, -60_000)]) {
      const run = await runWithTimings(mutation)
      expect(run.published).toEqual([])
      expect(run.outcome?.retries).toEqual(expectedRetries([A], []))
      expect(records()).toEqual(before)
    }
  })
  // @covers: dev-checks › A retried run's timings come from a fresh main-batch snapshot › A failed rerun
  test('TM5: a main-batch rerun fails → nothing published; failed; fail', async () => {
    const before = records()
    const run = await runWithTimings(() => rewrite(freshRecord), { first: [A], rerunFailures: { [A]: 'C-a' } })
    expect(run.published).toEqual([])
    expectFailed(run, 'Main-batch rerun failed')
    expect(records()).toEqual(before)
  })
  test('TM6: explicit files or a -t filter with one main file failing → never published; failed (MB11); fail', async () => {
    const run = await runScenario({ main: { first: [A] }, tmux: null, full: false, publishPath: null })
    expect(run.published).toEqual([])
    expectFailed(run, 'not a full run')
  })
})
