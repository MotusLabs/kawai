// Property PP3, decisions are idempotent (process-workflow-observability
// D3, Table H): seeded command sequences — decisions and intervention links
// under fresh and reused keys, replays of earlier commands in any order,
// new assessment versions in between, restarts (a new service over the same
// database), and a crash at each transaction boundary: before the record,
// before its command row, and after the commit but before the caller saw
// the answer (it retries the same command). After every step the stored
// decisions and links equal the Table H model.
import { afterEach, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { RecommendationStore } from '../metrics/recommendations/store'
import { AdviceDecisionService } from '../metrics/workflow/decisions'
import { propertyCases } from './helpers/propertyCases'
import { schemaCopy } from './schemaDb'
import { advice, appendAssessment, seedRecommendation } from './helpers/workflowFixtures'

const SEED = 0xDEC1
const CASES = 200
const TEAM = '/team/.git'
const DECISIONS = ['accepted', 'rejected', 'deferred'] as const

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

type Cmd =
  | { kind: 'decide'; key: string; rec: string; version: number; decision: string }
  | { kind: 'link'; key: string; rec: string; target: string }

let db: Database
afterEach(() => db?.close())

test('PP3, decisions are idempotent: stored decisions equal the Table H model (seed 0xDEC1, 200 cases)', () => {
  for (let index = 0; index < propertyCases(CASES); index++) {
    const rng = mulberry32(SEED + index)
    const int = (n: number) => Math.floor(rng() * n)
    db?.close()
    db = schemaCopy()
    let clock = Date.parse('2026-01-02T00:00:00Z')
    const store = new RecommendationStore(db, () => clock)
    let service = new AdviceDecisionService(db, (team, id) => store.get(team, id), { now: () => clock })
    const recs = [seedRecommendation(db, TEAM), seedRecommendation(db, TEAM)]
    const versions = new Map<string, number>()
    for (const rec of recs) { appendAssessment(db, rec, advice('switch', ['glm'])); versions.set(rec, 1) }
    for (const id of ['a1', 'a2']) {
      db.prepare(`INSERT INTO team_task_assignments (id, team_id, task_id, request_key, target_kind, target_id, instruction, created_by_kind, created_at, updated_at)
        VALUES (?, ?, 't', ?, 'group', 'devs', 'i', 'human', '2026-01-01', '2026-01-01')`).run(id, TEAM, id)
    }
    // The model: each committed key's payload, and the expected rows.
    const committed = new Map<string, string>()
    const modelDecisions: string[] = []
    const modelLinks: string[] = []
    const issued: Cmd[] = []
    const payload = (c: Cmd) => JSON.stringify(c.kind === 'decide' ? [c.kind, c.rec, c.version, c.decision] : [c.kind, c.rec, c.target])
    const run = (c: Cmd) => c.kind === 'decide'
      ? service.decide(TEAM, { recommendationId: c.rec, assessmentVersion: c.version, decision: c.decision, commandId: c.key })
      : service.link(TEAM, { recommendationId: c.rec, targetKind: 'assignment', targetId: c.target, commandId: c.key })
    const expectOutcome = (c: Cmd): 'replay' | 'refuse' | 'write' => {
      const stored = committed.get(c.key)
      if (stored !== undefined) return stored === payload(c) ? 'replay' : 'refuse'
      if (c.kind === 'decide' && c.version !== versions.get(c.rec)) return 'refuse'
      return 'write'
    }
    const apply = (c: Cmd) => {
      committed.set(c.key, payload(c))
      if (c.kind === 'decide') modelDecisions.push(`${c.key}|${c.rec}|${c.version}|${c.decision}`)
      else modelLinks.push(`${c.key}|${c.rec}|${c.target}`)
    }
    const steps = 6 + int(14)
    for (let step = 0; step < steps; step++) {
      const op = int(10)
      const context = `case ${index} step ${step}`
      if (op === 0) {
        const rec = recs[int(2)]!
        appendAssessment(db, rec, advice('switch', int(2) ? ['glm'] : ['kimi']))
        versions.set(rec, versions.get(rec)! + 1)
        continue
      }
      if (op === 1) {
        service = new AdviceDecisionService(db, (team, id) => store.get(team, id), { now: () => clock })
        continue
      }
      clock += 1000
      // A replay of an earlier command, or a new one under a fresh or reused key.
      let cmd: Cmd
      if (op <= 3 && issued.length > 0) cmd = issued[int(issued.length)]!
      else {
        const key = issued.length > 0 && int(4) === 0 ? issued[int(issued.length)]!.key : `k${index}-${step}`
        const rec = recs[int(2)]!
        cmd = int(3) === 0
          ? { kind: 'link', key, rec, target: int(2) ? 'a1' : 'a2' }
          : { kind: 'decide', key, rec, version: Math.max(1, versions.get(rec)! - int(2)), decision: DECISIONS[int(3)]! }
      }
      issued.push(cmd)
      const crash = int(5) // 0: before the record, 1: before the command row, 2: after commit, else none
      const expected = expectOutcome(cmd)
      if (crash <= 1 && expected === 'write') {
        const table = crash === 0 ? (cmd.kind === 'decide' ? 'process_advice_decisions' : 'process_interventions') : 'process_commands'
        db.exec(`CREATE TRIGGER crash BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'crash'); END;`)
        expect(() => run(cmd), context).toThrow('crash')
        db.exec('DROP TRIGGER crash')
      } else if (expected === 'refuse') {
        expect(() => run(cmd), context).toThrow()
      } else {
        const result = run(cmd)
        expect(result.replay, context).toBe(expected === 'replay')
        if (expected === 'write') apply(cmd)
        if (crash === 2) expect(run(cmd).replay, `${context} retry after commit`).toBe(true)
      }
      const storedDecisions = (db.prepare('SELECT command_id, recommendation_id, assessment_version, decision FROM process_advice_decisions ORDER BY rowid').all() as Array<Record<string, unknown>>)
        .map(r => `${r.command_id}|${r.recommendation_id}|${r.assessment_version}|${r.decision}`)
      const storedLinks = (db.prepare('SELECT command_id, recommendation_id, target_id FROM process_interventions ORDER BY rowid').all() as Array<Record<string, unknown>>)
        .map(r => `${r.command_id}|${r.recommendation_id}|${r.target_id}`)
      expect(storedDecisions, context).toEqual(modelDecisions)
      expect(storedLinks, context).toEqual(modelLinks)
    }
  }
})
