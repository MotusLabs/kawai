// bunSummary.test.ts - Bun 1.4.5's final summary as the main-batch retry
// reads it (test-runner-main-batch-retry task 1.1). The two fixtures are the
// design's probes, pinned verbatim from Bun 1.4.5 output: Probe 1 (four
// files under --parallel=2: a failing test, a late async throw, zero tests,
// and a load error) and Probe 2 (one file with a failure, a skip, a todo and
// duplicate titles; `file` in the singular).
import { describe, expect, test } from 'bun:test'
import { parseBunSummary } from '../lib/bunSummary'

const PROBE_1 = `# Unhandled error between tests
-------------------------------
1 | import { test } from 'bun:test'
2 | throw new Error('load boom')
              ^
error: load boom
      at /tmp/junitprobe/d.test.ts:2:11
-------------------------------


 2 pass
 3 fail
 1 error
 1 expect() calls
Ran 5 tests across 4 files. [3.63s]
`

const PROBE_2 = `
 2 pass
 1 skip
 1 todo
 1 fail
 1 expect() calls
Ran 5 tests across 1 file. [12.00ms]
`

describe('parseBunSummary (Bun 1.4.5)', () => {
  test('Probe 1 parses to 2 pass, 3 fail, 1 error, 5 tests across 4 files', () => {
    expect(parseBunSummary(PROBE_1)).toEqual({ pass: 2, skip: 0, todo: 0, fail: 3, error: 1, tests: 5, files: 4 })
  })

  test('Probe 2 parses to 2 pass, 1 skip, 1 todo, 1 fail, 5 tests across 1 file (singular)', () => {
    expect(parseBunSummary(PROBE_2)).toEqual({ pass: 2, skip: 1, todo: 1, fail: 1, error: 0, tests: 5, files: 1 })
  })

  test('an absent count line reads 0 once the Ran line is found', () => {
    expect(parseBunSummary(' 1 pass\nRan 1 test across 1 file. [5.00ms]\n')).toEqual({
      pass: 1, skip: 0, todo: 0, fail: 0, error: 0, tests: 1, files: 1,
    })
  })

  test('a missing Ran line is no summary', () => {
    expect(parseBunSummary(' 2 pass\n 1 fail\n')).toBeNull()
    expect(parseBunSummary('')).toBeNull()
  })

  test('colour codes are ignored and the last summary wins', () => {
    const coloured = '\x1b[32m 3 pass\x1b[0m\n\x1b[2mRan 3 tests across 2 files.\x1b[0m [1.00s]\n'
    expect(parseBunSummary(coloured)).toMatchObject({ pass: 3, tests: 3, files: 2 })
    expect(parseBunSummary(`${PROBE_2}\nlater output\n${PROBE_1}`)).toMatchObject({ error: 1, files: 4 })
  })

  test('the count block stops at the first line that is not a count', () => {
    expect(parseBunSummary(' 9 fail\nsome test output\n 1 pass\nRan 1 test across 1 file.\n')).toMatchObject({ fail: 0, pass: 1 })
  })
})
