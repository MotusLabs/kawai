// The tmp-leak regression fixture (task W4 tmp-leak r1 A2): executed in a
// child `bun test` by tmpLeakCleanup.test.ts with a fresh empty TMPDIR and
// KAWAI_TMP_LEAK_FIXTURE=1. Flagged, it creates roots through both test
// helpers — one fakeClaudeHome, one describe-level codexRoot shared across
// the tests below, and a codexRoot borrowing that shared home — uses them,
// and then fails, so the child exits non-zero the way a genuinely failing
// file does. Unflagged (an accidental run elsewhere) it creates no root and
// passes, so only the regression child can fail.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { codexRoot } from '../helpers/codexDriverHarness.js'
import { fakeClaudeHome } from '../helpers/fakeClaudeHome.js'

const flagged = process.env.KAWAI_TMP_LEAK_FIXTURE === '1'

// Describe level: the shared root must stay usable through every test below.
const shared = flagged ? codexRoot() : null
const claude = flagged ? fakeClaudeHome() : null
const borrowed = flagged && shared !== null ? codexRoot(shared.home) : null

/** Writes into a directory of `root` and reads the file back, the way a driver would. */
function use(dir: string, name: string): string {
  writeFileSync(join(dir, name), name)
  return readFileSync(join(dir, name), 'utf8')
}

describe('tmp leak fixture', () => {
  test('the roots are usable from the first test', () => {
    if (!flagged) return
    expect(use(claude!.root, 'first.txt')).toBe('first.txt')
    expect(use(shared!.root, 'first.txt')).toBe('first.txt')
    expect(use(borrowed!.home, 'first.txt')).toBe('first.txt')
  })

  test('the describe-level root and the borrowed home are still usable from the last test', () => {
    if (!flagged) return
    expect(use(shared!.home, 'last.txt')).toBe('last.txt')
    expect(use(borrowed!.root, 'last.txt')).toBe('last.txt')
  })

  test('deliberate failure: the regression child must exit non-zero', () => {
    expect(flagged).toBe(false)
  })
})
