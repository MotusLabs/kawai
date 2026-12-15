// plan-lead-delegation D8: the Lead role's Start through the `plan_start`
// tool handler over `composePlanServices` (hazard M1) — rows S1–S8 with the
// Start link (invariant SL, S5c–S5g) and the human Start's unchanged payload
// (S7). Each refusal asserts that no execution and no event was written.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import { sessionRow, writeGroup, type PlanWorld } from './planHarness'
import { TEAM_ALLOWED_TOOLS } from '../team/mailboxTools'
import type { PlanDelegate } from '../../shared/plans'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-lead-start-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]

/** An approved, ready revision A whose content carries `delegate`. */
async function setup(delegate: PlanDelegate | undefined = { start: true }, overrides: Record<string, unknown> = {}) {
  bench = createDelegationBench(world)
  const { planId, revision } = await bench.approvedPlan(bench.content(delegate, { roles: ROLES, ...overrides }))
  return { planId, revision, hash: bench.plans.revision(planId, revision)!.contentHash }
}

const start = (sessionId: string, planId: string, revision: number, hash: string, commandId: string) =>
  bench.tools(sessionId).plan_start({ plan_id: planId, revision, content_hash: hash, command_id: commandId })
const humanStart = (planId: string, revision: number, hash: string, commandId: string) =>
  bench.composed.executions.start(bench.human, { planId, revision, contentHash: hash, commandId })
const stop = (executionId: string, commandId: string) =>
  bench.composed.executions.stop(bench.human, { executionId, reason: 'enough', commandId })
const executions = () => bench.count('plan_executions')
const started = () => bench.count('plan_events', "kind = 'execution-started'")
/** Make an execution legacy: its seq-1 row carries no command id, as before this change. */
const legacy = (executionId: string) =>
  bench.db.db.prepare('UPDATE plan_execution_revisions SET command_id = NULL WHERE execution_id = ? AND seq = 1').run(executionId)

/** Submit, assess aligned, and validate another revision; the human approves it when `approve` is set. */
async function another(planId: string, delegate: PlanDelegate | undefined, goal: string, approve: boolean) {
  const next = await bench.submit(planId, bench.content(delegate, { roles: ROLES, goal }))
  await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: next.revision, alignment: aligned() })
  expect(await bench.validate(planId, next.revision)).toBe(true)
  if (approve) expect((await bench.approveAsHuman(planId, next.revision)).ok).toBe(true)
  return next
}

type Started = { ok: true; replayed: boolean; execution: { id: string } }

describe('plan_start: the Lead Start (S1–S8)', () => {
  // @covers: plan-delegation › The Lead role starts the approved revision › Lead starts
  test('S1: A delegates start and the preconditions pass; the execution exists and execution-started names L', async () => {
    const { planId, revision, hash } = await setup()
    const outcome = await start('lead', planId, revision, hash, 'k-s1') as Started
    expect(outcome).toMatchObject({ ok: true, replayed: false })
    expect(executions()).toBe(1)
    const event = bench.plans.events(planId).find(row => row.kind === 'execution-started')!
    expect(event.actor).toEqual({ kind: 'agent', sessionId: 'lead' })
    expect(bench.plans.eventByCommand(planId, 'k-s1')!.payload).toMatchObject({ actor: { kind: 'agent', sessionId: 'lead' } })
  })

  test('S2: A without start is refused naming no delegation; no pre-read runs, nothing is written', async () => {
    const { planId, revision, hash } = await setup({ deliveryDecisions: true })
    let reached = false
    bench.composed.executions.seams.leadStartPreRead = () => { reached = true }
    const outcome = await start('lead', planId, revision, hash, 'k-s2')
    expect(outcome).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining('No delegation') })
    expect(reached).toBe(false)
    expect([executions(), started()]).toEqual([0, 0])
  })

  // @covers: plan-delegation › The Lead role starts the approved revision › Another group cannot start
  // @covers: plan-execution › Only the human starts an execution › No agent can start
  test('S3: a reviewer or senior-devs caller is refused: not the Lead role', async () => {
    const { planId, revision, hash } = await setup()
    for (const session of ['rev', 'sd']) {
      const outcome = await start(session, planId, revision, hash, `k-s3-${session}`)
      expect(outcome).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining('Not the Lead role') })
      // The service path directly is refused the same way.
      const direct = await bench.composed.executions.start(bench.agent(session), { planId, revision, contentHash: hash, commandId: `k-s3-${session}-service` })
      expect(direct).toMatchObject({ ok: false, reason: 'forbidden' })
    }
    // No tool exists to stop or retry an execution: neither name is on the agent's allow-list.
    const agentTools = TEAM_ALLOWED_TOOLS.map(name => name.replace(/^mcp__kawai-team__/, ''))
    expect(agentTools.filter(name => /^(plan_)?execution[_-](stop|retry)$|^plan_(stop|retry)$/.test(name))).toEqual([])
    expect([executions(), started()]).toEqual([0, 0])
  })

  // @covers: plan-delegation › The Lead role starts the approved revision › Refusal names every precondition
  test('S4: roles-routable and validation-current fail; refused naming both', async () => {
    const { planId, revision, hash } = await setup()
    // After approval: the implementing group stops being worktree-scoped, and a late finding outdates the report.
    writeGroup(world, 'middle-devs', '---\nworktreeScoped: false\n---\nBuild.')
    try {
      await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision, findings: [{ text: 'a late finding', subject: null }] })
      const outcome = await start('lead', planId, revision, hash, 'k-s4') as { ok: false; reason: string; failures: Array<{ name: string }> }
      expect([outcome.ok, outcome.reason]).toEqual([false, 'precondition'])
      expect(outcome.failures.map(failure => failure.name)).toEqual(expect.arrayContaining(['roles-routable', 'validation-current']))
      expect([executions(), started()]).toEqual([0, 0])
    } finally { writeGroup(world, 'middle-devs', 'Build.') }
  })

  test('S5: S1 resent returns the same execution', async () => {
    const { planId, revision, hash } = await setup()
    const first = await start('lead', planId, revision, hash, 'k-s5') as Started
    const again = await start('lead', planId, revision, hash, 'k-s5') as Started
    expect(again).toMatchObject({ ok: true, replayed: true, execution: { id: first.execution.id } })
    expect([executions(), started()]).toEqual([1, 1])
  })

  // @covers: plan-execution › Only the human starts an execution › Lead Start replays
  test('S5a: the reply is lost, the human approves a revision without start, L resends; the same execution, nothing written', async () => {
    const { planId, revision, hash } = await setup()
    const first = await start('lead', planId, revision, hash, 'k-s5a') as Started
    await another(planId, undefined, 'Without start', true)
    const again = await start('lead', planId, revision, hash, 'k-s5a') as Started
    expect(again).toMatchObject({ ok: true, replayed: true, execution: { id: first.execution.id } })
    expect([executions(), started()]).toEqual([1, 1])
  })

  // @covers: plan-execution › Only the human starts an execution › Another session reuses a Lead Start's id
  test('S5b: S1\'s id resent by L2 is refused naming actor', async () => {
    const { planId, revision, hash } = await setup()
    await start('lead', planId, revision, hash, 'k-s5b')
    const outcome = await start('lead2', planId, revision, hash, 'k-s5b')
    expect(outcome).toMatchObject({ ok: false, reason: 'payload', message: expect.stringContaining('different actor') })
    expect([executions(), started()]).toEqual([1, 1])
  })

  // @covers: plan-execution › Only the human starts an execution › Replay after a later Start
  test('S5c: L starts with k1 (E1), the human stops E1, L starts with k2 (E2), k1 resent returns E1', async () => {
    const { planId, revision, hash } = await setup()
    const e1 = await start('lead', planId, revision, hash, 'k1') as Started
    expect((await stop(e1.execution.id, 'stop-1')).ok).toBe(true)
    const e2 = await start('lead', planId, revision, hash, 'k2') as Started
    expect(e2.execution.id).not.toBe(e1.execution.id)
    const before = [executions(), started()]
    const again = await start('lead', planId, revision, hash, 'k1') as Started
    expect(again).toMatchObject({ ok: true, replayed: true, execution: { id: e1.execution.id } })
    expect([executions(), started()]).toEqual(before)
  })

  // @covers: plan-execution › Only the human starts an execution › A lost Start result replays
  test('S5d: S5c with the human\'s Starts returns E1', async () => {
    const { planId, revision, hash } = await setup()
    const e1 = await humanStart(planId, revision, hash, 'h1') as Started
    expect((await stop(e1.execution.id, 'stop-1')).ok).toBe(true)
    await humanStart(planId, revision, hash, 'h2')
    const again = await humanStart(planId, revision, hash, 'h1') as Started
    expect(again).toMatchObject({ ok: true, replayed: true, execution: { id: e1.execution.id } })
    expect([executions(), started()]).toEqual([2, 2])
  })

  test('S5e: an execution started before this change (seq-1 command_id null) is found by the legacy lookup', async () => {
    const { planId, revision, hash } = await setup()
    const e1 = await humanStart(planId, revision, hash, 'h1') as Started
    legacy(e1.execution.id)
    const again = await humanStart(planId, revision, hash, 'h1') as Started
    expect(again).toMatchObject({ ok: true, replayed: true, execution: { id: e1.execution.id } })
  })

  // @covers: plan-execution › Only the human starts an execution › Replay of a Start recorded before the change
  test('S5f: two legacy executions at one revision; the old k1 resent returns the newest, as in the base', async () => {
    const { planId, revision, hash } = await setup()
    const e1 = await humanStart(planId, revision, hash, 'h1') as Started
    expect((await stop(e1.execution.id, 'stop-1')).ok).toBe(true)
    const e2 = await humanStart(planId, revision, hash, 'h2') as Started
    legacy(e1.execution.id)
    legacy(e2.execution.id)
    const again = await humanStart(planId, revision, hash, 'h1') as Started
    expect(again).toMatchObject({ ok: true, replayed: true, execution: { id: e2.execution.id } })
    expect([executions(), started()]).toEqual([2, 2])
  })

  // @covers: plan-execution › Only the human starts an execution › Replay across the upgrade
  test('S5g: a legacy E1, then a linked E2 at the same revision; the legacy k1 resent returns E1', async () => {
    const { planId, revision, hash } = await setup()
    const e1 = await humanStart(planId, revision, hash, 'h1') as Started
    expect((await stop(e1.execution.id, 'stop-1')).ok).toBe(true)
    legacy(e1.execution.id)
    await humanStart(planId, revision, hash, 'h2')
    const again = await humanStart(planId, revision, hash, 'h1') as Started
    expect(again).toMatchObject({ ok: true, replayed: true, execution: { id: e1.execution.id } })
    expect([executions(), started()]).toEqual([2, 2])
  })

  test('S6: a revision that is not current is refused revision-current', async () => {
    const { planId } = await setup()
    const b = await another(planId, { start: true }, 'In review', false)
    const outcome = await start('lead', planId, b.revision, b.hash, 'k-s6') as { ok: false; failures: Array<{ name: string }> }
    expect(outcome.ok).toBe(false)
    expect(outcome.failures.map(failure => failure.name)).toContain('revision-current')
    expect([executions(), started()]).toEqual([0, 0])
  })

  test('S7: the human Start is unchanged: actor human, payload without actor', async () => {
    const { planId, revision, hash } = await setup()
    expect((await humanStart(planId, revision, hash, 'h7')).ok).toBe(true)
    const recorded = bench.plans.eventByCommand(planId, 'h7')!
    expect(recorded.event.actor).toEqual({ kind: 'human', sessionId: null })
    expect(recorded.payload).not.toHaveProperty('actor')
  })

  // @covers: plan-delegation › The Lead role starts the approved revision › Grant bound to the started revision
  test('S8: A delegates start, B in review does not; L names B and the human approves B at the barrier; refused, nothing written', async () => {
    const { planId } = await setup()
    const b = await another(planId, undefined, 'B without start', false)
    let reached = false
    bench.composed.executions.seams.leadStartPreRead = async () => {
      reached = true
      expect((await bench.approveAsHuman(planId, b.revision)).ok).toBe(true)
    }
    const outcome = await start('lead', planId, b.revision, b.hash, 'k-s8')
    expect(outcome).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining('No delegation') })
    expect(reached).toBe(false)
    expect([executions(), started()]).toEqual([0, 0])
  })

  // AU (review F2): the caller's group is a mutable session fact, read again
  // in Start's transaction. A session removed or moved out of the Lead group
  // while the Start waits in its pre-reads (after the grant pre-check passed)
  // is refused with no execution, no event, and no recorded command. The
  // unchanged row is the control: the seam is reached and the Start commits.
  async function raceAtPreRead(change: (() => void) | null, commits: boolean) {
    const { planId, revision, hash } = await setup()
    const restore = bench.records.get('lead')!
    let reached = false
    bench.composed.executions.seams.leadStartPreRead = () => { reached = true; change?.() }
    try {
      const outcome = await start('lead', planId, revision, hash, 'k-s8a') as { ok: boolean; reason?: string; message?: string }
      expect(reached).toBe(true)
      if (commits) {
        expect(outcome).toMatchObject({ ok: true, replayed: false })
        expect([executions(), started()]).toEqual([1, 1])
        return
      }
      expect(outcome).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining('Not the Lead role') })
      expect([executions(), started()]).toEqual([0, 0])
      expect(bench.plans.eventByCommand(planId, 'k-s8a')).toBeNull()
    } finally {
      bench.records.set('lead', restore)
    }
  }
  test('S8a: A delegates start; the caller stays in leads (control) while the Lead Start waits in its pre-reads', () =>
    raceAtPreRead(null, true))
  test('S8a: A delegates start; the caller is removed while the Lead Start waits in its pre-reads', () =>
    raceAtPreRead(() => { bench.records.delete('lead') }, false))
  test('S8a: A delegates start; the caller is moved to senior-devs while the Lead Start waits in its pre-reads', () =>
    raceAtPreRead(() => { bench.records.set('lead', sessionRow('lead', 'senior-devs', world.repo)) }, false))
  test('S8a: A delegates start; the caller is moved to reviewers while the Lead Start waits in its pre-reads', () =>
    raceAtPreRead(() => { bench.records.set('lead', sessionRow('lead', 'reviewers', world.repo)) }, false))
  test('S8a: A delegates start; the caller loses its group while the Lead Start waits in its pre-reads', () =>
    raceAtPreRead(() => { bench.records.set('lead', sessionRow('lead', null, world.repo)) }, false))
})
