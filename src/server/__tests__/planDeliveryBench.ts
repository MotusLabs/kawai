// The plan-completes-on-promotion bench (tasks 3.1–3.4): the production plan
// composition (`composePlanServices`, which sets the delivery reader) over a
// fresh database, with a `PlanStore` subclass that spies on the wired reader
// and can inject the two P3 faults — a plain `Error` from `insertEvent` for an
// `exec:<E>:complete` command (after `setLifecycle` ran), and a reader that
// throws once. Fixture writes go through the real stores: plans and approvals
// through PlanStore primitives, executions, changes, candidates and
// promotions through ExecutionStore and IntegrationStore. No git or gh call.
import fs from 'node:fs'
import path from 'node:path'
import { normalizePlanContent, type PlanLifecycle } from '../../shared/plans'
import type { TaskStatus } from '../../shared/teamTasks'
import type { PromotionOutcome } from '../../shared/planIntegration'
import type { PlanDeliveryReading } from '../../shared/planDelivery'
import { planInput } from '../../shared/__tests__/planFixtures'
import { completeIfLanded } from '../plans/execution/executionCompletion'
import { finishPromotion, type PromotionCore } from '../plans/landing/integration/promotionFinish'
import { promotionEffectKey } from '../plans/landing/integration/promotionPlanner'
import { PromotionRunner } from '../plans/landing/integration/promotionRunner'
import { composePlanServices } from '../plans/planComposition'
import { reopenPlan } from '../plans/planLifecycle'
import { PlanStore, type NewPlanEvent } from '../plans/planStore'
import type { OpenspecAdapter } from '../plans/validation/openspecAdapter'
import { ImpactService } from '../strategy/ImpactService'
import { ImpactStore } from '../strategy/impactStore'
import { StrategyStore } from '../strategy/strategyStore'
import { MailboxStore } from '../team/mailboxStore'
import { TaskStore } from '../team/taskStore'
import { freshTestDatabase } from './helpers/testDatabase'
import type { PlanWorld } from './planHarness'

/** The test's PlanStore: a spy on the reader `composePlanServices` wires, the P3 faults, and each completion's reading. */
export class FaultPlanStore extends PlanStore {
  /** Each call of the wired reader, by plan id. */
  readerCalls: string[] = []
  /** The 1-based reader call (counted in `readerCalls`) that throws once (P3's second fault mode); null for none. */
  readerFaultAt: number | null = null
  /** `exec:*:complete` event inserts left to throw on (P3). */
  completionFaults = 0
  /** Each `completed` event with its actor and the reading taken just before its lifecycle write (P1). */
  completionReadings: Array<{ planId: string; commandId: string | null; actor: string; reading: PlanDeliveryReading | null }> = []
  private wired: ((planId: string) => PlanDeliveryReading) | null = null
  private pendingReading: PlanDeliveryReading | null = null

  override setDeliveryReader(reader: (planId: string) => PlanDeliveryReading): void {
    this.wired = reader
    super.setDeliveryReader(planId => {
      this.readerCalls.push(planId)
      if (this.readerFaultAt !== null && this.readerCalls.length === this.readerFaultAt) {
        this.readerFaultAt = null
        throw new Error('injected delivery reader fault')
      }
      return reader(planId)
    })
  }

  /** The wired reader itself: no spy, no fault. */
  rawDelivery(planId: string): PlanDeliveryReading | null {
    return this.wired?.(planId) ?? null
  }

  override setLifecycle(planId: string, lifecycle: PlanLifecycle, now?: string): void {
    if (lifecycle === 'completed') this.pendingReading = this.rawDelivery(planId)
    super.setLifecycle(planId, lifecycle, now)
  }

  override insertEvent(planId: string, event: NewPlanEvent, now?: string) {
    if (this.completionFaults > 0 && event.kind === 'completed' && event.commandId?.startsWith('exec:')) {
      this.completionFaults -= 1
      throw new Error('injected completion write fault')
    }
    const inserted = super.insertEvent(planId, event, now)
    if (event.kind === 'completed') this.completionReadings.push({ planId, commandId: event.commandId ?? null, actor: event.actor.kind, reading: this.pendingReading })
    this.pendingReading = null
    return inserted
  }
}

const fakeAdapter = (): OpenspecAdapter => ({
  probe: async () => ({ tool: 'openspec', version: '1.14.2', capabilities: ['validate-strict-json', 'show-deltas-json'], ok: true, error: null }),
  validate: async () => ({ ok: true, error: null, valid: true, issues: [], issueCount: 0 }),
  showDeltas: async () => ({ ok: true, error: null, touches: [] }),
}) as unknown as OpenspecAdapter

export type Mode = 'direct' | 'integration-branch'

let counter = 0

export function createDeliveryBench(world: PlanWorld) {
  const dir = fs.mkdtempSync(path.join(world.root, 'delivery-'))
  const db = freshTestDatabase(path.join(dir, 'kawai.db'))
  const store = new FaultPlanStore(db.db)
  const strategies = new StrategyStore(db.db)
  const impact = new ImpactService(new ImpactStore(db.db), { strategies, plans: store, mail: new MailboxStore(db.db), getSession: () => undefined, homeDir: world.home })
  const composed = composePlanServices({ db: db.db, plans: store, strategies, impact, adapter: fakeAdapter(), getSession: () => undefined, homeDir: world.home })
  const plans = composed.plans
  const executions = composed.executionStore
  const integration = composed.integrationStore
  const teamId = world.team.teamId
  const core: PromotionCore = { integration, executions, plans, repoOf: () => 'o/r' }
  const runner = new PromotionRunner({
    ...core, teamOf: () => world.team,
    inspectorReads: new Proxy({}, { get: () => () => { throw new Error('no inspection reads in this bench') } }) as never,
  })
  const human = { kind: 'human' as const, team: world.team }
  const tasks = new TaskStore(db.db)

  // Each plan's own integration branch: branches are keyed by team, so plans of one bench never share one.
  const branches = new Map<string, string>()
  const branchOf = (planId: string): string => branches.get(planId) ?? 'wave/none'

  /** Submit and approve a revision with these changes, superseding the current one. */
  const approve = (planId: string, mode: Mode, changes: string[], branch = branchOf(planId)): number => {
    const content = normalizePlanContent(planInput({
      changes: changes.map(change => ({ change, dependsOn: [], group: 'middle-devs', acceptance: [], extraChecks: [], guidance: '' })),
      landing: mode === 'direct' ? { mode: 'direct' } : { mode: 'integration-branch', branch },
    }))
    return store.atomically(() => {
      const revision = store.insertRevision(planId, { content, contentHash: `hash-${++counter}`, pin: null, author: { kind: 'agent', sessionId: 'lead' } })
      const prior = store.get(planId)!.currentApprovedRevision
      if (prior !== null) store.setRevisionStatus(planId, prior, 'superseded')
      store.setRevisionStatus(planId, revision, 'approved')
      store.setCurrentApproved(planId, revision)
      return revision
    })
  }

  const bench = {
    db, store, plans, executions, integration, core, runner, teamId, human, composed,
    approve, branchOf,
    /** A new open plan with revision 1 approved; its integration branch is `wave/int-<n>`. */
    plan(mode: Mode, changes: string[]): string {
      const planId = store.insertPlan({ teamId, title: `Delivery ${++counter}`, creator: { kind: 'human', sessionId: null } })
      branches.set(planId, `wave/int-${counter}`)
      approve(planId, mode, changes)
      return planId
    },
    /** Start an execution of the plan's current approved revision. */
    start(planId: string, mode: Mode, branch = branchOf(planId)): string {
      const plan = store.get(planId)!
      const content = store.revision(planId, plan.currentApprovedRevision!)!.content
      const execution = executions.insertExecution({
        teamId, planId, revision: plan.currentApprovedRevision!, contentHash: 'h', reportId: 'r', inputHash: 'i', landingMode: mode,
        baseBranch: mode === 'direct' ? 'master' : branch, baseCommit: '0'.repeat(40), floor: { version: 1, map: {} as never }, maxParallel: 2, mergeMethod: 'merge',
        changes: content.changes.map(entry => ({ change: entry.change, landed: false })),
      })
      return execution.id
    },
    /** Land a change: its execution row, and on an integration branch a landed increment candidate. Returns the candidate's seq (0 for direct). */
    land(executionId: string, change: string): number {
      const row = executions.change(executionId, change)!
      executions.transition(executionId, change, { state: row.state, generation: row.generation }, { state: 'landed' })
      const execution = executions.execution(executionId)!
      if (execution.landingMode !== 'integration-branch') return 0
      return bench.landCandidate(execution.planId, branchOf(execution.planId), executionId, change)
    },
    /** A landed increment candidate on the plan's branch (created on first use). */
    landCandidate(planId: string, branch: string, executionId: string | null, change: string): number {
      if (integration.branch(teamId, branch) === null) {
        integration.recordCreation({ teamId, branch, planId, targetBranch: 'master', executionId: executionId ?? 'exec-x', sha: '1'.repeat(40) })
      }
      const candidate = integration.insertCandidate({ teamId, branch, kind: 'increment', executionId, change, baselineSha: 'b'.repeat(40), commitSha: `${++counter}`.padStart(40, 'c'), treeSha: 't'.repeat(40), state: 'passed' })
      return integration.transitionCandidate(candidate.id, 'landed').seq
    },
    /** The execution-completion trigger (`completeIfLanded`) over the composed stores. */
    complete(executionId: string): boolean {
      return completeIfLanded({ executions, plans: store, plansService: plans }, executionId)
    },
    /**
     * A running promotion through `throughSeq` (default: the branch's last landed seq), at `finish` with its
     * merge recorded (the record step's commit), or at `ci` before any merge.
     */
    promoteToFinish(planId: string, branch = branchOf(planId), step: 'finish' | 'ci' | 'branch' = 'finish', throughSeq?: number): string {
      const landed = integration.candidates(teamId, branch).filter(row => row.kind === 'increment' && row.state === 'landed')
      const promotion = integration.insertPromotion({
        teamId, planId, branch, commandId: `go-${++counter}`, fromSha: 'f'.repeat(40), throughSeq: throughSeq ?? Math.max(0, ...landed.map(row => row.seq)),
        targetBranch: 'master', floor: null,
      })
      if (step === 'finish') bench.recordMerge(promotion.id)
      else integration.patchPromotion(promotion.id, { step })
      return promotion.id
    },
    /** The record step's commit, then the fast-forward's: the merge recorded and the promotion at `finish`. */
    recordMerge(promotionId: string): void {
      integration.patchPromotion(promotionId, { step: 'finish', mergeSha: 'm'.repeat(40), headSha: 'h'.repeat(40) })
    },
    /** A promotion at `branch` whose create-promotion-branch effect failed: the runner's planner decides `failed:effect-failed` on its next pass. */
    stageFailedBranch(planId: string): string {
      const promotionId = bench.promoteToFinish(planId, branchOf(planId), 'branch')
      const effect = integration.insertEffect({ promotionId, kind: 'create-promotion-branch', effectKey: promotionEffectKey({ id: promotionId }, 'create-promotion-branch'), command: {} })
      integration.setEffectOutcome(effect.id, { state: 'failed', error: 'refused by the fixture' })
      return promotionId
    },
    /** A task linked to the plan's change, in the given status (the plan's links and progress). */
    linkTask(planId: string, change: string, status: TaskStatus): string {
      const task = tasks.create({ teamId, title: `Task ${change}`, direction: 'Build', creator: { kind: 'human', sessionId: null }, planId, planChange: change })
      if (status !== 'open') tasks.setStatus(task.id, status)
      return task.id
    },
    /** An integration plan whose execution completed with every candidate landed and its tasks done: T4, Awaiting promotion. */
    awaiting(changes = ['a']): { planId: string; executionId: string } {
      const planId = bench.plan('integration-branch', changes)
      const executionId = bench.start(planId, 'integration-branch')
      for (const change of changes) bench.land(executionId, change)
      bench.complete(executionId)
      for (const change of changes) bench.linkTask(planId, change, 'done')
      return { planId, executionId }
    },
    /** The owner's Reopen through its command (`PlanService.reopen` awaits nothing around it). */
    reopen: (planId: string) => reopenPlan(store, teamId, { planId, commandId: `reopen-${++counter}` }),
    cancel: (planId: string) => plans.close(human, { planId, outcome: 'cancelled', reason: 'Dropped', commandId: `cancel-${++counter}` }),
    finish(promotionId: string, outcome: PromotionOutcome): boolean {
      return finishPromotion(core, integration.promotion(promotionId)!, outcome)
    },
    events(planId: string) { return store.events(planId) },
    completions(planId: string) { return store.events(planId).filter(event => event.kind === 'completed' && event.actor.kind === 'system') },
    finishes(planId: string) { return store.events(planId).filter(event => event.kind === 'promotion-finished') },
    state(planId: string) { return store.summary(store.get(planId)!).state },
    lifecycle(planId: string) { return store.get(planId)!.lifecycle },
    close: () => db.close(),
  }
  return bench
}

export type DeliveryBench = ReturnType<typeof createDeliveryBench>
