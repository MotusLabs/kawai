// check.ts - `bun run check` (check-dedup D3): lint, typecheck, and the unit
// suite against the working tree, reusing a recorded pass keyed by content
// (see scripts/lib/checkRun.ts). Failures are never recorded, and a pass
// records only when the tree is unchanged since the run started; --force
// runs every step regardless of records. `bun run test` stays the raw,
// uncached runner. `--no-retry` disables both retry tiers and reuses only
// retry-free passes. `--full-properties` requests the declared case count.

import { runGit } from '../src/server/git/gitCommand'
import type { RecordRetry } from '../src/server/checks/checkRecords'
import { runCheck } from './lib/checkRun'

const argv = process.argv.slice(2)
const force = argv.includes('--force')
const fullProperties = argv.includes('--full-properties')
const noRetry = argv.includes('--no-retry')

function printRetries(retries: RecordRetry[] = []): void {
  for (const { tier, file, failures } of retries) {
    console.log(`check: retried ${tier} ${file} — first attempt: ${failures.length ? failures.join(', ') : 'unknown'}`)
  }
}

// The hook (and any caller) may sit in a subdirectory; every step and every
// git call runs from the repository root.
const root = runGit(['rev-parse', '--show-toplevel'], { cwd: process.cwd() })
if (!root.ok) {
  console.error(`check: not a git repository (${root.stderr.trim()})`)
  process.exit(2)
}
const cwd = root.stdout.trim()

// A pre-commit hook exports GIT_INDEX_FILE for the commit's index; the key's
// temporary-index copy reads it through the explicit option (it seeds the
// stat cache — the key is always the working tree's), while the steps run
// with every GIT_* variable stripped.
const hookIndex = process.env.GIT_INDEX_FILE || undefined
const outcome = await runCheck({ cwd, force, indexFile: hookIndex, fullProperties, noRetry })

if (outcome.kind === 'recorded') {
  console.log(`check: recorded pass ${outcome.record.at} in ${outcome.record.worktree}`)
  for (const step of outcome.record.steps) {
    console.log(`check:   ${step.name} ${step.ms}ms (from record)`)
  }
  printRetries(outcome.record.retries)
  process.exit(0)
}

if (outcome.kind === 'passed') {
  for (const step of outcome.steps) {
    console.log(`check: ${step.name} ok in ${step.ms}ms`)
  }
  if (outcome.recorded) {
    console.log(`check: pass recorded ${outcome.key.slice(0, 12)}…`)
    printRetries(outcome.retries)
  } else {
    console.log(`check: ${outcome.unrecordedBecause}; nothing recorded`)
  }
  process.exit(0)
}

if (outcome.kind === 'failed') {
  if (outcome.detail) console.error(`check: ${outcome.detail}`)
  console.error(`check: ${outcome.step} failed (exit ${outcome.exitCode ?? 'signal'})`)
  process.exit(1)
}

console.error(outcome.message)
process.exit(2)
