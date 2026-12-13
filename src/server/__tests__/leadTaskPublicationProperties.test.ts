// Property P2 (rights isolation) over the R-table axes through the production
// task_amend tool and the existing human publish action (plan-lead-task-publication
// design, "Acceptance oracles"), plus summary rows Y1–Y5 in Task 3.1.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { DecisionStore } from '../plans/decisions/decisionStore'
import { createMailboxServer } from '../team/mailboxTools'
import { TaskConnections } from '../team/taskConnections'
import { TaskService } from '../team/TaskService'
import { TeamMailbox } from '../team/TeamMailbox'
import { parseContract } from '../../shared/implementationContract'
import type { TeamTask } from '../../shared/teamTasks'
import { mulberry32 } from '../../shared/__tests__/contractFixtures'
import { contractText } from '../../shared/__tests__/leadPublicationFixtures'
import { planInput } from '../../shared/__tests__/planFixtures'
import { propertyCases } from './helpers/propertyCases'
import { createPlanBench, createPlanWorld, sessionRow, writeGroup, type PlanBench, type PlanWorld } from './planHarness'

type ToolEnvelope = { isError?: boolean; content: Array<{ type: string; text: string }> }
type RegisteredTool = { handler: (args: unknown, extra: unknown) => Promise<ToolEnvelope> }

let world: PlanWorld
let bench: PlanBench
let service: TaskService
let mailbox: TeamMailbox
let ws: TaskConnections
let wsReplies: Array<Record<string, unknown>>
let servers: Array<{ close: () => Promise<void> }>
let mcpHandlers: Map<string, RegisteredTool['handler']>
let serial = 0

const LEAD_PLAN = {
  roles: [...(planInput().roles as unknown[]), { group: 'leads', profiles: ['opus'] }, { group: 'senior-devs', profiles: ['opus'] }],
  leadGroup: 'leads',
}
const CL_PLAN = { roles: [...(planInput().roles as unknown[]), { group: 'change-leads', profiles: ['opus'] }], leadGroup: 'change-leads' }
const BASE = contractText()

beforeAll(async () => {
  world = await createPlanWorld('kawai-lead-pub-props-')
  writeGroup(world, 'leads', '---\ncanCreatePlans: true\ncanCreateTasks: true\n---\nLead.')
  writeGroup(world, 'change-leads', '---\ncanCreateTasks: true\n---\nCoordinate.')
  writeGroup(world, 'senior-devs', 'Senior.')
})
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))

beforeEach(() => {
  bench = createPlanBench(world, {}, { database: 'template' })
  bench.records.set('cl', sessionRow('cl', 'change-leads', world.repo))
  bench.records.set('senior', sessionRow('senior', 'senior-devs', world.repo))
  servers = []
  mcpHandlers = new Map()
  wsReplies = []
  service = new TaskService(bench.tasks, { getSession: id => bench.records.get(id), homeDir: world.home, plans: bench.plans })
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

async function amendTool(session: string, taskId: string, input: Record<string, unknown>): Promise<ToolEnvelope> {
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

// P2 (rights isolation): across seeded combinations of the R-table axes, an
// in-bounds edit is published iff the axes match R1, R2, R11, or R13.
const P2_SEED = 0x1ead2
const P2_CASES = 64
type Axes = {
  creator: 'kawai' | 'human' | 'agent-lead' | 'agent-other'
  link: 'change' | 'fix' | 'correction' | 'none'
  state: 'open' | 'completed' | 'cancelled'
  lead: 'leads' | 'change-leads' | null
  caller: 'lead' | 'cl' | 'senior' | 'human'
  rationale: boolean
}
const CALLER_GROUP = { lead: 'leads', cl: 'change-leads', senior: 'senior-devs' } as const

function drawAxes(rand: () => number): Axes {
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!
  return {
    creator: pick(['kawai', 'kawai', 'kawai', 'human', 'agent-lead', 'agent-other'] as const),
    link: pick(['change', 'change', 'fix', 'correction', 'none'] as const),
    state: pick(['open', 'open', 'open', 'completed', 'cancelled'] as const),
    lead: pick(['leads', 'leads', 'change-leads', null] as const),
    caller: pick(['lead', 'lead', 'cl', 'senior', 'human'] as const),
    rationale: rand() < 0.8,
  }
}

/** Reference outcome from the R-table (R1–R13) and the human publish action's rationale check. */
function allowed(axes: Axes): boolean {
  if (axes.caller === 'human') return axes.rationale
  if (axes.creator === 'agent-lead') return axes.caller === 'lead'
  if (axes.creator === 'agent-other') return false
  if (axes.creator === 'human') return false
  return axes.link !== 'none' && axes.lead !== null && axes.lead === CALLER_GROUP[axes.caller] && axes.state === 'open' && axes.rationale
}

async function observe(axes: Axes): Promise<boolean> {
  const content = axes.lead === null ? {} : axes.lead === 'leads' ? LEAD_PLAN : CL_PLAN
  const planId = await approvedPlan(content)
  let task: TeamTask
  if (axes.creator === 'human') {
    task = await service.create(bench.human, {
      title: 'api', direction: 'Build', contract: BASE,
      ...(axes.link === 'change' ? { plan_id: planId, plan_change: 'api' } : {}),
    })
  } else if (axes.creator === 'agent-lead' || axes.creator === 'agent-other') {
    const owner = axes.creator === 'agent-lead' ? 'lead' : 'lead2'
    task = await service.create(bench.agent(owner), {
      title: 'api', direction: 'Build', contract: BASE,
      ...(axes.link === 'change' ? { plan_id: planId, plan_change: 'api' } : {}),
    })
  } else {
    task = bench.tasks.create({
      teamId: world.team.teamId, title: 'api task', direction: 'Build', acceptance: 'ok',
      creator: { kind: 'system', sessionId: null }, planId: axes.link === 'change' ? planId : null,
      planChange: axes.link === 'change' ? 'api' : null, contract: parseContract(BASE).contract,
    })
  }
  if (axes.link === 'fix' || axes.link === 'correction') {
    new DecisionStore(bench.db.db).insertFixTask({
      taskId: task.id, teamId: world.team.teamId, planId,
      sourceKind: axes.link === 'fix' ? 'override' : 'promotion', sourceId: `d-${task.id}`,
    })
  }
  if (axes.state !== 'open') bench.plans.setLifecycle(planId, axes.state)
  const before = service.store.revisions(task.id).length
  if (axes.caller === 'human') {
    await ws.handle({ send: (message: Record<string, unknown>) => wsReplies.push(message) } as never, {
      type: 'team-task-publish', teamPath: world.repo, requestId: `p2-${++serial}`, taskId: task.id,
      direction: 'Changed', ...(task.acceptance !== null ? { acceptance: task.acceptance } : {}), rationale: axes.rationale ? 'why' : '',
      baseRevision: task.revision, requestKey: `p2-key-${serial}`, notify: false,
    })
  } else {
    await amendTool(axes.caller, task.id, { direction: 'Changed', ...(axes.rationale ? { rationale: 'why' } : {}) })
  }
  return service.store.revisions(task.id).length > before
}

function mismatches(cases: Array<{ axes: Axes; written: boolean }>) {
  return cases.filter(({ axes, written }) => written !== allowed(axes))
}

describe(`P2: rights isolation, seed ${P2_SEED.toString(16)}, ${P2_CASES} cases`, () => {
  const draw = () => {
    const rand = mulberry32(P2_SEED)
    return Array.from({ length: propertyCases(P2_CASES) }, () => drawAxes(rand))
  }

  test('an in-bounds edit is published iff the axes match R1, R2, R11, or R13', async () => {
    const cases: Array<{ axes: Axes; written: boolean }> = []
    for (const axes of draw()) cases.push({ axes, written: await observe(axes) })
    expect(mismatches(cases)).toEqual([])
    expect(cases.some(entry => entry.written)).toBe(true)
    expect(cases.some(entry => !entry.written)).toBe(true)
  })

  test('negative control: an always-allow decider fails the property', () => {
    expect(mismatches(draw().map(axes => ({ axes, written: true }))).length).toBeGreaterThan(0)
  })
})
