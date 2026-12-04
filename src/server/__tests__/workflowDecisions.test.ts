// Table H (process-workflow-observability D3): the human's advice decisions
// and intervention links through the production service over the
// production recommendation store, plus the advisory round's fixtures — the
// replay order across a new assessment version, a reused key in another
// team, rollback between the record and its command row, and a revised
// action that changes only the eligible alternatives. Every row checks that
// nothing outside the workflow tables was written (H1, I1).
import { afterEach, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { RecommendationStore } from '../metrics/recommendations/store'
import { AdviceDecisionService } from '../metrics/workflow/decisions'
import { schemaCopy } from './schemaDb'
import { advice, appendAssessment, effectCounts, seedRecommendation } from './helpers/workflowFixtures'

const A = '/team-a/.git', B = '/team-b/.git'
let db: Database
afterEach(() => db?.close())

function setup() {
  db = schemaCopy()
  const store = new RecommendationStore(db, () => Date.parse('2026-01-02T00:00:00Z'))
  const service = new AdviceDecisionService(db, (team, id) => store.get(team, id), { now: () => Date.parse('2026-01-02T00:00:00Z') })
  const rec = seedRecommendation(db, A)
  appendAssessment(db, rec, advice('switch', ['glm']))
  return { store, service, rec }
}

const decisions = () => (db.prepare('SELECT COUNT(*) AS c FROM process_advice_decisions').get() as { c: number }).c
const interventions = () => (db.prepare('SELECT COUNT(*) AS c FROM process_interventions').get() as { c: number }).c

function assignmentIn(team: string, id: string) {
  db.prepare(`INSERT INTO team_task_assignments (id, team_id, task_id, request_key, target_kind, target_id, instruction, created_by_kind, created_at, updated_at)
    VALUES (?, ?, 't', ?, 'group', 'devs', 'i', 'human', '2026-01-01', '2026-01-01')`).run(id, team, id)
}

// | id | command | → result |
describe('Table H — human commands', () => {
  test('H1: accept advice, fresh assessment → recorded; nothing dispatched or edited', () => {
    const { service, rec, store } = setup()
    const before = effectCounts(db)
    const { replay, outcome } = service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' })
    expect(replay).toBe(false)
    expect(outcome).toMatchObject({ decision: 'accepted', assessmentVersion: 1, actionKey: 'switch:glm', superseded: false })
    expect(decisions()).toBe(1)
    expect(effectCounts(db)).toEqual(before)
    expect(service.workflow(A, store.get(A, rec)!).current?.id).toBe(outcome.id)
  })

  test('H2: same key, same payload → replayed, no second record', () => {
    const { service, rec } = setup()
    const first = service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' })
    const again = service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' })
    expect(again).toEqual({ replay: true, outcome: first.outcome })
    expect(decisions()).toBe(1)
  })

  test('H3: same key, other payload → refused', () => {
    const { service, rec } = setup()
    service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' })
    expect(() => service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'rejected', commandId: 'k1' }))
      .toThrow('Command key k1 was already used with a different decision.')
    expect(decisions()).toBe(1)
  })

  test('H4: stale assessment version → refused naming the current version', () => {
    const { service, rec } = setup()
    appendAssessment(db, rec, advice('switch', ['glm', 'kimi']))
    expect(() => service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' }))
      .toThrow('Assessment version 1 is stale; the current version is 2.')
    expect(decisions()).toBe(0)
  })

  test("H5: intervention link to another team's record → refused", () => {
    const { service, rec } = setup()
    assignmentIn(B, 'asg-b')
    expect(() => service.link(A, { recommendationId: rec, targetKind: 'assignment', targetId: 'asg-b', commandId: 'l1' }))
      .toThrow('Unknown assignment of this team: asg-b')
    // Another team's recommendation is unknown to this team too.
    const recB = seedRecommendation(db, B)
    assignmentIn(A, 'asg-a')
    expect(() => service.link(A, { recommendationId: recB, targetKind: 'assignment', targetId: 'asg-a', commandId: 'l2' }))
      .toThrow(`Unknown recommendation: ${recB}`)
    expect(interventions()).toBe(0)
  })

  // @covers: process-recommendations › Human decisions and interventions are separate records › Revised action
  test('H6: revised action after acceptance → needs a fresh decision; superseded one visible', () => {
    const { service, rec, store } = setup()
    const accepted = service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' }).outcome
    // Only the eligible alternatives change: the same choice, another action.
    appendAssessment(db, rec, advice('switch', ['kimi']))
    const workflow = service.workflow(A, store.get(A, rec)!)
    expect(workflow.current).toBeNull()
    expect(workflow.actionKey).toBe('switch:kimi')
    expect(workflow.decisions).toEqual([{ ...accepted, superseded: true }])
    // A strengthened assessment with the same action keeps the decision current.
    const same = service.decide(A, { recommendationId: rec, assessmentVersion: 2, decision: 'accepted', commandId: 'k2' }).outcome
    appendAssessment(db, rec, advice('switch', ['kimi']), { state: 'strengthened' })
    expect(service.workflow(A, store.get(A, rec)!).current?.id).toBe(same.id)
  })
})

describe('advisory round 1 fixtures', () => {
  // @covers: process-recommendations › Human decisions and interventions are separate records › Recommendation accepted
  test('accepting switching advice restarts, switches and dispatches nothing', () => {
    const { service, rec } = setup()
    const before = effectCounts(db)
    service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' })
    assignmentIn(A, 'asg-a')
    const afterAssign = effectCounts(db)
    service.link(A, { recommendationId: rec, targetKind: 'assignment', targetId: 'asg-a', commandId: 'l1' })
    expect(effectCounts(db)).toEqual(afterAssign)
    expect(before.team_messages).toBe(afterAssign.team_messages)
    expect(before.chat_sessions).toBe(afterAssign.chat_sessions)
  })

  test('replay of k/v1 after v2 returns the receipt; k/v2 conflicts; a fresh key on v1 is stale naming v2', () => {
    const { service, rec } = setup()
    const first = service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k' })
    appendAssessment(db, rec, advice('wait'))
    expect(service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k' }))
      .toEqual({ replay: true, outcome: first.outcome })
    expect(() => service.decide(A, { recommendationId: rec, assessmentVersion: 2, decision: 'accepted', commandId: 'k' }))
      .toThrow('already used with a different version')
    expect(() => service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'fresh' }))
      .toThrow('the current version is 2')
    expect(decisions()).toBe(1)
  })

  test("a key reused in another team naming the first team's target writes nothing", () => {
    const { service, rec } = setup()
    assignmentIn(A, 'asg-a')
    service.link(A, { recommendationId: rec, targetKind: 'assignment', targetId: 'asg-a', commandId: 'k' })
    const recB = seedRecommendation(db, B)
    appendAssessment(db, recB, advice('wait'))
    const before = (db.prepare('SELECT COUNT(*) AS c FROM process_commands').get() as { c: number }).c
    expect(() => service.link(B, { recommendationId: recB, targetKind: 'assignment', targetId: 'asg-a', commandId: 'k' }))
      .toThrow('Unknown assignment of this team: asg-a')
    expect(interventions()).toBe(1)
    expect((db.prepare('SELECT COUNT(*) AS c FROM process_commands').get() as { c: number }).c).toBe(before)
  })

  test('a failure between the record and its command row leaves neither, and a retry writes both', () => {
    const { service, rec } = setup()
    db.exec(`CREATE TRIGGER fail_command BEFORE INSERT ON process_commands BEGIN SELECT RAISE(ABORT, 'injected'); END;`)
    expect(() => service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k' })).toThrow('injected')
    expect(decisions()).toBe(0)
    db.exec('DROP TRIGGER fail_command')
    expect(service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k' }).replay).toBe(false)
    expect(decisions()).toBe(1)
    expect((db.prepare(`SELECT COUNT(*) AS c FROM process_commands WHERE command_id = 'k'`).get() as { c: number }).c).toBe(1)
  })

  test('an intervention whose target disappears stays listed as expired', () => {
    const { service, rec, store } = setup()
    db.prepare(`INSERT INTO process_observations (source_key, kind, observed_at, recorded_at, version, team_id, data)
      VALUES ('settings:s1', 'settings', '2026-01-01', '2026-01-01', 1, ?, '{}')`).run(A)
    service.link(A, { recommendationId: rec, targetKind: 'settings', targetId: 'settings:s1', note: 'threshold lowered', commandId: 'l' })
    db.prepare(`DELETE FROM process_observations WHERE source_key = 'settings:s1'`).run()
    const [link] = service.workflow(A, store.get(A, rec)!).interventions
    expect(link).toMatchObject({ targetKind: 'settings', targetId: 'settings:s1', note: 'threshold lowered', expired: true })
  })

  test('unknown decisions, target kinds, and empty command ids are refused without writes', () => {
    const { service, rec } = setup()
    expect(() => service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'approve', commandId: 'k' })).toThrow('decision must be')
    expect(() => service.decide(A, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: ' ' })).toThrow('command id')
    expect(() => service.link(A, { recommendationId: rec, targetKind: 'task', targetId: 'x', commandId: 'l' })).toThrow('targetKind must be')
    expect(() => service.link(A, { recommendationId: rec, decisionId: 'nope', targetKind: 'start', targetId: 'x', commandId: 'l2' })).toThrow('Unknown decision')
    expect(decisions() + interventions()).toBe(0)
  })
})
