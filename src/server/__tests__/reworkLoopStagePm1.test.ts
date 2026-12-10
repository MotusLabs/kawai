// @reads: src/server/__tests__/fixtures/reworkLoopPm1Base.json
// PM1 of rework-loop-metrics (task 1.3, I1): the stage metrics are untouched.
// Each seeded case (`helpers/reworkLoopPm1.ts`) is written by the production
// stores and read in live and past windows, the past ones before and after
// later writes; the two stage metrics' values, breakdowns, and drill lists
// equal those the base commit produced for the same case, recorded in the
// goldens (generated from the base's sources, read here without git). B9:
// a task idle and blocked throughout a past window and closed after it is
// idle backlog in the assessment on both reads, while the stage metrics keep
// the base's values each time (the base omits the task after its close).
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, expect, test } from 'bun:test'
import { prepareBottlenecks } from '../metrics/stages/activeView'
import { PM1_CASES, PM1_SEED, pm1B9, pm1Case, type Pm1Read } from './helpers/reworkLoopPm1'
import { propertyCases } from './helpers/propertyCases'
import { DAY, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

const goldens = JSON.parse(fs.readFileSync(path.join(import.meta.dir, 'fixtures', 'reworkLoopPm1Base.json'), 'utf8')) as
  { base: string; seed: number; cases: string[]; b9: Pm1Read[] }
/** Each case is recorded as the SHA-256 of its JSON (the whole reads stay out of the repository); B9 is recorded whole. */
const sha = (value: unknown) => new Bun.CryptoHasher('sha256').update(JSON.stringify(value)).digest('hex')

test('the goldens are the base\'s, for this seed and count', () => {
  expect([goldens.base, goldens.seed, goldens.cases.length]).toEqual(['6f9a7aca4cd7eecdd4f465a511c8e763693f86b9', PM1_SEED, PM1_CASES])
  // One distinct SHA-256 per case: no two cases recorded the same reads.
  expect(goldens.cases.every(h => /^[0-9a-f]{64}$/.test(h))).toBe(true)
  expect(new Set(goldens.cases).size).toBe(PM1_CASES)
  expect(goldens.b9.length).toBe(2)
})

// @covers: process-observations › The stage metrics keep their cohort and values › The stage metric is unchanged
test(`PM1: stage values, breakdowns, and drill lists equal the base's, live and past (seed 0x524c4d31, ${PM1_CASES} cases)`, () => {
  for (let i = 0; i < propertyCases(PM1_CASES); i++) expect(sha(pm1Case(i)), `case ${i}`).toBe(goldens.cases[i]!)
  // A case writes and reads one world in about 3.4 s alone; the declared 200 take about 11 minutes.
}, 1_800_000)

// @covers: process-observations › The stage metrics keep their cohort and values › A task only the assessment counts
test('B9: a task idle and blocked through a past window and closed after it is idle backlog on both reads; the stage metrics are the base\'s', () => {
  const seen: Array<{ phase: string; blocked: { active: boolean } | undefined; idle: number; dependency: number }> = []
  const reads = pm1B9((w, end, phase) => {
    const p = prepareBottlenecks(w.read('1d', end).inputs, end - DAY, end)
    const blocked = p.tasks.find(t => w.tasks.get(t.id)?.title === 'blocked')
    seen.push({ phase, blocked: blocked && { active: blocked.active }, idle: p.idle.count, dependency: p.idle.hours })
  })
  expect(reads).toEqual(goldens.b9)
  expect(seen).toEqual([
    { phase: 'before', blocked: { active: false }, idle: 1, dependency: 24 },
    { phase: 'after', blocked: { active: false }, idle: 1, dependency: 24 },
  ])
  // The base's stage reads differ across the close: the legacy cohort loads the open task, then omits it.
  expect(reads[0]!.metrics).not.toEqual(reads[1]!.metrics)
})
