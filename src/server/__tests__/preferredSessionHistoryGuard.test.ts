// Table N's r2 missing-history guard (fix-round-session-affinity D2, Lead
// note 9392982c): an Apply Restart the execution recorded after D's plan pin,
// through the sending attempt's, with no attempt pinned to its revision makes
// the run unprovable, so the send names nobody; where that attempt exists the
// approved N5 decides as before. The guard visits only the recorded choices,
// never the revisions between pins, and a pin that is not a positive safe
// integer names nobody before any scan.
import { expect, test } from 'bun:test'
import { fixPreferredSession, type FixNInput, type NAttempt } from '../plans/execution/preferredSession'

const attempt = (number: number, status: NAttempt['status'], planRevision: number): NAttempt => ({
  id: `a${number}`, number, status, planRevision, taskRevision: 1, requestKey: status === 'owed' ? null : `exec:e:ui:attempt:${number}:0`,
})

/** D (a1, plan revision 1) answered by W; the fix a2 owed on `sendingPin`; the plan revisions `applyChoice` was asked for. */
function input(sendingPin: number, over: Partial<FixNInput> = {}, dPin = 1): { input: FixNInput; asked: number[] } {
  const asked: number[] = []
  return {
    asked,
    input: {
      kind: 'fix', reassigned: false, attempts: [attempt(1, 'answered', dPin), attempt(2, 'owed', sendingPin)], attemptId: 'a2',
      answeredBy: new Map([['a1', 'W']]), applyChoice: revision => { asked.push(revision); return null }, applyChoiceByCommand: () => null,
      pauseTargets: [], taskRevisionKey: () => null, change: 'ui', assignments: [], ...over,
    },
  }
}

test('an Apply Restart recorded between D and the sending pin with no attempt pinned to its revision names none', () => {
  expect(fixPreferredSession(input(3, { applyRestarts: [2] }).input)).toBeNull()
  // A Restart recorded at the sending pin has its evidence in the sending attempt: the guard passes it to N5.
  expect(fixPreferredSession(input(3, { applyRestarts: [3] }).input)).toBe('W')
})

test('a Restart recorded at or before D, or after the sending pin, is not in the run: the author is named', () => {
  for (const restart of [1, 4]) expect(fixPreferredSession(input(3, { applyRestarts: [restart] }).input)).toBe('W')
})

test('with the Restart attempt present the approved N5 decides: its first attempt of the revision in the run names none', () => {
  const restarted: FixNInput = {
    ...input(3).input, attempts: [attempt(1, 'answered', 1), attempt(2, 'owed', 2), attempt(3, 'owed', 3)], attemptId: 'a3',
    applyRestarts: [2], applyChoice: revision => (revision === 2 ? 'restart' : null),
  }
  expect(fixPreferredSession(restarted)).toBeNull()
})

test('the guard visits only recorded choices: pins a safe-integer span apart decide at once, asking Apply only for the run\'s first attempt', () => {
  const far = input(Number.MAX_SAFE_INTEGER)
  expect(fixPreferredSession(far.input)).toBe('W')
  expect(far.asked).toEqual([Number.MAX_SAFE_INTEGER])
  const recorded = input(Number.MAX_SAFE_INTEGER, { applyRestarts: [5] })
  expect(fixPreferredSession(recorded.input)).toBeNull()
  expect(recorded.asked).toEqual([])
})

test("a pin that is not a positive safe integer names none before any scan: D's pin -1e18, zero, or an unsafe sending pin", () => {
  for (const [dPin, sendingPin] of [[-1e18, 3], [0, 3], [1, 2 ** 53 + 2]] as const) {
    const bad = input(sendingPin, { applyRestarts: [2] }, dPin)
    expect(fixPreferredSession(bad.input)).toBeNull()
    expect(bad.asked).toEqual([])
  }
})
