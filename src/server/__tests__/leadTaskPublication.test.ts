// The plan Lead's publication right through the production task_amend tool
// (plan-lead-task-publication design, "Acceptance oracles"): rights rows
// R1–R13 (R1 & R3 also through SessionMailbox composition, R13 through the
// existing human publish action), bounds rows B1–B17 (hazard M1: the same
// bounds as the pure table, over a real TaskService and store, plus the B17
// handoff regression), and stale rows S1–S3 with a deterministic seam. A
// published row asserts what the store holds (the whole contract and its
// hash), never only that the revision advanced.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import type { ChatAgentDriver } from '../chat/provider/driver'
import { NULL_OWNERSHIP } from '../plans/execution/executionOwnership'
import { DecisionStore } from '../plans/decisions/decisionStore'
import { createMailboxServer } from '../team/mailboxTools'
import { SessionMailbox } from '../team/sessionMailbox'
import { SessionTeams } from '../team/sessionTeams'
import { taskDescriptions } from '../team/taskTools'
import { BASE_PARTS, contractText, type Parts } from '../../shared/__tests__/leadPublicationFixtures'
import { planInput } from '../../shared/__tests__/planFixtures'
import {
  BASE, CL_PLAN, createLeadBench, createLeadWorld, LEAD_PLAN, OWNER_OR_HUMAN,
  type LeadPublicationBench, type RegisteredTool,
} from './helpers/leadPublicationHarness'
import type { PlanWorld } from './planHarness'

let world: PlanWorld
let h: LeadPublicationBench

beforeAll(async () => { world = await createLeadWorld('kawai-lead-publication-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
beforeEach(() => { h = createLeadBench(world) })
afterEach(() => h.close())

describe('rights (design D1, rows R1–R13)', () => {
  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Lead publishes a change task's revision
  // @covers: team-tasks › Only the creator or the human amends direction › Lead role amends Kawai's plan task
  test('R1: the Lead role publishes a Kawai change task of its open plan', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    const next = await h.amendOk('lead', task.id, { direction: 'Build it twice', rationale: 'Clarify' })
    expect(next.revision).toBe(2)
    expect(h.service.store.revisions(task.id).at(-1)).toMatchObject({ revision: 2, direction: 'Build it twice', author: { kind: 'agent', sessionId: 'lead' } })
    expect(h.published).toBe(1)
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Lead publishes a fix task's revision
  test('R2: the Lead role publishes a fix or correction task of its plan', async () => {
    const planId = await h.approvedPlan(LEAD_PLAN)
    for (const sourceKind of ['override', 'promotion'] as const) {
      const task = h.kawaiTask(null, null)
      new DecisionStore(h.bench.db.db).insertFixTask({
        taskId: task.id, teamId: world.team.teamId, planId, sourceKind, sourceId: `source-${sourceKind}`,
      })
      const next = await h.amendOk('lead', task.id, { direction: `Fix ${sourceKind}`, rationale: `Scope ${sourceKind}` })
      expect(next.revision).toBe(2)
      expect(h.service.store.revisions(task.id).at(-1)).toMatchObject({ revision: 2, author: { kind: 'agent', sessionId: 'lead' } })
    }
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Group outside the Lead role
  test('R3: a role of the plan (senior-devs) that is not its Lead role is refused', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    await h.expectRefused('senior', task.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
  })

  test('R1 and R3 through production SessionMailbox composition', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    const teams = new SessionTeams({ homeDir: world.home })
    for (const id of ['lead', 'senior']) await teams.track(id, h.bench.records.get(id)!.projectPath)
    const runtime = new SessionMailbox(h.bench.db.db, {
      ownership: NULL_OWNERSHIP, onTaskResultWrite: () => {},
      teams, records: () => h.bench.records.values(), getRecord: id => h.bench.records.get(id), available: record => !record.archivedAt,
      getDriver: () => ({ getPendingRequests: () => [], deliver: () => {} }) as unknown as ChatAgentDriver,
      prepare: async () => {}, restore: () => {}, watchReceipt: () => {}, archive: () => ({ ok: true }), hasLiveWorkers: () => false,
      hasRunningBackgroundTasks: () => false, transcriptFor: () => null, homeDir: world.home, onError: error => { throw error },
    })
    try {
      const call = async (session: string, args: Record<string, unknown>) => {
        const server = await createMailboxServer(runtime.mailbox, session, { tasks: runtime.tasks })
        const instance = server.instance as unknown as { close: () => Promise<void>; _registeredTools: Record<string, RegisteredTool> }
        h.servers.push(instance)
        return instance._registeredTools.task_amend!.handler({ task_id: task.id, ...args }, {})
      }
      // R3 refused through real SessionMailbox wiring
      const refused = await call('senior', { direction: 'x', rationale: 'y' })
      expect(refused).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringMatching(OWNER_OR_HUMAN) }] })
      expect(runtime.tasks.store.revisions(task.id)).toHaveLength(1)
      // R1 succeeds through real SessionMailbox wiring
      const ok = await call('lead', { direction: 'Built via SessionMailbox', rationale: 'Clarify' })
      expect(ok.isError).toBeUndefined()
      expect(JSON.parse(ok.content[0]!.text)).toMatchObject({ revision: 2, direction: 'Built via SessionMailbox' })
    } finally {
      runtime.close()
    }
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Plan without a Lead role
  test('R4: a plan without a Lead role refuses everyone', async () => {
    const task = h.kawaiTask(await h.approvedPlan({}))
    await h.expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Lead role of another plan
  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Lead role read at call time
  test('R5: the Lead role of another plan is refused, and Lead role changes take effect at call time', async () => {
    const planP = await h.approvedPlan(LEAD_PLAN)
    const taskQ = h.kawaiTask(await h.approvedPlan(CL_PLAN))
    await h.expectRefused('lead', taskQ.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
    expect((await h.amendOk('cl', taskQ.id, { direction: 'x', rationale: 'y' })).revision).toBe(2)

    // Transition from R1: approve a new revision of P naming change-leads as Lead, then retry as lead.
    const taskP = h.kawaiTask(planP)
    expect((await h.amendOk('lead', taskP.id, { direction: 'Before change', rationale: 'r1' })).revision).toBe(2)
    const draft = h.bench.plans.getDraft(planP, 'lead')!
    const saved = await h.bench.service.saveDraft(h.bench.agent('lead'), { plan_id: planP, content: planInput(CL_PLAN), expected_draft_hash: draft.contentHash })
    if (!saved.ok) throw new Error(saved.message)
    const submitted = await h.bench.service.submit(h.bench.agent('lead'), { plan_id: planP })
    if (!submitted.ok) throw new Error(submitted.message)
    const approved = await h.bench.approve(planP, submitted.revision.revision)
    if (!approved.ok) throw new Error(approved.message)
    await h.expectRefused('lead', taskP.id, { direction: 'After change', rationale: 'r2' }, OWNER_OR_HUMAN)
    expect((await h.amendOk('cl', taskP.id, { direction: 'New lead', rationale: 'r2' })).revision).toBe(3)
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Closed plan
  test('R6: a completed plan refuses its Lead naming the state', async () => {
    const planId = await h.approvedPlan(LEAD_PLAN)
    const task = h.kawaiTask(planId)
    h.bench.plans.setLifecycle(planId, 'completed')
    await h.expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, /is completed; the Lead role publishes only the tasks of an open plan/)
  })

  test('R7: a cancelled plan refuses its Lead naming the state', async () => {
    const planId = await h.approvedPlan(LEAD_PLAN)
    const task = h.kawaiTask(planId)
    h.bench.plans.setLifecycle(planId, 'cancelled')
    await h.expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, /is cancelled/)
  })

  // @covers: team-tasks › Only the creator or the human amends direction › Lead role cannot amend the human's task
  test('R8: a human-created task linked to the plan is refused', async () => {
    const planId = await h.approvedPlan(LEAD_PLAN)
    const task = await h.service.create(h.bench.human, { title: 'api', direction: 'Build', plan_id: planId, plan_change: 'api' })
    await h.expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
  })

  test('R9: a Kawai task with no plan link and no fix row is refused', async () => {
    await h.approvedPlan(LEAD_PLAN)
    const task = h.kawaiTask(null)
    await h.expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
  })

  test('R10: another agent\'s plan task stays its owner\'s', async () => {
    const planId = await h.approvedPlan(LEAD_PLAN)
    const task = await h.service.create(h.bench.agent('lead2'), { title: 'api', direction: 'Build', plan_id: planId, plan_change: 'api' })
    await h.expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, /the owner \(lead2\)/)
  })

  test('R11: the owner keeps its unbounded right, without a rationale', async () => {
    const planId = await h.approvedPlan(LEAD_PLAN)
    const task = await h.service.create(h.bench.agent('lead'), { title: 'api', direction: 'Build', plan_id: planId, plan_change: 'api', contract: BASE })
    const edited = contractText({ a: ['- A1: Lists all tasks', '- A2: Shows owners'] })
    expect((await h.amendOk('lead', task.id, { contract: edited })).revision).toBe(2)
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Rationale required
  test('R12: a Lead publication without a rationale is refused', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    await h.expectRefused('lead', task.id, { direction: 'x' }, /needs a rationale/)
    await h.expectRefused('lead', task.id, { direction: 'x', rationale: '   ' }, /needs a rationale/)
  })

  test('R13: the human publishes a Kawai task beyond the Lead bounds through the human publish action', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    const reply = await h.humanPublish(task.id, {
      contract: contractText({ a: ['- A1: Other', '- A2: Shows owners'] }), rationale: 'Human update', baseRevision: 1,
    })
    expect(reply.error).toBeUndefined()
    expect(reply.revision).toBe(2)
    expect(h.service.store.get(task.id)!.contract!.acceptance[0]).toEqual({ id: 'A1', text: 'Other' })
  })

  test('Kawai creates initial revisions and cannot amend them (I2)', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    await expect(h.service.publish({ kind: 'system', team: world.team, origin: { kind: 'execution', executionId: 'exec-1' } }, task.id, { direction: 'System edit', rationale: 'r' })).rejects.toThrow(/Kawai never publishes/)
    expect(h.revisions(task.id)).toBe(1)
  })
})

interface BoundsRow { id: string; edit: string; input: { contract?: Parts; acceptance?: string }; baseContract?: null; refused: string | null }

const BOUNDS: BoundsRow[] = [
  { id: 'B1', edit: 'direction only, no contract', input: {}, refused: null },
  { id: 'B2', edit: 'Scope adds t/**', input: { contract: { s: ['- s/**', '- t/**'] } }, refused: null },
  { id: 'B3', edit: 'Scope removes s/**, adds u/**', input: { contract: { s: ['- u/**'] } }, refused: null },
  { id: 'B4', edit: 'V2 text changed', input: { contract: { v: ['- V1: bun run check passes', '- V2: openspec validate exits 0'] } }, refused: null },
  { id: 'B5', edit: 'V3 added', input: { contract: { v: [...BASE_PARTS.v, '- V3: e2e passes'] } }, refused: null },
  { id: 'B6', edit: 'V2 removed', input: { contract: { v: ['- V1: bun run check passes'] } }, refused: 'V2 removed' },
  { id: 'B7', edit: 'A1 text changed', input: { contract: { a: ['- A1: Lists all tasks', '- A2: Shows owners'] } }, refused: 'A1 edited' },
  { id: 'B8', edit: 'A3 added', input: { contract: { a: [...BASE_PARTS.a, '- A3: Pages'] } }, refused: 'A3 added' },
  { id: 'B9', edit: 'I1 removed', input: { contract: { i: [] } }, refused: 'I1 removed' },
  { id: 'B10', edit: 'X2 added', input: { contract: { x: [...BASE_PARTS.x, '- X2: No API'] } }, refused: 'X2 added' },
  { id: 'B11', edit: 'X1 removed', input: { contract: { x: [] } }, refused: 'X1 removed' },
  { id: 'B12', edit: 'A1 and A2 swapped', input: { contract: { a: ['- A2: Shows owners', '- A1: Lists tasks'] } }, refused: 'A1 moved, A2 moved' },
  { id: 'B13', edit: 'acceptance text ok2', input: { acceptance: 'ok2' }, refused: 'acceptance criteria changed' },
  { id: 'B14', edit: 'acceptance text "  ok  "', input: { acceptance: '  ok  ' }, refused: null },
  {
    id: 'B15', edit: 'A1 edited, V2 removed, X2 added',
    input: { contract: { a: ['- A1: Lists all tasks', '- A2: Shows owners'], v: ['- V1: bun run check passes'], x: [...BASE_PARTS.x, '- X2: No API'] } },
    refused: 'A1 edited, V2 removed, X2 added',
  },
  { id: 'B16', edit: 'base has no contract; one supplied', input: { contract: {} }, baseContract: null, refused: 'A1 added, A2 added, I1 added, X1 added' },
]

describe('bounds through task_amend (design D2, rows B1–B17)', () => {
  const checkBounds = async (id: string) => {
    const row = BOUNDS.find(entry => entry.id === id)!
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN), row.baseContract === null ? null : BASE)
    const input = {
      direction: 'Build it', rationale: `row ${row.id}`,
      ...(row.input.contract ? { contract: contractText(row.input.contract) } : {}),
      ...(row.input.acceptance !== undefined ? { acceptance: row.input.acceptance } : {}),
    }
    if (row.refused === null) {
      const before = h.service.store.get(task.id)!
      const next = await h.amendOk('lead', task.id, input)
      expect(next.revision).toBe(2)
      if (!row.input.contract) expect(next.contractHash ?? null).toBe(before.contractHash ?? null)
      // Published: the store holds the row's contract (else the base's, carried forward) and its edit, not merely a new revision.
      h.expectStored(task.id, 2, {
        contract: row.input.contract ?? {}, direction: input.direction,
        ...(row.input.acceptance !== undefined ? { acceptance: row.input.acceptance.trim() } : {}),
        author: { kind: 'agent', sessionId: 'lead' }, rationale: input.rationale, returned: next,
      })
    } else {
      await h.expectRefused('lead', task.id, input, `it changed: ${row.refused}.`)
    }
  }
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Contract omitted
  test('B1: direction only, no contract', () => checkBounds('B1'))
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Scope widened
  test('B2: Scope adds t/**', () => checkBounds('B2'))
  test('B3: Scope removes s/**, adds u/**', () => checkBounds('B3'))
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Verification clause edited
  test('B4: V2 text changed', () => checkBounds('B4'))
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Verification clause added
  test('B5: V3 added', () => checkBounds('B5'))
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Verification clause removed
  test('B6: V2 removed', () => checkBounds('B6'))
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Acceptance clause edited
  test('B7: A1 text changed', () => checkBounds('B7'))
  test('B8: A3 added', () => checkBounds('B8'))
  test('B9: I1 removed', () => checkBounds('B9'))
  test('B10: X2 added', () => checkBounds('B10'))
  test('B11: X1 removed', () => checkBounds('B11'))
  test('B12: A1 and A2 swapped', () => checkBounds('B12'))
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Task acceptance criteria changed
  test('B13: acceptance text ok2', () => checkBounds('B13'))
  test('B14: acceptance text "  ok  "', () => checkBounds('B14'))
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Every violation named
  test('B15: A1 edited, V2 removed, X2 added', () => checkBounds('B15'))
  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Contract added to a task without one
  test('B16: base has no contract; one supplied', () => checkBounds('B16'))

  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Notify with an in-bounds publication
  test('B17: notify sends one notice from Lead, refuses prepared handoff_id, and turns an open handoff stale', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    h.claimedByDev(task)
    const { handoff } = await h.service.handoffs.request(h.bench.agent('cl'), task.id, {
      baseRevision: 1, rationale: 'Edit A1', contract: contractText({ a: ['- A1: Lists all tasks', '- A2: Shows owners'] }),
      notify: true, requestKey: 'b17-handoff',
    })
    // Prepared-publication path remains owner-or-human only; handoff stays open.
    await h.expectRefused('lead', task.id, { handoff_id: handoff.id }, /Only the task's owner or the human can publish a prepared revision/)
    expect(h.service.handoffs.store.get(handoff.id)!.state).toBe('open')

    // Ordinary in-bounds Lead amendment publishes rev 2, notifies holder dev once, and turns the open handoff stale.
    const next = await h.amendOk('lead', task.id, { contract: contractText({ s: ['- s/**', '- t/**'] }), rationale: 'Widen scope', notify: true })
    expect(next.revision).toBe(2)
    // The revision the notice announces and the handoff goes stale on carries the widened Scope, and changes nothing else.
    h.expectStored(task.id, 2, { contract: { s: ['- s/**', '- t/**'] }, author: { kind: 'agent', sessionId: 'lead' }, rationale: 'Widen scope', returned: next })
    expect(h.notices(task.id)).toMatchObject([{ toId: 'dev', fromSession: 'lead', revisionNotice: { revision: 2 } }])

    const afterHandoff = h.service.handoffs.store.get(handoff.id)!
    expect(afterHandoff.state).toBe('stale')
    const staleEvent = h.service.handoffs.store.events(handoff.id).at(-1)!
    expect(staleEvent).toMatchObject({ from: 'open', to: 'stale', revision: 2, reason: 'revision 2 was published' })
    const wakeups = h.bench.db.db.prepare('SELECT message_id FROM team_task_handoff_wakeups WHERE handoff_id = ?').all(handoff.id) as Array<{ message_id: string }>
    expect(wakeups).toHaveLength(1)
    expect(h.bench.mail.get(wakeups[0]!.message_id)).toMatchObject({ toKind: 'session', toId: 'cl' })
    const assoc = h.bench.db.db.prepare('SELECT handoff_id FROM team_task_revisions WHERE task_id = ? AND revision = 2').get(task.id) as { handoff_id: string | null }
    expect(assoc.handoff_id).toBeNull()
  })

  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Invariant added
  test('an added invariant is refused naming it', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    await h.expectRefused('lead', task.id, { contract: contractText({ i: [...BASE_PARTS.i, '- I4: Stays'] }), rationale: 'r' }, 'it changed: I4 added.')
  })

  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Excluded clause added or removed
  test('an added or removed excluded clause is refused naming it', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    await h.expectRefused('lead', task.id, { contract: contractText({ x: [...BASE_PARTS.x, '- X3: No CLI'] }), rationale: 'r' }, 'X3 added')
    await h.expectRefused('lead', task.id, { contract: contractText({ x: [] }), rationale: 'r' }, 'X1 removed')
  })

  test('every Lead bounds refusal points to task_request_publication and the scoped decision_ask path', async () => {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    const env = await h.expectRefused('lead', task.id, { contract: contractText({ i: [] }), rationale: 'r' }, /Prepare it with task_request_publication for human review/)
    expect(env.content[0]!.text).toContain('publication_handoff_id')
    expect(env.content[0]!.text).toContain('persisted plan-change task')
    expect(env.content[0]!.text).toContain('fix and correction tasks')
  })
})

describe('stale (design D3, rows S1–S3)', () => {
  /** The human's revision in S1: the base with A1 changed. */
  const HUMAN = { a: ['- A1: Lists every task', '- A2: Shows owners'] }
  /** The Lead's edit throughout S1 and S2: Scope widened, notified to the holder. */
  const LEAD_EDIT = { contract: contractText({ s: ['- s/**', '- t/**'] }), rationale: 'Widen', notify: true }

  /**
   * S1's attempt: dev holds the task, and the human publishes `HUMAN` (with
   * `notify: true`) in the seam between the Lead's checks and its write while
   * the Lead's notified Scope edit is in flight. With a claimed recipient and
   * `notify: true` the refusal's "only the human's revision and its side
   * effects; no Lead notice" is an observable outcome, not an empty fixture.
   */
  async function staleAttempt() {
    const task = h.kawaiTask(await h.approvedPlan(LEAD_PLAN))
    h.claimedByDev(task)
    h.setSeam(async () => {
      h.setSeam(undefined)
      await h.service.publish(h.bench.human, task.id, { contract: contractText(HUMAN), notify: true })
    })
    const before = { revisions: h.revisions(task.id), published: h.published }
    const env = await h.amendRaw('lead', task.id, LEAD_EDIT)
    return { task, env, before }
  }

  /** The stale refusal in the same tool envelope as every refusal, leaving only the human's revision 2 and its side effects. */
  function expectStaleRefusal({ task, env, before }: Awaited<ReturnType<typeof staleAttempt>>) {
    expect(Object.keys(env).sort()).toEqual(['content', 'isError'])
    expect(env.isError).toBe(true)
    expect(env.content).toHaveLength(1)
    expect(env.content[0]!.text).toMatch(/^Stale: revision 2 was published since revision 1, which this Lead publication was checked against; nothing was published/)
    // Only the human's revision and its side effects: dev holds the human's notice and nothing from the Lead, and only the human's was announced.
    expect({ revisions: h.revisions(task.id), published: h.published }).toEqual({ revisions: before.revisions + 1, published: before.published + 1 })
    const sent = h.notices(task.id)
    expect(sent).toHaveLength(1)
    expect(sent).toMatchObject([{ toId: 'dev', fromSession: null, revisionNotice: { revision: 2 } }])
    // Revision 2 is the human's whole contract; the Lead's Scope is not in it.
    h.expectStored(task.id, 2, { contract: HUMAN, author: { kind: 'human', sessionId: null } })
  }

  // @covers: task-revision-publication › A Lead publication pins its base revision › Human publishes first
  test('S1: a publication landing between the Lead\'s check and write refuses it as stale, and keeps the newer A1', async () => {
    expectStaleRefusal(await staleAttempt())
  })

  // @covers: task-revision-publication › A Lead publication pins its base revision › Retry on the new base
  test('S2: the retry with the newer A1 publishes the next revision', async () => {
    const attempt = await staleAttempt()
    expectStaleRefusal(attempt) // the refusal S2's retry follows
    const { task } = attempt

    // The same text again would edit the human's A1: the bounds refuse it and write nothing.
    await h.expectRefused('lead', task.id, LEAD_EDIT, 'it changed: A1 edited.')

    // Retried on the human's A1: the same Scope edit lands as the next revision.
    const next = await h.amendOk('lead', task.id, { ...LEAD_EDIT, contract: contractText({ ...HUMAN, s: ['- s/**', '- t/**'] }) })
    expect(next.revision).toBe(3)
    h.expectStored(task.id, 3, {
      contract: { ...HUMAN, s: ['- s/**', '- t/**'] }, author: { kind: 'agent', sessionId: 'lead' }, rationale: 'Widen', returned: next,
    })
    // Dev has only the human's rev 2 notice and the Lead's retry rev 3 notice; neither refused attempt sent one.
    const sent = h.notices(task.id)
    expect(sent).toHaveLength(2)
    expect(sent).toMatchObject([
      { toId: 'dev', fromSession: null, revisionNotice: { revision: 2 } },
      { toId: 'dev', fromSession: 'lead', revisionNotice: { revision: 3 } },
    ])
  })

  test('S3: an owner publication carries no base pin', async () => {
    const task = await h.service.create(h.bench.agent('lead'), { title: 'own', direction: 'Build' })
    h.setSeam(() => { throw new Error('the seam runs only for Lead publications') })
    const announced: number[] = []
    h.service.onRevisionPublished(event => announced.push(event.revision))
    // A human publication lands between the owner's read and its write. The
    // owner's path awaits nothing there, so a competing publication can only
    // land in that window by re-entering the store's write call: the double
    // publishes the human's revision through the store, once, inside the
    // owner's own write.
    const original = h.service.store.publish.bind(h.service.store)
    let competing = 0
    h.service.store.publish = (id, input, author, now) => {
      if (author.kind === 'agent' && author.sessionId === 'lead') {
        expect(id).toBe(task.id)
        expect(input.direction).toBe('Owner edit')
        competing++
        expect(original(id, { direction: 'Human edit', notify: false }, { kind: 'human', sessionId: null })).toMatchObject({ replay: false, revision: { revision: 2 } })
      }
      return original(id, input, author, now)
    }
    try {
      // No stale refusal: the owner publishes on top of the human's revision.
      expect((await h.amendOk('lead', task.id, { direction: 'Owner edit' })).revision).toBe(3)
    } finally {
      h.service.store.publish = original
    }
    expect(competing).toBe(1)
    // Both publications landed, each as the next revision of its own, and the owner's was announced.
    expect(h.service.store.revisions(task.id).map(row => [row.revision, row.direction, row.author])).toEqual([
      [1, 'Build', { kind: 'agent', sessionId: 'lead' }],
      [2, 'Human edit', { kind: 'human', sessionId: null }],
      [3, 'Owner edit', { kind: 'agent', sessionId: 'lead' }],
    ])
    expect(h.service.store.get(task.id)).toMatchObject({ revision: 3, direction: 'Owner edit' })
    expect(announced).toContain(3)
  })
})

test('the task_amend description teaches ordinary Lead bounds and keeps handoff_id owner-only (design D6)', () => {
  expect(taskDescriptions.task_amend).toContain("On an open plan's task Kawai created, the plan's Lead role may make an ordinary amendment too, with a rationale: direction, Scope, and Verification text or new Verification clauses only; anything else goes through task_request_publication.")
  expect(taskDescriptions.task_amend).toContain('With handoff_id (and only task_id beside it) publishes that prepared revision as it was requested (its owner only).')
})
