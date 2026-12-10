// fix-round-session-affinity I5 against an independent base (review
// findings-b9854161 F2): the real Apply (Adapt, Restart) and pause
// resolution (Adapt, Restart) commands, run before any owed send, write the
// rows the base tree cd7d5cd2 wrote for the same scenarios. The fixture
// fixtures/sessionAffinityBaseRows.json is that base run's output: the
// scenarios in sessionAffinityBaseScenarios.ts, copied unchanged into a
// `git archive cd7d5cd2` tree (whose applyBench and pauseResolveBench are
// identical to these) and run by a writer test there. Ids keep their links
// as tokens, clocks and the temporary root are normalized, the base-absent
// preference column is left out, and every written manifest hash is checked
// against its own raw manifest. The preference itself is checked on the raw
// column: the pause Adapt's instruction names dev, the others name nobody.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { applyBench, type ApplyBench } from './applyBench'
import baseRows from './fixtures/sessionAffinityBaseRows.json'
import { pauseResolveBench, type PauseResolveBench } from './pauseResolveBench'
import { applyScenario, pauseScenario } from './sessionAffinityBaseScenarios'

let apply: ApplyBench
let pause: PauseResolveBench
beforeAll(async () => {
  apply = await applyBench('affinity-base-rows', { database: 'template' })
  pause = await pauseResolveBench('affinity-base-rows-pause')
})
afterAll(() => { apply.close(); pause.close() })

/** The mail rows naming each preferred session, by session. */
const named = (wired: ApplyBench | PauseResolveBench): Record<string, number> => Object.fromEntries(
  (wired.bench.db.db.prepare('SELECT preferred_session AS session, COUNT(*) AS count FROM team_messages WHERE preferred_session IS NOT NULL GROUP BY preferred_session').all() as Array<{ session: string; count: number }>)
    .map(row => [row.session, row.count]))

/** The superseded implementer assignment's earlier version: still claimed by dev when the command replaced it. */
function supersededClaim(rows: Record<string, unknown[]>): unknown {
  const earlier = rows['team_task_assignments (removed)'] as Array<Record<string, unknown>>
  return earlier.map(row => [row.claimed_by, row.superseded_by])
}

// The scenarios run in the base writer's order, each bench's fixture counters advancing alike.
test("I5: Apply's Adapt writes the rows the base wrote, before its owed send, and names nobody yet", async () => {
  const before = named(apply)
  const rows = await applyScenario(apply, 'adapt')
  expect(rows).toEqual(baseRows['apply adapt'])
  expect(supersededClaim(rows)).toEqual([['dev', null]])
  expect(named(apply)).toEqual(before)
})

test("I5: Apply's Restart writes the rows the base wrote, before its owed send, and names nobody", async () => {
  const before = named(apply)
  const rows = await applyScenario(apply, 'restart')
  expect(rows).toEqual(baseRows['apply restart'])
  expect(supersededClaim(rows)).toEqual([['dev', null]])
  expect(named(apply)).toEqual(before)
})

test("I5: a pause resolution's inline Adapt writes the rows the base wrote, its instruction alone naming dev", async () => {
  const before = named(pause)
  const rows = await pauseScenario(pause, 'adapt')
  expect(rows).toEqual(baseRows['pause adapt'])
  expect(supersededClaim(rows)).toEqual([['dev', null]])
  expect(named(pause)).toEqual({ ...before, dev: (before.dev ?? 0) + 1 })
})

test("I5: a pause resolution's inline Restart writes the rows the base wrote, its instruction naming nobody", async () => {
  const before = named(pause)
  const rows = await pauseScenario(pause, 'restart')
  expect(rows).toEqual(baseRows['pause restart'])
  expect(supersededClaim(rows)).toEqual([['dev', null]])
  expect(named(pause)).toEqual(before)
})
