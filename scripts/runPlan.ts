// The runner's run-shape decisions and their execution (design D1–D4,
// review B1/B3): planRun() is pure over the parsed arguments and the run's
// resolved inputs — the batch options main() passes to planBatches verbatim
// and whether the run is full — and runBatchesAndPublish() runs the planned
// batches in order and publishes once the first batch has passed.
// test-runner.ts owns the processes, the run root, and the signals; main()
// wires the real runCommand and publish into runBatchesAndPublish.

import type { PlannedBatch, planBatches } from './planBatches'
import type { CollectedFiles, RunArgs } from './test-runner'
import { caseTitle, type AttemptOutcome } from './lib/attemptOutcome'
import type { ReportCase } from './lib/junitReports'
import { parseTimingsRecord } from './testTimings'

// A test-name filter selects a subset just like explicit file arguments do,
// so a filtered run must not overwrite the timings record (D4): only the
// selected files' durations would be measured.
export function hasTestNameFilter(passthrough: string[]): boolean {
  return passthrough.some(
    (arg) =>
      arg === '-t' ||
      arg.startsWith('-t=') ||
      arg === '--test-name-pattern' ||
      arg.startsWith('--test-name-pattern=')
  )
}

// The run-shape decisions (review B1), pure over the parsed arguments and
// the run's resolved inputs: the batch options main() passes to planBatches
// verbatim — so no per-field call site can drop a flag — and whether the run
// is full. The publish gate (F5) is batchOptions.timingsPath itself: a run
// may publish the timings record only when it is full AND seeding produced
// the snapshot, which is the same fact as the path being set, and main()
// wires that path into runBatchesAndPublish — there is no second gate
// beside it. Only a full run seeds the snapshot: `seedTimings` is called
// with the previous record's text (null when there is none usable) and
// returns the snapshot path, or null when seeding failed.
export interface RunPlan {
  batchOptions: Parameters<typeof planBatches>[0]
  fullRun: boolean
}

export function planRun(input: {
  args: RunArgs
  workers: number
  collected: CollectedFiles
  serialFiles: string[]
  mainLabel: string
  seedText: string | null
  seedTimings: (seedText: string | null) => string | null
  junitReportDir?: string
}): RunPlan {
  const fullRun = input.args.fileArgs.length === 0 && !hasTestNameFilter(input.args.passthrough)
  const timingsPath = fullRun ? input.seedTimings(input.seedText) : null
  // Spell out files so the slow-tier filter can exclude them individually.
  const mainFiles = [
    ...input.collected.serverTests,
    ...input.collected.runnerTests,
    ...input.collected.sharedTests,
    ...input.collected.clientTests,
    ...input.collected.packageTests,
  ]
  const randomize = input.args.passthrough.some(
    (arg) => arg === '--randomize' || arg === '--seed' || arg.startsWith('--seed=')
  )
  if (timingsPath !== null && input.seedText !== null && !randomize) {
    const recorded = parseTimingsRecord(input.seedText)
    if (recorded !== null) {
      // Bun follows file argument order with one worker, skipping its timing sort.
      const duration = (file: string) => recorded.files[file] ?? recorded.files[`./${file}`] ?? 0
      mainFiles.sort((left, right) => duration(right) - duration(left))
    }
  }
  return {
    batchOptions: {
      workers: input.workers,
      fullRun,
      mainFiles,
      serialFiles: input.serialFiles,
      passthrough: input.args.passthrough,
      skipRealTmux: input.args.skipRealTmux,
      skipSlowTier: input.args.skipSlowTier,
      mainLabel: input.mainLabel,
      timingsPath: timingsPath ?? undefined,
      updateTimings: timingsPath !== null,
      // Per-batch JUnit reports ride only when a full check asked for them
      // (independent-verification D7); the runner passes the directory
      // through untouched.
      junitReportDir: input.junitReportDir,
    },
    fullRun,
  }
}

// One input the runner wires for real in main(): the planned batches, the
// child environment, the snapshot path planRun seeded — null when the plan
// publishes nothing — and the two effects, the batch runner and the publish
// step. Tests inject doubles for the effects; production passes the real
// runCommand and the real publish closure. There is no separate permission
// flag to bypass (F5): planRun's seeded path is the only publish gate.
// `retry` wires both retry tiers (check-time-optimization D2,
// test-runner-main-batch-retry D2–D4); absent or disabled (`--no-retry`),
// any failure fails the run. `timings` judges the snapshot after a retried
// main batch (D6): captured just before the main batch spawns, published
// only when fresh.
export interface BatchRunInput {
  batches: PlannedBatch[]
  env: NodeJS.ProcessEnv
  publishTimingsPath: string | null
  publish: (timingsPath: string) => void
  /** Runs one batch; resolves with its kept output (or nothing, for a
   * double), and throws on a non-zero exit — a BatchFailedError carrying
   * the output when the runner kept it. */
  runCommand: (cmd: string[], env: NodeJS.ProcessEnv, batch: string) => Promise<BatchResult | void>
  retry?: RetryWiring
  timings?: { capture: () => void; fresh: () => boolean }
}

/** A finished child: its exit code (null when a signal ended it) and its
 * kept output, stdout then stderr. */
export interface BatchResult {
  exitCode: number | null
  signal?: Bun.Subprocess['signalCode']
  output: string
}

/** A batch's non-zero exit, with what the runner kept of it. */
export class BatchFailedError extends Error {
  constructor(
    message: string,
    readonly result: BatchResult
  ) {
    super(message)
  }
}

export interface RetryWiring {
  /** Off under `--no-retry` or KAWAI_TEST_NO_RETRY=1: no tier reruns. */
  enabled: boolean
  /** False when the caller passed its own reporter: no tier reruns (D2
   * guard 4, D5). */
  ownsReports: boolean
  /** The rerun of a failed real-tmux batch; called once per rerun, just
   * before it starts, so production appends the rerun to the
   * planned-report manifest here. Throws when the append fails. */
  planRerun: (batch: PlannedBatch) => PlannedBatch
  /** The failing tests a finished batch's report names; empty when it
   * names none (no report, or the file failed outside any test). */
  failingTests: (batch: PlannedBatch) => string[]
  /** The main-batch tier (test-runner-main-batch-retry); absent: a
   * main-batch failure is never retried. */
  main?: MainRetryWiring
}

export interface MainRetryWiring {
  ci: boolean
  fullRun: boolean
  /** The outcome function (D3) over a finished attempt of `batch`. */
  judge: (role: 'first' | 'rerun', batch: PlannedBatch, result: BatchResult, first?: ReportCase[]) => AttemptOutcome
  /** The merge-base with the local `origin/master`, or null (guard 7). */
  mergeBase: () => string | null
  /** Which of `files` differ from `mergeBase` in the working tree,
   * untracked files included (guard 8). */
  changed: (mergeBase: string, files: string[]) => string[]
  /** The rerun of one failed main-batch file; appends its manifest entry
   * before returning, and throws when that fails (D5). */
  planRerun: (main: PlannedBatch, file: string) => PlannedBatch
}

/** At most this many failed real-tmux files are rerun (D2): more signal a
 * broken environment or real breakage. */
export const MAX_REAL_TMUX_RETRIES = 2

/** At most this many failed main-batch files are rerun
 * (test-runner-main-batch-retry D1), counted apart from the real-tmux cap. */
export const MAX_MAIN_RETRIES = 2

/** A file that failed once and passed when rerun alone, with its tier and
 * its first attempt's failing tests. */
export interface BatchRetry {
  tier: 'main' | 'real-tmux'
  file: string
  failures: string[]
}

export interface BatchRunOutcome {
  retries: BatchRetry[]
}

/** Thrown when a batch is refused before it spawns (a handled signal owns
 * the exit): never collected as a failure, always propagated. */
export class BatchRefusedError extends Error {}

function describeFailures(failures: string[]): string {
  return failures.length === 0 ? 'no failing test named' : failures.join('; ')
}

const resultOf = (error: unknown): BatchResult =>
  error instanceof BatchFailedError ? error.result : { exitCode: null, output: '' }

/** Resolve a failed main batch (D2, D4): the guards in their fixed order,
 * then each failed file's rerun, alone, in report order. Returns the
 * retries when every rerun passed; throws naming the cause otherwise. */
async function resolveMainFailure(
  input: BatchRunInput,
  batch: PlannedBatch,
  error: unknown,
  attempted: string[]
): Promise<BatchRetry[]> {
  const refuse = (reason: string): never => {
    throw new Error(`Main batch failed, no rerun (${reason}): ${String(error instanceof Error ? error.message : error)}`)
  }
  const retry = input.retry
  if (retry?.main === undefined) throw error
  if (!retry.enabled) return refuse('retries off')
  const main = retry.main
  if (main.ci) return refuse('CI')
  if (!main.fullRun) return refuse('not a full run')
  if (!retry.ownsReports) return refuse('caller reporter')
  const first = main.judge('first', batch, resultOf(error))
  if (!first.ok) return refuse(`incomplete: ${first.condition} — ${first.detail}`)
  const files = [...first.failing.keys()]
  if (files.length > MAX_MAIN_RETRIES) {
    return refuse(`cap: ${files.length} files failed, at most ${MAX_MAIN_RETRIES} rerun: ${files.join(', ')}`)
  }
  const mergeBase = main.mergeBase()
  if (mergeBase === null) return refuse('no merge-base with origin/master')
  const changed = main.changed(mergeBase, files)
  if (changed.length > 0) return refuse(`changed since the merge-base: ${changed.join(', ')}`)
  const firstFailures = (file: string) => first.failing.get(file)!.map(caseTitle)
  const stillFailing: string[] = []
  for (const file of files) {
    const rerun = main.planRerun(batch, file)
    attempted.push(`${file} (main)`)
    console.error(`[test-runner] WARNING: rerunning main-batch file ${file} once, alone, after its failure`)
    let result: BatchResult
    try {
      result = (await input.runCommand(rerun.cmd, input.env, rerun.label)) ?? { exitCode: 0, output: '' }
    } catch (rerunError) {
      if (rerunError instanceof BatchRefusedError) throw rerunError
      result = resultOf(rerunError)
    }
    const outcome = main.judge(
      'rerun',
      rerun,
      result,
      first.cases.filter((entry) => entry.file === file)
    )
    if (!outcome.ok) {
      stillFailing.push(
        `${file} — first attempt: ${describeFailures(firstFailures(file))}; rerun: ${describeFailures(retry.failingTests(rerun))} (${outcome.condition}: ${outcome.detail})`
      )
    }
  }
  if (stillFailing.length > 0) throw new Error(`Main-batch rerun failed: ${stillFailing.join(', ')}`)
  return files.map((file) => ({ tier: 'main' as const, file, failures: firstFailures(file) }))
}

// Runs every planned batch in order. The main batch comes first: when it
// fails, resolveMainFailure either reruns its one or two failed files (each
// once, alone) or throws, so no real-tmux file runs after an unresolved
// main-batch failure (D4). The timings record is published once the first
// batch has passed — on its first attempt as before; after main reruns only
// from a fresh snapshot (D6). A failed real-tmux batch is collected instead
// and the next one starts (D2); after the last, one or two failed files
// rerun once each, alone, when retries are on and the runner owns its
// reports, and the run passes only if every rerun passed. Three or more, or
// retries off, fail the run without a rerun. A null publishTimingsPath
// never publishes — the gate is planRun's (F5).
export async function runBatchesAndPublish(input: BatchRunInput): Promise<BatchRunOutcome> {
  // A failed step names every rerun it attempted, in either tier (D10).
  const attempted: string[] = []
  try {
    return await runTiers(input, attempted)
  } catch (error) {
    if (error instanceof BatchRefusedError || attempted.length === 0) throw error
    throw new Error(`${error instanceof Error ? error.message : String(error)} [reruns attempted: ${attempted.join(', ')}]`)
  }
}

async function runTiers(input: BatchRunInput, attempted: string[]): Promise<BatchRunOutcome> {
  let published = false
  const retries: BatchRetry[] = []
  const failed: Array<{ batch: PlannedBatch; failures: string[] }> = []
  for (const batch of input.batches) {
    let retried = false
    if (batch.kind === 'real-tmux') {
      try {
        await input.runCommand(batch.cmd, input.env, batch.label)
      } catch (error) {
        if (error instanceof BatchRefusedError) throw error
        const failures = input.retry?.failingTests(batch) ?? []
        console.error(`[test-runner] ${batch.label} failed: ${String(error)}`)
        failed.push({ batch, failures })
        continue
      }
    } else {
      input.timings?.capture()
      try {
        await input.runCommand(batch.cmd, input.env, batch.label)
      } catch (error) {
        if (error instanceof BatchRefusedError) throw error
        retries.push(...(await resolveMainFailure(input, batch, error, attempted)))
        retried = true
      }
    }
    if (input.publishTimingsPath !== null && !published) {
      published = true
      if (!retried || (input.timings?.fresh() ?? false)) input.publish(input.publishTimingsPath)
      else console.error('[test-runner] timings record not published: the main-batch snapshot is not fresh')
    }
  }
  if (failed.length > 0) retries.push(...(await resolveRealTmuxFailures(input, failed, attempted)))
  if (retries.length > 0) {
    console.error(`[test-runner] WARNING: passed after retrying ${retries.map((retry) => `${retry.file} (${retry.tier})`).join(', ')}`)
  }
  return { retries }
}

async function resolveRealTmuxFailures(
  input: BatchRunInput,
  failed: Array<{ batch: PlannedBatch; failures: string[] }>,
  attempted: string[]
): Promise<BatchRetry[]> {
  const named = failed
    .map(({ batch, failures }) => `${batch.file ?? batch.label} (${describeFailures(failures)})`)
    .join(', ')
  if (input.retry === undefined || !input.retry.enabled) {
    throw new Error(`Real-tmux files failed, retries off: ${named}`)
  }
  if (!input.retry.ownsReports) {
    throw new Error(`Real-tmux files failed, retries off (caller reporter): ${named}`)
  }
  if (failed.length > MAX_REAL_TMUX_RETRIES) {
    throw new Error(`${failed.length} real-tmux files failed, none rerun (at most ${MAX_REAL_TMUX_RETRIES} are): ${named}`)
  }
  const stillFailing: string[] = []
  for (const { batch, failures } of failed) {
    const rerun = input.retry.planRerun(batch)
    attempted.push(`${batch.file ?? batch.label} (real-tmux)`)
    console.error(`[test-runner] WARNING: rerunning ${batch.file ?? batch.label} once, alone, after its failure`)
    try {
      await input.runCommand(rerun.cmd, input.env, rerun.label)
    } catch (error) {
      if (error instanceof BatchRefusedError) throw error
      stillFailing.push(
        `${batch.file ?? batch.label} — first attempt: ${describeFailures(failures)}; rerun: ${describeFailures(input.retry.failingTests(rerun))}`
      )
    }
  }
  if (stillFailing.length > 0) {
    throw new Error(`Real-tmux rerun failed: ${stillFailing.join(', ')}`)
  }
  return failed.map(({ batch, failures }) => ({ tier: 'real-tmux' as const, file: batch.file ?? batch.label, failures }))
}
