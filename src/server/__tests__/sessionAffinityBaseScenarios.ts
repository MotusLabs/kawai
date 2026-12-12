// The real Apply and pause commands whose written rows the base oracle pins
// (fix-round-session-affinity I5, review findings-b9854161 F2). This module
// runs unchanged on the base tree (cd7d5cd2) and on the head: the base run
// produced `fixtures/sessionAffinityBaseRows.json`, and the head test compares
// its own run with it. Each scenario's written rows are normalized here
// without dropping a link: every id keeps one token by its first appearance,
// clocks read `<time>`, the bench's temporary root reads `<root>`, the
// preference column and null cooldown anchors (absent at base) are left out. Each written attempt's
// manifest hash, which covers fixture ids, is checked against the production
// hasher over its own raw manifest before every digest takes a token by its
// first appearance (so an instruction keeps naming its attempt's hash).
import type { Database } from 'bun:sqlite'
import { expect } from 'bun:test'
import type { PlanContent } from '../../shared/plans'
import { hashManifest } from '../plans/execution/manifestHash'
import type { ApplyBench } from './applyBench'
import type { PauseResolveBench } from './pauseResolveBench'

/** Every row of every table projected onto the archived fixture's columns. */
function snapshot(db: Database): Map<string, string[]> {
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map(row => row.name)
  return new Map(tables.map(table => [table, (db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>)
    .map(row => {
      const { preferred_session: _absentAtBase, ...rest } = row
      if (table === 'team_messages' && rest.cooldown_event_id === null) delete rest.cooldown_event_id
      return JSON.stringify(rest)
    })]))
}

/** The rows the command wrote (and the earlier versions of rows it changed, under `<table> (removed)`), normalized. */
function normalizedWrites(before: Map<string, string[]>, after: Map<string, string[]>, root: string): Record<string, unknown[]> {
  const tokens = new Map<string, string>()
  const normalize = (text: string): string => text.split(root).join('<root>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<time>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => {
      if (!tokens.has(id)) tokens.set(id, `<id ${tokens.size}>`)
      return tokens.get(id)!
    })
    .replace(/\b[0-9a-f]{64}\b/g, digest => {
      if (!tokens.has(digest)) tokens.set(digest, `<hash ${tokens.size}>`)
      return tokens.get(digest)!
    })
  const hashed = (table: string, row: Record<string, unknown>): Record<string, unknown> => {
    if (table === 'plan_execution_attempts') expect(row.manifest_hash).toBe(hashManifest(JSON.parse(String(row.manifest_json))))
    return row
  }
  const out: Record<string, unknown[]> = {}
  for (const [table, rows] of after) {
    const old = new Set(before.get(table) ?? [])
    const added = rows.filter(row => !old.has(row)).map(row => hashed(table, JSON.parse(row) as Record<string, unknown>))
    if (added.length > 0) out[table] = added.map(row => JSON.parse(normalize(JSON.stringify(row))))
  }
  for (const [table, rows] of before) {
    const now = new Set(after.get(table) ?? [])
    // An earlier version was written before the command (by the fixture): its hash is not checked.
    const gone = rows.filter(row => !now.has(row))
    if (gone.length > 0) out[`${table} (removed)`] = gone.map(row => JSON.parse(normalize(row)))
  }
  return out
}

/** The bench's temporary root: the team id is `<root>/repo/.git`. */
const rootOf = (teamId: string): string => teamId.replace(/\/repo\/\.git$/, '')

/** The real Apply of `choice` on `ui` implementing, its attempt claimed by dev; the rows its command wrote. */
export async function applyScenario(wired: ApplyBench, choice: 'adapt' | 'restart'): Promise<Record<string, unknown[]>> {
  const { planId, executionId } = await wired.running()
  await wired.inFlightByKawai(executionId, 'ui', 'dev')
  expect(wired.executions.transition(executionId, 'ui', wired.executions.change(executionId, 'ui')!, { state: 'implementing', baselineCommit: 'base-sha' })).not.toBeNull()
  const reword = (content: PlanContent): PlanContent => ({ ...content, changes: content.changes.map(entry => (entry.change === 'ui' ? { ...entry, guidance: `Revise the UI (${choice})` } : entry)) })
  await wired.approveNext(planId, reword)
  const before = snapshot(wired.bench.db.db)
  expect(await wired.applyAs({ executionId, choices: { ui: choice }, commandId: `base-rows-apply-${choice}` })).toMatchObject({ ok: true })
  return normalizedWrites(before, snapshot(wired.bench.db.db), rootOf(wired.world.team.teamId))
}

/** The real pause resolution of `choice` on `api` paused while dev holds its attempt, the gate open; the rows its command wrote. */
export async function pauseScenario(wired: PauseResolveBench, choice: 'adapt' | 'restart'): Promise<Record<string, unknown[]>> {
  const world = await wired.pausedAttempt({ holder: 'dev' })
  expect(wired.executions.transition(world.executionId, 'api', wired.executions.change(world.executionId, 'api')!, { baselineCommit: 'base' })).not.toBeNull()
  const hold = wired.holds.active(wired.teamId, world.planId)[0]!
  expect(wired.holds.release({ teamId: wired.teamId, holdId: hold.id, changes: ['api'], reason: 'the dispatch may go', commandId: `base-rows-release-${choice}` }).written).toBe(true)
  const before = snapshot(wired.bench.db.db)
  const outcome = await wired.resolve({
    planId: world.planId, pauseId: world.pauseId, change: 'api', choice, commandId: `base-rows-resolve-${choice}`,
    ...(choice === 'adapt' ? { adapt: 'Build it wider', rationale: 'scope grew' } : {}),
  })
  expect(outcome).toMatchObject({ ok: true })
  return normalizedWrites(before, snapshot(wired.bench.db.db), rootOf(wired.world.team.teamId))
}
