// The unit-suite runner (design D1–D3): one `bun test --parallel=N` over the
// main batch, then the real-tmux files one process at a time. It owns one run
// root per invocation; scripts/test-preload.ts (every child's --preload) gives
// each test file fresh directories for the runner-provided variables beneath
// it. Every child gets a 20 s default per-test timeout. `--skip-slow` (D7)
// excludes the slow tier: every `*.integration.test.ts` file plus the
// real-tmux files. A full run records per-file durations to
// <git-common-dir>/kawai-checks/timings.json, feeds them back with --timings
// (slowest first), and reports files over 5 s outside the slow tier.
// check-time-optimization: real-tmux files run when affected (D6); up to two
// failed ones rerun once, alone, after the last (D2; `--no-retry` off); every
// child gets KAWAI_TEST_DB_TEMPLATE, one migrated database (D5). Stale run
// roots are swept at startup; SIGINT/SIGTERM reach the child's whole process
// group before the root is removed after a bounded kill, and a finished
// batch's leftover processes die before the next batch starts (decision D-g).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { recordsDir } from '../src/server/checks/checkRecords'
import {
  REAL_TMUX_FILES,
  UNIT_TEST_GLOBS,
  isRealTmuxFile,
  hasCallerReporter,
  isSlowTierFile,
  planBatches,
} from './planBatches'
import { BatchFailedError, BatchRefusedError, planRun, runBatchesAndPublish, type BatchResult } from './runPlan'
import {
  formatMisplacedReport,
  misplacedFromRecords,
  parseTimingsRecord,
  publishTimingsSnapshot,
  readTimingsSeed,
  seedTimingsSnapshot,
} from './testTimings'
import { workersFromEnv } from './lib/workerCount'
import { spawnTemplateBuild, TEMPLATE_ENV } from './lib/testDbTemplatePaths'
import { plannedReportNames, writePlannedReports } from './lib/junitReports'
import { writeRetriesRecord } from './lib/realTmuxRetries'
import { retryWiring } from './lib/retryWiring'
import { planRealTmuxSelection, writeSelectionRecord, type SelectionRecord } from './lib/realTmuxSelection'
import {
  forwardSignalAndReap,
  groupHasMembers,
  killGroup,
  RUN_ROOT_PREFIX,
  sweepStaleRoots,
  writeOwnerMarker,
  type RunnerChild,
} from './lib/runRoot'

interface RunArgs {
  skipRealTmux: boolean
  skipSlowTier: boolean
  /** Bypass real-tmux selection (check-time-optimization D6). */
  allRealTmux: boolean
  /** Rerun no failed file in either tier. */
  noRetry: boolean
  fileArgs: string[]
  passthrough: string[]
}

const PASSTHROUGH_WITH_VALUE = new Set(['-t', '--test-name-pattern', '--reporter', '--reporter-outfile', '--timings'])

// Positional arguments ending in .test.ts/.tsx are explicit test files: the
// runner runs exactly those files (task 2.4's per-entry verification uses
// this). Anything else passes through to `bun test`.
export function parseRunArgs(args: string[]): RunArgs {
  const parsed: RunArgs = {
    skipRealTmux: false,
    skipSlowTier: false,
    allRealTmux: false,
    noRetry: false,
    fileArgs: [],
    passthrough: [],
  }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '--skip-real-tmux') parsed.skipRealTmux = true
    else if (arg === '--skip-slow') parsed.skipSlowTier = true
    else if (arg === '--all-real-tmux') parsed.allRealTmux = true
    else if (arg === '--no-retry') parsed.noRetry = true
    else if (PASSTHROUGH_WITH_VALUE.has(arg) && args[index + 1] !== undefined && !args[index + 1]!.startsWith('-')) {
      parsed.passthrough.push(arg, args[++index]!)
    } else if (!arg.startsWith('-') && (arg.endsWith('.test.ts') || arg.endsWith('.test.tsx'))) parsed.fileArgs.push(arg)
    else parsed.passthrough.push(arg)
  }
  return parsed
}

// The test files collectFiles() gathers, per source tree.
export interface CollectedFiles {
  serverTests: string[]
  clientTests: string[]
  runnerTests: string[]
  sharedTests: string[]
  /** Workspace packages' own tests (packages/<name>/__tests__). */
  packageTests: string[]
}

// The worker-count decision (2.3) lives in lib/workerCount.ts (file-size
// cap, K7); the runner consumes it like any caller.

// --- file collection ---

// Every directory is enumerated as files: a bare directory entry in the main
// batch would escape excludeSlowTier's per-file filter (review follow-up).
export async function collectFiles(): Promise<CollectedFiles> {
  const [serverGlob, sharedGlob, clientGlob, runnerGlob, ...packageGlobs] = UNIT_TEST_GLOBS
  const serverTests: string[] = []
  for await (const file of new Bun.Glob(serverGlob).scan({ onlyFiles: true })) {
    if (!isRealTmuxFile(file)) {
      serverTests.push(file)
    }
  }

  const sharedTests: string[] = []
  for await (const file of new Bun.Glob(sharedGlob).scan({ onlyFiles: true })) {
    sharedTests.push(file)
  }

  const clientTests: string[] = []
  for await (const file of new Bun.Glob(clientGlob).scan({ onlyFiles: true })) {
    clientTests.push(file)
  }

  const runnerTests: string[] = []
  for await (const file of new Bun.Glob(runnerGlob).scan({ onlyFiles: true })) {
    runnerTests.push(file)
  }

  // Every entry after the four source trees is a workspace package glob.
  const packageTests: string[] = []
  for (const packageGlob of packageGlobs) {
    for await (const file of new Bun.Glob(packageGlob).scan({ onlyFiles: true })) {
      packageTests.push(file)
    }
  }

  serverTests.sort()
  sharedTests.sort()
  clientTests.sort()
  runnerTests.sort()
  packageTests.sort()
  return { serverTests, clientTests, runnerTests, sharedTests, packageTests }
}

function resolveFileArgs(fileArgs: string[]): { parallel: string[]; realTmux: string[] } {
  const parallel: string[] = []
  const realTmux: string[] = []
  for (const arg of fileArgs) {
    // Bun treats a bare name as a filter, not a path; make every explicit
    // file path-shaped.
    const asPath = arg.includes('/') ? arg : `./${arg}`
    if (!fs.existsSync(asPath)) {
      throw new Error(`Test file not found: ${arg}`)
    }
    if (isRealTmuxFile(asPath)) realTmux.push(asPath)
    else parallel.push(asPath)
  }
  return { parallel, realTmux }
}

let currentChild: RunnerChild | null = null

// The last gate before a batch spawns (review F5, N1): a handled signal owns
// the exit (decision D-g) — its handler sets the flag synchronously when the
// signal arrives and process.exit()s after reaping — so no further batch may
// start. The handler's synchronous section always precedes any code that
// could spawn a next batch (the current one ends only in response to the
// forwarded signal), so the loop's continuation evaluates this after the flag
// is set. Kept a pure helper so testRunner.test.ts asserts the gate directly.
export function refuseBatchAfterSignal(signalHandled: boolean, batch: string): void {
  if (signalHandled) {
    throw new BatchRefusedError(`Signal handled; not starting batch: ${batch}`)
  }
}

/** The kept tail of each child stream (test-runner-main-batch-retry D3):
 * enough for Bun's final summary, which the outcome function reads. */
export const KEPT_OUTPUT_BYTES = 64 * 1024

/** Copy a child stream to `sink` byte for byte, keeping its last
 * KEPT_OUTPUT_BYTES. */
export async function teeStream(
  stream: ReadableStream<Uint8Array>,
  sink: (chunk: Uint8Array) => void | Promise<void>
): Promise<Buffer> {
  let kept = Buffer.alloc(0)
  for await (const chunk of stream) {
    await sink(chunk)
    const tail = chunk.subarray(Math.max(0, chunk.length - KEPT_OUTPUT_BYTES))
    kept = Buffer.concat([kept.subarray(Math.max(0, kept.length + tail.length - KEPT_OUTPUT_BYTES)), tail])
  }
  return kept
}

function forwardOutput(stream: NodeJS.WriteStream, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

async function runCommand(cmd: string[], env: NodeJS.ProcessEnv, batch: string): Promise<BatchResult> {
  // A handled signal owns the exit (decision D-g): its handler reaps the
  // current child and process.exit()s. Spawning a further batch first would
  // orphan it, so the loop stops here instead (review F5).
  refuseBatchAfterSignal(signalHandled, batch)
  // detached: the child leads its own process group, so the group kills in
  // forwardSignalAndReap and below reach its workers and every process a
  // test spawned (decision D-g).
  const proc = Bun.spawn({
    cmd,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true,
  })
  currentChild = proc
  const [exited, stdout, stderr] = await Promise.all([
    proc.exited.then((code) => {
      // A surviving process can hold an output pipe open. Reap the group
      // when the command exits so draining those pipes can finish.
      if (groupHasMembers(proc.pid)) {
        killGroup(proc.pid, 'SIGKILL')
        console.error(`[test-runner] killed leftover processes of batch: ${batch}`)
      }
      currentChild = null
      return code
    }),
    teeStream(proc.stdout, (chunk) => forwardOutput(process.stdout, chunk)),
    teeStream(proc.stderr, (chunk) => forwardOutput(process.stderr, chunk)),
  ])
  refuseBatchAfterSignal(signalHandled, batch)
  const exitCode = proc.signalCode === null ? exited : null
  const result = { exitCode, signal: proc.signalCode, output: `${stdout.toString('utf8')}\n${stderr.toString('utf8')}` }
  if (exitCode !== 0) {
    throw new BatchFailedError(`Command failed (${exitCode ?? proc.signalCode}): ${cmd.join(' ')}`, result)
  }
  return result
}

/** The main-batch snapshot's freshness after a retry (D6): captured just
 * before the main batch spawns; fresh when it parses, was written at or
 * after the spawn, and differs from the seed's bytes. */
export function snapshotFreshness(snapshotPath: string): { capture: () => void; fresh: () => boolean } {
  let seed: Buffer | null = null
  let spawnedAt = 0
  return {
    capture: () => {
      try {
        seed = fs.readFileSync(snapshotPath)
      } catch {
        seed = null
      }
      spawnedAt = Date.now()
    },
    fresh: () => {
      try {
        const bytes = fs.readFileSync(snapshotPath)
        if (fs.statSync(snapshotPath).mtimeMs < spawnedAt) return false
        if (seed !== null && bytes.equals(seed)) return false
        return parseTimingsRecord(bytes.toString('utf8')) !== null
      } catch {
        return false
      }
    },
  }
}

let runRootPath: string | null = null
let signalHandled = false
let signalExitCode = 1

function installSignalHandlers() {
  let handling = false
  const handle = (signal: 'SIGINT' | 'SIGTERM') => {
    if (handling) return
    handling = true
    signalHandled = true
    signalExitCode = signal === 'SIGINT' ? 130 : 143
    forwardSignalAndReap(currentChild, signal, runRootPath)
      .catch(() => {})
      .finally(() => process.exit(signalExitCode))
  }
  process.on('SIGINT', () => handle('SIGINT'))
  process.on('SIGTERM', () => handle('SIGTERM'))
}

async function main() {
  const args = parseRunArgs(process.argv.slice(2))

  // Clear stale roots before creating this run's own root (decision D-b).
  sweepStaleRoots()
  // Parsed before the run root exists: a bad KAWAI_TEST_WORKERS exits
  // non-zero and leaves no run root behind (follow-up F1).
  const workers = workersFromEnv()
  const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), RUN_ROOT_PREFIX))
  runRootPath = runRoot
  installSignalHandlers()

  const env = {
    ...process.env,
    // React's act() requires the development build; force NODE_ENV=test
    // so tests pass even when the shell has NODE_ENV=production.
    NODE_ENV: process.env.NODE_ENV === 'production' ? 'test' : (process.env.NODE_ENV || 'test'),
    // Default skipMatchingPatterns excludes /tmp/* and /var/folders/* — both
    // common locations for test working directories (worktrees, CI runners on
    // some platforms). Tests that exercise matching logic from those paths
    // would otherwise be silently skipped. Tests that need specific skip
    // behavior pass patterns explicitly via the matcher API.
    AGENTBOARD_SKIP_MATCHING_PATTERNS: '',
    KAWAI_TEST_RUN_ROOT: runRoot,
  }

  try {
    writeOwnerMarker(runRoot)
    ;(env as NodeJS.ProcessEnv)[TEMPLATE_ENV] = spawnTemplateBuild(runRoot) // D5; a failed build fails the run
    let collected: CollectedFiles
    let serialFiles: string[]
    let mainLabel: string
    let selection: SelectionRecord | null = null
    if (args.fileArgs.length > 0) {
      const resolved = resolveFileArgs(args.fileArgs)
      collected = { serverTests: resolved.parallel, clientTests: [], runnerTests: [], sharedTests: [], packageTests: [] }
      serialFiles = resolved.realTmux
      mainLabel = 'explicit files'
    } else {
      collected = await collectFiles()
      serialFiles = [...REAL_TMUX_FILES].map((file) => `src/server/__tests__/${file}`)
      // A full run selects real-tmux files by their declared paths (D6);
      // explicit files and --all-real-tmux run what they name. A run that
      // skips the tier anyway selects nothing and records nothing.
      if (!args.skipRealTmux && !args.skipSlowTier) {
        const planned = planRealTmuxSelection(process.cwd(), serialFiles, args.allRealTmux)
        serialFiles = planned.run
        selection = planned.record
      }
      mainLabel = 'main batch'
    }
    // The run-shape decisions (review B1): the batch options below are passed
    // to planBatches verbatim. The timings record rides full runs only (D4):
    // planRun seeds the snapshot through this callback — a records directory
    // that cannot be resolved only costs the scheduling order, never the run.
    // A full check exports KAWAI_TEST_JUNIT_DIR (independent-verification
    // D7). The runner owns the manifest for that invocation.
    const junitReportDir = process.env.KAWAI_TEST_JUNIT_DIR || undefined
    // Consumed here, never inherited (D7): the batches get their report paths
    // as explicit --reporter-outfile arguments, so a runner spawned by a test
    // (runnerRoots' probes, a hook a suite test commits with) that inherits
    // this environment must plan no reports of its own into the check's
    // directory — its failure-path probes would poison the check's merge.
    delete env.KAWAI_TEST_JUNIT_DIR
    const plan = planRun({
      args,
      workers,
      collected,
      serialFiles,
      mainLabel,
      seedText: readTimingsSeed(recordsDir(process.cwd())),
      junitReportDir,
      seedTimings: (seed) => {
        try {
          return seedTimingsSnapshot(runRoot, seed)
        } catch (error) {
          console.error(`[test-runner] timings record unavailable: ${String(error)}`)
          return null
        }
      },
    })
    // The batches run and the record is published through runBatchesAndPublish
    // (review B3): the throw-before-publish ordering lives there, tested with
    // injected effects. Here the effects are the real ones. planRun's seeded
    // path is the only publish gate (F5) — null for a filtered run or a
    // failed seed — so the closure runs only with a snapshot to publish and
    // has no gate of its own.
    const privateReportDir = path.join(runRoot, 'reports')
    fs.mkdirSync(privateReportDir, { recursive: true })
    const batches = planBatches({ ...plan.batchOptions, privateReportDir })
    // Write the planned set before the first batch so the check can compare
    // it with the reports on disk. A caller's reporter plans an empty set.
    const planned = plannedReportNames(batches)
    if (junitReportDir !== undefined) {
      writePlannedReports(junitReportDir, planned)
      // The check copies the selection into its record (skipped files and
      // the merge-base); the merge reads only *.junit.xml, never this file.
      if (selection !== null && planned.length > 0) writeSelectionRecord(junitReportDir, selection)
    }
    const outcome = await runBatchesAndPublish({
      batches,
      env,
      publishTimingsPath: plan.batchOptions.timingsPath ?? null,
      publish: (timingsPath) => {
        // The main batch wrote the fresh snapshot (--update-timings). Publish
        // it — a later serial batch failing must not lose it — and report
        // files whose shortest kept duration sits over 5 s outside the slow
        // tier (D7).
        try {
          const record = publishTimingsSnapshot(recordsDir(process.cwd()), timingsPath)
          if (record !== null) {
            const misplaced = misplacedFromRecords(recordsDir(process.cwd()), isSlowTierFile)
            if (misplaced !== null) {
              for (const line of formatMisplacedReport(misplaced)) console.log(line)
            }
          }
        } catch (error) {
          console.error(`[test-runner] timings record not published: ${String(error)}`)
        }
      },
      runCommand,
      // --no-retry and KAWAI_TEST_NO_RETRY=1 turn off both tiers (D9); a
      // caller's reporter too (D5). The check derives the retries from the
      // manifest, so the outcome needs no file of its own.
      retry: retryWiring({
        enabled: !args.noRetry && process.env.KAWAI_TEST_NO_RETRY !== '1',
        ownsReports: !hasCallerReporter(args.passthrough),
        junitReportDir,
        privateReportDir,
        firstIndex: batches.length,
        cwd: process.cwd(),
        ci: process.env.CI === 'true',
        fullRun: plan.fullRun,
      }),
      timings: plan.batchOptions.timingsPath === undefined ? undefined : snapshotFreshness(plan.batchOptions.timingsPath),
    })
    // Until the check derives retries from the manifest (task 3.1), the
    // check still reads the runner's retries file.
    if (junitReportDir !== undefined && planned.length > 0 && outcome.retries.length > 0) writeRetriesRecord(junitReportDir, outcome.retries)
  } finally {
    fs.rmSync(runRoot, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  main().catch((error) => {
    // A handled signal already removed the run root and owns the exit code;
    // the child's non-zero exit from that kill must not win the race.
    if (!signalHandled) console.error(error)
    process.exit(signalExitCode)
  })
}
