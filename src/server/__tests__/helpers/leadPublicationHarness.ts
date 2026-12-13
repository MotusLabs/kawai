// Harness for plan-lead-task-publication server tests: real TaskService,
// TeamMailbox, TaskConnections, and MCP task_amend tool dispatch, with
// refusal and stored-revision assertions that verify the persisted contract
// against the fixture bullets (never only that the revision advanced).
import { expect } from 'bun:test'
import { contractHash } from '../../team/contractHash'
import { createMailboxServer } from '../../team/mailboxTools'
import { TaskConnections } from '../../team/taskConnections'
import { TaskService } from '../../team/TaskService'
import { TeamMailbox } from '../../team/TeamMailbox'
import { parseContract, revisionIdentity } from '../../../shared/implementationContract'
import type { TeamTask } from '../../../shared/teamTasks'
import { contractObject, contractText, type Parts } from '../../../shared/__tests__/leadPublicationFixtures'
import { planInput } from '../../../shared/__tests__/planFixtures'
import { createPlanBench, createPlanWorld, sessionRow, writeGroup, type PlanWorld } from '../planHarness'

export type ToolEnvelope = { isError?: boolean; content: Array<{ type: string; text: string }> }
export type RegisteredTool = { handler: (args: unknown, extra: unknown) => Promise<ToolEnvelope> }

export const LEAD_PLAN = {
  roles: [...(planInput().roles as unknown[]), { group: 'leads', profiles: ['opus'] }, { group: 'senior-devs', profiles: ['opus'] }],
  leadGroup: 'leads',
}
export const CL_PLAN = { roles: [...(planInput().roles as unknown[]), { group: 'change-leads', profiles: ['opus'] }], leadGroup: 'change-leads' }
export const BASE = contractText()
export const OWNER_OR_HUMAN = /Only the task's owner or the human can amend its direction/

export async function createLeadWorld(prefix: string): Promise<PlanWorld> {
  const world = await createPlanWorld(prefix)
  writeGroup(world, 'leads', '---\ncanCreatePlans: true\ncanCreateTasks: true\n---\nLead.')
  writeGroup(world, 'change-leads', '---\ncanCreateTasks: true\n---\nCoordinate.')
  writeGroup(world, 'senior-devs', 'Senior.')
  return world
}

export function createLeadBench(world: PlanWorld) {
  const bench = createPlanBench(world, {}, { database: 'template' })
  bench.records.set('cl', sessionRow('cl', 'change-leads', world.repo))
  bench.records.set('senior', sessionRow('senior', 'senior-devs', world.repo))
  let seam: ((taskId: string) => void | Promise<void>) | undefined
  let published = 0
  let serial = 0
  const servers: Array<{ close: () => Promise<void> }> = []
  const mcpHandlers = new Map<string, RegisteredTool['handler']>()
  const wsReplies: Array<Record<string, unknown>> = []
  const service = new TaskService(bench.tasks, {
    getSession: id => bench.records.get(id), homeDir: world.home, plans: bench.plans,
    leadWriteSeam: taskId => seam?.(taskId),
  })
  service.onRevisionPublished(() => { published++ })
  const mailbox = new TeamMailbox(bench.mail, { getSession: id => bench.records.get(id), homeDir: world.home, tasks: bench.tasks })
  const ws = new TaskConnections({
    teamScopes: { resolve: async (teamPath: string) => (teamPath === world.repo ? world.team : null) },
    tasks: service,
    directory: { list: () => [] },
  } as never)

  async function approvedPlan(content: Record<string, unknown>): Promise<string> {
    const { planId, revision } = await bench.draftInReview(content)
    const approved = await bench.approve(planId, revision)
    if (!approved.ok) throw new Error(approved.message)
    return planId
  }

  /** A task Kawai created: linked to change `api` of `planId`, or unlinked (a fix/correction task's shape). */
  function kawaiTask(planId: string | null, contract: string | null = BASE): TeamTask {
    return bench.tasks.create({
      teamId: world.team.teamId, title: 'api task', direction: 'Build', acceptance: 'ok',
      creator: { kind: 'system', sessionId: null }, planId, planChange: planId ? 'api' : null,
      contract: contract ? parseContract(contract).contract : null,
    })
  }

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

  /**
   * A published revision holds exactly what its row asked for (hazard: a row
   * that asserts only that the revision advanced). The expected contract comes
   * from the fixture's bullets, never from the parser or the store under test;
   * its hash is the identity a notice or a handoff names for that revision.
   */
  function expectStored(taskId: string, revision: number, expected: {
    contract: Parts; direction?: string; acceptance?: string | null; author?: TeamTask['creator']; rationale?: string | null
    returned?: TeamTask
  }) {
    const contract = contractObject(expected.contract)
    const contractHashOf = contractHash(contract)
    const stored = service.store.revisions(taskId).find(entry => entry.revision === revision)
    expect(stored).toMatchObject({
      contract, contractHash: contractHashOf, identity: revisionIdentity(revision, contractHashOf),
      ...(expected.direction !== undefined ? { direction: expected.direction } : {}),
      ...(expected.acceptance !== undefined ? { acceptance: expected.acceptance } : {}),
      ...(expected.author !== undefined ? { author: expected.author } : {}),
      ...(expected.rationale !== undefined ? { rationale: expected.rationale } : {}),
    })
    expect(service.store.get(taskId)).toMatchObject({ revision, contract, contractHash: contractHashOf })
    if (expected.returned) expect(expected.returned).toMatchObject({ revision, contract, contractHash: contractHashOf })
    return stored!
  }

  async function close() {
    for (const server of servers) await server.close()
    bench.assignmentStore.close()
    bench.db.close()
  }

  return {
    bench, service, mailbox, servers,
    get published() { return published },
    setSeam(fn: ((taskId: string) => void | Promise<void>) | undefined) { seam = fn },
    approvedPlan, kawaiTask, claimedByDev, amendRaw, amendOk, humanPublish,
    revisions, notices, expectRefused, expectStored, close,
  }
}

export type LeadPublicationBench = ReturnType<typeof createLeadBench>
