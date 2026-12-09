// The fix handoff's generated wording (fix-instruction-class-closure D1/D2):
// the closing sentences ask for each listed finding to be closed as a class
// within the listed ids and keep the dispute route, never ask for minimal
// changes, and carry none of that text without a blocking finding. The
// findings block and every other line keep the base rendering, its existing
// truncation included.
import { expect, test } from 'bun:test'
import type { LedgerRow } from '../../shared/findingsLedger'
import { blockingLines } from '../plans/execution/fixFindings'
import { fixInstruction } from '../plans/execution/instructions'

// D1's sentences verbatim; the test pins the builder's output against this text.
const CLASS_SENTENCE = `Fix only the listed ids. For each, name the invariant it violates and commit a reproducer as a test — the finding's reproduction when it carries one, otherwise a reproducer you derive from its evidence — with variants and boundaries of the same class, as one table or property test where that fits. If you can refute one with evidence, dispute it with task_dispute_findings instead of changing code.`
const QUOTED_WORDS = 'The minimal changes in this commit leave the other path broken.'
const TAIL_PAST_600 = 'TAILPAST600'
// 700 characters: the quoted words, filler to exactly 600, then a distinctive tail the base cut must drop.
const EVIDENCE_700 = `${QUOTED_WORDS}${'a'.repeat(600 - QUOTED_WORDS.length)}${TAIL_PAST_600}${'b'.repeat(700 - 600 - TAIL_PAST_600.length)}`
const CLAUSE_A1 = 'r2#9f2c4ab1e07d › A1'
const CLAUSE_I2 = 'r2#9f2c4ab1e07d › I2'

const base = {
  planTitle: 'P', revision: 1, change: 'c', worktree: '/w', branch: 'b', baseline: 'b0', head: 'h0', acceptance: [], extraChecks: [], guidance: '',
  taskId: 't', manifestHash: 'm', integrationBranch: null, failingChecks: [], fixRounds: 0, fixRoundLimit: 5, continueFrom: 'h0',
}

const findingRow = (id: string, clause: string): LedgerRow => ({
  id, level: 'P1', clause, clauseId: null, locus: '', state: 'accepted', regressed: false,
  preDispute: null, disputeEventId: null, disputedThisEntry: false, resolvedSeq: null, transitions: [],
})

type EvidenceFixture = Record<string, { evidence: string | null; reproduction: string | null }>
// A stand-in for evidenceReader that checks every row it is asked about.
const evidenceOf = (fixtures: EvidenceFixture) => (row: LedgerRow) => {
  const hit = fixtures[row.id]
  if (hit === undefined) throw new Error(`no evidence fixture for ${row.id}`)
  return hit
}
const lineOf = (text: string, prefix: string): string => {
  const line = text.split('\n').find(entry => entry.startsWith(prefix))
  if (line === undefined) throw new Error(`no line starting ${prefix} in the instruction`)
  return line
}
const findings = (blocking: LedgerRow[], blockingText: string, others = 0) => ({ blocking, blockingText, others, legacyTexts: [] })

// @covers: plan-execution › A fix handoff asks for each listed finding to be closed as a class › The handoff asks for the class, within the listed ids
// @covers: plan-execution › A fix handoff asks for each listed finding to be closed as a class › The handoff no longer asks for minimal changes
// @covers: plan-execution › A fix handoff asks for each listed finding to be closed as a class › Evidence quoting the dropped words still renders
// @covers: plan-execution › A fix handoff asks for each listed finding to be closed as a class › The dispute route stays
test('a fix round with blocking findings asks for the class and keeps every other line as before', () => {
  const rows = [findingRow('F1', CLAUSE_A1), findingRow('F4', CLAUSE_I2)]
  const blockingText = blockingLines(rows, evidenceOf({
    F1: { evidence: 'src/a.ts:1 off by one at the wrap', reproduction: 'bun test ./src/server/__tests__/offByOne.test.ts shows index 9 wrapping to 0' },
    F4: { evidence: EVIDENCE_700, reproduction: null },
  }))
  const text = fixInstruction({
    ...base, fixRounds: 1,
    failingChecks: [{ name: 'bun run check', conclusion: 'failed', link: 'run/9' }],
    diagnosis: 'Keep the next fix tight; it is likely to converge',
    findings: findings(rows, blockingText, 2), continueFrom: 'abc123',
  })
  expect(EVIDENCE_700.length).toBe(700)
  // A1: the scope limit and the class request, verbatim.
  expect(text).toContain('Fix only the listed ids.')
  expect(lineOf(text, 'Fix only the listed ids')).toBe(CLASS_SENTENCE)
  // The finding carrying a reviewer reproduction keeps its repro suffix.
  expect(text).toContain(`F1 (P1, ${CLAUSE_A1}): src/a.ts:1 off by one at the wrap — repro: bun test ./src/server/__tests__/offByOne.test.ts shows index 9 wrapping to 0`)
  // The dispute route stays.
  expect(text).toContain('If you can refute one with evidence, dispute it with task_dispute_findings instead of changing code.')
  // The generated sentences never ask for minimal changes.
  expect(lineOf(text, 'Fix only the listed ids')).not.toContain('minimal changes')
  // Evidence quoting the dropped words still renders, through the base's 600-character field cut.
  expect(lineOf(text, 'F4 (P1,')).toBe(`F4 (P1, ${CLAUSE_I2}): ${EVIDENCE_700.slice(0, 600)}…`)
  expect(lineOf(text, 'F4 (P1,')).toContain(QUOTED_WORDS)
  expect(text).not.toContain(TAIL_PAST_600)
  expect(lineOf(text, 'F4 (P1,')).not.toContain('— repro:')
  // I1: the other lines render exactly as before.
  expect(text).toContain('This is fix round 2 of 5. Fix the failures below and submit a new result.')
  expect(text).toContain(`The Lead diagnosed this change's review rounds and decided: Keep the next fix tight; it is likely to converge`)
  expect(text).toContain('Failing checks:\n- bun run check: failed (run/9)')
  expect(text).toContain('2 other findings are (advisory, unsupported, out of contract) in task_get; they are not required.')
  expect(text).toContain('Continue from commit abc123.')
})

test('a findings block past 4,000 characters keeps the base cut at the aggregate limit', () => {
  // Eight findings whose evidence is under 600 characters each, so the field
  // cut never fires and the aggregate block limit alone is exercised.
  const cases = Array.from({ length: 8 }, (_, i) => ({
    id: `F${i + 1}`,
    clause: `r2#9f2c4ab1e07d › A${i + 1}`,
    evidence: `evidence ${i + 1} ${'e'.repeat(540)} E${i + 1}END`,
  }))
  const rows = cases.map(fixtureCase => findingRow(fixtureCase.id, fixtureCase.clause))
  const fixtures: EvidenceFixture = Object.fromEntries(cases.map(fixtureCase => [fixtureCase.id, { evidence: fixtureCase.evidence, reproduction: null }]))
  // The expected block derives from the fixture alone, in the renderer's
  // documented line shape — never from the renderer's own output (F1),
  // so a shifted cut cannot pass by echoing what it dropped.
  const expected = cases.map(fixtureCase => `${fixtureCase.id} (P1, ${fixtureCase.clause}): ${fixtureCase.evidence}`).join('\n')
  expect(expected.length).toBeGreaterThan(4_000)
  expect(expected).not.toContain('…')
  for (const fixtureCase of cases) expect(fixtureCase.evidence.length).toBeLessThan(600)
  const marker = '\n…(cut — task_get has the rest)'
  const blockingText = blockingLines(rows, evidenceOf(fixtures))
  expect(blockingText).toBe(`${expected.slice(0, 4_000)}${marker}`)
  expect(blockingText.length).toBe(4_000 + marker.length)
  const text = fixInstruction({ ...base, findings: findings(rows, blockingText) })
  expect(text).toContain(blockingText)
  expect(text).not.toContain('E7END')
  expect(text).not.toContain('E8END')
})

// @covers: plan-execution › A fix handoff asks for each listed finding to be closed as a class › A finding without a reproduction asks for a derived reproducer
test('a finding without a reproduction asks for a derived reproducer and renders without a repro entry', () => {
  const rows = [findingRow('F2', CLAUSE_A1)]
  const blockingText = blockingLines(rows, evidenceOf({ F2: { evidence: 'src/b.ts:7 the retry swallows the abort', reproduction: null } }))
  const text = fixInstruction({ ...base, findings: findings(rows, blockingText, 1) })
  expect(text).toContain('otherwise a reproducer you derive from its evidence')
  expect(lineOf(text, 'F2 (P1,')).toBe(`F2 (P1, ${CLAUSE_A1}): src/b.ts:7 the retry swallows the abort`)
  expect(lineOf(text, 'F2 (P1,')).not.toContain('— repro:')
  expect(text).toContain('1 other finding is (advisory, unsupported, out of contract) in task_get; it is not required.')
})

// @covers: plan-execution › A fix handoff asks for each listed finding to be closed as a class › A CI-only failure carries no findings text
test('a CI-only round names the failing check and carries none of the findings sentences', () => {
  const text = fixInstruction({
    ...base, fixRounds: 2,
    failingChecks: [{ name: 'bun run typecheck', conclusion: 'error TS2345 in src/a.ts', link: null }],
    findings: findings([], ''),
  })
  expect(text).toContain('Failing checks:\n- bun run typecheck: error TS2345 in src/a.ts')
  expect(text).not.toContain('Fix only the listed ids')
  expect(text).not.toContain('name the invariant it violates')
  expect(text).not.toContain('commit a reproducer as a test')
  expect(text).not.toContain('dispute it with task_dispute_findings')
  expect(text).toContain('This is fix round 3 of 5. Fix the failures below and submit a new result.')
  expect(text).toContain('Continue from commit h0.')
})
