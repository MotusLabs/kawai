// bunSummary.ts - Bun's final `bun test` summary, as the main-batch retry's
// outcome function reads it (test-runner-main-batch-retry D3, C-b). Bun
// 1.4.5 ends a run with one line per non-zero count, then the `Ran` line:
//
//    2 pass
//    1 skip
//    1 todo
//    3 fail
//    1 error
//    1 expect() calls
//   Ran 5 tests across 4 files. [3.63s]
//
// A zero count is omitted, so an absent count line reads 0 once the `Ran`
// line is found; "file" and "test" are singular for one. Without the `Ran`
// line there is no summary (null), and nothing is assumed.

/** The summary's counts: `tests` and `files` from the `Ran` line. */
export interface BunSummary {
  pass: number
  skip: number
  todo: number
  fail: number
  error: number
  tests: number
  files: number
}

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g
const RAN = /^Ran (\d+) tests? across (\d+) files?\.(?: \[[^\]]*\])?$/
const COUNT = /^(\d+) (pass|skip|todo|fail|error|expect\(\) calls|snapshots?\b.*)$/

/** Parse the last summary in `output` (a child's kept stdout and stderr);
 * null when no `Ran` line is found. The count lines are the contiguous
 * block directly above the last `Ran` line. */
export function parseBunSummary(output: string): BunSummary | null {
  const lines = output.replace(ANSI, '').split(/\r?\n/).map((line) => line.trim())
  let ranIndex = -1
  let ran: RegExpExecArray | null = null
  for (let index = lines.length - 1; index >= 0; index--) {
    ran = RAN.exec(lines[index]!)
    if (ran !== null) {
      ranIndex = index
      break
    }
  }
  if (ran === null) return null
  const summary: BunSummary = {
    pass: 0,
    skip: 0,
    todo: 0,
    fail: 0,
    error: 0,
    tests: Number(ran[1]),
    files: Number(ran[2]),
  }
  for (let index = ranIndex - 1; index >= 0; index--) {
    const line = COUNT.exec(lines[index]!)
    if (line === null) break
    const kind = line[2]!
    if (kind === 'pass' || kind === 'skip' || kind === 'todo' || kind === 'fail' || kind === 'error') {
      summary[kind] = Number(line[1])
    }
  }
  return summary
}
