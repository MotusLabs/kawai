// retryWiring.ts - The unit runner's real retry effects for
// runBatchesAndPublish (check-time-optimization D2,
// test-runner-main-batch-retry D2–D5): how a failed batch's rerun is
// planned and reported — a real-tmux file's, and a main-batch file's — how a
// batch's failing tests are read, and the main tier's facts (CI, a full run,
// the merge-base and the changed files) and its outcome function. Kept apart
// from the modules src/ code imports: this module reaches the runner's own.

import fs from 'node:fs'
import path from 'node:path'
import { mainRerunBatch, rerunBatch, type PlannedBatch } from '../planBatches'
import type { RetryWiring } from '../runPlan'
import { judgeAttempt, normalizeFile } from './attemptOutcome'
import { appendPlannedRerun, junitReportPath, readJUnitFailures } from './junitReports'
import { changedTestFiles, findMergeBase } from './realTmuxSelection'

function readReport(batch: PlannedBatch): string | null {
  if (batch.reportPath === undefined) return null
  try {
    return fs.readFileSync(batch.reportPath, 'utf8')
  } catch {
    return null
  }
}

/** The runner's retry effects: a rerun writes its own report beside the
 * first attempt's — into the check's directory, appended to the planned
 * manifest as `{tier, file, report, replaces}` before the rerun starts
 * (an append that fails throws, and the retry is abandoned), or into the
 * run root's private directory. Report indexes continue after the planned
 * batches', so names stay unique. */
export function retryWiring(options: {
  enabled: boolean
  ownsReports: boolean
  junitReportDir: string | undefined
  privateReportDir: string
  firstIndex: number
  cwd: string
  ci: boolean
  fullRun: boolean
}): RetryWiring {
  let index = options.firstIndex
  const reportFor = (batch: PlannedBatch, kind: string, tier: 'main' | 'real-tmux', file: string) => {
    if (batch.report !== undefined && options.junitReportDir !== undefined) {
      const reportPath = junitReportPath(options.junitReportDir, index++, kind)
      appendPlannedRerun(options.junitReportDir, {
        tier,
        file: normalizeFile(file),
        report: path.basename(reportPath),
        replaces: batch.report,
      })
      return { reportPath, inManifest: true }
    }
    if (batch.reportPath !== undefined) {
      return { reportPath: junitReportPath(options.privateReportDir, index++, kind), inManifest: false }
    }
    return { reportPath: undefined, inManifest: false }
  }
  return {
    enabled: options.enabled,
    ownsReports: options.ownsReports,
    planRerun: (batch: PlannedBatch) => {
      const { reportPath, inManifest } = reportFor(batch, 'real-tmux-rerun', 'real-tmux', batch.file ?? batch.label)
      return rerunBatch(batch, reportPath, inManifest)
    },
    failingTests: (batch: PlannedBatch) =>
      batch.reportPath === undefined ? [] : (readJUnitFailures(batch.reportPath) ?? []),
    main: {
      ci: options.ci,
      fullRun: options.fullRun,
      judge: (role, batch, result, first) =>
        judgeAttempt({
          role,
          exitCode: result.exitCode,
          output: result.output,
          reportXml: readReport(batch),
          scheduled: batch.files ?? [],
          first,
        }),
      mergeBase: () => findMergeBase(options.cwd),
      changed: (mergeBase, files) => {
        const changed = new Set(changedTestFiles(options.cwd, mergeBase, files.map(normalizeFile)))
        return files.filter((file) => changed.has(normalizeFile(file)))
      },
      planRerun: (main: PlannedBatch, file: string) => {
        const { reportPath, inManifest } = reportFor(main, 'main-rerun', 'main', file)
        return mainRerunBatch(main, file, reportPath, inManifest)
      },
    },
  }
}
