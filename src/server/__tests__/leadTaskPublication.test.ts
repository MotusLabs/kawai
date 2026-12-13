// The plan Lead's publication right through the production task_amend tool
// (plan-lead-task-publication design, "Acceptance oracles"): rights rows
// R1–R13 (R1 & R3 also through SessionMailbox composition, R13 through the
// existing human publish action), bounds rows B1–B17 (hazard M1: the same
// bounds as the pure table, over a real TaskService and store, plus the B17
// handoff regression), and stale rows S1–S3 with a deterministic seam.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import type { ChatAgentDriver } from '../chat/provider/driver'
import { NULL_OWNERSHIP } from '../plans/execution/executionOwnership'
import { DecisionStore } from '../plans/decisions/decisionStore'
import { createMailboxServer } from '../team/mailboxTools'
import { SessionMailbox } from '../team/sessionMailbox'
import { SessionTeams } from '../team/sessionTeams'
import { TaskConnections } from '../team/taskConnections'
import { TaskService } from '../team/TaskService'
import { taskDescriptions } from '../team/taskTools'
import { TeamMailbox } from '../team/TeamMailbox'
import { parseContract } from '../../shared/implementationContract'
import type { TeamTask } from '../../shared/teamTasks'
import { BASE_PARTS, contractText } from '../../shared/__tests__/leadPublicationFixtures'
import { planInput } from '../../shared/__tests__/planFixtures'
import { createPlanBench, createPlanWorld, sessionRow, writeGroup, type PlanBench, type PlanWorld } from './planHarness'

type ToolEnvelope = { isError?: boolean; content: Array<{ type: string; text: string }> }
type RegisteredTool = { handler: (args: unknown, extra: unknown) => Promise<ToolEnvelope> }

let world: PlanWorld
let bench: PlanBench
let service: TaskService
let mailbox: TeamMailbox
let ws: TaskConnections
let wsReplies: Array<Record<string, unknown>>
let seam: ((taskId: string) => void | Promise<void>) | undefined
let published: number
let servers: Array<{ close: () => Promise<void> }>
let mcpHandlers: Map<string, RegisteredTool['handler']>
let serial = 0

const LEAD_PLAN = {
  roles: [...(planInput().roles as unknown[]), { group: 'leads', profiles: ['opus'] }, { group: 'senior-devs', profiles: ['opus'] }],
  leadGroup: 'leads',
}
const CL_PLAN = { roles: [...(planInput().roles as unknown[]), { group: 'change-leads', profiles: ['opus'] }], leadGroup: 'change-leads' }

beforeAll(async () => {
  world = await createPlanWorld('kawai-lead-publication-')
  writeGroup(world, 'leads', '---\ncanCreatePlans: true\ncanCreateTasks: true\n---\nLead.')
  writeGroup(world, 'change-leads', '---\ncanCreateTasks: true\n---\nCoordinate.')
  writeGroup(world, 'senior-devs', 'Senior.')
})
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))

beforeEach(() => {
  bench = createPlanBench(world, {}, { database: 'template' })
  bench.records.set('cl', sessionRow('cl', 'change-leads', world.repo))
  bench.records.set('senior', sessionRow('senior', 'senior-devs', world.repo))
  seam = undefined
  published = 0
  servers = []
  mcpHandlers = new Map()
  wsReplies = []
  service = new TaskService(bench.tasks, {
    getSession: id => bench.records.get(id), homeDir: world.home, plans: bench.plans,
    leadWriteSeam: taskId => seam?.(taskId),
  })
  service.onRevisionPublished(() => { published++ })
  mailbox = new TeamMailbox(bench.mail, { getSession: id => bench.records.get(id), homeDir: world.home, tasks: bench.tasks })
  ws = new TaskConnections({
    teamScopes: { resolve: async (teamPath: string) => (teamPath === world.repo ? world.team : null) },
    tasks: service,
    directory: { list: () => [] },
  } as never)
})
afterEach(async () => {
  for (const server of servers) await server.close()
  bench.assignmentStore.close()
  bench.db.close()
})

async function approvedPlan(content: Record<string, unknown>): Promise<string> {
  const { planId, revision } = await bench.draftInReview(content)
  const approved = await bench.approve(planId, revision)
  if (!approved.ok) throw new Error(approved.message)
  return planId
}

const BASE = contractText()

/** A task Kawai created: linked to change `api` of `planId`, or unlinked (a fix/correction task's shape). */
function kawaiTask(planId: string | null, contract: string | null = BASE): TeamTask {
  return bench.tasks.create({
    teamId: world.team.teamId, title: 'api task', direction: 'Build', acceptance: 'ok',
    creator: { kind: 'system', sessionId: null }, planId, planChange: planId ? 'api' : null,
    contract: contract ? parseContract(contract).contract : null,
  })
}

async function amendRaw(session: string, taskId: string, input: Record<string, unknown>): Promise<ToolEnvelope> {
  let handler = mcpHandlers.get(session)
  if (!handler) {
    const server = await createMailboxServer(mailbox, session, { tasks: service })
    const instance = server.instance as unknown as { close: () => Promise<void>; _registeredTools: Record<string, RegisteredTool> }
    servers.push(instance)
    handler = instance._registeredTools.task_amend!.handler
    mcpHandlers.set(session, handler)
  }
  return handler({ task_id: taskId, ...input }, {})
}

async function amendOk(session: string, taskId: string, input: Record<string, unknown>): Promise<TeamTask> {
  const envelope = await amendRaw(session, taskId, input)
  expect(envelope.isError).toBeUndefined()
  expect(envelope.content).toHaveLength(1)
  expect(envelope.content[0]!.type).toBe('text')
  return JSON.parse(envelope.content[0]!.text) as TeamTask
}

/** Drive the existing human publish action (`team-task-publish`) through TaskConnections. */
async function humanPublish(taskId: string, input: {
  direction?: string; acceptance?: string | null; contract?: string; rationale: string; baseRevision: number
}): Promise<{ error?: string; revision?: number; task?: TeamTask }> {
  const task = service.store.get(taskId)!
  const acceptance = input.acceptance !== undefined ? input.acceptance : task.acceptance
  await ws.handle({ send: (message: Record<string, unknown>) => wsReplies.push(message) } as never, {
    type: 'team-task-publish', teamPath: world.repo, requestId: `req-${++serial}`, taskId,
    direction: input.direction ?? task.direction, ...(acceptance !== null ? { acceptance } : {}),
    ...(input.contract !== undefined ? { contract: input.contract } : {}),
    rationale: input.rationale, baseRevision: input.baseRevision, requestKey: `pub-${serial}`, notify: false,
  })
  const reply = wsReplies.at(-1)!
  expect(reply.type).toBe('team-task-result')
  return reply as { error?: string; revision?: number; task?: TeamTask }
}

const revisions = (taskId: string) => service.store.revisions(taskId).length
const notices = (taskId: string) => bench.mail.forTask(taskId).filter(message => message.tags.includes('task-revision'))

/** Every refusal asserts the same MCP tool error envelope as R3 and zero writes (revision, notice, fact). */
async function expectRefused(session: string, taskId: string, input: Record<string, unknown>, text: string | RegExp): Promise<ToolEnvelope> {
  const before = { revisions: revisions(taskId), notices: notices(taskId).length, published }
  const envelope = await amendRaw(session, taskId, input)
  expect(Object.keys(envelope).sort()).toEqual(['content', 'isError'])
  expect(envelope.isError).toBe(true)
  expect(envelope.content).toHaveLength(1)
  expect(envelope.content[0]!.type).toBe('text')
  expect(envelope.content[0]!.text).toMatch(text)
  expect({ revisions: revisions(taskId), notices: notices(taskId).length, published }).toEqual(before)
  return envelope
}

const OWNER_OR_HUMAN = /Only the task's owner or the human can amend its direction/

describe('rights (design D1, rows R1–R13)', () => {
  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Lead publishes a change task's revision
  // @covers: team-tasks › Only the creator or the human amends direction › Lead role amends Kawai's plan task
  test('R1: the Lead role publishes a Kawai change task of its open plan', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    const next = await amendOk('lead', task.id, { direction: 'Build it twice', rationale: 'Clarify' })
    expect(next.revision).toBe(2)
    expect(service.store.revisions(task.id).at(-1)).toMatchObject({ revision: 2, direction: 'Build it twice', author: { kind: 'agent', sessionId: 'lead' } })
    expect(published).toBe(1)
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Lead publishes a fix task's revision
  test('R2: the Lead role publishes a fix or correction task of its plan', async () => {
    const planId = await approvedPlan(LEAD_PLAN)
    for (const sourceKind of ['override', 'promotion'] as const) {
      const task = kawaiTask(null, null)
      new DecisionStore(bench.db.db).insertFixTask({
        taskId: task.id, teamId: world.team.teamId, planId, sourceKind, sourceId: `source-${sourceKind}`,
      })
      const next = await amendOk('lead', task.id, { direction: `Fix ${sourceKind}`, rationale: `Scope ${sourceKind}` })
      expect(next.revision).toBe(2)
      expect(service.store.revisions(task.id).at(-1)).toMatchObject({ revision: 2, author: { kind: 'agent', sessionId: 'lead' } })
    }
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Group outside the Lead role
  test('R3: a role of the plan (senior-devs) that is not its Lead role is refused', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    await expectRefused('senior', task.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
  })

  test('R1 and R3 through production SessionMailbox composition', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    const teams = new SessionTeams({ homeDir: world.home })
    for (const id of ['lead', 'senior']) await teams.track(id, bench.records.get(id)!.projectPath)
    const runtime = new SessionMailbox(bench.db.db, {
      ownership: NULL_OWNERSHIP, onTaskResultWrite: () => {},
      teams, records: () => bench.records.values(), getRecord: id => bench.records.get(id), available: record => !record.archivedAt,
      getDriver: () => ({ getPendingRequests: () => [], deliver: () => {} }) as unknown as ChatAgentDriver,
      prepare: async () => {}, restore: () => {}, watchReceipt: () => {}, archive: () => ({ ok: true }), hasLiveWorkers: () => false,
      hasRunningBackgroundTasks: () => false, transcriptFor: () => null, homeDir: world.home, onError: error => { throw error },
    })
    try {
      const call = async (session: string, args: Record<string, unknown>) => {
        const server = await createMailboxServer(runtime.mailbox, session, { tasks: runtime.tasks })
        const instance = server.instance as unknown as { close: () => Promise<void>; _registeredTools: Record<string, RegisteredTool> }
        servers.push(instance)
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
    const task = kawaiTask(await approvedPlan({}))
    await expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Lead role of another plan
  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Lead role read at call time
  test('R5: the Lead role of another plan is refused, and Lead role changes take effect at call time', async () => {
    const planP = await approvedPlan(LEAD_PLAN)
    const taskQ = kawaiTask(await approvedPlan(CL_PLAN))
    await expectRefused('lead', taskQ.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
    expect((await amendOk('cl', taskQ.id, { direction: 'x', rationale: 'y' })).revision).toBe(2)

    // Transition from R1: approve a new revision of P naming change-leads as Lead, then retry as lead.
    const taskP = kawaiTask(planP)
    expect((await amendOk('lead', taskP.id, { direction: 'Before change', rationale: 'r1' })).revision).toBe(2)
    const draft = bench.plans.getDraft(planP, 'lead')!
    const saved = await bench.service.saveDraft(bench.agent('lead'), { plan_id: planP, content: planInput(CL_PLAN), expected_draft_hash: draft.contentHash })
    if (!saved.ok) throw new Error(saved.message)
    const submitted = await bench.service.submit(bench.agent('lead'), { plan_id: planP })
    if (!submitted.ok) throw new Error(submitted.message)
    const approved = await bench.approve(planP, submitted.revision.revision)
    if (!approved.ok) throw new Error(approved.message)
    await expectRefused('lead', taskP.id, { direction: 'After change', rationale: 'r2' }, OWNER_OR_HUMAN)
    expect((await amendOk('cl', taskP.id, { direction: 'New lead', rationale: 'r2' })).revision).toBe(3)
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Closed plan
  test('R6: a completed plan refuses its Lead naming the state', async () => {
    const planId = await approvedPlan(LEAD_PLAN)
    const task = kawaiTask(planId)
    bench.plans.setLifecycle(planId, 'completed')
    await expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, /is completed; the Lead role publishes only the tasks of an open plan/)
  })

  test('R7: a cancelled plan refuses its Lead naming the state', async () => {
    const planId = await approvedPlan(LEAD_PLAN)
    const task = kawaiTask(planId)
    bench.plans.setLifecycle(planId, 'cancelled')
    await expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, /is cancelled/)
  })

  // @covers: team-tasks › Only the creator or the human amends direction › Lead role cannot amend the human's task
  test('R8: a human-created task linked to the plan is refused', async () => {
    const planId = await approvedPlan(LEAD_PLAN)
    const task = await service.create(bench.human, { title: 'api', direction: 'Build', plan_id: planId, plan_change: 'api' })
    await expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
  })

  test('R9: a Kawai task with no plan link and no fix row is refused', async () => {
    await approvedPlan(LEAD_PLAN)
    const task = kawaiTask(null)
    await expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, OWNER_OR_HUMAN)
  })

  test('R10: another agent\'s plan task stays its owner\'s', async () => {
    const planId = await approvedPlan(LEAD_PLAN)
    const task = await service.create(bench.agent('lead2'), { title: 'api', direction: 'Build', plan_id: planId, plan_change: 'api' })
    await expectRefused('lead', task.id, { direction: 'x', rationale: 'y' }, /the owner \(lead2\)/)
  })

  test('R11: the owner keeps its unbounded right, without a rationale', async () => {
    const planId = await approvedPlan(LEAD_PLAN)
    const task = await service.create(bench.agent('lead'), { title: 'api', direction: 'Build', plan_id: planId, plan_change: 'api', contract: BASE })
    const edited = contractText({ a: ['- A1: Lists all tasks', '- A2: Shows owners'] })
    expect((await amendOk('lead', task.id, { contract: edited })).revision).toBe(2)
  })

  // @covers: task-revision-publication › The plan's Lead role publishes Kawai's plan tasks › Rationale required
  test('R12: a Lead publication without a rationale is refused', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    await expectRefused('lead', task.id, { direction: 'x' }, /needs a rationale/)
    await expectRefused('lead', task.id, { direction: 'x', rationale: '   ' }, /needs a rationale/)
  })

  test('R13: the human publishes a Kawai task beyond the Lead bounds through the human publish action', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    const reply = await humanPublish(task.id, {
      contract: contractText({ a: ['- A1: Other', '- A2: Shows owners'] }), rationale: 'Human update', baseRevision: 1,
    })
    expect(reply.error).toBeUndefined()
    expect(reply.revision).toBe(2)
    expect(service.store.get(task.id)!.contract!.acceptance[0]).toEqual({ id: 'A1', text: 'Other' })
  })

  test('Kawai creates initial revisions and cannot amend them (I2)', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    await expect(service.publish({ kind: 'system', team: world.team, origin: { kind: 'execution', executionId: 'exec-1' } }, task.id, { direction: 'System edit', rationale: 'r' })).rejects.toThrow(/Kawai never publishes/)
    expect(revisions(task.id)).toBe(1)
  })
})

/** The developer claims the task's instruction, so a notice goes to it. */
function claimedByDev(task: TeamTask) {
  const { assignment } = bench.assignmentStore.insert({
    teamId: world.team.teamId, taskId: task.id, requestKey: 'assign-1', targetKind: 'session',
    targetId: 'dev', role: 'middle-devs', instruction: 'Build it', creator: { kind: 'system', sessionId: null },
  })
  const instruction = bench.mail.enqueue({
    teamId: world.team.teamId, toKind: 'session', toId: 'dev', fromSession: null, fromGroup: null,
    originPath: world.repo, body: 'Build it', taskId: task.id,
  })
  bench.assignmentStore.setMessage(assignment.id, instruction.id)
  bench.mail.claim(instruction.id, 'dev')
}

type Parts = Parameters<typeof contractText>[0]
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
    const task = kawaiTask(await approvedPlan(LEAD_PLAN), row.baseContract === null ? null : BASE)
    const input = {
      direction: 'Build it', rationale: `row ${row.id}`,
      ...(row.input.contract ? { contract: contractText(row.input.contract) } : {}),
      ...(row.input.acceptance !== undefined ? { acceptance: row.input.acceptance } : {}),
    }
    if (row.refused === null) {
      const before = service.store.get(task.id)!
      const next = await amendOk('lead', task.id, input)
      expect(next.revision).toBe(2)
      if (!row.input.contract) expect(next.contractHash ?? null).toBe(before.contractHash ?? null)
    } else {
      await expectRefused('lead', task.id, input, `it changed: ${row.refused}.`)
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
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    claimedByDev(task)
    const { handoff } = await service.handoffs.request(bench.agent('cl'), task.id, {
      baseRevision: 1, rationale: 'Edit A1', contract: contractText({ a: ['- A1: Lists all tasks', '- A2: Shows owners'] }),
      notify: true, requestKey: 'b17-handoff',
    })
    // Prepared-publication path remains owner-or-human only; handoff stays open.
    await expectRefused('lead', task.id, { handoff_id: handoff.id }, /Only the task's owner or the human can publish a prepared revision/)
    expect(service.handoffs.store.get(handoff.id)!.state).toBe('open')

    // Ordinary in-bounds Lead amendment publishes rev 2, notifies holder dev once, and turns the open handoff stale.
    const next = await amendOk('lead', task.id, { contract: contractText({ s: ['- s/**', '- t/**'] }), rationale: 'Widen scope', notify: true })
    expect(next.revision).toBe(2)
    expect(notices(task.id)).toMatchObject([{ toId: 'dev', fromSession: 'lead', revisionNotice: { revision: 2 } }])

    const afterHandoff = service.handoffs.store.get(handoff.id)!
    expect(afterHandoff.state).toBe('stale')
    const staleEvent = service.handoffs.store.events(handoff.id).at(-1)!
    expect(staleEvent).toMatchObject({ from: 'open', to: 'stale', revision: 2, reason: 'revision 2 was published' })
    const wakeups = bench.db.db.prepare('SELECT message_id FROM team_task_handoff_wakeups WHERE handoff_id = ?').all(handoff.id) as Array<{ message_id: string }>
    expect(wakeups).toHaveLength(1)
    expect(bench.mail.get(wakeups[0]!.message_id)).toMatchObject({ toKind: 'session', toId: 'cl' })
    const assoc = bench.db.db.prepare('SELECT handoff_id FROM team_task_revisions WHERE task_id = ? AND revision = 2').get(task.id) as { handoff_id: string | null }
    expect(assoc.handoff_id).toBeNull()
  })

  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Invariant added
  test('an added invariant is refused naming it', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    await expectRefused('lead', task.id, { contract: contractText({ i: [...BASE_PARTS.i, '- I4: Stays'] }), rationale: 'r' }, 'it changed: I4 added.')
  })

  // @covers: task-revision-publication › Lead publications stay within the Lead bounds › Excluded clause added or removed
  test('an added or removed excluded clause is refused naming it', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    await expectRefused('lead', task.id, { contract: contractText({ x: [...BASE_PARTS.x, '- X3: No CLI'] }), rationale: 'r' }, 'X3 added')
    await expectRefused('lead', task.id, { contract: contractText({ x: [] }), rationale: 'r' }, 'X1 removed')
  })

  test('every Lead bounds refusal points to task_request_publication and the scoped decision_ask path', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    const env = await expectRefused('lead', task.id, { contract: contractText({ i: [] }), rationale: 'r' }, /Prepare it with task_request_publication for human review/)
    expect(env.content[0]!.text).toContain('publication_handoff_id')
    expect(env.content[0]!.text).toContain('persisted plan-change task')
    expect(env.content[0]!.text).toContain('fix and correction tasks')
  })
})

describe('stale (design D3, rows S1–S3)', () => {
  // @covers: task-revision-publication › A Lead publication pins its base revision › Human publishes first
  test('S1: a publication landing between the Lead\'s check and write refuses it as stale, and keeps the newer A1', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    const human = contractText({ a: ['- A1: Lists every task', '- A2: Shows owners'] })
    seam = async () => {
      seam = undefined
      await service.publish(bench.human, task.id, { contract: human })
    }
    const beforeNotices = notices(task.id).length
    const env = await amendRaw('lead', task.id, { contract: contractText({ s: ['- s/**', '- t/**'] }), rationale: 'Widen' })
    expect(Object.keys(env).sort()).toEqual(['content', 'isError'])
    expect(env.isError).toBe(true)
    expect(env.content[0]!.text).toMatch(/^Stale: revision 2 was published since revision 1, which this Lead publication was checked against; nothing was published/)
    expect(revisions(task.id)).toBe(2)
    expect(published).toBe(1) // only the human's revision 2 published
    expect(notices(task.id).length).toBe(beforeNotices)
    expect(service.store.get(task.id)!.contract!.acceptance[0]).toEqual({ id: 'A1', text: 'Lists every task' })
  })

  // @covers: task-revision-publication › A Lead publication pins its base revision › Retry on the new base
  test('S2: the retry with the newer A1 publishes the next revision', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN))
    const human = { a: ['- A1: Lists every task', '- A2: Shows owners'] }
    await service.publish(bench.human, task.id, { contract: contractText(human) })
    const next = await amendOk('lead', task.id, { contract: contractText({ ...human, s: ['- s/**', '- t/**'] }), rationale: 'Widen' })
    expect(next.revision).toBe(3)
  })

  test('S3: an owner publication carries no base pin', async () => {
    const task = await service.create(bench.agent('lead'), { title: 'own', direction: 'Build' })
    seam = () => { throw new Error('the seam runs only for Lead publications') }
    await service.publish(bench.human, task.id, { direction: 'Human edit' })
    expect((await amendOk('lead', task.id, { direction: 'Owner edit' })).revision).toBe(3)
  })
})

test('the task_amend description teaches ordinary Lead bounds and keeps handoff_id owner-only (design D6)', () => {
  expect(taskDescriptions.task_amend).toContain("On an open plan's task Kawai created, the plan's Lead role may make an ordinary amendment too, with a rationale: direction, Scope, and Verification text or new Verification clauses only; anything else goes through task_request_publication.")
  expect(taskDescriptions.task_amend).toContain('With handoff_id (and only task_id beside it) publishes that prepared revision as it was requested (its owner only).')
})
