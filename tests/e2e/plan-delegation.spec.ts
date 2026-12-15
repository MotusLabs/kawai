// Browser walkthrough of the Lead role's delegation (plan-lead-delegation
// V5, task 5.2) against the SDK-free fixture and an isolated durable DB. An
// approved revision delegates `deliveryDecisions` to the `leads` group; a
// reviewer's assessment carries one delivery acceptance condition; the Lead
// session resolves it through the production `plan_validation_decide`
// handler over the composed services (seeded out of process, as the team
// MCP server would call it). Then in the Plans view:
// 1. the plan detail names the Lead role and the delegation, and the
//    condition shows its domain, its resolution, and the Lead session that
//    decided it;
// 2. the owner's Revoke records a `revoke`, and the condition reads
//    unresolved again with Resolve condition offered.
// The owner's own Assess alignment form (D2, task 3.1) walks a plan pinned to
// an approved strategy, because an alignment is recorded only on a pinned
// revision:
// 3. each typed condition offers Product, the default, and Delivery; the
//    owner submits a mix, and both condition lists keep each condition's
//    domain, after a reload too.
// Desktop screenshots are captured. Local execution requires the fixture
// webServer (KAWAI_CHAT_FIXTURE=1); CI runs it — never run test:e2e against a
// live kawai server.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChat, initPlanRepository, seedConditions, seedPlan, validateUntilReady } from './fixtures/planWalkthrough'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

const CONDITION = 'The smoke run passes on the landed tree'
const LEAD_RATIONALE = 'The smoke run passed on the integration tree'
const DELIVERY_START = 'The integration smoke run passes on the landed tree'
const PRODUCT_ACCEPTANCE = 'The navigation matches the signed-off scope'
const DELIVERY_ACCEPTANCE = 'The regression sweep is green on the integration tree'
const OWNER_RATIONALE = 'Aligned once the runs are green and the scope is confirmed'

/** The Lead session's `plan_validation_decide`, through the composed services over the e2e database. */
function leadResolves(lead: string, planId: string, target: string): void {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  const script = `
    import { initDatabase } from './src/server/db';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { ImpactStore } from './src/server/strategy/impactStore';
    import { ImpactService } from './src/server/strategy/ImpactService';
    import { composePlanServices } from './src/server/plans/planComposition';
    import { validationHandlers } from './src/server/plans/validation/validationTools';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    try {
      const [file, lead, planId, target, rationale] = JSON.parse(await Bun.stdin.text());
      const sessions = initDatabase({ path: file });
      sessions.db.exec('PRAGMA busy_timeout = 5000');
      const plans = new (await import('./src/server/plans/planStore')).PlanStore(sessions.db);
      const strategies = new (await import('./src/server/strategy/strategyStore')).StrategyStore(sessions.db);
      const impact = new ImpactService(new ImpactStore(sessions.db), {
        strategies, plans, mail: new MailboxStore(sessions.db), getSession: id => sessions.getChatSession(id), homeDir: process.env.HOME,
      });
      const composed = composePlanServices({
        db: sessions.db, plans, strategies, impact, getSession: id => sessions.getChatSession(id), homeDir: process.env.HOME,
      });
      const decided = await retryOnSqliteBusy(() => validationHandlers(composed.validation, lead).plan_validation_decide({
        plan_id: planId, revision: 1, kind: 'resolve-condition', target, rationale, command_id: 'e2e-lead-resolve',
      }));
      if (decided.ok === false) throw new Error('decide: ' + JSON.stringify(decided));
      sessions.close();
      console.log('DECIDED:' + decided.decision.id);
    } catch (error) {
      console.error('SEED-FAILED:', error instanceof Error ? error.stack : String(error));
      process.exit(1);
    }
  `
  try {
    const stdout = execFileSync('bun', ['-e', script], { cwd: process.cwd(), input: JSON.stringify([dbPath, lead, planId, target, LEAD_RATIONALE]), encoding: 'utf8' })
    if (!/DECIDED:pvd-/.test(stdout)) throw new Error(`no decision: ${stdout}`)
  } catch (error) {
    const detail = error as { stderr?: string | Buffer, message?: string }
    throw new Error(`lead decision failed: ${detail.message ?? ''} stderr=${String(detail.stderr ?? '')}`)
  }
}

async function openPlan(page: Page, root: string, title: string) {
  await page.evaluate(teamKey => { window.location.hash = `#/team/${encodeURIComponent(teamKey)}/plans` }, root)
  await expect(page.getByTestId('team-workspace')).toBeVisible()
  const panel = page.getByTestId('team-plans')
  await panel.getByTestId('plan-list').getByRole('button', { name: new RegExp(title) }).click()
  await expect(panel.getByRole('heading', { name: title })).toBeFocused()
  return panel
}

/**
 * Seed, as the human, an approved strategy and a plan whose approved
 * revision pins it: the owner's form records an alignment only on a pinned
 * revision (plan-validation D5). One transaction over both stores, re-run
 * on BUSY like `seedPlan`. Returns the plan id.
 */
function seedPinnedPlan(root: string, title: string): string {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  const script = `
    import { initDatabase } from './src/server/db';
    import { PlanStore } from './src/server/plans/planStore';
    import { StrategyStore } from './src/server/strategy/strategyStore';
    import { resolveTeam } from './src/server/team/teamIdentity';
    import { normalizePlanContent } from './src/shared/plans';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const sessions = initDatabase({ path: ${JSON.stringify(dbPath)} });
    sessions.db.exec('PRAGMA busy_timeout = 5000');
    const plans = new PlanStore(sessions.db);
    const strategies = new StrategyStore(sessions.db);
    const teamId = (await resolveTeam(${JSON.stringify(root)})).teamId;
    let planId = null;
    await retryOnSqliteBusy(() => sessions.db.transaction(() => {
      const owner = { kind: 'human', sessionId: null };
      const strategy = strategies.create({ productId: 'kawai', title: 'Kawai', owner, teamId, worktrees: [${JSON.stringify(root)}] });
      const content = { useCases: [{ ref: 'UC1' }], principles: [{ ref: 'P4' }], decisions: [{ ref: 'D1' }], claims: [{ ref: 'C1', text: 'x', kind: 'hypothesis' }] };
      const submitted = strategies.submitRevision(strategy.id, { author: owner, content });
      if (!submitted.ok) throw new Error('strategy revision: ' + submitted.message);
      const approved = strategies.approve(strategy.id, {
        revision: submitted.revision.revision, contentHash: submitted.revision.contentHash, commandId: 'e2e-strategy-approve', expectedCurrentRevision: null, actor: owner,
      });
      if (!approved.ok) throw new Error('strategy approval: ' + approved.message);
      planId = plans.insertPlan({ teamId, title: ${JSON.stringify(title)}, creator: owner });
      const revision = plans.insertRevision(planId, {
        content: normalizePlanContent({
          goal: 'Ship the walkthrough', successCriteria: ['The change lands through the execution'],
          changes: [{ change: 'walk-api', dependsOn: [], group: 'devs', acceptance: [], extraChecks: [], guidance: '' }],
          roles: [{ group: 'devs', profiles: [] }, { group: 'reviewers', profiles: [] }], reviewGroup: 'reviewers',
        }),
        contentHash: 'seed-hash-' + planId, author: owner,
        pin: { strategyId: strategy.id, revision: submitted.revision.revision, hash: submitted.revision.contentHash },
      });
      plans.setRevisionStatus(planId, revision, 'approved');
      plans.setCurrentApproved(planId, revision);
    })());
    sessions.close();
    console.log('PLAN:' + planId);
  `
  let stdout = ''
  try {
    stdout = execFileSync('bun', ['-e', script], { cwd: process.cwd(), encoding: 'utf8' })
  } catch (error) {
    const detail = error as { stderr?: string | Buffer }
    throw new Error(`pinned plan seed failed: ${String(detail.stderr ?? '')}`)
  }
  const line = stdout.split('\n').find(entry => entry.startsWith('PLAN:plan-'))
  if (!line) throw new Error(`seedPinnedPlan printed no plan id: ${stdout}`)
  return line.slice('PLAN:'.length)
}

/** Each condition's domain tag in one of the two condition lists of revision 1: the stored domain and the text shown. */
function shownDomains(current: Locator, list: 'carried' | 'condition'): Promise<Array<[string | null, string | null]>> {
  return current.locator(`[data-testid^="plan-validation-1-${list}-"][data-testid$="-domain"]`)
    .evaluateAll(nodes => nodes.map(node => [node.getAttribute('data-domain'), node.textContent]))
}

// @covers: plan-delegation › The owner sees and revokes what the Lead did › Owner revokes a Lead resolution
test('a Lead-decided condition shows its session, and the owner\'s Revoke turns it unresolved', async ({ page }, info) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'kawai-plan-delegation-e2e-'))
  initPlanRepository(root, ['walk-api'], {
    devs: '---\nlabel: Developers\nmax: 2\n---\nBuild features',
    reviewers: '---\nlabel: Reviewers\nmax: 2\n---\nReview',
    leads: '---\nlabel: Leads\nmax: 1\n---\nLead the plan',
  })
  try {
    await page.goto('/')
    const lead = await createChat(page, root, 'Grantee steward', 'leads')
    const assessor = await createChat(page, root, 'Grantee assessor', 'reviewers')
    const planId = seedPlan(root, {
      title: 'Delegation walkthrough', leadGroup: 'leads', delegate: { deliveryDecisions: true },
      roles: [{ group: 'devs', profiles: [] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }],
    })
    const assessmentId = seedConditions(root, assessor, planId, 1, [{ text: CONDITION, gate: 'acceptance', domain: 'delivery' }])
    const target = `${assessmentId}#0`
    leadResolves(lead, planId, target)
    const row = `plan-validation-1-carried-${assessmentId}-0`
    const shoot = async (name: string) => {
      await panel.getByTestId('plan-validation-1').evaluate(node => node.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: info.outputPath(name), fullPage: true })
    }

    // (1) The delegation, the condition's domain, its resolution, and the deciding Lead session.
    const panel = await openPlan(page, root, 'Delegation walkthrough')
    await expect(panel.getByTestId('plan-delegation')).toContainText('Lead role leads; delegated: delivery decisions.')
    await expect(panel.getByTestId(`${row}-domain`)).toHaveText('[delivery]')
    await expect(panel.getByTestId(`${row}-resolved`)).toHaveText(`Resolved: ${LEAD_RATIONALE}`)
    await expect(panel.getByTestId(`${row}-decider`)).toHaveText(`by Lead ${lead}`)
    await expect(panel.getByTestId(`plan-resolve-1-${assessmentId}-0`)).toHaveCount(0)
    await shoot('delegation-lead-decided.png')

    // (2) The owner revokes it: the condition reads unresolved and offers Resolve condition again.
    await panel.getByTestId(`plan-revoke-1-${target}`).click()
    await panel.getByTestId(`plan-revoke-1-${target}-dialog`).locator('textarea').fill('Not signed off by the owner yet')
    await panel.getByTestId(`plan-revoke-1-${target}-confirm`).click()
    await expect(panel.getByTestId(`${row}-resolved`)).toHaveCount(0)
    await expect(panel.getByTestId(`plan-resolve-1-${assessmentId}-0`)).toBeVisible()
    await expect(panel.getByTestId(`plan-revoke-1-${target}`)).toHaveCount(0)
    await shoot('delegation-revoked.png')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// @covers: plan-alignment › Each assessment carries what its value needs › Condition domain recorded
test('the owner\'s form submits a delivery and a product condition in one assessment, and Plans keeps each domain', async ({ page }, info) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'kawai-plan-owner-form-e2e-'))
  initPlanRepository(root, ['walk-api'], {
    devs: '---\nlabel: Developers\nmax: 2\n---\nBuild features',
    reviewers: '---\nlabel: Reviewers\nmax: 2\n---\nReview',
  })
  try {
    await page.goto('/')
    await createChat(page, root, 'Mixed-domain owner', 'devs')
    seedPinnedPlan(root, 'Owner form walkthrough')

    // (1) The owner's form: every line offers both domains with Product
    //     chosen; two lines are switched to Delivery, the middle one keeps
    //     Product; Confirm waits for the rationale.
    const panel = await openPlan(page, root, 'Owner form walkthrough')
    const shoot = async (name: string) => {
      await panel.getByTestId('plan-validation-1').evaluate(node => node.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: info.outputPath(name), fullPage: true })
    }
    await panel.getByTestId('plan-assess-1').click()
    const form = panel.getByTestId('plan-assess-1-dialog')
    await form.getByTestId('plan-assess-1-value').selectOption('aligned-with-conditions')
    await form.getByTestId('plan-assess-1-conditions').fill(`${DELIVERY_START} @ start\n${PRODUCT_ACCEPTANCE} @ acceptance\n${DELIVERY_ACCEPTANCE} @ acceptance`)
    const domain = (index: number) => form.getByTestId(`plan-assess-1-domain-${index}`)
    for (const index of [0, 1, 2]) {
      await expect(domain(index)).toHaveValue('product')
      await expect(domain(index).locator('option')).toHaveText(['Product', 'Delivery'])
    }
    await expect(form.getByTestId('plan-assess-1-confirm')).toBeDisabled()
    await domain(0).selectOption('delivery')
    await domain(2).selectOption('delivery')
    await expect(domain(1)).toHaveValue('product')
    await expect(form.getByTestId('plan-assess-1-confirm')).toBeDisabled()
    await form.getByTestId('plan-assess-1-rationale').fill(OWNER_RATIONALE)
    await shoot('owner-form-mixed-domains.png')
    await form.getByTestId('plan-assess-1-confirm').click()
    await expect(form).toHaveCount(0)

    // (2) Plans shows each condition with the domain the form sent for it:
    //     the carried list at once, the report's list once validated.
    const kept = [['delivery', '[delivery]'], ['product', '[product]'], ['delivery', '[delivery]']]
    const carried = panel.getByTestId('plan-validation-1-carried-conditions')
    await expect(carried).toContainText(`start condition 1: ${DELIVERY_START}`)
    expect(await shownDomains(panel, 'carried')).toEqual(kept)
    await validateUntilReady(panel, 1)
    await expect(panel.getByTestId('plan-validation-1-report')).toBeVisible()
    expect(await shownDomains(panel, 'condition')).toEqual(kept)
    await shoot('owner-form-domains-kept.png')

    // (3) Reloaded, the same domains come back from the stored assessment.
    await page.reload()
    const reloaded = await openPlan(page, root, 'Owner form walkthrough')
    await expect(reloaded.getByTestId('plan-validation-1-carried-conditions')).toContainText(`acceptance condition 2: ${PRODUCT_ACCEPTANCE}`)
    expect(await shownDomains(reloaded, 'carried')).toEqual(kept)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
