// plan-lead-delegation D4a (invariant DR): a dry run reads what validating
// its submission would read — rows W1–W5 through `plan_validate` with
// `draft_id` (the agent tool handler over `composePlanServices`). Each row
// asserts that the dry run stores no revision, report, or event.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import type { PlanWorld } from './planHarness'
import type { PlanDelegate } from '../../shared/plans'
import type { PlanValidationReport } from '../../shared/planValidation'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-delegation-dry-run-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]

async function approved(delegate: PlanDelegate | undefined) {
  bench = createDelegationBench(world)
  const content = bench.content(delegate)
  const { planId } = await bench.approvedPlan(content)
  return { planId, content }
}

const counts = () => ['plan_revisions', 'plan_validation_reports', 'plan_events'].map(table => bench.count(table))

/** Save `content` as `sessionId`'s draft and dry-run it through the tool; asserts nothing was stored. */
type DryRun = Pick<PlanValidationReport, 'ready' | 'readiness'>

async function dryRun(planId: string, content: Record<string, unknown>, sessionId = 'lead'): Promise<DryRun> {
  const stored = bench.plans.getDraft(planId, sessionId)
  const saved = await bench.service.saveDraft(bench.agent(sessionId), { plan_id: planId, content, expected_draft_hash: stored?.contentHash ?? null })
  if (!saved.ok) throw new Error(saved.message)
  const before = counts()
  const outcome = await bench.tools(sessionId).plan_validate({ plan_id: planId, draft_id: sessionId }) as unknown as DryRun & { report_id: string | null; dry_run: boolean }
  expect([outcome.report_id, outcome.dry_run]).toEqual([null, true])
  expect(counts()).toEqual(before)
  return outcome
}

const shape = (report: DryRun) => ({ ready: report.ready, alignment: report.readiness.alignment.state, carried: report.readiness.carriedConditions, questions: report.readiness.unansweredQuestions })

describe('dry runs read what validating the submission would read (W1–W5)', () => {
  // @covers: plan-validation › Dry runs validate a draft without storing anything › Dry run of an operational draft
  test('W1: a roles-only draft over aligned, delegating A dry-runs as its submission validates', async () => {
    const { planId, content } = await approved({ operationalRevisions: true })
    const draft = { ...content, roles: FIXED_ROLES }
    const dry = await dryRun(planId, draft)
    expect(dry.readiness.alignment.state).toBe('passes')
    const n = await bench.submit(planId, draft)
    expect(n.inheritsFrom).toBe(1)
    await bench.validate(planId, n.revision)
    const stored = bench.validationStore.newestReport(planId, n.revision)!
    expect(shape(dry)).toEqual(shape(stored))
  })

  // @covers: plan-validation › Dry runs validate a draft without storing anything › Dry run of a deduplicated draft
  test('W2: a draft with the standing inheriting N\'s hash dry-runs not ready, naming N\'s unanswered question', async () => {
    const { planId, content } = await approved({ operationalRevisions: true })
    const draft = { ...content, roles: FIXED_ROLES }
    const n = await bench.submit(planId, draft)
    const asked = await bench.validation.assess(bench.agent('rev'), { plan_id: planId, revision: n.revision, questions: [{ text: 'Which base?', mandatory: true, subject: null }] })
    if (!asked.ok) throw new Error(asked.message)
    const question = asked.ids.questions[0]!
    const dry = await dryRun(planId, draft, 'lead2')
    expect(dry.ready).toBe(false)
    expect(dry.readiness.unansweredQuestions).toEqual([question])
    await bench.validate(planId, n.revision)
    expect(shape(dry)).toEqual(shape(bench.validationStore.newestReport(planId, n.revision)!))
  })

  test('W3: H2\'s draft (no delegation) dry-runs with alignment not assessed, as on the base', async () => {
    const { planId, content } = await approved(undefined)
    const dry = await dryRun(planId, { ...content, roles: FIXED_ROLES })
    expect(dry.readiness.alignment).toEqual({ state: 'blocked', reason: 'not assessed', effective: null })
  })

  test('W4: H4\'s goal-edited draft dry-runs with alignment not assessed', async () => {
    const { planId, content } = await approved({ operationalRevisions: true })
    const dry = await dryRun(planId, { ...content, goal: 'Another goal' })
    expect(dry.readiness.alignment).toEqual({ state: 'blocked', reason: 'not assessed', effective: null })
  })

  test('W5: a plan without delegate; a draft with standing S\'s hash dry-runs not ready, naming S\'s unanswered question', async () => {
    bench = createDelegationBench(world)
    bench.approveStrategy()
    const content = bench.content(undefined)
    const { plan } = await bench.service.create(bench.agent('lead'), { title: 'Plain', content }) as { plan: { id: string } }
    const submitted = await bench.service.submit(bench.agent('lead'), { plan_id: plan.id })
    if (!submitted.ok) throw new Error(submitted.message)
    const s = submitted.revision.revision
    await bench.validation.assess(bench.agent('rev'), { plan_id: plan.id, revision: s, alignment: aligned() })
    const asked = await bench.validation.assess(bench.agent('rev'), { plan_id: plan.id, revision: s, questions: [{ text: 'Which base?', mandatory: true, subject: null }] })
    if (!asked.ok) throw new Error(asked.message)
    const dry = await dryRun(plan.id, content, 'lead2')
    expect(dry.ready).toBe(false)
    expect(dry.readiness.unansweredQuestions).toEqual([asked.ids.questions[0]])
  })

  // @covers: plan-validation › Dry runs validate a draft without storing anything › Dry run does not satisfy approval
  test('W6: the roles fix dry-runs clean, is submitted, and the human approves it without validating: refused validation-current', async () => {
    const { planId, content } = await approved({ operationalRevisions: true })
    const draft = { ...content, roles: FIXED_ROLES }
    const dry = await dryRun(planId, draft)
    expect(dry.ready).toBe(true)
    const n = await bench.submit(planId, draft)
    const outcome = await bench.approveAsHuman(planId, n.revision)
    expect(outcome).toMatchObject({ ok: false, reason: 'precondition' })
    expect(outcome.ok === false && outcome.failures?.map(failure => [failure.name, failure.message])).toEqual([['validation-current', 'not validated: run Validate']])
    expect(bench.plans.revision(planId, n.revision)!.status).toBe('in_review')
    // The dry run left no report behind: the submitted revision still has none.
    expect(bench.validationStore.reports(planId, n.revision)).toHaveLength(0)
  })
})
