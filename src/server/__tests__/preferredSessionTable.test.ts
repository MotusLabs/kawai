// Table N of fix-round-session-affinity (task 3.1, D2), committed verbatim:
// one case per row over the pure decision (preferredSession.ts), first
// matching row wins. The rows' histories are built through the real entry
// points in the 3.2 tests; here each row's distinguishing rows are stated
// directly. A source scan pins what the decision never reads.
// @reads: src/server/plans/execution/preferredSession.ts, src/server/plans/execution/preferredSessionRead.ts
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fixPreferredSession, reviewPreferredSession, type FixNInput, type NAttempt } from '../plans/execution/preferredSession'

const E = 'exec-1'
const C = 'ui'
const key = (number: number, generation = 0) => `exec:${E}:${C}:attempt:${number}:${generation}`
const attempt = (number: number, status: NAttempt['status'], over: Partial<NAttempt> = {}): NAttempt => ({
  id: `a${number}`, number, status, planRevision: 1, taskRevision: 1, requestKey: status === 'owed' ? null : key(number), ...over,
})

/** D (a1) answered by W's result; the fix a2 owed. */
const base = (over: Partial<FixNInput> = {}): FixNInput => ({
  kind: 'fix', reassigned: false, attempts: [attempt(1, 'answered'), attempt(2, 'owed')], attemptId: 'a2',
  answeredBy: new Map([['a1', 'W']]), applyChoice: () => null, applyChoiceByCommand: () => null, pauseTargets: [],
  taskRevisionKey: () => null, change: C, assignments: [], ...over,
})

/** D (a1) out, claimed by H; an Adapt's a2 on task revision 2 superseded a1's assignment. */
const adapted = (over: Partial<FixNInput> = {}): FixNInput => base({
  attempts: [attempt(1, 'out'), attempt(2, 'owed', { taskRevision: 2 })], answeredBy: new Map(),
  taskRevisionKey: revision => (revision === 2 ? `apply:cmd-1:${C}` : null), applyChoiceByCommand: command => (command === 'cmd-1' ? 'adapt' : null),
  assignments: [{ id: 'as-1', requestKey: key(1), supersededBy: 'apply:cmd-1', holder: 'H' }], ...over,
})

test('N1: an implement dispatch names none', () => {
  // Implement sends never reach the decision: the send path passes no preference (see the 3.2 tests); the reader returns null for them.
  expect(fixPreferredSession(base({ attempts: [attempt(1, 'owed')], attemptId: 'a1', answeredBy: new Map() }))).toBeNull()
})

test('N2: a Reassign decided or a group override set names none', () => {
  expect(fixPreferredSession(base({ reassigned: true }))).toBeNull()
  expect(fixPreferredSession(base())).toBe('W')
})

test('N3: no D names none', () => {
  expect(fixPreferredSession(base({ attempts: [attempt(1, 'owed'), attempt(2, 'owed')], answeredBy: new Map([['a1', 'W']]) }))).toBeNull()
})

test('N4: a pause target of stage attempt decided restart recording D or an attempt of the run names none', () => {
  for (const attemptId of ['a1', 'a2']) {
    expect(fixPreferredSession(base({ pauseTargets: [{ pauseId: 'p1', stage: 'attempt', attemptId, assignmentId: 'as-1', decision: 'restart', commandId: 'pc' }] }))).toBeNull()
  }
  // A review-stage restart target is not N4: the revision fix names the author.
  expect(fixPreferredSession(base({ pauseTargets: [{ pauseId: 'p1', stage: 'review', attemptId: 'a1', assignmentId: 'as-1', decision: 'restart', commandId: 'pc' }] }))).toBe('W')
  // A target recording an attempt before D is not in the run.
  expect(fixPreferredSession(base({
    attempts: [attempt(1, 'answered'), attempt(2, 'answered'), attempt(3, 'owed')], attemptId: 'a3', answeredBy: new Map([['a1', 'V'], ['a2', 'W']]),
    pauseTargets: [{ pauseId: 'p1', stage: 'attempt', attemptId: 'a1', assignmentId: 'as-1', decision: 'restart', commandId: 'pc' }],
  }))).toBe('W')
})

test("N5: an attempt of the run first of its plan revision with Apply's choice restart names none", () => {
  const input = base({ attempts: [attempt(1, 'answered'), attempt(2, 'owed', { planRevision: 2 })], applyChoice: revision => (revision === 2 ? 'restart' : null) })
  expect(fixPreferredSession(input)).toBeNull()
  // A re-pin (choice continue) is no Restart.
  expect(fixPreferredSession({ ...input, applyChoice: revision => (revision === 2 ? 'continue' : null) })).toBe('W')
  // Restart precedes or follows an unsent Adapt: still none.
  expect(fixPreferredSession(adapted({ attempts: [attempt(1, 'out'), attempt(2, 'owed', { planRevision: 2, taskRevision: 2 })], applyChoice: revision => (revision === 2 ? 'restart' : null) }))).toBeNull()
})

test('N6: D answered by a round whose result a session submitted names that session', () => {
  expect(fixPreferredSession(base())).toBe('W')
  expect(fixPreferredSession(base({ kind: 'update' }))).toBe('W')
  // A delayed Adapt after a result still names the author.
  expect(fixPreferredSession(adapted({ answeredBy: new Map([['a1', 'W']]) }))).toBe('W')
})

test('N7: D answered by a round whose result the human or Kawai submitted names none', () => {
  expect(fixPreferredSession(base({ answeredBy: new Map([['a1', null]]) }))).toBeNull()
})

test("N8: D out, an Adapt in the run, E exists and is claimed names E's claimant through forwards", () => {
  expect(fixPreferredSession(adapted())).toBe('H')
  // A re-sent assignment of D's lineage (:retry:) superseded by the Adapt names its current holder.
  expect(fixPreferredSession(adapted({ assignments: [
    { id: 'as-1', requestKey: key(1), supersededBy: 'stop-1', holder: 'A' },
    { id: 'as-2', requestKey: `${key(1)}:retry:1`, supersededBy: 'apply:cmd-1', holder: 'B' },
  ] }))).toBe('B')
  // An earlier send of the lineage that failed stands unsuperseded: E is still the one the Adapt superseded.
  expect(fixPreferredSession(adapted({ assignments: [
    { id: 'as-1', requestKey: key(1), supersededBy: null, holder: 'A' },
    { id: 'as-2', requestKey: `${key(1)}:retry:1`, supersededBy: 'apply:cmd-1', holder: 'B' },
  ] }))).toBe('B')
  // A pause Adapt: its key is the pause id, and E is the target's recorded assignment.
  expect(fixPreferredSession(adapted({
    taskRevisionKey: revision => (revision === 2 ? 'pause:pc-1' : null), applyChoiceByCommand: () => null,
    pauseTargets: [{ pauseId: 'pause-1', stage: 'attempt', attemptId: 'a1', assignmentId: 'as-1', decision: 'adapt', commandId: 'pc-1' }],
    assignments: [{ id: 'as-1', requestKey: key(1), supersededBy: 'pause-1', holder: 'H' }],
  }))).toBe('H')
})

test('N9: D out, an Adapt in the run, but no lineage assignment carries its key, or E is unclaimed, names none', () => {
  // Another decision superseded the holder first (first-writer-wins).
  expect(fixPreferredSession(adapted({ assignments: [{ id: 'as-1', requestKey: key(1), supersededBy: 'stop-1', holder: 'H' }] }))).toBeNull()
  // The Adapt superseded an assignment outside the lineage (a review handoff).
  expect(fixPreferredSession(adapted({ assignments: [{ id: 'rv-1', requestKey: `exec:${E}:${C}:round:1:review:0`, supersededBy: 'apply:cmd-1', holder: 'R' }] }))).toBeNull()
  // E unclaimed at the end of its forward chain.
  expect(fixPreferredSession(adapted({ assignments: [{ id: 'as-1', requestKey: key(1), supersededBy: 'apply:cmd-1', holder: null }] }))).toBeNull()
  // A pause Adapt whose target recorded another assignment.
  expect(fixPreferredSession(adapted({
    taskRevisionKey: revision => (revision === 2 ? 'pause:pc-1' : null), applyChoiceByCommand: () => null,
    pauseTargets: [{ pauseId: 'pause-1', stage: 'attempt', attemptId: 'a1', assignmentId: 'other', decision: 'adapt', commandId: 'pc-1' }],
    assignments: [{ id: 'as-1', requestKey: key(1), supersededBy: 'pause-1', holder: 'H' }],
  }))).toBeNull()
})

test('N10: otherwise names none (an update with an Adapt and no result)', () => {
  expect(fixPreferredSession(adapted({ kind: 'update' }))).toBeNull()
  expect(fixPreferredSession(base({ attempts: [attempt(1, 'out'), attempt(2, 'owed')], answeredBy: new Map() }))).toBeNull()
})

test('N11: a review restarted by a pause decision names none', () => {
  expect(reviewPreferredSession({ restarted: true, newestCountedReviewer: 'R', authors: new Set() })).toBeNull()
})

test('N12: a review with no counted review in the execution names none', () => {
  expect(reviewPreferredSession({ restarted: false, newestCountedReviewer: undefined, authors: new Set() })).toBeNull()
})

test("N13: the newest counted review's claimant authored a result of the change names none", () => {
  expect(reviewPreferredSession({ restarted: false, newestCountedReviewer: 'R', authors: new Set(['R']) })).toBeNull()
})

test("N14: otherwise a review names the newest counted review's claimant", () => {
  expect(reviewPreferredSession({ restarted: false, newestCountedReviewer: 'R', authors: new Set(['W']) })).toBe('R')
})

test('the decision reads no attempt kind, no timestamp, and no answers field (source scan)', () => {
  for (const file of ['preferredSession.ts', 'preferredSessionRead.ts']) {
    const source = fs.readFileSync(path.join(import.meta.dir, '../plans/execution', file), 'utf8')
    const code = source.split('\n').filter(line => !/^\s*(\/\/|\*|\/\*\*)/.test(line)).join('\n')
    expect(code).not.toMatch(/\b(?:row|attempt|d|other|entry)\.kind\b|createdAt|decidedAt|claimedAt|appliedAt|updatedAt|\banswers\b/)
  }
  const pure = fs.readFileSync(path.join(import.meta.dir, '../plans/execution/preferredSession.ts'), 'utf8')
  const attemptShape = pure.slice(pure.indexOf('export interface NAttempt'), pure.indexOf('}', pure.indexOf('export interface NAttempt')))
  expect(attemptShape).not.toMatch(/\bkind\b/)
})
