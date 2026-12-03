// checkRun.ts - The `bun run check` pipeline (check-dedup D3/D4).
//
// Computes the working tree's content key, reuses a recorded pass when one
// exists, otherwise runs lint, typecheck, and the unit suite in order,
// stopping at the first failure, and records a full pass. Only a completed
// pass over an unchanged tree is recorded: a failing or interrupted run also
// drops any earlier record of its key (so the next check on the same tree
// runs in full), and a tree that changed mid-run is credited to no key.
//
// The GIT_* variables a pre-commit hook exports are stripped from every
// step's environment; the hook's GIT_INDEX_FILE reaches the key computation
// only through the explicit `indexFile` option.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeContentKey } from '../../src/server/checks/checkKey'
import {
  inspectCheckRecord,
  recordsDir,
  removeRecord,
  UNREADABLE_RETRIES_NOTE,
  writeRecord,
  type CaseProfile,
  type CheckRecord,
  type CheckStep,
  type RecordRetry,
} from '../../src/server/checks/checkRecords'
import {
  testListName,
  writeTestList,
  type RecordTestList,
  type TestListEntry,
} from '../../src/server/checks/testLists'
import { trustworthyEntries } from './junitReports'
import { readSelectionRecord } from './realTmuxSelection'
import { readRetryEvidence } from './retryEvidence'

export interface CheckStepSpec {
  name: string
  command: string[]
}

export const DEFAULT_STEPS: CheckStepSpec[] = [
  { name: 'lint', command: ['bun', 'run', 'lint'] },
  { name: 'typecheck', command: ['bun', 'run', 'typecheck'] },
  { name: 'test', command: ['bun', 'run', 'test'] },
]

export type CheckOutcome =
  | { kind: 'recorded'; record: CheckRecord }
  | {
      kind: 'passed'
      key: string
      steps: CheckStep[]
      /** False when the pass was not recorded: the tree changed during the
       * run (or the key could not be re-verified), so the steps checked a
       * mix of contents and no key owns this pass. */
      recorded: boolean
      unrecordedBecause?: string
      retries?: RecordRetry[]
    }
  | { kind: 'failed'; step: string; exitCode: number | null; detail?: string }
  | { kind: 'error'; message: string }

export interface SpawnRequest {
  command: string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

/** The environment a step runs in: the caller's environment without any
 * GIT_* variable, so hook exports cannot redirect git inside the steps. */
export function stepEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries(base)) {
    if (name.startsWith('GIT_')) continue
    env[name] = value
  }
  return env
}

/** The test-list side of a run (independent-verification D7): the report
 * directory is created under `dirParent`, exported to the steps as
 * KAWAI_TEST_JUNIT_DIR, and after a full pass merged into the record's
 * list. `merge` is injectable for tests; production merges the directory's
 * JUnit reports. */
export interface JunitOptions {
  dirParent: string
  merge?: (dir: string) => TestListEntry[] | null
}

export interface CheckRunOptions {
  cwd: string
  force?: boolean
  /** The hook's GIT_INDEX_FILE, captured before stripping; the key's index
   * copy reads it. Undefined everywhere else. */
  indexFile?: string
  steps?: CheckStepSpec[]
  env?: NodeJS.ProcessEnv
  spawn?: (request: SpawnRequest) => Promise<number | null>
  now?: () => Date
  /** Report wiring for the run. Default: on when the steps contain a step
   * named `test` (the pipeline's own contract), with the system temporary
   * directory as the parent; `null` turns it off. */
  junit?: JunitOptions | null
  /** `--full-properties` (check-time-optimization D3/D4): the steps get
   * KAWAI_FULL_PROPERTIES=1, the pass records `caseProfile: 'full'`, and a
   * recorded pass is reused only when its profile is `full` or unknown. */
  fullProperties?: boolean
  /** Forward --no-retry to the unit step and reuse only a retry-free pass. */
  noRetry?: boolean
}

/** The case profile a run executes (D4): `full` under --full-properties,
 * CI=true, or an inherited KAWAI_FULL_PROPERTIES=1 (the helper reads the
 * same variables), `reduced` otherwise. */
export function caseProfileFor(fullProperties: boolean, env: NodeJS.ProcessEnv): CaseProfile {
  return fullProperties || env.CI === 'true' || env.KAWAI_FULL_PROPERTIES === '1' ? 'full' : 'reduced'
}

/** A reuse request can require a full profile, no retries, or both. Before
 * profiles existed, every pass ran the declared property counts. */
export function recordAnswers(record: CheckRecord, fullProperties: boolean, noRetry = false): boolean {
  return (!fullProperties || record.caseProfile !== 'reduced') && (!noRetry || !record.retries?.length)
}

function defaultSpawn(request: SpawnRequest): Promise<number | null> {
  try {
    const proc = Bun.spawn({
      cmd: request.command,
      cwd: request.cwd,
      env: request.env,
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    })
    return proc.exited
  } catch (error) {
    console.error(`check: cannot start ${request.command.join(' ')}: ${String(error)}`)
    return Promise.resolve(1)
  }
}

/** Run the check for the working tree behind `options.cwd`. */
export async function runCheck(options: CheckRunOptions): Promise<CheckOutcome> {
  const { cwd, force = false, fullProperties = false, noRetry = false, indexFile } = options
  const steps = options.steps ?? DEFAULT_STEPS
  const spawn = options.spawn ?? defaultSpawn
  const now = options.now ?? (() => new Date())

  let contentKey
  try {
    contentKey = computeContentKey({ cwd, indexFile })
  } catch (error) {
    return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
  }

  let dir: string
  try {
    dir = recordsDir(cwd)
  } catch (error) {
    return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
  }

  const stored = inspectCheckRecord(dir, contentKey.key)
  if (stored?.kind === 'unreadable-retries') console.error(`check: ${UNREADABLE_RETRIES_NOTE}`)
  if (force) {
    // A forced run reruns everything, so its key's earlier pass must not
    // outlive it: dropping it up front means even a run killed mid-step
    // (SIGINT, SIGTERM, a crash) leaves no stale pass behind.
    removeRecord(dir, contentKey.key)
  } else if (stored?.kind === 'pass' && recordAnswers(stored.record, fullProperties, noRetry)) {
    return { kind: 'recorded', record: stored.record }
  }

  const junit = options.junit !== undefined
    ? options.junit
    : steps.some((step) => step.name === 'test')
      ? { dirParent: os.tmpdir() }
      : null

  const env = stepEnv(options.env ?? { ...process.env })
  const caseProfile = caseProfileFor(fullProperties, env)
  if (fullProperties) env.KAWAI_FULL_PROPERTIES = '1'
  // A failed or interrupted run writes neither a list nor a record (K3):
  // the reports live in a per-run directory removed in the finally below,
  // so nothing of this run survives its failure.
  const reportDir = junit === null ? null : fs.mkdtempSync(path.join(junit.dirParent, 'kawai-check-reports-'))
  try {
    if (reportDir === null) {
      delete env.KAWAI_TEST_JUNIT_DIR
      env.KAWAI_TEST_NO_RETRY = '1'
    } else {
      env.KAWAI_TEST_JUNIT_DIR = reportDir
    }
    const stepDurations: CheckStep[] = []
    for (const step of steps) {
      const started = performance.now()
      const command = noRetry && step.name === 'test' ? [...step.command, '--no-retry'] : step.command
      const exitCode = await spawn({ command, cwd, env })
      stepDurations.push({ name: step.name, ms: Math.round(performance.now() - started) })
      if (exitCode !== 0) {
        // A failed or interrupted run leaves no pass record for its key — the
        // next check on the same tree runs in full. A plain run can race a
        // concurrent writer that records this key mid-run, so this runs on the
        // plain path too, not only under --force.
        removeRecord(dir, contentKey.key)
        return { kind: 'failed', step: step.name, exitCode }
      }
    }

    const evidence = reportDir === null ? null : readRetryEvidence(reportDir)
    if (evidence !== null && !evidence.ok) {
      removeRecord(dir, contentKey.key)
      return { kind: 'failed', step: 'test', exitCode: 1, detail: evidence.reason }
    }

    // The record must name only content the steps actually checked: a step or
    // a concurrent writer can edit the tree mid-run, and a pass over a mix of
    // trees is no key's pass. Recompute the key over the finished tree and
    // record only when it still matches the one the steps ran under.
    try {
      const finalKey = computeContentKey({ cwd, indexFile }).key
      if (finalKey !== contentKey.key) {
        return {
          kind: 'passed',
          key: contentKey.key,
          steps: stepDurations,
          recorded: false,
          unrecordedBecause: 'the tree changed during the run',
        }
      }
    } catch {
      return {
        kind: 'passed',
        key: contentKey.key,
        steps: stepDurations,
        recorded: false,
        unrecordedBecause: 'the key could not be re-verified after the run',
      }
    }

    const record: CheckRecord = {
      key: contentKey.key,
      treeId: contentKey.treeId,
      bun: contentKey.bunVersion,
      platform: contentKey.platform,
      arch: contentKey.arch,
      at: now().toISOString(),
      worktree: path.resolve(cwd),
      steps: stepDurations,
      caseProfile,
    }
    // The runner's real-tmux selection rides the record (D6): which files a
    // full run skipped, and the merge-base it judged them against.
    const realTmux = reportDir === null ? null : readSelectionRecord(reportDir)
    if (realTmux !== null) record.realTmux = realTmux
    if (evidence?.retries.length) record.retries = evidence.retries
    // The test list is written before its record (K1) and only when the run's
    // every report merged (all-or-nothing); anything less records the pass
    // without a list — loudly, so a reader bug that list-less-ifies every
    // record is visible instead of silently scoring every citation
    // `run-unknown` (C1 advisor point 9). A list-less record is never a
    // failed check: the certificate outlives the list.
    if (reportDir !== null && evidence !== null) {
      const entries = trustworthyEntries(junit?.merge ? junit.merge(reportDir) : evidence.entries)
      if (entries !== null) {
        writeTestList(dir, record.key, entries)
        const tests: RecordTestList = { file: testListName(record.key), count: entries.length }
        record.tests = tests
      } else {
        console.error(
          'check: the run passed but its JUnit reports could not be merged; recording without a test list (citations will read run unknown)'
        )
      }
    }
    writeRecord(dir, record)
    return {
      kind: 'passed', key: contentKey.key, steps: stepDurations, recorded: true,
      ...(record.retries ? { retries: record.retries } : {}),
    }
  } finally {
    if (reportDir !== null) fs.rmSync(reportDir, { recursive: true, force: true })
  }
}
