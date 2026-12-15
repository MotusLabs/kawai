// plan-lead-delegation I1 (Lead decision note a7ae76af on the design
// challenge): on a plan without `delegate`, the owner's decisions and
// assessments keep the base result shapes — a decision's resend replays the
// six base fields, `plan_validation_get` lists the same six, and an owner
// alignment without item domains replays with its stored JSON unchanged (no
// `domain` key is inserted). A Lead-decided record, by contrast, carries its
// actor and source revision.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-delegation-legacy-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const BASE_FIELDS = ['createdAt', 'id', 'kind', 'scope', 'target', 'text']

describe('I1: a plan without delegate keeps the base decision and assessment shapes', () => {
  test('owner decisions replay and list with exactly the six base fields; an owner alignment replays without a domain key', async () => {
    bench = createDelegationBench(world)
    const content = bench.content(undefined)
    let condition = ''
    let question = ''
    const { planId, revision } = await bench.approvedPlan(content, async (id, rev) => {
      condition = `${await bench.assessConditions(id, rev, [{ text: 'the base holds the fixture', gate: 'start' }])}#0`
      const asked = await bench.validation.assess(bench.agent('rev'), { plan_id: id, revision: rev, questions: [{ text: 'Which base?', mandatory: false, subject: null }] })
      if (!asked.ok) throw new Error(asked.message)
      question = asked.ids.questions[0]!
    })
    const human = bench.human
    const answer = { planId, revision, kind: 'answer' as const, target: question, text: 'master', commandId: 'legacy-answer' }
    const resolve = { planId, revision, kind: 'resolve-condition' as const, target: condition, text: 'checked', commandId: 'legacy-resolve' }
    const first = await bench.validation.decide(human, answer)
    const resolved = await bench.validation.decide(human, resolve)
    expect(first.ok && resolved.ok).toBe(true)
    for (const outcome of [first, resolved, await bench.validation.decide(human, answer), await bench.validation.decide(human, resolve)]) {
      if (!outcome.ok) throw new Error(outcome.message)
      expect(Object.keys(outcome.decision).sort()).toEqual(BASE_FIELDS)
    }
    const replay = await bench.validation.decide(human, answer)
    expect(replay).toEqual({ ok: true, replayed: true, decision: first.ok ? first.decision : null! })

    const got = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision }) as unknown as { ok: true; decisions: Array<Record<string, unknown>> }
    expect(got.decisions).toHaveLength(2)
    for (const decision of got.decisions) expect(Object.keys(decision).sort()).toEqual(BASE_FIELDS)

    // The owner's alignment without domains, resent under its command id.
    const alignment = aligned({ assessment: 'aligned-with-conditions', conditions: [{ text: 'smoke passes', gate: 'acceptance' }] })
    const recorded = await bench.validation.assess(human, { plan_id: planId, revision, alignment, command_id: 'legacy-align' })
    const resent = await bench.validation.assess(human, { plan_id: planId, revision, alignment, command_id: 'legacy-align' })
    expect(recorded).toMatchObject({ ok: true, replayed: false })
    expect(resent).toMatchObject({ ok: true, replayed: true })
    const row = bench.db.db.prepare("SELECT payload_json FROM plan_assessments WHERE command_id = 'legacy-align'").get() as { payload_json: string }
    expect(JSON.parse(row.payload_json).conditions).toEqual([{ text: 'smoke passes', gate: 'acceptance' }])
  })

  test('a Lead-decided record carries its actor and source revision', async () => {
    bench = createDelegationBench(world)
    let condition = ''
    const { planId, revision } = await bench.approvedPlan(bench.content({ deliveryDecisions: true }), async (id, rev) => {
      condition = `${await bench.assessConditions(id, rev, [{ text: 'the base holds the fixture', gate: 'start', domain: 'delivery' }])}#0`
    })
    const outcome = await bench.tools('lead').plan_validation_decide({ plan_id: planId, revision, kind: 'resolve-condition', target: condition, rationale: 'checked', command_id: 'lead-k' })
    expect(outcome).toMatchObject({ ok: true, decision: { revision, actor: { kind: 'agent', sessionId: 'lead' } } })
    const got = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision }) as unknown as { ok: true; decisions: Array<Record<string, unknown>> }
    expect(got.decisions).toEqual([expect.objectContaining({ target: condition, revision, actor: { kind: 'agent', sessionId: 'lead' } })])
  })
})
