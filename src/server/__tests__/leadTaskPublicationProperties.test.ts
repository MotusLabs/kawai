// Property P2 (rights isolation) over the R-table axes through the production
// task_amend tool and the existing human publish action, and durable morning
// summary rows Y1–Y5 over real task and plan stores (plan-lead-task-publication
// design, D5 & "Acceptance oracles").
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDatabase } from '../db'
import { DecisionStore } from '../plans/decisions/decisionStore'
import { ExecutionStore } from '../plans/execution/executionStore'
import { hashManifest } from '../plans/execution/manifestHash'
import { PlanStore } from '../plans/planStore'
import { ExecutionRevisionStore } from '../plans/revisionControl/executionRevisionStore'
import { StallAlertStore } from '../plans/supervision/stallAlertStore'
import { LeadRevisionReads } from '../team/leadRevisionRows'
import { createMailboxServer } from '../team/mailboxTools'
import { planSummaryRows, type PlanSummaryRowReads } from '../team/planAttention'
import { TaskConnections } from '../team/taskConnections'
import { TaskService } from '../team/TaskService'
import { TeamMailbox } from '../team/TeamMailbox'
import { morningSummary } from '../team/workspaceSummary'
import { parseContract } from '../../shared/implementationContract'
import { CI_FLOOR_CHECKS, FLOOR_VERSION, type AttemptManifest, type FloorMap } from '../../shared/planExecution'
import type { TeamTask } from '../../shared/teamTasks'
import { mulberry32 } from '../../shared/__tests__/contractFixtures'
import { contractText } from '../../shared/__tests__/leadPublicationFixtures'
import { planInput } from '../../shared/__tests__/planFixtures'
import { LEAD, PREPARED, publicationBench, QUESTION } from './helpers/decisionPublicationBench'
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

const summaryReads = (db: Database): PlanSummaryRowReads => ({
  plans: new PlanStore(db),
  executions: new ExecutionStore(db),
  decisions: new DecisionStore(db),
  alerts: new StallAlertStore(db),
  leadRevisions: new LeadRevisionReads(db),
})

const toSummary = (db: Database, teamId: string, since: string, now = '2026-10-20T12:00:00.000Z') =>
  morningSummary({
    now, sessions: [], messages: [], messageEvents: () => [], waiting: {}, turnEnds: [],
    nameOf: (id: string) => id, hasResult: () => false, results: [], outboundCounts: { allowed: 0, unknown: 0, violations: 0 },
    plans: planSummaryRows(summaryReads(db), teamId, since),
  })

describe('morning summary Lead publications (design D5, rows Y1–Y5)', () => {
  const kawaiTask = (planId: string, title = 'API change') => bench.tasks.create({
    teamId: world.team.teamId, title, direction: 'Build', acceptance: 'ok',
    creator: { kind: 'system', sessionId: null }, planId, planChange: 'api', contract: parseContract(BASE).contract,
  })

  test('Y1: Lead publication on a Kawai task appears in leadRevisions, links to the task, survives reopen, and stays team-scoped', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN), 'API change')
    const before = new Date(Date.now() - 60_000).toISOString()
    const env = await amendTool('lead', task.id, { direction: 'Clarified', rationale: 'Detail' })
    expect(env.isError).toBeUndefined()

    const rows = planSummaryRows(summaryReads(bench.db.db), world.team.teamId, before)
    expect(rows.leadRevisions).toMatchObject([{ taskId: task.id, taskTitle: 'API change', revision: 2, author: 'lead' }])
    const summary = toSummary(bench.db.db, world.team.teamId, before)
    expect(summary.leadRevisions).toEqual({
      items: [{ id: `lead-revision:${task.id}:2`, label: 'Lead published revision 2 of "API change"', link: { kind: 'task', id: task.id } }],
    })
    expect('runtimeOnly' in summary.leadRevisions).toBe(false)
    expect(planSummaryRows(summaryReads(bench.db.db), world.otherTeam.teamId, before).leadRevisions).toEqual([])

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-lead-summary-'))
    const file = path.join(dir, 'reopen.db')
    try {
      bench.db.db.prepare('VACUUM INTO ?').run(file)
      const reopened = initDatabase({ path: file })
      try {
        const after = planSummaryRows(summaryReads(reopened.db), world.team.teamId, before)
        expect(after.leadRevisions).toMatchObject([{ taskId: task.id, taskTitle: 'API change', revision: 2, author: 'lead' }])
        expect(toSummary(reopened.db, world.team.teamId, before).leadRevisions.items[0]!.link).toEqual({ kind: 'task', id: task.id })
        expect(planSummaryRows(summaryReads(reopened.db), world.otherTeam.teamId, before).leadRevisions).toEqual([])
      } finally {
        reopened.close()
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // @covers: plan-supervision › The morning summary covers plans › Lead publications listed
  test('Y2: a human publication on the same Kawai task is not listed in leadRevisions', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN), 'API change')
    const before = new Date(Date.now() - 60_000).toISOString()
    const human = { kind: 'human', sessionId: null } as const
    await service.publish(bench.human, task.id, { direction: 'Human r2', rationale: 'h2' })
    await service.publish(bench.human, task.id, { direction: 'Human r3', rationale: 'h3' })
    const leadRes = await amendTool('lead', task.id, { direction: 'Lead r4', rationale: 'Clarify step' })
    expect(leadRes.isError).toBeUndefined()
    wsReplies.length = 0
    await ws.handle({ send: (message: Record<string, unknown>) => wsReplies.push(message) } as never, {
      type: 'team-task-publish', teamPath: world.repo, requestId: `y2-${++serial}`, taskId: task.id,
      direction: 'Human r5', acceptance: 'ok', rationale: 'Human override', baseRevision: 4, requestKey: `y2-key-${serial}`, notify: false,
    })

    // The human's r5 was published through the human publish action: its reply
    // succeeded and the store holds it, authored by the human. The exclusion
    // below is of a revision that exists, not of a request that never landed.
    expect(wsReplies).toHaveLength(1)
    const reply = wsReplies[0]!
    expect(reply.type).toBe('team-task-result')
    expect(reply.error).toBeUndefined()
    expect(reply.replay).toBe(false)
    expect(reply.revision).toBe(5)
    expect(service.store.revisions(task.id).map(row => [row.revision, row.direction, row.author])).toEqual([
      [1, 'Build', { kind: 'system', sessionId: null }],
      [2, 'Human r2', human],
      [3, 'Human r3', human],
      [4, 'Lead r4', { kind: 'agent', sessionId: 'lead' }],
      [5, 'Human r5', human],
    ])
    expect(service.store.get(task.id)).toMatchObject({ revision: 5, direction: 'Human r5', acceptance: 'ok' })

    const rows = planSummaryRows(summaryReads(bench.db.db), world.team.teamId, before)
    expect(rows.leadRevisions.map(row => [row.taskId, row.revision, row.author])).toEqual([[task.id, 4, 'lead']])
    const summary = toSummary(bench.db.db, world.team.teamId, before)
    expect(summary.leadRevisions.items).toEqual([
      { id: `lead-revision:${task.id}:4`, label: 'Lead published revision 4 of "API change"', link: { kind: 'task', id: task.id } },
    ])
  })

  test('Y3: an owner publishing on its own agent-created task is excluded (kills M-e)', async () => {
    const owned = await service.create(bench.agent('lead'), { title: 'Own task', direction: 'Start', contract: BASE })
    const before = new Date(Date.now() - 60_000).toISOString()
    const env = await amendTool('lead', owned.id, { direction: 'Owner edit', rationale: 'Self' })
    expect(env.isError).toBeUndefined()
    expect(service.store.revisions(owned.id)).toHaveLength(2)
    expect(planSummaryRows(summaryReads(bench.db.db), world.team.teamId, before).leadRevisions).toEqual([])
  })

  test('Y4: a Lead publication older than the 24-hour window is excluded while the edge is included', async () => {
    const task = kawaiTask(await approvedPlan(LEAD_PLAN), 'Old edit')
    const env = await amendTool('lead', task.id, { direction: 'Clarified', rationale: 'Note' })
    expect(env.isError).toBeUndefined()
    const since = '2026-10-19T12:00:00.000Z'
    // 25 hours before 2026-10-20T12:00:00Z is outside the window.
    bench.db.db.prepare('UPDATE team_task_revisions SET created_at = ? WHERE task_id = ? AND revision = 2')
      .run('2026-10-19T11:00:00.000Z', task.id)
    expect(planSummaryRows(summaryReads(bench.db.db), world.team.teamId, since).leadRevisions).toEqual([])
    // At the exact window edge it is included.
    bench.db.db.prepare('UPDATE team_task_revisions SET created_at = ? WHERE task_id = ? AND revision = 2')
      .run(since, task.id)
    expect(planSummaryRows(summaryReads(bench.db.db), world.team.teamId, since).leadRevisions.map(row => row.revision)).toEqual([2])
  })

  test('Y5: a handoff prepared by the Lead and published by the human from the task or Plans is excluded', async () => {
    const before = new Date(Date.now() - 60_000).toISOString()
    // 1. Published by the human from the task's Publication handoff panel.
    const fromTask = kawaiTask(await approvedPlan(LEAD_PLAN), 'From task')
    const { handoff } = await service.handoffs.request({ kind: 'agent', sessionId: 'lead' }, fromTask.id, {
      direction: 'Prepared direction', acceptance: 'ok', rationale: 'Prepared', baseRevision: 1, notify: false, requestKey: 'y5-task',
    })
    const published = await service.handoffs.publish(bench.human, fromTask.id, handoff.id, [])
    expect(published.task.revision).toBe(2)
    expect(planSummaryRows(summaryReads(bench.db.db), world.team.teamId, before).leadRevisions).toEqual([])

    // 2. Published by the human from Plans via a publication-bound decision card on an execution-owned Kawai task.
    const pb = publicationBench(world)
    try {
      const planId = await pb.approvedPlan(true)
      const rev = pb.plans.revision(planId, 1)!
      const fromPlans = pb.tasks.create({
        teamId: world.team.teamId, title: 'From plans', direction: 'Build', acceptance: 'ok',
        creator: { kind: 'system', sessionId: null }, planId, planChange: 'api',
      })
      const commit = 'a'.repeat(40)
      const executions = new ExecutionStore(pb.db.db)
      const execution = executions.insertExecution({
        teamId: world.team.teamId, planId, revision: rev.revision, contentHash: rev.contentHash,
        reportId: 'fixture-validation', inputHash: '1'.repeat(64), landingMode: 'direct',
        baseBranch: 'master', baseCommit: commit, floor: {
          version: FLOOR_VERSION, map: Object.fromEntries(CI_FLOOR_CHECKS.map(check => [check, [check]])) as FloorMap,
        }, maxParallel: 1, mergeMethod: 'merge', changes: [{ change: 'api', landed: false }],
      })
      pb.db.db.prepare(`UPDATE plan_execution_changes SET state = 'implementing', task_id = ?, worktree = ?, branch = 'feature',
        baseline_commit = ?, generation = 1 WHERE execution_id = ? AND change = 'api'`).run(fromPlans.id, world.repo, commit, execution.id)
      new ExecutionRevisionStore(pb.db.db).recordAt(1, {
        executionId: execution.id, revision: rev.revision, contentHash: rev.contentHash, reportId: execution.reportId,
        inputHash: execution.inputHash, rationale: null, commandId: null, payload: null, appliedAt: execution.startedAt,
      }, [])
      const manifest: AttemptManifest = {
        version: 1, execution: execution.id, plan: { id: planId, revision: rev.revision, contentHash: rev.contentHash },
        task: { id: fromPlans.id, revision: 1 }, validation: { reportId: execution.reportId, inputHash: execution.inputHash },
        baseline: commit, startCommit: commit, artifacts: {}, roleProfiles: [],
      }
      executions.insertAttempt({ executionId: execution.id, change: 'api', kind: 'implement', assignmentId: 'asg-1', manifest, manifestHash: hashManifest(manifest) })
      const req = await pb.taskService.handoffs.request(LEAD, fromPlans.id, { ...PREPARED, requestKey: 'y5-plans' })
      const ask = await pb.decide.ask(LEAD, { ...QUESTION, publication_handoff_id: req.handoff.id })
      if (!('publication' in ask)) throw new Error('Expected a publication-bound card')
      const reply = await pb.wire({
        type: 'team-plan-approve-publication', requestId: 'y5-approve', teamPath: world.repo,
        cardId: ask.card.id, planId, expectedHandoffId: ask.publication.handoffId,
        expectedBindingHash: ask.publication.bindingHash, commandId: 'y5-cmd',
      })
      expect(reply.error).toBeUndefined()
      expect(reply.publication?.publishedRevision).toBe(2)
      expect(pb.tasks.get(fromPlans.id)!.revision).toBe(2)
      expect(planSummaryRows(summaryReads(pb.db.db), world.team.teamId, before).leadRevisions).toEqual([])
    } finally {
      pb.assignmentStore.close()
      pb.db.close()
    }
  })
})
