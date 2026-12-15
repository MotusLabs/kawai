// The plan-lead-delegation bench: the plan harness composed through
// `composePlanServices` (the server's own wiring, hazard M1), with a canned
// adapter, the groups the oracle tables name (`leads` is the Lead role,
// `reviewers` the outside assessor, `senior-devs` another group), and the
// agent tool handlers bound per session exactly as the team MCP server
// binds them. Sessions: `lead` and `lead2` (leads), `rev` (reviewers), `sd`
// (senior-devs), and `gone`, a reviewer whose record is later deleted.
import fs from 'node:fs'
import path from 'node:path'
import { createPlanBench, createPlanWorld, sessionRow, writeContractDesign, writeGroup, type PlanBench, type PlanWorld } from './planHarness'
import { planInput } from '../../shared/__tests__/planFixtures'
import { ImpactService } from '../strategy/ImpactService'
import { ImpactStore } from '../strategy/impactStore'
import { MailboxStore } from '../team/mailboxStore'
import { composePlanServices } from '../plans/planComposition'
import type { ValidationService } from '../plans/validation/ValidationService'
import type { ValidationStore } from '../plans/validation/validationStore'
import type { OpenspecAdapter } from '../plans/validation/openspecAdapter'
import { validationHandlers } from '../plans/validation/validationTools'
import { planHandlers } from '../plans/planTools'
import type { AlignmentAssessment } from '../../shared/planValidation'
import type { PlanDelegate } from '../../shared/plans'

export const CHANGES = ['api', 'ui'] as const
const FLOOR = { lint: ['ci'], typecheck: ['ci'], 'unit-tests': ['ci'], 'ci-e2e': ['e2e'] }

export async function createDelegationWorld(prefix: string): Promise<PlanWorld> {
  const world = await createPlanWorld(prefix)
  for (const change of CHANGES) {
    fs.mkdirSync(path.join(world.repo, 'openspec', 'changes', change, 'specs', 'chat'), { recursive: true })
    fs.writeFileSync(path.join(world.repo, 'openspec', 'changes', change, 'proposal.md'), `# ${change}\n`)
    writeContractDesign(world.repo, change)
    fs.writeFileSync(path.join(world.repo, 'openspec', 'changes', change, 'specs', 'chat', 'spec.md'), '## ADDED Requirements\n### Requirement: X\n')
  }
  writeGroup(world, 'reviewers', 'Review.')
  writeGroup(world, 'senior-devs', 'Senior.')
  return world
}

/** A canned adapter: every change valid, no deltas; never spawns. */
export const cannedAdapter = (): OpenspecAdapter => ({
  probe: async () => ({ tool: 'openspec', version: '1.14.2', capabilities: ['validate-strict-json', 'show-deltas-json'], ok: true, error: null }),
  validate: async () => ({ ok: true, error: null, valid: true, issues: [], issueCount: 0 }),
  showDeltas: async () => ({ ok: true, error: null, touches: [] }),
}) as unknown as OpenspecAdapter

export interface DelegationBench extends PlanBench {
  world: PlanWorld
  composed: ReturnType<typeof composePlanServices>
  validation: ValidationService
  validationStore: ValidationStore
  /** The agent tools of one session, as the team MCP server binds them. */
  tools: (sessionId: string) => ReturnType<typeof validationHandlers> & ReturnType<typeof planHandlers>
  /** Rows in a table, for the "nothing written" assertions. */
  count: (table: string, where?: string) => number
  /** Content with the Lead role `leads` and the given grant. */
  content: (delegate?: PlanDelegate, overrides?: Record<string, unknown>) => Record<string, unknown>
  /** A plan whose revision 1 (`content`) is validated and approved by the human. */
  approvedPlan: (content: Record<string, unknown>, before?: (planId: string, revision: number) => Promise<void>) => Promise<{ planId: string; revision: number }>
  /** Save `content` as `lead`'s draft and submit it; returns the revision row. */
  submit: (planId: string, content: Record<string, unknown>, sessionId?: string) => Promise<{ revision: number; hash: string; inheritsFrom: number | undefined }>
  /** Validate a revision as the human and return whether its report is ready. */
  validate: (planId: string, revision: number) => Promise<boolean>
  /** The human's approval of a revision against the current approved one. */
  approveAsHuman: (planId: string, revision: number, commandId?: string) => ReturnType<PlanBench['approve']>
  /** An `aligned-with-conditions` assessment by `rev` with the given conditions; returns its id. */
  assessConditions: (planId: string, revision: number, conditions: AlignmentAssessment['conditions']) => Promise<string>
}

let serial = 0

export function createDelegationBench(world: PlanWorld): DelegationBench {
  const base = createPlanBench(world)
  for (const [id, group] of [['rev', 'reviewers'], ['sd', 'senior-devs'], ['gone', 'reviewers']] as const) base.records.set(id, sessionRow(id, group, world.repo))
  const mail = new MailboxStore(base.db.db)
  const impact = new ImpactService(new ImpactStore(base.db.db), {
    strategies: base.strategies, plans: base.plans, mail, getSession: id => base.records.get(id), homeDir: world.home,
  })
  const composed = composePlanServices({
    db: base.db.db, plans: base.plans, strategies: base.strategies, impact, adapter: cannedAdapter(),
    getSession: id => base.records.get(id), homeDir: world.home,
    // Start (D8) reads the floor map and probes the landing base; both canned here.
    caps: { planExecution: async () => ({ floorChecks: FLOOR, maxParallelChanges: 2, mergeMethod: 'merge' }) },
    executionProbe: async () => ({ findings: [], repo: 'acme/app', base: { branch: 'master', head: 'abc', tree: 'ttt' } }),
  })
  const service = composed.plans
  const human = { kind: 'human' as const, team: world.team }
  const approveAsHuman = (planId: string, revision: number, commandId = `approve-${++serial}`) => service.approve(human, {
    planId, revision, contentHash: base.plans.revision(planId, revision)!.contentHash,
    expectedApprovedRevision: base.plans.get(planId)!.currentApprovedRevision, commandId,
  })
  const validate = async (planId: string, revision: number) => {
    const outcome = await composed.validation.validate(human, { planId, revision })
    if (!outcome.ok) throw new Error(outcome.message)
    return outcome.report.ready
  }
  const bench: DelegationBench = {
    ...base, service, world, composed, validation: composed.validation, validationStore: composed.validationStore,
    approve: approveAsHuman, approveAsHuman, validate,
    tools: sessionId => ({ ...validationHandlers(composed.validation, sessionId), ...planHandlers(service, sessionId) }),
    count: (table, where = '1 = 1') => (base.db.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n,
    content: (delegate, overrides = {}) => planInput({
      roles: [{ group: 'middle-devs', profiles: [] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }],
      leadGroup: 'leads', ...(delegate ? { delegate } : {}), ...overrides,
    }),
    approvedPlan: async (content, before) => {
      if (!base.strategies.forTeam(world.team.teamId)) base.approveStrategy()
      const { plan } = await service.create(base.agent('lead'), { title: `Plan ${++serial}`, content })
      const submitted = await service.submit(base.agent('lead'), { plan_id: plan.id })
      if (!submitted.ok) throw new Error(submitted.message)
      const revision = submitted.revision.revision
      if (before) await before(plan.id, revision)
      else await composed.validation.assess(base.agent('rev'), { plan_id: plan.id, revision, alignment: aligned() })
      if (!await validate(plan.id, revision)) throw new Error('approvedPlan: revision 1 is not ready')
      const approved = await approveAsHuman(plan.id, revision)
      if (!approved.ok) throw new Error(approved.message)
      return { planId: plan.id, revision }
    },
    submit: async (planId, content, sessionId = 'lead') => {
      const stored = base.plans.getDraft(planId, sessionId)
      const saved = await service.saveDraft(base.agent(sessionId), { plan_id: planId, content, expected_draft_hash: stored?.contentHash ?? null })
      if (!saved.ok) throw new Error(saved.message)
      const submitted = await service.submit(base.agent(sessionId), { plan_id: planId })
      if (!submitted.ok) throw new Error(submitted.message)
      return { revision: submitted.revision.revision, hash: submitted.revision.contentHash, inheritsFrom: submitted.revision.inheritsFrom }
    },
    assessConditions: async (planId, revision, conditions) => {
      const outcome = await composed.validation.assess(base.agent('rev'), { plan_id: planId, revision, alignment: aligned({ assessment: 'aligned-with-conditions', conditions }) })
      if (!outcome.ok || !outcome.ids.alignment) throw new Error(outcome.ok ? 'no alignment' : outcome.message)
      return outcome.ids.alignment
    },
  }
  return bench
}

export const aligned = (overrides: Partial<AlignmentAssessment> = {}): AlignmentAssessment => ({
  assessment: 'aligned', outcomes: ['UC1'], conditions: [], experiment: null, conflicts: [], rationale: 'advances UC1', ...overrides,
})
