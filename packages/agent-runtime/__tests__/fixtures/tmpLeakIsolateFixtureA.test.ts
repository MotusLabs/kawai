// The two-file isolate fixture A (task W4 tmp-leak r4 A2): executed in ONE
// child `bun test --isolate` together with tmpLeakIsolateFixtureB.test.ts
// by tmpLeakCleanup.test.ts, with a fresh empty TMPDIR and
// KAWAI_TMP_LEAK_FIXTURE=1. Flagged, it creates one describe-level
// fakeClaudeHome root used by both tests below — the last one asserts the
// root still exists — and every test passes, so the child exits zero the
// way a passing file does. Unflagged (an accidental run elsewhere) it
// creates no root and passes, so only the regression child can create
// anything.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { fakeClaudeHome } from '../helpers/fakeClaudeHome.js'

const flagged = process.env.KAWAI_TMP_LEAK_FIXTURE === '1'

// Describe level: the root must stay usable through every test below.
const claude = flagged ? fakeClaudeHome() : null

describe('tmp leak isolate fixture A', () => {
  test('the describe-level claude root is usable from the first test', () => {
    if (!claude) return
    writeFileSync(join(claude.root, 'first.txt'), 'first')
    expect(readFileSync(join(claude.root, 'first.txt'), 'utf8')).toBe('first')
  })

  test('the describe-level claude root still exists at the last test', () => {
    if (!claude) return
    writeFileSync(join(claude.root, 'last.txt'), 'last')
    expect(readFileSync(join(claude.root, 'last.txt'), 'utf8')).toBe('last')
    expect(existsSync(claude.root)).toBe(true)
  })
})
