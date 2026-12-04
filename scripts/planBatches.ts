// The batch plan for the unit-suite runner (design D1–D3), as a pure
// function: one `bun test --parallel=N` over the main batch, then the
// real-tmux files one process at a time. test-runner.ts owns the processes,
// the run root, and the signals; this module only decides what runs and in
// which order.

import path from 'node:path'
import { junitReporterArgs, junitReportPath } from './lib/junitReports'

// These spawn real servers, PTYs, and tmux clients, so they run one process
// at a time after the main batch. They still need process isolation from
// global Bun.* mocks, but running them under coverage on Linux CI can stall
// PTY attach readiness — hence no --coverage* on their batches.
export const REAL_TMUX_FILES = [
  'copy-mode-async.integration.test.ts',
  'output-coalescing.integration.test.ts',
  'double-attach.integration.test.ts',
  'hibernation.integration.test.ts',
  'integration.test.ts',
  'throttled-reconnect.integration.test.ts',
  'chatRename.integration.test.ts',
  'credentialBootstrap.integration.test.ts',
]

// Paths whose change runs every real-tmux file (check-time-optimization D6):
// the Bun pin, the manifest and lockfile, the TypeScript configs, the runner
// and its selection, the preload, the server entry points every real-tmux
// file starts, and the helper they all import. Selection by each file's own
// `@exercises` globs lives in lib/realTmuxSelection.ts.
export const REAL_TMUX_SHARED_TRIGGERS = [
  '.bun-version',
  'package.json',
  'bun.lock',
  'tsconfig*.json',
  'scripts/test-runner.ts',
  'scripts/planBatches.ts',
  'scripts/runPlan.ts',
  'scripts/test-preload.ts',
  'scripts/lib/realTmuxSelection.ts',
  'src/server/index.ts',
  'src/server/bootstrap.ts',
  'src/server/__tests__/testEnvironment.ts',
]

// An explicit `.test.ts` argument naming one of these files goes to the
// serial step, whatever path it was spelled with.
export function isRealTmuxFile(file: string): boolean {
  return REAL_TMUX_FILES.includes(path.basename(file))
}

// The slow tier (design D7): every `*.integration.test.ts` file plus the
// real-tmux set. Both tiers run by default; `--skip-slow` excludes the tier.
export function isIntegrationFile(file: string): boolean {
  return path.basename(file).endsWith('.integration.test.ts')
}

export function isSlowTierFile(file: string): boolean {
  return isRealTmuxFile(file) || isIntegrationFile(file)
}

export function excludeSlowTier(files: string[]): string[] {
  return files.filter((file) => !isSlowTierFile(file))
}

export const PRELOAD_ARG = 'scripts/test-preload.ts'

// The unit-test corpus, in collectFiles' order: the one list the runner's
// file collection and the @reads guard's scan both use, so the guard always
// scans exactly what the suite runs (per-result-suite D3/B4). The last entry
// is every workspace package's own tests (extract-agent-runtime 6.4), so a
// package test runs, is recorded, and is judged exactly like a root one.
export const UNIT_TEST_GLOBS = [
  'src/server/__tests__/*.test.ts',
  'src/shared/__tests__/*.test.{ts,tsx}',
  'src/client/__tests__/*.test.{ts,tsx}',
  'scripts/__tests__/*.test.{ts,tsx}',
  'packages/*/__tests__/*.test.ts',
] as const

// Per-file isolation pays cold module compilation and per-test database
// backups inside hook/test time; the shared-process runner amortized those,
// so tests that fit 5 s there need a larger default here (design D1).
// Tests keep any explicit per-test timeout.
export const DEFAULT_TEST_TIMEOUT_MS = 20_000

export interface PlannedBatch {
  kind: 'parallel' | 'real-tmux'
  label: string
  cmd: string[]
  /** The basename of the JUnit report this batch writes into
   * `junitReportDir` (K3) — recorded exactly when the runner's own reporter
   * was appended, so the planned-report manifest names what will land in
   * the directory, never a caller's own report. */
  report?: string
  /** The absolute path of the JUnit report this batch writes, whichever
   * directory holds it: the check's (`report` is then its basename) or the
   * runner's private one (check-time-optimization D2), which only names
   * a real-tmux file's failing tests and is planned nowhere. */
  reportPath?: string
  /** The one test file of a real-tmux batch or a main-batch rerun, as
   * planned. */
  file?: string
  /** The main batch's scheduled files and its passthrough, which a main
   * rerun (test-runner-main-batch-retry D4) reuses. */
  files?: string[]
  passthrough?: string[]
}

// Bun treats a relative path outside the bunfig test root as a filter unless
// it is './'-prefixed; absolute and dot-prefixed forms always read as paths.
export function toTestFilePath(file: string): string {
  if (file.startsWith('/') || file.startsWith('./') || file.startsWith('../')) return file
  return `./${file}`
}

export function buildBunTestArgs(options: {
  workers: number
  files: string[]
  passthrough: string[]
  timingsPath?: string
  updateTimings?: boolean
}): string[] {
  // --parallel is passed even for 1: it implies --isolate, the per-file
  // isolation the suite now relies on (decision D-c). Leaving it out would
  // restore the shared-global batch.
  const args = [
    `--parallel=${options.workers}`,
    `--timeout=${DEFAULT_TEST_TIMEOUT_MS}`,
    '--preload',
    PRELOAD_ARG,
  ]
  // The timings record (D4): read the previous run's durations and, on a
  // full run, rewrite the snapshot with the measured ones.
  if (options.timingsPath !== undefined) {
    args.push(`--timings=${options.timingsPath}`)
    if (options.updateTimings) args.push('--update-timings')
  }
  args.push(...options.passthrough, ...options.files.map(toTestFilePath))
  return args
}

export function stripCoverageArgs(args: string[]) {
  const stripped: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--coverage') continue
    if (arg.startsWith('--coverage=')) continue
    if (arg.startsWith('--coverage-reporter=')) continue
    if (arg === '--coverage-reporter') {
      index += 1
      continue
    }
    stripped.push(arg)
  }
  return stripped
}

/** A caller's JUnit reporter owns its output even with space-separated flags. */
export function hasCallerReporter(passthrough: readonly string[]): boolean {
  return passthrough.some(
    (arg, index) =>
      arg === '--reporter-outfile' ||
      arg.startsWith('--reporter-outfile=') ||
      arg === '--reporter=junit' ||
      (arg === '--reporter' && passthrough[index + 1] === 'junit')
  )
}

// The main batch first (with --parallel, skipped when it has no files), then
// each real-tmux file as its own later batch: serial, without --parallel, and
// without any --coverage* argument — coverage on Linux CI can stall PTY
// attach readiness. `--skip-real-tmux` yields no tmux batch. `--skip-slow`
// excludes the slow tier (D7): no `*.integration.test.ts` file in the main
// batch and no tmux batch. The timings flags ride the main batch only: the
// serial files are one-file processes whose scheduling never reorders.
// `junitReportDir` (independent-verification D7, set only by a full check)
// gives every `bun test` invocation — the parallel batch included — its own
// unique JUnit report path (K3). When unset, a full main batch and the
// real-tmux batches get private reports for judging retries. A caller's
// JUnit reporter wins in either case and turns off retries (D5).
export function planBatches(options: {
  workers: number
  fullRun?: boolean
  mainFiles: string[]
  serialFiles: string[]
  passthrough: string[]
  skipRealTmux: boolean
  skipSlowTier?: boolean
  mainLabel?: string
  timingsPath?: string
  updateTimings?: boolean
  junitReportDir?: string
  /** Where the batches write their reports when `junitReportDir` is unset
   * (check-time-optimization D2, test-runner-main-batch-retry D3): the
   * runner reads a failed file's failing tests, and the main batch's
   * outcome, from them. A caller's own reporter still wins. */
  privateReportDir?: string
}): PlannedBatch[] {
  const batches: PlannedBatch[] = []
  const callerReports = hasCallerReporter(options.passthrough)
  const reports = options.junitReportDir !== undefined && !callerReports ? options.junitReportDir : undefined
  let reportIndex = 0
  const reporter = (kind: string): { args: string[]; report?: string; reportPath?: string } => {
    if (reports === undefined) return { args: [] }
    const reportPath = junitReportPath(reports, reportIndex++, kind)
    return { args: junitReporterArgs(reportPath), report: path.basename(reportPath), reportPath }
  }
  const privateReports = options.junitReportDir === undefined && !callerReports ? options.privateReportDir : undefined
  const anyReporter = (kind: string): { args: string[]; report?: string; reportPath?: string } => {
    if (reports !== undefined || privateReports === undefined) return reporter(kind)
    const reportPath = junitReportPath(privateReports, reportIndex++, kind)
    return { args: junitReporterArgs(reportPath), reportPath }
  }
  const mainFiles = options.skipSlowTier ? excludeSlowTier(options.mainFiles) : options.mainFiles
  if (mainFiles.length > 0) {
    const main = options.fullRun === false ? reporter('parallel') : anyReporter('parallel')
    batches.push({
      kind: 'parallel',
      label: options.mainLabel ?? 'main batch',
      cmd: [
        'bun',
        'test',
        ...buildBunTestArgs({
          workers: options.workers,
          files: mainFiles,
          passthrough: options.passthrough,
          timingsPath: options.timingsPath,
          updateTimings: options.updateTimings,
        }),
        ...main.args,
      ],
      report: main.report,
      reportPath: main.reportPath,
      files: mainFiles,
      passthrough: options.passthrough,
    })
  }
  if (!options.skipRealTmux && !options.skipSlowTier) {
    const passthrough = stripCoverageArgs(options.passthrough)
    for (const file of options.serialFiles) {
      batches.push(realTmuxBatch(file, passthrough, anyReporter('real-tmux')))
    }
  }
  return batches
}

// One real-tmux file's batch: serial, no --coverage* (the caller strips it),
// and the given reporter arguments. Its rerun (check-time-optimization D2) is
// the same batch with a reporter of its own.
function realTmuxBatch(
  file: string,
  passthrough: string[],
  reporter: { args: string[]; report?: string; reportPath?: string }
): PlannedBatch {
  return {
    kind: 'real-tmux',
    label: `real-tmux: ${file}`,
    cmd: [
      'bun',
      'test',
      '--preload',
      PRELOAD_ARG,
      `--timeout=${DEFAULT_TEST_TIMEOUT_MS}`,
      ...passthrough,
      toTestFilePath(file),
      ...reporter.args,
    ],
    report: reporter.report,
    reportPath: reporter.reportPath,
    file,
  }
}

/** The rerun of a failed real-tmux batch (check-time-optimization D2): the
 * same command, labeled as the rerun, with its own report at `reportPath`
 * (undefined: none) in place of the first attempt's. `inManifest` says
 * whether the report belongs to the check's planned set. */
export function rerunBatch(batch: PlannedBatch, reportPath: string | undefined, inManifest: boolean): PlannedBatch {
  const cmd: string[] = []
  for (const arg of batch.cmd) {
    if (arg === '--reporter=junit' || arg.startsWith('--reporter-outfile=')) {
      // The first attempt's own reporter only; a caller's reporter rides
      // the passthrough and planned no report of ours.
      if (batch.reportPath !== undefined) continue
    }
    cmd.push(arg)
  }
  if (reportPath !== undefined) cmd.push(...junitReporterArgs(reportPath))
  return {
    kind: 'real-tmux',
    label: `real-tmux rerun: ${batch.file ?? batch.label}`,
    cmd,
    report: reportPath !== undefined && inManifest ? path.basename(reportPath) : undefined,
    reportPath,
    file: batch.file,
  }
}

function mainRerunPassthrough(args: readonly string[]): string[] {
  const passthrough: string[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '--timings') {
      index++
      continue
    }
    if (arg === '--parallel') {
      if (/^\d+$/.test(args[index + 1] ?? '')) index++
      continue
    }
    if (arg === '--update-timings' || /^(--timings|--update-timings|--parallel)=/.test(arg)) continue
    passthrough.push(arg)
  }
  return passthrough
}

/** The rerun of one failed main-batch file (test-runner-main-batch-retry
 * D4): `--parallel=1` over that file alone, with the run's timeout, preload
 * and passthrough, no timings flags, and its own report at `reportPath`
 * (`inManifest`: the report belongs to the check's planned set). */
export function mainRerunBatch(
  main: PlannedBatch,
  file: string,
  reportPath: string | undefined,
  inManifest: boolean
): PlannedBatch {
  const args = buildBunTestArgs({ workers: 1, files: [file], passthrough: mainRerunPassthrough(main.passthrough ?? []) })
  return {
    kind: 'parallel',
    label: `main rerun: ${file}`,
    cmd: ['bun', 'test', ...args, ...(reportPath === undefined ? [] : junitReporterArgs(reportPath))],
    report: reportPath !== undefined && inManifest ? path.basename(reportPath) : undefined,
    reportPath,
    file,
    files: [file],
    passthrough: main.passthrough,
  }
}
