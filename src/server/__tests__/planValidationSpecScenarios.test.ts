// Literal witnesses for delta-spec scenarios of plan-lead-delegation that no
// test named when the change landed (its archive closeout): the owner's
// decisions and the reports that read them, the agent-only boundary of the
// decision tool, alignment authorship, domains and inheritance, a proposal
// that moves between roots, and the other-team refusal. Every row runs
// through `composePlanServices` and its tool handlers over the delegation
// bench; every "nothing is written" row compares table counts.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { aligned, createDelegationBench, createDelegationWorld, type DelegationBench } from './delegationBench'
import { git, type PlanWorld } from './planHarness'
import { itemDomain } from '../../shared/planDelegation'
import type { AssessmentRow, DecisionKind, DecisionRecord, PlanValidationReport } from '../../shared/planValidation'
import type { AssessInput, DecideOutcome } from '../plans/validation/ValidationService'

let world: PlanWorld
let bench: DelegationBench
beforeAll(async () => { world = await createDelegationWorld('kawai-plan-spec-scenarios-') })
afterAll(() => fs.rmSync(world.root, { recursive: true, force: true }))
afterEach(() => bench?.db.close())

const FIXED_ROLES = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]
let serial = 0

/** `sessionId` appends `input` to the revision's assessments; returns the ids it recorded. */
async function assess(sessionId: string, planId: string, revision: number, input: Omit<AssessInput, 'plan_id' | 'revision'>) {
  const outcome = await bench.validation.assess(bench.agent(sessionId), { plan_id: planId, revision, ...input })
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.ids
}

/** The human validates the revision; returns the report the run stored or reused. */
async function report(planId: string, revision: number): Promise<PlanValidationReport> {
  const outcome = await bench.validation.validate(bench.human, { planId, revision })
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome.report
}

/** The owner's decision. */
const decide = (planId: string, revision: number, kind: DecisionKind, target: string, text: string, commandId: string): Promise<DecideOutcome> =>
  bench.validation.decide(bench.human, { planId, revision, kind, target, text, commandId })

/** Row counts of every table of the bench database but `except`: the "nothing else is created" witness. */
function everyTable(except: string[] = []): Record<string, number> {
  const names = (bench.db.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map(row => row.name).filter(name => !except.includes(name))
  return Object.fromEntries(names.map(name => [name, bench.count(name)]))
}

/** The team's group files, which hold its tool permissions. */
const groupFiles = () => {
  const root = path.join(world.repo, '.kawai', 'groups')
  return fs.readdirSync(root).sort().map(name => [name, fs.readFileSync(path.join(root, name), 'utf8')])
}

/** A plan with no delegation: revision 1 in review under an approved strategy, with V's `aligned` assessment. */
async function inReview() {
  bench = createDelegationBench(world)
  bench.approveStrategy()
  const { plan } = await bench.service.create(bench.agent('lead'), { title: `Spec scenarios ${++serial}`, content: bench.content() })
  const submitted = await bench.service.submit(bench.agent('lead'), { plan_id: plan.id })
  if (!submitted.ok) throw new Error(submitted.message)
  const revision = submitted.revision.revision
  await assess('rev', plan.id, revision, { alignment: aligned() })
  return { planId: plan.id, revision }
}

/** `inReview`, plus V's warning finding and report 1, not ready for it; returns the finding's warning key. */
async function withWarning() {
  const { planId, revision } = await inReview()
  const { findings } = await assess('rev', planId, revision, { findings: [{ text: 'Watch the overlap', subject: null }] })
  const key = `finding:${findings[0]!}`
  expect(await report(planId, revision)).toMatchObject({ seq: 1, ready: false, readiness: { unacceptedWarnings: [key] } })
  return { planId, revision, key }
}

/** `inReview`, plus V's mandatory question and report 1, blocked by it. */
async function withQuestion() {
  const { planId, revision } = await inReview()
  const { questions } = await assess('rev', planId, revision, { questions: [{ text: 'Which migration strategy?', mandatory: true, subject: null }] })
  const question = questions[0]!
  expect(await report(planId, revision)).toMatchObject({ seq: 1, ready: false, readiness: { unansweredQuestions: [question] } })
  return { planId, revision, question }
}

describe('owner decisions and their reports', () => {
  // @covers: plan-validation › Owner decisions are idempotent and targeted › Resend replays
  test('a resent accept-warning command returns the recorded decision and writes no second one', async () => {
    const { planId, revision, key } = await withWarning()
    const command = { planId, revision, kind: 'accept-warning' as const, target: key, text: 'The overlap is intended', commandId: 'accept-once' }
    const first = await bench.validation.decide(bench.human, command)
    expect(first).toMatchObject({ ok: true, replayed: false })
    const before = bench.count('plan_validation_decisions')
    const again = await bench.validation.decide(bench.human, command)
    expect(again).toMatchObject({ ok: true, replayed: true, decision: { id: first.ok ? first.decision.id : undefined } })
    expect(bench.count('plan_validation_decisions')).toBe(before)
    expect(bench.validationStore.decisions(planId, revision)).toHaveLength(1)
  })

  // @covers: plan-validation › Owner decisions are idempotent and targeted › Unknown warning
  test('accepting a warning key the newest report does not raise is refused and nothing is written', async () => {
    const { planId, revision, key } = await withWarning()
    const before = everyTable()
    for (const target of ['finding:pas-ghost', 'relations:overlap:api+ui:chat']) {
      const outcome = await decide(planId, revision, 'accept-warning', target, 'Looks fine', `ghost-${target}`)
      expect(outcome, target).toMatchObject({ ok: false, reason: 'target' })
      expect(outcome.ok === false && outcome.message, target).toContain('is not raised by revision')
    }
    expect(everyTable()).toEqual(before)
    // Control: the key report 1 does raise is accepted.
    expect(await decide(planId, revision, 'accept-warning', key, 'Looks fine', 'accept-real')).toMatchObject({ ok: true, replayed: false })
  })

  // @covers: plan-validation › Agents raise questions and findings; only the owner answers or accepts › Acceptance needs a rationale
  test('accepting a warning with an empty rationale is refused and nothing is written', async () => {
    const { planId, revision, key } = await withWarning()
    const before = everyTable()
    for (const [index, text] of ['', '   '].entries()) {
      const outcome = await decide(planId, revision, 'accept-warning', key, text, `blank-${index}`)
      expect(outcome, JSON.stringify(text)).toMatchObject({ ok: false, reason: 'limit' })
      expect(outcome.ok === false && outcome.message, JSON.stringify(text)).toContain('empty rationale is refused')
    }
    expect(everyTable()).toEqual(before)
    // Control: the same acceptance with its rationale is written.
    expect(await decide(planId, revision, 'accept-warning', key, 'Checked against the base', 'with-rationale')).toMatchObject({ ok: true, replayed: false })
  })

  // @covers: plan-validation › Agents raise questions and findings; only the owner answers or accepts › Agents cannot decide
  test('an agent outside the Lead role cannot decide, and no agent records an exception, an exploration authorization, or a revoke', async () => {
    bench = createDelegationBench(world)
    let condition = ''
    const { planId, revision } = await bench.approvedPlan(bench.content({ deliveryDecisions: true }), async (id, rev) => {
      condition = `${await bench.assessConditions(id, rev, [{ text: 'the base carries the fixture', gate: 'start', domain: 'delivery' }])}#0`
    })
    const before = bench.count('plan_validation_decisions')
    const ownersKindsByAgents = "actor_kind = 'agent' AND kind IN ('alignment-exception', 'authorize-exploration', 'revoke')"
    const tool = (sessionId: string, kind: string, target: string, commandId: string) =>
      bench.tools(sessionId).plan_validation_decide({ plan_id: planId, revision, kind, target, rationale: 'decided', command_id: commandId }) as Promise<DecideOutcome>
    // Outside the Lead role: the tool refuses, and so does the owner's own path.
    for (const sessionId of ['rev', 'sd', 'dev']) {
      expect(await tool(sessionId, 'resolve-condition', condition, `k-${sessionId}`), sessionId).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining('Not the Lead role') })
    }
    const own = await bench.validation.decide(bench.agent('rev'), { planId, revision, kind: 'revoke', target: condition, text: 'undone', commandId: 'k-service' })
    expect(own).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining('Only the human') })
    // The Lead role itself: the owner's kinds stay the owner's.
    for (const kind of ['alignment-exception', 'authorize-exploration', 'revoke']) {
      expect(await tool('lead', kind, condition, `k-lead-${kind}`), kind).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining("the owner's") })
    }
    expect(bench.count('plan_validation_decisions')).toBe(before)
    expect(bench.count('plan_validation_decisions', ownersKindsByAgents)).toBe(0)
    // Control: the same Lead caller does resolve the delivery condition, so the refusals are the callers' and the kinds'.
    expect(await tool('lead', 'resolve-condition', condition, 'k-lead-resolve')).toMatchObject({ ok: true, replayed: false })
    expect(bench.count('plan_validation_decisions', ownersKindsByAgents)).toBe(0)
  })

  // @covers: plan-validation › Agents raise questions and findings; only the owner answers or accepts › Mandatory question blocks Ready
  test('a mandatory question blocks every report until the owner answers it, and the answer stays with the revision', async () => {
    const { planId, revision, question } = await withQuestion()
    // A later report before the answer is not ready either.
    await assess('rev', planId, revision, { questions: [{ text: 'Which runner?', mandatory: false, subject: null }] })
    expect(await report(planId, revision)).toMatchObject({ seq: 2, ready: false, readiness: { unansweredQuestions: [question] } })
    expect(await decide(planId, revision, 'answer', question, 'Expand, then contract', 'owner-answer')).toMatchObject({ ok: true, replayed: false })
    expect(await report(planId, revision)).toMatchObject({ seq: 3, ready: true, readiness: { unansweredQuestions: [] } })
    // The answer is retained with the revision: the revision's records and the view both read it.
    expect(bench.validationStore.records(planId, revision).decisions).toMatchObject([{ kind: 'answer', target: question, text: 'Expand, then contract' }])
    const view = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision }) as { decisions: DecisionRecord[]; assessments: AssessmentRow[] }
    expect(view.decisions).toMatchObject([{ kind: 'answer', target: question }])
    expect(view.assessments.find(row => row.id === question)).toMatchObject({ kind: 'question', payload: { mandatory: true }, author: { kind: 'agent', sessionId: 'rev' } })
  })

  // @covers: plan-validation › Agents raise questions and findings; only the owner answers or accepts › Missing domain reads as product
  test('a question raised without a domain is stored as given, survives the validation read, and reads as a product question', async () => {
    const { planId, revision } = await inReview()
    // Submitted through the agent's tool with no `domain` at all.
    const submitted = await bench.tools('rev').plan_assess({ plan_id: planId, revision, questions: [{ text: 'Is the scope still the launch?', mandatory: false, subject: null }] }) as { ok: boolean; message?: string; ids: { questions: string[] } }
    if (!submitted.ok) throw new Error(submitted.message)
    const question = submitted.ids.questions[0]!
    // Stored as given: no domain was added to the payload.
    const stored = bench.validationStore.assessment(question)!
    expect(stored.kind === 'question' && stored.payload).toEqual({ text: 'Is the scope still the launch?', mandatory: false, subject: null })
    // It survives the validation read: after the next report, the agent's read and the human's read both return that row.
    expect(await report(planId, revision)).toMatchObject({ seq: 1, ready: true, inputs: { records: { assessments: expect.arrayContaining([question]) } } })
    const agent = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision }) as { assessments: AssessmentRow[] }
    const human = await bench.validation.validationGet(bench.human, { planId, revision })
    const read = (rows: AssessmentRow[]) => rows.find(row => row.id === question)
    expect(read(agent.assessments)).toEqual(stored)
    expect(human.ok && read(human.assessments)).toEqual(stored)
    // Shown as a product question: the row's domain reads `product` where the domain is read.
    expect(itemDomain(read(agent.assessments)!)).toBe('product')
  })
})

describe('readiness is derived from the report', () => {
  // @covers: plan-validation › Readiness is derived from the report › Revoked acceptance
  test('a revoked acceptance is listed as unaccepted by the next report, which is not ready', async () => {
    const { planId, revision, key } = await withWarning()
    expect(await decide(planId, revision, 'accept-warning', key, 'The overlap is intended', 'accept')).toMatchObject({ ok: true, replayed: false })
    expect(await report(planId, revision)).toMatchObject({ seq: 2, ready: true, readiness: { unacceptedWarnings: [] } })
    expect(await decide(planId, revision, 'revoke', key, 'On second thought', 'revoke')).toMatchObject({ ok: true, replayed: false })
    expect(await report(planId, revision)).toMatchObject({ seq: 3, ready: false, readiness: { unacceptedWarnings: [key] } })
  })

  // @covers: plan-validation › Readiness is derived from the report › A decision after a revoke counts again
  test('an answer the owner gives again after a revoke counts as answered', async () => {
    const { planId, revision, question } = await withQuestion()
    expect(await decide(planId, revision, 'answer', question, 'Expand, then contract', 'answer-1')).toMatchObject({ ok: true })
    expect(await report(planId, revision)).toMatchObject({ seq: 2, ready: true, readiness: { unansweredQuestions: [] } })
    expect(await decide(planId, revision, 'revoke', question, 'That answer was wrong', 'revoke')).toMatchObject({ ok: true })
    expect(await report(planId, revision)).toMatchObject({ seq: 3, ready: false, readiness: { unansweredQuestions: [question] } })
    expect(await decide(planId, revision, 'answer', question, 'Contract first', 'answer-2')).toMatchObject({ ok: true, replayed: false })
    expect(await report(planId, revision)).toMatchObject({ seq: 4, ready: true, readiness: { unansweredQuestions: [] } })
  })

  // @covers: plan-validation › Readiness is derived from the report › Decision after the report
  test('an acceptance after a report leaves it unchanged and out of date, and the next validation is ready', async () => {
    const { planId, revision, key } = await withWarning()
    const before = await report(planId, revision)
    expect(await decide(planId, revision, 'accept-warning', key, 'Checked against the base', 'accept')).toMatchObject({ ok: true, replayed: false })
    // Unchanged: the stored row still says not ready; out of date: the view names the records as what changed.
    expect(bench.validationStore.newestReport(planId, revision)).toEqual(before)
    const view = await bench.tools('rev').plan_validation_get({ plan_id: planId, revision }) as { standing: { state: string; changedParts?: string[] } }
    expect(view.standing).toMatchObject({ state: 'out-of-date', changedParts: ['assessments or decisions'] })
    const next = await bench.validation.validate(bench.human, { planId, revision })
    expect(next).toMatchObject({ ok: true, stored: true, report: { seq: 2, ready: true, readiness: { unacceptedWarnings: [] } } })
    expect(bench.validationStore.reports(planId, revision)).toHaveLength(2)
  })
})

describe('the agent validation tools', () => {
  // @covers: plan-validation › Agent validation tools › Another team's plan
  test('another team\'s plan is not found for every validation tool, and nothing is written', async () => {
    const { planId, revision } = await inReview()
    const before = everyTable()
    const stranger = bench.tools('stranger')
    const calls = [
      ['plan_validate', { plan_id: planId, revision }],
      ['plan_validation_get', { plan_id: planId }],
      ['plan_assess', { plan_id: planId, revision, alignment: aligned() }],
      ['plan_validation_decide', { plan_id: planId, revision, kind: 'answer', target: 'pas-1', rationale: 'yes', command_id: 'k-elsewhere' }],
    ] as const
    for (const [name, input] of calls) {
      const outcome = await stranger[name](input) as { ok: boolean; reason?: string; message?: string }
      expect(outcome, name).toEqual({ ok: false, reason: 'not-found', message: `Plan not found in this team: ${planId}` })
    }
    expect(everyTable()).toEqual(before)
  })

  // @covers: plan-validation › Agent validation tools › Validation is not approval
  test('an agent\'s ready report on an inheriting revision leaves it in review until the Lead publishes it as an operational revision', async () => {
    bench = createDelegationBench(world)
    const content = bench.content({ operationalRevisions: true })
    const { planId, revision: a } = await bench.approvedPlan(content)
    const n = await bench.submit(planId, { ...content, roles: FIXED_ROLES })
    const validated = await bench.tools('rev').plan_validate({ plan_id: planId, revision: n.revision }) as { ready: boolean; dry_run: boolean; report_id: string | null }
    expect(validated).toMatchObject({ ready: true, dry_run: false })
    expect(validated.report_id).toBeTruthy()
    // The ready report approved nothing: A stays current, N stays in review, and only A's approval exists.
    expect(bench.plans.revision(planId, n.revision)!.status).toBe('in_review')
    expect(bench.plans.get(planId)!.currentApprovedRevision).toBe(a)
    expect(bench.plans.events(planId).filter(event => event.kind === 'approved')).toHaveLength(1)
    const published = await bench.tools('lead').plan_publish_operational({ plan_id: planId, revision: n.revision, content_hash: n.hash, rationale: 'roles fix', command_id: 'publish-1' })
    expect(published).toMatchObject({ ok: true, replayed: false })
    expect(bench.plans.revision(planId, n.revision)!.status).toBe('approved')
  })
})

describe('alignment assessments and owner alignment decisions', () => {
  // @covers: plan-alignment › Alignment is assessed against the pinned strategy › Author recorded
  test('the Lead of a plan without a delegation records an aligned assessment, and the validation shows the Lead\'s session as its author', async () => {
    const { planId, revision } = await inReview()
    const { alignment } = await assess('lead', planId, revision, { alignment: aligned() })
    expect((await report(planId, revision)).readiness.alignment).toEqual({ state: 'passes', reason: null, effective: alignment })
    const view = await bench.tools('lead').plan_validation_get({ plan_id: planId, revision }) as { assessments: AssessmentRow[] }
    expect(view.assessments.find(row => row.id === alignment)).toMatchObject({ kind: 'alignment', revision, author: { kind: 'agent', sessionId: 'lead' } })
  })

  // @covers: plan-alignment › Alignment never authorizes anything › Exploration grants nothing
  test('an exploration authorization creates no tool permission, task, or message', async () => {
    const { planId, revision } = await inReview()
    const { alignment } = await assess('rev', planId, revision, { alignment: aligned({ assessment: 'exploratory', experiment: { criteria: 'latency', scope: 'one week' } }) })
    expect((await report(planId, revision)).readiness.alignment).toMatchObject({ state: 'blocked', reason: 'exploration not authorized' })
    const before = everyTable(['plan_validation_decisions'])
    const groups = groupFiles()
    const outcome = await bench.validation.decide(bench.human, {
      planId, revision, kind: 'authorize-exploration', target: alignment!, text: 'One week on the chat capability', scope: 'bounded to the chat capability', commandId: 'explore-1',
    })
    expect(outcome).toMatchObject({ ok: true, replayed: false })
    // The authorization itself is the only row written: no permission, task, message, event, or revision anywhere else.
    expect(everyTable(['plan_validation_decisions'])).toEqual(before)
    expect(groupFiles()).toEqual(groups)
    // Nor does it approve: alignment passes now, and the revision still waits for the human.
    expect(await report(planId, revision)).toMatchObject({ seq: 2, ready: true, readiness: { alignment: { state: 'passes', reason: null } } })
    expect(bench.plans.revision(planId, revision)!.status).toBe('in_review')
    expect(bench.plans.get(planId)!.currentApprovedRevision).toBeNull()
  })

  // @covers: plan-alignment › Alignment never authorizes anything › Exception does not approve
  test('an alignment exception leaves the revision in review with no approval until the human approves it', async () => {
    const { planId, revision } = await inReview()
    const { alignment } = await assess('rev', planId, revision, { alignment: aligned({ assessment: 'conflicting', conflicts: ['crosses a non-goal'] }) })
    expect((await report(planId, revision)).readiness.alignment).toMatchObject({ state: 'blocked', reason: 'conflict unresolved' })
    const exception = await bench.validation.decide(bench.human, {
      planId, revision, kind: 'alignment-exception', target: alignment!, text: 'Accepted for this wave', scope: 'this wave', commandId: 'exception-1',
    })
    expect(exception).toMatchObject({ ok: true, replayed: false })
    // The exception unblocks validation, and nothing else: no approval is recorded.
    expect(await report(planId, revision)).toMatchObject({ seq: 2, ready: true, readiness: { alignment: { state: 'passes', reason: null } } })
    expect(bench.plans.revision(planId, revision)!.status).toBe('in_review')
    expect(bench.plans.get(planId)!.currentApprovedRevision).toBeNull()
    expect(bench.plans.events(planId).filter(event => event.kind === 'approved')).toEqual([])
    // The separate approval, under every precondition, stays possible.
    expect((await bench.approveAsHuman(planId, revision)).ok).toBe(true)
    expect(bench.plans.events(planId).filter(event => event.kind === 'approved')).toHaveLength(1)
  })

  // @covers: plan-alignment › Each assessment carries what its value needs › Condition domain recorded
  test('a start condition given as delivery is stored as delivery, and a ready condition without a domain reads as product', async () => {
    bench = createDelegationBench(world)
    const content = bench.content({ deliveryDecisions: true, operationalRevisions: true })
    const { planId } = await bench.approvedPlan(content)
    const n = await bench.submit(planId, { ...content, roles: FIXED_ROLES })
    const { alignment } = await assess('rev', planId, n.revision, { alignment: aligned({ assessment: 'aligned-with-conditions', conditions: [
      { text: 'the base carries the fixture', gate: 'start', domain: 'delivery' },
      { text: 'the smoke run passes', gate: 'ready' },
    ] }) })
    const recorded = bench.validationStore.assessment(alignment!)!
    if (recorded.kind !== 'alignment') throw new Error('the assessment is not an alignment')
    expect(recorded.payload.conditions).toEqual([
      { text: 'the base carries the fixture', gate: 'start', domain: 'delivery' },
      { text: 'the smoke run passes', gate: 'ready' },
    ])
    expect([0, 1].map(index => itemDomain(recorded, index))).toEqual(['delivery', 'product'])
    // Where the domain is read: the delegated Lead may resolve the first condition, never the second.
    const resolve = (index: number) => bench.tools('lead').plan_validation_decide({
      plan_id: planId, revision: n.revision, kind: 'resolve-condition', target: `${alignment}#${index}`, rationale: 'checked', command_id: `k-domain-${index}`,
    }) as Promise<DecideOutcome>
    expect(await resolve(0)).toMatchObject({ ok: true, replayed: false })
    expect(await resolve(1)).toMatchObject({ ok: false, reason: 'forbidden', message: expect.stringContaining('is a product item') })
  })

  // @covers: plan-alignment › The newest assessment decides, with its conditions › Inherited assessment is effective
  test('revision 4, inheriting from revision 3 and assessed by no one, passes alignment on revision 3\'s aligned assessment', async () => {
    bench = createDelegationBench(world)
    const content = bench.content({ operationalRevisions: true })
    const { planId, revision } = await bench.approvedPlan(content)
    expect(revision).toBe(1)
    // Revisions 2 and 3: roles fixes, each inheriting, each with V's own `aligned` assessment, validated and approved.
    const bare = { group: 'middle-devs', profiles: [] }
    const profiles = [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }]
    const wider = [...profiles, { group: 'senior-devs', profiles: [] }]
    let latest = ''
    let previous = revision
    for (const roles of [profiles, wider]) {
      const submitted = await bench.submit(planId, { ...content, roles })
      expect(submitted.inheritsFrom).toBe(previous)
      latest = (await assess('rev', planId, submitted.revision, { alignment: aligned() })).alignment!
      expect(await bench.validate(planId, submitted.revision)).toBe(true)
      expect((await bench.approveAsHuman(planId, submitted.revision)).ok).toBe(true)
      previous = submitted.revision
    }
    const fourth = await bench.submit(planId, { ...content, roles: [bare, ...profiles.slice(1), { group: 'senior-devs', profiles: [] }] })
    expect([fourth.revision, fourth.inheritsFrom]).toEqual([4, 3])
    expect(bench.validationStore.chain(planId, 4)).toEqual([4, 3, 2, 1])
    // Revision 4 has no alignment assessment of its own: its view holds revisions 1 to 3's, and the newest is revision 3's.
    const alignments = bench.validationStore.records(planId, 4).assessments.filter(row => row.kind === 'alignment')
    expect(alignments.map(row => row.revision)).toEqual([1, 2, 3])
    expect(alignments.at(-1)).toMatchObject({ revision: 3, id: latest, payload: { assessment: 'aligned' } })
    expect(await report(planId, 4)).toMatchObject({ ready: true, readiness: { alignment: { state: 'passes', reason: null, effective: latest } } })
  })
})

describe('a delegating plan\'s Lead group', () => {
  // @covers: plan-delegation › A delegating plan's Lead group does not assess alignment › Lead still raises questions
  test('the Lead\'s mandatory product question on a delegating plan is recorded and blocks readiness until the owner answers it', async () => {
    bench = createDelegationBench(world)
    const { planId, revision } = await bench.approvedPlan(bench.content({ deliveryDecisions: true }))
    const { questions } = await assess('lead', planId, revision, { questions: [{ text: 'Which market is the launch for?', mandatory: true, subject: null, domain: 'product' }] })
    const question = questions[0]!
    expect(bench.validationStore.assessment(question)).toMatchObject({ kind: 'question', author: { kind: 'agent', sessionId: 'lead' }, payload: { mandatory: true, domain: 'product' } })
    expect(await report(planId, revision)).toMatchObject({ seq: 2, ready: false, readiness: { unansweredQuestions: [question] } })
    expect(await decide(planId, revision, 'answer', question, 'The home market first', 'owner-answer')).toMatchObject({ ok: true, replayed: false })
    expect(await report(planId, revision)).toMatchObject({ seq: 3, ready: true, readiness: { unansweredQuestions: [] } })
  })
})

/** What a new record legitimately changes in a stored report. */
const NEW_RECORD_FIELDS = ['id', 'seq', 'inputHash', 'createdAt']
/** A report without what a new record legitimately changes, and without change `api`'s location. */
function withoutLocation({ inputs, evidence, findings, ...rest }: PlanValidationReport) {
  const unchanged = Object.fromEntries(Object.entries(rest).filter(([key]) => !NEW_RECORD_FIELDS.includes(key)))
  return {
    ...unchanged,
    inputs: { ...inputs, records: null },
    evidence: { ...evidence, changes: { ...evidence.changes, api: null } },
    findings: findings.filter(finding => finding.check !== 'change-registered' || finding.subject !== 'api'),
  }
}
/** Change `api`'s evidence row of the report: where it was read, and the evidence finding that names it. */
const located = (report: PlanValidationReport) => ({
  evidence: report.evidence.changes.api,
  finding: report.findings.find(finding => finding.check === 'change-registered' && finding.subject === 'api'),
})

/**
 * Run `body` while a listed worktree sits at `api`'s convention path,
 * holding a byte-identical copy of the change the main checkout registers:
 * the canonical copy. The worktree and its branch are gone afterwards.
 */
async function withConventionWorktree<T>(body: () => Promise<T>): Promise<T> {
  const convention = path.join(world.repo, '.worktrees', 'api')
  const change = path.join(world.repo, 'openspec', 'changes', 'api')
  git(['worktree', 'add', '-q', '-b', 'w-api', convention], world.repo)
  try {
    fs.cpSync(change, path.join(convention, 'openspec', 'changes', 'api'), { recursive: true })
    return await body()
  } finally {
    git(['worktree', 'remove', '--force', convention], world.repo)
    git(['branch', '-D', 'w-api'], world.repo)
  }
}

describe('a proposal\'s canonical copy moves to the main checkout', () => {
  // @covers: plan-validation › The input hash covers every input the checks read › A moved proposal with unchanged content stays current
  test('a byte-identical move out of the convention worktree leaves the stored report current, and the next report carries the new location as evidence only', async () => {
    const { planId, revision } = await inReview()
    const main = bench.world.repo
    const run = async () => {
      const outcome = await bench.validation.validate(bench.human, { planId, revision })
      if (!outcome.ok) throw new Error(outcome.message)
      return outcome
    }
    const first = await withConventionWorktree(run)
    expect(first).toMatchObject({ stored: true, report: { seq: 1 } })
    expect(located(first.report)).toMatchObject({ evidence: { root: path.join(main, '.worktrees', 'api') }, finding: { severity: 'evidence', message: `api resolves in ${path.join(main, '.worktrees', 'api')}.` } })
    // The main checkout's copy, byte-identical, is canonical now. The next run writes no report: it hands back report 1, whose standing stays current.
    expect(await run()).toMatchObject({ stored: false, reportId: first.reportId, report: { seq: 1, inputHash: first.report.inputHash } })
    const read = await bench.validation.validationGet(bench.human, { planId, revision })
    expect(read.ok && read.report.id === first.reportId && read.standing.state === 'current').toBe(true)
    expect(bench.validationStore.reports(planId, revision)).toHaveLength(1)
    // The next stored report (here for a new assessment) resolves `api` in the main checkout.
    const { questions } = await assess('rev', planId, revision, { questions: [{ text: 'Which runner?', mandatory: false, subject: null }] })
    const next = await run()
    expect(next).toMatchObject({ stored: true, report: { seq: 2, ready: true } })
    // The new location is evidence only: apart from the new record, the report differs from report 1 in nothing but where `api` was read.
    // (Record ids are hashed sorted, whatever order they arrived in.)
    const records = (report: PlanValidationReport) => ({ ...report.inputs.records, assessments: [...report.inputs.records.assessments].sort() })
    expect(records(next.report)).toEqual({ ...records(first.report), assessments: [...records(first.report).assessments, questions[0]].sort() })
    expect(withoutLocation(next.report)).toEqual(withoutLocation(first.report))
    expect(located(next.report)).toMatchObject({ evidence: { root: main, dir: path.join(main, 'openspec', 'changes', 'api') }, finding: { severity: 'evidence', message: `api resolves in ${main}.` } })
  })
})
