// mainRetryHarness.ts - One scenario of the two retry tiers driven through
// runBatchesAndPublish with injected effects (test-runner-main-batch-retry
// Tables MB, CT and TM, property P1). A scenario states the main tier's
// first attempt and each rerun's outcome, the eligibility facts, and the
// real-tmux tier; the harness records every command issued, every rerun
// planned, and whether the timings record was published. The doubles check
// the arguments they receive: the outcome function is asked about the batch
// it judges, and a rerun is planned only for a file the first attempt
// failed.
import { expect } from 'bun:test'
import type { AttemptOutcome, Condition } from '../../lib/attemptOutcome'
import type { ReportCase } from '../../lib/junitReports'
import type { PlannedBatch } from '../../planBatches'
import {
  BatchFailedError,
  BatchRefusedError,
  runBatchesAndPublish,
  type BatchRetry,
  type BatchRunInput,
  type BatchRunOutcome,
} from '../../runPlan'

export const MAIN_FILES = ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts', 'src/d.test.ts', 'src/e.test.ts']
export const TMUX_FILES = ['src/server/__tests__/t1.integration.test.ts', 'src/server/__tests__/t2.integration.test.ts',
  'src/server/__tests__/t3.integration.test.ts', 'src/server/__tests__/t4.integration.test.ts']

export interface Scenario {
  /** null: no main batch scheduled. */
  main: null | {
    /** 'pass', or the failed files in report order (complete unless
     * `incomplete` names a condition). */
    first: 'pass' | string[]
    /** Failed tests per failed file (default 1). */
    failures?: Record<string, number>
    incomplete?: Condition
    /** Files whose rerun fails; 'signal' refuses that rerun (a handled
     * signal). */
    rerunFailures?: Record<string, Condition>
    rerunSignal?: string
  }
  off?: boolean
  ci?: boolean
  full?: boolean
  own?: boolean
  mergeBase?: boolean
  changed?: string[]
  /** null: no real-tmux file scheduled. */
  tmux: null | { failing: string[]; rerunFails?: string[]; rerunSignal?: string }
  /** The snapshot's freshness after a retried main batch. */
  fresh?: boolean
  publishPath?: string | null
  timingEffects?: {
    snapshot: NonNullable<BatchRunInput['timings']>
    duringMain: () => void
    publish: BatchRunInput['publish']
  }
}

export interface ScenarioRun {
  ran: string[]
  mainReruns: string[]
  tmuxReruns: string[]
  published: string[]
  judged: string[]
  outcome?: BatchRunOutcome
  thrown?: Error
}

const failureOf = (file: string, index = 0) => (index === 0 ? `${file} › first` : `${file} › first ${index}`)

function mainBatch(): PlannedBatch {
  return { kind: 'parallel', label: 'main batch', cmd: ['bun', 'test', 'main'], files: MAIN_FILES, report: '0-parallel.junit.xml' }
}

function tmuxBatch(file: string): PlannedBatch {
  return { kind: 'real-tmux', label: `real-tmux: ${file}`, cmd: ['bun', 'test', file], file }
}

const caseOf = (file: string, status: ReportCase['status'], index = 0): ReportCase => ({ file, describe: [], name: failureOf(file, index), status })
const failedCases = (file: string, count: number) => Array.from({ length: count }, (_, index) => caseOf(file, 'failed', index))

export async function runScenario(scenario: Scenario): Promise<ScenarioRun> {
  const run: ScenarioRun = { ran: [], mainReruns: [], tmuxReruns: [], published: [], judged: [] }
  const main = scenario.main
  const mainFailed = main !== null && main.first !== 'pass' ? main.first : []
  const tmuxFailing = new Set(scenario.tmux?.failing ?? [])
  const batches = [
    ...(main === null ? [] : [mainBatch()]),
    ...(scenario.tmux === null ? [] : TMUX_FILES.map(tmuxBatch)),
  ]
  const env = { KAWAI_TEST_RUN_ROOT: '/run-root' }
  const publishPath = scenario.publishPath === undefined ? '/snapshot.json' : scenario.publishPath
  try {
    run.outcome = await runBatchesAndPublish({
      batches,
      env,
      publishTimingsPath: publishPath,
      publish: (timingsPath) => {
        expect(timingsPath).toBe(publishPath)
        scenario.timingEffects?.publish(timingsPath)
        run.published.push(timingsPath)
      },
      timings: scenario.timingEffects?.snapshot ?? { capture: () => {}, fresh: () => scenario.fresh ?? true },
      runCommand: async (cmd, receivedEnv, label) => {
        expect(receivedEnv).toBe(env)
        run.ran.push(label)
        if (label === 'main batch') {
          expect(cmd).toEqual(['bun', 'test', 'main'])
          scenario.timingEffects?.duringMain()
          if (mainFailed.length > 0) throw new BatchFailedError('Command failed (1): main', { exitCode: 1, output: 'first' })
          return { exitCode: 0, output: '' }
        }
        if (label.startsWith('main rerun: ')) {
          const file = label.slice('main rerun: '.length)
          expect(cmd).toEqual(['bun', 'test', file])
          run.mainReruns.push(file)
          if (main?.rerunSignal === file) throw new BatchRefusedError(`Signal handled; not starting batch: ${label}`)
          if (main?.rerunFailures?.[file] === 'C-a') {
            throw new BatchFailedError(`Command failed (1): ${file}`, { exitCode: 1, output: 'rerun' })
          }
          return { exitCode: 0, output: 'rerun' }
        }
        if (label.startsWith('real-tmux rerun: ')) {
          const file = label.slice('real-tmux rerun: '.length)
          expect(cmd).toEqual(['bun', 'test', file])
          run.tmuxReruns.push(file)
          if (scenario.tmux?.rerunSignal === file) throw new BatchRefusedError(`Signal handled; not starting batch: ${label}`)
          if (scenario.tmux?.rerunFails?.includes(file)) throw new Error(`Command failed (1): ${file}`)
          return
        }
        const file = label.slice('real-tmux: '.length)
        expect(cmd).toEqual(['bun', 'test', file])
        if (tmuxFailing.has(file)) throw new Error(`Command failed (1): ${file}`)
      },
      retry: {
        enabled: !(scenario.off ?? false),
        ownsReports: scenario.own ?? true,
        planRerun: (batch) => {
          expect(tmuxFailing.has(batch.file!)).toBe(true)
          return { ...batch, label: `real-tmux rerun: ${batch.file}`, report: 'rerun' }
        },
        failingTests: (batch) => [`${batch.file} › ${batch.report === 'rerun' ? 'rerun' : 'first'}`],
        main: {
          ci: scenario.ci ?? false,
          fullRun: scenario.full ?? true,
          judge: (role, batch, result, first): AttemptOutcome => {
            run.judged.push(`${role}:${batch.label}`)
            if (role === 'first') {
              expect(batch.label).toBe('main batch')
              expect(result.exitCode).toBe(1)
              if (main?.incomplete !== undefined) return { ok: false, condition: main.incomplete, detail: 'double' }
              const count = (file: string) => main?.failures?.[file] ?? 1
              const cases = MAIN_FILES.flatMap((file) => (mainFailed.includes(file) ? failedCases(file, count(file)) : [caseOf(file, 'passed')]))
              const failing = new Map(mainFailed.map((file) => [file, failedCases(file, count(file))]))
              return { ok: true, cases, failing }
            }
            const file = batch.file!
            expect(first).toEqual(failedCases(file, main?.failures?.[file] ?? 1))
            const condition = main?.rerunFailures?.[file]
            expect(result.exitCode).toBe(condition === 'C-a' ? 1 : 0)
            return condition !== undefined
              ? { ok: false, condition, detail: 'double' }
              : { ok: true, cases: [caseOf(file, 'passed')], failing: new Map() }
          },
          mergeBase: () => (scenario.mergeBase ?? true ? 'base' : null),
          changed: (mergeBase, files) => {
            expect(mergeBase).toBe('base')
            return files.filter((file) => (scenario.changed ?? []).includes(file))
          },
          planRerun: (batch, file) => {
            expect(batch.label).toBe('main batch')
            expect(mainFailed).toContain(file)
            return { kind: 'parallel', label: `main rerun: ${file}`, cmd: ['bun', 'test', file], file, files: [file], report: 'rerun' }
          },
        },
      },
    })
  } catch (error) {
    run.thrown = error as Error
  }
  return run
}

/** The retries a passing scenario records: the main tier's in report
 * order, then the real-tmux tier's. */
export function expectedRetries(mainFiles: string[], tmuxFiles: string[], failures: Record<string, number> = {}): BatchRetry[] {
  return [
    ...mainFiles.map((file) => ({
      tier: 'main' as const,
      file,
      failures: Array.from({ length: failures[file] ?? 1 }, (_, index) => failureOf(file, index)),
    })),
    ...tmuxFiles.map((file) => ({ tier: 'real-tmux' as const, file, failures: [`${file} › first`] })),
  ]
}
